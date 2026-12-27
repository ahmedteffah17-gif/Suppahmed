import { randomId } from '../db/crypto';
import { db, makeSyncMeta } from '../db/dexieDb';
import { calcWeightedAvgCost, mulQtyMoney } from '../domain/money';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type { Batch, JournalEntry, Product, StockBalance, StockMovement, StockMovementType, Warehouse } from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';

export interface DeductedBatchAllocation {
  batchId: string;
  batchNumber: string;
  qty: number;
  unitCostMinor: number;
}

/**
 * Resolves stock quantity for a specific warehouse without leaking stock from other warehouses.
 * Falls back to product.currentStock only for wh_main when no stockBalances exist yet for the product.
 */
export async function resolveWarehouseQty(
  productOrId: Product | string,
  warehouseId: string,
  balance?: StockBalance
): Promise<number> {
  if (balance) return balance.quantity;
  const productId = typeof productOrId === 'string' ? productOrId : productOrId.id;
  const fetchedBalance = await db.stockBalances.get(`sb_${productId}_${warehouseId}`);
  if (fetchedBalance) return fetchedBalance.quantity;
  if (warehouseId === 'wh_main') {
    const anyBalanceCount = await db.stockBalances.where('productId').equals(productId).count();
    if (anyBalanceCount === 0) {
      if (typeof productOrId !== 'string') return productOrId.currentStock;
      const prod = await db.products.get(productId);
      return prod?.currentStock ?? 0;
    }
  }
  return 0;
}

/**
 * Deducts inventory using FEFO (First Expired, First Out).
 * Blocks expired batches unless explicitly overridden with permission.
 */
