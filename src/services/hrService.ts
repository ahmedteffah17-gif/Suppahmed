import { randomId } from '../db/crypto';
import { db, makeSyncMeta, nextDocNumber } from '../db/dexieDb';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type { AttendanceRecord, Employee, Expense, SalaryAdvance } from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';

export async function recordAttendance(
  actor: AuthSession,
  input: {
    employeeId: string;
    date?: string;
    action: 'check_in' | 'check_out' | 'mark_absent' | 'mark_leave';
    notes?: string;
  }
): Promise<AttendanceRecord> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  const emp = await db.employees.get(input.employeeId);
  if (!emp) throw new Error('Employee not found');

  const now = new Date().toISOString();
  const date = input.date || now.slice(0, 10);
  const existing = await db.attendance
    .where('employeeId')
    .equals(input.employeeId)
    .filter((a) => a.date === date)
    .first();

  if (input.action === 'check_out') {
    if (!existing) throw new Error('No check-in record found for today');
    const updated: AttendanceRecord = {
      ...existing,
      checkOut: now,
      notes: input.notes ?? existing.notes,
      syncVersion: (existing.syncVersion || 1) + 1,
      updatedAt: now,
    };
    await db.attendance.put(updated);
    return updated;
  }

  const status: AttendanceRecord['status'] =
    input.action === 'mark_absent'
      ? 'absent'
      : input.action === 'mark_leave'
      ? 'leave'
      : now.slice(11, 16) > '09:00'
      ? 'late'
      : 'present';

  const record: AttendanceRecord = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    id: existing?.id || randomId('attd'),
    employeeId: input.employeeId,
    date,
    checkIn: existing?.checkIn || now,
    checkOut: existing?.checkOut,
    status,
    notes: input.notes ?? existing?.notes,
    syncVersion: (existing?.syncVersion || 0) + 1,
    updatedAt: now,
  };
  await db.attendance.put(record);
  await recordAudit({
    user: actor.user,
    action: 'ATTENDANCE_RECORD',
    entity: 'AttendanceRecord',
    entityId: record.id,
    newValue: { employeeId: emp.id, date, status },
  });
  return record;
}

export async function recordSalaryOrAdvance(
  actor: AuthSession,
  input: {
    employeeId: string;
    amountMinor: number;
    type: SalaryAdvance['type'];
    date?: string;
    cashRegisterId?: string;
    notes?: string;
  }
): Promise<SalaryAdvance> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  if (input.amountMinor <= 0) throw new Error('Amount must be positive');

  return await db.transaction(
    'rw',
    [db.stores, db.employees, db.salaryAdvances, db.cashRegisters, db.cashShifts, db.cashMovements, db.expenses, db.expenseCategories, db.journalEntries, db.auditLogs],
    async () => {
      const now = new Date().toISOString();
      const date = input.date || now.slice(0, 10);
      const store = await db.stores.get('store_main');
      const emp = await db.employees.get(input.employeeId);
      if (!emp) throw new Error('Employee not found');

      const rec: SalaryAdvance = {
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('sal'),
        employeeId: emp.id,
        amountMinor: input.amountMinor,
        date,
        type: input.type,
        notes: input.notes?.trim() || `${input.type} — ${emp.fullName}`,
        cashRegisterId: input.cashRegisterId,
        recordedBy: actor.user.id,
      };
      await db.salaryAdvances.add(rec);

      // Payouts (salary, advance, bonus) deduct from cash register when specified and post to salary expense
      if (input.type !== 'deduction') {
        let resolvedShiftId: string | undefined;
        if (input.cashRegisterId) {
          const reg = await db.cashRegisters.get(input.cashRegisterId);
          if (!reg) throw new Error('Cash register not found');
          const nextBal = reg.currentBalanceMinor - input.amountMinor;
          if (nextBal < 0) throw new Error('Insufficient cash balance for payroll disbursement');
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
            movementType: 'expense_out',
            amountMinor: input.amountMinor,
            balanceAfterMinor: nextBal,
            referenceType: 'payroll',
            referenceId: rec.id,
            notes: `صرف ${input.type === 'advance' ? 'تسبيق' : input.type === 'bonus' ? 'مكافأة' : 'راتب'}: ${emp.fullName}`,
            userId: actor.user.id,
          });
          if (openShift) {
            await db.cashShifts.update(openShift.id, {
              expectedClosingMinor: openShift.expectedClosingMinor - input.amountMinor,
              updatedAt: now,
            });
          }
        }

        // Link to expense ledger (exp_salary if exists, else first available category)
        const salaryCat = (await db.expenseCategories.get('exp_salary')) || (await db.expenseCategories.toCollection().first());
        const expNumber = await nextDocNumber(db.expenses, 'expenseNumber', `PAYROLL-${now.slice(0, 4)}-`, 3);
        if (salaryCat) {
          const exp: Expense = {
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('exp'),
            expenseNumber: expNumber,
            categoryId: salaryCat.id,
            amountMinor: input.amountMinor,
            expenseDate: date,
            paymentMethod: input.cashRegisterId ? 'cash' : 'transfer',
            cashRegisterId: input.cashRegisterId,
            shiftId: resolvedShiftId,
            description: `${emp.fullName}: ${rec.notes}`,
            isRecurring: false,
            approvalStatus: 'approved',
            recordedBy: actor.user.id,
          };
          await db.expenses.add(exp);
        }

        if (store?.enableDoubleEntry) {
          await db.journalEntries.add({
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('je'),
            entryNumber: `JE-${expNumber}`,
            entryDate: date,
            referenceType: 'payroll',
            referenceId: rec.id,
            description: `صرف مستحقات الموظف ${emp.fullName}`,
            lines: [
              { accountCode: '6100', accountName: 'أجور ومرتبات الموظفين', debitMinor: input.amountMinor, creditMinor: 0 },
              { accountCode: '1010', accountName: 'النقدية والبنك', debitMinor: 0, creditMinor: input.amountMinor },
            ],
            totalDebitMinor: input.amountMinor,
            totalCreditMinor: input.amountMinor,
            createdBy: actor.user.id,
          });
        }
      }

      await recordAudit({
        user: actor.user,
        action: 'PAYROLL_DISBURSE',
        entity: 'SalaryAdvance',
        entityId: rec.id,
        newValue: { employee: emp.fullName, type: input.type, amountMinor: input.amountMinor },
        reason: rec.notes,
      });

      return rec;
    }
  );
}

