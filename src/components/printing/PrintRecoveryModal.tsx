import React, { useEffect, useState } from 'react';
import { AlertTriangle, Clock, FileDown, Printer, RefreshCw, X } from 'lucide-react';
import type { PrinterDeviceInfo } from '../../db/adapter';
import { useTranslation } from '../../i18n/useTranslation';
import { useAppStore } from '../../store/useAppStore';
import {
  enqueuePrintJob,
  executePrintJob,
  exportJobToPdf,
  listAvailablePrinters,
  type PrintJobPayload,
} from '../../services/printService';

interface Props {
  open: boolean;
  job: PrintJobPayload | null;
  errorMessage: string | null;
  sourceElement?: HTMLElement | null;
  onClose: () => void;
  onPrinted?: () => void;
}

export const PrintRecoveryModal: React.FC<Props> = ({
  open,
  job,
  errorMessage,
  sourceElement,
  onClose,
  onPrinted,
}) => {
  const { locale, t } = useTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const [printers, setPrinters] = useState<PrinterDeviceInfo[]>([]);
  const [selectedPrinter, setSelectedPrinter] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [lastError, setLastError] = useState<string | null>(errorMessage);

  useEffect(() => {
    setLastError(errorMessage);
    if (job?.printerName) setSelectedPrinter(job.printerName);
  }, [errorMessage, job]);

  useEffect(() => {
    if (!open) return;
    listAvailablePrinters().then((list) => {
      setPrinters(list);
      if (!selectedPrinter && list[0]) setSelectedPrinter(list[0].name);
    });
  }, [open, selectedPrinter]);

  if (!open || !job) return null;

  const isAr = locale === 'ar';

  const handleRetry = async () => {
    setBusy(true);
    const res = await executePrintJob({ ...job, printerName: selectedPrinter });
    setBusy(false);
    if (res.ok) {
      showToast('success', isAr ? 'تم إرسال أمر الطباعة بنجاح' : 'Print job sent successfully');
      onPrinted?.();
      onClose();
    } else {
      setLastError(res.error || 'Print failed');
    }
  };

  const handleSavePdf = async () => {
    setBusy(true);
    try {
      await exportJobToPdf(job, sourceElement);
      showToast('success', isAr ? 'تم تصدير ملف PDF بنجاح' : 'PDF exported successfully');
      onClose();
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleQueueLater = () => {
    enqueuePrintJob({ ...job, printerName: selectedPrinter }, lastError || undefined);
    showToast(
      'info',
      isAr ? 'تم حفظ المستند في قائمة الانتظار للطباعة لاحقاً' : 'Saved to Print Later queue'
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4">
      <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/60 p-5 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 text-red-600 dark:text-red-400">
            <AlertTriangle className="w-5 h-5 shrink-0" />
            <div>
              <h3 className="text-sm font-bold">
                {isAr ? 'تعذر إتمام الطباعة' : 'Printing Failed or Printer Unavailable'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{job.title}</p>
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

        {lastError && (
          <div className="rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 p-3 text-xs text-red-700 dark:text-red-300">
            {lastError}
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
            {isAr ? 'اختيار طابعة أخرى' : 'Select Another Printer'}
          </label>
          <select
            value={selectedPrinter}
            onChange={(e) => setSelectedPrinter(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
          >
            {printers.map((p) => (
              <option key={p.name || 'default'} value={p.name}>
                {p.displayName} {p.isDefault ? '(Default)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={handleRetry}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg btn-theme-primary px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{isAr ? 'إعادة المحاولة' : 'Retry Print'}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleSavePdf}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <FileDown className="w-3.5 h-3.5" />
            <span>{isAr ? 'حفظ كملف PDF' : 'Save as PDF'}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleQueueLater}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/40"
          >
            <Clock className="w-3.5 h-3.5" />
            <span>{isAr ? 'طباعة لاحقاً (قائمة الانتظار)' : 'Print Later Queue'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Printer className="w-3.5 h-3.5 opacity-50" />
            <span>{t('cancel')}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
