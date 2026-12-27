import { randomId } from '../db/crypto';
import { db, makeSyncMeta, nextDocNumber } from '../db/dexieDb';
import { toLatinDigits } from '../domain/format';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type { Customer, CustomerGroup, Payment, PaymentAllocation, PaymentMethod } from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';

export async function saveCustomer(
  actor: AuthSession,
  input: Partial<Customer> & { name: string; phone: string; groupId: string }
): Promise<Customer> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CUSTOMERS_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.customers.get(input.id) : undefined;
  const count = await db.customers.count();
  const rec: Customer = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('cust'),
    code: existing?.code || input.code || `CUST-${String(count + 1).padStart(3, '0')}`,
    name: input.name.trim(),
    phone: toLatinDigits(input.phone).trim(),
    address: input.address ?? existing?.address ?? '',
    email: input.email ?? existing?.email ?? '',
    groupId: input.groupId,
    creditLimitMinor: input.creditLimitMinor ?? existing?.creditLimitMinor ?? 0,
    currentBalanceMinor: existing ? existing.currentBalanceMinor : (input.currentBalanceMinor ?? 0),
    loyaltyPoints: existing ? existing.loyaltyPoints : (input.loyaltyPoints ?? 0),
    totalSpentMinor: existing ? existing.totalSpentMinor : 0,
    visitCount: existing ? existing.visitCount : 0,
    isActive: input.isActive ?? existing?.isActive ?? true,
    updatedAt: now,
  };
  await db.customers.put(rec);
  await recordAudit({
    user: actor.user,
    action: existing ? 'CUSTOMER_UPDATE' : 'CUSTOMER_CREATE',
    entity: 'Customer',
    entityId: rec.id,
    newValue: { name: rec.name, phone: rec.phone },
  });
  return rec;
}

export async function archiveOrDeleteCustomer(
  actor: AuthSession,
  customerId: string
): Promise<'archived' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CUSTOMERS_MANAGE);
  const cust = await db.customers.get(customerId);
  if (!cust) throw new Error('Customer not found');

  if (cust.currentBalanceMinor !== 0) {
    throw new Error('Cannot delete or archive a customer with an unpaid debt balance');
  }

  const saleRefs = await db.sales.where('customerId').equals(customerId).count();
  const payRefs = await db.payments.where('partyId').equals(customerId).count();

  if (saleRefs > 0 || payRefs > 0) {
    await db.customers.update(customerId, {
      isActive: false,
      updatedAt: new Date().toISOString(),
    });
    await recordAudit({
      user: actor.user,
      action: 'CUSTOMER_ARCHIVE',
      entity: 'Customer',
      entityId: customerId,
      reason: 'Customer referenced by sales invoices or payments; archived safely.',
    });
    return 'archived';
  }

  await db.customers.delete(customerId);
  await recordAudit({
    user: actor.user,
    action: 'CUSTOMER_DELETE',
    entity: 'Customer',
    entityId: customerId,
    previousValue: { code: cust.code, name: cust.name },
  });
  return 'deleted';
}

export async function restoreCustomer(actor: AuthSession, customerId: string): Promise<Customer> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CUSTOMERS_MANAGE);
  const cust = await db.customers.get(customerId);
  if (!cust) throw new Error('Customer not found');
  const now = new Date().toISOString();
  await db.customers.update(customerId, {
    isActive: true,
    syncVersion: (cust.syncVersion || 1) + 1,
    updatedAt: now,
  });
  await recordAudit({
    user: actor.user,
    action: 'CUSTOMER_RESTORE',
    entity: 'Customer',
    entityId: customerId,
    newValue: { isActive: true },
  });
  return (await db.customers.get(customerId))!;
}

