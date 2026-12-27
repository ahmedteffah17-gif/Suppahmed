# Project Architecture — SUPERMARKET OS

## Layered Architecture

```
src/
├── domain/          # Pure, deterministic business logic (zero UI/DB side effects)
│   ├── types.ts             # Canonical TypeScript models (35+ ERP entities + SyncMeta)
│   ├── money.ts             # Integer minor-unit (centimes) & Decimal.js arithmetic
│   ├── permissions.ts       # Granular RBAC map, AuthorizationError, assertPermission()
│   ├── barcode.ts           # EAN-13/EAN-8 check digits, scale weight EAN-13 parser, SKU & QR builders
│   ├── promotionsEngine.ts  # Customer group pricing & deterministic conflict resolution
│   └── validation.ts        # Zod schemas (backupEnvelopeSchema & syncDeltaEnvelopeSchema)
├── db/              # Persistence & cryptographic primitives
│   ├── crypto.ts            # PBKDF2-SHA256 (100k iterations) + SHA-256 checksums
│   ├── dexieDb.ts           # Dexie IndexedDB schema v1 -> v2 with compound & multi-entry indexes
│   ├── adapter.ts           # Runtime detection ('pwa_indexeddb' | 'electron_sqlite') & IPC types
│   └── seed.ts              # Realistic Algerian supermarket seed data (DZD, FEFO batches, RBAC)
├── services/        # Transactional business workflows & service-layer RBAC
│   ├── auditService.ts            # Immutable append-only audit log writer
│   ├── authService.ts             # Login, PBKDF2 verification, user active/role/password & custom roles
│   ├── productService.ts          # Unified barcode/scale/unit scan resolution, CRUD, unit conversions, CSV import
│   ├── inventoryService.ts        # FEFO batch deduction, batch receiving, write-offs, transfers
│   ├── posService.ts              # Idempotent checkout, atomic invoice voiding (voidSale), COGS, double-entry JE
│   ├── purchasingService.ts       # PO lifecycle, line-by-line partial receiving, PO cancel, landed cost allocation
│   ├── crmDebtService.ts          # Customer/group CRM, manual/FIFO debt allocation, loyalty point redemption
│   ├── cashExpenseService.ts      # Multi-register shifts, audited shift corrections, recurring expense scheduler
│   ├── returnsStocktakeService.ts # Bounded customer & supplier returns, promotions, blind stocktake
│   ├── analyticsService.ts        # Dashboard KPIs, BI analytics, Trial Balance, Balance Sheet & Algerian G50
│   ├── hrService.ts               # Workforce daily attendance check-in/out & payroll/advance disbursement
│   ├── syncService.ts             # Branch management, SHA-256 delta sync packages & Electron SQLite mirroring
│   └── backupOperationsService.ts # SHA-256 backup/restore, Excel export, tasks, assets, maintenance, attachments
├── store/           # Zustand UI & session state (locale, theme, session lock, active POS cart)
├── i18n/            # Full Arabic (RTL default), French (LTR), and English (LTR) dictionaries
├── components/      # Reusable barcode/QR, camera scanner, receipt print (58/80mm/A4), PWA install, shell
└── modules/         # All 11 interconnected business modules
```

## Key Architectural Invariants
1. **Exact Financial Arithmetic**: All money fields are stored in integer minor units (`*Minor`, 1 DZD = 100 centimes). Quantity and percentage calculations run through `decimal.js` with `ROUND_HALF_UP` to eliminate IEEE-754 floating-point drift.
2. **Atomic Transactions**: Multi-entity mutations (`commitSale`, `voidSale`, `receivePurchaseGoods`, `processCustomerReturn`, `processSupplierReturn`, `settleCustomerDebt`, `settleSupplierDebt`, `redeemLoyaltyPoints`, `recordSalaryOrAdvance`, `approveStocktake`, `closeCashShift`, `correctClosedShift`, `applySyncDeltaPackage`, `restoreFromValidatedBackup`) execute inside Dexie `db.transaction('rw', ...)` scopes.
3. **Service-Level RBAC**: UI checks hide restricted controls for convenience, while every mutating service function validates `assertPermission(actor.user, actor.role, PERMISSION)` before altering state.
4. **Idempotent POS Checkout & Sync Conflict Resolution**: Every POS checkout generates a unique `idempotencyKey` checked both before and inside the Dexie transaction as well as during `applySyncDeltaPackage`, while entity updates resolve deterministically by `syncVersion` and `updatedAt`.
5. **Runtime Storage Adapter & Desktop Bridge**: `src/db/adapter.ts` detects `window.electronBridge` exposed securely via Electron's `contextBridge` (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`) in `electron/preload.ts` and `electron/main.ts`, enabling `syncToElectronSqlite` to mirror tables into SQLite `kv_entities`.