export async function deductStockFEFO(params: {
  product: Product;
  warehouseId: string;
  qty: number;
  allowNegativeStock: boolean;
  allowExpiredOverride: boolean;
  referenceType: StockMovement['referenceType'];
  referenceId: string;
  movementType: StockMovementType;
  userId: string;
  reason: string;
}): Promise<{ allocations: DeductedBatchAllocation[]; totalCostMinor: number; unitCostMinor: number }> {
  const { product, warehouseId, qty, allowNegativeStock, allowExpiredOverride } = params;
  if (qty <= 0) {
    throw new Error('Quantity must be greater than zero');
  }

  const today = new Date().toISOString().slice(0, 10);
  const now = new Date().toISOString();

  const balanceId = `sb_${product.id}_${warehouseId}`;
  const balance = await db.stockBalances.get(balanceId);
  const currentWarehouseQty = await resolveWarehouseQty(product, warehouseId, balance);

  if (!allowNegativeStock && product.trackStock && currentWarehouseQty < qty) {
    throw new Error(`Insufficient stock for ${product.nameAr || product.name}: available ${currentWarehouseQty}, requested ${qty}`);
  }

  // Fetch active batches for product in warehouse, sorted earliest expirationDate first (FEFO)
  const candidateBatches = await db.batches
    .where('[productId+warehouseId]')
    .equals([product.id, warehouseId])
    .toArray();

  const eligibleBatches = candidateBatches
    .filter((b) => b.qtyRemaining > 0 && b.status !== 'written_off' && b.status !== 'depleted')
    .filter((b) => {
      if (!b.expirationDate) return true;
      if (b.expirationDate < today && !allowExpiredOverride) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.expirationDate && b.expirationDate) {
        return a.expirationDate.localeCompare(b.expirationDate);
      }
      if (a.expirationDate) return -1;
      if (b.expirationDate) return 1;
      return a.createdAt.localeCompare(b.createdAt);
    });

  // Check if all remaining stock is expired and override wasn't granted
  if (product.trackBatch && product.trackExpiration) {
    const expiredAvailable = candidateBatches
      .filter((b) => b.qtyRemaining > 0 && b.expirationDate && b.expirationDate < today)
      .reduce((acc, b) => acc + b.qtyRemaining, 0);
    const nonExpiredAvailable = eligibleBatches.reduce((acc, b) => acc + b.qtyRemaining, 0);
    if (nonExpiredAvailable < qty && expiredAvailable > 0 && !allowExpiredOverride) {
      throw new Error(`Batch expired for ${product.nameAr || product.name}. Sale of expired stock is blocked.`);
    }
  }

  let remainingToDeduct = qty;
  const allocations: DeductedBatchAllocation[] = [];
  let totalCostMinor = 0;

  for (const batch of eligibleBatches) {
    if (remainingToDeduct <= 0) break;
    const take = Math.min(batch.qtyRemaining, remainingToDeduct);
    const newRem = Number((batch.qtyRemaining - take).toFixed(4));
    await db.batches.update(batch.id, {
      qtyRemaining: newRem,
      status: newRem <= 0 ? 'depleted' : batch.status,
      updatedAt: now,
    });
    const lineCost = mulQtyMoney(take, batch.unitCostMinor);
    totalCostMinor += lineCost;
    allocations.push({
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      qty: take,
      unitCostMinor: batch.unitCostMinor,
    });
    remainingToDeduct = Number((remainingToDeduct - take).toFixed(4));
  }

  // If product has no batches (or negative stock is permitted), fall back to avgCostMinor
  if (remainingToDeduct > 0) {
    const fallbackCost = product.avgCostMinor || product.costMinor;
    totalCostMinor += mulQtyMoney(remainingToDeduct, fallbackCost);
    allocations.push({
      batchId: 'unbatched',
      batchNumber: 'STANDARD',
      qty: remainingToDeduct,
      unitCostMinor: fallbackCost,
    });
  }

  const newWarehouseQty = Number((currentWarehouseQty - qty).toFixed(4));
  const newGlobalQty = Number((product.currentStock - qty).toFixed(4));

  await db.stockBalances.put({
    ...(balance || makeSyncMeta('store_main', 'branch_main', now)),
    id: balanceId,
    productId: product.id,
    warehouseId,
    quantity: newWarehouseQty,
    reservedQuantity: balance?.reservedQuantity ?? 0,
    updatedAt: now,
  });

  await db.products.update(product.id, {
    currentStock: newGlobalQty,
    updatedAt: now,
  });

  const unitCostMinor = qty > 0 ? Math.round(totalCostMinor / qty) : product.avgCostMinor;

  const mov: StockMovement = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('mov'),
    productId: product.id,
    warehouseId,
    batchId: allocations[0]?.batchId !== 'unbatched' ? allocations[0]?.batchId : undefined,
    movementType: params.movementType,
    prevQty: currentWarehouseQty,
    inQty: 0,
    outQty: qty,
    newQty: newWarehouseQty,
    unitCostMinor,
    totalCostMinor,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    userId: params.userId,
    reason: params.reason,
  };
  await db.stockMovements.add(mov);

  return { allocations, totalCostMinor, unitCostMinor };
}

/**
 * Receives stock into a warehouse, creating a distinct batch record and updating weighted average cost.
 */
