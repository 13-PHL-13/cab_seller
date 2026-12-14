import { createHash, randomUUID } from 'node:crypto';
import { pool, type MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { applyOzonPostings, projectOzonPeriod,type MarketplaceSnapshot } from './marketplace-data';
import type { OzonBuyouts } from './ozon-buyouts';
import { describeOzonConnectivity } from './ozon-transport-diagnostics';
import { ozonFinanceDashboardVersion } from './marketplace-finance-ozon';
import { recentClosedFinanceMonths } from './minimum-price-model';
import {metricAccessReason,safeSellerInfo,type OzonSubscription} from './ozon-subscription';
import { completedFinanceWindows, dashboardWindow, moscowDate } from './dashboard-layout';
import { SyncDeferred, SyncRejected, syncContext, syncPolicy, assertReplaySafe, retryAtFromHeaders, packSyncResult, unpackSyncResult, providerTransportFailure, deferredRetryAt, savedSyncProblem, type SyncContext } from './sync-context';
import { moscowOrderDate, orderUnitsByDay, safeOrderPage, wbOrderFeedWindow, type OrderSource } from './marketplace-orders';
import { ozonPlanningWindow } from './wb-campaign-planning';
import { applyCatalogSnapshot } from './store-catalog';
import { observeCampaignActivity } from './campaign-activity';
import type { ImportedMarketplaceProduct } from './marketplace-catalog';
import { safeAttentionPage } from './marketplace-attention';
import { safeInboxPage } from './marketplace-inbox';
import { safeOzonInboxPage } from './ozon-inbox';
import { safeInventoryPage, wbDeliverySources, wbStockSummaryWindow, type InventorySource, type SupplyDetailSource, type loadInventory } from './marketplace-inventory';
import { savedPromotionDays, type loadActionProducts, type MarketingData } from './marketplace-promotion';
import { sellerNotificationEventSchema, sellerSignals } from './seller-notification-events';
import { qualitySources, safeQualityPage, type QualitySource } from './marketplace-quality';
import { safeNoticePage } from './marketplace-notices';
import { safeSellerActionsPage } from './ozon-seller-actions';
import { ozonPlacementReportParams, ozonReportWindow } from './ozon-generated-reports';
import { safePublicationPage } from './product-publication-status';

export type DatasetKind = 'snapshot' | 'finance' | 'finance-balance' | 'catalog' | 'buyouts' | 'subscription' | 'orders' | 'promotion' | 'campaign-details' | 'search-terms' | 'ozon-ad-phrases' | 'ozon-paid-orders' | 'action-products' | 'catalog-prices' | 'attention' | 'documents' | 'placement' | 'buyer-price' | 'wb-funnel-day' | 'wb-funnel-week' | 'wb-campaign-funnel' | 'wb-order-feed' | 'wb-inbox' | 'wb-chat-events' | 'inventory' | 'quality' | 'notices' | 'wb-finance-documents' | 'supply-detail' | 'ozon-seller-actions' | 'ozon-inbox-access' | 'ozon-inbox-entries' | 'ozon-photo-categories' | 'wb-cluster-settings' | 'product-publication';
type Params = { from?: string; to?: string; sourceVersion?: number; actionId?: number; sku?: string; campaignId?: string; campaignMode?: string; strategy?: string; inboxTab?: string; inboxCursor?: string; reviewStatus?: import('./ozon-inbox').OzonReviewStatus; reviewFrom?: string; reviewId?: string; answered?: boolean; page?: number; oldest?: boolean; cursor?: number; inventorySource?: InventorySource; qualitySource?: QualitySource; taskId?: string;
  supplyId?: string; preorder?: boolean; supplySource?: SupplyDetailSource; candidates?: boolean; calendar?: 'moscow' };
type Job = { id: string; connection_id: number; revision: string; kind: DatasetKind; params: Params; generation: Date; lease_token: string; failures: number; result: string | null; partial_result: string | null; updated_at: Date | null };
type Handler = (connection: MarketplaceConnection, params: Params) => Promise<unknown>;
type Handlers = Record<'snapshot' | 'finance' | 'catalog' | 'buyouts' | 'subscription', Handler> & Partial<Record<DatasetKind, Handler>>;
export type SyncStatus = { state: string; updatedAt: string | null; nextAttemptAt: string; stale: boolean; issue?: string; complete?: boolean };
const revisionOf = (ciphertext: string) => createHash('sha256').update(ciphertext).digest('hex');
const performanceDatasets: DatasetKind[] = ['promotion', 'campaign-details', 'ozon-ad-phrases', 'ozon-paid-orders'];
type SyncConnection = Pick<MarketplaceConnection, 'credentialsCiphertext' | 'sellerRevision'>;
export const sellerDatasetRevision = (connection: SyncConnection) => connection.sellerRevision ?? revisionOf(connection.credentialsCiphertext);
const datasetRevision = (connection: SyncConnection, kind: DatasetKind) => performanceDatasets.includes(kind)
  ? revisionOf(connection.credentialsCiphertext) : sellerDatasetRevision(connection);
const pausedMessage = 'Загрузка магазина на паузе. Доступны сохранённые отчёты.';
const datasetTtl = (kind: DatasetKind, params: Params = {}) => {
  if (kind === 'ozon-paid-orders') return 12 * 3600_000;
  if (kind === 'campaign-details' && params.campaignMode === 'objects') return 30 * 60_000;
  if (kind === 'product-publication') return params.taskId ? 5 * 60_000 : 2 * 3600_000;
  if (['finance-balance', 'wb-finance-documents', 'placement', 'buyer-price', 'documents', 'quality', 'ozon-ad-phrases'].includes(kind) ||
    (kind === 'inventory' && ['box', 'pallet', 'return', 'removal-stock', 'removal-supply'].includes(params.inventorySource ?? ''))) return 24 * 3600_000;
  if (kind === 'ozon-seller-actions') return 3600_000;
  if (kind === 'orders' && params.sourceVersion === 4) return 5 * 60_000;
  if (kind === 'inventory' && params.inventorySource === 'ozon-pvz-returns') return 20 * 60_000;
  if (kind === 'inventory' && ['ozon-campaign-stock', 'ozon-sellable-stock'].includes(params.inventorySource ?? '')) return 30 * 60_000;
  if (kind === 'inventory' && ['wb-stock-summary', 'wb-seller-stock-summary', 'wb-warehouse-remains'].includes(params.inventorySource ?? '')) return 2 * 3600_000;
  if (kind === 'campaign-details' && params.campaignMode === 'bid-recommendation') return 3600_000;
  if (kind === 'subscription' || kind === 'wb-inbox' || kind === 'wb-chat-events' || kind === 'inventory' || kind === 'supply-detail' || kind === 'attention' || kind === 'notices') return 3600_000;
  if (kind === 'ozon-inbox-access') return params.inboxTab === 'reviews' ? 20 * 60_000 : 6 * 3600_000;
  if (kind === 'ozon-inbox-entries') return 15 * 60_000;
  if (kind === 'ozon-photo-categories') return 24 * 3600_000;
  if (kind === 'orders' || kind === 'wb-order-feed') return 3 * 3600_000;
  if (kind === 'snapshot') return 2 * 3600_000;
  if (kind === 'wb-campaign-funnel') return 2 * 3600_000;
  if (kind === 'finance') return 12 * 3600_000;
  return 6 * 3600_000;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const jobId = (connection: MarketplaceConnection, revision: string, kind: DatasetKind, params: Params) =>
  hash(`${connection.companyId}:${connection.id}:${revision}:${kind}:${JSON.stringify(
    kind === "catalog" && connection.marketplace === "ozon" ? { ...params, sourceVersion: 2 } : params)}`);
export const ozonReviewAccessParams = { inboxTab: 'reviews', sourceVersion: 2 } as const;
const wbToday = () => moscowDate();
const ozonSalesCalendar = { calendar: 'moscow' } as const;

type DayFunnel = { orders: number; views: number; cartAdds: number; orderAmount: number | null };

async function storeWbDays(connection: MarketplaceConnection, values: [string, DayFunnel][], sourceAt: Date, authoritative = false) {
  if (!values.length) return;
  const revision = revisionOf(connection.credentialsCiphertext);
  const days = values.map(([date, result]) => ({
    id: jobId(connection, revision, 'wb-funnel-day', { from: date, to: date }), date, result: packSyncResult(result),
  }));
  await pool.query(`
    INSERT INTO marketplace_sync_jobs(id,connection_id,revision,kind,params,state,result,updated_at,next_attempt_at)
    SELECT day.id,$1,$2,'wb-funnel-day',jsonb_build_object('from',day.date,'to',day.date),'ready',day.result,$4,GREATEST($4::timestamptz + interval '6 hours',now())
    FROM jsonb_to_recordset($3) AS day(id text,date text,result text)
    ON CONFLICT(id) DO UPDATE SET result=EXCLUDED.result,updated_at=EXCLUDED.updated_at,
      next_attempt_at=CASE WHEN $5 OR marketplace_sync_jobs.state='queued'
        THEN EXCLUDED.next_attempt_at ELSE marketplace_sync_jobs.next_attempt_at END,
      state=CASE WHEN $5 OR marketplace_sync_jobs.state='queued' THEN 'ready' ELSE marketplace_sync_jobs.state END,
      last_error=CASE WHEN $5 THEN NULL ELSE marketplace_sync_jobs.last_error END
    WHERE marketplace_sync_jobs.state<>'running' AND (marketplace_sync_jobs.result IS NULL OR ($5 AND marketplace_sync_jobs.updated_at<EXCLUDED.updated_at))
  `, [connection.id, revision, JSON.stringify(days), sourceAt, authoritative]);
}

async function getWbDays(connection: MarketplaceConnection, dates: string[]) {
  const revision = revisionOf(connection.credentialsCiphertext);
  const today = wbToday();
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10);
  const cutoff = new Date(Date.parse(today) - 30 * 86400000).toISOString().slice(0, 10);
  const week = { from: new Date(Date.parse(today) - 6 * 86400000).toISOString().slice(0, 10), to: today };
  let weekPending: SyncDeferred | undefined;
  if (dates.some(date => date >= week.from && date <= week.to)) {
    try { await sharedDataset(connection, 'wb-funnel-week', week); }
    catch (error) { if (error instanceof SyncDeferred) weekPending = error; }
  }
  const queue = dates.filter(date => date >= cutoff && date <= today && (!weekPending || date < week.from)).reverse().map(date => ({
    id: jobId(connection, revision, 'wb-funnel-day', { from: date, to: date }), date,
  }));
  if (queue.length) await pool.query(`
    INSERT INTO marketplace_sync_jobs(id,connection_id,revision,kind,params)
    SELECT day.id,$1,$2,'wb-funnel-day',jsonb_build_object('from',day.date,'to',day.date)
    FROM jsonb_to_recordset($3) AS day(id text,date text)
    ON CONFLICT(id) DO UPDATE SET accessed_at=now(),
      state=CASE WHEN marketplace_sync_jobs.state='ready' AND marketplace_sync_jobs.params->>'from'>=$4 AND marketplace_sync_jobs.next_attempt_at<=now()
        THEN 'queued' ELSE marketplace_sync_jobs.state END,
      generation=CASE WHEN marketplace_sync_jobs.state='ready' AND marketplace_sync_jobs.params->>'from'>=$4 AND marketplace_sync_jobs.next_attempt_at<=now()
        THEN now() ELSE marketplace_sync_jobs.generation END
  `, [connection.id, revision, JSON.stringify(queue), yesterday]);
  const { rows } = await pool.query<{ date: string; result: string | null; updated_at: Date | null; state: string; next_attempt_at: Date; last_error: string | null }>(`
    SELECT params->>'from' AS date,result,updated_at,state,next_attempt_at,last_error
    FROM marketplace_sync_jobs WHERE connection_id=$1 AND revision=$2 AND kind='wb-funnel-day' AND params->>'from'=ANY($3::text[])
  `, [connection.id, revision, dates]);
  return { days: rows, weekPending };
}

export async function datasetStatuses(connections: Pick<MarketplaceConnection, 'id' | 'credentialsCiphertext' | 'sellerRevision' | 'pausedAt'>[]) {
  if (!connections.length) return [];
  const revisions = JSON.stringify(connections.map(connection => ({ id: connection.id, revision: revisionOf(connection.credentialsCiphertext),
    seller_revision: sellerDatasetRevision(connection), paused: Boolean(connection.pausedAt) })));
  const {rows}=await pool.query(`SELECT connection_id AS "storeId",kind,params,CASE WHEN active.paused THEN 'paused' ELSE state END AS state,
    updated_at AS "sourceUpdatedAt",completed_at AS "completedAt",next_attempt_at AS "nextAttemptAt",last_error AS error,
    accessed_at AS "lastRequestedAt",
    CASE WHEN last_error IS NOT NULL THEN last_problem END AS problem,
    marketplace_sync_jobs.revision = CASE WHEN kind=ANY($2::text[]) THEN active.revision ELSE active.seller_revision END AS "currentConfiguration",
    result IS NOT NULL AS "hasSavedResult",partial_result IS NOT NULL AS "hasPartialProgress",result_count AS "resultCount"
    FROM marketplace_sync_jobs JOIN jsonb_to_recordset($1::jsonb) AS active(id integer,revision text,seller_revision text,paused boolean)
      ON active.id=connection_id
    WHERE accessed_at>now()-interval '1 day'
      AND (kind <> 'wb-order-feed' OR params->>'sourceVersion'='2')
      AND (COALESCE(params->>'inventorySource','') <> 'ozon-campaign-stock' OR params->>'sourceVersion'='2')
    ORDER BY connection_id,kind,next_attempt_at`,[revisions,performanceDatasets]);
  return rows;
}

export async function savedWbCampaignBidRecommendations(connection: MarketplaceConnection, campaignId: string, skus: string[]) {
  const recommendations = new Map<string, { base: number | null; updatedAt: string | null; stale: boolean }>();
  if (!skus.length) return recommendations;
  const revision = revisionOf(connection.credentialsCiphertext);
  const ids = skus.map(sku => jobId(connection, revision, 'campaign-details', { campaignId, campaignMode: 'bid-recommendation', sku }));
  const { rows } = await pool.query<{ sku: string; result: string; updated_at: Date | null; state: string }>(`
    SELECT params->>'sku' AS sku,result,updated_at,state FROM marketplace_sync_jobs
    WHERE connection_id=$1 AND revision=$2 AND id=ANY($3::text[]) AND result IS NOT NULL
  `, [connection.id, revision, ids]);
  for (const row of rows) {
    const { base } = unpackSyncResult<{ base: number | null }>(row.result);
    recommendations.set(row.sku, { base, updatedAt: row.updated_at?.toISOString() ?? null,
      stale: row.state !== 'ready' || !row.updated_at || Date.now() - row.updated_at.getTime() > datasetTtl('campaign-details', { campaignMode: 'bid-recommendation' }) });
  }
  return recommendations;
}

async function overlappingSavedDatasets<T>(connection: MarketplaceConnection, kind: 'snapshot' | 'promotion' | 'finance' | 'orders', from: string, to: string, limit: number | null = 12) {
  const { rows } = await pool.query<{ result: string | null; partial_result: string | null; updated_at: Date | null; params: Params }>(`
    SELECT result,partial_result,updated_at,params FROM marketplace_sync_jobs
    WHERE connection_id=$1 AND revision=$2 AND kind=$3
      AND params->>'from' <= $5 AND params->>'to' >= $4
      AND ($3 <> 'orders' OR COALESCE(params->>'sourceVersion','') IN ('','4'))
      AND (result IS NOT NULL OR partial_result IS NOT NULL)
    ORDER BY CASE WHEN $3='orders' AND params->>'calendar'='moscow' THEN 0 ELSE 1 END,
      updated_at DESC NULLS LAST,generation DESC LIMIT $6
  `, [connection.id, datasetRevision(connection, kind), kind, from, to, limit]);
  return rows.flatMap(row => (kind === 'orders' ? [row.partial_result, row.result] : [row.result, row.partial_result]).flatMap(stored => stored ? [{
    data: unpackSyncResult<T>(stored), updatedAt: row.updated_at?.toISOString() ?? null, params: row.params,
  }] : []));
}

export async function savedFinanceWindows<T>(connection: MarketplaceConnection, from: string, to: string, allSaved = false) {
  return (await overlappingSavedDatasets<T>(connection, 'finance', from, to, allSaved ? null : 12)).map(record => record.data);
}

export function savedFinanceWindowSnapshots<T>(connection: MarketplaceConnection, from: string, to: string) {
  return overlappingSavedDatasets<T>(connection, 'finance', from, to);
}

export async function savedOzonOrderSources(connection: MarketplaceConnection, from: string, to: string) {
  // Older saved postings were grouped in UTC+5. Their exact timestamps
  // remain usable and the final Moscow evening could be in the next bucket.
  const next = new Date(Date.parse(to) + 86_400_000).toISOString().slice(0, 10);
  const reports = await overlappingSavedDatasets<{ sources: OrderSource[] }>(connection, 'orders', from, next, 48);
  return reports.flatMap(item => item.data.sources);
}

export async function savedMarketplaceActions(connection: MarketplaceConnection, from: string, to: string) {
  const snapshots = await overlappingSavedDatasets<MarketingData>(connection, 'promotion', from, to);
  const actions = new Map<string, MarketingData['actions'][number]>();
  for (const { data } of snapshots) for (const action of data.actions ?? []) {
    if (!actions.has(action.id)) actions.set(action.id, action);
  }
  return { actions: [...actions.values()], saved: snapshots.length > 0 };
}

function pendingDatasetStatus(error: unknown, updatedAt: string | null = null): SyncStatus {
  return {
    state: error instanceof SyncDeferred ? 'waiting' : 'blocked',
    nextAttemptAt: new Date(error instanceof SyncDeferred ? error.retryAt : Date.now()).toISOString(),
    stale: true, updatedAt,
  };
}

export async function sharedPromotion(connection: MarketplaceConnection, from: string, to: string): Promise<MarketingData & { sync: SyncStatus }> {
  let current: (MarketingData & { sync: SyncStatus }) | undefined;
  let failure: unknown;
  try {
    current = await sharedDataset<MarketingData>(connection, 'promotion', { from, to });
  } catch (error) {
    failure = error;
  }
  const statisticsMissing = !current || current.errors.some(reason => /^(Статистика|Кампании) —/.test(reason));
  if (current && !statisticsMissing) return current;
  const records = (await overlappingSavedDatasets<MarketingData>(connection, 'promotion', from, to))
    .filter(saved => saved.data.campaignReportVersion === 3);
  const saved = savedPromotionDays(current?.days ?? [], records.map(record => record.data), from, to, dashboardWindow('current').to);
  if (!saved.length) {
    if (current) return current;
    throw failure;
  }
  const catalog = records.find(record => record.data.campaigns.length > 0);
  const requestStatus = failure instanceof Error ? failure.message : 'Данные продвижения пока не доступны.';
  return {
    campaigns: current?.campaigns.length ? current.campaigns : catalog?.data.campaigns ?? [],
    actions: current?.actions ?? [],
    days: [...(current?.days ?? []), ...saved],
    errors: [
      ...(current?.errors ?? [requestStatus, 'Акции — данные за новый период пока не загружены.']),
      'Статистика — показаны сохранённые данные за доступные дни.',
    ],
    campaignReportVersion: 3,
    sync: current ? { ...current.sync, stale: true } : pendingDatasetStatus(failure, records[0]?.updatedAt),
  };
}

export async function sharedPlatformStock(connection: MarketplaceConnection, saleOnly = false) {
  if (connection.marketplace === 'ozon') {
    return { ...await sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory',
      { inventorySource: saleOnly ? 'ozon-sellable-stock' : 'ozon-campaign-stock', sourceVersion: saleOnly ? 4 : 2 }), aggregate: true };
  }
  const summary = () => sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory',
    { inventorySource: 'wb-stock-summary', ...wbStockSummaryWindow(), sourceVersion: 2 });
  const report = () => sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory', { inventorySource: 'wb-warehouse-remains' });
  const fallback = async () => {
    const attempts = await Promise.allSettled([summary(), report()]);
    for (const result of attempts) if (result.status === 'fulfilled' && !result.value.sync.stale) return { ...result.value, aggregate: true };
    for (const result of attempts) if (result.status === 'fulfilled') return { ...result.value, aggregate: true };
    const pending = attempts.find(result => result.status === 'rejected' && result.reason instanceof SyncDeferred);
    if (pending?.status === 'rejected') throw pending.reason;
    throw new Error('ВБ: складские отчёты недоступны. Для выгрузки нужен ключ с правом «Аналитика».');
  };
  try {
    const detailed = await sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory',
      { inventorySource: 'platform-stock', sourceVersion: 4 });
    if (detailed.sync.stale) return await fallback().catch(() => ({ ...detailed, aggregate: false }));
    return { ...detailed, aggregate: false };
  } catch (error) {
    if (error instanceof SyncDeferred) return fallback().catch(() => { throw error; });
    if (error instanceof SyncRejected && [401, 402, 403].includes(error.status)) return fallback();
    throw error;
  }
}

