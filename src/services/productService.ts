import { randomId } from '../db/crypto';
import { db, makeSyncMeta } from '../db/dexieDb';
import { safeJsonParse } from '../db/sanitize';
import { buildProductQrPayload, generateInternalEan13, generateInternalSku, parseScaleBarcode } from '../domain/barcode';
import { toLatinDigits } from '../domain/format';
import { toMinor } from '../domain/money';
import { assertPermission, PERMISSIONS } from '../domain/permissions';
import type {
  Brand,
  Category,
  PriceHistory,
  Product,
  ProductVariant,
  StockBalance,
  StockMovement,
  Unit,
  UnitConversion,
} from '../domain/types';
import { recordAudit } from './auditService';
import type { AuthSession } from './authService';

export interface ResolvedScanResult {
  product: Product;
  qty: number;
  unitConversion?: UnitConversion;
  variant?: ProductVariant;
  fromScale?: boolean;
}

export async function findProductByScanCode(code: string): Promise<Product | undefined> {
  const clean = toLatinDigits(code).trim();
  if (!clean) return undefined;
  // Support QR JSON payload lookup
  if (clean.startsWith('{')) {
    try {
      const parsed = safeJsonParse<{ id?: string; barcode?: string; sku?: string; qr?: string }>(clean);
      if (parsed.id) {
        const byId = await db.products.get(parsed.id);
        if (byId && byId.status !== 'archived') return byId;
      }
      if (parsed.barcode) {
        const byBar = await db.products.where('primaryBarcode').equals(toLatinDigits(parsed.barcode).trim()).first();
        if (byBar && byBar.status !== 'archived') return byBar;
      }
      if (parsed.sku) {
        const bySku = await db.products.where('sku').equals(toLatinDigits(parsed.sku).trim()).first();
        if (bySku && bySku.status !== 'archived') return bySku;
      }
    } catch {
      // Fall through to normal lookup
    }
  }

  let prod = await db.products.where('primaryBarcode').equals(clean).first();
  if (!prod) {
    prod = await db.products.where('extraBarcodes').equals(clean).first();
  }
  if (!prod) {
    prod = await db.products.where('sku').equals(clean).first();
  }
  if (!prod) {
    prod = await db.products.filter((p) => p.status !== 'archived' && p.qrCode === clean).first();
  }
  if (prod && prod.status === 'archived') return undefined;
  return prod;
}

export interface ProductCodeConflict {
  field: 'sku' | 'primaryBarcode' | 'extraBarcodes' | 'qrCode';
  code: string;
  productId: string;
  productName: string;
}

export async function findProductCodeConflicts(params: {
  excludeProductId?: string;
  sku?: string;
  primaryBarcode?: string;
  extraBarcodes?: string[];
  qrCode?: string;
}): Promise<ProductCodeConflict[]> {
  const conflicts: ProductCodeConflict[] = [];
  const all = await db.products.toArray();
  const sku = params.sku ? toLatinDigits(params.sku).trim() : '';
  const primary = params.primaryBarcode ? toLatinDigits(params.primaryBarcode).trim() : '';
  const extras = (params.extraBarcodes || []).map((b) => toLatinDigits(b).trim()).filter(Boolean);
  const qr = params.qrCode ? toLatinDigits(params.qrCode).trim() : '';

  for (const p of all) {
    if (params.excludeProductId && p.id === params.excludeProductId) continue;
    const pName = p.nameAr || p.name;
    if (sku && p.sku === sku) {
      conflicts.push({ field: 'sku', code: sku, productId: p.id, productName: pName });
    }
    if (primary && (p.primaryBarcode === primary || (p.extraBarcodes || []).includes(primary))) {
      conflicts.push({ field: 'primaryBarcode', code: primary, productId: p.id, productName: pName });
    }
    for (const ex of extras) {
      if (p.primaryBarcode === ex || (p.extraBarcodes || []).includes(ex)) {
        conflicts.push({ field: 'extraBarcodes', code: ex, productId: p.id, productName: pName });
      }
    }
    if (qr && p.qrCode === qr) {
      conflicts.push({ field: 'qrCode', code: qr, productId: p.id, productName: pName });
    }
  }
  return conflicts;
}

