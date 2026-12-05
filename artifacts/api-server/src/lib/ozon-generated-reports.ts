import { createHash } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { pool, type MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { SyncDeferred, SyncRejected, providerTransportFailure, retryAtFromHeaders } from './sync-context';
import { inspectOzonRealizationReport, parseOzonTableAmounts } from './ozon-report-table';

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
  'realization-check': { create: '/v1/report/finance/realization/number/posting/create', type: null },
} as const;
type ReportDefinition = keyof typeof reportDefinitions;
const reportKey = (connection: Pick<MarketplaceConnection, 'id' | 'credentialsCiphertext'>, kind: ReportDefinition, from: string, to: string) =>
  createHash('sha256').update(JSON.stringify([connection.id, connection.credentialsCiphertext, kind, from, to])).digest('hex');
const legacyPlacementConnectFailure = 'Ozon: таймаут подключения (UND_ERR_CONNECT_TIMEOUT) при запросе формирования отчёта. Подтверждение создания не получено.';
export const ozonFinanceDocumentTypes = ['mutual-settlement', 'compensation', 'decompensation', 'legal-sales'] as const;
type FinanceDocument = typeof ozonFinanceDocumentTypes[number];

class OzonRealizationCheckError extends SyncRejected {
  constructor(step: string, status: number) {
    super(status);
    this.message = `Ozon · ${step} · HTTP ${status}.`;
  }
}

class OzonCheckTransportError extends Error {}

function requestOzonCheck(url: URL, headers: Record<string, string>, payload: object, timeout: number): Promise<Response> {
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    let stage = 'DNS';
    const request = httpsRequest(url, {
      method: 'POST', agent: false, signal: AbortSignal.timeout(timeout),
      headers: { ...headers, 'Accept-Encoding': 'identity', 'Content-Length': String(Buffer.byteLength(body)) },
    }, incoming => {
      try {
        const responseHeaders = new Headers();
        for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
          responseHeaders.append(incoming.rawHeaders[index]!, incoming.rawHeaders[index + 1]!);
        }
        const status = incoming.statusCode ?? 502;
        const empty = [204, 205, 304].includes(status);
        if (empty) incoming.resume();
        const stream = empty ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
        resolve(new Response(stream, { status, headers: responseHeaders }));
      } catch {
        incoming.destroy();
        reject(new OzonCheckTransportError('не удалось обработать заголовки HTTP'));
      }
    });
    request.once('socket', socket => {
      socket.once('lookup', error => { if (!error) stage = 'TCP'; });
      socket.once('connect', () => { stage = 'TLS'; });
      socket.once('secureConnect', () => { stage = 'ожидание HTTP-ответа'; });
    });
    request.once('error', error => {
      reject(new OzonCheckTransportError(`${stage} · ${providerTransportFailure(error)}`));
    });
    request.end(body);
  });
}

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
  const params = ozonPlacementReportParams();
  const candidates = await pool.query<{ jobId: string; id: number; credentialsCiphertext: string; revision: string }>(`
    SELECT j.id AS "jobId",c.id,c.credentials_ciphertext AS "credentialsCiphertext",j.revision
    FROM marketplace_sync_jobs j JOIN marketplace_connections c ON c.id=j.connection_id
    WHERE c.marketplace='ozon' AND j.kind='placement' AND j.params=$1::jsonb
      AND j.state='blocked' AND j.last_error=$2
  `, [JSON.stringify(params), legacyPlacementConnectFailure]);
  for (const candidate of candidates.rows) {
    if (candidate.revision !== createHash('sha256').update(candidate.credentialsCiphertext).digest('hex')) continue;
    const key = reportKey(candidate, 'placement', params.from, params.to);
    // Only a claim that predates the recorded failure can be recovered.
    await pool.query(`
      WITH blocked AS (
        SELECT j.id,j.connection_id,
          j.next_attempt_at-(CASE WHEN j.failures>8 THEN interval '24 hours' ELSE interval '1 hour' END) AS failed_at
        FROM marketplace_sync_jobs j JOIN marketplace_connections c ON c.id=j.connection_id
        WHERE j.id=$1 AND j.state='blocked' AND j.last_error=$2 AND c.credentials_ciphertext=$4
        FOR UPDATE OF j
      ), released AS (
        UPDATE marketplace_generated_reports r SET requested_at=NULL
        FROM blocked WHERE r.id=$3 AND r.connection_id=blocked.connection_id
          AND r.code IS NULL AND r.requested_at<=blocked.failed_at
        RETURNING blocked.id,GREATEST(r.retry_at,blocked.failed_at+interval '1 minute') AS retry_at
      )
      UPDATE marketplace_sync_jobs j SET state='queued',next_attempt_at=GREATEST(now(),released.retry_at),
        last_error=NULL,last_problem=NULL FROM released WHERE j.id=released.id
    `, [candidate.jobId, legacyPlacementConnectFailure, key, candidate.credentialsCiphertext]);
  }
}

