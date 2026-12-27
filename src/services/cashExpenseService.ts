import { randomId } from '../db/crypto';
import { db, makeSyncMeta, nextDocNumber } from '../db/dexieDb';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type { CashRegister, CashShift, Expense, ExpenseCategory, JournalEntry, PaymentMethod } from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';

export async function createCashRegister(
  actor: AuthSession,
  input: { code: string; name: string; nameAr: string; openingBalanceMinor?: number }
): Promise<CashRegister> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CASH_MANAGE);
  const now = new Date().toISOString();
  const reg: CashRegister = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('reg'),
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    nameAr: input.nameAr.trim(),
    nameFr: input.name.trim(),
    currentBalanceMinor: input.openingBalanceMinor || 0,
    isActive: true,
  };
  await db.cashRegisters.add(reg);
  await recordAudit({
    user: actor.user,
    action: 'REGISTER_CREATE',
    entity: 'CashRegister',
    entityId: reg.id,
    newValue: { code: reg.code, name: reg.name },
  });
  return reg;
}

export async function updateCashRegister(
  actor: AuthSession,
  registerId: string,
  updates: { code?: string; name?: string; nameAr?: string; nameFr?: string; isActive?: boolean }
): Promise<CashRegister> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CASH_MANAGE);
  const existing = await db.cashRegisters.get(registerId);
  if (!existing) throw new Error('Cash register not found');
  if (updates.isActive === false) {
    const hasOpenShift = await db.cashShifts
      .where('cashRegisterId')
      .equals(registerId)
      .filter((s) => s.status === 'open')
      .count();
    if (hasOpenShift > 0) {
      throw new Error('Cannot deactivate a register with an open shift');
    }
  }
  const now = new Date().toISOString();
  const next: CashRegister = {
    ...existing,
    code: (updates.code ?? existing.code).trim().toUpperCase(),
    name: (updates.name ?? existing.name).trim(),
    nameAr: (updates.nameAr ?? existing.nameAr).trim(),
    nameFr: (updates.nameFr ?? existing.nameFr).trim(),
    isActive: updates.isActive ?? existing.isActive,
    syncVersion: (existing.syncVersion || 1) + 1,
    updatedAt: now,
  };
  await db.cashRegisters.put(next);
  await recordAudit({
    user: actor.user,
    action: 'REGISTER_UPDATE',
    entity: 'CashRegister',
    entityId: next.id,
    previousValue: { name: existing.name, isActive: existing.isActive },
    newValue: { name: next.name, isActive: next.isActive },
  });
  return next;
}

export async function openCashShift(
  actor: AuthSession,
  input: { cashRegisterId: string; openingCashMinor: number; notes?: string }
): Promise<CashShift> {
  assertPermission(actor.user, actor.role, PERMISSIONS.POS_SELL);
  if (input.openingCashMinor < 0) {
    throw new Error('Opening cash cannot be negative');
  }
  const openExisting = await db.cashShifts
    .where('cashRegisterId')
    .equals(input.cashRegisterId)
    .filter((s) => s.status === 'open')
    .first();
  if (openExisting) {
    throw new Error('This cash register already has an open shift');
  }
  const now = new Date().toISOString();
  const shiftNumber = await nextDocNumber(db.cashShifts, 'shiftNumber', `SHF-${now.slice(0, 7).replace('-', '')}-`, 3);
  const shift: CashShift = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('shf'),
    shiftNumber,
    cashRegisterId: input.cashRegisterId,
    cashierId: actor.user.id,
    cashierName: actor.user.fullName,
    openedAt: now,
    status: 'open',
    openingCashMinor: input.openingCashMinor,
    expectedClosingMinor: input.openingCashMinor,
    notes: input.notes,
  };

  await db.transaction('rw', [db.cashShifts, db.cashRegisters, db.cashMovements, db.auditLogs], async () => {
    const reg = await db.cashRegisters.get(input.cashRegisterId);
    if (!reg || !reg.isActive) throw new Error('Active cash register not found');
    const prevRegBal = reg.currentBalanceMinor;
    await db.cashShifts.add(shift);
    await db.cashRegisters.update(input.cashRegisterId, {
      currentBalanceMinor: input.openingCashMinor,
      updatedAt: now,
    });
    if (prevRegBal !== input.openingCashMinor) {
      await db.cashMovements.add({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('cm'),
        cashRegisterId: input.cashRegisterId,
        shiftId: shift.id,
        movementType: 'shift_correction',
        amountMinor: Math.abs(input.openingCashMinor - prevRegBal),
        balanceAfterMinor: input.openingCashMinor,
        notes: `تسوية رصيد قبل فتح الوردية (كان ${(prevRegBal / 100).toFixed(2)})`,
        userId: actor.user.id,
      });
    }
    await db.cashMovements.add({
      ...makeSyncMeta('store_main', 'branch_main', now),
      id: randomId('cm'),
      cashRegisterId: input.cashRegisterId,
      shiftId: shift.id,
      movementType: 'opening',
      amountMinor: input.openingCashMinor,
      balanceAfterMinor: input.openingCashMinor,
      notes: 'افتتاح وردية صندوق',
      userId: actor.user.id,
    });
    await recordAudit({
      user: actor.user,
      action: 'SHIFT_OPEN',
      entity: 'CashShift',
      entityId: shift.id,
      previousValue: { registerBalanceMinor: prevRegBal },
      newValue: { openingCashMinor: input.openingCashMinor },
    });
  });

  return shift;
}

