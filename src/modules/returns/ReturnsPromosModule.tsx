import React, { useMemo, useState } from 'react';
import { Ban, Edit3, Eye, Percent, Printer, RotateCcw, Search, Trash2 } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PaginationControls } from '../../components/common/PaginationControls';
import { ReceiptPrintModal } from '../../components/printing/ReceiptPrintModal';
import { db } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import { fromMinor, toMinor } from '../../domain/money';
import type { Promotion, PromotionType, ReturnCondition, ReturnItem, ReturnRecord, Sale, SaleItem, SaleStatus } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import { voidSale } from '../../services/posService';
import { deletePromotion, processCustomerReturn, savePromotion } from '../../services/returnsStocktakeService';
import { useAppStore } from '../../store/useAppStore';

export const ReturnsPromosModule: React.FC = () => {
  const { t, locale, money, num, pct, fmtDate, fmtDateTime } = useTranslation();
  const { session, showToast } = useAppStore();

  const [tab, setTab] = useState<'returns' | 'promos'>('returns');
  const [printSaleId, setPrintSaleId] = useState<string | null>(null);
  const [detailSale, setDetailSale] = useState<Sale | null>(null);
  const [detailReturn, setDetailReturn] = useState<ReturnRecord | null>(null);
  const [returnSale, setReturnSale] = useState<Sale | null>(null);
  const [returnQuantities, setReturnQuantities] = useState<Record<string, number>>({});
  const [returnCondition, setReturnCondition] = useState<ReturnCondition>('resalable');
  const [refundMethod, setRefundMethod] = useState<'cash' | 'debt_reduction' | 'store_credit'>('cash');
  const [returnRegId, setReturnRegId] = useState('');
  const [returnReason, setReturnReason] = useState('');
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [confirmVoidOpen, setConfirmVoidOpen] = useState(false);

  // Processed Returns Search & Pagination
  const [returnSearch, setReturnSearch] = useState('');
  const [returnPage, setReturnPage] = useState(1);
  const [returnPageSize, setReturnPageSize] = useState(8);

  // Invoice Search / Filter / Sort / Pagination
  const [saleSearch, setSaleSearch] = useState('');
  const [saleStatusFilter, setSaleStatusFilter] = useState<'all' | SaleStatus>('all');
  const [saleSort, setSaleSort] = useState<'date_desc' | 'date_asc' | 'total_desc'>('date_desc');
  const [salePage, setSalePage] = useState(1);
  const [salePageSize, setSalePageSize] = useState(10);

  // Promotion Editor State
  const [editingPromoId, setEditingPromoId] = useState<string | null>(null);
  const [promoName, setPromoName] = useState('');
  const [promoType, setPromoType] = useState<PromotionType>('percentage');
  const [promoPct, setPromoPct] = useState('10');
  const [promoMinQty, setPromoMinQty] = useState('1');
  const [promoMinPurchaseMajor, setPromoMinPurchaseMajor] = useState('5000');
  const [promoCategoryId, setPromoCategoryId] = useState('');
  const [promoEndDate, setPromoEndDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const [confirmDeletePromo, setConfirmDeletePromo] = useState<Promotion | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const allSales = useLiveQuery(() => db.sales.orderBy('createdAt').reverse().filter((s) => s.status !== 'suspended').toArray(), []) || [];
  const activeSaleId = returnSale?.id || detailSale?.id || '';
  const saleItems = useLiveQuery(
    () => (activeSaleId ? db.saleItems.where('saleId').equals(activeSaleId).toArray() : Promise.resolve([] as SaleItem[])),
    [activeSaleId]
  ) || [];
  const returns = useLiveQuery(() => db.returns.orderBy('createdAt').reverse().toArray(), []) || [];
  const detailReturnItems = useLiveQuery(
    () =>
      detailReturn
        ? db.returnItems.where('returnId').equals(detailReturn.id).toArray()
        : Promise.resolve([] as ReturnItem[]),
    [detailReturn?.id]
  ) || [];
  const promos = useLiveQuery(() => db.promotions.toArray(), []) || [];
  const categories = useLiveQuery(() => db.categories.filter((c) => c.isActive).toArray(), []) || [];
  const registers = useLiveQuery(() => db.cashRegisters.filter((r) => r.isActive).toArray(), []) || [];

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const filteredSales = useMemo(() => {
    const q = saleSearch.trim().toLowerCase();
    const list = allSales.filter((s) => {
      if (saleStatusFilter !== 'all' && s.status !== saleStatusFilter) return false;
      if (!q) return true;
      return (
        s.invoiceNumber.toLowerCase().includes(q) ||
        s.customerNameSnapshot.toLowerCase().includes(q) ||
        s.cashierNameSnapshot.toLowerCase().includes(q)
      );
    });
    list.sort((a, b) => {
      if (saleSort === 'date_asc') return a.createdAt.localeCompare(b.createdAt);
      if (saleSort === 'total_desc') return b.totalMinor - a.totalMinor;
      return b.createdAt.localeCompare(a.createdAt);
    });
    return list;
  }, [allSales, saleSearch, saleStatusFilter, saleSort]);

  const pagedSales = useMemo(() => {
    const start = (salePage - 1) * salePageSize;
    return filteredSales.slice(start, start + salePageSize);
  }, [filteredSales, salePage, salePageSize]);

  const filteredReturns = useMemo(() => {
    const q = returnSearch.trim().toLowerCase();
    if (!q) return returns;
    return returns.filter(
      (r) =>
        r.returnNumber.toLowerCase().includes(q) ||
        r.originalNumber.toLowerCase().includes(q) ||
        r.reason.toLowerCase().includes(q)
    );
  }, [returns, returnSearch]);

  const pagedReturns = useMemo(() => {
    const start = (returnPage - 1) * returnPageSize;
    return filteredReturns.slice(start, start + returnPageSize);
  }, [filteredReturns, returnPage, returnPageSize]);

  const { totalReturnQty, estimatedRefundMinor } = useMemo(() => {
    let qtySum = 0;
    let refundSum = 0;
    for (const si of saleItems) {
      const maxRet = Math.max(0, Number((si.qty - si.returnedQty).toFixed(2)));
      const q = Math.min(maxRet, Math.max(0, Number(returnQuantities[si.id] || 0)));
      if (q > 0) {
        qtySum += q;
        refundSum += Math.round((si.lineTotalMinor / (si.qty || 1)) * q);
      }
    }
    return { totalReturnQty: qtySum, estimatedRefundMinor: refundSum };
  }, [saleItems, returnQuantities]);

  const saleStatusLabel = (st: SaleStatus) => {
    const map: Record<SaleStatus, Record<string, string>> = {
      completed: { ar: 'مكتملة', fr: 'Complétée', en: 'Completed' },
      suspended: { ar: 'معلقة', fr: 'Suspendue', en: 'Suspended' },
      partial_return: { ar: 'مرتجع جزئي', fr: 'Retour partiel', en: 'Partial Return' },
      returned: { ar: 'مرتجعة', fr: 'Retournée', en: 'Returned' },
      voided: { ar: 'ملغاة', fr: 'Annulée', en: 'Voided' },
    };
    return map[st]?.[locale] || st;
  };

  const returnTypeLabel = (rt: ReturnRecord['returnType']) => {
    if (rt === 'customer') return locale === 'ar' ? 'عميل' : locale === 'fr' ? 'Client' : 'Customer';
    return locale === 'ar' ? 'مورد' : locale === 'fr' ? 'Fournisseur' : 'Supplier';
  };

  const promoTypeLabel = (pt: PromotionType) => {
    const map: Record<PromotionType, string> = {
      percentage: locale === 'ar' ? 'نسبة مئوية (%)' : locale === 'fr' ? 'Pourcentage (%)' : 'Percentage (%)',
      fixed: locale === 'ar' ? 'مبلغ ثابت' : locale === 'fr' ? 'Montant fixe' : 'Fixed Amount',
      bogo: 'BOGO (1 + 1)',
      buy_x_get_y: '2 + 1',
      bundle: locale === 'ar' ? 'باقة مجمعة' : locale === 'fr' ? 'Pack / Lot' : 'Bundle',
      quantity_tier: locale === 'ar' ? 'تخفيض الكميات' : locale === 'fr' ? 'Palier quantité' : 'Quantity Tier',
      min_purchase: locale === 'ar' ? 'خصم الحد الأدنى' : locale === 'fr' ? 'Seuil facture' : 'Minimum Spend',
    };
    return map[pt] || pt;
  };

  const refundMethodLabel = (rm: ReturnRecord['refundMethod']) => {
    if (rm === 'cash') return t('cash');
    if (rm === 'debt_reduction') return locale === 'ar' ? 'خصم من دين العميل' : locale === 'fr' ? 'Déduction créance' : 'Debt Reduction';
    if (rm === 'store_credit') return t('storeCredit');
    return t('supplier');
  };

  const resetPromoForm = () => {
    setEditingPromoId(null);
    setPromoName('');
    setPromoType('percentage');
    setPromoPct('10');
    setPromoMinQty('1');
    setPromoMinPurchaseMajor('5000');
    setPromoCategoryId('');
  };

  const loadPromoForEdit = (p: Promotion) => {
    setEditingPromoId(p.id);
    setPromoName(p.name);
    setPromoType(p.type);
    setPromoPct(
      p.type === 'fixed'
        ? String(fromMinor(p.discountFixedMinor || 0))
        : String(p.discountPercent ?? 10)
    );
    setPromoMinQty(String(p.minQty || 1));
    setPromoMinPurchaseMajor(String(fromMinor(p.minPurchaseMinor || toMinor(5000))));
    setPromoCategoryId(p.eligibleCategoryIds?.[0] || '');
    setPromoEndDate(p.endDate || new Date().toISOString().slice(0, 10));
  };

  const handleConfirmReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !returnSale) return;
    try {
      const items = Object.entries(returnQuantities)
        .filter(([, qty]) => qty > 0)
        .map(([saleItemId, qty]) => ({ saleItemId, qty, condition: returnCondition }));
      if (items.length === 0) {
        showToast(
          'error',
          locale === 'ar' ? 'يرجى تحديد كمية واحدة على الأقل للإرجاع' : locale === 'fr' ? 'Sélectionnez au moins une quantité à retourner' : 'Please select at least one item quantity to return'
        );
        return;
      }
      const targetRegId = returnRegId || registers[0]?.id || '';
      if (refundMethod === 'cash' && !targetRegId) {
        showToast('error', locale === 'ar' ? 'لا يوجد صندوق نشط متاح' : 'No active cash register available');
        return;
      }
      const openShift =
        refundMethod === 'cash'
          ? await db.cashShifts
              .where('cashRegisterId')
              .equals(targetRegId)
              .filter((s) => s.status === 'open')
              .first()
          : undefined;
      const rec = await processCustomerReturn(session, {
        saleId: returnSale.id,
        refundMethod,
        cashRegisterId: refundMethod === 'cash' ? targetRegId : undefined,
        shiftId: openShift?.id,
        reason: returnReason || t('navReturnsPromos'),
        items,
      });
      setReturnSale(null);
      setReturnQuantities({});
      setReturnReason('');
      showToast('success', `${toLatinDigits(rec.returnNumber)} — ${money(rec.totalRefundMinor)}`);
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const executeVoidSale = async () => {
    if (!session || !voidTarget) return;
    setConfirmBusy(true);
    try {
      await voidSale(session, voidTarget.id, voidReason || t('voidSale'));
      showToast('info', `${toLatinDigits(voidTarget.invoiceNumber)}: ${t('voidSale')}`);
      setConfirmVoidOpen(false);
      setVoidTarget(null);
      setVoidReason('');
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeletePromo = async () => {
    if (!session || !confirmDeletePromo) return;
    setConfirmBusy(true);
    try {
      await deletePromotion(session, confirmDeletePromo.id);
      if (editingPromoId === confirmDeletePromo.id) resetPromoForm();
      showToast('success', t('delete'));
      setConfirmDeletePromo(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const returnsTabLabel = locale === 'ar' ? 'الفواتير والمرتجعات' : locale === 'fr' ? 'Factures & Retours' : 'Invoices & Returns';
  const promosTabLabel = locale === 'ar' ? 'العروض والخصومات' : locale === 'fr' ? 'Promotions' : 'Promotions';
  const returnActionLabel = locale === 'ar' ? 'إرجاع' : locale === 'fr' ? 'Retourner' : 'Return';
  const approvedReturnsTitle = locale === 'ar' ? 'سجل المرتجعات المعتمدة' : locale === 'fr' ? 'Historique des retours' : 'Processed Returns';

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl w-fit">
        <button
          type="button"
          onClick={() => setTab('returns')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === 'returns' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'}`}
        >
          {returnsTabLabel}
        </button>
        <button
          type="button"
          onClick={() => setTab('promos')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === 'promos' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'}`}
        >
          {promosTabLabel}
        </button>
      </div>

      {tab === 'returns' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <div className="sm:col-span-5 relative">
                <Search className="w-4 h-4 text-slate-400 absolute top-2.5 start-3" />
                <input
                  type="text"
                  value={saleSearch}
                  onChange={(e) => {
                    setSaleSearch(e.target.value);
                    setSalePage(1);
                  }}
                  placeholder={`${t('search')} (#, ${t('customer')})...`}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-9 pe-3 py-2 text-xs"
                />
              </div>
              <select
                value={saleStatusFilter}
                onChange={(e) => {
                  setSaleStatusFilter(e.target.value as 'all' | SaleStatus);
                  setSalePage(1);
                }}
                className="sm:col-span-4 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              >
                <option value="all">{t('allStatuses')}</option>
                {(['completed', 'partial_return', 'returned', 'voided'] as SaleStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {saleStatusLabel(st)}
                  </option>
                ))}
              </select>
              <select
                value={saleSort}
                onChange={(e) => setSaleSort(e.target.value as 'date_desc' | 'date_asc' | 'total_desc')}
                className="sm:col-span-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-xs"
              >
                <option value="date_desc">{t('sortDateDesc')}</option>
                <option value="date_asc">{t('sortDateAsc')}</option>
                <option value="total_desc">{t('sortPriceDesc')}</option>
              </select>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">#</th>
                    <th className="py-2 text-start">{t('customer')}</th>
                    <th className="py-2 text-start">{t('date')}</th>
                    <th className="py-2 text-start">{t('status')}</th>
                    <th className="py-2 text-end">{t('grandTotal')}</th>
                    <th className="py-2 text-end">{t('actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {pagedSales.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        {t('noData')}
                      </td>
                    </tr>
                  ) : (
                    pagedSales.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(s.invoiceNumber)}</td>
                        <td className="py-2">{s.customerNameSnapshot}</td>
                        <td className="py-2 font-mono-tabular text-slate-500">{fmtDate(s.createdAt)}</td>
                        <td className="py-2">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                              s.status === 'completed'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : s.status === 'voided'
                                  ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                                  : 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                            }`}
                          >
                            {saleStatusLabel(s.status)}
                          </span>
                        </td>
                        <td className="py-2 text-end font-mono-tabular font-semibold">{money(s.totalMinor)}</td>
                        <td className="py-2 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setDetailSale(s)}
                            title={t('invoiceDetails')}
                            className="text-slate-500 hover:text-theme-primary"
                          >
                            <Eye className="w-3.5 h-3.5 inline" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setPrintSaleId(s.id)}
                            title={t('reprintInvoice')}
                            className="text-slate-500 hover:text-theme-primary"
                          >
                            <Printer className="w-3.5 h-3.5 inline" />
                          </button>
                          {s.status !== 'returned' && s.status !== 'voided' && (
                            <button
                              type="button"
                              onClick={() => {
                                setReturnSale(s);
                                setReturnRegId(registers[0]?.id || '');
                                setReturnQuantities({});
                                setReturnReason('');
                              }}
                              className="inline-flex items-center gap-1 text-amber-600 font-semibold hover:underline"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>{returnActionLabel}</span>
                            </button>
                          )}
                          {s.status === 'completed' && (
                            <button
                              type="button"
                              onClick={() => {
                                setVoidTarget(s);
                                setVoidReason('');
                              }}
                              className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>{t('voidSale')}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <PaginationControls
              page={salePage}
              pageSize={salePageSize}
              totalItems={filteredSales.length}
              onPageChange={setSalePage}
              onPageSizeChange={setSalePageSize}
            />
          </div>

          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{approvedReturnsTitle}</h3>
              <div className="relative w-44">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2 start-2.5" />
                <input
                  type="text"
                  value={returnSearch}
                  onChange={(e) => {
                    setReturnSearch(e.target.value);
                    setReturnPage(1);
                  }}
                  placeholder={`${t('search')}...`}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-2.5 py-1 text-xs"
                />
              </div>
            </div>
            {pagedReturns.length === 0 ? (
              <p className="text-xs text-slate-500 py-8 text-center">{t('noData')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 text-start">#</th>
                      <th className="py-2 text-start">{t('reference')}</th>
                      <th className="py-2 text-start">{t('date')}</th>
                      <th className="py-2 text-end">{t('amount')}</th>
                      <th className="py-2 text-end">{t('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedReturns.map((r) => (
                      <tr key={r.id} className="border-b border-slate-100 dark:border-slate-800/60 hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(r.returnNumber)}</td>
                        <td className="py-2 font-mono-tabular">
                          {toLatinDigits(r.originalNumber)} ({returnTypeLabel(r.returnType)})
                        </td>
                        <td className="py-2 font-mono-tabular text-slate-500">{fmtDate(r.createdAt)}</td>
                        <td className="py-2 text-end font-mono-tabular text-red-600 font-semibold">{money(r.totalRefundMinor)}</td>
                        <td className="py-2 text-end">
                          <button
                            type="button"
                            onClick={() => setDetailReturn(r)}
                            title={t('invoiceDetails')}
                            className="text-slate-500 hover:text-theme-primary"
                          >
                            <Eye className="w-3.5 h-3.5 inline" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <PaginationControls
              page={returnPage}
              pageSize={returnPageSize}
              totalItems={filteredReturns.length}
              onPageChange={setReturnPage}
              onPageSizeChange={setReturnPageSize}
            />
          </div>
        </div>
      )}

      {tab === 'promos' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session || !promoName.trim()) return;
              try {
                await savePromotion(session, {
                  id: editingPromoId || undefined,
                  name: promoName,
                  type: promoType,
                  startDate: new Date().toISOString().slice(0, 10),
                  endDate: promoEndDate,
                  minQty: Number(promoMinQty) || 1,
                  eligibleCategoryIds: promoCategoryId ? [promoCategoryId] : [],
                  discountPercent:
                    promoType === 'percentage' || promoType === 'quantity_tier' || promoType === 'min_purchase'
                      ? Number(promoPct)
                      : undefined,
                  discountFixedMinor: promoType === 'fixed' ? toMinor(Number(promoPct)) : undefined,
                  buyQty: promoType === 'buy_x_get_y' ? 2 : undefined,
                  getQty: promoType === 'buy_x_get_y' ? 1 : undefined,
                  minPurchaseMinor:
                    promoType === 'min_purchase' ? toMinor(Number(promoMinPurchaseMajor) || 5000) : undefined,
                  priority: 10,
                });
                resetPromoForm();
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs h-fit"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <Percent className="w-4 h-4 text-theme-primary" />
                <span>{editingPromoId ? t('edit') : t('addPromotion')}</span>
              </h3>
              {editingPromoId && (
                <button type="button" onClick={resetPromoForm} className="text-slate-500 hover:underline">
                  {t('cancel')}
                </button>
              )}
            </div>
            <input
              type="text"
              required
              placeholder={locale === 'ar' ? 'اسم العرض' : locale === 'fr' ? 'Nom promotion' : 'Promotion Name'}
              value={promoName}
              onChange={(e) => setPromoName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <select
              value={promoType}
              onChange={(e) => setPromoType(e.target.value as PromotionType)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="percentage">{locale === 'ar' ? 'نسبة مئوية (%)' : locale === 'fr' ? 'Pourcentage (%)' : 'Percentage (%)'}</option>
              <option value="fixed">{locale === 'ar' ? 'مبلغ ثابت' : locale === 'fr' ? 'Montant fixe' : 'Fixed Amount'}</option>
              <option value="bogo">BOGO (1 + 1)</option>
              <option value="buy_x_get_y">2 + 1</option>
              <option value="quantity_tier">{locale === 'ar' ? 'تخفيض الكميات' : locale === 'fr' ? 'Palier quantité' : 'Quantity Tier'}</option>
              <option value="min_purchase">{locale === 'ar' ? 'خصم عند حد أدنى للفاتورة' : locale === 'fr' ? 'Seuil facture' : 'Minimum Spend'}</option>
            </select>
            <select
              value={promoCategoryId}
              onChange={(e) => setPromoCategoryId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="">{t('allCategories')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {getLocalizedName(c, locale)}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.01"
                value={promoPct}
                onChange={(e) => setPromoPct(e.target.value)}
                placeholder={promoType === 'fixed' ? t('amount') : '%'}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
              {promoType === 'min_purchase' ? (
                <input
                  type="number"
                  min="1"
                  value={promoMinPurchaseMajor}
                  onChange={(e) => setPromoMinPurchaseMajor(e.target.value)}
                  placeholder={t('amount')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              ) : (
                <input
                  type="number"
                  min="1"
                  value={promoMinQty}
                  onChange={(e) => setPromoMinQty(e.target.value)}
                  placeholder={t('quantity')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              )}
            </div>
            <input
              type="date"
              value={promoEndDate}
              onChange={(e) => setPromoEndDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <button type="submit" className="w-full rounded-lg btn-theme-primary py-2 font-semibold text-white">
              {t('save')}
            </button>
          </form>

          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{promosTabLabel}</th>
                  <th className="py-2 text-start">{t('category')}</th>
                  <th className="py-2 text-start">{t('expirationDate')}</th>
                  <th className="py-2 text-end">{locale === 'ar' ? 'الاستخدام' : locale === 'fr' ? 'Utilisations' : 'Uses'}</th>
                  <th className="py-2 text-end">{t('status')}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {promos.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  promos.map((p) => {
                    const cat = p.eligibleCategoryIds?.[0] ? catMap.get(p.eligibleCategoryIds[0]) : undefined;
                    return (
                      <tr key={p.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-2.5">
                          <div className="font-semibold">{p.name}</div>
                          <div className="text-[11px] font-mono-tabular text-slate-500">
                            {promoTypeLabel(p.type)} · {p.discountPercent ? pct(p.discountPercent) : p.discountFixedMinor ? money(p.discountFixedMinor) : `${num(p.minQty)}+`}
                          </div>
                        </td>
                        <td className="py-2.5 text-slate-500">{cat ? getLocalizedName(cat, locale) : t('allCategories')}</td>
                        <td className="py-2.5 font-mono-tabular">{fmtDate(p.endDate)}</td>
                        <td className="py-2.5 text-end font-mono-tabular">{num(p.usageCount)}</td>
                        <td className="py-2.5 text-end">
                          <button
                            type="button"
                            onClick={async () => {
                              if (!session) return;
                              try {
                                await savePromotion(session, { ...p, isActive: !p.isActive });
                                showToast('success', t('save'));
                              } catch (err) {
                                showToast('error', (err as Error).message);
                              }
                            }}
                            className={`font-semibold ${p.isActive ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'}`}
                          >
                            {p.isActive ? t('active') : t('archived')}
                          </button>
                        </td>
                        <td className="py-2.5 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => loadPromoForEdit(p)}
                            className="inline-flex items-center gap-1 text-theme-primary font-semibold hover:underline"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>{t('edit')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeletePromo(p)}
                            className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{t('delete')}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* INVOICE DETAILS MODAL */}
      {detailSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h3 className="text-sm font-bold">
                {t('invoiceDetails')}: <span className="font-mono-tabular">{toLatinDigits(detailSale.invoiceNumber)}</span>
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setPrintSaleId(detailSale.id);
                    setDetailSale(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg btn-theme-primary px-3 py-1.5 text-white font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>{t('reprintInvoice')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDetailSale(null)}
                  className="rounded border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold"
                >
                  {t('close')}
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 dark:bg-slate-800/40 rounded-lg p-3">
              <div>
                <div className="text-slate-500">{t('customer')}</div>
                <div className="font-semibold">{detailSale.customerNameSnapshot}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('date')}</div>
                <div className="font-mono-tabular font-semibold">{fmtDateTime(detailSale.createdAt)}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('status')}</div>
                <div className="font-semibold">{saleStatusLabel(detailSale.status)}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('grandTotal')}</div>
                <div className="font-mono-tabular font-bold">{money(detailSale.totalMinor)}</div>
              </div>
            </div>
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-1.5 text-start">{t('navProducts')}</th>
                  <th className="py-1.5 text-end">{t('quantity')}</th>
                  <th className="py-1.5 text-end">{t('price')}</th>
                  <th className="py-1.5 text-end">{t('total')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {saleItems.map((si) => (
                  <tr key={si.id}>
                    <td className="py-2">
                      <div className="font-semibold">{si.productNameSnapshot}</div>
                      <div className="text-[10px] font-mono-tabular text-slate-400">{toLatinDigits(si.barcodeSnapshot)}</div>
                    </td>
                    <td className="py-2 text-end font-mono-tabular">
                      {num(si.qty)} {si.returnedQty > 0 ? `(-${num(si.returnedQty)})` : ''}
                    </td>
                    <td className="py-2 text-end font-mono-tabular">{money(si.unitPriceMinor)}</td>
                    <td className="py-2 text-end font-mono-tabular font-semibold">{money(si.lineTotalMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* RETURN DETAILS MODAL */}
      {detailReturn && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h3 className="text-sm font-bold">
                {approvedReturnsTitle}: <span className="font-mono-tabular">{toLatinDigits(detailReturn.returnNumber)}</span>
              </h3>
              <button
                type="button"
                onClick={() => setDetailReturn(null)}
                className="rounded border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold"
              >
                {t('close')}
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 dark:bg-slate-800/40 rounded-lg p-3">
              <div>
                <div className="text-slate-500">{t('reference')}</div>
                <div className="font-mono-tabular font-semibold">
                  {toLatinDigits(detailReturn.originalNumber)} ({returnTypeLabel(detailReturn.returnType)})
                </div>
              </div>
              <div>
                <div className="text-slate-500">{t('date')}</div>
                <div className="font-mono-tabular font-semibold">{fmtDateTime(detailReturn.createdAt)}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('method')}</div>
                <div className="font-semibold">{refundMethodLabel(detailReturn.refundMethod)}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('amount')}</div>
                <div className="font-mono-tabular font-bold text-red-600">{money(detailReturn.totalRefundMinor)}</div>
              </div>
            </div>
            <div className="text-slate-600 dark:text-slate-300">
              <span className="font-semibold">{t('notes')}: </span>
              <span>{detailReturn.reason || '—'}</span>
            </div>
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-1.5 text-start">{t('navProducts')}</th>
                  <th className="py-1.5 text-end">{t('quantity')}</th>
                  <th className="py-1.5 text-start">{t('status')}</th>
                  <th className="py-1.5 text-end">{t('total')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {detailReturnItems.map((ri) => (
                  <tr key={ri.id}>
                    <td className="py-2 font-semibold">{ri.productNameSnapshot}</td>
                    <td className="py-2 text-end font-mono-tabular">{num(ri.qty)}</td>
                    <td className="py-2">
                      {ri.condition === 'resalable'
                        ? locale === 'ar'
                          ? 'صالح لإعادة البيع'
                          : 'Resalable'
                        : ri.condition === 'damaged'
                          ? locale === 'ar'
                            ? 'تالف'
                            : 'Damaged'
                          : t('expiredStock')}
                    </td>
                    <td className="py-2 text-end font-mono-tabular font-semibold">{money(ri.lineRefundMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* RETURN MODAL */}
      {returnSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleConfirmReturn}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">
                {returnActionLabel}: <span className="font-mono-tabular">{toLatinDigits(returnSale.invoiceNumber)}</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  const allMap: Record<string, number> = {};
                  for (const si of saleItems) {
                    const maxRet = Math.max(0, Number((si.qty - si.returnedQty).toFixed(2)));
                    if (maxRet > 0) allMap[si.id] = maxRet;
                  }
                  setReturnQuantities(allMap);
                }}
                className="rounded border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {locale === 'ar' ? 'تحديد الكل' : locale === 'fr' ? 'Tout sélectionner' : 'Select All'}
              </button>
            </div>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {saleItems.map((si) => {
                const maxRet = Math.max(0, Number((si.qty - si.returnedQty).toFixed(2)));
                return (
                  <div key={si.id} className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 py-2">
                    <div>
                      <div className="font-semibold">{si.productNameSnapshot}</div>
                      <div className="text-slate-500 font-mono-tabular">
                        {num(maxRet)} · {money(si.unitPriceMinor)}
                      </div>
                    </div>
                    <input
                      type="number"
                      min="0"
                      max={maxRet}
                      step="0.1"
                      disabled={maxRet <= 0}
                      value={returnQuantities[si.id] ?? 0}
                      onChange={(e) =>
                        setReturnQuantities((prev) => ({ ...prev, [si.id]: Number(e.target.value) }))
                      }
                      className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular text-end"
                    />
                  </div>
                );
              })}
            </div>

            {totalReturnQty > 0 && (
              <div className="flex items-center justify-between rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2 font-semibold text-amber-800 dark:text-amber-300">
                <span>
                  {locale === 'ar' ? 'قيمة الاسترجاع التقديرية' : locale === 'fr' ? 'Remboursement estimé' : 'Estimated Refund'} ({num(totalReturnQty)})
                </span>
                <span className="font-mono-tabular">{money(estimatedRefundMinor)}</span>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <select
                value={returnCondition}
                onChange={(e) => setReturnCondition(e.target.value as ReturnCondition)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
              >
                <option value="resalable">{locale === 'ar' ? 'صالح لإعادة البيع' : locale === 'fr' ? 'Revendable (Remise en stock)' : 'Resalable (Restock)'}</option>
                <option value="damaged">{locale === 'ar' ? 'تالف (عدم إعادة للمخزون)' : locale === 'fr' ? 'Endommagé' : 'Damaged (No Restock)'}</option>
                <option value="expired">{t('expiredStock')}</option>
              </select>
              <select
                value={refundMethod}
                onChange={(e) => setRefundMethod(e.target.value as 'cash' | 'debt_reduction' | 'store_credit')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
              >
                <option value="cash">{t('cash')}</option>
                <option value="debt_reduction">{locale === 'ar' ? 'خصم من دين العميل' : locale === 'fr' ? 'Déduction créance' : 'Debt Reduction'}</option>
                <option value="store_credit">{t('storeCredit')}</option>
              </select>
            </div>
            {refundMethod === 'cash' && (
              <select
                value={returnRegId || registers[0]?.id || ''}
                onChange={(e) => setReturnRegId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
              >
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {getLocalizedName(r, locale)} ({money(r.currentBalanceMinor)})
                  </option>
                ))}
              </select>
            )}
            <input
              type="text"
              required
              value={returnReason}
              onChange={(e) => setReturnReason(e.target.value)}
              placeholder={t('reasonPromptPlaceholder')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" disabled={totalReturnQty <= 0} className="flex-1 rounded-lg bg-amber-600 py-2 font-bold text-white disabled:opacity-50">
                {t('confirm')}
              </button>
              <button
                type="button"
                onClick={() => setReturnSale(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ReceiptPrintModal saleId={printSaleId} onClose={() => setPrintSaleId(null)} />

      {/* VOID SALE REASON MODAL */}
      {voidTarget && session && !confirmVoidOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setConfirmVoidOpen(true);
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold text-red-600">
              {t('voidSale')}: <span className="font-mono-tabular">{toLatinDigits(voidTarget.invoiceNumber)}</span>
            </h3>
            <p className="text-slate-500">{t('confirmVoidInvoice')}</p>
            <input
              type="text"
              required
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder={t('reasonPromptPlaceholder')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg bg-red-600 py-2 font-bold text-white">
                {t('voidSale')}
              </button>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirmVoidOpen}
        title={t('voidSale')}
        message={t('confirmVoidInvoice')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeVoidSale}
        onCancel={() => setConfirmVoidOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeletePromo)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeletePromo')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeletePromo}
        onCancel={() => setConfirmDeletePromo(null)}
      />
    </div>
  );
};
