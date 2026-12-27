import { jsPDF } from 'jspdf';
import { getElectronBridge, type PrinterDeviceInfo } from '../db/adapter';
import { escapeHtml, sanitizeHtmlFragment } from '../db/sanitize';
import { toLatinDigits } from '../domain/format';
import type { HardwareConfig, LocaleCode } from '../domain/types';
import { logAppError } from './errorLogService';

export interface PrintJobPayload {
  id?: string;
  title: string;
  kind: 'receipt' | 'label' | 'report';
  htmlBody: string;
  paperSize: '58mm' | '80mm' | 'A4' | '40x25mm' | '50x30mm' | 'A4_grid';
  marginsMm: number;
  copies: number;
  printerName?: string;
  dir: 'rtl' | 'ltr';
  lang: LocaleCode;
  pdfFallbackText?: string[];
  createdAt?: string;
}

export interface PrintResult {
  ok: boolean;
  mode: 'electron' | 'browser';
  error?: string;
}

export interface QueuedPrintJob extends PrintJobPayload {
  id: string;
  createdAt: string;
  lastError?: string;
}

const PRINT_QUEUE_KEY = 'supermarket_os_print_queue';
const queueListeners = new Set<() => void>();

function notifyQueueListeners(): void {
  for (const cb of queueListeners) {
    try {
      cb();
    } catch {
      // ignore
    }
  }
}

export function subscribePrintQueue(cb: () => void): () => void {
  queueListeners.add(cb);
  return () => queueListeners.delete(cb);
}

