import React, { useEffect, useRef, useState } from 'react';
import JsBarcode from 'jsbarcode';
import QRCode from 'qrcode';
import { detectBarcodeFormat } from '../../domain/barcode';

export async function generateQrDataUrl(value: string, size = 256): Promise<string> {
  if (!value) return '';
  return await QRCode.toDataURL(value, { width: size, margin: 1 });
}

export async function generateQrSvgString(value: string, size = 256): Promise<string> {
  if (!value) return '';
  return await QRCode.toString(value, { type: 'svg', width: size, margin: 1 });
}

export async function downloadQrPng(value: string, fileName = 'product-qr', size = 512): Promise<void> {
  const url = await generateQrDataUrl(value, size);
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileName.replace(/[^a-zA-Z0-9._-]+/g, '_')}.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function downloadQrSvg(value: string, fileName = 'product-qr', size = 512): Promise<void> {
  const svg = await generateQrSvgString(value, size);
  if (!svg) return;
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileName.replace(/[^a-zA-Z0-9._-]+/g, '_')}.svg`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function renderBarcodeSvgMarkup(value: string, height = 42, width = 1.6, displayValue = true): string {
  if (!value || typeof document === 'undefined') return '';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const fmt = detectBarcodeFormat(value);
  try {
    JsBarcode(svg, value, {
      format: fmt === 'EAN13' ? 'EAN13' : fmt === 'EAN8' ? 'EAN8' : fmt === 'UPC' ? 'UPC' : fmt === 'CODE39' ? 'CODE39' : 'CODE128',
      height,
      width,
      displayValue,
      fontSize: 11,
      margin: 4,
      background: '#ffffff',
      lineColor: '#0f172a',
    });
  } catch {
    try {
      JsBarcode(svg, value, {
        format: 'CODE128',
        height,
        width,
        displayValue,
        fontSize: 11,
        margin: 4,
      });
    } catch {
      return '';
    }
  }
  return svg.outerHTML;
}

interface BarcodeSvgProps {
  value: string;
  height?: number;
  width?: number;
  displayValue?: boolean;
}

export const BarcodeSvg: React.FC<BarcodeSvgProps> = ({
  value,
  height = 42,
  width = 1.6,
  displayValue = true,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!svgRef.current || !value) return;
    const fmt = detectBarcodeFormat(value);
    try {
      JsBarcode(svgRef.current, value, {
        format: fmt === 'EAN13' ? 'EAN13' : fmt === 'EAN8' ? 'EAN8' : fmt === 'UPC' ? 'UPC' : fmt === 'CODE39' ? 'CODE39' : 'CODE128',
        height,
        width,
        displayValue,
        fontSize: 11,
        margin: 4,
        background: '#ffffff',
        lineColor: '#0f172a',
      });
    } catch {
      try {
        JsBarcode(svgRef.current, value, {
          format: 'CODE128',
          height,
          width,
          displayValue,
          fontSize: 11,
          margin: 4,
        });
      } catch {
        // Invalid characters ignored safely
      }
    }
  }, [value, height, width, displayValue]);

  return <svg ref={svgRef} className="max-w-full bg-white rounded" />;
};

interface QrCodeImgProps {
  value: string;
  size?: number;
}

export const QrCodeImg: React.FC<QrCodeImgProps> = ({ value, size = 96 }) => {
  const [dataUrl, setDataUrl] = useState<string>('');

  useEffect(() => {
    if (!value) {
      setDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(value, { width: size, margin: 1 })
      .then((res) => {
        if (!cancelled) setDataUrl(res);
      })
      .catch(() => {
        if (!cancelled) setDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!dataUrl) return null;
  return <img src={dataUrl} alt="QR Code" width={size} height={size} className="rounded bg-white p-1 border border-slate-200" />;
};