export async function ozonOrdersToday(connection: MarketplaceConnection, day = dashboardWindow('current').to) {
  return sharedDataset<{ sources: OrderSource[] }>(connection, 'orders', { from: day, to: day, sourceVersion: 4, ...ozonSalesCalendar });
}

async function savedSalesWindow(connection: MarketplaceConnection, from: string, to: string) {
  const ozon = connection.marketplace === 'ozon';
  const { rows } = await pool.query<{ result: string; updated_at: Date; next_attempt_at: Date; state: string }>(`
    SELECT result,updated_at,next_attempt_at,state FROM marketplace_sync_jobs
    WHERE connection_id=$1 AND revision=$2 AND kind='orders' AND result IS NOT NULL AND updated_at IS NOT NULL
      AND CASE WHEN $5 THEN params->>'calendar'='moscow' AND params->>'sourceVersion' IS NULL
        ELSE COALESCE(params->>'sourceVersion','') IN ('','2') END
      AND params->>'from' <= $3 AND params->>'to' >= $4
      AND to_char(updated_at AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD') >= $4
    ORDER BY updated_at DESC LIMIT 15
  `, [connection.id, sellerDatasetRevision(connection), from, to, ozon]);
  const required = ozon ? ['Ozon FBO', 'Ozon FBS', 'Возвраты Ozon'] : ['ВБ'];
  for (const row of rows) {
    const sources = unpackSyncResult<{ sources: OrderSource[] }>(row.result).sources;
    if (!required.every(type => sources.some(source => source.source === type && !source.error))) continue;
    const sync = { state: connection.pausedAt ? 'paused' : row.state, updatedAt: row.updated_at.toISOString(),
      nextAttemptAt: row.next_attempt_at.toISOString(), complete: true,
      stale: Boolean(connection.pausedAt) || row.state !== 'ready' || Date.now() - row.updated_at.getTime() >= datasetTtl('orders') };
    return { sources: sources.map(source => ({ ...source, lines: source.lines.filter(line => line.date >= from && line.date <= to) })), sync };
  }
  return undefined;
}

