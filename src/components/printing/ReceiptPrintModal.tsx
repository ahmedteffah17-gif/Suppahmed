import React, { useEffect, useRef, useState } from 'react';
import { Clock, FileDown, Printer, X } from 'lucide-react';
import type { PrinterDeviceInfo } from '../../db/adapter';
import { db } from '../../db/dexieDb';
import { isSafeImageDataUrl, sanitizeHtmlFragment } from '../../db/sanitize';
import { toLatinDigits } from '../../domain/format';
import type { HardwareConfig, Sale, SaleItem, StoreProfile } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import {
  defaultPrintConfigFromHardware,
  enqueuePrintJob,
  executePrintJob,
  exportJobToPdf,
  listAvailablePrinters,
  type PrintJobPayload,
} from '../../services/printService';
import { useAppStore } from '../../store/useAppStore';
import { BarcodeSvg, QrCodeImg } from '../barcode/BarcodeRenderer';
import { PrintRecoveryModal } from './PrintRecoveryModal';

interface Props {
  saleId: string | null;
  onClose: () => void;
}

export const ReceiptPrintModal: React.FC<Props> = ({ saleId, onClose }) => {
  const { t, locale, dir, money, num, fmtDateTime } = useTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const receiptAreaRef = useRef<HTMLDivElement>(null);

  const [sale, setSale] = useState<Sale | null>(null);
  const [items, setItems] = useState<SaleItem[]>([]);
  const [store, setStore] = useState<StoreProfile | null>(null);
  const [hw, setHw] = useState<HardwareConfig | null>(null);
  const [printers, setPrinters] = useState<PrinterDeviceInfo[]>([]);

  const [paperSize, setPaperSize] = useState<'58mm' | '80mm' | 'A4'>('80mm');
  const [printerName, setPrinterName] = useState<string>('');
  const [copies, setCopies] = useState<number>(1);
  const [marginsMm, setMarginsMm] = useState<number>(4);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [recoveryState, setRecoveryState] = useState<{ open: boolean; job: PrintJobPayload | null; error: string | null }>({
    open: false,
    job: null,
    error: null,
  });

  useEffect(() => {
    if (!saleId) return;
    let cancelled = false;
    setLoadError(null);
    Promise.all([
      db.sales.get(saleId),
      db.saleItems.where('saleId').equals(saleId).toArray(),
      db.stores.get('store_main'),
      db.hardwareConfigs.get('hw_default'),
      listAvailablePrinters(),
    ])
      .then(([s, si, st, hwRec, availablePrinters]) => {
        if (cancelled) return;
        setSale(s || null);
        setItems(si);
        setStore(st || null);
        setHw(hwRec || null);
        setPrinters(availablePrinters);
        const cfg = defaultPrintConfigFromHardware(hwRec);
        setPaperSize(cfg.receiptPaperSize);
        setPrinterName(cfg.receiptPrinterName);
        setCopies(cfg.receiptCopies);
        setMarginsMm(cfg.receiptMarginsMm);
      })
      .catch((err) => {
        if (!cancelled) setLoadError((err as Error)?.message || 'Failed to load receipt');
      });
    return () => {
      cancelled = true;
    };
  }, [saleId]);

  if (!saleId) return null;
  if (loadError) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
        <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-red-200 dark:border-red-800 p-5 space-y-3 text-xs">
          <p className="text-red-600 font-semibold">{loadError}</p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-1.5 font-semibold"
          >
            {t('close')}
          </button>
        </div>
      </div>
    );
  }
  if (!sale) return null;

  const buildJobPayload = (): PrintJobPayload => {
    const htmlBody = receiptAreaRef.current
      ? toLatinDigits(sanitizeHtmlFragment(receiptAreaRef.current.innerHTML))
      : `<h3>${toLatinDigits(sale.invoiceNumber)}</h3>`;
    const pdfFallbackText = [
      `${store?.name || 'SUPERMARKET OS'}`,
      `Invoice: ${sale.invoiceNumber}`,
      `Date: ${fmtDateTime(sale.createdAt)}`,
      `Cashier: ${sale.cashierNameSnapshot}`,
      ...items.map((item) => `${item.skuSnapshot} x${num(item.qty)} = ${num(item.lineTotalMinor / 100, 2)}`),
      `TOTAL: ${num(sale.totalMinor / 100, 2)} ${store?.currencyCode || 'DZD'}`,
    ];
    return {
      title: `Receipt-${sale.invoiceNumber}`,
      kind: 'receipt',
      htmlBody,
      paperSize,
      marginsMm,
      copies,
      printerName: printerName || hw?.receiptPrinterName,
      dir,
      lang: locale,
      pdfFallbackText,
    };
  };

  const handlePrint = async () => {
    const job = buildJobPayload();
    setPrinting(true);
    const res = await executePrintJob(job);
    setPrinting(false);
    if (!res.ok) {
      setRecoveryState({ open: true, job, error: res.error || 'Printer error' });
      return;
    }
    showToast('success', locale === 'ar' ? 'تم إرسال الوصل للطباعة' : 'Receipt sent to printer');
  };

  const handleExportPdf = async () => {
    const job = buildJobPayload();
    try {
      await exportJobToPdf(job, receiptAreaRef.current);
      showToast('success', locale === 'ar' ? 'تم حفظ ملف PDF' : 'PDF saved');
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleQueueLater = () => {
    const job = buildJobPayload();
    enqueuePrintJob(job);
    showToast('info', locale === 'ar' ? 'أُضيف الوصل إلى قائمة الطباعة لاحقاً' : 'Added to Print Later queue');
    onClose();
  };

  const widthClass = paperSize === '58mm' ? 'max-w-[240px]' : paperSize === '80mm' ? 'max-w-[330px]' : 'max-w-[680px]';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
      <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">{t('printReceipt')}</h3>
          <div className="flex flex-wrap items-center gap-2">
            {(['58mm', '80mm', 'A4'] as const).map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => setPaperSize(sz)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md border ${
                  paperSize === sz
                    ? 'btn-theme-primary border-theme-primary text-white'
                    : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                {sz}
              </button>
            ))}
            <button
              type="button"
              onClick={handleExportPdf}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={handleQueueLater}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-700 px-3 py-1.5 text-xs font-medium text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40"
            >
              <Clock className="w-3.5 h-3.5" />
              <span>{locale === 'ar' ? 'لاحقاً' : 'Queue'}</span>
            </button>
            <button
              type="button"
              disabled={printing}
              onClick={handlePrint}
              className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{printing ? t('processing') : t('printReceipt')}</span>
            </button>
            <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Printer & Copies Quick Bar */}
        <div className="flex flex-wrap items-center gap-3 text-xs bg-slate-50 dark:bg-slate-950 p-2.5 rounded-lg border border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-1.5 flex-1 min-w-[180px]">
            <span className="text-slate-500 whitespace-nowrap">{locale === 'ar' ? 'الطابعة:' : 'Printer:'}</span>
            <select
              value={printerName}
              onChange={(e) => setPrinterName(e.target.value)}
              className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
            >
              {printers.map((p) => (
                <option key={p.name || 'sys'} value={p.name}>
                  {p.displayName}
                </option>
              ))}
              {printerName && !printers.some((p) => p.name === printerName) && (
                <option value={printerName}>{printerName}</option>
              )}
            </select>
          </div>
          <label className="flex items-center gap-1.5">
            <span className="text-slate-500">{locale === 'ar' ? 'النسخ:' : 'Copies:'}</span>
            <input
              type="number"
              min={1}
              max={10}
              value={copies}
              onChange={(e) => setCopies(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
              className="w-14 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono-tabular text-center"
            />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-slate-500">{locale === 'ar' ? 'الهامش (مم):' : 'Margin (mm):'}</span>
            <input
              type="number"
              min={0}
              max={20}
              value={marginsMm}
              onChange={(e) => setMarginsMm(Math.max(0, Math.min(20, Number(e.target.value) || 0)))}
              className="w-14 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 font-mono-tabular text-center"
            />
          </label>
        </div>

        <div className="flex justify-center bg-slate-100 dark:bg-slate-950 p-4 rounded-lg max-h-[65vh] overflow-y-auto">
          <div
            ref={receiptAreaRef}
            id="receipt-print-area"
            style={{ padding: `${Math.max(8, marginsMm * 2)}px` }}
            className={`w-full ${widthClass} bg-white text-slate-900 rounded border border-slate-200 text-xs space-y-2.5`}
          >
            <div className="text-center space-y-1 border-b border-dashed border-slate-300 pb-2">
              {store?.logoDataUrl && isSafeImageDataUrl(store.logoDataUrl) && (
                <img src={store.logoDataUrl} alt="Store Logo" className="h-10 mx-auto object-contain" />
              )}
              <div className="text-sm font-bold">{store ? getLocalizedName(store, locale) : 'SUPERMARKET OS'}</div>
              <div className="text-[11px] text-slate-600">{toLatinDigits(store?.address || '')}</div>
              <div className="text-[11px] text-slate-600 font-mono-tabular">{toLatinDigits(store?.phone || '')}</div>
              {store?.receiptHeader && (
                <div className="text-[11px] text-slate-700 whitespace-pre-line pt-1">{store.receiptHeader}</div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1 text-[11px] border-b border-dashed border-slate-300 pb-2">
              <div className="font-mono-tabular">{toLatinDigits(sale.invoiceNumber)}</div>
              <div className="text-end font-mono-tabular">{fmtDateTime(sale.createdAt)}</div>
              <div>{t('customer')}: {sale.customerNameSnapshot}</div>
              <div className="text-end">{sale.cashierNameSnapshot}</div>
            </div>

            <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b border-slate-300 text-slate-600">
                  <th className="py-1 text-start">{t('navProducts')}</th>
                  <th className="py-1 text-center">{t('quantity')}</th>
                  <th className="py-1 text-end">{t('price')}</th>
                  <th className="py-1 text-end">{t('amount')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className="border-b border-dashed border-slate-200">
                    <td className="py-1">{item.productNameSnapshot}</td>
                    <td className="py-1 text-center font-mono-tabular">{num(item.qty)}</td>
                    <td className="py-1 text-end font-mono-tabular">{money(item.unitPriceMinor)}</td>
                    <td className="py-1 text-end font-mono-tabular font-semibold">{money(item.lineTotalMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="space-y-1 border-t border-slate-300 pt-2 text-[11px]">
              <div className="flex justify-between">
                <span>{t('subtotal')}</span>
                <span className="font-mono-tabular">{money(sale.subtotalMinor)}</span>
              </div>
              {(sale.itemDiscountMinor + sale.cartDiscountMinor + sale.promoDiscountMinor) > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>{t('discounts')}</span>
                  <span className="font-mono-tabular">
                    -{money(sale.itemDiscountMinor + sale.cartDiscountMinor + sale.promoDiscountMinor)}
                  </span>
                </div>
              )}
              {sale.taxMinor > 0 && (
                <div className="flex justify-between">
                  <span>{t('tax')}</span>
                  <span className="font-mono-tabular">{money(sale.taxMinor)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-bold border-t border-dashed border-slate-300 pt-1">
                <span>{t('grandTotal')}</span>
                <span className="font-mono-tabular">{money(sale.totalMinor)}</span>
              </div>
              <div className="flex justify-between">
                <span>{t('paidAmount')}</span>
                <span className="font-mono-tabular">{money(sale.paidMinor)}</span>
              </div>
              {sale.changeDueMinor > 0 && (
                <div className="flex justify-between">
                  <span>{t('changeDue')}</span>
                  <span className="font-mono-tabular">{money(sale.changeDueMinor)}</span>
                </div>
              )}
              {sale.creditDueMinor > 0 && (
                <div className="flex justify-between text-red-700 font-semibold">
                  <span>{t('creditRemaining')}</span>
                  <span className="font-mono-tabular">{money(sale.creditDueMinor)}</span>
                </div>
              )}
            </div>

            <div className="flex flex-col items-center gap-1 pt-2 border-t border-dashed border-slate-300">
              <BarcodeSvg value={sale.invoiceNumber} height={30} width={1.2} />
              <QrCodeImg value={JSON.stringify({ inv: sale.invoiceNumber, total: sale.totalMinor, date: sale.createdAt })} size={68} />
              {store?.invoiceFooter && (
                <p className="text-[10px] text-center text-slate-600 pt-1">{store.invoiceFooter}</p>
              )}
            </div>
          </div>
        </div>
      </div>

      <PrintRecoveryModal
        open={recoveryState.open}
        job={recoveryState.job}
        errorMessage={recoveryState.error}
        sourceElement={receiptAreaRef.current}
        onClose={() => setRecoveryState({ open: false, job: null, error: null })}
      />
    </div>
  );
};
