import Decimal from 'decimal.js';
import { randomId } from '../db/crypto';
import { db, makeSyncMeta, nextDocNumber } from '../db/dexieDb';
import { toLatinDigits } from '../domain/format';
import { mulQtyMoney } from '../domain/money';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type { JournalEntry, PurchaseItem, PurchaseOrder, Supplier } from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';
import { receiveStockBatch } from './inventoryService';

export interface CreatePurchaseInput {
  supplierId: string;
  warehouseId: string;
  discountMinor?: number;
  shippingCostMinor?: number;
  extraCostMinor?: number;
  dueDate?: string;
  expectedDate?: string;
  notes?: string;
  items: Array<{
    productId: string;
    qtyOrdered: number;
    unitCostMinor: number;
    discountMinor?: number;
    batchNumber?: string;
    manufacturingDate?: string;
    expirationDate?: string;
  }>;
  receiveImmediately?: boolean;
  paidMinor?: number;
  cashRegisterId?: string;
}

export async function saveSupplier(
  actor: AuthSession,
  input: Partial<Supplier> & { name: string; company: string; phone: string }
): Promise<Supplier> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SUPPLIERS_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.suppliers.get(input.id) : undefined;
  const count = await db.suppliers.count();
  const rec: Supplier = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('sup'),
    code: existing?.code || input.code || `SUP-${String(count + 1).padStart(3, '0')}`,
    name: input.name.trim(),
    company: input.company.trim(),
    phone: toLatinDigits(input.phone).trim(),
    address: input.address ?? existing?.address ?? '',
    email: input.email ?? existing?.email ?? '',
    paymentTermsDays: input.paymentTermsDays ?? existing?.paymentTermsDays ?? 30,
    creditLimitMinor: input.creditLimitMinor ?? existing?.creditLimitMinor ?? 0,
    openingBalanceMinor: existing ? existing.openingBalanceMinor : (input.openingBalanceMinor ?? 0),
    currentBalanceMinor: existing ? existing.currentBalanceMinor : (input.openingBalanceMinor ?? 0),
    isActive: input.isActive ?? existing?.isActive ?? true,
    updatedAt: now,
  };
  await db.suppliers.put(rec);
  await recordAudit({
    user: actor.user,
    action: existing ? 'SUPPLIER_UPDATE' : 'SUPPLIER_CREATE',
    entity: 'Supplier',
    entityId: rec.id,
    newValue: { name: rec.name, company: rec.company },
  });
  return rec;
}

export async function archiveOrDeleteSupplier(
  actor: AuthSession,
  supplierId: string
): Promise<'archived' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SUPPLIERS_MANAGE);
  const supplier = await db.suppliers.get(supplierId);
  if (!supplier) throw new Error('Supplier not found');

  if (supplier.currentBalanceMinor !== 0) {
    throw new Error('Cannot archive or delete supplier with a non-zero payable balance');
  }

  const poRefs = await db.purchaseOrders.where('supplierId').equals(supplierId).count();
  const payRefs = await db.payments.where('partyId').equals(supplierId).count();

  if (poRefs > 0 || payRefs > 0) {
    await db.suppliers.update(supplierId, {
      isActive: false,
      updatedAt: new Date().toISOString(),
    });
    await recordAudit({
      user: actor.user,
      action: 'SUPPLIER_ARCHIVE',
      entity: 'Supplier',
      entityId: supplierId,
      reason: 'Supplier referenced by purchase orders or payments; archived safely.',
    });
    return 'archived';
  }

  await db.suppliers.delete(supplierId);
  await recordAudit({
    user: actor.user,
    action: 'SUPPLIER_DELETE',
    entity: 'Supplier',
    entityId: supplierId,
    previousValue: { code: supplier.code, name: supplier.name },
  });
  return 'deleted';
}

