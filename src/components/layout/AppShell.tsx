import React, { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Bell,
  Boxes,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  LayoutDashboard,
  Lock,
  Monitor,
  Moon,
  Package,
  Printer,
  RotateCcw,
  Search,
  Settings,
  ShoppingCart,
  Smartphone,
  Sun,
  Trash2,
  Truck,
  Users,
  Wallet,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db/dexieDb';
import type { LocaleCode, NotificationItem } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import {
  clearPrintQueue,
  executePrintJob,
  getPrintQueue,
  removePrintJob,
  subscribePrintQueue,
  type QueuedPrintJob,
} from '../../services/printService';
import { useRemoteScannerState } from '../../services/remoteScannerService';
import { type ModuleKey, useAppStore } from '../../store/useAppStore';
import { PhoneScannerConnectModal } from '../barcode/PhoneScannerConnectModal';
import { PWAInstallButton } from '../pwa/PWAInstallButton';
import { useOnlineStatus } from '../pwa/usePWAInstall';

interface Props {
  children: React.ReactNode;
}

export const AppShell: React.FC<Props> = ({ children }) => {
  const { t, locale, isRtl, num, fmtDate } = useTranslation();
  const isOnline = useOnlineStatus();

  const {
    activeModule,
    setActiveModule,
    sidebarCollapsed,
    toggleSidebar,
    theme,
    setTheme,
    setLocale,
    storeProfile,
    session,
    lockSession,
    toast,
    clearToast,
    showToast,
  } = useAppStore();

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [notifOpen, setNotifOpen] = useState(false);
  const [phoneModalOpen, setPhoneModalOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [printQueue, setPrintQueue] = useState<QueuedPrintJob[]>(() => getPrintQueue());
  const remoteScanner = useRemoteScannerState();

  useEffect(() => {
    setPrintQueue(getPrintQueue());
    return subscribePrintQueue(() => setPrintQueue(getPrintQueue()));
  }, []);

  // Real derived notifications from IndexedDB
  const products = useLiveQuery(() => db.products.filter((p) => p.status === 'active').toArray(), []) || [];
  const batches = useLiveQuery(() => db.batches.filter((b) => b.qtyRemaining > 0).toArray(), []) || [];
  const tasks = useLiveQuery(() => db.tasks.filter((tk) => tk.status !== 'done').toArray(), []) || [];
  const customers = useLiveQuery(() => db.customers.filter((c) => c.isActive !== false).toArray(), []) || [];
  const sales = useLiveQuery(() => db.sales.orderBy('createdAt').reverse().limit(50).toArray(), []) || [];

  const notifications = useMemo<NotificationItem[]>(() => {
    const list: NotificationItem[] = [];
    const today = new Date().toISOString().slice(0, 10);
    const in30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

    const outOfStock = products.filter((p) => p.currentStock <= 0);
    if (outOfStock.length > 0) {
      list.push({
        id: 'n_oos',
        severity: 'critical',
        category: 'stock',
        title: `${t('outOfStock')}: ${num(outOfStock.length)}`,
        message: outOfStock.slice(0, 3).map((p) => getLocalizedName(p, locale)).join(' · '),
        linkModule: 'inventory',
        createdAt: today,
      });
    }

    const lowStock = products.filter((p) => p.currentStock > 0 && p.currentStock <= p.minStock);
    if (lowStock.length > 0) {
      list.push({
        id: 'n_low',
        severity: 'warning',
        category: 'stock',
        title: `${t('lowStock')}: ${num(lowStock.length)}`,
        message: lowStock.slice(0, 3).map((p) => getLocalizedName(p, locale)).join(' · '),
        linkModule: 'inventory',
        createdAt: today,
      });
    }

    const expired = batches.filter((b) => b.expirationDate && b.expirationDate < today);
    if (expired.length > 0) {
      list.push({
        id: 'n_exp',
        severity: 'critical',
        category: 'expiry',
        title: `${t('expiredStock')}: ${num(expired.length)}`,
        message: expired.map((b) => b.batchNumber).slice(0, 3).join(' · '),
        linkModule: 'inventory',
        createdAt: today,
      });
    }

    const expiringSoon = batches.filter((b) => b.expirationDate && b.expirationDate >= today && b.expirationDate <= in30);
    if (expiringSoon.length > 0) {
      list.push({
        id: 'n_expsoon',
        severity: 'warning',
        category: 'expiry',
        title: `${t('expiringSoon')}: ${num(expiringSoon.length)}`,
        message: expiringSoon.map((b) => `${b.batchNumber} (${fmtDate(b.expirationDate)})`).slice(0, 2).join(' · '),
        linkModule: 'inventory',
        createdAt: today,
      });
    }

    if (tasks.length > 0) {
      list.push({
        id: 'n_tasks',
        severity: 'info',
        category: 'task',
        title: `${num(tasks.length)} ${t('navOperations')}`,
        message: tasks[0].title,
        linkModule: 'operations',
        createdAt: today,
      });
    }

    return list;
  }, [products, batches, tasks, t, locale, num, fmtDate]);

  // Global keyboard shortcut Ctrl+K for global search & Ctrl+L for lock
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        lockSession();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [lockSession]);

  const navItems: Array<{ key: ModuleKey; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { key: 'dashboard', label: t('navDashboard'), icon: LayoutDashboard },
    { key: 'pos', label: t('navPos'), icon: ShoppingCart },
    { key: 'products', label: t('navProducts'), icon: Package },
    { key: 'inventory', label: t('navInventory'), icon: Boxes },
    { key: 'purchasing', label: t('navPurchasing'), icon: Truck },
    { key: 'customers', label: t('navCustomers'), icon: Users },
    { key: 'returns_promos', label: t('navReturnsPromos'), icon: RotateCcw },
    { key: 'finance', label: t('navFinance'), icon: Wallet },
    { key: 'analytics', label: t('navAnalytics'), icon: BarChart3 },
    { key: 'operations', label: t('navOperations'), icon: ClipboardCheck },
    { key: 'settings', label: t('navSettings'), icon: Settings },
  ];

  const activeNav = navItems.find((n) => n.key === activeModule);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return { products: [], customers: [], sales: [] };
    return {
      products: products
        .filter(
          (p) =>
            p.name.toLowerCase().includes(q) ||
            p.nameAr.toLowerCase().includes(q) ||
            p.sku.toLowerCase().includes(q) ||
            p.primaryBarcode.includes(q)
        )
        .slice(0, 6),
      customers: customers
        .filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(q))
        .slice(0, 4),
      sales: sales
        .filter((s) => s.invoiceNumber.toLowerCase().includes(q) || s.customerNameSnapshot.toLowerCase().includes(q))
        .slice(0, 4),
    };
  }, [searchQuery, products, customers, sales]);

  const storeTitle =
    locale === 'ar'
      ? storeProfile?.nameAr || storeProfile?.name || 'سوبرماركت OS'
      : locale === 'fr'
      ? storeProfile?.nameFr || storeProfile?.name || 'SUPERMARKET OS'
      : storeProfile?.name || 'SUPERMARKET OS';

  const nextTheme = theme === 'light' ? 'dark' : theme === 'dark' ? 'system' : 'light';

  return (
    <div className="min-h-screen flex bg-theme-app dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Collapsible Sidebar */}
      <aside
        className={`no-print sticky top-0 h-screen flex flex-col border-e border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 transition-all duration-200 shrink-0 ${
          sidebarCollapsed ? 'w-16' : 'w-64'
        }`}
      >
        <div className="h-14 flex items-center justify-between px-3 border-b border-slate-200 dark:border-slate-800">
          {!sidebarCollapsed && (
            <div className="flex items-center gap-2 min-w-0">
              {storeProfile?.logoDataUrl ? (
                <img src={storeProfile.logoDataUrl} alt={storeTitle} className="w-7 h-7 rounded object-contain shrink-0" />
              ) : (
                <img src="/icon.svg" alt="Logo" className="w-7 h-7 rounded shrink-0" />
              )}
              <span className="font-bold text-sm truncate text-slate-900 dark:text-white">{storeTitle}</span>
            </div>
          )}
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label="Toggle sidebar"
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
          >
            {sidebarCollapsed ? (
              isRtl ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />
            ) : isRtl ? (
              <ChevronRight className="w-4 h-4" />
            ) : (
              <ChevronLeft className="w-4 h-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-2 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeModule === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setActiveModule(item.key)}
                title={sidebarCollapsed ? item.label : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'btn-theme-primary text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        {!sidebarCollapsed && (
          <div className="p-3 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1">
            <div className="font-semibold text-slate-700 dark:text-slate-200 truncate">
              {session?.user.fullName}
            </div>
            <div className="truncate">
              {locale === 'ar' ? session?.role.nameAr : locale === 'fr' ? session?.role.nameFr : session?.role.name}
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb / Search / Controls */}
        <header className="no-print sticky top-0 z-30 h-14 flex items-center justify-between gap-4 px-5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs text-slate-400 whitespace-nowrap hidden sm:inline">{storeTitle}</span>
            <span className="text-xs text-slate-300 dark:text-slate-700 hidden sm:inline">/</span>
            <h1 className="text-sm font-bold text-slate-900 dark:text-white truncate">{activeNav?.label}</h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="hidden md:inline-flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-500 hover:border-slate-300 dark:hover:border-slate-600 whitespace-nowrap"
            >
              <Search className="w-3.5 h-3.5" />
              <span>{t('search')}</span>
              <kbd className="font-mono-tabular text-[10px] text-slate-400">Ctrl+K</kbd>
            </button>

            <div
              title={isOnline ? t('online') : t('offline')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border whitespace-nowrap ${
                isOnline
                  ? 'border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-400 bg-emerald-50/70 dark:bg-emerald-950/30'
                  : 'border-amber-300 dark:border-amber-800 text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40'
              }`}
            >
              {isOnline ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
              <span className="hidden lg:inline">{isOnline ? t('online') : t('offline')}</span>
            </div>

            <button
              type="button"
              onClick={() => setPhoneModalOpen(true)}
              title={locale === 'ar' ? 'ربط الهاتف كقارئ باركود/QR' : 'Phone Wireless Scanner'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border whitespace-nowrap ${
                remoteScanner.connectedPhones > 0
                  ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
                  : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Smartphone className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">
                {remoteScanner.connectedPhones > 0
                  ? `${locale === 'ar' ? 'هاتف متصل' : 'Phone'} (${num(remoteScanner.connectedPhones)})`
                  : locale === 'ar'
                  ? 'ماسح الهاتف'
                  : 'Phone Scanner'}
              </span>
            </button>

            {printQueue.length > 0 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setQueueOpen((v) => !v)}
                  title={locale === 'ar' ? 'قائمة الطباعة المؤجلة' : 'Print Later Queue'}
                  className="relative inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span className="font-mono-tabular">{num(printQueue.length)}</span>
                </button>
                {queueOpen && (
                  <div className="absolute end-0 mt-2 w-80 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg p-3 z-50 space-y-2 text-xs">
                    <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                      <span className="font-bold">
                        {locale === 'ar' ? 'قائمة انتظار الطباعة' : 'Print Later Queue'} ({num(printQueue.length)})
                      </span>
                      <button
                        type="button"
                        onClick={() => clearPrintQueue()}
                        className="text-red-600 hover:underline text-[11px]"
                      >
                        {locale === 'ar' ? 'تفريغ الكل' : 'Clear All'}
                      </button>
                    </div>
                    <div className="max-h-60 overflow-y-auto space-y-1.5">
                      {printQueue.map((job) => (
                        <div key={job.id} className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold truncate">{job.title}</div>
                            {job.lastError && <div className="text-[10px] text-red-500 truncate">{job.lastError}</div>}
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={async () => {
                                const res = await executePrintJob(job);
                                if (res.ok) {
                                  removePrintJob(job.id);
                                  showToast('success', `${job.title}: OK`);
                                } else {
                                  showToast('error', res.error || 'Print failed');
                                }
                              }}
                              className="rounded bg-teal-700 text-white px-2 py-1 text-[10px] font-semibold"
                            >
                              {locale === 'ar' ? 'طباعة' : 'Print'}
                            </button>
                            <button
                              type="button"
                              onClick={() => removePrintJob(job.id)}
                              className="p-1 text-slate-400 hover:text-red-500"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <PWAInstallButton />

            {/* Language Selector */}
            <select
              aria-label="Language"
              value={locale}
              onChange={(e) => setLocale(e.target.value as LocaleCode)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1.5 text-xs font-semibold"
            >
              <option value="ar">العربية</option>
              <option value="fr">FR</option>
              <option value="en">EN</option>
            </select>

            <button
              type="button"
              onClick={() => setTheme(nextTheme)}
              title={
                theme === 'dark'
                  ? t('darkMode')
                  : theme === 'system'
                  ? t('systemMode')
                  : t('lightMode')
              }
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {theme === 'dark' ? (
                <Moon className="w-4 h-4 text-amber-400" />
              ) : theme === 'system' ? (
                <Monitor className="w-4 h-4 text-theme-primary" />
              ) : (
                <Sun className="w-4 h-4 text-amber-500" />
              )}
            </button>

            {/* Notification Center */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                title={t('notifications')}
              >
                <Bell className="w-4 h-4" />
                {notifications.length > 0 && (
                  <span className="absolute -top-1 -end-1 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] font-bold flex items-center justify-center font-mono-tabular">
                    {num(notifications.length)}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="absolute end-0 mt-2 w-80 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-lg p-3 z-50 space-y-2">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-2">
                    <span className="text-xs font-bold">{t('notifications')}</span>
                    <button type="button" onClick={() => setNotifOpen(false)} className="text-slate-400 hover:text-slate-600">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-500 py-3 text-center">{t('noNotifications')}</p>
                  ) : (
                    notifications.map((n) => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => {
                          setActiveModule(n.linkModule as ModuleKey);
                          setNotifOpen(false);
                        }}
                        className="w-full text-start p-2 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-100 dark:border-slate-800 space-y-0.5"
                      >
                        <div className={`text-xs font-semibold ${n.severity === 'critical' ? 'text-red-600 dark:text-red-400' : n.severity === 'warning' ? 'text-amber-600 dark:text-amber-400' : 'text-theme-primary'}`}>
                          {n.title}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">{n.message}</div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={lockSession}
              title={t('lockScreen')}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Lock className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Global Toast Feedback */}
        {toast && (
          <div className="no-print fixed bottom-4 end-4 z-50 max-w-sm rounded-lg border px-4 py-3 text-xs font-semibold shadow-lg flex items-center gap-3 bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700">
            <span
              className={
                toast.type === 'error'
                  ? 'text-red-600 dark:text-red-400'
                  : toast.type === 'success'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-theme-primary'
              }
            >
              {toast.message}
            </span>
            <button type="button" onClick={clearToast} className="text-slate-400 hover:text-slate-600">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Global Search Dialog */}
        {searchOpen && (
          <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 bg-black/50 p-4">
            <div className="w-full max-w-xl rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xl overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                <Search className="w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  autoFocus
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('globalSearchPlaceholder')}
                  className="flex-1 bg-transparent text-sm outline-none"
                />
                <button type="button" onClick={() => setSearchOpen(false)} className="text-slate-400 hover:text-slate-600">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="max-h-96 overflow-y-auto p-3 space-y-3 text-xs">
                {searchResults.products.length > 0 && (
                  <div>
                    <div className="font-bold text-slate-400 mb-1 px-2">{t('navProducts')}</div>
                    {searchResults.products.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setActiveModule('products');
                          setSearchOpen(false);
                        }}
                        className="w-full flex items-center justify-between px-2 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <span className="font-medium">{getLocalizedName(p, locale)}</span>
                        <span className="font-mono-tabular text-slate-500">{p.primaryBarcode} · {num(p.currentStock)}</span>
                      </button>
                    ))}
                  </div>
                )}
                {searchResults.sales.length > 0 && (
                  <div>
                    <div className="font-bold text-slate-400 mb-1 px-2">{t('navPos')}</div>
                    {searchResults.sales.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setActiveModule('returns_promos');
                          setSearchOpen(false);
                        }}
                        className="w-full flex items-center justify-between px-2 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <span className="font-mono-tabular font-medium">{s.invoiceNumber}</span>
                        <span className="text-slate-500">{s.customerNameSnapshot}</span>
                      </button>
                    ))}
                  </div>
                )}
                {searchResults.customers.length > 0 && (
                  <div>
                    <div className="font-bold text-slate-400 mb-1 px-2">{t('navCustomers')}</div>
                    {searchResults.customers.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setActiveModule('customers');
                          setSearchOpen(false);
                        }}
                        className="w-full flex items-center justify-between px-2 py-2 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <span className="font-medium">{c.name}</span>
                        <span className="font-mono-tabular text-slate-500">{c.phone}</span>
                      </button>
                    ))}
                  </div>
                )}
                {!searchQuery.trim() && (
                  <p className="text-center text-slate-400 py-6">{t('globalSearchPlaceholder')}</p>
                )}
              </div>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 md:p-6 overflow-x-hidden">{children}</main>
      </div>

      <PhoneScannerConnectModal open={phoneModalOpen} onClose={() => setPhoneModalOpen(false)} />
    </div>
  );
};