export async function saveCustomerGroup(
  actor: AuthSession,
  input: Partial<CustomerGroup> & { name: string; nameAr: string }
): Promise<CustomerGroup> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CUSTOMERS_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.customerGroups.get(input.id) : undefined;
  const rec: CustomerGroup = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('cg'),
    name: input.name.trim(),
    nameAr: input.nameAr.trim(),
    nameFr: (input.nameFr ?? input.name).trim(),
    discountPercent: input.discountPercent ?? existing?.discountPercent ?? 0,
    useWholesalePrice: input.useWholesalePrice ?? existing?.useWholesalePrice ?? false,
    isDefault: input.isDefault ?? existing?.isDefault ?? false,
    updatedAt: now,
  };
  await db.customerGroups.put(rec);
  await recordAudit({
    user: actor.user,
    action: existing ? 'CUSTOMER_GROUP_UPDATE' : 'CUSTOMER_GROUP_CREATE',
    entity: 'CustomerGroup',
    entityId: rec.id,
    newValue: { name: rec.name, discountPercent: rec.discountPercent },
  });
  return rec;
}

export async function deleteCustomerGroup(actor: AuthSession, groupId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CUSTOMERS_MANAGE);
  const grp = await db.customerGroups.get(groupId);
  if (!grp) throw new Error('Customer group not found');
  if (grp.isDefault) {
    throw new Error('Cannot delete the default customer group');
  }
  const custRefs = await db.customers.where('groupId').equals(groupId).count();
  if (custRefs > 0) {
    throw new Error('Cannot delete customer group assigned to active customers');
  }
  await db.customerGroups.delete(groupId);
  await recordAudit({
    user: actor.user,
    action: 'CUSTOMER_GROUP_DELETE',
    entity: 'CustomerGroup',
    entityId: groupId,
    previousValue: { name: grp.name },
  });
}

/**
 * Settles customer debt using an immutable payment record and allocates it across
 * selected or oldest-first unpaid invoices.
 */