export async function closeCashShift(
  actor: AuthSession,
  input: { shiftId: string; actualClosingMinor: number; notes?: string }
): Promise<CashShift> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CASH_CLOSE_SHIFT);
  if (input.actualClosingMinor < 0) {
    throw new Error('Actual closing cash cannot be negative');
  }
  const now = new Date().toISOString();
  const shift = await db.cashShifts.get(input.shiftId);
  if (!shift || shift.status !== 'open') {
    throw new Error('Shift not found or already closed');
  }
  const varianceMinor = input.actualClosingMinor - shift.expectedClosingMinor;

  await db.transaction('rw', [db.cashShifts, db.cashRegisters, db.cashMovements, db.auditLogs], async () => {
    await db.cashShifts.update(shift.id, {
      status: 'closed',
      closedAt: now,
      actualClosingMinor: input.actualClosingMinor,
      varianceMinor,
      notes: input.notes || shift.notes,
      updatedAt: now,
    });
    await db.cashRegisters.update(shift.cashRegisterId, {
      currentBalanceMinor: input.actualClosingMinor,
      updatedAt: now,
    });
    if (varianceMinor !== 0) {
      await db.cashMovements.add({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('cm'),
        cashRegisterId: shift.cashRegisterId,
        shiftId: shift.id,
        movementType: 'shift_correction',
        amountMinor: Math.abs(varianceMinor),
        balanceAfterMinor: input.actualClosingMinor,
        notes: `${varianceMinor > 0 ? 'فائض' : 'عجز'} إغلاق وردية ${shift.shiftNumber} (${(varianceMinor / 100).toFixed(2)})`,
        userId: actor.user.id,
      });
    }
    await recordAudit({
      user: actor.user,
      action: 'SHIFT_CLOSE',
      entity: 'CashShift',
      entityId: shift.id,
      newValue: {
        expectedClosingMinor: shift.expectedClosingMinor,
        actualClosingMinor: input.actualClosingMinor,
        varianceMinor,
      },
    });
  });

  return (await db.cashShifts.get(shift.id))!;
}

/**
 * Closed shifts can never be silently edited; authorized correction adds an audited record.
 */
