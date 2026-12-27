import type { Role, User } from './types';

export const PERMISSIONS = {
  POS_SELL: 'pos.sell',
  POS_DISCOUNT: 'pos.discount',
  POS_OVERRIDE_EXPIRED: 'pos.override_expired',
  PRODUCTS_VIEW: 'products.view',
  PRODUCTS_MANAGE: 'products.manage',
  INVENTORY_VIEW: 'inventory.view',
  INVENTORY_ADJUST: 'inventory.adjust',
  PURCHASES_MANAGE: 'purchases.manage',
  SUPPLIERS_MANAGE: 'suppliers.manage',
  CUSTOMERS_MANAGE: 'customers.manage',
  DEBTS_SETTLE: 'debts.settle',
  CASH_MANAGE: 'cash.manage',
  CASH_CLOSE_SHIFT: 'cash.close_shift',
  CASH_REOPEN_AUDIT: 'cash.reopen_audit',
  EXPENSES_MANAGE: 'expenses.manage',
  RETURNS_PROCESS: 'returns.process',
  PROMOTIONS_MANAGE: 'promotions.manage',
  STOCKTAKE_MANAGE: 'stocktake.manage',
  ANALYTICS_VIEW: 'analytics.view',
  EMPLOYEES_MANAGE: 'employees.manage',
  SETTINGS_MANAGE: 'settings.manage',
  BACKUP_MANAGE: 'backup.manage',
  AUDIT_VIEW: 'audit.view',
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS: PermissionKey[] = Object.values(PERMISSIONS);

export class AuthorizationError extends Error {
  constructor(permission: string) {
    super(`Permission denied: ${permission}`);
    this.name = 'AuthorizationError';
  }
}

export function isSuperAdminRole(role: Role | null | undefined): boolean {
  if (!role) return false;
  return role.permissions.includes('*');
}

export function hasPermission(role: Role | null | undefined, permission: PermissionKey): boolean {
  if (!role) return false;
  return isSuperAdminRole(role) || role.permissions.includes(permission);
}

export function assertPermission(
  user: User | null | undefined,
  role: Role | null | undefined,
  permission: PermissionKey
): void {
  if (!user || !user.isActive) {
    throw new AuthorizationError('active_session_required');
  }
  if (!hasPermission(role, permission)) {
    throw new AuthorizationError(permission);
  }
}
