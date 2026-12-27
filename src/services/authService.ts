import { generateSalt, hashPassword, randomId, verifyPassword } from '../db/crypto';
import { db, makeSyncMeta } from '../db/dexieDb';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type { Role, User } from '../domain/types';
import { recordAudit } from './auditService';

export interface AuthSession {
  user: User;
  role: Role;
}

const MAX_LOGIN_FAILURES = 5;
const LOCKOUT_MS = 30_000;
const loginFailures = new Map<string, { count: number; lockedUntilMs: number }>();

export function resetLoginRateLimitForTests(): void {
  loginFailures.clear();
}

export async function authenticateUser(username: string, password: string): Promise<AuthSession> {
  const cleanUser = username.trim();
  const state = loginFailures.get(cleanUser);
  if (state && state.lockedUntilMs > Date.now()) {
    const secs = Math.ceil((state.lockedUntilMs - Date.now()) / 1000);
    throw new Error(`Account temporarily locked after repeated failures. Try again in ${secs}s.`);
  }

  const user = await db.users.where('username').equals(cleanUser).first();
  if (!user || !user.isActive) {
    const nextCount = (state?.count || 0) + 1;
    loginFailures.set(cleanUser, {
      count: nextCount,
      lockedUntilMs: nextCount >= MAX_LOGIN_FAILURES ? Date.now() + LOCKOUT_MS : 0,
    });
    await recordAudit({
      user: { id: user?.id || 'anonymous', username: cleanUser || 'anonymous', fullName: cleanUser || 'anonymous' },
      action: 'USER_LOGIN_FAILED',
      entity: 'User',
      entityId: user?.id || cleanUser || 'anonymous',
      reason: 'Invalid username or inactive account',
    });
    throw new Error('Invalid credentials or inactive account');
  }
  const ok = await verifyPassword(password, user.passwordSalt, user.passwordHash);
  if (!ok) {
    const nextCount = (state?.count || 0) + 1;
    loginFailures.set(cleanUser, {
      count: nextCount,
      lockedUntilMs: nextCount >= MAX_LOGIN_FAILURES ? Date.now() + LOCKOUT_MS : 0,
    });
    await recordAudit({
      user,
      action: 'USER_LOGIN_FAILED',
      entity: 'User',
      entityId: user.id,
      reason: `Wrong password attempt #${nextCount}`,
    });
    throw new Error('Invalid credentials or inactive account');
  }
  const role = await db.roles.get(user.roleId);
  if (!role) {
    throw new Error('User role configuration missing');
  }
  loginFailures.delete(cleanUser);
  const now = new Date().toISOString();
  await db.users.update(user.id, { lastLoginAt: now, updatedAt: now });
  await recordAudit({
    user,
    action: 'USER_LOGIN',
    entity: 'User',
    entityId: user.id,
  });
  return { user: { ...user, lastLoginAt: now }, role };
}

export async function createUserAccount(
  actor: AuthSession,
  input: {
    username: string;
    fullName: string;
    password: string;
    roleId: string;
    employeeId?: string;
  }
): Promise<User> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  const existing = await db.users.where('username').equals(input.username.trim()).first();
  if (existing) {
    throw new Error('Username already exists');
  }
  const salt = generateSalt();
  const passwordHash = await hashPassword(input.password, salt);
  const user: User = {
    ...makeSyncMeta(),
    id: randomId('usr'),
    username: input.username.trim(),
    fullName: input.fullName.trim(),
    roleId: input.roleId,
    employeeId: input.employeeId,
    passwordHash,
    passwordSalt: salt,
    isActive: true,
  };
  await db.users.add(user);
  await recordAudit({
    user: actor.user,
    action: 'USER_CREATE',
    entity: 'User',
    entityId: user.id,
    newValue: { username: user.username, roleId: user.roleId },
  });
  return user;
}

export async function changeUserPassword(
  actor: AuthSession,
  targetUserId: string,
  newPassword: string
): Promise<void> {
  if (actor.user.id !== targetUserId) {
    assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  }
  if (newPassword.length < 4) {
    throw new Error('Password must be at least 4 characters');
  }
  const target = await db.users.get(targetUserId);
  if (!target) throw new Error('User not found');
  const salt = generateSalt();
  const passwordHash = await hashPassword(newPassword, salt);
  await db.users.update(targetUserId, {
    passwordSalt: salt,
    passwordHash,
    updatedAt: new Date().toISOString(),
  });
  await recordAudit({
    user: actor.user,
    action: 'USER_PASSWORD_CHANGE',
    entity: 'User',
    entityId: targetUserId,
  });
}