export async function receiveStockBatch(params: {
  product: Product;
  warehouseId: string;
  qty: number;
  unitCostMinor: number;
  batchNumber: string;
  supplierId?: string;
  purchaseOrderId?: string;
  manufacturingDate?: string;
  expirationDate?: string;
  movementType: StockMovementType;
  referenceType: StockMovement['referenceType'];
  referenceId: string;
  userId: string;
  reason: string;
  updateCost?: boolean;
}): Promise<Batch> {
  const now = new Date().toISOString();
  const { product, warehouseId, qty, unitCostMinor } = params;
  if (qty <= 0) throw new Error('Receiving quantity must be positive');
  if (!Number.isFinite(unitCostMinor) || unitCostMinor < 0) {
    throw new Error('Unit cost cannot be negative');
  }

  const balanceId = `sb_${product.id}_${warehouseId}`;
  const balance = await db.stockBalances.get(balanceId);
  const prevWarehouseQty = await resolveWarehouseQty(product, warehouseId, balance);
  const newWarehouseQty = Number((prevWarehouseQty + qty).toFixed(4));
  const newGlobalQty = Number((product.currentStock + qty).toFixed(4));

  const shouldUpdateCost = params.updateCost !== false;
  const newAvgCost = shouldUpdateCost
    ? calcWeightedAvgCost(product.currentStock, product.avgCostMinor || product.costMinor, qty, unitCostMinor)
    : product.avgCostMinor || product.costMinor;

  const today = now.slice(0, 10);
  const isExpired = Boolean(params.expirationDate && params.expirationDate < today);

  const batch: Batch = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('bat'),
    productId: product.id,
    warehouseId,
    batchNumber: params.batchNumber || `LOT-${Date.now().toString().slice(-6)}`,
    supplierId: params.supplierId,
    purchaseOrderId: params.purchaseOrderId,
    qtyReceived: qty,
    qtyRemaining: qty,
    manufacturingDate: params.manufacturingDate,
    expirationDate: params.expirationDate,
    unitCostMinor,
    storageLocation: product.storageLocation,
    status: isExpired ? 'expired' : 'active',
  };

  await db.batches.add(batch);

  await db.stockBalances.put({
    ...(balance || makeSyncMeta('store_main', 'branch_main', now)),
    id: balanceId,
    productId: product.id,
    warehouseId,
    quantity: newWarehouseQty,
    reservedQuantity: balance?.reservedQuantity ?? 0,
    updatedAt: now,
  });

  await db.products.update(product.id, {
    currentStock: newGlobalQty,
    ...(shouldUpdateCost
      ? {
          lastPurchaseCostMinor: unitCostMinor,
          avgCostMinor: newAvgCost,
          costMinor: newAvgCost,
        }
      : {}),
    updatedAt: now,
  });

  await db.stockMovements.add({
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('mov'),
    productId: product.id,
    warehouseId,
    batchId: batch.id,
    movementType: params.movementType,
    prevQty: prevWarehouseQty,
    inQty: qty,
    outQty: 0,
    newQty: newWarehouseQty,
    unitCostMinor,
    totalCostMinor: mulQtyMoney(qty, unitCostMinor),
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    userId: params.userId,
    reason: params.reason,
  });

  return batch;
}

/**
 * Restores deducted inventory directly back onto original batch records (preserving
 * expiration/manufacturing dates and keeping product weighted average cost untouched).
 */
export async function restoreStockFromAllocations(params: {
  product: Product;
  warehouseId: string;
  qty: number;
  fallbackUnitCostMinor: number;
  allocations: DeductedBatchAllocation[];
  movementType: StockMovementType;
  referenceType: StockMovement['referenceType'];
  referenceId: string;
  userId: string;
  reason: string;
}): Promise<void> {
  const { product, warehouseId, qty } = params;
  if (qty <= 0) return;

  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const balanceId = `sb_${product.id}_${warehouseId}`;
  const balance = await db.stockBalances.get(balanceId);
  const prevWarehouseQty = await resolveWarehouseQty(product, warehouseId, balance);

  let remainingToRestore = qty;
  let primaryBatchId: string | undefined;
  let restoredTotalCost = 0;

  // Restore in reverse allocation order (latest depleted batch first)
  for (let i = params.allocations.length - 1; i >= 0 && remainingToRestore > 0; i--) {
    const alloc = params.allocations[i];
    const take = Math.min(alloc.qty, remainingToRestore);
    if (take <= 0) continue;

    if (alloc.batchId && alloc.batchId !== 'unbatched') {
      const batch = await db.batches.get(alloc.batchId);
      if (batch) {
        const nextRem = Number((batch.qtyRemaining + take).toFixed(4));
        const nextStatus =
          batch.expirationDate && batch.expirationDate < today ? 'expired' : 'active';
        await db.batches.update(batch.id, {
          qtyRemaining: nextRem,
          status: nextStatus,
          updatedAt: now,
        });
        if (!primaryBatchId) primaryBatchId = batch.id;
        restoredTotalCost += mulQtyMoney(take, alloc.unitCostMinor);
        remainingToRestore = Number((remainingToRestore - take).toFixed(4));
        continue;
      }
    }

    restoredTotalCost += mulQtyMoney(take, alloc.unitCostMinor || params.fallbackUnitCostMinor);
    remainingToRestore = Number((remainingToRestore - take).toFixed(4));
  }

  if (remainingToRestore > 0) {
    restoredTotalCost += mulQtyMoney(remainingToRestore, params.fallbackUnitCostMinor);
  }

  const newWarehouseQty = Number((prevWarehouseQty + qty).toFixed(4));
  const newGlobalQty = Number((product.currentStock + qty).toFixed(4));

  await db.stockBalances.put({
    ...(balance || makeSyncMeta('store_main', 'branch_main', now)),
    id: balanceId,
    productId: product.id,
    warehouseId,
    quantity: newWarehouseQty,
    reservedQuantity: balance?.reservedQuantity ?? 0,
    updatedAt: now,
  });

  await db.products.update(product.id, {
    currentStock: newGlobalQty,
    updatedAt: now,
  });

  const unitCostMinor = qty > 0 ? Math.round(restoredTotalCost / qty) : params.fallbackUnitCostMinor;
  await db.stockMovements.add({
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('mov'),
    productId: product.id,
    warehouseId,
    batchId: primaryBatchId,
    movementType: params.movementType,
    prevQty: prevWarehouseQty,
    inQty: qty,
    outQty: 0,
    newQty: newWarehouseQty,
    unitCostMinor,
    totalCostMinor: restoredTotalCost,
    referenceType: params.referenceType,
    referenceId: params.referenceId,
    userId: params.userId,
    reason: params.reason,
  });
}

