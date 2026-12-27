export type LocaleCode = 'ar' | 'fr' | 'en';
export type ThemeMode = 'light' | 'dark' | 'system';
export type ProductType = 'standard' | 'weighted' | 'volume' | 'length' | 'pack' | 'carton';
export type ProductStatus = 'active' | 'archived' | 'draft';
export type PaymentMethod = 'cash' | 'card' | 'transfer' | 'credit' | 'store_credit';
export type PurchaseStatus = 'draft' | 'ordered' | 'partial' | 'received' | 'cancelled' | 'returned';
export type SaleStatus = 'completed' | 'suspended' | 'partial_return' | 'returned' | 'voided';
export type ReturnCondition = 'resalable' | 'damaged' | 'expired';
export type PromotionType =
  | 'percentage'
  | 'fixed'
  | 'bogo'
  | 'buy_x_get_y'
  | 'quantity_tier'
  | 'bundle'
  | 'min_purchase';

export type StockMovementType =
  | 'opening'
  | 'purchase_in'
  | 'sale_out'
  | 'customer_return_in'
  | 'supplier_return_out'
  | 'damaged_out'
  | 'expired_out'
  | 'adjustment_in'
  | 'adjustment_out'
  | 'transfer_in'
  | 'transfer_out'
  | 'stocktake_correction';

export type CashMovementType =
  | 'opening'
  | 'sale_in'
  | 'deposit_in'
  | 'debt_collection_in'
  | 'refund_out'
  | 'withdrawal_out'
  | 'expense_out'
  | 'supplier_payment_out'
  | 'transfer_in'
  | 'transfer_out'
  | 'shift_correction';

