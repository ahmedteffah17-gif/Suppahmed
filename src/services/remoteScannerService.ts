import { useEffect, useState } from 'react';
import { toLatinDigits } from '../domain/format';

export interface RemotePairingSession {
  sessionId: string;
  token: string;
  pin: string;
  expiresAt: number;
  lanUrls: string[];
}

export interface RemoteScanRecord {
  id: string;
  seq: number;
  code: string;
  format?: string;
  ts: string;
}

export interface RemoteScannerSnapshot {
  session: RemotePairingSession | null;
  wsConnected: boolean;
  connectedPhones: number;
  lastScan: RemoteScanRecord | null;
  recentScans: RemoteScanRecord[];
  activeTargetLabel: string | null;
  error: string | null;
}

type ScanConsumer = (code: string, record: RemoteScanRecord) => void;

const listeners = new Set<() => void>();
const consumerStack: Array<{ id: string; label: string; callback: ScanConsumer }> = [];
const seenIds = new Set<string>();

let snapshot: RemoteScannerSnapshot = {
  session: null,
  wsConnected: false,
  connectedPhones: 0,
  lastScan: null,
  recentScans: [],
  activeTargetLabel: null,
  error: null,
};

let hostSocket: WebSocket | null = null;
let pollTimer: number | null = null;
let reconnectTimer: number | null = null;
let broadcastChan: BroadcastChannel | null = null;
let lastSeq = 0;

function emitSnapshot(partial?: Partial<RemoteScannerSnapshot>): void {
  const topConsumer = consumerStack[consumerStack.length - 1];
  snapshot = {
    ...snapshot,
    ...(partial || {}),
    activeTargetLabel: topConsumer ? topConsumer.label : null,
  };
  for (const cb of listeners) {
    try {
      cb();
    } catch {
      // ignore
    }
  }
}

export function playScanConfirmationBeep(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(1280, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.11);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
    setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 220);
  } catch {
    // Ignore audio context restrictions
  }
}

function handleIncomingScan(ev: RemoteScanRecord): void {
  if (!ev.code || seenIds.has(ev.id)) return;
  seenIds.add(ev.id);
  if (seenIds.size > 200) {
    const first = seenIds.values().next().value;
    if (first) seenIds.delete(first);
  }
  lastSeq = Math.max(lastSeq, ev.seq || 0);
  const cleanCode = toLatinDigits(ev.code).trim();
  const normalized: RemoteScanRecord = { ...ev, code: cleanCode };

  emitSnapshot({
    lastScan: normalized,
    recentScans: [normalized, ...snapshot.recentScans].slice(0, 15),
  });
  playScanConfirmationBeep();

  const top = consumerStack[consumerStack.length - 1];
  if (top) {
    try {
      top.callback(cleanCode, normalized);
    } catch {
      // ignore consumer error
    }
  }
}

function cleanupTransport(): void {
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (hostSocket) {
    try {
      hostSocket.close();
    } catch {
      // ignore
    }
    hostSocket = null;
  }
  if (broadcastChan) {
    try {
      broadcastChan.close();
    } catch {
      // ignore
    }
    broadcastChan = null;
  }
}

function connectHostWebSocket(sess: RemotePairingSession): void {
  if (typeof window === 'undefined') return;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${proto}//${window.location.host}/ws/scanner?role=host&sid=${encodeURIComponent(sess.sessionId)}&tok=${encodeURIComponent(sess.token)}`;

  try {
    const ws = new WebSocket(wsUrl);
    hostSocket = ws;

    ws.onopen = () => {
      emitSnapshot({ wsConnected: true, error: null });
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'welcome' || msg.type === 'presence') {
          emitSnapshot({
            connectedPhones: Number(msg.connectedPhones || 0),
            wsConnected: true,
          });
        } else if (msg.type === 'scan' && msg.code) {
          handleIncomingScan({
            id: msg.id || `ws_${Date.now()}`,
            seq: Number(msg.seq || 0),
            code: String(msg.code),
            format: msg.format,
            ts: msg.ts || new Date().toISOString(),
          });
        }
      } catch {
        // ignore parse issues
      }
    };

    ws.onclose = () => {
      emitSnapshot({ wsConnected: false });
      if (snapshot.session?.sessionId === sess.sessionId && Date.now() < sess.expiresAt) {
        reconnectTimer = window.setTimeout(() => {
          if (snapshot.session?.sessionId === sess.sessionId) {
            connectHostWebSocket(sess);
          }
        }, 3000);
      }
    };

    ws.onerror = () => {
      emitSnapshot({ wsConnected: false });
    };
  } catch {
    emitSnapshot({ wsConnected: false });
  }
}