export async function manualStockAdjustment(
  actor: AuthSession,
  input: {
    productId: string;
    warehouseId: string;
    deltaQty: number;
    movementType: 'adjustment_in' | 'adjustment_out' | 'damaged_out' | 'expired_out';
    reason: string;
    expirationDate?: string;
    batchNumber?: string;
  }
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);
  if (input.deltaQty === 0) throw new Error('Adjustment quantity cannot be zero');

  await db.transaction(
    'rw',
    [db.stores, db.products, db.stockBalances, db.batches, db.stockMovements, db.journalEntries, db.auditLogs],
    async () => {
      const now = new Date().toISOString();
      const product = await db.products.get(input.productId);
      if (!product) throw new Error('Product not found');
      const store = await db.stores.get('store_main');
      const adjRef = randomId('adj');
      let adjCostMinor = 0;

      if (input.deltaQty > 0) {
        const unitCost = product.avgCostMinor || product.costMinor;
        adjCostMinor = mulQtyMoney(input.deltaQty, unitCost);
        await receiveStockBatch({
          product,
          warehouseId: input.warehouseId,
          qty: input.deltaQty,
          unitCostMinor: unitCost,
          batchNumber: input.batchNumber || `ADJ-${Date.now().toString().slice(-6)}`,
          expirationDate: input.expirationDate,
          movementType: input.movementType,
          referenceType: 'manual',
          referenceId: adjRef,
          userId: actor.user.id,
          reason: input.reason,
          updateCost: false,
        });
      } else {
        const out = await deductStockFEFO({
          product,
          warehouseId: input.warehouseId,
          qty: Math.abs(input.deltaQty),
          allowNegativeStock: store?.allowNegativeStock ?? false,
          allowExpiredOverride: true,
          referenceType: 'manual',
          referenceId: adjRef,
          movementType: input.movementType,
          userId: actor.user.id,
          reason: input.reason,
        });
        adjCostMinor = out.totalCostMinor;
      }

      if (store?.enableDoubleEntry && adjCostMinor > 0) {
        const lines: JournalEntry['lines'] =
          input.deltaQty > 0
            ? [
                { accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: adjCostMinor, creditMinor: 0 },
                { accountCode: '4900', accountName: 'فائض وتسوية مخزون', debitMinor: 0, creditMinor: adjCostMinor },
              ]
            : [
                { accountCode: '5200', accountName: 'تلف وعجز المخزون', debitMinor: adjCostMinor, creditMinor: 0 },
                { accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: 0, creditMinor: adjCostMinor },
              ];
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-ADJ-${adjRef.slice(-6).toUpperCase()}`,
          entryDate: now.slice(0, 10),
          referenceType: 'inventory_adjustment',
          referenceId: adjRef,
          description: `قيد تسوية مخزون (${product.nameAr || product.name})`,
          lines,
          totalDebitMinor: adjCostMinor,
          totalCreditMinor: adjCostMinor,
          createdBy: actor.user.id,
        });
      }

      await recordAudit({
        user: actor.user,
        action: 'INVENTORY_ADJUST',
        entity: 'Product',
        entityId: product.id,
        newValue: { deltaQty: input.deltaQty, type: input.movementType },
        reason: input.reason,
      });
    }
  );
}

export async function writeOffExpiredBatch(actor: AuthSession, batchId: string, reason: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);
  const now = new Date().toISOString();

  await db.transaction(
    'rw',
    [db.stores, db.batches, db.products, db.stockBalances, db.stockMovements, db.journalEntries, db.auditLogs],
    async () => {
      const batch = await db.batches.get(batchId);
      if (!batch || batch.qtyRemaining <= 0) throw new Error('Batch has no remaining stock');
      const product = await db.products.get(batch.productId);
      if (!product) throw new Error('Product not found');
      const store = await db.stores.get('store_main');

      const writeOffQty = batch.qtyRemaining;
      const balanceId = `sb_${product.id}_${batch.warehouseId}`;
      const bal = await db.stockBalances.get(balanceId);
      const prevQty = await resolveWarehouseQty(product, batch.warehouseId, bal);
      const newWhQty = Math.max(0, Number((prevQty - writeOffQty).toFixed(4)));
      const newGlobalQty = Math.max(0, Number((product.currentStock - writeOffQty).toFixed(4)));
      const totalLossMinor = mulQtyMoney(writeOffQty, batch.unitCostMinor);

      await db.batches.update(batchId, {
        qtyRemaining: 0,
        status: 'written_off',
        updatedAt: now,
      });

      await db.stockBalances.put({
        ...(bal || makeSyncMeta('store_main', 'branch_main', now)),
        id: balanceId,
        productId: product.id,
        warehouseId: batch.warehouseId,
        quantity: newWhQty,
        reservedQuantity: bal?.reservedQuantity ?? 0,
        updatedAt: now,
      });

      await db.products.update(product.id, {
        currentStock: newGlobalQty,
        updatedAt: now,
      });

      await db.stockMovements.add({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('mov'),
        productId: product.id,
        warehouseId: batch.warehouseId,
        batchId: batch.id,
        movementType: 'expired_out',
        prevQty,
        inQty: 0,
        outQty: writeOffQty,
        newQty: newWhQty,
        unitCostMinor: batch.unitCostMinor,
        totalCostMinor: totalLossMinor,
        referenceType: 'writeoff',
        referenceId: batch.id,
        userId: actor.user.id,
        reason: reason || `إتلاف دفعة منتهية الصلاحية (${batch.batchNumber})`,
      });

      if (store?.enableDoubleEntry && totalLossMinor > 0) {
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-EXP-${batch.id.slice(-6).toUpperCase()}`,
          entryDate: now.slice(0, 10),
          referenceType: 'batch_writeoff',
          referenceId: batch.id,
          description: `إتلاف دفعة منتهية ${batch.batchNumber}`,
          lines: [
            { accountCode: '5200', accountName: 'تلف وعجز المخزون', debitMinor: totalLossMinor, creditMinor: 0 },
            { accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: 0, creditMinor: totalLossMinor },
          ],
          totalDebitMinor: totalLossMinor,
          totalCreditMinor: totalLossMinor,
          createdBy: actor.user.id,
        });
      }

      await recordAudit({
        user: actor.user,
        action: 'BATCH_WRITEOFF',
        entity: 'Batch',
        entityId: batch.id,
        previousValue: { qtyRemaining: writeOffQty },
        newValue: { qtyRemaining: 0, status: 'written_off' },
        reason,
      });
    }
  );
}

