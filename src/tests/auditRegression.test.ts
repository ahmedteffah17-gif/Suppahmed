import { beforeEach, describe, expect, it } from 'vitest';
import { readSheet } from 'read-excel-file/universal';
import { db } from '../db/dexieDb';
import {
  escapeHtml,
  isSafeAttachmentDataUrl,
  isSafeImageDataUrl,
  parseCsvText,
  sanitizeHtmlFragment,
  sanitizeSpreadsheetCell,
  safeJsonParse,
  stripUnsafeKeys,
} from '../db/sanitize';
import { seedDatabaseIfEmpty } from '../db/seed';
import { toMinor } from '../domain/money';
import { AuthorizationError } from '../domain/permissions';
import { makeSyncMeta } from '../db/dexieDb';
import {
  computeAccountingStatements,
  computeAdvancedAnalytics,
} from '../services/analyticsService';
import {
  authenticateUser,
  resetLoginRateLimitForTests,
  type AuthSession,
} from '../services/authService';
import {
  createFullBackupEnvelope,
  exportFullExcelWorkbook,
  restoreFromValidatedBackup,
} from '../services/backupOperationsService';
import {
  closeCashShift,
  openCashShift,
  recordCashDepositOrWithdrawal,
  recordExpense,
} from '../services/cashExpenseService';
import {
  redeemLoyaltyPoints,
  settleCustomerDebt,
  settleSupplierDebt,
} from '../services/crmDebtService';
import { recordSalaryOrAdvance } from '../services/hrService';
import {
  manualStockAdjustment,
  resolveWarehouseQty,
  transferStockBetweenWarehouses,
  writeOffExpiredBatch,
} from '../services/inventoryService';
import {
  commitSale,
  popSuspendedSale,
  suspendCart,
  voidSale,
} from '../services/posService';
import { saveProduct } from '../services/productService';
import { createPurchaseOrder, receivePurchaseGoods } from '../services/purchasingService';
import {
  approveStocktake,
  createStocktakeSession,
  processCustomerReturn,
  processSupplierReturn,
  updateStocktakeCount,
} from '../services/returnsStocktakeService';
import { useAppStore } from '../store/useAppStore';
import {
  validateSqliteExecute,
  validateSqliteQuery,
  wrapSafePrintHtmlDocument,
} from '../../electron/sqlGuard';

let adminActor: AuthSession;
let cashierActor: AuthSession;

