import React, { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { SlidersHorizontal } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import {
  computeAdvancedAnalytics,
  computeExecutiveDashboard,
  type ExecutiveKpis,
} from '../../services/analyticsService';
import { useAppStore } from '../../store/useAppStore';

export const ExecutiveDashboard: React.FC = () => {
  const { t, locale, money, num, fmtDate } = useTranslation();
  const setActiveModule = useAppStore((s) => s.setActiveModule);
  const themePalette = useAppStore((s) => s.themePalette);

  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [kpis, setKpis] = useState<ExecutiveKpis | null>(null);
  const [analytics, setAnalytics] = useState<Awaited<ReturnType<typeof computeAdvancedAnalytics>> | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showWidgetsConfig, setShowWidgetsConfig] = useState(false);
  const [widgets, setWidgets] = useState<{
    financial: boolean;
    operational: boolean;
    charts: boolean;
    tables: boolean;
  }>(() => {
    try {
      const saved = localStorage.getItem('supermarket_os_dash_widgets');
      return saved ? JSON.parse(saved) : { financial: true, operational: true, charts: true, tables: true };
    } catch {
      return { financial: true, operational: true, charts: true, tables: true };
    }
  });

  // Re-compute whenever core tables change
  const salesCount = useLiveQuery(() => db.sales.count(), []) ?? 0;
  const productsCount = useLiveQuery(() => db.products.count(), []) ?? 0;
  const expensesCount = useLiveQuery(() => db.expenses.count(), []) ?? 0;
  const recentSales =
    useLiveQuery(
      () => db.sales.orderBy('createdAt').reverse().filter((s) => s.status !== 'suspended').limit(6).toArray(),
      []
    ) || [];

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    Promise.all([
      computeExecutiveDashboard(dateFrom || undefined, dateTo || undefined),
      computeAdvancedAnalytics({ dateFrom: dateFrom || undefined, dateTo: dateTo || undefined }),
    ])
      .then(([k, a]) => {
        if (!cancelled) {
          setKpis(k);
          setAnalytics(a);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError((err as Error)?.message || 'Failed to load dashboard');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dateFrom, dateTo, salesCount, productsCount, expensesCount]);

  const toggleWidget = (key: keyof typeof widgets) => {
    const next = { ...widgets, [key]: !widgets[key] };
    setWidgets(next);
    localStorage.setItem('supermarket_os_dash_widgets', JSON.stringify(next));
  };

  const widgetLabel = (k: keyof typeof widgets) => {
    const map: Record<keyof typeof widgets, string> = {
      financial: locale === 'ar' ? 'المؤشرات المالية' : locale === 'fr' ? 'Indicateurs financiers' : 'Financial KPIs',
      operational: locale === 'ar' ? 'المؤشرات التشغيلية' : locale === 'fr' ? 'Indicateurs opérationnels' : 'Operational KPIs',
      charts: locale === 'ar' ? 'الرسوم البيانية' : locale === 'fr' ? 'Graphiques' : 'Charts',
      tables: locale === 'ar' ? 'الجداول السريعة' : locale === 'fr' ? 'Tableaux rapides' : 'Quick Tables',
    };
    return map[k];
  };

  if (loadError) {
    return (
      <div className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-xl p-6 text-center text-xs text-red-700 dark:text-red-300">
        {loadError}
      </div>
    );
  }

  if (!kpis || !analytics) {
    return <div className="p-8 text-center text-sm text-slate-500">{t('loading')}</div>;
  }

  return (
    <div className="space-y-6">
      {/* Toolbar: Date Range Filters & Widget Customizer */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 text-xs">
            <label className="text-slate-500">{t('date')}:</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
            />
            <span className="text-slate-400">–</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
            />
            {(dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                }}
                className="text-xs text-theme-primary font-semibold px-2"
              >
                ×
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveModule('pos')}
            className="rounded-lg btn-theme-primary px-3.5 py-2 text-xs font-semibold text-white whitespace-nowrap"
          >
            {t('navPos')}
          </button>
          <button
            type="button"
            onClick={() => setShowWidgetsConfig((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{t('filter')}</span>
          </button>
        </div>
      </div>

      {showWidgetsConfig && (
        <div className="flex flex-wrap gap-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 text-xs">
          {(Object.keys(widgets) as Array<keyof typeof widgets>).map((k) => (
            <label key={k} className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={widgets[k]} onChange={() => toggleWidget(k)} />
              <span className="font-medium">{widgetLabel(k)}</span>
            </label>
          ))}
        </div>
      )}

      {/* Financial KPIs Grid */}
      {widgets.financial && (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
          {[
            { label: t('todayNetSales'), value: money(kpis.todayNetSalesMinor), mod: 'pos' as const },
            { label: t('monthlySales'), value: money(kpis.monthlySalesMinor), mod: 'analytics' as const },
            { label: t('grossProfit'), value: money(kpis.grossProfitMinor), mod: 'finance' as const },
            { label: t('netProfit'), value: money(kpis.netProfitMinor), mod: 'finance' as const },
            { label: t('cogs'), value: money(kpis.cogsMinor), mod: 'analytics' as const },
            { label: t('operatingExpenses'), value: money(kpis.operatingExpensesMinor), mod: 'finance' as const },
            { label: t('cashBalance'), value: money(kpis.cashBalanceMinor), mod: 'finance' as const },
            { label: t('customerReceivables'), value: money(kpis.customerReceivablesMinor), mod: 'customers' as const },
            { label: t('supplierPayables'), value: money(kpis.supplierPayablesMinor), mod: 'purchasing' as const },
            { label: t('inventoryValuation'), value: money(kpis.inventoryValuationMinor), mod: 'inventory' as const },
            { label: t('expectedCashFlow'), value: money(kpis.expectedCashFlowMinor), mod: 'finance' as const },
            { label: t('annualSales'), value: money(kpis.annualSalesMinor), mod: 'analytics' as const },
          ].map((card) => (
            <button
              key={card.label}
              type="button"
              onClick={() => setActiveModule(card.mod)}
              className="text-start bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 hover:border-theme-primary transition-colors"
            >
              <div className="text-xs text-slate-500 dark:text-slate-400 truncate">{card.label}</div>
              <div className="mt-1.5 text-base font-bold font-mono-tabular text-slate-900 dark:text-white truncate">
                {card.value}
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Operational KPIs Strip */}
      {widgets.operational && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          {[
            { label: t('totalProducts'), val: num(kpis.totalProducts), tone: 'text-slate-900 dark:text-white', mod: 'products' as const },
            { label: t('dailyTransactions'), val: num(kpis.dailyTransactions), tone: 'text-slate-900 dark:text-white', mod: 'pos' as const },
            { label: t('avgBasket'), val: money(kpis.avgTransactionValueMinor), tone: 'text-slate-900 dark:text-white', mod: 'analytics' as const },
            { label: t('lowStock'), val: num(kpis.lowStockProducts), tone: kpis.lowStockProducts > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white', mod: 'inventory' as const },
            { label: t('outOfStock'), val: num(kpis.outOfStockProducts), tone: kpis.outOfStockProducts > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white', mod: 'inventory' as const },
            { label: t('expiringSoon'), val: num(kpis.expiringProductsCount), tone: kpis.expiringProductsCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-white', mod: 'inventory' as const },
            { label: t('expiredStock'), val: num(kpis.expiredProductsCount), tone: kpis.expiredProductsCount > 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white', mod: 'inventory' as const },
            { label: t('activeCustomers'), val: num(kpis.activeCustomers), tone: 'text-theme-primary', mod: 'customers' as const },
          ].map((op) => (
            <button
              key={op.label}
              type="button"
              onClick={() => setActiveModule(op.mod)}
              className="text-start bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 hover:border-slate-300 dark:hover:border-slate-700"
            >
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{op.label}</div>
              <div className={`mt-1 text-sm font-bold font-mono-tabular ${op.tone}`}>{op.val}</div>
            </button>
          ))}
        </div>
      )}

      {/* Charts */}
      {widgets.charts && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-4">{t('salesTrend')}</h3>
            <div className="h-64 w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={analytics.dailyTrend.map((d) => ({
                    date: d.date.slice(5),
                    sales: Number((d.salesMinor / 100).toFixed(2)),
                    profit: Number((d.profitMinor / 100).toFixed(2)),
                  }))}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(v) => toLatinDigits(String(v))} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => num(Number(v), 0)} />
                  <Tooltip
                    formatter={(val) => num(Number(val ?? 0), 2)}
                    labelFormatter={(lbl) => toLatinDigits(String(lbl))}
                  />
                  <Area
                    type="monotone"
                    dataKey="sales"
                    stroke={themePalette.primaryColor}
                    fill={themePalette.primaryColor}
                    fillOpacity={0.18}
                    name={t('todayNetSales')}
                  />
                  <Area
                    type="monotone"
                    dataKey="profit"
                    stroke={themePalette.secondaryColor}
                    fill={themePalette.secondaryColor}
                    fillOpacity={0.12}
                    name={t('profit')}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-4">{t('salesByCategory')}</h3>
            <div className="h-64 w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={analytics.categoryBreakdown.slice(0, 6).map((c) => ({
                    name: c.name.slice(0, 12),
                    revenue: Number((c.revenueMinor / 100).toFixed(2)),
                  }))}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.2} />
                  <XAxis dataKey="name" tick={{ fontSize: 10 }} tickFormatter={(v) => toLatinDigits(String(v))} />
                  <YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => num(Number(v), 0)} />
                  <Tooltip formatter={(val) => num(Number(val ?? 0), 2)} />
                  <Bar dataKey="revenue" fill={themePalette.primaryColor} radius={[4, 4, 0, 0]} name={t('amount')} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Drill-down Tables */}
      {widgets.tables && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold">{t('reorderAlerts')}</h3>
              <button
                type="button"
                onClick={() => setActiveModule('purchasing')}
                className="text-xs font-semibold text-theme-primary"
              >
                {t('navPurchasing')}
              </button>
            </div>
            {analytics.reorderRecommendations.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">{t('noData')}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 text-start">{t('sku')}</th>
                      <th className="py-2 text-start">{t('navProducts')}</th>
                      <th className="py-2 text-end">{t('stock')}</th>
                      <th className="py-2 text-end">{t('quantity')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analytics.reorderRecommendations.slice(0, 6).map((r) => (
                      <tr key={r.product.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-2 font-mono-tabular text-slate-500">{toLatinDigits(r.product.sku)}</td>
                        <td className="py-2 font-medium">{getLocalizedName(r.product, locale)}</td>
                        <td className={`py-2 text-end font-mono-tabular font-semibold ${r.product.currentStock <= 0 ? 'text-red-600' : 'text-amber-600'}`}>
                          {num(r.product.currentStock)}
                        </td>
                        <td className="py-2 text-end font-mono-tabular">{num(r.suggestedOrderQty)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-bold">{t('dailyTransactions')}</h3>
              <button
                type="button"
                onClick={() => setActiveModule('returns_promos')}
                className="text-xs font-semibold text-theme-primary"
              >
                {t('navReturnsPromos')}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">#</th>
                    <th className="py-2 text-start">{t('customer')}</th>
                    <th className="py-2 text-start">{t('date')}</th>
                    <th className="py-2 text-end">{t('amount')}</th>
                  </tr>
                </thead>
                <tbody>
                  {recentSales.map((s) => (
                    <tr key={s.id} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(s.invoiceNumber)}</td>
                      <td className="py-2">{s.customerNameSnapshot}</td>
                      <td className="py-2 font-mono-tabular text-slate-500">{fmtDate(s.createdAt)}</td>
                      <td className="py-2 text-end font-mono-tabular font-semibold">{money(s.totalMinor)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
