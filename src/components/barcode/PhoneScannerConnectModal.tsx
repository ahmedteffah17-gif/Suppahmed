import React, { useEffect, useState } from 'react';
import { Check, Copy, Link2Off, RefreshCw, Smartphone, Wifi, X } from 'lucide-react';
import { useTranslation } from '../../i18n/useTranslation';
import { useAppStore } from '../../store/useAppStore';
import {
  startRemotePairingSession,
  stopRemotePairingSession,
  useRemoteScannerState,
} from '../../services/remoteScannerService';
import { QrCodeImg } from './BarcodeRenderer';

interface Props {
  open: boolean;
  onClose: () => void;
}

export const PhoneScannerConnectModal: React.FC<Props> = ({ open, onClose }) => {
  const { locale, t } = useTranslation();
  const isAr = locale === 'ar';
  const showToast = useAppStore((s) => s.showToast);
  const scannerState = useRemoteScannerState();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [selectedOrigin, setSelectedOrigin] = useState<string>('');

  useEffect(() => {
    if (!open) return;
    if (!scannerState.session) {
      setBusy(true);
      startRemotePairingSession()
        .catch(() => undefined)
        .finally(() => setBusy(false));
    }
  }, [open, scannerState.session]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const current = window.location.origin;
    const lan = scannerState.session?.lanUrls || [];
    const isLocalhost = current.includes('localhost') || current.includes('127.0.0.1');
    if (isLocalhost && lan.length > 0) {
      setSelectedOrigin(lan[0]);
    } else if (!selectedOrigin) {
      setSelectedOrigin(current);
    }
  }, [scannerState.session, selectedOrigin]);

  if (!open) return null;

  const originCandidates = Array.from(
    new Set([
      ...(scannerState.session?.lanUrls || []),
      typeof window !== 'undefined' ? window.location.origin : '',
    ].filter(Boolean))
  );

  const activeOrigin = selectedOrigin || originCandidates[0] || '';
  const pairingUrl = scannerState.session
    ? `${activeOrigin}/?mode=mobile-scanner&sid=${encodeURIComponent(scannerState.session.sessionId)}&tok=${encodeURIComponent(scannerState.session.token)}`
    : '';

  const handleRegenerate = async () => {
    setBusy(true);
    try {
      await startRemotePairingSession();
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    await stopRemotePairingSession();
    setBusy(false);
    onClose();
  };

  const handleCopyUrl = async () => {
    if (!pairingUrl) return;
    try {
      await navigator.clipboard.writeText(pairingUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast('info', pairingUrl);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 overflow-y-auto">
      <div className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-5 h-5 text-teal-600" />
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {isAr ? 'استخدام الهاتف كقارئ باركود و QR لاسلكي' : 'Connect Phone as Wireless Scanner'}
              </h3>
              <p className="text-[11px] text-slate-500">
                {isAr
                  ? 'امسح رمز QR بكاميرا الهاتف لإرسال الباركود مباشرة إلى الحاسوب'
                  : 'Scan QR with phone camera to stream barcodes directly to desktop'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {scannerState.error && (
          <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 p-3 text-xs text-red-700 dark:text-red-300">
            {scannerState.error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
          <div className="flex flex-col items-center justify-center p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            {pairingUrl ? (
              <QrCodeImg value={pairingUrl} size={188} />
            ) : (
              <div className="w-[188px] h-[188px] flex items-center justify-center text-xs text-slate-400">
                {busy ? t('loading') : '—'}
              </div>
            )}
            <span className="text-[11px] text-slate-500 mt-2 text-center">
              {isAr ? 'امسح الكود بكاميرا الهاتف أو افتح الرابط' : 'Scan with phone camera or open link'}
            </span>
          </div>

          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">{isAr ? 'حالة الربط:' : 'Relay Status:'}</span>
                <span className={`font-semibold inline-flex items-center gap-1 ${scannerState.wsConnected ? 'text-emerald-600' : 'text-amber-600'}`}>
                  <Wifi className="w-3.5 h-3.5" />
                  {scannerState.wsConnected ? (isAr ? 'جاهز للاستقبال' : 'Ready') : (isAr ? 'بانتظار الاتصال' : 'Connecting')}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">{isAr ? 'الهواتف المتصلة:' : 'Connected Phones:'}</span>
                <span className="font-mono-tabular font-bold text-slate-900 dark:text-white">
                  {scannerState.connectedPhones}
                </span>
              </div>
              {scannerState.activeTargetLabel && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">{isAr ? 'الوجهة النشطة:' : 'Active Target:'}</span>
                  <span className="font-semibold text-teal-700 dark:text-teal-400">{scannerState.activeTargetLabel}</span>
                </div>
              )}
            </div>

            {scannerState.session && (
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 text-center">
                <div className="text-[11px] text-slate-500">
                  {isAr ? 'رمز الربط السريع (PIN)' : 'Manual Pairing PIN'}
                </div>
                <div className="text-2xl font-bold tracking-[0.25em] font-mono-tabular text-slate-900 dark:text-white mt-1">
                  {scannerState.session.pin}
                </div>
              </div>
            )}

            {originCandidates.length > 1 && (
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">
                  {isAr ? 'عنوان الشبكة المحلية للهاتف:' : 'Host Network URL for Phone:'}
                </label>
                <select
                  value={activeOrigin}
                  onChange={(e) => setSelectedOrigin(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono-tabular"
                >
                  {originCandidates.map((orig) => (
                    <option key={orig} value={orig}>
                      {orig}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={handleCopyUrl}
              disabled={!pairingUrl}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? (isAr ? 'تم نسخ الرابط' : 'Link Copied') : (isAr ? 'نسخ رابط ماسح الهاتف' : 'Copy Scanner Link')}</span>
            </button>
          </div>
        </div>

        {scannerState.lastScan && (
          <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs flex items-center justify-between">
            <span className="text-emerald-800 dark:text-emerald-300 font-medium">
              {isAr ? 'آخر مسح مستلم:' : 'Last Scan Received:'}
            </span>
            <span className="font-mono-tabular font-bold text-emerald-900 dark:text-emerald-200">
              {scannerState.lastScan.code}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
          <button
            type="button"
            disabled={busy}
            onClick={handleRegenerate}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{isAr ? 'توليد رمز ربط جديد' : 'New Pairing Code'}</span>
          </button>
          <div className="flex items-center gap-2">
            {scannerState.session && (
              <button
                type="button"
                disabled={busy}
                onClick={handleDisconnect}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-800 px-3 py-2 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
              >
                <Link2Off className="w-3.5 h-3.5" />
                <span>{isAr ? 'إلغاء الربط' : 'Disconnect'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg btn-theme-primary px-4 py-2 text-xs font-semibold text-white"
            >
              {t('close')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