export async function settleCustomerDebt(
  actor: AuthSession,
  input: {
    customerId: string;
    amountMinor: number;
    method: PaymentMethod;
    cashRegisterId?: string;
    shiftId?: string;
    allocations?: Array<{ saleId: string; amountMinor: number }>;
    notes?: string;
  }
): Promise<Payment> {
  assertPermission(actor.user, actor.role, PERMISSIONS.DEBTS_SETTLE);
  if (input.amountMinor <= 0) throw new Error('Settlement amount must be positive');

  return await db.transaction(
    'rw',
    [
      db.stores,
      db.customers,
      db.sales,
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
      const customer = await db.customers.get(input.customerId);
      if (!customer) throw new Error('Customer not found');
      if (input.amountMinor > customer.currentBalanceMinor) {
        throw new Error('Payment amount exceeds customer outstanding debt balance');
      }

      const payId = randomId('pay');
      const payNum = await nextDocNumber(db.payments, 'paymentNumber', `CPAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);
      let resolvedShiftId = input.shiftId;
      if (input.method === 'cash' && input.cashRegisterId && !resolvedShiftId) {
        const openShift = await db.cashShifts
          .where('cashRegisterId')
          .equals(input.cashRegisterId)
          .filter((s) => s.status === 'open')
          .first();
        resolvedShiftId = openShift?.id;
      }

      const payment: Payment = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: payId,
        paymentNumber: payNum,
        direction: 'in',
        partyType: 'customer',
        partyId: customer.id,
        partyNameSnapshot: customer.name,
        amountMinor: input.amountMinor,
        method: input.method,
        cashRegisterId: input.cashRegisterId,
        shiftId: resolvedShiftId,
        referenceType: 'debt_settlement',
        notes: input.notes || 'تسديد دين زبون',
        recordedBy: actor.user.id,
      };
      await db.payments.add(payment);

      // Allocate across unpaid sales
      let remaining = input.amountMinor;
      const allocsToSave: PaymentAllocation[] = [];

      if (input.allocations && input.allocations.length > 0) {
        const sumRequested = input.allocations.reduce((a, x) => a + x.amountMinor, 0);
        if (sumRequested > input.amountMinor) {
          throw new Error('Allocated total cannot exceed payment amount');
        }
        for (const a of input.allocations) {
          if (a.amountMinor <= 0) continue;
          const sale = await db.sales.get(a.saleId);
          if (!sale || sale.customerId !== customer.id || sale.creditDueMinor <= 0) continue;
          const applyAmt = Math.min(a.amountMinor, sale.creditDueMinor, remaining);
          if (applyAmt <= 0) continue;
          await db.sales.update(sale.id, {
            paidMinor: sale.paidMinor + applyAmt,
            creditDueMinor: sale.creditDueMinor - applyAmt,
            updatedAt: now,
          });
          allocsToSave.push({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('pa'),
            paymentId: payId,
            targetType: 'sale',
            targetId: sale.id,
            targetNumber: sale.invoiceNumber,
            allocatedMinor: applyAmt,
          });
          remaining -= applyAmt;
        }
      } else {
        // FIFO oldest unpaid invoices
        const unpaidSales = (await db.sales.where('customerId').equals(customer.id).toArray())
          .filter((s) => s.creditDueMinor > 0 && s.status !== 'voided')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

        for (const sale of unpaidSales) {
          if (remaining <= 0) break;
          const applyAmt = Math.min(sale.creditDueMinor, remaining);
          await db.sales.update(sale.id, {
            paidMinor: sale.paidMinor + applyAmt,
            creditDueMinor: sale.creditDueMinor - applyAmt,
            updatedAt: now,
          });
          allocsToSave.push({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('pa'),
            paymentId: payId,
            targetType: 'sale',
            targetId: sale.id,
            targetNumber: sale.invoiceNumber,
            allocatedMinor: applyAmt,
          });
          remaining -= applyAmt;
        }
      }

      if (allocsToSave.length > 0) {
        await db.paymentAllocations.bulkAdd(allocsToSave);
      }

      await db.customers.update(customer.id, {
        currentBalanceMinor: customer.currentBalanceMinor - input.amountMinor,
        updatedAt: now,
      });

      if (input.method === 'cash' && input.cashRegisterId) {
        const reg = await db.cashRegisters.get(input.cashRegisterId);
        if (!reg) throw new Error('Cash register not found');
        const nextBal = reg.currentBalanceMinor + input.amountMinor;
        await db.cashRegisters.update(reg.id, { currentBalanceMinor: nextBal, updatedAt: now });
        await db.cashMovements.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('cm'),
          cashRegisterId: reg.id,
          shiftId: resolvedShiftId,
          movementType: 'debt_collection_in',
          amountMinor: input.amountMinor,
          balanceAfterMinor: nextBal,
          referenceType: 'payment',
          referenceId: payId,
          notes: `تحصيل دين من ${customer.name}`,
          userId: actor.user.id,
        });
        if (resolvedShiftId) {
          const shift = await db.cashShifts.get(resolvedShiftId);
          if (shift && shift.status === 'open') {
            await db.cashShifts.update(shift.id, {
              expectedClosingMinor: shift.expectedClosingMinor + input.amountMinor,
              updatedAt: now,
            });
          }
        }
      }

      if (store?.enableDoubleEntry) {
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-${payNum}`,
          entryDate: today,
          referenceType: 'debt_settlement',
          referenceId: payId,
          description: `تحصيل دين من الزبون ${customer.name}`,
          lines: [
            { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: input.amountMinor, creditMinor: 0 },
            { accountCode: '1200', accountName: 'ذمم العملاء المدينة', debitMinor: 0, creditMinor: input.amountMinor },
          ],
          totalDebitMinor: input.amountMinor,
          totalCreditMinor: input.amountMinor,
          createdBy: actor.user.id,
        });
      }

      await recordAudit({
        user: actor.user,
        action: 'CUSTOMER_DEBT_SETTLE',
        entity: 'Customer',
        entityId: customer.id,
        previousValue: { balanceMinor: customer.currentBalanceMinor },
        newValue: { balanceMinor: customer.currentBalanceMinor - input.amountMinor, paidMinor: input.amountMinor },
      });

      return payment;
    }
  );
}

/**
 * Settles supplier payable balance and allocates across open purchase orders.
 */