export async function transferStockBetweenWarehouses(
  actor: AuthSession,
  input: { productId: string; fromWarehouseId: string; toWarehouseId: string; qty: number; reason: string }
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);
  if (input.fromWarehouseId === input.toWarehouseId) throw new Error('Source and destination warehouses must differ');
  if (input.qty <= 0) throw new Error('Transfer quantity must be positive');

  await db.transaction(
    'rw',
    [db.products, db.stockBalances, db.batches, db.stockMovements, db.auditLogs],
    async () => {
      const product = await db.products.get(input.productId);
      if (!product) throw new Error('Product not found');
      const ref = randomId('trf');

      const outRes = await deductStockFEFO({
        product,
        warehouseId: input.fromWarehouseId,
        qty: input.qty,
        allowNegativeStock: false,
        allowExpiredOverride: false,
        referenceType: 'transfer',
        referenceId: ref,
        movementType: 'transfer_out',
        userId: actor.user.id,
        reason: input.reason,
      });

      const refreshedProduct = (await db.products.get(input.productId))!;
      for (const alloc of outRes.allocations) {
        const srcBatch = alloc.batchId !== 'unbatched' ? await db.batches.get(alloc.batchId) : undefined;
        await receiveStockBatch({
          product: refreshedProduct,
          warehouseId: input.toWarehouseId,
          qty: alloc.qty,
          unitCostMinor: alloc.unitCostMinor,
          batchNumber: alloc.batchNumber,
          supplierId: srcBatch?.supplierId,
          purchaseOrderId: srcBatch?.purchaseOrderId,
          manufacturingDate: srcBatch?.manufacturingDate,
          expirationDate: srcBatch?.expirationDate,
          movementType: 'transfer_in',
          referenceType: 'transfer',
          referenceId: ref,
          userId: actor.user.id,
          reason: input.reason,
          updateCost: false,
        });
        // Re-read refreshed product in case multiple allocations exist
        refreshedProduct.currentStock = Number((refreshedProduct.currentStock + alloc.qty).toFixed(4));
      }

      await recordAudit({
        user: actor.user,
        action: 'STOCK_TRANSFER',
        entity: 'Product',
        entityId: product.id,
        newValue: input,
      });
    }
  );
}

