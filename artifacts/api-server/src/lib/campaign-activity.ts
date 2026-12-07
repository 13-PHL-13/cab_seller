import { pool } from '@workspace/db';
import { campaignActivityState } from './wb-campaign-planning';

type CampaignObservation = { id: string; status: string; observedAt?: string };
export type CampaignTimeCommand = 'start' | 'pause' | 'stop';

export function isCampaignTimeCommand(value: unknown): value is CampaignTimeCommand {
  return value === 'start' || value === 'pause' || value === 'stop';
}

export async function recordCampaignCommand(connectionId: number, campaignId: string, action: CampaignTimeCommand,
  source: 'manual' | 'schedule', result: { accepted: boolean; requestedAt: string }, plannedAt: number | null = null, plannedUntil: number | null = null) {
  await pool.query(`
    INSERT INTO marketplace_campaign_activity(connection_id,campaign_id,kind,value,occurred_at,source,accepted,planned_at,planned_until)
    VALUES($1,$2,'campaign-command',$3,$4,$5,$6,$7,$8)
  `, [connectionId, campaignId, action, result.requestedAt, source, result.accepted,
    plannedAt === null ? null : new Date(plannedAt), plannedUntil === null ? null : new Date(plannedUntil)]);
}

export async function lastAcceptedCampaignCommand(connectionId: number, campaignId: string, since: Date) {
  const { rows: [row] } = await pool.query<{ value: CampaignTimeCommand; source: 'manual' | 'schedule' }>(`
    SELECT value,source FROM marketplace_campaign_activity
    WHERE connection_id=$1 AND campaign_id=$2 AND kind='campaign-command' AND accepted AND occurred_at >= $3
    ORDER BY occurred_at DESC,id DESC LIMIT 1
  `, [connectionId, campaignId, since]);
  return row;
}

export async function recordExpiredCampaignWindow(connectionId: number, campaignId: string, window: { from: number; until: number }, reason = '') {
  await pool.query(`
    INSERT INTO marketplace_campaign_activity(connection_id,campaign_id,kind,value,occurred_at,source,accepted,planned_at,missed,planned_until,reason)
    SELECT $1,$2,'campaign-command','start',now(),'schedule',false,$3,true,$4,$5 WHERE NOT EXISTS (
      SELECT 1 FROM marketplace_campaign_activity WHERE connection_id=$1 AND campaign_id=$2 AND (
        missed AND planned_at=$3 OR
        (kind='campaign-command' AND value='start' AND accepted OR kind='campaign-state' AND value='running')
          AND occurred_at >= $3 AND occurred_at < $4
      )
    )
  `, [connectionId, campaignId, new Date(window.from), new Date(window.until), reason || null]);
}

export async function observeCampaignActivity(connectionId: number, platform: string, campaigns: CampaignObservation[]) {
  const states = campaigns.flatMap(campaign => {
    const state = campaignActivityState(platform, campaign.status);
    const timestamp = Date.parse(campaign.observedAt ?? '');
    return state && Number.isFinite(timestamp) && timestamp <= Date.now() ? [{ id: campaign.id, state, at: campaign.observedAt }] : [];
  });
  if (!states.length) return;
  // Cached and repeated observations cannot record a second transition or reverse a newer one.
  await pool.query(`
    WITH observed AS (
      INSERT INTO marketplace_campaign_activity_state AS previous(connection_id,campaign_id,state,seen_at)
      SELECT $1, input.id, input.state, input.at
      FROM jsonb_to_recordset($2::jsonb) AS input(id text,state text,at timestamptz)
      ORDER BY input.id
      ON CONFLICT(connection_id,campaign_id) DO UPDATE SET
        state=EXCLUDED.state,seen_at=EXCLUDED.seen_at,
        changed_at=CASE WHEN previous.state<>EXCLUDED.state THEN EXCLUDED.seen_at ELSE previous.changed_at END
      WHERE previous.seen_at<EXCLUDED.seen_at
      RETURNING campaign_id,state,seen_at,changed_at
    )
    INSERT INTO marketplace_campaign_activity(connection_id,campaign_id,kind,value,occurred_at)
    SELECT $1,campaign_id,'campaign-state',state,seen_at FROM observed WHERE changed_at=seen_at
  `, [connectionId, JSON.stringify(states)]);
}

export async function latestCampaignStates(connectionId: number, campaignId?: string) {
  const { rows } = await pool.query<{ campaign_id: string; state: string; seen_at: Date }>(`
    SELECT campaign_id,state,seen_at FROM marketplace_campaign_activity_state
    WHERE connection_id=$1 AND ($2::text IS NULL OR campaign_id=$2)
  `, [connectionId, campaignId ?? null]);
  return new Map(rows.map(row => [row.campaign_id, { state: row.state, at: row.seen_at }]));
}

export async function observedCampaignChanges(storeIds: number[], from: string, to: string) {
  const { rows } = await pool.query<{ storeId: number; campaignId: string; date: string; value: string }>(`
    SELECT connection_id AS "storeId",campaign_id AS "campaignId",
      to_char(occurred_at AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD') AS date,value
    FROM marketplace_campaign_activity
    WHERE connection_id=ANY($1::integer[]) AND kind='campaign-state'
      AND occurred_at >= ($2::date::timestamp AT TIME ZONE 'Europe/Moscow')
      AND occurred_at < (($3::date + 1)::timestamp AT TIME ZONE 'Europe/Moscow')
    GROUP BY connection_id,campaign_id,date,value ORDER BY date,connection_id,campaign_id,value
  `, [storeIds, from, to]);
  return rows;
}

export async function campaignActivity(connectionId: number, campaignId: string) {
  const { rows } = await pool.query<{
    kind: 'campaign-command' | 'campaign-state'; value: string; at: Date;
    source: 'manual' | 'schedule' | null; accepted: boolean | null; plannedAt: Date | null; missed: boolean;
    plannedUntil: Date | null; reason: string | null;
  }>(`
    SELECT kind,value,occurred_at AS "at",source,accepted,planned_at AS "plannedAt",missed,planned_until AS "plannedUntil",reason
    FROM marketplace_campaign_activity WHERE connection_id=$1 AND campaign_id=$2
    ORDER BY occurred_at DESC,id DESC LIMIT 80
  `, [connectionId, campaignId]);
  const confirmedStates = { start: 'running', pause: 'paused', stop: 'ended' };
  return rows.map((event, index) => {
    if (event.kind !== 'campaign-command' || event.missed || !isCampaignTimeCommand(event.value)) return event;
    const preceding = rows.slice(0, index).reverse().find(candidate =>
      !candidate.missed && (candidate.kind === 'campaign-command' || candidate.value === confirmedStates[event.value as CampaignTimeCommand]));
    return { ...event, confirmedAt: preceding?.kind === 'campaign-state' ? preceding.at : null };
  });
}

