import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Barcode,
  Camera,
  Download,
  FileSpreadsheet,
  Pencil,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Smartphone,
  Tag,
  Trash2,
  Upload,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import writeXlsxFile, { type SheetData } from 'write-excel-file/universal';
import { readSheet } from 'read-excel-file/universal';
import {
  BarcodeSvg,
  QrCodeImg,
  downloadQrPng,
  downloadQrSvg,
  generateQrDataUrl,
  renderBarcodeSvgMarkup,
} from '../../components/barcode/BarcodeRenderer';
import { CameraScannerModal } from '../../components/barcode/CameraScannerModal';
import { PhoneScannerConnectModal } from '../../components/barcode/PhoneScannerConnectModal';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PaginationControls } from '../../components/common/PaginationControls';
import { PrintRecoveryModal } from '../../components/printing/PrintRecoveryModal';
import { db } from '../../db/dexieDb';
import { escapeHtml, isSafeImageDataUrl, parseCsvText, sanitizeSpreadsheetCell } from '../../db/sanitize';
import { buildProductQrPayload, generateInternalEan13, generateInternalSku } from '../../domain/barcode';
import { toLatinDigits } from '../../domain/format';
import { calcMarginPercent, calcMarkupPercent, fromMinor, toMinor } from '../../domain/money';
import type { Brand, Category, Product, ProductType, ProductVariant, Unit, UnitConversion } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import {
  defaultPrintConfigFromHardware,
  executePrintJob,
  type PrintJobPayload,
} from '../../services/printService';
import {
  archiveOrDeleteProduct,
  bulkArchiveOrDeleteProducts,
  bulkAssignCategory,
  bulkRestoreProducts,
  bulkUpdateProductPrices,
  deleteOrArchiveBrand,
  deleteOrArchiveCategory,
  deleteProductVariant,
  deleteUnit,
  deleteUnitConversion,
  findProductCodeConflicts,
  importProductsBatch,
  regenerateProductQrCode,
  restoreBrand,
  restoreCategory,
  restoreProduct,
  saveBrand,
  saveCategory,
  saveProduct,
  saveProductVariant,
  saveUnit,
  saveUnitConversion,
  type ImportProductRow,
  type ProductCodeConflict,
} from '../../services/productService';
import { registerRemoteScanConsumer, useRemoteScannerState } from '../../services/remoteScannerService';
import { useAppStore } from '../../store/useAppStore';

type ProductSortKey = 'name' | 'priceDesc' | 'priceAsc' | 'stockAsc' | 'stockDesc';

