import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Ban,
  BookOpen,
  CreditCard,
  Download,
  Edit3,
  Layers,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Trash2,
  Wallet,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PaginationControls } from '../../components/common/PaginationControls';
import { db } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import { fromMinor, toMinor } from '../../domain/money';
import type { CashRegister, CashShift, Expense, ExpenseCategory, PaymentMethod } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import { computeAccountingStatements, type AccountingStatements } from '../../services/analyticsService';
import {
  closeCashShift,
  correctClosedShift,
  createCashRegister,
  deleteExpenseCategory,
  openCashShift,
  postRecurringExpenseDue,
  recordCashDepositOrWithdrawal,
  recordExpense,
  saveExpenseCategory,
  transferBetweenRegisters,
  updateCashRegister,
  updateExpense,
  voidOrDeleteExpense,
} from '../../services/cashExpenseService';
import { useAppStore } from '../../store/useAppStore';

export const FinanceModule: React.FC = () => {
  const { t, locale, money, fmtDate, fmtDateTime } = useTranslation();
  const { session, showToast } = useAppStore();

  const [tab, setTab] = useState<'registers' | 'expenses' | 'payments' | 'statements' | 'journal'>('registers');
  const [openShiftReg, setOpenShiftReg] = useState<CashRegister | null>(null);
  const [openShiftAmountMajor, setOpenShiftAmountMajor] = useState('0');
  const [openShiftNotes, setOpenShiftNotes] = useState('');
  const [closeShiftTarget, setCloseShiftTarget] = useState<CashShift | null>(null);
  const [actualCloseMajor, setActualCloseMajor] = useState('0');
  const [closeShiftNotes, setCloseShiftNotes] = useState('');
  const [correctShiftTarget, setCorrectShiftTarget] = useState<CashShift | null>(null);
  const [correctAmountMajor, setCorrectAmountMajor] = useState('0');
  const [correctReason, setCorrectReason] = useState('');
  const [shiftPage, setShiftPage] = useState(1);
  const [shiftPageSize, setShiftPageSize] = useState(10);

  // Cash Register Create / Edit Modal
  const [regModal, setRegModal] = useState<Partial<CashRegister> | null>(null);
  const [newRegOpeningMajor, setNewRegOpeningMajor] = useState('0');

  // Cash movement modal & filters
  const [cashOpModal, setCashOpModal] = useState(false);
  const [cashOpType, setCashOpType] = useState<'deposit_in' | 'withdrawal_out'>('deposit_in');
  const [cashOpRegId, setCashOpRegId] = useState('reg_main');
  const [cashOpAmountMajor, setCashOpAmountMajor] = useState('0');
  const [cashOpNotes, setCashOpNotes] = useState('');
  const [cmSearch, setCmSearch] = useState('');
  const [cmPage, setCmPage] = useState(1);
  const [cmPageSize, setCmPageSize] = useState(10);

  // Transfer modal
  const [trfModal, setTrfModal] = useState(false);
  const [trfFrom, setTrfFrom] = useState('reg_main');
  const [trfTo, setTrfTo] = useState('reg_manager');
  const [trfAmountMajor, setTrfAmountMajor] = useState('0');
  const [trfNotes, setTrfNotes] = useState('');

  // New / Edit Expense + Category CRUD + Filters
  const [expCatId, setExpCatId] = useState('exp_elec');
  const [expRegId, setExpRegId] = useState('reg_main');
  const [expDate, setExpDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [expMethod, setExpMethod] = useState<PaymentMethod>('cash');
  const [expAmountMajor, setExpAmountMajor] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expRecurring, setExpRecurring] = useState(false);
  const [expRecurrenceInterval, setExpRecurrenceInterval] = useState<'weekly' | 'monthly' | 'yearly'>('monthly');
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [voidExpenseTarget, setVoidExpenseTarget] = useState<Expense | null>(null);
  const [voidExpenseReason, setVoidExpenseReason] = useState('');
  const [confirmVoidExpenseOpen, setConfirmVoidExpenseOpen] = useState(false);

  const [expSearch, setExpSearch] = useState('');
  const [expCatFilter, setExpCatFilter] = useState('all');
  const [expPage, setExpPage] = useState(1);
  const [expPageSize, setExpPageSize] = useState(10);

  // Expense Categories modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingExpCat, setEditingExpCat] = useState<Partial<ExpenseCategory> | null>(null);
  const [confirmDeleteExpCat, setConfirmDeleteExpCat] = useState<ExpenseCategory | null>(null);

  // Payments History filters
  const [paySearch, setPaySearch] = useState('');
  const [payDirectionFilter, setPayDirectionFilter] = useState<'all' | 'in' | 'out'>('all');
  const [payMethodFilter, setPayMethodFilter] = useState<'all' | PaymentMethod>('all');
  const [payPage, setPayPage] = useState(1);
  const [payPageSize, setPayPageSize] = useState(15);

  // Journal search & pagination
  const [jeSearch, setJeSearch] = useState('');
  const [jePage, setJePage] = useState(1);
  const [jePageSize, setJePageSize] = useState(10);

  const [confirmBusy, setConfirmBusy] = useState(false);

  // Statements month & computed data
  const [statementMonth, setStatementMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [statements, setStatements] = useState<AccountingStatements | null>(null);
  const [statementsError, setStatementsError] = useState<string | null>(null);

  const registers = useLiveQuery(() => db.cashRegisters.toArray(), []) || [];
  const activeRegisters = useMemo(() => registers.filter((r) => r.isActive), [registers]);
  const regMap = useMemo(() => new Map(registers.map((r) => [r.id, r])), [registers]);
  const shifts = useLiveQuery(() => db.cashShifts.orderBy('openedAt').reverse().toArray(), []) || [];
  const cashMovements = useLiveQuery(() => db.cashMovements.orderBy('createdAt').reverse().toArray(), []) || [];
  const expenseCategories = useLiveQuery(() => db.expenseCategories.toArray(), []) || [];
  const expenses = useLiveQuery(() => db.expenses.orderBy('expenseDate').reverse().toArray(), []) || [];
  const payments = useLiveQuery(() => db.payments.orderBy('createdAt').reverse().toArray(), []) || [];
  const sales = useLiveQuery(() => db.sales.filter((s) => s.status !== 'suspended' && s.status !== 'voided').toArray(), []) || [];
  const returns = useLiveQuery(() => db.returns.toArray(), []) || [];
  const journal = useLiveQuery(() => db.journalEntries.orderBy('createdAt').reverse().toArray(), []) || [];
  const customersCount = useLiveQuery(() => db.customers.count(), []) || 0;
  const suppliersCount = useLiveQuery(() => db.suppliers.count(), []) || 0;

  const expCatMap = useMemo(() => new Map(expenseCategories.map((c) => [c.id, c])), [expenseCategories]);

  useEffect(() => {
    if (activeRegisters.length > 0 && !activeRegisters.some((r) => r.id === expRegId)) {
      setExpRegId(activeRegisters[0].id);
    }
  }, [activeRegisters, expRegId]);

  useEffect(() => {
    let cancelled = false;
    computeAccountingStatements(statementMonth)
      .then((res) => {
        if (!cancelled) {
          setStatements(res);
          setStatementsError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStatementsError((err as Error).message || 'Failed to compute statements');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [statementMonth, sales.length, returns.length, expenses.length, journal.length, registers.length, payments.length, customersCount, suppliersCount]);

  const todayStr = new Date().toISOString().slice(0, 10);
  const recurringTemplates = useMemo(
    () => expenses.filter((ex) => ex.isRecurring && ex.approvalStatus !== 'rejected'),
    [expenses]
  );

  // Approved-only Income Statement Calculation (VAT-exclusive net sales and returns)
  const pnl = useMemo(() => {
    const grossSales = sales.reduce((a, s) => a + (s.totalMinor - s.taxMinor), 0);
    const totalReturns = returns
      .filter((r) => r.returnType === 'customer')
      .reduce((a, r) => a + (r.totalRefundMinor - (r.taxReversalMinor || 0)), 0);
    const netRevenue = grossSales - totalReturns;
    const cogs =
      sales.reduce((a, s) => a + s.cogsMinor, 0) -
      returns.filter((r) => r.returnType === 'customer').reduce((a, r) => a + r.totalCostReversalMinor, 0);
    const grossProfit = netRevenue - cogs;
    const totalExpenses = expenses
      .filter((e) => e.approvalStatus === 'approved')
      .reduce((a, e) => a + e.amountMinor, 0);
    const netProfit = grossProfit - totalExpenses;
    return { grossSales, totalReturns, netRevenue, cogs, grossProfit, totalExpenses, netProfit };
  }, [sales, returns, expenses]);

  const filteredMovements = useMemo(() => {
    const q = cmSearch.trim().toLowerCase();
    return cashMovements.filter(
      (cm) => !q || cm.notes.toLowerCase().includes(q) || cm.movementType.toLowerCase().includes(q)
    );
  }, [cashMovements, cmSearch]);

  const pagedMovements = useMemo(() => {
    const start = (cmPage - 1) * cmPageSize;
    return filteredMovements.slice(start, start + cmPageSize);
  }, [filteredMovements, cmPage, cmPageSize]);

  const filteredExpenses = useMemo(() => {
    const q = expSearch.trim().toLowerCase();
    return expenses.filter((ex) => {
      if (expCatFilter !== 'all' && ex.categoryId !== expCatFilter) return false;
      if (!q) return true;
      return ex.expenseNumber.toLowerCase().includes(q) || ex.description.toLowerCase().includes(q);
    });
  }, [expenses, expSearch, expCatFilter]);

  const pagedExpenses = useMemo(() => {
    const start = (expPage - 1) * expPageSize;
    return filteredExpenses.slice(start, start + expPageSize);
  }, [filteredExpenses, expPage, expPageSize]);

  const filteredPayments = useMemo(() => {
    const q = paySearch.trim().toLowerCase();
    return payments.filter((p) => {
      if (payDirectionFilter !== 'all' && p.direction !== payDirectionFilter) return false;
      if (payMethodFilter !== 'all' && p.method !== payMethodFilter) return false;
      if (!q) return true;
      return (
        p.paymentNumber.toLowerCase().includes(q) ||
        p.partyNameSnapshot.toLowerCase().includes(q) ||
        (p.notes || '').toLowerCase().includes(q)
      );
    });
  }, [payments, paySearch, payDirectionFilter, payMethodFilter]);

  const pagedPayments = useMemo(() => {
    const start = (payPage - 1) * payPageSize;
    return filteredPayments.slice(start, start + payPageSize);
  }, [filteredPayments, payPage, payPageSize]);

  const filteredJournal = useMemo(() => {
    const q = jeSearch.trim().toLowerCase();
    return journal.filter(
      (je) =>
        !q ||
        je.entryNumber.toLowerCase().includes(q) ||
        je.description.toLowerCase().includes(q) ||
        je.referenceType.toLowerCase().includes(q)
    );
  }, [journal, jeSearch]);

  const pagedJournal = useMemo(() => {
    const start = (jePage - 1) * jePageSize;
    return filteredJournal.slice(start, start + jePageSize);
  }, [filteredJournal, jePage, jePageSize]);

  const handleExportStatementsJson = () => {
    if (!statements) return;
    const payload = {
      periodMonth: statementMonth,
      exportedAt: new Date().toISOString(),
      incomeStatement: pnl,
      ...statements,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `supermarket-os-statements-${statementMonth}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const executeVoidExpense = async () => {
    if (!session || !voidExpenseTarget) return;
    setConfirmBusy(true);
    try {
      await voidOrDeleteExpense(session, voidExpenseTarget.id, voidExpenseReason || t('voidSale'));
      showToast('success', `${toLatinDigits(voidExpenseTarget.expenseNumber)}`);
      setConfirmVoidExpenseOpen(false);
      setVoidExpenseTarget(null);
      setVoidExpenseReason('');
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeleteExpCat = async () => {
    if (!session || !confirmDeleteExpCat) return;
    setConfirmBusy(true);
    try {
      await deleteExpenseCategory(session, confirmDeleteExpCat.id);
      showToast('success', t('delete'));
      setConfirmDeleteExpCat(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const pagedShifts = useMemo(() => {
    const start = (shiftPage - 1) * shiftPageSize;
    return shifts.slice(start, start + shiftPageSize);
  }, [shifts, shiftPage, shiftPageSize]);

  const paymentMethodLabel = (method: PaymentMethod) => {
    if (method === 'cash') return t('cash');
    if (method === 'card') return t('card');
    if (method === 'transfer') return t('transfer');
    if (method === 'credit') return t('credit');
    if (method === 'store_credit') return t('storeCredit');
    return method;
  };

  const paymentRefLabel = (refType: string) => {
    if (refType === 'sale') return locale === 'ar' ? 'فاتورة بيع' : locale === 'fr' ? 'Vente' : 'Sale';
    if (refType === 'purchase') return locale === 'ar' ? 'طلب شراء' : locale === 'fr' ? 'Achat' : 'Purchase';
    if (refType === 'debt_settlement') return locale === 'ar' ? 'تحصيل دين عميل' : locale === 'fr' ? 'Règlement client' : 'Customer Debt Settlement';
    if (refType === 'supplier_settlement') return locale === 'ar' ? 'سداد مستحقات مورد' : locale === 'fr' ? 'Paiement fournisseur' : 'Supplier Settlement';
    if (refType === 'return') return locale === 'ar' ? 'مرتجع' : locale === 'fr' ? 'Retour' : 'Return';
    if (refType === 'expense') return locale === 'ar' ? 'مصروف' : locale === 'fr' ? 'Dépense' : 'Expense';
    return refType;
  };

  const movementTypeLabel = (mv: string) => {
    const map: Record<string, Record<string, string>> = {
      opening: { ar: 'رصيد افتتاحي', fr: 'Ouverture', en: 'Opening' },
      sale_in: { ar: 'مبيعات نقدية', fr: 'Vente espèces', en: 'Sale In' },
      refund_out: { ar: 'استرداد مرتجع', fr: 'Remboursement', en: 'Refund Out' },
      deposit_in: { ar: 'إيداع نقدي', fr: 'Dépôt', en: 'Deposit In' },
      withdrawal_out: { ar: 'سحب نقدي', fr: 'Retrait', en: 'Withdrawal Out' },
      transfer_in: { ar: 'تحويل وارد', fr: 'Transfert entrant', en: 'Transfer In' },
      transfer_out: { ar: 'تحويل صادر', fr: 'Transfert sortant', en: 'Transfer Out' },
      expense_out: { ar: 'صرف مصروف', fr: 'Dépense', en: 'Expense Out' },
      debt_payment: { ar: 'تحصيل دين', fr: 'Paiement dette', en: 'Debt Payment' },
      supplier_payment: { ar: 'سداد مورد', fr: 'Paiement fournisseur', en: 'Supplier Payment' },
      shift_correction: { ar: 'تسوية / تصحيح وردية', fr: 'Ajustement session', en: 'Shift Correction' },
    };
    return map[mv]?.[locale] || mv;
  };

  const recurrenceLabel = (interval?: string) => {
    if (interval === 'weekly') return locale === 'ar' ? 'أسبوعي' : locale === 'fr' ? 'Hebdomadaire' : 'Weekly';
    if (interval === 'yearly') return locale === 'ar' ? 'سنوي' : locale === 'fr' ? 'Annuel' : 'Yearly';
    return locale === 'ar' ? 'شهري' : locale === 'fr' ? 'Mensuel' : 'Monthly';
  };

  const registersTabLabel = locale === 'ar' ? 'الصناديق والورديات' : locale === 'fr' ? 'Caisses & Sessions' : 'Registers & Shifts';
  const expensesTabLabel = locale === 'ar' ? 'المصاريف' : locale === 'fr' ? 'Dépenses' : 'Expenses';
  const statementsTabLabel = locale === 'ar' ? 'القوائم المالية' : locale === 'fr' ? 'États financiers' : 'Statements';
  const journalTabLabel = locale === 'ar' ? 'دفتر القيود' : locale === 'fr' ? 'Journal comptable' : 'General Ledger';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl">
          {(
            [
              ['registers', registersTabLabel],
              ['expenses', expensesTabLabel],
              ['payments', t('paymentsHistory')],
              ['statements', statementsTabLabel],
              ['journal', journalTabLabel],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                tab === k ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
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
              setRegModal({ code: '', name: '', nameAr: '', nameFr: '', isActive: true });
              setNewRegOpeningMajor('0');
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('addRegister')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCashOpRegId(activeRegisters[0]?.id || '');
              setCashOpType('deposit_in');
              setCashOpAmountMajor('0');
              setCashOpNotes('');
              setCashOpModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3 py-2 text-xs font-semibold text-white"
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>{locale === 'ar' ? 'إيداع / سحب' : locale === 'fr' ? 'Dépôt / Retrait' : 'Deposit / Withdraw'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTrfFrom(activeRegisters[0]?.id || '');
              setTrfTo(activeRegisters[1]?.id || activeRegisters[0]?.id || '');
              setTrfAmountMajor('0');
              setTrfNotes('');
              setTrfModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            <span>{t('transfer')}</span>
          </button>
        </div>
      </div>

      {/* TAB 1: REGISTERS & SHIFTS */}
      {tab === 'registers' && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {registers.map((reg) => {
              const activeShift = shifts.find((s) => s.cashRegisterId === reg.id && s.status === 'open');
              return (
                <div
                  key={reg.id}
                  className={`bg-white dark:bg-slate-900 border rounded-xl p-4 space-y-3 ${
                    reg.isActive ? 'border-slate-200 dark:border-slate-800' : 'border-slate-200/60 dark:border-slate-800/40 opacity-75'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold">{getLocalizedName(reg, locale)}</span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono-tabular text-slate-400">{toLatinDigits(reg.code)}</span>
                      <button
                        type="button"
                        onClick={() => setRegModal(reg)}
                        className="text-slate-400 hover:text-theme-primary"
                        title={t('edit')}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="text-xl font-bold font-mono-tabular text-theme-primary">
                    {money(reg.currentBalanceMinor)}
                  </div>
                  {!reg.isActive ? (
                    <div className="text-[11px] text-slate-400 font-semibold">{t('archived')}</div>
                  ) : activeShift ? (
                    <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
                      <span className="text-emerald-700 dark:text-emerald-400 font-semibold font-mono-tabular">
                        {toLatinDigits(activeShift.shiftNumber)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setCloseShiftTarget(activeShift);
                          setActualCloseMajor(String(fromMinor(activeShift.expectedClosingMinor)));
                          setCloseShiftNotes('');
                        }}
                        className="text-amber-600 font-semibold hover:underline"
                      >
                        {t('closeShift')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setOpenShiftReg(reg);
                        setOpenShiftAmountMajor(String(fromMinor(reg.currentBalanceMinor)));
                        setOpenShiftNotes('');
                      }}
                      className="w-full rounded-lg border border-theme-primary text-theme-primary py-1.5 text-xs font-semibold"
                    >
                      {t('openShift')}
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3 overflow-x-auto">
            <h3 className="text-sm font-bold">{locale === 'ar' ? 'سجل الورديات' : locale === 'fr' ? 'Historique des sessions' : 'Cash Shifts'}</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">#</th>
                  <th className="py-2 text-start">{locale === 'ar' ? 'الصندوق' : locale === 'fr' ? 'Caisse' : 'Register'}</th>
                  <th className="py-2 text-start">{locale === 'ar' ? 'المسؤول' : locale === 'fr' ? 'Caissier' : 'Cashier'}</th>
                  <th className="py-2 text-start">{t('status')}</th>
                  <th className="py-2 text-end">{locale === 'ar' ? 'الافتتاحي' : locale === 'fr' ? 'Ouverture' : 'Opening'}</th>
                  <th className="py-2 text-end">{locale === 'ar' ? 'المتوقع' : locale === 'fr' ? 'Attendu' : 'Expected'}</th>
                  <th className="py-2 text-end">{locale === 'ar' ? 'الفعلي' : locale === 'fr' ? 'Réel' : 'Actual'}</th>
                  <th className="py-2 text-end">{locale === 'ar' ? 'الفارق' : locale === 'fr' ? 'Écart' : 'Variance'}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {pagedShifts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-6 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  pagedShifts.map((sh) => {
                    const shReg = regMap.get(sh.cashRegisterId);
                    return (
                      <tr key={sh.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(sh.shiftNumber)}</td>
                        <td className="py-2">{shReg ? getLocalizedName(shReg, locale) : sh.cashRegisterId}</td>
                        <td className="py-2">{sh.cashierName}</td>
                        <td className="py-2">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                              sh.status === 'open'
                                ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {sh.status === 'open'
                              ? locale === 'ar' ? 'مفتوحة' : locale === 'fr' ? 'Ouverte' : 'Open'
                              : locale === 'ar' ? 'مغلقة' : locale === 'fr' ? 'Clôturée' : 'Closed'}
                          </span>
                        </td>
                        <td className="py-2 text-end font-mono-tabular">{money(sh.openingCashMinor)}</td>
                        <td className="py-2 text-end font-mono-tabular">{money(sh.expectedClosingMinor)}</td>
                        <td className="py-2 text-end font-mono-tabular">
                          {sh.actualClosingMinor !== undefined ? money(sh.actualClosingMinor) : '—'}
                        </td>
                        <td className={`py-2 text-end font-mono-tabular font-bold ${(sh.varianceMinor || 0) < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                          {sh.varianceMinor !== undefined ? money(sh.varianceMinor) : '—'}
                        </td>
                        <td className="py-2 text-end">
                          {sh.status === 'closed' && (
                            <button
                              type="button"
                              onClick={() => {
                                setCorrectShiftTarget(sh);
                                setCorrectAmountMajor(String(fromMinor(sh.actualClosingMinor ?? sh.expectedClosingMinor)));
                              }}
                              className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline"
                            >
                              <Lock className="w-3 h-3" />
                              <span>{locale === 'ar' ? 'تصحيح موثق' : locale === 'fr' ? 'Correction auditée' : 'Audited Fix'}</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            <PaginationControls
              page={shiftPage}
              pageSize={shiftPageSize}
              totalItems={shifts.length}
              onPageChange={setShiftPage}
              onPageSizeChange={setShiftPageSize}
            />
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{locale === 'ar' ? 'حركات النقدية' : locale === 'fr' ? 'Mouvements de caisse' : 'Cash Movements'}</h3>
              <div className="relative w-64">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
                <input
                  type="text"
                  value={cmSearch}
                  onChange={(e) => {
                    setCmSearch(e.target.value);
                    setCmPage(1);
                  }}
                  placeholder={`${t('search')}...`}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-3 py-1.5 text-xs"
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">{t('date')}</th>
                    <th className="py-2 text-start">{t('category')}</th>
                    <th className="py-2 text-end">{t('amount')}</th>
                    <th className="py-2 text-end">{t('cashBalance')}</th>
                    <th className="py-2 text-start">{t('notes')}</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedMovements.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400">
                        {t('noData')}
                      </td>
                    </tr>
                  ) : (
                    pagedMovements.map((cm) => (
                      <tr key={cm.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-2 font-mono-tabular text-slate-500">{fmtDateTime(cm.createdAt)}</td>
                        <td className="py-2">{movementTypeLabel(cm.movementType)}</td>
                        <td className="py-2 text-end font-mono-tabular font-semibold">{money(cm.amountMinor)}</td>
                        <td className="py-2 text-end font-mono-tabular">{money(cm.balanceAfterMinor)}</td>
                        <td className="py-2 text-slate-500">{cm.notes}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <PaginationControls
              page={cmPage}
              pageSize={cmPageSize}
              totalItems={filteredMovements.length}
              onPageChange={setCmPage}
              onPageSizeChange={setCmPageSize}
            />
          </div>
        </div>
      )}

      {/* TAB 2: EXPENSES & CATEGORIES */}
      {tab === 'expenses' && (
        <div className="space-y-4">
          {recurringTemplates.length > 0 && (
            <div className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-800 rounded-xl p-4 space-y-2 text-xs">
              <div className="font-bold text-amber-700 dark:text-amber-300 flex items-center gap-2">
                <RefreshCw className="w-4 h-4" />
                <span>{locale === 'ar' ? 'المصاريف المتكررة المجدولة' : locale === 'fr' ? 'Dépenses récurrentes' : 'Recurring Expenses'}</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {recurringTemplates.map((tmpl) => {
                  const isDue = Boolean(tmpl.nextDueDate && tmpl.nextDueDate <= todayStr);
                  return (
                    <div key={tmpl.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
                      <div>
                        <div className="font-semibold">{tmpl.description}</div>
                        <div className="text-[11px] font-mono-tabular text-slate-500">
                          {money(tmpl.amountMinor)} · {recurrenceLabel(tmpl.recurrenceInterval)} · {fmtDate(tmpl.nextDueDate)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!session) return;
                          try {
                            await postRecurringExpenseDue(session, tmpl.id, expRegId || activeRegisters[0]?.id);
                            showToast('success', t('save'));
                          } catch (err) {
                            showToast('error', (err as Error).message);
                          }
                        }}
                        className={`px-3 py-1.5 rounded-lg font-semibold whitespace-nowrap ${
                          isDue ? 'bg-amber-600 text-white' : 'border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {locale === 'ar' ? 'إصدار الآن' : locale === 'fr' ? 'Valider' : 'Post Now'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!session) return;
                try {
                  await recordExpense(session, {
                    categoryId: expCatId,
                    amountMinor: toMinor(parseFloat(expAmountMajor || '0') || 0),
                    expenseDate: expDate || new Date().toISOString().slice(0, 10),
                    paymentMethod: expMethod,
                    cashRegisterId: expMethod === 'cash' ? expRegId || activeRegisters[0]?.id : undefined,
                    description: expDesc,
                    isRecurring: expRecurring,
                    recurrenceInterval: expRecurring ? expRecurrenceInterval : undefined,
                  });
                  setExpAmountMajor('');
                  setExpDesc('');
                  setExpDate(new Date().toISOString().slice(0, 10));
                  setExpMethod('cash');
                  setExpRecurring(false);
                  setExpRecurrenceInterval('monthly');
                  showToast('success', t('save'));
                } catch (err) {
                  showToast('error', (err as Error).message);
                }
              }}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs h-fit"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <Plus className="w-4 h-4 text-theme-primary" />
                  <span>{t('addExpense')}</span>
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setEditingExpCat(null);
                    setCatModalOpen(true);
                  }}
                  className="inline-flex items-center gap-1 text-theme-primary font-semibold hover:underline"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>{t('expenseCategories')}</span>
                </button>
              </div>
              <select
                value={expCatId}
                onChange={(e) => setExpCatId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                {expenseCategories.map((ec) => (
                  <option key={ec.id} value={ec.id}>
                    {getLocalizedName(ec, locale)}
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                />
                <select
                  value={expMethod}
                  onChange={(e) => setExpMethod(e.target.value as PaymentMethod)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                >
                  <option value="cash">{t('cash')}</option>
                  <option value="card">{t('card')}</option>
                  <option value="transfer">{t('transfer')}</option>
                </select>
              </div>
              {expMethod === 'cash' && (
                <select
                  value={expRegId}
                  onChange={(e) => setExpRegId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {activeRegisters.map((r) => (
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
                required
                placeholder={t('amount')}
                value={expAmountMajor}
                onChange={(e) => setExpAmountMajor(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
              <input
                type="text"
                required
                placeholder={t('description')}
                value={expDesc}
                onChange={(e) => setExpDesc(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2">
                  <input type="checkbox" checked={expRecurring} onChange={(e) => setExpRecurring(e.target.checked)} />
                  <span>{locale === 'ar' ? 'مصروف متكرر' : locale === 'fr' ? 'Récurrent' : 'Recurring'}</span>
                </label>
                {expRecurring && (
                  <select
                    value={expRecurrenceInterval}
                    onChange={(e) => setExpRecurrenceInterval(e.target.value as 'weekly' | 'monthly' | 'yearly')}
                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1"
                  >
                    <option value="weekly">{recurrenceLabel('weekly')}</option>
                    <option value="monthly">{recurrenceLabel('monthly')}</option>
                    <option value="yearly">{recurrenceLabel('yearly')}</option>
                  </select>
                )}
              </div>
              <button type="submit" className="w-full rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
            </form>

            <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <div className="sm:col-span-7 relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
                  <input
                    type="text"
                    value={expSearch}
                    onChange={(e) => {
                      setExpSearch(e.target.value);
                      setExpPage(1);
                    }}
                    placeholder={`${t('search')} (#, ${t('description')})...`}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-3 py-1.5 text-xs"
                  />
                </div>
                <select
                  value={expCatFilter}
                  onChange={(e) => {
                    setExpCatFilter(e.target.value);
                    setExpPage(1);
                  }}
                  className="sm:col-span-5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs"
                >
                  <option value="all">{t('allCategories')}</option>
                  {expenseCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {getLocalizedName(c, locale)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 text-start">#</th>
                      <th className="py-2 text-start">{t('category')}</th>
                      <th className="py-2 text-start">{t('description')}</th>
                      <th className="py-2 text-start">{t('date')}</th>
                      <th className="py-2 text-end">{t('amount')}</th>
                      <th className="py-2 text-end">{t('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedExpenses.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">
                          {t('noData')}
                        </td>
                      </tr>
                    ) : (
                      pagedExpenses.map((ex) => {
                        const isVoid = ex.approvalStatus === 'rejected';
                        return (
                          <tr key={ex.id} className={`border-b border-slate-100 dark:border-slate-800/60 ${isVoid ? 'opacity-50' : ''}`}>
                            <td className="py-2 font-mono-tabular">{toLatinDigits(ex.expenseNumber)}</td>
                            <td className="py-2">{getLocalizedName(expCatMap.get(ex.categoryId) || { name: ex.categoryId }, locale)}</td>
                            <td className="py-2">
                              <div className={isVoid ? 'line-through' : ''}>{ex.description}</div>
                              {ex.isRecurring && !isVoid && (
                                <div className="text-[10px] text-amber-600 font-mono-tabular">
                                  {recurrenceLabel(ex.recurrenceInterval)} · {fmtDate(ex.nextDueDate)}
                                </div>
                              )}
                            </td>
                            <td className="py-2 font-mono-tabular text-slate-500">{fmtDate(ex.expenseDate)}</td>
                            <td className="py-2 text-end font-mono-tabular font-semibold text-red-600">{money(ex.amountMinor)}</td>
                            <td className="py-2 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                              {!isVoid && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setEditingExpense(ex)}
                                    className="text-theme-primary font-semibold hover:underline"
                                  >
                                    {t('edit')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setVoidExpenseTarget(ex);
                                      setVoidExpenseReason('');
                                    }}
                                    className="inline-flex items-center gap-0.5 text-red-600 font-semibold hover:underline"
                                  >
                                    <Ban className="w-3 h-3" />
                                    <span>{t('voidSale').split(' ')[0]}</span>
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <PaginationControls
                page={expPage}
                pageSize={expPageSize}
                totalItems={filteredExpenses.length}
                onPageChange={setExpPage}
                onPageSizeChange={setExpPageSize}
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PAYMENTS HISTORY */}
      {tab === 'payments' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <CreditCard className="w-4 h-4 text-theme-primary" />
              <span>{t('paymentsHistory')}</span>
            </h3>
            <div className="flex flex-wrap gap-2">
              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
                <input
                  type="text"
                  value={paySearch}
                  onChange={(e) => {
                    setPaySearch(e.target.value);
                    setPayPage(1);
                  }}
                  placeholder={`${t('search')} (#, ${t('party')})...`}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-3 py-1.5 text-xs"
                />
              </div>
              <select
                value={payDirectionFilter}
                onChange={(e) => {
                  setPayDirectionFilter(e.target.value as 'all' | 'in' | 'out');
                  setPayPage(1);
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                <option value="all">{t('allDirections')}</option>
                <option value="in">{t('inboundPayments')}</option>
                <option value="out">{t('outboundPayments')}</option>
              </select>
              <select
                value={payMethodFilter}
                onChange={(e) => {
                  setPayMethodFilter(e.target.value as 'all' | PaymentMethod);
                  setPayPage(1);
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                <option value="all">{t('allMethods')}</option>
                <option value="cash">{t('cash')}</option>
                <option value="card">{t('card')}</option>
                <option value="transfer">{t('transfer')}</option>
                <option value="credit">{t('credit')}</option>
                <option value="store_credit">{t('storeCredit')}</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">#</th>
                  <th className="py-2 text-start">{t('date')}</th>
                  <th className="py-2 text-start">{t('direction')}</th>
                  <th className="py-2 text-start">{t('party')}</th>
                  <th className="py-2 text-start">{t('method')}</th>
                  <th className="py-2 text-start">{t('notes')}</th>
                  <th className="py-2 text-end">{t('amount')}</th>
                </tr>
              </thead>
              <tbody>
                {pagedPayments.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  pagedPayments.map((p) => (
                    <tr key={p.id} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(p.paymentNumber)}</td>
                      <td className="py-2 font-mono-tabular text-slate-500">{fmtDateTime(p.createdAt)}</td>
                      <td className="py-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                            p.direction === 'in'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : 'bg-red-100 text-red-700 dark:bg-red-950/50 dark:text-red-300'
                          }`}
                        >
                          {p.direction === 'in' ? t('inboundPayments') : t('outboundPayments')}
                        </span>
                      </td>
                      <td className="py-2 font-semibold">{p.partyNameSnapshot}</td>
                      <td className="py-2">{paymentMethodLabel(p.method)}</td>
                      <td className="py-2 text-slate-500 max-w-xs truncate">{p.notes || paymentRefLabel(p.referenceType)}</td>
                      <td className={`py-2 text-end font-mono-tabular font-bold ${p.direction === 'in' ? 'text-emerald-700' : 'text-red-600'}`}>
                        {money(p.amountMinor)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <PaginationControls
            page={payPage}
            pageSize={payPageSize}
            totalItems={filteredPayments.length}
            onPageChange={setPayPage}
            onPageSizeChange={setPayPageSize}
          />
        </div>
      )}

      {/* TAB 4: FINANCIAL STATEMENTS */}
      {tab === 'statements' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 text-xs">
            <div className="flex items-center gap-3">
              <label className="font-bold">{t('fiscalG50')}:</label>
              <input
                type="month"
                value={statementMonth}
                onChange={(e) => setStatementMonth(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 font-mono-tabular"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{t('printReport')}</span>
              </button>
              <button
                type="button"
                onClick={handleExportStatementsJson}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold"
              >
                <Download className="w-3.5 h-3.5" />
                <span>JSON</span>
              </button>
            </div>
          </div>

          {statementsError && (
            <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-700 dark:text-red-300">
              {statementsError}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-sm">
              <h3 className="text-base font-bold border-b border-slate-200 dark:border-slate-800 pb-2">
                {locale === 'ar' ? 'قائمة الدخل (الأرباح والخسائر)' : locale === 'fr' ? 'Compte de résultat (P&L)' : 'Income Statement (P&L)'}
              </h3>
              <div className="flex justify-between">
                <span>{t('todayGrossSales').replace(t('today'), '').trim() || t('amount')}</span>
                <span className="font-mono-tabular font-semibold">{money(pnl.grossSales)}</span>
              </div>
              <div className="flex justify-between text-red-600">
                <span>(-) {t('returnsSummary')}</span>
                <span className="font-mono-tabular">-{money(pnl.totalReturns)}</span>
              </div>
              <div className="flex justify-between font-semibold border-t border-slate-100 dark:border-slate-800 pt-2">
                <span>{locale === 'ar' ? 'صافي الإيرادات' : locale === 'fr' ? 'Chiffre d’affaires net' : 'Net Revenue'}</span>
                <span className="font-mono-tabular">{money(pnl.netRevenue)}</span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span>(-) {t('cogs')}</span>
                <span className="font-mono-tabular">-{money(pnl.cogs)}</span>
              </div>
              <div className="flex justify-between font-bold text-theme-primary border-t border-slate-200 dark:border-slate-800 pt-2">
                <span>{t('grossProfit')}</span>
                <span className="font-mono-tabular">{money(pnl.grossProfit)}</span>
              </div>
              <div className="flex justify-between text-red-600">
                <span>(-) {t('operatingExpenses')}</span>
                <span className="font-mono-tabular">-{money(pnl.totalExpenses)}</span>
              </div>
              <div className="flex justify-between text-base font-bold border-t-2 border-slate-300 dark:border-slate-700 pt-3">
                <span>{t('netProfit')}</span>
                <span className={`font-mono-tabular ${pnl.netProfit >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                  {money(pnl.netProfit)}
                </span>
              </div>
            </div>

            {statements && (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-sm">
                <h3 className="text-base font-bold border-b border-slate-200 dark:border-slate-800 pb-2">
                  {t('balanceSheet')}
                </h3>
                <div className="text-xs font-bold text-slate-500">
                  {locale === 'ar' ? 'الأصول' : locale === 'fr' ? 'Actifs' : 'Assets'}
                </div>
                <div className="flex justify-between text-xs">
                  <span>{t('cashBalance')}</span>
                  <span className="font-mono-tabular">{money(statements.balanceSheet.cashMinor)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span>{t('customerReceivables')}</span>
                  <span className="font-mono-tabular">{money(statements.balanceSheet.receivablesMinor)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span>{t('inventoryValuation')}</span>
                  <span className="font-mono-tabular">{money(statements.balanceSheet.inventoryMinor)}</span>
                </div>
                <div className="flex justify-between font-bold border-t border-slate-200 dark:border-slate-800 pt-2">
                  <span>{locale === 'ar' ? 'إجمالي الأصول' : locale === 'fr' ? 'Total des actifs' : `${t('total')} (Assets)`}</span>
                  <span className="font-mono-tabular text-theme-primary">
                    {money(statements.balanceSheet.totalAssetsMinor)}
                  </span>
                </div>

                <div className="text-xs font-bold text-slate-500 pt-2">
                  {locale === 'ar' ? 'الالتزامات وحقوق الملكية' : locale === 'fr' ? 'Passifs & Capitaux propres' : 'Liabilities & Equity'}
                </div>
                <div className="flex justify-between text-xs">
                  <span>{t('supplierPayables')}</span>
                  <span className="font-mono-tabular">{money(statements.balanceSheet.supplierPayablesMinor)}</span>
                </div>
                <div className="flex justify-between text-xs">
                  <span>{t('tax')}</span>
                  <span className="font-mono-tabular">{money(statements.balanceSheet.taxPayableMinor)}</span>
                </div>
                <div className="flex justify-between font-semibold border-t border-slate-100 dark:border-slate-800 pt-1 text-xs">
                  <span>{locale === 'ar' ? 'إجمالي الالتزامات' : locale === 'fr' ? 'Total des passifs' : `${t('total')} (Liabilities)`}</span>
                  <span className="font-mono-tabular text-amber-600">{money(statements.balanceSheet.totalLiabilitiesMinor)}</span>
                </div>
                <div className="flex justify-between font-bold border-t-2 border-slate-300 dark:border-slate-700 pt-2">
                  <span>{locale === 'ar' ? 'حقوق الملكية والأرباح المحتجزة' : locale === 'fr' ? 'Capitaux propres' : 'Equity & Retained Earnings'}</span>
                  <span className="font-mono-tabular text-emerald-700 dark:text-emerald-400">
                    {money(statements.balanceSheet.equityAndRetainedMinor)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {statements && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 overflow-x-auto text-xs space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">{t('trialBalance')}</h3>
                <span
                  className={`font-mono-tabular font-semibold ${
                    statements.totalTrialDebitMinor === statements.totalTrialCreditMinor
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600'
                  }`}
                >
                  {statements.totalTrialDebitMinor === statements.totalTrialCreditMinor
                    ? locale === 'ar' ? 'متوازن' : locale === 'fr' ? 'Équilibré' : 'Balanced'
                    : locale === 'ar' ? 'غير متوازن' : locale === 'fr' ? 'Déséquilibré' : 'Unbalanced'}
                </span>
              </div>
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">{t('code')}</th>
                    <th className="py-2 text-start">{t('description')}</th>
                    <th className="py-2 text-end">{locale === 'ar' ? 'مدين' : locale === 'fr' ? 'Débit' : 'Debit'}</th>
                    <th className="py-2 text-end">{locale === 'ar' ? 'دائن' : locale === 'fr' ? 'Crédit' : 'Credit'}</th>
                    <th className="py-2 text-end">{t('balanceDue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {statements.trialBalance.map((row) => (
                    <tr key={row.accountCode} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-2 font-mono-tabular text-slate-500">{toLatinDigits(row.accountCode)}</td>
                      <td className="py-2 font-semibold">{row.accountName}</td>
                      <td className="py-2 text-end font-mono-tabular">{money(row.debitMinor)}</td>
                      <td className="py-2 text-end font-mono-tabular">{money(row.creditMinor)}</td>
                      <td className="py-2 text-end font-mono-tabular font-bold">{money(row.netBalanceMinor)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-300 dark:border-slate-700 font-bold">
                    <td colSpan={2} className="py-2">{t('total')}</td>
                    <td className="py-2 text-end font-mono-tabular">{money(statements.totalTrialDebitMinor)}</td>
                    <td className="py-2 text-end font-mono-tabular">{money(statements.totalTrialCreditMinor)}</td>
                    <td className="py-2 text-end font-mono-tabular">
                      {money(statements.totalTrialDebitMinor - statements.totalTrialCreditMinor)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {statements && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs">
              <h3 className="text-sm font-bold border-b border-slate-200 dark:border-slate-800 pb-2">
                {t('fiscalG50')} — <span className="font-mono-tabular">{toLatinDigits(statements.fiscalG50.periodMonth)}</span>
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">{locale === 'ar' ? 'رقم الأعمال الخاضع للرسم' : locale === 'fr' ? 'Chiffre d’affaires imposable' : 'Taxable Turnover'}</div>
                  <div className="text-base font-bold font-mono-tabular mt-1">{money(statements.fiscalG50.taxableSalesMinor)}</div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">{locale === 'ar' ? 'الضريبة المحصلة (TVA)' : locale === 'fr' ? 'TVA collectée' : 'TVA Collected'}</div>
                  <div className="text-base font-bold font-mono-tabular mt-1 text-amber-600">{money(statements.fiscalG50.collectedVatMinor)}</div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">{locale === 'ar' ? 'الضريبة القابلة للخصم' : locale === 'fr' ? 'TVA déductible' : 'TVA Deductible'}</div>
                  <div className="text-base font-bold font-mono-tabular mt-1">{money(statements.fiscalG50.deductiblePurchaseVatMinor)}</div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">{locale === 'ar' ? 'صافي الضريبة المستحقة' : locale === 'fr' ? 'TVA nette à payer' : 'Net TVA Payable'}</div>
                  <div className="text-base font-bold font-mono-tabular mt-1 text-theme-primary">
                    {money(statements.fiscalG50.netVatPayableMinor)}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: DOUBLE ENTRY JOURNAL */}
      {tab === 'journal' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold">
              <BookOpen className="w-4 h-4 text-theme-primary" />
              <span>{journalTabLabel}</span>
            </div>
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
              <input
                type="text"
                value={jeSearch}
                onChange={(e) => {
                  setJeSearch(e.target.value);
                  setJePage(1);
                }}
                placeholder={`${t('search')}...`}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-3 py-1.5 text-xs"
              />
            </div>
          </div>

          {pagedJournal.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">{t('noData')}</p>
          ) : (
            <div className="space-y-3">
              {pagedJournal.map((je) => (
                <div key={je.id} className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 text-xs space-y-2">
                  <div className="flex justify-between font-semibold">
                    <span className="font-mono-tabular">{toLatinDigits(je.entryNumber)}</span>
                    <span>{je.description}</span>
                    <span className="font-mono-tabular text-slate-500">{fmtDate(je.entryDate)}</span>
                  </div>
                  <table className="w-full">
                    <tbody>
                      {je.lines.map((l, idx) => (
                        <tr key={idx} className="border-t border-slate-100 dark:border-slate-800/60">
                          <td className="py-1 font-mono-tabular text-slate-500 w-16">{toLatinDigits(l.accountCode)}</td>
                          <td className="py-1">{l.accountName}</td>
                          <td className="py-1 text-end font-mono-tabular">{l.debitMinor > 0 ? money(l.debitMinor) : '—'}</td>
                          <td className="py-1 text-end font-mono-tabular">{l.creditMinor > 0 ? money(l.creditMinor) : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}

          <PaginationControls
            page={jePage}
            pageSize={jePageSize}
            totalItems={filteredJournal.length}
            onPageChange={setJePage}
            onPageSizeChange={setJePageSize}
          />
        </div>
      )}

      {/* CREATE / EDIT CASH REGISTER MODAL */}
      {regModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                if (regModal.id) {
                  await updateCashRegister(session, regModal.id, {
                    code: regModal.code,
                    name: regModal.name || regModal.nameAr,
                    nameAr: regModal.nameAr || regModal.name,
                    nameFr: regModal.nameFr || regModal.name,
                    isActive: regModal.isActive,
                  });
                } else {
                  await createCashRegister(session, {
                    code: regModal.code || '',
                    name: regModal.name || regModal.nameAr || 'Register',
                    nameAr: regModal.nameAr || regModal.name || 'صندوق',
                    openingBalanceMinor: toMinor(parseFloat(newRegOpeningMajor || '0') || 0),
                  });
                }
                setRegModal(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{regModal.id ? t('edit') : t('addRegister')}</h3>
            <input
              type="text"
              required
              placeholder={t('code')}
              value={regModal.code || ''}
              onChange={(e) => setRegModal({ ...regModal, code: toLatinDigits(e.target.value).toUpperCase() })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('nameAr')}
              value={regModal.nameAr || ''}
              onChange={(e) => setRegModal({ ...regModal, nameAr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              placeholder={t('nameEn')}
              value={regModal.name || ''}
              onChange={(e) => setRegModal({ ...regModal, name: e.target.value, nameFr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            {regModal.id ? (
              <label className="inline-flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={regModal.isActive ?? true}
                  onChange={(e) => setRegModal({ ...regModal, isActive: e.target.checked })}
                />
                <span>{t('active')}</span>
              </label>
            ) : (
              <div>
                <label className="block font-semibold mb-1">{locale === 'ar' ? 'الرصيد الافتتاحي' : 'Opening Balance'}</label>
                <input
                  type="number"
                  step="0.01"
                  value={newRegOpeningMajor}
                  onChange={(e) => setNewRegOpeningMajor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
            )}
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setRegModal(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* EDIT EXPENSE MODAL */}
      {editingExpense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await updateExpense(session, editingExpense.id, {
                  categoryId: editingExpense.categoryId,
                  expenseDate: editingExpense.expenseDate,
                  description: editingExpense.description,
                  isRecurring: editingExpense.isRecurring,
                  recurrenceInterval: editingExpense.recurrenceInterval,
                });
                setEditingExpense(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">
              {t('edit')}: <span className="font-mono-tabular">{toLatinDigits(editingExpense.expenseNumber)}</span>
            </h3>
            <div className="rounded-lg bg-slate-50 dark:bg-slate-800/40 px-3 py-2 flex items-center justify-between text-[11px]">
              <span className="font-semibold text-slate-600 dark:text-slate-300">{paymentMethodLabel(editingExpense.paymentMethod)}</span>
              <span className="font-mono-tabular font-bold text-red-600">{money(editingExpense.amountMinor)}</span>
            </div>
            <select
              value={editingExpense.categoryId}
              onChange={(e) => setEditingExpense({ ...editingExpense, categoryId: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {expenseCategories.map((ec) => (
                <option key={ec.id} value={ec.id}>
                  {getLocalizedName(ec, locale)}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={editingExpense.expenseDate}
              onChange={(e) => setEditingExpense({ ...editingExpense, expenseDate: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              value={editingExpense.description}
              onChange={(e) => setEditingExpense({ ...editingExpense, description: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={Boolean(editingExpense.isRecurring)}
                  onChange={(e) =>
                    setEditingExpense({
                      ...editingExpense,
                      isRecurring: e.target.checked,
                      recurrenceInterval: editingExpense.recurrenceInterval || 'monthly',
                    })
                  }
                />
                <span>{locale === 'ar' ? 'مصروف متكرر' : locale === 'fr' ? 'Récurrent' : 'Recurring'}</span>
              </label>
              {editingExpense.isRecurring && (
                <select
                  value={editingExpense.recurrenceInterval || 'monthly'}
                  onChange={(e) =>
                    setEditingExpense({
                      ...editingExpense,
                      recurrenceInterval: e.target.value as 'weekly' | 'monthly' | 'yearly',
                    })
                  }
                  className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1"
                >
                  <option value="weekly">{recurrenceLabel('weekly')}</option>
                  <option value="monthly">{recurrenceLabel('monthly')}</option>
                  <option value="yearly">{recurrenceLabel('yearly')}</option>
                </select>
              )}
            </div>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingExpense(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* VOID EXPENSE REASON MODAL */}
      {voidExpenseTarget && !confirmVoidExpenseOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setConfirmVoidExpenseOpen(true);
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold text-red-600">
              {toLatinDigits(voidExpenseTarget.expenseNumber)} — {money(voidExpenseTarget.amountMinor)}
            </h3>
            <input
              type="text"
              required
              placeholder={t('reasonPromptPlaceholder')}
              value={voidExpenseReason}
              onChange={(e) => setVoidExpenseReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg bg-red-600 py-2 font-semibold text-white">
                {t('confirm')}
              </button>
              <button type="button" onClick={() => setVoidExpenseTarget(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* EXPENSE CATEGORIES CRUD MODAL */}
      {catModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 text-xs max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <h3 className="text-sm font-bold">{t('expenseCategories')}</h3>
              <button type="button" onClick={() => setCatModalOpen(false)} className="rounded border px-3 py-1 font-semibold">
                {t('close')}
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!session || !editingExpCat) return;
                try {
                  await saveExpenseCategory(session, {
                    ...editingExpCat,
                    name: editingExpCat.name || editingExpCat.nameAr || 'Expense Category',
                    nameAr: editingExpCat.nameAr || editingExpCat.name || 'تصنيف مصروف',
                  });
                  setEditingExpCat(null);
                  showToast('success', t('save'));
                } catch (err) {
                  showToast('error', (err as Error).message);
                }
              }}
              className="grid grid-cols-1 sm:grid-cols-4 gap-2 bg-slate-50 dark:bg-slate-800/40 p-3 rounded-lg"
            >
              <input
                type="text"
                required
                placeholder={t('nameAr')}
                value={editingExpCat?.nameAr || ''}
                onChange={(e) => setEditingExpCat({ ...editingExpCat, nameAr: e.target.value })}
                className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
              />
              <input
                type="text"
                required
                placeholder={t('nameEn')}
                value={editingExpCat?.name || ''}
                onChange={(e) => setEditingExpCat({ ...editingExpCat, name: e.target.value, nameFr: e.target.value })}
                className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
              />
              <input
                type="number"
                step="0.01"
                min="0"
                placeholder={locale === 'ar' ? 'الميزانية الشهرية' : locale === 'fr' ? 'Budget mensuel' : 'Monthly Budget'}
                value={fromMinor(editingExpCat?.monthlyBudgetMinor || 0)}
                onChange={(e) =>
                  setEditingExpCat({ ...editingExpCat, monthlyBudgetMinor: toMinor(parseFloat(e.target.value || '0') || 0) })
                }
                className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
              />
              <div className="flex gap-1">
                <button type="submit" className="flex-1 rounded btn-theme-primary text-white font-semibold px-3 py-1.5">
                  {editingExpCat?.id ? t('save') : `+ ${t('save')}`}
                </button>
                {editingExpCat?.id && (
                  <button
                    type="button"
                    onClick={() => setEditingExpCat(null)}
                    className="rounded border border-slate-300 dark:border-slate-700 px-2 py-1.5"
                    title={t('cancel')}
                  >
                    {t('cancel')}
                  </button>
                )}
              </div>
            </form>

            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-1.5 text-start">{t('category')}</th>
                  <th className="py-1.5 text-end">{locale === 'ar' ? 'الميزانية الشهرية' : locale === 'fr' ? 'Budget mensuel' : 'Monthly Budget'}</th>
                  <th className="py-1.5 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {expenseCategories.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2 font-semibold">{getLocalizedName(c, locale)}</td>
                    <td className="py-2 text-end font-mono-tabular">{money(c.monthlyBudgetMinor)}</td>
                    <td className="py-2 text-end space-x-2 rtl:space-x-reverse">
                      <button
                        type="button"
                        onClick={() => setEditingExpCat(c)}
                        className="text-theme-primary font-semibold hover:underline"
                      >
                        {t('edit')}
                      </button>
                      {!c.isSystem && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteExpCat(c)}
                          className="text-red-600 font-semibold hover:underline"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* OPEN SHIFT MODAL */}
      {openShiftReg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await openCashShift(session, {
                  cashRegisterId: openShiftReg.id,
                  openingCashMinor: toMinor(parseFloat(openShiftAmountMajor || '0') || 0),
                  notes: openShiftNotes.trim() || undefined,
                });
                setOpenShiftReg(null);
                setOpenShiftNotes('');
                showToast('success', t('openShift'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">
              {t('openShift')}: {getLocalizedName(openShiftReg, locale)}
            </h3>
            <div className="flex justify-between text-slate-500">
              <span>{t('cashBalance')}</span>
              <span className="font-mono-tabular font-bold text-theme-primary">{money(openShiftReg.currentBalanceMinor)}</span>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'الرصيد الافتتاحي الفعلي في الصندوق' : locale === 'fr' ? 'Fond de caisse d’ouverture' : 'Opening Float Cash'}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={openShiftAmountMajor}
                onChange={(e) => setOpenShiftAmountMajor(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <input
              type="text"
              placeholder={t('notes')}
              value={openShiftNotes}
              onChange={(e) => setOpenShiftNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('openShift')}
              </button>
              <button type="button" onClick={() => setOpenShiftReg(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CLOSE SHIFT MODAL */}
      {closeShiftTarget && (() => {
        const actualMinor = toMinor(parseFloat(actualCloseMajor || '0') || 0);
        const variancePreviewMinor = actualMinor - closeShiftTarget.expectedClosingMinor;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!session) return;
                try {
                  await closeCashShift(session, {
                    shiftId: closeShiftTarget.id,
                    actualClosingMinor: actualMinor,
                    notes: closeShiftNotes.trim() || undefined,
                  });
                  setCloseShiftTarget(null);
                  setCloseShiftNotes('');
                  showToast('success', t('closeShift'));
                } catch (err) {
                  showToast('error', (err as Error).message);
                }
              }}
              className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
            >
              <h3 className="text-sm font-bold">
                {t('closeShift')}: <span className="font-mono-tabular">{toLatinDigits(closeShiftTarget.shiftNumber)}</span>
              </h3>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/40 p-2.5 space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-500">{locale === 'ar' ? 'الرصيد المتوقع في الصندوق' : locale === 'fr' ? 'Solde attendu' : 'Expected Closing Balance'}</span>
                  <span className="font-mono-tabular font-bold">{money(closeShiftTarget.expectedClosingMinor)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{locale === 'ar' ? 'الفارق المتوقع (العجز / الفائض)' : locale === 'fr' ? 'Écart prévu' : 'Variance Preview'}</span>
                  <span className={`font-mono-tabular font-bold ${variancePreviewMinor < 0 ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>
                    {variancePreviewMinor > 0 ? `+${money(variancePreviewMinor)}` : money(variancePreviewMinor)}
                  </span>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'الرصيد الفعلي المعدود' : locale === 'fr' ? 'Montant réel compté' : 'Actual Counted Cash'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={actualCloseMajor}
                  onChange={(e) => setActualCloseMajor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <input
                type="text"
                placeholder={t('notes')}
                value={closeShiftNotes}
                onChange={(e) => setCloseShiftNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
              <div className="flex gap-2">
                <button type="submit" className="flex-1 rounded-lg bg-amber-600 py-2 font-semibold text-white">
                  {t('closeShift')}
                </button>
                <button type="button" onClick={() => setCloseShiftTarget(null)} className="rounded-lg border px-4 py-2">
                  {t('cancel')}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* AUDITED CORRECTION MODAL */}
      {correctShiftTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await correctClosedShift(session, {
                  shiftId: correctShiftTarget.id,
                  correctedActualMinor: toMinor(parseFloat(correctAmountMajor || '0') || 0),
                  reason: correctReason,
                });
                setCorrectShiftTarget(null);
                setCorrectReason('');
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{toLatinDigits(correctShiftTarget.shiftNumber)}</h3>
            <input
              type="number"
              step="0.01"
              value={correctAmountMajor}
              onChange={(e) => setCorrectAmountMajor(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('reasonPromptPlaceholder')}
              value={correctReason}
              onChange={(e) => setCorrectReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setCorrectShiftTarget(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DEPOSIT / WITHDRAWAL MODAL */}
      {cashOpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await recordCashDepositOrWithdrawal(session, {
                  cashRegisterId: cashOpRegId,
                  type: cashOpType,
                  amountMinor: toMinor(parseFloat(cashOpAmountMajor || '0') || 0),
                  notes: cashOpNotes || cashOpType,
                });
                setCashOpModal(false);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{locale === 'ar' ? 'إيداع / سحب نقدي' : 'Deposit / Withdrawal'}</h3>
            <select
              value={cashOpRegId}
              onChange={(e) => setCashOpRegId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {activeRegisters.map((r) => (
                <option key={r.id} value={r.id}>
                  {getLocalizedName(r, locale)}
                </option>
              ))}
            </select>
            <select
              value={cashOpType}
              onChange={(e) => setCashOpType(e.target.value as 'deposit_in' | 'withdrawal_out')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="deposit_in">
                + {locale === 'ar' ? 'إيداع نقدي' : locale === 'fr' ? 'Dépôt' : 'Deposit'}
              </option>
              <option value="withdrawal_out">
                - {locale === 'ar' ? 'سحب نقدي' : locale === 'fr' ? 'Retrait' : 'Withdrawal'}
              </option>
            </select>
            <input
              type="number"
              step="0.01"
              min="0.01"
              value={cashOpAmountMajor}
              onChange={(e) => setCashOpAmountMajor(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('notes')}
              value={cashOpNotes}
              onChange={(e) => setCashOpNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setCashOpModal(false)} className="rounded-lg border px-4 py-2">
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
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              if (trfFrom === trfTo) {
                showToast(
                  'error',
                  locale === 'ar'
                    ? 'يجب أن يختلف الصندوق المصدر عن الصندوق المستهدف'
                    : locale === 'fr'
                      ? 'Les caisses source et destination doivent différer'
                      : 'Source and target registers must differ'
                );
                return;
              }
              try {
                await transferBetweenRegisters(session, {
                  fromRegisterId: trfFrom,
                  toRegisterId: trfTo,
                  amountMinor: toMinor(parseFloat(trfAmountMajor || '0') || 0),
                  notes: trfNotes.trim() || (locale === 'ar' ? 'تحويل بين الصناديق' : 'Transfer between registers'),
                });
                setTrfModal(false);
                setTrfNotes('');
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('transfer')}</h3>
            <div>
              <label className="block font-semibold mb-1">{locale === 'ar' ? 'من صندوق' : locale === 'fr' ? 'De la caisse' : 'From Register'}</label>
              <select
                value={trfFrom}
                onChange={(e) => setTrfFrom(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                {activeRegisters.map((r) => (
                  <option key={r.id} value={r.id}>
                    {getLocalizedName(r, locale)} ({money(r.currentBalanceMinor)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{locale === 'ar' ? 'إلى صندوق' : locale === 'fr' ? 'Vers la caisse' : 'To Register'}</label>
              <select
                value={trfTo}
                onChange={(e) => setTrfTo(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                {activeRegisters.map((r) => (
                  <option key={r.id} value={r.id}>
                    {getLocalizedName(r, locale)} ({money(r.currentBalanceMinor)})
                  </option>
                ))}
              </select>
            </div>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              placeholder={t('amount')}
              value={trfAmountMajor}
              onChange={(e) => setTrfAmountMajor(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              placeholder={t('notes')}
              value={trfNotes}
              onChange={(e) => setTrfNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setTrfModal(false)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirmVoidExpenseOpen}
        title={t('confirmDeleteTitle')}
        message={t('confirmVoidExpense')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeVoidExpense}
        onCancel={() => setConfirmVoidExpenseOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteExpCat)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteCategory')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteExpCat}
        onCancel={() => setConfirmDeleteExpCat(null)}
      />
    </div>
  );
};