export async function startRemotePairingSession(): Promise<RemotePairingSession> {
  cleanupTransport();
  lastSeq = 0;
  emitSnapshot({ error: null });

  const resp = await fetch('/api/scanner/session', { method: 'POST' });
  if (!resp.ok) {
    const errText = await resp.text();
    const msg = `Could not start phone scanner relay (${resp.status}): ${errText}`;
    emitSnapshot({ error: msg });
    throw new Error(msg);
  }
  const data = (await resp.json()) as {
    sessionId: string;
    token: string;
    pin: string;
    expiresAt: number;
    lanUrls?: string[];
  };

  const session: RemotePairingSession = {
    sessionId: data.sessionId,
    token: data.token,
    pin: data.pin,
    expiresAt: data.expiresAt,
    lanUrls: data.lanUrls || [],
  };

  emitSnapshot({
    session,
    connectedPhones: 0,
    error: null,
  });

  connectHostWebSocket(session);

  // Fallback BroadcastChannel (for same-browser/device preview mode)
  if (typeof BroadcastChannel !== 'undefined') {
    broadcastChan = new BroadcastChannel('supermarket_os_scanner');
    broadcastChan.onmessage = (e) => {
      const payload = e.data;
      if (payload?.sessionId === session.sessionId && payload?.token === session.token && payload?.code) {
        handleIncomingScan({
          id: payload.id || `bc_${Date.now()}`,
          seq: lastSeq + 1,
          code: String(payload.code),
          format: payload.format,
          ts: payload.ts || new Date().toISOString(),
        });
      }
    };
  }

  // Fallback HTTP polling if WS drops or firewall blocks WS upgrade
  pollTimer = window.setInterval(async () => {
    const activeSess = snapshot.session;
    if (!activeSess) return;
    if (activeSess.expiresAt <= Date.now()) {
      await stopRemotePairingSession();
      return;
    }
    try {
      const r = await fetch(
        `/api/scanner/poll/${encodeURIComponent(activeSess.sessionId)}?token=${encodeURIComponent(activeSess.token)}&afterSeq=${lastSeq}`
      );
      if (r.status === 401) {
        await stopRemotePairingSession();
        return;
      }
      if (!r.ok) return;
      const body = (await r.json()) as {
        scans?: RemoteScanRecord[];
        connectedPhones?: number;
        expiresAt?: number;
      };
      if (typeof body.connectedPhones === 'number' && body.connectedPhones !== snapshot.connectedPhones) {
        emitSnapshot({ connectedPhones: body.connectedPhones });
      }
      if (body.expiresAt && activeSess.expiresAt !== body.expiresAt) {
        activeSess.expiresAt = body.expiresAt;
      }
      if (Array.isArray(body.scans)) {
        for (const s of body.scans) {
          handleIncomingScan(s);
        }
      }
    } catch {
      // transient network blip ignored
    }
  }, 1500);

  return session;
}

export async function stopRemotePairingSession(): Promise<void> {
  const active = snapshot.session;
  cleanupTransport();
  emitSnapshot({
    session: null,
    wsConnected: false,
    connectedPhones: 0,
    error: null,
  });
  if (active) {
    try {
      await fetch(
        `/api/scanner/session/${encodeURIComponent(active.sessionId)}?token=${encodeURIComponent(active.token)}`,
        { method: 'DELETE' }
      );
    } catch {
      // ignore cleanup network errors
    }
  }
}

/**
 * Registers a scan consumer on a LIFO priority stack.
 * E.g. opening a Product form field target pushes on top of POS terminal so scanned codes route cleanly.
 */
export function registerRemoteScanConsumer(id: string, label: string, callback: ScanConsumer): () => void {
  const idx = consumerStack.findIndex((c) => c.id === id);
  if (idx >= 0) consumerStack.splice(idx, 1);
  consumerStack.push({ id, label, callback });
  emitSnapshot();

  return () => {
    const i = consumerStack.findIndex((c) => c.id === id);
    if (i >= 0) consumerStack.splice(i, 1);
    emitSnapshot();
  };
}

export function getRemoteScannerSnapshot(): RemoteScannerSnapshot {
  return snapshot;
}

export function useRemoteScannerState(): RemoteScannerSnapshot {
  const [state, setState] = useState<RemoteScannerSnapshot>(snapshot);
  useEffect(() => {
    const listener = () => setState({ ...snapshot });
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return state;
}