export function ozonReportWindow(now = Date.now()) {
  const day = (date: number) => new Date(date + 3 * 3600000).toISOString().slice(0, 10);
  return { from: day(now - 30 * DAY), to: day(now - DAY) };
}

export function ozonPlacementReportParams() {
  return { ...ozonReportWindow(), sourceVersion: 5 };
}

export function isOzonReportFile(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /^(?:(?:cdn\d+|s3|storage|ir(?:-\d+)?)\.ozone\.ru|(?:cdn\d+|storage|s3|seller-report)\.ozon\.ru)$/.test(url.hostname);
  } catch { return false; }
}

export async function downloadReport(file: string) {
  if (!isOzonReportFile(file)) throw new Error('Ozon: адрес файла отчёта не распознан.');
  const deferredDownload = (error: unknown) => new SyncDeferred(Date.now() + 60_000, 'network',
    `Ozon: скачивание отчёта прервалось, ${providerTransportFailure(error)}.`);
  const response = await fetch(file, { redirect: 'error', signal: AbortSignal.timeout(45_000) }).catch(error => {
    throw deferredDownload(error);
  });
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel().catch(() => undefined);
    throw new SyncDeferred(retryAtFromHeaders(response.headers, Date.now(), 60_000), 'provider',
      `Ozon: хранилище отчёта временно недоступно (HTTP ${response.status}).`);
  }
  if (!response.ok || !response.body) throw new Error('Ozon: отчёт сформирован, но файл недоступен.');
  if (Number(response.headers.get('Content-Length')) > LIMIT) {
    await response.body.cancel();
    throw new Error('Ozon: файл отчёта превышает допустимый размер.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read().catch(error => { throw deferredDownload(error); });
    if (done) break;
    size += value.length;
    if (size > LIMIT) { await reader.cancel(); throw new Error('Ozon: файл отчёта превышает допустимый размер.'); }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}

// A successful report creation is a provider-side operation. Keep its code
// across sleep and resume polling; never put the create call in the replay cache.
async function prepareOzonReport(connection: MarketplaceConnection, kind: ReportDefinition, from: string, to: string,
  body: object | ((seller: (path: string, payload: object) => Promise<Response>) => Promise<object>)) {
  const definition = reportDefinitions[kind];
  const finance = kind !== 'placement' && kind !== 'buyer-price';
  const key = reportKey(connection, kind, from, to);
  const credentials = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
  const headers = { 'Content-Type': 'application/json', 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey };
  const seller = async (path: string, body: object) => {
    const url = new URL(path, 'https://api-seller.ozon.ru');
    if (!origins.has(url.origin)) throw new Error('Недопустимый адрес отчёта.');
    try {
      if (kind === 'realization-check') return await requestOzonCheck(url, headers, body, 25_000);
      return await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
        headers,
        body: JSON.stringify(body),
      });
    } catch (error) {
      if (kind !== 'realization-check') {
        const detail = 'Ozon: ' + providerTransportFailure(error) + ' при ' +
          (path.endsWith('/info') ? 'проверке готовности отчёта.' : 'запросе формирования отчёта.');
        if (path.endsWith('/info')) throw new SyncDeferred(Date.now() + 60_000, 'network', detail);
        const cause = error instanceof Error ? error.cause : undefined;
        if (path === definition.create && (kind === 'placement' || kind === 'placement-supplies') &&
            cause instanceof Error && 'code' in cause && cause.code === 'UND_ERR_CONNECT_TIMEOUT') {
          throw new SyncDeferred(Date.now() + 60_000, 'network', 'Ozon: соединение для запроса отчёта о размещении не установилось.');
        }
        throw new Error(detail + ' Подтверждение создания не получено.');
      }
      const stage = path.endsWith('/list') ? 'запрос списка отчётов'
        : path.endsWith('/create') ? 'запрос формирования отчёта' : 'запрос статуса отчёта';
      const reason = error instanceof OzonCheckTransportError ? error.message : providerTransportFailure(error);
      if (stage !== 'запрос списка отчётов') throw new Error(`Ozon · ${stage} · ${reason}.`);
      const control = await requestOzonCheck(new URL('/v1/seller/info', url), headers, {}, 12_000).then(response => {
        void response.body?.cancel().catch(() => undefined);
        return `HTTP ${response.status}`;
      }, error => error instanceof OzonCheckTransportError ? error.message : providerTransportFailure(error));
      throw new Error(`Ozon · ${stage} · ${reason}. Обычный метод Seller API · ${control}.`);
    }
  };
  await pool.query(`INSERT INTO marketplace_generated_reports(id,connection_id)
    VALUES($1,$2) ON CONFLICT DO NOTHING`, [key, connection.id]);
  if (kind === 'mutual-settlement' || kind === 'legal-sales' || kind === 'realization-check') {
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
    const request = typeof body === 'function' ? await body(seller) : body;
    const claim = await pool.query(`UPDATE marketplace_generated_reports SET requested_at=now()
      WHERE id=$1 AND code IS NULL AND requested_at IS NULL AND retry_at<=now() RETURNING id`, [key]);
    if (!claim.rowCount) {
      if (finance && Date.now() - (found.rows[0]?.requested_at?.getTime() ?? Date.now()) < 60_000) {
        throw new SyncDeferred(Date.now() + 30_000, 'provider', 'Ozon принимает запрос отчёта.');
      }
      throw new Error('Ozon: подтверждение создания отчёта отсутствует. Номер отчёта уточняется при следующем обновлении периода.');
    }
    const response = await seller(definition.create, request).catch(async error => {
      if (error instanceof SyncDeferred) {
        await pool.query(`UPDATE marketplace_generated_reports SET requested_at=NULL,retry_at=$2
          WHERE id=$1 AND code IS NULL`, [key, new Date(error.retryAt)]);
      }
      throw error;
    });
    if (response.status === 429) {
      const retry = retryAtFromHeaders(response.headers, Date.now(), 60 * 60_000);
      await pool.query('UPDATE marketplace_generated_reports SET requested_at=NULL,retry_at=$2 WHERE id=$1', [key, new Date(retry)]);
      throw new SyncDeferred(retry, 'provider', 'Ozon: достигнут лимит создания отчётов.');
    }
    if (!response.ok) {
      if (kind !== 'realization-check') {
        if (response.status >= 400 && response.status < 500) {
          await pool.query('UPDATE marketplace_generated_reports SET requested_at=NULL WHERE id=$1 AND code IS NULL', [key]);
        }
        throw new SyncRejected(response.status, 'other', 'Ozon отклонил создание отчёта.');
      }
      if (response.status < 500) {
        await pool.query('UPDATE marketplace_generated_reports SET requested_at=NULL WHERE id=$1 AND code IS NULL', [key]);
      }
      throw new OzonRealizationCheckError('формирование позаказного отчёта', response.status);
    }
    const result = await response.json().catch(() => {
      throw new Error('Ozon: ответ при формировании отчёта не в формате JSON.');
    }) as { code?: unknown; result?: { code?: unknown } } | null;
    const token = result?.code ?? result?.result?.code;
    if (typeof token !== 'string' || !/^[\w-]{8,250}$/.test(token)) throw new Error('Ozon: площадка не вернула номер отчёта.');
    code = token;
    await pool.query('UPDATE marketplace_generated_reports SET code=$2 WHERE id=$1', [key, code]);
  }
  const response = await seller('/v1/report/info', { code });
  if (response.status === 429 || response.status >= 500) {
    throw new SyncDeferred(retryAtFromHeaders(response.headers, Date.now(), 60_000), 'provider', 'Ozon: ждём статус отчёта.');
  }
  if (!response.ok) {
    if (kind === 'realization-check') throw new OzonRealizationCheckError('статус сформированного отчёта', response.status);
    throw new SyncRejected(response.status);
  }
  const payload = await response.json().catch(() => {
    throw new Error('Ozon: статус отчёта получен в неизвестном формате.');
  }) as { result?: { status?: string; file?: string; report_type?: string } } | null;
  const report = payload?.result;
  if (report?.status === 'waiting' || report?.status === 'processing') {
    throw new SyncDeferred(Date.now() + 60_000, 'budget', 'Ozon готовит отчёт.');
  }
  if (report?.status !== 'success' || typeof report.file !== 'string' ||
      (definition.type && report.report_type && String(report.report_type).toLowerCase() !== definition.type)) {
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
    if (error instanceof SyncDeferred) throw error;
    if (error instanceof Error && /(?:Столб|столб|XLSX|CSV|суммы|цены|файл)/.test(error.message)) throw new Error('Ozon: ' + error.message.replace(/^Ozon: /, ''));
    throw new Error('Ozon: не удалось прочитать файл отчёта.');
  }
}

