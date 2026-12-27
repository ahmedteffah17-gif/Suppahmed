import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CreditCard,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  Search,
  ShoppingBag,
  Smartphone,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CameraScannerModal } from '../../components/barcode/CameraScannerModal';
import { PhoneScannerConnectModal } from '../../components/barcode/PhoneScannerConnectModal';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { ReceiptPrintModal } from '../../components/printing/ReceiptPrintModal';
import { getElectronBridge } from '../../db/adapter';
import { db } from '../../db/dexieDb';
import { randomId } from '../../db/crypto';
import { toLatinDigits } from '../../domain/format';
import { fromMinor, toMinor } from '../../domain/money';
import { hasPermission, PERMISSIONS } from '../../domain/permissions';
import { evaluateCartPromotion, evaluateLinePromotion } from '../../domain/promotionsEngine';
import type { PaymentMethod } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import { openCashShift } from '../../services/cashExpenseService';
import { commitSale, popSuspendedSale, suspendCart, type PosPaymentSplit } from '../../services/posService';
import { resolveScanCode } from '../../services/productService';
import { registerRemoteScanConsumer, useRemoteScannerState } from '../../services/remoteScannerService';
import { useAppStore } from '../../store/useAppStore';

export const PosTerminal: React.FC = () => {
  const { t, locale, money, num } = useTranslation();
  const {
    session,
    storeProfile,
    posWarehouseId,
    posRegisterId,
    posCustomerId,
    posCart,
    posCartDiscountMinor,
    setPosWarehouseId,
    setPosRegisterId,
    setPosCustomerId,
    addToCart,
    updateCartQty,
    updateCartLineDiscount,
    removeFromCart,
    setPosCartDiscountMinor,
    clearCart,
    loadCart,
    showToast,
  } = useAppStore();

  const searchInputRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const remoteScanner = useRemoteScannerState();
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState('');
  const [confirmClearCartOpen, setConfirmClearCartOpen] = useState(false);
  const [suspendedModalOpen, setSuspendedModalOpen] = useState(false);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [discountModalOpen, setDiscountModalOpen] = useState(false);
  const [openShiftModal, setOpenShiftModal] = useState(false);
  const [openingCashMajor, setOpeningCashMajor] = useState('10000');
  const [openShiftNotes, setOpenShiftNotes] = useState('');
  const [lastSaleId, setLastSaleId] = useState<string | null>(null);
  const [printSaleId, setPrintSaleId] = useState<string | null>(null);

  // Payment modal state
  const [payMethod1, setPayMethod1] = useState<PaymentMethod>('cash');
  const [payAmount1Major, setPayAmount1Major] = useState('');
  const [payMethod2, setPayMethod2] = useState<PaymentMethod>('card');
  const [payAmount2Major, setPayAmount2Major] = useState('0');
  const [allowExpiredOverride, setAllowExpiredOverride] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [checkoutIdempotencyKey, setCheckoutIdempotencyKey] = useState(() => randomId('idem'));
  const [cartDiscountInputMajor, setCartDiscountInputMajor] = useState('0');

  const products = useLiveQuery(() => db.products.filter((p) => p.status === 'active').toArray(), []) || [];
  const categories = useLiveQuery(() => db.categories.filter((c) => c.isActive).sortBy('displayOrder'), []) || [];
  const customers = useLiveQuery(() => db.customers.filter((c) => c.isActive).toArray(), []) || [];
  const customerGroups = useLiveQuery(() => db.customerGroups.toArray(), []) || [];
  const promotions = useLiveQuery(() => db.promotions.filter((p) => p.isActive).toArray(), []) || [];
  const warehouses = useLiveQuery(() => db.warehouses.filter((w) => w.isActive).toArray(), []) || [];
  const registers = useLiveQuery(() => db.cashRegisters.filter((r) => r.isActive).toArray(), []) || [];
  const unitConversions = useLiveQuery(() => db.unitConversions.toArray(), []) || [];
  const units = useLiveQuery(() => db.units.toArray(), []) || [];
  const hwConfig = useLiveQuery(() => db.hardwareConfigs.get('hw_default'), []);
  const suspendedSales = useLiveQuery(() => db.sales.where('status').equals('suspended').toArray(), []) || [];
  const warehouseBalances =
    useLiveQuery(
      () => db.stockBalances.where('warehouseId').equals(posWarehouseId).toArray(),
      [posWarehouseId]
    ) || [];
  const openShift = useLiveQuery(
    () => db.cashShifts.where('cashRegisterId').equals(posRegisterId).filter((s) => s.status === 'open').first(),
    [posRegisterId]
  );

  useEffect(() => {
    if (warehouses.length > 0 && !warehouses.some((w) => w.id === posWarehouseId)) {
      setPosWarehouseId(warehouses[0].id);
    }
  }, [warehouses, posWarehouseId, setPosWarehouseId]);

  useEffect(() => {
    if (registers.length > 0 && !registers.some((r) => r.id === posRegisterId)) {
      setPosRegisterId(registers[0].id);
    }
  }, [registers, posRegisterId, setPosRegisterId]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const warehouseStockMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const b of warehouseBalances) {
      map.set(b.productId, b.quantity);
    }
    return map;
  }, [warehouseBalances]);
  const getWarehouseDisplayStock = (productId: string, globalStock: number): number => {
    if (warehouseStockMap.has(productId)) return warehouseStockMap.get(productId)!;
    return posWarehouseId === 'wh_main' ? globalStock : 0;
  };
  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === posCustomerId) || null,
    [customers, posCustomerId]
  );
  const selectedGroup = useMemo(
    () => customerGroups.find((g) => g.id === selectedCustomer?.groupId) || null,
    [customerGroups, selectedCustomer]
  );

  const today = new Date().toISOString().slice(0, 10);

  // Evaluate cart with real Promotions & Customer Group pricing engine
  const cartEvaluation = useMemo(() => {
    let subtotalMinor = 0;
    let promoDiscountMinor = 0;
    let manualDiscountMinor = 0;

    const lines = posCart
      .map((line) => {
        const product = productMap.get(line.productId);
        if (!product) return null;
        const priced = evaluateLinePromotion(
          { product, qty: line.qty, manualDiscountMinor: line.manualDiscountMinor },
          promotions,
          today,
          selectedCustomer,
          selectedGroup
        );
        subtotalMinor += priced.baseTotalMinor;
        promoDiscountMinor += priced.promoDiscountMinor;
        manualDiscountMinor += priced.manualDiscountMinor;
        return { line, product, priced };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const afterLine = Math.max(0, subtotalMinor - promoDiscountMinor - manualDiscountMinor);
    const cartPromo = evaluateCartPromotion(afterLine, promotions, today);
    promoDiscountMinor += cartPromo.discountMinor;

    const effectiveCartDisc = Math.min(posCartDiscountMinor, Math.max(0, afterLine - cartPromo.discountMinor));
    const netMinor = Math.max(0, afterLine - cartPromo.discountMinor - effectiveCartDisc);
    const taxRate = storeProfile?.taxEnabled ? storeProfile.defaultTaxRatePercent : 0;
    const taxMinor = taxRate > 0 ? Math.round((netMinor * taxRate) / 100) : 0;
    const grandTotalMinor = netMinor + taxMinor;

    return {
      lines,
      subtotalMinor,
      promoDiscountMinor,
      manualDiscountMinor: manualDiscountMinor + effectiveCartDisc,
      cartPromoName: cartPromo.promoName,
      taxMinor,
      grandTotalMinor,
    };
  }, [posCart, productMap, promotions, today, selectedCustomer, selectedGroup, posCartDiscountMinor, storeProfile]);

  const handleBarcodeSubmit = async (code: string) => {
    const resolved = await resolveScanCode(code, hwConfig?.scalePrefix || '21');
    if (!resolved) {
      showToast('error', `${t('noData')}: ${code}`);
      return;
    }
    addToCart(resolved.product.id, resolved.qty);
    if (resolved.fromScale) {
      showToast('info', `${getLocalizedName(resolved.product, locale)} — ${num(resolved.qty)} kg`);
    }
    setSearch('');
  };

  const keyHandlersRef = useRef<{
    cartCount: number;
    grandTotalMinor: number;
    lastSaleId: string | null;
    onSuspend: () => void;
    onBarcode: (code: string) => void;
  }>({
    cartCount: 0,
    grandTotalMinor: 0,
    lastSaleId: null,
    onSuspend: () => {},
    onBarcode: () => {},
  });

  // USB Keyboard-wedge global barcode scanner listener (bound once)
  useEffect(() => {
    let buffer = '';
    let lastKeyTime = 0;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      const h = keyHandlersRef.current;

      // Function shortcuts F2-F9 & Escape
      if (e.key === 'F2' || e.key === 'F3') {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        setCustomerModalOpen(true);
        return;
      }
      if (e.key === 'F5') {
        e.preventDefault();
        if (h.cartCount > 0) {
          setPayMethod1('cash');
          setPayMethod2('card');
          setAllowExpiredOverride(false);
          setPayAmount1Major(String(fromMinor(h.grandTotalMinor)));
          setPayAmount2Major('0');
          setCheckoutIdempotencyKey(randomId('idem'));
          setPaymentModalOpen(true);
        }
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        h.onSuspend();
        return;
      }
      if (e.key === 'F7') {
        e.preventDefault();
        setSuspendedModalOpen(true);
        return;
      }
      if (e.key === 'F8') {
        e.preventDefault();
        setDiscountModalOpen(true);
        return;
      }
      if (e.key === 'F9') {
        e.preventDefault();
        if (h.lastSaleId) setPrintSaleId(h.lastSaleId);
        return;
      }
      if (e.key === 'Escape') {
        setScannerOpen(false);
        setCustomerModalOpen(false);
        setSuspendedModalOpen(false);
        setPaymentModalOpen(false);
        setDiscountModalOpen(false);
        setOpenShiftModal(false);
        return;
      }

      if (inInput) return;
      const now = Date.now();
      if (now - lastKeyTime > 80) buffer = '';
      lastKeyTime = now;

      if (e.key === 'Enter' && buffer.length >= 4) {
        e.preventDefault();
        const code = buffer;
        buffer = '';
        h.onBarcode(code);
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    const label = locale === 'ar' ? 'نقطة البيع (POS)' : locale === 'fr' ? 'Caisse (POS)' : 'POS Cart';
    return registerRemoteScanConsumer('pos_terminal', label, (code) => {
      void keyHandlersRef.current.onBarcode(code);
    });
  }, [locale]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products
      .filter((p) => selectedCategory === 'all' || p.categoryId === selectedCategory)
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.nameAr.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          p.primaryBarcode.includes(q)
      )
      .slice(0, 48);
  }, [products, selectedCategory, search]);

  const handleSuspendSale = async () => {
    if (!session || posCart.length === 0) return;
    try {
      await suspendCart(session, {
        customerId: posCustomerId,
        customerName: selectedCustomer?.name || t('walkInCustomer'),
        items: posCart,
      });
      clearCart();
      showToast('info', t('suspendSale'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  keyHandlersRef.current = {
    cartCount: cartEvaluation.lines.length,
    grandTotalMinor: cartEvaluation.grandTotalMinor,
    lastSaleId,
    onSuspend: handleSuspendSale,
    onBarcode: handleBarcodeSubmit,
  };

  const handleResumeSale = async (saleId: string) => {
    if (!session) return;
    try {
      const data = await popSuspendedSale(session, saleId);
      loadCart(
        data.customerId,
        data.items.map((i) => ({ productId: i.productId, qty: i.qty, manualDiscountMinor: i.manualDiscountMinor || 0 }))
      );
      setSuspendedModalOpen(false);
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !openShift || submitting) return;
    setSubmitting(true);
    try {
      const payments: PosPaymentSplit[] = [];
      const amt1 = toMinor(parseFloat(payAmount1Major || '0') || 0);
      const amt2 = toMinor(parseFloat(payAmount2Major || '0') || 0);
      if (amt1 > 0) payments.push({ method: payMethod1, amountMinor: amt1 });
      if (amt2 > 0) payments.push({ method: payMethod2, amountMinor: amt2 });

      const sale = await commitSale(session, {
        idempotencyKey: checkoutIdempotencyKey,
        warehouseId: posWarehouseId,
        cashRegisterId: posRegisterId,
        shiftId: openShift.id,
        customerId: posCustomerId,
        items: posCart,
        cartManualDiscountMinor: posCartDiscountMinor,
        payments,
        allowExpiredOverride,
      });

      clearCart();
      setPaymentModalOpen(false);
      setAllowExpiredOverride(false);
      setLastSaleId(sale.id);
      setPrintSaleId(sale.id);
      if (hwConfig?.openCashDrawerOnCashSale && payments.some((p) => p.method === 'cash' && p.amountMinor > 0)) {
        const bridge = getElectronBridge();
        if (bridge) {
          bridge.openCashDrawer().catch(() => {});
        }
      }
      showToast('success', `${sale.invoiceNumber} — ${money(sale.totalMinor)}`);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      await openCashShift(session, {
        cashRegisterId: posRegisterId,
        openingCashMinor: toMinor(parseFloat(openingCashMajor || '0') || 0),
        notes: openShiftNotes.trim() || undefined,
      });
      setOpenShiftNotes('');
      setOpenShiftModal(false);
      showToast('success', t('openShift'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const paidPreviewMinor =
    toMinor(parseFloat(payAmount1Major || '0') || 0) + toMinor(parseFloat(payAmount2Major || '0') || 0);
  const changePreviewMinor = Math.max(0, paidPreviewMinor - cartEvaluation.grandTotalMinor);
  const creditPreviewMinor = Math.max(0, cartEvaluation.grandTotalMinor - paidPreviewMinor);

  const canOverrideExpired = hasPermission(session?.role, PERMISSIONS.POS_OVERRIDE_EXPIRED);
  const canDiscount = hasPermission(session?.role, PERMISSIONS.POS_DISCOUNT);

  return (
    <div className="space-y-4">
      {!openShift && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs">
          <span className="font-semibold text-amber-800 dark:text-amber-200">{t('openShiftRequired')}</span>
          <button
            type="button"
            onClick={() => {
              const reg = registers.find((r) => r.id === posRegisterId) || registers[0];
              setOpeningCashMajor(String(fromMinor(reg?.currentBalanceMinor ?? 0)));
              setOpenShiftNotes('');
              setOpenShiftModal(true);
            }}
            className="rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700"
          >
            {t('openShift')}
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left / Start: Catalog, Search & Categories */}
        <div className="lg:col-span-7 space-y-3">
          <div className="flex flex-wrap gap-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (search.trim()) handleBarcodeSubmit(search.trim());
              }}
              className="flex-1 min-w-[200px] relative"
            >
              <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('posScanPlaceholder')}
                className="w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 ps-9 pe-3 py-2.5 text-sm outline-none focus:border-theme-primary"
              />
            </form>
            <select
              value={posWarehouseId}
              onChange={(e) => setPosWarehouseId(e.target.value)}
              title={t('warehouse')}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs font-semibold"
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <select
              value={posRegisterId}
              onChange={(e) => setPosRegisterId(e.target.value)}
              title={t('cashBalance')}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs font-semibold"
            >
              {registers.map((r) => (
                <option key={r.id} value={r.id}>
                  {getLocalizedName(r, locale)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Camera className="w-4 h-4 text-theme-primary" />
              <span className="hidden sm:inline">{t('barcode')}</span>
            </button>
            <button
              type="button"
              onClick={() => setPhoneModalOpen(true)}
              title={locale === 'ar' ? 'استخدام الهاتف كقارئ لاسلكي' : 'Use Phone as Wireless Scanner'}
              className="relative inline-flex items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Smartphone className="w-4 h-4 text-teal-600" />
              <span className="hidden xl:inline">{locale === 'ar' ? 'هاتف' : 'Phone'}</span>
              {remoteScanner.connectedPhones > 0 && (
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              )}
            </button>
          </div>

          {/* Category Filter Chips */}
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setSelectedCategory('all')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 ${
                selectedCategory === 'all'
                  ? 'btn-theme-primary text-white'
                  : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              {t('allCategories')}
            </button>
            {categories.slice(0, 14).map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 ${
                  selectedCategory === cat.id
                    ? 'btn-theme-primary text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {getLocalizedName(cat, locale)}
              </button>
            ))}
          </div>

          {/* Product Touch Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2.5 max-h-[65vh] overflow-y-auto pe-1">
            {filteredProducts.map((p) => {
              const whQty = getWarehouseDisplayStock(p.id, p.currentStock);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => addToCart(p.id, 1)}
                  className="text-start bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 hover:border-theme-primary transition-colors flex flex-col justify-between min-h-[104px]"
                >
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white line-clamp-2">
                      {getLocalizedName(p, locale)}
                    </div>
                    <div className="mt-1 text-[11px] font-mono-tabular text-slate-400">{toLatinDigits(p.sku)}</div>
                  </div>
                  <div className="mt-2 flex items-center justify-between gap-1 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <span className="text-xs font-bold font-mono-tabular text-theme-primary">
                      {money(p.retailPriceMinor)}
                    </span>
                    <span
                      className={`text-[11px] font-mono-tabular ${
                        whQty <= 0
                          ? 'text-red-600'
                          : whQty <= p.minStock
                          ? 'text-amber-600'
                          : 'text-slate-500'
                      }`}
                    >
                      {num(whQty)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right / End: Cart & Checkout Panel */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <button
              type="button"
              onClick={() => setCustomerModalOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <UserCheck className="w-4 h-4 text-theme-primary" />
              <span>{selectedCustomer ? selectedCustomer.name : t('walkInCustomer')}</span>
            </button>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleSuspendSale}
                disabled={posCart.length === 0}
                title={t('suspendSale')}
                className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                <PauseCircle className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setSuspendedModalOpen(true)}
                title={t('resumeSale')}
                className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <PlayCircle className="w-4 h-4" />
                {suspendedSales.length > 0 && (
                  <span className="absolute -top-1 -end-1 w-4 h-4 rounded-full bg-amber-600 text-white text-[10px] font-bold flex items-center justify-center font-mono-tabular">
                    {num(suspendedSales.length)}
                  </span>
                )}
              </button>
              {posCart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setConfirmClearCartOpen(true)}
                  title={t('cancel')}
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              {lastSaleId && (
                <button
                  type="button"
                  onClick={() => setPrintSaleId(lastSaleId)}
                  title={t('printReceipt')}
                  className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Printer className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Cart Items */}
          <div className="max-h-[42vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {cartEvaluation.lines.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-400 space-y-2">
                <ShoppingBag className="w-8 h-8 mx-auto opacity-40" />
                <div>{t('posScanPlaceholder')}</div>
              </div>
            ) : (
              cartEvaluation.lines.map(({ line, product, priced }) => (
                <div key={product.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-slate-900 dark:text-white truncate">
                      {getLocalizedName(product, locale)}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono-tabular flex flex-wrap items-center gap-1.5">
                      <span>{money(priced.unitPriceMinor)}</span>
                      {priced.appliedPromoName && (
                        <span className="text-emerald-700 dark:text-emerald-400">· {priced.appliedPromoName}</span>
                      )}
                      {unitConversions
                        .filter((uc) => uc.productId === product.id)
                        .map((uc) => {
                          const u = units.find((x) => x.id === uc.unitId);
                          return (
                            <button
                              key={uc.id}
                              type="button"
                              onClick={() => updateCartQty(product.id, Number((line.qty + uc.factorToBase).toFixed(3)))}
                              className="px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 text-[10px] hover:border-theme-primary"
                            >
                              +{num(uc.factorToBase)} {u ? getLocalizedName(u, locale) : 'x'}
                            </button>
                          );
                        })}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <input
                      type="number"
                      step={product.productType === 'weighted' || product.productType === 'volume' ? '0.1' : '1'}
                      min="0.05"
                      value={line.qty}
                      onChange={(e) => updateCartQty(product.id, parseFloat(e.target.value) || 0)}
                      className="w-16 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-1.5 py-1 text-center font-mono-tabular"
                    />
                    {canDiscount && (
                      <input
                        type="number"
                        min="0"
                        title={t('discounts')}
                        placeholder="0"
                        value={fromMinor(line.manualDiscountMinor) || ''}
                        onChange={(e) =>
                          updateCartLineDiscount(product.id, toMinor(parseFloat(e.target.value || '0') || 0))
                        }
                        className="w-16 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-1.5 py-1 text-center font-mono-tabular"
                      />
                    )}
                    <div className="w-20 text-end font-mono-tabular font-bold">
                      {money(priced.netTotalMinor)}
                    </div>
                    <button
                      type="button"
                      onClick={() => removeFromCart(product.id)}
                      className="p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-950/30 rounded"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Totals & Primary Pay Action */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-3 space-y-2 text-xs">
            <div className="flex justify-between text-slate-500">
              <span>{t('subtotal')}</span>
              <span className="font-mono-tabular">{money(cartEvaluation.subtotalMinor)}</span>
            </div>
            {(cartEvaluation.promoDiscountMinor > 0 || cartEvaluation.manualDiscountMinor > 0) && (
              <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                <span>
                  {t('discounts')}
                  {cartEvaluation.cartPromoName ? ` (${cartEvaluation.cartPromoName})` : ''}
                </span>
                <span className="font-mono-tabular">
                  -{money(cartEvaluation.promoDiscountMinor + cartEvaluation.manualDiscountMinor)}
                </span>
              </div>
            )}
            {cartEvaluation.taxMinor > 0 && (
              <div className="flex justify-between text-slate-500">
                <span>{t('tax')}</span>
                <span className="font-mono-tabular">{money(cartEvaluation.taxMinor)}</span>
              </div>
            )}
            <div className="flex justify-between items-center text-lg font-bold pt-2 border-t border-slate-200 dark:border-slate-800">
              <span>{t('grandTotal')}</span>
              <span className="font-mono-tabular text-theme-primary">
                {money(cartEvaluation.grandTotalMinor)}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-2">
              {canDiscount && (
                <button
                  type="button"
                  onClick={() => {
                    setCartDiscountInputMajor(String(fromMinor(posCartDiscountMinor)));
                    setDiscountModalOpen(true);
                  }}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 py-2.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  {t('cartDiscount')}
                </button>
              )}
              <button
                type="button"
                disabled={posCart.length === 0 || !openShift}
                onClick={() => {
                  setPayMethod1('cash');
                  setPayMethod2('card');
                  setAllowExpiredOverride(false);
                  setPayAmount1Major(String(fromMinor(cartEvaluation.grandTotalMinor)));
                  setPayAmount2Major('0');
                  setCheckoutIdempotencyKey(randomId('idem'));
                  setPaymentModalOpen(true);
                }}
                className={`${canDiscount ? 'col-span-2' : 'col-span-3'} inline-flex items-center justify-center gap-2 rounded-xl btn-theme-primary py-3 text-sm font-bold text-white disabled:opacity-40`}
              >
                <CreditCard className="w-4 h-4" />
                <span>{t('checkoutPay')}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Camera Scanner & Wireless Phone Pairing */}
      <CameraScannerModal open={scannerOpen} onClose={() => setScannerOpen(false)} onDetected={handleBarcodeSubmit} />
      <PhoneScannerConnectModal open={phoneModalOpen} onClose={() => setPhoneModalOpen(false)} />

      {/* Customer Picker Modal */}
      {customerModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
            <h3 className="text-sm font-bold">{t('selectCustomer')}</h3>
            <input
              type="text"
              value={customerSearch}
              onChange={(e) => setCustomerSearch(e.target.value)}
              placeholder={t('search')}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
            />
            <button
              type="button"
              onClick={() => {
                setPosCustomerId(undefined);
                setCustomerModalOpen(false);
              }}
              className="w-full text-start px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              {t('walkInCustomer')}
            </button>
            <div className="max-h-64 overflow-y-auto space-y-1.5">
              {customers
                .filter((c) => {
                  const q = customerSearch.trim().toLowerCase();
                  return !q || c.name.toLowerCase().includes(q) || c.phone.includes(q);
                })
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      setPosCustomerId(c.id);
                      setCustomerModalOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 text-xs hover:border-theme-primary"
                  >
                    <div>
                      <div className="font-semibold">{c.name}</div>
                      <div className="text-slate-500 font-mono-tabular">{toLatinDigits(c.phone)}</div>
                    </div>
                    <div className="font-mono-tabular text-amber-600">{money(c.currentBalanceMinor)}</div>
                  </button>
                ))}
            </div>
            <button
              type="button"
              onClick={() => setCustomerModalOpen(false)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 py-2 text-xs font-semibold"
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      )}

      {/* Suspended Sales Modal */}
      {suspendedModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3">
            <h3 className="text-sm font-bold">{t('resumeSale')}</h3>
            {suspendedSales.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">{t('noData')}</p>
            ) : (
              suspendedSales.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => handleResumeSale(s.id)}
                  className="w-full flex items-center justify-between px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs hover:border-theme-primary"
                >
                  <div>
                    <div className="font-mono-tabular font-bold">{toLatinDigits(s.invoiceNumber)}</div>
                    <div className="text-slate-500">{s.customerNameSnapshot}</div>
                  </div>
                  <div className="font-mono-tabular font-semibold">{money(s.totalMinor)}</div>
                </button>
              ))
            )}
            <button
              type="button"
              onClick={() => setSuspendedModalOpen(false)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 py-2 text-xs font-semibold"
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      )}

      {/* Cart Discount Modal */}
      {discountModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPosCartDiscountMinor(toMinor(parseFloat(cartDiscountInputMajor || '0') || 0));
              setDiscountModalOpen(false);
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <h3 className="text-sm font-bold">{t('cartDiscount')}</h3>
            <input
              type="number"
              step="0.01"
              min="0"
              value={cartDiscountInputMajor}
              onChange={(e) => setCartDiscountInputMajor(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-tabular"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 text-xs font-semibold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setDiscountModalOpen(false)}
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 py-2 text-xs font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Split Payment & Checkout Modal */}
      {paymentModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleConfirmPayment}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-base font-bold">{t('checkoutPay')}</h3>
              <span className="text-lg font-bold font-mono-tabular text-theme-primary">
                {money(cartEvaluation.grandTotalMinor)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">{t('paidAmount')} 1</label>
                <select
                  value={payMethod1}
                  onChange={(e) => setPayMethod1(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                >
                  <option value="cash">{t('cash')}</option>
                  <option value="card">{t('card')}</option>
                  <option value="transfer">{t('transfer')}</option>
                  <option value="credit">{t('credit')}</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('amount')}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={payAmount1Major}
                  onChange={(e) => setPayAmount1Major(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">{t('paidAmount')} 2</label>
                <select
                  value={payMethod2}
                  onChange={(e) => setPayMethod2(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                >
                  <option value="card">{t('card')}</option>
                  <option value="cash">{t('cash')}</option>
                  <option value="transfer">{t('transfer')}</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('amount')}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={payAmount2Major}
                  onChange={(e) => setPayAmount2Major(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                />
              </div>
            </div>

            <div className="rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span>{t('changeDue')}</span>
                <span className="font-mono-tabular font-bold text-emerald-700 dark:text-emerald-400">
                  {money(changePreviewMinor)}
                </span>
              </div>
              <div className="flex justify-between">
                <span>{t('creditRemaining')}</span>
                <span className="font-mono-tabular font-bold text-amber-600">{money(creditPreviewMinor)}</span>
              </div>
            </div>

            {creditPreviewMinor > 0 && !selectedCustomer && (
              <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
                {locale === 'ar'
                  ? 'يجب اختيار عميل مسجل لإتمام الدفع الآجل أو الجزئي.'
                  : locale === 'fr'
                  ? 'Veuillez sélectionner un client pour valider une vente à crédit ou partielle.'
                  : 'Select a customer to complete a credit or partial payment sale.'}
              </div>
            )}

            {canOverrideExpired && (
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={allowExpiredOverride}
                  onChange={(e) => setAllowExpiredOverride(e.target.checked)}
                />
                <span>
                  {locale === 'ar'
                    ? 'تجاوز قيد الدفعات منتهية الصلاحية (بصلاحية المدير)'
                    : locale === 'fr'
                    ? 'Outrepasser blocage péremption (Autorisé)'
                    : 'Override expired batch restriction (Authorized)'}
                </span>
              </label>
            )}

            <div className="flex gap-2">
              <button
                type="submit"
                disabled={submitting}
                className="flex-1 rounded-lg btn-theme-primary py-2.5 text-xs font-bold text-white disabled:opacity-50"
              >
                {submitting ? t('loading') : t('confirmPayment')}
              </button>
              <button
                type="button"
                onClick={() => setPaymentModalOpen(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Open Shift Modal */}
      {openShiftModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleOpenShift}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Plus className="w-4 h-4 text-theme-primary" />
              <span>{t('openShift')}</span>
            </h3>
            <div>
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'الرصيد الافتتاحي للوردية' : locale === 'fr' ? 'Fond de caisse initial' : 'Opening Float'}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={openingCashMajor}
                onChange={(e) => setOpeningCashMajor(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-tabular"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('notes')}</label>
              <input
                type="text"
                value={openShiftNotes}
                onChange={(e) => setOpenShiftNotes(e.target.value)}
                placeholder={t('notes')}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 text-xs font-semibold text-white">
                {t('openShift')}
              </button>
              <button
                type="button"
                onClick={() => setOpenShiftModal(false)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirmClearCartOpen}
        title={t('confirmDeleteTitle')}
        message={
          locale === 'ar'
            ? 'هل تريد إفراغ سلة المبيعات الحالية؟'
            : locale === 'fr'
            ? 'Vider le panier en cours ?'
            : 'Clear all items from the current cart?'
        }
        onCancel={() => setConfirmClearCartOpen(false)}
        onConfirm={() => {
          clearCart();
          setConfirmClearCartOpen(false);
        }}
      />

      <ReceiptPrintModal saleId={printSaleId} onClose={() => setPrintSaleId(null)} />
    </div>
  );
};
