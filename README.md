# SUPERMARKET OS

Enterprise-grade, offline-first Supermarket ERP, Point of Sale (POS), FEFO Batch Inventory, Double-Entry Accounting, CRM, and Business Intelligence platform built with React 19, TypeScript, Tailwind CSS v4, Dexie.js (IndexedDB), and an isolated Electron + SQLite Windows Desktop Edition.

## Default Credentials (Local Seed)
- **Owner / Admin**: `admin` / `admin123` (full permissions `*`)
- **Cashier**: `cashier` / `1234` (POS checkout, shift close, customer management)

> **Security Note on Local Authentication**: Local credentials use PBKDF2-SHA256 (`100,000` iterations + random 16-byte salt) and every mutating service enforces RBAC via `assertPermission()`. In browser/local-only mode, this protects shared POS terminal workflows across operators; it is not hardware disk encryption against an attacker with direct physical access to local browser storage or DevTools.

## Prerequisites
- Node.js 20+ and npm 10+
- For Windows Desktop builds: Windows 10/11 or cross-build toolchain with Python / Visual Studio C++ Build Tools (for `better-sqlite3`)

## Running Locally (Web / PWA Dev Server)
```bash
npm install
npm run dev
```
The development server starts on `http://localhost:3000`.

## Running Automated Tests
```bash
npm test
```
Runs the Vitest suite (`vitest.config.ts`) backed by `fake-indexeddb/auto` (`16` tests across `domainAndPos.test.ts` and `extendedErp.test.ts`) covering financial precision, scale & unit-conversion barcodes, promotions conflict resolution, product deduplication/archival, FEFO batch deduction & expiry blocking, POS idempotency & atomic invoice voiding, partial PO receiving & supplier returns, HR attendance & payroll, credit limits & manual/FIFO debt allocation, loyalty redemption, Trial Balance / Balance Sheet / Algerian G50 statements, SHA-256 backup/delta-sync conflict resolution, and service-layer RBAC.

## Type Checking & Production PWA Build
```bash
npm run lint
npm run build
npm run preview
```
`npm run build` compiles the Vite bundle and generates the Workbox service worker (`dist/sw.js`) plus `dist/manifest.webmanifest`, precaching all JS, CSS, icons, and bundled `@fontsource/*` font files (`Cairo`, `Plus Jakarta Sans`, `IBM Plex Mono`) for offline execution.

## Installing the PWA & Running Offline
1. Serve the production build (`npm run preview` or host over HTTPS).
2. Click the **Install App** button in the top bar (or browser address-bar install prompt) to install SUPERMARKET OS as a standalone desktop/tablet app.
3. Once loaded once, disconnect from the network—POS checkout, barcode scanning, FEFO batch deduction, debt settlement, reports, and thermal receipt printing continue working locally via IndexedDB.

## Building the Windows Desktop Edition (`electron/`)
The Windows desktop wrapper lives in `electron/` with its own isolated `package.json` so native `electron` and `better-sqlite3` dependencies do not interfere with the web/PWA build:

```bash
# 1. Build the web frontend into dist/
npm run build

# 2. Install desktop dependencies and build Windows NSIS installer
cd electron
npm install
npm run dist:win
```
Output installer: `electron/release/SUPERMARKET-OS-Setup-1.0.0.exe` (user data & SQLite database are preserved in `%APPDATA%` across updates via `deleteAppDataOnUninstall: false`).

## Backing Up & Restoring Data
- **Create Backup**: Open **Settings -> Backup & Restore** and click **Download Verified Backup** (`.json` envelope containing all database tables + `schemaVersion` + SHA-256 checksum). On Desktop Edition, backups can also be saved directly to `Documents/SupermarketOS-Backups`.
- **Restore Backup**: Upload a `.json` backup file to preview record counts and verify schema compatibility and SHA-256 integrity. Before applying a restore, the system automatically creates a pre-restore safety snapshot (`supermarket_os_safety_backup`) before atomically replacing IndexedDB tables.

## Database Schema Migrations
- **Web/PWA (Dexie)**: Versioned in `src/db/dexieDb.ts` (`CURRENT_SCHEMA_VERSION = 2`). Upgrades migrate existing records in place without wiping data.
- **Desktop (SQLite)**: Versioned in `electron/sqliteMigrations.ts` using `PRAGMA user_version` (`SQLITE_SCHEMA_VERSION = 2`) inside atomic transactions.
