import Dexie from 'dexie';
import React from 'react';
import ReactDOMServer from 'react-dom/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { ModuleErrorBoundary } from '../components/common/ModuleErrorBoundary';
import { CURRENT_SCHEMA_VERSION, db, makeSyncMeta, SupermarketDB } from '../db/dexieDb';
import { seedDatabaseIfEmpty } from '../db/seed';
import { toMinor } from '../domain/money';
import { AuthorizationError } from '../domain/permissions';
import { authenticateUser, resetLoginRateLimitForTests, type AuthSession } from '../services/authService';
import { deleteAttachment, saveAttachment } from '../services/backupOperationsService';
import {
  closeCashShift,
  createCashRegister,
  openCashShift,
  recordExpense,
  transferBetweenRegisters,
  updateExpense,
} from '../services/cashExpenseService';
import { computeAccountingStatements } from '../services/analyticsService';

let adminActor: AuthSession;
let cashierActor: AuthSession;

describe('SUPERMARKET OS — Schema Integrity, Treasury & Module Operations Suite', () => {
  beforeEach(async () => {
    resetLoginRateLimitForTests();
    await db.open();
    await seedDatabaseIfEmpty(true);
    adminActor = await authenticateUser('admin', 'admin123');
    cashierActor = await authenticateUser('cashier', '1234');
  });

  it('1. Upgrades a legacy v3 IndexedDB database to v4 preserving data and indexing journalEntries.createdAt', async () => {
    const legacyDbName = `LegacyUpgradeTest_${Date.now()}`;
    const legacyDb = new Dexie(legacyDbName);
    legacyDb.version(3).stores({
      stores: 'id',
      journalEntries: 'id, &entryNumber, entryDate, referenceId',
    });
    await legacyDb.open();
    await legacyDb.table('stores').add({
      id: 'store_main',
      name: 'Legacy Store',
      nameAr: 'متجر قديم',
      nameFr: 'Magasin',
      brandColor: '#0f766e',
      currencyCode: 'DZD',
      currencySymbol: 'د.ج',
      decimalPlaces: 2,
      defaultLanguage: 'ar',
      dateFormat: 'DD/MM/YYYY',
      taxEnabled: false,
      defaultTaxRatePercent: 19,
      allowNegativeStock: false,
      enableDoubleEntry: true,
      autoLockMinutes: 15,
      syncVersion: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await legacyDb.table('journalEntries').add({
      id: 'je_legacy_1',
      storeId: 'store_main',
      branchId: 'branch_main',
      deviceId: 'dev_1',
      syncVersion: 1,
      entryNumber: 'JE-LEG-001',
      entryDate: '2026-01-01',
      referenceType: 'sale',
      referenceId: 'sale_1',
      description: 'Legacy entry',
      lines: [],
      totalDebitMinor: 1000,
      totalCreditMinor: 1000,
      createdBy: 'user_admin',
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-01T10:00:00.000Z',
    });
    legacyDb.close();

    const upgradedDb = new SupermarketDB(legacyDbName);
    try {
      await upgradedDb.open();
      expect(upgradedDb.verno).toBe(CURRENT_SCHEMA_VERSION);
      const entries = await upgradedDb.journalEntries.orderBy('createdAt').reverse().toArray();
      expect(entries).toHaveLength(1);
      expect(entries[0].entryNumber).toBe('JE-LEG-001');
      const store = await upgradedDb.stores.get('store_main');
      expect(store?.name).toBe('Legacy Store');
    } finally {
      upgradedDb.close();
      await Dexie.delete(legacyDbName);
    }
  });

  it('2. Executes every indexed UI module query across all 11 modules without Dexie SchemaError', async () => {
    const meta = makeSyncMeta('store_main', 'branch_main', new Date().toISOString());
    await db.journalEntries.add({
      ...meta,
      id: 'je_query_test',
      entryNumber: 'JE-QRY-001',
      entryDate: '2026-11-27',
      referenceType: 'adjustment',
      referenceId: 'adj_1',
      description: 'Query probe entry',
      lines: [],
      totalDebitMinor: 100,
      totalCreditMinor: 100,
      createdBy: 'user_admin',
    });

    const results = await Promise.all([
      db.journalEntries.orderBy('createdAt').reverse().limit(150).toArray(),
      db.cashShifts.orderBy('openedAt').reverse().toArray(),
      db.cashMovements.orderBy('createdAt').reverse().limit(100).toArray(),
      db.expenses.orderBy('expenseDate').reverse().toArray(),
      db.payments.orderBy('createdAt').reverse().toArray(),
      db.sales.orderBy('createdAt').reverse().filter((s) => s.status !== 'suspended').toArray(),
      db.returns.orderBy('createdAt').reverse().toArray(),
      db.returnItems.where('returnId').equals('ret_none').toArray(),
      db.purchaseOrders.orderBy('createdAt').reverse().toArray(),
      db.stockMovements.orderBy('createdAt').reverse().limit(120).toArray(),
      db.stocktakes.orderBy('createdAt').reverse().toArray(),
      db.attendance.orderBy('date').reverse().toArray(),
      db.salaryAdvances.orderBy('date').reverse().limit(40).toArray(),
      db.tasks.orderBy('dueDate').toArray(),
      db.maintenanceRecords.orderBy('maintenanceDate').reverse().limit(40).toArray(),
      db.attachments.orderBy('createdAt').reverse().toArray(),
      db.auditLogs.orderBy('createdAt').reverse().toArray(),
      db.backups.orderBy('createdAt').reverse().toArray(),
      db.categories.orderBy('displayOrder').toArray(),
      db.priceHistory.orderBy('createdAt').reverse().limit(50).toArray(),
    ]);

    expect(results[0].length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(results[1])).toBe(true);
    expect(results.length).toBe(20);
  });

  it('3. Supports full Treasury workflows: open/close shift with variance & notes, register transfers, and non-cash/recurring expenses', async () => {
    const reg2 = await createCashRegister(adminActor, {
      code: 'REG-AUX',
      name: 'Secondary Till',
      nameAr: 'صندوق إضافي',
      openingBalanceMinor: toMinor(5000),
    });

    // Open shift with custom float and notes
    const opened = await openCashShift(adminActor, {
      cashRegisterId: reg2.id,
      openingCashMinor: toMinor(6000),
      notes: 'Morning float',
    });
    expect(opened.status).toBe('open');
    expect(opened.openingCashMinor).toBe(toMinor(6000));
    expect(opened.notes).toBe('Morning float');

    // Transfer validation + valid transfer
    await expect(
      transferBetweenRegisters(adminActor, {
        fromRegisterId: reg2.id,
        toRegisterId: reg2.id,
        amountMinor: toMinor(100),
        notes: 'Invalid self-transfer',
      })
    ).rejects.toThrow(/differ/i);

    await transferBetweenRegisters(adminActor, {
      fromRegisterId: reg2.id,
      toRegisterId: 'reg_main',
      amountMinor: toMinor(1000),
      notes: 'Safe drop',
    });

    const reg2AfterTrf = (await db.cashRegisters.get(reg2.id))!;
    expect(reg2AfterTrf.currentBalanceMinor).toBe(toMinor(5000));

    // Close shift with variance & notes
    const closed = await closeCashShift(adminActor, {
      shiftId: opened.id,
      actualClosingMinor: toMinor(4950),
      notes: 'Short 50 DZD',
    });
    expect(closed.status).toBe('closed');
    expect(closed.varianceMinor).toBe(toMinor(-50));
    expect(closed.notes).toBe('Short 50 DZD');

    // Non-cash backdated recurring expense + recurrence update
    const regMainBefore = (await db.cashRegisters.get('reg_main'))!;
    const cardExp = await recordExpense(adminActor, {
      categoryId: 'exp_cat_utilities',
      amountMinor: toMinor(1200),
      expenseDate: '2026-11-15',
      paymentMethod: 'card',
      description: 'Internet fiber invoice',
      isRecurring: true,
      recurrenceInterval: 'monthly',
    });
    expect(cardExp.paymentMethod).toBe('card');
    expect(cardExp.expenseDate).toBe('2026-11-15');
    expect(cardExp.isRecurring).toBe(true);
    expect(cardExp.recurrenceInterval).toBe('monthly');
    // Card expense must not deduct physical cash register balance
    expect((await db.cashRegisters.get('reg_main'))!.currentBalanceMinor).toBe(regMainBefore.currentBalanceMinor);

    const updatedExp = await updateExpense(adminActor, cardExp.id, {
      categoryId: 'exp_cat_utilities',
      expenseDate: '2026-11-15',
      description: 'Internet fiber invoice (yearly)',
      isRecurring: true,
      recurrenceInterval: 'yearly',
    });
    expect(updatedExp.recurrenceInterval).toBe('yearly');

    const stmts = await computeAccountingStatements();
    expect(stmts.totalTrialDebitMinor).toBe(stmts.totalTrialCreditMinor);
  });

  it('4. Enforces RBAC and audit trail on attachment saving and deletion', async () => {
    const att = await saveAttachment(adminActor, {
      title: 'supplier-bill.txt',
      category: 'supplier_invoice',
      mimeType: 'text/plain',
      sizeBytes: 128,
      dataUrl: 'data:text/plain;base64,SGVsbG8=',
    });
    expect(await db.attachments.get(att.id)).toBeDefined();

    // Cashier lacks SETTINGS_MANAGE permission to delete documents
    await expect(deleteAttachment(cashierActor, att.id)).rejects.toThrow(AuthorizationError);
    expect(await db.attachments.get(att.id)).toBeDefined();

    // Admin can delete and audit log is recorded
    await deleteAttachment(adminActor, att.id);
    expect(await db.attachments.get(att.id)).toBeUndefined();
    const audit = await db.auditLogs.where('entityId').equals(att.id).first();
    expect(audit?.action).toBe('ATTACHMENT_DELETE');
  });

  it('5. ModuleErrorBoundary renders children safely and derives clean error state when a child throws', () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      React.createElement(ModuleErrorBoundary, {
        locale: 'ar',
        moduleKey: 'finance',
        onReturnDashboard: () => {},
        children: React.createElement('div', null, 'OK_MODULE'),
      })
    );
    expect(html).toContain('OK_MODULE');

    const derived = ModuleErrorBoundary.getDerivedStateFromError(new Error('SchemaError: index missing'));
    expect(derived.hasError).toBe(true);
    expect(derived.errorMessage).toBe('SchemaError: index missing');
  });
});
