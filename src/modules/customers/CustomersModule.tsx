import React, { useMemo, useState } from 'react';
import { Award, Layers, Plus, RotateCcw, Search, Trash2, UserPlus, Wallet } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PaginationControls } from '../../components/common/PaginationControls';
import { db } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import { fromMinor, toMinor } from '../../domain/money';
import type { Customer, CustomerGroup, PaymentMethod } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import {
  archiveOrDeleteCustomer,
  deleteCustomerGroup,
  redeemLoyaltyPoints,
  restoreCustomer,
  saveCustomer,
  saveCustomerGroup,
  settleCustomerDebt,
} from '../../services/crmDebtService';
import { useAppStore } from '../../store/useAppStore';

export const CustomersModule: React.FC = () => {
  const { t, locale, money, num, pct, fmtDate } = useTranslation();
  const { session, showToast } = useAppStore();

  const [tab, setTab] = useState<'customers' | 'groups'>('customers');
  const [editing, setEditing] = useState<Partial<Customer> | null>(null);
  const [editingGroup, setEditingGroup] = useState<Partial<CustomerGroup> | null>(null);

  // Filters / Search / Sort / Pagination
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('active');
  const [debtOnly, setDebtOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'name' | 'debt_desc'>('name');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // Confirm dialogs
  const [confirmDeleteCust, setConfirmDeleteCust] = useState<Customer | null>(null);
  const [confirmDeleteGrp, setConfirmDeleteGrp] = useState<CustomerGroup | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const [settleCustomer, setSettleCustomer] = useState<Customer | null>(null);
  const [settleAmountMajor, setSettleAmountMajor] = useState('0');
  const [settleMethod, setSettleMethod] = useState<PaymentMethod>('cash');
  const [settleRegisterId, setSettleRegisterId] = useState('');
  const [allocationMode, setAllocationMode] = useState<'fifo' | 'manual'>('fifo');
  const [manualAllocMinor, setManualAllocMinor] = useState<Record<string, number>>({});

  const [redeemTarget, setRedeemTarget] = useState<Customer | null>(null);
  const [redeemPointsInput, setRedeemPointsInput] = useState('10');
  const [redeemRateMajor, setRedeemRateMajor] = useState('5');
  const [redeemNotes, setRedeemNotes] = useState('');

  const [statementCustomerId, setStatementCustomerId] = useState<string | null>(null);

  const customers = useLiveQuery(() => db.customers.toArray(), []) || [];
  const groups = useLiveQuery(() => db.customerGroups.toArray(), []) || [];
  const registers = useLiveQuery(() => db.cashRegisters.filter((r) => r.isActive).toArray(), []) || [];
  const sales = useLiveQuery(() => db.sales.orderBy('createdAt').reverse().toArray(), []) || [];
  const payments = useLiveQuery(() => db.payments.orderBy('createdAt').reverse().toArray(), []) || [];

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  const totalReceivablesMinor = useMemo(
    () => customers.reduce((a, c) => a + c.currentBalanceMinor, 0),
    [customers]
  );

  const filteredCustomers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = customers.filter((c) => {
      if (statusFilter === 'active' && !c.isActive) return false;
      if (statusFilter === 'archived' && c.isActive) return false;
      if (groupFilter !== 'all' && c.groupId !== groupFilter) return false;
      if (debtOnly && c.currentBalanceMinor <= 0) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.code.toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q)
      );
    });
    list.sort((a, b) => {
      if (sortBy === 'debt_desc') return b.currentBalanceMinor - a.currentBalanceMinor;
      return a.name.localeCompare(b.name);
    });
    return list;
  }, [customers, search, groupFilter, statusFilter, debtOnly, sortBy]);

  const pagedCustomers = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredCustomers.slice(start, start + pageSize);
  }, [filteredCustomers, page, pageSize]);

  const settleUnpaidInvoices = useMemo(() => {
    if (!settleCustomer) return [];
    return sales
      .filter((s) => s.customerId === settleCustomer.id && s.creditDueMinor > 0 && s.status !== 'voided')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }, [sales, settleCustomer]);

  const handleSaveCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !editing) return;
    try {
      await saveCustomer(session, {
        ...editing,
        name: editing.name || '',
        phone: editing.phone || '',
        groupId: editing.groupId || groups[0]?.id || 'cg_regular',
      });
      setEditing(null);
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleSaveGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !editingGroup) return;
    try {
      await saveCustomerGroup(session, {
        ...editingGroup,
        name: editingGroup.name || editingGroup.nameAr || 'Group',
        nameAr: editingGroup.nameAr || editingGroup.name || 'مجموعة',
        nameFr: editingGroup.nameFr || editingGroup.name || 'Groupe',
        discountPercent: Number(editingGroup.discountPercent || 0),
        useWholesalePrice: Boolean(editingGroup.useWholesalePrice),
        isDefault: Boolean(editingGroup.isDefault),
      });
      setEditingGroup(null);
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleSettleDebt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !settleCustomer) return;
    try {
      const targetRegId = settleRegisterId || registers[0]?.id || '';
      if (!targetRegId && (settleMethod === 'cash' || settleMethod === 'card' || settleMethod === 'transfer')) {
        throw new Error(t('noData'));
      }
      const openShift = targetRegId
        ? await db.cashShifts
            .where('cashRegisterId')
            .equals(targetRegId)
            .filter((s) => s.status === 'open')
            .first()
        : undefined;

      const manualEntries =
        allocationMode === 'manual'
          ? Object.entries(manualAllocMinor)
              .filter(([, amt]) => amt > 0)
              .map(([saleId, amountMinor]) => ({ saleId, amountMinor }))
          : undefined;

      await settleCustomerDebt(session, {
        customerId: settleCustomer.id,
        amountMinor: toMinor(parseFloat(settleAmountMajor || '0') || 0),
        method: settleMethod,
        cashRegisterId: targetRegId,
        shiftId: openShift?.id,
        allocations: manualEntries && manualEntries.length > 0 ? manualEntries : undefined,
      });
      setSettleCustomer(null);
      setManualAllocMinor({});
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleRedeemPoints = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !redeemTarget) return;
    try {
      const pts = parseInt(redeemPointsInput || '0', 10);
      const rateMinor = toMinor(parseFloat(redeemRateMajor || '5') || 5);
      const res = await redeemLoyaltyPoints(session, {
        customerId: redeemTarget.id,
        pointsToRedeem: pts,
        minorPerPoint: rateMinor,
        notes: redeemNotes || undefined,
      });
      setRedeemTarget(null);
      setRedeemNotes('');
      showToast('success', `${t('redeemPoints')}: ${money(res.redeemedMinor)}`);
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const executeDeleteCustomer = async () => {
    if (!session || !confirmDeleteCust) return;
    setConfirmBusy(true);
    try {
      const res = await archiveOrDeleteCustomer(session, confirmDeleteCust.id);
      showToast('success', res === 'archived' ? t('archive') : t('delete'));
      setConfirmDeleteCust(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeleteGroup = async () => {
    if (!session || !confirmDeleteGrp) return;
    setConfirmBusy(true);
    try {
      await deleteCustomerGroup(session, confirmDeleteGrp.id);
      showToast('success', t('delete'));
      setConfirmDeleteGrp(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const statementLabel = locale === 'ar' ? 'كشف الحساب' : locale === 'fr' ? 'Relevé compte' : 'Statement';
  const collectDebtLabel = locale === 'ar' ? 'تحصيل دين' : locale === 'fr' ? 'Encaisser créance' : 'Collect Debt';
  const pointsLabel = locale === 'ar' ? 'النقاط' : locale === 'fr' ? 'Points' : 'Points';
  const creditLimitLabel = locale === 'ar' ? 'سقف الائتمان' : locale === 'fr' ? 'Plafond crédit' : 'Credit Limit';
  const debtOnlyLabel = locale === 'ar' ? 'المدينون فقط' : locale === 'fr' ? 'Clients débiteurs' : 'Debtors Only';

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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setTab('customers')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                tab === 'customers' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {t('navCustomers')}
            </button>
            <button
              type="button"
              onClick={() => setTab('groups')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
                tab === 'groups' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{t('customerGroups')}</span>
            </button>
          </div>
          <div>
            <div className="text-xs text-slate-500">{t('customerReceivables')}</div>
            <div className="text-lg font-bold font-mono-tabular text-amber-600">{money(totalReceivablesMinor)}</div>
          </div>
        </div>

        {tab === 'customers' ? (
          <button
            type="button"
            onClick={() =>
              setEditing({
                name: '',
                phone: '',
                address: '',
                email: '',
                groupId: groups[0]?.id || 'cg_regular',
                creditLimitMinor: toMinor(20000),
                isActive: true,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3.5 py-2 text-xs font-semibold text-white"
          >
            <UserPlus className="w-4 h-4" />
            <span>+ {t('addCustomer')}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() =>
              setEditingGroup({
                name: '',
                nameAr: '',
                nameFr: '',
                discountPercent: 0,
                useWholesalePrice: false,
                isDefault: false,
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3.5 py-2 text-xs font-semibold text-white"
          >
            <Plus className="w-4 h-4" />
            <span>+ {t('customerGroups')}</span>
          </button>
        )}
      </div>

      {tab === 'customers' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center">
            <div className="md:col-span-4 relative">
              <Search className="w-4 h-4 text-slate-400 absolute top-2.5 start-3" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder={`${t('search')} (${t('customer')}, ${t('phone')}, ${t('code')})...`}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-9 pe-3 py-2 text-xs"
              />
            </div>
            <select
              value={groupFilter}
              onChange={(e) => {
                setGroupFilter(e.target.value);
                setPage(1);
              }}
              className="md:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="all">{t('customerGroups')}: {t('allAlertSeverities')}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {getLocalizedName(g, locale)}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'all' | 'active' | 'archived');
                setPage(1);
              }}
              className="md:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="active">{t('active')}</option>
              <option value="archived">{t('archived')}</option>
              <option value="all">{t('allStatuses')}</option>
            </select>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'name' | 'debt_desc')}
              className="md:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs"
            >
              <option value="name">{t('sortName')}</option>
              <option value="debt_desc">{t('sortDebtDesc')}</option>
            </select>
            <label className="md:col-span-2 inline-flex items-center gap-2 text-xs font-semibold px-2 cursor-pointer">
              <input
                type="checkbox"
                checked={debtOnly}
                onChange={(e) => {
                  setDebtOnly(e.target.checked);
                  setPage(1);
                }}
              />
              <span>{debtOnlyLabel}</span>
            </label>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">#</th>
                  <th className="py-2 text-start">{t('customer')}</th>
                  <th className="py-2 text-start">{t('customerGroups')}</th>
                  <th className="py-2 text-end">{pointsLabel}</th>
                  <th className="py-2 text-end">{creditLimitLabel}</th>
                  <th className="py-2 text-end">{t('balanceDue')}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {pagedCustomers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  pagedCustomers.map((c) => {
                    const grp = groupMap.get(c.groupId);
                    return (
                      <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 font-mono-tabular">{toLatinDigits(c.code)}</td>
                        <td className="py-2.5">
                          <div className="font-semibold flex items-center gap-1.5">
                            <span>{c.name}</span>
                            {!c.isActive && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[10px] text-slate-500">
                                {t('archived')}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono-tabular">
                            {toLatinDigits(c.phone)}
                            {c.address ? ` • ${c.address}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5">{grp ? getLocalizedName(grp, locale) : '—'}</td>
                        <td className="py-2.5 text-end font-mono-tabular">{num(c.loyaltyPoints)}</td>
                        <td className="py-2.5 text-end font-mono-tabular">{money(c.creditLimitMinor)}</td>
                        <td className={`py-2.5 text-end font-mono-tabular font-bold ${c.currentBalanceMinor > 0 ? 'text-amber-600' : 'text-emerald-700'}`}>
                          {money(c.currentBalanceMinor)}
                        </td>
                        <td className="py-2.5 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setStatementCustomerId(c.id)}
                            className="text-slate-600 dark:text-slate-300 hover:underline"
                          >
                            {statementLabel}
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditing(c)}
                            className="text-theme-primary font-semibold hover:underline"
                          >
                            {t('edit')}
                          </button>
                          {c.loyaltyPoints > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setRedeemTarget(c);
                                setRedeemPointsInput(String(c.loyaltyPoints));
                                setRedeemRateMajor('5');
                              }}
                              className="inline-flex items-center gap-1 text-indigo-700 dark:text-indigo-400 font-semibold hover:underline"
                            >
                              <Award className="w-3.5 h-3.5" />
                              <span>{t('redeemPoints')}</span>
                            </button>
                          )}
                          {c.currentBalanceMinor > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                setSettleCustomer(c);
                                setSettleAmountMajor(String(fromMinor(c.currentBalanceMinor)));
                                setSettleRegisterId(registers[0]?.id || '');
                                setAllocationMode('fifo');
                                setManualAllocMinor({});
                              }}
                              className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-semibold hover:underline"
                            >
                              <Wallet className="w-3.5 h-3.5" />
                              <span>{collectDebtLabel}</span>
                            </button>
                          )}
                          {!c.isActive && session && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await restoreCustomer(session, c.id);
                                  showToast('success', locale === 'ar' ? 'تمت استعادة العميل' : 'Customer restored');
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
                            onClick={() => setConfirmDeleteCust(c)}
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

          <PaginationControls
            page={page}
            pageSize={pageSize}
            totalItems={filteredCustomers.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}

      {tab === 'groups' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 text-start">{t('nameAr')}</th>
                <th className="py-2 text-start">{t('nameEn')}</th>
                <th className="py-2 text-end">{t('discounts')} %</th>
                <th className="py-2 text-start">{locale === 'ar' ? 'التسعيرة' : locale === 'fr' ? 'Tarif' : 'Pricing Tier'}</th>
                <th className="py-2 text-end">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {groups.map((g) => (
                <tr key={g.id}>
                  <td className="py-2.5 font-semibold">{g.nameAr}</td>
                  <td className="py-2.5">{g.name}</td>
                  <td className="py-2.5 text-end font-mono-tabular font-semibold">{pct(g.discountPercent)}</td>
                  <td className="py-2.5">
                    {g.useWholesalePrice
                      ? locale === 'ar'
                        ? 'مفعل (جملة)'
                        : locale === 'fr'
                          ? 'Gros'
                          : 'Wholesale'
                      : locale === 'ar'
                        ? 'تجزئة'
                        : locale === 'fr'
                          ? 'Détail'
                          : 'Retail'}
                  </td>
                  <td className="py-2.5 text-end space-x-2 rtl:space-x-reverse">
                    <button
                      type="button"
                      onClick={() => setEditingGroup(g)}
                      className="text-theme-primary font-semibold hover:underline"
                    >
                      {t('edit')}
                    </button>
                    {!g.isDefault && (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteGrp(g)}
                        className="text-red-600 font-semibold hover:underline"
                      >
                        {t('delete')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* CUSTOMER STATEMENT MODAL */}
      {statementCustomerId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h3 className="text-sm font-bold">
                {statementLabel}: {customers.find((c) => c.id === statementCustomerId)?.name}
              </h3>
              <button
                type="button"
                onClick={() => setStatementCustomerId(null)}
                className="rounded border border-slate-300 dark:border-slate-700 px-3 py-1"
              >
                {t('close')}
              </button>
            </div>
            <div className="space-y-3">
              <h4 className="font-bold text-slate-600 dark:text-slate-300">{t('invoiceDetails')}</h4>
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-1.5 text-start">#</th>
                    <th className="py-1.5 text-start">{t('date')}</th>
                    <th className="py-1.5 text-end">{t('grandTotal')}</th>
                    <th className="py-1.5 text-end">{t('paidAmount')}</th>
                    <th className="py-1.5 text-end">{t('balanceDue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sales
                    .filter((s) => s.customerId === statementCustomerId)
                    .map((s) => (
                      <tr key={s.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 font-mono-tabular">{toLatinDigits(s.invoiceNumber)}</td>
                        <td className="py-1.5 font-mono-tabular">{fmtDate(s.createdAt)}</td>
                        <td className="py-1.5 text-end font-mono-tabular">{money(s.totalMinor)}</td>
                        <td className="py-1.5 text-end font-mono-tabular">{money(s.paidMinor)}</td>
                        <td className="py-1.5 text-end font-mono-tabular text-amber-600">{money(s.creditDueMinor)}</td>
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
                    .filter((p) => p.partyId === statementCustomerId)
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

      {/* EDIT CUSTOMER MODAL */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveCustomer}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-theme-primary" />
              <span>{t('customer')}</span>
            </h3>
            <input
              type="text"
              required
              placeholder={t('fullName')}
              value={editing.name || ''}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder={t('phone')}
                value={editing.phone || ''}
                onChange={(e) => setEditing({ ...editing, phone: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
              <input
                type="email"
                placeholder={t('email')}
                value={editing.email || ''}
                onChange={(e) => setEditing({ ...editing, email: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <input
              type="text"
              placeholder={t('address')}
              value={editing.address || ''}
              onChange={(e) => setEditing({ ...editing, address: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <select
              value={editing.groupId || groups[0]?.id}
              onChange={(e) => setEditing({ ...editing, groupId: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {getLocalizedName(g, locale)}
                </option>
              ))}
            </select>
            <div>
              <label className="block font-semibold mb-1">{creditLimitLabel}</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={fromMinor(editing.creditLimitMinor || 0)}
                onChange={(e) => setEditing({ ...editing, creditLimitMinor: toMinor(parseFloat(e.target.value || '0') || 0) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <input
              type="text"
              placeholder={t('notes')}
              value={editing.notes || ''}
              onChange={(e) => setEditing({ ...editing, notes: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* EDIT CUSTOMER GROUP MODAL */}
      {editingGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSaveGroup}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('customerGroups')}</h3>
            <input
              type="text"
              required
              placeholder={t('nameAr')}
              value={editingGroup.nameAr || ''}
              onChange={(e) => setEditingGroup({ ...editingGroup, nameAr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              required
              placeholder={t('nameEn')}
              value={editingGroup.name || ''}
              onChange={(e) => setEditingGroup({ ...editingGroup, name: e.target.value, nameFr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div>
              <label className="block font-semibold mb-1">{t('discounts')} %</label>
              <input
                type="number"
                step="0.5"
                min="0"
                max="100"
                value={editingGroup.discountPercent ?? 0}
                onChange={(e) => setEditingGroup({ ...editingGroup, discountPercent: parseFloat(e.target.value || '0') || 0 })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(editingGroup.useWholesalePrice)}
                onChange={(e) => setEditingGroup({ ...editingGroup, useWholesalePrice: e.target.checked })}
              />
              <span>
                {locale === 'ar'
                  ? 'تطبيق تسعيرة الجملة تلقائياً لهذه المجموعة'
                  : locale === 'fr'
                    ? 'Appliquer tarif de gros automatiquement'
                    : 'Automatically apply wholesale pricing tier'}
              </span>
            </label>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setEditingGroup(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* SETTLE CUSTOMER DEBT MODAL */}
      {settleCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSettleDebt}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs max-h-[90vh] overflow-y-auto"
          >
            <h3 className="text-sm font-bold">
              {collectDebtLabel}: {settleCustomer.name}
            </h3>
            <div className="font-mono-tabular text-amber-600">
              {t('balanceDue')}: {money(settleCustomer.currentBalanceMinor)}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold mb-1">{t('amount')}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={settleAmountMajor}
                  onChange={(e) => setSettleAmountMajor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('method')}</label>
                <select
                  value={settleMethod}
                  onChange={(e) => setSettleMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="cash">{t('cash')}</option>
                  <option value="card">{t('card')}</option>
                  <option value="transfer">{t('transfer')}</option>
                </select>
              </div>
            </div>

            {settleMethod === 'cash' && registers.length > 0 && (
              <div>
                <label className="block font-semibold mb-1">{t('cashBalance')}</label>
                <select
                  value={settleRegisterId}
                  onChange={(e) => setSettleRegisterId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {registers.map((r) => (
                    <option key={r.id} value={r.id}>
                      {getLocalizedName(r, locale)} ({money(r.currentBalanceMinor)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {settleUnpaidInvoices.length > 0 && (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold">{locale === 'ar' ? 'توزيع الدفعة على الفواتير الآجلة' : locale === 'fr' ? 'Affectation aux factures' : 'Invoice Allocation'}</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setAllocationMode('fifo')}
                      className={`px-2 py-1 rounded ${allocationMode === 'fifo' ? 'btn-theme-primary text-white' : 'border border-slate-300 dark:border-slate-700'}`}
                    >
                      FIFO
                    </button>
                    <button
                      type="button"
                      onClick={() => setAllocationMode('manual')}
                      className={`px-2 py-1 rounded ${allocationMode === 'manual' ? 'btn-theme-primary text-white' : 'border border-slate-300 dark:border-slate-700'}`}
                    >
                      {locale === 'ar' ? 'تخصيص يدوي' : locale === 'fr' ? 'Manuel' : 'Manual'}
                    </button>
                  </div>
                </div>

                {allocationMode === 'manual' && (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pt-1">
                    {settleUnpaidInvoices.map((inv) => {
                      const allocatedMinor = manualAllocMinor[inv.id] || 0;
                      return (
                        <div key={inv.id} className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/40 rounded p-2">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={allocatedMinor > 0}
                              onChange={(e) => {
                                const next = { ...manualAllocMinor };
                                if (e.target.checked) next[inv.id] = inv.creditDueMinor;
                                else delete next[inv.id];
                                setManualAllocMinor(next);
                                const sum = Object.values(next).reduce((a, b) => a + b, 0);
                                if (sum > 0) setSettleAmountMajor(String(fromMinor(sum)));
                              }}
                            />
                            <span className="font-mono-tabular font-semibold">{toLatinDigits(inv.invoiceNumber)}</span>
                            <span className="text-slate-500">({money(inv.creditDueMinor)})</span>
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            max={fromMinor(inv.creditDueMinor)}
                            value={fromMinor(allocatedMinor)}
                            onChange={(e) => {
                              const valMinor = Math.min(inv.creditDueMinor, toMinor(parseFloat(e.target.value || '0') || 0));
                              const next = { ...manualAllocMinor, [inv.id]: valMinor };
                              setManualAllocMinor(next);
                              const sum = Object.values(next).reduce((a, b) => a + b, 0);
                              if (sum > 0) setSettleAmountMajor(String(fromMinor(sum)));
                            }}
                            className="w-24 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-end font-mono-tabular"
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg bg-emerald-700 py-2 font-semibold text-white">
                {t('confirm')}
              </button>
              <button
                type="button"
                onClick={() => setSettleCustomer(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* LOYALTY POINTS REDEMPTION MODAL */}
      {redeemTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleRedeemPoints}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Award className="w-4 h-4 text-indigo-600" />
              <span>
                {t('redeemPoints')}: {redeemTarget.name}
              </span>
            </h3>
            <div className="flex justify-between text-slate-600 dark:text-slate-300 font-mono-tabular">
              <span>
                {pointsLabel}: {num(redeemTarget.loyaltyPoints)}
              </span>
              <span>
                {t('balanceDue')}: {money(redeemTarget.currentBalanceMinor)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold mb-1">{pointsLabel}</label>
                <input
                  type="number"
                  min="1"
                  max={redeemTarget.loyaltyPoints}
                  required
                  value={redeemPointsInput}
                  onChange={(e) => setRedeemPointsInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('price')} / {pointsLabel}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={redeemRateMajor}
                  onChange={(e) => setRedeemRateMajor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
            </div>
            <div className="rounded bg-indigo-50 dark:bg-indigo-950/30 p-2 font-mono-tabular font-semibold text-indigo-700 dark:text-indigo-300">
              {t('amount')}: {money((parseInt(redeemPointsInput || '0', 10) || 0) * toMinor(parseFloat(redeemRateMajor || '5') || 5))}
            </div>
            <input
              type="text"
              placeholder={t('notes')}
              value={redeemNotes}
              onChange={(e) => setRedeemNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg bg-indigo-700 py-2 font-semibold text-white">
                {t('confirm')}
              </button>
              <button
                type="button"
                onClick={() => setRedeemTarget(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteCust)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteCustomer')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteCustomer}
        onCancel={() => setConfirmDeleteCust(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteGrp)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteCategory')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteGroup}
        onCancel={() => setConfirmDeleteGrp(null)}
      />
    </div>
  );
};
