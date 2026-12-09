import { db, marketplaceConnectionsTable, pool, type MarketplaceConnection } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { decryptCredentials } from './marketplace-credentials';
import { queueCampaignRefresh, reserveMarketplaceRequest } from './marketplace-sync';
import { campaignCommand, isOzonClickCampaign, performanceHeaders, submitCampaignCommand, wbCampaignStatusCommand, type Campaign } from './marketplace-promotion';
import type { OzonStoreCredentials } from './ozon-performance';
import { SyncDeferred, SyncRejected } from './sync-context';
import { campaignActivityState, campaignScheduleAction, type CampaignEarlyMinutes } from './wb-campaign-planning';
import { campaignTimingWithSkip, expiredCampaignWindow } from './campaign-schedule-timing';
import { lastAcceptedCampaignCommand, observeCampaignActivity, recordCampaignCommand, recordExpiredCampaignWindow } from './campaign-activity';
import { logger } from './logger';

export type SchedulePlatform = 'ozon' | 'wildberries';
const minute = 60_000;
const wbCountUrl = 'https://advert-api.wildberries.ru/adv/v1/promotion/count';
const wbStatusFromActivity: Record<string, string> = { ready: '4', running: '9', paused: '11', ended: '7' };
let scheduleLocks = 0;

export const campaignScheduleTable = (platform: SchedulePlatform) => platform === 'ozon' ? 'ozon_campaign_schedules' : 'wb_campaign_schedules';
export const campaignEarlyMinutesSql = (platform: SchedulePlatform) => platform === 'ozon'
  ? '(COALESCE(early_start_minutes, CASE WHEN early_start THEN 15 ELSE 0 END))' : 'early_start_minutes';

export function canScheduleCampaign(platform: SchedulePlatform, campaign: Campaign) {
  return platform === 'ozon'
    ? isOzonClickCampaign(campaign) && ['CAMPAIGN_STATE_RUNNING', 'CAMPAIGN_STATE_INACTIVE', 'CAMPAIGN_STATE_STOPPED'].includes(campaign.status)
    : ['4', '9', '11'].includes(campaign.status) && /^[1-9]\d{0,15}$/.test(campaign.id) && Number.isSafeInteger(Number(campaign.id));
}

export async function withCampaignScheduleLock<T>(platform: SchedulePlatform, connectionId: number, campaignId: string, work: () => Promise<T>) {
  // Keep connections available for the status and request-budget queries.
  if (scheduleLocks >= 4) throw new SyncDeferred(Date.now() + minute);
  scheduleLocks++;
  try { return await lockSchedule(platform, connectionId, campaignId, work); }
  finally { scheduleLocks--; }
}

async function lockSchedule<T>(platform: SchedulePlatform, connectionId: number, campaignId: string, work: () => Promise<T>) {
  const client = await pool.connect();
  const key = [platform === 'ozon' ? 'ozon-schedule' : 'wb-schedule', connectionId, campaignId].join(':');
  let locked = false;
  try {
    const { rows: [row] } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked', [key]);
    locked = row?.locked === true;
    if (!locked) throw new SyncDeferred(Date.now() + minute);
    return await work();
  } finally {
    if (locked) {
      try { await client.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [key]); }
      catch { client.release(true); locked = false; }
      if (locked) client.release();
    } else client.release();
  }
}

export async function saveCampaignSchedule(platform: SchedulePlatform, connectionId: number, campaignId: string,
  hours: number[], enabled: boolean, earlyMinutes: CampaignEarlyMinutes) {
  const table = campaignScheduleTable(platform);
  const ozon = platform === 'ozon';
  const { rows: [saved] } = await pool.query<{ hours: number[]; enabled: boolean; early_start_minutes: CampaignEarlyMinutes; updated_at: Date }>(`
    INSERT INTO ${table}(connection_id,campaign_id,hours,enabled,ever_enabled,early_start_minutes${ozon ? ',early_start' : ''})
    VALUES($1,$2,$3,$4,$4,$5::smallint${ozon ? ',$5::smallint > 0' : ''})
    ON CONFLICT(connection_id,campaign_id) DO UPDATE SET hours=EXCLUDED.hours,enabled=EXCLUDED.enabled,
      ever_enabled=${table}.ever_enabled OR ${table}.enabled OR EXCLUDED.enabled,
      early_start_minutes=EXCLUDED.early_start_minutes,updated_at=now(),next_at=now(),detail=NULL,
      skip_from=NULL,skip_until=NULL
      ${ozon ? ',early_start=EXCLUDED.early_start' : ''}
    RETURNING hours,enabled,early_start_minutes,updated_at
  `, [connectionId, campaignId, hours, enabled, earlyMinutes]);
  return saved!;
}

export async function disableCampaignSchedule(platform: SchedulePlatform, connectionId: number, campaignId: string) {
  await pool.query(`UPDATE ${campaignScheduleTable(platform)} SET ever_enabled=true,enabled=false,updated_at=now(),skip_from=NULL,skip_until=NULL,
    detail='Автоуправление выключено ручной командой.' WHERE connection_id=$1 AND campaign_id=$2 AND enabled`, [connectionId, campaignId]);
}

