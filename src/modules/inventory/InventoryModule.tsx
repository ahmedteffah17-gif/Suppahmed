import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  Camera,
  CheckCircle2,
  ClipboardList,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Smartphone,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CameraScannerModal } from '../../components/barcode/CameraScannerModal';
import { PhoneScannerConnectModal } from '../../components/barcode/PhoneScannerConnectModal';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PaginationControls } from '../../components/common/PaginationControls';
import { PrintRecoveryModal } from '../../components/printing/PrintRecoveryModal';
import { db } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import type { Batch, StocktakeItem, Warehouse } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import {
  archiveOrDeleteWarehouse,
  deleteBatchIfUnused,
  editBatch,
  manualStockAdjustment,
  restoreWarehouse,
  saveWarehouse,
  transferStockBetweenWarehouses,
  writeOffExpiredBatch,
} from '../../services/inventoryService';
import { findProductByScanCode } from '../../services/productService';
import { executePrintJob, type PrintJobPayload } from '../../services/printService';
import { registerRemoteScanConsumer, useRemoteScannerState } from '../../services/remoteScannerService';
import {
  approveStocktake,
  cancelStocktake,
  createStocktakeSession,
  updateStocktakeCount,
} from '../../services/returnsStocktakeService';
import { useAppStore } from '../../store/useAppStore';

