import { createHash } from 'node:crypto';
import { pool, type MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { parseOzonAdvertisingPhrases, performanceHeaders } from './marketplace-promotion';
import { providerTransportFailure, retryAtFromHeaders, SyncDeferred, SyncRejected } from './sync-context';
import { parseOzonPaidOrders } from './ozon-paid-orders';

const base = 'https://api-performance.ozon.ru/api/client/statistics';
const uuidPattern = /^[0-9a-f-]{36}$/i;
const retryDelay = 3 * 60_000;

function isConnectFailure(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause &&
    ['UND_ERR_CONNECT_TIMEOUT','ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ENETUNREACH','EHOSTUNREACH'].includes(String(cause.code));
}

export async function loadOzonAdvertisingPhrases(store: MarketplaceConnection, campaignId: string, from: string, to: string,
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>) {
  const keyParts = ['ad-phrases', campaignId, from, to];
  const csv = await loadPerformanceReport(store, keyParts, base + '/phrases', reserve,
    { campaigns: [campaignId], dateFrom: from, dateTo: to });
  return { from, to, terms: parseOzonAdvertisingPhrases(csv) };
}

export async function loadOzonPaidOrders(store: MarketplaceConnection, from: string, to: string,
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>) {
  const timeBounds = { from:from+'T00:00:00+03:00', to:to+'T23:59:59+03:00' };
  const query = new URLSearchParams({ 'timeBounds.from':timeBounds.from, 'timeBounds.to':timeBounds.to });
  const revision = Math.floor(Date.now() / (12 * 3600_000));
  const reports = await Promise.allSettled([
    loadPerformanceReport(store, ['paid-orders', from, to, revision],
      base + '/all_sku_promo/orders/generate?' + query, reserve, undefined, true).then(parseOzonPaidOrders),
    loadPerformanceReport(store, ['selected-paid-orders', from, to, revision],
      base.replace(/statistics$/,'statistic') + '/orders/generate', reserve, timeBounds).then(parseOzonPaidOrders),
  ]);
  const pending = reports.find(result => result.status==='rejected' && result.reason instanceof SyncDeferred);
  if (pending?.status==='rejected') throw pending.reason;
  const rows = reports.flatMap(result => result.status==='fulfilled' ? result.value : []);
  const issues = reports.flatMap((result,index)=>{
    if (result.status==='fulfilled') return [];
    const source=index===0 ? 'Все товары' : 'Выбранные товары';
    const detail=result.reason instanceof SyncRejected ? 'Ozon вернул HTTP '+result.reason.status
      : result.reason instanceof Error && result.reason.message.startsWith('Ozon:')
        ? result.reason.message : 'Ozon не передал читаемый отчёт';
    return [source+' · '+detail];
  });
  if (issues.length===reports.length) throw new Error(issues.join('. '));
  return { rows, issues };
}

async function loadPerformanceReport(store: MarketplaceConnection, keyParts: Array<string|number>, submitUrl: string,
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>, submitBody?: object, vendorStatus = false) {
  const headers = await performanceHeaders(decryptCredentials(store.credentialsCiphertext));
  const key = createHash('sha256').update(JSON.stringify([store.id, store.credentialsCiphertext, ...keyParts])).digest('hex');
  await pool.query('INSERT INTO marketplace_generated_reports(id,connection_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [key, store.id]);
  const { rows: [saved] } = await pool.query<{ code: string | null; requested_at: Date | null; retry_at: Date; recovered: boolean | null }>(
    'SELECT code,requested_at,retry_at,retry_at>=requested_at AS recovered FROM marketplace_generated_reports WHERE id=$1', [key]);
  let uuid = saved?.code;
  const request = (url: string, body?: object) => fetch(url, {
    method: body ? 'POST' : 'GET', headers: { ...headers, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(25_000),
  });
  if (!uuid) {
    const retryAt = saved?.retry_at.getTime() ?? 0;
    if (retryAt > Date.now()) throw new SyncDeferred(retryAt);
    const requestedAt = saved?.requested_at;
    const canRecover = keyParts[0] === 'selected-paid-orders';
    if (requestedAt && (!canRecover || saved?.recovered)) {
      throw new Error('Ozon: подтверждение создания отчёта не получено.');
    }
    if (requestedAt && Date.now() < requestedAt.getTime()+retryDelay) {
      throw new SyncDeferred(requestedAt.getTime()+retryDelay,'provider','Ozon: ждём подтверждение запроса отчёта.');
    }
    const defer = await reserve(submitUrl);
    const claim = await pool.query(`UPDATE marketplace_generated_reports
      SET requested_at=now(),retry_at=CASE WHEN $2::boolean THEN now() ELSE retry_at END
      WHERE id=$1 AND code IS NULL AND retry_at<=now()
        AND (requested_at IS NULL OR ($2 AND retry_at<requested_at AND requested_at<=now()-interval '3 minutes'))
      RETURNING id`, [key,Boolean(requestedAt)]);
    if (!claim.rowCount) throw new SyncDeferred(Date.now() + 60_000);
    const response = await request(submitUrl, submitBody).catch(async error=>{
      if (!canRecover) throw error;
      const reason='Ozon: '+providerTransportFailure(error)+' при запросе отчёта.';
      const confirmedNotSent=isConnectFailure(error);
      const delay=Date.now()+(confirmedNotSent ? 60_000 : retryDelay);
      if (confirmedNotSent) {
        await pool.query('UPDATE marketplace_generated_reports SET requested_at=NULL,retry_at=$2 WHERE id=$1 AND code IS NULL', [key,new Date(delay)]);
      }
      if (!requestedAt || confirmedNotSent) throw new SyncDeferred(delay,'network',reason);
      throw new Error(reason+' Подтверждение создания не получено.');
    });
    if (response.status === 429) {
      const retry = await defer(response.headers);
      await pool.query('UPDATE marketplace_generated_reports SET requested_at=NULL,retry_at=$2 WHERE id=$1', [key, new Date(retry)]);
      throw new SyncDeferred(retry, 'provider');
    }
    if (!response.ok) throw new SyncRejected(response.status);
    const payload = await response.json() as { UUID?: unknown } | null;
    const value = payload?.UUID;
    if (typeof value !== 'string' || !uuidPattern.test(value)) throw new Error('Ozon: площадка не вернула номер рекламного отчёта.');
    uuid = value;
    await pool.query('UPDATE marketplace_generated_reports SET code=$2 WHERE id=$1', [key, uuid]);
  }
  if (!uuidPattern.test(uuid)) throw new Error('Ozon: номер рекламного отчёта не распознан.');
  const defaultStatus = base + '/' + uuid;
  let status = await request(vendorStatus ? base.replace('/client/statistics','/client/vendors/statistics') + '/' + uuid + '?vendor=true' : defaultStatus);
  if (vendorStatus && [400,404].includes(status.status)) {
    await status.body?.cancel();
    status = await request(defaultStatus);
  }
  if (status.status === 429 || status.status >= 500) throw new SyncDeferred(retryAtFromHeaders(status.headers, Date.now(), 60_000), 'provider');
  if (!status.ok) throw new SyncRejected(status.status);
  const { state, link } = await status.json() as { state?: string; link?: string };
  if (state === 'NOT_STARTED' || state === 'IN_PROGRESS') throw new SyncDeferred(Date.now() + 60_000, 'budget', 'Ozon готовит рекламный отчёт.');
  if (state !== 'OK') throw new Error('Ozon: площадка не сформировала рекламный отчёт.');
  const download = typeof link==='string' ? URL.parse(link,base) : null;
  const standard = base + '/report?' + new URLSearchParams({ UUID: uuid });
  const report = await request(download?.origin==='https://api-performance.ozon.ru' && download.pathname==='/api/client/statistics/report'
    ? download.href : standard);
  if (report.status === 429 || report.status >= 500) throw new SyncDeferred(retryAtFromHeaders(report.headers, Date.now(), 60_000), 'provider');
  if (!report.ok) throw new SyncRejected(report.status);
  const reader = report.body?.getReader();
  if (!reader) throw new Error('Ozon: файл рекламного отчёта пуст.');
  const decoder = new TextDecoder('utf-8');
  let csv = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    csv += decoder.decode(value, { stream: true });
    if (csv.length > 10_000_000) {
      await reader.cancel();
      throw new Error('Ozon: файл рекламного отчёта слишком велик.');
    }
  }
  return csv + decoder.decode();
}
