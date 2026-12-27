import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/dexieDb';
import { seedDatabaseIfEmpty } from '../db/seed';
import { generateScaleEan13, parseScaleBarcode } from '../domain/barcode';
import { toMinor } from '../domain/money';
import { computeAccountingStatements } from '../services/analyticsService';
import { authenticateUser, type AuthSession } from '../services/authService';
import { postRecurringExpenseDue, recordExpense } from '../services/cashExpenseService';
import { redeemLoyaltyPoints } from '../services/crmDebtService';
import { recordAttendance, recordSalaryOrAdvance } from '../services/hrService';
import { commitSale, voidSale } from '../services/posService';
import { resolveScanCode, saveProduct, saveUnitConversion } from '../services/productService';
import { cancelPurchaseOrder, createPurchaseOrder, receivePurchaseGoods } from '../services/purchasingService';
import { processSupplierReturn } from '../services/returnsStocktakeService';
import { applySyncDeltaPackage, exportSyncDeltaPackage, saveBranch } from '../services/syncService';

let adminActor: AuthSession;

describe('SUPERMARKET OS — Extended ERP, HR, Sync & Accounting Suite', () => {
  beforeEach(async () => {
    await db.open();
    await seedDatabaseIfEmpty(true);
    adminActor = await authenticateUser('admin', 'admin123');
  });

  it('1. Scale EAN-13 barcode generation, parsing & UnitConversion scan resolution work seamlessly', async () => {
    // Weighted product: generate PLU 00105 with 1.450 kg
    const weightedProd = await saveProduct(adminActor, {
      sku: 'PLU-00105',
      name: 'Fresh Tomatoes',
      nameAr: 'طماطم طازجة',
      categoryId: 'cat_food',
      unitId: 'unit_kg',
      productType: 'weighted',
      costMinor: toMinor(80),
      retailPriceMinor: toMinor(140),
      currentStock: 50,
    });

    const scaleBarcode = generateScaleEan13('00105', 1.45, '21');
    const parsed = parseScaleBarcode(scaleBarcode, '21');
    expect(parsed).toEqual({ prefix: '21', itemCode: '00105', weightKg: 1.45, rawValue: 1450 });

    const resolvedScale = await resolveScanCode(scaleBarcode, '21');
    expect(resolvedScale?.product.id).toBe(weightedProd.id);
    expect(resolvedScale?.qty).toBe(1.45);
    expect(resolvedScale?.fromScale).toBe(true);

    // Multi-unit conversion barcode (e.g., carton of 12 bottles)
    await saveUnitConversion(adminActor, {
      productId: 'prod_2',
      unitId: 'unit_carton',
      factorToBase: 12,
      barcode: '6130999000123',
      sellingPriceMinor: toMinor(1250),
    });

    const resolvedCarton = await resolveScanCode('6130999000123', '21');
    expect(resolvedCarton?.product.id).toBe('prod_2');
    expect(resolvedCarton?.qty).toBe(12);
    expect(resolvedCarton?.unitConversion?.factorToBase).toBe(12);
  });

  it('2. voidSale atomically restores stock, reverses cash/shift, customer debt/loyalty, and creates balanced reversing journal', async () => {
    const prodBefore = (await db.products.get('prod_2'))!;
    const regBefore = (await db.cashRegisters.get('reg_main'))!;
    const shiftBefore = (await db.cashShifts.get('shift_seed_1'))!;
    const custBefore = (await db.customers.get('cust_1'))!;

    // Mixed sale: 400 paid in cash, remaining credit on cust_1 (5 * 110 = 550 total)
    const sale = await commitSale(adminActor, {
      idempotencyKey: 'void-test-sale-1',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      customerId: 'cust_1',
      items: [{ productId: 'prod_2', qty: 5 }],
      payments: [
        { method: 'cash', amountMinor: toMinor(400) },
        { method: 'credit', amountMinor: toMinor(150) },
      ],
    });

    const voided = await voidSale(adminActor, sale.id, 'Customer cancelled at counter');
    expect(voided.status).toBe('voided');

    const prodAfter = (await db.products.get('prod_2'))!;
    const regAfter = (await db.cashRegisters.get('reg_main'))!;
    const shiftAfter = (await db.cashShifts.get('shift_seed_1'))!;
    const custAfter = (await db.customers.get('cust_1'))!;

    expect(prodAfter.currentStock).toBe(prodBefore.currentStock);
    expect(regAfter.currentBalanceMinor).toBe(regBefore.currentBalanceMinor);
    expect(shiftAfter.expectedClosingMinor).toBe(shiftBefore.expectedClosingMinor);
    expect(custAfter.currentBalanceMinor).toBe(custBefore.currentBalanceMinor);

    const revJe = await db.journalEntries.where('referenceId').equals(sale.id).toArray();
    expect(revJe.length).toBe(2); // Original sale JE + Void JE
    expect(revJe[1].totalDebitMinor).toBe(revJe[1].totalCreditMinor);

    // Duplicate void must fail
    await expect(voidSale(adminActor, sale.id, 'Second void')).rejects.toThrow(/already voided/i);
  });

  it('3. Partial PO receiving, PO cancellation, and supplier returns maintain stock and supplier debt consistency', async () => {
    const supBefore = (await db.suppliers.get('sup_1'))!;
    const prodBefore = (await db.products.get('prod_2'))!;

    // Create PO for 20 units @ 85 DZD = 1700 DZD
    const po = await createPurchaseOrder(adminActor, {
      supplierId: 'sup_1',
      warehouseId: 'wh_main',
      items: [{ productId: 'prod_2', qtyOrdered: 20, unitCostMinor: toMinor(85), batchNumber: 'B-PO-TEST' }],
      receiveImmediately: false,
    });
    expect(po.status).toBe('ordered');

    const poItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();

    // Receive partial 12 units first -> status 'partial', supplier balance +1700 DZD
    const partialPo = await receivePurchaseGoods(adminActor, {
      purchaseOrderId: po.id,
      deliveries: [{ purchaseItemId: poItems[0].id, qtyToReceive: 12 }],
    });
    expect(partialPo.status).toBe('partial');
    expect((await db.products.get('prod_2'))!.currentStock).toBe(prodBefore.currentStock + 12);
    expect((await db.suppliers.get('sup_1'))!.currentBalanceMinor).toBe(supBefore.currentBalanceMinor + toMinor(1700));

    // Supplier return of 2 units out of the 12 received -> stock -2, supplier debt -170 DZD
    const sRet = await processSupplierReturn(adminActor, {
      purchaseOrderId: po.id,
      refundMethod: 'debt_reduction',
      reason: 'Damaged cartons returned to supplier',
      items: [{ purchaseItemId: poItems[0].id, qty: 2 }],
    });
    expect(sRet.returnType).toBe('supplier');
    expect(sRet.totalRefundMinor).toBe(toMinor(170));
    expect((await db.products.get('prod_2'))!.currentStock).toBe(prodBefore.currentStock + 10);
    expect((await db.suppliers.get('sup_1'))!.currentBalanceMinor).toBe(supBefore.currentBalanceMinor + toMinor(1530));

    // Separate draft/ordered PO cancellation
    const poToCancel = await createPurchaseOrder(adminActor, {
      supplierId: 'sup_1',
      warehouseId: 'wh_main',
      items: [{ productId: 'prod_2', qtyOrdered: 5, unitCostMinor: toMinor(85) }],
      receiveImmediately: false,
    });
    const cancelled = await cancelPurchaseOrder(adminActor, poToCancel.id, 'Supplier out of stock');
    expect(cancelled.status).toBe('cancelled');
  });

  it('4. HR attendance check-in/out and payroll disbursement update register cash and expense ledger', async () => {
    const employees = await db.employees.toArray();
    const emp = employees[0];
    expect(emp).toBeDefined();

    const checkedIn = await recordAttendance(adminActor, { employeeId: emp.id, action: 'check_in' });
    expect(checkedIn.checkIn).toBeTruthy();

    const checkedOut = await recordAttendance(adminActor, { employeeId: emp.id, action: 'check_out' });
    expect(checkedOut.checkOut).toBeTruthy();

    const regBefore = (await db.cashRegisters.get('reg_main'))!;
    const expCountBefore = await db.expenses.count();

    const sal = await recordSalaryOrAdvance(adminActor, {
      employeeId: emp.id,
      amountMinor: toMinor(5000),
      type: 'advance',
      cashRegisterId: 'reg_main',
      notes: 'Mid-month advance',
    });
    expect(sal.amountMinor).toBe(toMinor(5000));

    const regAfter = (await db.cashRegisters.get('reg_main'))!;
    expect(regAfter.currentBalanceMinor).toBe(regBefore.currentBalanceMinor - toMinor(5000));
    expect(await db.expenses.count()).toBe(expCountBefore + 1);
  });

  it('5. Loyalty points redemption, recurring expense posting & accounting statements (Trial Balance / G50) verify cleanly', async () => {
    // Seeded cust_1 has loyaltyPoints > 0 and debt 6400 DZD
    const custBefore = (await db.customers.get('cust_1'))!;
    expect(custBefore.loyaltyPoints).toBeGreaterThanOrEqual(10);

    const res = await redeemLoyaltyPoints(adminActor, {
      customerId: 'cust_1',
      pointsToRedeem: 10,
      minorPerPoint: toMinor(5),
    });
    expect(res.redeemedMinor).toBe(toMinor(50));
    expect(res.remainingPoints).toBe(custBefore.loyaltyPoints - 10);
    expect(res.remainingDebtMinor).toBe(custBefore.currentBalanceMinor - toMinor(50));

    // Recurring expense scheduling & posting
    const recExp = await recordExpense(adminActor, {
      categoryId: 'exp_rent',
      amountMinor: toMinor(2000),
      expenseDate: '2026-10-01',
      paymentMethod: 'cash',
      cashRegisterId: 'reg_main',
      description: 'Monthly internet subscription',
      isRecurring: true,
      recurrenceInterval: 'monthly',
    });
    expect(recExp.nextDueDate).toBeTruthy();

    const posted = await postRecurringExpenseDue(adminActor, recExp.id, 'reg_main');
    expect(posted.isRecurring).toBe(true);
    const oldTemplate = await db.expenses.get(recExp.id);
    expect(oldTemplate?.isRecurring).toBe(false);

    // Execute a cash sale so journal entries exist and check Trial Balance balance
    await commitSale(adminActor, {
      idempotencyKey: 'acct-stmt-sale-1',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      items: [{ productId: 'prod_2', qty: 3 }],
      payments: [{ method: 'cash', amountMinor: toMinor(330) }],
    });

    const stmts = await computeAccountingStatements();
    expect(stmts.trialBalance.length).toBeGreaterThan(0);
    expect(stmts.totalTrialDebitMinor).toBe(stmts.totalTrialCreditMinor);
    expect(stmts.balanceSheet.totalAssetsMinor).toBeGreaterThan(0);
    expect(stmts.fiscalG50.periodMonth).toMatch(/^\d{4}-\d{2}$/);
  });

  it('6. Multi-terminal delta sync exports, detects SHA-256 tampering, deduplicates sales & resolves conflicts deterministically', async () => {
    const branch = await saveBranch(adminActor, { code: 'BR-ORAN', name: 'فرع وهران', address: 'Oran' });
    expect(branch.code).toBe('BR-ORAN');

    const { envelope, recordCount } = await exportSyncDeltaPackage(adminActor, undefined, branch.id);
    expect(recordCount).toBeGreaterThan(10);

    // Tampered delta must fail checksum verification
    const tampered = { ...envelope, tables: { ...envelope.tables, branches: [] } };
    await expect(applySyncDeltaPackage(adminActor, JSON.stringify(tampered))).rejects.toThrow(/checksum mismatch/i);

    // Simulate receiving an updated product with higher syncVersion & a duplicate sale with same idempotencyKey
    const existingProd = (await db.products.get('prod_2'))!;
    const existingSale = (await db.sales.get('sale_seed_1'))!;
    const higherSyncProd = {
      ...existingProd,
      retailPriceMinor: toMinor(125),
      syncVersion: (existingProd.syncVersion || 1) + 5,
      updatedAt: new Date(Date.now() + 60000).toISOString(),
    };
    const dupIdemSale = {
      ...existingSale,
      id: 'sale_different_terminal_id',
      syncVersion: 99,
    };

    const customTables = {
      products: [higherSyncProd],
      sales: [dupIdemSale],
    };
    const { sha256Hex } = await import('../db/crypto');
    const validDelta = {
      ...envelope,
      tables: customTables,
      checksumSha256: await sha256Hex(JSON.stringify(customTables)),
    };

    const syncStats = await applySyncDeltaPackage(adminActor, JSON.stringify(validDelta));
    expect(syncStats.applied).toBe(1);
    expect(syncStats.conflictsResolved).toBe(1);
    expect(syncStats.skipped).toBe(1); // Duplicate idempotencyKey skipped
    expect((await db.products.get('prod_2'))!.retailPriceMinor).toBe(toMinor(125));
  });
});