export async function resolveScanCode(code: string, scalePrefix = '21'): Promise<ResolvedScanResult | undefined> {
  const clean = toLatinDigits(code).trim();
  if (!clean) return undefined;

  const direct = await findProductByScanCode(clean);
  if (direct) {
    return { product: direct, qty: 1 };
  }

  // Check UnitConversion barcodes (e.g. carton/pack barcode -> adds base factor quantity)
  const uc = await db.unitConversions.where('barcode').equals(clean).first();
  if (uc) {
    const prod = await db.products.get(uc.productId);
    if (prod && prod.status !== 'archived') {
      return { product: prod, qty: uc.factorToBase, unitConversion: uc };
    }
  }

  // Check ProductVariant barcodes / SKUs
  const variant =
    (await db.productVariants.where('barcode').equals(clean).first()) ||
    (await db.productVariants.where('sku').equals(clean).first());
  if (variant) {
    const prod = await db.products.get(variant.productId);
    if (prod && prod.status !== 'archived') {
      return { product: prod, qty: 1, variant };
    }
  }

  // Check Electronic Scale EAN-13 barcode (prefix + 5-digit PLU/item code + 5-digit grams + check digit)
  const scaleParsed = parseScaleBarcode(clean, scalePrefix);
  if (scaleParsed) {
    const weightedProducts = await db.products.filter((p) => p.status !== 'archived').toArray();
    const matched = weightedProducts.find((p) => {
      const skuDigits = p.sku.replace(/\D/g, '').slice(-5).padStart(5, '0');
      const barPlu = p.primaryBarcode.slice(2, 7);
      const extraMatch = (p.extraBarcodes || []).some((b) => b === scaleParsed.itemCode);
      return skuDigits === scaleParsed.itemCode || barPlu === scaleParsed.itemCode || extraMatch;
    });
    if (matched) {
      return { product: matched, qty: scaleParsed.weightKg, fromScale: true };
    }
  }

  return undefined;
}

