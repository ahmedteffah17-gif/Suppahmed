import crypto from 'node:crypto';
import type http from 'node:http';
import os from 'node:os';
import type { Express, Request, Response } from 'express';
import { WebSocket, WebSocketServer } from 'ws';

export interface RelayScanEvent {
  id: string;
  seq: number;
  code: string;
  format?: string;
  ts: string;
}

interface PairingSession {
  sessionId: string;
  token: string;
  pin: string;
  createdAt: number;
  expiresAt: number;
  seqCounter: number;
  recentScans: RelayScanEvent[];
  hostSockets: Set<WebSocket>;
  phoneSockets: Set<WebSocket>;
}

const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_PHONES_PER_SESSION = 5;
const MAX_CODE_LENGTH = 512;
const MAX_RECENT_SCANS = 30;

export function sanitizeScannedCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Strip control characters and trim while preserving leading zeros and JSON QR payloads
  return raw.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, MAX_CODE_LENGTH);
}

export function getLocalLanUrls(port: number): string[] {
  const urls: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const info of entries) {
      if (info.family === 'IPv4' && !info.internal && info.address) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return Array.from(new Set(urls));
}

function timingSafeMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface ScannerRelayHandle {
  close: () => Promise<void>;
  getActiveSessionCount: () => number;
}

