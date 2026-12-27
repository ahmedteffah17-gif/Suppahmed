export type RuntimeTarget = 'pwa_indexeddb' | 'electron_sqlite';

export interface PrinterDeviceInfo {
  name: string;
  displayName: string;
  description?: string;
  isDefault?: boolean;
  status?: number;
}

export interface ElectronPrintOptions {
  copies?: number;
  pageSizeCss?: string;
  marginsMm?: number;
  dir?: 'rtl' | 'ltr';
  lang?: string;
  title?: string;
}

export interface ElectronBridge {
  isDesktop: boolean;
  appVersion: string;
  platform: string;
  saveBackupToFolder: (fileName: string, content: string) => Promise<{ ok: boolean; path?: string; error?: string }>;
  listLocalBackups: () => Promise<Array<{ name: string; sizeBytes: number; modifiedAt: string }>>;
  listPrinters?: () => Promise<PrinterDeviceInfo[]>;
  printHtmlSilent: (html: string, printerName?: string, options?: ElectronPrintOptions) => Promise<{ ok: boolean; error?: string }>;
  openCashDrawer: () => Promise<{ ok: boolean; error?: string }>;
  sqliteQuery?: (sql: string, params?: unknown[]) => Promise<unknown[]>;
  sqliteExecute?: (sql: string, params?: unknown[]) => Promise<{ changes: number }>;
}

declare global {
  interface Window {
    electronBridge?: ElectronBridge;
  }
}

export function getRuntimeTarget(): RuntimeTarget {
  if (typeof window !== 'undefined' && window.electronBridge?.isDesktop) {
    return 'electron_sqlite';
  }
  return 'pwa_indexeddb';
}

export function getElectronBridge(): ElectronBridge | null {
  if (typeof window !== 'undefined' && window.electronBridge?.isDesktop) {
    return window.electronBridge;
  }
  return null;
}