export async function restoreSupplier(actor: AuthSession, supplierId: string): Promise<Supplier> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SUPPLIERS_MANAGE);
  const supplier = await db.suppliers.get(supplierId);
  if (!supplier) throw new Error('Supplier not found');
  const now = new Date().toISOString();
  await db.suppliers.update(supplierId, {
    isActive: true,
    syncVersion: (supplier.syncVersion || 1) + 1,
    updatedAt: now,
  });
  await recordAudit({
    user: actor.user,
    action: 'SUPPLIER_RESTORE',
    entity: 'Supplier',
    entityId: supplierId,
    newValue: { isActive: true },
  });
  return (await db.suppliers.get(supplierId))!;
}

export async function createPurchaseOrder(actor: AuthSession, input: CreatePurchaseInput): Promise<PurchaseOrder> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PURCHASES_MANAGE);
  if (input.items.length === 0) throw new Error('Purchase order requires at least one product');

  const po = await db.transaction(
    'rw',
    [db.suppliers, db.products, db.purchaseOrders, db.purchaseItems, db.auditLogs],
    async () => {
      const now = new Date().toISOString();
      const supplier = await db.suppliers.get(input.supplierId);
      if (!supplier) throw new Error('Supplier not found');

      const poId = randomId('po');
      const poNumber = await nextDocNumber(db.purchaseOrders, 'poNumber', `PO-${now.slice(0, 7).replace('-', '')}-`, 4);

      if ((input.discountMinor ?? 0) < 0 || (input.shippingCostMinor ?? 0) < 0 || (input.extraCostMinor ?? 0) < 0) {
        throw new Error('Discounts, shipping, and extra costs cannot be negative');
      }

      let subtotalMinor = 0;
      const lineCalculations: Array<{
        raw: CreatePurchaseInput['items'][0];
        productName: string;
        lineNetMinor: number;
      }> = [];

      for (const item of input.items) {
        if (item.qtyOrdered <= 0) throw new Error('Ordered quantity must be positive');
        if (!Number.isFinite(item.unitCostMinor) || item.unitCostMinor < 0) {
          throw new Error('Unit cost cannot be negative');
        }
        if ((item.discountMinor ?? 0) < 0) {
          throw new Error('Item discount cannot be negative');
        }
        const product = await db.products.get(item.productId);
        if (!product) throw new Error('Product not found');
        const gross = mulQtyMoney(item.qtyOrdered, item.unitCostMinor);
        const lineNet = Math.max(0, gross - (item.discountMinor || 0));
        subtotalMinor += lineNet;
        lineCalculations.push({
          raw: item,
          productName: product.nameAr || product.name,
          lineNetMinor: lineNet,
        });
      }

      const discountMinor = Math.min(subtotalMinor, input.discountMinor || 0);
      const shippingCostMinor = input.shippingCostMinor || 0;
      const extraCostMinor = input.extraCostMinor || 0;
      const totalExtra = shippingCostMinor + extraCostMinor;
      const netMerchandise = subtotalMinor - discountMinor;
      const totalMinor = netMerchandise + totalExtra;

      const builtItems: PurchaseItem[] = lineCalculations.map((lc) => {
        // Landed cost allocation proportional to line value
        const share = subtotalMinor > 0 ? new Decimal(lc.lineNetMinor).div(subtotalMinor) : new Decimal(0);
        const allocatedExtra = share.mul(totalExtra - discountMinor).round().toNumber();
        const landedTotal = Math.max(0, lc.lineNetMinor + allocatedExtra);
        const landedUnitCostMinor = new Decimal(landedTotal).div(lc.raw.qtyOrdered).round().toNumber();

        return {
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('poi'),
          purchaseOrderId: poId,
          productId: lc.raw.productId,
          productNameSnapshot: lc.productName,
          qtyOrdered: lc.raw.qtyOrdered,
          qtyReceived: 0,
          unitCostMinor: lc.raw.unitCostMinor,
          discountMinor: lc.raw.discountMinor || 0,
          landedUnitCostMinor,
          totalMinor: lc.lineNetMinor,
          batchNumber: lc.raw.batchNumber,
          manufacturingDate: lc.raw.manufacturingDate,
          expirationDate: lc.raw.expirationDate,
        };
      });

      const order: PurchaseOrder = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: poId,
        poNumber,
        supplierId: supplier.id,
        warehouseId: input.warehouseId,
        status: 'ordered',
        subtotalMinor,
        discountMinor,
        shippingCostMinor,
        extraCostMinor,
        taxMinor: 0,
        totalMinor,
        paidMinor: 0,
        balanceDueMinor: totalMinor,
        dueDate: input.dueDate,
        expectedDate: input.expectedDate,
        notes: input.notes,
        createdBy: actor.user.id,
      };

      await db.purchaseOrders.add(order);
      await db.purchaseItems.bulkAdd(builtItems);

      await recordAudit({
        user: actor.user,
        action: 'PURCHASE_CREATE',
        entity: 'PurchaseOrder',
        entityId: poId,
        newValue: { poNumber, totalMinor },
      });

      return order;
    }
  );

  if (input.receiveImmediately) {
    const items = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();
    return await receivePurchaseGoods(actor, {
      purchaseOrderId: po.id,
      deliveries: items.map((i) => ({
        purchaseItemId: i.id,
        qtyToReceive: i.qtyOrdered,
        batchNumber: i.batchNumber,
        manufacturingDate: i.manufacturingDate,
        expirationDate: i.expirationDate,
      })),
      paidMinor: input.paidMinor,
      cashRegisterId: input.cashRegisterId,
    });
  }

  return po;
}

