# Product & Engineering Roadmap — SUPERMARKET OS

## Phase 1 — Offline-First Core ERP & POS (Completed)
- Offline-first IndexedDB ERP & POS core with exact centime arithmetic, FEFO batch tracking, double-entry accounting, multi-language RTL/LTR UI, PWA offline precaching, Electron desktop wrapper, and automated Vitest suite.

## Phase 2 — Extended Operations, HR, Accounting & Delta Sync Foundation
- **Completed in Current Milestone**:
  - Electronic scale EAN-13 weight barcode parsing (`parseScaleBarcode` / `generateScaleEan13`) and multi-unit pack/carton `UnitConversion` barcode scanning (`resolveScanCode`).
  - Atomic invoice voiding (`voidSale`), partial PO receiving, PO cancellation, and supplier returns (`processSupplierReturn`).
  - Workforce attendance check-in/out & payroll/advance disbursement (`hrService.ts`), user active status toggle, password reset, custom RBAC role editor, and asset maintenance logging.
  - Customer groups (`CustomerGroup`), manual/FIFO invoice debt allocation, loyalty points redemption (`redeemLoyaltyPoints`), recurring expense scheduling, Trial Balance, Balance Sheet, and Algerian G50 / TVA fiscal summary.
  - Multi-branch registry, SHA-256 verified Delta Sync export/import (`exportSyncDeltaPackage`, `applySyncDeltaPackage`) using `SyncMeta` (`syncVersion`, `updatedAt`, `idempotencyKey`), and Electron SQLite `kv_entities` mirroring (`syncToElectronSqlite`).
- **Remaining in Phase 2**:
  - **Direct USB/Serial Scale & ESC/POS Driver Integration**: Wire native `serialport` / `usb` transport inside `electron/main.ts` (`hardware:openDrawer` and live weight-scale streaming) for Windows POS stations.
  - **Automated Real-Time LAN / Cloud Transport**: Connect a WebSocket/HTTP sync server to transport the delta packages produced by `syncService.ts` automatically in real time.
  - **Direct Relational SQLite Repository Adapter**: Query relational SQLite tables natively in `src/db/adapter.ts` for ultra-high-volume desktop stores (100k+ SKUs).

## Phase 3 — Multi-Branch Logistics & E-Invoicing
- **Inter-Branch Stock Transfers**: Branch-to-branch stock transfer orders with `in_transit` status and branch-scoped visibility across all modules.
- **Automated Electronic Fiscal Submissions**: Integrate official e-invoicing / certified G50 XML/PDF government templates and supplier withholding tax schedules.
