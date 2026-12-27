import React, { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { FileDown, FileSpreadsheet, Printer } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { jsPDF } from 'jspdf';
import { db } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import { computeAdvancedAnalytics } from '../../services/analyticsService';
import { exportFullExcelWorkbook } from '../../services/backupOperationsService';
import { useAppStore } from '../../store/useAppStore';

export const AnalyticsModule: React.FC = () => {
  const { t, locale, money, num, pct, fmtDate } = useTranslation();
  const { session, showToast, themePalette } = useAppStore();

  const [preset, setPreset] = useState<'today' | 'week' | 'month' | 'year' | 'custom'>('month');
  const [dateFrom, setDateFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  });
  const [dateTo, setDateTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [categoryId, setCategoryId] = useState('');
  const [cashierId, setCashierId] = useState('');
  const [reportTab, setReportTab] = useState<'overview' | 'products' | 'expiry' | 'parties' | 'returns'>('overview');
  const [data, setData] = useState<Awaited<ReturnType<typeof computeAdvancedAnalytics>> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const categories = useLiveQuery(() => db.categories.toArray(), []) || [];
  const users = useLiveQuery(() => db.users.toArray(), []) || [];
  const salesCount = useLiveQuery(() => db.sales.count(), []) ?? 0;

  const pieColors = [
    themePalette.primaryColor,
    themePalette.secondaryColor,
    themePalette.accentColor,
    '#dc2626',
    '#4f46e5',
  ];

  const applyPreset = (p: 'today' | 'week' | 'month' | 'year' | 'custom') => {
    setPreset(p);
    const now = new Date();
    const todayIso = now.toISOString().slice(0, 10);
    if (p === 'today') {
      setDateFrom(todayIso);
      setDateTo(todayIso);
    } else if (p === 'week') {
      const start = new Date(now);
      start.setDate(now.getDate() - 6);
      setDateFrom(start.toISOString().slice(0, 10));
      setDateTo(todayIso);
    } else if (p === 'month') {
      setDateFrom(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`);
      setDateTo(todayIso);
    } else if (p === 'year') {
      setDateFrom(`${now.getFullYear()}-01-01`);
      setDateTo(todayIso);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    computeAdvancedAnalytics({
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      categoryId: categoryId || undefined,
      cashierId: cashierId || undefined,
    })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setLoadError((err as Error)?.message || 'Failed to compute analytics');
      });
    return () => {
      cancelled = true;
    };
  }, [dateFrom, dateTo, categoryId, cashierId, salesCount]);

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

  const handleExportWorkbook = async () => {
    if (!session) return;
    try {
      const blob = await exportFullExcelWorkbook(session);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `supermarket-os-reports-${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('success', t('exportExcel'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleExportPdf = () => {
    if (!data) return;
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
    let y = 14;
    pdf.setFontSize(13);
    pdf.text(toLatinDigits(`SUPERMARKET OS - ANALYTICS REPORT (${dateFrom || 'ALL'} -> ${dateTo || 'NOW'})`), 14, y);
    y += 8;
    pdf.setFontSize(10);
    pdf.text(
      toLatinDigits(
        `Sales Count: ${num(data.totalSalesCount)} | Sales Total: ${money(data.totalSalesMinor)} | Gross Profit: ${money(data.totalGrossProfitMinor)}`
      ),
      14,
      y
    );
    y += 6;
    pdf.text(
      toLatinDigits(
        `Expenses: ${money(data.totalExpensesMinor)} | Customer Returns: ${money(data.customerReturnsMinor)} | Supplier Returns: ${money(data.supplierReturnsMinor)}`
      ),
      14,
      y
    );
    y += 9;
    pdf.setFontSize(11);
    pdf.text('Top Products:', 14, y);
    y += 6;
    pdf.setFontSize(9);
    for (const row of data.topSelling.slice(0, 12)) {
      if (y > 275) {
        pdf.addPage();
        y = 14;
      }
      const line = toLatinDigits(
        `${row.product.sku} | ${row.product.name} | Qty: ${num(row.qtySold)} | Rev: ${money(row.revenueMinor)} | Profit: ${money(row.profitMinor)}`
      );
      pdf.text(line.slice(0, 95), 14, y);
      y += 5;
    }
    pdf.save(`supermarket-os-analytics-${new Date().toISOString().slice(0, 10)}.pdf`);
    showToast('success', t('exportPdf'));
  };

  if (loadError) {
    return (
      <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl p-6 text-center text-xs text-red-700 dark:text-red-300">
        {loadError}
      </div>
    );
  }
  if (!data) return <div className="p-8 text-center text-xs text-slate-500">{t('loading')}</div>;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 text-xs print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
            {(
              [
                ['today', t('today')],
                ['week', t('thisWeek')],
                ['month', t('thisMonth')],
                ['year', t('thisYear')],
                ['custom', t('customRange')],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => applyPreset(k)}
                className={`px-2.5 py-1 rounded text-[11px] font-semibold ${
                  preset === k ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setPreset('custom');
              setDateFrom(e.target.value);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
          />
          <input
            type="date"
            value={dateTo}
            onChange={(e) => {
              setPreset('custom');
              setDateTo(e.target.value);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
          />
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
          >
            <option value="">{t('allCategories')}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {getLocalizedName(c, locale)}
              </option>
            ))}
          </select>
          <select
            value={cashierId}
            onChange={(e) => setCashierId(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5"
          >
            <option value="">{t('allRoles')}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 font-semibold"
          >
            <Printer className="w-4 h-4" />
            <span>{t('printReport')}</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 font-semibold"
          >
            <FileDown className="w-4 h-4" />
            <span>{t('exportPdf')}</span>
          </button>
          <button
            type="button"
            onClick={handleExportWorkbook}
            className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3.5 py-2 font-semibold text-white"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{t('exportExcel')}</span>
          </button>
        </div>
      </div>

      {/* PERIOD KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">{t('dailyTransactions')}</div>
          <div className="text-lg font-bold font-mono-tabular mt-1">{num(data.totalSalesCount)}</div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">{t('periodSummary')}</div>
          <div className="text-lg font-bold font-mono-tabular mt-1 text-theme-primary">{money(data.totalSalesMinor)}</div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">{t('grossProfit')}</div>
          <div className="text-lg font-bold font-mono-tabular mt-1 text-emerald-700 dark:text-emerald-400">
            {money(data.totalGrossProfitMinor)}
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">{t('operatingExpenses')}</div>
          <div className="text-lg font-bold font-mono-tabular mt-1 text-red-600">{money(data.totalExpensesMinor)}</div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-[11px] text-slate-500">{t('returnsSummary')}</div>
          <div className="text-lg font-bold font-mono-tabular mt-1 text-amber-600">{money(data.customerReturnsMinor)}</div>
        </div>
      </div>

      {/* REPORT SUB-TABS */}
      <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl w-fit print:hidden">
        {(
          [
            ['overview', t('periodSummary')],
            ['products', `${t('topProducts')} & ${t('slowMovingReport')}`],
            ['expiry', t('expiringReport')],
            ['parties', `${t('customersReport')} & ${t('suppliersReport')}`],
            ['returns', t('returnsSummary')],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setReportTab(k)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
              reportTab === k ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {reportTab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <h3 className="text-sm font-bold mb-3">{t('salesByPayment')}</h3>
            <div className="h-56 w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={data.paymentBreakdown.map((p) => ({
                      name: methodLabel(p.method),
                      value: Number((p.amountMinor / 100).toFixed(2)),
                    }))}
                    dataKey="value"
                    nameKey="name"
                    outerRadius={75}
                    label={({ name, value }) => `${name}: ${toLatinDigits(value)}`}
                  >
                    {data.paymentBreakdown.map((_, idx) => (
                      <Cell key={idx} fill={pieColors[idx % pieColors.length]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(val) => [toLatinDigits(num(Number(val ?? 0))), t('amount')]} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <h3 className="text-sm font-bold mb-3">{t('employeesReport')}</h3>
            <div className="h-56 w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={data.employeeSales.map((e) => ({
                    name: e.name,
                    revenue: Number((e.revenueMinor / 100).toFixed(2)),
                  }))}
                >
                  <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.2} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(val) => toLatinDigits(num(val))} />
                  <Tooltip formatter={(val) => [toLatinDigits(num(Number(val ?? 0))), t('amount')]} />
                  <Bar dataKey="revenue" fill={themePalette.secondaryColor} radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {reportTab === 'products' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
            <h3 className="text-sm font-bold mb-3">{t('topProducts')}</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('navProducts')}</th>
                  <th className="py-2 text-end">{t('quantity')}</th>
                  <th className="py-2 text-end">{t('amount')}</th>
                  <th className="py-2 text-end">{t('profit')}</th>
                  <th className="py-2 text-end">{t('margin')}</th>
                </tr>
              </thead>
              <tbody>
                {data.topSelling.slice(0, 15).map((row) => (
                  <tr key={row.product.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 font-semibold">{getLocalizedName(row.product, locale)}</td>
                    <td className="py-2 text-end font-mono-tabular">{num(row.qtySold)}</td>
                    <td className="py-2 text-end font-mono-tabular">{money(row.revenueMinor)}</td>
                    <td className="py-2 text-end font-mono-tabular text-emerald-700">{money(row.profitMinor)}</td>
                    <td className="py-2 text-end font-mono-tabular">{pct(row.marginPercent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
            <h3 className="text-sm font-bold mb-3">{t('slowMovingReport')}</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('navProducts')}</th>
                  <th className="py-2 text-end">{t('stock')}</th>
                  <th className="py-2 text-end">{t('inventoryValuation')}</th>
                </tr>
              </thead>
              <tbody>
                {data.deadOrSlowStock.slice(0, 15).map((row) => (
                  <tr key={row.product.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 font-semibold">{getLocalizedName(row.product, locale)}</td>
                    <td className="py-2 text-end font-mono-tabular">{num(row.product.currentStock)}</td>
                    <td className="py-2 text-end font-mono-tabular text-amber-600">{money(row.stockValueMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reportTab === 'expiry' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
          <h3 className="text-sm font-bold mb-3">{t('expiringReport')}</h3>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 text-start">{t('navProducts')}</th>
                <th className="py-2 text-start">{t('batchNumber')}</th>
                <th className="py-2 text-start">{t('expirationDate')}</th>
                <th className="py-2 text-end">{t('quantity')}</th>
                <th className="py-2 text-end">{t('inventoryValuation')}</th>
              </tr>
            </thead>
            <tbody>
              {data.expiringBatches.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-400">
                    {t('noData')}
                  </td>
                </tr>
              ) : (
                data.expiringBatches.map((item) => (
                  <tr key={item.batch.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 font-semibold">{item.productName}</td>
                    <td className="py-2 font-mono-tabular">{toLatinDigits(item.batch.batchNumber)}</td>
                    <td className={`py-2 font-mono-tabular font-semibold ${item.isExpired ? 'text-red-600' : 'text-amber-600'}`}>
                      {fmtDate(item.batch.expirationDate)}
                    </td>
                    <td className="py-2 text-end font-mono-tabular">{num(item.batch.qtyRemaining)}</td>
                    <td className="py-2 text-end font-mono-tabular">{money(item.valueMinor)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {reportTab === 'parties' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
            <h3 className="text-sm font-bold mb-3">{t('customersReport')}</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('customer')}</th>
                  <th className="py-2 text-end">{t('dailyTransactions')}</th>
                  <th className="py-2 text-end">{t('total')}</th>
                  <th className="py-2 text-end">{t('balanceDue')}</th>
                </tr>
              </thead>
              <tbody>
                {data.customerActivity.map((c) => (
                  <tr key={c.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 font-semibold">{c.name}</td>
                    <td className="py-2 text-end font-mono-tabular">{num(c.visitCount)}</td>
                    <td className="py-2 text-end font-mono-tabular">{money(c.totalSpentMinor)}</td>
                    <td className="py-2 text-end font-mono-tabular text-amber-600">{money(c.currentBalanceMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
            <h3 className="text-sm font-bold mb-3">{t('suppliersReport')}</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('supplier')}</th>
                  <th className="py-2 text-start">{t('phone')}</th>
                  <th className="py-2 text-end">{t('supplierPayables')}</th>
                </tr>
              </thead>
              <tbody>
                {data.supplierActivity.map((s) => (
                  <tr key={s.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 font-semibold">{s.name}</td>
                    <td className="py-2 font-mono-tabular">{toLatinDigits(s.phone)}</td>
                    <td className="py-2 text-end font-mono-tabular text-amber-600 font-bold">{money(s.currentBalanceMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reportTab === 'returns' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 text-xs">
          <h3 className="text-sm font-bold">{t('returnsSummary')}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              <div className="text-slate-500">{t('dailyTransactions')}</div>
              <div className="text-lg font-bold font-mono-tabular mt-1">{num(data.returnsCount)}</div>
            </div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              <div className="text-slate-500">{t('navReturnsPromos')} ({t('customer')})</div>
              <div className="text-lg font-bold font-mono-tabular mt-1 text-red-600">{money(data.customerReturnsMinor)}</div>
            </div>
            <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              <div className="text-slate-500">{t('supplierReturn')}</div>
              <div className="text-lg font-bold font-mono-tabular mt-1 text-amber-600">{money(data.supplierReturnsMinor)}</div>
            </div>
          </div>
          <h4 className="font-bold pt-2">{t('reorderAlerts')}</h4>
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <th className="py-2 text-start">{t('navProducts')}</th>
                <th className="py-2 text-end">{t('stock')}</th>
                <th className="py-2 text-end">{t('quantity')}</th>
                <th className="py-2 text-end">{t('cost')}</th>
              </tr>
            </thead>
            <tbody>
              {data.reorderRecommendations.slice(0, 15).map((r) => (
                <tr key={r.product.id} className="border-b border-slate-100 dark:border-slate-800/60">
                  <td className="py-2 font-semibold">{getLocalizedName(r.product, locale)}</td>
                  <td className="py-2 text-end font-mono-tabular text-red-600">{num(r.product.currentStock)}</td>
                  <td className="py-2 text-end font-mono-tabular">{num(r.suggestedOrderQty)}</td>
                  <td className="py-2 text-end font-mono-tabular">{money(r.estimatedCostMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