export const InventoryModule: React.FC = () => {
  const { t, locale, money, num, fmtDate, fmtDateTime } = useTranslation();
  const { session, showToast } = useAppStore();

  const [tab, setTab] = useState<'balances' | 'batches' | 'movements' | 'stocktake' | 'warehouses'>('balances');
  const [search, setSearch] = useState('');
  const [whFilter, setWhFilter] = useState('all');
  const [sortBy, setSortBy] = useState<'name' | 'stockAsc' | 'stockDesc'>('name');
  const [expFilter, setExpFilter] = useState<'all' | 'expired' | '30' | '60' | '90'>('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  // Adjustment modal
  const [adjModal, setAdjModal] = useState(false);
  const [adjProductId, setAdjProductId] = useState('');
  const [adjWarehouseId, setAdjWarehouseId] = useState('wh_main');
  const [adjType, setAdjType] = useState<'adjustment_in' | 'adjustment_out' | 'damaged_out'>('adjustment_in');
  const [adjQty, setAdjQty] = useState('1');
  const [adjReason, setAdjReason] = useState('');

  // Transfer modal
  const [trfModal, setTrfModal] = useState(false);
  const [trfProductId, setTrfProductId] = useState('');
  const [trfFrom, setTrfFrom] = useState('wh_main');
  const [trfTo, setTrfTo] = useState('wh_reserve');
  const [trfQty, setTrfQty] = useState('1');
  const [trfReason, setTrfReason] = useState('');

  // Stocktake creation
  const [activeStocktakeId, setActiveStocktakeId] = useState<string | null>(null);
  const [stocktakeWarehouseId, setStocktakeWarehouseId] = useState('wh_main');
  const [blindCount, setBlindCount] = useState(false);

  // Warehouse editor modal
  const [editingWh, setEditingWh] = useState<Partial<Warehouse> | null>(null);

  // Batch edit & filter
  const [showDepletedBatches, setShowDepletedBatches] = useState(false);
  const [editingBatch, setEditingBatch] = useState<{
    batch: Batch;
    batchNumber: string;
    manufacturingDate: string;
    expirationDate: string;
    storageLocation: string;
    qtyRemaining: string;
    reason: string;
  } | null>(null);

  // Stocktake camera & phone scanner + unified print recovery
  const [stocktakeCameraOpen, setStocktakeCameraOpen] = useState(false);
  const [stocktakePhoneOpen, setStocktakePhoneOpen] = useState(false);
  const remoteScanner = useRemoteScannerState();
  const [printRecovery, setPrintRecovery] = useState<{ open: boolean; job: PrintJobPayload | null; error: string | null }>({
    open: false,
    job: null,
    error: null,
  });

  // Confirm Dialog
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    message: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const products = useLiveQuery(() => db.products.filter((p) => p.status === 'active').toArray(), []) || [];
  const warehouses = useLiveQuery(() => db.warehouses.toArray(), []) || [];
  const balances = useLiveQuery(() => db.stockBalances.toArray(), []) || [];
  const batches =
    useLiveQuery(
      () => (showDepletedBatches ? db.batches.toArray() : db.batches.filter((b) => b.qtyRemaining > 0).toArray()),
      [showDepletedBatches]
    ) || [];
  const movements = useLiveQuery(() => db.stockMovements.orderBy('createdAt').reverse().limit(300).toArray(), []) || [];
  const stocktakes = useLiveQuery(() => db.stocktakes.orderBy('createdAt').reverse().toArray(), []) || [];
  const stocktakeItems =
    useLiveQuery(
      () =>
        activeStocktakeId
          ? db.stocktakeItems.where('stocktakeId').equals(activeStocktakeId).toArray()
          : Promise.resolve([] as StocktakeItem[]),
      [activeStocktakeId]
    ) || [];

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const whMap = useMemo(() => new Map(warehouses.map((w) => [w.id, w])), [warehouses]);
  const activeWarehouses = useMemo(() => warehouses.filter((w) => w.isActive), [warehouses]);

  const movementLabel = (mt: string) => {
    const map: Record<string, Record<string, string>> = {
      opening: { ar: 'رصيد افتتاحي', fr: 'Stock initial', en: 'Opening' },
      sale_out: { ar: 'بيع', fr: 'Vente', en: 'Sale Out' },
      sale_void_in: { ar: 'إلغاء فاتورة', fr: 'Annulation vente', en: 'Sale Void In' },
      return_in: { ar: 'مرتجع عميل', fr: 'Retour client', en: 'Customer Return In' },
      purchase_in: { ar: 'شراء واستلام', fr: 'Réception achat', en: 'Purchase In' },
      supplier_return_out: { ar: 'مرتجع لمورد', fr: 'Retour fournisseur', en: 'Supplier Return Out' },
      adjustment_in: { ar: 'تسوية زيادة', fr: 'Ajustement +', en: 'Adjustment In' },
      adjustment_out: { ar: 'تسوية عجز', fr: 'Ajustement -', en: 'Adjustment Out' },
      damaged_out: { ar: 'إتلاف بضاعة', fr: 'Démarque / Perte', en: 'Damaged Out' },
      expired_writeoff: { ar: 'شطب منتهي الصلاحية', fr: 'Rebut périmé', en: 'Expired Write-off' },
      transfer_out: { ar: 'تحويل صادر', fr: 'Transfert sortant', en: 'Transfer Out' },
      transfer_in: { ar: 'تحويل وارد', fr: 'Transfert entrant', en: 'Transfer In' },
      stocktake_adjustment: { ar: 'تسوية جرد', fr: 'Écart inventaire', en: 'Stocktake Adj.' },
    };
    return map[mt]?.[locale] || mt;
  };

  const stocktakeStatusLabel = (st: string) => {
    const map: Record<string, Record<string, string>> = {
      in_progress: { ar: 'قيد التنفيذ', fr: 'En cours', en: 'In Progress' },
      completed: { ar: 'معتمد', fr: 'Validé', en: 'Completed' },
      cancelled: { ar: 'ملغى', fr: 'Annulé', en: 'Cancelled' },
    };
    return map[st]?.[locale] || st;
  };

  const today = new Date().toISOString().slice(0, 10);

  const filteredBalances = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = balances.filter((b) => {
      const prod = productMap.get(b.productId);
      if (!prod) return false;
      if (whFilter !== 'all' && b.warehouseId !== whFilter) return false;
      if (!q) return true;
      return (
        prod.name.toLowerCase().includes(q) ||
        prod.nameAr.toLowerCase().includes(q) ||
        prod.sku.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'stockAsc') return a.quantity - b.quantity;
      if (sortBy === 'stockDesc') return b.quantity - a.quantity;
      const pa = productMap.get(a.productId);
      const pb = productMap.get(b.productId);
      return (pa ? getLocalizedName(pa, locale) : '').localeCompare(pb ? getLocalizedName(pb, locale) : '');
    });
  }, [balances, productMap, whFilter, search, sortBy, locale]);

  const filteredBatches = useMemo(() => {
    const nowMs = new Date(today).getTime();
    const q = search.trim().toLowerCase();
    return batches
      .filter((b) => {
        if (whFilter !== 'all' && b.warehouseId !== whFilter) return false;
        if (q) {
          const prod = productMap.get(b.productId);
          const match =
            b.batchNumber.toLowerCase().includes(q) ||
            prod?.name.toLowerCase().includes(q) ||
            prod?.nameAr.toLowerCase().includes(q);
          if (!match) return false;
        }
        if (expFilter === 'all') return true;
        if (!b.expirationDate) return false;
        const diff = Math.ceil((new Date(b.expirationDate).getTime() - nowMs) / 86400000);
        if (expFilter === 'expired') return diff < 0;
        return diff >= 0 && diff <= Number(expFilter);
      })
      .sort((a, b) => (a.expirationDate || '9999').localeCompare(b.expirationDate || '9999'));
  }, [batches, expFilter, today, whFilter, search, productMap]);

  const filteredMovements = useMemo(() => {
    const q = search.trim().toLowerCase();
    return movements.filter((m) => {
      if (whFilter !== 'all' && m.warehouseId !== whFilter) return false;
      if (!q) return true;
      const prod = productMap.get(m.productId);
      return (
        m.reason.toLowerCase().includes(q) ||
        m.movementType.toLowerCase().includes(q) ||
        prod?.name.toLowerCase().includes(q) ||
        prod?.nameAr.toLowerCase().includes(q)
      );
    });
  }, [movements, whFilter, search, productMap]);

  const pagedBalances = filteredBalances.slice((page - 1) * pageSize, page * pageSize);
  const pagedBatches = filteredBatches.slice((page - 1) * pageSize, page * pageSize);
  const pagedMovements = filteredMovements.slice((page - 1) * pageSize, page * pageSize);

  const activeStocktake = stocktakes.find((s) => s.id === activeStocktakeId);
  const discrepancyStats = useMemo(() => {
    const counted = stocktakeItems.filter((i) => i.countedQty !== null);
    const surplusMinor = counted.filter((i) => i.varianceValueMinor > 0).reduce((a, i) => a + i.varianceValueMinor, 0);
    const shortageMinor = counted.filter((i) => i.varianceValueMinor < 0).reduce((a, i) => a + i.varianceValueMinor, 0);
    return {
      totalItems: stocktakeItems.length,
      countedCount: counted.length,
      surplusMinor,
      shortageMinor,
      netVarianceMinor: surplusMinor + shortageMinor,
    };
  }, [stocktakeItems]);

  const handleStocktakeScan = async (code: string) => {
    if (!session || !activeStocktake || activeStocktake.status !== 'in_progress') return;
    const clean = toLatinDigits(code).trim();
    const matchedProd = await findProductByScanCode(clean);
    const targetItem = stocktakeItems.find(
      (si) =>
        (matchedProd && si.productId === matchedProd.id) ||
        toLatinDigits(si.barcodeSnapshot).trim() === clean
    );
    if (!targetItem) {
      showToast('error', `${t('noData')}: ${clean}`);
      return;
    }
    const nextQty = Number(((targetItem.countedQty ?? 0) + 1).toFixed(3));
    await updateStocktakeCount(session, targetItem.id, nextQty);
    showToast('success', `${targetItem.productNameSnapshot}: ${num(nextQty)}`);
  };

  const stocktakeScanRef = useRef(handleStocktakeScan);
  stocktakeScanRef.current = handleStocktakeScan;

  useEffect(() => {
    if (tab !== 'stocktake' || !activeStocktake || activeStocktake.status !== 'in_progress') return;
    return registerRemoteScanConsumer(
      'stocktake_count',
      locale === 'ar' ? 'جرد المخزون' : 'Stocktake Count',
      (code) => {
        void stocktakeScanRef.current(code);
      }
    );
  }, [tab, activeStocktake?.id, activeStocktake?.status, locale]);

  const handleAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !adjProductId) return;
    try {
      const q = Number(adjQty);
      const signed = adjType === 'adjustment_in' ? Math.abs(q) : -Math.abs(q);
      await manualStockAdjustment(session, {
        productId: adjProductId,
        warehouseId: adjWarehouseId,
        deltaQty: signed,
        movementType: adjType,
        reason: adjReason || adjType,
      });
      setAdjModal(false);
      setAdjReason('');
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !trfProductId) return;
    if (!trfFrom || !trfTo || trfFrom === trfTo) {
      showToast(
        'error',
        locale === 'ar'
          ? 'يجب اختيار مستودع مصدر ومستودع وجهة مختلفين'
          : locale === 'fr'
            ? 'Veuillez sélectionner deux entrepôts distincts'
            : 'Source and destination warehouses must be different'
      );
      return;
    }
    try {
      await transferStockBetweenWarehouses(session, {
        productId: trfProductId,
        fromWarehouseId: trfFrom,
        toWarehouseId: trfTo,
        qty: Number(trfQty),
        reason:
          trfReason.trim() ||
          (locale === 'ar' ? 'تحويل مخزون' : locale === 'fr' ? 'Transfert de stock' : 'Stock transfer'),
      });
      setTrfModal(false);
      setTrfReason('');
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl">
          {(
            [
              ['balances', t('stock')],
              ['batches', `${t('batchNumber')} & ${t('expirationDate')} (FEFO)`],
              ['movements', locale === 'ar' ? 'حركات المخزون' : locale === 'fr' ? 'Mouvements' : 'Stock Movements'],
              ['stocktake', locale === 'ar' ? 'الجرد والتدقيق' : locale === 'fr' ? 'Inventaire' : 'Stocktaking'],
              ['warehouses', t('warehouses')],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                setTab(k);
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                tab === k
                  ? 'bg-white dark:bg-slate-900 text-theme-primary shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setAdjProductId(products[0]?.id || '');
              setAdjWarehouseId(activeWarehouses[0]?.id || warehouses[0]?.id || 'wh_main');
              setAdjReason('');
              setAdjModal(true);
            }}
            className="rounded-lg btn-theme-primary px-3 py-2 text-xs font-semibold text-white"
          >
            {locale === 'ar' ? 'تسوية / إتلاف' : locale === 'fr' ? 'Ajustement' : 'Adjust Stock'}
          </button>
          <button
            type="button"
            onClick={() => {
              setTrfProductId(products[0]?.id || '');
              const srcWh = activeWarehouses[0]?.id || warehouses[0]?.id || 'wh_main';
              const dstWh = activeWarehouses[1]?.id || activeWarehouses[0]?.id || warehouses[1]?.id || '';
              setTrfFrom(srcWh);
              setTrfTo(dstWh);
              setTrfReason('');
              setTrfModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            <span>{locale === 'ar' ? 'تحويل مستودع' : locale === 'fr' ? 'Transfert' : 'Transfer'}</span>
          </button>
        </div>
      </div>

      {/* Shared Search / Warehouse Filter for Balances, Batches, Movements */}
      {(tab === 'balances' || tab === 'batches' || tab === 'movements') && (
        <div className="flex flex-wrap items-center gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-xs">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder={t('search')}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 ps-9 pe-3 py-1.5"
            />
          </div>
          <select
            value={whFilter}
            onChange={(e) => {
              setWhFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5"
          >
            <option value="all">{t('warehouses')}</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          {tab === 'balances' && (
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'name' | 'stockAsc' | 'stockDesc')}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5"
            >
              <option value="name">{t('sortName')}</option>
              <option value="stockAsc">{t('sortStockAsc')}</option>
              <option value="stockDesc">{t('sortStockDesc')}</option>
            </select>
          )}
        </div>
      )}

      {/* TAB 1: BALANCES */}
      {tab === 'balances' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto space-y-2">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 text-start">{t('sku')}</th>
                <th className="py-2 text-start">{t('navProducts')}</th>
                <th className="py-2 text-start">{t('warehouse')}</th>
                <th className="py-2 text-end">{t('stock')}</th>
                <th className="py-2 text-end">{t('cost')}</th>
                <th className="py-2 text-end">{t('inventoryValuation')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {pagedBalances.map((b) => {
                const prod = productMap.get(b.productId);
                if (!prod) return null;
                const valMinor = Math.round(b.quantity * (prod.avgCostMinor || prod.costMinor));
                return (
                  <tr key={b.id}>
                    <td className="py-2 font-mono-tabular">{toLatinDigits(prod.sku)}</td>
                    <td className="py-2 font-semibold">{getLocalizedName(prod, locale)}</td>
                    <td className="py-2">{whMap.get(b.warehouseId)?.name || b.warehouseId}</td>
                    <td className={`py-2 text-end font-mono-tabular font-bold ${b.quantity <= 0 ? 'text-red-600' : b.quantity <= prod.minStock ? 'text-amber-600' : ''}`}>
                      {num(b.quantity)}
                    </td>
                    <td className="py-2 text-end font-mono-tabular">{money(prod.avgCostMinor || prod.costMinor)}</td>
                    <td className="py-2 text-end font-mono-tabular font-semibold">{money(valMinor)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <PaginationControls
            page={page}
            pageSize={pageSize}
            totalItems={filteredBalances.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}

      {/* TAB 2: FEFO BATCHES & EXPIRATION */}
      {tab === 'batches' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', t('allCategories')],
                  ['expired', t('expiredStock')],
                  ['30', '≤ 30d'],
                  ['60', '≤ 60d'],
                  ['90', '≤ 90d'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setExpFilter(k);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    expFilter === k
                      ? 'btn-theme-primary text-white'
                      : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={showDepletedBatches}
                onChange={(e) => {
                  setShowDepletedBatches(e.target.checked);
                  setPage(1);
                }}
              />
              <span>{locale === 'ar' ? 'إظهار الدفعات الفارغة (0)' : 'Show Empty Batches (0)'}</span>
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('batchNumber')}</th>
                  <th className="py-2 text-start">{t('navProducts')}</th>
                  <th className="py-2 text-end">{t('quantity')}</th>
                  <th className="py-2 text-end">{t('cost')}</th>
                  <th className="py-2 text-start">{t('expirationDate')}</th>
                  <th className="py-2 text-start">{t('status')}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {pagedBatches.map((b) => {
                  const prod = productMap.get(b.productId);
                  const isExpired = b.expirationDate && b.expirationDate < today;
                  const diffDays = b.expirationDate
                    ? Math.ceil((new Date(b.expirationDate).getTime() - new Date(today).getTime()) / 86400000)
                    : null;
                  return (
                    <tr key={b.id}>
                      <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(b.batchNumber)}</td>
                      <td className="py-2">{prod ? getLocalizedName(prod, locale) : b.productId}</td>
                      <td className="py-2 text-end font-mono-tabular font-bold">{num(b.qtyRemaining)}</td>
                      <td className="py-2 text-end font-mono-tabular">{money(b.unitCostMinor)}</td>
                      <td className="py-2 font-mono-tabular">{b.expirationDate ? fmtDate(b.expirationDate) : '—'}</td>
                      <td className="py-2">
                        {isExpired ? (
                          <span className="text-red-600 dark:text-red-400 font-semibold inline-flex items-center gap-1">
                            <AlertTriangle className="w-3.5 h-3.5" /> {t('expiredStock')}
                          </span>
                        ) : diffDays !== null && diffDays <= 30 ? (
                          <span className="text-amber-600 dark:text-amber-400 font-semibold font-mono-tabular">
                            {num(diffDays)}d
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-400">
                            {locale === 'ar' ? 'سليم' : locale === 'fr' ? 'Valide' : 'OK'}
                          </span>
                        )}
                      </td>
                      <td className="py-2 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                        {session && (
                          <button
                            type="button"
                            onClick={() =>
                              setEditingBatch({
                                batch: b,
                                batchNumber: b.batchNumber,
                                manufacturingDate: b.manufacturingDate || '',
                                expirationDate: b.expirationDate || '',
                                storageLocation: b.storageLocation || '',
                                qtyRemaining: String(b.qtyRemaining),
                                reason: '',
                              })
                            }
                            className="inline-flex items-center gap-1 text-theme-primary font-semibold hover:underline"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>{t('edit')}</span>
                          </button>
                        )}
                        {session && b.qtyRemaining === 0 && !b.purchaseOrderId && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                message:
                                  locale === 'ar'
                                    ? `حذف الدفعة الفارغة غير المستخدمة (${toLatinDigits(b.batchNumber)})؟`
                                    : `Delete unused empty batch (${toLatinDigits(b.batchNumber)})?`,
                                onConfirm: async () => {
                                  await deleteBatchIfUnused(session, b.id);
                                  showToast('info', toLatinDigits(b.batchNumber));
                                },
                              })
                            }
                            className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{t('delete')}</span>
                          </button>
                        )}
                        {session && isExpired && b.qtyRemaining > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmState({
                                open: true,
                                message: t('confirmWriteOffBatch'),
                                onConfirm: async () => {
                                  await writeOffExpiredBatch(session, b.id, 'Expired batch write-off');
                                  showToast('info', `${toLatinDigits(b.batchNumber)}`);
                                },
                              })
                            }
                            className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>{locale === 'ar' ? 'شطب' : 'Write-off'}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationControls
            page={page}
            pageSize={pageSize}
            totalItems={filteredBatches.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}

      {/* TAB 3: IMMUTABLE STOCK MOVEMENTS */}
      {tab === 'movements' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto space-y-2">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 text-start">{t('date')}</th>
                <th className="py-2 text-start">{t('navProducts')}</th>
                <th className="py-2 text-start">{t('warehouse')}</th>
                <th className="py-2 text-start">{t('status')}</th>
                <th className="py-2 text-end">-</th>
                <th className="py-2 text-end">+</th>
                <th className="py-2 text-end">{t('stock')}</th>
                <th className="py-2 text-start">{t('reference')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {pagedMovements.map((m) => (
                <tr key={m.id}>
                  <td className="py-2 font-mono-tabular text-slate-500">{fmtDateTime(m.createdAt)}</td>
                  <td className="py-2 font-semibold">{getLocalizedName(productMap.get(m.productId) || { name: m.productId }, locale)}</td>
                  <td className="py-2">{whMap.get(m.warehouseId)?.name || m.warehouseId}</td>
                  <td className="py-2 font-semibold">{movementLabel(m.movementType)}</td>
                  <td className="py-2 text-end font-mono-tabular text-red-600">{m.outQty > 0 ? `-${num(m.outQty)}` : '—'}</td>
                  <td className="py-2 text-end font-mono-tabular text-emerald-700">{m.inQty > 0 ? `+${num(m.inQty)}` : '—'}</td>
                  <td className="py-2 text-end font-mono-tabular font-bold">{num(m.newQty)}</td>
                  <td className="py-2 text-slate-500">{toLatinDigits(m.reason)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <PaginationControls
            page={page}
            pageSize={pageSize}
            totalItems={filteredMovements.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}

      {/* TAB 4: STOCKTAKING */}
      {tab === 'stocktake' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 no-print">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <select
                value={stocktakeWarehouseId}
                onChange={(e) => setStocktakeWarehouseId(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
              >
                {activeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={blindCount} onChange={(e) => setBlindCount(e.target.checked)} />
                <span>{locale === 'ar' ? 'جرد أعمى' : locale === 'fr' ? 'Comptage à l’aveugle' : 'Blind Count'}</span>
              </label>
              <button
                type="button"
                onClick={async () => {
                  if (!session) return;
                  try {
                    const st = await createStocktakeSession(session, {
                      warehouseId: stocktakeWarehouseId,
                      scope: 'full',
                      blindCount,
                    });
                    setActiveStocktakeId(st.id);
                    showToast('success', st.stocktakeNumber);
                  } catch (err) {
                    showToast('error', (err as Error).message);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3.5 py-2 text-xs font-semibold text-white"
              >
                <ClipboardList className="w-4 h-4" />
                <span>{locale === 'ar' ? 'جلسة جرد جديدة' : locale === 'fr' ? 'Nouvel inventaire' : 'New Stocktake'}</span>
              </button>
            </div>

            <select
              value={activeStocktakeId || ''}
              onChange={(e) => setActiveStocktakeId(e.target.value || null)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-mono-tabular"
            >
              <option value="">—</option>
              {stocktakes.map((st) => (
                <option key={st.id} value={st.id}>
                  {toLatinDigits(st.stocktakeNumber)} ({stocktakeStatusLabel(st.status)})
                </option>
              ))}
            </select>
          </div>

          {activeStocktake && (
            <div className="space-y-3 print-section">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">{t('discrepancySummary')}</div>
                  <div className="font-mono-tabular font-bold mt-1">
                    {num(discrepancyStats.countedCount)} / {num(discrepancyStats.totalItems)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">+</div>
                  <div className="font-mono-tabular font-bold text-emerald-600 mt-1">{money(discrepancyStats.surplusMinor)}</div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">-</div>
                  <div className="font-mono-tabular font-bold text-red-600 mt-1">{money(discrepancyStats.shortageMinor)}</div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">{t('total')}</div>
                  <div className="font-mono-tabular font-bold mt-1">{money(discrepancyStats.netVarianceMinor)}</div>
                </div>
              </div>

              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 text-start">{t('barcode')}</th>
                      <th className="py-2 text-start">{t('navProducts')}</th>
                      <th className="py-2 text-end">{t('stock')}</th>
                      <th className="py-2 text-end">{t('quantity')}</th>
                      <th className="py-2 text-end">+/-</th>
                      <th className="py-2 text-end">{t('amount')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {stocktakeItems.map((si) => {
                      const isBlind = activeStocktake.blindCount && activeStocktake.status === 'in_progress';
                      return (
                        <tr key={si.id}>
                          <td className="py-2 font-mono-tabular">{toLatinDigits(si.barcodeSnapshot)}</td>
                          <td className="py-2 font-semibold">{si.productNameSnapshot}</td>
                          <td className="py-2 text-end font-mono-tabular">{isBlind ? '•••' : num(si.expectedQty)}</td>
                          <td className="py-2 text-end">
                            <input
                              type="number"
                              min="0"
                              step="0.1"
                              disabled={activeStocktake.status !== 'in_progress'}
                              value={si.countedQty ?? ''}
                              onChange={async (e) => {
                                if (!session) return;
                                try {
                                  const val = e.target.value === '' ? 0 : Number(e.target.value);
                                  await updateStocktakeCount(session, si.id, val);
                                } catch (err) {
                                  showToast('error', (err as Error).message);
                                }
                              }}
                              className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-end font-mono-tabular"
                            />
                          </td>
                          <td className={`py-2 text-end font-mono-tabular font-bold ${si.varianceQty < 0 ? 'text-red-600' : si.varianceQty > 0 ? 'text-emerald-700' : ''}`}>
                            {si.countedQty === null ? '—' : num(si.varianceQty)}
                          </td>
                          <td className="py-2 text-end font-mono-tabular">{money(si.varianceValueMinor)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap gap-2 no-print">
                {activeStocktake.status === 'in_progress' && session && (
                  <>
                    <button
                      type="button"
                      onClick={() => setStocktakeCameraOpen(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <Camera className="w-4 h-4 text-theme-primary" />
                      <span>{locale === 'ar' ? 'جرد بالكاميرا' : 'Scan to Count'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setStocktakePhoneOpen(true)}
                      className="relative inline-flex items-center gap-1.5 rounded-lg border border-teal-300 dark:border-teal-800 px-3.5 py-2 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:bg-teal-50 dark:hover:bg-teal-950/30"
                    >
                      <Smartphone className="w-4 h-4" />
                      <span>{locale === 'ar' ? 'ماسح الهاتف' : 'Phone Scanner'}</span>
                      {remoteScanner.connectedPhones > 0 && (
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await approveStocktake(session, activeStocktake.id);
                          showToast('success', t('confirm'));
                        } catch (err) {
                          showToast('error', (err as Error).message);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{t('confirm')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          open: true,
                          message: t('cancelOrder'),
                          onConfirm: async () => {
                            await cancelStocktake(session, activeStocktake.id, 'Cancelled by user');
                            showToast('info', t('cancelOrder'));
                          },
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 px-4 py-2 text-xs font-semibold text-red-600"
                    >
                      <XCircle className="w-4 h-4" />
                      <span>{t('cancel')}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const rowsHtml = stocktakeItems
                      .map(
                        (si) =>
                          `<tr><td>${toLatinDigits(si.barcodeSnapshot)}</td><td>${si.productNameSnapshot}</td><td style="text-align:end">${num(si.expectedQty)}</td><td style="text-align:end">${si.countedQty === null ? '—' : num(si.countedQty)}</td><td style="text-align:end">${si.countedQty === null ? '—' : num(si.varianceQty)}</td></tr>`
                      )
                      .join('');
                    const job: PrintJobPayload = {
                      title: `Stocktake-${toLatinDigits(activeStocktake.stocktakeNumber)}`,
                      kind: 'report',
                      htmlBody: `<h3>${toLatinDigits(activeStocktake.stocktakeNumber)}</h3><table><thead><tr><th>${t('barcode')}</th><th>${t('navProducts')}</th><th>${t('stock')}</th><th>${t('quantity')}</th><th>+/-</th></tr></thead><tbody>${rowsHtml}</tbody></table>`,
                      paperSize: 'A4',
                      marginsMm: 8,
                      copies: 1,
                      dir: locale === 'ar' ? 'rtl' : 'ltr',
                      lang: locale,
                      pdfFallbackText: [
                        `Stocktake: ${toLatinDigits(activeStocktake.stocktakeNumber)}`,
                        ...stocktakeItems.map(
                          (si) => `${si.barcodeSnapshot} | ${si.productNameSnapshot} | exp:${si.expectedQty} | cnt:${si.countedQty ?? '-'}`
                        ),
                      ],
                    };
                    const res = await executePrintJob(job);
                    if (!res.ok) {
                      setPrintRecovery({ open: true, job, error: res.error || 'Print failed' });
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
                >
                  <Printer className="w-4 h-4" />
                  <span>{t('printReport')}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: WAREHOUSES CRUD */}
      {tab === 'warehouses' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Building2 className="w-4 h-4 text-theme-primary" />
              <span>{t('warehouses')}</span>
            </h3>
            <button
              type="button"
              onClick={() => setEditingWh({ code: '', name: '', location: '', isDefault: false, isActive: true })}
              className="inline-flex items-center gap-1 rounded-lg btn-theme-primary px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('addWarehouse')}</span>
            </button>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 text-start">{t('code')}</th>
                <th className="py-2 text-start">{t('fullName')}</th>
                <th className="py-2 text-start">{t('location')}</th>
                <th className="py-2 text-start">{t('status')}</th>
                <th className="py-2 text-end">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {warehouses.map((w) => (
                <tr key={w.id} className={!w.isActive ? 'opacity-50' : ''}>
                  <td className="py-2.5 font-mono-tabular font-bold">{toLatinDigits(w.code)}</td>
                  <td className="py-2.5 font-semibold">
                    {w.name}{' '}
                    {w.isDefault && (
                      <span className="ms-1 text-[10px] px-1.5 py-0.5 rounded bg-theme-primary-soft text-theme-primary">
                        {t('defaultLabel')}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 text-slate-500">{w.location || '—'}</td>
                  <td className="py-2.5">{w.isActive ? t('active') : t('archived')}</td>
                  <td className="py-2.5 text-end space-x-2 rtl:space-x-reverse">
                    <button
                      type="button"
                      onClick={() => setEditingWh(w)}
                      className="text-theme-primary font-semibold hover:underline inline-flex items-center gap-1"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>{t('edit')}</span>
                    </button>
                    {session && !w.isDefault && w.isActive && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            message: t('confirmDeleteWarehouse'),
                            onConfirm: async () => {
                              const res = await archiveOrDeleteWarehouse(session, w.id);
                              showToast('info', `${w.name}: ${res}`);
                            },
                          })
                        }
                        className="text-red-500 hover:underline inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {session && !w.isActive && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await restoreWarehouse(session, w.id);
                            showToast('success', locale === 'ar' ? 'تمت استعادة المستودع' : 'Warehouse restored');
                          } catch (err) {
                            showToast('error', (err as Error).message);
                          }
                        }}
                        className="text-emerald-700 dark:text-emerald-400 font-semibold hover:underline inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{locale === 'ar' ? 'استعادة' : 'Restore'}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* WAREHOUSE MODAL */}
      {editingWh && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await saveWarehouse(session, {
                  ...editingWh,
                  code: editingWh.code || 'WH-02',
                  name: editingWh.name || 'Warehouse',
                });
                setEditingWh(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('warehouse')}</h3>
            <input
              type="text"
              required
              placeholder={t('code')}
              value={editingWh.code || ''}
              onChange={(e) => setEditingWh({ ...editingWh, code: toLatinDigits(e.target.value).toUpperCase() })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('fullName')}
              value={editingWh.name || ''}
              onChange={(e) => setEditingWh({ ...editingWh, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              placeholder={t('location')}
              value={editingWh.location || ''}
              onChange={(e) => setEditingWh({ ...editingWh, location: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={editingWh.isDefault ?? false}
                onChange={(e) => setEditingWh({ ...editingWh, isDefault: e.target.checked })}
              />
              <span>{t('defaultLabel')}</span>
            </label>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingWh(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADJUSTMENT MODAL */}
      {adjModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleAdjustment}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">
              {locale === 'ar' ? 'تسوية المخزون' : locale === 'fr' ? 'Ajustement de stock' : 'Stock Adjustment'}
            </h3>
            <select
              value={adjProductId}
              onChange={(e) => setAdjProductId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {getLocalizedName(p, locale)} ({num(p.currentStock)})
                </option>
              ))}
            </select>
            <select
              value={adjWarehouseId}
              onChange={(e) => setAdjWarehouseId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {activeWarehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <select
              value={adjType}
              onChange={(e) => setAdjType(e.target.value as 'adjustment_in' | 'adjustment_out' | 'damaged_out')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="adjustment_in">
                + {locale === 'ar' ? 'تسوية بالزيادة' : locale === 'fr' ? 'Ajustement positif' : 'Adjustment In'}
              </option>
              <option value="adjustment_out">
                - {locale === 'ar' ? 'تسوية بالنقص' : locale === 'fr' ? 'Ajustement négatif' : 'Adjustment Out'}
              </option>
              <option value="damaged_out">
                - {locale === 'ar' ? 'إتلاف / خسارة' : locale === 'fr' ? 'Démarque / Endommagé' : 'Damaged Out'}
              </option>
            </select>
            <input
              type="number"
              step="0.1"
              min="0.1"
              value={adjQty}
              onChange={(e) => setAdjQty(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('reasonPromptPlaceholder')}
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setAdjModal(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TRANSFER MODAL */}
      {trfModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleTransfer}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">
              {locale === 'ar' ? 'تحويل بين المستودعات' : locale === 'fr' ? 'Transfert entre entrepôts' : 'Warehouse Transfer'}
            </h3>
            <select
              value={trfProductId}
              onChange={(e) => setTrfProductId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {getLocalizedName(p, locale)}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={trfFrom}
                onChange={(e) => setTrfFrom(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
              >
                {activeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
              <select
                value={trfTo}
                onChange={(e) => setTrfTo(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
              >
                {activeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="number"
              step="0.1"
              min="0.1"
              value={trfQty}
              onChange={(e) => setTrfQty(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              value={trfReason}
              onChange={(e) => setTrfReason(e.target.value)}
              placeholder={t('reasonPromptPlaceholder')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setTrfModal(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmState?.open)}
        title={t('confirmDeleteTitle')}
        message={confirmState?.message || ''}
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          if (!confirmState) return;
          try {
            await confirmState.onConfirm();
          } catch (err) {
            showToast('error', (err as Error).message);
          } finally {
            setConfirmState(null);
          }
        }}
      />

      {/* EDIT BATCH MODAL */}
      {editingBatch && session && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await editBatch(session, editingBatch.batch.id, {
                  batchNumber: editingBatch.batchNumber,
                  manufacturingDate: editingBatch.manufacturingDate || undefined,
                  expirationDate: editingBatch.expirationDate || undefined,
                  storageLocation: editingBatch.storageLocation || undefined,
                  qtyRemaining: Number(editingBatch.qtyRemaining),
                  reason: editingBatch.reason || undefined,
                });
                setEditingBatch(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">
              {t('edit')}: {toLatinDigits(editingBatch.batch.batchNumber)}
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold mb-1">{t('batchNumber')}</label>
                <input
                  type="text"
                  required
                  value={editingBatch.batchNumber}
                  onChange={(e) => setEditingBatch({ ...editingBatch, batchNumber: toLatinDigits(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('quantity')}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={editingBatch.qtyRemaining}
                  onChange={(e) => setEditingBatch({ ...editingBatch, qtyRemaining: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{locale === 'ar' ? 'تاريخ الإنتاج' : 'Mfg Date'}</label>
                <input
                  type="date"
                  value={editingBatch.manufacturingDate}
                  onChange={(e) => setEditingBatch({ ...editingBatch, manufacturingDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('expirationDate')}</label>
                <input
                  type="date"
                  value={editingBatch.expirationDate}
                  onChange={(e) => setEditingBatch({ ...editingBatch, expirationDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                />
              </div>
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('location')}</label>
              <input
                type="text"
                value={editingBatch.storageLocation}
                onChange={(e) => setEditingBatch({ ...editingBatch, storageLocation: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('reasonPromptPlaceholder')}</label>
              <input
                type="text"
                value={editingBatch.reason}
                onChange={(e) => setEditingBatch({ ...editingBatch, reason: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div className="flex gap-2 pt-1">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setEditingBatch(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <CameraScannerModal
        open={stocktakeCameraOpen}
        onClose={() => setStocktakeCameraOpen(false)}
        onDetected={(code) => {
          void handleStocktakeScan(code);
        }}
      />
      <PhoneScannerConnectModal open={stocktakePhoneOpen} onClose={() => setStocktakePhoneOpen(false)} />
      <PrintRecoveryModal
        open={printRecovery.open}
        job={printRecovery.job}
        errorMessage={printRecovery.error}
        onClose={() => setPrintRecovery({ open: false, job: null, error: null })}
      />
    </div>
  );
};
