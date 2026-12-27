import { randomId } from '../db/crypto';
import { db } from '../db/dexieDb';
import type { AuditLog, User } from '../domain/types';

export interface AuditInput {
  user: Pick<User, 'id' | 'username' | 'fullName'> & Partial<Pick<User, 'storeId' | 'branchId'>>;
  action: string;
  entity: string;
  entityId: string;
  previousValue?: unknown;
  newValue?: unknown;
  reason?: string;
  reference?: string;
}

export async function recordAudit(input: AuditInput): Promise<AuditLog> {
  const entry: AuditLog = {
    id: randomId('aud'),
    storeId: input.user.storeId || 'store_main',
    branchId: input.user.branchId || 'branch_main',
    userId: input.user.id,
    username: input.user.username,
    action: input.action,
    entity: input.entity,
    entityId: input.entityId,
    previousValue: input.previousValue !== undefined ? JSON.stringify(input.previousValue) : undefined,
    newValue: input.newValue !== undefined ? JSON.stringify(input.newValue) : undefined,
    reason: input.reason,
    reference: input.reference,
    createdAt: new Date().toISOString(),
  };
  await db.auditLogs.add(entry);
  return entry;
}