export async function sharedSalesOrders(connection: MarketplaceConnection, from: string, to: string) {
  const confirmed = await savedSalesWindow(connection, from, to);
  if (confirmed && !confirmed.sync.stale) return confirmed;
  if (connection.marketplace !== 'ozon') {
    try {
      const exact = await sharedDataset<{ sources: OrderSource[] }>(connection, 'orders', { from, to });
      return confirmed && exact.sources.every(source => source.error) ? { ...confirmed, sync: { ...exact.sync, updatedAt: confirmed.sync.updatedAt, stale: true } } : exact;
    } catch (error) {
      if (!confirmed) throw error;
      return { ...confirmed, sync: pendingDatasetStatus(error, confirmed.sync.updatedAt) };
    }
  }
  try {
    return await sharedDataset<{ sources: OrderSource[] }>(connection, 'orders', { from, to, ...ozonSalesCalendar });
  } catch (error) {
    if (confirmed) return { ...confirmed, sync: pendingDatasetStatus(error, confirmed.sync.updatedAt) };
    const records = await overlappingSavedDatasets<{ sources: OrderSource[] }>(connection, 'orders', from, to);
    const saved = records.find(record => !record.params.calendar && record.params.sourceVersion === undefined &&
      record.params.from === from && record.params.to !== undefined && record.params.to >= to);
    if (!saved) throw error;
    return {
      sources: saved.data.sources.map(source => ({
        ...source,
        lines: source.lines.map(line => ({ ...line, date: moscowOrderDate(line) }))
          .filter(line => line.date >= from && line.date <= to),
      })),
      sync: pendingDatasetStatus(error, saved.updatedAt),
    };
  }
}

export type CampaignOrders = { sources: OrderSource[]; savedWindow?: { from: string; to: string } };

export async function sharedWbCampaignOrders(connection: MarketplaceConnection, from: string, to: string): Promise<CampaignOrders & { sync: SyncStatus }> {
  const requested = await sharedDataset<CampaignOrders>(connection, 'orders', { from, to, sourceVersion: 2 }).catch((error: unknown) => {
    if (!(error instanceof SyncDeferred)) throw error;
    return error;
  });
  const current = requested instanceof SyncDeferred ? undefined : requested;
  if (current?.sources.some(source => source.source === 'ВБ' && !source.error)) return current;
  if (current && !['queued', 'running', 'waiting'].includes(current.sync.state)) return current;

  const saved = await pool.query<{ id: string; from: string; to: string; updatedAt: string }>(`
    SELECT id,GREATEST(params->>'from',$3) AS "from",
      LEAST(params->>'to',$4,to_char((updated_at AT TIME ZONE 'Europe/Moscow')::date-1,'YYYY-MM-DD')) AS "to",
      updated_at::text AS "updatedAt"
    FROM marketplace_sync_jobs
    WHERE connection_id=$1 AND revision=$2 AND kind='orders' AND result IS NOT NULL AND updated_at IS NOT NULL
      AND COALESCE(params->>'sourceVersion','') IN ('','2') AND params->>'from' <= $4 AND params->>'to' >= $3
    ORDER BY updated_at DESC LIMIT 20
  `, [connection.id, revisionOf(connection.credentialsCiphertext), from, to]);
  const candidates = saved.rows.filter(row => row.from <= row.to)
    .sort((a, b) => (Date.parse(b.to) - Date.parse(b.from)) - (Date.parse(a.to) - Date.parse(a.from)));
  for (const row of candidates) {
    const { rows: [stored] } = await pool.query<{ result: string | null; updatedAt: Date }>(
      'SELECT result,updated_at AS "updatedAt" FROM marketplace_sync_jobs WHERE id=$1 AND updated_at=$2::timestamptz',
      [row.id, row.updatedAt],
    );
    if (!stored?.result) continue;
    const source = unpackSyncResult<CampaignOrders>(stored.result).sources.find(source => source.source === 'ВБ' && !source.error);
    if (!source) continue;
    const sync = requested instanceof SyncDeferred ? pendingDatasetStatus(requested) : requested.sync;
    return {
      sources: [{ ...source, lines: source.lines.filter(line => line.date >= row.from && line.date <= row.to) }],
      savedWindow: { from: row.from, to: row.to },
      sync: { ...sync, stale: true, updatedAt: stored.updatedAt.toISOString(),
        issue: requested instanceof SyncDeferred ? requested.message.split('Данные загружаются в фоне.')[0]?.trim() : sync.issue },
    };
  }
  if (requested instanceof SyncDeferred) throw requested;
  return requested;
}

async function savedOzonPostingsForDay(connection: MarketplaceConnection, day: string) {
  // Older reports used UTC+5, so the last two hours of a Moscow day may
  // have been saved in the following report.
  const next = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
  const records = await overlappingSavedDatasets<{ sources: OrderSource[] }>(connection, 'orders', day, next);
  const covers = (params: Params, date: string) => !!params.from && !!params.to && params.from <= date && params.to >= date;
  const sources = (['Ozon FBO', 'Ozon FBS'] as const).flatMap(source => {
    const find = (date: string, calendar?: 'moscow') => records
      .filter(record => record.params.calendar === calendar && covers(record.params, date))
      .flatMap(record => record.data.sources).find(item => item.source === source && !item.error);
    const current = find(day, 'moscow');
    if (current) return [current];
    return [day, next].flatMap(date => {
      const previous = find(date);
      return previous ? [{ ...previous, lines: previous.lines.filter(line => line.date === date) }] : [];
    });
  });
  return {
    confirmed: orderUnitsByDay(sources, 'ozon', day, day, undefined, true).totals.get(day),
    updatedAt: records[0]?.updatedAt,
  };
}

export async function sharedSnapshot(connection: MarketplaceConnection, from: string, to: string) {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const rollingFrom = new Date(Date.parse(today) - 89 * 86400000).toISOString().slice(0,10);
  // Ozon's day rows can serve every section/filter from the same 90-day feed.
  // WB funnel totals are period-specific; only its raw sales feed is shared.
  const range = from >= rollingFrom ? { from: rollingFrom, to: today } : { from, to: to < today ? to : today };
  if (connection.marketplace === 'wildberries') {
    return sharedWildberriesSnapshot(connection, from, to);
  }
  const oldestBuyout=new Date(Date.parse(today)-31*86400000).toISOString().slice(0,10);
  const localToday = dashboardWindow('current', now).to;
  const localYesterday = new Date(Date.parse(localToday) - 86400000).toISOString().slice(0, 10);
  const showToday = localToday >= from && localToday <= to;
  const showYesterday = localYesterday >= from && localYesterday <= to;
  const [analytic,buyouts,subscription,postings]=await Promise.allSettled([
    sharedDataset<MarketplaceSnapshot>(connection,'snapshot',range),
    sharedDataset<OzonBuyouts>(connection,'buyouts',{from:oldestBuyout,to:today}),
    sharedDataset<OzonSubscription>(connection,'subscription',{}),
    showToday ? ozonOrdersToday(connection, localToday) : undefined,
  ]);
  const savedAnalytic = analytic.status === 'rejected'
    ? (await overlappingSavedDatasets<MarketplaceSnapshot>(connection, 'snapshot', from, to))
      .find(saved => saved.data.metricSchemaVersion === 2 && [...saved.data.daily.keys()].some(date => date >= from && date <= to))
    : undefined;
  const operational = postings.status === 'fulfilled' ? postings.value : undefined;
  const [savedToday, savedYesterday] = await Promise.all([
    showToday && (!operational || operational.sync.stale) ? savedOzonPostingsForDay(connection, localToday) : undefined,
    showYesterday ? savedOzonPostingsForDay(connection, localYesterday) : undefined,
  ]);
  const orderStats = operational && orderUnitsByDay(operational.sources, 'ozon', localToday, localToday);
  const openDayOrders = savedToday?.confirmed ?? orderStats?.totals.get(localToday);
  const closedDayOrders = savedYesterday?.confirmed;
  const complete = Boolean(operational && !operational.sync.stale && orderStats?.complete);
  if(analytic.status==='rejected' && !savedAnalytic && !operational && !openDayOrders && !closedDayOrders && buyouts.status==='rejected' && subscription.status==='rejected')throw analytic.reason;
  const snapshot=analytic.status==='fulfilled' ? analytic.value : savedAnalytic ? {
    ...savedAnalytic.data,
    sync: pendingDatasetStatus(analytic.reason, savedAnalytic.updatedAt),
  } : {
    daily:new Map(),funnel:{orders:0,units:0,views:0,cartAdds:0},
    unavailable:{orders:'Аналитика заказов Ozon загружается.',revenue:'Аналитика сумм Ozon загружается.',views:'Аналитика просмотров Ozon загружается.',carts:'Аналитика корзин Ozon загружается.'},
    sync: pendingDatasetStatus(analytic.status === 'rejected' ? analytic.reason : undefined, savedToday?.updatedAt ?? operational?.sync.updatedAt ?? savedYesterday?.updatedAt),
  } as MarketplaceSnapshot & {sync:SyncStatus};
  snapshot.subscription=subscription.status==='fulfilled' ? subscription.value : {type:'UNKNOWN',label:subscription.reason instanceof SyncDeferred?'Тариф уточняется':'Не удалось определить тариф',isPremium:null,advancedAnalytics:null,checkedAt:null};
  const projected=projectOzonPeriod(snapshot,from,to);
  snapshot.daily=projected.daily;snapshot.unavailable=projected.unavailable;
  let missingBuyouts=false;
  for(let stamp=Date.parse(from);stamp<=Date.parse(to);stamp+=86400000){
    const date=new Date(stamp).toISOString().slice(0,10);
    const point=snapshot.daily.get(date)??{date,revenue:0,orders:0,units:0,views:0,cartAdds:0,missing:{views:Boolean(savedAnalytic||snapshot.unavailable?.views),carts:Boolean(savedAnalytic||snapshot.unavailable?.carts),orders:Boolean(savedAnalytic||snapshot.unavailable?.orders),revenue:Boolean(savedAnalytic||snapshot.unavailable?.revenue)}};
    const dayOpen = date === localToday;
    const confirmed = dayOpen ? openDayOrders : date === localYesterday ? closedDayOrders : undefined;
    if ((dayOpen || confirmed) && applyOzonPostings(point, confirmed, {
      dayOpen, complete, analyticPresent: snapshot.daily.has(date), analyticStale: snapshot.sync.stale,
    })) {
      (snapshot.operationalOrdersDays ??= []).push(date);
    }
    const realization=buyouts.status==='fulfilled'?buyouts.value.daily.get(date):undefined;
    point.boughtUnits=realization?.units??null;point.boughtAmount=realization?.amount??null;
    if(!realization)missingBuyouts=true;
    snapshot.daily.set(date,point);
  }
  if (savedAnalytic && analytic.status === 'rejected') {
    snapshot.unavailable ??= {};
    const reason = analytic.reason instanceof SyncDeferred ? analytic.reason.message : 'Аналитика заказов Ozon пока недоступна.';
    snapshot.unavailable.orders ??= reason;
    snapshot.unavailable.revenue ??= reason;
  }
  if(missingBuyouts){
    snapshot.unavailable??={};
    const error=buyouts.status==='rejected'?buyouts.reason:null;
    snapshot.unavailable.buyouts=error instanceof SyncRejected && error.status===403
      ? error.reason==='subscription' ? error.message : 'Ежедневный отчёт выкупов Ozon недоступен (403). Метод требует Premium Plus/Pro и прав API «Финансы».'
      : error instanceof Error ? `Выкупы Ozon: ${error.message}` : 'Ежедневные выкупы Ozon доступны через API за последние 32 календарных дня.';
  }
  const knownSubscription=subscription.status==='fulfilled'&&!subscription.value.sync.stale ? subscription.value : undefined;
  for(const field of ['views','carts'] as const){
    if(snapshot.unavailable?.[field])snapshot.unavailable[field]=metricAccessReason(knownSubscription,snapshot.unavailable[field]);
  }
  if(snapshot.unavailable?.buyouts){
    const error=buyouts.status==='rejected'?buyouts.reason:null;
    snapshot.unavailable.buyouts=metricAccessReason(knownSubscription,snapshot.unavailable.buyouts,error instanceof SyncRejected&&error.reason==='subscription');
  }
  snapshot.funnel = [...snapshot.daily.values()].reduce((total, point) => ({
    orders: total.orders+point.orders, units: total.units+(point.boughtUnits??0),
    views: total.views+point.views, cartAdds: total.cartAdds+point.cartAdds,
  }), { orders: 0, units: 0, views: 0, cartAdds: 0 });
  return snapshot;
}

