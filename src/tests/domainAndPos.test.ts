import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db/dexieDb';
import { seedDatabaseIfEmpty } from '../db/seed';
import { computeEan13CheckDigit, validateEan13 } from '../domain/barcode';
import {
  calcMarginPercent,
  calcMarkupPercent,
  calcWeightedAvgCost,
  fromMinor,
  mulQtyMoney,
  pctOfMoney,
  toMinor,
} from '../domain/money';
import { AuthorizationError } from '../domain/permissions';
import { evaluateCartPromotion, evaluateLinePromotion } from '../domain/promotionsEngine';
import { authenticateUser, type AuthSession } from '../services/authService';
import { createFullBackupEnvelope, validateBackupFileContent } from '../services/backupOperationsService';
import { settleCustomerDebt } from '../services/crmDebtService';
import { commitSale } from '../services/posService';
import { archiveOrDeleteProduct, saveProduct } from '../services/productService';
import { processCustomerReturn } from '../services/returnsStocktakeService';

let adminActor: AuthSession;
let cashierActor: AuthSession;

describe('SUPERMARKET OS — Financial, Domain & Transactional ERP Suite', () => {
  beforeEach(async () => {
    await db.open();
    await seedDatabaseIfEmpty(true);
    adminActor = await authenticateUser('admin', 'admin123');
    cashierActor = await authenticateUser('cashier', '1234');
  });

  it('1. Exact minor-unit financial arithmetic prevents floating-point drift', () => {
    expect(toMinor(145.55)).toBe(14555);
    expect(fromMinor(14555)).toBe(145.55);
    // 0.1 + 0.2 floating point trap avoided
    expect(toMinor(0.1) + toMinor(0.2)).toBe(30);
    // Weighted fractional sale: 1.255 kg * 310.00 DZD = 389.05 DZD (38905 centimes)
    expect(mulQtyMoney(1.255, toMinor(310))).toBe(38905);
    // Percentage half-up rounding: 19% of 1005 centimes = 190.95 -> 191
    expect(pctOfMoney(1005, 19)).toBe(191);
    // Weighted average cost: 10 @ 100.00 + 20 @ 130.00 = 3600 / 30 = 120.00 DZD
    expect(calcWeightedAvgCost(10, toMinor(100), 20, toMinor(130))).toBe(toMinor(120));
    expect(calcMarginPercent(toMinor(200), toMinor(150))).toBe(25);
    expect(calcMarkupPercent(toMinor(200), toMinor(150))).toBe(33.33);
  });

  it('2. EAN-13 check digit calculation and validation works reliably', () => {
    const prefix = '613011100099';
    const check = computeEan13CheckDigit(prefix);
    const full = `${prefix}${check}`;
    expect(validateEan13(full)).toBe(true);
    expect(validateEan13(`${prefix}${(Number(check) + 1) % 10}`)).toBe(false);
  });

  it('3. Promotions engine resolves conflicts deterministically & applies wholesale group pricing', async () => {
    const product = (await db.products.get('prod_3'))!;
    const wholesaleCust = (await db.customers.get('cust_2'))!;
    const wholesaleGroup = (await db.customerGroups.get(wholesaleCust.groupId))!;
    const promos = await db.promotions.toArray();
    const today = new Date().toISOString().slice(0, 10);

    // prod_3 has retail 210, wholesale 185, and active quantity_tier 10% for qty >= 3
    const priced = evaluateLinePromotion({ product, qty: 4 }, promos, today, wholesaleCust, wholesaleGroup);
    expect(priced.unitPriceMinor).toBe(toMinor(185));
    expect(priced.baseTotalMinor).toBe(toMinor(740));
    expect(priced.promoDiscountMinor).toBe(toMinor(74));
    expect(priced.netTotalMinor).toBe(toMinor(666));

    // Cart min purchase promo: 5% off >= 5000 DZD
    const cartPromo = evaluateCartPromotion(toMinor(6000), promos, today);
    expect(cartPromo.discountMinor).toBe(toMinor(300));
  });

  it('4. Product service rejects duplicate SKU/barcodes and archives referenced products safely', async () => {
    const existing = (await db.products.get('prod_1'))!;
    await expect(
      saveProduct(adminActor, {
        name: 'Dup Test',
        nameAr: 'اختبار مكرر',
        sku: existing.sku,
        categoryId: existing.categoryId,
        unitId: existing.unitId,
        costMinor: toMinor(100),
        retailPriceMinor: toMinor(120),
      })
    ).rejects.toThrow(/Duplicate SKU/i);

    // prod_1 is referenced by seeded sale_seed_1 -> must archive, never hard-delete
    const result = await archiveOrDeleteProduct(adminActor, 'prod_1');
    expect(result).toBe('archived');
    const after = await db.products.get('prod_1');
    expect(after?.status).toBe('archived');

    // Unreferenced brand-new product can be hard-deleted
    const fresh = await saveProduct(adminActor, {
      name: 'Temp Item',
      nameAr: 'صنف مؤقت',
      categoryId: 'cat_other',
      unitId: 'unit_piece',
      costMinor: toMinor(50),
      retailPriceMinor: toMinor(75),
    });
    const delRes = await archiveOrDeleteProduct(adminActor, fresh.id);
    expect(delRes).toBe('deleted');
    expect(await db.products.get(fresh.id)).toBeUndefined();
  });

  it('5. FEFO deducts earliest expiring batch first, computes exact batch COGS, and blocks expired batches', async () => {
    // prod_4 (Candia Milk) has two batches:
    // batch_prod_4_early: qtyRemaining 14, unitCost 115 DZD, exp +22d
    // batch_prod_4_late: qtyRemaining 40, unitCost 119 DZD, exp +120d
    const sale = await commitSale(adminActor, {
      idempotencyKey: 'test-fefo-split-1',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      items: [{ productId: 'prod_4', qty: 16 }],
      payments: [{ method: 'cash', amountMinor: toMinor(3000) }],
    });

    // 14 @ 115 DZD + 2 @ 119 DZD = 1610 + 238 = 1848 DZD
    expect(sale.cogsMinor).toBe(toMinor(1848));
    expect(sale.totalMinor).toBe(toMinor(16 * 140));
    expect(sale.changeDueMinor).toBe(toMinor(3000 - 2240));

    const earlyBatch = await db.batches.get('batch_prod_4_early');
    const lateBatch = await db.batches.get('batch_prod_4_late');
    expect(earlyBatch?.qtyRemaining).toBe(0);
    expect(earlyBatch?.status).toBe('depleted');
    expect(lateBatch?.qtyRemaining).toBe(38);

    // prod_14 (Tomato Paste) has only an expired batch (-4 days) -> must block checkout
    await expect(
      commitSale(cashierActor, {
        idempotencyKey: 'test-expired-block',
        warehouseId: 'wh_main',
        cashRegisterId: 'reg_main',
        shiftId: 'shift_seed_1',
        items: [{ productId: 'prod_14', qty: 1 }],
        payments: [{ method: 'cash', amountMinor: toMinor(300) }],
      })
    ).rejects.toThrow(/expired/i);
  });

  it('6. POS commitSale is strictly idempotent and writes balanced double-entry journal lines', async () => {
    const beforeProd = (await db.products.get('prod_2'))!;
    const beforeReg = (await db.cashRegisters.get('reg_main'))!;
    const key = 'idempotent-checkout-xyz';

    const first = await commitSale(adminActor, {
      idempotencyKey: key,
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      items: [{ productId: 'prod_2', qty: 5 }],
      payments: [{ method: 'cash', amountMinor: toMinor(550) }],
    });
    const second = await commitSale(adminActor, {
      idempotencyKey: key,
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      items: [{ productId: 'prod_2', qty: 5 }],
      payments: [{ method: 'cash', amountMinor: toMinor(550) }],
    });

    expect(second.id).toBe(first.id);
    const afterProd = (await db.products.get('prod_2'))!;
    const afterReg = (await db.cashRegisters.get('reg_main'))!;
    expect(afterProd.currentStock).toBe(beforeProd.currentStock - 5);
    expect(afterReg.currentBalanceMinor).toBe(beforeReg.currentBalanceMinor + toMinor(550));

    const je = await db.journalEntries.where('referenceId').equals(first.id).first();
    expect(je).toBeDefined();
    expect(je?.totalDebitMinor).toBe(je?.totalCreditMinor);
  });

  it('7. Customer credit limits and FIFO debt settlement allocation work atomically', async () => {
    const cust = (await db.customers.get('cust_1'))!; // current 6400 DZD, limit 50000 DZD
    // Create a credit sale of 1300 DZD -> new balance 7700 DZD
    const creditSale = await commitSale(adminActor, {
      idempotencyKey: 'credit-sale-1',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      customerId: cust.id,
      items: [{ productId: 'prod_1', qty: 2 }],
      payments: [{ method: 'credit', amountMinor: toMinor(1300) }],
    });
    expect(creditSale.creditDueMinor).toBe(toMinor(1300));

    // Settle 1000 DZD against customer account -> allocates to creditSale
    await settleCustomerDebt(adminActor, {
      customerId: cust.id,
      amountMinor: toMinor(1000),
      method: 'cash',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
    });

    const updatedSale = (await db.sales.get(creditSale.id))!;
    const updatedCust = (await db.customers.get(cust.id))!;
    expect(updatedSale.creditDueMinor).toBe(toMinor(300));
    expect(updatedCust.currentBalanceMinor).toBe(toMinor(6700));
  });

  it('8. Customer returns enforce returnable quantity bounds and restock only resalable items', async () => {
    const saleItems = await db.saleItems.where('saleId').equals('sale_seed_1').toArray();
    const targetItem = saleItems.find((i) => i.productId === 'prod_1')!; // qty 2

    // Over-return must be rejected
    await expect(
      processCustomerReturn(adminActor, {
        saleId: 'sale_seed_1',
        refundMethod: 'cash',
        cashRegisterId: 'reg_main',
        shiftId: 'shift_seed_1',
        reason: 'Over-return attempt',
        items: [{ saleItemId: targetItem.id, qty: 3, condition: 'resalable' }],
      })
    ).rejects.toThrow(/exceeds remaining returnable/i);

    const beforeStock = (await db.products.get('prod_1'))!.currentStock;
    // Return 1 resalable, then 1 damaged
    await processCustomerReturn(adminActor, {
      saleId: 'sale_seed_1',
      refundMethod: 'cash',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      reason: 'Customer return',
      items: [{ saleItemId: targetItem.id, qty: 1, condition: 'resalable' }],
    });
    const afterResalable = (await db.products.get('prod_1'))!.currentStock;
    expect(afterResalable).toBe(beforeStock + 1);

    await processCustomerReturn(adminActor, {
      saleId: 'sale_seed_1',
      refundMethod: 'cash',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      reason: 'Damaged seal',
      items: [{ saleItemId: targetItem.id, qty: 1, condition: 'damaged' }],
    });
    const afterDamaged = (await db.products.get('prod_1'))!.currentStock;
    expect(afterDamaged).toBe(afterResalable); // Damaged must NOT restock
    expect((await db.sales.get('sale_seed_1'))?.status).toBe('partial_return');

    // Return remaining items on sale_seed_1 -> transitions to 'returned'
    const remainingItems = saleItems
      .filter((i) => i.productId !== 'prod_1')
      .map((i) => ({ saleItemId: i.id, qty: i.qty - i.returnedQty, condition: 'resalable' as const }));
    await processCustomerReturn(adminActor, {
      saleId: 'sale_seed_1',
      refundMethod: 'cash',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      reason: 'Full remainder return',
      items: remainingItems,
    });
    expect((await db.sales.get('sale_seed_1'))?.status).toBe('returned');
  });

  it('9. Backup verification detects checksum tampering and future incompatible schema versions', async () => {
    const envelope = await createFullBackupEnvelope(adminActor, 'Automated test snapshot');
    const validPreview = await validateBackupFileContent(JSON.stringify(envelope));
    expect(validPreview.valid).toBe(true);
    expect(validPreview.tableCounts.length).toBeGreaterThan(5);

    // Tamper payload without updating checksum
    const tampered = { ...envelope, tables: { ...envelope.tables, products: [] } };
    const tamperRes = await validateBackupFileContent(JSON.stringify(tampered));
    expect(tamperRes.valid).toBe(false);
    expect(tamperRes.error).toMatch(/checksum mismatch/i);

    // Future schema version rejection
    const future = { ...envelope, schemaVersion: 999 };
    const futureRes = await validateBackupFileContent(JSON.stringify(future));
    expect(futureRes.valid).toBe(false);
    expect(futureRes.error).toMatch(/Incompatible backup schema/i);
  });

  it('10. Service-layer RBAC blocks unauthorized roles even when invoked directly', async () => {
    await expect(
      saveProduct(cashierActor, {
        name: 'Unauthorized',
        nameAr: 'غير مصرح',
        categoryId: 'cat_food',
        unitId: 'unit_piece',
        costMinor: toMinor(10),
        retailPriceMinor: toMinor(15),
      })
    ).rejects.toThrow(AuthorizationError);

    await expect(
      commitSale(cashierActor, {
        idempotencyKey: 'cashier-override-attempt',
        warehouseId: 'wh_main',
        cashRegisterId: 'reg_main',
        shiftId: 'shift_seed_1',
        allowExpiredOverride: true,
        items: [{ productId: 'prod_14', qty: 1 }],
        payments: [{ method: 'cash', amountMinor: toMinor(300) }],
      })
    ).rejects.toThrow(AuthorizationError);
  });
});