export async function correctClosedShift(
  actor: AuthSession,
  input: { shiftId: string; correctedActualMinor: number; reason: string }
): Promise<CashShift> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CASH_REOPEN_AUDIT);
  if (!input.reason.trim()) throw new Error('Correction reason is required');

  const shift = await db.cashShifts.get(input.shiftId);
  if (!shift || shift.status !== 'closed') {
    throw new Error('Only closed shifts can receive an audited correction');
  }

  const now = new Date().toISOString();
  const prevActual = shift.actualClosingMinor ?? shift.expectedClosingMinor;
  const delta = input.correctedActualMinor - prevActual;
  const newVariance = input.correctedActualMinor - shift.expectedClosingMinor;

  await db.transaction('rw', [db.cashShifts, db.cashRegisters, db.cashMovements, db.auditLogs], async () => {
    await db.cashShifts.update(shift.id, {
      actualClosingMinor: input.correctedActualMinor,
      varianceMinor: newVariance,
      correctionNotes: input.reason,
      correctedBy: actor.user.id,
      updatedAt: now,
    });
    const reg = await db.cashRegisters.get(shift.cashRegisterId);
    if (reg) {
      const nextBal = reg.currentBalanceMinor + delta;
      await db.cashRegisters.update(reg.id, { currentBalanceMinor: nextBal, updatedAt: now });
      await db.cashMovements.add({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('cm'),
        cashRegisterId: reg.id,
        shiftId: shift.id,
        movementType: 'shift_correction',
        amountMinor: delta,
        balanceAfterMinor: nextBal,
        notes: `تصحيح موثق للوردية ${shift.shiftNumber}: ${input.reason}`,
        userId: actor.user.id,
      });
    }
    await recordAudit({
      user: actor.user,
      action: 'SHIFT_AUDITED_CORRECTION',
      entity: 'CashShift',
      entityId: shift.id,
      previousValue: { actualClosingMinor: prevActual },
      newValue: { actualClosingMinor: input.correctedActualMinor },
      reason: input.reason,
    });
  });

  return (await db.cashShifts.get(shift.id))!;
}

export async function recordCashDepositOrWithdrawal(
  actor: AuthSession,
  input: {
    cashRegisterId: string;
    type: 'deposit_in' | 'withdrawal_out';
    amountMinor: number;
    notes: string;
    shiftId?: string;
  }
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CASH_MANAGE);
  if (input.amountMinor <= 0) throw new Error('Amount must be positive');

  await db.transaction('rw', [db.stores, db.cashRegisters, db.cashShifts, db.cashMovements, db.journalEntries, db.auditLogs], async () => {
    const now = new Date().toISOString();
    const store = await db.stores.get('store_main');
    const reg = await db.cashRegisters.get(input.cashRegisterId);
    if (!reg) throw new Error('Cash register not found');

    const signed = input.type === 'deposit_in' ? input.amountMinor : -input.amountMinor;
    const nextBal = reg.currentBalanceMinor + signed;
    if (nextBal < 0) throw new Error('Insufficient cash register balance');

    const openShift = input.shiftId
      ? await db.cashShifts.get(input.shiftId)
      : await db.cashShifts
          .where('cashRegisterId')
          .equals(reg.id)
          .filter((s) => s.status === 'open')
          .first();
    const resolvedShiftId = openShift?.status === 'open' ? openShift.id : input.shiftId;

    await db.cashRegisters.update(reg.id, { currentBalanceMinor: nextBal, updatedAt: now });
    const cmId = randomId('cm');
    await db.cashMovements.add({
      ...makeSyncMeta('store_main', 'branch_main', now),
      id: cmId,
      cashRegisterId: reg.id,
      shiftId: resolvedShiftId,
      movementType: input.type,
      amountMinor: input.amountMinor,
      balanceAfterMinor: nextBal,
      notes: input.notes,
      userId: actor.user.id,
    });

    if (openShift && openShift.status === 'open') {
      await db.cashShifts.update(openShift.id, {
        expectedClosingMinor: openShift.expectedClosingMinor + signed,
        updatedAt: now,
      });
    }

    if (store?.enableDoubleEntry) {
      const lines: JournalEntry['lines'] =
        input.type === 'deposit_in'
          ? [
              { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: input.amountMinor, creditMinor: 0 },
              { accountCode: '3000', accountName: 'رأس المال والتمويل', debitMinor: 0, creditMinor: input.amountMinor },
            ]
          : [
              { accountCode: '3100', accountName: 'مسحوبات الشركاء / المالك', debitMinor: input.amountMinor, creditMinor: 0 },
              { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: input.amountMinor },
            ];
      await db.journalEntries.add({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('je'),
        entryNumber: `JE-CSH-${cmId.slice(-6).toUpperCase()}`,
        entryDate: now.slice(0, 10),
        referenceType: 'cash_movement',
        referenceId: cmId,
        description: `${input.type === 'deposit_in' ? 'إيداع نقدي' : 'سحب نقدي'}: ${input.notes}`,
        lines,
        totalDebitMinor: input.amountMinor,
        totalCreditMinor: input.amountMinor,
        createdBy: actor.user.id,
      });
    }

    await recordAudit({
      user: actor.user,
      action: input.type === 'deposit_in' ? 'CASH_DEPOSIT' : 'CASH_WITHDRAWAL',
      entity: 'CashRegister',
      entityId: reg.id,
      newValue: { amountMinor: input.amountMinor, balanceAfterMinor: nextBal },
      reason: input.notes,
    });
  });
}