export const ProductsModule: React.FC = () => {
  const { t, locale, money, num, pct } = useTranslation();
  const { session, showToast } = useAppStore();

  const [tab, setTab] = useState<'catalog' | 'categories' | 'labels' | 'import'>('catalog');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'archived'>('all');
  const [sortBy, setSortBy] = useState<ProductSortKey>('name');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editing, setEditing] = useState<Partial<Product> | null>(null);
  const [bulkPct, setBulkPct] = useState('5');
  const [bulkCatId, setBulkCatId] = useState('');
  const [extraBarcodeInput, setExtraBarcodeInput] = useState('');
  const [ucUnitId, setUcUnitId] = useState('unit_carton');
  const [ucFactor, setUcFactor] = useState('12');
  const [ucBarcode, setUcBarcode] = useState('');

  // Variant creation inputs inside Product Editor
  const [varName, setVarName] = useState('');
  const [varSku, setVarSku] = useState('');
  const [varBarcode, setVarBarcode] = useState('');
  const [varPriceMajor, setVarPriceMajor] = useState('');

  // Label studio
  const [labelFormat, setLabelFormat] = useState<'40x25mm' | '50x30mm' | 'A4_grid'>('50x30mm');
  const [labelBarcodeSize, setLabelBarcodeSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [labelQrSize, setLabelQrSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [labelCopies, setLabelCopies] = useState(1);
  const [labelPrinting, setLabelPrinting] = useState(false);
  const [labelRecoveryJob, setLabelRecoveryJob] = useState<{ job: PrintJobPayload; error: string } | null>(null);

  // Camera / Phone scanner / Conflict checks
  const [cameraModal, setCameraModal] = useState<{
    target: 'primaryBarcode' | 'extraBarcode' | 'qrCode' | 'search' | 'photo';
  } | null>(null);
  const [phoneScanTarget, setPhoneScanTarget] = useState<'primaryBarcode' | 'extraBarcode' | 'qrCode'>('primaryBarcode');
  const [phonePairingOpen, setPhonePairingOpen] = useState(false);
  const [codeConflicts, setCodeConflicts] = useState<ProductCodeConflict[]>([]);
  const remoteScanner = useRemoteScannerState();

  // Category / Brand / Unit editors
  const [editingCat, setEditingCat] = useState<Partial<Category> | null>(null);
  const [editingBrand, setEditingBrand] = useState<Partial<Brand> | null>(null);
  const [editingUnit, setEditingUnit] = useState<Partial<Unit> | null>(null);

  // Confirm Dialog state
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    message: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  // Import state
  const [importPreview, setImportPreview] = useState<ImportProductRow[]>([]);
  const [duplicateMode, setDuplicateMode] = useState<'skip' | 'update'>('skip');
  const [importErrors, setImportErrors] = useState<string[]>([]);

  const products = useLiveQuery(() => db.products.toArray(), []) || [];
  const categories = useLiveQuery(() => db.categories.orderBy('displayOrder').toArray(), []) || [];
  const brands = useLiveQuery(() => db.brands.toArray(), []) || [];
  const units = useLiveQuery(() => db.units.toArray(), []) || [];
  const unitConversions =
    useLiveQuery(
      () =>
        editing?.id
          ? db.unitConversions.where('productId').equals(editing.id).toArray()
          : Promise.resolve([] as UnitConversion[]),
      [editing?.id]
    ) || [];
  const variants =
    useLiveQuery(
      () =>
        editing?.id
          ? db.productVariants.where('productId').equals(editing.id).toArray()
          : Promise.resolve([] as ProductVariant[]),
      [editing?.id]
    ) || [];
  const hwConfig = useLiveQuery(() => db.hardwareConfigs.get('hw_default'), []);

  useEffect(() => {
    if (hwConfig?.labelPrinterSize) setLabelFormat(hwConfig.labelPrinterSize);
    if (hwConfig?.labelBarcodeSize) setLabelBarcodeSize(hwConfig.labelBarcodeSize);
    if (hwConfig?.labelQrSize) setLabelQrSize(hwConfig.labelQrSize);
  }, [hwConfig?.labelPrinterSize, hwConfig?.labelBarcodeSize, hwConfig?.labelQrSize]);

  useEffect(() => {
    if (!editing) {
      setCodeConflicts([]);
      return;
    }
    let cancelled = false;
    findProductCodeConflicts({
      excludeProductId: editing.id,
      sku: editing.sku,
      primaryBarcode: editing.primaryBarcode,
      extraBarcodes: editing.extraBarcodes,
      qrCode: editing.qrCode,
    })
      .then((res) => {
        if (!cancelled) setCodeConflicts(res);
      })
      .catch(() => {
        if (!cancelled) setCodeConflicts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [editing?.id, editing?.sku, editing?.primaryBarcode, editing?.extraBarcodes, editing?.qrCode]);

  useEffect(() => {
    if (!editing) return;
    const targetLabel =
      phoneScanTarget === 'primaryBarcode'
        ? locale === 'ar'
          ? 'بطاقة المنتج (الباركود)'
          : 'Product Form (Barcode)'
        : phoneScanTarget === 'extraBarcode'
        ? locale === 'ar'
          ? 'بطاقة المنتج (باركود إضافي)'
          : 'Product Form (Extra Barcode)'
        : locale === 'ar'
        ? 'بطاقة المنتج (رمز QR)'
        : 'Product Form (QR Code)';

    return registerRemoteScanConsumer('product_editor', targetLabel, (code) => {
      const clean = toLatinDigits(code).trim();
      if (!clean) return;
      setEditing((prev) => {
        if (!prev) return prev;
        if (phoneScanTarget === 'primaryBarcode') {
          return { ...prev, primaryBarcode: clean };
        }
        if (phoneScanTarget === 'qrCode') {
          return { ...prev, qrCode: clean };
        }
        const existing = prev.extraBarcodes || [];
        return existing.includes(clean) ? prev : { ...prev, extraBarcodes: [...existing, clean] };
      });
      showToast('info', clean);
    });
  }, [Boolean(editing), phoneScanTarget, locale, showToast]);

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const brandMap = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = products.filter((p) => {
      if (catFilter !== 'all' && p.categoryId !== catFilter) return false;
      if (statusFilter !== 'all' && p.status !== statusFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.nameAr.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q) ||
        p.primaryBarcode.includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'priceDesc') return b.retailPriceMinor - a.retailPriceMinor;
      if (sortBy === 'priceAsc') return a.retailPriceMinor - b.retailPriceMinor;
      if (sortBy === 'stockAsc') return a.currentStock - b.currentStock;
      if (sortBy === 'stockDesc') return b.currentStock - a.currentStock;
      return getLocalizedName(a, locale).localeCompare(getLocalizedName(b, locale));
    });
  }, [products, catFilter, statusFilter, search, sortBy, locale]);

  const paginated = useMemo(
    () => filtered.slice((page - 1) * pageSize, page * pageSize),
    [filtered, page, pageSize]
  );

  const openNewProduct = () => {
    const sku = generateInternalSku('ELN');
    const primaryBarcode = generateInternalEan13();
    setPhoneScanTarget('primaryBarcode');
    setEditing({
      sku,
      primaryBarcode,
      qrCode: buildProductQrPayload({ id: 'new', sku, primaryBarcode, name: 'Product' }),
      extraBarcodes: [],
      name: '',
      nameAr: '',
      nameFr: '',
      categoryId: categories[0]?.id || 'cat_food',
      brandId: brands[0]?.id,
      unitId: units[0]?.id || 'unit_piece',
      productType: 'standard',
      costMinor: toMinor(100),
      retailPriceMinor: toMinor(130),
      wholesalePriceMinor: toMinor(120),
      minAllowedPriceMinor: toMinor(105),
      taxRatePercent: 0,
      currentStock: 0,
      minStock: 10,
      maxStock: 200,
      reorderQty: 30,
      trackStock: true,
      trackExpiration: true,
      trackBatch: true,
      status: 'active',
    });
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || !editing) return;
    try {
      await saveProduct(session, {
        ...editing,
        name: editing.name || editing.nameAr || 'Product',
        nameAr: editing.nameAr || editing.name || 'منتج',
        categoryId: editing.categoryId || 'cat_food',
        unitId: editing.unitId || 'unit_piece',
        costMinor: editing.costMinor || 0,
        retailPriceMinor: editing.retailPriceMinor || 0,
      });
      setEditing(null);
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleProductImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !editing) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type) || file.size > 2 * 1024 * 1024) {
      showToast(
        'error',
        locale === 'ar'
          ? 'الصور المسموحة PNG/JPG/WebP بحد أقصى 2 ميجابايت'
          : locale === 'fr'
            ? 'PNG/JPG/WebP ≤ 2 Mo uniquement'
            : 'PNG/JPG/WebP <= 2 MB only'
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (isSafeImageDataUrl(dataUrl)) {
        setEditing((prev) => (prev ? { ...prev, imageUrl: dataUrl } : prev));
      }
    };
    reader.readAsDataURL(file);
  };

  const handleExportExcel = async () => {
    try {
      const headers = [
        'SKU',
        'Barcode',
        'Name',
        'NameAr',
        'Category',
        'Cost',
        'RetailPrice',
        'WholesalePrice',
        'Stock',
        'MinStock',
        'Status',
      ];
      const sheetData: SheetData = [
        headers.map((h) => ({ value: h, fontWeight: 'bold' as const })),
        ...filtered.map((p) => [
          { value: sanitizeSpreadsheetCell(toLatinDigits(p.sku)) },
          { value: sanitizeSpreadsheetCell(toLatinDigits(p.primaryBarcode)) },
          { value: sanitizeSpreadsheetCell(p.name) },
          { value: sanitizeSpreadsheetCell(p.nameAr) },
          { value: sanitizeSpreadsheetCell(catMap.get(p.categoryId)?.nameAr || p.categoryId) },
          { value: fromMinor(p.costMinor) },
          { value: fromMinor(p.retailPriceMinor) },
          { value: fromMinor(p.wholesalePriceMinor) },
          { value: p.currentStock },
          { value: p.minStock },
          { value: sanitizeSpreadsheetCell(p.status) },
        ]),
      ];
      const blob = await writeXlsxFile(sheetData, { sheet: 'Products' }).toBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'supermarket-products.xlsx';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleImportFile = async (file: File) => {
    setImportErrors([]);
    try {
      if (file.size > 10 * 1024 * 1024) {
        throw new Error('File exceeds maximum allowed size of 10 MB.');
      }
      const lowerName = file.name.toLowerCase();
      if (lowerName.endsWith('.xls')) {
        throw new Error('Legacy .xls format is not supported. Please convert to .xlsx or .csv.');
      }

      let rawRows: string[][];
      if (lowerName.endsWith('.csv')) {
        const text = await file.text();
        rawRows = parseCsvText(text);
      } else {
        const sheet = await readSheet(file);
        rawRows = sheet.map((row) =>
          row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))
        );
      }

      if (rawRows.length < 2) {
        throw new Error('Import file must contain a header row and at least one data row.');
      }
      if (rawRows.length - 1 > 10000) {
        throw new Error('Import file exceeds maximum of 10,000 rows per batch.');
      }

      const headerRow = rawRows[0].map((h) => h.trim().toLowerCase());
      const colIndex = (candidates: string[]): number => headerRow.findIndex((h) => candidates.includes(h));

      const iSku = colIndex(['sku', 'code']);
      const iBarcode = colIndex(['barcode', 'primarybarcode', 'ean']);
      const iName = colIndex(['name', 'title']);
      const iNameAr = colIndex(['namear', 'name_ar', 'arabic_name']);
      const iCategory = colIndex(['categoryid', 'category_id', 'category']);
      const iUnit = colIndex(['unitid', 'unit_id', 'unit']);
      const iCost = colIndex(['cost', 'costmajor']);
      const iRetail = colIndex(['retailprice', 'retail_price', 'price']);
      const iWholesale = colIndex(['wholesaleprice', 'wholesale_price']);
      const iStock = colIndex(['stock', 'currentstock', 'qty']);

      const parseNum = (raw: string | undefined, fallback = 0): number => {
        if (raw === undefined || raw.trim() === '') return fallback;
        return Number(toLatinDigits(raw.trim()));
      };

      const rowErrors: string[] = [];
      const mapped: ImportProductRow[] = [];

      rawRows.slice(1).forEach((cells, idx) => {
        if (cells.every((c) => c.trim() === '')) return;
        const rowNum = idx + 2;
        const costMajor = parseNum(iCost >= 0 ? cells[iCost] : undefined, 0);
        const retailPriceMajor = parseNum(iRetail >= 0 ? cells[iRetail] : undefined, 0);
        const wholesalePriceMajor = parseNum(iWholesale >= 0 ? cells[iWholesale] : undefined, retailPriceMajor);
        const currentStock = parseNum(iStock >= 0 ? cells[iStock] : undefined, 0);

        if (
          !Number.isFinite(costMajor) ||
          costMajor < 0 ||
          !Number.isFinite(retailPriceMajor) ||
          retailPriceMajor < 0 ||
          !Number.isFinite(wholesalePriceMajor) ||
          wholesalePriceMajor < 0 ||
          !Number.isFinite(currentStock) ||
          currentStock < 0
        ) {
          rowErrors.push(`Row ${rowNum}: Numeric fields must be finite non-negative numbers.`);
          return;
        }

        const rawName = iName >= 0 ? cells[iName]?.trim() : '';
        const rawNameAr = iNameAr >= 0 ? cells[iNameAr]?.trim() : '';
        const rawSku = iSku >= 0 ? cells[iSku]?.trim() : '';
        const rawBarcode = iBarcode >= 0 ? cells[iBarcode]?.trim() : '';

        mapped.push({
          sku: toLatinDigits(rawSku) || generateInternalSku('IMP'),
          primaryBarcode: toLatinDigits(rawBarcode) || generateInternalEan13(100000000 + idx),
          name: rawName || rawNameAr || `Item ${idx + 1}`,
          nameAr: rawNameAr || rawName || `صنف ${idx + 1}`,
          categoryId: (iCategory >= 0 ? cells[iCategory]?.trim() : '') || categories[0]?.id || 'cat_food',
          unitId: (iUnit >= 0 ? cells[iUnit]?.trim() : '') || units[0]?.id || 'unit_piece',
          costMajor,
          retailPriceMajor,
          wholesalePriceMajor,
          currentStock,
        });
      });

      setImportErrors(rowErrors);
      setImportPreview(mapped);
    } catch (err) {
      setImportErrors([(err as Error).message]);
      showToast('error', (err as Error).message);
    }
  };

  return (
    <div className="space-y-4">
      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl">
          {(
            [
              ['catalog', t('navProducts')],
              ['categories', `${t('category')} · ${t('brand')} · ${t('units')}`],
              ['labels', t('printLabels')],
              ['import', t('importCsvExcel')],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                tab === k
                  ? 'bg-white dark:bg-slate-900 text-theme-primary shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
            <span>{t('exportExcel')}</span>
          </button>
          <button
            type="button"
            onClick={openNewProduct}
            className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3.5 py-2 text-xs font-semibold text-white"
          >
            <Plus className="w-4 h-4" />
            <span>{t('addProduct')}</span>
          </button>
        </div>
      </div>

      {/* TAB 1: PRODUCT CATALOG */}
      {tab === 'catalog' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[200px] max-w-sm flex gap-1.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                    placeholder={t('search')}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 ps-9 pe-3 py-2 text-xs"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setCameraModal({ target: 'search' })}
                  title={locale === 'ar' ? 'بحث بالكاميرا / QR' : 'Scan to Search'}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-2 hover:border-theme-primary"
                >
                  <Camera className="w-4 h-4 text-theme-primary" />
                </button>
              </div>
              <select
                value={catFilter}
                onChange={(e) => {
                  setCatFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="all">{t('allCategories')}</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {getLocalizedName(c, locale)}
                  </option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as 'all' | 'active' | 'archived');
                  setPage(1);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="all">{t('allStatuses')}</option>
                <option value="active">{t('active')}</option>
                <option value="archived">{t('archived')}</option>
              </select>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as ProductSortKey)}
                aria-label={t('sortBy')}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs"
              >
                <option value="name">{t('sortName')}</option>
                <option value="priceDesc">{t('sortPriceDesc')}</option>
                <option value="priceAsc">{t('sortPriceAsc')}</option>
                <option value="stockAsc">{t('sortStockAsc')}</option>
                <option value="stockDesc">{t('sortStockDesc')}</option>
              </select>
            </div>

            {selectedIds.length > 0 && session && (
              <div className="flex flex-wrap items-center gap-2 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 rounded-lg text-xs">
                <span className="font-mono-tabular font-bold">{num(selectedIds.length)}</span>
                <input
                  type="number"
                  value={bulkPct}
                  onChange={(e) => setBulkPct(toLatinDigits(e.target.value))}
                  className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                />
                <span>%</span>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await bulkUpdateProductPrices(session, selectedIds, 'percent_increase', Number(bulkPct));
                      setSelectedIds([]);
                      showToast('success', t('bulkPriceUpdate'));
                    } catch (err) {
                      showToast('error', (err as Error).message);
                    }
                  }}
                  className="rounded btn-theme-primary px-2.5 py-1 text-white font-semibold"
                >
                  {t('bulkPriceUpdate')}
                </button>
                <select
                  value={bulkCatId || categories[0]?.id || ''}
                  onChange={(e) => setBulkCatId(e.target.value)}
                  className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {getLocalizedName(c, locale)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={async () => {
                    const targetCat = bulkCatId || categories[0]?.id;
                    if (!targetCat) return;
                    try {
                      await bulkAssignCategory(session, selectedIds, targetCat);
                      setSelectedIds([]);
                      showToast('success', t('bulkAssignCategory'));
                    } catch (err) {
                      showToast('error', (err as Error).message);
                    }
                  }}
                  className="rounded border border-theme-primary text-theme-primary px-2.5 py-1 font-semibold"
                >
                  {t('bulkAssignCategory')}
                </button>
                <button
                  type="button"
                  onClick={() => setTab('labels')}
                  className="rounded border border-slate-300 dark:border-slate-600 px-2.5 py-1 font-semibold"
                >
                  {t('printLabels')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setConfirmState({
                      open: true,
                      message:
                        locale === 'ar'
                          ? `حذف أو أرشفة ${num(selectedIds.length)} منتجات محددة؟`
                          : `Delete or archive ${num(selectedIds.length)} selected products?`,
                      onConfirm: async () => {
                        const res = await bulkArchiveOrDeleteProducts(session, selectedIds);
                        setSelectedIds([]);
                        showToast('info', `${res.deleted} deleted · ${res.archived} archived`);
                      },
                    })
                  }
                  className="rounded border border-red-300 dark:border-red-700 text-red-600 dark:text-red-400 px-2.5 py-1 font-semibold inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t('delete')}</span>
                </button>
                {products.some((p) => selectedIds.includes(p.id) && p.status === 'archived') && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const count = await bulkRestoreProducts(session, selectedIds);
                        setSelectedIds([]);
                        showToast('success', `${num(count)} ${t('active')}`);
                      } catch (err) {
                        showToast('error', (err as Error).message);
                      }
                    }}
                    className="rounded border border-emerald-400 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 font-semibold inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{locale === 'ar' ? 'استعادة' : 'Restore'}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 px-2 text-start">
                    <input
                      type="checkbox"
                      checked={paginated.length > 0 && paginated.every((p) => selectedIds.includes(p.id))}
                      onChange={(e) =>
                        setSelectedIds(e.target.checked ? paginated.map((p) => p.id) : [])
                      }
                    />
                  </th>
                  <th className="py-2 text-start">{t('sku')} / {t('barcode')}</th>
                  <th className="py-2 text-start">{t('navProducts')}</th>
                  <th className="py-2 text-start">{t('category')}</th>
                  <th className="py-2 text-end">{t('cost')}</th>
                  <th className="py-2 text-end">{t('price')}</th>
                  <th className="py-2 text-end">{t('margin')}</th>
                  <th className="py-2 text-end">{t('stock')}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {paginated.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  paginated.map((p) => {
                    const cat = catMap.get(p.categoryId);
                    const br = p.brandId ? brandMap.get(p.brandId) : undefined;
                    const margin = calcMarginPercent(p.retailPriceMinor, p.avgCostMinor || p.costMinor);
                    return (
                      <tr key={p.id} className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${p.status === 'archived' ? 'opacity-60' : ''}`}>
                        <td className="py-2.5 px-2">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(p.id)}
                            onChange={(e) =>
                              setSelectedIds((prev) =>
                                e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                              )
                            }
                          />
                        </td>
                        <td className="py-2.5 font-mono-tabular">
                          <div className="font-semibold">{toLatinDigits(p.sku)}</div>
                          <div className="text-[11px] text-slate-500">{toLatinDigits(p.primaryBarcode)}</div>
                        </td>
                        <td className="py-2.5">
                          <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                            <span>{getLocalizedName(p, locale)}</span>
                            {p.status === 'archived' && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {t('archived')}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {br ? `${br.name} · ` : ''}
                            {p.storageLocation || '—'} · {p.productType}
                          </div>
                        </td>
                        <td className="py-2.5">{cat ? getLocalizedName(cat, locale) : '—'}</td>
                        <td className="py-2.5 text-end font-mono-tabular">{money(p.avgCostMinor || p.costMinor)}</td>
                        <td className="py-2.5 text-end font-mono-tabular font-semibold">{money(p.retailPriceMinor)}</td>
                        <td className="py-2.5 text-end font-mono-tabular text-emerald-700 dark:text-emerald-400">{pct(margin)}</td>
                        <td className={`py-2.5 text-end font-mono-tabular font-bold ${p.currentStock <= 0 ? 'text-red-600' : p.currentStock <= p.minStock ? 'text-amber-600' : ''}`}>
                          {num(p.currentStock)}
                        </td>
                        <td className="py-2.5 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setPhoneScanTarget('primaryBarcode');
                              setEditing(p);
                            }}
                            className="text-theme-primary font-semibold hover:underline"
                          >
                            {t('edit')}
                          </button>
                          {session && p.status === 'archived' && (
                            <button
                              type="button"
                              title={locale === 'ar' ? 'استعادة المنتج' : 'Restore Product'}
                              onClick={async () => {
                                try {
                                  await restoreProduct(session, p.id);
                                  showToast('success', `${toLatinDigits(p.sku)}: ${t('active')}`);
                                } catch (err) {
                                  showToast('error', (err as Error).message);
                                }
                              }}
                              className="text-emerald-600 hover:text-emerald-700 inline-flex items-center gap-0.5 font-semibold"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {session && p.status !== 'archived' && (
                            <button
                              type="button"
                              title={t('archive')}
                              onClick={() =>
                                setConfirmState({
                                  open: true,
                                  message: t('confirmDeleteProduct'),
                                  onConfirm: async () => {
                                    const res = await archiveOrDeleteProduct(session, p.id);
                                    showToast('info', `${toLatinDigits(p.sku)}: ${res}`);
                                  },
                                })
                              }
                              className="text-slate-500 hover:text-red-600 inline-flex items-center gap-0.5"
                            >
                              <Archive className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <PaginationControls
            page={page}
            pageSize={pageSize}
            totalItems={filtered.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}

      {/* TAB 2: CATEGORIES, BRANDS & UNITS */}
      {tab === 'categories' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Categories */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold flex items-center gap-2">
                <Tag className="w-4 h-4 text-theme-primary" />
                <span>{t('category')}</span>
              </h3>
              <button
                type="button"
                onClick={() => setEditingCat({ name: '', nameAr: '', nameFr: '', parentId: null, isActive: true })}
                className="rounded-lg btn-theme-primary px-2.5 py-1 text-xs font-semibold text-white"
              >
                + {t('addCategory')}
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {categories.map((c) => (
                <div key={c.id} className={`py-2 flex items-center justify-between gap-2 ${!c.isActive ? 'opacity-50' : ''}`}>
                  <div className="min-w-0">
                    <span className="font-semibold">{getLocalizedName(c, locale)}</span>
                    {c.parentId && (
                      <span className="text-slate-400 ms-1.5">
                        ← {getLocalizedName(catMap.get(c.parentId) || { name: c.parentId }, locale)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono-tabular text-slate-500">
                      {num(products.filter((p) => p.categoryId === c.id).length)}
                    </span>
                    <button type="button" onClick={() => setEditingCat(c)} className="text-theme-primary">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    {session && !c.isActive && (
                      <button
                        type="button"
                        title={locale === 'ar' ? 'استعادة' : 'Restore'}
                        onClick={async () => {
                          try {
                            await restoreCategory(session, c.id);
                            showToast('success', getLocalizedName(c, locale));
                          } catch (err) {
                            showToast('error', (err as Error).message);
                          }
                        }}
                        className="text-emerald-600"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {session && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            message: t('confirmDeleteCategory'),
                            onConfirm: async () => {
                              const res = await deleteOrArchiveCategory(session, c.id);
                              showToast('info', `${getLocalizedName(c, locale)}: ${res}`);
                            },
                          })
                        }
                        className="text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Brands */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{t('brand')}</h3>
              <button
                type="button"
                onClick={() => setEditingBrand({ name: '', isActive: true })}
                className="rounded-lg btn-theme-primary px-2.5 py-1 text-xs font-semibold text-white"
              >
                + {t('addBrand')}
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {brands.map((b) => (
                <div key={b.id} className={`py-2 flex items-center justify-between gap-2 ${!b.isActive ? 'opacity-50' : ''}`}>
                  <span className="font-semibold truncate">{b.name}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-slate-500 font-mono-tabular">
                      {num(products.filter((p) => p.brandId === b.id).length)}
                    </span>
                    <button type="button" onClick={() => setEditingBrand(b)} className="text-theme-primary">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    {session && !b.isActive && (
                      <button
                        type="button"
                        title={locale === 'ar' ? 'استعادة' : 'Restore'}
                        onClick={async () => {
                          try {
                            await restoreBrand(session, b.id);
                            showToast('success', b.name);
                          } catch (err) {
                            showToast('error', (err as Error).message);
                          }
                        }}
                        className="text-emerald-600"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {session && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            message: t('confirmDeleteBrand'),
                            onConfirm: async () => {
                              const res = await deleteOrArchiveBrand(session, b.id);
                              showToast('info', `${b.name}: ${res}`);
                            },
                          })
                        }
                        className="text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Units of Measure */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{t('units')}</h3>
              <button
                type="button"
                onClick={() => setEditingUnit({ code: '', name: '', nameAr: '', nameFr: '', allowFractional: false })}
                className="rounded-lg btn-theme-primary px-2.5 py-1 text-xs font-semibold text-white"
              >
                + {t('addUnit')}
              </button>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {units.map((u) => (
                <div key={u.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-mono-tabular font-bold text-theme-primary me-1.5">{u.code}</span>
                    <span className="font-semibold">{getLocalizedName(u, locale)}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button type="button" onClick={() => setEditingUnit(u)} className="text-theme-primary">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    {session && (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            open: true,
                            message: t('confirmDeleteUnit'),
                            onConfirm: async () => {
                              await deleteUnit(session, u.id);
                              showToast('info', `${u.code}`);
                            },
                          })
                        }
                        className="text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: BARCODE & QR LABEL STUDIO */}
      {tab === 'labels' && (() => {
        const labelTargetProducts =
          selectedIds.length > 0 ? products.filter((p) => selectedIds.includes(p.id)) : products.slice(0, 9);
        const bcHeight =
          labelBarcodeSize === 'sm' ? 24 : labelBarcodeSize === 'lg' ? 46 : labelFormat === '40x25mm' ? 28 : 36;
        const bcWidth =
          labelBarcodeSize === 'sm' ? 1.0 : labelBarcodeSize === 'lg' ? 1.8 : labelFormat === '40x25mm' ? 1.1 : 1.4;
        const qrPx = labelQrSize === 'sm' ? 38 : labelQrSize === 'lg' ? 76 : 54;

        const handlePrintLabels = async () => {
          setLabelPrinting(true);
          try {
            const cfg = defaultPrintConfigFromHardware(hwConfig);
            const cardsHtml = (
              await Promise.all(
                labelTargetProducts.flatMap((p) =>
                  Array.from({ length: labelCopies }).map(async () => {
                    const bcSvg = renderBarcodeSvgMarkup(toLatinDigits(p.primaryBarcode), bcHeight, bcWidth);
                    const qrSrc =
                      labelFormat !== '40x25mm' ? await generateQrDataUrl(p.qrCode, qrPx * 2) : '';
                    return `<div class="label-card">
                      <div style="font-weight:700;font-size:11px;margin-bottom:2px;">${escapeHtml(getLocalizedName(p, locale))}</div>
                      <div class="mono" style="font-weight:700;font-size:13px;margin-bottom:3px;">${escapeHtml(money(p.retailPriceMinor))}</div>
                      ${bcSvg ? `<div>${bcSvg}</div>` : `<div class="mono">${escapeHtml(toLatinDigits(p.primaryBarcode))}</div>`}
                      ${qrSrc ? `<div style="margin-top:3px;"><img src="${qrSrc}" width="${qrPx}" height="${qrPx}" /></div>` : ''}
                    </div>`;
                  })
                )
              )
            ).join('\n');

            const job: PrintJobPayload = {
              title: `${t('printLabels')} (${labelTargetProducts.length})`,
              kind: 'label',
              htmlBody: `<div class="label-grid">${cardsHtml}</div>`,
              paperSize: labelFormat,
              marginsMm: cfg.receiptMarginsMm,
              copies: 1,
              printerName: cfg.labelPrinterName,
              dir: locale === 'ar' ? 'rtl' : 'ltr',
              lang: locale,
              pdfFallbackText: labelTargetProducts.map(
                (p) => `${getLocalizedName(p, locale)} | ${toLatinDigits(p.primaryBarcode)} | ${money(p.retailPriceMinor)}`
              ),
            };
            const res = await executePrintJob(job);
            if (!res.ok) {
              setLabelRecoveryJob({ job, error: res.error || 'Label printer error' });
            } else {
              showToast('success', t('printLabels'));
            }
          } catch (err) {
            showToast('error', (err as Error).message);
          } finally {
            setLabelPrinting(false);
          }
        };

        return (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 no-print">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Barcode className="w-4 h-4 text-theme-primary" />
                <span>{t('printLabels')}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={labelFormat}
                  onChange={(e) => setLabelFormat(e.target.value as '40x25mm' | '50x30mm' | 'A4_grid')}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
                >
                  <option value="40x25mm">
                    {locale === 'ar' ? 'حراري 40x25 مم' : locale === 'fr' ? 'Thermique 40x25 mm' : '40x25mm Thermal'}
                  </option>
                  <option value="50x30mm">
                    {locale === 'ar' ? 'حراري 50x30 مم' : locale === 'fr' ? 'Thermique 50x30 mm' : '50x30mm Thermal'}
                  </option>
                  <option value="A4_grid">
                    {locale === 'ar' ? 'شبكة ورق A4' : locale === 'fr' ? 'Grille A4' : 'A4 Sheet Grid'}
                  </option>
                </select>
                <select
                  value={labelBarcodeSize}
                  onChange={(e) => setLabelBarcodeSize(e.target.value as 'sm' | 'md' | 'lg')}
                  title={locale === 'ar' ? 'حجم الباركود' : 'Barcode Size'}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5"
                >
                  <option value="sm">BC: S</option>
                  <option value="md">BC: M</option>
                  <option value="lg">BC: L</option>
                </select>
                <select
                  value={labelQrSize}
                  onChange={(e) => setLabelQrSize(e.target.value as 'sm' | 'md' | 'lg')}
                  title={locale === 'ar' ? 'حجم رمز QR' : 'QR Size'}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5"
                >
                  <option value="sm">QR: S</option>
                  <option value="md">QR: M</option>
                  <option value="lg">QR: L</option>
                </select>
                <label className="inline-flex items-center gap-1">
                  <span>×</span>
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={labelCopies}
                    onChange={(e) => setLabelCopies(Math.max(1, Math.min(24, Number(e.target.value) || 1)))}
                    className="w-14 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 font-mono-tabular text-center"
                  />
                </label>
                <button
                  type="button"
                  disabled={labelPrinting}
                  onClick={handlePrintLabels}
                  className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-50"
                >
                  <Printer className="w-4 h-4" />
                  <span>{labelPrinting ? t('loading') : t('printLabels')}</span>
                </button>
              </div>
            </div>
            <div
              className={`print-section grid gap-3 ${
                labelFormat === '40x25mm'
                  ? 'grid-cols-2 sm:grid-cols-4'
                  : labelFormat === 'A4_grid'
                  ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'
                  : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
              }`}
            >
              {labelTargetProducts.flatMap((p) =>
                Array.from({ length: labelCopies }).map((_, copyIdx) => (
                  <div
                    key={`${p.id}_${copyIdx}`}
                    className={`border border-slate-300 dark:border-slate-700 rounded-lg bg-white text-slate-900 flex flex-col items-center text-center ${
                      labelFormat === '40x25mm' ? 'p-2 space-y-1' : 'p-3 space-y-1.5'
                    }`}
                  >
                    <div className="text-xs font-bold line-clamp-1">{getLocalizedName(p, locale)}</div>
                    <div className="text-sm font-bold font-mono-tabular text-theme-primary">{money(p.retailPriceMinor)}</div>
                    <BarcodeSvg value={toLatinDigits(p.primaryBarcode)} height={bcHeight} width={bcWidth} />
                    {labelFormat !== '40x25mm' && (
                      <div className="flex flex-col items-center gap-1">
                        <QrCodeImg value={p.qrCode} size={qrPx} />
                        <button
                          type="button"
                          onClick={() => downloadQrPng(p.qrCode, `qr-${p.sku}`)}
                          className="text-[10px] text-teal-700 hover:underline inline-flex items-center gap-1 no-print"
                        >
                          <Download className="w-3 h-3" />
                          <span>PNG</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        );
      })()}

      {/* TAB 4: CSV / EXCEL IMPORT WIZARD */}
      {tab === 'import' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex items-center gap-2 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-semibold cursor-pointer hover:border-theme-primary">
              <Upload className="w-4 h-4 text-theme-primary" />
              <span>{t('importCsvExcel')} (.xlsx / .csv)</span>
              <input
                type="file"
                accept=".xlsx,.csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) handleImportFile(f);
                }}
              />
            </label>

            <div className="flex items-center gap-2 text-xs">
              <select
                value={duplicateMode}
                onChange={(e) => setDuplicateMode(e.target.value as 'skip' | 'update')}
                className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5"
              >
                <option value="skip">
                  {locale === 'ar' ? 'تجاوز الموجود' : locale === 'fr' ? 'Ignorer existants' : 'Skip Existing'}
                </option>
                <option value="update">
                  {locale === 'ar' ? 'تحديث الموجود' : locale === 'fr' ? 'Mettre à jour existants' : 'Update Existing'}
                </option>
              </select>
              {importPreview.length > 0 && session && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await importProductsBatch(session, importPreview, duplicateMode);
                      setImportErrors(res.errors);
                      showToast(
                        res.errors.length > 0 ? 'info' : 'success',
                        `+${num(res.created)} / ~${num(res.updated)} / ${num(res.skipped)}`
                      );
                      if (res.errors.length === 0) setImportPreview([]);
                    } catch (err) {
                      showToast('error', (err as Error).message);
                    }
                  }}
                  className="rounded-lg btn-theme-primary px-4 py-1.5 font-semibold text-white"
                >
                  {t('save')} ({num(importPreview.length)})
                </button>
              )}
            </div>
          </div>

          {importErrors.length > 0 && (
            <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50/60 dark:bg-red-950/30 p-3 text-xs text-red-700 dark:text-red-300 space-y-1">
              <div className="font-bold">
                {locale === 'ar' ? 'الأخطاء' : locale === 'fr' ? 'Erreurs' : 'Errors'} ({num(importErrors.length)}):
              </div>
              <ul className="list-disc ps-5 space-y-0.5 font-mono-tabular">
                {importErrors.slice(0, 15).map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {importPreview.length > 0 && (
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">{t('sku')}</th>
                    <th className="py-2 text-start">{t('barcode')}</th>
                    <th className="py-2 text-start">{t('navProducts')}</th>
                    <th className="py-2 text-end">{t('cost')}</th>
                    <th className="py-2 text-end">{t('price')}</th>
                    <th className="py-2 text-end">{t('stock')}</th>
                  </tr>
                </thead>
                <tbody>
                  {importPreview.slice(0, 50).map((r, i) => (
                    <tr key={i} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-1.5 font-mono-tabular">{toLatinDigits(r.sku)}</td>
                      <td className="py-1.5 font-mono-tabular">{toLatinDigits(r.primaryBarcode)}</td>
                      <td className="py-1.5">{locale === 'ar' ? r.nameAr : r.name}</td>
                      <td className="py-1.5 text-end font-mono-tabular">{num(r.costMajor, 2)}</td>
                      <td className="py-1.5 text-end font-mono-tabular">{num(r.retailPriceMajor, 2)}</td>
                      <td className="py-1.5 text-end font-mono-tabular">{num(r.currentStock)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* PRODUCT EDITOR MODAL */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveProduct}
            className="w-full max-w-2xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-4 max-h-[92vh] overflow-y-auto"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <h3 className="text-base font-bold">{editing.id ? t('edit') : t('addProduct')}</h3>
                <button
                  type="button"
                  onClick={() => setPhonePairingOpen(true)}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold ${
                    remoteScanner.connectedPhones > 0
                      ? 'border-emerald-400 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>
                    {remoteScanner.connectedPhones > 0
                      ? `${locale === 'ar' ? 'هاتف متصل' : 'Phone Ready'} (${num(remoteScanner.connectedPhones)})`
                      : locale === 'ar'
                      ? 'ربط الهاتف للماسح'
                      : 'Pair Phone Scanner'}
                  </span>
                </button>
              </div>
              <span className="text-xs font-mono-tabular text-theme-primary">
                {t('margin')}: {pct(calcMarginPercent(editing.retailPriceMinor || 0, editing.costMinor || 0))} ·{' '}
                {locale === 'ar' ? 'نسبة الزيادة' : locale === 'fr' ? 'Marge brute' : 'Markup'}:{' '}
                {pct(calcMarkupPercent(editing.retailPriceMinor || 0, editing.costMinor || 0))}
              </span>
            </div>

            {codeConflicts.length > 0 && (
              <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-2.5 text-xs text-red-700 dark:text-red-300 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  {codeConflicts.map((c, idx) => (
                    <div key={idx}>
                      {locale === 'ar'
                        ? `تعارض في ${c.field}: الرمز "${toLatinDigits(c.code)}" مستخدم مسبقاً للمنتج: ${c.productName}`
                        : `Duplicate ${c.field}: "${toLatinDigits(c.code)}" is already assigned to: ${c.productName}`}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block font-semibold mb-1">{t('nameAr')}</label>
                <input
                  type="text"
                  required
                  value={editing.nameAr || ''}
                  onChange={(e) => setEditing({ ...editing, nameAr: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('nameEn')} / FR</label>
                <input
                  type="text"
                  required
                  value={editing.name || ''}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value, nameFr: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">{t('sku')}</label>
                <input
                  type="text"
                  required
                  value={editing.sku || ''}
                  onChange={(e) => setEditing({ ...editing, sku: toLatinDigits(e.target.value) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-semibold">{t('barcode')}</label>
                  <button
                    type="button"
                    onClick={() => setPhoneScanTarget('primaryBarcode')}
                    className={`text-[10px] px-1.5 py-0.5 rounded border ${
                      phoneScanTarget === 'primaryBarcode'
                        ? 'border-teal-500 bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300 font-bold'
                        : 'border-slate-300 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    {locale === 'ar' ? 'وجهة الهاتف' : 'Phone Target'}
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    required
                    value={editing.primaryBarcode || ''}
                    onChange={(e) => setEditing({ ...editing, primaryBarcode: toLatinDigits(e.target.value) })}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                  />
                  <button
                    type="button"
                    onClick={() => setCameraModal({ target: 'primaryBarcode' })}
                    title={locale === 'ar' ? 'مسح بالكاميرا' : 'Scan with Camera'}
                    className="px-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-theme-primary"
                  >
                    <Camera className="w-3.5 h-3.5 text-theme-primary" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing({ ...editing, primaryBarcode: generateInternalEan13() })}
                    className="px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-semibold"
                  >
                    EAN-13
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-semibold mb-1">{t('category')}</label>
                <select
                  value={editing.categoryId || ''}
                  onChange={(e) => setEditing({ ...editing, categoryId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {getLocalizedName(c, locale)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('brand')}</label>
                <select
                  value={editing.brandId || ''}
                  onChange={(e) => setEditing({ ...editing, brandId: e.target.value || undefined })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="">—</option>
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {t('unit')} / {locale === 'ar' ? 'النوع' : locale === 'fr' ? 'Type' : 'Type'}
                </label>
                <div className="flex gap-2">
                  <select
                    value={editing.unitId || ''}
                    onChange={(e) => setEditing({ ...editing, unitId: e.target.value })}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                  >
                    {units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {getLocalizedName(u, locale)}
                      </option>
                    ))}
                  </select>
                  <select
                    value={editing.productType || 'standard'}
                    onChange={(e) => setEditing({ ...editing, productType: e.target.value as ProductType })}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
                  >
                    <option value="standard">{locale === 'ar' ? 'عادي' : locale === 'fr' ? 'Standard' : 'Standard'}</option>
                    <option value="weighted">{locale === 'ar' ? 'وزني (كغ)' : locale === 'fr' ? 'Au poids (kg)' : 'Weighted (kg)'}</option>
                    <option value="volume">{locale === 'ar' ? 'سائل (لتر)' : locale === 'fr' ? 'Volume (L)' : 'Volume (L)'}</option>
                    <option value="pack">{locale === 'ar' ? 'حزمة' : locale === 'fr' ? 'Pack' : 'Pack'}</option>
                    <option value="carton">{locale === 'ar' ? 'كرتون' : locale === 'fr' ? 'Carton' : 'Carton'}</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('tax')} (%)</label>
                <input
                  type="number"
                  min={0}
                  max={50}
                  step={0.5}
                  value={editing.taxRatePercent ?? 0}
                  onChange={(e) => setEditing({ ...editing, taxRatePercent: Number(e.target.value) || 0 })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">{t('cost')}</label>
                <input
                  type="number"
                  step="0.01"
                  value={fromMinor(editing.costMinor || 0)}
                  onChange={(e) => setEditing({ ...editing, costMinor: toMinor(parseFloat(e.target.value || '0') || 0) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {t('price')} ({locale === 'ar' ? 'تجزئة' : locale === 'fr' ? 'Détail' : 'Retail'})
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={fromMinor(editing.retailPriceMinor || 0)}
                  onChange={(e) =>
                    setEditing({ ...editing, retailPriceMinor: toMinor(parseFloat(e.target.value || '0') || 0) })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>

              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'سعر الجملة' : locale === 'fr' ? 'Prix de gros' : 'Wholesale Price'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={fromMinor(editing.wholesalePriceMinor || 0)}
                  onChange={(e) =>
                    setEditing({ ...editing, wholesalePriceMinor: toMinor(parseFloat(e.target.value || '0') || 0) })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'الحد الأدنى للمخزون / الرف' : locale === 'fr' ? 'Stock min / Emplacement' : 'Min Stock / Location'}
                </label>
                <div className="flex gap-2">
                  <input
                    type="number"
                    value={editing.minStock ?? 5}
                    onChange={(e) => setEditing({ ...editing, minStock: Number(e.target.value) })}
                    className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                  />
                  <input
                    type="text"
                    placeholder="A1-01"
                    value={editing.storageLocation || ''}
                    onChange={(e) => setEditing({ ...editing, storageLocation: toLatinDigits(e.target.value) })}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
                  />
                </div>
              </div>

              {!editing.id ? (
                <div>
                  <label className="block font-semibold mb-1">
                    {locale === 'ar' ? 'الرصيد الافتتاحي' : locale === 'fr' ? 'Stock initial' : 'Opening Stock'}
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={editing.currentStock ?? 0}
                    onChange={(e) => setEditing({ ...editing, currentStock: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                  />
                </div>
              ) : (
                <div>
                  <label className="block font-semibold mb-1">{t('status')}</label>
                  <select
                    value={editing.status || 'active'}
                    onChange={(e) => setEditing({ ...editing, status: e.target.value as Product['status'] })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                  >
                    <option value="active">{t('active')}</option>
                    <option value="draft">{t('draft')}</option>
                    <option value="archived">{t('archived')}</option>
                  </select>
                </div>
              )}

              <div className="flex flex-wrap items-end gap-2">
                <label className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 cursor-pointer font-semibold">
                  {locale === 'ar' ? 'رفع صورة' : locale === 'fr' ? 'Image' : 'Upload Photo'}
                  <input
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={handleProductImageUpload}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => setCameraModal({ target: 'photo' })}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-2 font-semibold hover:border-theme-primary"
                >
                  <Camera className="w-3.5 h-3.5 text-theme-primary" />
                  <span>{locale === 'ar' ? 'تصوير' : 'Camera'}</span>
                </button>
                {editing.imageUrl && isSafeImageDataUrl(editing.imageUrl) && (
                  <div className="flex items-center gap-1">
                    <img src={editing.imageUrl} alt="Product" className="h-9 w-9 object-cover rounded border" />
                    <button
                      type="button"
                      onClick={() => setEditing({ ...editing, imageUrl: '' })}
                      className="text-red-500 text-[11px] font-bold px-1"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>

              {/* QR Code Smart Panel */}
              <div className="sm:col-span-2 border-t border-slate-100 dark:border-slate-800 pt-3 grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
                <div className="sm:col-span-8 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold flex items-center gap-1.5">
                      <QrCode className="w-3.5 h-3.5 text-theme-primary" />
                      <span>{locale === 'ar' ? 'رمز الاستجابة السريعة (QR Code)' : 'Product QR Code'}</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setPhoneScanTarget('qrCode')}
                      className={`text-[10px] px-1.5 py-0.5 rounded border ${
                        phoneScanTarget === 'qrCode'
                          ? 'border-teal-500 bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300 font-bold'
                          : 'border-slate-300 dark:border-slate-700 text-slate-500'
                      }`}
                    >
                      {locale === 'ar' ? 'وجهة الهاتف' : 'Phone Target'}
                    </button>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={editing.qrCode || ''}
                      onChange={(e) => setEditing({ ...editing, qrCode: toLatinDigits(e.target.value) })}
                      placeholder={locale === 'ar' ? 'محتوى QR مخصص أو تلقائي' : 'Custom or auto-generated QR value'}
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
                    />
                    <button
                      type="button"
                      onClick={() => setCameraModal({ target: 'qrCode' })}
                      title={locale === 'ar' ? 'مسح QR بالكاميرا' : 'Scan QR with Camera'}
                      className="px-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-theme-primary"
                    >
                      <Camera className="w-3.5 h-3.5 text-theme-primary" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (editing.id && session) {
                          try {
                            const updated = await regenerateProductQrCode(session, editing.id);
                            setEditing((prev) => (prev ? { ...prev, qrCode: updated.qrCode } : prev));
                            showToast('success', locale === 'ar' ? 'تم استبدال رمز QR' : 'QR regenerated');
                          } catch (err) {
                            showToast('error', (err as Error).message);
                          }
                        } else {
                          const freshQr = JSON.stringify({
                            app: 'SUPERMARKET_OS',
                            id: editing.id || 'new',
                            sku: editing.sku || '',
                            barcode: editing.primaryBarcode || '',
                            rev: Date.now().toString(36),
                          });
                          setEditing({ ...editing, qrCode: freshQr });
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 font-semibold"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>{locale === 'ar' ? 'تبديل QR' : 'Regenerate'}</span>
                    </button>
                  </div>
                  {editing.qrCode && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => downloadQrPng(editing.qrCode || '', `qr-${editing.sku || 'product'}`)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold"
                      >
                        <Download className="w-3 h-3" />
                        <span>PNG</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => downloadQrSvg(editing.qrCode || '', `qr-${editing.sku || 'product'}`)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-semibold"
                      >
                        <Download className="w-3 h-3" />
                        <span>SVG</span>
                      </button>
                    </div>
                  )}
                </div>
                <div className="sm:col-span-4 flex justify-center">
                  {editing.qrCode ? (
                    <QrCodeImg value={editing.qrCode} size={84} />
                  ) : (
                    <div className="w-[84px] h-[84px] rounded border border-dashed border-slate-300 flex items-center justify-center text-[10px] text-slate-400">
                      QR
                    </div>
                  )}
                </div>
              </div>

              {/* Extra Barcodes Editor */}
              <div className="sm:col-span-2 border-t border-slate-100 dark:border-slate-800 pt-2 space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block font-semibold">
                    {locale === 'ar' ? 'باركود إضافي / PLU' : locale === 'fr' ? 'Codes-barres supp. / PLU' : 'Extra Barcodes / PLU'}
                  </label>
                  <button
                    type="button"
                    onClick={() => setPhoneScanTarget('extraBarcode')}
                    className={`text-[10px] px-1.5 py-0.5 rounded border ${
                      phoneScanTarget === 'extraBarcode'
                        ? 'border-teal-500 bg-teal-50 text-teal-700 dark:bg-teal-950/40 dark:text-teal-300 font-bold'
                        : 'border-slate-300 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    {locale === 'ar' ? 'وجهة الهاتف' : 'Phone Target'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {(editing.extraBarcodes || []).map((eb, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-0.5 font-mono-tabular text-[11px]"
                    >
                      <span>{toLatinDigits(eb)}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setEditing({
                            ...editing,
                            extraBarcodes: (editing.extraBarcodes || []).filter((_, i) => i !== idx),
                          })
                        }
                        className="text-red-500 font-bold"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    placeholder={t('barcode')}
                    value={extraBarcodeInput}
                    onChange={(e) => setExtraBarcodeInput(toLatinDigits(e.target.value))}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 font-mono-tabular"
                  />
                  <button
                    type="button"
                    onClick={() => setCameraModal({ target: 'extraBarcode' })}
                    title={locale === 'ar' ? 'مسح بالكاميرا' : 'Scan with Camera'}
                    className="px-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:border-theme-primary"
                  >
                    <Camera className="w-3.5 h-3.5 text-theme-primary" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const val = extraBarcodeInput.trim();
                      if (!val) return;
                      const list = editing.extraBarcodes || [];
                      if (!list.includes(val)) {
                        setEditing({ ...editing, extraBarcodes: [...list, val] });
                      }
                      setExtraBarcodeInput('');
                    }}
                    className="rounded-lg border border-theme-primary text-theme-primary px-3 py-1 font-semibold"
                  >
                    +
                  </button>
                </div>
              </div>

              {/* Multi-Unit Conversions & Product Variants */}
              {editing.id && session && (
                <>
                  <div className="sm:col-span-2 border-t border-slate-100 dark:border-slate-800 pt-2 space-y-1.5">
                    <label className="block font-semibold">{t('units')}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {unitConversions.map((uc) => {
                        const u = units.find((x) => x.id === uc.unitId);
                        return (
                          <span
                            key={uc.id}
                            className="inline-flex items-center gap-1.5 rounded border border-slate-300 dark:border-slate-700 px-2 py-0.5 font-mono-tabular text-[11px]"
                          >
                            <span>
                              1 {u ? getLocalizedName(u, locale) : uc.unitId} = {num(uc.factorToBase)}
                              {uc.barcode ? ` (${toLatinDigits(uc.barcode)})` : ''}
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await deleteUnitConversion(session, uc.id);
                                  showToast('info', t('delete'));
                                } catch (err) {
                                  showToast('error', (err as Error).message);
                                }
                              }}
                              className="text-red-500 font-bold"
                            >
                              ×
                            </button>
                          </span>
                        );
                      })}
                    </div>
                    <div className="grid grid-cols-12 gap-1.5">
                      <select
                        value={ucUnitId}
                        onChange={(e) => setUcUnitId(e.target.value)}
                        className="col-span-4 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1"
                      >
                        {units.map((u) => (
                          <option key={u.id} value={u.id}>
                            {getLocalizedName(u, locale)}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={ucFactor}
                        onChange={(e) => setUcFactor(e.target.value)}
                        className="col-span-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                      />
                      <input
                        type="text"
                        placeholder={t('barcode')}
                        value={ucBarcode}
                        onChange={(e) => setUcBarcode(toLatinDigits(e.target.value))}
                        className="col-span-4 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!editing.id) return;
                          try {
                            await saveUnitConversion(session, {
                              productId: editing.id,
                              unitId: ucUnitId,
                              factorToBase: Number(ucFactor) || 1,
                              barcode: ucBarcode,
                            });
                            setUcBarcode('');
                            showToast('success', t('save'));
                          } catch (err) {
                            showToast('error', (err as Error).message);
                          }
                        }}
                        className="col-span-1 rounded border border-theme-primary text-theme-primary font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* Product Variants */}
                  <div className="sm:col-span-2 border-t border-slate-100 dark:border-slate-800 pt-2 space-y-1.5">
                    <label className="block font-semibold">{t('variants')}</label>
                    <div className="flex flex-wrap gap-1.5">
                      {variants.map((v) => (
                        <span
                          key={v.id}
                          className="inline-flex items-center gap-1.5 rounded border border-slate-300 dark:border-slate-700 px-2 py-0.5 font-mono-tabular text-[11px]"
                        >
                          <span>
                            {v.name} · {toLatinDigits(v.sku)} · {money(v.priceMinor)}
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await deleteProductVariant(session, v.id);
                                showToast('info', t('delete'));
                              } catch (err) {
                                showToast('error', (err as Error).message);
                              }
                            }}
                            className="text-red-500 font-bold"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                    <div className="grid grid-cols-12 gap-1.5">
                      <input
                        type="text"
                        placeholder={t('fullName')}
                        value={varName}
                        onChange={(e) => setVarName(e.target.value)}
                        className="col-span-4 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1"
                      />
                      <input
                        type="text"
                        placeholder={t('sku')}
                        value={varSku}
                        onChange={(e) => setVarSku(toLatinDigits(e.target.value))}
                        className="col-span-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                      />
                      <input
                        type="text"
                        placeholder={t('barcode')}
                        value={varBarcode}
                        onChange={(e) => setVarBarcode(toLatinDigits(e.target.value))}
                        className="col-span-3 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 font-mono-tabular"
                      />
                      <input
                        type="number"
                        step="0.01"
                        placeholder={t('price')}
                        value={varPriceMajor}
                        onChange={(e) => setVarPriceMajor(e.target.value)}
                        className="col-span-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1 py-1 font-mono-tabular"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          if (!editing.id || !varName.trim()) return;
                          try {
                            await saveProductVariant(session, {
                              productId: editing.id,
                              name: varName.trim(),
                              sku: varSku.trim() || `${editing.sku}-V`,
                              barcode: varBarcode.trim() || generateInternalEan13(),
                              costMinor: editing.costMinor || 0,
                              priceMinor: varPriceMajor ? toMinor(parseFloat(varPriceMajor) || 0) : (editing.retailPriceMinor || 0),
                              stock: 0,
                            });
                            setVarName('');
                            setVarSku('');
                            setVarBarcode('');
                            setVarPriceMajor('');
                            showToast('success', t('save'));
                          } catch (err) {
                            showToast('error', (err as Error).message);
                          }
                        }}
                        className="col-span-1 rounded border border-theme-primary text-theme-primary font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className="flex gap-4 text-xs pt-1">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={editing.trackExpiration ?? true}
                  onChange={(e) => setEditing({ ...editing, trackExpiration: e.target.checked })}
                />
                <span>{t('expirationDate')}</span>
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={editing.trackBatch ?? true}
                  onChange={(e) => setEditing({ ...editing, trackBatch: e.target.checked })}
                />
                <span>{t('batchNumber')}</span>
              </label>
            </div>

            <div className="flex gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2.5 text-xs font-bold text-white">
                {t('save')}
              </button>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-5 py-2.5 text-xs font-semibold"
              >
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CATEGORY MODAL */}
      {editingCat && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await saveCategory(session, {
                  ...editingCat,
                  name: editingCat.name || editingCat.nameAr || 'Category',
                  nameAr: editingCat.nameAr || editingCat.name || 'تصنيف',
                });
                setEditingCat(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('category')}</h3>
            <input
              type="text"
              required
              placeholder={t('nameAr')}
              value={editingCat.nameAr || ''}
              onChange={(e) => setEditingCat({ ...editingCat, nameAr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              placeholder={t('nameEn')}
              value={editingCat.name || ''}
              onChange={(e) => setEditingCat({ ...editingCat, name: e.target.value, nameFr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <select
              value={editingCat.parentId || ''}
              onChange={(e) => setEditingCat({ ...editingCat, parentId: e.target.value || null })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="">
                {locale === 'ar' ? '— تصنيف رئيسي —' : locale === 'fr' ? '— Racine —' : '— Root —'}
              </option>
              {categories
                .filter((c) => c.id !== editingCat.id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {getLocalizedName(c, locale)}
                  </option>
                ))}
            </select>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingCat(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* BRAND MODAL */}
      {editingBrand && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session || !editingBrand.name?.trim()) return;
              try {
                await saveBrand(session, { ...editingBrand, name: editingBrand.name });
                setEditingBrand(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('brand')}</h3>
            <input
              type="text"
              required
              placeholder={t('brand')}
              value={editingBrand.name || ''}
              onChange={(e) => setEditingBrand({ ...editingBrand, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingBrand(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* UNIT MODAL */}
      {editingUnit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await saveUnit(session, {
                  ...editingUnit,
                  code: editingUnit.code || 'UNIT',
                  name: editingUnit.name || editingUnit.nameAr || 'Unit',
                  nameAr: editingUnit.nameAr || editingUnit.name || 'وحدة',
                });
                setEditingUnit(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('unit')}</h3>
            <input
              type="text"
              required
              placeholder={t('code')}
              value={editingUnit.code || ''}
              onChange={(e) => setEditingUnit({ ...editingUnit, code: toLatinDigits(e.target.value).toUpperCase() })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('nameAr')}
              value={editingUnit.nameAr || ''}
              onChange={(e) => setEditingUnit({ ...editingUnit, nameAr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              placeholder={t('nameEn')}
              value={editingUnit.name || ''}
              onChange={(e) => setEditingUnit({ ...editingUnit, name: e.target.value, nameFr: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={editingUnit.allowFractional ?? false}
                onChange={(e) => setEditingUnit({ ...editingUnit, allowFractional: e.target.checked })}
              />
              <span>
                {locale === 'ar'
                  ? 'دعم الكسور العشرية (كغ / لتر)'
                  : locale === 'fr'
                    ? 'Quantités fractionnaires (kg / L)'
                    : 'Fractional quantities (kg / L)'}
              </span>
            </label>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingUnit(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <CameraScannerModal
        open={Boolean(cameraModal)}
        mode={cameraModal?.target === 'photo' ? 'photo' : 'scan'}
        onClose={() => setCameraModal(null)}
        onDetected={(code) => {
          const clean = toLatinDigits(code).trim();
          if (!clean) return;
          if (cameraModal?.target === 'search') {
            setSearch(clean);
            setPage(1);
            return;
          }
          setEditing((prev) => {
            if (!prev) return prev;
            if (cameraModal?.target === 'primaryBarcode') {
              return { ...prev, primaryBarcode: clean };
            }
            if (cameraModal?.target === 'qrCode') {
              return { ...prev, qrCode: clean };
            }
            if (cameraModal?.target === 'extraBarcode') {
              const list = prev.extraBarcodes || [];
              return list.includes(clean) ? prev : { ...prev, extraBarcodes: [...list, clean] };
            }
            return prev;
          });
        }}
        onPhotoCaptured={(dataUrl) => {
          if (isSafeImageDataUrl(dataUrl)) {
            setEditing((prev) => (prev ? { ...prev, imageUrl: dataUrl } : prev));
          }
        }}
      />

      <PhoneScannerConnectModal open={phonePairingOpen} onClose={() => setPhonePairingOpen(false)} />

      <PrintRecoveryModal
        open={Boolean(labelRecoveryJob)}
        job={labelRecoveryJob?.job || null}
        errorMessage={labelRecoveryJob?.error || null}
        onClose={() => setLabelRecoveryJob(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmState?.open)}
        title={t('confirmDeleteTitle')}
        message={confirmState?.message || ''}
        onCancel={() => setConfirmState(null)}
        onConfirm={async () => {
          if (!confirmState) return;
          try {
            await confirmState.onConfirm();
          } catch (err) {
            showToast('error', (err as Error).message);
          } finally {
            setConfirmState(null);
          }
        }}
      />
    </div>
  );
};
