import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import {
  Camera,
  CheckCircle2,
  Flashlight,
  ImageUp,
  Link2Off,
  Pause,
  Play,
  Send,
  Smartphone,
  SwitchCamera,
  Wifi,
} from 'lucide-react';
import { toLatinDigits } from '../../domain/format';
import { playScanConfirmationBeep } from '../../services/remoteScannerService';

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>;
}

export const MobileScannerClient: React.FC = () => {
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const initialSid = params.get('sid') || '';
  const initialTok = params.get('tok') || '';

  const [sessionId, setSessionId] = useState(initialSid);
  const [token, setToken] = useState(initialTok);
  const [pinInput, setPinInput] = useState('');
  const [pairError, setPairError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [continuous, setContinuous] = useState(true);
  const [paused, setPaused] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [history, setHistory] = useState<Array<{ id: string; code: string; ts: string; ack: boolean }>>([]);
  const [lastFlash, setLastFlash] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const broadcastRef = useRef<BroadcastChannel | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastSentRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  const transmitCode = useCallback(
    async (raw: string, format?: string) => {
      const code = toLatinDigits(raw).trim();
      if (!code || !sessionId || !token) return;

      // Debounce identical rapid scans within 1.5s
      const nowMs = Date.now();
      if (lastSentRef.current.code === code && nowMs - lastSentRef.current.at < 1500) {
        return;
      }
      lastSentRef.current = { code, at: nowMs };

      playScanConfirmationBeep();
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        try {
          navigator.vibrate(70);
        } catch {
          // ignore
        }
      }

      setLastFlash(code);
      setTimeout(() => setLastFlash((prev) => (prev === code ? null : prev)), 1800);
      if (!continuous) setPaused(true);

      const clientMsgId = `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const entry = { id: clientMsgId, code, ts: new Date().toLocaleTimeString(), ack: false };
      setHistory((prev) => [entry, ...prev].slice(0, 20));

      // Also notify same-browser tabs via BroadcastChannel
      try {
        broadcastRef.current?.postMessage({ sessionId, token, code, format, id: clientMsgId, ts: new Date().toISOString() });
      } catch {
        // ignore
      }

      if (socketRef.current && socketRef.current.readyState === WebSocket.OPEN) {
        socketRef.current.send(JSON.stringify({ type: 'scan', code, format, clientMsgId }));
        return;
      }

      // Fallback HTTP POST push
      try {
        const resp = await fetch('/api/scanner/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId, token, code, format }),
        });
        if (resp.ok) {
          setHistory((prev) => prev.map((h) => (h.id === clientMsgId ? { ...h, ack: true } : h)));
        } else if (resp.status === 401) {
          setPairError('انتهت صلاحية جلسة الربط أو تم إلغاؤها من الحاسوب');
          setSessionId('');
          setToken('');
        }
      } catch {
        setPairError('تعذر الاتصال بالخادم لإرسال الرمز');
      }
    },
    [sessionId, token, continuous]
  );

  // Connect WebSocket when sessionId + token exist
  useEffect(() => {
    if (!sessionId || !token) {
      setConnected(false);
      return;
    }
    if (typeof BroadcastChannel !== 'undefined') {
      broadcastRef.current = new BroadcastChannel('supermarket_os_scanner');
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(
      `${proto}//${window.location.host}/ws/scanner?role=phone&sid=${encodeURIComponent(sessionId)}&tok=${encodeURIComponent(token)}`
    );
    socketRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      setPairError(null);
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'ack' && msg.clientMsgId) {
          setHistory((prev) => prev.map((h) => (h.id === msg.clientMsgId ? { ...h, ack: true } : h)));
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = (ev) => {
      setConnected(false);
      if (ev.code === 4000 || ev.code === 4001) {
        setPairError('تم إنهاء جلسة المسح من الحاسوب أو انتهت صلاحيتها');
        setSessionId('');
        setToken('');
      }
    };

    return () => {
      ws.close();
      socketRef.current = null;
      broadcastRef.current?.close();
      broadcastRef.current = null;
    };
  }, [sessionId, token]);

  // Camera Scanner Loop
  useEffect(() => {
    if (!sessionId || !token || paused) return;
    let cancelled = false;
    let timer: number | undefined;

    async function start() {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('الكاميرا تتطلب اتصال HTTPS أو localhost في هذا المتصفح. يمكنك استخدام الرفع من صورة أو الإدخال اليدوي.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: selectedDeviceId ? { deviceId: { exact: selectedDeviceId } } : { facingMode: { ideal: 'environment' } },
        });
        if (cancelled) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        streamRef.current = stream;
        try {
          const all = await navigator.mediaDevices.enumerateDevices();
          setDevices(all.filter((d) => d.kind === 'videoinput'));
        } catch {
          // ignore
        }
        try {
          const track = stream.getVideoTracks()[0];
          const caps = track?.getCapabilities?.() as MediaTrackCapabilities & { torch?: boolean };
          setTorchSupported(Boolean(caps?.torch));
        } catch {
          setTorchSupported(false);
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const DetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts?: { formats: string[] }) => BarcodeDetectorLike;
          }
        ).BarcodeDetector;

        if (DetectorCtor && videoRef.current) {
          const detector = new DetectorCtor({
            formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
          });
          timer = window.setInterval(async () => {
            if (cancelled || !videoRef.current || videoRef.current.readyState < 2) return;
            try {
              const res = await detector.detect(videoRef.current);
              if (res[0]?.rawValue) {
                void transmitCode(res[0].rawValue);
              }
            } catch {
              // keep polling
            }
          }, 300);
        }

        if (videoRef.current) {
          const zxing = new BrowserMultiFormatReader();
          const controls = await zxing.decodeFromStream(stream, videoRef.current, (result) => {
            if (result?.getText()) {
              void transmitCode(result.getText(), String(result.getBarcodeFormat()));
            }
          });
          if (cancelled) controls.stop();
          else controlsRef.current = controls;
        }
      } catch (err) {
        setCameraError((err as Error)?.message || 'تعذر تشغيل كاميرا الهاتف');
      }
    }

    void start();

    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      controlsRef.current?.stop();
      controlsRef.current = null;
      streamRef.current?.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    };
  }, [sessionId, token, paused, selectedDeviceId, transmitCode]);

  const handlePairWithPin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPairError(null);
    const cleanPin = toLatinDigits(pinInput).replace(/\D/g, '').slice(0, 6);
    if (cleanPin.length !== 6) {
      setPairError('يرجى إدخال رمز PIN من 6 أرقام');
      return;
    }
    try {
      const resp = await fetch('/api/scanner/pair-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: cleanPin }),
      });
      const body = (await resp.json()) as { ok?: boolean; sessionId?: string; token?: string; error?: string };
      if (!resp.ok || !body.sessionId || !body.token) {
        setPairError(body.error || 'رمز غير صحيح أو منتهي الصلاحية');
        return;
      }
      setSessionId(body.sessionId);
      setToken(body.token);
    } catch {
      setPairError('تعذر الاتصال بالخادم');
    }
  };

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    try {
      const zxing = new BrowserMultiFormatReader();
      const res = await zxing.decodeFromImageUrl(url);
      if (res?.getText()) {
        await transmitCode(res.getText());
      } else {
        setCameraError('لم يتم العثور على باركود في الصورة');
      }
    } catch {
      setCameraError('تعذر قراءة الباركود من الصورة');
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  return (
    <div dir="rtl" className="min-h-screen bg-slate-950 text-slate-100 p-4 flex flex-col items-center">
      <div className="w-full max-w-md space-y-4">
        <div className="flex items-center justify-between bg-slate-900 border border-slate-800 rounded-xl px-4 py-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-teal-400" />
            <div>
              <h1 className="text-sm font-bold">SUPERMARKET OS — ماسح الهاتف</h1>
              <p className="text-[11px] text-slate-400">
                {sessionId ? (connected ? 'متصل مباشرة بالحاسوب' : 'متصل عبر HTTP') : 'بانتظار الربط بالحاسوب'}
              </p>
            </div>
          </div>
          {sessionId && (
            <div className="flex items-center gap-2">
              <Wifi className={`w-4 h-4 ${connected ? 'text-emerald-400' : 'text-amber-400'}`} />
              <button
                type="button"
                onClick={() => {
                  setSessionId('');
                  setToken('');
                }}
                className="rounded-lg border border-red-800 px-2.5 py-1 text-[11px] text-red-400 inline-flex items-center gap-1"
              >
                <Link2Off className="w-3 h-3" />
                <span>فصل</span>
              </button>
            </div>
          )}
        </div>

        {!sessionId || !token ? (
          <form onSubmit={handlePairWithPin} className="bg-slate-900 border border-slate-800 rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-bold text-center">إدخال رمز الربط (PIN) الظاهر على شاشة الحاسوب</h2>
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={pinInput}
              onChange={(e) => setPinInput(e.target.value)}
              placeholder="123456"
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-4 py-3 text-center text-2xl tracking-[0.35em] font-mono-tabular"
            />
            {pairError && (
              <div className="rounded-lg bg-red-950/60 border border-red-800 px-3 py-2 text-xs text-red-300">
                {pairError}
              </div>
            )}
            <button
              type="submit"
              className="w-full rounded-xl bg-teal-600 hover:bg-teal-500 py-3 text-sm font-bold text-white"
            >
              ربط الهاتف بالماسح
            </button>
          </form>
        ) : (
          <>
            <div className="relative overflow-hidden rounded-2xl bg-black border border-slate-800 aspect-[4/3] flex items-center justify-center">
              <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
              <div className="pointer-events-none absolute inset-6 border-2 border-teal-400/70 rounded-xl">
                <div className="absolute inset-x-4 top-1/2 h-0.5 bg-teal-400 shadow-[0_0_10px_#2dd4bf]" />
              </div>
              {paused && (
                <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-2">
                  <Camera className="w-8 h-8 text-slate-400" />
                  <button
                    type="button"
                    onClick={() => setPaused(false)}
                    className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-bold text-white"
                  >
                    استئناف المسح
                  </button>
                </div>
              )}
              {lastFlash && (
                <div className="absolute bottom-3 inset-x-4 rounded-lg bg-emerald-600/95 px-3 py-2 text-xs font-bold text-white flex items-center justify-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  <span className="font-mono-tabular">{lastFlash}</span>
                </div>
              )}
            </div>

            {cameraError && (
              <div className="rounded-lg bg-amber-950/50 border border-amber-800 px-3 py-2 text-xs text-amber-300">
                {cameraError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setContinuous((c) => !c)}
                className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold ${
                  continuous
                    ? 'bg-teal-950/60 border-teal-700 text-teal-300'
                    : 'bg-slate-900 border-slate-700 text-slate-300'
                }`}
              >
                {continuous ? 'مسح مستمر تلقائي' : 'لقطة واحدة لكل مسح'}
              </button>
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold inline-flex items-center gap-1"
              >
                {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span>{paused ? 'تشغيل' : 'إيقاف'}</span>
              </button>
              {torchSupported && (
                <button
                  type="button"
                  onClick={handleToggleTorch}
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    torchOn ? 'bg-amber-600 border-amber-400 text-white' : 'border-slate-700 bg-slate-900'
                  }`}
                >
                  <Flashlight className="w-4 h-4" />
                </button>
              )}
              {devices.length > 1 && (
                <button
                  type="button"
                  onClick={() => {
                    const idx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
                    const next = devices[(idx + 1) % devices.length];
                    if (next) setSelectedDeviceId(next.deviceId);
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs"
                >
                  <SwitchCamera className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs inline-flex items-center gap-1"
              >
                <ImageUp className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manualCode.trim()) {
                  void transmitCode(manualCode.trim(), 'MANUAL');
                  setManualCode('');
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="إرسال باركود أو QR يدوياً..."
                className="flex-1 rounded-xl bg-slate-900 border border-slate-700 px-3 py-2.5 text-sm font-mono-tabular"
              />
              <button
                type="submit"
                className="rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-bold text-white inline-flex items-center gap-1"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>

            {history.length > 0 && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-1.5 max-h-48 overflow-y-auto">
                <div className="text-[11px] font-semibold text-slate-400">سجل الإرسال الفوري</div>
                {history.map((h) => (
                  <div key={h.id} className="flex items-center justify-between text-xs border-b border-slate-800/70 pb-1">
                    <span className="font-mono-tabular font-semibold">{h.code}</span>
                    <div className="flex items-center gap-2 text-[10px]">
                      <span className="text-slate-400">{h.ts}</span>
                      <span className={h.ack ? 'text-emerald-400' : 'text-amber-400'}>
                        {h.ack ? 'تم التسليم' : 'قيد الإرسال'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <input ref={fileRef} type="file" accept="image/*" onChange={handleImageFile} className="hidden" />
          </>
        )}
      </div>
    </div>
  );
};
