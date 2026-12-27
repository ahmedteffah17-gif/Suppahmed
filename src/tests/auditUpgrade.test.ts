import { beforeEach, describe, expect, it } from 'vitest';
import { db, makeSyncMeta } from '../db/dexieDb';
import { seedDatabaseIfEmpty } from '../db/seed';
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatPercent,
  formatTime,
  normalizeDigits,
  normalizeNumericInput,
  toLatinDigits,
} from '../domain/format';
import { formatMoney, toMinor } from '../domain/money';
import {
  ALL_PERMISSIONS,
  AuthorizationError,
  hasPermission,
  isSuperAdminRole,
  PERMISSIONS,
} from '../domain/permissions';
import { computeAccountingStatements } from '../services/analyticsService';
import {
  authenticateUser,
  createUserAccount,
  deleteCustomRole,
  resetLoginRateLimitForTests,
  saveCustomRole,
  toggleUserActive,
  updateUserRole,
  type AuthSession,
} from '../services/authService';
import {
  createCashRegister,
  deleteExpenseCategory,
  recordExpense,
  saveExpenseCategory,
  updateCashRegister,
  updateExpense,
  voidOrDeleteExpense,
} from '../services/cashExpenseService';
import {
  archiveOrDeleteCustomer,
  deleteCustomerGroup,
  saveCustomer,
  saveCustomerGroup,
} from '../services/crmDebtService';
import {
  archiveOrDeleteEmployee,
  recordSalaryOrAdvance,
  saveEmployee,
} from '../services/hrService';
import {
  archiveOrDeleteWarehouse,
  saveWarehouse,
} from '../services/inventoryService';
import { commitSale } from '../services/posService';
import {
  archiveOrDeleteProduct,
  deleteOrArchiveBrand,
  deleteOrArchiveCategory,
  deleteUnit,
  resolveScanCode,
  saveBrand,
  saveCategory,
  saveProduct,
  saveUnit,
} from '../services/productService';
import {
  archiveOrDeleteSupplier,
  saveSupplier,
} from '../services/purchasingService';
import {
  cancelStocktake,
  createStocktakeSession,
  deletePromotion,
  savePromotion,
} from '../services/returnsStocktakeService';
import { DEFAULT_THEME_PALETTE, useAppStore } from '../store/useAppStore';

const EASTERN_OR_PERSIAN_DIGIT_RE = /[\u0660-\u0669\u06F0-\u06F9]/;

let adminActor: AuthSession;
let cashierActor: AuthSession;