export async function saveProduct(
  actor: AuthSession,
  input: Partial<Product> & {
    id?: string;
    name: string;
    nameAr: string;
    categoryId: string;
    unitId: string;
    costMinor: number;
    retailPriceMinor: number;
  }
): Promise<Product> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);

  if (!Number.isFinite(input.costMinor) || input.costMinor < 0) {
    throw new Error('Cost price must be a non-negative number');
  }
  if (!Number.isFinite(input.retailPriceMinor) || input.retailPriceMinor < 0) {
    throw new Error('Retail price must be a non-negative number');
  }
  if (input.wholesalePriceMinor !== undefined && (!Number.isFinite(input.wholesalePriceMinor) || input.wholesalePriceMinor < 0)) {
    throw new Error('Wholesale price must be non-negative');
  }
  if (input.currentStock !== undefined && (!Number.isFinite(input.currentStock) || input.currentStock < 0)) {
    throw new Error('Initial stock cannot be negative');
  }

  const now = new Date().toISOString();
  const isNew = !input.id;
  const existing = input.id ? await db.products.get(input.id) : undefined;
  const id = existing?.id || input.id || randomId('prod');
  const sku = toLatinDigits(input.sku || existing?.sku || generateInternalSku('ELN')).trim();
  const primaryBarcode = toLatinDigits(input.primaryBarcode || existing?.primaryBarcode || generateInternalEan13()).trim();
  const normalizedExtraBarcodes = Array.from(
    new Set(
      (input.extraBarcodes ?? existing?.extraBarcodes ?? [])
        .map((b) => toLatinDigits(b).trim())
        .filter((b) => Boolean(b) && b !== primaryBarcode)
    )
  );
  const resolvedQr =
    input.qrCode !== undefined
      ? toLatinDigits(input.qrCode).trim() || buildProductQrPayload({ id, sku, primaryBarcode, name: input.name })
      : existing?.qrCode && !existing.qrCode.startsWith('{"app":"SUPERMARKET_OS"')
      ? existing.qrCode
      : buildProductQrPayload({ id, sku, primaryBarcode, name: input.name });

  // Comprehensive duplicate check across SKU, primaryBarcode, extraBarcodes, and QR
  const conflicts = await findProductCodeConflicts({
    excludeProductId: id,
    sku,
    primaryBarcode,
    extraBarcodes: normalizedExtraBarcodes,
    qrCode: resolvedQr,
  });
  if (conflicts.length > 0) {
    const first = conflicts[0];
    const label =
      first.field === 'sku'
        ? 'SKU'
        : first.field === 'qrCode'
        ? 'QR Code'
        : 'Barcode';
    throw new Error(`Duplicate ${label} "${first.code}" already assigned to product: ${first.productName}`);
  }

  const product: Product = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id,
    sku,
    primaryBarcode,
    extraBarcodes: normalizedExtraBarcodes,
    qrCode: resolvedQr,
    name: input.name.trim(),
    nameAr: input.nameAr.trim() || input.name.trim(),
    nameFr: (input.nameFr ?? existing?.nameFr ?? input.name).trim(),
    productType: input.productType ?? existing?.productType ?? 'standard',
    costMinor: input.costMinor,
    lastPurchaseCostMinor: input.lastPurchaseCostMinor ?? existing?.lastPurchaseCostMinor ?? input.costMinor,
    avgCostMinor: input.avgCostMinor ?? existing?.avgCostMinor ?? input.costMinor,
    retailPriceMinor: input.retailPriceMinor,
    wholesalePriceMinor: input.wholesalePriceMinor ?? existing?.wholesalePriceMinor ?? input.retailPriceMinor,
    minAllowedPriceMinor: input.minAllowedPriceMinor ?? existing?.minAllowedPriceMinor ?? input.costMinor,
    suggestedPriceMinor: input.suggestedPriceMinor ?? existing?.suggestedPriceMinor ?? input.retailPriceMinor,
    taxRatePercent: input.taxRatePercent ?? existing?.taxRatePercent ?? 0,
    currentStock: existing ? existing.currentStock : (input.currentStock ?? 0),
    minStock: input.minStock ?? existing?.minStock ?? 5,
    maxStock: input.maxStock ?? existing?.maxStock ?? 500,
    reorderQty: input.reorderQty ?? existing?.reorderQty ?? 20,
    trackStock: input.trackStock ?? existing?.trackStock ?? true,
    trackExpiration: input.trackExpiration ?? existing?.trackExpiration ?? true,
    trackBatch: input.trackBatch ?? existing?.trackBatch ?? true,
    status: input.status ?? existing?.status ?? 'active',
    updatedAt: now,
    syncVersion: (existing?.syncVersion || 0) + 1,
  };

  await db.transaction(
    'rw',
    [db.products, db.priceHistory, db.stockBalances, db.stockMovements, db.auditLogs],
    async () => {
      await db.products.put(product);

      if (existing && (existing.retailPriceMinor !== product.retailPriceMinor || existing.costMinor !== product.costMinor)) {
        const ph: PriceHistory = {
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: randomId('ph'),
          productId: product.id,
          oldCostMinor: existing.costMinor,
          newCostMinor: product.costMinor,
          oldRetailMinor: existing.retailPriceMinor,
          newRetailMinor: product.retailPriceMinor,
          changedBy: actor.user.id,
          reason: 'تعديل بطاقة المنتج',
        };
        await db.priceHistory.add(ph);
      }

      if (isNew) {
        const balance: StockBalance = {
          ...makeSyncMeta('store_main', 'branch_main', now),
          id: `sb_${product.id}_wh_main`,
          productId: product.id,
          warehouseId: 'wh_main',
          quantity: product.currentStock,
          reservedQuantity: 0,
        };
        await db.stockBalances.put(balance);

        if (product.currentStock > 0) {
          const mov: StockMovement = {
            ...makeSyncMeta('store_main', 'branch_main', now),
            id: randomId('mov'),
            productId: product.id,
            warehouseId: 'wh_main',
            movementType: 'opening',
            prevQty: 0,
            inQty: product.currentStock,
            outQty: 0,
            newQty: product.currentStock,
            unitCostMinor: product.costMinor,
            totalCostMinor: Math.round(product.costMinor * product.currentStock),
            referenceType: 'manual',
            referenceId: 'PRODUCT_INIT',
            userId: actor.user.id,
            reason: 'رصيد افتتاحي عند إنشاء المنتج',
          };
          await db.stockMovements.add(mov);
        }
      }

      await recordAudit({
        user: actor.user,
        action: isNew ? 'PRODUCT_CREATE' : 'PRODUCT_UPDATE',
        entity: 'Product',
        entityId: product.id,
        previousValue: existing ? { retailPriceMinor: existing.retailPriceMinor, costMinor: existing.costMinor } : undefined,
        newValue: { sku: product.sku, retailPriceMinor: product.retailPriceMinor, costMinor: product.costMinor },
      });
    }
  );

  return product;
}

