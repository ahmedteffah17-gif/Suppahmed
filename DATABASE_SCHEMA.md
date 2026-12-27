# Database Schema — SUPERMARKET OS

## Overview
- **Primary Web/PWA Store**: Dexie.js IndexedDB (`SupermarketOS_DB`, `CURRENT_SCHEMA_VERSION = 5`) defined in `src/db/dexieDb.ts`.
- **Desktop SQLite Schema**: SQLite DDL + `PRAGMA user_version` migrations (`SQLITE_SCHEMA_VERSION = 2`) defined in `electron/sqliteMigrations.ts` with `WAL` journaling, `foreign_keys = ON`, and pre-migration `.sqlite.bak` backup in `electron/main.ts`.
- **Sync Metadata (`SyncMeta`)**: Every transactional/master entity embeds `{ storeId, branchId, deviceId, syncVersion, createdAt, updatedAt }` to support multi-terminal delta sync.

## Entity Tables (Dexie IndexedDB v5)

| Domain | Tables | Key Indexes & Constraints |
|---|---|---|
| **Store & Security** | `stores`, `branches`, `roles`, `users` | `users`: `&username, roleId, isActive` (PBKDF2-SHA256 hash + salt); `stores` includes theme fields (`themeMode`, `primaryColor`, `secondaryColor`, `accentColor`, `backgroundColor`) & `timeFormat` |
| **HR & Payroll** | `employees`, `attendance`, `salaryAdvances` | `attendance`: `id, employeeId, date`; `salaryAdvances`: `id, employeeId, date` |
| **Catalog** | `categories`, `brands`, `units`, `unitConversions`, `products`, `productVariants`, `priceHistory` | `products`: `id, &sku, primaryBarcode, *extraBarcodes, categoryId, brandId, status, mainSupplierId, currentStock`; `categories`: `parentId, isActive` |
| **Inventory & FEFO** | `warehouses`, `stockBalances`, `batches`, `stockMovements` | `warehouses`: `&code, isDefault, isActive`; `stockBalances`: `[productId+warehouseId]`; `batches`: `[productId+warehouseId], [productId+expirationDate], expirationDate, status` |
| **Purchasing** | `suppliers`, `purchaseOrders`, `purchaseItems` | `purchaseOrders`: `&poNumber, supplierId, status, createdAt` |
| **CRM & Debts** | `customerGroups`, `customers`, `payments`, `paymentAllocations` | `customers`: `&code, phone, groupId, isActive`; `payments`: `&paymentNumber, partyId, direction, referenceId`; `paymentAllocations`: `paymentId, targetId, targetType` |
| **POS & Sales** | `sales`, `saleItems` | `sales`: `&invoiceNumber, &idempotencyKey, customerId, shiftId, cashierId, status, createdAt` |
| **Returns & Promos** | `returns`, `returnItems`, `promotions` | `returns`: `&returnNumber, originalId, partyId`; `promotions`: `type, isActive, startDate, endDate, priority` |
| **Cash & Expenses** | `cashRegisters`, `cashShifts`, `cashMovements`, `expenseCategories`, `expenses` | `cashShifts`: `&shiftNumber, cashRegisterId, status`; `expenses`: `&expenseNumber, categoryId, expenseDate` |
| **Stocktake** | `stocktakes`, `stocktakeItems` | `stocktakes`: `&stocktakeNumber, warehouseId, status` |
| **Operations & Governance** | `tasks`, `assets`, `maintenanceRecords`, `attachments`, `auditLogs`, `journalEntries`, `hardwareConfigs`, `backups` | `auditLogs`: `userId, entity, entityId, action, createdAt`; `journalEntries`: `&entryNumber, entryDate, referenceId, createdAt` |

## Migration History
- **v1**: Initial creation of all 45 IndexedDB object stores and SQLite core relational tables.
- **v2**: Added multi-entry `*extraBarcodes` index on `products`, compound `[productId+expirationDate]` index on `batches` for fast FEFO queries, and backfilled `extraBarcodes = []` and `syncVersion = 1` on existing product records (`electron/sqliteMigrations.ts` adds `kv_entities` sync table).
- **v3**: Backfilled `themeMode`, `primaryColor`, `secondaryColor`, `accentColor`, `backgroundColor`, and `timeFormat` defaults on `stores` records, plus `isActive: true` defaults on existing `warehouses`, `customers`, and `suppliers` records without altering existing business transactions.
- **v4**: Added `createdAt` index on `journalEntries` (`id, &entryNumber, entryDate, referenceId, createdAt`) to fix `SchemaError` in `FinanceModule` General Ledger ordering queries.
- **v5**: Added `batchId` index on `stockMovements` (`id, productId, warehouseId, batchId, movementType, referenceId, createdAt`) for fast batch movement tracing and `deleteBatchIfUnused()` guards.
