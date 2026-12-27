# Automated Test, Audit & Build Report — SUPERMARKET OS

## Test Execution Summary
- **Runner**: Vitest `v5.1.2` (`npx vitest run`)
- **Environment**: Node with `fake-indexeddb/auto`
- **Test Files**: `6 passed` (`src/tests/domainAndPos.test.ts`, `src/tests/extendedErp.test.ts`, `src/tests/auditRegression.test.ts`, `src/tests/auditUpgrade.test.ts`, `src/tests/moduleIntegrity.test.ts`, `src/tests/masterUpgrade.test.ts`)
- **Result**: **38 / 38 passed** (`duration 9.12s`)

### Verified Test Cases — `src/tests/domainAndPos.test.ts` (10/10)
1. **Exact minor-unit financial arithmetic** — `toMinor`, `fromMinor`, integer centime addition, fractional weight multiplication (`1.255 kg * 310.00 DZD = 38905`), half-up percentage rounding, weighted average cost, margin %, and markup %.
2. **EAN-13 check digit & validation** — Valid check-digit calculation and rejection of corrupted check digits.
3. **Promotions engine & customer group pricing** — Wholesale group price resolution, `quantity_tier` discount calculation, and `min_purchase` cart-level promotion evaluation.
4. **Product deduplication & controlled deletion/archival** — Rejection of duplicate SKUs, automatic archival when referenced by historical sales, and hard deletion only when unreferenced.
5. **FEFO batch deduction & expiry blocking** — Earliest-expiring batch deduction across split batches, batch depletion status update, and checkout rejection for expired stock (`prod_14`).
6. **Idempotent POS checkout & double-entry journal** — Duplicate `idempotencyKey` submissions return the existing sale without double-deducting inventory/cash, and balanced journal debits/credits.
7. **Customer credit limit & FIFO debt settlement** — Credit sales update customer debt balance and `settleCustomerDebt` allocates payments across open invoices while updating register cash balance.
8. **Customer return bounds & condition restocking** — Over-return rejection (`qty > returnable`), resalable restocking, damaged non-restocking, and `partial_return` -> `returned` status transitions.
9. **Backup integrity & schema validation** — SHA-256 checksum validation on export/import, rejection of tampered JSON tables, and rejection of incompatible future schema versions.
10. **Service-layer RBAC enforcement** — `AuthorizationError` thrown when a `cashier` invokes `saveProduct` or `commitSale` with `allowExpiredOverride: true`.

### Verified Test Cases — `src/tests/extendedErp.test.ts` (6/6)
11. **Electronic scale EAN-13 barcodes & multi-unit scan resolution** — `generateScaleEan13` + `parseScaleBarcode` weight extraction (`1.45 kg`) and `resolveScanCode` for weighted PLU and carton `UnitConversion` barcodes (`factorToBase = 12`).
12. **Atomic invoice voiding (`voidSale`)** — Full reversal of stock quantities, cash register balance, open cash shift expected closing, customer receivable debt, balanced reversing `JournalEntry`, and rejection of duplicate void attempts.
13. **Partial PO receiving, PO cancellation & supplier returns** — `ordered -> partial` transitions, partial stock addition, supplier balance accrual, `processSupplierReturn`, and `cancelPurchaseOrder`.
14. **HR attendance & payroll disbursement** — `recordAttendance` check-in/check-out lifecycle and `recordSalaryOrAdvance` cash register deduction + salary expense posting.
15. **Loyalty redemption, recurring expenses & accounting statements** — `redeemLoyaltyPoints`, `postRecurringExpenseDue`, balanced Trial Balance, Balance Sheet assets/liabilities, and Algerian G50 fiscal summary.
16. **Multi-terminal delta sync & conflict resolution** — `exportSyncDeltaPackage`, SHA-256 tamper detection, `idempotencyKey` sale deduplication, and higher-`syncVersion` conflict resolution in `applySyncDeltaPackage`.

### Verified Test Cases — `src/tests/auditRegression.test.ts` (8/8)
17. **Sanitization & parsing guards** — Prototype-pollution stripping, HTML escaping/fragment sanitization, raster image (`PNG`/`JPEG`/`WebP`) and attachment data-URL allowlists, formula-injection neutralization (`sanitizeSpreadsheetCell`), and RFC-4180 CSV parsing (`parseCsvText`).
18. **Electron SQLite IPC allowlist & CSP print wrapper** — `validateSqliteQuery`, `validateSqliteExecute`, and `wrapSafePrintHtmlDocument` CSP header injection.
19. **Auth rate-limiting, audit logging, cold-boot lock & RBAC guards** — 5-attempt lockout with `USER_LOGIN_FAILED` audit logging, cold-boot locked state, and RBAC enforcement on `popSuspendedSale` & `exportFullExcelWorkbook`.
20. **Multi-warehouse isolation & batch expiry preservation** — `resolveWarehouseQty` returns `0` for empty `wh_reserve`, transfers preserve `expirationDate` and `avgCostMinor`, and overselling from `wh_reserve` fails.
21. **Proportional VAT/discount calculation, partial return & void preservation** — 19% VAT after cart discount (`595.00 DZD`, `95.00 DZD` VAT), 50% return (`297.50 DZD` refund, `47.50 DZD` VAT reversal), preserved batch expiry & cost, and balanced statements.
22. **Cross-module double-entry balance & negative cash / shift sync guards** — Exercised adjustments, write-offs, stocktakes, POs, supplier returns, settlements, loyalty, expenses, payroll, and shift close/reopen; confirmed `totalDebitMinor === totalCreditMinor` on every journal entry and Trial Balance.
23. **Excel workbook round-trip formula neutralization & backup admin validation** — Verified escaped formula cells via `write-excel-file` + `read-excel-file/universal` and backup validation requiring an active admin account.
24. **Large-dataset indexed query benchmark** — `3,000` products + `1,500` sales + `1,500` sale items; `computeAdvancedAnalytics()` completed cleanly under the `3000ms` latency budget (`~1.28s`).