/**
 * Controlled deletion/archival: never hard-delete a product referenced by historical transactions.
 */
export async function archiveOrDeleteProduct(actor: AuthSession, productId: string): Promise<'archived' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const product = await db.products.get(productId);
  if (!product) throw new Error('Product not found');

  const saleRefs = await db.saleItems.where('productId').equals(productId).count();
  const purchaseRefs = await db.purchaseItems.where('productId').equals(productId).count();
  const movRefs = await db.stockMovements.where('productId').equals(productId).count();

  if (saleRefs > 0 || purchaseRefs > 0 || movRefs > 0) {
    await db.products.update(productId, {
      status: 'archived',
      updatedAt: new Date().toISOString(),
    });
    await recordAudit({
      user: actor.user,
      action: 'PRODUCT_ARCHIVE',
      entity: 'Product',
      entityId: productId,
      reason: 'Product referenced in historical transactions; archived instead of hard delete.',
    });
    return 'archived';
  }

  await db.transaction('rw', [db.products, db.stockBalances, db.auditLogs], async () => {
    await db.products.delete(productId);
    await db.stockBalances.where('productId').equals(productId).delete();
    await recordAudit({
      user: actor.user,
      action: 'PRODUCT_DELETE',
      entity: 'Product',
      entityId: productId,
      previousValue: { sku: product.sku, name: product.name },
    });
  });
  return 'deleted';
}

export async function restoreProduct(actor: AuthSession, productId: string): Promise<Product> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const product = await db.products.get(productId);
  if (!product) throw new Error('Product not found');
  const now = new Date().toISOString();
  await db.products.update(productId, {
    status: 'active',
    syncVersion: (product.syncVersion || 1) + 1,
    updatedAt: now,
  });
  await recordAudit({
    user: actor.user,
    action: 'PRODUCT_RESTORE',
    entity: 'Product',
    entityId: productId,
    previousValue: { status: product.status },
    newValue: { status: 'active' },
  });
  return (await db.products.get(productId))!;
}

export async function bulkArchiveOrDeleteProducts(
  actor: AuthSession,
  productIds: string[]
): Promise<{ archived: number; deleted: number }> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  let archived = 0;
  let deleted = 0;
  for (const id of productIds) {
    const res = await archiveOrDeleteProduct(actor, id);
    if (res === 'archived') archived++;
    else deleted++;
  }
  return { archived, deleted };
}

export async function bulkRestoreProducts(actor: AuthSession, productIds: string[]): Promise<number> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  let count = 0;
  for (const id of productIds) {
    const p = await db.products.get(id);
    if (p && p.status === 'archived') {
      await restoreProduct(actor, id);
      count++;
    }
  }
  return count;
}

export async function regenerateProductQrCode(
  actor: AuthSession,
  productId: string,
  customQr?: string
): Promise<Product> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const p = await db.products.get(productId);
  if (!p) throw new Error('Product not found');
  const nextQr = customQr?.trim()
    ? toLatinDigits(customQr).trim()
    : JSON.stringify({
        app: 'SUPERMARKET_OS',
        id: p.id,
        sku: p.sku,
        barcode: p.primaryBarcode,
        rev: Date.now().toString(36),
      });

  const conflicts = await findProductCodeConflicts({ excludeProductId: p.id, qrCode: nextQr });
  if (conflicts.length > 0) {
    throw new Error(`Duplicate QR Code "${nextQr}" already assigned to product: ${conflicts[0].productName}`);
  }
  const now = new Date().toISOString();
  await db.products.update(p.id, {
    qrCode: nextQr,
    syncVersion: (p.syncVersion || 1) + 1,
    updatedAt: now,
  });
  await recordAudit({
    user: actor.user,
    action: 'PRODUCT_QR_REGENERATE',
    entity: 'Product',
    entityId: p.id,
    previousValue: { qrCode: p.qrCode },
    newValue: { qrCode: nextQr },
  });
  return (await db.products.get(p.id))!;
}

