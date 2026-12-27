import React, { useEffect, useState } from 'react';
import {
  Clock,
  Database,
  Download,
  FileDown,
  GitBranch,
  HardDrive,
  Monitor,
  Palette,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Smartphone,
  Trash2,
  Upload,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { BarcodeSvg, QrCodeImg } from '../../components/barcode/BarcodeRenderer';
import { PhoneScannerConnectModal } from '../../components/barcode/PhoneScannerConnectModal';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PrintRecoveryModal } from '../../components/printing/PrintRecoveryModal';
import { getElectronBridge, getRuntimeTarget, type PrinterDeviceInfo } from '../../db/adapter';
import { db } from '../../db/dexieDb';
import { isSafeImageDataUrl } from '../../db/sanitize';
import { seedDatabaseIfEmpty } from '../../db/seed';
import { toLatinDigits } from '../../domain/format';
import { hasPermission, PERMISSIONS } from '../../domain/permissions';
import type { Branch, HardwareConfig, LocaleCode, StoreProfile, ThemeMode } from '../../domain/types';
import { useTranslation } from '../../i18n/useTranslation';
import {
  createFullBackupEnvelope,
  restoreFromValidatedBackup,
  saveHardwareConfig,
  saveStoreSettings,
  validateBackupFileContent,
  type RestorePreview,
} from '../../services/backupOperationsService';
import {
  clearPrintQueue,
  executePrintJob,
  exportJobToPdf,
  getPrintQueue,
  listAvailablePrinters,
  removePrintJob,
  subscribePrintQueue,
  type PrintJobPayload,
  type QueuedPrintJob,
} from '../../services/printService';
import { useRemoteScannerState } from '../../services/remoteScannerService';
import {
  applySyncDeltaPackage,
  exportSyncDeltaPackage,
  saveBranch,
  syncToElectronSqlite,
} from '../../services/syncService';
import { DEFAULT_THEME_PALETTE, useAppStore } from '../../store/useAppStore';

const THEME_PRESETS = [
  {
    id: 'emerald_teal',
    labelAr: 'زمردي (افتراضي)',
    labelEn: 'Emerald Teal (Default)',
    labelFr: 'Émeraude (Défaut)',
    primaryColor: '#0f766e',
    secondaryColor: '#0284c7',
    accentColor: '#d97706',
    backgroundColor: '#f8fafc',
  },
  {
    id: 'royal_blue',
    labelAr: 'أزرق ملكي',
    labelEn: 'Royal Blue',
    labelFr: 'Bleu Royal',
    primaryColor: '#1d4ed8',
    secondaryColor: '#0891b2',
    accentColor: '#f59e0b',
    backgroundColor: '#f1f5f9',
  },
  {
    id: 'indigo_slate',
    labelAr: 'نيلي عصري',
    labelEn: 'Indigo Slate',
    labelFr: 'Indigo Moderne',
    primaryColor: '#4338ca',
    secondaryColor: '#0d9488',
    accentColor: '#e11d48',
    backgroundColor: '#f8fafc',
  },
  {
    id: 'forest_olive',
    labelAr: 'أخضر غابات',
    labelEn: 'Forest Olive',
    labelFr: 'Vert Forêt',
    primaryColor: '#15803d',
    secondaryColor: '#0369a1',
    accentColor: '#ea580c',
    backgroundColor: '#f7fee7',
  },
];