async function sharedWildberriesSnapshot(connection: MarketplaceConnection, from: string, to: string) {
  let snapshot: (MarketplaceSnapshot & { sync: SyncStatus }) | undefined;
  let deferred: SyncDeferred | undefined;
  let sourceError: unknown;
  try {
    snapshot = await sharedDataset<MarketplaceSnapshot>(connection, 'snapshot', { from, to });
  } catch (error) {
    sourceError = error;
    if (error instanceof SyncDeferred) deferred = error;
  }
  const dates: string[] = [];
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86400000) {
    dates.push(new Date(day).toISOString().slice(0, 10));
  }
  const missingDates = new Set(dates.filter(date => {
    const point = snapshot?.daily.get(date);
    return !snapshot?.wbDailyFunnel || !point || point.missing?.orders || point.missing?.views || point.missing?.carts;
  }));
  // A finished day remains useful even after its query cache expires.
  // Keep the pending job and its provider budget intact while serving those days.
  const { rows } = !missingDates.size ? { rows: [] } : await pool.query(`SELECT result,partial_result,updated_at FROM marketplace_sync_jobs
    WHERE connection_id=$1 AND revision=$2 AND kind='snapshot'
    AND params->>'from' <= $4 AND params->>'to' >= $3
    AND (result IS NOT NULL OR partial_result IS NOT NULL)
    ORDER BY generation DESC,updated_at DESC NULLS LAST LIMIT 32`,
    [connection.id, revisionOf(connection.credentialsCiphertext), from, to]);
  let savedAt: string | null = null;
  let reused = false;
  const legacyDays: [string, DayFunnel][] = [];
  for (const row of rows) {
    for (const stored of [row.partial_result, row.result]) {
      if (!stored || !missingDates.size) continue;
      const prior = unpackSyncResult<MarketplaceSnapshot>(stored);
      if (!prior.wbDailyFunnel) continue;
      for (const date of missingDates) {
        const point = prior.daily.get(date);
        if (!point || point.missing?.orders || point.missing?.views || point.missing?.carts) continue;
        missingDates.delete(date);
        const existing = snapshot?.daily.get(date);
        if (!snapshot) {
          const reason = deferred?.message ?? 'Данные ВБ обновляются.';
          snapshot = {
            daily: new Map(), funnel: { orders: 0, units: 0, views: 0, cartAdds: 0 },
            unavailable: { funnel: reason, sales: 'Данные продаж ВБ пока загружаются.' },
            sync: { state: 'waiting', stale: true, updatedAt: null, nextAttemptAt: new Date(deferred?.retryAt ?? Date.now()).toISOString() },
          };
        }
        savedAt ??= row.updated_at?.toISOString() ?? null;
        snapshot.daily.set(date, {
          date, revenue: existing?.revenue ?? 0, units: existing?.units ?? 0,
          views: point.views,
          cartAdds: point.cartAdds,
          orders: point.orders,
          orderAmount: point.orderAmount ?? null,
        });
        legacyDays.push([date, { views: point.views, cartAdds: point.cartAdds, orders: point.orders, orderAmount: point.orderAmount ?? null }]);
        reused = true;
      }
    }
  }
  if (legacyDays.length && savedAt) await storeWbDays(connection, legacyDays, new Date(savedAt));
  const { days: daily, weekPending } = await getWbDays(connection, dates);
  for (const row of daily) {
    if (!row.result) continue;
    if (!snapshot) {
      snapshot = {
        daily: new Map(), funnel: { orders: 0, units: 0, views: 0, cartAdds: 0 },
        unavailable: { funnel: deferred?.message, sales: 'Данные продаж ВБ пока загружаются.' },
        sync: { state: 'waiting', stale: true, updatedAt: null, nextAttemptAt: new Date(deferred?.retryAt ?? Date.now()).toISOString() },
      };
    }
    const day = unpackSyncResult<DayFunnel>(row.result);
    const existing = snapshot.daily.get(row.date);
    snapshot.daily.set(row.date, { ...existing, date: row.date, revenue: existing?.revenue ?? 0, units: existing?.units ?? 0, ...day, missing: {} });
    savedAt ??= row.updated_at?.toISOString() ?? null;
    missingDates.delete(row.date);
    reused = true;
  }
  if (!snapshot) throw sourceError ?? new Error('ВБ: данные по этому периоду недоступны.');
  if (reused) {
    if (!snapshot.wbDailyFunnel) {
      for (const point of snapshot.daily.values()) {
        if (point.orderAmount === undefined) point.missing = { views: true, carts: true, orders: true };
      }
      snapshot.wbDailyFunnel = true;
    }
    snapshot.sync.updatedAt ??= savedAt;
  }
  if (dates.length && !missingDates.size && snapshot.unavailable?.funnel) {
    const complete = dates.map(date => snapshot!.daily.get(date)!);
    snapshot.funnel.orders = complete.reduce((total, day) => total + day.orders, 0);
    snapshot.funnel.views = complete.reduce((total, day) => total + day.views, 0);
    snapshot.funnel.cartAdds = complete.reduce((total, day) => total + day.cartAdds, 0);
    snapshot.orderAmount = complete.every(day => typeof day.orderAmount === 'number')
      ? complete.reduce((total, day) => total + day.orderAmount!, 0) : null;
    delete snapshot.unavailable.funnel;
    delete snapshot.unavailable.funnelDays;
  }
  if (missingDates.size && (daily.length || weekPending)) {
    const waiting = daily.filter(row => missingDates.has(row.date) && ['queued','waiting','running'].includes(row.state))
      .sort((a, b) => a.next_attempt_at.getTime() - b.next_attempt_at.getTime())[0];
    const retryAt = Math.min(waiting?.next_attempt_at.getTime() ?? Infinity, weekPending?.retryAt ?? Infinity);
    snapshot.unavailable ??= {};
    if (Number.isFinite(retryAt)) {
      const pending = new SyncDeferred(Math.max(Date.now() + 5000, retryAt), 'budget', 'ВБ: догружаем дневную воронку.');
      snapshot.unavailable.funnelDays = pending.message;
      snapshot.sync = { ...snapshot.sync, stale: true, nextAttemptAt: new Date(pending.retryAt).toISOString() };
    } else {
      snapshot.unavailable.funnelDays = daily.find(row => missingDates.has(row.date) && row.state === 'blocked')?.last_error
        ?? snapshot.unavailable.funnelDays;
    }
  }
  return snapshot;
}

export async function ensureMarketplaceSyncSchema(): Promise<void> {
  await pool.query(`
    ${sellerNotificationEventSchema}
    ALTER TABLE marketplace_connections ADD COLUMN IF NOT EXISTS seller_revision text;
    ALTER TABLE marketplace_connections ADD COLUMN IF NOT EXISTS paused_at timestamptz;
    CREATE TABLE IF NOT EXISTS marketplace_sync_jobs (
      id text PRIMARY KEY, connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      revision text NOT NULL, kind text NOT NULL, params jsonb NOT NULL,
      state text NOT NULL DEFAULT 'queued', result text, partial_result text,
      generation timestamptz NOT NULL DEFAULT now(), updated_at timestamptz,
      next_attempt_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, lease_token text,
      failures integer NOT NULL DEFAULT 0, last_error text, last_problem text, accessed_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS marketplace_sync_due ON marketplace_sync_jobs(next_attempt_at) WHERE state IN ('queued','waiting','running');
    CREATE TABLE IF NOT EXISTS marketplace_sync_health_days (
      day date NOT NULL, connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      kind text NOT NULL, completed integer NOT NULL DEFAULT 0, incomplete integer NOT NULL DEFAULT 0,
      PRIMARY KEY (day, connection_id, kind)
    );
    CREATE TABLE IF NOT EXISTS marketplace_sync_pages (
      id text PRIMARY KEY, connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      revision text NOT NULL, payload text NOT NULL, status integer NOT NULL,
      fetched_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS marketplace_sync_budgets (
      id text PRIMARY KEY, next_allowed_at timestamptz NOT NULL DEFAULT now(),request_day text,request_count integer NOT NULL DEFAULT 0
    );
  `);
  await pool.query('ALTER TABLE marketplace_sync_jobs ADD COLUMN IF NOT EXISTS last_problem text');
  await pool.query('ALTER TABLE marketplace_sync_jobs ADD COLUMN IF NOT EXISTS result_count integer');
  await pool.query('ALTER TABLE marketplace_sync_jobs ADD COLUMN IF NOT EXISTS completed_at timestamptz');
  await pool.query("DELETE FROM marketplace_sync_health_days WHERE day < (now() AT TIME ZONE 'Europe/Moscow')::date - 30");
  await pool.query('ALTER TABLE marketplace_sync_budgets ADD COLUMN IF NOT EXISTS request_day text; ALTER TABLE marketplace_sync_budgets ADD COLUMN IF NOT EXISTS request_count integer NOT NULL DEFAULT 0');
  // Upgrade old generic Ozon parser failures once; safe HTTP errors below get
  // explicit codes and are never automatically reset by this migration.
  await pool.query(`UPDATE marketplace_sync_jobs j SET state='queued',next_attempt_at=now(),last_error=NULL
    FROM marketplace_connections c WHERE j.connection_id=c.id AND c.marketplace='ozon'
    AND j.kind='snapshot' AND j.state='blocked'
    AND j.last_error='Площадка отклонила загрузку или вернула неподдерживаемые данные.'`);
  await pool.query(`UPDATE marketplace_sync_jobs j SET state='queued',next_attempt_at=now(),params=params||'{"sourceVersion":3}'::jsonb
    FROM marketplace_connections c WHERE j.connection_id=c.id AND c.marketplace='ozon'
    AND j.kind='snapshot' AND (j.params->>'sourceVersion') IS DISTINCT FROM '3'`);
  // Reprocess empty WB returns reports rejected by the old parser.
  await pool.query(`UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now(),generation=now(),last_error=NULL,failures=0
    WHERE kind='inventory' AND params->>'inventorySource'='wb-pvz-returns' AND state='blocked'
      AND last_error='Не удалось обработать ответ площадки.'`);
  // The previous worker rejected this read endpoint before sending the request.
  // Requeue only current, previously blocked reports without resetting the WB budget.
  await pool.query(`UPDATE marketplace_sync_jobs j
    SET state='queued',next_attempt_at=now(),generation=now(),last_error=NULL,last_problem=NULL,failures=0,
        params=j.params||'{"sourceVersion":2}'::jsonb
    FROM marketplace_connections c WHERE j.connection_id=c.id AND c.marketplace='wildberries' AND c.paused_at IS NULL
      AND j.kind='wb-campaign-funnel' AND j.state='blocked' AND j.result IS NULL
      AND j.last_error='Не удалось обработать ответ площадки.'
      AND j.params->>'to'=to_char(now() AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD')
      AND (j.params->>'sourceVersion') IS DISTINCT FROM '2'`);
  // Shorten waits caused by the old network retry policy for this read-only view.
  await pool.query(`UPDATE marketplace_sync_jobs SET next_attempt_at=LEAST(next_attempt_at, now()+interval '1 minute')
    WHERE kind='inventory' AND params->>'inventorySource'='ozon-pvz-returns' AND state='waiting'
      AND last_error LIKE 'Ozon: площадка не ответила.%'`);
  // Rebuild derived results from retained raw pages; do not reset provider budgets.
  await pool.query(`UPDATE marketplace_sync_jobs j SET state='queued',next_attempt_at=now(),params=params||'{"sourceVersion":5}'::jsonb
    FROM marketplace_connections c WHERE j.connection_id=c.id AND
    (c.marketplace='wildberries' AND j.kind='snapshot')
    AND (j.params->>'sourceVersion') IS DISTINCT FROM '5'`);
  await pool.query(`UPDATE marketplace_sync_jobs j SET
    state=CASE WHEN j.state='ready' THEN 'queued' ELSE j.state END,
    next_attempt_at=CASE WHEN j.state='ready' THEN now() ELSE j.next_attempt_at END,
    params=params||'{"sourceVersion":9}'::jsonb
    FROM marketplace_connections c WHERE j.connection_id=c.id AND c.marketplace='ozon' AND j.kind='finance'
    AND (j.params->>'sourceVersion') IS DISTINCT FROM '9'`);
  await repairLegacyWbFinanceCooldown();
}

