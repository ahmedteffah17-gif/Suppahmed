import React, { useEffect, useRef, useState } from 'react';
import { BrowserMultiFormatReader, type IScannerControls } from '@zxing/browser';
import { Camera, Flashlight, ImageUp, RefreshCw, SwitchCamera, X } from 'lucide-react';
import { toLatinDigits } from '../../domain/format';
import { useTranslation } from '../../i18n/useTranslation';
import { playScanConfirmationBeep } from '../../services/remoteScannerService';

interface Props {
  open: boolean;
  onClose: () => void;
  onDetected?: (code: string) => void;
  mode?: 'scan' | 'photo';
  onPhotoCaptured?: (dataUrl: string) => void;
  title?: string;
}

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement | HTMLImageElement) => Promise<Array<{ rawValue: string }>>;
}

export const CameraScannerModal: React.FC<Props> = ({
  open,
  onClose,
  onDetected,
  mode = 'scan',
  onPhotoCaptured,
  title,
}) => {
  const { t, locale } = useTranslation();
  const isAr = locale === 'ar';
  const videoRef = useRef<HTMLVideoElement>(null);
  const onCloseRef = useRef(onClose);
  const onDetectedRef = useRef(onDetected);
  const zxingControlsRef = useRef<IScannerControls | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [error, setError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState('');
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [engineLabel, setEngineLabel] = useState<string>('ZXing / Native');
  const [restartNonce, setRestartNonce] = useState(0);

  useEffect(() => {
    onCloseRef.current = onClose;
    onDetectedRef.current = onDetected;
  }, [onClose, onDetected]);

  useEffect(() => {
    if (!open) return;
    let timer: number | undefined;
    let cancelled = false;
    let handled = false;

    const deliverResult = (raw: string) => {
      if (handled || cancelled) return;
      const clean = toLatinDigits(raw).trim();
      if (!clean) return;
      handled = true;
      playScanConfirmationBeep();
      onDetectedRef.current?.(clean);
      onCloseRef.current();
    };

    async function startCamera() {
      setError(null);
      setTorchOn(false);
      setTorchSupported(false);

      if (!navigator.mediaDevices?.getUserMedia) {
        setError(
          isAr
            ? 'الوصول إلى الكاميرا غير متاح في هذا المتصفح (يتطلب HTTPS أو localhost). يمكنك إدخال الرمز يدوياً أو رفع صورة.'
            : 'Camera access unavailable in this context (requires HTTPS or localhost). Enter code manually or upload an image.'
        );
        return;
      }

      try {
        const videoConstraints: MediaTrackConstraints = selectedDeviceId
          ? { deviceId: { exact: selectedDeviceId } }
          : { facingMode: { ideal: 'environment' } };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
        });
        if (cancelled) {
          stream.getTracks().forEach((tr) => tr.stop());
          return;
        }
        streamRef.current = stream;

        // Enumerate cameras once permission is granted
        try {
          const allDevs = await navigator.mediaDevices.enumerateDevices();
          const videoDevs = allDevs.filter((d) => d.kind === 'videoinput');
          setDevices(videoDevs);
          if (!selectedDeviceId && videoDevs[0]) {
            const activeTrack = stream.getVideoTracks()[0];
            const activeId = activeTrack?.getSettings?.().deviceId;
            if (activeId) setSelectedDeviceId(activeId);
          }
        } catch {
          // ignore device enumeration errors
        }

        // Check torch capability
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

        if (mode === 'photo') {
          setEngineLabel(isAr ? 'كاميرا التصوير المباشر' : 'Camera Photo Mode');
          return;
        }

        // Engine 1: Native BarcodeDetector (Chromium/Android) + Engine 2: @zxing/browser fallback (Safari/iOS/Firefox/All)
        const DetectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts?: { formats: string[] }) => BarcodeDetectorLike;
          }
        ).BarcodeDetector;

        if (DetectorCtor && videoRef.current) {
          setEngineLabel('BarcodeDetector + ZXing');
          const detector = new DetectorCtor({
            formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'],
          });
          timer = window.setInterval(async () => {
            if (handled || cancelled || !videoRef.current || videoRef.current.readyState < 2) return;
            try {
              const results = await detector.detect(videoRef.current);
              if (results.length > 0 && results[0].rawValue) {
                deliverResult(results[0].rawValue);
              }
            } catch {
              // Keep polling
            }
          }, 300);
        }

        // Always start @zxing/browser continuous reader on the same stream for universal Safari/iOS/Desktop support
        if (videoRef.current) {
          if (!DetectorCtor) {
            setEngineLabel('ZXing Universal');
          }
          try {
            const reader = new BrowserMultiFormatReader();
            const controls = await reader.decodeFromStream(stream, videoRef.current, (result) => {
              if (result && result.getText()) {
                deliverResult(result.getText());
              }
            });
            if (cancelled) {
              controls.stop();
            } else {
              zxingControlsRef.current = controls;
            }
          } catch (zxErr) {
            if (!DetectorCtor) {
              setError((zxErr as Error)?.message || 'Scanner initialization error');
            }
          }
        }
      } catch (err) {
        setError(
          (err as Error).message ||
            (isAr ? 'تعذر تشغيل الكاميرا. تحقق من الأذونات أو ارفع صورة.' : 'Could not access camera. Check permissions or upload an image.')
        );
      }
    }

    void startCamera();

    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      if (zxingControlsRef.current) {
        try {
          zxingControlsRef.current.stop();
        } catch {
          // ignore
        }
        zxingControlsRef.current = null;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((tr) => tr.stop());
        streamRef.current = null;
      }
    };
  }, [open, selectedDeviceId, mode, restartNonce, isAr]);

  const handleToggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Fallback via ZXing controls if available
      try {
        await zxingControlsRef.current?.switchTorch?.(next);
        setTorchOn(next);
      } catch {
        setTorchSupported(false);
      }
    }
  };

  const handleSwitchCamera = () => {
    if (devices.length <= 1) {
      setRestartNonce((n) => n + 1);
      return;
    }
    const idx = devices.findIndex((d) => d.deviceId === selectedDeviceId);
    const next = devices[(idx + 1) % devices.length];
    if (next) setSelectedDeviceId(next.deviceId);
  };

  const handleCapturePhoto = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const maxW = 640;
    const scale = Math.min(1, maxW / video.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    onPhotoCaptured?.(dataUrl);
    onClose();
  };

  const handleImageFileScan = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);

    if (mode === 'photo') {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          onPhotoCaptured?.(reader.result);
          onClose();
        }
      };
      reader.readAsDataURL(file);
      return;
    }

    const objUrl = URL.createObjectURL(file);
    try {
      const zxing = new BrowserMultiFormatReader();
      const res = await zxing.decodeFromImageUrl(objUrl);
      if (res?.getText()) {
        playScanConfirmationBeep();
        onDetectedRef.current?.(toLatinDigits(res.getText()).trim());
        onCloseRef.current();
        return;
      }
      setError(isAr ? 'لم يتم العثور على باركود أو QR واضح في الصورة' : 'No readable barcode or QR found in image.');
    } catch {
      setError(isAr ? 'تعذر قراءة الباركود أو QR من هذه الصورة' : 'Could not decode barcode/QR from this image.');
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Camera className="w-5 h-5 text-teal-600" />
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {title || (mode === 'photo' ? (isAr ? 'التقاط صورة المنتج' : 'Capture Product Photo') : `${t('barcode')} / QR`)}
              </h3>
              <p className="text-[11px] text-slate-500">{engineLabel}</p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {torchSupported && (
              <button
                type="button"
                onClick={handleToggleTorch}
                title={isAr ? 'تشغيل/إطفاء الفلاش' : 'Toggle Flash'}
                className={`p-1.5 rounded-lg border text-xs ${
                  torchOn
                    ? 'bg-amber-100 border-amber-400 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                <Flashlight className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={handleSwitchCamera}
              title={isAr ? 'تبديل الكاميرا' : 'Switch Camera'}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <SwitchCamera className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setRestartNonce((n) => n + 1)}
              title={isAr ? 'إعادة تشغيل الكاميرا' : 'Restart Camera'}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-lg bg-slate-950 aspect-video flex items-center justify-center">
          <video ref={videoRef} className="w-full h-full object-cover" muted playsInline />
          {mode === 'scan' && (
            <div className="pointer-events-none absolute inset-6 border-2 border-teal-400/70 rounded-lg">
              <div className="absolute inset-x-4 top-1/2 h-0.5 bg-teal-400/90 shadow-[0_0_8px_#2dd4bf]" />
            </div>
          )}
        </div>

        {devices.length > 1 && (
          <select
            value={selectedDeviceId}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
          >
            {devices.map((d, idx) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Camera ${idx + 1}`}
              </option>
            ))}
          </select>
        )}

        {error && (
          <p className="text-xs text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-lg p-2.5">
            {error}
          </p>
        )}

        {mode === 'photo' ? (
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleCapturePhoto}
              className="flex-1 rounded-lg btn-theme-primary py-2.5 text-sm font-semibold text-white inline-flex items-center justify-center gap-2"
            >
              <Camera className="w-4 h-4" />
              <span>{isAr ? 'التقاط وحفظ الصورة' : 'Capture Photo'}</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium inline-flex items-center gap-1.5"
            >
              <ImageUp className="w-4 h-4" />
              <span>{isAr ? 'ملف' : 'File'}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ImageUp className="w-3.5 h-3.5" />
                <span>{isAr ? 'قراءة من صورة باركود/QR' : 'Scan from Image File'}</span>
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manualCode.trim()) {
                  onDetected?.(toLatinDigits(manualCode).trim());
                  setManualCode('');
                  onClose();
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={manualCode}
                onChange={(e) => setManualCode(e.target.value)}
                placeholder="6130111000016 / QR..."
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-tabular"
              />
              <button
                type="submit"
                className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
              >
                OK
              </button>
            </form>
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          onChange={handleImageFileScan}
          className="hidden"
        />
      </div>
    </div>
  );
};
