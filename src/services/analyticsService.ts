import { db } from '../db/dexieDb';
import { mulQtyMoney } from '../domain/money';
import type { Batch, Product } from '../domain/types';

export interface ExecutiveKpis {
  todayGrossSalesMinor: number;
  todayNetSalesMinor: number;
  monthlySalesMinor: number;
  annualSalesMinor: number;
  grossProfitMinor: number;
  netProfitMinor: number;
  cogsMinor: number;
  operatingExpensesMinor: number;
  cashBalanceMinor: number;
  customerReceivablesMinor: number;
  supplierPayablesMinor: number;
  inventoryValuationMinor: number;
  expectedCashFlowMinor: number;
  totalProducts: number;
  totalCategories: number;
  lowStockProducts: number;
  outOfStockProducts: number;
  expiringProductsCount: number;
  expiredProductsCount: number;
  dailyTransactions: number;
  avgTransactionValueMinor: number;
  activeCustomers: number;
  activeSuppliers: number;
}

export async function computeExecutiveDashboard(dateFrom?: string, dateTo?: string): Promise<ExecutiveKpis> {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);
  const monthPrefix = todayStr.slice(0, 7);
  const yearPrefix = todayStr.slice(0, 4);

  const lowerBound = dateFrom ? `${dateFrom}` : '';
  const upperBound = dateTo ? `${dateTo}\uffff` : '\uffff';

  const [products, categories, batches, sales, returns, expenses, registers, customers, suppliers] =
    await Promise.all([
      db.products.filter((p) => p.status === 'active').toArray(),
      db.categories.filter((c) => c.isActive).toArray(),
      db.batches.filter((b) => b.qtyRemaining > 0).toArray(),
      db.sales
        .filter((s) => s.status !== 'suspended' && s.status !== 'voided')
        .toArray(),
      db.returns.filter((r) => r.returnType === 'customer').toArray(),
      db.expenses.filter((e) => e.approvalStatus === 'approved').toArray(),
      db.cashRegisters.filter((r) => r.isActive).toArray(),
      db.customers.filter((c) => c.isActive).toArray(),
      db.suppliers.filter((s) => s.isActive).toArray(),
    ]);

  const inRange = (iso: string) => {
    if (!dateFrom && !dateTo) return true;
    return (!dateFrom || iso >= lowerBound) && (!dateTo || iso <= upperBound);
  };

  const filteredSales = sales.filter((s) => inRange(s.createdAt));
  const filteredReturns = returns.filter((r) => inRange(r.createdAt));
  const filteredExpenses = expenses.filter((e) => {
    const day = e.expenseDate.slice(0, 10);
    if (dateFrom && day < dateFrom) return false;
    if (dateTo && day > dateTo) return false;
    return true;
  });

  const todaySales = sales.filter((s) => s.createdAt.slice(0, 10) === todayStr);
  const todayReturns = returns.filter((r) => r.createdAt.slice(0, 10) === todayStr);

  // Use VAT-exclusive net sales and net returns so tax is never overstated as profit
  const todayGrossSalesMinor = todaySales.reduce((a, s) => a + (s.totalMinor - s.taxMinor), 0);
  const todayReturnMinor = todayReturns.reduce((a, r) => a + (r.totalRefundMinor - (r.taxReversalMinor || 0)), 0);
  const todayNetSalesMinor = todayGrossSalesMinor - todayReturnMinor;

  const monthlySalesMinor = sales
    .filter((s) => s.createdAt.slice(0, 7) === monthPrefix)
    .reduce((a, s) => a + (s.totalMinor - s.taxMinor), 0);

  const annualSalesMinor = sales
    .filter((s) => s.createdAt.slice(0, 4) === yearPrefix)
    .reduce((a, s) => a + (s.totalMinor - s.taxMinor), 0);

  const totalRangeCogs =
    filteredSales.reduce((a, s) => a + s.cogsMinor, 0) -
    filteredReturns.reduce((a, r) => a + r.totalCostReversalMinor, 0);

  const totalRangeRevenue =
    filteredSales.reduce((a, s) => a + (s.totalMinor - s.taxMinor), 0) -
    filteredReturns.reduce((a, r) => a + (r.totalRefundMinor - (r.taxReversalMinor || 0)), 0);

  const operatingExpensesMinor = filteredExpenses.reduce((a, e) => a + e.amountMinor, 0);
  const grossProfitMinor = totalRangeRevenue - totalRangeCogs;
  const netProfitMinor = grossProfitMinor - operatingExpensesMinor;

  const cashBalanceMinor = registers.reduce((a, r) => a + r.currentBalanceMinor, 0);
  const customerReceivablesMinor = customers.reduce((a, c) => a + c.currentBalanceMinor, 0);
  const supplierPayablesMinor = suppliers.reduce((a, s) => a + s.currentBalanceMinor, 0);
  const inventoryValuationMinor = products.reduce(
    (a, p) => a + mulQtyMoney(Math.max(0, p.currentStock), p.avgCostMinor || p.costMinor),
    0
  );

  const lowStockProducts = products.filter((p) => p.currentStock > 0 && p.currentStock <= p.minStock).length;
  const outOfStockProducts = products.filter((p) => p.currentStock <= 0).length;

  const in30Days = new Date();
  in30Days.setDate(in30Days.getDate() + 30);
  const in30Str = in30Days.toISOString().slice(0, 10);

  const expiringSet = new Set<string>();
  const expiredSet = new Set<string>();
  for (const b of batches) {
    if (!b.expirationDate) continue;
    if (b.expirationDate < todayStr) expiredSet.add(b.productId);
    else if (b.expirationDate <= in30Str) expiringSet.add(b.productId);
  }

  const dailyTransactions = todaySales.length;
  const avgTransactionValueMinor =
    filteredSales.length > 0
      ? Math.round(filteredSales.reduce((a, s) => a + s.totalMinor, 0) / filteredSales.length)
      : 0;

  return {
    todayGrossSalesMinor,
    todayNetSalesMinor,
    monthlySalesMinor,
    annualSalesMinor,
    grossProfitMinor,
    netProfitMinor,
    cogsMinor: totalRangeCogs,
    operatingExpensesMinor,
    cashBalanceMinor,
    customerReceivablesMinor,
    supplierPayablesMinor,
    inventoryValuationMinor,
    expectedCashFlowMinor: cashBalanceMinor + customerReceivablesMinor - supplierPayablesMinor,
    totalProducts: products.length,
    totalCategories: categories.length,
    lowStockProducts,
    outOfStockProducts,
    expiringProductsCount: expiringSet.size,
    expiredProductsCount: expiredSet.size,
    dailyTransactions,
    avgTransactionValueMinor,
    activeCustomers: customers.length,
    activeSuppliers: suppliers.length,
  };
}