async function repairLegacyWbFinanceCooldown() {
  const { rows } = await pool.query<Pick<MarketplaceConnection, 'id' | 'companyId' | 'marketplace' | 'credentialsCiphertext'>
    & { revision: string; failedRetryAt: Date }>(`
    SELECT c.id,c.company_id AS "companyId",c.marketplace,c.credentials_ciphertext AS "credentialsCiphertext",
      j.revision,j.next_attempt_at AS "failedRetryAt"
    FROM marketplace_sync_jobs j
    JOIN marketplace_connections c ON c.id=j.connection_id AND c.marketplace='wildberries'
    WHERE j.kind='finance' AND j.state='blocked' AND j.last_error='Площадка отклонила запрос (HTTP 400).'
      AND j.next_attempt_at>now()-interval '119 hours'
  `);
  for (const connection of rows) {
    if (connection.revision !== revisionOf(connection.credentialsCiphertext)) continue;
    let budget: string;
    try { budget = hash(`${budgetScope(connection)}:wb:finance`); }
    catch { continue; }
    // The old worker stored the HTTP 400 job at failure + 1h and extended
    // the shared budget to failure + 120h. Only repair that paired interval.
    await pool.query(`
      WITH repaired AS (
        UPDATE marketplace_sync_budgets
        SET next_allowed_at=next_allowed_at-interval '108 hours'
        WHERE id=$1 AND next_allowed_at>now()
          AND next_allowed_at BETWEEN $4::timestamptz+interval '119 hours'-interval '10 seconds'
                                  AND $4::timestamptz+interval '119 hours'
        RETURNING next_allowed_at AS due
      )
      UPDATE marketplace_sync_jobs j SET next_attempt_at=GREATEST(now(),repaired.due),last_error=NULL
      FROM repaired
      WHERE j.connection_id=$2 AND j.revision=$3 AND j.kind='finance' AND j.state='waiting'
        AND j.next_attempt_at BETWEEN repaired.due+interval '108 hours'-interval '1 second'
                                  AND repaired.due+interval '108 hours'+interval '1 second'
    `, [budget, connection.id, connection.revision, connection.failedRetryAt]);
  }
}

// Callers MUST select the connection through their existing company/store ACL first.
// Neither user roles nor mutable lastSyncAt are part of a provider dataset identity.
export async function sharedDataset<T>(connection: MarketplaceConnection, kind: DatasetKind, params: Params): Promise<T & { sync: SyncStatus }> {
  const revision = datasetRevision(connection, kind);
  const id = jobId(connection, revision, kind, params);
  const ttl = datasetTtl(kind, params);
  const { rows } = await pool.query(`
    INSERT INTO marketplace_sync_jobs(id,connection_id,revision,kind,params) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(id) DO UPDATE SET accessed_at=now(),
      state=CASE WHEN NOT $6::boolean AND marketplace_sync_jobs.state='ready' AND marketplace_sync_jobs.next_attempt_at<=now() THEN 'queued' ELSE marketplace_sync_jobs.state END,
      generation=CASE WHEN NOT $6::boolean AND marketplace_sync_jobs.state='ready' AND marketplace_sync_jobs.next_attempt_at<=now() THEN now() ELSE marketplace_sync_jobs.generation END
    RETURNING state,result,partial_result,updated_at,next_attempt_at,last_error,params->>'sourceVersion' AS source_version`, [id, connection.id, revision, kind, connection.marketplace==='ozon' && kind==='snapshot'?{...params,sourceVersion:3}:params, Boolean(connection.pausedAt)]);
  const row = rows[0];
  if (!connection.pausedAt && connection.marketplace === 'ozon' && kind === 'campaign-details' && params.campaignMode === 'products'
      && row.state === 'blocked' && row.source_version !== '3' && row.last_error === 'Не удалось обработать ответ площадки.') {
    await pool.query(`UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now(),generation=now(),
      last_error=NULL,last_problem=NULL,failures=0,params=params||'{"sourceVersion":3}'::jsonb
      WHERE id=$1 AND state='blocked' AND (params->>'sourceVersion') IS DISTINCT FROM '3'`, [id]);
    row.state = 'queued';
    row.next_attempt_at = new Date();
    row.last_error = 'Обновляем сохранённый состав кампании Ozon.';
  }
  const value = row.result ?? row.partial_result;
  if (connection.pausedAt && !value) throw new Error(pausedMessage);
  if (!value) {
    if(connection.marketplace==='wildberries'&&kind==='snapshot'&&row.state==='blocked'&&row.last_error==='ВБ: в воронке отсутствуют обязательные показатели.'){
      await pool.query("UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now() WHERE id=$1 AND state='blocked'",[id]);
      throw new SyncDeferred(Date.now()+5000,'budget','Повторно обрабатываем сохранённый ответ ВБ.');
    }
    if(row.last_error==='Ozon: данные не загружены из-за ограничения подписки. Требуется Premium Plus или Premium Pro.')throw new SyncRejected(403,'subscription');
    if (row.state === 'blocked' || (kind === 'ozon-inbox-access' || kind === 'ozon-inbox-entries') && params.inboxTab === 'reviews' && /^Площадка отклонила запрос \(HTTP (402|403)\)/.test(row.last_error ?? '')) {
      const rejection = /^Площадка отклонила запрос \(HTTP (\d{3})\)\. ?(.*)$/.exec(row.last_error ?? '');
      if (rejection) throw new SyncRejected(Number(rejection[1]), 'other', rejection[2]);
      if(row.last_error==='Ozon: данные не загружены из-за ограничения подписки. Требуется Premium Plus или Premium Pro.')throw new SyncRejected(403,'subscription');
      throw new Error(row.last_error??'Не удалось завершить выгрузку: нужна проверка ответа площадки и прав ключа.');
    }
    const detail=row.last_error?.split('Данные загружаются в фоне.')[0].trim();
    throw new SyncDeferred(Math.max(Date.now() + 5000, new Date(row.next_attempt_at).getTime()),'budget',detail);
  }
  const result = unpackSyncResult<T>(value);
  // During a zero-downtime rollout an older worker may finish a migrated job.
  // Validate the derived shape as well as params so those old results cannot
  // stay 'ready' until the next 12-hour finance refresh.
  const shape=result as Record<string,unknown>;
  const outdated=connection.marketplace==='ozon'&&kind==='finance'&&shape.dashboardVersion!==ozonFinanceDashboardVersion
    || connection.marketplace==='wildberries'&&kind==='finance'&&shape.dashboardVersion!==3
    || kind==='promotion'&&shape.campaignReportVersion!==3
    ||connection.marketplace==='wildberries'&&kind==='snapshot'&&shape.funnel&&!shape.wbDailyFunnel;
  if(outdated&&row.state==='ready'&&!connection.pausedAt){
    await pool.query("UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now() WHERE id=$1 AND state='ready'",[id]);
    row.state='queued';row.next_attempt_at=new Date();
  }
  return Object.assign(result as object, { sync: {
    state: connection.pausedAt ? 'paused' : row.state, updatedAt: row.updated_at?.toISOString() ?? null,
    ...(kind === 'orders' ? { complete: row.result !== null } : {}),
    nextAttemptAt: new Date(row.next_attempt_at).toISOString(),
    issue: connection.pausedAt ? pausedMessage : row.last_error?.split('Данные загружаются в фоне.')[0].trim() || undefined,
    stale: Boolean(connection.pausedAt) || row.state !== 'ready' || !row.updated_at || Date.now() - row.updated_at.getTime() > ttl,
  } }) as T & { sync: SyncStatus };
}

function budgetScope(connection: Pick<MarketplaceConnection, 'companyId' | 'marketplace' | 'credentialsCiphertext'>): string {
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  if (connection.marketplace === 'ozon') return hash(`ozon:${credentials.clientId}`);
  // Local JWT parsing selects a budget identity only; it never grants access.
  // Unknown identity deliberately shares one conservative company-wide budget.
  try {
    const claims = JSON.parse(Buffer.from((credentials.apiKey ?? '').split('.')[1] ?? '', 'base64url').toString());
    const seller = claims.sid ?? claims.sellerId;
    if (typeof seller === 'string' && seller) return hash(`wb:basic:${seller}`);
  } catch { /* opaque tokens use the company-wide fallback */ }
  return hash(`wb:basic:company:${connection.companyId}`);
}

async function reserveBudget(id: string, interval: number, dailyLimit?:number): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('INSERT INTO marketplace_sync_budgets(id) VALUES($1) ON CONFLICT DO NOTHING', [id]);
    const { rows } = await client.query("SELECT *,now() AS clock,to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD') AS today FROM marketplace_sync_budgets WHERE id=$1 FOR UPDATE", [id]);
    const next = rows[0].next_allowed_at.getTime();
    if (next > rows[0].clock.getTime()) throw new SyncDeferred(next);
    if(dailyLimit && rows[0].request_day===rows[0].today && rows[0].request_count>=dailyLimit)throw new SyncDeferred(Date.parse(rows[0].today)+86400000);
    if(dailyLimit)await client.query('UPDATE marketplace_sync_budgets SET request_count=CASE WHEN request_day=$2 THEN request_count+1 ELSE 1 END,request_day=$2 WHERE id=$1',[id,rows[0].today]);
    await client.query("UPDATE marketplace_sync_budgets SET next_allowed_at=now()+$2*interval '1 millisecond' WHERE id=$1", [id, interval]);
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}

export async function reserveMarketplaceRequest(connection: MarketplaceConnection, url: string) {
  const { rows: [availability] } = await pool.query<{ paused_at: Date | null }>("SELECT paused_at FROM marketplace_connections WHERE id=$1", [connection.id]);
  if (availability?.paused_at) throw new SyncDeferred(Date.now() + 60_000, 'budget', pausedMessage);
  const { group, interval } = syncPolicy(url);
  const id = hash(`${budgetScope(connection)}:${group}`);
  await reserveBudget(id, interval);
  return async (headers: Headers) => {
    const until = retryAtFromHeaders(headers, Date.now(), interval);
    await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=GREATEST(next_allowed_at,$2) WHERE id=$1", [id, new Date(until)]);
    return until;
  };
}

export async function queueSellerStockRefresh(connection: MarketplaceConnection) {
  await pool.query(`
    UPDATE marketplace_sync_jobs
    SET state='queued',next_attempt_at=now(),generation=now(),last_error=NULL
    WHERE connection_id=$1 AND revision=$2 AND kind='inventory' AND params->>'inventorySource'='seller-stock'
      AND state IN ('ready','queued','waiting')
  `, [connection.id, sellerDatasetRevision(connection)]);
}

export async function queueCatalogRefresh(connection: MarketplaceConnection) {
  await pool.query(`
    UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now(),generation=now()
    WHERE connection_id=$1 AND revision=$2 AND kind='catalog' AND state IN ('ready','queued','waiting')
  `, [connection.id, sellerDatasetRevision(connection)]);
}

export async function queueSellerActionsRefresh(connection: MarketplaceConnection) {
  await pool.query(`
    UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now(),generation=now(),last_error=NULL
    WHERE connection_id=$1 AND revision=$2 AND kind='ozon-seller-actions' AND state IN ('ready','queued','waiting')
  `, [connection.id, sellerDatasetRevision(connection)]);
}

export async function queueCampaignRefresh(connection: MarketplaceConnection, scope: 'all' | 'status' = 'all') {
  await pool.query(`
    UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now(),generation=now(),last_error=NULL
    WHERE connection_id=$1 AND revision=$2 AND (kind='promotion' OR ($3::boolean AND kind='campaign-details'))
      AND state IN ('ready','queued','waiting')
  `, [connection.id, revisionOf(connection.credentialsCiphertext), scope === 'all']);
}