export interface SyncMeta {
  storeId: string;
  branchId: string;
  deviceId: string;
  syncVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoreProfile extends SyncMeta {
  id: string;
  name: string;
  nameAr: string;
  nameFr: string;
  description: string;
  address: string;
  phone: string;
  email: string;
  commercialRegister: string;
  taxId: string;
  openingHours: string;
  receiptHeader: string;
  invoiceFooter: string;
  logoDataUrl?: string;
  brandColor: string;
  themeMode?: ThemeMode;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  backgroundColor?: string;
  currencyCode: string;
  currencySymbol: string;
  decimalPlaces: number;
  defaultLanguage: LocaleCode;
  dateFormat: 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'MM/DD/YYYY';
  timeFormat?: '24h' | '12h';
  taxEnabled: boolean;
  defaultTaxRatePercent: number;
  allowNegativeStock: boolean;
  enableDoubleEntry: boolean;
  expiryAlertDays: number[];
  autoLockMinutes: number;
}

export interface Branch extends SyncMeta {
  id: string;
  code: string;
  name: string;
  address: string;
  phone: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface Role extends SyncMeta {
  id: string;
  name: string;
  nameAr: string;
  nameFr: string;
  permissions: string[];
  isSystem: boolean;
}

export interface User extends SyncMeta {
  id: string;
  username: string;
  fullName: string;
  roleId: string;
  employeeId?: string;
  passwordHash: string;
  passwordSalt: string;
  pinHash?: string;
  isActive: boolean;
  lastLoginAt?: string;
}

export interface Employee extends SyncMeta {
  id: string;
  fullName: string;
  phone: string;
  address: string;
  position: string;
  startDate: string;
  salaryMinor: number;
  status: 'active' | 'on_leave' | 'terminated';
  notes: string;
  userId?: string;
}

export interface AttendanceRecord extends SyncMeta {
  id: string;
  employeeId: string;
  date: string;
  checkIn: string;
  checkOut?: string;
  status: 'present' | 'late' | 'absent' | 'leave';
  notes?: string;
}

export interface SalaryAdvance extends SyncMeta {
  id: string;
  employeeId: string;
  amountMinor: number;
  date: string;
  type: 'salary' | 'advance' | 'bonus' | 'deduction';
  notes: string;
  cashRegisterId?: string;
  recordedBy: string;
}

export interface Category extends SyncMeta {
  id: string;
  name: string;
  nameAr: string;
  nameFr: string;
  parentId?: string | null;
  description?: string;
  color: string;
  iconName?: string;
  displayOrder: number;
  isActive: boolean;
}

export interface Brand extends SyncMeta {
  id: string;
  name: string;
  country?: string;
  description?: string;
  isActive: boolean;
}

export interface Unit extends SyncMeta {
  id: string;
  code: string;
  name: string;
  nameAr: string;
  nameFr: string;
  allowFractional: boolean;
}

export interface UnitConversion extends SyncMeta {
  id: string;
  productId: string;
  unitId: string;
  factorToBase: number;
  barcode?: string;
  sellingPriceMinor?: number;
}

export interface Product extends SyncMeta {
  id: string;
  sku: string;
  primaryBarcode: string;
  extraBarcodes: string[];
  qrCode: string;
  name: string;
  nameAr: string;
  nameFr: string;
  altNames?: string;
  description?: string;
  imageUrl?: string;
  categoryId: string;
  brandId?: string;
  unitId: string;
  productType: ProductType;
  costMinor: number;
  lastPurchaseCostMinor: number;
  avgCostMinor: number;
  retailPriceMinor: number;
  wholesalePriceMinor: number;
  minAllowedPriceMinor: number;
  suggestedPriceMinor: number;
  taxRatePercent: number;
  currentStock: number;
  minStock: number;
  maxStock: number;
  reorderQty: number;
  storageLocation?: string;
  mainSupplierId?: string;
  trackStock: boolean;
  trackExpiration: boolean;
  trackBatch: boolean;
  countryOfOrigin?: string;
  status: ProductStatus;
  notes?: string;
}

export interface ProductVariant extends SyncMeta {
  id: string;
  productId: string;
  name: string;
  sku: string;
  barcode: string;
  costMinor: number;
  priceMinor: number;
  stock: number;
}

export interface PriceHistory extends SyncMeta {
  id: string;
  productId: string;
  oldCostMinor: number;
  newCostMinor: number;
  oldRetailMinor: number;
  newRetailMinor: number;
  changedBy: string;
  reason: string;
}

export interface Warehouse extends SyncMeta {
  id: string;
  code: string;
  name: string;
  location: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface StockBalance extends SyncMeta {
  id: string;
  productId: string;
  warehouseId: string;
  quantity: number;
  reservedQuantity: number;
}

export interface Batch extends SyncMeta {
  id: string;
  productId: string;
  warehouseId: string;
  batchNumber: string;
  supplierId?: string;
  purchaseOrderId?: string;
  qtyReceived: number;
  qtyRemaining: number;
  manufacturingDate?: string;
  expirationDate?: string;
  unitCostMinor: number;
  storageLocation?: string;
  status: 'active' | 'depleted' | 'expired' | 'written_off';
}

export interface StockMovement extends SyncMeta {
  id: string;
  productId: string;
  warehouseId: string;
  batchId?: string;
  movementType: StockMovementType;
  prevQty: number;
  inQty: number;
  outQty: number;
  newQty: number;
  unitCostMinor: number;
  totalCostMinor: number;
  referenceType: 'sale' | 'purchase' | 'return' | 'stocktake' | 'manual' | 'transfer' | 'writeoff';
  referenceId: string;
  userId: string;
  reason: string;
}

export interface Supplier extends SyncMeta {
  id: string;
  code: string;
  name: string;
  company: string;
  phone: string;
  address: string;
  email: string;
  taxRegistration?: string;
  paymentTermsDays: number;
  creditLimitMinor: number;
  openingBalanceMinor: number;
  currentBalanceMinor: number;
  notes?: string;
  isActive: boolean;
}

export interface PurchaseOrder extends SyncMeta {
  id: string;
  poNumber: string;
  supplierId: string;
  warehouseId: string;
  status: PurchaseStatus;
  subtotalMinor: number;
  discountMinor: number;
  shippingCostMinor: number;
  extraCostMinor: number;
  taxMinor: number;
  totalMinor: number;
  paidMinor: number;
  balanceDueMinor: number;
  dueDate?: string;
  expectedDate?: string;
  notes?: string;
  createdBy: string;
}

export interface PurchaseItem extends SyncMeta {
  id: string;
  purchaseOrderId: string;
  productId: string;
  productNameSnapshot: string;
  qtyOrdered: number;
  qtyReceived: number;
  unitCostMinor: number;
  discountMinor: number;
  landedUnitCostMinor: number;
  totalMinor: number;
  batchNumber?: string;
  manufacturingDate?: string;
  expirationDate?: string;
}

export interface CustomerGroup extends SyncMeta {
  id: string;
  name: string;
  nameAr: string;
  nameFr: string;
  discountPercent: number;
  useWholesalePrice: boolean;
  isDefault: boolean;
}

export interface Customer extends SyncMeta {
  id: string;
  code: string;
  name: string;
  phone: string;
  address: string;
  email: string;
  groupId: string;
  creditLimitMinor: number;
  currentBalanceMinor: number;
  loyaltyPoints: number;
  totalSpentMinor: number;
  visitCount: number;
  notes?: string;
  isActive: boolean;
}

export interface Sale extends SyncMeta {
  id: string;
  invoiceNumber: string;
  idempotencyKey: string;
  customerId?: string;
  customerNameSnapshot: string;
  warehouseId: string;
  cashRegisterId: string;
  shiftId: string;
  cashierId: string;
  cashierNameSnapshot: string;
  status: SaleStatus;
  subtotalMinor: number;
  itemDiscountMinor: number;
  cartDiscountMinor: number;
  promoDiscountMinor: number;
  taxMinor: number;
  totalMinor: number;
  cogsMinor: number;
  grossProfitMinor: number;
  paidMinor: number;
  creditDueMinor: number;
  changeDueMinor: number;
  dueDate?: string;
  notes?: string;
}

export interface SaleItem extends SyncMeta {
  id: string;
  saleId: string;
  productId: string;
  productNameSnapshot: string;
  skuSnapshot: string;
  barcodeSnapshot: string;
  unitNameSnapshot: string;
  qty: number;
  returnedQty: number;
  unitPriceMinor: number;
  discountMinor: number;
  promoNameSnapshot?: string;
  taxMinor: number;
  lineTotalMinor: number;
  unitCostMinor: number;
  totalCostMinor: number;
  batchAllocations: Array<{ batchId: string; batchNumber: string; qty: number; unitCostMinor: number }>;
}

export interface Payment extends SyncMeta {
  id: string;
  paymentNumber: string;
  direction: 'in' | 'out';
  partyType: 'customer' | 'supplier' | 'other';
  partyId?: string;
  partyNameSnapshot: string;
  amountMinor: number;
  method: PaymentMethod;
  cashRegisterId?: string;
  shiftId?: string;
  referenceType: 'sale' | 'purchase' | 'debt_settlement' | 'refund' | 'expense';
  referenceId?: string;
  notes?: string;
  recordedBy: string;
}

export interface PaymentAllocation extends SyncMeta {
  id: string;
  paymentId: string;
  targetType: 'sale' | 'purchase';
  targetId: string;
  targetNumber: string;
  allocatedMinor: number;
}

export interface ReturnRecord extends SyncMeta {
  id: string;
  returnNumber: string;
  returnType: 'customer' | 'supplier';
  originalId: string;
  originalNumber: string;
  partyId?: string;
  partyNameSnapshot: string;
  totalRefundMinor: number;
  taxReversalMinor?: number;
  totalCostReversalMinor: number;
  refundMethod: 'cash' | 'store_credit' | 'debt_reduction' | 'exchange';
  cashRegisterId?: string;
  shiftId?: string;
  reason: string;
  processedBy: string;
}

export interface ReturnItem extends SyncMeta {
  id: string;
  returnId: string;
  originalItemId: string;
  productId: string;
  productNameSnapshot: string;
  qty: number;
  unitRefundMinor: number;
  lineRefundMinor: number;
  unitCostMinor: number;
  condition: ReturnCondition;
  restocked: boolean;
}

export interface ExpenseCategory extends SyncMeta {
  id: string;
  name: string;
  nameAr: string;
  nameFr: string;
  monthlyBudgetMinor: number;
  isSystem: boolean;
}

export interface Expense extends SyncMeta {
  id: string;
  expenseNumber: string;
  categoryId: string;
  amountMinor: number;
  expenseDate: string;
  paymentMethod: PaymentMethod;
  cashRegisterId?: string;
  shiftId?: string;
  description: string;
  isRecurring: boolean;
  recurrenceInterval?: 'weekly' | 'monthly' | 'yearly';
  nextDueDate?: string;
  approvalStatus: 'approved' | 'pending' | 'rejected';
  attachmentId?: string;
  recordedBy: string;
}

export interface CashRegister extends SyncMeta {
  id: string;
  code: string;
  name: string;
  nameAr: string;
  nameFr: string;
  currentBalanceMinor: number;
  isActive: boolean;
}

export interface CashShift extends SyncMeta {
  id: string;
  shiftNumber: string;
  cashRegisterId: string;
  cashierId: string;
  cashierName: string;
  openedAt: string;
  closedAt?: string;
  status: 'open' | 'closed';
  openingCashMinor: number;
  expectedClosingMinor: number;
  actualClosingMinor?: number;
  varianceMinor?: number;
  notes?: string;
  correctionNotes?: string;
  correctedBy?: string;
}

export interface CashMovement extends SyncMeta {
  id: string;
  cashRegisterId: string;
  shiftId?: string;
  movementType: CashMovementType;
  amountMinor: number;
  balanceAfterMinor: number;
  referenceType?: string;
  referenceId?: string;
  notes: string;
  userId: string;
}

export interface Promotion extends SyncMeta {
  id: string;
  name: string;
  type: PromotionType;
  startDate: string;
  endDate: string;
  priority: number;
  eligibleProductIds: string[];
  eligibleCategoryIds: string[];
  minQty: number;
  buyQty?: number;
  getQty?: number;
  minPurchaseMinor?: number;
  discountPercent?: number;
  discountFixedMinor?: number;
  maxUsageCount?: number;
  usageCount: number;
  isActive: boolean;
}

export interface Stocktake extends SyncMeta {
  id: string;
  stocktakeNumber: string;
  warehouseId: string;
  scope: 'full' | 'category' | 'partial';
  categoryId?: string;
  blindCount: boolean;
  status: 'in_progress' | 'completed' | 'approved' | 'cancelled';
  totalVarianceValueMinor: number;
  createdBy: string;
  approvedBy?: string;
  approvedAt?: string;
  notes?: string;
}

export interface StocktakeItem extends SyncMeta {
  id: string;
  stocktakeId: string;
  productId: string;
  productNameSnapshot: string;
  barcodeSnapshot: string;
  expectedQty: number;
  countedQty: number | null;
  varianceQty: number;
  unitCostMinor: number;
  varianceValueMinor: number;
}

export interface TaskItem extends SyncMeta {
  id: string;
  title: string;
  description: string;
  category: 'daily' | 'weekly' | 'purchase' | 'supplier' | 'debt' | 'expiry' | 'maintenance' | 'journal';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  dueDate: string;
  isRecurring: boolean;
  assignedTo?: string;
  status: 'pending' | 'in_progress' | 'done';
  completedAt?: string;
}

export interface Asset extends SyncMeta {
  id: string;
  name: string;
  assetType: 'refrigerator' | 'freezer' | 'shelf' | 'computer' | 'printer' | 'scanner' | 'scale' | 'cash_drawer' | 'camera' | 'other';
  serialNumber: string;
  purchaseDate: string;
  purchaseCostMinor: number;
  supplierName: string;
  warrantyUntil?: string;
  location: string;
  condition: 'excellent' | 'good' | 'fair' | 'needs_repair';
  nextMaintenanceDate?: string;
  notes?: string;
}

export interface MaintenanceRecord extends SyncMeta {
  id: string;
  assetId: string;
  maintenanceDate: string;
  description: string;
  costMinor: number;
  technician: string;
  nextDueDate?: string;
}

export interface AttachmentRecord extends SyncMeta {
  id: string;
  title: string;
  category: 'supplier_invoice' | 'purchase_doc' | 'product_photo' | 'expense_receipt' | 'maintenance' | 'agreement' | 'other';
  mimeType: string;
  sizeBytes: number;
  dataUrl: string;
  linkedEntityType?: string;
  linkedEntityId?: string;
  uploadedBy: string;
}

export interface AuditLog {
  id: string;
  storeId: string;
  branchId: string;
  userId: string;
  username: string;
  action: string;
  entity: string;
  entityId: string;
  previousValue?: string;
  newValue?: string;
  reason?: string;
  reference?: string;
  createdAt: string;
}

export interface JournalEntry extends SyncMeta {
  id: string;
  entryNumber: string;
  entryDate: string;
  referenceType: string;
  referenceId: string;
  description: string;
  lines: Array<{
    accountCode: string;
    accountName: string;
    debitMinor: number;
    creditMinor: number;
  }>;
  totalDebitMinor: number;
  totalCreditMinor: number;
  createdBy: string;
}

export interface HardwareConfig extends SyncMeta {
  id: string;
  scannerMode: 'keyboard_wedge' | 'camera' | 'both';
  scannerSuffix: 'Enter' | 'Tab' | 'None';
  receiptPrinterName: string;
  labelPrinterName?: string;
  receiptPaperSize: '58mm' | '80mm' | 'A4';
  receiptMarginsMm?: number;
  receiptCopies?: number;
  labelPrinterSize: '40x25mm' | '50x30mm' | 'A4_grid';
  labelBarcodeSize?: 'sm' | 'md' | 'lg';
  labelQrSize?: 'sm' | 'md' | 'lg';
  autoPrintReceipt: boolean;
  openCashDrawerOnCashSale: boolean;
  customerDisplayEnabled: boolean;
  scalePrefix: string;
}

export interface BackupRecord {
  id: string;
  fileName: string;
  backupType: 'full' | 'incremental';
  schemaVersion: number;
  recordCount: number;
  sizeBytes: number;
  checksumSha256: string;
  createdBy: string;
  createdAt: string;
  notes?: string;
}

export interface NotificationItem {
  id: string;
  severity: 'info' | 'warning' | 'critical';
  category: 'stock' | 'expiry' | 'debt' | 'cash' | 'task' | 'backup';
  title: string;
  message: string;
  linkModule: string;
  entityId?: string;
  createdAt: string;
}