export async function loadOzonFinanceDocument(connection: MarketplaceConnection, document: FinanceDocument, month: string) {
  const file = await prepareOzonReport(connection, document, month, month, { date: month, language: 'RU' });
  return downloadReport(file);
}

export async function checkOzonRealizationReport(connection: MarketplaceConnection, month: string) {
  const from = month + '-01';
  const first = new Date(from + 'T00:00:00Z');
  const to = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  const file = await prepareOzonReport(connection, 'realization-check', from, to, async seller => {
    const response = await seller('/v1/report/finance/realization/list', { from, to });
    if (response.status === 429) throw new SyncDeferred(retryAtFromHeaders(response.headers, Date.now(), 60_000), 'provider', 'Ozon ограничил запрос списка отчётов.');
    if (!response.ok) throw new OzonRealizationCheckError('список отчётов', response.status);
    const result = await response.json().catch(() => {
      throw new Error('Ozon: список отчётов получен в неизвестном формате.');
    }) as { reports?: { from?: unknown; to?: unknown; number?: unknown }[] } | null;
    if (!Array.isArray(result?.reports)) throw new Error('Ozon: формат списка отчётов не распознан.');
    const day = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value) ? value.slice(0, 10) : '';
    const entry = result.reports.flatMap(row => {
      const start = day(row?.from), end = day(row?.to);
      if (!start || !end || start > end || start > to || end < from || end > to || typeof row?.number !== 'string' || !row.number.trim()) return [];
      return [{ from: start, to: end, number: row.number }];
    })
      .sort((a, b) => b.to.localeCompare(a.to) || a.from.localeCompare(b.from))[0];
    if (!entry) throw new Error(result.reports.length === 0 ? 'Ozon вернул пустой список отчётов за выбранный месяц.'
      : 'Ozon вернул список, но в нём нет подходящего отчёта с номером и завершённым периодом.');
    return { number: entry.number };
  });
  const bytes = await downloadReport(file).catch(error => {
    if (error instanceof SyncDeferred) throw error;
    if (error instanceof Error && error.message.startsWith('Ozon:')) throw error;
    throw new Error('Ozon сформировал отчёт, но скачивание файла прервалось.');
  });
  if (!bytes.length) throw new Error('Ozon сформировал отчёт, но вернул пустой файл.');
  const format = bytes.subarray(0, 2).toString() === 'PK' ? 'XLSX' : 'CSV';
  try {
    return { month, format, fields: inspectOzonRealizationReport(bytes) };
  } catch {
    return { month, format, fields: {} };
  }
}

export async function loadOzonPlacementFile(connection: MarketplaceConnection, bySupplies: boolean, window: { from: string; to: string }) {
  const { from, to } = window;
  const file = await prepareOzonReport(connection, bySupplies ? 'placement-supplies' : 'placement', from, to, { date_from: from, date_to: to });
  return downloadReport(file);
}
