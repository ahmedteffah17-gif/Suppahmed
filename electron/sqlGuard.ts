const ALLOWED_SQLITE_TABLES = new Set(['meta_info', 'kv_entities']);

const ALLOWED_KV_UPSERT_NORMALIZED =
  'INSERT INTO KV_ENTITIES (TABLENAME, ID, SYNCVERSION, PAYLOADJSON, UPDATEDAT) VALUES (?, ?, ?, ?, ?) ON CONFLICT(TABLENAME, ID) DO UPDATE SET SYNCVERSION = EXCLUDED.SYNCVERSION, PAYLOADJSON = EXCLUDED.PAYLOADJSON, UPDATEDAT = EXCLUDED.UPDATEDAT';

const ALLOWED_APP_TABLE_NAME_RE = /^[a-zA-Z0-9_]{1,64}$/;

export function validateSqliteQuery(sql: string): string {
  if (typeof sql !== 'string') {
    throw new Error('SQL query must be a string');
  }
  const clean = sql.trim();
  if (!clean || clean.includes(';') || clean.includes('--') || clean.includes('/*') || clean.includes('*/')) {
    throw new Error('Multi-statement or commented SQL queries are forbidden');
  }

  const normalized = clean.replace(/\s+/g, ' ').toUpperCase();
  if (normalized === 'PRAGMA USER_VERSION') {
    return clean;
  }

  const pragmaTableInfoMatch = /^PRAGMA TABLE_INFO\(([A-Z0-9_]+)\)$/.exec(normalized);
  if (pragmaTableInfoMatch) {
    const tbl = pragmaTableInfoMatch[1].toLowerCase();
    if (!ALLOWED_SQLITE_TABLES.has(tbl)) {
      throw new Error(`PRAGMA table_info blocked for table: ${tbl}`);
    }
    return clean;
  }

  const selectMatch = /^SELECT\s+.+\s+FROM\s+([A-Z0-9_]+)(?:\s+WHERE\s+.+)?(?:\s+ORDER BY\s+.+)?(?:\s+LIMIT\s+\d+|\s+LIMIT\s+\?)?$/.exec(
    normalized
  );
  if (selectMatch) {
    const tbl = selectMatch[1].toLowerCase();
    if (!ALLOWED_SQLITE_TABLES.has(tbl)) {
      throw new Error(`SELECT query blocked for table: ${tbl}`);
    }
    if (/\b(ATTACH|DETACH|PRAGMA|UNION|INSERT|UPDATE|DELETE|DROP|ALTER|CREATE)\b/.test(normalized.slice(6))) {
      throw new Error('Disallowed keyword in SELECT query');
    }
    return clean;
  }

  throw new Error('Only allowlisted single-statement SELECT or safe PRAGMA queries are allowed');
}

export function validateSqliteExecute(sql: string, params: unknown[] = []): { sql: string; params: unknown[] } {
  if (typeof sql !== 'string') {
    throw new Error('SQL statement must be a string');
  }
  const clean = sql.trim();
  if (clean.includes(';') || clean.includes('--') || clean.includes('/*') || clean.includes('*/')) {
    throw new Error('Multi-statement or commented SQL statements are forbidden');
  }
  const normalized = clean.replace(/\s+/g, ' ').toUpperCase();
  if (normalized !== ALLOWED_KV_UPSERT_NORMALIZED) {
    throw new Error('Only parameterized kv_entities upsert statements are permitted via sqlite:execute');
  }
  if (!Array.isArray(params) || params.length !== 5) {
    throw new Error('Invalid parameter count for kv_entities upsert');
  }
  const tableName = String(params[0] ?? '');
  if (!ALLOWED_APP_TABLE_NAME_RE.test(tableName)) {
    throw new Error('Invalid target tableName parameter');
  }
  return { sql: clean, params };
}

export interface PrintDocumentOptions {
  dir?: 'rtl' | 'ltr';
  lang?: string;
  pageSizeCss?: string;
  marginsMm?: number;
  title?: string;
}

export function wrapSafePrintHtmlDocument(rawHtml: string, options?: PrintDocumentOptions): string {
  const sanitized = String(rawHtml)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<(iframe|object|embed|applet|meta|link|base|form)\b[^>]*>([\s\S]*?<\/\1>)?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src|xlink:href)\s*=\s*(["'])\s*(?:javascript|vbscript|data:text\/html)[^"']*\2/gi, '$1="#"');

  const dir = options?.dir === 'ltr' ? 'ltr' : 'rtl';
  const lang = /^[a-z]{2}(-[A-Z]{2})?$/.test(options?.lang || '') ? options!.lang! : dir === 'rtl' ? 'ar' : 'en';
  const marginsMm = Number.isFinite(options?.marginsMm) ? Math.max(0, Math.min(25, Number(options!.marginsMm))) : 4;
  const pageSizeCss = options?.pageSizeCss && /^[a-zA-Z0-9.\s]+$/.test(options.pageSizeCss)
    ? options.pageSizeCss
    : '80mm auto';
  const safeTitle = String(options?.title || 'SUPERMARKET OS Print')
    .replace(/[<>&"']/g, '');

  return `<!doctype html>
<html dir="${dir}" lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline';" />
    <title>${safeTitle}</title>
    <style>
      * { box-sizing: border-box; }
      body { font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif; margin: 0; padding: ${marginsMm}mm; color: #000; font-size: 12px; direction: ${dir}; }
      table { width: 100%; border-collapse: collapse; margin-top: 8px; }
      th, td { border-bottom: 1px dashed #ccc; padding: 4px 2px; text-align: start; }
      .mono { font-family: 'IBM Plex Mono', monospace; }
      .page-break { page-break-after: always; break-after: page; }
      @page { size: ${pageSizeCss}; margin: ${marginsMm}mm; }
    </style>
  </head>
  <body>${sanitized}</body>
</html>`;
}
