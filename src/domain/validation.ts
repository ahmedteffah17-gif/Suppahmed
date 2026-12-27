import { z } from 'zod';

export const productSchema = z.object({
  sku: z.string().trim().min(2).max(64),
  primaryBarcode: z.string().trim().min(3).max(64),
  name: z.string().trim().min(1).max(160),
  nameAr: z.string().trim().min(1).max(160),
  nameFr: z.string().trim().optional().default(''),
  categoryId: z.string().min(1),
  unitId: z.string().min(1),
  retailPriceMajor: z.number().min(0),
  wholesalePriceMajor: z.number().min(0).default(0),
  costMajor: z.number().min(0),
  minStock: z.number().min(0).default(5),
  maxStock: z.number().min(0).default(500),
  reorderQty: z.number().min(0).default(20),
});

export const customerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(4).max(32),
  address: z.string().trim().max(240).optional().default(''),
  email: z.string().trim().email().or(z.literal('')).optional().default(''),
  groupId: z.string().min(1),
  creditLimitMajor: z.number().min(0).default(0),
});

export const supplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  company: z.string().trim().min(1).max(160),
  phone: z.string().trim().min(4).max(32),
  address: z.string().trim().max(240).optional().default(''),
  email: z.string().trim().email().or(z.literal('')).optional().default(''),
  paymentTermsDays: z.number().int().min(0).max(365).default(30),
  creditLimitMajor: z.number().min(0).default(0),
});

export const expenseSchema = z.object({
  categoryId: z.string().min(1),
  amountMajor: z.number().positive(),
  expenseDate: z.string().min(8),
  paymentMethod: z.enum(['cash', 'card', 'transfer']),
  description: z.string().trim().min(2).max(240),
});

export const backupEnvelopeSchema = z.object({
  format: z.literal('SUPERMARKET_OS_BACKUP'),
  schemaVersion: z.number().int().min(1),
  exportedAt: z.string(),
  checksumSha256: z.string().min(16),
  storeName: z.string(),
  tables: z.record(z.string(), z.array(z.any())),
});

export const syncDeltaEnvelopeSchema = z.object({
  format: z.literal('SUPERMARKET_OS_SYNC_DELTA'),
  schemaVersion: z.number().int().min(1),
  exportedAt: z.string(),
  sinceIso: z.string().optional(),
  sourceDeviceId: z.string().min(1),
  sourceBranchId: z.string().min(1),
  checksumSha256: z.string().min(16),
  tables: z.record(z.string(), z.array(z.any())),
});

export const categorySchema = z.object({
  name: z.string().trim().min(1).max(120),
  nameAr: z.string().trim().min(1).max(120),
  nameFr: z.string().trim().max(120).optional().default(''),
  color: z.string().trim().min(4).max(24).default('#0f766e'),
  displayOrder: z.number().int().min(0).default(0),
});

export const brandSchema = z.object({
  name: z.string().trim().min(1).max(120),
  country: z.string().trim().max(80).optional().default(''),
  description: z.string().trim().max(240).optional().default(''),
});

export const unitSchema = z.object({
  code: z.string().trim().min(1).max(16),
  name: z.string().trim().min(1).max(60),
  nameAr: z.string().trim().min(1).max(60),
  nameFr: z.string().trim().max(60).optional().default(''),
  allowFractional: z.boolean().default(false),
});

export const warehouseSchema = z.object({
  code: z.string().trim().min(2).max(24),
  name: z.string().trim().min(2).max(120),
  location: z.string().trim().max(160).optional().default(''),
});

export const employeeSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(4).max(32),
  address: z.string().trim().max(240).optional().default(''),
  position: z.string().trim().min(2).max(120),
  startDate: z.string().min(8),
  salaryMajor: z.number().min(0),
});

export const promotionSchema = z.object({
  name: z.string().trim().min(2).max(160),
  type: z.enum(['percentage', 'fixed', 'bogo', 'buy_x_get_y', 'quantity_tier', 'bundle', 'min_purchase']),
  startDate: z.string().min(8),
  endDate: z.string().min(8),
  priority: z.number().int().min(1).max(100).default(10),
  minQty: z.number().min(0).default(1),
});

export const taskSchema = z.object({
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(500).optional().default(''),
  dueDate: z.string().min(8),
});

export const assetSchema = z.object({
  name: z.string().trim().min(2).max(160),
  serialNumber: z.string().trim().max(80).optional().default(''),
  purchaseCostMajor: z.number().min(0).default(0),
});


