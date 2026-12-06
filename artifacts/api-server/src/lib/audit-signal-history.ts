import { createHash } from 'node:crypto';
import { pool, type MarketplaceConnection } from '@workspace/db';
import { moscowDate } from './dashboard-layout.ts';
import { unpackSyncResult } from './sync-context.ts';

type Archive = { day: string; kind: string; result: string | null; source: string };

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