export async function settleSupplierDebt(
  actor: AuthSession,
  input: {
    supplierId: string;
    amountMinor: number;
    method: PaymentMethod;
    cashRegisterId?: string;
    notes?: string;
  }
): Promise<Payment> {
  assertPermission(actor.user, actor.role, PERMISSIONS.DEBTS_SETTLE);
  if (input.amountMinor <= 0) throw new Error('Payment amount must be positive');

  return await db.transaction(
    'rw',
    [
      db.stores,
      db.suppliers,
      db.purchaseOrders,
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
      const supplier = await db.suppliers.get(input.supplierId);
      if (!supplier) throw new Error('Supplier not found');
      if (input.amountMinor > supplier.currentBalanceMinor) {
        throw new Error('Payment exceeds supplier outstanding balance');
      }

      const payId = randomId('pay');
      const spayNum = await nextDocNumber(db.payments, 'paymentNumber', `SPAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);
      let resolvedShiftId: string | undefined;

      if (input.method === 'cash' && input.cashRegisterId) {
        const reg = await db.cashRegisters.get(input.cashRegisterId);
        if (!reg) throw new Error('Cash register not found');
        const nextBal = reg.currentBalanceMinor - input.amountMinor;
        if (nextBal < 0) {
          throw new Error('Insufficient cash balance in register to settle supplier debt');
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
          amountMinor: input.amountMinor,
          balanceAfterMinor: nextBal,
          referenceType: 'payment',
          referenceId: payId,
          notes: `تسديد للمورد ${supplier.name}`,
          userId: actor.user.id,
        });
        if (openShift) {
          await db.cashShifts.update(openShift.id, {
            expectedClosingMinor: openShift.expectedClosingMinor - input.amountMinor,
            updatedAt: now,
          });
        }
      }

      const payment: Payment = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: payId,
        paymentNumber: spayNum,
        direction: 'out',
        partyType: 'supplier',
        partyId: supplier.id,
        partyNameSnapshot: supplier.name,
        amountMinor: input.amountMinor,
        method: input.method,
        cashRegisterId: input.cashRegisterId,
        shiftId: resolvedShiftId,
        referenceType: 'debt_settlement',
        notes: input.notes || 'تسديد مستحقات مورد',
        recordedBy: actor.user.id,
      };
      await db.payments.add(payment);

      let remaining = input.amountMinor;
      const openPos = (await db.purchaseOrders.where('supplierId').equals(supplier.id).toArray())
        .filter((po) => po.balanceDueMinor > 0 && po.status !== 'cancelled')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      for (const po of openPos) {
        if (remaining <= 0) break;
        const applyAmt = Math.min(po.balanceDueMinor, remaining);
        await db.purchaseOrders.update(po.id, {
          paidMinor: po.paidMinor + applyAmt,
          balanceDueMinor: po.balanceDueMinor - applyAmt,
          updatedAt: now,
        });
        await db.paymentAllocations.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('pa'),
          paymentId: payId,
          targetType: 'purchase',
          targetId: po.id,
          targetNumber: po.poNumber,
          allocatedMinor: applyAmt,
        });
        remaining -= applyAmt;
      }

      await db.suppliers.update(supplier.id, {
        currentBalanceMinor: supplier.currentBalanceMinor - input.amountMinor,
        updatedAt: now,
      });

      if (store?.enableDoubleEntry) {
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-${spayNum}`,
          entryDate: today,
          referenceType: 'debt_settlement',
          referenceId: payId,
          description: `تسديد مستحقات المورد ${supplier.name}`,
          lines: [
            { accountCode: '2000', accountName: 'ذمم الموردين الدائنة', debitMinor: input.amountMinor, creditMinor: 0 },
            { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: input.amountMinor },
          ],
          totalDebitMinor: input.amountMinor,
          totalCreditMinor: input.amountMinor,
          createdBy: actor.user.id,
        });
      }

      await recordAudit({
        user: actor.user,
        action: 'SUPPLIER_DEBT_SETTLE',
        entity: 'Supplier',
        entityId: supplier.id,
        previousValue: { balanceMinor: supplier.currentBalanceMinor },
        newValue: { balanceMinor: supplier.currentBalanceMinor - input.amountMinor, paidMinor: input.amountMinor },
      });

      return payment;
    }
  );
}

/**
 * Redeems customer loyalty points (1 point = 5 DZD = 500 centimes by default) against customer debt.
 */
