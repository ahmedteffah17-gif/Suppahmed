import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronBridge', {
  isDesktop: true,
  appVersion: '1.0.0',
  platform: process.platform,

  saveBackupToFolder: (fileName: string, content: string) =>
    ipcRenderer.invoke('backup:save', { fileName, content }),

  listLocalBackups: () => ipcRenderer.invoke('backup:list'),

  listPrinters: () => ipcRenderer.invoke('hardware:listPrinters'),

  printHtmlSilent: (
    html: string,
    printerName?: string,
    options?: { copies?: number; pageSizeCss?: string; marginsMm?: number; dir?: 'rtl' | 'ltr'; lang?: string; title?: string }
  ) => ipcRenderer.invoke('hardware:printHtml', { html, printerName, ...(options || {}) }),

  openCashDrawer: () => ipcRenderer.invoke('hardware:openDrawer'),

  sqliteQuery: (sql: string, params?: unknown[]) =>
    ipcRenderer.invoke('sqlite:query', { sql, params }),

  sqliteExecute: (sql: string, params?: unknown[]) =>
    ipcRenderer.invoke('sqlite:execute', { sql, params }),
});
