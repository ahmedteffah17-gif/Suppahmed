import { formatDate, formatDateTime, formatNumber, formatPercent, formatTime } from '../domain/format';
import { formatMoney } from '../domain/money';
import type { LocaleCode } from '../domain/types';
import { useAppStore } from '../store/useAppStore';
import { TRANSLATIONS } from './translations';

export function useTranslation() {
  const locale = useAppStore((s) => s.locale);
  const store = useAppStore((s) => s.storeProfile);

  const t = (key: string): string => {
    return TRANSLATIONS[locale]?.[key] || TRANSLATIONS.en[key] || key;
  };

  const money = (minor: number): string => {
    return formatMoney(
      minor,
      store?.currencySymbol || 'د.ج',
      store?.decimalPlaces ?? 2,
      locale
    );
  };

  const num = (value: number | string | null | undefined, decimals?: number): string => {
    return formatNumber(value, { decimals, locale });
  };

  const pct = (value: number, decimals = 1): string => {
    return formatPercent(value, decimals, locale);
  };

  const fmtDate = (iso?: string | null): string => {
    return formatDate(iso, store?.dateFormat || 'DD/MM/YYYY');
  };

  const fmtTime = (iso?: string | null): string => {
    return formatTime(iso, store?.timeFormat || '24h');
  };

  const fmtDateTime = (iso?: string | null): string => {
    return formatDateTime(iso, store?.dateFormat || 'DD/MM/YYYY', store?.timeFormat || '24h');
  };

  const isRtl = locale === 'ar';

  return {
    t,
    locale,
    isRtl,
    money,
    num,
    pct,
    fmtDate,
    fmtTime,
    fmtDateTime,
    dir: (isRtl ? 'rtl' : 'ltr') as 'rtl' | 'ltr',
  };
}

export function getLocalizedName(
  item: { name: string; nameAr?: string; nameFr?: string },
  locale: LocaleCode
): string {
  if (locale === 'ar') return item.nameAr || item.name;
  if (locale === 'fr') return item.nameFr || item.name;
  return item.name;
}