export const SettingsModule: React.FC = () => {
  const { t, locale, num, fmtDate, fmtDateTime } = useTranslation();
  const {
    session,
    storeProfile,
    refreshStoreProfile,
    setLocale,
    themePalette,
    previewThemePalette,
    resetThemeDefaults,
    showToast,
  } = useAppStore();

  const [tab, setTab] = useState<'store' | 'appearance' | 'hardware' | 'backup' | 'sync'>('store');
  const [form, setForm] = useState<Partial<StoreProfile>>({});
  const [hw, setHw] = useState<Partial<HardwareConfig>>({});
  const [printers, setPrinters] = useState<PrinterDeviceInfo[]>([]);
  const [printQueue, setPrintQueue] = useState<QueuedPrintJob[]>(() => getPrintQueue());
  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const [printRecovery, setPrintRecovery] = useState<{ open: boolean; job: PrintJobPayload | null; error: string | null }>({
    open: false,
    job: null,
    error: null,
  });
  const remoteScanner = useRemoteScannerState();
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [confirmFactoryOpen, setConfirmFactoryOpen] = useState(false);

  // Sync & Branch state
  const [editingBranch, setEditingBranch] = useState<Partial<Branch> | null>(null);
  const [syncSinceDate, setSyncSinceDate] = useState('');
  const [syncResult, setSyncResult] = useState<{
    applied: number;
    skipped: number;
    conflictsResolved: number;
  } | null>(null);

  const backups = useLiveQuery(() => db.backups.orderBy('createdAt').reverse().toArray(), []) || [];
  const branches = useLiveQuery(() => db.branches.toArray(), []) || [];
  const runtimeTarget = getRuntimeTarget();
  const bridge = getElectronBridge();

  useEffect(() => {
    if (storeProfile) setForm(storeProfile);
  }, [storeProfile]);

  useEffect(() => {
    db.hardwareConfigs
      .get('hw_default')
      .then((h) => {
        if (h) setHw(h);
      })
      .catch(() => {});
  }, []);

  const refreshPrinters = () => {
    listAvailablePrinters()
      .then(setPrinters)
      .catch(() => {});
  };

  useEffect(() => {
    refreshPrinters();
    return subscribePrintQueue(() => setPrintQueue(getPrintQueue()));
  }, []);

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      showToast(
        'error',
        locale === 'ar' ? 'يُسمح فقط بصور PNG أو JPG أو WebP' : 'Only PNG, JPG, or WebP logo images are allowed.'
      );
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      showToast(
        'error',
        locale === 'ar' ? 'حجم الشعار يتجاوز الحد الأقصى 2 ميغابايت' : 'Logo file exceeds 2 MB limit.'
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!isSafeImageDataUrl(dataUrl)) {
        showToast('error', locale === 'ar' ? 'ملف صورة غير مدعوم أو غير آمن' : 'Unsupported or unsafe logo image.');
        return;
      }
      setForm((f) => ({ ...f, logoDataUrl: dataUrl }));
    };
    reader.readAsDataURL(file);
  };

  const handleSaveStore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      const payload: Partial<StoreProfile> = {
        ...form,
        brandColor: form.primaryColor || form.brandColor || DEFAULT_THEME_PALETTE.primaryColor,
      };
      const saved = await saveStoreSettings(session, payload);
      setLocale(saved.defaultLanguage);
      if (saved.themeMode) {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('supermarket_os_theme', saved.themeMode);
        }
      }
      await refreshStoreProfile();
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleSaveAppearance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      const payload: Partial<StoreProfile> = {
        themeMode: (form.themeMode || themePalette.mode) as ThemeMode,
        primaryColor: form.primaryColor || themePalette.primaryColor,
        brandColor: form.primaryColor || themePalette.primaryColor,
        secondaryColor: form.secondaryColor || themePalette.secondaryColor,
        accentColor: form.accentColor || themePalette.accentColor,
        backgroundColor: form.backgroundColor || themePalette.backgroundColor,
      };
      if (typeof localStorage !== 'undefined' && payload.themeMode) {
        localStorage.setItem('supermarket_os_theme', payload.themeMode);
      }
      await saveStoreSettings(session, payload);
      await refreshStoreProfile();
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleResetTheme = async () => {
    try {
      resetThemeDefaults();
      setForm((prev) => ({
        ...prev,
        themeMode: DEFAULT_THEME_PALETTE.mode,
        primaryColor: DEFAULT_THEME_PALETTE.primaryColor,
        brandColor: DEFAULT_THEME_PALETTE.primaryColor,
        secondaryColor: DEFAULT_THEME_PALETTE.secondaryColor,
        accentColor: DEFAULT_THEME_PALETTE.accentColor,
        backgroundColor: DEFAULT_THEME_PALETTE.backgroundColor,
      }));
      if (session && hasPermission(session.role, PERMISSIONS.SETTINGS_MANAGE)) {
        await saveStoreSettings(session, {
          themeMode: DEFAULT_THEME_PALETTE.mode,
          primaryColor: DEFAULT_THEME_PALETTE.primaryColor,
          brandColor: DEFAULT_THEME_PALETTE.primaryColor,
          secondaryColor: DEFAULT_THEME_PALETTE.secondaryColor,
          accentColor: DEFAULT_THEME_PALETTE.accentColor,
          backgroundColor: DEFAULT_THEME_PALETTE.backgroundColor,
        });
        await refreshStoreProfile();
      }
      showToast('success', t('restoreDefaultTheme'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleCreateBackup = async () => {
    if (!session) return;
    try {
      const env = await createFullBackupEnvelope(session, 'Manual Backup');
      const json = JSON.stringify(env, null, 2);
      const fileName = `supermarket-os-backup-${env.exportedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;

      if (bridge) {
        await bridge.saveBackupToFolder(fileName, json);
      }
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      showToast('success', fileName);
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleBackupFileSelect = async (file: File) => {
    try {
      const text = await file.text();
      const preview = await validateBackupFileContent(text);
      setRestorePreview(preview);
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleConfirmRestore = async () => {
    if (!session || !restorePreview?.valid || !restorePreview.envelope) return;
    try {
      await restoreFromValidatedBackup(session, restorePreview.envelope);
      await refreshStoreProfile();
      setRestorePreview(null);
      showToast(
        'success',
        locale === 'ar'
          ? 'تمت استعادة النسخة الاحتياطية بنجاح بعد حفظ نسخة أمان تلقائية'
          : locale === 'fr'
          ? 'Sauvegarde restaurée avec succès'
          : 'Backup restored successfully after saving a safety snapshot'
      );
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleExportSyncDelta = async () => {
    if (!session) return;
    try {
      const sinceIso = syncSinceDate ? `${syncSinceDate}T00:00:00.000Z` : undefined;
      const { envelope, recordCount } = await exportSyncDeltaPackage(
        session,
        sinceIso,
        branches[0]?.id || 'branch_main'
      );
      const json = JSON.stringify(envelope, null, 2);
      const fileName = `supermarket-os-sync-delta-${envelope.exportedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
      showToast(
        'success',
        locale === 'ar'
          ? `تم تصدير حزمة المزامنة (${num(recordCount)} سجل)`
          : `Sync delta exported (${num(recordCount)} records)`
      );
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleImportSyncDelta = async (file: File) => {
    if (!session) return;
    try {
      const text = await file.text();
      const res = await applySyncDeltaPackage(session, text);
      setSyncResult(res);
      await refreshStoreProfile();
      showToast(
        'success',
        locale === 'ar'
          ? `تم تطبيق ${num(res.applied)} سجل (تعارضات محلولة: ${num(res.conflictsResolved)})`
          : `Applied ${num(res.applied)} · Conflicts resolved: ${num(res.conflictsResolved)}`
      );
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const activeMode = (form.themeMode || themePalette.mode) as ThemeMode;
  const activePrimary = form.primaryColor || themePalette.primaryColor;
  const activeSecondary = form.secondaryColor || themePalette.secondaryColor;
  const activeAccent = form.accentColor || themePalette.accentColor;
  const activeBg = form.backgroundColor || themePalette.backgroundColor;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl w-fit">
        <button
          type="button"
          onClick={() => setTab('store')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
            tab === 'store' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          {t('storeIdentityTab')}
        </button>
        <button
          type="button"
          onClick={() => setTab('appearance')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
            tab === 'appearance' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          {t('themeAppearance')}
        </button>
        <button
          type="button"
          onClick={() => setTab('hardware')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
            tab === 'hardware' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          {t('hardwareTab')}
        </button>
        <button
          type="button"
          onClick={() => setTab('backup')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
            tab === 'backup' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          {t('backupResetTab')}
        </button>
        <button
          type="button"
          onClick={() => setTab('sync')}
          className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
            tab === 'sync' ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
          }`}
        >
          {t('branchesSync')}
        </button>
      </div>

      {/* TAB 1: STORE IDENTITY & FINANCE DEFAULTS */}
      {tab === 'store' && (
        <form
          onSubmit={handleSaveStore}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 text-xs max-w-3xl"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold mb-1">{t('nameAr')}</label>
              <input
                type="text"
                value={form.nameAr || ''}
                onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('nameEn')} / FR</label>
              <input
                type="text"
                value={form.name || ''}
                onChange={(e) => setForm({ ...form, name: e.target.value, nameFr: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('address')}</label>
              <input
                type="text"
                value={form.address || ''}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('phone')}</label>
              <input
                type="text"
                value={form.phone || ''}
                onChange={(e) => setForm({ ...form, phone: toLatinDigits(e.target.value) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'العملة' : locale === 'fr' ? 'Devise' : 'Currency'}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={form.currencyCode || 'DZD'}
                  onChange={(e) => setForm({ ...form, currencyCode: e.target.value.toUpperCase() })}
                  className="w-24 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
                <input
                  type="text"
                  value={form.currencySymbol || 'د.ج'}
                  onChange={(e) => setForm({ ...form, currencySymbol: e.target.value })}
                  className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                />
              </div>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'اللغة الافتراضية' : locale === 'fr' ? 'Langue par défaut' : 'Default Language'}
              </label>
              <select
                value={form.defaultLanguage || 'ar'}
                onChange={(e) => setForm({ ...form, defaultLanguage: e.target.value as LocaleCode })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                <option value="ar">العربية (RTL · 0123456789)</option>
                <option value="fr">Français (LTR · 0123456789)</option>
                <option value="en">English (LTR · 0123456789)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('dateFormatLabel')}</label>
              <select
                value={form.dateFormat || 'DD/MM/YYYY'}
                onChange={(e) =>
                  setForm({ ...form, dateFormat: e.target.value as 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'MM/DD/YYYY' })
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              >
                <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                <option value="MM/DD/YYYY">MM/DD/YYYY</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{t('timeFormatLabel')}</label>
              <select
                value={form.timeFormat || '24h'}
                onChange={(e) => setForm({ ...form, timeFormat: e.target.value as '24h' | '12h' })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              >
                <option value="24h">24h (14:30)</option>
                <option value="12h">12h (02:30 PM)</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'الخانات العشرية' : locale === 'fr' ? 'Décimales' : 'Decimal Places'}
              </label>
              <input
                type="number"
                min={0}
                max={3}
                value={form.decimalPlaces ?? 2}
                onChange={(e) => setForm({ ...form, decimalPlaces: Math.min(3, Math.max(0, Number(e.target.value) || 0)) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'نسبة الضريبة الافتراضية (%)' : locale === 'fr' ? 'Taux TVA par défaut (%)' : 'Default Tax Rate (%)'}
              </label>
              <input
                type="number"
                min={0}
                max={50}
                step={0.5}
                value={form.defaultTaxRatePercent ?? 19}
                onChange={(e) => setForm({ ...form, defaultTaxRatePercent: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'القفل التلقائي (دقائق)' : locale === 'fr' ? 'Verrouillage auto (min)' : 'Auto-Lock Timeout (min)'}
              </label>
              <input
                type="number"
                min={1}
                max={480}
                value={form.autoLockMinutes ?? 15}
                onChange={(e) => setForm({ ...form, autoLockMinutes: Math.max(1, Number(e.target.value) || 15) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">
                {locale === 'ar' ? 'تذييل الفاتورة' : locale === 'fr' ? 'Pied de ticket' : 'Receipt Footer'}
              </label>
              <textarea
                rows={2}
                value={form.invoiceFooter || ''}
                onChange={(e) => setForm({ ...form, invoiceFooter: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div className="sm:col-span-2 flex items-center gap-4">
              <label className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 cursor-pointer font-semibold hover:bg-slate-50 dark:hover:bg-slate-800">
                {locale === 'ar' ? 'تغيير شعار المتجر' : locale === 'fr' ? 'Changer le logo' : 'Upload Store Logo'}
                <input
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={handleLogoUpload}
                />
              </label>
              {form.logoDataUrl && isSafeImageDataUrl(form.logoDataUrl) && (
                <img src={form.logoDataUrl} alt="Logo" className="h-10 object-contain rounded" />
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-4 pt-2">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.taxEnabled ?? false}
                onChange={(e) => setForm({ ...form, taxEnabled: e.target.checked })}
              />
              <span>
                {locale === 'ar'
                  ? `تفعيل ضريبة المبيعات (${num(form.defaultTaxRatePercent ?? 19)}%)`
                  : locale === 'fr'
                  ? `Activer TVA (${num(form.defaultTaxRatePercent ?? 19)}%)`
                  : `Enable Sales Tax (${num(form.defaultTaxRatePercent ?? 19)}%)`}
              </span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.allowNegativeStock ?? false}
                onChange={(e) => setForm({ ...form, allowNegativeStock: e.target.checked })}
              />
              <span>
                {locale === 'ar'
                  ? 'السماح بالبيع بالسالب'
                  : locale === 'fr'
                  ? 'Autoriser stock négatif'
                  : 'Allow Negative Stock'}
              </span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.enableDoubleEntry ?? true}
                onChange={(e) => setForm({ ...form, enableDoubleEntry: e.target.checked })}
              />
              <span>
                {locale === 'ar'
                  ? 'تفعيل القيود المحاسبية المزدوجة'
                  : locale === 'fr'
                  ? 'Comptabilité en partie double'
                  : 'Enable Double-Entry Accounting'}
              </span>
            </label>
          </div>

          <button type="submit" className="rounded-lg btn-theme-primary px-5 py-2.5 font-semibold text-white">
            {t('save')}
          </button>
        </form>
      )}

      {/* TAB 2: CENTRALIZED THEME & APPEARANCE */}
      {tab === 'appearance' && (
        <form
          onSubmit={handleSaveAppearance}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5 text-xs max-w-3xl"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2 text-sm font-bold">
              <Palette className="w-4 h-4 text-theme-primary" />
              <span>{t('themeAppearance')}</span>
            </div>
            <button
              type="button"
              onClick={handleResetTheme}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t('restoreDefaultTheme')}</span>
            </button>
          </div>

          <p className="text-slate-500 dark:text-slate-400">{t('liveThemePreviewNote')}</p>

          {/* Theme Mode Selector */}
          <div>
            <label className="block font-semibold mb-2">{t('themeModeLabel')}</label>
            <div className="grid grid-cols-3 gap-2 max-w-md">
              {(['light', 'dark', 'system'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => {
                    setForm((prev) => ({ ...prev, themeMode: mode }));
                    previewThemePalette({ mode });
                  }}
                  className={`rounded-lg border px-3 py-2 font-semibold transition-colors ${
                    activeMode === mode
                      ? 'btn-theme-primary border-theme-primary text-white'
                      : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {mode === 'light' ? t('lightMode') : mode === 'dark' ? t('darkMode') : t('systemMode')}
                </button>
              ))}
            </div>
          </div>

          {/* Preset Palettes */}
          <div>
            <label className="block font-semibold mb-2">
              {locale === 'ar' ? 'قوالب ألوان سريعة' : locale === 'fr' ? 'Palettes rapides' : 'Quick Color Presets'}
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {THEME_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setForm((prev) => ({
                      ...prev,
                      primaryColor: preset.primaryColor,
                      brandColor: preset.primaryColor,
                      secondaryColor: preset.secondaryColor,
                      accentColor: preset.accentColor,
                      backgroundColor: preset.backgroundColor,
                    }));
                    previewThemePalette({
                      primaryColor: preset.primaryColor,
                      secondaryColor: preset.secondaryColor,
                      accentColor: preset.accentColor,
                      backgroundColor: preset.backgroundColor,
                    });
                  }}
                  className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 p-2.5 text-start hover:border-theme-primary"
                >
                  <div className="flex -space-x-1 shrink-0">
                    <span className="w-4 h-4 rounded-full border border-white" style={{ backgroundColor: preset.primaryColor }} />
                    <span className="w-4 h-4 rounded-full border border-white" style={{ backgroundColor: preset.secondaryColor }} />
                    <span className="w-4 h-4 rounded-full border border-white" style={{ backgroundColor: preset.accentColor }} />
                  </div>
                  <span className="font-semibold truncate">
                    {locale === 'ar' ? preset.labelAr : locale === 'fr' ? preset.labelFr : preset.labelEn}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Individual Color Customizers */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {[
              {
                key: 'primaryColor' as const,
                label: t('primaryColor'),
                val: activePrimary,
              },
              {
                key: 'secondaryColor' as const,
                label: t('secondaryColor'),
                val: activeSecondary,
              },
              {
                key: 'accentColor' as const,
                label: t('accentColor'),
                val: activeAccent,
              },
              {
                key: 'backgroundColor' as const,
                label: t('backgroundColor'),
                val: activeBg,
              },
            ].map((item) => (
              <div key={item.key}>
                <label className="block font-semibold mb-1.5">{item.label}</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={item.val}
                    onChange={(e) => {
                      const val = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        [item.key]: val,
                        ...(item.key === 'primaryColor' ? { brandColor: val } : {}),
                      }));
                      previewThemePalette({ [item.key]: val });
                    }}
                    className="w-11 h-9 rounded border border-slate-300 dark:border-slate-700 cursor-pointer"
                  />
                  <input
                    type="text"
                    value={item.val}
                    onChange={(e) => {
                      const val = toLatinDigits(e.target.value);
                      setForm((prev) => ({
                        ...prev,
                        [item.key]: val,
                        ...(item.key === 'primaryColor' ? { brandColor: val } : {}),
                      }));
                      if (/^#[0-9a-fA-F]{6}$/.test(val)) {
                        previewThemePalette({ [item.key]: val });
                      }
                    }}
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                  />
                </div>
              </div>
            ))}
          </div>

          {/* Live Preview Strip */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-2 bg-theme-app">
            <div className="font-semibold text-slate-600 dark:text-slate-300">
              {locale === 'ar' ? 'معاينة فورية لعناصر الواجهة' : locale === 'fr' ? 'Aperçu en direct' : 'Live UI Preview'}
            </div>
            <div className="flex flex-wrap gap-2">
              <span className="btn-theme-primary px-3 py-1.5 rounded-lg font-semibold">{t('primaryColor')}</span>
              <span className="btn-theme-secondary px-3 py-1.5 rounded-lg font-semibold">{t('secondaryColor')}</span>
              <span className="btn-theme-accent px-3 py-1.5 rounded-lg font-semibold">{t('accentColor')}</span>
              <span className="bg-theme-primary-soft text-theme-primary px-3 py-1.5 rounded-lg font-semibold font-mono-tabular">
                0123456789
              </span>
            </div>
          </div>

          <button type="submit" className="rounded-lg btn-theme-primary px-5 py-2.5 font-semibold text-white">
            {t('save')}
          </button>
        </form>
      )}

      {/* TAB 3: HARDWARE, PRINTERS & PHONE SCANNER */}
      {tab === 'hardware' && (
        <div className="space-y-4 max-w-4xl">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Monitor className="w-4 h-4 text-theme-primary" />
                <span>
                  {t('hardwareTab')} ({runtimeTarget})
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={refreshPrinters}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{locale === 'ar' ? 'تحديث الطابعات' : 'Refresh Printers'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPhoneModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/30 px-3 py-1.5 font-semibold text-teal-800 dark:text-teal-300"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                  <span>
                    {locale === 'ar' ? 'ربط ماسح الهاتف' : 'Pair Phone Scanner'} ({num(remoteScanner.connectedPhones)})
                  </span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'طابعة الإيصالات (POS)' : 'Receipt Printer'}
                </label>
                <select
                  value={hw.receiptPrinterName || ''}
                  onChange={(e) => setHw({ ...hw, receiptPrinterName: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {printers.map((p) => (
                    <option key={p.name || 'sys'} value={p.name}>
                      {p.displayName}
                    </option>
                  ))}
                  {hw.receiptPrinterName && !printers.some((p) => p.name === hw.receiptPrinterName) && (
                    <option value={hw.receiptPrinterName}>{hw.receiptPrinterName}</option>
                  )}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'طابعة الملصقات (Barcode/QR)' : 'Label Printer'}
                </label>
                <select
                  value={hw.labelPrinterName || ''}
                  onChange={(e) => setHw({ ...hw, labelPrinterName: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  {printers.map((p) => (
                    <option key={p.name || 'sys-lbl'} value={p.name}>
                      {p.displayName}
                    </option>
                  ))}
                  {hw.labelPrinterName && !printers.some((p) => p.name === hw.labelPrinterName) && (
                    <option value={hw.labelPrinterName}>{hw.labelPrinterName}</option>
                  )}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'حجم ورق الإيصال' : locale === 'fr' ? 'Format ticket' : 'Receipt Paper Size'}
                </label>
                <select
                  value={hw.receiptPaperSize || '80mm'}
                  onChange={(e) => setHw({ ...hw, receiptPaperSize: e.target.value as HardwareConfig['receiptPaperSize'] })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="58mm">58mm Thermal</option>
                  <option value="80mm">80mm Thermal</option>
                  <option value="A4">A4 Document</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'الهامش (مم)' : 'Receipt Margins (mm)'}
                </label>
                <input
                  type="number"
                  min={0}
                  max={25}
                  value={hw.receiptMarginsMm ?? 4}
                  onChange={(e) => setHw({ ...hw, receiptMarginsMm: Math.max(0, Math.min(25, Number(e.target.value) || 0)) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'عدد نسخ الإيصال' : 'Default Receipt Copies'}
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={hw.receiptCopies ?? 1}
                  onChange={(e) => setHw({ ...hw, receiptCopies: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'حجم ملصقات الباركود' : locale === 'fr' ? 'Format étiquettes' : 'Label Size'}
                </label>
                <select
                  value={hw.labelPrinterSize || '50x30mm'}
                  onChange={(e) => setHw({ ...hw, labelPrinterSize: e.target.value as HardwareConfig['labelPrinterSize'] })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="40x25mm">40×25 mm Thermal</option>
                  <option value="50x30mm">50×30 mm Thermal</option>
                  <option value="A4_grid">A4 Label Grid</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'حجم الباركود بالملصق' : 'Label Barcode Size'}
                </label>
                <select
                  value={hw.labelBarcodeSize || 'md'}
                  onChange={(e) => setHw({ ...hw, labelBarcodeSize: e.target.value as 'sm' | 'md' | 'lg' })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="sm">{locale === 'ar' ? 'صغير (SM)' : 'Small (SM)'}</option>
                  <option value="md">{locale === 'ar' ? 'متوسط (MD)' : 'Medium (MD)'}</option>
                  <option value="lg">{locale === 'ar' ? 'كبير (LG)' : 'Large (LG)'}</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'حجم QR بالملصق' : 'Label QR Size'}
                </label>
                <select
                  value={hw.labelQrSize || 'md'}
                  onChange={(e) => setHw({ ...hw, labelQrSize: e.target.value as 'sm' | 'md' | 'lg' })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="sm">{locale === 'ar' ? 'صغير (SM)' : 'Small (SM)'}</option>
                  <option value="md">{locale === 'ar' ? 'متوسط (MD)' : 'Medium (MD)'}</option>
                  <option value="lg">{locale === 'ar' ? 'كبير (LG)' : 'Large (LG)'}</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar' ? 'وضع قارئ الباركود' : locale === 'fr' ? 'Mode scanner' : 'Scanner Mode'}
                </label>
                <select
                  value={hw.scannerMode || 'both'}
                  onChange={(e) => setHw({ ...hw, scannerMode: e.target.value as HardwareConfig['scannerMode'] })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="keyboard_wedge">USB / Bluetooth Keyboard Wedge</option>
                  <option value="camera">Camera + Wireless Phone</option>
                  <option value="both">USB + Camera + Phone</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">
                  {locale === 'ar'
                    ? 'بادئة باركود الميزان (Scale EAN-13)'
                    : 'Scale EAN-13 Prefix'}
                </label>
                <input
                  type="text"
                  maxLength={3}
                  value={hw.scalePrefix || '21'}
                  onChange={(e) => setHw({ ...hw, scalePrefix: toLatinDigits(e.target.value).replace(/\D/g, '') || '21' })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hw.autoPrintReceipt ?? false}
                  onChange={(e) => setHw({ ...hw, autoPrintReceipt: e.target.checked })}
                />
                <span>
                  {locale === 'ar'
                    ? 'طباعة الإيصال تلقائياً بعد البيع'
                    : locale === 'fr'
                    ? 'Imprimer ticket automatiquement'
                    : 'Auto-print receipt after checkout'}
                </span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={hw.openCashDrawerOnCashSale ?? true}
                  onChange={(e) => setHw({ ...hw, openCashDrawerOnCashSale: e.target.checked })}
                />
                <span>
                  {locale === 'ar'
                    ? 'فتح درج النقود تلقائياً عند الدفع النقدي (Desktop)'
                    : locale === 'fr'
                    ? 'Ouvrir tiroir-caisse sur paiement espèces (Desktop)'
                    : 'Auto-open cash drawer on cash sale (Desktop)'}
                </span>
              </label>
            </div>

            {/* Live Sample Label Preview */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="font-bold text-slate-800 dark:text-slate-200">
                  {locale === 'ar' ? 'معاينة ملصق وإيصال اختباري' : 'Live Test Label & Printer Preview'}
                </div>
                <p className="text-slate-500">
                  {storeProfile?.nameAr || storeProfile?.name || 'SUPERMARKET OS'} · {hw.receiptPaperSize || '80mm'} /{' '}
                  {hw.labelPrinterSize || '50x30mm'}
                </p>
              </div>
              <div className="bg-white text-slate-900 border border-slate-300 rounded-lg p-3 flex items-center gap-3">
                <div>
                  <div className="font-bold text-[11px]">{storeProfile?.name || 'SUPERMARKET OS'}</div>
                  <BarcodeSvg
                    value="2000000000018"
                    height={hw.labelBarcodeSize === 'lg' ? 46 : hw.labelBarcodeSize === 'sm' ? 24 : 34}
                    width={hw.labelBarcodeSize === 'lg' ? 1.8 : hw.labelBarcodeSize === 'sm' ? 1.1 : 1.4}
                  />
                </div>
                <QrCodeImg
                  value="SUPERMARKET-OS-TEST"
                  size={hw.labelQrSize === 'lg' ? 76 : hw.labelQrSize === 'sm' ? 44 : 60}
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (!session) return;
                  try {
                    await saveHardwareConfig(session, hw);
                    showToast('success', t('save'));
                  } catch (err) {
                    showToast('error', (err as Error).message);
                  }
                }}
                className="rounded-lg btn-theme-primary px-4 py-2 font-semibold text-white"
              >
                {t('save')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const job: PrintJobPayload = {
                    title: 'Test-Receipt-SUPERMARKET-OS',
                    kind: 'receipt',
                    htmlBody: `<div style="text-align:center;"><h3>${toLatinDigits(storeProfile?.name || 'SUPERMARKET OS')}</h3><p>${locale === 'ar' ? 'اختبار طابعة الإيصالات بنجاح' : 'Receipt Printer Connection Test OK'}</p><p class="mono">0123456789 · ${toLatinDigits(new Date().toISOString())}</p></div>`,
                    paperSize: hw.receiptPaperSize || '80mm',
                    marginsMm: hw.receiptMarginsMm ?? 4,
                    copies: 1,
                    printerName: hw.receiptPrinterName || undefined,
                    dir: locale === 'ar' ? 'rtl' : 'ltr',
                    lang: locale,
                    pdfFallbackText: ['SUPERMARKET OS - Test Receipt', `Date: ${new Date().toISOString()}`],
                  };
                  const res = await executePrintJob(job);
                  if (!res.ok) {
                    setPrintRecovery({ open: true, job, error: res.error || 'Print test failed' });
                  } else {
                    showToast('success', locale === 'ar' ? 'تم إرسال اختبار الطباعة' : 'Test print sent');
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{locale === 'ar' ? 'اختبار طابعة الإيصالات' : 'Test Receipt Printer'}</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  const job: PrintJobPayload = {
                    title: 'Test-Label-SUPERMARKET-OS',
                    kind: 'label',
                    htmlBody: `<div class="label-card"><strong>${toLatinDigits(storeProfile?.name || 'SUPERMARKET OS')}</strong><div class="mono" style="margin-top:4px;">2000000000018</div><div>TEST LABEL · 100.00</div></div>`,
                    paperSize: hw.labelPrinterSize || '50x30mm',
                    marginsMm: 2,
                    copies: 1,
                    printerName: hw.labelPrinterName || hw.receiptPrinterName || undefined,
                    dir: locale === 'ar' ? 'rtl' : 'ltr',
                    lang: locale,
                    pdfFallbackText: ['SUPERMARKET OS - Test Label', 'Barcode: 2000000000018'],
                  };
                  const res = await executePrintJob(job);
                  if (!res.ok) {
                    setPrintRecovery({ open: true, job, error: res.error || 'Label print test failed' });
                  } else {
                    showToast('success', locale === 'ar' ? 'تم إرسال اختبار الملصق' : 'Test label sent');
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>{locale === 'ar' ? 'اختبار طابعة الملصقات' : 'Test Label Printer'}</span>
              </button>
            </div>
          </div>

          {/* Print Later Queue Management */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Clock className="w-4 h-4 text-amber-600" />
                <span>
                  {locale === 'ar' ? 'قائمة انتظار الطباعة لاحقاً' : 'Print Later Queue'} ({num(printQueue.length)})
                </span>
              </div>
              {printQueue.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearPrintQueue()}
                  className="text-red-600 font-semibold hover:underline"
                >
                  {locale === 'ar' ? 'تفريغ القائمة' : 'Clear Queue'}
                </button>
              )}
            </div>
            {printQueue.length === 0 ? (
              <p className="text-slate-400 py-3 text-center">
                {locale === 'ar' ? 'لا توجد مستندات مؤجلة في قائمة الطباعة.' : 'No deferred print jobs in queue.'}
              </p>
            ) : (
              <div className="space-y-2">
                {printQueue.map((q) => (
                  <div
                    key={q.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 dark:border-slate-800 p-2.5"
                  >
                    <div>
                      <div className="font-semibold font-mono-tabular">{toLatinDigits(q.title)}</div>
                      <div className="text-[11px] text-slate-500 font-mono-tabular">
                        {q.paperSize} · {fmtDateTime(q.createdAt)}
                        {q.lastError ? ` · ${q.lastError}` : ''}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await executePrintJob(q);
                          if (res.ok) {
                            removePrintJob(q.id);
                            showToast('success', locale === 'ar' ? 'تمت الطباعة وإزالة العنصر' : 'Printed and removed from queue');
                          } else {
                            setPrintRecovery({ open: true, job: q, error: res.error || 'Print failed' });
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded border border-theme-primary px-2.5 py-1 text-theme-primary font-semibold"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{locale === 'ar' ? 'طباعة' : 'Print'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => exportJobToPdf(q)}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2.5 py-1 font-semibold"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        <span>PDF</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => removePrintJob(q.id)}
                        className="p-1.5 text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30 rounded"
                        title={t('delete')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <PhoneScannerConnectModal open={phoneModalOpen} onClose={() => setPhoneModalOpen(false)} />
          <PrintRecoveryModal
            open={printRecovery.open}
            job={printRecovery.job}
            errorMessage={printRecovery.error}
            onClose={() => setPrintRecovery({ open: false, job: null, error: null })}
          />
        </div>
      )}

      {/* TAB 4: BACKUP & DISASTER RECOVERY */}
      {tab === 'backup' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-bold">
                <HardDrive className="w-4 h-4 text-theme-primary" />
                <span>
                  {t('backupResetTab')} (SHA-256)
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleCreateBackup}
                  className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-4 py-2 font-semibold text-white"
                >
                  <Download className="w-4 h-4" />
                  <span>{t('createBackup')}</span>
                </button>
                <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800">
                  <Upload className="w-4 h-4" />
                  <span>{t('restoreBackup')}</span>
                  <input
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) handleBackupFileSelect(f);
                    }}
                  />
                </label>
                {hasPermission(session?.role, PERMISSIONS.BACKUP_MANAGE) && (
                  <button
                    type="button"
                    onClick={() => setConfirmFactoryOpen(true)}
                    className="rounded-lg border border-amber-300 dark:border-amber-800 px-3 py-2 text-amber-700 dark:text-amber-300 font-semibold hover:bg-amber-50 dark:hover:bg-amber-950/30"
                  >
                    {locale === 'ar'
                      ? 'إعادة تعيين قاعدة البيانات الأولية'
                      : locale === 'fr'
                      ? 'Réinitialiser base démo'
                      : 'Reset Demo Database'}
                  </button>
                )}
              </div>
            </div>

            {restorePreview && (
              <div
                className={`rounded-lg border p-4 space-y-3 ${
                  restorePreview.valid
                    ? 'border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/20'
                    : 'border-red-300 bg-red-50/50 dark:bg-red-950/20'
                }`}
              >
                {restorePreview.valid ? (
                  <>
                    <div className="font-bold text-emerald-800 dark:text-emerald-300 font-mono-tabular">
                      {restorePreview.storeName} ({fmtDate(restorePreview.exportedAt)}) · Schema v{num(restorePreview.schemaVersion)}
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 font-mono-tabular text-[11px]">
                      {restorePreview.tableCounts
                        .filter((tc) => tc.count > 0)
                        .map((tc) => (
                          <div key={tc.table} className="bg-white dark:bg-slate-900 rounded p-1.5 border border-slate-200 dark:border-slate-800">
                            {tc.table}: {num(tc.count)}
                          </div>
                        ))}
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={handleConfirmRestore}
                        className="rounded-lg bg-emerald-700 px-4 py-2 font-bold text-white"
                      >
                        {t('confirm')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setRestorePreview(null)}
                        className="rounded-lg border border-slate-300 px-4 py-2"
                      >
                        {t('cancel')}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center gap-2 text-red-700 dark:text-red-400 font-semibold">
                    <ShieldAlert className="w-4 h-4" />
                    <span>{restorePreview.error}</span>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
            <h3 className="text-sm font-bold mb-3">{t('createBackup')}</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('reference')}</th>
                  <th className="py-2 text-start">{t('date')}</th>
                  <th className="py-2 text-end">{t('quantity')}</th>
                  <th className="py-2 text-start">SHA-256</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => (
                  <tr key={b.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(b.fileName)}</td>
                    <td className="py-2 font-mono-tabular">{fmtDateTime(b.createdAt)}</td>
                    <td className="py-2 text-end font-mono-tabular">{num(b.recordCount)}</td>
                    <td className="py-2 font-mono-tabular text-slate-500">{b.checksumSha256.slice(0, 16)}…</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: BRANCHES, DELTA SYNC & SQLITE MIRROR */}
      {tab === 'sync' && (
        <div className="space-y-4 text-xs">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold">
                <GitBranch className="w-4 h-4 text-theme-primary" />
                <span>{t('branchesSync')}</span>
              </div>
              <button
                type="button"
                onClick={() => setEditingBranch({ code: '', name: '', address: '', phone: '', isDefault: false, isActive: true })}
                className="inline-flex items-center gap-1 rounded-lg btn-theme-primary px-3 py-1.5 font-semibold text-white"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{locale === 'ar' ? 'إضافة فرع' : locale === 'fr' ? 'Ajouter succursale' : 'Add Branch'}</span>
              </button>
            </div>
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('code')}</th>
                  <th className="py-2 text-start">{t('fullName')}</th>
                  <th className="py-2 text-start">{t('address')}</th>
                  <th className="py-2 text-start">{t('phone')}</th>
                  <th className="py-2 text-end">{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {branches.map((br) => (
                  <tr key={br.id} className="border-b border-slate-100 dark:border-slate-800/60">
                    <td className="py-2 font-mono-tabular font-semibold">{toLatinDigits(br.code)}</td>
                    <td className="py-2 font-semibold">{br.name}</td>
                    <td className="py-2">{br.address || '—'}</td>
                    <td className="py-2 font-mono-tabular">{toLatinDigits(br.phone || '') || '—'}</td>
                    <td className="py-2 text-end">
                      <button
                        type="button"
                        onClick={() => setEditingBranch(br)}
                        className="text-theme-primary font-semibold hover:underline"
                      >
                        {t('edit')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <div className="text-sm font-bold">
              {locale === 'ar'
                ? 'حزمة المزامنة التفاضلية (SHA-256)'
                : locale === 'fr'
                  ? 'Paquet de synchronisation différentielle (SHA-256)'
                  : 'Delta Sync Package (SHA-256)'}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <label className="block font-semibold mb-1">{t('startDate')}</label>
                <input
                  type="date"
                  value={syncSinceDate}
                  onChange={(e) => setSyncSinceDate(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 font-mono-tabular"
                />
              </div>
              <button
                type="button"
                onClick={handleExportSyncDelta}
                className="inline-flex items-center gap-1.5 rounded-lg btn-theme-primary px-4 py-2 font-semibold text-white mt-4"
              >
                <Download className="w-4 h-4" />
                <span>{locale === 'ar' ? 'تصدير JSON' : locale === 'fr' ? 'Exporter JSON' : 'Export JSON'}</span>
              </button>
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 font-semibold cursor-pointer mt-4">
                <Upload className="w-4 h-4" />
                <span>{locale === 'ar' ? 'استيراد JSON' : locale === 'fr' ? 'Importer JSON' : 'Import JSON'}</span>
                <input
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) handleImportSyncDelta(f);
                  }}
                />
              </label>
            </div>
            {syncResult && (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/20 p-3 font-mono-tabular text-emerald-800 dark:text-emerald-300">
                {locale === 'ar'
                  ? `تم التطبيق: ${num(syncResult.applied)} · تم التخطي: ${num(syncResult.skipped)} · تعارضات محلولة: ${num(syncResult.conflictsResolved)}`
                  : locale === 'fr'
                    ? `Appliqués : ${num(syncResult.applied)} · Ignorés : ${num(syncResult.skipped)} · Conflits résolus : ${num(syncResult.conflictsResolved)}`
                    : `Applied: ${num(syncResult.applied)} · Skipped: ${num(syncResult.skipped)} · Conflicts Resolved: ${num(syncResult.conflictsResolved)}`}
              </div>
            )}
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold">
                <Database className="w-4 h-4 text-theme-primary" />
                <span>
                  {locale === 'ar'
                    ? 'النسخة المطابقة لسطح المكتب SQLite (Electron)'
                    : locale === 'fr'
                      ? 'Miroir SQLite Bureau (Electron)'
                      : 'SQLite Desktop Mirror (Electron)'}
                </span>
              </div>
              <button
                type="button"
                disabled={!bridge?.sqliteExecute}
                onClick={async () => {
                  if (!session) return;
                  try {
                    const res = await syncToElectronSqlite(session);
                    showToast('success', `SQLite: ${num(res.syncedRows)} / ${num(res.syncedTables)}`);
                  } catch (err) {
                    showToast('error', (err as Error).message);
                  }
                }}
                className="rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-4 py-2 font-semibold disabled:opacity-40"
              >
                {locale === 'ar' ? 'مزامنة SQLite' : locale === 'fr' ? 'Synchroniser SQLite' : 'Sync to SQLite'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BRANCH EDIT MODAL */}
      {editingBranch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await saveBranch(session, {
                  ...editingBranch,
                  code: editingBranch.code || 'BR-02',
                  name: editingBranch.name || 'Branch',
                });
                setEditingBranch(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('branchesSync')}</h3>
            <input
              type="text"
              required
              placeholder={t('code')}
              value={editingBranch.code || ''}
              onChange={(e) => setEditingBranch({ ...editingBranch, code: toLatinDigits(e.target.value) })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('fullName')}
              value={editingBranch.name || ''}
              onChange={(e) => setEditingBranch({ ...editingBranch, name: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              placeholder={t('address')}
              value={editingBranch.address || ''}
              onChange={(e) => setEditingBranch({ ...editingBranch, address: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              placeholder={t('phone')}
              value={editingBranch.phone || ''}
              onChange={(e) => setEditingBranch({ ...editingBranch, phone: toLatinDigits(e.target.value) })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingBranch(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={confirmFactoryOpen}
        title={t('confirmDeleteTitle')}
        message={t('confirmFactoryReset')}
        variant="warning"
        onCancel={() => setConfirmFactoryOpen(false)}
        onConfirm={async () => {
          try {
            await seedDatabaseIfEmpty(true);
            await refreshStoreProfile();
            setConfirmFactoryOpen(false);
            showToast('info', t('save'));
          } catch (err) {
            showToast('error', (err as Error).message);
          }
        }}
      />
    </div>
  );
};
