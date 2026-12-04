import { pool } from '@workspace/db';
import { campaignActivityState } from './wb-campaign-planning';

type CampaignObservation = { id: string; status: string; observedAt?: string };
export type CampaignTimeCommand = 'start' | 'pause' | 'stop';

export function isCampaignTimeCommand(value: unknown): value is CampaignTimeCommand {
  return value === 'start' || value === 'pause' || value === 'stop';
}

export async function recordCampaignCommand(connectionId: number, campaignId: string, action: CampaignTimeCommand,
  source: 'manual' | 'schedule', result: { accepted: boolean; requestedAt: string }) {
  await pool.query(`
    INSERT INTO marketplace_campaign_activity(connection_id,campaign_id,kind,value,occurred_at,source,accepted)
    VALUES($1,$2,'campaign-command',$3,$4,$5,$6)
  `, [connectionId, campaignId, action, result.requestedAt, source, result.accepted]);
}

export async function lastAcceptedCampaignCommand(connectionId: number, campaignId: string, since: Date) {
  const { rows: [row] } = await pool.query<{ value: CampaignTimeCommand; source: 'manual' | 'schedule' }>(`
    SELECT value,source FROM marketplace_campaign_activity
    WHERE connection_id=$1 AND campaign_id=$2 AND kind='campaign-command' AND accepted AND occurred_at >= $3
    ORDER BY occurred_at DESC,id DESC LIMIT 1
  `, [connectionId, campaignId, since]);
  return row;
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

export async function campaignActivity(connectionId: number, campaignId: string) {
  const { rows } = await pool.query(`
    SELECT kind,value,occurred_at AS "at",source,accepted
    FROM marketplace_campaign_activity WHERE connection_id=$1 AND campaign_id=$2
    ORDER BY occurred_at DESC,id DESC LIMIT 80
  `, [connectionId, campaignId]);
  return rows;
}

