import { createHash } from 'node:crypto';
import { pool, type MarketplaceConnection } from '@workspace/db';
import { moscowDate } from './dashboard-layout.ts';
import { unpackSyncResult } from './sync-context.ts';

type Archive = { day: string; kind: string; result: string | null; source: string };

export async function savedReplenishmentSignals(connection: Pick<MarketplaceConnection, 'id' | 'marketplace' | 'credentialsCiphertext' | 'sellerRevision'>, articles: string[], candidates = false) {
  const { rows } = await pool.query<{ kind: string; actionId: string; result: string; updatedAt: Date }>(`
    SELECT DISTINCT ON (kind,COALESCE(params->>'actionId','')) kind,COALESCE(params->>'actionId','') AS "actionId",
      result,updated_at AS "updatedAt"
    FROM marketplace_sync_jobs
    WHERE connection_id=$1 AND revision=CASE WHEN kind='promotion' THEN $2 ELSE $3 END AND result IS NOT NULL AND octet_length(result)<=2000000
      AND updated_at>=now()-interval '1 day' AND kind IN ('promotion','action-products')
    ORDER BY kind,COALESCE(params->>'actionId',''),updated_at DESC,id DESC LIMIT 80
  `, [connection.id, createHash('sha256').update(connection.credentialsCiphertext).digest('hex'),
    connection.sellerRevision || createHash('sha256').update(connection.credentialsCiphertext).digest('hex')]);
  const wb = connection.marketplace === 'wildberries';
  const wanted = new Set(articles);
  const links = candidates && !wb ? await pool.query<{ productId: string; sku: string; article: string }>(`
    SELECT (item->>'marketplaceData')::jsonb->>'productId' AS "productId",(item->>'marketplaceData')::jsonb->>'ozonSku' AS sku,
      seller_sku AS article FROM marketplace_product_links WHERE connection_id=$1 AND seller_sku=ANY($2::text[])
  `, [connection.id, articles]) : undefined;
  const articleById = new Map(links?.rows.flatMap(row => [[row.productId, row.article], [row.sku, row.article]]) ?? []);
  const matches: { article: string; name: string; href: string; updatedAt: Date }[] = [];
  type Item = { id?: string | number; sku?: string; sellerSku?: string; inAction?: boolean };
  type Saved = { campaigns?: { id: string; name: string; status: string; items?: Item[] }[];
    actions?: { id: string; name: string; from: string; to: string; type?: string }[]; products?: Item[] };
  const today = moscowDate(new Date());
  const snapshots = rows.map(row => ({ ...row, data: unpackSyncResult<Saved>(row.result) }));
  const promotion = snapshots.find(row => row.kind === 'promotion');
  const add = (items: Item[], name: string, href: string, updatedAt: Date) => {
    for (const item of items) {
      const article = String((wb ? item.id : item.sellerSku ?? articleById.get(String(item.id)) ?? item.sku) ?? '');
      if (wanted.has(article) && !matches.some(match => match.article === article && match.href === href)) {
        matches.push({ article, name, href, updatedAt });
      }
    }
  };
  if (promotion) for (const campaign of promotion.data?.campaigns ?? []) {
    if (campaign.status === (wb ? '9' : 'CAMPAIGN_STATE_RUNNING')) add(campaign.items ?? [], campaign.name,
      `/promotion/campaigns/${connection.id}/${encodeURIComponent(campaign.id)}`, promotion.updatedAt);
  }
  for (const action of promotion?.data?.actions ?? []) {
    if (action.from.slice(0, 10) > today || action.to.slice(0, 10) < today) continue;
    const detail = snapshots.find(row => row.kind === 'action-products' && row.actionId === String(action.id));
    if (detail) {
      add((detail.data?.products ?? []).filter(item => item.inAction), action.name,
        `/promotion/actions/${connection.id}/${encodeURIComponent(action.id)}`, detail.updatedAt);
      if (candidates && action.type !== 'auto') add((detail.data?.products ?? []).filter(item => item.inAction === false),
        'Кандидат · ' + action.name, `/promotion/actions/${connection.id}/${encodeURIComponent(action.id)}?candidate=1`, detail.updatedAt);
    }
  }
  return matches;
}

