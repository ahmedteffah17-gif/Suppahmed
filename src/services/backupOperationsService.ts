import writeXlsxFile, { type Row, type Sheet } from 'write-excel-file/universal';
import { sha256Hex, randomId } from '../db/crypto';
import { CURRENT_SCHEMA_VERSION, db, makeSyncMeta } from '../db/dexieDb';
import { isSafeAttachmentDataUrl, isSafeImageDataUrl, safeJsonParse, sanitizeSpreadsheetCell } from '../db/sanitize';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type {
  Asset,
  AttachmentRecord,
  BackupRecord,
  HardwareConfig,
  MaintenanceRecord,
  Role,
  StoreProfile,
  TaskItem,
  User,
} from '../domain/types';
import { backupEnvelopeSchema } from '../domain/validation';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';

export interface BackupEnvelope {
  format: 'SUPERMARKET_OS_BACKUP';
  schemaVersion: number;
  exportedAt: string;
  checksumSha256: string;
  storeName: string;
  tables: Record<string, unknown[]>;
}

export async function createFullBackupEnvelope(actor: AuthSession, notes?: string): Promise<BackupEnvelope> {
  assertPermission(actor.user, actor.role, PERMISSIONS.BACKUP_MANAGE);
  const store = await db.stores.get('store_main');
  const tables: Record<string, unknown[]> = {};
  let recordCount = 0;

  for (const table of db.tables) {
    if (table.name === 'backups') continue;
    const rows = await table.toArray();
    tables[table.name] = rows;
    recordCount += rows.length;
  }

  const serializedTables = JSON.stringify(tables);
  const checksumSha256 = await sha256Hex(serializedTables);
  const exportedAt = new Date().toISOString();

  const envelope: BackupEnvelope = {
    format: 'SUPERMARKET_OS_BACKUP',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt,
    checksumSha256,
    storeName: store?.nameAr || store?.name || 'SUPERMARKET OS',
    tables,
  };

  const jsonString = JSON.stringify(envelope);
  const fileName = `supermarket-os-backup-${exportedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;

  const rec: BackupRecord = {
    id: randomId('bkp'),
    fileName,
    backupType: 'full',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    recordCount,
    sizeBytes: new Blob([jsonString]).size,
    checksumSha256,
    createdBy: actor.user.fullName,
    createdAt: exportedAt,
    notes,
  };
  await db.backups.add(rec);
  await recordAudit({
    user: actor.user,
    action: 'BACKUP_CREATE',
    entity: 'BackupRecord',
    entityId: rec.id,
    newValue: { fileName, recordCount, checksumSha256 },
  });

  return envelope;
}

export interface RestorePreview {
  valid: boolean;
  error?: string;
  storeName?: string;
  exportedAt?: string;
  schemaVersion?: number;
  tableCounts: Array<{ table: string; count: number }>;
  envelope?: BackupEnvelope;
}

export async function validateBackupFileContent(rawJson: string): Promise<RestorePreview> {
  try {
    const parsed = safeJsonParse(rawJson);
    const checked = backupEnvelopeSchema.safeParse(parsed);
    if (!checked.success) {
      return { valid: false, error: 'Invalid backup file structure', tableCounts: [] };
    }
    const env = checked.data as BackupEnvelope;
    if (env.schemaVersion > CURRENT_SCHEMA_VERSION) {
      return {
        valid: false,
        error: `Incompatible backup schema v${env.schemaVersion} (app supports up to v${CURRENT_SCHEMA_VERSION})`,
        tableCounts: [],
      };
    }
    const computedChecksum = await sha256Hex(JSON.stringify(env.tables));
    if (computedChecksum !== env.checksumSha256) {
      return { valid: false, error: 'Backup checksum mismatch — file may be corrupted or tampered with', tableCounts: [] };
    }
    const tableCounts = Object.entries(env.tables).map(([table, rows]) => ({
      table,
      count: Array.isArray(rows) ? rows.length : 0,
    }));
    return {
      valid: true,
      storeName: env.storeName,
      exportedAt: env.exportedAt,
      schemaVersion: env.schemaVersion,
      tableCounts,
      envelope: env,
    };
  } catch (err) {
    return { valid: false, error: (err as Error).message, tableCounts: [] };
  }
}

/**
 * Safely restores a validated backup after automatically saving a pre-restore safety snapshot to localStorage.
 */
export async function restoreFromValidatedBackup(actor: AuthSession, envelope: BackupEnvelope): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.BACKUP_MANAGE);

  const stores = (envelope.tables.stores as StoreProfile[] | undefined) || [];
  const roles = (envelope.tables.roles as Role[] | undefined) || [];
  const users = (envelope.tables.users as User[] | undefined) || [];
  const adminRoleIds = new Set(roles.filter((r) => Array.isArray(r.permissions) && r.permissions.includes('*')).map((r) => r.id));
  const hasAdminUser = users.some((u) => u.isActive && adminRoleIds.has(u.roleId));
  if (stores.length === 0 || adminRoleIds.size === 0 || !hasAdminUser) {
    throw new Error('Backup rejected: missing required store profile, administrator role, or active administrator account');
  }

  // Create automatic safety snapshot before destructive restore
  const safety = await createFullBackupEnvelope(actor, 'Automatic pre-restore safety snapshot');
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('supermarket_os_safety_backup', JSON.stringify(safety));
    }
  } catch {
    // Ignore localStorage quota overflow on very large datasets
  }

  await db.transaction('rw', db.tables, async () => {
    for (const table of db.tables) {
      if (table.name === 'backups') continue;
      await table.clear();
      const incomingRows = envelope.tables[table.name];
      if (Array.isArray(incomingRows) && incomingRows.length > 0) {
        await table.bulkPut(incomingRows);
      }
    }
  });

  await recordAudit({
    user: actor.user,
    action: 'BACKUP_RESTORE',
    entity: 'Database',
    entityId: 'full_restore',
    newValue: { exportedAt: envelope.exportedAt, checksum: envelope.checksumSha256 },
  });
}

function recordsToSheetData(records: unknown[]): Row[] {
  if (records.length === 0) {
    return [[{ value: 'No records', type: String }]];
  }
  const keySet = new Set<string>();
  for (const r of records) {
    if (r && typeof r === 'object') {
      for (const k of Object.keys(r as Record<string, unknown>)) {
        keySet.add(k);
      }
    }
  }
  const keys = Array.from(keySet);
  const headerRow: Row = keys.map((k) => ({
    value: String(sanitizeSpreadsheetCell(k)),
    fontWeight: 'bold',
  }));
  const dataRows: Row[] = records.map((r) => {
    const obj = (r || {}) as Record<string, unknown>;
    return keys.map((k) => sanitizeSpreadsheetCell(obj[k]));
  });
  return [headerRow, ...dataRows];
}

export async function exportFullExcelWorkbook(actor: AuthSession): Promise<Blob> {
  assertPermission(actor.user, actor.role, PERMISSIONS.ANALYTICS_VIEW);
  const [products, customers, suppliers, sales, purchases, expenses, stockMovements] = await Promise.all([
    db.products.toArray(),
    db.customers.toArray(),
    db.suppliers.toArray(),
    db.sales.toArray(),
    db.purchaseOrders.toArray(),
    db.expenses.toArray(),
    db.stockMovements.toArray(),
  ]);

  const sheets: Sheet<Blob>[] = [
    { sheet: 'Products', data: recordsToSheetData(products) },
    { sheet: 'Customers', data: recordsToSheetData(customers) },
    { sheet: 'Suppliers', data: recordsToSheetData(suppliers) },
    { sheet: 'Sales', data: recordsToSheetData(sales) },
    { sheet: 'Purchases', data: recordsToSheetData(purchases) },
    { sheet: 'Expenses', data: recordsToSheetData(expenses) },
    { sheet: 'StockMovements', data: recordsToSheetData(stockMovements) },
  ];

  return await writeXlsxFile(sheets).toBlob();
}

export async function saveStoreSettings(actor: AuthSession, updates: Partial<StoreProfile>): Promise<StoreProfile> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SETTINGS_MANAGE);
  if (updates.logoDataUrl && !isSafeImageDataUrl(updates.logoDataUrl)) {
    throw new Error('Store logo must be a valid PNG, JPEG, or WEBP image data URL');
  }
  const existing = await db.stores.get('store_main');
  if (!existing) throw new Error('Store profile not initialized');
  const next: StoreProfile = {
    ...existing,
    ...updates,
    id: 'store_main',
    updatedAt: new Date().toISOString(),
  };
  await db.stores.put(next);
  await recordAudit({
    user: actor.user,
    action: 'SETTINGS_UPDATE',
    entity: 'StoreProfile',
    entityId: 'store_main',
    previousValue: { name: existing.name, currencyCode: existing.currencyCode },
    newValue: { name: next.name, currencyCode: next.currencyCode },
  });
  return next;
}

export async function saveHardwareConfig(actor: AuthSession, config: Partial<HardwareConfig>): Promise<HardwareConfig> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SETTINGS_MANAGE);
  const existing = await db.hardwareConfigs.get('hw_default');
  const next: HardwareConfig = {
    ...(existing || (makeSyncMeta() as HardwareConfig)),
    ...config,
    id: 'hw_default',
    receiptMarginsMm: Math.max(0, Math.min(25, Number(config.receiptMarginsMm ?? existing?.receiptMarginsMm ?? 4))),
    receiptCopies: Math.max(1, Math.min(10, Math.round(Number(config.receiptCopies ?? existing?.receiptCopies ?? 1)))),
    labelBarcodeSize: config.labelBarcodeSize ?? existing?.labelBarcodeSize ?? 'md',
    labelQrSize: config.labelQrSize ?? existing?.labelQrSize ?? 'md',
    updatedAt: new Date().toISOString(),
  };
  await db.hardwareConfigs.put(next);
  return next;
}

export async function saveTask(actor: AuthSession, input: Partial<TaskItem> & { title: string }): Promise<TaskItem> {
  const now = new Date().toISOString();
  const existing = input.id ? await db.tasks.get(input.id) : undefined;
  const task: TaskItem = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('task'),
    title: input.title.trim(),
    description: input.description ?? existing?.description ?? '',
    category: input.category ?? existing?.category ?? 'daily',
    priority: input.priority ?? existing?.priority ?? 'normal',
    dueDate: input.dueDate ?? existing?.dueDate ?? now.slice(0, 10),
    isRecurring: input.isRecurring ?? existing?.isRecurring ?? false,
    status: input.status ?? existing?.status ?? 'pending',
    completedAt: input.status === 'done' ? now : existing?.completedAt,
    updatedAt: now,
  };
  await db.tasks.put(task);
  return task;
}

export async function deleteTask(actor: AuthSession, taskId: string): Promise<void> {
  const existing = await db.tasks.get(taskId);
  if (!existing) throw new Error('Task not found');
  await db.tasks.delete(taskId);
  await recordAudit({
    user: actor.user,
    action: 'TASK_DELETE',
    entity: 'TaskItem',
    entityId: taskId,
    previousValue: { title: existing.title },
  });
}

export async function saveAsset(actor: AuthSession, input: Partial<Asset> & { name: string }): Promise<Asset> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SETTINGS_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.assets.get(input.id) : undefined;
  const asset: Asset = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('ast'),
    name: input.name.trim(),
    assetType: input.assetType ?? existing?.assetType ?? 'other',
    serialNumber: input.serialNumber ?? existing?.serialNumber ?? '',
    purchaseDate: input.purchaseDate ?? existing?.purchaseDate ?? now.slice(0, 10),
    purchaseCostMinor: input.purchaseCostMinor ?? existing?.purchaseCostMinor ?? 0,
    supplierName: input.supplierName ?? existing?.supplierName ?? '',
    location: input.location ?? existing?.location ?? '',
    condition: input.condition ?? existing?.condition ?? 'good',
    updatedAt: now,
  };
  await db.assets.put(asset);
  await recordAudit({
    user: actor.user,
    action: existing ? 'ASSET_UPDATE' : 'ASSET_CREATE',
    entity: 'Asset',
    entityId: asset.id,
    newValue: { name: asset.name, assetType: asset.assetType },
  });
  return asset;
}

export async function deleteAsset(actor: AuthSession, assetId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SETTINGS_MANAGE);
  const existing = await db.assets.get(assetId);
  if (!existing) throw new Error('Asset not found');
  await db.transaction('rw', [db.assets, db.maintenanceRecords, db.auditLogs], async () => {
    await db.maintenanceRecords.where('assetId').equals(assetId).delete();
    await db.assets.delete(assetId);
    await recordAudit({
      user: actor.user,
      action: 'ASSET_DELETE',
      entity: 'Asset',
      entityId: assetId,
      previousValue: { name: existing.name, serialNumber: existing.serialNumber },
    });
  });
}

export async function addMaintenanceRecord(
  actor: AuthSession,
  input: { assetId: string; maintenanceDate: string; description: string; costMinor: number; technician: string; nextDueDate?: string }
): Promise<MaintenanceRecord> {
  const now = new Date().toISOString();
  const rec: MaintenanceRecord = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('mnt'),
    ...input,
  };
  await db.transaction('rw', [db.maintenanceRecords, db.assets], async () => {
    await db.maintenanceRecords.add(rec);
    if (input.nextDueDate) {
      await db.assets.update(input.assetId, { nextMaintenanceDate: input.nextDueDate, updatedAt: now });
    }
  });
  return rec;
}

export async function saveAttachment(
  actor: AuthSession,
  file: { title: string; category: AttachmentRecord['category']; mimeType: string; sizeBytes: number; dataUrl: string; linkedEntityType?: string; linkedEntityId?: string }
): Promise<AttachmentRecord> {
  const allowedMimes = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain', 'text/csv'];
  if (!allowedMimes.includes(file.mimeType)) {
    throw new Error('Unsupported file type. Allowed: PNG, JPEG, WEBP, PDF, TXT, CSV');
  }
  if (!isSafeAttachmentDataUrl(file.dataUrl, file.mimeType)) {
    throw new Error('Attachment content header does not match an allowed safe MIME type');
  }
  if (file.sizeBytes > 5 * 1024 * 1024) {
    throw new Error('File exceeds 5 MB local attachment limit');
  }
  const now = new Date().toISOString();
  const rec: AttachmentRecord = {
    ...makeSyncMeta('store_main', 'branch_main', now),
    id: randomId('att'),
    ...file,
    uploadedBy: actor.user.fullName,
  };
  await db.attachments.add(rec);
  return rec;
}

export async function deleteAttachment(actor: AuthSession, attachmentId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SETTINGS_MANAGE);
  const existing = await db.attachments.get(attachmentId);
  if (!existing) throw new Error('Attachment not found');
  await db.attachments.delete(attachmentId);
  await recordAudit({
    user: actor.user,
    action: 'ATTACHMENT_DELETE',
    entity: 'AttachmentRecord',
    entityId: attachmentId,
    previousValue: { title: existing.title, category: existing.category },
  });
}