export async function queueWbClusterRefresh(connection: MarketplaceConnection, campaignId: string, sku: string) {
  await pool.query(`
    UPDATE marketplace_sync_jobs
    SET state='queued',next_attempt_at=now(),generation=now(),last_error=NULL
    WHERE connection_id=$1 AND revision=$2 AND kind='wb-cluster-settings'
      AND params->>'campaignId'=$3 AND params->>'sku'=$4 AND state IN ('ready','queued','waiting')
  `, [connection.id, revisionOf(connection.credentialsCiphertext), campaignId, sku]);
}

export async function queueActionProductsRefresh(connection: MarketplaceConnection, actionId: number) {
  await pool.query(`
    UPDATE marketplace_sync_jobs
    SET state='queued',next_attempt_at=now(),generation=now(),last_error=NULL
    WHERE connection_id=$1 AND revision=$2 AND kind='action-products' AND params->>'actionId'=$3
      AND state IN ('ready','queued','waiting')
  `, [connection.id, sellerDatasetRevision(connection), String(actionId)]);
}

async function pageFetch(job: Job, connection: MarketplaceConnection, url: string, init: RequestInit): Promise<Response> {
  assertReplaySafe(url, init.method ?? 'GET');
  const policy = syncPolicy(url);
  const path = new URL(url).pathname;
  const csv = path === '/api/client/statistics/daily';
  const ozonCampaignProducts = job.kind === 'campaign-details' && connection.marketplace === 'ozon' && path.endsWith('/v2/products');
  const responseHeaders = { 'Content-Type': csv ? 'text/csv; charset=utf-8' : 'application/json' };
  const sourceLabel:Record<string,string>={'wb:funnel':'ВБ — воронка','wb:sales':'ВБ — продажи','wb:finance':'ВБ — финансовый отчёт','wb:prices':'ВБ — цены','ozon:analytics':'Ozon — аналитика','ozon:subscription':'Ozon — тариф'};
  const source=sourceLabel[policy.group]??(connection.marketplace==='ozon'?'Ozon':'ВБ');
  const pageId = hash(`${connection.companyId}:${connection.id}:${job.revision}:${init.method ?? 'GET'}:${url}:${path === '/api/analytics/v1/order-feed' ? 'json:' : ''}${String(init.body ?? '')}`);
  const wbDelivery = job.kind === 'inventory' && wbDeliverySources.some(source => source === job.params.inventorySource);
  const ozonReviewRead = (job.kind === 'ozon-inbox-access' || job.kind === 'ozon-inbox-entries') && job.params.inboxTab === 'reviews';
  const refreshByGeneration = ozonReviewRead
    || job.kind === 'ozon-seller-actions' || job.kind === 'campaign-details' || job.kind === 'wb-cluster-settings'
    || (job.kind === 'promotion' && (path === '/api/client/campaign' || path === '/api/advert/v3/adverts'))
    || wbDelivery || job.kind === 'quality'
    || (job.kind === 'inventory' && job.params.inventorySource === 'seller-stock'
    && (path.endsWith('/seller-warehouses') || path === '/v2/product/info/stocks-by-warehouse/fbs'));
  const cached = await pool.query(`
    SELECT payload,status,fetched_at FROM marketplace_sync_pages
    WHERE id=$1 AND (expires_at>now() OR (status<400 AND fetched_at>=$2))
      AND (NOT $3 OR status>=400 OR fetched_at>=$2)
      AND (NOT $4 OR status>=400 OR expires_at>now())
      AND ($5::integer IS NULL OR status>=400 OR fetched_at>=now()-$5*interval '1 millisecond' OR fetched_at>=$2)
      AND (NOT $6::boolean OR status<400 OR fetched_at>now()-interval '20 minutes')
  `, [pageId, job.generation, refreshByGeneration, policy.ttl === 0, path === '/v4/product/info/stocks' ||
      (job.kind === 'orders' && job.params.sourceVersion === 4) ? policy.ttl : null, ozonReviewRead]);
  if (cached.rows[0]) {
    if (cached.rows[0].status >= 400) {
      const error = JSON.parse(cached.rows[0].payload);
      throw new SyncRejected(cached.rows[0].status, error.reason === 'subscription' ? 'subscription' : 'other', error.diagnostic);
    }
    syncContext.getStore()?.sourceTimes?.push(cached.rows[0].fetched_at.getTime());
    return new Response(cached.rows[0].status === 204 ? null : cached.rows[0].payload, {
      status: cached.rows[0].status,
      headers: { ...responseHeaders, 'x-navigator-fetched-at': cached.rows[0].fetched_at.toISOString() },
    });
  }
  const { rows: [availability] } = await pool.query<{ paused_at: Date | null }>("SELECT paused_at FROM marketplace_connections WHERE id=$1", [connection.id]);
  if (availability?.paused_at) throw new SyncDeferred(Date.now() + 60_000, 'budget', pausedMessage);
  const scope = budgetScope(connection);
  const budget = hash(`${scope}:${policy.group}`);
  try {await reserveBudget(budget, policy.interval,policy.group==='ozon:analytics'?50:undefined);}
  catch (error) {
    if (!(error instanceof SyncDeferred)) throw error;
    const shared = policy.group === 'wb:finance' && scope === hash(`wb:basic:company:${connection.companyId}`);
    throw new SyncDeferred(error.retryAt, 'budget', `${source}: соблюдаем интервал запросов.${shared
      ? ' Подключения ВБ с неопределённым профилем продавца используют общий лимит компании.' : ''}`);
  }
  let response: Response;
  const ozonPickupReturns = job.kind === 'inventory' && job.params.inventorySource === 'ozon-pvz-returns' && path === '/v1/returns/list';
  const requestStarted = performance.now();
  try { response = await fetch(url, { ...init, signal: AbortSignal.timeout(ozonPickupReturns ? 45_000 : 30_000), redirect: 'error' }); }
  catch (error) {
    const elapsed = Math.round(performance.now() - requestStarted);
    const detail = ozonPickupReturns ? `Ozon · возвраты к получению · ${elapsed} мс до сбоя: ${providerTransportFailure(error)}.`
      : `${source}: ${providerTransportFailure(error)}`;
    const control = ozonPickupReturns && process.env.NODE_ENV === 'production' ? ' ' + await describeOzonConnectivity() : '';
    throw new SyncDeferred(Date.now() + Math.max(60_000, policy.interval), 'network', detail + control);
  }
  if (response.status === 429 || response.status === 408 || response.status >= 500) {
    const retryAt = retryAtFromHeaders(response.headers, Date.now(), response.status === 429 ? policy.interval : 60_000);
    const saved = await pool.query('UPDATE marketplace_sync_budgets SET next_allowed_at=GREATEST(next_allowed_at,$2) WHERE id=$1 RETURNING next_allowed_at', [budget, new Date(retryAt)]);
    await response.body?.cancel();
    throw new SyncDeferred(saved.rows[0].next_allowed_at.getTime(), 'provider',
      `${source}: площадка вернула HTTP ${response.status}.`, response.status === 429 ? 'rate-limit' : 'provider');
  }
  if (!response.ok) {
    const responseText=await response.text();
    const reason=new URL(url).hostname==='api-seller.ozon.ru' && [400,402,403].includes(response.status) && /premium|subscription|подписк/i.test(responseText.slice(0,4096))?'subscription':'other';
    // Keep only known parameter names from WB validation errors.
    const details = responseText.slice(0, 4096);
    const field = path === '/api/analytics/v1/order-feed' && response.status === 400
      ? ['selectedPeriod', 'snapshotTime', 'pagination', 'limit', 'offset'].find(name => new RegExp('\\b' + name + '\\b', 'i').test(details))
      : undefined;
    const diagnostic = field ? 'ВБ указал на параметр ' + field + '.' : undefined;
    if (response.status >= 400 && response.status < 500) {
      const multiplier = new URL(url).hostname.endsWith('.wildberries.ru') && policy.group !== 'wb:finance' ? 10 : 1;
      await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=GREATEST(next_allowed_at,now()+$2*interval '1 millisecond') WHERE id=$1", [budget, policy.interval * multiplier]);
      // A bad request/auth failure is terminal for this exact request/revision.
      // Keep other sources refreshing without replaying the failed HTTP call.
      await pool.query(`INSERT INTO marketplace_sync_pages(id,connection_id,revision,payload,status,expires_at) VALUES($1,$2,$3,$5,$4,$6)
        ON CONFLICT(id) DO UPDATE SET status=EXCLUDED.status,payload=EXCLUDED.payload,expires_at=EXCLUDED.expires_at`, [pageId,connection.id,job.revision,response.status,JSON.stringify({reason,diagnostic}),ozonReviewRead && [402, 403].includes(response.status) ? new Date(Date.now()+20*60_000)
          : reason==='subscription'?new Date(Date.now()+6*3600_000):new Date('9999-01-01')]);
    }
    // Provider bodies can contain identifiers or credentials; never persist/log them.
    throw new SyncRejected(response.status,reason,diagnostic);
  }
  if (response.headers.get('X-Ratelimit-Remaining') === '0') {
    const retryAt = retryAtFromHeaders(response.headers, Date.now(), policy.interval);
    await pool.query('UPDATE marketplace_sync_budgets SET next_allowed_at=GREATEST(next_allowed_at,$2) WHERE id=$1', [budget, new Date(retryAt)]);
  }
  let payload: string;
  try { payload = response.status === 204 ? '' : await response.text(); }
  catch (error) {
    if (ozonPickupReturns) throw new SyncDeferred(Date.now() + 60_000, 'network',
      `Ozon · возвраты к получению · HTTP ${response.status}, сбой при чтении выгрузки через ${Math.round(performance.now() - requestStarted)} мс. ${providerTransportFailure(error)}.`);
    if (ozonCampaignProducts) throw new SyncDeferred(Date.now() + 60_000, 'network',
      'Ozon: сбой при чтении ответа со списком товаров кампании. ' + providerTransportFailure(error) + '.');
    throw error;
  }
  if (response.status !== 204 && !csv) {
    let parsed: unknown;
    try { parsed = JSON.parse(payload); }
    catch (error) {
      if (ozonPickupReturns) throw new SyncDeferred(Date.now() + 60_000, 'network', 'Ozon · возвраты к получению: получен неполный ответ.');
      if (ozonCampaignProducts) throw new SyncDeferred(Date.now() + 60_000, 'provider',
        'Ozon: неожиданный формат ответа со списком товаров кампании.', 'response-shape');
      if (wbDelivery) throw new Error('ВБ: площадка не передала читаемый список заказов по этой схеме доставки.');
      throw error;
    }
    if (path === '/v1/seller/info') payload = JSON.stringify(safeSellerInfo(parsed));
    if (job.kind === 'orders' || job.kind === 'wb-order-feed') payload = JSON.stringify(safeOrderPage(path, parsed));
    if (job.kind === 'attention') payload = JSON.stringify(safeAttentionPage(path, parsed));
    if (job.kind === 'wb-inbox' || job.kind === 'wb-chat-events') payload = JSON.stringify(safeInboxPage(path, parsed));
    if (job.kind === 'ozon-inbox-entries') payload = JSON.stringify(safeOzonInboxPage(path, parsed));
    if (job.kind === 'inventory' || job.kind === 'supply-detail') payload = JSON.stringify(safeInventoryPage(path, parsed));
    if (job.kind === 'quality') payload = JSON.stringify(safeQualityPage(path, parsed));
    if (job.kind === 'notices') payload = JSON.stringify(safeNoticePage(path, parsed));
    if (job.kind === 'ozon-seller-actions') payload = JSON.stringify(safeSellerActionsPage(path, parsed));
    if (job.kind === 'product-publication') payload = JSON.stringify(safePublicationPage(path, parsed));
  }
  await pool.query(`INSERT INTO marketplace_sync_pages(id,connection_id,revision,payload,status,expires_at) VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,status=EXCLUDED.status,fetched_at=now(),expires_at=EXCLUDED.expires_at`,
  [pageId, connection.id, job.revision, payload, response.status, new Date(Date.now() + policy.ttl)]);
  const fetchedAt = new Date();
  syncContext.getStore()?.sourceTimes?.push(fetchedAt.getTime());
  return new Response(response.status === 204 ? null : payload, {
    status: response.status, headers: { ...responseHeaders, 'x-navigator-fetched-at': fetchedAt.toISOString() },
  });
}

