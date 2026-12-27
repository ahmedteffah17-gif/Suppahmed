import type Database from 'better-sqlite3';

export const SQLITE_SCHEMA_VERSION = 2;

const MIGRATION_V1 = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  nameAr TEXT NOT NULL,
  nameFr TEXT NOT NULL,
  currencyCode TEXT NOT NULL DEFAULT 'DZD',
  currencySymbol TEXT NOT NULL DEFAULT 'د.ج',
  decimalPlaces INTEGER NOT NULL DEFAULT 2,
  defaultLanguage TEXT NOT NULL DEFAULT 'ar',
  taxEnabled INTEGER NOT NULL DEFAULT 0,
  defaultTaxRatePercent REAL NOT NULL DEFAULT 19,
  allowNegativeStock INTEGER NOT NULL DEFAULT 0,
  enableDoubleEntry INTEGER NOT NULL DEFAULT 1,
  payloadJson TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  nameAr TEXT NOT NULL,
  nameFr TEXT NOT NULL,
  permissionsJson TEXT NOT NULL,
  isSystem INTEGER NOT NULL DEFAULT 0,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  fullName TEXT NOT NULL,
  roleId TEXT NOT NULL,
  employeeId TEXT,
  passwordHash TEXT NOT NULL,
  passwordSalt TEXT NOT NULL,
  isActive INTEGER NOT NULL DEFAULT 1,
  lastLoginAt TEXT,
  updatedAt TEXT NOT NULL,
  FOREIGN KEY (roleId) REFERENCES roles(id)
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  nameAr TEXT NOT NULL,
  nameFr TEXT NOT NULL,
  parentId TEXT,
  color TEXT NOT NULL,
  displayOrder INTEGER NOT NULL DEFAULT 0,
  isActive INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS units (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  nameAr TEXT NOT NULL,
  nameFr TEXT NOT NULL,
  allowFractional INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS warehouses (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  location TEXT NOT NULL,
  isDefault INTEGER NOT NULL DEFAULT 0,
  isActive INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  primaryBarcode TEXT NOT NULL,
  extraBarcodesJson TEXT NOT NULL DEFAULT '[]',
  name TEXT NOT NULL,
  nameAr TEXT NOT NULL,
  nameFr TEXT NOT NULL,
  categoryId TEXT NOT NULL,
  brandId TEXT,
  unitId TEXT NOT NULL,
  productType TEXT NOT NULL DEFAULT 'standard',
  costMinor INTEGER NOT NULL,
  avgCostMinor INTEGER NOT NULL,
  retailPriceMinor INTEGER NOT NULL,
  wholesalePriceMinor INTEGER NOT NULL,
  minAllowedPriceMinor INTEGER NOT NULL,
  currentStock REAL NOT NULL DEFAULT 0,
  minStock REAL NOT NULL DEFAULT 0,
  trackStock INTEGER NOT NULL DEFAULT 1,
  trackExpiration INTEGER NOT NULL DEFAULT 1,
  trackBatch INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  syncVersion INTEGER NOT NULL DEFAULT 1,
  payloadJson TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(primaryBarcode);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(categoryId);
CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);

CREATE TABLE IF NOT EXISTS stock_balances (
  id TEXT PRIMARY KEY,
  productId TEXT NOT NULL,
  warehouseId TEXT NOT NULL,
  quantity REAL NOT NULL DEFAULT 0,
  reservedQuantity REAL NOT NULL DEFAULT 0,
  updatedAt TEXT NOT NULL,
  UNIQUE(productId, warehouseId),
  FOREIGN KEY (productId) REFERENCES products(id),
  FOREIGN KEY (warehouseId) REFERENCES warehouses(id)
);

CREATE TABLE IF NOT EXISTS batches (
  id TEXT PRIMARY KEY,
  productId TEXT NOT NULL,
  warehouseId TEXT NOT NULL,
  batchNumber TEXT NOT NULL,
  supplierId TEXT,
  purchaseOrderId TEXT,
  qtyReceived REAL NOT NULL,
  qtyRemaining REAL NOT NULL,
  manufacturingDate TEXT,
  expirationDate TEXT,
  unitCostMinor INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  FOREIGN KEY (productId) REFERENCES products(id)
);

CREATE INDEX IF NOT EXISTS idx_batches_fefo ON batches(productId, warehouseId, expirationDate);

CREATE TABLE IF NOT EXISTS stock_movements (
  id TEXT PRIMARY KEY,
  productId TEXT NOT NULL,
  warehouseId TEXT NOT NULL,
  batchId TEXT,
  movementType TEXT NOT NULL,
  prevQty REAL NOT NULL,
  inQty REAL NOT NULL,
  outQty REAL NOT NULL,
  newQty REAL NOT NULL,
  unitCostMinor INTEGER NOT NULL,
  totalCostMinor INTEGER NOT NULL,
  referenceType TEXT NOT NULL,
  referenceId TEXT NOT NULL,
  userId TEXT NOT NULL,
  reason TEXT NOT NULL,
  createdAt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(productId, createdAt);

CREATE TABLE IF NOT EXISTS customers (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  groupId TEXT NOT NULL,
  creditLimitMinor INTEGER NOT NULL DEFAULT 0,
  currentBalanceMinor INTEGER NOT NULL DEFAULT 0,
  loyaltyPoints INTEGER NOT NULL DEFAULT 0,
  totalSpentMinor INTEGER NOT NULL DEFAULT 0,
  visitCount INTEGER NOT NULL DEFAULT 0,
  isActive INTEGER NOT NULL DEFAULT 1,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  phone TEXT NOT NULL,
  creditLimitMinor INTEGER NOT NULL DEFAULT 0,
  currentBalanceMinor INTEGER NOT NULL DEFAULT 0,
  isActive INTEGER NOT NULL DEFAULT 1,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sales (
  id TEXT PRIMARY KEY,
  invoiceNumber TEXT NOT NULL UNIQUE,
  idempotencyKey TEXT NOT NULL UNIQUE,
  customerId TEXT,
  warehouseId TEXT NOT NULL,
  cashRegisterId TEXT NOT NULL,
  shiftId TEXT NOT NULL,
  cashierId TEXT NOT NULL,
  status TEXT NOT NULL,
  subtotalMinor INTEGER NOT NULL,
  itemDiscountMinor INTEGER NOT NULL,
  cartDiscountMinor INTEGER NOT NULL,
  promoDiscountMinor INTEGER NOT NULL,
  taxMinor INTEGER NOT NULL,
  totalMinor INTEGER NOT NULL,
  cogsMinor INTEGER NOT NULL,
  grossProfitMinor INTEGER NOT NULL,
  paidMinor INTEGER NOT NULL,
  creditDueMinor INTEGER NOT NULL,
  changeDueMinor INTEGER NOT NULL,
  createdAt TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(createdAt);
CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customerId);

CREATE TABLE IF NOT EXISTS sale_items (
  id TEXT PRIMARY KEY,
  saleId TEXT NOT NULL,
  productId TEXT NOT NULL,
  qty REAL NOT NULL,
  returnedQty REAL NOT NULL DEFAULT 0,
  unitPriceMinor INTEGER NOT NULL,
  discountMinor INTEGER NOT NULL DEFAULT 0,
  taxMinor INTEGER NOT NULL DEFAULT 0,
  lineTotalMinor INTEGER NOT NULL,
  unitCostMinor INTEGER NOT NULL,
  totalCostMinor INTEGER NOT NULL,
  batchAllocationsJson TEXT NOT NULL,
  FOREIGN KEY (saleId) REFERENCES sales(id)
);

CREATE TABLE IF NOT EXISTS cash_registers (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  currentBalanceMinor INTEGER NOT NULL DEFAULT 0,
  isActive INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS cash_shifts (
  id TEXT PRIMARY KEY,
  shiftNumber TEXT NOT NULL UNIQUE,
  cashRegisterId TEXT NOT NULL,
  cashierId TEXT NOT NULL,
  openedAt TEXT NOT NULL,
  closedAt TEXT,
  status TEXT NOT NULL,
  openingCashMinor INTEGER NOT NULL,
  expectedClosingMinor INTEGER NOT NULL,
  actualClosingMinor INTEGER,
  differenceMinor INTEGER
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entityId TEXT NOT NULL,
  previousValueJson TEXT,
  newValueJson TEXT,
  reason TEXT,
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id TEXT PRIMARY KEY,
  entryNumber TEXT NOT NULL UNIQUE,
  entryDate TEXT NOT NULL,
  referenceType TEXT NOT NULL,
  referenceId TEXT NOT NULL,
  description TEXT NOT NULL,
  linesJson TEXT NOT NULL,
  totalDebitMinor INTEGER NOT NULL,
  totalCreditMinor INTEGER NOT NULL,
  createdBy TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
`;

const MIGRATION_V2 = `
CREATE TABLE IF NOT EXISTS kv_entities (
  tableName TEXT NOT NULL,
  id TEXT NOT NULL,
  syncVersion INTEGER NOT NULL DEFAULT 1,
  payloadJson TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (tableName, id)
);

CREATE INDEX IF NOT EXISTS idx_kv_table ON kv_entities(tableName, updatedAt);
`;

export function runSqliteMigrations(db: Database.Database): void {
  const currentVersion = db.pragma('user_version', { simple: true }) as number;
  if (currentVersion >= SQLITE_SCHEMA_VERSION) {
    return;
  }

  const migrate = db.transaction(() => {
    if (currentVersion < 1) {
      db.exec(MIGRATION_V1);
      db.pragma('user_version = 1');
    }
    if (currentVersion < 2) {
      db.exec(MIGRATION_V2);
      db.pragma('user_version = 2');
    }
  });

  migrate();
}
