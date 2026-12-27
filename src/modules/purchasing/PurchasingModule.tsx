import React, { useMemo, useState } from 'react';
import { Eye, FileText, PackageCheck, Pencil, Plus, RotateCcw, Search, Trash2, Truck, Wallet, XCircle } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PaginationControls } from '../../components/common/PaginationControls';
import { db } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import { fromMinor, toMinor } from '../../domain/money';
import type { PurchaseOrder, PurchaseStatus, Supplier } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import { settleSupplierDebt } from '../../services/crmDebtService';
import {
  archiveOrDeleteSupplier,
  cancelPurchaseOrder,
  createPurchaseOrder,
  receivePurchaseGoods,
  restoreSupplier,
  saveSupplier,
  updatePurchaseOrderDraft,
} from '../../services/purchasingService';
import { processSupplierReturn } from '../../services/returnsStocktakeService';
import { useAppStore } from '../../store/useAppStore';

export const PurchasingModule: React.FC = () => {
  const { t, locale, money, num, fmtDate } = useTranslation();
  const { session, showToast } = useAppStore();

  const [tab, setTab] = useState<'orders' | 'suppliers'>('orders');
  const [poModal, setPoModal] = useState(false);
  const [editingPoId, setEditingPoId] = useState<string | null>(null);
  const [detailPo, setDetailPo] = useState<PurchaseOrder | null>(null);
  const [supModal, setSupModal] = useState<Partial<Supplier> | null>(null);
  const [settleModal, setSettleModal] = useState<Supplier | null>(null);
  const [settleAmountMajor, setSettleAmountMajor] = useState('0');
  const [receivePo, setReceivePo] = useState<PurchaseOrder | null>(null);
  const [receiveLines, setReceiveLines] = useState<Record<string, { qty: number; batch: string; exp: string }>>({});
  const [receivePaidMajor, setReceivePaidMajor] = useState('0');
  const [receiveRegId, setReceiveRegId] = useState('');
  const [returnPo, setReturnPo] = useState<PurchaseOrder | null>(null);
  const [returnLines, setReturnLines] = useState<Record<string, number>>({});
  const [returnReason, setReturnReason] = useState('');
  const [returnMethod, setReturnMethod] = useState<'debt_reduction' | 'cash'>('debt_reduction');

  // Search / Filter / Sort / Pagination — Orders
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState<'all' | PurchaseStatus>('all');
  const [orderSort, setOrderSort] = useState<'date_desc' | 'date_asc' | 'total_desc'>('date_desc');
  const [orderPage, setOrderPage] = useState(1);
  const [orderPageSize, setOrderPageSize] = useState(10);

  // Search / Filter / Sort / Pagination — Suppliers
  const [supSearch, setSupSearch] = useState('');
  const [supStatusFilter, setSupStatusFilter] = useState<'all' | 'active' | 'archived'>('active');
  const [supDebtOnly, setSupDebtOnly] = useState(false);
  const [supSort, setSupSort] = useState<'name' | 'debt_desc'>('name');
  const [supPage, setSupPage] = useState(1);
  const [supPageSize, setSupPageSize] = useState(10);

  // Confirm dialogs
  const [confirmCancelPo, setConfirmCancelPo] = useState<PurchaseOrder | null>(null);
  const [confirmDeleteSupplier, setConfirmDeleteSupplier] = useState<Supplier | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // New PO form state
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poWarehouseId, setPoWarehouseId] = useState('wh_main');
  const [poShippingMajor, setPoShippingMajor] = useState('0');
  const [poExtraMajor, setPoExtraMajor] = useState('0');
  const [poPaidMajor, setPoPaidMajor] = useState('0');
  const [poReceiveNow, setPoReceiveNow] = useState(true);
  const [poCashRegisterId, setPoCashRegisterId] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [statementSupplierId, setStatementSupplierId] = useState<string | null>(null);
  const [returnRegId, setReturnRegId] = useState('');
  const [settleMethod, setSettleMethod] = useState<'cash' | 'transfer'>('cash');
  const [settleRegId, setSettleRegId] = useState('');
  const [poLines, setPoLines] = useState<
    Array<{ productId: string; qtyOrdered: number; unitCostMajor: number; batchNumber: string; expirationDate: string }>
  >([]);

  const suppliers = useLiveQuery(() => db.suppliers.toArray(), []) || [];
  const orders = useLiveQuery(() => db.purchaseOrders.orderBy('createdAt').reverse().toArray(), []) || [];
  const purchaseItems = useLiveQuery(() => db.purchaseItems.toArray(), []) || [];
  const payments = useLiveQuery(() => db.payments.orderBy('createdAt').reverse().toArray(), []) || [];
  const products = useLiveQuery(() => db.products.filter((p) => p.status === 'active').toArray(), []) || [];
  const registers = useLiveQuery(() => db.cashRegisters.filter((r) => r.isActive).toArray(), []) || [];
  const warehouses = useLiveQuery(() => db.warehouses.filter((w) => w.isActive).toArray(), []) || [];

  const supMap = useMemo(() => new Map(suppliers.map((s) => [s.id, s])), [suppliers]);
  const whMap = useMemo(() => new Map(warehouses.map((w) => [w.id, w])), [warehouses]);

  const activeSuppliers = useMemo(() => suppliers.filter((s) => s.isActive), [suppliers]);

  const totalPayablesMinor = useMemo(
    () => suppliers.reduce((a, s) => a + s.currentBalanceMinor, 0),
    [suppliers]
  );

  const poStatusLabel = (st: PurchaseStatus) => {
    const labels: Record<PurchaseStatus, Record<string, string>> = {
      draft: { ar: 'مسودة', fr: 'Brouillon', en: 'Draft' },
      ordered: { ar: 'مطلوب', fr: 'Commandé', en: 'Ordered' },
      partial: { ar: 'استلام جزئي', fr: 'Partiel', en: 'Partial' },
      received: { ar: 'مستلم', fr: 'Reçu', en: 'Received' },
      cancelled: { ar: 'ملغى', fr: 'Annulé', en: 'Cancelled' },
      returned: { ar: 'مرتجع', fr: 'Retourné', en: 'Returned' },
    };
    return labels[st]?.[locale] || st;
  };

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase();
    const list = orders.filter((po) => {
      if (orderStatusFilter !== 'all' && po.status !== orderStatusFilter) return false;
      if (!q) return true;
      const supName = (supMap.get(po.supplierId)?.name || '').toLowerCase();
      return (
        po.poNumber.toLowerCase().includes(q) ||
        supName.includes(q) ||
        (po.notes || '').toLowerCase().includes(q)
      );
    });
    list.sort((a, b) => {
      if (orderSort === 'date_asc') return a.createdAt.localeCompare(b.createdAt);
      if (orderSort === 'total_desc') return b.totalMinor - a.totalMinor;
      return b.createdAt.localeCompare(a.createdAt);
    });
    return list;
  }, [orders, orderSearch, orderStatusFilter, orderSort, supMap]);

  const pagedOrders = useMemo(() => {
    const start = (orderPage - 1) * orderPageSize;
    return filteredOrders.slice(start, start + orderPageSize);
  }, [filteredOrders, orderPage, orderPageSize]);

  const filteredSuppliers = useMemo(() => {
    const q = supSearch.trim().toLowerCase();
    const list = suppliers.filter((s) => {
      if (supStatusFilter === 'active' && !s.isActive) return false;
      if (supStatusFilter === 'archived' && s.isActive) return false;
      if (supDebtOnly && s.currentBalanceMinor <= 0) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.company.toLowerCase().includes(q) ||
        s.code.toLowerCase().includes(q) ||
        s.phone.toLowerCase().includes(q)
      );
    });
    list.sort((a, b) => {
      if (supSort === 'debt_desc') return b.currentBalanceMinor - a.currentBalanceMinor;
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [suppliers, supSearch, supStatusFilter, supDebtOnly, supSort]);

  const pagedSuppliers = useMemo(() => {
    const start = (supPage - 1) * supPageSize;
    return filteredSuppliers.slice(start, start + supPageSize);
  }, [filteredSuppliers, supPage, supPageSize]);

  const openNewPo = () => {
    setEditingPoId(null);
    setPoSupplierId(activeSuppliers[0]?.id || suppliers[0]?.id || '');
    setPoWarehouseId(warehouses[0]?.id || 'wh_main');
    setPoCashRegisterId(registers[0]?.id || '');
    setPoShippingMajor('0');
    setPoExtraMajor('0');
    setPoPaidMajor('0');
    setPoNotes('');
    setPoReceiveNow(true);
    const p = products[0];
    setPoLines(
      p
        ? [
            {
              productId: p.id,
              qtyOrdered: 10,
              unitCostMajor: fromMinor(p.lastPurchaseCostMinor || p.costMinor),
              batchNumber: `LOT-${Date.now().toString().slice(-5)}`,
              expirationDate: '',
            },
          ]
        : []
    );
    setPoModal(true);
  };

  const openEditPo = (po: PurchaseOrder) => {
    const items = purchaseItems.filter((i) => i.purchaseOrderId === po.id);
    setEditingPoId(po.id);
    setPoSupplierId(po.supplierId);
    setPoWarehouseId(po.warehouseId);
    setPoCashRegisterId(registers[0]?.id || '');
    setPoShippingMajor(String(fromMinor(po.shippingCostMinor || 0)));
    setPoExtraMajor(String(fromMinor(po.extraCostMinor || 0)));
    setPoPaidMajor('0');
    setPoNotes(po.notes || '');
    setPoReceiveNow(false);
    setPoLines(
      items.map((it) => ({
        productId: it.productId,
        qtyOrdered: it.qtyOrdered,
        unitCostMajor: fromMinor(it.unitCostMinor),
        batchNumber: it.batchNumber || `LOT-${Date.now().toString().slice(-5)}`,
        expirationDate: it.expirationDate || '',
      }))
    );
    setPoModal(true);
  };

  const poSubtotalMinor = useMemo(
    () => poLines.reduce((acc, l) => acc + toMinor((Number(l.qtyOrdered) || 0) * (Number(l.unitCostMajor) || 0)), 0),
    [poLines]
  );
  const poTotalPreviewMinor = useMemo(
    () =>
      poSubtotalMinor +
      toMinor(parseFloat(poShippingMajor || '0') || 0) +
      toMinor(parseFloat(poExtraMajor || '0') || 0),
    [poSubtotalMinor, poShippingMajor, poExtraMajor]
  );

  const methodLabel = (m: string) => {
    const map: Record<string, string> = {
      cash: t('cash'),
      card: t('card'),
      transfer: t('transfer'),
      credit: t('credit'),
      store_credit: t('storeCredit'),
    };
    return map[m] || m;
  };

  const handleCreatePo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    if (!poSupplierId) {
      showToast('error', locale === 'ar' ? 'يرجى اختيار المورد' : locale === 'fr' ? 'Veuillez choisir un fournisseur' : 'Please select a supplier');
      return;
    }
    if (poLines.length === 0) {
      showToast('error', locale === 'ar' ? 'يرجى إضافة منتج واحد على الأقل' : locale === 'fr' ? 'Ajoutez au moins un produit' : 'Please add at least one product line');
      return;
    }
    try {
      const mappedItems = poLines.map((l) => ({
        productId: l.productId,
        qtyOrdered: l.qtyOrdered,
        unitCostMinor: toMinor(l.unitCostMajor),
        batchNumber: l.batchNumber,
        expirationDate: l.expirationDate || undefined,
      }));
      if (editingPoId) {
        const updated = await updatePurchaseOrderDraft(session, editingPoId, {
          supplierId: poSupplierId,
          warehouseId: poWarehouseId,
          shippingCostMinor: toMinor(parseFloat(poShippingMajor || '0') || 0),
          extraCostMinor: toMinor(parseFloat(poExtraMajor || '0') || 0),
          notes: poNotes || undefined,
          items: mappedItems,
        });
        setPoModal(false);
        setEditingPoId(null);
        showToast('success', toLatinDigits(updated.poNumber));
      } else {
        const po = await createPurchaseOrder(session, {
          supplierId: poSupplierId,
          warehouseId: poWarehouseId,
          shippingCostMinor: toMinor(parseFloat(poShippingMajor || '0') || 0),
          extraCostMinor: toMinor(parseFloat(poExtraMajor || '0') || 0),
          paidMinor: toMinor(parseFloat(poPaidMajor || '0') || 0),
          cashRegisterId: poCashRegisterId || undefined,
          receiveImmediately: poReceiveNow,
          notes: poNotes || undefined,
          items: mappedItems,
        });
        setPoModal(false);
        showToast('success', toLatinDigits(po.poNumber));
      }
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleSaveSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !supModal) return;
    try {
      await saveSupplier(session, {
        ...supModal,
        name: supModal.name || '',
        company: supModal.company || supModal.name || '',
        phone: supModal.phone || '',
      });
      setSupModal(null);
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleSettleSupplier = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !settleModal) return;
    try {
      await settleSupplierDebt(session, {
        supplierId: settleModal.id,
        amountMinor: toMinor(parseFloat(settleAmountMajor || '0') || 0),
        method: settleMethod,
        cashRegisterId: settleMethod === 'cash' ? settleRegId || registers[0]?.id : undefined,
      });
      setSettleModal(null);
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const executeCancelPo = async () => {
    if (!session || !confirmCancelPo) return;
    setConfirmBusy(true);
    try {
      await cancelPurchaseOrder(session, confirmCancelPo.id, 'Cancelled from purchasing module');
      showToast('info', `${toLatinDigits(confirmCancelPo.poNumber)}: ${t('cancelOrder')}`);
      setConfirmCancelPo(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeleteSupplier = async () => {
    if (!session || !confirmDeleteSupplier) return;
    setConfirmBusy(true);
    try {
      const res = await archiveOrDeleteSupplier(session, confirmDeleteSupplier.id);
      showToast('success', res === 'archived' ? t('archive') : t('delete'));
      setConfirmDeleteSupplier(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const newOrderLabel = locale === 'ar' ? 'فاتورة شراء جديدة' : locale === 'fr' ? 'Nouvel achat' : 'New Purchase Order';
  const ordersTabLabel = locale === 'ar' ? 'أوامر الشراء والاستلام' : locale === 'fr' ? 'Commandes & Réceptions' : 'Purchase Orders';
  const receiveLabel = locale === 'ar' ? 'استلام' : locale === 'fr' ? 'Réceptionner' : 'Receive';
  const settleLabel = locale === 'ar' ? 'تسديد' : locale === 'fr' ? 'Régler' : 'Settle';
  const statementLabel = locale === 'ar' ? 'كشف الحساب' : locale === 'fr' ? 'Relevé compte' : 'Statement';
  const payDueOnlyLabel = locale === 'ar' ? 'لهم مستحقات فقط' : locale === 'fr' ? 'Soldes dus uniquement' : 'Payable Balance Only';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setTab('orders')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === 'orders' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'}`}
            >
              {ordersTabLabel}
            </button>
            <button
              type="button"
              onClick={() => setTab('suppliers')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${tab === 'suppliers' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'}`}
            >
              {t('supplier')}
            </button>
          </div>
          <div>
            <div className="text-xs text-slate-500">{t('supplierPayables')}</div>
            <div className="text-lg font-bold font-mono-tabular text-amber-600">{money(totalPayablesMinor)}</div>
          </div>
        </div>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={() =>
              setSupModal({ name: '', company: '', phone: '', address: '', email: '', paymentTermsDays: 30, creditLimitMinor: 0, isActive: true })
            }
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            + {t('addSupplier')}
          </button>
          <button
            type="button"
            onClick={openNewPo}
            className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3.5 py-2 text-xs font-semibold text-white"
          >
            <Plus className="w-4 h-4" />
            <span>{newOrderLabel}</span>
          </button>
        </div>
      </div>

      {tab === 'orders' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
            <div className="md:col-span-6 relative">
              <Search className="w-4 h-4 text-slate-400 absolute top-2.5 start-3" />
              <input
                type="text"
                value={orderSearch}
                onChange={(e) => {
                  setOrderSearch(e.target.value);
                  setOrderPage(1);
                }}
                placeholder={`${t('search')} (#, ${t('supplier')}, ${t('notes')})...`}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-9 pe-3 py-2 text-xs"
              />
            </div>
            <select
              value={orderStatusFilter}
              onChange={(e) => {
                setOrderStatusFilter(e.target.value as 'all' | PurchaseStatus);
                setOrderPage(1);
              }}
              className="md:col-span-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="all">{t('allStatuses')}</option>
              {(['ordered', 'partial', 'received', 'cancelled', 'returned'] as PurchaseStatus[]).map((st) => (
                <option key={st} value={st}>
                  {poStatusLabel(st)}
                </option>
              ))}
            </select>
            <select
              value={orderSort}
              onChange={(e) => setOrderSort(e.target.value as 'date_desc' | 'date_asc' | 'total_desc')}
              className="md:col-span-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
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
                  <th className="py-2 text-start">{t('supplier')}</th>
                  <th className="py-2 text-start">{t('warehouse')}</th>
                  <th className="py-2 text-start">{t('date')}</th>
                  <th className="py-2 text-start">{t('status')}</th>
                  <th className="py-2 text-end">{t('grandTotal')}</th>
                  <th className="py-2 text-end">{t('paidAmount')}</th>
                  <th className="py-2 text-end">{t('balanceDue')}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {pagedOrders.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  pagedOrders.map((po) => (
                    <tr key={po.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 font-mono-tabular font-bold">{toLatinDigits(po.poNumber)}</td>
                      <td className="py-2.5">{supMap.get(po.supplierId)?.name || po.supplierId}</td>
                      <td className="py-2.5 text-slate-500">{whMap.get(po.warehouseId)?.name || po.warehouseId}</td>
                      <td className="py-2.5 font-mono-tabular text-slate-500">{fmtDate(po.createdAt)}</td>
                      <td className="py-2.5">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                            po.status === 'received'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : po.status === 'cancelled'
                                ? 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                                : po.status === 'partial'
                                  ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {poStatusLabel(po.status)}
                        </span>
                      </td>
                      <td className="py-2.5 text-end font-mono-tabular font-semibold">{money(po.totalMinor)}</td>
                      <td className="py-2.5 text-end font-mono-tabular text-emerald-700 dark:text-emerald-400">{money(po.paidMinor)}</td>
                      <td className="py-2.5 text-end font-mono-tabular text-amber-600">{money(po.balanceDueMinor)}</td>
                      <td className="py-2.5 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setDetailPo(po)}
                          className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>{t('purchaseDetails')}</span>
                        </button>
                        {(po.status === 'ordered' || po.status === 'partial') && (
                          <button
                            type="button"
                            onClick={() => {
                              const items = purchaseItems.filter((i) => i.purchaseOrderId === po.id);
                              const init: Record<string, { qty: number; batch: string; exp: string }> = {};
                              for (const it of items) {
                                init[it.id] = {
                                  qty: Math.max(0, Number((it.qtyOrdered - it.qtyReceived).toFixed(4))),
                                  batch: it.batchNumber || `PO-${po.poNumber.slice(-4)}`,
                                  exp: it.expirationDate || '',
                                };
                              }
                              setReceiveLines(init);
                              setReceivePaidMajor('0');
                              setReceiveRegId(registers[0]?.id || '');
                              setReceivePo(po);
                            }}
                            className="inline-flex items-center gap-1 text-theme-primary font-semibold hover:underline"
                          >
                            <PackageCheck className="w-3.5 h-3.5" />
                            <span>{receiveLabel}</span>
                          </button>
                        )}
                        {(po.status === 'received' || po.status === 'partial') && (
                          <button
                            type="button"
                            onClick={() => {
                              setReturnLines({});
                              setReturnReason('');
                              setReturnRegId(registers[0]?.id || '');
                              setReturnPo(po);
                            }}
                            className="inline-flex items-center gap-1 text-amber-600 font-semibold hover:underline"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{t('supplierReturn')}</span>
                          </button>
                        )}
                        {(po.status === 'draft' || po.status === 'ordered') &&
                          purchaseItems.filter((i) => i.purchaseOrderId === po.id).every((i) => i.qtyReceived === 0) &&
                          session && (
                            <button
                              type="button"
                              onClick={() => openEditPo(po)}
                              className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-400 font-semibold hover:underline"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>{t('edit')}</span>
                            </button>
                          )}
                        {(po.status === 'draft' || po.status === 'ordered') && session && (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelPo(po)}
                            className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>{t('cancelOrder')}</span>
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
            page={orderPage}
            pageSize={orderPageSize}
            totalItems={filteredOrders.length}
            onPageChange={setOrderPage}
            onPageSizeChange={setOrderPageSize}
          />
        </div>
      )}

      {tab === 'suppliers' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
            <div className="md:col-span-5 relative">
              <Search className="w-4 h-4 text-slate-400 absolute top-2.5 start-3" />
              <input
                type="text"
                value={supSearch}
                onChange={(e) => {
                  setSupSearch(e.target.value);
                  setSupPage(1);
                }}
                placeholder={`${t('search')} (${t('supplier')}, ${t('code')}, ${t('phone')})...`}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-9 pe-3 py-2 text-xs"
              />
            </div>
            <select
              value={supStatusFilter}
              onChange={(e) => {
                setSupStatusFilter(e.target.value as 'all' | 'active' | 'archived');
                setSupPage(1);
              }}
              className="md:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="active">{t('active')}</option>
              <option value="archived">{t('archived')}</option>
              <option value="all">{t('allStatuses')}</option>
            </select>
            <select
              value={supSort}
              onChange={(e) => setSupSort(e.target.value as 'name' | 'debt_desc')}
              className="md:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="name">{t('sortName')}</option>
              <option value="debt_desc">{t('sortDebtDesc')}</option>
            </select>
            <label className="md:col-span-3 inline-flex items-center gap-2 text-xs font-semibold px-2 cursor-pointer">
              <input
                type="checkbox"
                checked={supDebtOnly}
                onChange={(e) => {
                  setSupDebtOnly(e.target.checked);
                  setSupPage(1);
                }}
              />
              <span>{payDueOnlyLabel}</span>
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">#</th>
                  <th className="py-2 text-start">{t('supplier')}</th>
                  <th className="py-2 text-start">{t('phone')}</th>
                  <th className="py-2 text-start">{t('status')}</th>
                  <th className="py-2 text-end">{t('supplierPayables')}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {pagedSuppliers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  pagedSuppliers.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 font-mono-tabular">{toLatinDigits(s.code)}</td>
                      <td className="py-2.5">
                        <div className="font-semibold">{s.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {s.company}
                          {s.email ? ` • ${s.email}` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 font-mono-tabular">{toLatinDigits(s.phone)}</td>
                      <td className="py-2.5">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-[10px] font-semibold ${
                            s.isActive
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                              : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                          }`}
                        >
                          {s.isActive ? t('active') : t('archived')}
                        </span>
                      </td>
                      <td className={`py-2.5 text-end font-mono-tabular font-bold ${s.currentBalanceMinor > 0 ? 'text-amber-600' : 'text-emerald-700'}`}>
                        {money(s.currentBalanceMinor)}
                      </td>
                      <td className="py-2.5 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setStatementSupplierId(s.id)}
                          className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>{statementLabel}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSupModal(s)}
                          className="text-theme-primary font-semibold hover:underline"
                        >
                          {t('edit')}
                        </button>
                        {s.currentBalanceMinor > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setSettleModal(s);
                              setSettleMethod('cash');
                              setSettleRegId(registers[0]?.id || '');
                              setSettleAmountMajor(String(fromMinor(s.currentBalanceMinor)));
                            }}
                            className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold hover:underline"
                          >
                            <Wallet className="w-3.5 h-3.5" />
                            <span>{settleLabel}</span>
                          </button>
                        )}
                        {!s.isActive && session && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await restoreSupplier(session, s.id);
                                showToast('success', locale === 'ar' ? 'تمت استعادة المورد' : 'Supplier restored');
                              } catch (err) {
                                showToast('error', (err as Error).message);
                              }
                            }}
                            className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold hover:underline"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{locale === 'ar' ? 'استعادة' : 'Restore'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSupplier(s)}
                          className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{t('delete')}</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <PaginationControls
            page={supPage}
            pageSize={supPageSize}
            totalItems={filteredSuppliers.length}
            onPageChange={setSupPage}
            onPageSizeChange={setSupPageSize}
          />
        </div>
      )}

      {/* PURCHASE ORDER DETAILS MODAL */}
      {detailPo && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h3 className="text-sm font-bold">
                {t('purchaseDetails')}: <span className="font-mono-tabular">{toLatinDigits(detailPo.poNumber)}</span>
              </h3>
              <button
                type="button"
                onClick={() => setDetailPo(null)}
                className="rounded border border-slate-300 dark:border-slate-700 px-3 py-1 font-semibold"
              >
                {t('close')}
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-50 dark:bg-slate-800/40 rounded-lg p-3">
              <div>
                <div className="text-slate-500">{t('supplier')}</div>
                <div className="font-semibold">{supMap.get(detailPo.supplierId)?.name || detailPo.supplierId}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('warehouse')}</div>
                <div className="font-semibold">{whMap.get(detailPo.warehouseId)?.name || detailPo.warehouseId}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('date')}</div>
                <div className="font-mono-tabular font-semibold">{fmtDate(detailPo.createdAt)}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('status')}</div>
                <div className="font-semibold">{poStatusLabel(detailPo.status)}</div>
              </div>
            </div>
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-1.5 text-start">{t('navProducts')}</th>
                  <th className="py-1.5 text-end">{t('quantity')}</th>
                  <th className="py-1.5 text-end">{t('cost')}</th>
                  <th className="py-1.5 text-start">{t('batchNumber')}</th>
                  <th className="py-1.5 text-end">{t('total')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {purchaseItems
                  .filter((i) => i.purchaseOrderId === detailPo.id)
                  .map((i) => (
                    <tr key={i.id}>
                      <td className="py-2 font-semibold">{i.productNameSnapshot}</td>
                      <td className="py-2 text-end font-mono-tabular">
                        {num(i.qtyReceived)} / {num(i.qtyOrdered)}
                      </td>
                      <td className="py-2 text-end font-mono-tabular">{money(i.unitCostMinor)}</td>
                      <td className="py-2 font-mono-tabular">{toLatinDigits(i.batchNumber || '—')}</td>
                      <td className="py-2 text-end font-mono-tabular font-semibold">{money(i.totalMinor)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            <div className="grid grid-cols-3 gap-2 border-t border-slate-200 dark:border-slate-800 pt-3 font-mono-tabular">
              <div>
                <span className="text-slate-500">{t('grandTotal')}: </span>
                <span className="font-bold">{money(detailPo.totalMinor)}</span>
              </div>
              <div>
                <span className="text-slate-500">{t('paidAmount')}: </span>
                <span className="font-bold text-emerald-700">{money(detailPo.paidMinor)}</span>
              </div>
              <div>
                <span className="text-slate-500">{t('balanceDue')}: </span>
                <span className="font-bold text-amber-600">{money(detailPo.balanceDueMinor)}</span>
              </div>
            </div>
            {detailPo.notes && <div className="text-slate-500 bg-slate-50 dark:bg-slate-800/30 p-2 rounded">{detailPo.notes}</div>}
          </div>
        </div>
      )}

      {/* NEW PURCHASE ORDER MODAL */}
      {poModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleCreatePo}
            className="w-full max-w-3xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs"
          >
            <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <Truck className="w-4 h-4 text-theme-primary" />
              <h3 className="text-sm font-bold">
                {editingPoId
                  ? `${t('edit')} — ${locale === 'ar' ? 'أمر شراء' : 'Purchase Order'}`
                  : newOrderLabel}
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <div>
                <label className="block font-semibold mb-1">{t('supplier')}</label>
                <select
                  value={poSupplierId}
                  onChange={(e) => setPoSupplierId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {(activeSuppliers.length > 0 ? activeSuppliers : suppliers).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('warehouse')}</label>
                <select
                  value={poWarehouseId}
                  onChange={(e) => setPoWarehouseId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">{locale === 'ar' ? 'تكلفة الشحن' : locale === 'fr' ? 'Frais port' : 'Shipping Cost'}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={poShippingMajor}
                  onChange={(e) => setPoShippingMajor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{locale === 'ar' ? 'مصاريف إضافية' : locale === 'fr' ? 'Frais annexes' : 'Extra Costs'}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={poExtraMajor}
                  onChange={(e) => setPoExtraMajor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                />
              </div>
            </div>

            <div className="space-y-2 max-h-60 overflow-y-auto">
              {poLines.map((line, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-1.5 items-center border border-slate-200 dark:border-slate-800 rounded-lg p-2">
                  <select
                    value={line.productId}
                    onChange={(e) => {
                      const p = products.find((x) => x.id === e.target.value);
                      setPoLines((prev) =>
                        prev.map((row, i) =>
                          i === idx
                            ? {
                                ...row,
                                productId: e.target.value,
                                unitCostMajor: p ? fromMinor(p.costMinor) : row.unitCostMajor,
                              }
                            : row
                        )
                      );
                    }}
                    className="col-span-4 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5"
                  >
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {getLocalizedName(p, locale)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    value={line.qtyOrdered}
                    onChange={(e) =>
                      setPoLines((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, qtyOrdered: Number(e.target.value) } : row))
                      )
                    }
                    placeholder={t('quantity')}
                    className="col-span-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono-tabular"
                  />
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={line.unitCostMajor}
                    onChange={(e) =>
                      setPoLines((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, unitCostMajor: Number(e.target.value) } : row))
                      )
                    }
                    placeholder={t('cost')}
                    className="col-span-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono-tabular"
                  />
                  <input
                    type="text"
                    value={line.batchNumber}
                    onChange={(e) =>
                      setPoLines((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, batchNumber: e.target.value } : row))
                      )
                    }
                    placeholder={t('batchNumber')}
                    className="col-span-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono-tabular"
                  />
                  <input
                    type="date"
                    value={line.expirationDate}
                    onChange={(e) =>
                      setPoLines((prev) =>
                        prev.map((row, i) => (i === idx ? { ...row, expirationDate: e.target.value } : row))
                      )
                    }
                    className="col-span-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1.5 font-mono-tabular"
                  />
                  <button
                    type="button"
                    disabled={poLines.length <= 1}
                    onClick={() => setPoLines((prev) => prev.filter((_, i) => i !== idx))}
                    title={t('delete')}
                    className="col-span-1 flex justify-center text-red-500 hover:text-red-700 disabled:opacity-30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
              <button
                type="button"
                onClick={() => {
                  const p = products[0];
                  if (!p) return;
                  setPoLines((prev) => [
                    ...prev,
                    {
                      productId: p.id,
                      qtyOrdered: 5,
                      unitCostMajor: fromMinor(p.costMinor),
                      batchNumber: `LOT-${Date.now().toString().slice(-4)}`,
                      expirationDate: '',
                    },
                  ]);
                }}
                className="text-theme-primary font-semibold"
              >
                + {t('addProduct')}
              </button>
            </div>

            <input
              type="text"
              value={poNotes}
              onChange={(e) => setPoNotes(e.target.value)}
              placeholder={t('notes')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />

            <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-mono-tabular">
              <span>
                {t('subtotal')}: <strong>{money(poSubtotalMinor)}</strong>
              </span>
              <span>
                {t('grandTotal')}: <strong className="text-theme-primary">{money(poTotalPreviewMinor)}</strong>
              </span>
            </div>

            {!editingPoId && (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 dark:border-slate-800 pt-3">
                <label className="inline-flex items-center gap-2 font-semibold">
                  <input type="checkbox" checked={poReceiveNow} onChange={(e) => setPoReceiveNow(e.target.checked)} />
                  <span>
                    {locale === 'ar'
                      ? 'استلام البضاعة للمخزون مباشرة وتحديث الدفعات والتكلفة المرجحة'
                      : locale === 'fr'
                        ? 'Réceptionner immédiatement en stock (lots & CMP)'
                        : 'Receive goods immediately into stock (batches & weighted cost)'}
                  </span>
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <span>{t('paidAmount')}:</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={poPaidMajor}
                    onChange={(e) => setPoPaidMajor(e.target.value)}
                    className="w-28 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono-tabular"
                  />
                  {(parseFloat(poPaidMajor || '0') || 0) > 0 && (
                    <select
                      value={poCashRegisterId}
                      onChange={(e) => setPoCashRegisterId(e.target.value)}
                      className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
                    >
                      <option value="">{t('transfer')}</option>
                      {registers.map((r) => (
                        <option key={r.id} value={r.id}>
                          {getLocalizedName(r, locale)} ({money(r.currentBalanceMinor)})
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            )}

            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2.5 font-bold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPoModal(false);
                  setEditingPoId(null);
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2.5 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* RECEIVE PO PARTIAL/FULL MODAL */}
      {receivePo && session && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const items = purchaseItems.filter((i) => i.purchaseOrderId === receivePo.id);
                await receivePurchaseGoods(session, {
                  purchaseOrderId: receivePo.id,
                  deliveries: items
                    .filter((i) => (receiveLines[i.id]?.qty ?? 0) > 0)
                    .map((i) => ({
                      purchaseItemId: i.id,
                      qtyToReceive: receiveLines[i.id].qty,
                      batchNumber: receiveLines[i.id].batch,
                      expirationDate: receiveLines[i.id].exp || undefined,
                    })),
                  paidMinor: toMinor(parseFloat(receivePaidMajor || '0') || 0),
                  cashRegisterId: receiveRegId || undefined,
                });
                setReceivePo(null);
                showToast('success', receiveLabel);
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs"
          >
            <h3 className="text-sm font-bold">
              {receiveLabel}: <span className="font-mono-tabular">{toLatinDigits(receivePo.poNumber)}</span>
            </h3>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {purchaseItems
                .filter((i) => i.purchaseOrderId === receivePo.id)
                .map((i) => {
                  const rem = Math.max(0, Number((i.qtyOrdered - i.qtyReceived).toFixed(4)));
                  const row = receiveLines[i.id] || { qty: rem, batch: i.batchNumber || '', exp: i.expirationDate || '' };
                  return (
                    <div key={i.id} className="grid grid-cols-12 gap-2 items-center border-b border-slate-100 dark:border-slate-800 py-2">
                      <div className="col-span-4">
                        <div className="font-semibold">{i.productNameSnapshot}</div>
                        <div className="text-[11px] text-slate-500 font-mono-tabular">
                          {num(rem)} / {num(i.qtyOrdered)}
                        </div>
                      </div>
                      <input
                        type="number"
                        min="0"
                        max={rem}
                        step="0.1"
                        value={row.qty}
                        onChange={(e) =>
                          setReceiveLines((prev) => ({
                            ...prev,
                            [i.id]: { ...row, qty: Number(e.target.value) },
                          }))
                        }
                        className="col-span-2 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                      />
                      <input
                        type="text"
                        placeholder={t('batchNumber')}
                        value={row.batch}
                        onChange={(e) =>
                          setReceiveLines((prev) => ({
                            ...prev,
                            [i.id]: { ...row, batch: e.target.value },
                          }))
                        }
                        className="col-span-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                      />
                      <input
                        type="date"
                        value={row.exp}
                        onChange={(e) =>
                          setReceiveLines((prev) => ({
                            ...prev,
                            [i.id]: { ...row, exp: e.target.value },
                          }))
                        }
                        className="col-span-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                      />
                    </div>
                  );
                })}
            </div>
            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                <label className="block font-semibold mb-1">{t('paidAmount')}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={receivePaidMajor}
                  onChange={(e) => setReceivePaidMajor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('cashBalance')}</label>
                <select
                  value={receiveRegId}
                  onChange={(e) => setReceiveRegId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
                >
                  <option value="">{t('transfer')}</option>
                  {registers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {getLocalizedName(r, locale)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-bold text-white">
                {t('confirm')}
              </button>
              <button
                type="button"
                onClick={() => setReceivePo(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SUPPLIER RETURN MODAL */}
      {returnPo && session && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const items = Object.entries(returnLines)
                  .filter(([, qty]) => qty > 0)
                  .map(([purchaseItemId, qty]) => ({ purchaseItemId, qty }));
                const ret = await processSupplierReturn(session, {
                  purchaseOrderId: returnPo.id,
                  refundMethod: returnMethod,
                  cashRegisterId: returnMethod === 'cash' ? returnRegId || registers[0]?.id : undefined,
                  reason: returnReason || t('supplierReturn'),
                  items,
                });
                setReturnPo(null);
                showToast('success', `${toLatinDigits(ret.returnNumber)} — ${money(ret.totalRefundMinor)}`);
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs"
          >
            <h3 className="text-sm font-bold">
              {t('supplierReturn')}: <span className="font-mono-tabular">{toLatinDigits(returnPo.poNumber)}</span>
            </h3>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {purchaseItems
                .filter((i) => i.purchaseOrderId === returnPo.id && i.qtyReceived > 0)
                .map((i) => (
                  <div key={i.id} className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 py-1.5">
                    <div>
                      <div className="font-semibold">{i.productNameSnapshot}</div>
                      <div className="text-slate-500 font-mono-tabular">{num(i.qtyReceived)}</div>
                    </div>
                    <input
                      type="number"
                      min="0"
                      max={i.qtyReceived}
                      step="0.1"
                      value={returnLines[i.id] ?? 0}
                      onChange={(e) => setReturnLines((prev) => ({ ...prev, [i.id]: Number(e.target.value) }))}
                      className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular text-end"
                    />
                  </div>
                ))}
            </div>
            <select
              value={returnMethod}
              onChange={(e) => setReturnMethod(e.target.value as 'debt_reduction' | 'cash')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
            >
              <option value="debt_reduction">
                {locale === 'ar' ? 'تخفيض مستحقات المورد' : locale === 'fr' ? 'Déduire dette fournisseur' : 'Reduce Supplier Payable'}
              </option>
              <option value="cash">
                {locale === 'ar' ? 'استرداد نقدي إلى الصندوق' : locale === 'fr' ? 'Remboursement espèces caisse' : 'Cash Refund to Register'}
              </option>
            </select>
            {returnMethod === 'cash' && (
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
              <button type="submit" className="flex-1 rounded-lg bg-amber-600 py-2 font-bold text-white">
                {t('confirm')}
              </button>
              <button
                type="button"
                onClick={() => setReturnPo(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SUPPLIER EDITOR MODAL */}
      {supModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveSupplier}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('supplier')}</h3>
            <input
              type="text"
              required
              placeholder={t('fullName')}
              value={supModal.name || ''}
              onChange={(e) => setSupModal({ ...supModal, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              required
              placeholder={locale === 'ar' ? 'اسم الشركة' : locale === 'fr' ? 'Entreprise' : 'Company'}
              value={supModal.company || ''}
              onChange={(e) => setSupModal({ ...supModal, company: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder={t('phone')}
                value={supModal.phone || ''}
                onChange={(e) => setSupModal({ ...supModal, phone: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
              <input
                type="email"
                placeholder={t('email')}
                value={supModal.email || ''}
                onChange={(e) => setSupModal({ ...supModal, email: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <input
              type="text"
              placeholder={t('address')}
              value={supModal.address || ''}
              onChange={(e) => setSupModal({ ...supModal, address: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold mb-1">{locale === 'ar' ? 'مهلة الدفع (أيام)' : locale === 'fr' ? 'Délai paiement (j)' : 'Payment Terms (days)'}</label>
                <input
                  type="number"
                  min="0"
                  value={supModal.paymentTermsDays ?? 30}
                  onChange={(e) => setSupModal({ ...supModal, paymentTermsDays: parseInt(e.target.value || '0', 10) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{locale === 'ar' ? 'سقف الائتمان' : locale === 'fr' ? 'Plafond crédit' : 'Credit Limit'}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={fromMinor(supModal.creditLimitMinor || 0)}
                  onChange={(e) =>
                    setSupModal({ ...supModal, creditLimitMinor: toMinor(parseFloat(e.target.value || '0') || 0) })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
            </div>
            <div className="flex gap-2 pt-1">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setSupModal(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SETTLE SUPPLIER DEBT MODAL */}
      {settleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSettleSupplier}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">
              {settleLabel}: {settleModal.name}
            </h3>
            <div className="text-slate-500 font-mono-tabular">
              {t('balanceDue')}: {money(settleModal.currentBalanceMinor)}
            </div>
            <select
              value={settleMethod}
              onChange={(e) => setSettleMethod(e.target.value as 'cash' | 'transfer')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
            >
              <option value="cash">{t('cash')}</option>
              <option value="transfer">{t('transfer')}</option>
            </select>
            {settleMethod === 'cash' && (
              <select
                value={settleRegId || registers[0]?.id || ''}
                onChange={(e) => setSettleRegId(e.target.value)}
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
              type="number"
              step="0.01"
              min="0.01"
              value={settleAmountMajor}
              onChange={(e) => setSettleAmountMajor(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg bg-emerald-700 py-2 font-semibold text-white">
                {t('confirm')}
              </button>
              <button
                type="button"
                onClick={() => setSettleModal(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SUPPLIER STATEMENT MODAL */}
      {statementSupplierId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h3 className="text-sm font-bold">
                {statementLabel}: {supMap.get(statementSupplierId)?.name}
              </h3>
              <button
                type="button"
                onClick={() => setStatementSupplierId(null)}
                className="rounded border border-slate-300 dark:border-slate-700 px-3 py-1 font-semibold"
              >
                {t('close')}
              </button>
            </div>

            <div className="space-y-3">
              <h4 className="font-bold text-slate-600 dark:text-slate-300">{ordersTabLabel}</h4>
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-1.5 text-start">#</th>
                    <th className="py-1.5 text-start">{t('date')}</th>
                    <th className="py-1.5 text-start">{t('status')}</th>
                    <th className="py-1.5 text-end">{t('grandTotal')}</th>
                    <th className="py-1.5 text-end">{t('paidAmount')}</th>
                    <th className="py-1.5 text-end">{t('balanceDue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {orders
                    .filter((po) => po.supplierId === statementSupplierId)
                    .map((po) => (
                      <tr key={po.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 font-mono-tabular font-semibold">{toLatinDigits(po.poNumber)}</td>
                        <td className="py-1.5 font-mono-tabular">{fmtDate(po.createdAt)}</td>
                        <td className="py-1.5">{poStatusLabel(po.status)}</td>
                        <td className="py-1.5 text-end font-mono-tabular">{money(po.totalMinor)}</td>
                        <td className="py-1.5 text-end font-mono-tabular text-emerald-700">{money(po.paidMinor)}</td>
                        <td className="py-1.5 text-end font-mono-tabular text-amber-600">{money(po.balanceDueMinor)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>

              <h4 className="font-bold text-slate-600 dark:text-slate-300 pt-2">{t('paymentsHistory')}</h4>
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-1.5 text-start">#</th>
                    <th className="py-1.5 text-start">{t('date')}</th>
                    <th className="py-1.5 text-start">{t('method')}</th>
                    <th className="py-1.5 text-start">{t('notes')}</th>
                    <th className="py-1.5 text-end">{t('amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {payments
                    .filter((p) => p.partyId === statementSupplierId)
                    .map((p) => (
                      <tr key={p.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 font-mono-tabular">{toLatinDigits(p.paymentNumber)}</td>
                        <td className="py-1.5 font-mono-tabular">{fmtDate(p.createdAt)}</td>
                        <td className="py-1.5">{methodLabel(p.method)}</td>
                        <td className="py-1.5 text-slate-500">{p.notes || '—'}</td>
                        <td className="py-1.5 text-end font-mono-tabular font-semibold text-emerald-700">{money(p.amountMinor)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmCancelPo)}
        title={t('cancelOrder')}
        message={`${t('cancelOrder')}: ${confirmCancelPo ? toLatinDigits(confirmCancelPo.poNumber) : ''}?`}
        variant="warning"
        busy={confirmBusy}
        onConfirm={executeCancelPo}
        onCancel={() => setConfirmCancelPo(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteSupplier)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteSupplier')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteSupplier}
        onCancel={() => setConfirmDeleteSupplier(null)}
      />
    </div>
  );
};
