import { createHash } from 'node:crypto';
import { pool, type MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { parseOzonAdvertisingPhrases, performanceHeaders } from './marketplace-promotion';
import { retryAtFromHeaders, SyncDeferred, SyncRejected } from './sync-context';

const base = 'https://api-performance.ozon.ru/api/client/statistics';
const uuidPattern = /^[0-9a-f-]{36}$/i;

export async function loadOzonAdvertisingPhrases(store: MarketplaceConnection, campaignId: string, from: string, to: string,
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>) {
  const headers = await performanceHeaders(decryptCredentials(store.credentialsCiphertext));
  const key = createHash('sha256').update(JSON.stringify([store.id, store.credentialsCiphertext, 'ad-phrases', campaignId, from, to])).digest('hex');
  await pool.query('INSERT INTO marketplace_generated_reports(id,connection_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [key, store.id]);
  const { rows } = await pool.query<{ code: string | null; requested_at: Date | null; retry_at: Date }>(
    'SELECT code,requested_at,retry_at FROM marketplace_generated_reports WHERE id=$1', [key]);
  let uuid = rows[0]?.code;
  const request = (url: string, body?: object) => fetch(url, {
    method: body ? 'POST' : 'GET', headers: { ...headers, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(25_000),
  });
  if (!uuid) {
    const retryAt = rows[0]?.retry_at.getTime() ?? 0;
    if (retryAt > Date.now()) throw new SyncDeferred(retryAt);
    if (rows[0]?.requested_at) throw new Error('Ozon: отчёт уже запрошен, площадка пока не подтвердила его номер.');
    const url = base + '/phrases';
    const defer = await reserve(url);
    const claim = await pool.query(`UPDATE marketplace_generated_reports SET requested_at=now()
      WHERE id=$1 AND requested_at IS NULL AND code IS NULL AND retry_at<=now() RETURNING id`, [key]);
    if (!claim.rowCount) throw new SyncDeferred(Date.now() + 60_000);
    const response = await request(url, { campaigns: [campaignId], dateFrom: from, dateTo: to });
    if (response.status === 429) {
      const retry = await defer(response.headers);
      await pool.query('UPDATE marketplace_generated_reports SET requested_at=NULL,retry_at=$2 WHERE id=$1', [key, new Date(retry)]);
      throw new SyncDeferred(retry, 'provider');
    }
    if (!response.ok) throw new SyncRejected(response.status);
    const payload = await response.json() as { UUID?: unknown } | null;
    const value = payload?.UUID;
    if (typeof value !== 'string' || !uuidPattern.test(value)) throw new Error('Ozon: площадка не вернула номер отчёта о фразах.');
    uuid = value;
    await pool.query('UPDATE marketplace_generated_reports SET code=$2 WHERE id=$1', [key, uuid]);
  }
  if (!uuidPattern.test(uuid)) throw new Error('Ozon: номер отчёта о фразах не распознан.');
  const status = await request(base + '/' + uuid);
  if (status.status === 429 || status.status >= 500) throw new SyncDeferred(retryAtFromHeaders(status.headers, Date.now(), 60_000), 'provider');
  if (!status.ok) throw new SyncRejected(status.status);
  const { state } = await status.json() as { state?: string };
  if (state === 'NOT_STARTED' || state === 'IN_PROGRESS') throw new SyncDeferred(Date.now() + 60_000, 'budget', 'Ozon готовит отчёт о фразах.');
  if (state !== 'OK') throw new Error('Ozon: площадка не сформировала отчёт о поисковых фразах.');
  // Only one campaign is requested. The documented response for one campaign is CSV.
  const report = await request(base + '/report?' + new URLSearchParams({ UUID: uuid }));
  if (report.status === 429 || report.status >= 500) throw new SyncDeferred(retryAtFromHeaders(report.headers, Date.now(), 60_000), 'provider');
  if (!report.ok) throw new SyncRejected(report.status);
  const reader = report.body?.getReader();
  if (!reader) throw new Error('Ozon: файл отчёта о фразах пуст.');
  const decoder = new TextDecoder('utf-8');
  let csv = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    csv += decoder.decode(value, { stream: true });
    if (csv.length > 10_000_000) {
      await reader.cancel();
      throw new Error('Ozon: файл отчёта о фразах слишком велик.');
    }
  }
  return { from, to, terms: parseOzonAdvertisingPhrases(csv + decoder.decode()) };
}
