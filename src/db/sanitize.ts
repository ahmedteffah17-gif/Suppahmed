const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively strips prototype-pollution keys (__proto__, constructor, prototype)
 * and builds clean plain objects.
 */
export function stripUnsafeKeys<T>(input: T): T {
  if (input === null || typeof input !== 'object') {
    return input;
  }
  if (Array.isArray(input)) {
    return input.map((item) => stripUnsafeKeys(item)) as unknown as T;
  }
  const out: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(input as Record<string, unknown>)) {
    if (UNSAFE_KEYS.has(key)) continue;
    out[key] = stripUnsafeKeys((input as Record<string, unknown>)[key]);
  }
  // Convert null-prototype dictionary to normal safe object preserving JSON behavior
  return { ...out } as T;
}

/**
 * Parses JSON safely without retaining prototype-pollution keys.
 */
export function safeJsonParse<T = unknown>(raw: string): T {
  const parsed = JSON.parse(raw, (key, value) => {
    if (UNSAFE_KEYS.has(key)) return undefined;
    return value;
  });
  return stripUnsafeKeys(parsed) as T;
}

/**
 * Escapes HTML special characters for safe text interpolation.
 */
export function escapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\//g, '&#x2F;');
}

/**
 * Removes executable tags, event handlers, and dangerous URI schemes from HTML fragments
 * before sandboxed receipt printing.
 */
export function sanitizeHtmlFragment(html: string): string {
  return String(html)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|applet|meta|link|base|form)\b[^>]*>([\s\S]*?<\/\1>)?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src|xlink:href)\s*=\s*(["'])\s*(?:javascript|vbscript|data:text\/html)[^"']*\2/gi, '$1="#"');
}

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Validates that an image data URL uses only raster PNG/JPEG/WEBP formats (blocks SVG/HTML scripts).
 */
export function isSafeImageDataUrl(dataUrl: string): boolean {
  if (typeof dataUrl !== 'string' || !dataUrl.trim()) return false;
  return SAFE_IMAGE_DATA_URL_RE.test(dataUrl.trim());
}

const ALLOWED_ATTACHMENT_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
  'text/plain',
  'text/csv',
]);

/**
 * Validates attachment MIME type and matching base64 data URL header; rejects SVG, HTML, and script payloads.
 */
export function isSafeAttachmentDataUrl(dataUrl: string, mimeType: string): boolean {
  if (!ALLOWED_ATTACHMENT_MIMES.has(mimeType)) return false;
  if (typeof dataUrl !== 'string') return false;
  const clean = dataUrl.trim();
  const prefix = `data:${mimeType};base64,`;
  const altJpgPrefix = mimeType === 'image/jpeg' ? 'data:image/jpg;base64,' : '';
  const hasPrefix =
    clean.toLowerCase().startsWith(prefix.toLowerCase()) ||
    (altJpgPrefix !== '' && clean.toLowerCase().startsWith(altJpgPrefix.toLowerCase()));
  if (!hasPrefix) return false;
  const base64Body = clean.slice(clean.indexOf(',') + 1);
  return /^[A-Za-z0-9+/=\s]+$/.test(base64Body);
}

/**
 * Neutralizes Excel formula injection (CSV/XLSX cells beginning with =, +, -, @, tab, or CR).
 */
export function sanitizeSpreadsheetCell(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^\s*[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * RFC-4180 compliant CSV parser handling quoted fields, embedded commas, escaped quotes, and UTF-8 BOM.
 */
export function parseCsvText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}
