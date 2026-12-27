import { randomId, sha256Hex } from '../db/crypto';
import { getElectronBridge } from '../db/adapter';
import { CURRENT_SCHEMA_VERSION, db, getDeviceId, makeSyncMeta } from '../db/dexieDb';
import { safeJsonParse } from '../db/sanitize';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type { Branch } from '../domain/types';
import { syncDeltaEnvelopeSchema } from '../domain/validation';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';

export interface SyncDeltaEnvelope {
  format: 'SUPERMARKET_OS_SYNC_DELTA';
  schemaVersion: number;
  exportedAt: string;
  sinceIso?: string;
  sourceDeviceId: string;
  sourceBranchId: string;
  checksumSha256: string;
  tables: Record<string, Array<Record<string, unknown>>>;
}

const SKIP_SYNC_TABLES = new Set(['backups', 'hardwareConfigs']);

export async function saveBranch(
  actor: AuthSession,
  input: Partial<Branch> & { code: string; name: string }
): Promise<Branch> {
  assertPermission(actor.user, actor.role, PERMISSIONS.SETTINGS_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.branches.get(input.id) : undefined;
  const branch: Branch = {
    ...(existing || makeSyncMeta('store_main', input.id || 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('br'),
    code: input.code.trim().toUpperCase(),
    name: input.name.trim(),
    address: input.address ?? existing?.address ?? '',
    phone: input.phone ?? existing?.phone ?? '',
    isDefault: input.isDefault ?? existing?.isDefault ?? false,
    isActive: input.isActive ?? existing?.isActive ?? true,
    syncVersion: (existing?.syncVersion || 0) + 1,
    updatedAt: now,
  };
  await db.branches.put(branch);
  await recordAudit({
    user: actor.user,
    action: existing ? 'BRANCH_UPDATE' : 'BRANCH_CREATE',
    entity: 'Branch',
    entityId: branch.id,
    newValue: { code: branch.code, name: branch.name },
  });
  return branch;
}

/**
 * Exports an incremental or full multi-terminal delta sync package stamped with SyncMeta & SHA-256 integrity.
 */
export async function exportSyncDeltaPackage(
  actor: AuthSession,
  sinceIso?: string,
  branchId = 'branch_main'
): Promise<{ envelope: SyncDeltaEnvelope; recordCount: number }> {
  assertPermission(actor.user, actor.role, PERMISSIONS.BACKUP_MANAGE);
  const exportedAt = new Date().toISOString();
  const tables: Record<string, Array<Record<string, unknown>>> = {};
  let recordCount = 0;

  for (const table of db.tables) {
    if (SKIP_SYNC_TABLES.has(table.name)) continue;
    const rows = (await table.toArray()) as Array<Record<string, unknown>>;
    const filtered = sinceIso
      ? rows.filter((r) => {
          const ts = String(r.updatedAt || r.createdAt || '');
          return ts >= sinceIso;
        })
      : rows;
    if (filtered.length > 0) {
      tables[table.name] = filtered;
      recordCount += filtered.length;
    }
  }

  const checksumSha256 = await sha256Hex(JSON.stringify(tables));
  const envelope: SyncDeltaEnvelope = {
    format: 'SUPERMARKET_OS_SYNC_DELTA',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt,
    sinceIso,
    sourceDeviceId: getDeviceId(),
    sourceBranchId: branchId,
    checksumSha256,
    tables,
  };

  await recordAudit({
    user: actor.user,
    action: 'SYNC_DELTA_EXPORT',
    entity: 'Sync',
    entityId: getDeviceId(),
    newValue: { recordCount, sinceIso: sinceIso || 'full', checksumSha256 },
  });

  return { envelope, recordCount };
}

/**
 * Applies a delta sync package from another POS terminal or branch.
 * Deterministic conflict resolution:
 * - Sales: deduplicated by idempotencyKey so the same checkout never duplicates
 * - All entities: higher syncVersion wins; on tie, newer updatedAt ISO timestamp wins
 */
export async function applySyncDeltaPackage(
  actor: AuthSession,
  rawJson: string
): Promise<{ applied: number; skipped: number; conflictsResolved: number }> {
  assertPermission(actor.user, actor.role, PERMISSIONS.BACKUP_MANAGE);
  const parsed = safeJsonParse(rawJson);
  const validated = syncDeltaEnvelopeSchema.safeParse(parsed);
  if (!validated.success) {
    throw new Error('Invalid delta sync package structure');
  }

  const env = validated.data as SyncDeltaEnvelope;
  if (env.schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(`Incompatible sync schema v${env.schemaVersion}`);
  }
  const computed = await sha256Hex(JSON.stringify(env.tables));
  if (computed !== env.checksumSha256) {
    throw new Error('Sync package checksum mismatch — data corrupted');
  }

  let applied = 0;
  let skipped = 0;
  let conflictsResolved = 0;

  await db.transaction('rw', db.tables, async () => {
    for (const [tableName, incomingRows] of Object.entries(env.tables)) {
      if (SKIP_SYNC_TABLES.has(tableName)) continue;
      const table = db.tables.find((t) => t.name === tableName);
      if (!table || !Array.isArray(incomingRows)) continue;

      for (const row of incomingRows) {
        const id = String(row.id || '');
        if (!id) continue;

        if (tableName === 'sales' && row.idempotencyKey) {
          const byIdem = await db.sales.where('idempotencyKey').equals(String(row.idempotencyKey)).first();
          if (byIdem && byIdem.id !== id) {
            skipped++;
            continue;
          }
        }

        const existing = (await table.get(id)) as Record<string, unknown> | undefined;
        if (!existing) {
          await table.put(row);
          applied++;
          continue;
        }

        const inVer = Number(row.syncVersion || 1);
        const exVer = Number(existing.syncVersion || 1);
        const inTime = String(row.updatedAt || row.createdAt || '');
        const exTime = String(existing.updatedAt || existing.createdAt || '');

        if (inVer > exVer || (inVer === exVer && inTime > exTime)) {
          await table.put(row);
          applied++;
          conflictsResolved++;
        } else {
          skipped++;
        }
      }
    }
  });

  await recordAudit({
    user: actor.user,
    action: 'SYNC_DELTA_APPLY',
    entity: 'Sync',
    entityId: env.sourceDeviceId,
    newValue: { applied, skipped, conflictsResolved, sourceBranchId: env.sourceBranchId },
  });

  return { applied, skipped, conflictsResolved };
}

/**
 * Mirrors local IndexedDB tables to Desktop SQLite kv_entities when running inside Electron.
 */
export async function syncToElectronSqlite(actor: AuthSession): Promise<{ syncedTables: number; syncedRows: number }> {
  assertPermission(actor.user, actor.role, PERMISSIONS.BACKUP_MANAGE);
  const bridge = getElectronBridge();
  if (!bridge?.sqliteExecute) {
    throw new Error('SQLite bridge is only available in the Windows Desktop (Electron) runtime');
  }

  let syncedTables = 0;
  let syncedRows = 0;

  for (const table of db.tables) {
    if (SKIP_SYNC_TABLES.has(table.name)) continue;
    const rows = (await table.toArray()) as Array<Record<string, unknown>>;
    for (const row of rows) {
      const id = String(row.id || '');
      if (!id) continue;
      const ver = Number(row.syncVersion || 1);
      const updated = String(row.updatedAt || row.createdAt || new Date().toISOString());
      await bridge.sqliteExecute(
        `INSERT INTO kv_entities (tableName, id, syncVersion, payloadJson, updatedAt)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(tableName, id) DO UPDATE SET
           syncVersion = excluded.syncVersion,
           payloadJson = excluded.payloadJson,
           updatedAt = excluded.updatedAt`,
        [table.name, id, ver, JSON.stringify(row), updated]
      );
      syncedRows++;
    }
    syncedTables++;
  }

  await recordAudit({
    user: actor.user,
    action: 'SQLITE_MIRROR_SYNC',
    entity: 'Database',
    entityId: 'electron_sqlite',
    newValue: { syncedTables, syncedRows },
  });

  return { syncedTables, syncedRows };
}
