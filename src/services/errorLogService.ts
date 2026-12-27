export interface AppErrorLogEntry {
  id: string;
  timestamp: string;
  source: string;
  message: string;
  detail?: string;
  userId?: string;
}

const STORAGE_KEY = 'supermarket_os_error_logs';
const MAX_LOGS = 100;
let handlersInstalled = false;

export function getAppErrorLogs(): AppErrorLogEntry[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function logAppError(source: string, error: unknown, userId?: string): AppErrorLogEntry {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
      ? error
      : 'Unexpected application error';
  const detail = error instanceof Error ? error.stack?.slice(0, 600) : undefined;
  const entry: AppErrorLogEntry = {
    id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    source,
    message,
    detail,
    userId,
  };

  if (typeof localStorage !== 'undefined') {
    try {
      const current = getAppErrorLogs();
      const next = [entry, ...current].slice(0, MAX_LOGS);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return entry;
}

export function clearAppErrorLogs(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(STORAGE_KEY);
}

export function installGlobalErrorHandlers(): void {
  if (handlersInstalled || typeof window === 'undefined') return;
  handlersInstalled = true;

  window.addEventListener('error', (event) => {
    logAppError('window.error', event.error || event.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    logAppError('window.unhandledrejection', event.reason);
  });
}