export interface ExpiryAlertSummary {
  expired: Batch[];
  within7Days: Batch[];
  within15Days: Batch[];
  within30Days: Batch[];
  within60Days: Batch[];
  within90Days: Batch[];
}

export async function getBatchExpiryAlerts(): Promise<ExpiryAlertSummary> {
  const all = await db.batches.filter((b) => b.qtyRemaining > 0 && Boolean(b.expirationDate)).toArray();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const summary: ExpiryAlertSummary = {
    expired: [],
    within7Days: [],
    within15Days: [],
    within30Days: [],
    within60Days: [],
    within90Days: [],
  };

  for (const b of all) {
    if (!b.expirationDate) continue;
    const exp = new Date(b.expirationDate);
    exp.setHours(0, 0, 0, 0);
    const diffDays = Math.ceil((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
    if (diffDays < 0) summary.expired.push(b);
    else if (diffDays <= 7) summary.within7Days.push(b);
    else if (diffDays <= 15) summary.within15Days.push(b);
    else if (diffDays <= 30) summary.within30Days.push(b);
    else if (diffDays <= 60) summary.within60Days.push(b);
    else if (diffDays <= 90) summary.within90Days.push(b);
  }
  return summary;
}

export async function saveWarehouse(
  actor: AuthSession,
  input: Partial<Warehouse> & { code: string; name: string }
): Promise<Warehouse> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);
  const cleanCode = input.code.trim().toUpperCase();
  const cleanName = input.name.trim();
  if (!cleanCode || !cleanName) {
    throw new Error('Warehouse code and name are required');
  }
  const now = new Date().toISOString();
  const existing = input.id ? await db.warehouses.get(input.id) : undefined;
  const dupCode = await db.warehouses.where('code').equals(cleanCode).first();
  if (dupCode && dupCode.id !== (existing?.id || input.id)) {
    throw new Error(`Duplicate warehouse code: ${cleanCode}`);
  }

  const wh: Warehouse = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('wh'),
    code: cleanCode,
    name: cleanName,
    location: (input.location ?? existing?.location ?? '').trim(),
    isDefault: input.isDefault ?? existing?.isDefault ?? false,
    isActive: input.isActive ?? existing?.isActive ?? true,
    syncVersion: (existing?.syncVersion || 0) + 1,
    updatedAt: now,
  };

  await db.transaction('rw', [db.warehouses, db.auditLogs], async () => {
    if (wh.isDefault) {
      await db.warehouses.toCollection().modify((w) => {
        if (w.id !== wh.id && w.isDefault) {
          w.isDefault = false;
          w.updatedAt = now;
        }
      });
    }
    await db.warehouses.put(wh);
    await recordAudit({
      user: actor.user,
      action: existing ? 'WAREHOUSE_UPDATE' : 'WAREHOUSE_CREATE',
      entity: 'Warehouse',
      entityId: wh.id,
      newValue: { code: wh.code, name: wh.name, isDefault: wh.isDefault },
    });
  });

  return wh;
}