describe('SUPERMARKET OS — Security, Accounting, ERP & Scale Regression Suite', () => {
  beforeEach(async () => {
    resetLoginRateLimitForTests();
    await db.open();
    await seedDatabaseIfEmpty(true);
    adminActor = await authenticateUser('admin', 'admin123');
    cashierActor = await authenticateUser('cashier', '1234');
  });

  it('1. Sanitization guards block prototype pollution, XSS fragments, unsafe uploads, and CSV/Excel formulas', () => {
    const polluted = safeJsonParse<Record<string, unknown>>(
      '{"ok":1,"__proto__":{"polluted":true},"nested":{"constructor":{"bad":1},"safe":2}}'
    );
    expect(polluted.ok).toBe(1);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(polluted, '__proto__')).toBe(false);
    const cleaned = stripUnsafeKeys({ a: 1, prototype: { x: 1 } } as Record<string, unknown>);
    expect(Object.prototype.hasOwnProperty.call(cleaned, 'prototype')).toBe(false);

    expect(escapeHtml('<script>"x\'&</script>')).toBe(
      '&lt;script&gt;&quot;x&#39;&amp;&lt;&#x2F;script&gt;'
    );
    const sanitized = sanitizeHtmlFragment(
      '<div>Hello</div><script>alert(1)</script><img src="x" onerror="alert(2)" /><a href="javascript:alert(3)">bad</a>'
    );
    expect(sanitized).not.toMatch(/<script/i);
    expect(sanitized).not.toMatch(/onerror/i);
    expect(sanitized).not.toMatch(/javascript:/i);

    expect(isSafeImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isSafeAttachmentDataUrl('data:application/pdf;base64,JVBERi0=', 'application/pdf')).toBe(true);
    expect(isSafeAttachmentDataUrl('data:text/html;base64,PHNjcmlwdD4=', 'text/html')).toBe(false);

    expect(sanitizeSpreadsheetCell('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)");
    expect(sanitizeSpreadsheetCell('+1+1')).toBe("'+1+1");
    expect(sanitizeSpreadsheetCell('  -cmd')).toBe("'  -cmd");
    expect(sanitizeSpreadsheetCell('Normal Name')).toBe('Normal Name');

    const csvRows = parseCsvText('SKU,Name,Price\n"SKU-1","Milk ""Fresh""",140.50\n');
    expect(csvRows).toEqual([
      ['SKU', 'Name', 'Price'],
      ['SKU-1', 'Milk "Fresh"', '140.50'],
    ]);
  });

  it('2. Electron SQLite IPC allowlist and CSP print wrapper block arbitrary SQL and active scripts', () => {
    const okQuery = validateSqliteQuery('SELECT payloadJson FROM kv_entities WHERE tableName = ? LIMIT 10');
    expect(okQuery).toContain('FROM kv_entities');

    expect(() => validateSqliteQuery('SELECT * FROM sqlite_master')).toThrow(/blocked|allowlist/i);
    expect(() =>
      validateSqliteQuery('SELECT payloadJson FROM kv_entities; DROP TABLE kv_entities')
    ).toThrow(/Multi-statement/i);
    expect(() => validateSqliteQuery('PRAGMA key = "x"')).toThrow(/allowlisted/i);

    const okExec = validateSqliteExecute(
      'INSERT INTO kv_entities (tableName, id, syncVersion, payloadJson, updatedAt) VALUES (?, ?, ?, ?, ?) ON CONFLICT(tableName, id) DO UPDATE SET syncVersion = excluded.syncVersion, payloadJson = excluded.payloadJson, updatedAt = excluded.updatedAt',
      ['products', 'p1', 1, '{}', '2026-01-01T00:00:00Z']
    );
    expect(okExec.sql).toContain('INTO kv_entities');
    expect(() => validateSqliteExecute('DROP TABLE kv_entities', [])).toThrow(/Only parameterized kv_entities/i);

    const wrapped = wrapSafePrintHtmlDocument('<div>OK</div><script>evil()</script>');
    expect(wrapped).toContain('Content-Security-Policy');
    expect(wrapped).not.toContain('<script>');
  });

  it('3. Auth rate-limiting, audit logging on failure, cold-boot lock state, and RBAC guards hold', async () => {
    for (let i = 0; i < 5; i++) {
      await expect(authenticateUser('admin', 'wrongpass')).rejects.toThrow(/Invalid/i);
    }
    await expect(authenticateUser('admin', 'admin123')).rejects.toThrow(/Account temporarily locked/i);

    const failedLogs = await db.auditLogs.where('action').equals('USER_LOGIN_FAILED').toArray();
    expect(failedLogs.length).toBeGreaterThanOrEqual(5);

    resetLoginRateLimitForTests();
    const validAdmin = await authenticateUser('admin', 'admin123');
    expect(validAdmin.user.username).toBe('admin');

    // Cold boot without sessionStorage must lock and leave session null
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('supermarket_os_uid');
    }
    await useAppStore.getState().bootstrap();
    expect(useAppStore.getState().session).toBeNull();
    expect(useAppStore.getState().isLocked).toBe(true);

    // RBAC on popSuspendedSale & exportFullExcelWorkbook
    const susp = await suspendCart(validAdmin, {
      customerName: 'Test',
      items: [{ productId: 'prod_2', qty: 2, manualDiscountMinor: 0 }],
    });
    const fakeNoSellSession: AuthSession = {
      user: validAdmin.user,
      role: { ...validAdmin.role, permissions: ['products.view'] },
    };
    await expect(popSuspendedSale(fakeNoSellSession, susp.id)).rejects.toThrow(AuthorizationError);
    await expect(exportFullExcelWorkbook(cashierActor)).rejects.toThrow(AuthorizationError);
    const popped = await popSuspendedSale(validAdmin, susp.id);
    expect(popped.items[0].productId).toBe('prod_2');
  });

  it('4. Multi-warehouse isolation prevents wh_reserve from falling back to global stock and transfer preserves batch dates', async () => {
    const reserveQty = await resolveWarehouseQty('prod_2', 'wh_reserve');
    expect(reserveQty).toBe(0);

    const mainProdBefore = (await db.products.get('prod_4'))!;
    const batchBefore = (await db.batches.get('batch_prod_4_early'))!;

    await transferStockBetweenWarehouses(adminActor, {
      productId: 'prod_4',
      fromWarehouseId: 'wh_main',
      toWarehouseId: 'wh_reserve',
      qty: 5,
      reason: 'Move to reserve',
    });

    expect(await resolveWarehouseQty('prod_4', 'wh_reserve')).toBe(5);
    const reserveBatches = await db.batches
      .where('[productId+warehouseId]')
      .equals(['prod_4', 'wh_reserve'])
      .toArray();
    expect(reserveBatches.length).toBeGreaterThan(0);
    expect(reserveBatches[0].expirationDate).toBe(batchBefore.expirationDate);
    expect(reserveBatches[0].qtyRemaining).toBe(5);

    const mainProdAfter = (await db.products.get('prod_4'))!;
    expect(mainProdAfter.avgCostMinor).toBe(mainProdBefore.avgCostMinor);
    expect(mainProdAfter.lastPurchaseCostMinor).toBe(mainProdBefore.lastPurchaseCostMinor);

    // Selling from wh_reserve when qty requested > 5 must fail (even though global currentStock > 5)
    await expect(
      commitSale(adminActor, {
        idempotencyKey: 'wh-reserve-oversell',
        warehouseId: 'wh_reserve',
        cashRegisterId: 'reg_main',
        shiftId: 'shift_seed_1',
        items: [{ productId: 'prod_4', qty: 10 }],
        payments: [{ method: 'cash', amountMinor: toMinor(2000) }],
      })
    ).rejects.toThrow(/Insufficient stock/i);
  });

  it('5. Void & partial returns preserve batch dates/COGS, prorate invoice discount/VAT, and keep Balance Sheet/G50/Trial Balance accurate', async () => {
    // Enable 19% VAT for full tax + discount proration test
    await db.stores.update('store_main', { taxEnabled: true, defaultTaxRatePercent: 19 });
    const earlyBatchBefore = (await db.batches.get('batch_prod_4_early'))!;
    const prodBefore = (await db.products.get('prod_4'))!;

    // Sell 4 units of prod_4 (140 DZD each = 560 DZD) with 60 DZD cart discount => net 500 DZD + 19% VAT (95 DZD) = 595 DZD
    const sale = await commitSale(adminActor, {
      idempotencyKey: 'vat-discount-return-test',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      items: [{ productId: 'prod_4', qty: 4 }],
      cartManualDiscountMinor: toMinor(60),
      payments: [{ method: 'cash', amountMinor: toMinor(595) }],
    });
    expect(sale.taxMinor).toBe(toMinor(95));
    expect(sale.totalMinor).toBe(toMinor(595));

    const saleItems = await db.saleItems.where('saleId').equals(sale.id).toArray();
    // Return 2 out of 4 units => 50% refund = 297.50 DZD, taxReversalMinor = 47.50 DZD
    const ret = await processCustomerReturn(adminActor, {
      saleId: sale.id,
      refundMethod: 'cash',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      reason: 'Half return with tax & discount',
      items: [{ saleItemId: saleItems[0].id, qty: 2, condition: 'resalable' }],
    });
    expect(ret.totalRefundMinor).toBe(29750);
    expect(ret.taxReversalMinor).toBe(4750);

    // Resalable return must restore original batch without wiping expirationDate or avgCostMinor
    const earlyBatchAfterReturn = (await db.batches.get('batch_prod_4_early'))!;
    expect(earlyBatchAfterReturn.qtyRemaining).toBe(earlyBatchBefore.qtyRemaining - 2);
    expect(earlyBatchAfterReturn.expirationDate).toBe(earlyBatchBefore.expirationDate);
    expect((await db.products.get('prod_4'))!.avgCostMinor).toBe(prodBefore.avgCostMinor);

    // Outbound refund payment record exists
    const refundPayments = await db.payments.where('referenceId').equals(ret.id).toArray();
    expect(refundPayments.length).toBe(1);
    expect(refundPayments[0].direction).toBe('out');
    expect(refundPayments[0].amountMinor).toBe(29750);

    // Verify Accounting Statements: VAT reversal reduces G50 & Balance Sheet taxPayableMinor, Trial Balance balances
    const stmts = await computeAccountingStatements();
    expect(stmts.totalTrialDebitMinor).toBe(stmts.totalTrialCreditMinor);
    expect(stmts.balanceSheet.taxPayableMinor).toBe(stmts.fiscalG50.collectedVatMinor);

    // Verify voidSale also restores batch and creates outbound void payment
    const saleToVoid = await commitSale(adminActor, {
      idempotencyKey: 'void-batch-preserve-test',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      items: [{ productId: 'prod_4', qty: 2 }],
      payments: [{ method: 'cash', amountMinor: toMinor(400) }],
    });
    await voidSale(adminActor, saleToVoid.id, 'Cancel at till');
    expect((await db.batches.get('batch_prod_4_early'))!.qtyRemaining).toBe(earlyBatchAfterReturn.qtyRemaining);
    expect((await db.batches.get('batch_prod_4_early'))!.expirationDate).toBe(earlyBatchBefore.expirationDate);
    const voidPay = await db.payments.where('referenceId').equals(saleToVoid.id).toArray();
    expect(voidPay.some((p) => p.direction === 'out' && p.referenceType === 'refund')).toBe(true);
  });

  it('6. Every accounting module posts balanced double-entry journals and guards negative cash & open shift sync', async () => {
    const reg = (await db.cashRegisters.get('reg_main'))!;
    const tooMuch = reg.currentBalanceMinor + toMinor(10000);

    // Negative cash guards across services
    await expect(
      recordCashDepositOrWithdrawal(adminActor, {
        cashRegisterId: 'reg_main',
        type: 'withdrawal_out',
        amountMinor: tooMuch,
        notes: 'Overdraft',
      })
    ).rejects.toThrow(/Insufficient cash/i);

    await expect(
      settleSupplierDebt(adminActor, {
        supplierId: 'sup_1',
        amountMinor: toMinor(1000),
        method: 'cash',
        cashRegisterId: 'reg_empty_not_exists',
      })
    ).rejects.toThrow(/Cash register not found/i);

    // Exercise all modules that generate double-entry journals
    await manualStockAdjustment(adminActor, {
      productId: 'prod_2',
      warehouseId: 'wh_main',
      deltaQty: -1,
      movementType: 'damaged_out',
      reason: 'Broken bottle',
    });
    await writeOffExpiredBatch(adminActor, 'batch_prod_14_1', 'Expired write-off');

    const st = await createStocktakeSession(adminActor, {
      warehouseId: 'wh_main',
      scope: 'full',
      blindCount: false,
    });
    const stItems = await db.stocktakeItems.where('stocktakeId').equals(st.id).toArray();
    await updateStocktakeCount(adminActor, stItems[0].id, stItems[0].expectedQty + 2);
    await approveStocktake(adminActor, st.id);

    const po = await createPurchaseOrder(adminActor, {
      supplierId: 'sup_1',
      warehouseId: 'wh_main',
      items: [{ productId: 'prod_2', qtyOrdered: 4, unitCostMinor: toMinor(80) }],
      paidMinor: toMinor(100),
      cashRegisterId: 'reg_main',
      receiveImmediately: true,
    });
    const poItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();
    await processSupplierReturn(adminActor, {
      purchaseOrderId: po.id,
      refundMethod: 'debt_reduction',
      reason: 'Return 1 unit',
      items: [{ purchaseItemId: poItems[0].id, qty: 1 }],
    });

    await settleSupplierDebt(adminActor, {
      supplierId: 'sup_1',
      amountMinor: toMinor(50),
      method: 'cash',
      cashRegisterId: 'reg_main',
    });
    await settleCustomerDebt(adminActor, {
      customerId: 'cust_1',
      amountMinor: toMinor(100),
      method: 'cash',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
    });
    await redeemLoyaltyPoints(adminActor, {
      customerId: 'cust_1',
      pointsToRedeem: 5,
      minorPerPoint: toMinor(5),
    });
    await recordExpense(adminActor, {
      categoryId: 'exp_elec',
      amountMinor: toMinor(200),
      expenseDate: new Date().toISOString().slice(0, 10),
      paymentMethod: 'cash',
      cashRegisterId: 'reg_main',
      description: 'Utility bill',
    });
    const emps = await db.employees.toArray();
    await recordSalaryOrAdvance(adminActor, {
      employeeId: emps[0].id,
      amountMinor: toMinor(300),
      type: 'advance',
      cashRegisterId: 'reg_main',
    });

    // Shift sync + close variance logging
    const shiftAfterOps = (await db.cashShifts.get('shift_seed_1'))!;
    const regAfterOps = (await db.cashRegisters.get('reg_main'))!;
    expect(shiftAfterOps.expectedClosingMinor).toBe(regAfterOps.currentBalanceMinor);

    const closed = await closeCashShift(adminActor, {
      shiftId: 'shift_seed_1',
      actualClosingMinor: regAfterOps.currentBalanceMinor - toMinor(10),
    });
    expect(closed.varianceMinor).toBe(-toMinor(10));
    const varianceMoves = await db.cashMovements
      .where('shiftId')
      .equals('shift_seed_1')
      .filter((m) => m.movementType === 'shift_correction')
      .toArray();
    expect(varianceMoves.length).toBeGreaterThanOrEqual(1);

    // Open fresh shift with discrepancy check
    const reopened = await openCashShift(adminActor, {
      cashRegisterId: 'reg_main',
      openingCashMinor: regAfterOps.currentBalanceMinor - toMinor(10),
    });
    expect(reopened.status).toBe('open');

    // Every single JournalEntry in DB must strictly balance, and Trial Balance must balance
    const allJes = await db.journalEntries.toArray();
    expect(allJes.length).toBeGreaterThanOrEqual(8);
    for (const je of allJes) {
      expect(je.totalDebitMinor).toBe(je.totalCreditMinor);
    }
    const stmts = await computeAccountingStatements();
    expect(stmts.totalTrialDebitMinor).toBe(stmts.totalTrialCreditMinor);
  });

  it('7. Excel workbook round-trip neutralizes formulas & restore rejects backups without active admin', async () => {
    // Save product with formula payload in name
    await saveProduct(adminActor, {
      sku: 'EXP-FORM-1',
      name: '=HYPERLINK("http://evil.example","Click")',
      nameAr: '+SUM(1,2)',
      categoryId: 'cat_food',
      unitId: 'unit_piece',
      costMinor: toMinor(50),
      retailPriceMinor: toMinor(90),
    });

    const xlsxBlob = await exportFullExcelWorkbook(adminActor);
    const xlsxBytes = new Uint8Array(await xlsxBlob.arrayBuffer());
    const prodSheet = await readSheet(xlsxBytes, 'Products');
    const headers = prodSheet[0].map((h) => String(h));
    const skuIdx = headers.indexOf('sku');
    const nameIdx = headers.indexOf('name');
    const nameArIdx = headers.indexOf('nameAr');
    const formulaRow = prodSheet.find((r) => String(r[skuIdx]) === 'EXP-FORM-1');
    expect(formulaRow).toBeDefined();
    expect(String(formulaRow![nameIdx])).toBe("'=HYPERLINK(\"http://evil.example\",\"Click\")");
    expect(String(formulaRow![nameArIdx])).toBe("'+SUM(1,2)");

    // Backup missing an active admin or store must fail validation inside restoreFromValidatedBackup
    const validEnv = await createFullBackupEnvelope(adminActor, 'Check bootstrap validation');
    const brokenEnv = {
      ...validEnv,
      tables: {
        ...validEnv.tables,
        users: [],
      },
    };
    const { sha256Hex } = await import('../db/crypto');
    brokenEnv.checksumSha256 = await sha256Hex(JSON.stringify(brokenEnv.tables));
    await expect(restoreFromValidatedBackup(adminActor, brokenEnv)).rejects.toThrow(
      /active administrator account/i
    );
  });

  it('8. Large-dataset indexed query benchmark: 3,000 products + 1,500 sales complete under latency budget', async () => {
    const now = new Date().toISOString();
    const meta = makeSyncMeta('store_main', 'branch_main', now);
    const bulkProducts = Array.from({ length: 3000 }, (_, i) => ({
      ...meta,
      id: `bench_prod_${i}`,
      sku: `BN-${100000 + i}`,
      primaryBarcode: `613999${String(i).padStart(7, '0')}`,
      extraBarcodes: [],
      qrCode: `BN-${i}`,
      name: `Benchmark Product ${i}`,
      nameAr: `منتج قياس ${i}`,
      nameFr: `Produit ${i}`,
      categoryId: i % 2 === 0 ? 'cat_food' : 'cat_dairy',
      unitId: 'unit_piece',
      productType: 'standard' as const,
      costMinor: 5000,
      avgCostMinor: 5000,
      lastPurchaseCostMinor: 5000,
      retailPriceMinor: 7500,
      wholesalePriceMinor: 6800,
      minAllowedPriceMinor: 5500,
      suggestedPriceMinor: 8000,
      taxRatePercent: 0,
      currentStock: 100,
      minStock: 10,
      maxStock: 500,
      reorderQty: 50,
      trackStock: true,
      trackExpiration: false,
      trackBatch: false,
      status: 'active' as const,
    }));
    await db.products.bulkPut(bulkProducts);

    const bulkSales = Array.from({ length: 1500 }, (_, i) => ({
      ...meta,
      id: `bench_sale_${i}`,
      idempotencyKey: `bench-idem-${i}`,
      invoiceNumber: `INV-BN-${String(i).padStart(5, '0')}`,
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      customerNameSnapshot: 'Walk-in',
      cashierId: adminActor.user.id,
      cashierNameSnapshot: adminActor.user.fullName,
      status: 'completed' as const,
      subtotalMinor: 15000,
      itemDiscountMinor: 0,
      cartDiscountMinor: 0,
      promoDiscountMinor: 0,
      taxMinor: 0,
      totalMinor: 15000,
      cogsMinor: 10000,
      grossProfitMinor: 5000,
      paidMinor: 15000,
      changeDueMinor: 0,
      creditDueMinor: 0,
      createdAt: i < 1000 ? '2025-06-15T10:00:00.000Z' : now,
    }));
    await db.sales.bulkPut(bulkSales);

    const bulkSaleItems = Array.from({ length: 1500 }, (_, i) => ({
      ...meta,
      id: `bench_si_${i}`,
      saleId: `bench_sale_${i}`,
      productId: `bench_prod_${i % 3000}`,
      skuSnapshot: `BN-${100000 + (i % 3000)}`,
      barcodeSnapshot: `613999${String(i % 3000).padStart(7, '0')}`,
      unitNameSnapshot: 'قطعة',
      productNameSnapshot: `Benchmark Product ${i % 3000}`,
      qty: 2,
      unitPriceMinor: 7500,
      unitCostMinor: 5000,
      discountMinor: 0,
      taxMinor: 0,
      lineTotalMinor: 15000,
      totalCostMinor: 10000,
      batchAllocations: [],
      returnedQty: 0,
    }));
    await db.saleItems.bulkPut(bulkSaleItems);

    const start = performance.now();
    const today = now.slice(0, 10);
    const analytics = await computeAdvancedAnalytics({
      dateFrom: today,
      dateTo: today,
      categoryId: 'cat_food',
    });
    const elapsedMs = performance.now() - start;

    expect(analytics.topSelling.length).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(3000);
  });
});
