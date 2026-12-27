# Independent Engineering, ERP, Accounting & Security Audit Report — SUPERMARKET OS

## Executive Summary
An independent full-stack engineering, ERP accounting, database architecture, security, desktop packaging, PWA, localization, performance, and QA audit and upgrade was executed across `src/` and `electron/`.

- **Automated Verification After Final Edits**:
  - `npx vitest run`: **38 / 38 passed** across 6 suites (`domainAndPos.test.ts`: 10/10, `extendedErp.test.ts`: 6/6, `auditRegression.test.ts`: 8/8, `auditUpgrade.test.ts`: 5/5, `moduleIntegrity.test.ts`: 5/5, `masterUpgrade.test.ts`: 4/4) in `9.12s`.
  - `npm run lint` (`tsc --noEmit`): **0 errors**.
  - `compile_applet` (`vite build`): **Succeeded** (`dist/sw.js` and `dist/manifest.webmanifest` generated).
  - Source security & localization scans: **0** `window.alert|window.confirm|window.open` calls; **0** Eastern Arabic-Indic numerals in UI/reports.

---

## 1. Critical Issues (Discovered & Remediated)

### C1. Invoice VAT & Proportional Cart-Discount Misallocation in POS Checkout
- **Affected Files**: `src/services/posService.ts`
- **Fix Applied**: Proportionally allocated cart discounts prior to line VAT calculation and preserved exact centime rounding on `lineTotalMinor` and `taxMinor`.
- **Verification**: `auditRegression.test.ts` Test #5 (`595.00 DZD` invoice, `95.00 DZD` VAT, `297.50 DZD` half-return refund, `47.50 DZD` VAT reversal).

### C2. Vulnerable `xlsx` Dependency & Spreadsheet Formula Injection + Prototype Pollution
- **Affected Files**: `package.json`, `src/db/sanitize.ts`, `src/services/backupOperationsService.ts`, `src/modules/products/ProductsModule.tsx`, `src/modules/analytics/AnalyticsModule.tsx`
- **Fix Applied**: Removed `xlsx`; adopted `write-excel-file` + `read-excel-file`; added `sanitizeSpreadsheetCell()`, `stripUnsafeKeys()`, `safeJsonParse()`, and RFC-4180 `parseCsvText()`.
- **Verification**: `auditRegression.test.ts` Tests #1 & #7.

### C3. Active Script / XSS Vectors in Receipt Printing & Unsafe File Uploads
- **Affected Files**: `src/components/printing/ReceiptPrintModal.tsx`, `src/services/printService.ts`, `src/db/sanitize.ts`, `src/modules/settings/SettingsModule.tsx`, `electron/main.ts`, `electron/sqlGuard.ts`
- **Fix Applied**: Replaced `window.open` printing with CSP-sandboxed `<iframe srcdoc={...} />`, `escapeHtml()`, `sanitizeHtmlFragment()`, raster-only image allowlisting, and Electron `wrapSafePrintHtmlDocument()`.
- **Verification**: `auditRegression.test.ts` Tests #1 & #2; `masterUpgrade.test.ts` Test #4.

### C4. Arbitrary SQLite IPC Execution Surface in Electron Main Process
- **Affected Files**: `electron/main.ts`, `electron/sqlGuard.ts`
- **Fix Applied**: Restricted `sqlite:query` and `sqlite:execute` strictly to allowlisted single-statement queries and parameterized `kv_entities` upserts, plus pre-migration `.sqlite.bak` backups.
- **Verification**: `auditRegression.test.ts` Test #2.

### C5. Cold-Boot Auto-Login & Super Admin Account / Wildcard Role Vulnerability
- **Affected Files**: `src/store/useAppStore.ts`, `src/App.tsx`, `src/services/authService.ts`, `src/domain/permissions.ts`
- **Fix Applied**: Enforced locked cold-boot startup (`sessionStorage`-only session restoration), 5-attempt lockout with audit logging, wildcard `'*'` authority check in `isSuperAdminRole`/`hasPermission`, and service-level protection preventing deactivation, demotion, deletion, or wildcard removal from `user_admin` / `usr_admin` / `role_owner` / last active Super Admin.
- **Verification**: `auditRegression.test.ts` Test #3 & `auditUpgrade.test.ts` Test #2.