export async function receivePurchaseGoods(
  actor: AuthSession,
  input: {
    purchaseOrderId: string;
    deliveries: Array<{
      purchaseItemId: string;
      qtyToReceive: number;
      batchNumber?: string;
      manufacturingDate?: string;
      expirationDate?: string;
    }>;
    paidMinor?: number;
    cashRegisterId?: string;
  }
): Promise<PurchaseOrder> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PURCHASES_MANAGE);

  if ((input.paidMinor ?? 0) < 0) {
    throw new Error('Payment amount cannot be negative');
  }

  return await db.transaction(
    'rw',
    [
      db.stores,
      db.purchaseOrders,
      db.purchaseItems,
      db.products,
      db.stockBalances,
      db.batches,
      db.stockMovements,
      db.suppliers,
      db.payments,
      db.paymentAllocations,
      db.cashRegisters,
      db.cashShifts,
      db.cashMovements,
      db.journalEntries,
      db.auditLogs,
    ],
    async () => {
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const store = await db.stores.get('store_main');
      const po = await db.purchaseOrders.get(input.purchaseOrderId);
      if (!po) throw new Error('Purchase order not found');
      if (po.status === 'cancelled' || po.status === 'received') {
        throw new Error(`Cannot receive goods on order in status: ${po.status}`);
      }

      const poItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();
      const supplier = await db.suppliers.get(po.supplierId);
      if (!supplier) throw new Error('Supplier not found');

      let receivedAny = false;
      const firstReceipt = po.status === 'ordered' || po.status === 'draft';

      for (const deliv of input.deliveries) {
        if (deliv.qtyToReceive <= 0) continue;
        const item = poItems.find((x) => x.id === deliv.purchaseItemId);
        if (!item) continue;
        const remaining = Number((item.qtyOrdered - item.qtyReceived).toFixed(4));
        if (deliv.qtyToReceive > remaining) {
          throw new Error(`Cannot receive more than ordered quantity for ${item.productNameSnapshot}`);
        }
        const product = await db.products.get(item.productId);
        if (!product) continue;

        await receiveStockBatch({
          product,
          warehouseId: po.warehouseId,
          qty: deliv.qtyToReceive,
          unitCostMinor: item.landedUnitCostMinor || item.unitCostMinor,
          batchNumber: deliv.batchNumber || item.batchNumber || `PO-${po.poNumber.slice(-4)}`,
          supplierId: po.supplierId,
          purchaseOrderId: po.id,
          manufacturingDate: deliv.manufacturingDate || item.manufacturingDate,
          expirationDate: deliv.expirationDate || item.expirationDate,
          movementType: 'purchase_in',
          referenceType: 'purchase',
          referenceId: po.id,
          userId: actor.user.id,
          reason: `استلام طلب شراء ${po.poNumber}`,
        });

        await db.purchaseItems.update(item.id, {
          qtyReceived: Number((item.qtyReceived + deliv.qtyToReceive).toFixed(4)),
          batchNumber: deliv.batchNumber || item.batchNumber,
          expirationDate: deliv.expirationDate || item.expirationDate,
          updatedAt: now,
        });
        receivedAny = true;
      }

      if (!receivedAny) throw new Error('No positive receiving quantities specified');

      const updatedItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();
      const allReceived = updatedItems.every((i) => i.qtyReceived >= i.qtyOrdered);
      const newStatus = allReceived ? 'received' : 'partial';

      // Credit supplier account on first receipt
      let supplierBalance = supplier.currentBalanceMinor;
      if (firstReceipt) {
        supplierBalance += po.totalMinor;
      }

      const paidNow = Math.min(po.balanceDueMinor, Math.max(0, input.paidMinor || 0));
      let newPaid = po.paidMinor;
      let newDue = po.balanceDueMinor;

      if (paidNow > 0) {
        newPaid += paidNow;
        newDue -= paidNow;
        supplierBalance -= paidNow;

        const payId = randomId('pay');
        const spayNum = await nextDocNumber(db.payments, 'paymentNumber', `SPAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);
        let resolvedShiftId: string | undefined;

        if (input.cashRegisterId) {
          const reg = await db.cashRegisters.get(input.cashRegisterId);
          if (!reg) throw new Error('Cash register not found');
          const nextBal = reg.currentBalanceMinor - paidNow;
          if (nextBal < 0) {
            throw new Error('Insufficient cash register balance for supplier payment');
          }
          const openShift = await db.cashShifts
            .where('cashRegisterId')
            .equals(reg.id)
            .filter((s) => s.status === 'open')
            .first();
          resolvedShiftId = openShift?.id;

          await db.cashRegisters.update(reg.id, { currentBalanceMinor: nextBal, updatedAt: now });
          await db.cashMovements.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('cm'),
            cashRegisterId: reg.id,
            shiftId: resolvedShiftId,
            movementType: 'supplier_payment_out',
            amountMinor: paidNow,
            balanceAfterMinor: nextBal,
            referenceType: 'purchase',
            referenceId: po.id,
            notes: `دفع لمورد ${supplier.name} - ${po.poNumber}`,
            userId: actor.user.id,
          });
          if (openShift) {
            await db.cashShifts.update(openShift.id, {
              expectedClosingMinor: openShift.expectedClosingMinor - paidNow,
              updatedAt: now,
            });
          }
        }

        await db.payments.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: payId,
          paymentNumber: spayNum,
          direction: 'out',
          partyType: 'supplier',
          partyId: supplier.id,
          partyNameSnapshot: supplier.name,
          amountMinor: paidNow,
          method: input.cashRegisterId ? 'cash' : 'transfer',
          cashRegisterId: input.cashRegisterId,
          shiftId: resolvedShiftId,
          referenceType: 'purchase',
          referenceId: po.id,
          notes: `دفعة لمورد عن فاتورة ${po.poNumber}`,
          recordedBy: actor.user.id,
        });

        await db.paymentAllocations.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('pa'),
          paymentId: payId,
          targetType: 'purchase',
          targetId: po.id,
          targetNumber: po.poNumber,
          allocatedMinor: paidNow,
        });
      }

      if (store?.enableDoubleEntry && (firstReceipt || paidNow > 0)) {
        const lines: JournalEntry['lines'] = [];
        if (firstReceipt) {
          lines.push({ accountCode: '1400', accountName: 'المخزون السلعي (مشتريات)', debitMinor: po.totalMinor, creditMinor: 0 });
          if (paidNow > 0) {
            lines.push({ accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: paidNow });
          }
          const creditRemaining = po.totalMinor - paidNow;
          if (creditRemaining > 0) {
            lines.push({ accountCode: '2000', accountName: 'ذمم الموردين الدائنة', debitMinor: 0, creditMinor: creditRemaining });
          }
        } else if (paidNow > 0) {
          lines.push({ accountCode: '2000', accountName: 'ذمم الموردين الدائنة', debitMinor: paidNow, creditMinor: 0 });
          lines.push({ accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: paidNow });
        }
        const sumD = lines.reduce((a, l) => a + l.debitMinor, 0);
        const sumC = lines.reduce((a, l) => a + l.creditMinor, 0);
        if (sumD === sumC && sumD > 0) {
          const jeNum = await nextDocNumber(db.journalEntries, 'entryNumber', `JE-${po.poNumber}-`, 2);
          await db.journalEntries.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('je'),
            entryNumber: jeNum,
            entryDate: today,
            referenceType: 'purchase',
            referenceId: po.id,
            description: `قيد شراء واستلام ${po.poNumber}`,
            lines,
            totalDebitMinor: sumD,
            totalCreditMinor: sumC,
            createdBy: actor.user.id,
          });
        }
      }

      await db.suppliers.update(supplier.id, {
        currentBalanceMinor: supplierBalance,
        updatedAt: now,
      });

      await db.purchaseOrders.update(po.id, {
        status: newStatus,
        paidMinor: newPaid,
        balanceDueMinor: newDue,
        updatedAt: now,
      });

      await recordAudit({
        user: actor.user,
        action: 'PURCHASE_RECEIVE',
        entity: 'PurchaseOrder',
        entityId: po.id,
        newValue: { status: newStatus, paidNow },
      });

      return (await db.purchaseOrders.get(po.id))!;
    }
  );
}

export async function cancelPurchaseOrder(
  actor: AuthSession,
  purchaseOrderId: string,
  reason: string
): Promise<PurchaseOrder> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PURCHASES_MANAGE);
  const po = await db.purchaseOrders.get(purchaseOrderId);
  if (!po) throw new Error('Purchase order not found');
  if (po.status !== 'draft' && po.status !== 'ordered') {
    throw new Error(`Only draft or ordered purchase orders can be cancelled (current: ${po.status})`);
  }
  const now = new Date().toISOString();
  await db.purchaseOrders.update(po.id, {
    status: 'cancelled',
    notes: `${po.notes ? po.notes + ' | ' : ''}CANCELLED: ${reason || 'Cancelled by user'}`,
    syncVersion: (po.syncVersion || 1) + 1,
    updatedAt: now,
  });
  await recordAudit({
    user: actor.user,
    action: 'PURCHASE_CANCEL',
    entity: 'PurchaseOrder',
    entityId: po.id,
    previousValue: { status: po.status },
    newValue: { status: 'cancelled' },
    reason,
    reference: po.poNumber,
  });
  return (await db.purchaseOrders.get(po.id))!;
}

export async function updatePurchaseOrderDraft(
  actor: AuthSession,
  purchaseOrderId: string,
  input: Omit<CreatePurchaseInput, 'receiveImmediately' | 'paidMinor' | 'cashRegisterId'>
): Promise<PurchaseOrder> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PURCHASES_MANAGE);
  if (input.items.length === 0) throw new Error('Purchase order requires at least one product');

  return await db.transaction(
    'rw',
    [db.suppliers, db.products, db.purchaseOrders, db.purchaseItems, db.auditLogs],
    async () => {
      const po = await db.purchaseOrders.get(purchaseOrderId);
      if (!po) throw new Error('Purchase order not found');
      if (po.status !== 'draft' && po.status !== 'ordered') {
        throw new Error('Only unreceived draft or ordered purchase orders can be edited');
      }
      const existingItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();
      if (existingItems.some((i) => i.qtyReceived > 0)) {
        throw new Error('Cannot modify items on a purchase order that already has received deliveries');
      }
      const supplier = await db.suppliers.get(input.supplierId);
      if (!supplier) throw new Error('Supplier not found');
      if ((input.discountMinor ?? 0) < 0 || (input.shippingCostMinor ?? 0) < 0 || (input.extraCostMinor ?? 0) < 0) {
        throw new Error('Discounts, shipping, and extra costs cannot be negative');
      }

      const now = new Date().toISOString();
      let subtotalMinor = 0;
      const lineCalculations: Array<{
        raw: CreatePurchaseInput['items'][0];
        productName: string;
        lineNetMinor: number;
      }> = [];

      for (const item of input.items) {
        if (item.qtyOrdered <= 0) throw new Error('Ordered quantity must be positive');
        if (!Number.isFinite(item.unitCostMinor) || item.unitCostMinor < 0) {
          throw new Error('Unit cost cannot be negative');
        }
        const product = await db.products.get(item.productId);
        if (!product) throw new Error('Product not found');
        const gross = mulQtyMoney(item.qtyOrdered, item.unitCostMinor);
        const lineNet = Math.max(0, gross - (item.discountMinor || 0));
        subtotalMinor += lineNet;
        lineCalculations.push({
          raw: item,
          productName: product.nameAr || product.name,
          lineNetMinor: lineNet,
        });
      }

      const discountMinor = Math.min(subtotalMinor, input.discountMinor || 0);
      const shippingCostMinor = input.shippingCostMinor || 0;
      const extraCostMinor = input.extraCostMinor || 0;
      const totalExtra = shippingCostMinor + extraCostMinor;
      const totalMinor = subtotalMinor - discountMinor + totalExtra;

      const rebuiltItems: PurchaseItem[] = lineCalculations.map((lc) => {
        const share = subtotalMinor > 0 ? new Decimal(lc.lineNetMinor).div(subtotalMinor) : new Decimal(0);
        const allocatedExtra = share.mul(totalExtra - discountMinor).round().toNumber();
        const landedTotal = Math.max(0, lc.lineNetMinor + allocatedExtra);
        const landedUnitCostMinor = new Decimal(landedTotal).div(lc.raw.qtyOrdered).round().toNumber();
        return {
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('poi'),
          purchaseOrderId: po.id,
          productId: lc.raw.productId,
          productNameSnapshot: lc.productName,
          qtyOrdered: lc.raw.qtyOrdered,
          qtyReceived: 0,
          unitCostMinor: lc.raw.unitCostMinor,
          discountMinor: lc.raw.discountMinor || 0,
          landedUnitCostMinor,
          totalMinor: lc.lineNetMinor,
          batchNumber: lc.raw.batchNumber,
          manufacturingDate: lc.raw.manufacturingDate,
          expirationDate: lc.raw.expirationDate,
        };
      });

      await db.purchaseItems.where('purchaseOrderId').equals(po.id).delete();
      await db.purchaseItems.bulkAdd(rebuiltItems);
      await db.purchaseOrders.update(po.id, {
        supplierId: supplier.id,
        warehouseId: input.warehouseId,
        subtotalMinor,
        discountMinor,
        shippingCostMinor,
        extraCostMinor,
        totalMinor,
        balanceDueMinor: Math.max(0, totalMinor - po.paidMinor),
        dueDate: input.dueDate,
        expectedDate: input.expectedDate,
        notes: input.notes,
        syncVersion: (po.syncVersion || 1) + 1,
        updatedAt: now,
      });

      await recordAudit({
        user: actor.user,
        action: 'PURCHASE_UPDATE',
        entity: 'PurchaseOrder',
        entityId: po.id,
        previousValue: { totalMinor: po.totalMinor, supplierId: po.supplierId },
        newValue: { totalMinor, supplierId: supplier.id },
        reference: po.poNumber,
      });

      return (await db.purchaseOrders.get(po.id))!;
    }
  );
}

