import Dexie, { type Table } from 'dexie';
import type {
  Asset,
  AttachmentRecord,
  AttendanceRecord,
  AuditLog,
  BackupRecord,
  Batch,
  Branch,
  Brand,
  CashMovement,
  CashRegister,
  CashShift,
  Category,
  Customer,
  CustomerGroup,
  Employee,
  Expense,
  ExpenseCategory,
  HardwareConfig,
  JournalEntry,
  MaintenanceRecord,
  Payment,
  PaymentAllocation,
  PriceHistory,
  Product,
  ProductVariant,
  Promotion,
  PurchaseItem,
  PurchaseOrder,
  ReturnItem,
  ReturnRecord,
  Role,
  SalaryAdvance,
  Sale,
  SaleItem,
  StockBalance,
  StockMovement,
  Stocktake,
  StocktakeItem,
  StoreProfile,
  Supplier,
  SyncMeta,
  TaskItem,
  Unit,
  UnitConversion,
  User,
  Warehouse,
} from '../domain/types';

export const CURRENT_SCHEMA_VERSION = 5;

export function getDeviceId(): string {
  if (typeof localStorage === 'undefined') return 'device_node_test';
  let id = localStorage.getItem('supermarket_os_device_id');
  if (!id) {
    id = `dev_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem('supermarket_os_device_id', id);
  }
  return id;
}

export function makeSyncMeta(
  storeId = 'store_main',
  branchId = 'branch_main',
  now = new Date().toISOString()
): SyncMeta {
  return {
    storeId,
    branchId,
    deviceId: getDeviceId(),
    syncVersion: 1,
    createdAt: now,
    updatedAt: now,
  };
}

export class SupermarketDB extends Dexie {
  stores!: Table<StoreProfile, string>;
  branches!: Table<Branch, string>;
  roles!: Table<Role, string>;
  users!: Table<User, string>;
  employees!: Table<Employee, string>;
  attendance!: Table<AttendanceRecord, string>;
  salaryAdvances!: Table<SalaryAdvance, string>;
  categories!: Table<Category, string>;
  brands!: Table<Brand, string>;
  units!: Table<Unit, string>;
  unitConversions!: Table<UnitConversion, string>;
  products!: Table<Product, string>;
  productVariants!: Table<ProductVariant, string>;
  priceHistory!: Table<PriceHistory, string>;
  warehouses!: Table<Warehouse, string>;
  stockBalances!: Table<StockBalance, string>;
  batches!: Table<Batch, string>;
  stockMovements!: Table<StockMovement, string>;
  suppliers!: Table<Supplier, string>;
  purchaseOrders!: Table<PurchaseOrder, string>;
  purchaseItems!: Table<PurchaseItem, string>;
  customerGroups!: Table<CustomerGroup, string>;
  customers!: Table<Customer, string>;
  sales!: Table<Sale, string>;
  saleItems!: Table<SaleItem, string>;
  payments!: Table<Payment, string>;
  paymentAllocations!: Table<PaymentAllocation, string>;
  returns!: Table<ReturnRecord, string>;
  returnItems!: Table<ReturnItem, string>;
  expenseCategories!: Table<ExpenseCategory, string>;
  expenses!: Table<Expense, string>;
  cashRegisters!: Table<CashRegister, string>;
  cashShifts!: Table<CashShift, string>;
  cashMovements!: Table<CashMovement, string>;
  promotions!: Table<Promotion, string>;
  stocktakes!: Table<Stocktake, string>;
  stocktakeItems!: Table<StocktakeItem, string>;
  tasks!: Table<TaskItem, string>;
  assets!: Table<Asset, string>;
  maintenanceRecords!: Table<MaintenanceRecord, string>;
  attachments!: Table<AttachmentRecord, string>;
  auditLogs!: Table<AuditLog, string>;
  journalEntries!: Table<JournalEntry, string>;
  hardwareConfigs!: Table<HardwareConfig, string>;
  backups!: Table<BackupRecord, string>;

  constructor(name = 'SupermarketOS_DB') {
    super(name);

    this.version(1).stores({
      stores: 'id',
      branches: 'id, code, isDefault',
      roles: 'id, name',
      users: 'id, &username, roleId, isActive',
      employees: 'id, status, userId',
      attendance: 'id, employeeId, date',
      salaryAdvances: 'id, employeeId, date',
      categories: 'id, parentId, displayOrder, isActive',
      brands: 'id, name, isActive',
      units: 'id, code',
      unitConversions: 'id, productId, unitId, barcode',
      products: 'id, &sku, primaryBarcode, categoryId, brandId, status, mainSupplierId, currentStock',
      productVariants: 'id, productId, sku, barcode',
      priceHistory: 'id, productId, createdAt',
      warehouses: 'id, code, isDefault',
      stockBalances: 'id, [productId+warehouseId], productId, warehouseId',
      batches: 'id, productId, warehouseId, [productId+warehouseId], expirationDate, status, batchNumber',
      stockMovements: 'id, productId, warehouseId, movementType, referenceId, createdAt',
      suppliers: 'id, code, name, isActive',
      purchaseOrders: 'id, &poNumber, supplierId, status, createdAt',
      purchaseItems: 'id, purchaseOrderId, productId',
      customerGroups: 'id, isDefault',
      customers: 'id, code, name, phone, groupId, currentBalanceMinor, isActive',
      sales: 'id, &invoiceNumber, &idempotencyKey, customerId, shiftId, cashierId, status, createdAt',
      saleItems: 'id, saleId, productId',
      payments: 'id, &paymentNumber, partyId, partyType, direction, referenceId, createdAt',
      paymentAllocations: 'id, paymentId, targetId, targetType',
      returns: 'id, &returnNumber, originalId, partyId, returnType, createdAt',
      returnItems: 'id, returnId, productId, originalItemId',
      expenseCategories: 'id, isSystem',
      expenses: 'id, &expenseNumber, categoryId, expenseDate, approvalStatus',
      cashRegisters: 'id, code, isActive',
      cashShifts: 'id, &shiftNumber, cashRegisterId, cashierId, status, openedAt',
      cashMovements: 'id, cashRegisterId, shiftId, movementType, createdAt',
      promotions: 'id, type, isActive, startDate, endDate, priority',
      stocktakes: 'id, &stocktakeNumber, warehouseId, status, createdAt',
      stocktakeItems: 'id, stocktakeId, productId',
      tasks: 'id, category, priority, status, dueDate, assignedTo',
      assets: 'id, assetType, condition, nextMaintenanceDate',
      maintenanceRecords: 'id, assetId, maintenanceDate',
      attachments: 'id, category, linkedEntityId, createdAt',
      auditLogs: 'id, userId, entity, entityId, action, createdAt',
      journalEntries: 'id, &entryNumber, entryDate, referenceId',
      hardwareConfigs: 'id',
      backups: 'id, createdAt',
    });

    // Version 2 migration: ensure syncVersion & extra index support on existing records
    this.version(2)
      .stores({
        products:
          'id, &sku, primaryBarcode, *extraBarcodes, categoryId, brandId, status, mainSupplierId, currentStock',
        batches:
          'id, productId, warehouseId, [productId+warehouseId], [productId+expirationDate], expirationDate, status, batchNumber',
      })
      .upgrade(async (tx) => {
        await tx
          .table('products')
          .toCollection()
          .modify((p: Product) => {
            if (!Array.isArray(p.extraBarcodes)) p.extraBarcodes = [];
            if (!p.syncVersion) p.syncVersion = 1;
          });
      });

    // Version 3 migration: backfill centralized theme preferences and time format while preserving all existing data
    this.version(3)
      .stores({
        customers: 'id, code, name, phone, groupId, currentBalanceMinor, isActive',
        suppliers: 'id, code, name, isActive',
        expenses: 'id, &expenseNumber, categoryId, expenseDate, approvalStatus',
        sales: 'id, &invoiceNumber, &idempotencyKey, customerId, shiftId, cashierId, status, createdAt',
      })
      .upgrade(async (tx) => {
        await tx
          .table('stores')
          .toCollection()
          .modify((s: StoreProfile) => {
            if (!s.themeMode) s.themeMode = 'light';
            if (!s.primaryColor) s.primaryColor = s.brandColor || '#0f766e';
            if (!s.secondaryColor) s.secondaryColor = '#0284c7';
            if (!s.accentColor) s.accentColor = '#d97706';
            if (!s.backgroundColor) s.backgroundColor = '#f8fafc';
            if (!s.timeFormat) s.timeFormat = '24h';
          });
      });

    // Version 4 migration: index journalEntries.createdAt used by FinanceModule General Ledger query
    this.version(4).stores({
      journalEntries: 'id, &entryNumber, entryDate, referenceId, createdAt',
    });

    // Version 5 migration: index stockMovements.batchId used by batch history & deleteBatchIfUnused checks
    this.version(5).stores({
      stockMovements: 'id, productId, warehouseId, batchId, movementType, referenceId, createdAt',
    });
  }
}

export const db = new SupermarketDB();

/**
 * Generates a collision-safe monotonic document number checking uniqueness against the indexed field.
 */
export async function nextDocNumber<T>(
  table: Table<T, string>,
  indexField: string,
  prefix: string,
  padDigits = 4
): Promise<string> {
  const existingRows = await table.where(indexField).startsWith(prefix).toArray();
  let maxSeq = existingRows.length;
  for (const row of existingRows) {
    const val = String((row as Record<string, unknown>)[indexField] || '');
    if (val.startsWith(prefix)) {
      const tail = Number.parseInt(val.slice(prefix.length), 10);
      if (Number.isFinite(tail) && tail > maxSeq) maxSeq = tail;
    }
  }
  let seq = maxSeq + 1;
  while (true) {
    const candidate = `${prefix}${String(seq).padStart(padDigits, '0')}`;
    const collision = await table.where(indexField).equals(candidate).first();
    if (!collision) return candidate;
    seq++;
  }
}