### C6. Treasury & Finance (`الخزينة والمالية`) Fatal Crash on Missing `journalEntries.createdAt` Index & Batch Movement `batchId` Index
- **Affected Files**: `src/db/dexieDb.ts`, `src/modules/finance/FinanceModule.tsx`, `src/services/inventoryService.ts`, `src/components/common/ModuleErrorBoundary.tsx`, `src/App.tsx`
- **Root Cause**: `FinanceModule.tsx` queried `db.journalEntries.orderBy('createdAt')` while Dexie v1–v3 omitted `createdAt`; similarly `deleteBatchIfUnused()` queried `db.stockMovements.where('batchId')` while `batchId` was unindexed.
- **Fix Applied**: Added Dexie schema `version(4)` indexing `journalEntries.createdAt` and `version(5)` indexing `stockMovements.batchId` without losing existing data; added `<ModuleErrorBoundary />` isolating all 11 modules with retry and dashboard recovery.
- **Verification**: `moduleIntegrity.test.ts` Tests #1, #2, and #5; `masterUpgrade.test.ts` Test #2.

---

## 2. High-Priority Issues (Discovered & Remediated)

### H1. Multi-Warehouse Stock Fallback Leak, Batch Editing & Expiration Preservation
- **Affected Files**: `src/services/inventoryService.ts`, `src/services/returnsStocktakeService.ts`, `src/modules/pos/PosTerminal.tsx`, `src/modules/inventory/InventoryModule.tsx`, `src/modules/purchasing/PurchasingModule.tsx`
- **Fix Applied**: Direct `db.stockBalances` resolution in `resolveWarehouseQty()`, warehouse-specific POS stock badges, full `editBatch()` updating metadata & adjusting stockBalances/movements, `deleteBatchIfUnused()` guard, depleted batch filter toggle, and batch expiration & `avgCostMinor` preservation across returns, voids, and transfers.
- **Verification**: `auditRegression.test.ts` Tests #4 & #5; `masterUpgrade.test.ts` Test #2.

### H2. Double-Entry Journal, G50 Fiscal, Expense Reversal & P&L Accuracy
- **Affected Files**: `src/services/posService.ts`, `src/services/returnsStocktakeService.ts`, `src/services/cashExpenseService.ts`, `src/services/crmDebtService.ts`, `src/services/hrService.ts`, `src/services/purchasingService.ts`, `src/services/analyticsService.ts`, `src/modules/finance/FinanceModule.tsx`
- **Fix Applied**: Enforced VAT-exclusive net revenue P&L, balanced `JournalEntry` rows across every financial action, negative-cash guards, shift balance sync, and atomic `voidOrDeleteExpense()` reversals (restoring register cash, open shift `expectedClosingMinor`, and posting balancing journal reversals).
- **Verification**: `auditRegression.test.ts` Tests #5 & #6; `auditUpgrade.test.ts` Test #4.

### H3. Complete Edit, Delete, Restore & Bulk Management Across Modules
- **Affected Files**: All service files (`src/services/*.ts`) and all 11 UI modules (`src/modules/**/*.tsx`), `src/components/common/ConfirmDialog.tsx`, `src/components/common/PaginationControls.tsx`
- **Fix Applied**: Completed Create/Read/Update/Archive-or-Delete, **Restore** actions (`restoreProduct`, `bulkRestoreProducts`, `restoreCategory`, `restoreBrand`, `restoreWarehouse`, `restoreCustomer`, `restoreSupplier`, `restoreEmployee`), unreceived PO draft/ordered editing (`updatePurchaseOrderDraft`), bulk product actions (price adjustments, category assignment, bulk archive/delete, bulk restore), search, filter, sort, pagination, and in-app `<ConfirmDialog />` confirmations.
- **Verification**: `auditUpgrade.test.ts` Tests #2–#5; `masterUpgrade.test.ts` Tests #1 & #2.

