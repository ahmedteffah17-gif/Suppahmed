import { randomId } from '../db/crypto';
import { db, makeSyncMeta, nextDocNumber } from '../db/dexieDb';
import { addMoney, pctOfMoney } from '../domain/money';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import { evaluateCartPromotion, evaluateLinePromotion } from '../domain/promotionsEngine';
import type {
  CashMovement,
  JournalEntry,
  Payment,
  PaymentMethod,
  Sale,
  SaleItem,
} from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';
import { deductStockFEFO, restoreStockFromAllocations } from './inventoryService';

export interface PosCartItemInput {
  productId: string;
  qty: number;
  manualDiscountMinor?: number;
}

export interface PosPaymentSplit {
  method: PaymentMethod;
  amountMinor: number;
}

export interface CommitSaleInput {
  idempotencyKey: string;
  warehouseId: string;
  cashRegisterId: string;
  shiftId: string;
  customerId?: string;
  items: PosCartItemInput[];
  cartManualDiscountMinor?: number;
  payments: PosPaymentSplit[];
  allowExpiredOverride?: boolean;
  dueDate?: string;
  notes?: string;
}

/**
 * Transactional, idempotent POS sale execution.
 * Automatically updates: Sale, SaleItems, FEFO Batches, StockBalances, StockMovements,
 * Customer Debt & Loyalty, CashRegister, CashShift, CashMovements, Payments, Journal, and AuditLog.
 */