export async function bulkUpdateProductPrices(
  actor: AuthSession,
  productIds: string[],
  mode: 'percent_increase' | 'percent_decrease' | 'fixed_increase',
  value: number
): Promise<number> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error('Price adjustment value must be a finite non-negative number');
  }
  const now = new Date().toISOString();
  let updated = 0;

  await db.transaction('rw', [db.products, db.priceHistory, db.auditLogs], async () => {
    for (const id of productIds) {
      const p = await db.products.get(id);
      if (!p) continue;
      let newRetail = p.retailPriceMinor;
      if (mode === 'percent_increase') {
        newRetail = Math.round(p.retailPriceMinor * (1 + value / 100));
      } else if (mode === 'percent_decrease') {
        newRetail = Math.max(p.minAllowedPriceMinor, Math.round(p.retailPriceMinor * (1 - value / 100)));
      } else {
        newRetail = Math.max(0, p.retailPriceMinor + toMinor(value));
      }
      await db.products.update(id, { retailPriceMinor: newRetail, updatedAt: now });
      await db.priceHistory.add({
        ...makeSyncMeta('store_main', 'branch_main', now),
        id: randomId('ph'),
        productId: id,
        oldCostMinor: p.costMinor,
        newCostMinor: p.costMinor,
        oldRetailMinor: p.retailPriceMinor,
        newRetailMinor: newRetail,
        changedBy: actor.user.id,
        reason: `تحديث جماعي للأسعار (${mode}: ${value})`,
      });
      updated++;
    }
    await recordAudit({
      user: actor.user,
      action: 'PRODUCT_BULK_PRICE_UPDATE',
      entity: 'Product',
      entityId: `${updated}_items`,
      newValue: { mode, value, count: updated },
    });
  });
  return updated;
}

export async function bulkAssignCategory(actor: AuthSession, productIds: string[], categoryId: string): Promise<number> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const now = new Date().toISOString();
  let count = 0;
  await db.transaction('rw', [db.products, db.auditLogs], async () => {
    for (const id of productIds) {
      const updated = await db.products.update(id, { categoryId, updatedAt: now });
      if (updated) count++;
    }
    await recordAudit({
      user: actor.user,
      action: 'PRODUCT_BULK_CATEGORY',
      entity: 'Product',
      entityId: categoryId,
      newValue: { count, categoryId },
    });
  });
  return count;
}

export async function saveCategory(actor: AuthSession, category: Partial<Category> & { name: string; nameAr: string }): Promise<Category> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const now = new Date().toISOString();
  const existing = category.id ? await db.categories.get(category.id) : undefined;
  const rec: Category = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...category,
    id: existing?.id || category.id || randomId('cat'),
    name: category.name.trim(),
    nameAr: category.nameAr.trim(),
    nameFr: (category.nameFr ?? existing?.nameFr ?? category.name).trim(),
    color: category.color || existing?.color || '#0f766e',
    displayOrder: category.displayOrder ?? existing?.displayOrder ?? 100,
    isActive: category.isActive ?? existing?.isActive ?? true,
    updatedAt: now,
  };
  await db.categories.put(rec);
  await recordAudit({
    user: actor.user,
    action: existing ? 'CATEGORY_UPDATE' : 'CATEGORY_CREATE',
    entity: 'Category',
    entityId: rec.id,
    newValue: { name: rec.name, nameAr: rec.nameAr },
  });
  return rec;
}

export async function deleteOrArchiveCategory(
  actor: AuthSession,
  categoryId: string
): Promise<'archived' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const cat = await db.categories.get(categoryId);
  if (!cat) throw new Error('Category not found');

  const prodRefs = await db.products.where('categoryId').equals(categoryId).count();
  const childRefs = await db.categories.where('parentId').equals(categoryId).count();
  if (prodRefs > 0 || childRefs > 0) {
    await db.categories.update(categoryId, {
      isActive: false,
      updatedAt: new Date().toISOString(),
    });
    await recordAudit({
      user: actor.user,
      action: 'CATEGORY_ARCHIVE',
      entity: 'Category',
      entityId: categoryId,
      reason: 'Category is referenced by products or subcategories; archived safely.',
    });
    return 'archived';
  }

  await db.categories.delete(categoryId);
  await recordAudit({
    user: actor.user,
    action: 'CATEGORY_DELETE',
    entity: 'Category',
    entityId: categoryId,
    previousValue: { name: cat.name, nameAr: cat.nameAr },
  });
  return 'deleted';
}