export async function transferBetweenRegisters(
  actor: AuthSession,
  input: { fromRegisterId: string; toRegisterId: string; amountMinor: number; notes: string }
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.CASH_MANAGE);
  if (input.fromRegisterId === input.toRegisterId) throw new Error('Source and target registers must differ');
  if (input.amountMinor <= 0) throw new Error('Amount must be positive');

  await db.transaction('rw', [db.cashRegisters, db.cashShifts, db.cashMovements, db.auditLogs], async () => {
    const now = new Date().toISOString();
    const from = await db.cashRegisters.get(input.fromRegisterId);
    const to = await db.cashRegisters.get(input.toRegisterId);
    if (!from || !to) throw new Error('Register not found');
    if (from.currentBalanceMinor < input.amountMinor) throw new Error('Insufficient source balance');

    const fromShift = await db.cashShifts
      .where('cashRegisterId')
      .equals(from.id)
      .filter((s) => s.status === 'open')
      .first();
    const toShift = await db.cashShifts
      .where('cashRegisterId')
      .equals(to.id)
      .filter((s) => s.status === 'open')
      .first();

    const fromNext = from.currentBalanceMinor - input.amountMinor;
    const toNext = to.currentBalanceMinor + input.amountMinor;
    await db.cashRegisters.update(from.id, { currentBalanceMinor: fromNext, updatedAt: now });
    await db.cashRegisters.update(to.id, { currentBalanceMinor: toNext, updatedAt: now });

    if (fromShift) {
      await db.cashShifts.update(fromShift.id, {
        expectedClosingMinor: fromShift.expectedClosingMinor - input.amountMinor,
        updatedAt: now,
      });
    }
    if (toShift) {
      await db.cashShifts.update(toShift.id, {
        expectedClosingMinor: toShift.expectedClosingMinor + input.amountMinor,
        updatedAt: now,
      });
    }

    await db.cashMovements.bulkAdd([
      {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('cm'),
        cashRegisterId: from.id,
        shiftId: fromShift?.id,
        movementType: 'transfer_out',
        amountMinor: input.amountMinor,
        balanceAfterMinor: fromNext,
        notes: `تحويل إلى ${to.nameAr}: ${input.notes}`,
        userId: actor.user.id,
      },
      {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('cm'),
        cashRegisterId: to.id,
        shiftId: toShift?.id,
        movementType: 'transfer_in',
        amountMinor: input.amountMinor,
        balanceAfterMinor: toNext,
        notes: `تحويل وارد من ${from.nameAr}: ${input.notes}`,
        userId: actor.user.id,
      },
    ]);

    await recordAudit({
      user: actor.user,
      action: 'CASH_TRANSFER',
      entity: 'CashRegister',
      entityId: `${from.id}->${to.id}`,
      newValue: { amountMinor: input.amountMinor },
      reason: input.notes,
    });
  });
}

function addRecurrenceInterval(dateStr: string, interval: 'weekly' | 'monthly' | 'yearly' = 'monthly'): string {
  const d = new Date(dateStr || new Date().toISOString().slice(0, 10));
  if (interval === 'weekly') d.setDate(d.getDate() + 7);
  else if (interval === 'yearly') d.setFullYear(d.getFullYear() + 1);
  else d.setMonth(d.getMonth() + 1);
  return d.toISOString().slice(0, 10);
}