export async function redeemLoyaltyPoints(
  actor: AuthSession,
  input: {
    customerId: string;
    pointsToRedeem: number;
    minorPerPoint?: number;
    notes?: string;
  }
): Promise<{ redeemedMinor: number; remainingPoints: number; remainingDebtMinor: number }> {
  assertPermission(actor.user, actor.role, PERMISSIONS.DEBTS_SETTLE);
  if (input.pointsToRedeem <= 0) throw new Error('Points to redeem must be positive');
  const rateMinor = input.minorPerPoint ?? 500; // 1 point = 5.00 DZD

  return await db.transaction(
    'rw',
    [db.stores, db.customers, db.sales, db.payments, db.paymentAllocations, db.journalEntries, db.auditLogs],
    async () => {
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      const store = await db.stores.get('store_main');
      const customer = await db.customers.get(input.customerId);
      if (!customer) throw new Error('Customer not found');
      if (input.pointsToRedeem > customer.loyaltyPoints) {
        throw new Error(`Insufficient loyalty points (available: ${customer.loyaltyPoints})`);
      }

      const creditValueMinor = input.pointsToRedeem * rateMinor;
      if (creditValueMinor > customer.currentBalanceMinor) {
        throw new Error(
          `Redemption value exceeds customer outstanding debt (${(customer.currentBalanceMinor / 100).toFixed(2)})`
        );
      }

      const remainingPoints = customer.loyaltyPoints - input.pointsToRedeem;
      const remainingDebtMinor = customer.currentBalanceMinor - creditValueMinor;

      const payId = randomId('pay');
      const lpayNum = await nextDocNumber(db.payments, 'paymentNumber', `LPAY-${today.replace(/-/g, '').slice(2, 6)}-`, 5);

      await db.payments.add({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: payId,
        paymentNumber: lpayNum,
        direction: 'in',
        partyType: 'customer',
        partyId: customer.id,
        partyNameSnapshot: customer.name,
        amountMinor: creditValueMinor,
        method: 'store_credit',
        referenceType: 'debt_settlement',
        notes: input.notes || `استبدال ${input.pointsToRedeem} نقطة ولاء`,
        recordedBy: actor.user.id,
      });

      // Allocate debt reduction FIFO across unpaid customer invoices
      let remaining = creditValueMinor;
      const unpaidSales = (await db.sales.where('customerId').equals(customer.id).toArray())
        .filter((s) => s.creditDueMinor > 0 && s.status !== 'voided')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      for (const sale of unpaidSales) {
        if (remaining <= 0) break;
        const applyAmt = Math.min(sale.creditDueMinor, remaining);
        await db.sales.update(sale.id, {
          paidMinor: sale.paidMinor + applyAmt,
          creditDueMinor: sale.creditDueMinor - applyAmt,
          updatedAt: now,
        });
        await db.paymentAllocations.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('pa'),
          paymentId: payId,
          targetType: 'sale',
          targetId: sale.id,
          targetNumber: sale.invoiceNumber,
          allocatedMinor: applyAmt,
        });
        remaining -= applyAmt;
      }

      await db.customers.update(customer.id, {
        loyaltyPoints: remainingPoints,
        currentBalanceMinor: remainingDebtMinor,
        updatedAt: now,
      });

      if (store?.enableDoubleEntry && creditValueMinor > 0) {
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-${lpayNum}`,
          entryDate: today,
          referenceType: 'loyalty_redeem',
          referenceId: payId,
          description: `استبدال نقاط ولاء للزبون ${customer.name}`,
          lines: [
            { accountCode: '4200', accountName: 'حسم ومكافآت الولاء', debitMinor: creditValueMinor, creditMinor: 0 },
            { accountCode: '1200', accountName: 'ذمم العملاء المدينة', debitMinor: 0, creditMinor: creditValueMinor },
          ],
          totalDebitMinor: creditValueMinor,
          totalCreditMinor: creditValueMinor,
          createdBy: actor.user.id,
        });
      }

      await recordAudit({
        user: actor.user,
        action: 'LOYALTY_REDEEM',
        entity: 'Customer',
        entityId: customer.id,
        previousValue: { loyaltyPoints: customer.loyaltyPoints, balanceMinor: customer.currentBalanceMinor },
        newValue: { loyaltyPoints: remainingPoints, balanceMinor: remainingDebtMinor, creditValueMinor },
      });

      return { redeemedMinor: creditValueMinor, remainingPoints, remainingDebtMinor };
    }
  );
}

