import React, { useEffect } from 'react';
import { LockScreenModal } from './components/auth/LockScreenModal';
import { MobileScannerClient } from './components/barcode/MobileScannerClient';
import { ModuleErrorBoundary } from './components/common/ModuleErrorBoundary';
import { AppShell } from './components/layout/AppShell';
import { AnalyticsModule } from './modules/analytics/AnalyticsModule';
import { CustomersModule } from './modules/customers/CustomersModule';
import { ExecutiveDashboard } from './modules/dashboard/ExecutiveDashboard';
import { FinanceModule } from './modules/finance/FinanceModule';
import { InventoryModule } from './modules/inventory/InventoryModule';
import { OperationsModule } from './modules/operations/OperationsModule';
import { PosTerminal } from './modules/pos/PosTerminal';
import { ProductsModule } from './modules/products/ProductsModule';
import { PurchasingModule } from './modules/purchasing/PurchasingModule';
import { ReturnsPromosModule } from './modules/returns/ReturnsPromosModule';
import { SettingsModule } from './modules/settings/SettingsModule';
import { installGlobalErrorHandlers } from './services/errorLogService';
import { useAppStore } from './store/useAppStore';

export default function App() {
  const isMobileScannerMode =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('mode') === 'mobile-scanner';

  const {
    initialized,
    bootstrap,
    activeModule,
    setActiveModule,
    locale,
    storeProfile,
    session,
    isLocked,
    lockSession,
    touchActivity,
    lastActivityAt,
  } = useAppStore();

  useEffect(() => {
    if (isMobileScannerMode) return;
    installGlobalErrorHandlers();
    bootstrap();
  }, [bootstrap, isMobileScannerMode]);

  // Idle auto-lock monitor
  useEffect(() => {
    if (isMobileScannerMode || !initialized || isLocked || !session) return;
    const timeoutMs = (storeProfile?.autoLockMinutes || 15) * 60 * 1000;
    const onActivity = () => touchActivity();
    window.addEventListener('pointerdown', onActivity);
    window.addEventListener('keydown', onActivity);

    const timer = window.setInterval(() => {
      if (Date.now() - useAppStore.getState().lastActivityAt > timeoutMs) {
        lockSession();
      }
    }, 15000);

    return () => {
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('keydown', onActivity);
      window.clearInterval(timer);
    };
  }, [isMobileScannerMode, initialized, isLocked, session, storeProfile?.autoLockMinutes, lockSession, touchActivity, lastActivityAt]);

  if (isMobileScannerMode) {
    return <MobileScannerClient />;
  }

  if (!initialized) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 text-sm font-semibold">
        SUPERMARKET OS — جاري تهيئة النظام المحلي...
      </div>
    );
  }

  if (isLocked || !session) {
    return <LockScreenModal />;
  }

  return (
    <AppShell>
      <ModuleErrorBoundary
        key={activeModule}
        moduleKey={activeModule}
        locale={locale}
        onReturnDashboard={() => setActiveModule('dashboard')}
      >
        {activeModule === 'dashboard' && <ExecutiveDashboard />}
        {activeModule === 'pos' && <PosTerminal />}
        {activeModule === 'products' && <ProductsModule />}
        {activeModule === 'inventory' && <InventoryModule />}
        {activeModule === 'purchasing' && <PurchasingModule />}
        {activeModule === 'customers' && <CustomersModule />}
        {activeModule === 'returns_promos' && <ReturnsPromosModule />}
        {activeModule === 'finance' && <FinanceModule />}
        {activeModule === 'analytics' && <AnalyticsModule />}
        {activeModule === 'operations' && <OperationsModule />}
        {activeModule === 'settings' && <SettingsModule />}
      </ModuleErrorBoundary>
    </AppShell>
  );
}