export async function commitSale(actor: AuthSession, input: CommitSaleInput): Promise<Sale> {
  assertPermission(actor.user, actor.role, PERMISSIONS.POS_SELL);
  if (input.items.length === 0) {
    throw new Error('Cart is empty');
  }
  if (input.allowExpiredOverride) {
    assertPermission(actor.user, actor.role, PERMISSIONS.POS_OVERRIDE_EXPIRED);
  }
  const hasAnyManualDiscount =
    (input.cartManualDiscountMinor || 0) > 0 || input.items.some((i) => (i.manualDiscountMinor || 0) > 0);
  if (hasAnyManualDiscount) {
    assertPermission(actor.user, actor.role, PERMISSIONS.POS_DISCOUNT);
  }

  // Idempotency guard: never process the same checkout twice
  const existingSale = await db.sales.where('idempotencyKey').equals(input.idempotencyKey).first();
  if (existingSale) {
    return existingSale;
  }

  return await db.transaction(
    'rw',
    [
      db.stores,
      db.products,
      db.units,
      db.customers,
      db.customerGroups,
      db.promotions,
      db.stockBalances,
      db.batches,
      db.stockMovements,
      db.sales,
      db.saleItems,
      db.payments,
      db.cashRegisters,
      db.cashShifts,
      db.cashMovements,
      db.journalEntries,
      db.auditLogs,
    ],
    async () => {
      // Double-check inside transaction
      const dupCheck = await db.sales.where('idempotencyKey').equals(input.idempotencyKey).first();
      if (dupCheck) return dupCheck;

      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const store = await db.stores.get('store_main');
      const allowNeg = store?.allowNegativeStock ?? false;

      const shift = await db.cashShifts.get(input.shiftId);
      if (!shift || shift.status !== 'open') {
        throw new Error('An open cash shift is required before completing a sale');
      }
      const register = await db.cashRegisters.get(input.cashRegisterId);
      if (!register || !register.isActive) {
        throw new Error('Active cash register is required');
      }

      const customer = input.customerId ? await db.customers.get(input.customerId) : undefined;
      const customerGroup = customer ? await db.customerGroups.get(customer.groupId) : undefined;
      const activePromos = await db.promotions.filter((p) => p.isActive).toArray();

      const saleId = randomId('sale');
      const invoiceNumber = await nextDocNumber(
        db.sales,
        'invoiceNumber',
        `INV-${today.replace(/-/g, '').slice(0, 6)}-`,
        4
      );

      let subtotalMinor = 0;
      let itemDiscountMinor = 0;
      let promoDiscountMinor = 0;
      let totalCogsMinor = 0;
      let totalTaxMinor = 0;

      const builtItems: SaleItem[] = [];
      const stagedLines: Array<{
        productId: string;
        productNameSnapshot: string;
        skuSnapshot: string;
        barcodeSnapshot: string;
        unitNameSnapshot: string;
        qty: number;
        unitPriceMinor: number;
        lineDiscountAndPromoMinor: number;
        netBeforeCartDiscMinor: number;
        taxRate: number;
        promoNameSnapshot?: string;
        unitCostMinor: number;
        totalCostMinor: number;
        batchAllocations: { batchId: string; batchNumber: string; qty: number; unitCostMinor: number }[];
      }> = [];

      for (const line of input.items) {
        if (line.qty <= 0) throw new Error('Item quantity must be positive');
        const product = await db.products.get(line.productId);
        if (!product || product.status === 'archived') {
          throw new Error(`Product not found or archived: ${line.productId}`);
        }
        const unit = await db.units.get(product.unitId);

        const priced = evaluateLinePromotion(
          { product, qty: line.qty, manualDiscountMinor: line.manualDiscountMinor },
          activePromos,
          today,
          customer,
          customerGroup
        );

        const deduction = await deductStockFEFO({
          product,
          warehouseId: input.warehouseId,
          qty: line.qty,
          allowNegativeStock: allowNeg,
          allowExpiredOverride: Boolean(input.allowExpiredOverride),
          referenceType: 'sale',
          referenceId: saleId,
          movementType: 'sale_out',
          userId: actor.user.id,
          reason: `بيع فاتورة ${invoiceNumber}`,
        });

        const taxRate = store?.taxEnabled ? product.taxRatePercent || store.defaultTaxRatePercent : 0;

        subtotalMinor += priced.baseTotalMinor;
        itemDiscountMinor += priced.manualDiscountMinor;
        promoDiscountMinor += priced.promoDiscountMinor;
        totalCogsMinor += deduction.totalCostMinor;

        if (priced.appliedPromoId) {
          const pRec = await db.promotions.get(priced.appliedPromoId);
          if (pRec) {
            await db.promotions.update(pRec.id, { usageCount: pRec.usageCount + 1 });
          }
        }

        stagedLines.push({
          productId: product.id,
          productNameSnapshot: product.nameAr || product.name,
          skuSnapshot: product.sku,
          barcodeSnapshot: product.primaryBarcode,
          unitNameSnapshot: unit?.nameAr || unit?.code || 'PCS',
          qty: line.qty,
          unitPriceMinor: priced.unitPriceMinor,
          lineDiscountAndPromoMinor: priced.manualDiscountMinor + priced.promoDiscountMinor,
          netBeforeCartDiscMinor: priced.netTotalMinor,
          taxRate,
          promoNameSnapshot: priced.appliedPromoName,
          unitCostMinor: deduction.unitCostMinor,
          totalCostMinor: deduction.totalCostMinor,
          batchAllocations: deduction.allocations,
        });
      }

      const afterLineSubtotal = Math.max(0, subtotalMinor - itemDiscountMinor - promoDiscountMinor);
      const cartPromo = evaluateCartPromotion(afterLineSubtotal, activePromos, today);
      if (cartPromo.promoId) {
        const pRec = await db.promotions.get(cartPromo.promoId);
        if (pRec) {
          await db.promotions.update(pRec.id, { usageCount: pRec.usageCount + 1 });
        }
      }
      promoDiscountMinor += cartPromo.discountMinor;

      const cartDiscountMinor = Math.min(
        Math.max(0, input.cartManualDiscountMinor || 0),
        Math.max(0, afterLineSubtotal - cartPromo.discountMinor)
      );

      const totalCartReductionMinor = cartPromo.discountMinor + cartDiscountMinor;
      let remainingCartReduction = totalCartReductionMinor;
      stagedLines.forEach((sl, idx) => {
        const isLast = idx === stagedLines.length - 1;
        let lineCartShare = 0;
        if (totalCartReductionMinor > 0 && afterLineSubtotal > 0) {
          lineCartShare = isLast
            ? remainingCartReduction
            : Math.min(
                sl.netBeforeCartDiscMinor,
                Math.round((totalCartReductionMinor * sl.netBeforeCartDiscMinor) / afterLineSubtotal)
              );
          lineCartShare = Math.max(0, Math.min(sl.netBeforeCartDiscMinor, lineCartShare));
          remainingCartReduction = Math.max(0, remainingCartReduction - lineCartShare);
        }
        const netLineMinor = Math.max(0, sl.netBeforeCartDiscMinor - lineCartShare);
        const lineTax = sl.taxRate > 0 ? pctOfMoney(netLineMinor, sl.taxRate) : 0;
        totalTaxMinor += lineTax;

        builtItems.push({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('si'),
          saleId,
          productId: sl.productId,
          productNameSnapshot: sl.productNameSnapshot,
          skuSnapshot: sl.skuSnapshot,
          barcodeSnapshot: sl.barcodeSnapshot,
          unitNameSnapshot: sl.unitNameSnapshot,
          qty: sl.qty,
          returnedQty: 0,
          unitPriceMinor: sl.unitPriceMinor,
          discountMinor: sl.lineDiscountAndPromoMinor + lineCartShare,
          promoNameSnapshot: sl.promoNameSnapshot,
          taxMinor: lineTax,
          lineTotalMinor: netLineMinor + lineTax,
          unitCostMinor: sl.unitCostMinor,
          totalCostMinor: sl.totalCostMinor,
          batchAllocations: sl.batchAllocations,
        });
      });

      const netSalesMinor = Math.max(0, afterLineSubtotal - totalCartReductionMinor);
      const totalMinor = addMoney(netSalesMinor, totalTaxMinor);

      // Process payments
      let nonCreditPaidMinor = 0;
      let explicitCreditMinor = 0;
      let cashReceivedMinor = 0;

      for (const p of input.payments) {
        if (p.amountMinor < 0) throw new Error('Payment amount cannot be negative');
        if (p.method === 'credit') {
          explicitCreditMinor += p.amountMinor;
        } else {
          nonCreditPaidMinor += p.amountMinor;
          if (p.method === 'cash') {
            cashReceivedMinor += p.amountMinor;
          }
        }
      }

      const changeDueMinor = Math.max(0, nonCreditPaidMinor - totalMinor);
      const appliedPaidMinor = Math.min(totalMinor, nonCreditPaidMinor);
      const creditDueMinor = Math.max(0, totalMinor - appliedPaidMinor);

      if (creditDueMinor > 0 && !customer) {
        throw new Error('Credit or partial payment requires selecting a registered customer');
      }

      if (creditDueMinor > 0 && customer) {
        const projectedDebt = customer.currentBalanceMinor + creditDueMinor;
        if (customer.creditLimitMinor > 0 && projectedDebt > customer.creditLimitMinor) {
          throw new Error(`Customer credit limit exceeded (${customer.name})`);
        }
      }

      const grossProfitMinor = netSalesMinor - totalCogsMinor;

      const sale: Sale = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: saleId,
        invoiceNumber,
        idempotencyKey: input.idempotencyKey,
        customerId: customer?.id,
        customerNameSnapshot: customer ? customer.name : 'زبون عابر',
        warehouseId: input.warehouseId,
        cashRegisterId: input.cashRegisterId,
        shiftId: input.shiftId,
        cashierId: actor.user.id,
        cashierNameSnapshot: actor.user.fullName,
        status: 'completed',
        subtotalMinor,
        itemDiscountMinor,
        cartDiscountMinor,
        promoDiscountMinor,
        taxMinor: totalTaxMinor,
        totalMinor,
        cogsMinor: totalCogsMinor,
        grossProfitMinor,
        paidMinor: appliedPaidMinor,
        creditDueMinor,
        changeDueMinor,
        dueDate: input.dueDate,
        notes: input.notes,
      };

      await db.sales.add(sale);
      await db.saleItems.bulkAdd(builtItems);

      // Record individual payments (excluding change given back from cash drawer)
      const netCashToRegister = Math.max(0, cashReceivedMinor - changeDueMinor);
      if (netCashToRegister > 0) {
        const newRegBalance = register.currentBalanceMinor + netCashToRegister;
        await db.cashRegisters.update(register.id, {
          currentBalanceMinor: newRegBalance,
          updatedAt: now,
        });
        await db.cashShifts.update(shift.id, {
          expectedClosingMinor: shift.expectedClosingMinor + netCashToRegister,
          updatedAt: now,
        });
        const cm: CashMovement = {
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('cm'),
          cashRegisterId: register.id,
          shiftId: shift.id,
          movementType: 'sale_in',
          amountMinor: netCashToRegister,
          balanceAfterMinor: newRegBalance,
          referenceType: 'sale',
          referenceId: sale.id,
          notes: `مبيعات فاتورة ${invoiceNumber}`,
          userId: actor.user.id,
        };
        await db.cashMovements.add(cm);
      }

      for (const p of input.payments) {
        if (p.method === 'credit' || p.amountMinor <= 0) continue;
        const effectiveAmt = p.method === 'cash' ? netCashToRegister : Math.min(p.amountMinor, totalMinor);
        if (effectiveAmt <= 0) continue;
        const payNumber = await nextDocNumber(db.payments, 'paymentNumber', `PAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);
        const payRec: Payment = {
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('pay'),
          paymentNumber: payNumber,
          direction: 'in',
          partyType: customer ? 'customer' : 'other',
          partyId: customer?.id,
          partyNameSnapshot: sale.customerNameSnapshot,
          amountMinor: effectiveAmt,
          method: p.method,
          cashRegisterId: p.method === 'cash' ? register.id : undefined,
          shiftId: p.method === 'cash' ? shift.id : undefined,
          referenceType: 'sale',
          referenceId: sale.id,
          notes: `دفع فاتورة ${invoiceNumber}`,
          recordedBy: actor.user.id,
        };
        await db.payments.add(payRec);
      }

      // Update Customer Balance & Loyalty Points (1 point per 100 DZD)
      if (customer) {
        const earnedPoints = Math.floor(appliedPaidMinor / 10000);
        await db.customers.update(customer.id, {
          currentBalanceMinor: customer.currentBalanceMinor + creditDueMinor,
          totalSpentMinor: customer.totalSpentMinor + totalMinor,
          visitCount: customer.visitCount + 1,
          loyaltyPoints: customer.loyaltyPoints + earnedPoints,
          updatedAt: now,
        });
      }

      // Double-entry journal entry when enabled (balanced debits = credits)
      if (store?.enableDoubleEntry) {
        const lines: JournalEntry['lines'] = [];
        if (appliedPaidMinor > 0) {
          lines.push({ accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: appliedPaidMinor, creditMinor: 0 });
        }
        if (creditDueMinor > 0) {
          lines.push({ accountCode: '1200', accountName: 'ذمم العملاء المدينة', debitMinor: creditDueMinor, creditMinor: 0 });
        }
        lines.push({ accountCode: '4000', accountName: 'إيرادات المبيعات', debitMinor: 0, creditMinor: netSalesMinor });
        if (totalTaxMinor > 0) {
          lines.push({ accountCode: '2200', accountName: 'ضريبة المبيعات المستحقة', debitMinor: 0, creditMinor: totalTaxMinor });
        }
        if (totalCogsMinor > 0) {
          lines.push({ accountCode: '5000', accountName: 'تكلفة البضاعة المباعة', debitMinor: totalCogsMinor, creditMinor: 0 });
          lines.push({ accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: 0, creditMinor: totalCogsMinor });
        }
        const totalDebitMinor = lines.reduce((a, l) => a + l.debitMinor, 0);
        const totalCreditMinor = lines.reduce((a, l) => a + l.creditMinor, 0);
        if (totalDebitMinor === totalCreditMinor && totalDebitMinor > 0) {
          await db.journalEntries.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('je'),
            entryNumber: `JE-${invoiceNumber}`,
            entryDate: today,
            referenceType: 'sale',
            referenceId: sale.id,
            description: `قيد مبيعات ${invoiceNumber}`,
            lines,
            totalDebitMinor,
            totalCreditMinor,
            createdBy: actor.user.id,
          });
        }
      }

      await recordAudit({
        user: actor.user,
        action: 'SALE_COMMIT',
        entity: 'Sale',
        entityId: sale.id,
        newValue: {
          invoiceNumber,
          totalMinor,
          cogsMinor: totalCogsMinor,
          creditDueMinor,
        },
        reference: invoiceNumber,
      });

      return sale;
    }
  );
}

export async function suspendCart(
  actor: AuthSession,
  payload: { customerId?: string; customerName: string; items: PosCartItemInput[]; notes?: string }
): Promise<Sale> {
  assertPermission(actor.user, actor.role, PERMISSIONS.POS_SELL);
  const now = new Date().toISOString();
  const saleId = randomId('susp');
  const inv = `HOLD-${Date.now().toString().slice(-6)}`;

  const sale: Sale = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: saleId,
    invoiceNumber: inv,
    idempotencyKey: `hold_${saleId}`,
    customerId: payload.customerId,
    customerNameSnapshot: payload.customerName || 'زبون معلق',
    warehouseId: 'wh_main',
    cashRegisterId: 'reg_main',
    shiftId: 'hold',
    cashierId: actor.user.id,
    cashierNameSnapshot: actor.user.fullName,
    status: 'suspended',
    subtotalMinor: 0,
    itemDiscountMinor: 0,
    cartDiscountMinor: 0,
    promoDiscountMinor: 0,
    taxMinor: 0,
    totalMinor: 0,
    cogsMinor: 0,
    grossProfitMinor: 0,
    paidMinor: 0,
    creditDueMinor: 0,
    changeDueMinor: 0,
    notes: payload.notes,
  };

  await db.transaction('rw', [db.sales, db.saleItems, db.products, db.units], async () => {
    let subtotal = 0;
    let totalDisc = 0;
    const items: SaleItem[] = [];
    for (const line of payload.items) {
      const p = await db.products.get(line.productId);
      if (!p) continue;
      const unit = await db.units.get(p.unitId);
      const gross = Math.round(p.retailPriceMinor * line.qty);
      const disc = Math.min(gross, Math.max(0, line.manualDiscountMinor || 0));
      const lineTotal = Math.max(0, gross - disc);
      subtotal += gross;
      totalDisc += disc;
      items.push({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('si'),
        saleId,
        productId: p.id,
        productNameSnapshot: p.nameAr || p.name,
        skuSnapshot: p.sku,
        barcodeSnapshot: p.primaryBarcode,
        unitNameSnapshot: unit?.nameAr || unit?.code || 'PCS',
        qty: line.qty,
        returnedQty: 0,
        unitPriceMinor: p.retailPriceMinor,
        discountMinor: disc,
        taxMinor: 0,
        lineTotalMinor: lineTotal,
        unitCostMinor: p.avgCostMinor,
        totalCostMinor: Math.round(p.avgCostMinor * line.qty),
        batchAllocations: [],
      });
    }
    sale.subtotalMinor = subtotal;
    sale.itemDiscountMinor = totalDisc;
    sale.totalMinor = Math.max(0, subtotal - totalDisc);
    await db.sales.add(sale);
    await db.saleItems.bulkAdd(items);
  });
  return sale;
}

export async function popSuspendedSale(
  actor: AuthSession,
  saleId: string
): Promise<{ customerId?: string; items: PosCartItemInput[] }> {
  assertPermission(actor.user, actor.role, PERMISSIONS.POS_SELL);
  const sale = await db.sales.get(saleId);
  if (!sale || sale.status !== 'suspended') {
    throw new Error('Suspended sale not found');
  }
  const items = await db.saleItems.where('saleId').equals(saleId).toArray();
  await db.transaction('rw', [db.sales, db.saleItems], async () => {
    await db.saleItems.where('saleId').equals(saleId).delete();
    await db.sales.delete(saleId);
  });
  return {
    customerId: sale.customerId,
    items: items.map((i) => ({ productId: i.productId, qty: i.qty, manualDiscountMinor: i.discountMinor })),
  };
}

/**
 * Voids a completed sale atomically:
 * - Restores stock/batches for all unreturned item quantities
 * - Reverses cash register & open shift balances (if cash was collected)
 * - Reverses customer receivable balance, totalSpent, and earned loyalty points
 * - Creates a balanced reversing JournalEntry & AuditLog
 */
export async function voidSale(actor: AuthSession, saleId: string, reason: string): Promise<Sale> {
  assertPermission(actor.user, actor.role, PERMISSIONS.RETURNS_PROCESS);
  if (!reason.trim()) throw new Error('Void reason is required');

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
      db.payments,
      db.cashRegisters,
      db.cashShifts,
      db.cashMovements,
      db.journalEntries,
      db.auditLogs,
    ],
    async () => {
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const sale = await db.sales.get(saleId);
      if (!sale) throw new Error('Sale invoice not found');
      if (sale.status === 'voided') throw new Error('Sale is already voided');
      if (sale.status === 'suspended') throw new Error('Cannot void a suspended cart; resume or delete instead');
      if (sale.status === 'returned' || sale.status === 'partial_return') {
        throw new Error('Cannot void an invoice that already has processed returns');
      }

      const items = await db.saleItems.where('saleId').equals(sale.id).toArray();

      // Restore exact original FEFO batch stock & costs for every line item
      for (const si of items) {
        const product = await db.products.get(si.productId);
        if (!product) continue;
        await restoreStockFromAllocations({
          product,
          warehouseId: sale.warehouseId,
          qty: si.qty,
          fallbackUnitCostMinor: si.unitCostMinor,
          allocations: si.batchAllocations,
          movementType: 'adjustment_in',
          referenceType: 'sale',
          referenceId: sale.id,
          userId: actor.user.id,
          reason: `إلغاء فاتورة ${sale.invoiceNumber}: ${reason}`,
        });
      }

      // Reverse cash & record outbound refund payment entries if any payments were recorded
      const salePayments = await db.payments.where('referenceId').equals(sale.id).toArray();
      const cashPaidMinor = salePayments
        .filter((p) => p.direction === 'in' && p.method === 'cash')
        .reduce((a, p) => a + p.amountMinor, 0);

      if (cashPaidMinor > 0) {
        const reg = await db.cashRegisters.get(sale.cashRegisterId);
        if (reg) {
          const nextBal = reg.currentBalanceMinor - cashPaidMinor;
          if (nextBal < 0) {
            throw new Error('Insufficient cash in register to void this cash sale');
          }
          const origShift = await db.cashShifts.get(sale.shiftId);
          const targetOpenShift =
            origShift && origShift.status === 'open'
              ? origShift
              : await db.cashShifts
                  .where('cashRegisterId')
                  .equals(reg.id)
                  .filter((s) => s.status === 'open')
                  .first();
          await db.cashRegisters.update(reg.id, { currentBalanceMinor: nextBal, updatedAt: now });
          await db.cashMovements.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('cm'),
            cashRegisterId: reg.id,
            shiftId: targetOpenShift?.id ?? sale.shiftId,
            movementType: 'refund_out',
            amountMinor: cashPaidMinor,
            balanceAfterMinor: nextBal,
            referenceType: 'sale',
            referenceId: sale.id,
            notes: `عكس نقدية لإلغاء فاتورة ${sale.invoiceNumber}`,
            userId: actor.user.id,
          });
          if (targetOpenShift && targetOpenShift.status === 'open') {
            await db.cashShifts.update(targetOpenShift.id, {
              expectedClosingMinor: targetOpenShift.expectedClosingMinor - cashPaidMinor,
              updatedAt: now,
            });
          }
        }
      }

      for (const origPay of salePayments.filter((p) => p.direction === 'in' && p.amountMinor > 0)) {
        const revNum = await nextDocNumber(db.payments, 'paymentNumber', `RPAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);
        await db.payments.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('pay'),
          paymentNumber: revNum,
          direction: 'out',
          partyType: origPay.partyType,
          partyId: origPay.partyId,
          partyNameSnapshot: origPay.partyNameSnapshot,
          amountMinor: origPay.amountMinor,
          method: origPay.method,
          cashRegisterId: origPay.cashRegisterId,
          shiftId: origPay.shiftId,
          referenceType: 'refund',
          referenceId: sale.id,
          notes: `عكس دفعة لإلغاء فاتورة ${sale.invoiceNumber}`,
          recordedBy: actor.user.id,
        });
      }

      // Reverse customer balance, spent total, visit count, loyalty points
      if (sale.customerId) {
        const cust = await db.customers.get(sale.customerId);
        if (cust) {
          const earnedPoints = Math.floor(sale.paidMinor / 10000);
          await db.customers.update(cust.id, {
            currentBalanceMinor: Math.max(0, cust.currentBalanceMinor - sale.creditDueMinor),
            totalSpentMinor: Math.max(0, cust.totalSpentMinor - sale.totalMinor),
            visitCount: Math.max(0, cust.visitCount - 1),
            loyaltyPoints: Math.max(0, cust.loyaltyPoints - earnedPoints),
            updatedAt: now,
          });
        }
      }

      // Create balanced reversing journal entry if double-entry enabled
      const store = await db.stores.get('store_main');
      if (store?.enableDoubleEntry) {
        const origNetSales = Math.max(0, sale.totalMinor - sale.taxMinor);
        const lines: JournalEntry['lines'] = [];
        lines.push({ accountCode: '4000', accountName: 'عكس إيرادات المبيعات', debitMinor: origNetSales, creditMinor: 0 });
        if (sale.taxMinor > 0) {
          lines.push({ accountCode: '2200', accountName: 'عكس ضريبة المبيعات', debitMinor: sale.taxMinor, creditMinor: 0 });
        }
        if (sale.paidMinor > 0) {
          lines.push({ accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: sale.paidMinor });
        }
        if (sale.creditDueMinor > 0) {
          lines.push({ accountCode: '1200', accountName: 'ذمم العملاء المدينة', debitMinor: 0, creditMinor: sale.creditDueMinor });
        }
        if (sale.cogsMinor > 0) {
          lines.push({ accountCode: '1400', accountName: 'المخزون السلعي', debitMinor: sale.cogsMinor, creditMinor: 0 });
          lines.push({ accountCode: '5000', accountName: 'تكلفة البضاعة المباعة', debitMinor: 0, creditMinor: sale.cogsMinor });
        }
        const totalDebitMinor = lines.reduce((a, l) => a + l.debitMinor, 0);
        const totalCreditMinor = lines.reduce((a, l) => a + l.creditMinor, 0);
        if (totalDebitMinor === totalCreditMinor && totalDebitMinor > 0) {
          await db.journalEntries.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('je'),
            entryNumber: `JE-VOID-${sale.invoiceNumber}`,
            entryDate: today,
            referenceType: 'sale_void',
            referenceId: sale.id,
            description: `قيد عكسي لإلغاء فاتورة ${sale.invoiceNumber}`,
            lines,
            totalDebitMinor,
            totalCreditMinor,
            createdBy: actor.user.id,
          });
        }
      }

      await db.sales.update(sale.id, {
        status: 'voided',
        notes: `${sale.notes ? sale.notes + ' | ' : ''}VOIDED: ${reason}`,
        syncVersion: (sale.syncVersion || 1) + 1,
        updatedAt: now,
      });

      await recordAudit({
        user: actor.user,
        action: 'SALE_VOID',
        entity: 'Sale',
        entityId: sale.id,
        previousValue: { status: sale.status, totalMinor: sale.totalMinor },
        newValue: { status: 'voided' },
        reason,
        reference: sale.invoiceNumber,
      });

      return (await db.sales.get(sale.id))!;
    }
  );
}