export async function saveEmployee(
  actor: AuthSession,
  input: Partial<Employee> & { fullName: string; phone: string; position: string; startDate: string; salaryMinor: number }
): Promise<Employee> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  if (!Number.isFinite(input.salaryMinor) || input.salaryMinor < 0) {
    throw new Error('Salary must be non-negative');
  }
  const now = new Date().toISOString();
  const existing = input.id ? await db.employees.get(input.id) : undefined;
  const emp: Employee = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('emp'),
    fullName: input.fullName.trim(),
    phone: input.phone.trim(),
    address: (input.address ?? existing?.address ?? '').trim(),
    position: input.position.trim(),
    startDate: input.startDate || existing?.startDate || now.slice(0, 10),
    salaryMinor: Math.round(input.salaryMinor),
    status: input.status ?? existing?.status ?? 'active',
    notes: (input.notes ?? existing?.notes ?? '').trim(),
    syncVersion: (existing?.syncVersion || 0) + 1,
    updatedAt: now,
  };
  await db.employees.put(emp);
  await recordAudit({
    user: actor.user,
    action: existing ? 'EMPLOYEE_UPDATE' : 'EMPLOYEE_CREATE',
    entity: 'Employee',
    entityId: emp.id,
    newValue: { fullName: emp.fullName, position: emp.position, status: emp.status },
  });
  return emp;
}

export async function archiveOrDeleteEmployee(
  actor: AuthSession,
  employeeId: string
): Promise<'archived' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  const emp = await db.employees.get(employeeId);
  if (!emp) throw new Error('Employee not found');
  if (emp.userId === actor.user.id) {
    throw new Error('Cannot terminate or delete your own active employee profile');
  }

  const attRefs = await db.attendance.where('employeeId').equals(employeeId).count();
  const salRefs = await db.salaryAdvances.where('employeeId').equals(employeeId).count();

  if (attRefs > 0 || salRefs > 0 || emp.userId) {
    await db.transaction('rw', [db.employees, db.users, db.auditLogs], async () => {
      const now = new Date().toISOString();
      await db.employees.update(employeeId, { status: 'terminated', updatedAt: now });
      if (emp.userId) {
        await db.users.update(emp.userId, { isActive: false, updatedAt: now });
      }
      await recordAudit({
        user: actor.user,
        action: 'EMPLOYEE_TERMINATE',
        entity: 'Employee',
        entityId: employeeId,
        reason: 'Employee has payroll/attendance history or user login; terminated/archived safely.',
      });
    });
    return 'archived';
  }

  await db.employees.delete(employeeId);
  await recordAudit({
    user: actor.user,
    action: 'EMPLOYEE_DELETE',
    entity: 'Employee',
    entityId: employeeId,
    previousValue: { fullName: emp.fullName },
  });
  return 'deleted';
}

export async function restoreEmployee(actor: AuthSession, employeeId: string): Promise<Employee> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  const emp = await db.employees.get(employeeId);
  if (!emp) throw new Error('Employee not found');
  const now = new Date().toISOString();
  await db.transaction('rw', [db.employees, db.users, db.auditLogs], async () => {
    await db.employees.update(employeeId, {
      status: 'active',
      syncVersion: (emp.syncVersion || 1) + 1,
      updatedAt: now,
    });
    if (emp.userId) {
      await db.users.update(emp.userId, { isActive: true, updatedAt: now });
    }
    await recordAudit({
      user: actor.user,
      action: 'EMPLOYEE_RESTORE',
      entity: 'Employee',
      entityId: employeeId,
      newValue: { status: 'active' },
    });
  });
  return (await db.employees.get(employeeId))!;
}

