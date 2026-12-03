import { pool } from '@workspace/db';
import type { Request } from 'express';

export async function ensureSupportSchema(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('navigator-support-v1'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS support_screenshots (
        id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        section text NOT NULL, description text NOT NULL, image bytea,
        created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
        revoked_at timestamptz, UNIQUE (user_id, company_id)
      );
      CREATE TABLE IF NOT EXISTS support_screenshot_views (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        screenshot_id uuid NOT NULL, operator_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        viewed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS support_screenshot_views_reporter_idx
        ON support_screenshot_views(user_id, company_id, viewed_at DESC);
      CREATE TABLE IF NOT EXISTS support_recent_errors (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        section text NOT NULL, request_ref text NOT NULL, status integer NOT NULL,
        occurred_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (user_id, company_id)
      );
      CREATE TABLE IF NOT EXISTS support_user_activity_days (
        activity_day date NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        last_seen_at timestamptz NOT NULL,
        PRIMARY KEY (activity_day, user_id)
      );
      CREATE INDEX IF NOT EXISTS support_user_activity_last_seen_idx
        ON support_user_activity_days(last_seen_at);
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function purgeExpiredSupportScreenshots(): Promise<void> {
  await pool.query("UPDATE support_screenshots SET image=NULL, description='' WHERE image IS NOT NULL AND expires_at<=now()");
}

export const supportActivityTimezone = 'Asia/Yekaterinburg';

export async function recordSupportActivity(userId: string): Promise<void> {
  await pool.query(`
    INSERT INTO support_user_activity_days(activity_day, user_id, last_seen_at)
    VALUES((statement_timestamp() AT TIME ZONE $2)::date, $1, statement_timestamp())
    ON CONFLICT(activity_day, user_id) DO UPDATE SET last_seen_at=EXCLUDED.last_seen_at
    WHERE support_user_activity_days.last_seen_at<=EXCLUDED.last_seen_at-interval '1 minute'`,
  [userId, supportActivityTimezone]);
}

export async function loadSupportActivity(period: number) {
  const result = await pool.query<{
    online: number;
    startedOn: string | null;
    today: string;
    currentTotal: number;
    previousTotal: number;
    days: Array<{ date: string; active: number }>;
  }>(`
    WITH limits AS (
      SELECT (statement_timestamp() AT TIME ZONE $2)::date AS today,
        (SELECT activity_day FROM support_user_activity_days ORDER BY activity_day LIMIT 1) AS started_on
    ), daily AS (
      SELECT activity_day AS date, count(*)::integer AS active
      FROM support_user_activity_days, limits
      WHERE activity_day>today-($1::integer*2) AND activity_day<=today
      GROUP BY activity_day
    ), totals AS (
      SELECT (count(DISTINCT user_id) FILTER (WHERE activity_day>today-$1::integer))::integer AS current_total,
        (count(DISTINCT user_id) FILTER (WHERE activity_day<=today-$1::integer))::integer AS previous_total
      FROM support_user_activity_days, limits
      WHERE activity_day>today-($1::integer*2) AND activity_day<=today
    )
    SELECT (SELECT count(DISTINCT activity.user_id)::integer
      FROM support_user_activity_days activity JOIN users ON users.id=activity.user_id
      WHERE activity.last_seen_at>=statement_timestamp()-interval '5 minutes'
        AND users.status='active') AS online,
      started_on::text AS "startedOn", today::text AS today,
      totals.current_total AS "currentTotal", totals.previous_total AS "previousTotal",
      coalesce((SELECT json_agg(daily ORDER BY date) FROM daily), '[]'::json) AS days
    FROM limits CROSS JOIN totals`, [period, supportActivityTimezone]);
  return result.rows[0];
}

export function recordSupportError(req: Request, status: number): Promise<unknown> | undefined {
  if (status < 500 || !req.userId || !req.companyId) return;
  const section = req.originalUrl.match(/^\/api\/([a-z][a-z0-9-]{0,36})(?:[/?]|$)/)?.[1];
  if (!section || section === 'support') return;
  return pool.query(`
    INSERT INTO support_recent_errors(user_id,company_id,section,request_ref,status)
    VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(user_id,company_id) DO UPDATE SET section=EXCLUDED.section,
      request_ref=EXCLUDED.request_ref,status=EXCLUDED.status,occurred_at=now()`,
  [req.userId, req.companyId, section, String(req.id ?? '').slice(0, 80), status]);
}