export async function recordExpense(
  actor: AuthSession,
  input: {
    categoryId: string;
    amountMinor: number;
    expenseDate: string;
    paymentMethod: PaymentMethod;
    cashRegisterId?: string;
    shiftId?: string;
    description: string;
    isRecurring?: boolean;
    recurrenceInterval?: 'weekly' | 'monthly' | 'yearly';
    nextDueDate?: string;
  }
): Promise<Expense> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EXPENSES_MANAGE);
  if (input.amountMinor <= 0) throw new Error('Expense amount must be positive');

  return await db.transaction(
    'rw',
    [db.stores, db.expenses, db.cashRegisters, db.cashShifts, db.cashMovements, db.journalEntries, db.auditLogs],
    async () => {
      const now = new Date().toISOString();
      const store = await db.stores.get('store_main');
      const expenseNumber = await nextDocNumber(db.expenses, 'expenseNumber', `EXP-${now.slice(0, 4)}-`, 3);
      const interval = input.recurrenceInterval || 'monthly';
      const nextDueDate = input.isRecurring
        ? input.nextDueDate || addRecurrenceInterval(input.expenseDate, interval)
        : undefined;

      let resolvedShiftId = input.shiftId;
      const expId = randomId('exp');

      if (input.paymentMethod === 'cash' && input.cashRegisterId) {
        const reg = await db.cashRegisters.get(input.cashRegisterId);
        if (!reg) throw new Error('Cash register not found');
        const nextBal = reg.currentBalanceMinor - input.amountMinor;
        if (nextBal < 0) throw new Error('Insufficient register cash for expense');

        const openShift = input.shiftId
          ? await db.cashShifts.get(input.shiftId)
          : await db.cashShifts
              .where('cashRegisterId')
              .equals(reg.id)
              .filter((s) => s.status === 'open')
              .first();
        resolvedShiftId = openShift?.status === 'open' ? openShift.id : input.shiftId;

        await db.cashRegisters.update(reg.id, { currentBalanceMinor: nextBal, updatedAt: now });
        await db.cashMovements.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('cm'),
          cashRegisterId: reg.id,
          shiftId: resolvedShiftId,
          movementType: 'expense_out',
          amountMinor: input.amountMinor,
          balanceAfterMinor: nextBal,
          referenceType: 'expense',
          referenceId: expId,
          notes: `مصروف: ${input.description}`,
          userId: actor.user.id,
        });
        if (openShift && openShift.status === 'open') {
          await db.cashShifts.update(openShift.id, {
            expectedClosingMinor: openShift.expectedClosingMinor - input.amountMinor,
            updatedAt: now,
          });
        }
      }

      const exp: Expense = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: expId,
        expenseNumber,
        categoryId: input.categoryId,
        amountMinor: input.amountMinor,
        expenseDate: input.expenseDate,
        paymentMethod: input.paymentMethod,
        cashRegisterId: input.cashRegisterId,
        shiftId: resolvedShiftId,
        description: input.description.trim(),
        isRecurring: Boolean(input.isRecurring),
        recurrenceInterval: input.isRecurring ? interval : undefined,
        nextDueDate,
        approvalStatus: 'approved',
        recordedBy: actor.user.id,
      };
      await db.expenses.add(exp);

      if (store?.enableDoubleEntry) {
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-${expenseNumber}`,
          entryDate: input.expenseDate || now.slice(0, 10),
          referenceType: 'expense',
          referenceId: exp.id,
          description: `مصروف: ${exp.description}`,
          lines: [
            { accountCode: '6000', accountName: 'مصروفات تشغيلية', debitMinor: input.amountMinor, creditMinor: 0 },
            { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: input.amountMinor },
          ],
          totalDebitMinor: input.amountMinor,
          totalCreditMinor: input.amountMinor,
          createdBy: actor.user.id,
        });
      }

      await recordAudit({
        user: actor.user,
        action: 'EXPENSE_CREATE',
        entity: 'Expense',
        entityId: exp.id,
        newValue: { expenseNumber: exp.expenseNumber, amountMinor: exp.amountMinor },
        reason: exp.description,
      });

      return exp;
    }
  );
}

export async function postRecurringExpenseDue(
  actor: AuthSession,
  templateExpenseId: string,
  cashRegisterId?: string
): Promise<Expense> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EXPENSES_MANAGE);
  const template = await db.expenses.get(templateExpenseId);
  if (!template || !template.isRecurring) {
    throw new Error('Recurring expense template not found');
  }
  const today = new Date().toISOString().slice(0, 10);
  const created = await recordExpense(actor, {
    categoryId: template.categoryId,
    amountMinor: template.amountMinor,
    expenseDate: today,
    paymentMethod: template.paymentMethod,
    cashRegisterId: cashRegisterId || template.cashRegisterId,
    description: template.description,
    isRecurring: true,
    recurrenceInterval: template.recurrenceInterval || 'monthly',
  });
  await db.expenses.update(template.id, {
    isRecurring: false,
    nextDueDate: undefined,
    updatedAt: new Date().toISOString(),
  });
  return created;
}

export async function updateExpense(
  actor: AuthSession,
  expenseId: string,
  updates: {
    categoryId: string;
    expenseDate: string;
    description: string;
    isRecurring?: boolean;
    recurrenceInterval?: 'weekly' | 'monthly' | 'yearly';
  }
): Promise<Expense> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EXPENSES_MANAGE);
  const existing = await db.expenses.get(expenseId);
  if (!existing) throw new Error('Expense record not found');
  if (existing.approvalStatus === 'rejected') {
    throw new Error('Cannot edit a voided/rejected expense');
  }
  const now = new Date().toISOString();
  const interval = updates.recurrenceInterval || existing.recurrenceInterval || 'monthly';
  const nextDueDate = updates.isRecurring
    ? existing.nextDueDate || addRecurrenceInterval(updates.expenseDate, interval)
    : undefined;

  const updated: Expense = {
    ...existing,
    categoryId: updates.categoryId,
    expenseDate: updates.expenseDate,
    description: updates.description.trim(),
    isRecurring: Boolean(updates.isRecurring),
    recurrenceInterval: updates.isRecurring ? interval : undefined,
    nextDueDate,
    syncVersion: (existing.syncVersion || 1) + 1,
    updatedAt: now,
  };
  await db.expenses.put(updated);
  await recordAudit({
    user: actor.user,
    action: 'EXPENSE_UPDATE',
    entity: 'Expense',
    entityId: updated.id,
    previousValue: { categoryId: existing.categoryId, description: existing.description },
    newValue: { categoryId: updated.categoryId, description: updated.description },
  });
  return updated;
}

/**
 * Reverses an approved expense cleanly (restoring register/shift cash + posting a balancing journal reversal)
 * instead of silently destroying financial ledger history.
 */
export async function voidOrDeleteExpense(
  actor: AuthSession,
  expenseId: string,
  reason: string
): Promise<'reversed' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EXPENSES_MANAGE);
  const existing = await db.expenses.get(expenseId);
  if (!existing) throw new Error('Expense record not found');
  if (existing.approvalStatus === 'rejected') {
    throw new Error('Expense has already been voided/reversed');
  }

  if (existing.approvalStatus === 'pending') {
    await db.expenses.delete(expenseId);
    await recordAudit({
      user: actor.user,
      action: 'EXPENSE_DELETE',
      entity: 'Expense',
      entityId: expenseId,
      previousValue: { expenseNumber: existing.expenseNumber, amountMinor: existing.amountMinor },
      reason,
    });
    return 'deleted';
  }

  await db.transaction(
    'rw',
    [db.stores, db.expenses, db.cashRegisters, db.cashShifts, db.cashMovements, db.journalEntries, db.auditLogs],
    async () => {
      const now = new Date().toISOString();
      const store = await db.stores.get('store_main');

      if (existing.paymentMethod === 'cash' && existing.cashRegisterId) {
        const reg = await db.cashRegisters.get(existing.cashRegisterId);
        if (reg) {
          const nextBal = reg.currentBalanceMinor + existing.amountMinor;
          await db.cashRegisters.update(reg.id, { currentBalanceMinor: nextBal, updatedAt: now });
          const targetShift = existing.shiftId ? await db.cashShifts.get(existing.shiftId) : undefined;
          const activeShiftId = targetShift?.status === 'open' ? targetShift.id : undefined;

          await db.cashMovements.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('cm'),
            cashRegisterId: reg.id,
            shiftId: activeShiftId,
            movementType: 'deposit_in',
            amountMinor: existing.amountMinor,
            balanceAfterMinor: nextBal,
            referenceType: 'expense',
            referenceId: existing.id,
            notes: `عكس مصروف ملغى ${existing.expenseNumber}: ${reason || existing.description}`,
            userId: actor.user.id,
          });
          if (targetShift && targetShift.status === 'open') {
            await db.cashShifts.update(targetShift.id, {
              expectedClosingMinor: targetShift.expectedClosingMinor + existing.amountMinor,
              updatedAt: now,
            });
          }
        }
      }

      if (store?.enableDoubleEntry) {
        await db.journalEntries.add({
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('je'),
          entryNumber: `JE-REV-${existing.expenseNumber}`,
          entryDate: now.slice(0, 10),
          referenceType: 'expense',
          referenceId: existing.id,
          description: `عكس قيد مصروف ملغى ${existing.expenseNumber}`,
          lines: [
            { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: existing.amountMinor, creditMinor: 0 },
            { accountCode: '6000', accountName: 'مصروفات تشغيلية', debitMinor: 0, creditMinor: existing.amountMinor },
          ],
          totalDebitMinor: existing.amountMinor,
          totalCreditMinor: existing.amountMinor,
          createdBy: actor.user.id,
        });
      }

      await db.expenses.update(existing.id, {
        approvalStatus: 'rejected',
        isRecurring: false,
        nextDueDate: undefined,
        description: `${existing.description} [VOID: ${reason || 'Cancelled'}]`,
        syncVersion: (existing.syncVersion || 1) + 1,
        updatedAt: now,
      });

      await recordAudit({
        user: actor.user,
        action: 'EXPENSE_VOID',
        entity: 'Expense',
        entityId: existing.id,
        previousValue: { approvalStatus: existing.approvalStatus, amountMinor: existing.amountMinor },
        newValue: { approvalStatus: 'rejected' },
        reason,
      });
    }
  );
  return 'reversed';
}

export async function saveExpenseCategory(
  actor: AuthSession,
  input: Partial<ExpenseCategory> & { name: string; nameAr: string }
): Promise<ExpenseCategory> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EXPENSES_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.expenseCategories.get(input.id) : undefined;
  const rec: ExpenseCategory = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('expc'),
    name: input.name.trim(),
    nameAr: input.nameAr.trim(),
    nameFr: (input.nameFr ?? existing?.nameFr ?? input.name).trim(),
    monthlyBudgetMinor: Math.max(0, input.monthlyBudgetMinor ?? existing?.monthlyBudgetMinor ?? 0),
    isSystem: existing?.isSystem ?? false,
    updatedAt: now,
  };
  await db.expenseCategories.put(rec);
  await recordAudit({
    user: actor.user,
    action: existing ? 'EXPENSE_CATEGORY_UPDATE' : 'EXPENSE_CATEGORY_CREATE',
    entity: 'ExpenseCategory',
    entityId: rec.id,
    newValue: { name: rec.name, monthlyBudgetMinor: rec.monthlyBudgetMinor },
  });
  return rec;
}

export async function deleteExpenseCategory(actor: AuthSession, categoryId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EXPENSES_MANAGE);
  const cat = await db.expenseCategories.get(categoryId);
  if (!cat) throw new Error('Expense category not found');
  if (cat.isSystem) throw new Error('Cannot delete system expense category');
  const refs = await db.expenses.where('categoryId').equals(categoryId).count();
  if (refs > 0) throw new Error('Cannot delete expense category referenced by recorded expenses');
  await db.expenseCategories.delete(categoryId);
  await recordAudit({
    user: actor.user,
    action: 'EXPENSE_CATEGORY_DELETE',
    entity: 'ExpenseCategory',
    entityId: categoryId,
    previousValue: { name: cat.name },
  });
}