async function fetchCampaignStatus(store: MarketplaceConnection, url: string, headers: Record<string, string>) {
  const onLimit = await reserveMarketplaceRequest(store, url);
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (response.status === 429) throw new SyncDeferred(await onLimit(response.headers), 'provider');
  if (!response.ok) throw new SyncRejected(response.status);
  return { response, observedAt: new Date().toISOString() };
}

async function loadOzonStatus(store: MarketplaceConnection, credentials: OzonStoreCredentials, campaignId: string): Promise<Campaign | undefined> {
  const url = 'https://api-performance.ozon.ru/api/client/campaign?' + new URLSearchParams({ campaignIds: campaignId });
  const { response, observedAt } = await fetchCampaignStatus(store, url, await performanceHeaders(credentials));
  const { list } = await response.json() as { list?: Array<{ id: string | number; title: string; state: string; advObjectType: string; paymentType?: string }> };
  if (!Array.isArray(list)) throw new Error('Недоступен список кампаний Ozon');
  const item = list.find(entry => String(entry.id) === campaignId);
  if (!item) return;
  const campaign: Campaign = { id: campaignId, name: item.title, type: item.advObjectType ?? '', status: item.state, payment: item.paymentType, settings: [] };
  await observeCampaignActivity(store.id, 'ozon', [{ ...campaign, observedAt }])
    .catch(() => logger.warn('Could not record the latest Ozon campaign state'));
  return campaign;
}

async function loadWbStatus(store: MarketplaceConnection, credentials: OzonStoreCredentials, campaignId: string): Promise<Campaign | undefined> {
  // Reuse one verified status read for all campaigns in a store. A command needs a later observation.
  const { rows: [recent] } = await pool.query<{ state: string }>(`
    SELECT states.state FROM marketplace_campaign_activity_state states
    WHERE states.connection_id=$1 AND states.campaign_id=$2 AND states.seen_at>now()-interval '15 minutes'
      AND NOT EXISTS (
        SELECT 1 FROM marketplace_campaign_activity a WHERE a.connection_id=$1 AND a.campaign_id=$2
          AND a.kind='campaign-command' AND a.occurred_at>=states.seen_at
      )
  `, [store.id, campaignId]);
  const campaign = (status: string): Campaign => ({ id: campaignId, name: '', type: '', status, settings: [] });
  if (recent && Object.hasOwn(wbStatusFromActivity, recent.state)) return campaign(wbStatusFromActivity[recent.state]!);
  const { response, observedAt } = await fetchCampaignStatus(store, wbCountUrl, { Authorization: credentials.apiKey });
  const { adverts } = await response.json() as { adverts?: Array<{ status?: number; advert_list?: Array<{ advertId?: number }> }> };
  if (!Array.isArray(adverts)) throw new Error('Недоступен список статусов кампаний ВБ');
  const observed = new Map<string, { id: string; status: string; observedAt: string }>();
  for (const group of adverts) {
    if (!Array.isArray(group.advert_list)) continue;
    const status = String(group.status);
    for (const item of group.advert_list) {
      const id = String(item.advertId);
      if (/^[1-9]\d{0,15}$/.test(id)) observed.set(id, { id, status, observedAt });
    }
  }
  await observeCampaignActivity(store.id, 'wildberries', [...observed.values()])
    .catch(() => logger.warn('Could not record the latest WB campaign states'));
  const entry = observed.get(campaignId);
  return entry ? campaign(entry.status) : undefined;
}

