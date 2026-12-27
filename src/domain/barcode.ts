/**
 * Computes EAN-13 check digit for a 12-digit numeric prefix.
 */
export function computeEan13CheckDigit(twelveDigits: string): string {
  const digits = twelveDigits.replace(/\D/g, '').slice(0, 12).padStart(12, '0');
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const n = Number(digits[i]);
    sum += i % 2 === 0 ? n : n * 3;
  }
  const mod = sum % 10;
  return String(mod === 0 ? 0 : 10 - mod);
}

export function validateEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  const expected = computeEan13CheckDigit(code.slice(0, 12));
  return code[12] === expected;
}

export function validateEan8(code: string): boolean {
  if (!/^\d{8}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    const n = Number(code[i]);
    sum += i % 2 === 0 ? n * 3 : n;
  }
  const check = (10 - (sum % 10)) % 10;
  return Number(code[7]) === check;
}

export function detectBarcodeFormat(code: string): 'EAN13' | 'EAN8' | 'UPC' | 'CODE128' | 'CODE39' {
  const trimmed = code.trim();
  if (/^\d{13}$/.test(trimmed) && validateEan13(trimmed)) return 'EAN13';
  if (/^\d{8}$/.test(trimmed) && validateEan8(trimmed)) return 'EAN8';
  if (/^\d{12}$/.test(trimmed)) return 'UPC';
  if (/^[0-9A-Z\-. $/+%]+$/.test(trimmed)) return 'CODE39';
  return 'CODE128';
}

/**
 * Generates an internal store EAN-13 barcode using the GS1 in-store prefix '200'.
 */
export function generateInternalEan13(seedNumber?: number): string {
  const rand = seedNumber ?? Math.floor(100000000 + Math.random() * 899999999);
  const body = `200${String(rand).slice(0, 9).padStart(9, '0')}`;
  return `${body}${computeEan13CheckDigit(body)}`;
}

export function generateInternalSku(prefix = 'SKU'): string {
  const num = Math.floor(100000 + Math.random() * 899999);
  return `${prefix}-${num}`;
}

export function buildProductQrPayload(product: { id: string; sku: string; primaryBarcode: string; name: string }): string {
  return JSON.stringify({
    app: 'SUPERMARKET_OS',
    id: product.id,
    sku: product.sku,
    barcode: product.primaryBarcode,
  });
}

export interface ScaleBarcodeParseResult {
  prefix: string;
  itemCode: string;
  weightKg: number;
  rawValue: number;
}

/**
 * Parses standard 13-digit in-store scale EAN-13 barcodes:
 * [2-digit prefix, e.g. '21'][5-digit item/PLU code][5-digit grams or value][1 check digit].
 * Example: 210010501250C -> prefix '21', itemCode '00105', weightKg 1.250
 */
export function parseScaleBarcode(code: string, scalePrefix = '21'): ScaleBarcodeParseResult | null {
  const clean = code.trim();
  const prefix = scalePrefix.trim() || '21';
  if (!/^\d{13}$/.test(clean)) return null;
  if (!clean.startsWith(prefix) || prefix.length !== 2) return null;
  if (!validateEan13(clean)) return null;

  const itemCode = clean.slice(2, 7);
  const rawValue = parseInt(clean.slice(7, 12), 10);
  if (!Number.isFinite(rawValue) || rawValue <= 0) return null;

  return {
    prefix,
    itemCode,
    weightKg: Number((rawValue / 1000).toFixed(3)),
    rawValue,
  };
}

export function generateScaleEan13(itemCode5Digits: string, weightKg: number, scalePrefix = '21'): string {
  const prefix = (scalePrefix.trim() || '21').slice(0, 2).padStart(2, '0');
  const item = itemCode5Digits.replace(/\D/g, '').slice(-5).padStart(5, '0');
  const grams = Math.max(1, Math.min(99999, Math.round(weightKg * 1000)));
  const gramsStr = String(grams).padStart(5, '0');
  const body12 = `${prefix}${item}${gramsStr}`;
  return `${body12}${computeEan13CheckDigit(body12)}`;
}

