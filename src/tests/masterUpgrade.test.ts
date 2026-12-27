import http from 'node:http';
import express from 'express';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { db, makeSyncMeta } from '../db/dexieDb';
import { seedDatabaseIfEmpty } from '../db/seed';
import { toMinor } from '../domain/money';
import { attachScannerRelay, type ScannerRelayHandle } from '../server/scannerRelay';
import {
  authenticateUser,
  resetLoginRateLimitForTests,
  type AuthSession,
} from '../services/authService';
import {
  archiveOrDeleteCustomer,
  restoreCustomer,
  saveCustomer,
} from '../services/crmDebtService';
import {
  clearAppErrorLogs,
  getAppErrorLogs,
  logAppError,
} from '../services/errorLogService';
import {
  archiveOrDeleteEmployee,
  recordAttendance,
  restoreEmployee,
  saveEmployee,
} from '../services/hrService';
import {
  archiveOrDeleteWarehouse,
  deleteBatchIfUnused,
  editBatch,
  manualStockAdjustment,
  restoreWarehouse,
  saveWarehouse,
} from '../services/inventoryService';
import {
  buildFullPrintHtmlDocument,
  clearPrintQueue,
  enqueuePrintJob,
  getPrintQueue,
  removePrintJob,
} from '../services/printService';
import {
  archiveOrDeleteProduct,
  bulkArchiveOrDeleteProducts,
  bulkRestoreProducts,
  deleteOrArchiveBrand,
  deleteOrArchiveCategory,
  findProductByScanCode,
  findProductCodeConflicts,
  regenerateProductQrCode,
  restoreBrand,
  restoreCategory,
  restoreProduct,
  saveBrand,
  saveCategory,
  saveProduct,
} from '../services/productService';
import {
  archiveOrDeleteSupplier,
  createPurchaseOrder,
  receivePurchaseGoods,
  restoreSupplier,
  saveSupplier,
  updatePurchaseOrderDraft,
} from '../services/purchasingService';

