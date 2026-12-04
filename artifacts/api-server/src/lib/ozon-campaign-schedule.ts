import { db, marketplaceConnectionsTable, pool } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { decryptCredentials } from './marketplace-credentials';
import { queueCampaignRefresh, reserveMarketplaceRequest } from './marketplace-sync';
import { campaignCommand, isOzonClickCampaign, performanceHeaders, submitCampaignCommand, type Campaign } from './marketplace-promotion';
import type { OzonStoreCredentials } from './ozon-performance';
import { SyncDeferred, SyncRejected } from './sync-context';
import { ozonScheduleTiming, ozonScheduleAction } from './wb-campaign-planning';
import { observeCampaignActivity, recordCampaignCommand } from './campaign-activity';
import { logger } from './logger';

const minute = 60_000;
export const ozonScheduleStatuses = ['CAMPAIGN_STATE_RUNNING', 'CAMPAIGN_STATE_INACTIVE', 'CAMPAIGN_STATE_STOPPED'];
let scheduleLocks = 0;

export async function withOzonScheduleLock<T>(connectionId: number, campaignId: string, work: () => Promise<T>) {
  // Keep connections available for queries and the provider rate limiter inside the lock.
  if (scheduleLocks >= 4) throw new SyncDeferred(Date.now() + minute);
  scheduleLocks++;
  try { return await lockSchedule(connectionId, campaignId, work); }
  finally { scheduleLocks--; }
}

async function lockSchedule<T>(connectionId: number, campaignId: string, work: () => Promise<T>) {
  const client = await pool.connect();
  const key = ['ozon-schedule', connectionId, campaignId].join(':');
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

export async function disableOzonSchedule(connectionId: number, campaignId: string) {
  await pool.query("UPDATE ozon_campaign_schedules SET enabled=false,updated_at=now(),detail='Автоуправление выключено ручной командой.' WHERE connection_id=$1 AND campaign_id=$2 AND enabled", [connectionId, campaignId]);
}

async function checkSchedule(connectionId: number, campaignId: string) {
  const args = [connectionId, campaignId];
  const { rows: [row] } = await pool.query<{ hours: number[]; early_start: boolean }>(
    'SELECT hours,early_start FROM ozon_campaign_schedules WHERE connection_id=$1 AND campaign_id=$2 AND enabled AND next_at<=now()', args);
  if (!row) return;
  let time = ozonScheduleTiming(row.hours, row.early_start).nextAt;
  let detail = '';
  let enabled = true;
  try {
    const [store] = await db.select().from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.id, connectionId));
    if (!store || store.marketplace !== 'ozon') return;
    const credentials = decryptCredentials<OzonStoreCredentials>(store.credentialsCiphertext);
    const url = 'https://api-performance.ozon.ru/api/client/campaign?' + new URLSearchParams({ campaignIds: campaignId });
    const headers = await performanceHeaders(credentials);
    const onLimit = await reserveMarketplaceRequest(store, url);
    const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (response.status === 429) throw new SyncDeferred(await onLimit(response.headers));
    if (!response.ok) throw new SyncRejected(response.status);
    const observedAt = new Date().toISOString();
    const { list } = await response.json() as { list?: Array<{ id: string | number; title: string; state: string; advObjectType: string; paymentType?: string }> };
    if (!Array.isArray(list)) throw new Error('Недоступен список кампаний');
    const item = list.find(entry => String(entry.id) === campaignId);
    const campaign: Campaign | undefined = item && { id: campaignId, name: item.title, type: item.advObjectType ?? '', status: item.state, payment: item.paymentType, settings: [] };
    if (campaign) await observeCampaignActivity(store.id, 'ozon', [{ ...campaign, observedAt }])
      .catch(() => logger.warn('Could not record the latest campaign state'));
    if (!campaign || !isOzonClickCampaign(campaign) || ['CAMPAIGN_STATE_ARCHIVED', 'CAMPAIGN_STATE_FINISHED'].includes(campaign.status)) {
      enabled = false;
      detail = 'Автоуправление выключено. Кампания завершена или недоступна.';
    } else {
      const schedule = ozonScheduleTiming(row.hours, row.early_start);
      time = schedule.nextAt;
      const shouldRun = schedule.scheduled;
      const command = ozonScheduleAction(campaign.status, shouldRun);
      const operation = command && campaignCommand('ozon', { command, campaignId }, campaign);
      if (!ozonScheduleStatuses.includes(campaign.status) || campaign.status === 'CAMPAIGN_STATE_STOPPED') {
        detail = campaign.status === 'CAMPAIGN_STATE_STOPPED' ? 'Ozon приостановил кампанию из-за бюджета.' : 'Ozon пока не разрешает автоматическое переключение.';
      } else if (operation && command) {
        const result = await submitCampaignCommand('ozon', credentials, operation, target => reserveMarketplaceRequest(store, target));
        await recordCampaignCommand(store.id, campaign.id, command, 'schedule', result)
          .catch(() => logger.warn('Could not record the scheduled campaign command'));
        time = Math.min(time, Date.now() + (result.accepted ? 2 : 5) * minute);
        detail = result.accepted ? 'Ozon принял команду. Проверяем состояние.' : 'Ozon ещё не подтвердил команду. Сверим состояние перед повтором.';
        if (result.accepted) await queueCampaignRefresh(store).catch(() => undefined);
      } else detail = shouldRun ? 'Кампания запущена по расписанию.' : 'Кампания приостановлена по расписанию.';
    }
  } catch (error) {
    if (error instanceof SyncRejected && [401, 403].includes(error.status)) {
      enabled = false;
      detail = 'Автоуправление выключено. Проверьте права ключа Ozon Performance API.';
    } else {
      time = error instanceof SyncDeferred ? Math.max(error.retryAt, Date.now() + minute) : Date.now() + 5 * minute;
      detail = error instanceof SyncDeferred ? 'Ждём доступ к API Ozon. Сверим текущее расписание при повторе.' : 'Не удалось сверить состояние в Ozon. Повторим проверку.';
    }
  }
  await pool.query('UPDATE ozon_campaign_schedules SET next_at=$3,last_checked_at=now(),detail=$4,enabled=$5 WHERE connection_id=$1 AND campaign_id=$2',
    [...args, new Date(time), detail, enabled]);
}

export function startOzonCampaignSchedules() {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const { rows } = await pool.query<{ connection_id: number; campaign_id: string }>(
        'SELECT connection_id,campaign_id FROM ozon_campaign_schedules WHERE enabled AND next_at<=now() ORDER BY next_at LIMIT 8');
      for (const { connection_id: id, campaign_id: campaign } of rows) {
        await withOzonScheduleLock(id, campaign, () => checkSchedule(id, campaign)).catch(error => {
          if (!(error instanceof SyncDeferred)) logger.warn('Ozon campaign schedule check failed');
        });
      }
    } catch { logger.warn('Ozon campaign schedule worker failed'); }
    finally { running = false; }
  };
  void run();
  const timer = setInterval(() => void run(), minute);
  timer.unref();
  return () => clearInterval(timer);
}