export async function archiveOrDeleteWarehouse(
  actor: AuthSession,
  warehouseId: string
): Promise<'archived' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);
  const wh = await db.warehouses.get(warehouseId);
  if (!wh) throw new Error('Warehouse not found');
  if (wh.isDefault) {
    throw new Error('Cannot archive or delete the default active warehouse');
  }

  const activeBalances = await db.stockBalances
    .where('warehouseId')
    .equals(warehouseId)
    .filter((b) => Math.abs(b.quantity) > 0.0001)
    .count();
  if (activeBalances > 0) {
    throw new Error('Cannot delete or archive a warehouse that still holds stock. Transfer stock out first.');
  }

  const movRefs = await db.stockMovements.where('warehouseId').equals(warehouseId).count();
  const poRefs = await db.purchaseOrders.filter((po) => po.warehouseId === warehouseId).count();
  const saleRefs = await db.sales.filter((s) => s.warehouseId === warehouseId).count();

  if (movRefs > 0 || poRefs > 0 || saleRefs > 0) {
    await db.warehouses.update(warehouseId, {
      isActive: false,
      updatedAt: new Date().toISOString(),
    });
    await recordAudit({
      user: actor.user,
      action: 'WAREHOUSE_ARCHIVE',
      entity: 'Warehouse',
      entityId: warehouseId,
      reason: 'Warehouse referenced by historical transactions; archived safely.',
    });
    return 'archived';
  }

  await db.transaction('rw', [db.warehouses, db.stockBalances, db.auditLogs], async () => {
    await db.stockBalances.where('warehouseId').equals(warehouseId).delete();
    await db.warehouses.delete(warehouseId);
    await recordAudit({
      user: actor.user,
      action: 'WAREHOUSE_DELETE',
      entity: 'Warehouse',
      entityId: warehouseId,
      previousValue: { code: wh.code, name: wh.name },
    });
  });
  return 'deleted';
}

export async function restoreWarehouse(actor: AuthSession, warehouseId: string): Promise<Warehouse> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);
  const wh = await db.warehouses.get(warehouseId);
  if (!wh) throw new Error('Warehouse not found');
  const now = new Date().toISOString();
  await db.warehouses.update(warehouseId, {
    isActive: true,
    syncVersion: (wh.syncVersion || 1) + 1,
    updatedAt: now,
  });
  await recordAudit({
    user: actor.user,
    action: 'WAREHOUSE_RESTORE',
    entity: 'Warehouse',
    entityId: warehouseId,
    newValue: { isActive: true },
  });
  return (await db.warehouses.get(warehouseId))!;
}