// Lightweight localStorage polyfill for Node test runtime
function ensureLocalStorage(): void {
  if (typeof globalThis.localStorage !== 'undefined') return;
  const store = new Map<string, string>();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

let adminActor: AuthSession;

describe('SUPERMARKET OS ULTIMATE — Critical Master Upgrade Suite', () => {
  beforeEach(async () => {
    ensureLocalStorage();
    localStorage.clear();
    resetLoginRateLimitForTests();
    await db.open();
    await seedDatabaseIfEmpty(true);
    adminActor = await authenticateUser('admin', 'admin123');
  });

  it('1. Preserves leading-zero barcodes, rejects duplicates naming conflicting product, regenerates QR & resolves JSON payloads, and supports archive/restore & bulk operations', async () => {
    const cat = await saveCategory(adminActor, {
      name: 'Master Upgrade Cat',
      nameAr: 'تصنيف التحديث',
    });
    const brand = await saveBrand(adminActor, { name: 'Master Brand' });

    const p1 = await saveProduct(adminActor, {
      sku: '004501',
      primaryBarcode: '0012345007892',
      extraBarcodes: ['0099887766'],
      name: 'Leading Zero Water',
      nameAr: 'مياه بصفر بادئ',
      categoryId: cat.id,
      brandId: brand.id,
      unitId: 'unit_pcs',
      costMinor: toMinor(40),
      retailPriceMinor: toMinor(60),
      currentStock: 10,
    });

    expect(p1.primaryBarcode).toBe('0012345007892');
    expect(p1.sku).toBe('004501');

    // Lookup via Arabic-Indic digits preserves leading zeros
    const foundByLeadingZero = await findProductByScanCode('٠٠١٢٣٤٥٠٠٧٨٩٢');
    expect(foundByLeadingZero?.id).toBe(p1.id);

    // Live conflict detection
    const conflicts = await findProductCodeConflicts({ primaryBarcode: '0012345007892' });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].productId).toBe(p1.id);
    expect(conflicts[0].productName).toContain('مياه بصفر بادئ');

    // Duplicate barcode rejection must name existing product
    await expect(
      saveProduct(adminActor, {
        sku: '004502',
        primaryBarcode: '0012345007892',
        name: 'Conflict Product',
        nameAr: 'منتج مكرر',
        categoryId: cat.id,
        unitId: 'unit_pcs',
        costMinor: toMinor(10),
        retailPriceMinor: toMinor(20),
      })
    ).rejects.toThrow(/مياه بصفر بادئ/);

    // Regenerate QR code with both custom value and structured JSON payload
    const regenerated = await regenerateProductQrCode(adminActor, p1.id);
    expect(regenerated.qrCode).toBeTruthy();
    expect(regenerated.qrCode?.startsWith('{"app":"SUPERMARKET_OS"')).toBe(true);
    const resolvedFromJson = await findProductByScanCode(regenerated.qrCode!);
    expect(resolvedFromJson?.id).toBe(p1.id);

    const customQr = await regenerateProductQrCode(adminActor, p1.id, 'QR-CUSTOM-007');
    expect(customQr.qrCode).toBe('QR-CUSTOM-007');
    expect((await findProductByScanCode('QR-CUSTOM-007'))?.id).toBe(p1.id);

    // Create an unreferenced second product for bulk archive/delete verification
    const p2 = await saveProduct(adminActor, {
      sku: '004509',
      primaryBarcode: '0099988877711',
      name: 'Zero History Item',
      nameAr: 'صنف بلا حركات',
      categoryId: cat.id,
      unitId: 'unit_pcs',
      costMinor: toMinor(25),
      retailPriceMinor: toMinor(35),
      currentStock: 0,
    });

    // p1 has opening stock movement -> archives; p2 has 0 movement -> deletes
    const res1 = await archiveOrDeleteProduct(adminActor, p1.id);
    expect(res1).toBe('archived');
    expect((await db.products.get(p1.id))?.status).toBe('archived');

    // Archived product must not resolve in active scan lookup
    expect(await findProductByScanCode('0012345007892')).toBeUndefined();

    // Restore product & verify scan lookup works again
    const restoredP1 = await restoreProduct(adminActor, p1.id);
    expect(restoredP1.status).toBe('active');
    expect((await findProductByScanCode('0012345007892'))?.id).toBe(p1.id);

    // Bulk archive/delete + bulk restore
    const bulkOutcome = await bulkArchiveOrDeleteProducts(adminActor, [p1.id, p2.id]);
    expect(bulkOutcome).toEqual({ archived: 1, deleted: 1 });
    expect(await db.products.get(p2.id)).toBeUndefined();

    const restoredCount = await bulkRestoreProducts(adminActor, [p1.id]);
    expect(restoredCount).toBe(1);
    expect((await db.products.get(p1.id))?.status).toBe('active');

    // Category & Brand archive + restore
    const catOutcome = await deleteOrArchiveCategory(adminActor, cat.id);
    expect(catOutcome).toBe('archived');
    expect((await db.categories.get(cat.id))?.isActive).toBe(false);
    expect((await restoreCategory(adminActor, cat.id)).isActive).toBe(true);

    const brandOutcome = await deleteOrArchiveBrand(adminActor, brand.id);
    expect(brandOutcome).toBe('archived');
    expect((await db.brands.get(brand.id))?.isActive).toBe(false);
    expect((await restoreBrand(adminActor, brand.id)).isActive).toBe(true);
  });

  it('2. Supports editBatch syncing stockBalances & stockMovements, deleteBatchIfUnused guards, and entity restore + PO draft editing', async () => {
    const prod = await saveProduct(adminActor, {
      sku: 'BATCH-EDIT-1',
      primaryBarcode: '6130000099112',
      name: 'Batch Edit Yogurt',
      nameAr: 'زبادي دفعات',
      categoryId: 'cat_dairy',
      unitId: 'unit_pcs',
      costMinor: toMinor(50),
      retailPriceMinor: toMinor(80),
      currentStock: 0,
    });

    await manualStockAdjustment(adminActor, {
      productId: prod.id,
      warehouseId: 'wh_main',
      deltaQty: 12,
      movementType: 'adjustment_in',
      reason: 'Initial batch test',
      batchNumber: 'B-OLD-01',
      expirationDate: '2027-05-01',
    });

    const batch = (await db.batches.where('productId').equals(prod.id).toArray())[0];
    expect(batch).toBeTruthy();

    // Reject delete when qtyRemaining > 0
    await expect(deleteBatchIfUnused(adminActor, batch.id)).rejects.toThrow(/remaining stock/i);

    // Edit batch number, expiry, and quantity (+8 units -> total 20)
    const edited = await editBatch(adminActor, batch.id, {
      batchNumber: 'B-NEW-02',
      expirationDate: '2027-09-15',
      storageLocation: 'Shelf C4',
      qtyRemaining: 20,
      reason: 'Physical batch correction',
    });
    expect(edited.batchNumber).toBe('B-NEW-02');
    expect(edited.expirationDate).toBe('2027-09-15');
    expect(edited.storageLocation).toBe('Shelf C4');
    expect(edited.qtyRemaining).toBe(20);

    const updatedProd = await db.products.get(prod.id);
    expect(updatedProd?.currentStock).toBe(20);
    const bal = await db.stockBalances.get(`sb_${prod.id}_wh_main`);
    expect(bal?.quantity).toBe(20);

    // Unused 0-qty standalone batch can be deleted, while batch with movements is blocked
    await editBatch(adminActor, batch.id, { qtyRemaining: 0, reason: 'Zero out' });
    await expect(deleteBatchIfUnused(adminActor, batch.id)).rejects.toThrow(/historical stock movements/i);

    const unusedBatchId = 'batch_unused_zero_1';
    const now = new Date().toISOString();
    await db.batches.add({
      ...makeSyncMeta('store_main', 'branch_main', now),
      id: unusedBatchId,
      productId: prod.id,
      warehouseId: 'wh_main',
      batchNumber: 'B-EMPTY-0',
      qtyReceived: 0,
      qtyRemaining: 0,
      unitCostMinor: toMinor(50),
      status: 'depleted',
    });
    await deleteBatchIfUnused(adminActor, unusedBatchId);
    expect(await db.batches.get(unusedBatchId)).toBeUndefined();

    // Warehouse archive + restore (after ensuring zero stock in secondary warehouse)
    const wh = await saveWarehouse(adminActor, { code: 'WH-TEMP', name: 'Secondary Cold' });
    await manualStockAdjustment(adminActor, {
      productId: prod.id,
      warehouseId: wh.id,
      deltaQty: 5,
      movementType: 'adjustment_in',
      reason: 'Add temp stock',
    });
    await manualStockAdjustment(adminActor, {
      productId: prod.id,
      warehouseId: wh.id,
      deltaQty: -5,
      movementType: 'adjustment_out',
      reason: 'Clear temp stock',
    });
    expect(await archiveOrDeleteWarehouse(adminActor, wh.id)).toBe('archived');
    expect((await db.warehouses.get(wh.id))?.isActive).toBe(false);
    expect((await restoreWarehouse(adminActor, wh.id)).isActive).toBe(true);

    // Customer archive + restore
    const cust = await saveCustomer(adminActor, {
      name: 'Customer Archive Test',
      phone: '0550112233',
      groupId: 'cg_regular',
    });
    await db.payments.add({
      ...makeSyncMeta('store_main', 'branch_main', now),
      id: 'pay_ref_cust_1',
      paymentNumber: 'CPAY-REF-1',
      direction: 'in',
      partyType: 'customer',
      partyId: cust.id,
      partyNameSnapshot: cust.name,
      amountMinor: 0,
      method: 'cash',
      referenceType: 'debt_settlement',
      recordedBy: adminActor.user.id,
    });
    expect(await archiveOrDeleteCustomer(adminActor, cust.id)).toBe('archived');
    expect((await db.customers.get(cust.id))?.isActive).toBe(false);
    expect((await restoreCustomer(adminActor, cust.id)).isActive).toBe(true);

    // Supplier archive + restore & Purchase Order draft edit + post-receive rejection
    const sup = await saveSupplier(adminActor, {
      name: 'Supplier Contact',
      company: 'Atlas Wholesale',
      phone: '0551223344',
    });
    const po = await createPurchaseOrder(adminActor, {
      supplierId: sup.id,
      warehouseId: 'wh_main',
      notes: 'Initial draft',
      items: [{ productId: prod.id, qtyOrdered: 10, unitCostMinor: toMinor(50) }],
    });
    expect(po.totalMinor).toBe(toMinor(500));

    // Edit unreceived ordered PO
    const updatedPo = await updatePurchaseOrderDraft(adminActor, po.id, {
      supplierId: sup.id,
      warehouseId: 'wh_main',
      shippingCostMinor: toMinor(25),
      notes: 'Updated draft notes',
      items: [{ productId: prod.id, qtyOrdered: 15, unitCostMinor: toMinor(52) }],
    });
    expect(updatedPo.totalMinor).toBe(toMinor(15 * 52 + 25));
    expect(updatedPo.notes).toBe('Updated draft notes');

    // Receive PO partially -> further PO editing must reject
    const poItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();
    await receivePurchaseGoods(adminActor, {
      purchaseOrderId: po.id,
      deliveries: [{ purchaseItemId: poItems[0].id, qtyToReceive: 15 }],
      paidMinor: updatedPo.totalMinor,
    });
    await expect(
      updatePurchaseOrderDraft(adminActor, po.id, {
        supplierId: sup.id,
        warehouseId: 'wh_main',
        items: [{ productId: prod.id, qtyOrdered: 20, unitCostMinor: toMinor(52) }],
      })
    ).rejects.toThrow(/ordered purchase orders|received/i);

    expect(await archiveOrDeleteSupplier(adminActor, sup.id)).toBe('archived');
    expect((await db.suppliers.get(sup.id))?.isActive).toBe(false);
    expect((await restoreSupplier(adminActor, sup.id)).isActive).toBe(true);

    // Employee terminate + restore
    const emp = await saveEmployee(adminActor, {
      fullName: 'Karim Cashier',
      phone: '0559887766',
      position: 'Cashier',
      startDate: '2026-01-01',
      salaryMinor: toMinor(45000),
    });
    await recordAttendance(adminActor, { employeeId: emp.id, action: 'check_in' });
    expect(await archiveOrDeleteEmployee(adminActor, emp.id)).toBe('archived');
    expect((await db.employees.get(emp.id))?.status).toBe('terminated');
    expect((await restoreEmployee(adminActor, emp.id)).status).toBe('active');
  });

  describe('3. Wireless Phone Scanner Express + WebSocket Relay (/ws/scanner)', () => {
    let server: http.Server;
    let relay: ScannerRelayHandle;
    let baseUrl: string;
    let wsBaseUrl: string;

    beforeEach(async () => {
      const app = express();
      app.use(express.json());
      server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as { port: number };
      relay = attachScannerRelay(app, server, addr.port);
      baseUrl = `http://127.0.0.1:${addr.port}`;
      wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
    });

    afterAll(async () => {
      // cleanup handled per-test or fallback
    });

    it('Handles session lifecycle, PIN security, WebSocket phone->host scan forwarding preserving leading zeros, HTTP push/poll fallback, and revocation', async () => {
      try {
        const netRes = await fetch(`${baseUrl}/api/scanner/network`);
        expect(netRes.status).toBe(200);
        const netJson = (await netRes.json()) as { ok: boolean; port: number; lanUrls: string[] };
        expect(netJson.ok).toBe(true);
        expect(Array.isArray(netJson.lanUrls)).toBe(true);

        // Create session
        const sessRes = await fetch(`${baseUrl}/api/scanner/session`, { method: 'POST' });
        expect(sessRes.status).toBe(200);
        const sess = (await sessRes.json()) as { ok: boolean; sessionId: string; token: string; pin: string };
        expect(sess.ok).toBe(true);
        expect(sess.pin).toMatch(/^\d{6}$/);

        // Wrong token rejected
        const badPoll = await fetch(`${baseUrl}/api/scanner/poll/${sess.sessionId}?token=wrong`);
        expect(badPoll.status).toBe(401);

        // PIN pairing checks
        const badFormatPin = await fetch(`${baseUrl}/api/scanner/pair-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: '12' }),
        });
        expect(badFormatPin.status).toBe(400);

        const wrongPin = await fetch(`${baseUrl}/api/scanner/pair-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: '000000' }),
        });
        expect(wrongPin.status).toBe(401);

        const rightPin = await fetch(`${baseUrl}/api/scanner/pair-pin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin: sess.pin }),
        });
        expect(rightPin.status).toBe(200);
        const paired = (await rightPin.json()) as { sessionId: string; token: string };
        expect(paired.sessionId).toBe(sess.sessionId);
        expect(paired.token).toBe(sess.token);

        // Connect host and phone WebSockets
        const hostWs = new WebSocket(`${wsBaseUrl}/ws/scanner?role=host&sid=${sess.sessionId}&tok=${sess.token}`);
        const phoneWs = new WebSocket(`${wsBaseUrl}/ws/scanner?role=phone&sid=${sess.sessionId}&tok=${sess.token}`);

        const hostMessages: Array<Record<string, unknown>> = [];
        const phoneMessages: Array<Record<string, unknown>> = [];

        await Promise.all([
          new Promise<void>((resolve, reject) => {
            hostWs.on('open', () => resolve());
            hostWs.on('error', reject);
          }),
          new Promise<void>((resolve, reject) => {
            phoneWs.on('open', () => resolve());
            phoneWs.on('error', reject);
          }),
        ]);

        hostWs.on('message', (d) => hostMessages.push(JSON.parse(d.toString('utf8'))));
        phoneWs.on('message', (d) => phoneMessages.push(JSON.parse(d.toString('utf8'))));

        // Phone sends barcode with leading zeros
        phoneWs.send(
          JSON.stringify({
            type: 'scan',
            code: '0012345007892',
            format: 'EAN_13',
            clientMsgId: 'msg-1',
          })
        );

        await new Promise((r) => setTimeout(r, 80));
        const scanOnHost = hostMessages.find((m) => m.type === 'scan');
        expect(scanOnHost?.code).toBe('0012345007892');
        expect(phoneMessages.find((m) => m.type === 'ack')?.clientMsgId).toBe('msg-1');

        // HTTP push & poll fallback
        const pushRes = await fetch(`${baseUrl}/api/scanner/push`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: sess.sessionId,
            token: sess.token,
            code: '00888999',
            format: 'QR_CODE',
          }),
        });
        expect(pushRes.status).toBe(200);

        const pollRes = await fetch(
          `${baseUrl}/api/scanner/poll/${sess.sessionId}?token=${sess.token}&afterSeq=1`
        );
        const pollJson = (await pollRes.json()) as { ok: boolean; scans: Array<{ code: string }> };
        expect(pollJson.ok).toBe(true);
        expect(pollJson.scans.some((s) => s.code === '00888999')).toBe(true);

        // Revoke session
        const delRes = await fetch(`${baseUrl}/api/scanner/session/${sess.sessionId}?token=${sess.token}`, {
          method: 'DELETE',
        });
        expect(delRes.status).toBe(200);
        const postRevoke = await fetch(`${baseUrl}/api/scanner/poll/${sess.sessionId}?token=${sess.token}`);
        expect(postRevoke.status).toBe(401);

        hostWs.close();
        phoneWs.close();
      } finally {
        await relay.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  it('4. Builds RTL-safe print documents with margins/copies/sanitization, manages Print Later queue, and persists owner runtime error logs', () => {
    const html = buildFullPrintHtmlDocument({
      title: 'إيصال تجربة ١٢٣',
      kind: 'receipt',
      paperSize: '80mm',
      marginsMm: 6,
      copies: 2,
      dir: 'rtl',
      lang: 'ar',
      htmlBody: '<div><span>المجموع 120.00</span><script>alert(1)</script></div>',
    });

    expect(html).toContain('dir="rtl"');
    expect(html).toContain('@page { size: 80mm auto; margin: 6mm; }');
    expect(html).toContain('page-break');
    expect(html).toContain('123');
    expect(html).not.toContain('<script>');
    expect(html).not.toMatch(/[\u0660-\u0669]/);

    // Print queue persistence
    clearPrintQueue();
    const job1 = enqueuePrintJob(
      {
        title: 'Receipt #1',
        kind: 'receipt',
        paperSize: '80mm',
        marginsMm: 4,
        copies: 1,
        dir: 'rtl',
        lang: 'ar',
        htmlBody: '<div>Test</div>',
      },
      'Printer offline'
    );
    expect(getPrintQueue()).toHaveLength(1);
    expect(getPrintQueue()[0].lastError).toBe('Printer offline');
    removePrintJob(job1.id);
    expect(getPrintQueue()).toHaveLength(0);

    // Error logging service
    clearAppErrorLogs();
    expect(getAppErrorLogs()).toHaveLength(0);
    logAppError('test.module', new Error('Sample failure'), 'user_admin');
    const logs = getAppErrorLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0].source).toBe('test.module');
    expect(logs[0].message).toBe('Sample failure');
    clearAppErrorLogs();
    expect(getAppErrorLogs()).toHaveLength(0);
  });
});