export interface ProductAnalyticsRow {
  product: Product;
  qtySold: number;
  revenueMinor: number;
  cogsMinor: number;
  profitMinor: number;
  marginPercent: number;
  stockValueMinor: number;
  daysSinceLastSale: number | null;
}

export async function computeAdvancedAnalytics(filters?: {
  dateFrom?: string;
  dateTo?: string;
  categoryId?: string;
  cashierId?: string;
}) {
  const salesQuery =
    filters?.dateFrom || filters?.dateTo
      ? db.sales
          .where('createdAt')
          .between(filters?.dateFrom || '', filters?.dateTo ? `${filters.dateTo}\uffff` : '\uffff', true, true)
          .filter((s) => s.status !== 'suspended' && s.status !== 'voided')
      : db.sales.filter((s) => s.status !== 'suspended' && s.status !== 'voided');

  const [products, categories, rawSales, expenses, returnsAll, customers, suppliers, batches] = await Promise.all([
    db.products.filter((p) => p.status === 'active').toArray(),
    db.categories.toArray(),
    salesQuery.toArray(),
    db.expenses.filter((e) => e.approvalStatus === 'approved').toArray(),
    db.returns.toArray(),
    db.customers.filter((c) => c.isActive).toArray(),
    db.suppliers.filter((s) => s.isActive).toArray(),
    db.batches.filter((b) => b.qtyRemaining > 0 && Boolean(b.expirationDate)).toArray(),
  ]);

  const inExpRange = (day: string) => {
    const d = day.slice(0, 10);
    if (filters?.dateFrom && d < filters.dateFrom) return false;
    if (filters?.dateTo && d > filters.dateTo) return false;
    return true;
  };
  const filteredExpenses = expenses.filter((e) => inExpRange(e.expenseDate));
  const filteredReturns = returnsAll.filter((r) => inExpRange(r.createdAt));

  const filteredSales = filters?.cashierId ? rawSales.filter((s) => s.cashierId === filters.cashierId) : rawSales;
  const filteredSaleIds = filteredSales.map((s) => s.id);
  const [saleItems, payments] =
    filteredSaleIds.length > 0
      ? await Promise.all([
          db.saleItems.where('saleId').anyOf(filteredSaleIds).toArray(),
          db.payments
            .where('referenceId')
            .anyOf(filteredSaleIds)
            .filter((p) => p.direction === 'in' && p.referenceType === 'sale')
            .toArray(),
        ])
      : [[], []];

  const saleMap = new Map(filteredSales.map((s) => [s.id, s]));

  const prodStats = new Map<string, { qty: number; rev: number; cogs: number; lastDate: string }>();
  for (const si of saleItems) {
    const parentSale = saleMap.get(si.saleId);
    if (!parentSale) continue;
    const prev = prodStats.get(si.productId) || { qty: 0, rev: 0, cogs: 0, lastDate: '' };
    const netQty = Math.max(0, si.qty - si.returnedQty);
    prev.qty += netQty;
    prev.rev += Math.max(0, si.lineTotalMinor - si.taxMinor);
    prev.cogs += si.totalCostMinor;
    if (parentSale.createdAt > prev.lastDate) prev.lastDate = parentSale.createdAt;
    prodStats.set(si.productId, prev);
  }

  const nowMs = Date.now();
  const productRows: ProductAnalyticsRow[] = products
    .filter((p) => !filters?.categoryId || p.categoryId === filters.categoryId)
    .map((p) => {
      const st = prodStats.get(p.id);
      const rev = st?.rev || 0;
      const cogs = st?.cogs || 0;
      const profit = rev - cogs;
      const daysSince = st?.lastDate
        ? Math.floor((nowMs - new Date(st.lastDate).getTime()) / (1000 * 60 * 60 * 24))
        : null;
      return {
        product: p,
        qtySold: st?.qty || 0,
        revenueMinor: rev,
        cogsMinor: cogs,
        profitMinor: profit,
        marginPercent: rev > 0 ? Number(((profit / rev) * 100).toFixed(1)) : 0,
        stockValueMinor: mulQtyMoney(Math.max(0, p.currentStock), p.avgCostMinor || p.costMinor),
        daysSinceLastSale: daysSince,
      };
    });

  const topSelling = [...productRows].sort((a, b) => b.revenueMinor - a.revenueMinor).slice(0, 20);
  const deadOrSlowStock = [...productRows]
    .filter((r) => r.product.currentStock > 0 && r.qtySold === 0)
    .sort((a, b) => b.stockValueMinor - a.stockValueMinor);

  // Sales by Category
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const catSalesMap = new Map<string, { name: string; revenueMinor: number; profitMinor: number }>();
  for (const r of productRows) {
    const cat = catMap.get(r.product.categoryId);
    const key = r.product.categoryId;
    const prev = catSalesMap.get(key) || {
      name: cat?.nameAr || cat?.name || key,
      revenueMinor: 0,
      profitMinor: 0,
    };
    prev.revenueMinor += r.revenueMinor;
    prev.profitMinor += r.profitMinor;
    catSalesMap.set(key, prev);
  }

  // Daily Sales Trend (last 14 days)
  const dailyTrendMap = new Map<string, { date: string; salesMinor: number; profitMinor: number; count: number }>();
  for (let i = 13; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    dailyTrendMap.set(key, { date: key, salesMinor: 0, profitMinor: 0, count: 0 });
  }
  for (const s of filteredSales) {
    const key = s.createdAt.slice(0, 10);
    const bucket = dailyTrendMap.get(key);
    if (bucket) {
      bucket.salesMinor += s.totalMinor;
      bucket.profitMinor += s.grossProfitMinor;
      bucket.count += 1;
    }
  }

  // Sales by Payment Method
  const paymentBreakdownMap = new Map<string, number>();
  for (const p of payments) {
    if (!saleMap.has(p.referenceId || '')) continue;
    paymentBreakdownMap.set(p.method, (paymentBreakdownMap.get(p.method) || 0) + p.amountMinor);
  }
  const totalCredit = filteredSales.reduce((a, s) => a + s.creditDueMinor, 0);
  if (totalCredit > 0) {
    paymentBreakdownMap.set('credit', (paymentBreakdownMap.get('credit') || 0) + totalCredit);
  }

  // Sales by Employee
  const empSalesMap = new Map<string, { name: string; revenueMinor: number; count: number }>();
  for (const s of filteredSales) {
    const prev = empSalesMap.get(s.cashierId) || { name: s.cashierNameSnapshot, revenueMinor: 0, count: 0 };
    prev.revenueMinor += s.totalMinor;
    prev.count += 1;
    empSalesMap.set(s.cashierId, prev);
  }

  const reorderRecommendations = products
    .filter((p) => p.currentStock <= p.minStock)
    .map((p) => ({
      product: p,
      suggestedOrderQty: Math.max(p.reorderQty, p.maxStock - p.currentStock),
      estimatedCostMinor: mulQtyMoney(Math.max(p.reorderQty, p.maxStock - p.currentStock), p.lastPurchaseCostMinor || p.costMinor),
    }));

  const avgBasketSize =
    filteredSales.length > 0
      ? Number(
          (
            saleItems.filter((si) => saleMap.has(si.saleId)).reduce((a, i) => a + i.qty, 0) /
            filteredSales.length
          ).toFixed(2)
        )
      : 0;

  const todayIso = new Date().toISOString().slice(0, 10);
  const in30 = new Date();
  in30.setDate(in30.getDate() + 30);
  const in30Iso = in30.toISOString().slice(0, 10);
  const prodNameMap = new Map(products.map((p) => [p.id, p]));
  const expiringBatches = batches
    .filter((b) => b.expirationDate && b.expirationDate <= in30Iso)
    .sort((a, b) => (a.expirationDate || '').localeCompare(b.expirationDate || ''))
    .map((b) => ({
      batch: b,
      productName: prodNameMap.get(b.productId)?.nameAr || prodNameMap.get(b.productId)?.name || b.productId,
      isExpired: Boolean(b.expirationDate && b.expirationDate < todayIso),
      valueMinor: mulQtyMoney(b.qtyRemaining, b.unitCostMinor),
    }));

  const customerReturnsMinor = filteredReturns
    .filter((r) => r.returnType === 'customer')
    .reduce((a, r) => a + r.totalRefundMinor, 0);
  const supplierReturnsMinor = filteredReturns
    .filter((r) => r.returnType === 'supplier')
    .reduce((a, r) => a + r.totalRefundMinor, 0);

  return {
    topSelling,
    deadOrSlowStock,
    categoryBreakdown: Array.from(catSalesMap.values()).sort((a, b) => b.revenueMinor - a.revenueMinor),
    dailyTrend: Array.from(dailyTrendMap.values()),
    paymentBreakdown: Array.from(paymentBreakdownMap.entries()).map(([method, amountMinor]) => ({
      method,
      amountMinor,
    })),
    employeeSales: Array.from(empSalesMap.values()).sort((a, b) => b.revenueMinor - a.revenueMinor),
    reorderRecommendations,
    expiringBatches,
    customerActivity: [...customers]
      .sort((a, b) => b.totalSpentMinor - a.totalSpentMinor)
      .slice(0, 25),
    supplierActivity: [...suppliers]
      .sort((a, b) => b.currentBalanceMinor - a.currentBalanceMinor),
    totalSalesCount: filteredSales.length,
    totalSalesMinor: filteredSales.reduce((a, s) => a + s.totalMinor, 0),
    totalGrossProfitMinor: filteredSales.reduce((a, s) => a + s.grossProfitMinor, 0),
    customerReturnsMinor,
    supplierReturnsMinor,
    returnsCount: filteredReturns.length,
    avgBasketSize,
    totalExpensesMinor: filteredExpenses.reduce((a, e) => a + e.amountMinor, 0),
  };
}

