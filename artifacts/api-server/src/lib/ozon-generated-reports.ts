import { createHash } from 'node:crypto';
import { pool, type MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { SyncDeferred, SyncRejected, retryAtFromHeaders } from './sync-context';
import { parseOzonTableAmounts } from './ozon-report-table';

export type ReportKind = 'placement' | 'buyer-price';
const DAY = 86400000;
const LIMIT = 30_000_000;
const origins = new Set(['https://api-seller.ozon.ru']);
const reportDefinitions = {
  placement: { create: '/v1/report/placement/by-products/create', type: 'seller_placement_by_products' },
  'placement-supplies': { create: '/v1/report/placement/by-supplies/create', type: 'seller_placement_by_supplies' },
  'buyer-price': { create: '/v1/report/products/create', type: 'seller_products' },
  'mutual-settlement': { create: '/v1/finance/mutual-settlement', type: 'mutual_settlement' },
  compensation: { create: '/v1/finance/compensation', type: 'compensation_report' },
  decompensation: { create: '/v1/finance/decompensation', type: 'decompensation_report' },
  'legal-sales': { create: '/v1/finance/document-b2b-sales', type: 'document_b2b_sales' },
} as const;
type ReportDefinition = keyof typeof reportDefinitions;
export const ozonFinanceDocumentTypes = ['mutual-settlement', 'compensation', 'decompensation', 'legal-sales'] as const;
type FinanceDocument = typeof ozonFinanceDocumentTypes[number];

export async function ensureGeneratedReportsSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS marketplace_generated_reports (
      id text PRIMARY KEY,
      connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      requested_at timestamptz,
      retry_at timestamptz NOT NULL DEFAULT now(),
      code text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

export function ozonReportWindow(now = Date.now()) {
  const day = (date: number) => new Date(date + 3 * 3600000).toISOString().slice(0, 10);
  return { from: day(now - 30 * DAY), to: day(now - DAY) };
}

export function isOzonReportFile(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /^(?:(?:cdn\d+|s3|storage|ir(?:-\d+)?)\.ozone\.ru|(?:cdn\d+|storage|s3|seller-report)\.ozon\.ru)$/.test(url.hostname);
  } catch { return false; }
}

async function downloadReport(file: string) {
  if (!isOzonReportFile(file)) throw new Error('Ozon: адрес файла отчёта не распознан.');
  const response = await fetch(file, { redirect: 'error', signal: AbortSignal.timeout(45_000) });
  if (!response.ok || !response.body) throw new Error('Ozon: отчёт сформирован, но файл недоступен.');
  if (Number(response.headers.get('Content-Length')) > LIMIT) {
    await response.body.cancel();
    throw new Error('Ozon: файл отчёта превышает допустимый размер.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > LIMIT) { await reader.cancel(); throw new Error('Ozon: файл отчёта превышает допустимый размер.'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

// A successful report creation is a provider-side operation. Keep its code
// across sleep and resume polling; never put the create call in the replay cache.
async function prepareOzonReport(connection: MarketplaceConnection, kind: ReportDefinition, from: string, to: string, body: object) {
  const definition = reportDefinitions[kind];
  const finance = kind !== 'placement' && kind !== 'buyer-price';
  const key = createHash('sha256').update(JSON.stringify([connection.id, connection.credentialsCiphertext, kind, from, to])).digest('hex');
  const credentials = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
  const seller = (path: string, body: object) => {
    const url = new URL(path, 'https://api-seller.ozon.ru');
    if (!origins.has(url.origin)) throw new Error('Недопустимый адрес отчёта.');
    return fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
      headers: { 'Content-Type': 'application/json', 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey },
      body: JSON.stringify(body),
    });
  };
  await pool.query(`INSERT INTO marketplace_generated_reports(id,connection_id)
    VALUES($1,$2) ON CONFLICT DO NOTHING`, [key, connection.id]);
  if (kind === 'mutual-settlement' || kind === 'legal-sales') {
    // Ozon keeps the generated document for three days.
    await pool.query(`UPDATE marketplace_generated_reports SET code=NULL,requested_at=NULL,retry_at=now()
      WHERE id=$1 AND requested_at<now()-interval '3 days'`, [key]);
  }
  const found = await pool.query<{ code: string | null; retry_at: Date; requested_at: Date | null }>(
    'SELECT code,retry_at,requested_at FROM marketplace_generated_reports WHERE id=$1', [key],
  );
  let code = found.rows[0]?.code;
  if (!code) {
    const retryAt = found.rows[0]?.retry_at.getTime() ?? 0;
    if (retryAt > Date.now()) throw new SyncDeferred(retryAt, 'budget', 'Ozon: ждём разрешённое время запроса отчёта.');
    const claim = await pool.query(`UPDATE marketplace_generated_reports SET requested_at=now()
      WHERE id=$1 AND code IS NULL AND requested_at IS NULL AND retry_at<=now() RETURNING id`, [key]);
    if (!claim.rowCount) {
      if (finance && Date.now() - (found.rows[0]?.requested_at?.getTime() ?? Date.now()) < 60_000) {
        throw new SyncDeferred(Date.now() + 30_000, 'provider', 'Ozon принимает запрос отчёта.');
      }
      throw new Error('Ozon: подтверждение создания отчёта отсутствует. Номер отчёта уточняется при следующем обновлении периода.');
    }
    const response = await seller(definition.create, body);
    if (response.status === 429) {
      const retry = retryAtFromHeaders(response.headers, Date.now(), 60 * 60_000);
      await pool.query('UPDATE marketplace_generated_reports SET requested_at=NULL,retry_at=$2 WHERE id=$1', [key, new Date(retry)]);
      throw new SyncDeferred(retry, 'provider', 'Ozon: достигнут лимит создания отчётов.');
    }
    if (!response.ok) throw new SyncRejected(response.status);
    const result = await response.json() as { code?: unknown; result?: { code?: unknown } } | null;
    const token = result?.code ?? result?.result?.code;
    if (typeof token !== 'string' || !/^[\w-]{8,250}$/.test(token)) throw new Error('Ozon: площадка не вернула номер отчёта.');
    code = token;
    await pool.query('UPDATE marketplace_generated_reports SET code=$2 WHERE id=$1', [key, code]);
  }
  const response = await seller('/v1/report/info', { code });
  if (response.status === 429 || response.status >= 500) {
    throw new SyncDeferred(retryAtFromHeaders(response.headers, Date.now(), 60_000), 'provider', 'Ozon: ждём статус отчёта.');
  }
  if (!response.ok) throw new SyncRejected(response.status);
  const payload = await response.json() as { result?: { status?: string; file?: string; report_type?: string } } | null;
  const report = payload?.result;
  if (report?.status === 'waiting' || report?.status === 'processing') {
    throw new SyncDeferred(Date.now() + 60_000, 'budget', 'Ozon готовит отчёт.');
  }
  if (report?.status !== 'success' || typeof report.file !== 'string' ||
      (report.report_type && String(report.report_type).toLowerCase() !== definition.type)) {
    throw new Error('Ozon: площадка не сформировала нужный отчёт.');
  }
  return report.file;
}

export async function loadOzonGeneratedReport(connection: MarketplaceConnection, kind: ReportKind, from: string, to: string) {
  const body = kind === 'placement' ? { date_from: from, date_to: to } : { visibility: 'ALL', language: 'RU' };
  const file = await prepareOzonReport(connection, kind, from, to, body);
  try {
    return { from, to, rows: parseOzonTableAmounts(await downloadReport(file), kind) };
  } catch (error) {
    if (error instanceof Error && /(?:Столб|столб|XLSX|CSV|суммы|цены|файл)/.test(error.message)) throw new Error('Ozon: ' + error.message.replace(/^Ozon: /, ''));
    throw new Error('Ozon: не удалось прочитать файл отчёта.');
  }
}

export async function loadOzonFinanceDocument(connection: MarketplaceConnection, document: FinanceDocument, month: string) {
  const file = await prepareOzonReport(connection, document, month, month, { date: month, language: 'RU' });
  return downloadReport(file);
}

export async function loadOzonPlacementFile(connection: MarketplaceConnection, bySupplies: boolean, window: { from: string; to: string }) {
  const { from, to } = window;
  const file = await prepareOzonReport(connection, bySupplies ? 'placement-supplies' : 'placement', from, to, { date_from: from, date_to: to });
  return downloadReport(file);
}
