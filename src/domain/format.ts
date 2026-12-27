import type { LocaleCode } from './types';

const ARABIC_INDIC_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
  '٫': '.',
  '٬': ',',
};

/**
 * Normalizes any Eastern Arabic-Indic (٠-٩) or Persian (۰-۹) digits into strict
 * international Western Arabic numerals (0123456789).
 */
export function toLatinDigits(input: string | number | null | undefined): string {
  if (input === null || input === undefined) return '';
  return String(input).replace(/[٠-٩۰-۹٫٬]/g, (ch) => ARABIC_INDIC_MAP[ch] ?? ch);
}

export const normalizeDigits = toLatinDigits;

/**
 * Normalizes pasted or typed numeric input (including Arabic-Indic/Persian digits)
 * into clean Western decimal digits while optionally disallowing negative signs.
 */
export function normalizeNumericInput(input: string, allowDecimal = true): string {
  const latin = toLatinDigits(input).replace(/,/g, '.');
  let seenDot = false;
  let out = '';
  for (const ch of latin) {
    if (ch >= '0' && ch <= '9') {
      out += ch;
    } else if (allowDecimal && ch === '.' && !seenDot) {
      seenDot = true;
      out += '.';
    }
  }
  return out;
}

/**
 * Resolves an Intl locale tag guaranteed to use the Latin numbering system (`u-nu-latn`).
 */
export function resolveLatinIntlLocale(locale: LocaleCode = 'ar'): string {
  if (locale === 'fr') return 'fr-FR-u-nu-latn';
  if (locale === 'ar') return 'en-US-u-nu-latn';
  return 'en-US-u-nu-latn';
}

/**
 * Formats any number using strict international Western numerals (0123456789).
 */
export function formatNumber(
  value: number | string | null | undefined,
  options?: {
    decimals?: number;
    minDecimals?: number;
    maxDecimals?: number;
    useGrouping?: boolean;
    locale?: LocaleCode;
  }
): string {
  const numeric = typeof value === 'string' ? Number(toLatinDigits(value)) : Number(value ?? 0);
  if (!Number.isFinite(numeric)) return '0';

  const minDecimals = options?.minDecimals ?? options?.decimals ?? 0;
  const maxDecimals = options?.maxDecimals ?? options?.decimals ?? (Number.isInteger(numeric) ? 0 : 2);
  const safeMin = Math.max(0, Math.min(6, minDecimals));
  const safeMax = Math.max(safeMin, Math.min(6, maxDecimals));

  const formatted = new Intl.NumberFormat(resolveLatinIntlLocale(options?.locale ?? 'en'), {
    minimumFractionDigits: safeMin,
    maximumFractionDigits: safeMax,
    useGrouping: options?.useGrouping ?? true,
  }).format(numeric);

  return toLatinDigits(formatted);
}

/**
 * Formats a percentage using strict Western numerals (e.g., "19%" or "12.5%").
 */
export function formatPercent(value: number, decimals = 1, locale: LocaleCode = 'ar'): string {
  const n = Number.isFinite(value) ? value : 0;
  const isWhole = Math.abs(n - Math.round(n)) < 0.0001;
  const numStr = formatNumber(n, {
    minDecimals: isWhole ? 0 : decimals,
    maxDecimals: decimals,
    locale,
  });
  return `${numStr}%`;
}

export type DateFormatPattern = 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'MM/DD/YYYY';
export type TimeFormatPattern = '24h' | '12h';

/**
 * Formats an ISO date or timestamp string using strict Western numerals (0123456789).
 */
export function formatDate(
  iso?: string | null,
  pattern: DateFormatPattern = 'DD/MM/YYYY'
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return toLatinDigits(iso);
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = String(d.getFullYear());
  if (pattern === 'YYYY-MM-DD') return `${year}-${month}-${day}`;
  if (pattern === 'MM/DD/YYYY') return `${month}/${day}/${year}`;
  return `${day}/${month}/${year}`;
}

/**
 * Formats time-of-day using strict Western numerals (0123456789).
 */
export function formatTime(
  iso?: string | null,
  timeFormat: TimeFormatPattern = '24h'
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return toLatinDigits(iso);
  const hours24 = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, '0');
  if (timeFormat === '12h') {
    const suffix = hours24 >= 12 ? 'PM' : 'AM';
    const h12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
    return `${String(h12).padStart(2, '0')}:${minutes} ${suffix}`;
  }
  return `${String(hours24).padStart(2, '0')}:${minutes}`;
}

/**
 * Formats date and time together using strict Western numerals (0123456789).
 */
export function formatDateTime(
  iso?: string | null,
  datePattern: DateFormatPattern = 'DD/MM/YYYY',
  timeFormat: TimeFormatPattern = '24h'
): string {
  if (!iso) return '—';
  const datePart = formatDate(iso, datePattern);
  const timePart = formatTime(iso, timeFormat);
  if (datePart === '—') return '—';
  return `${datePart} ${timePart}`;
}