export interface TrialBalanceRow {
  accountCode: string;
  accountName: string;
  debitMinor: number;
  creditMinor: number;
  netBalanceMinor: number;
}

export interface AccountingStatements {
  trialBalance: TrialBalanceRow[];
  totalTrialDebitMinor: number;
  totalTrialCreditMinor: number;
  balanceSheet: {
    cashMinor: number;
    receivablesMinor: number;
    inventoryMinor: number;
    totalAssetsMinor: number;
    supplierPayablesMinor: number;
    taxPayableMinor: number;
    totalLiabilitiesMinor: number;
    equityAndRetainedMinor: number;
  };
  fiscalG50: {
    periodMonth: string;
    taxableSalesMinor: number;
    collectedVatMinor: number;
    deductiblePurchaseVatMinor: number;
    netVatPayableMinor: number;
    tapTurnoverMinor: number;
  };
}

export async function computeAccountingStatements(monthPrefix?: string): Promise<AccountingStatements> {
  const period = monthPrefix || new Date().toISOString().slice(0, 7);
  const [journals, registers, customers, suppliers, products, sales, returns] = await Promise.all([
    db.journalEntries.toArray(),
    db.cashRegisters.filter((r) => r.isActive).toArray(),
    db.customers.filter((c) => c.isActive).toArray(),
    db.suppliers.filter((s) => s.isActive).toArray(),
    db.products.filter((p) => p.status === 'active').toArray(),
    db.sales.filter((s) => s.status !== 'suspended' && s.status !== 'voided').toArray(),
    db.returns.filter((r) => r.returnType === 'customer').toArray(),
  ]);

  const tbMap = new Map<string, TrialBalanceRow>();
  for (const je of journals) {
    for (const l of je.lines) {
      const prev = tbMap.get(l.accountCode) || {
        accountCode: l.accountCode,
        accountName: l.accountName,
        debitMinor: 0,
        creditMinor: 0,
        netBalanceMinor: 0,
      };
      prev.debitMinor += l.debitMinor;
      prev.creditMinor += l.creditMinor;
      prev.netBalanceMinor = prev.debitMinor - prev.creditMinor;
      tbMap.set(l.accountCode, prev);
    }
  }

  const trialBalance = Array.from(tbMap.values()).sort((a, b) => a.accountCode.localeCompare(b.accountCode));
  const totalTrialDebitMinor = trialBalance.reduce((a, r) => a + r.debitMinor, 0);
  const totalTrialCreditMinor = trialBalance.reduce((a, r) => a + r.creditMinor, 0);

  const cashMinor = registers.reduce((a, r) => a + r.currentBalanceMinor, 0);
  const receivablesMinor = customers.reduce((a, c) => a + c.currentBalanceMinor, 0);
  const inventoryMinor = products.reduce(
    (a, p) => a + mulQtyMoney(Math.max(0, p.currentStock), p.avgCostMinor || p.costMinor),
    0
  );
  const totalAssetsMinor = cashMinor + receivablesMinor + inventoryMinor;

  const supplierPayablesMinor = suppliers.reduce((a, s) => a + s.currentBalanceMinor, 0);
  const taxPayableMinor = Math.max(
    0,
    sales.reduce((a, s) => a + s.taxMinor, 0) - returns.reduce((a, r) => a + (r.taxReversalMinor || 0), 0)
  );
  const totalLiabilitiesMinor = supplierPayablesMinor + taxPayableMinor;
  const equityAndRetainedMinor = totalAssetsMinor - totalLiabilitiesMinor;

  const periodSales = sales.filter((s) => s.createdAt.slice(0, 7) === period);
  const periodReturns = returns.filter((r) => r.createdAt.slice(0, 7) === period);
  const taxableSalesMinor = Math.max(
    0,
    periodSales.reduce((a, s) => a + (s.totalMinor - s.taxMinor), 0) -
      periodReturns.reduce((a, r) => a + (r.totalRefundMinor - (r.taxReversalMinor || 0)), 0)
  );
  const collectedVatMinor = Math.max(
    0,
    periodSales.reduce((a, s) => a + s.taxMinor, 0) -
      periodReturns.reduce((a, r) => a + (r.taxReversalMinor || 0), 0)
  );

  return {
    trialBalance,
    totalTrialDebitMinor,
    totalTrialCreditMinor,
    balanceSheet: {
      cashMinor,
      receivablesMinor,
      inventoryMinor,
      totalAssetsMinor,
      supplierPayablesMinor,
      taxPayableMinor,
      totalLiabilitiesMinor,
      equityAndRetainedMinor,
    },
    fiscalG50: {
      periodMonth: period,
      taxableSalesMinor,
      collectedVatMinor,
      deductiblePurchaseVatMinor: 0,
      netVatPayableMinor: collectedVatMinor,
      tapTurnoverMinor: taxableSalesMinor,
    },
  };
}