async function checkSchedule(platform: SchedulePlatform, connectionId: number, campaignId: string) {
  const table = campaignScheduleTable(platform);
  const args = [connectionId, campaignId];
  const { rows: [row] } = await pool.query<{ hours: number[]; early_minutes: CampaignEarlyMinutes; updated_at: Date;
    skip_from: Date | null; skip_until: Date | null; next_at: Date; detail: string | null }>(
    `SELECT hours,${campaignEarlyMinutesSql(platform)} AS early_minutes,updated_at,skip_from,skip_until,next_at,detail FROM ${table}
      WHERE connection_id=$1 AND campaign_id=$2 AND enabled AND next_at<=now()`, args);
  if (!row) return;
  const skip = row.skip_from && row.skip_until ? { from: row.skip_from.getTime(), until: row.skip_until.getTime() } : null;
  const timing = () => campaignTimingWithSkip(row.hours, row.early_minutes, skip);
  const name = platform === 'ozon' ? 'Ozon' : 'ВБ';
  let time = timing().nextAt;
  let detail = '';
  let enabled = true;
  try {
    const expired = expiredCampaignWindow(row.hours, row.early_minutes, skip, row.next_at.getTime(), Date.now());
    if (expired && expired.from >= row.updated_at.getTime()) {
      await recordExpiredCampaignWindow(connectionId, campaignId, expired, row.detail ?? '');
    }
    const [store] = await db.select().from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.id, connectionId));
    if (!store || store.marketplace !== platform || store.pausedAt) return;
    const credentials = decryptCredentials<OzonStoreCredentials>(store.credentialsCiphertext);
    const campaign = await (platform === 'ozon' ? loadOzonStatus : loadWbStatus)(store, credentials, campaignId);
    const state = campaign && campaignActivityState(platform, campaign.status);
    if (state === 'ended' || (platform === 'ozon' && (!campaign || !isOzonClickCampaign(campaign)))) {
      enabled = false;
      detail = 'Автоуправление выключено. Кампания завершена или недоступна.';
    } else if (!campaign || !canScheduleCampaign(platform, campaign) || state === 'budget') {
      time = Math.min(time, Date.now() + (platform === 'wildberries' ? 15 : 5) * minute);
      detail = state === 'budget' ? name + ' приостановил кампанию из-за бюджета.' : name + ' пока не подтвердил статус, доступный для автоуправления.';
    } else {
      const schedule = timing();
      time = schedule.nextAt;
      const command = campaignScheduleAction(platform, campaign.status, schedule.scheduled);
      const operation = command && (platform === 'wildberries' ? wbCampaignStatusCommand(campaignId, command)
        : campaignCommand(platform, { command, campaignId }, campaign));
      if (operation && command) {
        const last = await lastAcceptedCampaignCommand(connectionId, campaignId, new Date(schedule.since ?? row.updated_at.getTime()));
        if (last?.source === 'schedule' && last.value === command) {
          time = Math.min(time, Date.now() + (platform === 'wildberries' ? 15 : 5) * minute);
          detail = name + ' принял команду для текущего интервала. Ждём подтверждения статуса.';
        } else {
          const result = await submitCampaignCommand(platform, credentials, operation, async target => {
            const defer = await reserveMarketplaceRequest(store, target);
            const current = timing();
            if (current.scheduled !== schedule.scheduled || current.since !== schedule.since) {
              throw new SyncDeferred(Date.now() + minute);
            }
            return defer;
          });
          await recordCampaignCommand(store.id, campaignId, command, 'schedule', result, schedule.scheduled ? schedule.since : row.next_at.getTime(),
            schedule.scheduled ? schedule.nextAt : null);
          time = Math.min(time, Date.now() + (result.accepted ? 2 : 5) * minute);
          detail = result.accepted ? name + ' принял команду. Проверяем состояние.' : name + ' пока не подтвердил команду. Проверим состояние перед повтором.';
          if (result.accepted) await queueCampaignRefresh(store, 'status').catch(() => undefined);
        }
      } else detail = schedule.scheduled ? 'По данным площадки кампания активна.' : 'По данным площадки кампания приостановлена.';
    }
  } catch (error) {
    if (error instanceof SyncRejected && [401, 403].includes(error.status)) {
      enabled = false;
      detail = 'Автоуправление выключено. Проверьте права рекламного ключа ' + name + '.';
    } else if (error instanceof SyncRejected && [400, 404, 422].includes(error.status)) {
      time = Math.min(timing().nextAt, Date.now() + (platform === 'wildberries' ? 15 : 5) * minute);
      detail = name + ' отклонил переключение. Проверим статус и актуальное расписание.';
    } else {
      const nextSlot = timing().nextAt;
      time = Math.min(nextSlot, error instanceof SyncDeferred ? Math.max(error.retryAt, Date.now() + 5_000) : Date.now() + 5 * minute);
      detail = error instanceof SyncDeferred ? 'Ждём доступ к API ' + name + '. Сверим текущее расписание при повторе.' : 'Не удалось сверить состояние в ' + name + '. Повторим проверку.';
    }
  }
  await pool.query(`UPDATE ${table} SET next_at=$3,last_checked_at=now(),detail=$4,enabled=$5 WHERE connection_id=$1 AND campaign_id=$2`,
    [...args, new Date(time), detail, enabled]);
}

export async function runDueCampaignSchedules(platform: SchedulePlatform) {
  const { rows } = await pool.query<{ connection_id: number; campaign_id: string }>(
    `SELECT s.connection_id,s.campaign_id FROM ${campaignScheduleTable(platform)} s
      JOIN marketplace_connections c ON c.id=s.connection_id
      WHERE s.enabled AND c.paused_at IS NULL AND s.next_at<=now() ORDER BY s.next_at LIMIT 8`);
  const stores = new Map<number, string[]>();
  for (const { connection_id, campaign_id } of rows) {
    const campaigns = stores.get(connection_id) ?? [];
    campaigns.push(campaign_id);
    stores.set(connection_id, campaigns);
  }
  await Promise.all([...stores].map(async ([id, campaigns]) => {
    for (const campaign of campaigns) {
      await withCampaignScheduleLock(platform, id, campaign, () => checkSchedule(platform, id, campaign)).catch(error => {
        if (!(error instanceof SyncDeferred)) logger.warn({ platform }, 'Campaign schedule check failed');
      });
    }
  }));
}

export function startCampaignSchedules(platform: SchedulePlatform) {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try { await runDueCampaignSchedules(platform); }
    catch { logger.warn({ platform }, 'Campaign schedule worker failed'); }
    finally { running = false; }
  };
  void run();
  const timer = setInterval(() => void run(), 5_000);
  timer.unref();
  return () => clearInterval(timer);
}