export function attachScannerRelay(app: Express, server: http.Server, port = 3000): ScannerRelayHandle {
  const sessions = new Map<string, PairingSession>();
  const ipRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const pinRateBuckets = new Map<string, { count: number; resetAt: number }>();

  const checkRateLimit = (
    buckets: Map<string, { count: number; resetAt: number }>,
    key: string,
    maxPerMinute: number
  ): boolean => {
    const now = Date.now();
    const current = buckets.get(key);
    if (!current || current.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    if (current.count >= maxPerMinute) {
      return false;
    }
    current.count += 1;
    return true;
  };

  const cleanupExpired = () => {
    const now = Date.now();
    for (const [id, sess] of sessions.entries()) {
      if (sess.expiresAt <= now) {
        for (const ws of sess.hostSockets) {
          try {
            ws.close(4001, 'Session expired');
          } catch {
            // ignore
          }
        }
        for (const ws of sess.phoneSockets) {
          try {
            ws.close(4001, 'Session expired');
          } catch {
            // ignore
          }
        }
        sessions.delete(id);
      }
    }
  };

  const cleanupTimer = setInterval(cleanupExpired, 60_000);
  cleanupTimer.unref?.();

  const validateSession = (sessionId: unknown, token: unknown): PairingSession | null => {
    if (typeof sessionId !== 'string' || typeof token !== 'string') return null;
    const sess = sessions.get(sessionId);
    if (!sess) return null;
    if (sess.expiresAt <= Date.now()) {
      sessions.delete(sessionId);
      return null;
    }
    if (!timingSafeMatch(sess.token, token)) return null;
    return sess;
  };

  const broadcastPresence = (sess: PairingSession) => {
    const payload = JSON.stringify({
      type: 'presence',
      connectedPhones: sess.phoneSockets.size,
      connectedHosts: sess.hostSockets.size,
      expiresAt: sess.expiresAt,
    });
    for (const ws of sess.hostSockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
      }
    }
  };

  const dispatchScanToHosts = (sess: PairingSession, rawCode: string, format?: string): RelayScanEvent | null => {
    const code = sanitizeScannedCode(rawCode);
    if (!code) return null;
    sess.seqCounter += 1;
    const ev: RelayScanEvent = {
      id: crypto.randomUUID(),
      seq: sess.seqCounter,
      code,
      format: typeof format === 'string' ? format.slice(0, 32) : undefined,
      ts: new Date().toISOString(),
    };
    sess.recentScans.push(ev);
    if (sess.recentScans.length > MAX_RECENT_SCANS) {
      sess.recentScans.shift();
    }
    // Slide expiration while actively scanning
    sess.expiresAt = Date.now() + SESSION_TTL_MS;

    const msg = JSON.stringify({ type: 'scan', ...ev });
    for (const ws of sess.hostSockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(msg);
      }
    }
    return ev;
  };

  // REST Endpoints
  app.get('/api/scanner/network', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      port,
      lanUrls: getLocalLanUrls(port),
    });
  });

  app.post('/api/scanner/session', (_req: Request, res: Response) => {
    cleanupExpired();
    const sessionId = crypto.randomUUID();
    const token = crypto.randomBytes(24).toString('hex');
    const pin = String(crypto.randomInt(100000, 999999));
    const now = Date.now();
    const expiresAt = now + SESSION_TTL_MS;

    const sess: PairingSession = {
      sessionId,
      token,
      pin,
      createdAt: now,
      expiresAt,
      seqCounter: 0,
      recentScans: [],
      hostSockets: new Set(),
      phoneSockets: new Set(),
    };
    sessions.set(sessionId, sess);

    res.json({
      ok: true,
      sessionId,
      token,
      pin,
      expiresAt,
      lanUrls: getLocalLanUrls(port),
    });
  });

  app.get('/api/scanner/session/:sessionId', (req: Request, res: Response) => {
    const sess = validateSession(req.params.sessionId, req.query.token);
    if (!sess) {
      res.status(401).json({ ok: false, error: 'Invalid or expired pairing session' });
      return;
    }
    res.json({
      ok: true,
      active: true,
      sessionId: sess.sessionId,
      connectedPhones: sess.phoneSockets.size,
      connectedHosts: sess.hostSockets.size,
      expiresAt: sess.expiresAt,
      latestSeq: sess.seqCounter,
    });
  });

  app.delete('/api/scanner/session/:sessionId', (req: Request, res: Response) => {
    const token = req.query.token || req.body?.token;
    const sess = validateSession(req.params.sessionId, token);
    if (!sess) {
      res.status(401).json({ ok: false, error: 'Invalid or expired pairing session' });
      return;
    }
    for (const ws of sess.phoneSockets) {
      try {
        ws.close(4000, 'Revoked by host');
      } catch {
        // ignore
      }
    }
    for (const ws of sess.hostSockets) {
      try {
        ws.close(4000, 'Session closed');
      } catch {
        // ignore
      }
    }
    sessions.delete(sess.sessionId);
    res.json({ ok: true });
  });

  app.post('/api/scanner/pair-pin', (req: Request, res: Response) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(pinRateBuckets, ip, 30)) {
      res.status(429).json({ ok: false, error: 'Too many pairing attempts. Please wait a minute.' });
      return;
    }
    const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
    if (!/^\d{6}$/.test(pin)) {
      res.status(400).json({ ok: false, error: 'PIN must be 6 digits' });
      return;
    }
    cleanupExpired();
    let matched: PairingSession | undefined;
    for (const sess of sessions.values()) {
      if (timingSafeMatch(sess.pin, pin)) {
        matched = sess;
        break;
      }
    }
    if (!matched) {
      res.status(401).json({ ok: false, error: 'Invalid or expired pairing PIN' });
      return;
    }
    res.json({
      ok: true,
      sessionId: matched.sessionId,
      token: matched.token,
      expiresAt: matched.expiresAt,
    });
  });

  app.post('/api/scanner/push', (req: Request, res: Response) => {
    const ip = req.ip || 'local';
    if (!checkRateLimit(ipRateBuckets, ip, 120)) {
      res.status(429).json({ ok: false, error: 'Scan rate limit exceeded' });
      return;
    }
    const { sessionId, token, code, format } = req.body || {};
    const sess = validateSession(sessionId, token);
    if (!sess) {
      res.status(401).json({ ok: false, error: 'Invalid or expired pairing session' });
      return;
    }
    const ev = dispatchScanToHosts(sess, code, format);
    if (!ev) {
      res.status(400).json({ ok: false, error: 'Invalid or empty barcode/QR payload' });
      return;
    }
    res.json({ ok: true, scan: ev, deliveredToHosts: sess.hostSockets.size });
  });

  app.get('/api/scanner/poll/:sessionId', (req: Request, res: Response) => {
    const sess = validateSession(req.params.sessionId, req.query.token);
    if (!sess) {
      res.status(401).json({ ok: false, error: 'Invalid or expired pairing session' });
      return;
    }
    const afterSeq = Number(req.query.afterSeq || 0);
    const scans = sess.recentScans.filter((s) => s.seq > afterSeq);
    res.json({
      ok: true,
      scans,
      latestSeq: sess.seqCounter,
      connectedPhones: sess.phoneSockets.size,
      expiresAt: sess.expiresAt,
    });
  });

  // Dedicated WebSocket server on /ws/scanner only (never interferes with Vite HMR)
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const aliveMap = new WeakMap<WebSocket, boolean>();

  const heartbeatInterval = setInterval(() => {
    for (const ws of wss.clients) {
      if (aliveMap.get(ws) === false) {
        ws.terminate();
        continue;
      }
      aliveMap.set(ws, false);
      try {
        ws.ping();
      } catch {
        // ignore
      }
    }
  }, 25_000);
  heartbeatInterval.unref?.();

  const onUpgrade = (req: http.IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname !== '/ws/scanner') {
        return; // Let other listeners (e.g. Vite HMR) handle non-scanner sockets
      }
      const sessionId = url.searchParams.get('sid') || '';
      const token = url.searchParams.get('tok') || '';
      const role = url.searchParams.get('role') === 'phone' ? 'phone' : 'host';
      const sess = validateSession(sessionId, token);
      if (!sess) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      if (role === 'phone' && sess.phoneSockets.size >= MAX_PHONES_PER_SESSION) {
        socket.write('HTTP/1.1 429 Too Many Phones\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        aliveMap.set(ws, true);
        ws.on('pong', () => aliveMap.set(ws, true));

        if (role === 'phone') {
          sess.phoneSockets.add(ws);
        } else {
          sess.hostSockets.add(ws);
        }

        ws.send(
          JSON.stringify({
            type: 'welcome',
            role,
            sessionId: sess.sessionId,
            connectedPhones: sess.phoneSockets.size,
            expiresAt: sess.expiresAt,
          })
        );
        broadcastPresence(sess);

        ws.on('message', (data) => {
          try {
            const text = typeof data === 'string' ? data : data.toString('utf8');
            const parsed = JSON.parse(text) as { type?: string; code?: string; format?: string; clientMsgId?: string };
            if (parsed.type === 'ping') {
              ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
              return;
            }
            if (parsed.type === 'scan' && role === 'phone') {
              const ev = dispatchScanToHosts(sess, parsed.code || '', parsed.format);
              if (ev) {
                ws.send(
                  JSON.stringify({
                    type: 'ack',
                    id: ev.id,
                    clientMsgId: parsed.clientMsgId,
                    seq: ev.seq,
                    deliveredToHosts: sess.hostSockets.size,
                  })
                );
              }
            }
          } catch {
            // Ignore malformed socket payloads cleanly
          }
        });

        ws.on('close', () => {
          sess.phoneSockets.delete(ws);
          sess.hostSockets.delete(ws);
          broadcastPresence(sess);
        });
      });
    } catch {
      socket.destroy();
    }
  };

  server.on('upgrade', onUpgrade);

  return {
    getActiveSessionCount: () => sessions.size,
    close: async () => {
      clearInterval(cleanupTimer);
      clearInterval(heartbeatInterval);
      server.off('upgrade', onUpgrade);
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