export async function saveBrand(actor: AuthSession, brand: Partial<Brand> & { name: string }): Promise<Brand> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const now = new Date().toISOString();
  const existing = brand.id ? await db.brands.get(brand.id) : undefined;
  const rec: Brand = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...brand,
    id: existing?.id || brand.id || randomId('brand'),
    name: brand.name.trim(),
    isActive: brand.isActive ?? true,
    updatedAt: now,
  };
  await db.brands.put(rec);
  await recordAudit({
    user: actor.user,
    action: existing ? 'BRAND_UPDATE' : 'BRAND_CREATE',
    entity: 'Brand',
    entityId: rec.id,
    newValue: { name: rec.name },
  });
  return rec;
}

export async function deleteOrArchiveBrand(
  actor: AuthSession,
  brandId: string
): Promise<'archived' | 'deleted'> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const brand = await db.brands.get(brandId);
  if (!brand) throw new Error('Brand not found');

  const prodRefs = await db.products.where('brandId').equals(brandId).count();
  if (prodRefs > 0) {
    await db.brands.update(brandId, {
      isActive: false,
      updatedAt: new Date().toISOString(),
    });
    await recordAudit({
      user: actor.user,
      action: 'BRAND_ARCHIVE',
      entity: 'Brand',
      entityId: brandId,
      reason: 'Brand is referenced by existing products; archived safely.',
    });
    return 'archived';
  }

  await db.brands.delete(brandId);
  await recordAudit({
    user: actor.user,
    action: 'BRAND_DELETE',
    entity: 'Brand',
    entityId: brandId,
    previousValue: { name: brand.name },
  });
  return 'deleted';
}

export async function restoreCategory(actor: AuthSession, categoryId: string): Promise<Category> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const cat = await db.categories.get(categoryId);
  if (!cat) throw new Error('Category not found');
  const now = new Date().toISOString();
  await db.categories.update(categoryId, { isActive: true, updatedAt: now });
  await recordAudit({
    user: actor.user,
    action: 'CATEGORY_RESTORE',
    entity: 'Category',
    entityId: categoryId,
    newValue: { isActive: true },
  });
  return (await db.categories.get(categoryId))!;
}

export async function restoreBrand(actor: AuthSession, brandId: string): Promise<Brand> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const brand = await db.brands.get(brandId);
  if (!brand) throw new Error('Brand not found');
  const now = new Date().toISOString();
  await db.brands.update(brandId, { isActive: true, updatedAt: now });
  await recordAudit({
    user: actor.user,
    action: 'BRAND_RESTORE',
    entity: 'Brand',
    entityId: brandId,
    newValue: { isActive: true },
  });
  return (await db.brands.get(brandId))!;
}

export async function saveUnit(actor: AuthSession, unit: Partial<Unit> & { code: string; name: string; nameAr: string }): Promise<Unit> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const now = new Date().toISOString();
  const existing = unit.id ? await db.units.get(unit.id) : undefined;
  const rec: Unit = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...unit,
    id: existing?.id || unit.id || randomId('unit'),
    code: unit.code.trim().toUpperCase(),
    name: unit.name.trim(),
    nameAr: unit.nameAr.trim(),
    nameFr: (unit.nameFr ?? unit.name).trim(),
    allowFractional: unit.allowFractional ?? false,
    updatedAt: now,
  };
  await db.units.put(rec);
  await recordAudit({
    user: actor.user,
    action: existing ? 'UNIT_UPDATE' : 'UNIT_CREATE',
    entity: 'Unit',
    entityId: rec.id,
    newValue: { code: rec.code, name: rec.name },
  });
  return rec;
}

export async function deleteUnit(actor: AuthSession, unitId: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const unit = await db.units.get(unitId);
  if (!unit) throw new Error('Unit not found');

  const prodRefs = await db.products.filter((p) => p.unitId === unitId).count();
  const convRefs = await db.unitConversions.where('unitId').equals(unitId).count();
  if (prodRefs > 0 || convRefs > 0) {
    throw new Error('Cannot delete unit referenced by active products or unit conversions');
  }
  await db.units.delete(unitId);
  await recordAudit({
    user: actor.user,
    action: 'UNIT_DELETE',
    entity: 'Unit',
    entityId: unitId,
    previousValue: { code: unit.code, name: unit.name },
  });
}