export function getPrintQueue(): QueuedPrintJob[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PRINT_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function enqueuePrintJob(job: PrintJobPayload, lastError?: string): QueuedPrintJob {
  const existing = getPrintQueue();
  const entry: QueuedPrintJob = {
    ...job,
    id: job.id || `pq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: job.createdAt || new Date().toISOString(),
    lastError,
  };
  const next = [entry, ...existing.filter((x) => x.id !== entry.id)].slice(0, 50);
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(PRINT_QUEUE_KEY, JSON.stringify(next));
  }
  notifyQueueListeners();
  return entry;
}

export function removePrintJob(jobId: string): void {
  if (typeof localStorage === 'undefined') return;
  const next = getPrintQueue().filter((x) => x.id !== jobId);
  localStorage.setItem(PRINT_QUEUE_KEY, JSON.stringify(next));
  notifyQueueListeners();
}

export function clearPrintQueue(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(PRINT_QUEUE_KEY);
  notifyQueueListeners();
}

export async function listAvailablePrinters(): Promise<PrinterDeviceInfo[]> {
  const bridge = getElectronBridge();
  if (bridge?.listPrinters) {
    try {
      const printers = await bridge.listPrinters();
      if (Array.isArray(printers) && printers.length > 0) {
        return printers;
      }
    } catch (err) {
      logAppError('printService.listAvailablePrinters', err);
    }
  }
  return [
    {
      name: '',
      displayName: 'System Default Printer (Browser Dialog)',
      description: 'Default OS Print Spooler / Save as PDF',
      isDefault: true,
    },
  ];
}

export function resolvePageSizeCss(paperSize: PrintJobPayload['paperSize']): string {
  switch (paperSize) {
    case '58mm':
      return '58mm auto';
    case '80mm':
      return '80mm auto';
    case '40x25mm':
      return '40mm 25mm';
    case '50x30mm':
      return '50mm 30mm';
    case 'A4':
    case 'A4_grid':
    default:
      return 'A4';
  }
}

export function buildFullPrintHtmlDocument(job: PrintJobPayload): string {
  const cleanBody = toLatinDigits(sanitizeHtmlFragment(job.htmlBody));
  const marginsMm = Number.isFinite(job.marginsMm) ? Math.max(0, Math.min(25, job.marginsMm)) : 4;
  const pageSizeCss = resolvePageSizeCss(job.paperSize);
  const copies = Math.max(1, Math.min(10, Math.round(job.copies || 1)));
  const repeatedBodies = Array.from({ length: copies })
    .map((_, idx) =>
      idx < copies - 1
        ? `<div class="print-copy page-break">${cleanBody}</div>`
        : `<div class="print-copy">${cleanBody}</div>`
    )
    .join('\n');

  return `<!doctype html>
<html dir="${job.dir}" lang="${job.lang}">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline';" />
    <title>${escapeHtml(toLatinDigits(job.title))}</title>
    <style>
      * { box-sizing: border-box; }
      body {
        font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif;
        margin: 0;
        padding: ${marginsMm}mm;
        color: #000;
        background: #fff;
        font-size: 12px;
        direction: ${job.dir};
      }
      table { width: 100%; border-collapse: collapse; margin-top: 8px; }
      th, td { border-bottom: 1px dashed #ccc; padding: 4px 2px; text-align: start; }
      .mono, .font-mono-tabular { font-family: 'IBM Plex Mono', monospace; }
      .page-break { page-break-after: always; break-after: page; }
      .label-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4mm; }
      .label-card { border: 1px solid #cbd5e1; border-radius: 4px; padding: 3mm; text-align: center; page-break-inside: avoid; }
      @page { size: ${pageSizeCss}; margin: ${marginsMm}mm; }
    </style>
  </head>
  <body>${repeatedBodies}</body>
</html>`;
}

export async function executePrintJob(job: PrintJobPayload): Promise<PrintResult> {
  const bridge = getElectronBridge();
  const cleanBody = toLatinDigits(sanitizeHtmlFragment(job.htmlBody));
  const pageSizeCss = resolvePageSizeCss(job.paperSize);
  const marginsMm = Number.isFinite(job.marginsMm) ? Math.max(0, Math.min(25, job.marginsMm)) : 4;
  const copies = Math.max(1, Math.min(10, Math.round(job.copies || 1)));

  if (bridge) {
    try {
      const res = await bridge.printHtmlSilent(cleanBody, job.printerName || undefined, {
        copies,
        pageSizeCss,
        marginsMm,
        dir: job.dir,
        lang: job.lang,
        title: toLatinDigits(job.title),
      });
      if (!res.ok) {
        const msg = res.error || 'Printer returned a failure status';
        logAppError('printService.electron', msg);
        return { ok: false, mode: 'electron', error: msg };
      }
      return { ok: true, mode: 'electron' };
    } catch (err) {
      const msg = (err as Error)?.message || 'Failed to communicate with desktop printer bridge';
      logAppError('printService.electron', err);
      return { ok: false, mode: 'electron', error: msg };
    }
  }

  // Browser iframe sandboxed print
  if (typeof document === 'undefined') {
    return { ok: false, mode: 'browser', error: 'Document context unavailable for printing' };
  }

  const fullDoc = buildFullPrintHtmlDocument(job);
  return await new Promise<PrintResult>((resolve) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-modals allow-same-origin');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.srcdoc = fullDoc;

      let settled = false;
      const cleanup = () => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
      };

      const finish = (res: PrintResult) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      iframe.onload = () => {
        try {
          const win = iframe.contentWindow;
          if (!win) {
            cleanup();
            finish({ ok: false, mode: 'browser', error: 'Print frame window unavailable' });
            return;
          }
          win.addEventListener(
            'afterprint',
            () => {
              cleanup();
              finish({ ok: true, mode: 'browser' });
            },
            { once: true }
          );
          win.focus();
          win.print();
          // Resolve after print dialog triggers cleanly if browser blocks afterprint in headless/modal mode
          setTimeout(() => {
            cleanup();
            finish({ ok: true, mode: 'browser' });
          }, 1200);
        } catch (err) {
          cleanup();
          const msg = (err as Error)?.message || 'Browser print invocation failed';
          logAppError('printService.browser', err);
          finish({ ok: false, mode: 'browser', error: msg });
        }
      };

      iframe.onerror = () => {
        cleanup();
        finish({ ok: false, mode: 'browser', error: 'Failed to load print preview document' });
      };

      document.body.appendChild(iframe);
    } catch (err) {
      const msg = (err as Error)?.message || 'Print initialization error';
      logAppError('printService.browser', err);
      resolve({ ok: false, mode: 'browser', error: msg });
    }
  });
}

/**
 * Exports a DOM element or print job to PDF cleanly with canvas rendering for Arabic/RTL fidelity.
 */
export async function exportJobToPdf(job: PrintJobPayload, sourceElement?: HTMLElement | null): Promise<void> {
  const widthMm =
    job.paperSize === '58mm'
      ? 58
      : job.paperSize === '80mm'
      ? 80
      : job.paperSize === '40x25mm'
      ? 40
      : job.paperSize === '50x30mm'
      ? 50
      : 210;

  // Attempt high-DPI SVG foreignObject -> Canvas -> PNG snapshot so Arabic/RTL & Barcodes render sharply
  if (sourceElement && typeof document !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    try {
      const rect = sourceElement.getBoundingClientRect();
      const targetW = Math.max(320, Math.round(rect.width || 340));
      const targetH = Math.max(240, Math.round(rect.height || 520));
      const cloned = sourceElement.cloneNode(true) as HTMLElement;
      cloned.style.width = `${targetW}px`;
      cloned.style.background = '#ffffff';
      cloned.style.color = '#0f172a';
      cloned.style.fontFamily = "'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif";
      cloned.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
      const serialized = new XMLSerializer().serializeToString(cloned);
      const svgStr = `<svg xmlns="http://www.w3.org/2000/svg" width="${targetW}" height="${targetH}"><foreignObject width="100%" height="100%">${serialized}</foreignObject></svg>`;
      const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgStr)}`;

      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const el = new Image();
        el.onload = () => res(el);
        el.onerror = rej;
        el.src = svgDataUrl;
      });

      const scale = 2;
      const canvas = document.createElement('canvas');
      canvas.width = targetW * scale;
      canvas.height = targetH * scale;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0);
        const pngData = canvas.toDataURL('image/png');
        const heightMm = Math.max(60, Math.round((targetH / targetW) * widthMm) + 12);
        const doc = new jsPDF({
          orientation: 'portrait',
          unit: 'mm',
          format: job.paperSize === 'A4' || job.paperSize === 'A4_grid' ? 'a4' : [widthMm, heightMm],
        });
        const margin = Math.max(2, Math.min(10, job.marginsMm || 3));
        const drawW = (job.paperSize === 'A4' || job.paperSize === 'A4_grid' ? 210 : widthMm) - margin * 2;
        const drawH = (targetH / targetW) * drawW;
        doc.addImage(pngData, 'PNG', margin, margin, drawW, drawH);
        doc.save(`${toLatinDigits(job.title).replace(/[^a-zA-Z0-9._-]+/g, '_')}.pdf`);
        return;
      }
    } catch {
      // Fall back to clean text PDF below if browser taints foreignObject canvas
    }
  }

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: job.paperSize === 'A4' || job.paperSize === 'A4_grid' ? 'a4' : [widthMm, 220],
  });
  let y = 10;
  doc.setFontSize(11);
  doc.text(toLatinDigits(job.title), 6, y);
  y += 6;
  doc.setFontSize(8);
  const lines = job.pdfFallbackText && job.pdfFallbackText.length > 0
    ? job.pdfFallbackText
    : [toLatinDigits(job.htmlBody.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400))];
  for (const line of lines) {
    if (y > 205) {
      doc.addPage();
      y = 10;
    }
    doc.text(toLatinDigits(line).slice(0, 90), 6, y);
    y += 4.5;
  }
  doc.save(`${toLatinDigits(job.title).replace(/[^a-zA-Z0-9._-]+/g, '_')}.pdf`);
}

export function defaultPrintConfigFromHardware(hw?: HardwareConfig | null) {
  return {
    receiptPrinterName: hw?.receiptPrinterName || '',
    labelPrinterName: hw?.labelPrinterName || hw?.receiptPrinterName || '',
    receiptPaperSize: hw?.receiptPaperSize || '80mm',
    receiptMarginsMm: hw?.receiptMarginsMm ?? 4,
    receiptCopies: hw?.receiptCopies ?? 1,
    labelPrinterSize: hw?.labelPrinterSize || '50x30mm',
    labelBarcodeSize: hw?.labelBarcodeSize || 'md',
    labelQrSize: hw?.labelQrSize || 'md',
  };
}