export async function workOne(handlers: Handlers): Promise<boolean> {
  const token = randomUUID();
  const { rows } = await pool.query(`UPDATE marketplace_sync_jobs SET state='running',lease_until=now()+interval '2 minutes',lease_token=$1
    WHERE id=(SELECT id FROM marketplace_sync_jobs WHERE kind=ANY($2::text[]) AND
      EXISTS (SELECT 1 FROM marketplace_connections c WHERE c.id=marketplace_sync_jobs.connection_id AND c.paused_at IS NULL) AND
      ((state IN ('queued','waiting') AND next_attempt_at<=now()) OR (state='running' AND lease_until<now()))
      ORDER BY (state='running') DESC,
        CASE WHEN kind='orders' AND params->>'sourceVersion'='4' THEN 0
        WHEN kind='orders' AND params->>'to'=$4 THEN 1
        WHEN kind='inventory' AND params->>'inventorySource' IN ('platform-stock','seller-stock','wb-pvz-returns','wb-warehouse-remains','ozon-pvz-returns','wb-stock-summary','wb-seller-stock-summary','ozon-sellable-stock','ozon-campaign-stock') THEN 1
        WHEN kind='campaign-details' AND params->>'campaignMode'='objects' THEN 2
        WHEN kind='action-products' AND params->>'candidates'='false' THEN 2
        WHEN kind='wb-funnel-week' THEN 2
        WHEN kind='finance' AND params @> $3::jsonb THEN 2 ELSE 3 END,
        next_attempt_at,accessed_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`, [token, Object.keys(handlers), completedFinanceWindows().current, moscowDate()]);
  const job = rows[0] as Job | undefined;
  if (!job) return false;
  const heartbeat = setInterval(() => { void pool.query("UPDATE marketplace_sync_jobs SET lease_until=now()+interval '2 minutes' WHERE id=$1 AND lease_token=$2", [job.id, token]).catch(() => {}); }, 20_000);
  heartbeat.unref();
  const context: SyncContext = {
    deferredUntil: [],
    deferredErrors: [],
    sourceTimes: [],
    fetch: async (url, init) => {
      try { return await pageFetch(job, connection!, url, init); }
      catch (error) { if (error instanceof SyncDeferred) {context.deferredUntil.push(error.retryAt);context.deferredErrors?.push(error);} throw error; }
    },
  };
  let connection: MarketplaceConnection | undefined;
  let resultLoaded = false;
  try {
    const result = await pool.query('SELECT * FROM marketplace_connections WHERE id=$1', [job.connection_id]);
    const raw = result.rows[0];
    if (raw?.paused_at) {
      await pool.query("UPDATE marketplace_sync_jobs SET state='queued',lease_until=NULL,lease_token=NULL WHERE id=$1 AND lease_token=$2", [job.id, token]);
      return true;
    }
    if (!raw || datasetRevision({ credentialsCiphertext: raw.credentials_ciphertext, sellerRevision: raw.seller_revision }, job.kind) !== job.revision) {
      await pool.query('DELETE FROM marketplace_sync_jobs WHERE id=$1 AND lease_token=$2', [job.id, token]);
      return true;
    }
    connection = { id: raw.id, ownerId: raw.owner_id, companyId: raw.company_id, marketplace: raw.marketplace,
      storeName: raw.store_name, credentialsCiphertext: raw.credentials_ciphertext, sellerRevision: raw.seller_revision } as MarketplaceConnection;
    if (job.kind === 'snapshot' && connection.marketplace === 'wildberries' && job.updated_at) {
      const saved = new Map<string, DayFunnel>();
      for (const source of [job.result, job.partial_result]) {
        if (!source) continue;
        const previous = unpackSyncResult<MarketplaceSnapshot>(source);
        if (!previous.wbDailyFunnel) continue;
        for (const [date, point] of previous.daily) {
          if (point.missing?.orders || point.missing?.views || point.missing?.carts) continue;
          saved.set(date, { views: point.views, cartAdds: point.cartAdds, orders: point.orders, orderAmount: point.orderAmount ?? null });
        }
      }
      await storeWbDays(connection, [...saved], job.updated_at);
    }
    const handler = handlers[job.kind];
    if (!handler) throw new Error('Нет обработчика для этого набора данных.');
    if (job.kind === 'inventory' && job.partial_result &&
      ['ozon-pvz-returns', 'wb-pvz-returns', 'platform-stock', 'seller-stock', 'ozon-pickup-history', 'ozon-campaign-stock', 'ozon-sellable-stock'].includes(job.params.inventorySource ?? '')) {
      context.inventoryProgress = unpackSyncResult(job.partial_result);
    }
    const value = await syncContext.run(context, () => handler(connection!, job.params));
    resultLoaded = true;
    const sourceAt = new Date(context.sourceTimes?.length ? Math.min(...context.sourceTimes) : Date.now());
    if (job.kind === 'promotion') {
      await observeCampaignActivity(connection.id, connection.marketplace, (value as MarketingData).campaigns ?? [])
        .catch(() => console.warn('Could not record updated campaign states'));
    }
    if (job.kind === 'wb-funnel-week') await storeWbDays(connection, (value as { days: [string, DayFunnel][] }).days, sourceAt, true);
    if(job.kind==='subscription'){
      const subscription=value as OzonSubscription;subscription.checkedAt=sourceAt.toISOString();
      if(subscription.advancedAnalytics===true){
        await pool.query(`UPDATE marketplace_sync_pages SET expires_at=now()-interval '1 second' WHERE connection_id=$1 AND revision=$2 AND status>=400 AND NULLIF(payload,'')::jsonb->>'reason'='subscription'`,[connection.id,job.revision]);
        await pool.query(`UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now() WHERE connection_id=$1 AND revision=$2 AND state IN ('waiting','blocked') AND last_error='Ozon: данные не загружены из-за ограничения подписки. Требуется Premium Plus или Premium Pro.'`,[connection.id,job.revision]);
      }
    }
    type ActionProducts = Awaited<ReturnType<typeof loadActionProducts>>;
    const actionErrors = job.kind === 'action-products' ? (value as ActionProducts).errors : [];
    const hasCompleteActionReport = actionErrors.length > 0 && job.result &&
      unpackSyncResult<ActionProducts>(job.result).errors.length === 0;
    const actionWarning = actionErrors[0]?.detail;
    const serialized = packSyncResult(value);
    if (context.deferredUntil.length && job.kind === 'catalog') throw new SyncDeferred(Math.min(...context.deferredUntil));
    if (context.deferredUntil.length || hasCompleteActionReport) {
      const pending = context.deferredErrors?.at(-1);
      const retryAt = context.deferredUntil.length ? Math.min(...context.deferredUntil) : Date.now() + datasetTtl(job.kind, job.params);
      await pool.query(`UPDATE marketplace_sync_jobs SET partial_result=$3,state='waiting',next_attempt_at=$4,updated_at=CASE WHEN result IS NULL THEN $5 ELSE updated_at END,lease_until=NULL,lease_token=NULL,last_error=$6,last_problem=$7 WHERE id=$1 AND lease_token=$2`,
        [job.id, token, serialized, new Date(retryAt), sourceAt, pending?.message ?? actionWarning ?? null, pending?.problem ?? savedSyncProblem(actionWarning)]);
    } else {
      if (job.kind === 'catalog') await applyCatalogSnapshot(connection, value as ImportedMarketplaceProduct[], sourceAt.toISOString());
      const ttl = job.kind === 'finance' && connection.marketplace === 'wildberries' ? 24 * 3600_000 : datasetTtl(job.kind, job.params);
      const attention = job.kind === 'attention' ? (value as { groups?: { kind: string; error?: string }[] }).groups ?? [] : [];
      const warning = attention.filter(group => group.error).map(group => (group.kind === 'returns' ? 'Возвраты' : 'Отмены') + ': ' + group.error).join(' · ') || null;
      const incomplete = Boolean(warning) || (value as { more?: boolean }).more === true;
      const resultCount = job.kind === 'campaign-details' && Array.isArray((value as { items?: unknown[] }).items)
        ? (value as { items: unknown[] }).items.length : job.kind === 'inventory' &&
            ['ozon-pvz-returns','wb-pvz-returns'].includes(job.params.inventorySource ?? '') &&
            Array.isArray((value as { rows?: unknown[] }).rows) && !(value as { more?: boolean }).more
          ? (value as { rows: unknown[] }).rows.length : null;
      const notices = sellerSignals(connection.id, job.kind, job.params, value,
        job.result && ['catalog-prices', 'finance-balance', 'ozon-inbox-access'].includes(job.kind) ? unpackSyncResult(job.result) : null);
      await pool.query(`
        WITH written AS (
          UPDATE marketplace_sync_jobs SET result=$3,partial_result=NULL,state='ready',updated_at=$5,next_attempt_at=$4,completed_at=now(),
            lease_until=NULL,lease_token=NULL,failures=0,last_error=$6,last_problem=NULL,result_count=$7
          WHERE id=$1 AND lease_token=$2 RETURNING connection_id,kind
        ), notices AS (
          INSERT INTO seller_notification_events(connection_id,source_key,kind,section,title,href)
          SELECT written.connection_id,event.key,event.kind,event.section,event.title,event.href
          FROM written CROSS JOIN jsonb_to_recordset($9::jsonb) AS event(key text,kind text,section text,title text,href text)
          ON CONFLICT(connection_id,source_key) DO NOTHING
        )
        INSERT INTO marketplace_sync_health_days AS health(day,connection_id,kind,completed,incomplete)
        SELECT (now() AT TIME ZONE 'Europe/Moscow')::date,connection_id,kind,
          (NOT $8::boolean)::int,($8::boolean)::int FROM written
        ON CONFLICT (day,connection_id,kind) DO UPDATE SET
          completed=health.completed+excluded.completed, incomplete=health.incomplete+excluded.incomplete`,
      [job.id, token, serialized, new Date(Math.max(Date.now()+5000, sourceAt.getTime()+ttl)), sourceAt, warning, resultCount, incomplete,
        JSON.stringify(notices)]);
      await pool.query('UPDATE marketplace_connections SET last_sync_at=GREATEST(last_sync_at,$2) WHERE id=$1', [connection.id,sourceAt]);
    }
  } catch (error) {
    const subscription=error instanceof SyncRejected && error.reason==='subscription';
    const reviewAccessRetry = (job.kind === 'ozon-inbox-access' || job.kind === 'ozon-inbox-entries') && job.params.inboxTab === 'reviews' &&
      error instanceof SyncRejected && [402, 403].includes(error.status);
    const deferred = error instanceof SyncDeferred || context.deferredUntil.length > 0 || subscription || reviewAccessRetry;
    const failures = subscription || reviewAccessRetry ? 0 : error instanceof SyncDeferred && error.reason === 'budget' ? job.failures : job.failures + 1;
    const now = Date.now();
    console.warn('Marketplace dataset deferred or blocked', { connectionId: job.connection_id, kind: job.kind, deferred, failures });
    const pickupRetry = job.kind === 'inventory' && job.params.inventorySource === 'ozon-pvz-returns';
    const retryAt = reviewAccessRetry ? now + 20 * 60_000 : subscription ? now + 6 * 3600_000
      : error instanceof SyncDeferred ? deferredRetryAt(error, failures, now, pickupRetry ? 30 : 120)
      : context.deferredUntil.length ? Math.min(...context.deferredUntil) : now + (failures > 8 ? 24 : 1) * 3600_000;
    const pending = context.deferredErrors?.at(-1) ?? (error instanceof SyncDeferred ? error : undefined);
    const problem = subscription ? error.problem : deferred ? pending?.problem ?? 'rate-limit'
      : error instanceof SyncRejected ? error.problem : error instanceof Error ? savedSyncProblem(error.message) ?? 'provider' : 'provider';
    const ozonCampaign = connection?.marketplace === 'ozon' && job.kind === 'campaign-details' && job.params.campaignMode === 'products';
    const fallback = ozonCampaign ? 'Ozon: не удалось ' + (resultLoaded ? 'сохранить' : 'получить') + ' состав кампании №' + job.params.campaignId + '.'
      : 'Не удалось обработать ответ площадки.';
    await pool.query(`
      WITH written AS (
        UPDATE marketplace_sync_jobs SET state=$3,next_attempt_at=$4,lease_until=NULL,lease_token=NULL,failures=$5,last_error=$6,last_problem=$8
        WHERE id=$1 AND lease_token=$2 RETURNING connection_id,kind
      ), notices AS (
        INSERT INTO seller_notification_events(connection_id,source_key,kind,section,title,href)
        SELECT connection_id,'integration:'||kind||':'||$8||':'||(now() AT TIME ZONE 'Europe/Moscow')::date::text,
          'integrationErrors','settings','Не удалось обновить данные магазина','/settings/integrations?storeId='||connection_id
        FROM written WHERE $7::boolean
        ON CONFLICT(connection_id,source_key) DO NOTHING
      )
      INSERT INTO marketplace_sync_health_days AS health(day,connection_id,kind,incomplete)
      SELECT (now() AT TIME ZONE 'Europe/Moscow')::date,connection_id,kind,1 FROM written WHERE $7::boolean
      ON CONFLICT (day,connection_id,kind) DO UPDATE SET incomplete=health.incomplete+1`,
      [job.id, token, deferred ? 'waiting' : 'blocked', new Date(retryAt), failures,
        subscription || reviewAccessRetry ? error.message : deferred ? pending?.message ?? 'Ожидание доступного интервала площадки.' : error instanceof SyncRejected ? error.message : error instanceof Error && /^(Ozon|ВБ)(:| ·)/.test(error.message) ? error.message : fallback,
        !subscription && (!deferred || (error instanceof SyncDeferred && error.reason === 'network')), problem]);
  } finally { clearInterval(heartbeat); }
  return true;
}