export interface ImportProductRow {
  sku: string;
  primaryBarcode: string;
  name: string;
  nameAr: string;
  categoryId: string;
  unitId: string;
  costMajor: number;
  retailPriceMajor: number;
  wholesalePriceMajor?: number;
  currentStock?: number;
}

export async function importProductsBatch(
  actor: AuthSession,
  rows: ImportProductRow[],
  onDuplicate: 'skip' | 'update' = 'skip'
): Promise<{ created: number; updated: number; skipped: number; errors: string[] }> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  let created = 0;
  let updated = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    try {
      if (!Number.isFinite(r.costMajor) || r.costMajor < 0 || !Number.isFinite(r.retailPriceMajor) || r.retailPriceMajor < 0) {
        throw new Error('Invalid negative or NaN cost/price');
      }
      if (r.currentStock !== undefined && (!Number.isFinite(r.currentStock) || r.currentStock < 0)) {
        throw new Error('Invalid negative stock quantity');
      }
      const existing =
        (await db.products.where('primaryBarcode').equals(r.primaryBarcode).first()) ||
        (await db.products.where('sku').equals(r.sku).first());

      if (existing) {
        if (onDuplicate === 'skip') {
          skipped++;
          continue;
        }
        await saveProduct(actor, {
          ...existing,
          name: r.name,
          nameAr: r.nameAr || r.name,
          categoryId: r.categoryId,
          unitId: r.unitId,
          costMinor: toMinor(r.costMajor),
          retailPriceMinor: toMinor(r.retailPriceMajor),
          wholesalePriceMinor: toMinor(r.wholesalePriceMajor ?? r.retailPriceMajor),
        });
        updated++;
      } else {
        await saveProduct(actor, {
          sku: r.sku,
          primaryBarcode: r.primaryBarcode,
          name: r.name,
          nameAr: r.nameAr || r.name,
          categoryId: r.categoryId,
          unitId: r.unitId,
          costMinor: toMinor(r.costMajor),
          retailPriceMinor: toMinor(r.retailPriceMajor),
          wholesalePriceMinor: toMinor(r.wholesalePriceMajor ?? r.retailPriceMajor),
          currentStock: r.currentStock ?? 0,
        });
        created++;
      }
    } catch (err) {
      errors.push(`Row ${i + 1}: ${(err as Error).message}`);
    }
  }

  return { created, updated, skipped, errors };
}

export async function saveUnitConversion(
  actor: AuthSession,
  input: {
    id?: string;
    productId: string;
    unitId: string;
    factorToBase: number;
    barcode?: string;
    sellingPriceMinor?: number;
  }
): Promise<UnitConversion> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  if (input.factorToBase <= 0) throw new Error('Conversion factor must be positive');
  const now = new Date().toISOString();
  const existing = input.id ? await db.unitConversions.get(input.id) : undefined;
  const rec: UnitConversion = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    id: existing?.id || input.id || randomId('uc'),
    productId: input.productId,
    unitId: input.unitId,
    factorToBase: input.factorToBase,
    barcode: input.barcode?.trim() || undefined,
    sellingPriceMinor: input.sellingPriceMinor,
    syncVersion: (existing?.syncVersion || 0) + 1,
    updatedAt: now,
  };
  await db.unitConversions.put(rec);
  return rec;
}

export async function deleteUnitConversion(actor: AuthSession, id: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  await db.unitConversions.delete(id);
}

export async function saveProductVariant(
  actor: AuthSession,
  input: {
    id?: string;
    productId: string;
    name: string;
    sku: string;
    barcode: string;
    costMinor: number;
    priceMinor: number;
    stock: number;
  }
): Promise<ProductVariant> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  const now = new Date().toISOString();
  const existing = input.id ? await db.productVariants.get(input.id) : undefined;
  const rec: ProductVariant = {
    ...(existing || makeSyncMeta('store_main', 'branch_main', now)),
    ...input,
    id: existing?.id || input.id || randomId('var'),
    name: input.name.trim(),
    sku: input.sku.trim(),
    barcode: input.barcode.trim(),
    syncVersion: (existing?.syncVersion || 0) + 1,
    updatedAt: now,
  };
  await db.productVariants.put(rec);
  return rec;
}

export async function deleteProductVariant(actor: AuthSession, id: string): Promise<void> {
  assertPermission(actor.user, actor.role, PERMISSIONS.PRODUCTS_MANAGE);
  await db.productVariants.delete(id);
}