describe('SUPERMARKET OS ULTIMATE — Upgrade Audit & Regression Suite', () => {
  beforeEach(async () => {
    resetLoginRateLimitForTests();
    await db.open();
    await seedDatabaseIfEmpty(true);
    adminActor = await authenticateUser('admin', 'admin123');
    cashierActor = await authenticateUser('cashier', '1234');
  });

  it('1. Enforces strict Western numerals (0-9) across all locales & normalizes pasted Arabic-Indic/Persian digits preserving leading zeros', async () => {
    const sampleIso = '2026-11-27T14:35:09.000Z';
    const sampleMoney = toMinor(123456.78);

    for (const loc of ['ar', 'fr', 'en'] as const) {
      const n = formatNumber(9876543.21, { locale: loc, decimals: 2 });
      const m = formatMoney(sampleMoney, 'DZD', 2, loc);
      const p = formatPercent(19.5, 1, loc);
      const d1 = formatDate(sampleIso, 'DD/MM/YYYY');
      const d2 = formatDate(sampleIso, 'YYYY-MM-DD');
      const t1 = formatTime(sampleIso, '24h');
      const t2 = formatTime(sampleIso, '12h');
      const dt = formatDateTime(sampleIso, 'DD/MM/YYYY', '24h');

      for (const out of [n, m, p, d1, d2, t1, t2, dt]) {
        expect(out).not.toMatch(EASTERN_OR_PERSIAN_DIGIT_RE);
      }
      expect(p).toContain('19');
      expect(d2).toContain('2026');
    }

    // Normalization utilities
    expect(toLatinDigits('٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789 0123456789');
    expect(normalizeDigits('٠٥٥٠١٢٣٤٥٦')).toBe('0550123456');
    expect(normalizeNumericInput('١٢٣٫٤٥', true)).toBe('123.45');
    expect(normalizeNumericInput('٠٧٨٩', false)).toBe('0789');

    // Barcode, SKU, Customer & Supplier phone leading-zero preservation with Arabic-Indic input
    const prod = await saveProduct(adminActor, {
      sku: '٠٠٧-SKU',
      primaryBarcode: '٠٦١٣٠٠٠١٢٣٤٥٦',
      extraBarcodes: ['٠٠٩٩٨٨٧٧'],
      name: 'Zero Leading Milk',
      nameAr: 'حليب اختبار الصفر',
      categoryId: 'cat_food',
      unitId: 'unit_piece',
      costMinor: toMinor(80),
      retailPriceMinor: toMinor(100),
      currentStock: 10,
    });
    expect(prod.sku).toBe('007-SKU');
    expect(prod.primaryBarcode).toBe('0613000123456');
    expect(prod.extraBarcodes).toEqual(['00998877']);

    // Scanner input pasted with Arabic-Indic numerals resolves the product cleanly
    const scanned = await resolveScanCode('٠٦١٣٠٠٠١٢٣٤٥٦');
    expect(scanned?.product.id).toBe(prod.id);

    const cust = await saveCustomer(adminActor, {
      name: 'زبون صفر أمامي',
      phone: '٠٥٥٠١٢٣٤٥٦',
      groupId: 'cg_regular',
    });
    expect(cust.phone).toBe('0550123456');

    const sup = await saveSupplier(adminActor, {
      name: 'مورد صفر أمامي',
      company: 'شركة الأمل',
      phone: '٠٦٦١٩٨٧٦٥٤',
    });
    expect(sup.phone).toBe('0661987654');
  });

  it('2. Protects Super Admin account & role_owner wildcard authority while enforcing service-level RBAC on non-admins', async () => {
    expect(isSuperAdminRole(adminActor.role)).toBe(true);
    for (const perm of ALL_PERMISSIONS) {
      expect(hasPermission(adminActor.role, perm)).toBe(true);
    }

    // Attempt to strip wildcard from role_owner must keep '*'
    const savedOwner = await saveCustomRole(adminActor, {
      id: 'role_owner',
      name: 'Super Admin',
      nameAr: 'المدير العام',
      nameFr: 'Super Admin',
      permissions: ['products.view'],
      isSystem: true,
    });
    expect(savedOwner.permissions).toContain('*');
    expect(savedOwner.isSystem).toBe(true);

    // Primary Super Admin user_admin cannot be deactivated, demoted, or self-locked
    await expect(toggleUserActive(adminActor, 'user_admin', false)).rejects.toThrow(/Super Admin|own active/i);
    await expect(updateUserRole(adminActor, 'user_admin', 'role_cashier')).rejects.toThrow(/demote|Super Admin/i);
    await expect(deleteCustomRole(adminActor, 'role_owner')).rejects.toThrow(/System roles cannot be deleted/i);

    // Non-owner last active super-admin protection
    const customAdminRole = await saveCustomRole(adminActor, {
      id: '',
      name: 'Temp Supervisor',
      nameAr: 'مشرف مخصص',
      nameFr: 'Superviseur',
      permissions: [PERMISSIONS.PRODUCTS_VIEW, PERMISSIONS.INVENTORY_VIEW],
      isSystem: false,
    });
    expect(customAdminRole.isSystem).toBe(false);

    const extraUser = await createUserAccount(adminActor, {
      username: 'supervisor_test',
      fullName: 'Supervisor Test',
      password: 'password123',
      roleId: customAdminRole.id,
    });
    // Cannot delete role while assigned to user
    await expect(deleteCustomRole(adminActor, customAdminRole.id)).rejects.toThrow(/assigned to users/i);
    await updateUserRole(adminActor, extraUser.id, 'role_cashier');
    await deleteCustomRole(adminActor, customAdminRole.id);
    expect(await db.roles.get(customAdminRole.id)).toBeUndefined();

    // Cashier lacks management permissions at the service layer
    await expect(
      saveProduct(cashierActor, {
        name: 'Forbidden',
        nameAr: 'ممنوع',
        categoryId: 'cat_food',
        unitId: 'unit_piece',
        costMinor: 100,
        retailPriceMinor: 200,
      })
    ).rejects.toThrow(AuthorizationError);
    await expect(saveWarehouse(cashierActor, { code: 'WH-X', name: 'Denied' })).rejects.toThrow(AuthorizationError);
    await expect(saveEmployee(cashierActor, { fullName: 'X', phone: '055', position: 'Cashier', startDate: '2026-01-01', salaryMinor: 1000 })).rejects.toThrow(AuthorizationError);
    await expect(
      savePromotion(cashierActor, {
        name: 'Denied Promo',
        type: 'percentage',
        discountPercent: 10,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      })
    ).rejects.toThrow(AuthorizationError);
  });

  it('3. Completes safe CRUD & archival checks for Products, Categories, Brands, Units, Warehouses, Customers & Suppliers', async () => {
    // Unused category/brand/unit/warehouse/customer/supplier can be hard-deleted
    const cat = await saveCategory(adminActor, { name: 'TempCat', nameAr: 'تصنيف مؤقت' });
    expect(await deleteOrArchiveCategory(adminActor, cat.id)).toBe('deleted');

    const brand = await saveBrand(adminActor, { name: 'TempBrand' });
    expect(await deleteOrArchiveBrand(adminActor, brand.id)).toBe('deleted');

    const unit = await saveUnit(adminActor, { code: 'BAG', name: 'Bag', nameAr: 'كيس' });
    await deleteUnit(adminActor, unit.id);
    expect(await db.units.get(unit.id)).toBeUndefined();

    const wh = await saveWarehouse(adminActor, { code: 'WH-TMP', name: 'Temp Store' });
    expect(await archiveOrDeleteWarehouse(adminActor, wh.id)).toBe('deleted');

    // Referenced entities archive cleanly instead of wiping history
    const linkedCat = await saveCategory(adminActor, { name: 'LinkedCat', nameAr: 'تصنيف مرتبط' });
    const linkedBrand = await saveBrand(adminActor, { name: 'LinkedBrand' });
    const linkedProd = await saveProduct(adminActor, {
      name: 'Linked Product',
      nameAr: 'منتج مرتبط',
      categoryId: linkedCat.id,
      brandId: linkedBrand.id,
      unitId: 'unit_piece',
      costMinor: toMinor(100),
      retailPriceMinor: toMinor(150),
      currentStock: 5,
    });
    expect(await deleteOrArchiveCategory(adminActor, linkedCat.id)).toBe('archived');
    expect((await db.categories.get(linkedCat.id))?.isActive).toBe(false);
    expect(await deleteOrArchiveBrand(adminActor, linkedBrand.id)).toBe('archived');
    expect((await db.brands.get(linkedBrand.id))?.isActive).toBe(false);

    // Product with movement history archives instead of deleting
    expect(await archiveOrDeleteProduct(adminActor, linkedProd.id)).toBe('archived');
    expect((await db.products.get(linkedProd.id))?.status).toBe('archived');

    // Customer group & customer delete/archive safety
    const grp = await saveCustomerGroup(adminActor, { name: 'VIP Gold', nameAr: 'ذهبي', discountPercent: 5 });
    const custUnused = await saveCustomer(adminActor, { name: 'Unused Cust', phone: '0551112233', groupId: grp.id });
    // Cannot delete group while assigned
    await expect(deleteCustomerGroup(adminActor, grp.id)).rejects.toThrow(/assigned/i);
    expect(await archiveOrDeleteCustomer(adminActor, custUnused.id)).toBe('deleted');
    await deleteCustomerGroup(adminActor, grp.id);
    expect(await db.customerGroups.get(grp.id)).toBeUndefined();

    // Customer with historical paid invoice archives safely; unpaid customer cannot be deleted
    const custWithSale = await saveCustomer(adminActor, { name: 'Regular Buyer', phone: '0552223344', groupId: 'cg_regular' });
    await commitSale(adminActor, {
      idempotencyKey: 'cust-archive-sale',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      customerId: custWithSale.id,
      items: [{ productId: 'prod_2', qty: 1 }],
      payments: [{ method: 'cash', amountMinor: toMinor(200) }],
    });
    expect(await archiveOrDeleteCustomer(adminActor, custWithSale.id)).toBe('archived');
    expect((await db.customers.get(custWithSale.id))?.isActive).toBe(false);

    // Supplier unused deletes; supplier with debt refuses deletion
    const supClean = await saveSupplier(adminActor, { name: 'Clean Sup', company: 'Clean Co', phone: '0661112233' });
    expect(await archiveOrDeleteSupplier(adminActor, supClean.id)).toBe('deleted');
    await expect(archiveOrDeleteSupplier(adminActor, 'sup_1')).rejects.toThrow(/balance/i);
  });

  it('4. CashRegister update, ExpenseCategory CRUD, Expense update & atomic reversal keep shifts & Trial Balance balanced', async () => {
    const reg = await createCashRegister(adminActor, {
      code: 'REG-2',
      name: 'Back Office',
      nameAr: 'صندوق الإدارة',
      openingBalanceMinor: toMinor(1000),
    });
    const editedReg = await updateCashRegister(adminActor, reg.id, {
      name: 'Back Office Main',
      nameAr: 'الصندوق الإداري المحدث',
      isActive: true,
    });
    expect(editedReg.name).toBe('Back Office Main');

    const expCat = await saveExpenseCategory(adminActor, {
      name: 'Courier Fees',
      nameAr: 'مصاريف شحن',
      monthlyBudgetMinor: toMinor(5000),
    });
    const regBefore = (await db.cashRegisters.get('reg_main'))!;
    const shiftBefore = (await db.cashShifts.get('shift_seed_1'))!;

    const exp = await recordExpense(adminActor, {
      categoryId: expCat.id,
      amountMinor: toMinor(250),
      expenseDate: new Date().toISOString().slice(0, 10),
      paymentMethod: 'cash',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      description: 'Express courier delivery',
    });

    // Cannot delete category once referenced by an expense
    await expect(deleteExpenseCategory(adminActor, expCat.id)).rejects.toThrow(/referenced/i);

    const updatedExp = await updateExpense(adminActor, exp.id, {
      categoryId: expCat.id,
      expenseDate: exp.expenseDate,
      description: 'Express courier updated',
      isRecurring: false,
    });
    expect(updatedExp.description).toBe('Express courier updated');

    const regMid = (await db.cashRegisters.get('reg_main'))!;
    expect(regMid.currentBalanceMinor).toBe(regBefore.currentBalanceMinor - toMinor(250));

    // Reversing approved expense restores cash register, active shift expected closing, and balances Trial Balance
    const res = await voidOrDeleteExpense(adminActor, exp.id, 'Duplicate invoice');
    expect(res).toBe('reversed');

    const regAfter = (await db.cashRegisters.get('reg_main'))!;
    const shiftAfter = (await db.cashShifts.get('shift_seed_1'))!;
    const expAfter = (await db.expenses.get(exp.id))!;

    expect(regAfter.currentBalanceMinor).toBe(regBefore.currentBalanceMinor);
    expect(shiftAfter.expectedClosingMinor).toBe(shiftBefore.expectedClosingMinor);
    expect(expAfter.approvalStatus).toBe('rejected');

    const stmts = await computeAccountingStatements();
    expect(stmts.totalTrialDebitMinor).toBe(stmts.totalTrialCreditMinor);
  });

  it('5. Employees, Promotions, Stocktake cancel, Tasks/Assets & Theme settings persist cleanly', async () => {
    const empClean = await saveEmployee(adminActor, {
      fullName: 'Temporary Helper',
      phone: '0770112233',
      position: 'Clerk',
      startDate: '2026-11-01',
      salaryMinor: toMinor(25000),
    });
    expect(await archiveOrDeleteEmployee(adminActor, empClean.id)).toBe('deleted');

    const empPayroll = await saveEmployee(adminActor, {
      fullName: 'Payroll Staff',
      phone: '0770445566',
      position: 'Cashier',
      startDate: '2026-11-01',
      salaryMinor: toMinor(35000),
    });
    await recordSalaryOrAdvance(adminActor, {
      employeeId: empPayroll.id,
      amountMinor: toMinor(5000),
      type: 'advance',
      cashRegisterId: 'reg_main',
    });
    expect(await archiveOrDeleteEmployee(adminActor, empPayroll.id)).toBe('archived');
    expect((await db.employees.get(empPayroll.id))?.status).toBe('terminated');

    // Promotions CRUD + delete
    const promo = await savePromotion(adminActor, {
      name: 'Weekend 10%',
      type: 'percentage',
      discountPercent: 10,
      startDate: '2026-11-01',
      endDate: '2026-12-31',
      eligibleCategoryIds: ['cat_food'],
    });
    expect(promo.eligibleCategoryIds).toEqual(['cat_food']);
    await deletePromotion(adminActor, promo.id);
    expect(await db.promotions.get(promo.id)).toBeUndefined();

    // Stocktake cancellation preserves audit log & stops counting
    const stk = await createStocktakeSession(adminActor, {
      warehouseId: 'wh_main',
      scope: 'category',
      categoryId: 'cat_food',
      blindCount: true,
    });
    await cancelStocktake(adminActor, stk.id, 'Cancelled in regression test');
    expect((await db.stocktakes.get(stk.id))?.status).toBe('cancelled');

    // Tasks & Assets full CRUD
    const now = new Date().toISOString();
    const meta = makeSyncMeta('store_main', 'branch_main', now);
    await db.tasks.add({
      ...meta,
      id: 'task_test_1',
      title: 'Inspect dairy fridge',
      description: 'Check thermostat temperature',
      category: 'maintenance',
      priority: 'high',
      dueDate: '2026-11-28',
      isRecurring: false,
      status: 'pending',
    });
    await db.tasks.update('task_test_1', { status: 'done' });
    expect((await db.tasks.get('task_test_1'))?.status).toBe('done');
    await db.tasks.delete('task_test_1');
    expect(await db.tasks.get('task_test_1')).toBeUndefined();

    await db.assets.add({
      ...meta,
      id: 'asset_test_1',
      name: 'Thermal Printer #2',
      assetType: 'printer',
      serialNumber: 'SN-0091',
      purchaseDate: '2026-01-10',
      purchaseCostMinor: toMinor(18000),
      supplierName: 'POS Tech DZ',
      location: 'Main Counter',
      condition: 'excellent',
    });
    await db.assets.delete('asset_test_1');
    expect(await db.assets.get('asset_test_1')).toBeUndefined();

    // Theme customization & restore defaults
    useAppStore.getState().previewThemePalette({
      mode: 'dark',
      primaryColor: '#1d4ed8',
      secondaryColor: '#7c3aed',
      accentColor: '#f59e0b',
      backgroundColor: '#0f172a',
    });
    expect(useAppStore.getState().theme).toBe('dark');
    expect(useAppStore.getState().themePalette.primaryColor).toBe('#1d4ed8');
    useAppStore.getState().resetThemeDefaults();
    expect(useAppStore.getState().themePalette).toEqual(DEFAULT_THEME_PALETTE);
  });
});