let workerStartedAt: string | null = null;
let lastSuccessfulPollAt: string | null = null;

export function marketplaceWorkerStatus() {
  return { startedAt: workerStartedAt, lastSuccessfulPollAt };
}

export function startMarketplaceSync(handlers: Handlers, keepAlive = false): () => void {
  workerStartedAt = new Date().toISOString();
  lastSuccessfulPollAt = null;
  let stopped = false;
  let running = false;
  let refreshing = false;
  let lastSeed = 0;

  const refresh = async () => {
    if (stopped || refreshing || Date.now() - lastSeed <= 60_000) return;
    refreshing = true;
    lastSeed = Date.now();
    try {
      await seedCommonDatasets(handlers);
      // Refresh historic ranges only while they have recent consumers.
      await pool.query(`UPDATE marketplace_sync_jobs SET state='queued',generation=now()
        WHERE state='ready' AND kind<>'wb-funnel-day' AND next_attempt_at<=now() AND accessed_at>now()-interval '10 minutes'
          AND EXISTS (SELECT 1 FROM marketplace_connections c WHERE c.id=marketplace_sync_jobs.connection_id AND c.paused_at IS NULL)`);
    } catch {
      console.warn('Marketplace dataset scheduling failed; existing jobs can still run.');
    } finally {
      refreshing = false;
    }
  };

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      for (let i = 0; i < 8 && !stopped; i++) if (!await workOne(handlers)) break;
      if (!stopped) lastSuccessfulPollAt = new Date().toISOString();
    }
    catch { console.warn('Marketplace queue unavailable; durable leases will recover on the next tick.'); }
    finally { running = false; }
  };
  const poll = () => {
    void tick();
    void refresh();
  };
  const timer = setInterval(poll, 2000);
  if (!keepAlive) timer.unref();
  poll();
  return () => { stopped = true; clearInterval(timer); };
}

async function seedCommonDatasets(handlers: Handlers): Promise<void> {
  const { rows } = await pool.query("SELECT * FROM marketplace_connections WHERE marketplace IN ('ozon','wildberries') AND paused_at IS NULL");
  const current = dashboardWindow('current');
  const previous = dashboardWindow('previous');
  const finance = completedFinanceWindows();
  const closedMonths = recentClosedFinanceMonths(current.to);
  const queued: { id: string; connection: number; revision: string; kind: DatasetKind; params: Params }[] = [];
  const backfill: typeof queued = [];
  for (const raw of rows) {
    const connection = { id: raw.id, companyId: raw.company_id, marketplace: raw.marketplace, storeName: raw.store_name,
      credentialsCiphertext: raw.credentials_ciphertext, sellerRevision: raw.seller_revision } as MarketplaceConnection;
    const to = raw.marketplace === 'ozon' ? [current.to,new Date().toISOString().slice(0,10)].sort()[0] : current.to;
    const wb = connection.marketplace === 'wildberries';
    const revision = revisionOf(connection.credentialsCiphertext);
    const add = (kind: DatasetKind, params: Params = {}) => {
      const scope = datasetRevision(connection, kind);
      if (handlers[kind]) queued.push({ id: jobId(connection, scope, kind, params), connection: connection.id, revision: scope, kind, params });
    };
    // Reuse the same jobs as interactive month and quarter requests. Keep at
    // most one automatic historical report in flight per store.
    const revisionForFinance = datasetRevision(connection, 'finance');
    const months = closedMonths.map(range => {
      const params = wb ? { ...range, sourceVersion: 2 } : range;
      return { id: jobId(connection, revisionForFinance, 'finance', params), connection: connection.id,
        revision: revisionForFinance, kind: 'finance' as const, params };
    });
    const { rows: savedMonths } = await pool.query<{ id: string; state: string }>(`
      SELECT id,state FROM marketplace_sync_jobs WHERE id=ANY($1::text[])
    `, [months.map(month => month.id)]);
    if (!savedMonths.some(month => ['queued', 'running', 'waiting'].includes(month.state))) {
      const existing = new Set(savedMonths.map(month => month.id));
      const next = months.find(month => !existing.has(month.id));
      if (next) backfill.push(next);
    }
    add('attention', { sourceVersion: 2 });
    add('notices', { from: finance.current.from });
    add('finance-balance', wb ? {} : finance.current);
    const ordersCalendar = wb ? {} : ozonSalesCalendar;
    add('orders', { ...current, ...ordersCalendar });
    add('orders', { ...previous, ...ordersCalendar });
    if (!wb) add('orders', { from: current.to, to: current.to, sourceVersion: 4, ...ozonSalesCalendar });
    add('promotion', current);
    add('promotion', previous);
    for (const inventorySource of ['platform-stock', 'seller-stock', 'supplies', 'warehouses'] as const) {
      add('inventory', { inventorySource, ...(inventorySource !== 'warehouses' ? {
        sourceVersion: inventorySource === 'platform-stock' ? wb ? 4 : 5 : inventorySource === 'seller-stock' && !wb ? 3 : 2,
      } : {}) });
    }
    for (const qualitySource of Object.keys(qualitySources) as QualitySource[]) {
      if (qualitySources[qualitySource].marketplace === connection.marketplace) {
        add('quality', { qualitySource, ...(['rating', 'index', 'blocked'].includes(qualitySource) ? {} : finance.current) });
      }
    }
    if (wb) {
      add('orders', { ...finance.current, sourceVersion: 2 });
      add('finance', { ...finance.current, sourceVersion: 2 });
      add('finance', { ...finance.previous, sourceVersion: 2 });
      add('wb-order-feed', { ...wbOrderFeedWindow(), sourceVersion: 2 });
      add('inventory', { inventorySource: 'wb-stock-summary', ...wbStockSummaryWindow(), sourceVersion: 2 });
      const sellerStockBlocked = await pool.query(`
        SELECT 1 FROM marketplace_sync_jobs WHERE connection_id=$1 AND revision=$2 AND kind='inventory'
          AND params->>'inventorySource'='seller-stock' AND state='blocked' LIMIT 1
      `, [connection.id, revision]);
      if (sellerStockBlocked.rowCount) add('inventory', { inventorySource: 'wb-seller-stock-summary', ...wbStockSummaryWindow(), sourceVersion: 2 });
      const warehouseBlocked = await pool.query(`
        SELECT 1 FROM marketplace_sync_jobs WHERE connection_id=$1 AND revision=$2 AND kind='inventory'
          AND params->>'inventorySource' IN ('platform-stock','wb-stock-summary') AND state='blocked' LIMIT 1
      `, [connection.id, revision]);
      if (warehouseBlocked.rowCount) add('inventory', { inventorySource: 'wb-warehouse-remains' });
      add('wb-finance-documents', finance.current);
      add('campaign-details', { campaignMode: 'billing' });
      add('inventory', { inventorySource: 'wb-pvz-returns', to: current.to });
      add('search-terms', { ...current, sourceVersion: 2 });
      add('search-terms', { ...previous, sourceVersion: 2 });
      for (const inventorySource of ['box', 'pallet', 'return'] as const) add('inventory', { inventorySource, to: current.to });
      for (const inventorySource of wbDeliverySources) add('inventory', { inventorySource, sourceVersion: inventorySource === 'wb-dbw' ? 3 : 2 });
      for (const inboxTab of ['feedbacks', 'questions']) {
        for (const answered of [false, true]) add('wb-inbox', { inboxTab, answered, page: 0 });
      }
      add('wb-inbox', { inboxTab: 'chats' });
    } else {
      add('ozon-paid-orders', { ...current,sourceVersion:3 });
      add('orders', ozonPlanningWindow().query);
      add('placement', ozonPlacementReportParams());
      add('buyer-price', ozonReportWindow());
      add('documents');
      add('ozon-seller-actions', { page: 0 });
      add('ozon-inbox-access', ozonReviewAccessParams);
      add('ozon-inbox-access', { inboxTab: 'questions' });
      for (const inventorySource of ['ozon-logistics', 'ozon-pickup-planning', 'ozon-pickup-history', 'ozon-pvz-returns'] as const) add('inventory', { inventorySource });
      add('inventory', { inventorySource: 'ozon-campaign-stock', sourceVersion: 2 });
      add('inventory', { inventorySource: 'ozon-sellable-stock', sourceVersion: 4 });
      for (const inventorySource of ['removal-stock', 'removal-supply'] as const) add('inventory', { inventorySource, ...finance.current });
    }
    await Promise.allSettled([
      sharedSnapshot(connection,current.from,to), sharedSnapshot(connection,previous.from,previous.to),
      ...(!wb ? [sharedDataset(connection,'finance',finance.current), sharedDataset(connection,'finance',finance.previous)] : []),
      sharedDataset(connection,'catalog',{}),
      sharedDataset(connection,'catalog-prices',{}),
    ]);
  }
  if (queued.length) await pool.query(`
    INSERT INTO marketplace_sync_jobs(id,connection_id,revision,kind,params)
    SELECT id,connection,revision,kind,params FROM jsonb_to_recordset($1)
      AS job(id text,connection integer,revision text,kind text,params jsonb)
    ON CONFLICT(id) DO UPDATE SET state='queued',generation=now()
    WHERE marketplace_sync_jobs.state='ready' AND marketplace_sync_jobs.next_attempt_at<=now()
  `, [JSON.stringify(queued)]);
  if (backfill.length) await pool.query(`
    INSERT INTO marketplace_sync_jobs(id,connection_id,revision,kind,params)
    SELECT id,connection,revision,kind,params FROM jsonb_to_recordset($1)
      AS job(id text,connection integer,revision text,kind text,params jsonb)
    ON CONFLICT(id) DO NOTHING
  `, [JSON.stringify(backfill)]);
}