### H4. Mixed Eastern Arabic-Indic Numerals & Incomplete Localization / Theme System
- **Affected Files**: `src/domain/format.ts`, `src/domain/money.ts`, `src/services/productService.ts`, `src/services/crmDebtService.ts`, `src/services/purchasingService.ts`, `src/i18n/translations.ts`, `src/i18n/useTranslation.ts`, `src/store/useAppStore.ts`, `src/index.css`, all UI modules
- **Fix Applied**: Standardized all numeric, currency, percentage, date, time, chart axis/tooltip, print receipt, and PDF outputs onto `u-nu-latn` Western numerals (`0123456789`); added `toLatinDigits`/`normalizeDigits`/`normalizeNumericInput` preserving leading zeros on barcodes/SKUs/phones; completed Arabic RTL / French / English translations; implemented persistent light/dark/system theme + customizable palette with live preview and reset.
- **Verification**: `auditUpgrade.test.ts` Tests #1 & #5; full-source Eastern digit grep check.

### H5. Smart QR/Barcode Scanning, Wireless Phone Scanner Relay & Print Reliability
- **Affected Files**: `server.ts`, `src/server/scannerRelay.ts`, `src/services/remoteScannerService.ts`, `src/services/printService.ts`, `src/services/errorLogService.ts`, `src/components/barcode/*`, `src/components/printing/*`, `src/modules/products/ProductsModule.tsx`, `src/modules/pos/PosTerminal.tsx`, `src/modules/inventory/InventoryModule.tsx`, `src/modules/settings/SettingsModule.tsx`, `src/modules/operations/OperationsModule.tsx`
- **Fix Applied**:
  - **Smart Barcode/QR**: Live duplicate conflict detection naming conflicting product (`findProductCodeConflicts`), JSON QR payload + plain QR generation/replacement (`regenerateProductQrCode`) and PNG/SVG download, camera/phone scan directly into Product form fields, POS cart, and Stocktake counting.
  - **Mobile Phone as Wireless Scanner**: Dedicated Express + WebSocket `/ws/scanner` relay (QR URL + 6-digit PIN pairing, timing-safe token validation, HTTP push/poll fallback, multi-consumer focus routing).
  - **Printer Reliability & Owner Diagnostics**: OS printer enumeration (`listAvailablePrinters`), configured receipt/label printer, margin (mm), copies, test print controls, `PrintRecoveryModal` + persistent **Print Later Queue**, Arabic/RTL PDF export, and Owner-only (`role_owner` / `*`) Runtime Error Diagnostics in `OperationsModule`.
- **Verification**: `masterUpgrade.test.ts` Tests #1, #3, and #4.

---

## 3. Medium & Low-Priority Remediations
- **M1**: Stabilized `CameraScannerModal` and `PosTerminal` keyboard listeners (`useRef`) to prevent listener accumulation.
- **M2**: Added `@media print` `.print-section` isolation and synced product barcode label sizes with `HardwareConfig.labelPrinterSize`, `labelBarcodeSize`, and `labelQrSize`.
- **M3**: Added `electron/build/icon.png` and explicit `win.icon` reference in `electron/electron-builder.yml` for Windows NSIS packaging readiness.
- **M4**: Fixed file `<input>` value resets across CSV/XLSX import, product image upload, store logo, backup restore, document attachment, and sync delta JSON import so consecutive uploads of the same filename always trigger `onChange`.
- **L1**: `vite.config.ts` logs a non-blocking deprecation warning regarding `__dirname` in ESM (`vite build` succeeds cleanly).

---

## 4. Remaining Limitations & Target-Host Items
1. **Electron Optional Packages in Web Workspace**: `electron` and `better-sqlite3` reside in `electron/package.json` for desktop packaging on Windows; they are not installed in the web applet `node_modules`.
2. **Physical POS Hardware & Windows Installer**: Native Windows NSIS `.exe` installer build/execution, USB barcode scanner wedge input, mobile browser LAN camera pairing (`https` vs LAN `http` camera origin rules on iOS/Android), thermal 58mm/80mm printing, and RJ11/ESC-POS cash drawer kick require verification on target POS/LAN hardware.
3. **Offline-First Sync Boundary**: Cross-terminal sync relies on SHA-256 delta export/import (`syncService.ts`) rather than a multi-node database cluster.
