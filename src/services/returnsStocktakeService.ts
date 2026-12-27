import Decimal from 'decimal.js';
import { randomId } from '../db/crypto';
import { db, makeSyncMeta, nextDocNumber } from '../db/dexieDb';
import { mulQtyMoney } from '../domain/money';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type {
  JournalEntry,
  Promotion,
  ReturnCondition,
  ReturnItem,
  ReturnRecord,
  Stocktake,
  StocktakeItem,
} from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';
import { deductStockFEFO, resolveWarehouseQty, restoreStockFromAllocations, receiveStockBatch } from './inventoryService';

export async function processCustomerReturn(
  actor: AuthSession,
  input: {
    saleId: string;
    refundMethod: 'cash' | 'store_credit' | 'debt_reduction';
    cashRegisterId?: string;
    shiftId?: string;
    reason: string;
    items: Array<{
      saleItemId: string;
      qty: number;
      condition: ReturnCondition;
    }>;
  }
): Promise<ReturnRecord> {
  assertPermission(actor.user, actor.role, PERMISSIONS.RETURNS_PROCESS);
  if (input.items.length === 0) throw new Error('Select at least one item to return');

  if (input.refundMethod === 'cash' && !input.cashRegisterId) {
    throw new Error('Cash register must be selected for cash refunds');
  }

  return await db.transaction(
    'rw',
    [
      db.stores,
      db.sales,
      db.saleItems,
      db.products,
      db.stockBalances,
      db.batches,
      db.stockMovements,
      db.customers,
      db.cashRegisters,
      db.cashShifts,
      db.cashMovements,
      db.payments,
      db.returns,
      db.returnItems,
      db.journalEntries,
      db.auditLogs,
    ],
    async () => {
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const store = await db.stores.get('store_main');
      const sale = await db.sales.get(input.saleId);
      if (!sale) throw new Error('Original sale invoice not found');
      if (sale.status === 'voided' || sale.status === 'suspended') {
        throw new Error(`Cannot return items from invoice with status: ${sale.status}`);
      }
      const saleItems = await db.saleItems.where('saleId').equals(sale.id).toArray();

      const returnId = randomId('ret');
      const returnNumber = await nextDocNumber(db.returns, 'returnNumber', `RET-${now.slice(0, 7).replace('-', '')}-`, 4);

      // Prorate cart-level discounts accurately across invoice lines
      const sumOfLineTotals = saleItems.reduce((a, x) => a + x.lineTotalMinor, 0);
      const invoiceProrationRatio =
        sumOfLineTotals > 0 ? new Decimal(sale.totalMinor).div(sumOfLineTotals) : new Decimal(1);

      const priorReturns = await db.returns.where('originalId').equals(sale.id).toArray();
      const alreadyRefundedMinor = priorReturns
        .filter((r) => r.returnType === 'customer')
        .reduce((a, r) => a + r.totalRefundMinor, 0);
      const maxRemainingRefundableMinor = Math.max(0, sale.totalMinor - alreadyRefundedMinor);

      let totalRefundMinor = 0;
      let totalTaxReversalMinor = 0;
      let totalCostReversalMinor = 0;
      const builtReturnItems: ReturnItem[] = [];

      for (const reqItem of input.items) {
        if (reqItem.qty <= 0) continue;
        const si = saleItems.find((x) => x.id === reqItem.saleItemId);
        if (!si) throw new Error('Sale line item not found');
        const maxReturnable = Number((si.qty - si.returnedQty).toFixed(4));
        if (reqItem.qty > maxReturnable) {
          throw new Error(`Return quantity (${reqItem.qty}) exceeds remaining returnable quantity (${maxReturnable}) for ${si.productNameSnapshot}`);
        }

        const lineRefundMinor = new Decimal(si.lineTotalMinor)
          .mul(invoiceProrationRatio)
          .div(si.qty)
          .mul(reqItem.qty)
          .round()
          .toNumber();
        const unitRefundMinor = Math.round(lineRefundMinor / reqItem.qty);
        const lineTaxReversalMinor =
          si.taxMinor > 0 ? new Decimal(si.taxMinor).div(si.qty).mul(reqItem.qty).round().toNumber() : 0;
        const lineCost = mulQtyMoney(reqItem.qty, si.unitCostMinor);
        const shouldRestock = reqItem.condition === 'resalable';

        totalRefundMinor += lineRefundMinor;
        totalTaxReversalMinor += lineTaxReversalMinor;
        if (shouldRestock) {
          totalCostReversalMinor += lineCost;
        }

        const product = await db.products.get(si.productId);
        if (product && shouldRestock) {
          await restoreStockFromAllocations({
            product,
            warehouseId: sale.warehouseId,
            qty: reqItem.qty,
            fallbackUnitCostMinor: si.unitCostMinor,
            allocations: si.batchAllocations,
            movementType: 'customer_return_in',
            referenceType: 'return',
            referenceId: returnId,
            userId: actor.user.id,
            reason: `مرتجع مبيعات من فاتورة ${sale.invoiceNumber}`,
          });
        }

        await db.saleItems.update(si.id, {
          returnedQty: Number((si.returnedQty + reqItem.qty).toFixed(4)),
          updatedAt: now,
        });

        builtReturnItems.push({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('ri'),
          returnId,
          originalItemId: si.id,
          productId: si.productId,
          productNameSnapshot: si.productNameSnapshot,
          qty: reqItem.qty,
          unitRefundMinor,
          lineRefundMinor,
          unitCostMinor: si.unitCostMinor,
          condition: reqItem.condition,
          restocked: shouldRestock,
        });
      }

      if (builtReturnItems.length === 0) {
        throw new Error('No valid return quantities specified');
      }

      const refreshedSaleItems = await db.saleItems.where('saleId').equals(sale.id).toArray();
      const fullyReturned = refreshedSaleItems.every((i) => i.returnedQty >= i.qty);

      // Reconcile last-centime rounding on full return vs partial cap
      if (fullyReturned && totalRefundMinor !== maxRemainingRefundableMinor) {
        totalRefundMinor = maxRemainingRefundableMinor;
      } else if (totalRefundMinor > maxRemainingRefundableMinor) {
        totalRefundMinor = maxRemainingRefundableMinor;
      }
      if (totalTaxReversalMinor > totalRefundMinor) {
        totalTaxReversalMinor = totalRefundMinor;
      }

      let debtReductionApplied = 0;
      if (input.refundMethod === 'debt_reduction' && sale.customerId) {
        const cust = await db.customers.get(sale.customerId);
        if (cust) {
          debtReductionApplied = Math.min(cust.currentBalanceMinor, totalRefundMinor);
          await db.customers.update(cust.id, {
            currentBalanceMinor: cust.currentBalanceMinor - debtReductionApplied,
            updatedAt: now,
          });
          await db.sales.update(sale.id, {
            creditDueMinor: Math.max(0, sale.creditDueMinor - debtReductionApplied),
            status: fullyReturned ? 'returned' : 'partial_return',
            updatedAt: now,
          });
        }
      } else {
        await db.sales.update(sale.id, {
          status: fullyReturned ? 'returned' : 'partial_return',
          updatedAt: now,
        });
      }

      let resolvedShiftId = input.shiftId;
      if (input.refundMethod === 'cash' && input.cashRegisterId) {
        const reg = await db.cashRegisters.get(input.cashRegisterId);
        if (!reg) throw new Error('Cash register not found');
        const nextBal = reg.currentBalanceMinor - totalRefundMinor;
        if (nextBal < 0) throw new Error('Insufficient cash in register for refund');

        const openShift = input.shiftId
          ? await db.cashShifts.get(input.shiftId)
          : await db.cashShifts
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
          movementType: 'refund_out',
          amountMinor: totalRefundMinor,
          balanceAfterMinor: nextBal,
          referenceType: 'return',
          referenceId: returnId,
          notes: `استرجاع نقدي ${returnNumber} لفاتورة ${sale.invoiceNumber}`,
          userId: actor.user.id,
        });
        if (openShift && openShift.status === 'open') {
          await db.cashShifts.update(openShift.id, {
            expectedClosingMinor: openShift.expectedClosingMinor - totalRefundMinor,
            updatedAt: now,
          });
        }

        const payNum = await nextDocNumber(db.payments, 'paymentNumber', `RPAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);
        await db.payments.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('pay'),
          paymentNumber: payNum,
          direction: 'out',
          partyType: sale.customerId ? 'customer' : 'other',
          partyId: sale.customerId,
          partyNameSnapshot: sale.customerNameSnapshot,
          amountMinor: totalRefundMinor,
          method: 'cash',
          cashRegisterId: reg.id,
          shiftId: resolvedShiftId,
          referenceType: 'refund',
          referenceId: returnId,
          notes: `استرداد نقدي لمرتجع ${returnNumber}`,
          recordedBy: actor.user.id,
        });
      }

      if (store?.enableDoubleEntry && totalRefundMinor > 0) {
        const netSalesReversal = Math.max(0, totalRefundMinor - totalTaxReversalMinor);
        const lines: JournalEntry['lines'] = [];
        if (netSalesReversal > 0) {
          lines.push({ accountCode: '4100', accountName: 'مردودات ومسموحات المبيعات', debitMinor: netSalesReversal, creditMinor: 0 });
        }
        if (totalTaxReversalMinor > 0) {
          lines.push({ accountCode: '2200', accountName: 'عكس ضريبة المبيعات', debitMinor: totalTaxReversalMinor, creditMinor: 0 });
        }
        if (input.refundMethod === 'cash') {
          lines.push({ accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: totalRefundMinor });
        } else if (input.refundMethod === 'debt_reduction') {
          if (debtReductionApplied > 0) {
            lines.push({ accountCode: '1200', accountName: 'ذمم العملاء المدينة', debitMinor: 0, creditMinor: debtReductionApplied });
          }
          const remainder = totalRefundMinor - debtReductionApplied;
          if (remainder > 0) {
            lines.push({ accountCode: '2150', accountName: 'رصيد ائتمان العملاء', debitMinor: 0, creditMinor: remainder });
          }
        } else {
          lines.push({ accountCode: '2150', accountName: 'رصيد ائتمان العملاء', debitMinor: 0, creditMinor: totalRefundMinor });
        }

        if (totalCostReversalMinor > 0) {
          lines.push({ accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: totalCostReversalMinor, creditMinor: 0 });
          lines.push({ accountCode: '5000', accountName: 'تكلفة البضاعة المباعة', debitMinor: 0, creditMinor: totalCostReversalMinor });
        }

        const totalDebitMinor = lines.reduce((a, l) => a + l.debitMinor, 0);
        const totalCreditMinor = lines.reduce((a, l) => a + l.creditMinor, 0);
        if (totalDebitMinor === totalCreditMinor && totalDebitMinor > 0) {
          await db.journalEntries.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('je'),
            entryNumber: `JE-${returnNumber}`,
            entryDate: today,
            referenceType: 'customer_return',
            referenceId: returnId,
            description: `قيد مرتجع مبيعات ${returnNumber} عن ${sale.invoiceNumber}`,
            lines,
            totalDebitMinor,
            totalCreditMinor,
            createdBy: actor.user.id,
          });
        }
      }

      const retRecord: ReturnRecord = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: returnId,
        returnNumber,
        returnType: 'customer',
        originalId: sale.id,
        originalNumber: sale.invoiceNumber,
        partyId: sale.customerId,
        partyNameSnapshot: sale.customerNameSnapshot,
        totalRefundMinor,
        taxReversalMinor: totalTaxReversalMinor,
        totalCostReversalMinor,
        refundMethod: input.refundMethod,
        cashRegisterId: input.cashRegisterId,
        shiftId: resolvedShiftId,
        reason: input.reason,
        processedBy: actor.user.id,
      };

      await db.returns.add(retRecord);
      await db.returnItems.bulkAdd(builtReturnItems);

      await recordAudit({
        user: actor.user,
        action: 'RETURN_PROCESS',
        entity: 'ReturnRecord',
        entityId: returnId,
        newValue: { returnNumber, totalRefundMinor, taxReversalMinor: totalTaxReversalMinor, invoiceNumber: sale.invoiceNumber },
        reason: input.reason,
      });

      return retRecord;
    }
  );
}

/**
 * Processes a Supplier Return against a received/partial Purchase Order:
 * - Deducts stock via FEFO (supplier_return_out)
 * - Reduces supplier payable balance & PO balanceDueMinor (or records cash refund in register)
 * - Records ReturnRecord ('supplier'), ReturnItems, and AuditLog
 */
export async function processSupplierReturn(
  actor: AuthSession,
  input: {
    purchaseOrderId: string;
    refundMethod: 'debt_reduction' | 'cash';
    cashRegisterId?: string;
    reason: string;
    items: Array<{
      purchaseItemId: string;
      qty: number;
    }>;
  }
): Promise<ReturnRecord> {
  assertPermission(actor.user, actor.role, PERMISSIONS.RETURNS_PROCESS);
  if (input.items.length === 0) throw new Error('Select at least one item to return to supplier');

  if (input.refundMethod === 'cash' && !input.cashRegisterId) {
    throw new Error('Cash register must be selected for cash supplier refunds');
  }

  return await db.transaction(
    'rw',
    [
      db.stores,
      db.purchaseOrders,
      db.purchaseItems,
      db.suppliers,
      db.products,
      db.stockBalances,
      db.batches,
      db.stockMovements,
      db.cashRegisters,
      db.cashShifts,
      db.cashMovements,
      db.payments,
      db.returns,
      db.returnItems,
      db.journalEntries,
      db.auditLogs,
    ],
    async () => {
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const store = await db.stores.get('store_main');
      const po = await db.purchaseOrders.get(input.purchaseOrderId);
      if (!po) throw new Error('Purchase order not found');
      if (po.status !== 'received' && po.status !== 'partial') {
        throw new Error('Can only return goods from received or partially received purchase orders');
      }
      const supplier = await db.suppliers.get(po.supplierId);
      if (!supplier) throw new Error('Supplier not found');
      const poItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();

      const returnId = randomId('ret');
      const returnNumber = await nextDocNumber(db.returns, 'returnNumber', `SRET-${now.slice(0, 7).replace('-', '')}-`, 4);

      let totalRefundMinor = 0;
      const builtReturnItems: ReturnItem[] = [];

      for (const req of input.items) {
        if (req.qty <= 0) continue;
        const poi = poItems.find((x) => x.id === req.purchaseItemId);
        if (!poi) throw new Error('Purchase line item not found');
        if (req.qty > poi.qtyReceived) {
          throw new Error(`Return quantity (${req.qty}) exceeds received quantity (${poi.qtyReceived}) for ${poi.productNameSnapshot}`);
        }
        const product = await db.products.get(poi.productId);
        if (!product) throw new Error('Product not found');

        const deduction = await deductStockFEFO({
          product,
          warehouseId: po.warehouseId,
          qty: req.qty,
          allowNegativeStock: false,
          allowExpiredOverride: true,
          referenceType: 'return',
          referenceId: returnId,
          movementType: 'supplier_return_out',
          userId: actor.user.id,
          reason: `مرتجع للمورد ${supplier.name} عن ${po.poNumber}`,
        });

        const unitCost = poi.landedUnitCostMinor || poi.unitCostMinor;
        const lineRefund = mulQtyMoney(req.qty, unitCost);
        totalRefundMinor += lineRefund;

        await db.purchaseItems.update(poi.id, {
          qtyReceived: Number((poi.qtyReceived - req.qty).toFixed(4)),
          updatedAt: now,
        });

        builtReturnItems.push({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('ri'),
          returnId,
          originalItemId: poi.id,
          productId: poi.productId,
          productNameSnapshot: poi.productNameSnapshot,
          qty: req.qty,
          unitRefundMinor: unitCost,
          lineRefundMinor: lineRefund,
          unitCostMinor: deduction.unitCostMinor,
          condition: 'resalable',
          restocked: false,
        });
      }

      if (builtReturnItems.length === 0) {
        throw new Error('No valid supplier return quantities specified');
      }

      let resolvedShiftId: string | undefined;
      if (input.refundMethod === 'debt_reduction') {
        const nextDue = Math.max(0, po.balanceDueMinor - totalRefundMinor);
        const nextSupBal = Math.max(0, supplier.currentBalanceMinor - totalRefundMinor);
        await db.suppliers.update(supplier.id, {
          currentBalanceMinor: nextSupBal,
          updatedAt: now,
        });
        const updatedPoItems = await db.purchaseItems.where('purchaseOrderId').equals(po.id).toArray();
        const totalRem = updatedPoItems.reduce((a, x) => a + x.qtyReceived, 0);
        await db.purchaseOrders.update(po.id, {
          balanceDueMinor: nextDue,
          status: totalRem <= 0 ? 'returned' : po.status,
          updatedAt: now,
        });
      } else if (input.refundMethod === 'cash' && input.cashRegisterId) {
        const reg = await db.cashRegisters.get(input.cashRegisterId);
        if (!reg) throw new Error('Cash register not found');
        const nextBal = reg.currentBalanceMinor + totalRefundMinor;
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
          movementType: 'deposit_in',
          amountMinor: totalRefundMinor,
          balanceAfterMinor: nextBal,
          referenceType: 'return',
          referenceId: returnId,
          notes: `استرداد نقدي من مورد ${supplier.name} (${returnNumber})`,
          userId: actor.user.id,
        });
        if (openShift) {
          await db.cashShifts.update(openShift.id, {
            expectedClosingMinor: openShift.expectedClosingMinor + totalRefundMinor,
            updatedAt: now,
          });
        }

        const payNum = await nextDocNumber(db.payments, 'paymentNumber', `SRPAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);
        await db.payments.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('pay'),
          paymentNumber: payNum,
          direction: 'in',
          partyType: 'supplier',
          partyId: supplier.id,
          partyNameSnapshot: supplier.name,
          amountMinor: totalRefundMinor,
          method: 'cash',
          cashRegisterId: reg.id,
          shiftId: resolvedShiftId,
          referenceType: 'refund',
          referenceId: returnId,
          notes: `استرداد نقدي من المورد ${supplier.name} (${returnNumber})`,
          recordedBy: actor.user.id,
        });
      }

      if (store?.enableDoubleEntry && totalRefundMinor > 0) {
        const lines: JournalEntry['lines'] =
          input.refundMethod === 'cash'
            ? [
                { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: totalRefundMinor, creditMinor: 0 },
                { accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: 0, creditMinor: totalRefundMinor },
              ]
            : [
                { accountCode: '2000', accountName: 'ذمم الموردين الدائنة', debitMinor: totalRefundMinor, creditMinor: 0 },
                { accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: 0, creditMinor: totalRefundMinor },
              ];
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-${returnNumber}`,
          entryDate: today,
          referenceType: 'supplier_return',
          referenceId: returnId,
          description: `قيد مرتجع للمورد ${supplier.name} (${returnNumber})`,
          lines,
          totalDebitMinor: totalRefundMinor,
          totalCreditMinor: totalRefundMinor,
          createdBy: actor.user.id,
        });
      }

      const retRecord: ReturnRecord = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: returnId,
        returnNumber,
        returnType: 'supplier',
        originalId: po.id,
        originalNumber: po.poNumber,
        partyId: supplier.id,
        partyNameSnapshot: supplier.name,
        totalRefundMinor,
        totalCostReversalMinor: totalRefundMinor,
        refundMethod: input.refundMethod,
        cashRegisterId: input.cashRegisterId,
        shiftId: resolvedShiftId,
        reason: input.reason,
        processedBy: actor.user.id,
      };
      await db.returns.add(retRecord);
      await db.returnItems.bulkAdd(builtReturnItems);

      await recordAudit({
        user: actor.user,
        action: 'SUPPLIER_RETURN_PROCESS',
        entity: 'ReturnRecord',
        entityId: returnId,
        newValue: { returnNumber, totalRefundMinor, poNumber: po.poNumber },
        reason: input.reason,
      });

      return retRecord;
    }
  );
}


export async function savePromotion(
  actor: AuthSession,
  input: Partial<Promotion> & { name: string; type: Promotion['type']; startDate: string; endDate: string }
): Promise<Promotion> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PROMOTIONS_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.promotions.get(input.id) : undefined;
  const promo: Promotion = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('promo'),
    name: input.name.trim(),
    priority: input.priority ?? existing?.priority ?? 10,
    eligibleProductIds: input.eligibleProductIds ?? existing?.eligibleProductIds ?? [],
    eligibleCategoryIds: input.eligibleCategoryIds ?? existing?.eligibleCategoryIds ?? [],
    minQty: input.minQty ?? existing?.minQty ?? 1,
    usageCount: existing?.usageCount ?? 0,
    isActive: input.isActive ?? existing?.isActive ?? true,
    updatedAt: now,
  };
  await db.promotions.put(promo);
  await recordAudit({
    user: actor.user,
    action: existing ? 'PROMOTION_UPDATE' : 'PROMOTION_CREATE',
    entity: 'Promotion',
    entityId: promo.id,
    newValue: { name: promo.name, type: promo.type },
  });
  return promo;
}

export async function deletePromotion(actor: AuthSession, promoId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PROMOTIONS_MANAGE);
  const promo = await db.promotions.get(promoId);
  if (!promo) throw new Error('Promotion not found');
  await db.promotions.delete(promoId);
  await recordAudit({
    user: actor.user,
    action: 'PROMOTION_DELETE',
    entity: 'Promotion',
    entityId: promoId,
    previousValue: { name: promo.name, type: promo.type },
  });
}

export async function createStocktakeSession(
  actor: AuthSession,
  input: { warehouseId: string; scope: 'full' | 'category' | 'partial'; categoryId?: string; blindCount: boolean; productIds?: string[]; notes?: string }
): Promise<Stocktake> {
  assertPermission(actor.user, actor.role, PERMISSIONS.STOCKTAKE_MANAGE);
  const now = new Date().toISOString();
  const stId = randomId('stk');
  const stocktakeNumber = await nextDocNumber(db.stocktakes, 'stocktakeNumber', `STK-${now.slice(0, 7).replace('-', '')}-`, 3);

  let products = await db.products.filter((p) => p.status === 'active').toArray();
  if (input.scope === 'category' && input.categoryId) {
    products = products.filter((p) => p.categoryId === input.categoryId);
  } else if (input.scope === 'partial' && input.productIds && input.productIds.length > 0) {
    products = products.filter((p) => input.productIds!.includes(p.id));
  }

  const items: StocktakeItem[] = [];
  for (const p of products) {
    const bal = await db.stockBalances.get(`sb_${p.id}_${input.warehouseId}`);
    const expected = await resolveWarehouseQty(p, input.warehouseId, bal);
    items.push({
      ...makeSyncMeta('store_main', 'branch_main', now),
      id: randomId('stki'),
      stocktakeId: stId,
      productId: p.id,
      productNameSnapshot: p.nameAr || p.name,
      barcodeSnapshot: p.primaryBarcode,
      expectedQty: expected,
      countedQty: null,
      varianceQty: 0,
      unitCostMinor: p.avgCostMinor || p.costMinor,
      varianceValueMinor: 0,
    });
  }

  const st: Stocktake = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: stId,
    stocktakeNumber,
    warehouseId: input.warehouseId,
    scope: input.scope,
    categoryId: input.categoryId,
    blindCount: input.blindCount,
    status: 'in_progress',
    totalVarianceValueMinor: 0,
    createdBy: actor.user.id,
    notes: input.notes,
  };

  await db.transaction('rw', [db.stocktakes, db.stocktakeItems], async () => {
    await db.stocktakes.add(st);
    await db.stocktakeItems.bulkAdd(items);
  });

  return st;
}

export async function updateStocktakeCount(
  actor: AuthSession,
  stocktakeItemId: string,
  countedQty: number
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.STOCKTAKE_MANAGE);
  if (countedQty < 0) throw new Error('Counted quantity cannot be negative');
  const item = await db.stocktakeItems.get(stocktakeItemId);
  if (!item) throw new Error('Stocktake item not found');
  const varianceQty = Number((countedQty - item.expectedQty).toFixed(4));
  const varianceValueMinor = mulQtyMoney(varianceQty, item.unitCostMinor);
  await db.stocktakeItems.update(stocktakeItemId, {
    countedQty,
    varianceQty,
    varianceValueMinor,
    updatedAt: new Date().toISOString(),
  });
}

export async function approveStocktake(actor: AuthSession, stocktakeId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.STOCKTAKE_MANAGE);
  const now = new Date().toISOString();

  await db.transaction(
    'rw',
    [db.stores, db.stocktakes, db.stocktakeItems, db.products, db.stockBalances, db.batches, db.stockMovements, db.journalEntries, db.auditLogs],
    async () => {
      const store = await db.stores.get('store_main');
      const st = await db.stocktakes.get(stocktakeId);
      if (!st || st.status !== 'in_progress') throw new Error('Stocktake is not active');
      const items = await db.stocktakeItems.where('stocktakeId').equals(stocktakeId).toArray();

      let totalVariance = 0;
      let totalSurplusMinor = 0;
      let totalShortageMinor = 0;

      for (const item of items) {
        if (item.countedQty === null || item.varianceQty === 0) continue;
        totalVariance += item.varianceValueMinor;
        const product = await db.products.get(item.productId);
        if (!product) continue;

        if (item.varianceQty > 0) {
          totalSurplusMinor += Math.abs(item.varianceValueMinor);
          await receiveStockBatch({
            product,
            warehouseId: st.warehouseId,
            qty: item.varianceQty,
            unitCostMinor: item.unitCostMinor,
            batchNumber: `STK-${st.stocktakeNumber.slice(-3)}`,
            movementType: 'stocktake_correction',
            referenceType: 'stocktake',
            referenceId: st.id,
            userId: actor.user.id,
            reason: `تسوية جرد فائض ${st.stocktakeNumber}`,
            updateCost: false,
          });
        } else {
          totalShortageMinor += Math.abs(item.varianceValueMinor);
          await deductStockFEFO({
            product,
            warehouseId: st.warehouseId,
            qty: Math.abs(item.varianceQty),
            allowNegativeStock: true,
            allowExpiredOverride: true,
            referenceType: 'stocktake',
            referenceId: st.id,
            movementType: 'stocktake_correction',
            userId: actor.user.id,
            reason: `تسوية جرد عجز ${st.stocktakeNumber}`,
          });
        }
      }

      if (store?.enableDoubleEntry && (totalSurplusMinor > 0 || totalShortageMinor > 0)) {
        const lines: JournalEntry['lines'] = [];
        if (totalSurplusMinor > 0) {
          lines.push({ accountCode: '1400', accountName: 'المخزون السلعي (فائض جرد)', debitMinor: totalSurplusMinor, creditMinor: 0 });
          lines.push({ accountCode: '4900', accountName: 'فائض وتسوية مخزون', debitMinor: 0, creditMinor: totalSurplusMinor });
        }
        if (totalShortageMinor > 0) {
          lines.push({ accountCode: '5200', accountName: 'تلف وعجز المخزون', debitMinor: totalShortageMinor, creditMinor: 0 });
          lines.push({ accountCode: '1400', accountName: 'المخزون السلعي (عجز جرد)', debitMinor: 0, creditMinor: totalShortageMinor });
        }
        const sumD = lines.reduce((a, l) => a + l.debitMinor, 0);
        const sumC = lines.reduce((a, l) => a + l.creditMinor, 0);
        if (sumD === sumC && sumD > 0) {
          await db.journalEntries.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('je'),
            entryNumber: `JE-${st.stocktakeNumber}`,
            entryDate: now.slice(0, 10),
            referenceType: 'stocktake',
            referenceId: st.id,
            description: `قيد تسوية جرد ${st.stocktakeNumber}`,
            lines,
            totalDebitMinor: sumD,
            totalCreditMinor: sumC,
            createdBy: actor.user.id,
          });
        }
      }

      await db.stocktakes.update(st.id, {
        status: 'approved',
        totalVarianceValueMinor: totalVariance,
        approvedBy: actor.user.id,
        approvedAt: now,
        updatedAt: now,
      });

      await recordAudit({
        user: actor.user,
        action: 'STOCKTAKE_APPROVE',
        entity: 'Stocktake',
        entityId: st.id,
        newValue: { stocktakeNumber: st.stocktakeNumber, totalVarianceValueMinor: totalVariance },
      });
    }
  );
}

export async function cancelStocktake(
  actor: AuthSession,
  stocktakeId: string,
  reason = ''
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.STOCKTAKE_MANAGE);
  const st = await db.stocktakes.get(stocktakeId);
  if (!st || st.status !== 'in_progress') {
    throw new Error('Only active in-progress stocktakes can be cancelled');
  }
  await db.stocktakes.update(stocktakeId, {
    status: 'cancelled',
    notes: `${st.notes ? st.notes + ' | ' : ''}CANCELLED: ${reason || 'Cancelled by user'}`,
    updatedAt: new Date().toISOString(),
  });
  await recordAudit({
    user: actor.user,
    action: 'STOCKTAKE_CANCEL',
    entity: 'Stocktake',
    entityId: stocktakeId,
    reason,
  });
}