export async function auditSignalHistory(connection: Pick<MarketplaceConnection, 'id' | 'marketplace' | 'credentialsCiphertext'>,
  now = new Date()) {
  const before = moscowDate(now);
  const from = moscowDate(new Date(now.getTime() - 14 * 86_400_000));
  const wb = connection.marketplace === 'wildberries';
  const { rows } = await pool.query<Archive>(`
    WITH archives AS (
      SELECT to_char(updated_at AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD') AS day,kind,
        COALESCE(params->>'inventorySource','') AS source,result,updated_at,
        row_number() OVER (PARTITION BY (updated_at AT TIME ZONE 'Europe/Moscow')::date,kind,
          COALESCE(params->>'inventorySource','') ORDER BY updated_at DESC,id) AS most_recent
      FROM marketplace_sync_jobs
      WHERE connection_id=$1 AND revision=$2 AND result IS NOT NULL
        AND updated_at>=($3::date::timestamp AT TIME ZONE 'Europe/Moscow')
        AND updated_at<($4::date::timestamp AT TIME ZONE 'Europe/Moscow')
        AND (kind IN ('orders','promotion','action-products','supply-detail')
          OR (kind='inventory' AND params->>'inventorySource' IN ($5,'supplies')))
    )
    SELECT day,kind,source,CASE WHEN kind IN ('promotion','inventory') AND source<>'supplies'
      AND octet_length(result)<=1000000 THEN result ELSE NULL END AS result
    FROM archives WHERE most_recent=1
  `, [connection.id, createHash('sha256').update(connection.credentialsCiphertext).digest('hex'), from, before,
    wb ? 'wb-stock-summary' : 'platform-stock']);

  const days = new Map<string, Set<string>>();
  const stockByDay = new Map<string, Map<string, number>>();
  const campaignsByDay = new Map<string, Set<string>>();
  for (const row of rows) {
    const source = row.source || row.kind;
    const dates = days.get(source) ?? new Set<string>();
    dates.add(row.day);
    days.set(source, dates);
    if (!row.result) continue;
    if (row.kind === 'inventory') {
      const report = unpackSyncResult<{ more?: boolean; rows?: { article?: string; available?: number | null }[] }>(row.result);
      if (report.more || !report.rows) continue;
      const stock = new Map<string, number>();
      for (const { article, available } of report.rows) {
        if (!article || typeof available !== 'number' || !Number.isSafeInteger(available) || available < 0) continue;
        stock.set(article, (stock.get(article) ?? 0) + available);
      }
      if (stock.size) stockByDay.set(row.day, stock);
    } else if (row.kind === 'promotion') {
      const report = unpackSyncResult<{ campaigns?: { status?: string; observedAt?: string; items?: { id: string }[] }[] }>(row.result);
      const skuIds = new Set<string>();
      for (const campaign of report.campaigns ?? []) {
        const seen = new Date(campaign.observedAt ?? '');
        if (!Number.isFinite(seen.getTime()) || moscowDate(seen) !== row.day ||
            campaign.status !== (wb ? '9' : 'CAMPAIGN_STATE_RUNNING')) continue;
        for (const { id } of campaign.items ?? []) if (/^[1-9]\d*$/.test(id)) skuIds.add(id);
      }
      if (skuIds.size) campaignsByDay.set(row.day, skuIds);
    }
  }
  // WB's warehouse summary and campaign list both use nmID. Ozon's stock
  // uses offer IDs here, so an identifier join would require a separate map.
  let matchingProductDays = 0;
  let zeroStockProductDays = 0;
  if (wb) {
    for (const [day, stock] of stockByDay) {
      for (const product of campaignsByDay.get(day) ?? []) {
        if (!stock.has(product)) continue;
        matchingProductDays++;
        if (stock.get(product) === 0) zeroStockProductDays++;
      }
    }
  }
  return { marketplace: connection.marketplace, from, before,
    savedDaysBySource: Object.fromEntries([...days].map(([source, dates]) => [source, dates.size])),
    daysWithKnownStock: stockByDay.size, daysWithKnownActiveCampaignProducts: campaignsByDay.size,
    wbSameDayProductMatches: wb ? matchingProductDays : null,
    wbSameDayZeroStockMatches: wb ? zeroStockProductDays : null };
}