### Verified Test Cases — `src/tests/auditUpgrade.test.ts` (5/5)
25. **Strict Western numerals (`0-9`) & Arabic-Indic/Persian normalization** — Verified zero Eastern Arabic-Indic (`\u0660-\u0669`) or Persian (`\u06F0-\u06F9`) digits across `formatNumber`, `formatMoney`, `formatPercent`, `formatDate`, `formatTime`, and `formatDateTime` in `ar`, `fr`, `en`; verified `toLatinDigits`, `normalizeDigits`, `normalizeNumericInput`, and leading-zero preservation in `saveProduct`, `resolveScanCode`, `saveCustomer`, and `saveSupplier`.
26. **Super Admin protection & service-level RBAC** — Verified `role_owner` wildcard (`*`) retention, blocking of primary Super Admin (`user_admin`) deactivation/demotion and system role deletion, safe `deleteCustomRole` assignment checks, and `AuthorizationError` denials for cashier accounts.
27. **Complete CRUD & safe archival checks** — Exercised create/update/archive/delete for Products, Categories, Brands, Units, Warehouses, Customers, Customer Groups, and Suppliers (blocking delete when debt remains or archiving cleanly when referenced).
28. **Treasury, Expense Categories & atomic expense reversals** — Verified `updateCashRegister`, `saveExpenseCategory`/`deleteExpenseCategory` reference guard, `updateExpense`, and `voidOrDeleteExpense` restoring cash register balance, open shift `expectedClosingMinor`, and Trial Balance equality.
29. **HR termination/archival, Promotions, Stocktake cancellation, Tasks/Assets & Theme persistence** — Verified employee deletion vs payroll-linked termination (`terminated`), Promotion delete, Stocktake cancel, Task & Asset CRUD, and `useAppStore` theme customization + `resetThemeDefaults()`.

### Verified Test Cases — `src/tests/moduleIntegrity.test.ts` (5/5)
30. **Legacy IndexedDB v3 -> v4 schema upgrade** — Verified `SupermarketDB` migrates a v3 store and `journalEntries` records cleanly to `v4`, preserving existing data and enabling `db.journalEntries.orderBy('createdAt').reverse().toArray()`.
31. **Exhaustive 20-query indexed probe across all 11 UI modules** — Executed all `orderBy` and `where` IndexedDB queries used across Dashboard, POS, Products, Inventory, Purchasing, Customers, Returns, Finance, Analytics, Operations, and Settings with zero `SchemaError`.
32. **Treasury & Finance shifts, transfers & non-cash/recurring expenses** — Verified `openCashShift` (custom float + notes), `transferBetweenRegisters` (self-transfer rejection + balance sync), `closeCashShift` (variance + notes), backdated `card` recurring expense without deducting cash register, `updateExpense` recurrence updates, and balanced Trial Balance.
33. **Document attachments RBAC & audit logging** — Verified `saveAttachment` and `deleteAttachment`, blocking cashier deletion with `AuthorizationError` and writing `ATTACHMENT_DELETE` audit records for authorized admins.
34. **Module error isolation (`ModuleErrorBoundary`)** — Verified child rendering via `ReactDOMServer.renderToStaticMarkup` and `getDerivedStateFromError` state isolation.

### Verified Test Cases — `src/tests/masterUpgrade.test.ts` (4/4)
35. **Leading-zero barcodes, live duplicate conflicts, QR regeneration & archive/restore/bulk CRUD** — Verified `0012345007892` barcode & Arabic-Indic lookup preservation, `findProductCodeConflicts` naming conflicting products, `regenerateProductQrCode` + JSON payload `findProductByScanCode` resolution, archive/restore, bulk archive/delete/restore, and Category/Brand archive + restore.
36. **Batch editing, unused batch delete guards, entity restores & PO draft editing** — Verified `editBatch` syncing `stockBalances` & `stockMovements`, `deleteBatchIfUnused` rejecting remaining stock & movement-linked batches while deleting unused 0-qty batches, `restoreWarehouse`, `restoreCustomer`, `restoreSupplier`, `restoreEmployee`, and `updatePurchaseOrderDraft` (allowed before receipt, rejected after receiving).
37. **Wireless Phone Scanner Express + WebSocket Relay (`/ws/scanner`)** — Verified `/api/scanner/network`, session token/PIN generation, invalid token & PIN rejections (401/400), live WebSocket phone->host scan forwarding preserving leading zeros (`0012345007892`), HTTP push/poll fallback, and session revocation.
38. **RTL-safe print HTML builder, Print Later Queue & Owner error logs** — Verified `buildFullPrintHtmlDocument` margins/copies/RTL/`<script>` stripping/Western digits, persistent `enqueuePrintJob`/`removePrintJob`/`clearPrintQueue`, and `logAppError`/`getAppErrorLogs`/`clearAppErrorLogs`.

## Static Checks & Build
- `npm run lint` (`tsc --noEmit`): **Passed (0 errors)**.
- `compile_applet` (`vite build`): **Succeeded** (`dist/sw.js` & `dist/manifest.webmanifest` generated).
- Static scan across `src/` (excluding tests): **0** `window.alert|window.confirm|window.open` hits; **0** Eastern Arabic-Indic numeral hits outside `src/domain/format.ts` normalizer.