export async function saveCustomRole(
  actor: AuthSession,
  role: Omit<Role, 'storeId' | 'branchId' | 'deviceId' | 'syncVersion' | 'createdAt' | 'updatedAt'>
): Promise<Role> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  const existing = await db.roles.get(role.id);
  const isOwnerRole = role.id === 'role_owner' || existing?.id === 'role_owner';
  const record: Role = {
    ...(existing || makeSyncMeta()),
    ...role,
    id: role.id || randomId('role'),
    permissions: isOwnerRole ? ['*', ...Array.from(new Set(role.permissions || []))] : role.permissions,
    isSystem: isOwnerRole ? true : Boolean(role.isSystem),
    syncVersion: (existing?.syncVersion || 0) + 1,
    updatedAt: new Date().toISOString(),
  };
  await db.roles.put(record);
  await recordAudit({
    user: actor.user,
    action: existing ? 'ROLE_UPDATE' : 'ROLE_CREATE',
    entity: 'Role',
    entityId: record.id,
    previousValue: existing?.permissions,
    newValue: record.permissions,
  });
  return record;
}

async function countOtherActiveSuperAdmins(excludeUserId: string): Promise<number> {
  const allRoles = await db.roles.toArray();
  const adminRoleIds = new Set(
    allRoles.filter((r) => r.id === 'role_owner' || r.permissions.includes('*')).map((r) => r.id)
  );
  const allUsers = await db.users.toArray();
  return allUsers.filter((u) => u.id !== excludeUserId && u.isActive && adminRoleIds.has(u.roleId)).length;
}

export async function toggleUserActive(
  actor: AuthSession,
  targetUserId: string,
  isActive: boolean
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  if (actor.user.id === targetUserId && !isActive) {
    throw new Error('Cannot deactivate your own active administrator account');
  }
  const target = await db.users.get(targetUserId);
  if (!target) throw new Error('User not found');
  if (!isActive) {
    if (target.id === 'user_admin' || target.id === 'usr_admin') {
      throw new Error('Cannot deactivate the primary Super Admin account');
    }
    const targetRole = await db.roles.get(target.roleId);
    if (targetRole && (targetRole.id === 'role_owner' || targetRole.permissions.includes('*'))) {
      const others = await countOtherActiveSuperAdmins(target.id);
      if (others === 0) {
        throw new Error('Cannot deactivate the last remaining active Super Admin account');
      }
    }
  }
  await db.users.update(targetUserId, {
    isActive,
    syncVersion: (target.syncVersion || 1) + 1,
    updatedAt: new Date().toISOString(),
  });
  await recordAudit({
    user: actor.user,
    action: isActive ? 'USER_ACTIVATE' : 'USER_DEACTIVATE',
    entity: 'User',
    entityId: targetUserId,
    previousValue: { isActive: target.isActive },
    newValue: { isActive },
  });
}

export async function updateUserRole(
  actor: AuthSession,
  targetUserId: string,
  roleId: string
): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  const target = await db.users.get(targetUserId);
  if (!target) throw new Error('User not found');
  const role = await db.roles.get(roleId);
  if (!role) throw new Error('Target role not found');
  const targetIsSuper = target.id === 'user_admin' || target.id === 'usr_admin';
  const nextIsSuper = role.id === 'role_owner' || role.permissions.includes('*');
  if (targetIsSuper && !nextIsSuper) {
    throw new Error('Cannot demote the primary Super Admin account');
  }
  const currentRole = await db.roles.get(target.roleId);
  const currentIsSuper = Boolean(currentRole && (currentRole.id === 'role_owner' || currentRole.permissions.includes('*')));
  if (currentIsSuper && !nextIsSuper) {
    const others = await countOtherActiveSuperAdmins(target.id);
    if (others === 0) {
      throw new Error('Cannot demote the last remaining active Super Admin account');
    }
  }
  await db.users.update(targetUserId, {
    roleId,
    syncVersion: (target.syncVersion || 1) + 1,
    updatedAt: new Date().toISOString(),
  });
  await recordAudit({
    user: actor.user,
    action: 'USER_ROLE_CHANGE',
    entity: 'User',
    entityId: targetUserId,
    previousValue: { roleId: target.roleId },
    newValue: { roleId },
  });
}

export async function deleteCustomRole(actor: AuthSession, roleId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.EMPLOYEES_MANAGE);
  const role = await db.roles.get(roleId);
  if (!role) throw new Error('Role not found');
  if (role.isSystem) throw new Error('System roles cannot be deleted');
  const assignedUsers = await db.users.where('roleId').equals(roleId).count();
  if (assignedUsers > 0) {
    throw new Error('Cannot delete role currently assigned to users');
  }
  await db.roles.delete(roleId);
  await recordAudit({
    user: actor.user,
    action: 'ROLE_DELETE',
    entity: 'Role',
    entityId: roleId,
    previousValue: { name: role.name },
  });
}