export async function editBatch(
  actor: AuthSession,
  batchId: string,
  updates: {
    batchNumber?: string;
    manufacturingDate?: string;
    expirationDate?: string;
    storageLocation?: string;
    qtyRemaining?: number;
    reason?: string;
  }
): Promise<Batch> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);

  return await db.transaction(
    'rw',
    [db.batches, db.products, db.stockBalances, db.stockMovements, db.auditLogs],
    async () => {
      const batch = await db.batches.get(batchId);
      if (!batch) throw new Error('Batch not found');
      const product = await db.products.get(batch.productId);
      if (!product) throw new Error('Product not found');
      const now = new Date().toISOString();
      const today = now.slice(0, 10);

      const nextQty =
        updates.qtyRemaining !== undefined ? Math.max(0, Number(updates.qtyRemaining.toFixed(4))) : batch.qtyRemaining;
      const deltaQty = Number((nextQty - batch.qtyRemaining).toFixed(4));
      const nextExp = updates.expirationDate !== undefined ? updates.expirationDate || undefined : batch.expirationDate;
      const nextMfg = updates.manufacturingDate !== undefined ? updates.manufacturingDate || undefined : batch.manufacturingDate;
      const nextBatchNum = updates.batchNumber?.trim() || batch.batchNumber;

      let nextStatus: Batch['status'] = batch.status;
      if (batch.status !== 'written_off') {
        if (nextQty <= 0) nextStatus = 'depleted';
        else if (nextExp && nextExp < today) nextStatus = 'expired';
        else nextStatus = 'active';
      }

      if (Math.abs(deltaQty) > 0.0001) {
        const balanceId = `sb_${product.id}_${batch.warehouseId}`;
        const bal = await db.stockBalances.get(balanceId);
        const prevWhQty = await resolveWarehouseQty(product, batch.warehouseId, bal);
        const newWhQty = Math.max(0, Number((prevWhQty + deltaQty).toFixed(4)));
        const newGlobalQty = Math.max(0, Number((product.currentStock + deltaQty).toFixed(4)));

        await db.stockBalances.put({
          ...(bal || makeSyncMeta('store_main', 'branch_main', now)),
          id: balanceId,
          productId: product.id,
          warehouseId: batch.warehouseId,
          quantity: newWhQty,
          reservedQuantity: bal?.reservedQuantity ?? 0,
          updatedAt: now,
        });
        await db.products.update(product.id, {
          currentStock: newGlobalQty,
          updatedAt: now,
        });
        await db.stockMovements.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('mov'),
          productId: product.id,
          warehouseId: batch.warehouseId,
          batchId: batch.id,
          movementType: deltaQty > 0 ? 'adjustment_in' : 'adjustment_out',
          prevQty: prevWhQty,
          inQty: deltaQty > 0 ? deltaQty : 0,
          outQty: deltaQty < 0 ? Math.abs(deltaQty) : 0,
          newQty: newWhQty,
          unitCostMinor: batch.unitCostMinor,
          totalCostMinor: mulQtyMoney(Math.abs(deltaQty), batch.unitCostMinor),
          referenceType: 'manual',
          referenceId: batch.id,
          userId: actor.user.id,
          reason: updates.reason?.trim() || `تعديل كمية الدفعة ${nextBatchNum}`,
        });
      }

      const updated: Batch = {
        ...batch,
        batchNumber: nextBatchNum,
        manufacturingDate: nextMfg,
        expirationDate: nextExp,
        storageLocation: updates.storageLocation !== undefined ? updates.storageLocation.trim() : batch.storageLocation,
        qtyRemaining: nextQty,
        status: nextStatus,
        syncVersion: (batch.syncVersion || 1) + 1,
        updatedAt: now,
      };
      await db.batches.put(updated);

      await recordAudit({
        user: actor.user,
        action: 'BATCH_UPDATE',
        entity: 'Batch',
        entityId: batch.id,
        previousValue: {
          batchNumber: batch.batchNumber,
          expirationDate: batch.expirationDate,
          qtyRemaining: batch.qtyRemaining,
        },
        newValue: {
          batchNumber: updated.batchNumber,
          expirationDate: updated.expirationDate,
          qtyRemaining: updated.qtyRemaining,
        },
        reason: updates.reason,
      });

      return updated;
    }
  );
}

export async function deleteBatchIfUnused(actor: AuthSession, batchId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.INVENTORY_ADJUST);
  const batch = await db.batches.get(batchId);
  if (!batch) throw new Error('Batch not found');
  if (batch.qtyRemaining > 0) {
    throw new Error('Cannot delete a batch that still holds remaining stock. Adjust quantity to 0 or write it off first.');
  }
  const movCount = await db.stockMovements.where('batchId').equals(batchId).count();
  if (movCount > 0 || batch.purchaseOrderId) {
    throw new Error('Batch is linked to historical stock movements or purchase orders and cannot be deleted.');
  }
  await db.batches.delete(batchId);
  await recordAudit({
    user: actor.user,
    action: 'BATCH_DELETE',
    entity: 'Batch',
    entityId: batchId,
    previousValue: { batchNumber: batch.batchNumber, productId: batch.productId },
  });
}

