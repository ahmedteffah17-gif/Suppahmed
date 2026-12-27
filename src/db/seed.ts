import { computeEan13CheckDigit } from '../domain/barcode';
import { toMinor } from '../domain/money';
import { ALL_PERMISSIONS, PERMISSIONS } from '../domain/permissions';
import type {
  Asset,
  Batch,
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
  Product,
  Promotion,
  Role,
  Sale,
  SaleItem,
  StockBalance,
  StockMovement,
  StoreProfile,
  Supplier,
  TaskItem,
  Unit,
  User,
  Warehouse,
} from '../domain/types';
import { generateSalt, hashPassword } from './crypto';
import { db, makeSyncMeta } from './dexieDb';

function ean(prefix12: string): string {
  return `${prefix12}${computeEan13CheckDigit(prefix12)}`;
}

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function pastDaysIso(days: number, hour = 11): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, 15, 0, 0);
  return d.toISOString();
}

export async function seedDatabaseIfEmpty(force = false): Promise<boolean> {
  const storeCount = await db.stores.count();
  if (storeCount > 0 && !force) {
    return false;
  }

  const now = new Date().toISOString();
  const meta = makeSyncMeta('store_main', 'branch_main', now);

  const storeProfile: StoreProfile = {
    ...meta,
    id: 'store_main',
    name: 'El Nour Supermarket',
    nameAr: 'سوبرماركت النور المركزي',
    nameFr: 'Supermarché El Nour',
    description: 'متجر مواد غذائية وتجهيزات منزلية متكامل',
    address: 'حي الاستقلال، شارع ديدوش مراد، الجزائر',
    phone: '0550 42 18 90',
    email: 'contact@elnour-market.dz',
    commercialRegister: 'RC 16/00-4829104B22',
    taxId: 'NIF 002216048291042',
    openingHours: '07:30 - 23:00',
    receiptHeader: 'مرحباً بكم في سوبرماركت النور\nجودة وأسعار تنافسية يومياً',
    invoiceFooter: 'شكراً لتسوقكم معنا — البضاعة المباعة ترد أو تستبدل خلال 48 ساعة مع الفاتورة',
    brandColor: '#0f766e',
    themeMode: 'light',
    primaryColor: '#0f766e',
    secondaryColor: '#0284c7',
    accentColor: '#d97706',
    backgroundColor: '#f8fafc',
    currencyCode: 'DZD',
    currencySymbol: 'د.ج',
    decimalPlaces: 2,
    defaultLanguage: 'ar',
    dateFormat: 'DD/MM/YYYY',
    timeFormat: '24h',
    taxEnabled: false,
    defaultTaxRatePercent: 19,
    allowNegativeStock: false,
    enableDoubleEntry: true,
    expiryAlertDays: [90, 60, 30, 15, 7],
    autoLockMinutes: 15,
  };

  const roles: Role[] = [
    {
      ...meta,
      id: 'role_owner',
      name: 'Owner / Administrator',
      nameAr: 'المالك / المدير العام',
      nameFr: 'Propriétaire / Administrateur',
      permissions: ['*', ...ALL_PERMISSIONS],
      isSystem: true,
    },
    {
      ...meta,
      id: 'role_manager',
      name: 'Store Manager',
      nameAr: 'مدير المتجر',
      nameFr: 'Gérant de Magasin',
      permissions: [
        PERMISSIONS.POS_SELL,
        PERMISSIONS.POS_DISCOUNT,
        PERMISSIONS.PRODUCTS_VIEW,
        PERMISSIONS.PRODUCTS_MANAGE,
        PERMISSIONS.INVENTORY_VIEW,
        PERMISSIONS.INVENTORY_ADJUST,
        PERMISSIONS.PURCHASES_MANAGE,
        PERMISSIONS.SUPPLIERS_MANAGE,
        PERMISSIONS.CUSTOMERS_MANAGE,
        PERMISSIONS.DEBTS_SETTLE,
        PERMISSIONS.CASH_MANAGE,
        PERMISSIONS.CASH_CLOSE_SHIFT,
        PERMISSIONS.EXPENSES_MANAGE,
        PERMISSIONS.RETURNS_PROCESS,
        PERMISSIONS.PROMOTIONS_MANAGE,
        PERMISSIONS.STOCKTAKE_MANAGE,
        PERMISSIONS.ANALYTICS_VIEW,
        PERMISSIONS.AUDIT_VIEW,
      ],
      isSystem: true,
    },
    {
      ...meta,
      id: 'role_cashier',
      name: 'Cashier',
      nameAr: 'أمين صندوق (كاشير)',
      nameFr: 'Caissier',
      permissions: [
        PERMISSIONS.POS_SELL,
        PERMISSIONS.PRODUCTS_VIEW,
        PERMISSIONS.INVENTORY_VIEW,
        PERMISSIONS.CUSTOMERS_MANAGE,
        PERMISSIONS.CASH_CLOSE_SHIFT,
      ],
      isSystem: true,
    },
    {
      ...meta,
      id: 'role_inventory',
      name: 'Inventory Clerk',
      nameAr: 'مسؤول المخزون',
      nameFr: 'Gestionnaire de Stock',
      permissions: [
        PERMISSIONS.PRODUCTS_VIEW,
        PERMISSIONS.PRODUCTS_MANAGE,
        PERMISSIONS.INVENTORY_VIEW,
        PERMISSIONS.INVENTORY_ADJUST,
        PERMISSIONS.PURCHASES_MANAGE,
        PERMISSIONS.STOCKTAKE_MANAGE,
      ],
      isSystem: true,
    },
    {
      ...meta,
      id: 'role_accountant',
      name: 'Accountant',
      nameAr: 'محاسب',
      nameFr: 'Comptable',
      permissions: [
        PERMISSIONS.ANALYTICS_VIEW,
        PERMISSIONS.EXPENSES_MANAGE,
        PERMISSIONS.DEBTS_SETTLE,
        PERMISSIONS.CASH_MANAGE,
        PERMISSIONS.AUDIT_VIEW,
        PERMISSIONS.BACKUP_MANAGE,
      ],
      isSystem: true,
    },
  ];

  const adminSalt = generateSalt();
  const adminHash = await hashPassword('admin123', adminSalt);
  const cashierSalt = generateSalt();
  const cashierHash = await hashPassword('1234', cashierSalt);

  const users: User[] = [
    {
      ...meta,
      id: 'user_admin',
      username: 'admin',
      fullName: 'أحمد بن علي',
      roleId: 'role_owner',
      employeeId: 'emp_1',
      passwordHash: adminHash,
      passwordSalt: adminSalt,
      isActive: true,
      lastLoginAt: now,
    },
    {
      ...meta,
      id: 'user_cashier',
      username: 'cashier',
      fullName: 'يوسف منصوري',
      roleId: 'role_cashier',
      employeeId: 'emp_2',
      passwordHash: cashierHash,
      passwordSalt: cashierSalt,
      isActive: true,
    },
  ];

  const employees: Employee[] = [
    {
      ...meta,
      id: 'emp_1',
      fullName: 'أحمد بن علي',
      phone: '0550 42 18 90',
      address: 'الجزائر الوسطى',
      position: 'مدير المتجر',
      startDate: '2024-01-10',
      salaryMinor: toMinor(85000),
      status: 'active',
      notes: 'الحساب الرئيسي للإدارة',
      userId: 'user_admin',
    },
    {
      ...meta,
      id: 'emp_2',
      fullName: 'يوسف منصوري',
      phone: '0661 33 74 12',
      address: 'باب الزوار، الجزائر',
      position: 'أمين صندوق',
      startDate: '2025-03-01',
      salaryMinor: toMinor(45000),
      status: 'active',
      notes: 'فترة صباحية',
      userId: 'user_cashier',
    },
    {
      ...meta,
      id: 'emp_3',
      fullName: 'سمير قاسمي',
      phone: '0770 81 25 49',
      address: 'الحراش، الجزائر',
      position: 'مسؤول المخزون والاستلام',
      startDate: '2025-06-15',
      salaryMinor: toMinor(48000),
      status: 'active',
      notes: 'مراقبة الصلاحية والرفوف',
    },
  ];

  const categoriesData: Array<[string, string, string, string, string | null, string]> = [
    ['cat_food', 'Food', 'المواد الغذائية', 'Alimentation', null, '#0f766e'],
    ['cat_beverages', 'Beverages', 'المشروبات', 'Boissons', null, '#0284c7'],
    ['cat_water', 'Water', 'المياه المعدنية', 'Eau Minérale', 'cat_beverages', '#0ea5e9'],
    ['cat_juices', 'Juices', 'العصائر', 'Jus', 'cat_beverages', '#f59e0b'],
    ['cat_dairy', 'Dairy', 'الألبان ومشتقاتها', 'Produits Laitiers', 'cat_food', '#2563eb'],
    ['cat_cheese', 'Cheese', 'الأجبان', 'Fromages', 'cat_dairy', '#eab308'],
    ['cat_meat', 'Meat', 'اللحوم والدواجن', 'Viandes', 'cat_food', '#dc2626'],
    ['cat_frozen', 'Frozen Food', 'المجمدات', 'Surgelés', 'cat_food', '#0891b2'],
    ['cat_fruits', 'Fruits', 'الفواكه', 'Fruits', 'cat_food', '#16a34a'],
    ['cat_vegetables', 'Vegetables', 'الخضروات', 'Légumes', 'cat_food', '#15803d'],
    ['cat_snacks', 'Snacks', 'المقرمشات والحلويات', 'Snacks', 'cat_food', '#ea580c'],
    ['cat_chocolate', 'Chocolate', 'الشوكولاتة', 'Chocolat', 'cat_snacks', '#78350f'],
    ['cat_biscuits', 'Biscuits', 'البسكويت', 'Biscuits', 'cat_snacks', '#d97706'],
    ['cat_canned', 'Canned Food', 'المعلبات', 'Conserves', 'cat_food', '#b91c1c'],
    ['cat_rice', 'Rice', 'الأرز', 'Riz', 'cat_food', '#ca8a04'],
    ['cat_pasta', 'Pasta', 'العجائن والمكرونة', 'Pâtes', 'cat_food', '#d97706'],
    ['cat_flour', 'Flour & Semolina', 'الفرينة والسميد', 'Farine & Semoule', 'cat_food', '#a16207'],
    ['cat_sugar', 'Sugar', 'السكر', 'Sucre', 'cat_food', '#64748b'],
    ['cat_oil', 'Cooking Oil', 'زيوت الطبخ', 'Huiles de Cuisine', 'cat_food', '#eab308'],
    ['cat_spices', 'Spices', 'التوابل والبهارات', 'Épices', 'cat_food', '#9a3412'],
    ['cat_cleaning', 'Cleaning Products', 'مواد التنظيف', 'Produits Ménagers', null, '#0d9488'],
    ['cat_personal', 'Personal Care', 'العناية الشخصية', 'Hygiène Personnelle', null, '#4f46e5'],
    ['cat_cosmetics', 'Cosmetics', 'مستحضرات التجميل', 'Cosmétiques', 'cat_personal', '#db2777'],
    ['cat_paper', 'Paper Products', 'المنتجات الورقية', 'Produits en Papier', 'cat_cleaning', '#475569'],
    ['cat_household', 'Household Items', 'الأدوات المنزلية', 'Articles Ménagers', null, '#334155'],
    ['cat_baby', 'Baby Products', 'مستلزمات الأطفال', 'Produits Bébé', null, '#0284c7'],
    ['cat_other', 'Other', 'أخرى', 'Autres', null, '#64748b'],
  ];

  const categories: Category[] = categoriesData.map(([id, name, nameAr, nameFr, parentId, color], idx) => ({
    ...meta,
    id,
    name,
    nameAr,
    nameFr,
    parentId,
    color,
    displayOrder: idx + 1,
    isActive: true,
  }));

  const brands: Brand[] = [
    { ...meta, id: 'brand_cevital', name: 'Cevital', country: 'Algeria', isActive: true },
    { ...meta, id: 'brand_ifri', name: 'Ifri', country: 'Algeria', isActive: true },
    { ...meta, id: 'brand_candia', name: 'Candia', country: 'Algeria', isActive: true },
    { ...meta, id: 'brand_soummam', name: 'Soummam', country: 'Algeria', isActive: true },
    { ...meta, id: 'brand_sim', name: 'SIM', country: 'Algeria', isActive: true },
    { ...meta, id: 'brand_hamoud', name: 'Hamoud Boualem', country: 'Algeria', isActive: true },
    { ...meta, id: 'brand_bimo', name: 'Bimo', country: 'Algeria', isActive: true },
    { ...meta, id: 'brand_henkel', name: 'Henkel / Isis', country: 'Algeria', isActive: true },
  ];

  const units: Unit[] = [
    { ...meta, id: 'unit_piece', code: 'PCS', name: 'Piece', nameAr: 'قطعة', nameFr: 'Pièce', allowFractional: false },
    { ...meta, id: 'unit_kg', code: 'KG', name: 'Kilogram', nameAr: 'كيلوغرام', nameFr: 'Kilogramme', allowFractional: true },
    { ...meta, id: 'unit_liter', code: 'L', name: 'Liter', nameAr: 'لتر', nameFr: 'Litre', allowFractional: true },
    { ...meta, id: 'unit_pack', code: 'PACK', name: 'Pack', nameAr: 'حزمة', nameFr: 'Pack', allowFractional: false },
    { ...meta, id: 'unit_carton', code: 'CTN', name: 'Carton', nameAr: 'كرتونة', nameFr: 'Carton', allowFractional: false },
    { ...meta, id: 'unit_meter', code: 'M', name: 'Meter', nameAr: 'متر', nameFr: 'Mètre', allowFractional: true },
  ];

  const warehouses: Warehouse[] = [
    { ...meta, id: 'wh_main', code: 'WH-01', name: 'المتجر الرئيسي (صالة العرض)', location: 'الطابق الأرضي', isDefault: true, isActive: true },
    { ...meta, id: 'wh_reserve', code: 'WH-02', name: 'المخزن الاحتياطي', location: 'المستودع الخلفي', isDefault: false, isActive: true },
  ];

  const suppliers: Supplier[] = [
    {
      ...meta,
      id: 'sup_1',
      code: 'SUP-001',
      name: 'مؤسسة الأطلس للتوزيع الغذائي',
      company: 'SARL Atlas Distribution',
      phone: '021 65 44 10',
      address: 'المنطقة الصناعية رويبة، الجزائر',
      email: 'orders@atlas-dist.dz',
      taxRegistration: 'NIF 001616009821102',
      paymentTermsDays: 30,
      creditLimitMinor: toMinor(1500000),
      openingBalanceMinor: 0,
      currentBalanceMinor: toMinor(42500),
      isActive: true,
    },
    {
      ...meta,
      id: 'sup_2',
      code: 'SUP-002',
      name: 'موزع الألبان والمشروبات الوسطى',
      company: 'EURL Laiterie & Boissons',
      phone: '0551 90 12 34',
      address: 'بوفاريك، البليدة',
      email: 'sales@boissons-centre.dz',
      paymentTermsDays: 15,
      creditLimitMinor: toMinor(800000),
      openingBalanceMinor: 0,
      currentBalanceMinor: 0,
      isActive: true,
    },
    {
      ...meta,
      id: 'sup_3',
      code: 'SUP-003',
      name: 'شركة النقاء لمواد التنظيف',
      company: 'SPA Hygiène Pro',
      phone: '0770 40 19 88',
      address: 'سطيف، الجزائر',
      email: 'hygiene@pro.dz',
      paymentTermsDays: 30,
      creditLimitMinor: toMinor(600000),
      openingBalanceMinor: 0,
      currentBalanceMinor: toMinor(18000),
      isActive: true,
    },
  ];

  const customerGroups: CustomerGroup[] = [
    { ...meta, id: 'cg_regular', name: 'Regular Customers', nameAr: 'زبائن عاديون', nameFr: 'Clients Réguliers', discountPercent: 0, useWholesalePrice: false, isDefault: true },
    { ...meta, id: 'cg_wholesale', name: 'Wholesale Customers', nameAr: 'زبائن الجملة', nameFr: 'Clients Gros', discountPercent: 0, useWholesalePrice: true, isDefault: false },
    { ...meta, id: 'cg_vip', name: 'VIP Customers', nameAr: 'زبائن VIP', nameFr: 'Clients VIP', discountPercent: 5, useWholesalePrice: false, isDefault: false },
    { ...meta, id: 'cg_credit', name: 'Credit Customers', nameAr: 'زبائن الحساب الآجل', nameFr: 'Clients à Crédit', discountPercent: 0, useWholesalePrice: false, isDefault: false },
  ];

  const customers: Customer[] = [
    {
      ...meta,
      id: 'cust_1',
      code: 'CUST-001',
      name: 'كريم بوزيد',
      phone: '0552 11 45 78',
      address: 'حي النصر، عمارة 4',
      email: 'karim.b@email.dz',
      groupId: 'cg_credit',
      creditLimitMinor: toMinor(50000),
      currentBalanceMinor: toMinor(6400),
      loyaltyPoints: 140,
      totalSpentMinor: toMinor(38400),
      visitCount: 9,
      isActive: true,
    },
    {
      ...meta,
      id: 'cust_2',
      code: 'CUST-002',
      name: 'مخبزة السلام (جملة)',
      phone: '0661 88 22 09',
      address: 'شارع الاستقلال رقم 18',
      email: 'boulangerie.salam@email.dz',
      groupId: 'cg_wholesale',
      creditLimitMinor: toMinor(200000),
      currentBalanceMinor: toMinor(14500),
      loyaltyPoints: 520,
      totalSpentMinor: toMinor(185000),
      visitCount: 22,
      isActive: true,
    },
    {
      ...meta,
      id: 'cust_3',
      code: 'CUST-003',
      name: 'نادية مرابط',
      phone: '0772 34 66 91',
      address: 'الجزائر الوسطى',
      email: '',
      groupId: 'cg_vip',
      creditLimitMinor: toMinor(25000),
      currentBalanceMinor: 0,
      loyaltyPoints: 310,
      totalSpentMinor: toMinor(72000),
      visitCount: 15,
      isActive: true,
    },
  ];

  const productDefs: Array<{
    id: string;
    sku: string;
    barcode: string;
    name: string;
    nameAr: string;
    nameFr: string;
    cat: string;
    brand: string;
    unit: string;
    type: Product['productType'];
    cost: number;
    retail: number;
    wholesale: number;
    stock: number;
    min: number;
    sup: string;
    trackExp: boolean;
    expDays?: number;
    loc: string;
  }> = [
    { id: 'prod_1', sku: 'ELN-1001', barcode: ean('613011100001'), name: 'Elio Cooking Oil 5L', nameAr: 'زيت إيليو للطبخ 5 لتر', nameFr: 'Huile Elio 5L', cat: 'cat_oil', brand: 'brand_cevital', unit: 'unit_piece', type: 'standard', cost: 590, retail: 650, wholesale: 625, stock: 42, min: 10, sup: 'sup_1', trackExp: true, expDays: 240, loc: 'A1-01' },
    { id: 'prod_2', sku: 'ELN-1002', barcode: ean('613011100002'), name: 'Skor White Sugar 1kg', nameAr: 'سكر أبيض سكور 1 كغ', nameFr: 'Sucre Blanc 1kg', cat: 'cat_sugar', brand: 'brand_cevital', unit: 'unit_piece', type: 'standard', cost: 92, retail: 110, wholesale: 100, stock: 120, min: 25, sup: 'sup_1', trackExp: false, loc: 'A1-02' },
    { id: 'prod_3', sku: 'ELN-1003', barcode: ean('613011100003'), name: 'Ifri Mineral Water 1.5L (Pack 6)', nameAr: 'مياه إيفري 1.5 لتر (حزمة 6)', nameFr: 'Eau Ifri 1.5L x6', cat: 'cat_water', brand: 'brand_ifri', unit: 'unit_pack', type: 'pack', cost: 160, retail: 210, wholesale: 185, stock: 68, min: 15, sup: 'sup_2', trackExp: true, expDays: 320, loc: 'B2-01' },
    { id: 'prod_4', sku: 'ELN-1004', barcode: ean('613011100004'), name: 'Candia UHT Milk 1L', nameAr: 'حليب كانديا كامل الدسم 1 لتر', nameFr: 'Lait Candia 1L', cat: 'cat_dairy', brand: 'brand_candia', unit: 'unit_piece', type: 'standard', cost: 118, retail: 140, wholesale: 130, stock: 54, min: 20, sup: 'sup_2', trackExp: true, expDays: 22, loc: 'C1-01' },
    { id: 'prod_5', sku: 'ELN-1005', barcode: ean('613011100005'), name: 'Soummam Fruit Yogurt 100g', nameAr: 'ياغورت الصومام بالفواكه 100غ', nameFr: 'Yaourt Soummam 100g', cat: 'cat_dairy', brand: 'brand_soummam', unit: 'unit_piece', type: 'standard', cost: 28, retail: 35, wholesale: 32, stock: 85, min: 25, sup: 'sup_2', trackExp: true, expDays: 9, loc: 'C1-03' },
    { id: 'prod_6', sku: 'ELN-1006', barcode: ean('613011100006'), name: 'SIM Fine Semolina 5kg', nameAr: 'سميد سيم ناعم 5 كغ', nameFr: 'Semoule SIM Fine 5kg', cat: 'cat_flour', brand: 'brand_sim', unit: 'unit_piece', type: 'standard', cost: 320, retail: 380, wholesale: 350, stock: 28, min: 10, sup: 'sup_1', trackExp: true, expDays: 180, loc: 'A2-01' },
    { id: 'prod_7', sku: 'ELN-1007', barcode: ean('613011100007'), name: 'SIM Spaghetti Pasta 500g', nameAr: 'مكرونة سباغيتي سيم 500غ', nameFr: 'Spaghetti SIM 500g', cat: 'cat_pasta', brand: 'brand_sim', unit: 'unit_piece', type: 'standard', cost: 68, retail: 85, wholesale: 78, stock: 75, min: 20, sup: 'sup_1', trackExp: true, expDays: 290, loc: 'A2-04' },
    { id: 'prod_8', sku: 'ELN-1008', barcode: ean('613011100008'), name: 'Selecto Soda 1L', nameAr: 'مشروب سيليكتو حمود 1 لتر', nameFr: 'Selecto Hamoud 1L', cat: 'cat_beverages', brand: 'brand_hamoud', unit: 'unit_piece', type: 'standard', cost: 95, retail: 120, wholesale: 108, stock: 45, min: 15, sup: 'sup_2', trackExp: true, expDays: 140, loc: 'B1-02' },
    { id: 'prod_9', sku: 'ELN-1009', barcode: ean('613011100009'), name: 'Bimo Chocolate Biscuits 200g', nameAr: 'بسكويت بيمو بالشوكولاتة 200غ', nameFr: 'Biscuit Bimo 200g', cat: 'cat_biscuits', brand: 'brand_bimo', unit: 'unit_piece', type: 'standard', cost: 72, retail: 95, wholesale: 85, stock: 6, min: 15, sup: 'sup_1', trackExp: true, expDays: 85, loc: 'D1-01' },
    { id: 'prod_10', sku: 'ELN-1010', barcode: ean('613011100010'), name: 'Isis Laundry Detergent 2kg', nameAr: 'مسحوق غسيل إيزيس 2 كغ', nameFr: 'Lessive Isis 2kg', cat: 'cat_cleaning', brand: 'brand_henkel', unit: 'unit_piece', type: 'standard', cost: 430, retail: 520, wholesale: 485, stock: 19, min: 8, sup: 'sup_3', trackExp: false, loc: 'E1-01' },
    { id: 'prod_11', sku: 'ELN-1011', barcode: ean('613011100011'), name: 'Basmati Rice (Weighted)', nameAr: 'أرز بسمتي فاخر (بالوزن)', nameFr: 'Riz Basmati (Vrac kg)', cat: 'cat_rice', brand: 'brand_sim', unit: 'unit_kg', type: 'weighted', cost: 240, retail: 310, wholesale: 280, stock: 48.5, min: 15, sup: 'sup_1', trackExp: true, expDays: 360, loc: 'A3-02' },
    { id: 'prod_12', sku: 'ELN-1012', barcode: ean('613011100012'), name: 'Cheddar Cheese Block (Weighted)', nameAr: 'جبن شيدر أحمر (بالوزن)', nameFr: 'Fromage Cheddar (kg)', cat: 'cat_cheese', brand: 'brand_soummam', unit: 'unit_kg', type: 'weighted', cost: 980, retail: 1250, wholesale: 1150, stock: 12.4, min: 5, sup: 'sup_2', trackExp: true, expDays: 45, loc: 'C2-01' },
    { id: 'prod_13', sku: 'ELN-1013', barcode: ean('613011100013'), name: 'Fresh Red Apples (Weighted)', nameAr: 'تفاح أحمر طازج (بالوزن)', nameFr: 'Pommes Rouges (kg)', cat: 'cat_fruits', brand: 'brand_cevital', unit: 'unit_kg', type: 'weighted', cost: 220, retail: 290, wholesale: 260, stock: 0, min: 10, sup: 'sup_1', trackExp: true, expDays: 12, loc: 'F1-01' },
    { id: 'prod_14', sku: 'ELN-1014', barcode: ean('613011100014'), name: 'Canned Tomato Paste 800g', nameAr: 'طماطم مصبرة 800غ', nameFr: 'Concentré de Tomate 800g', cat: 'cat_canned', brand: 'brand_cevital', unit: 'unit_piece', type: 'standard', cost: 185, retail: 230, wholesale: 210, stock: 34, min: 12, sup: 'sup_1', trackExp: true, expDays: -4, loc: 'A4-01' },
  ];

  const products: Product[] = productDefs.map((d) => ({
    ...meta,
    id: d.id,
    sku: d.sku,
    primaryBarcode: d.barcode,
    extraBarcodes: [],
    qrCode: JSON.stringify({ app: 'SUPERMARKET_OS', id: d.id, sku: d.sku, barcode: d.barcode }),
    name: d.name,
    nameAr: d.nameAr,
    nameFr: d.nameFr,
    categoryId: d.cat,
    brandId: d.brand,
    unitId: d.unit,
    productType: d.type,
    costMinor: toMinor(d.cost),
    lastPurchaseCostMinor: toMinor(d.cost),
    avgCostMinor: toMinor(d.cost),
    retailPriceMinor: toMinor(d.retail),
    wholesalePriceMinor: toMinor(d.wholesale),
    minAllowedPriceMinor: toMinor(d.cost),
    suggestedPriceMinor: toMinor(d.retail),
    taxRatePercent: 0,
    currentStock: d.stock,
    minStock: d.min,
    maxStock: d.min * 10,
    reorderQty: d.min * 3,
    storageLocation: d.loc,
    mainSupplierId: d.sup,
    trackStock: true,
    trackExpiration: d.trackExp,
    trackBatch: d.trackExp,
    countryOfOrigin: 'Algeria',
    status: 'active',
  }));

  const stockBalances: StockBalance[] = products.map((p) => ({
    ...meta,
    id: `sb_${p.id}_wh_main`,
    productId: p.id,
    warehouseId: 'wh_main',
    quantity: p.currentStock,
    reservedQuantity: 0,
  }));

  const batches: Batch[] = [];
  const stockMovements: StockMovement[] = [];

  for (const def of productDefs) {
    if (def.stock > 0) {
      const batchId = `batch_${def.id}_1`;
      const expDate = def.trackExp && def.expDays !== undefined ? addDaysIso(def.expDays) : undefined;
      const isExpired = def.expDays !== undefined && def.expDays < 0;

      // For Candia milk, create two batches to demonstrate FEFO!
      if (def.id === 'prod_4') {
        batches.push(
          {
            ...meta,
            id: `batch_prod_4_early`,
            productId: def.id,
            warehouseId: 'wh_main',
            batchNumber: 'LOT-2026-A1',
            supplierId: def.sup,
            qtyReceived: 20,
            qtyRemaining: 14,
            manufacturingDate: addDaysIso(-60),
            expirationDate: addDaysIso(22),
            unitCostMinor: toMinor(115),
            storageLocation: def.loc,
            status: 'active',
          },
          {
            ...meta,
            id: `batch_prod_4_late`,
            productId: def.id,
            warehouseId: 'wh_main',
            batchNumber: 'LOT-2026-B2',
            supplierId: def.sup,
            qtyReceived: 40,
            qtyRemaining: 40,
            manufacturingDate: addDaysIso(-10),
            expirationDate: addDaysIso(120),
            unitCostMinor: toMinor(119),
            storageLocation: def.loc,
            status: 'active',
          }
        );
      } else {
        batches.push({
          ...meta,
          id: batchId,
          productId: def.id,
          warehouseId: 'wh_main',
          batchNumber: `LOT-${def.sku.replace('ELN-', '')}`,
          supplierId: def.sup,
          qtyReceived: def.stock,
          qtyRemaining: def.stock,
          manufacturingDate: addDaysIso(-45),
          expirationDate: expDate,
          unitCostMinor: toMinor(def.cost),
          storageLocation: def.loc,
          status: isExpired ? 'expired' : 'active',
        });
      }

      stockMovements.push({
        ...meta,
        id: `mov_open_${def.id}`,
        productId: def.id,
        warehouseId: 'wh_main',
        batchId: def.id === 'prod_4' ? 'batch_prod_4_early' : batchId,
        movementType: 'opening',
        prevQty: 0,
        inQty: def.stock,
        outQty: 0,
        newQty: def.stock,
        unitCostMinor: toMinor(def.cost),
        totalCostMinor: toMinor(def.cost * def.stock),
        referenceType: 'manual',
        referenceId: 'OPENING-SEED',
        userId: 'user_admin',
        reason: 'رصيد افتتاحي أولي',
      });
    }
  }

  const cashRegisters: CashRegister[] = [
    { ...meta, id: 'reg_main', code: 'POS-01', name: 'Main Cashier Register', nameAr: 'صندوق الكاشير الرئيسي', nameFr: 'Caisse Principale', currentBalanceMinor: toMinor(35000), isActive: true },
    { ...meta, id: 'reg_manager', code: 'MGR-01', name: 'Manager Safe', nameAr: 'خزينة الإدارة', nameFr: 'Coffre Direction', currentBalanceMinor: toMinor(120000), isActive: true },
  ];

  const openShift: CashShift = {
    ...meta,
    id: 'shift_seed_1',
    shiftNumber: 'SHF-202611-001',
    cashRegisterId: 'reg_main',
    cashierId: 'user_admin',
    cashierName: 'أحمد بن علي',
    openedAt: pastDaysIso(0, 8),
    status: 'open',
    openingCashMinor: toMinor(25000),
    expectedClosingMinor: toMinor(35000),
    notes: 'بداية الوردية الصباحية',
  };

  const expenseCategories: ExpenseCategory[] = [
    { ...meta, id: 'exp_rent', name: 'Rent', nameAr: 'الإيجار', nameFr: 'Loyer', monthlyBudgetMinor: toMinor(65000), isSystem: true },
    { ...meta, id: 'exp_elec', name: 'Electricity', nameAr: 'الكهرباء والغاز', nameFr: 'Électricité', monthlyBudgetMinor: toMinor(18000), isSystem: true },
    { ...meta, id: 'exp_water', name: 'Water', nameAr: 'المياه', nameFr: 'Eau', monthlyBudgetMinor: toMinor(4000), isSystem: true },
    { ...meta, id: 'exp_net', name: 'Internet & Phone', nameAr: 'الإنترنت والهاتف', nameFr: 'Internet', monthlyBudgetMinor: toMinor(3500), isSystem: true },
    { ...meta, id: 'exp_salary', name: 'Salaries', nameAr: 'أجور العمال', nameFr: 'Salaires', monthlyBudgetMinor: toMinor(180000), isSystem: true },
    { ...meta, id: 'exp_transport', name: 'Transport', nameAr: 'النقل والشحن', nameFr: 'Transport', monthlyBudgetMinor: toMinor(12000), isSystem: true },
    { ...meta, id: 'exp_maint', name: 'Maintenance', nameAr: 'الصيانة', nameFr: 'Maintenance', monthlyBudgetMinor: toMinor(10000), isSystem: true },
    { ...meta, id: 'exp_pack', name: 'Packaging', nameAr: 'الأكياس والتغليف', nameFr: 'Emballage', monthlyBudgetMinor: toMinor(8000), isSystem: true },
    { ...meta, id: 'exp_clean', name: 'Cleaning', nameAr: 'مواد التنظيف للمحل', nameFr: 'Nettoyage', monthlyBudgetMinor: toMinor(3000), isSystem: true },
    { ...meta, id: 'exp_tax', name: 'Taxes & Fees', nameAr: 'الضرائب والرسوم', nameFr: 'Taxes', monthlyBudgetMinor: toMinor(15000), isSystem: true },
    { ...meta, id: 'exp_equip', name: 'Equipment', nameAr: 'تجهيزات ومعدات', nameFr: 'Équipement', monthlyBudgetMinor: toMinor(20000), isSystem: true },
    { ...meta, id: 'exp_other', name: 'Other', nameAr: 'مصاريف أخرى', nameFr: 'Autres', monthlyBudgetMinor: toMinor(5000), isSystem: true },
  ];

  const expenses: Expense[] = [
    {
      ...meta,
      id: 'exp_seed_1',
      expenseNumber: 'EXP-2026-001',
      categoryId: 'exp_elec',
      amountMinor: toMinor(8400),
      expenseDate: addDaysIso(-3),
      paymentMethod: 'cash',
      cashRegisterId: 'reg_manager',
      description: 'فاتورة كهرباء سونلغاز (التبريد)',
      isRecurring: true,
      recurrenceInterval: 'monthly',
      nextDueDate: addDaysIso(27),
      approvalStatus: 'approved',
      recordedBy: 'user_admin',
    },
    {
      ...meta,
      id: 'exp_seed_2',
      expenseNumber: 'EXP-2026-002',
      categoryId: 'exp_pack',
      amountMinor: toMinor(3200),
      expenseDate: addDaysIso(-1),
      paymentMethod: 'cash',
      cashRegisterId: 'reg_main',
      description: 'شراء أكياس بلاستيكية وورق حراري للكاشير',
      isRecurring: false,
      approvalStatus: 'approved',
      recordedBy: 'user_admin',
    },
  ];

  const promotions: Promotion[] = [
    {
      ...meta,
      id: 'promo_1',
      name: 'تخفيض 10% على مشروبات إيفري (3 حزم فأكثر)',
      type: 'quantity_tier',
      startDate: addDaysIso(-10),
      endDate: addDaysIso(30),
      priority: 10,
      eligibleProductIds: ['prod_3'],
      eligibleCategoryIds: [],
      minQty: 3,
      discountPercent: 10,
      usageCount: 0,
      isActive: true,
    },
    {
      ...meta,
      id: 'promo_2',
      name: 'عرض نهاية الأسبوع: 5% على سلة فوق 5000 د.ج',
      type: 'min_purchase',
      startDate: addDaysIso(-5),
      endDate: addDaysIso(20),
      priority: 5,
      eligibleProductIds: [],
      eligibleCategoryIds: [],
      minQty: 1,
      minPurchaseMinor: toMinor(5000),
      discountPercent: 5,
      usageCount: 0,
      isActive: true,
    },
  ];

  const sampleSales: Sale[] = [
    {
      ...meta,
      createdAt: pastDaysIso(1, 16),
      updatedAt: pastDaysIso(1, 16),
      id: 'sale_seed_1',
      invoiceNumber: 'INV-202611-0001',
      idempotencyKey: 'seed_sale_1',
      customerId: 'cust_1',
      customerNameSnapshot: 'كريم بوزيد',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      cashierId: 'user_admin',
      cashierNameSnapshot: 'أحمد بن علي',
      status: 'completed',
      subtotalMinor: toMinor(2030),
      itemDiscountMinor: 0,
      cartDiscountMinor: 0,
      promoDiscountMinor: 0,
      taxMinor: 0,
      totalMinor: toMinor(2030),
      cogsMinor: toMinor(1742),
      grossProfitMinor: toMinor(288),
      paidMinor: toMinor(2030),
      creditDueMinor: 0,
      changeDueMinor: 0,
    },
    {
      ...meta,
      createdAt: pastDaysIso(0, 10),
      updatedAt: pastDaysIso(0, 10),
      id: 'sale_seed_2',
      invoiceNumber: 'INV-202611-0002',
      idempotencyKey: 'seed_sale_2',
      customerNameSnapshot: 'زبون عابر',
      warehouseId: 'wh_main',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      cashierId: 'user_admin',
      cashierNameSnapshot: 'أحمد بن علي',
      status: 'completed',
      subtotalMinor: toMinor(1620),
      itemDiscountMinor: 0,
      cartDiscountMinor: 0,
      promoDiscountMinor: 0,
      taxMinor: 0,
      totalMinor: toMinor(1620),
      cogsMinor: toMinor(1366),
      grossProfitMinor: toMinor(254),
      paidMinor: toMinor(1620),
      creditDueMinor: 0,
      changeDueMinor: 0,
    },
  ];

  const sampleSaleItems: SaleItem[] = [
    {
      ...meta,
      id: 'si_seed_1',
      saleId: 'sale_seed_1',
      productId: 'prod_1',
      productNameSnapshot: 'زيت إيليو للطبخ 5 لتر',
      skuSnapshot: 'ELN-1001',
      barcodeSnapshot: productDefs[0].barcode,
      unitNameSnapshot: 'قطعة',
      qty: 2,
      returnedQty: 0,
      unitPriceMinor: toMinor(650),
      discountMinor: 0,
      taxMinor: 0,
      lineTotalMinor: toMinor(1300),
      unitCostMinor: toMinor(590),
      totalCostMinor: toMinor(1180),
      batchAllocations: [{ batchId: 'batch_prod_1_1', batchNumber: 'LOT-1001', qty: 2, unitCostMinor: toMinor(590) }],
    },
    {
      ...meta,
      id: 'si_seed_2',
      saleId: 'sale_seed_1',
      productId: 'prod_6',
      productNameSnapshot: 'سميد سيم ناعم 5 كغ',
      skuSnapshot: 'ELN-1006',
      barcodeSnapshot: productDefs[5].barcode,
      unitNameSnapshot: 'قطعة',
      qty: 1,
      returnedQty: 0,
      unitPriceMinor: toMinor(380),
      discountMinor: 0,
      taxMinor: 0,
      lineTotalMinor: toMinor(380),
      unitCostMinor: toMinor(320),
      totalCostMinor: toMinor(320),
      batchAllocations: [{ batchId: 'batch_prod_6_1', batchNumber: 'LOT-1006', qty: 1, unitCostMinor: toMinor(320) }],
    },
    {
      ...meta,
      id: 'si_seed_3',
      saleId: 'sale_seed_1',
      productId: 'prod_5',
      productNameSnapshot: 'ياغورت الصومام بالفواكه 100غ',
      skuSnapshot: 'ELN-1005',
      barcodeSnapshot: productDefs[4].barcode,
      unitNameSnapshot: 'قطعة',
      qty: 10,
      returnedQty: 0,
      unitPriceMinor: toMinor(35),
      discountMinor: 0,
      taxMinor: 0,
      lineTotalMinor: toMinor(350),
      unitCostMinor: toMinor(24.2),
      totalCostMinor: toMinor(242),
      batchAllocations: [{ batchId: 'batch_prod_5_1', batchNumber: 'LOT-1005', qty: 10, unitCostMinor: toMinor(24.2) }],
    },
    {
      ...meta,
      id: 'si_seed_4',
      saleId: 'sale_seed_2',
      productId: 'prod_10',
      productNameSnapshot: 'مسحوق غسيل إيزيس 2 كغ',
      skuSnapshot: 'ELN-1010',
      barcodeSnapshot: productDefs[9].barcode,
      unitNameSnapshot: 'قطعة',
      qty: 2,
      returnedQty: 0,
      unitPriceMinor: toMinor(520),
      discountMinor: 0,
      taxMinor: 0,
      lineTotalMinor: toMinor(1040),
      unitCostMinor: toMinor(430),
      totalCostMinor: toMinor(860),
      batchAllocations: [{ batchId: 'batch_prod_10_1', batchNumber: 'LOT-1010', qty: 2, unitCostMinor: toMinor(430) }],
    },
    {
      ...meta,
      id: 'si_seed_5',
      saleId: 'sale_seed_2',
      productId: 'prod_4',
      productNameSnapshot: 'حليب كانديا كامل الدسم 1 لتر',
      skuSnapshot: 'ELN-1004',
      barcodeSnapshot: productDefs[3].barcode,
      unitNameSnapshot: 'قطعة',
      qty: 4,
      returnedQty: 0,
      unitPriceMinor: toMinor(140),
      discountMinor: 0,
      taxMinor: 0,
      lineTotalMinor: toMinor(560),
      unitCostMinor: toMinor(115),
      totalCostMinor: toMinor(460),
      batchAllocations: [{ batchId: 'batch_prod_4_early', batchNumber: 'LOT-2026-A1', qty: 4, unitCostMinor: toMinor(115) }],
    },
  ];

  const cashMovements: CashMovement[] = [
    {
      ...meta,
      id: 'cm_open_1',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      movementType: 'opening',
      amountMinor: toMinor(25000),
      balanceAfterMinor: toMinor(25000),
      notes: 'رصيد افتتاحي للوردية',
      userId: 'user_admin',
    },
    {
      ...meta,
      id: 'cm_sale_1',
      cashRegisterId: 'reg_main',
      shiftId: 'shift_seed_1',
      movementType: 'sale_in',
      amountMinor: toMinor(10000),
      balanceAfterMinor: toMinor(35000),
      referenceType: 'sale',
      referenceId: 'sale_seed_2',
      notes: 'مبيعات نقدية مسجلة',
      userId: 'user_admin',
    },
  ];

  const tasks: TaskItem[] = [
    {
      ...meta,
      id: 'task_1',
      title: 'مراجعة دفعة الطماطم المصبرة المنتهية الصلاحية',
      description: 'فحص الرف A4-01 وإتلاف الكمية المنتهية الصلاحية عبر وحدة إدارة المخزون.',
      category: 'expiry',
      priority: 'urgent',
      dueDate: addDaysIso(0),
      isRecurring: false,
      assignedTo: 'emp_3',
      status: 'pending',
    },
    {
      ...meta,
      id: 'task_2',
      title: 'إعادة طلب بسكويت بيمو وتفاح أحمر',
      description: 'المخزون أقل من الحد الأدنى المحدد، يرجى إنشاء طلب شراء للمورد.',
      category: 'purchase',
      priority: 'high',
      dueDate: addDaysIso(1),
      isRecurring: false,
      assignedTo: 'emp_1',
      status: 'pending',
    },
    {
      ...meta,
      id: 'task_3',
      title: 'جرد وتصفية صندوق الكاشير المسائي',
      description: 'مطابقة النقد الفعلي مع الرصيد المتوقع قبل إغلاق اليوم.',
      category: 'daily',
      priority: 'normal',
      dueDate: addDaysIso(0),
      isRecurring: true,
      assignedTo: 'emp_2',
      status: 'in_progress',
    },
  ];

  const assets: Asset[] = [
    {
      ...meta,
      id: 'asset_1',
      name: 'ثلاجة عرض الألبان والمشروبات (3 أبواب)',
      assetType: 'refrigerator',
      serialNumber: 'FRG-LG-99214',
      purchaseDate: '2024-02-15',
      purchaseCostMinor: toMinor(280000),
      supplierName: 'تجهيزات التبريد الحديثة',
      warrantyUntil: '2027-02-15',
      location: 'الرواق C1',
      condition: 'excellent',
      nextMaintenanceDate: addDaysIso(14),
    },
    {
      ...meta,
      id: 'asset_2',
      name: 'طابعة فواتير حرارية Epson TM-T88VI',
      assetType: 'printer',
      serialNumber: 'EPS-882019',
      purchaseDate: '2024-06-01',
      purchaseCostMinor: toMinor(38000),
      supplierName: 'ProPOS Algérie',
      warrantyUntil: '2026-06-01',
      location: 'منضدة الكاشير 01',
      condition: 'good',
      nextMaintenanceDate: addDaysIso(45),
    },
    {
      ...meta,
      id: 'asset_3',
      name: 'ميزان إلكتروني للخضر واللحوم 30كغ',
      assetType: 'scale',
      serialNumber: 'SCL-DIG-4012',
      purchaseDate: '2024-08-20',
      purchaseCostMinor: toMinor(45000),
      supplierName: 'ProPOS Algérie',
      location: 'قسم الفواكه والأجبان',
      condition: 'good',
      nextMaintenanceDate: addDaysIso(30),
    },
  ];

  const hardwareConfig: HardwareConfig = {
    ...meta,
    id: 'hw_default',
    scannerMode: 'both',
    scannerSuffix: 'Enter',
    receiptPrinterName: 'Thermal 80mm Default',
    labelPrinterName: 'Thermal 80mm Default',
    receiptPaperSize: '80mm',
    receiptMarginsMm: 4,
    receiptCopies: 1,
    labelPrinterSize: '50x30mm',
    labelBarcodeSize: 'md',
    labelQrSize: 'md',
    autoPrintReceipt: false,
    openCashDrawerOnCashSale: true,
    customerDisplayEnabled: false,
    scalePrefix: '21',
  };

  await db.transaction(
    'rw',
    db.tables,
    async () => {
      if (force) {
        await Promise.all(db.tables.map((t) => t.clear()));
      }
      await db.stores.put(storeProfile);
      await db.branches.put({
        ...meta,
        id: 'branch_main',
        code: 'BR-01',
        name: 'الفرع الرئيسي',
        address: storeProfile.address,
        phone: storeProfile.phone,
        isDefault: true,
        isActive: true,
      });
      await db.roles.bulkPut(roles);
      await db.users.bulkPut(users);
      await db.employees.bulkPut(employees);
      await db.categories.bulkPut(categories);
      await db.brands.bulkPut(brands);
      await db.units.bulkPut(units);
      await db.warehouses.bulkPut(warehouses);
      await db.suppliers.bulkPut(suppliers);
      await db.customerGroups.bulkPut(customerGroups);
      await db.customers.bulkPut(customers);
      await db.products.bulkPut(products);
      await db.stockBalances.bulkPut(stockBalances);
      await db.batches.bulkPut(batches);
      await db.stockMovements.bulkPut(stockMovements);
      await db.cashRegisters.bulkPut(cashRegisters);
      await db.cashShifts.put(openShift);
      await db.cashMovements.bulkPut(cashMovements);
      await db.expenseCategories.bulkPut(expenseCategories);
      await db.expenses.bulkPut(expenses);
      await db.promotions.bulkPut(promotions);
      await db.sales.bulkPut(sampleSales);
      await db.saleItems.bulkPut(sampleSaleItems);
      await db.tasks.bulkPut(tasks);
      await db.assets.bulkPut(assets);
      await db.hardwareConfigs.put(hardwareConfig);
    }
  );

  return true;
}
