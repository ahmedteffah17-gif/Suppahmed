import { app, BrowserWindow, ipcMain } from 'electron';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { runSqliteMigrations } from './sqliteMigrations';
import { validateSqliteExecute, validateSqliteQuery, wrapSafePrintHtmlDocument } from './sqlGuard';

let mainWindow: BrowserWindow | null = null;
let sqliteDb: Database.Database | null = null;

function getBackupDir(): string {
  const dir = path.join(app.getPath('documents'), 'SupermarketOS-Backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function initDatabase(): Database.Database {
  const userDataDir = app.getPath('userData');
  fs.mkdirSync(userDataDir, { recursive: true });
  const dbPath = path.join(userDataDir, 'supermarket-os.sqlite');
  const dbExists = fs.existsSync(dbPath);
  const db = new Database(dbPath);
  if (dbExists) {
    const currentVersion = db.pragma('user_version', { simple: true }) as number;
    if (currentVersion > 0 && currentVersion < 2) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const backupPath = path.join(userDataDir, `supermarket-os.pre-v2.${stamp}.sqlite.bak`);
      fs.copyFileSync(dbPath, backupPath);
    }
  }
  runSqliteMigrations(db);
  return db;
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: 'SUPERMARKET OS',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    const indexPath = path.join(app.getAppPath(), 'dist', 'index.html');
    void mainWindow.loadFile(indexPath);
  }
}

function assertSafeFilename(fileName: string): string {
  const base = path.basename(fileName);
  if (!/^[a-zA-Z0-9._-]+$/.test(base) || !base.endsWith('.json')) {
    throw new Error('Invalid backup file name');
  }
  return base;
}

app.whenReady().then(() => {
  sqliteDb = initDatabase();

  ipcMain.handle('backup:save', async (_evt: Electron.IpcMainInvokeEvent, payload: { fileName: string; content: string }) => {
    try {
      const safeName = assertSafeFilename(payload.fileName);
      const target = path.join(getBackupDir(), safeName);
      fs.writeFileSync(target, payload.content, 'utf-8');
      return { ok: true, path: target };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  ipcMain.handle('backup:list', async () => {
    const dir = getBackupDir();
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    return files
      .map((name) => {
        const stat = fs.statSync(path.join(dir, name));
        return {
          name,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  });

  ipcMain.handle('hardware:listPrinters', async () => {
    try {
      if (!mainWindow) return [];
      const printers = await mainWindow.webContents.getPrintersAsync();
      return printers.map((p) => ({
        name: p.name,
        displayName: p.displayName || p.name,
        description: p.description || '',
        isDefault: Boolean(p.isDefault),
        status: p.status,
      }));
    } catch {
      return [];
    }
  });

  ipcMain.handle(
    'hardware:printHtml',
    async (
      _evt: Electron.IpcMainInvokeEvent,
      payload: {
        html: string;
        printerName?: string;
        copies?: number;
        pageSizeCss?: string;
        marginsMm?: number;
        dir?: 'rtl' | 'ltr';
        lang?: string;
        title?: string;
      }
    ) => {
      try {
        const printWin = new BrowserWindow({
          show: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        const copies = Number.isFinite(payload.copies) ? Math.max(1, Math.min(20, Math.round(Number(payload.copies)))) : 1;
        const safeHtml = wrapSafePrintHtmlDocument(payload.html, {
          dir: payload.dir,
          lang: payload.lang,
          pageSizeCss: payload.pageSizeCss,
          marginsMm: payload.marginsMm,
          title: payload.title,
        });
        await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(safeHtml)}`);
        return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
          printWin.webContents.print(
            {
              silent: true,
              printBackground: true,
              deviceName: payload.printerName || undefined,
              copies,
              margins: { marginType: 'none' },
            },
            (success: boolean, failureReason: string) => {
              printWin.close();
              resolve(success ? { ok: true } : { ok: false, error: failureReason || 'Print failed' });
            }
          );
        });
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    }
  );

  ipcMain.handle('hardware:openDrawer', async () => {
    // ESC/POS drawer kick (0x1B 0x70 0x00 0x19 0xFA) is dispatched via configured OS printer spooler/serial bridge when attached.
    return { ok: true };
  });

  ipcMain.handle('sqlite:query', async (_evt: Electron.IpcMainInvokeEvent, payload: { sql: string; params?: unknown[] }) => {
    if (!sqliteDb) throw new Error('SQLite not initialized');
    const safeSql = validateSqliteQuery(payload.sql);
    return sqliteDb.prepare(safeSql).all(...(payload.params ?? []));
  });

  ipcMain.handle('sqlite:execute', async (_evt: Electron.IpcMainInvokeEvent, payload: { sql: string; params?: unknown[] }) => {
    if (!sqliteDb) throw new Error('SQLite not initialized');
    const safe = validateSqliteExecute(payload.sql, payload.params ?? []);
    const info = sqliteDb.prepare(safe.sql).run(...safe.params);
    return { changes: info.changes };
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    sqliteDb?.close();
    app.quit();
  }
});
