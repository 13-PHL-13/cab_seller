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
      CREATE TABLE IF NOT EXISTS support_diagnostics (
        id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        source text NOT NULL, problem text NOT NULL, observed_at timestamptz NOT NULL, request_ref text,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(user_id, company_id, source, problem, observed_at)
      );
      CREATE INDEX IF NOT EXISTS support_diagnostics_reporter_idx ON support_diagnostics(user_id, created_at DESC);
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
      CREATE TABLE IF NOT EXISTS support_engagement_windows (
        activity_day date NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        covered int4multirange NOT NULL DEFAULT '{}'::int4multirange,
        PRIMARY KEY (activity_day, user_id)
      );
      CREATE TABLE IF NOT EXISTS support_engagement_sections (
        activity_day date NOT NULL,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        section text NOT NULL,
        seconds integer NOT NULL CHECK (seconds BETWEEN 1 AND 86400),
        PRIMARY KEY (activity_day, user_id, section)
      );
      CREATE INDEX IF NOT EXISTS support_engagement_sections_user_idx
        ON support_engagement_sections(user_id, activity_day);
      CREATE TABLE IF NOT EXISTS support_visit_activity (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        section text NOT NULL,
        kind text NOT NULL,
        bucket bigint NOT NULL,
        active int8multirange NOT NULL DEFAULT '{}'::int8multirange,
        PRIMARY KEY (user_id, section, kind, bucket)
      );
      CREATE INDEX IF NOT EXISTS support_visit_activity_recent_idx ON support_visit_activity(user_id, bucket DESC);
      CREATE INDEX IF NOT EXISTS support_visit_activity_expiry_idx ON support_visit_activity(bucket);
      CREATE UNIQUE INDEX IF NOT EXISTS support_visit_first_report_idx
        ON support_visit_activity(user_id) WHERE kind='first-report';
      CREATE TABLE IF NOT EXISTS support_first_report_coverage (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        marketplace text NOT NULL,
        state text NOT NULL,
        role text NOT NULL,
        first_store text,
        observed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, marketplace, state)
      );
      CREATE TABLE IF NOT EXISTS support_page_speed (
        day date NOT NULL, section text NOT NULL,
        samples integer NOT NULL DEFAULT 0, total_ms bigint NOT NULL DEFAULT 0, over_two_seconds integer NOT NULL DEFAULT 0,
        PRIMARY KEY (day,section)
      );
      ALTER TABLE support_page_speed ADD COLUMN IF NOT EXISTS latency_buckets integer[] NOT NULL DEFAULT '{0,0,0,0,0}';
      CREATE TABLE IF NOT EXISTS support_operation_attempts (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        operation_id uuid NOT NULL,
        kind text NOT NULL CHECK(kind IN ('photo','ad-schedule','bulk-price')),
        attempt smallint NOT NULL CHECK(attempt BETWEEN 1 AND 100),
        outcome text NOT NULL CHECK(outcome IN ('started','sent','partial','failed')),
        updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
        PRIMARY KEY (user_id,company_id,operation_id,kind)
      );
      CREATE INDEX IF NOT EXISTS support_operation_attempts_recent_idx ON support_operation_attempts(updated_at);
      CREATE TABLE IF NOT EXISTS support_operation_steps (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        operation_id uuid NOT NULL,
        visit_id uuid NOT NULL,
        kind text NOT NULL CHECK(kind IN ('photo','ad-schedule','bulk-price','connect-store','cost-import')),
        attempt smallint NOT NULL CHECK(attempt BETWEEN 1 AND 100),
        phase text NOT NULL CHECK(phase IN ('opened','preview','submitted','sent','partial','failed')),
        issue text CHECK(issue IN ('file-format','validation','request')),
        occurred_at timestamptz NOT NULL DEFAULT statement_timestamp(),
        PRIMARY KEY (user_id,company_id,operation_id,kind,attempt,phase)
      );
      CREATE INDEX IF NOT EXISTS support_operation_steps_expiry_idx ON support_operation_steps(occurred_at);
      ALTER TABLE support_operation_attempts DROP CONSTRAINT IF EXISTS support_operation_attempts_kind_check;
      ALTER TABLE support_operation_attempts ADD CONSTRAINT support_operation_attempts_kind_check
        CHECK(kind IN ('photo','ad-schedule','bulk-price','connect-store','cost-import'));
      CREATE TABLE IF NOT EXISTS support_signup_submissions (
        day date NOT NULL, status integer NOT NULL, amount integer NOT NULL DEFAULT 0,
        PRIMARY KEY (day,status)
      );
      CREATE TABLE IF NOT EXISTS support_feedback (
        id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('issue','idea')),
        section text NOT NULL, category text NOT NULL, message text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS support_feedback_period_idx ON support_feedback(created_at DESC);
      CREATE INDEX IF NOT EXISTS support_feedback_author_idx ON support_feedback(company_id,user_id,created_at DESC);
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
  await pool.query("DELETE FROM support_visit_activity WHERE kind<>'first-report' AND bucket<extract(epoch FROM now()-interval '90 days')::bigint / 60");
  await pool.query("DELETE FROM support_page_speed WHERE day < current_date - 30");
  await pool.query("DELETE FROM support_operation_attempts WHERE updated_at < now()-interval '30 days'");
  await pool.query("DELETE FROM support_operation_steps WHERE occurred_at < now()-interval '30 days'");
  await pool.query("DELETE FROM support_diagnostics WHERE created_at < now()-interval '30 days'");
  await pool.query("DELETE FROM support_signup_submissions WHERE day < current_date - 90");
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
    currentClosedTotal: number;
    previousClosedTotal: number;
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
        (count(DISTINCT user_id) FILTER (WHERE activity_day<=today-$1::integer AND activity_day>today-($1::integer*2)))::integer AS previous_total,
        (count(DISTINCT user_id) FILTER (WHERE activity_day>=today-$1::integer AND activity_day<today))::integer AS current_closed_total,
        (count(DISTINCT user_id) FILTER (WHERE activity_day<today-$1::integer))::integer AS previous_closed_total
      FROM support_user_activity_days, limits
      WHERE activity_day>=today-($1::integer*2) AND activity_day<=today
    )
    SELECT (SELECT count(DISTINCT activity.user_id)::integer
      FROM support_user_activity_days activity JOIN users ON users.id=activity.user_id
      WHERE activity.last_seen_at>=statement_timestamp()-interval '5 minutes'
        AND users.status='active') AS online,
      started_on::text AS "startedOn", today::text AS today,
      totals.current_total AS "currentTotal", totals.previous_total AS "previousTotal",
      totals.current_closed_total AS "currentClosedTotal", totals.previous_closed_total AS "previousClosedTotal",
      coalesce((SELECT json_agg(daily ORDER BY date) FROM daily), '[]'::json) AS days
    FROM limits CROSS JOIN totals`, [period, supportActivityTimezone]);
  return result.rows[0];
}

export const engagementSections = [
  'dashboard', 'sales', 'abc-xyz', 'promotion', 'campaigns', 'actions', 'search', 'inbox',
  'wb-auto-replies', 'products', 'catalog', 'prices', 'minimum', 'barcodes', 'photo-tests',
  'inventory', 'finance', 'unit', 'quality', 'events', 'settings', 'team', 'tasks',
  'support', 'chats', 'marketplaces', 'invitations',
] as const;
export const supportEventSections = {
  'photo-ready': 'photo-tests',
  'photo-queued': 'photo-tests',
  'schedule-saved': 'campaigns',
  'price-previewed': 'prices',
  'prices-submitted': 'prices',
  'first-report': 'dashboard',
} as const;

export async function recordPageSpeed(section: string, milliseconds: number) {
  const bucket = milliseconds <= 2000 ? 0 : milliseconds <= 10_000 ? 1 : milliseconds <= 30_000 ? 2 : milliseconds <= 120_000 ? 3 : 4;
  const counts = [0, 0, 0, 0, 0];
  counts[bucket] = 1;
  await pool.query(`
    INSERT INTO support_page_speed AS speed(day,section,samples,total_ms,over_two_seconds,latency_buckets)
    VALUES((now() AT TIME ZONE 'Europe/Moscow')::date,$1,1,$2::bigint,($2::bigint>2000)::int,$3::integer[])
    ON CONFLICT (day,section) DO UPDATE SET samples=speed.samples+1,
      total_ms=speed.total_ms+excluded.total_ms, over_two_seconds=speed.over_two_seconds+excluded.over_two_seconds,
      latency_buckets=ARRAY[speed.latency_buckets[1]+excluded.latency_buckets[1], speed.latency_buckets[2]+excluded.latency_buckets[2],
        speed.latency_buckets[3]+excluded.latency_buckets[3], speed.latency_buckets[4]+excluded.latency_buckets[4],
        speed.latency_buckets[5]+excluded.latency_buckets[5]]`, [section, milliseconds, counts]);
}

export async function recordSignupSubmission(status: number) {
  await pool.query(`
    INSERT INTO support_signup_submissions AS event(day,status,amount)
    VALUES((now() AT TIME ZONE $2::text)::date,$1,1)
    ON CONFLICT (day,status) DO UPDATE SET amount=event.amount+1`, [status, supportActivityTimezone]);
}

export async function listSignupSubmissions(period: number) {
  const { rows } = await pool.query(`SELECT status,sum(amount)::int AS count FROM support_signup_submissions
    WHERE day>=(now() AT TIME ZONE $2::text)::date-($1::int-1) GROUP BY status ORDER BY status`,
  [period, supportActivityTimezone]);
  return rows;
}

export async function recordSupportEvent(userId: string, event: keyof typeof supportEventSections) {
  await pool.query(`
    INSERT INTO support_visit_activity(user_id,section,kind,bucket)
    VALUES($1,$2,$3,floor(extract(epoch FROM statement_timestamp()) / 60)::bigint)
    ON CONFLICT DO NOTHING`, [userId, supportEventSections[event], event]);
}

export async function recordFirstReportCoverage(userId: string, role: string, marketplace: string, state: string) {
  await pool.query(`
    INSERT INTO support_first_report_coverage(user_id,role,marketplace,state,first_store)
    VALUES ($1::uuid,$2,$3,$4,(SELECT marketplace FROM marketplace_connections
      WHERE owner_id=$1::uuid::text AND marketplace IN ('ozon','wildberries') ORDER BY created_at,id LIMIT 1))
    ON CONFLICT DO NOTHING`, [userId, role, marketplace, state]);
}

export async function loadFirstReportCoverage(period: number, userId?: string) {
  const { rows } = await pool.query(`
    SELECT r.marketplace,r.state,r.role,r.first_store AS "firstStore",count(*)::int AS users,min(r.observed_at) AS "firstAt"
    FROM support_first_report_coverage r JOIN users u ON u.id=r.user_id
    WHERE ($2::uuid IS NULL AND u.created_at>=now()-$1::int*interval '1 day') OR r.user_id=$2
    GROUP BY r.marketplace,r.state,r.role,r.first_store
    ORDER BY r.marketplace,r.role,r.state,r.first_store`, [period, userId ?? null]);
  return rows;
}
export async function recordSupportOperation(userId: string, companyId: string, operationId: string, kind: string,
  attempt: number, outcome: string, step?: { visitId: string; phase: string; issue?: string }) {
  await pool.query(`
    WITH updated AS (
    INSERT INTO support_operation_attempts AS previous(user_id,company_id,operation_id,kind,attempt,outcome)
    VALUES($1,$2,$3,$4,$5,$6)
    ON CONFLICT(user_id,company_id,operation_id,kind) DO UPDATE
      SET attempt=EXCLUDED.attempt,outcome=EXCLUDED.outcome,updated_at=EXCLUDED.updated_at
    WHERE previous.attempt<EXCLUDED.attempt OR
      (previous.attempt=EXCLUDED.attempt AND previous.outcome='started' AND EXCLUDED.outcome<>'started')
    RETURNING operation_id
    )
    INSERT INTO support_operation_steps(user_id,company_id,operation_id,kind,attempt,visit_id,phase,issue)
    SELECT $1,$2,$3,$4,$5,$7::uuid,$8::text,$9::text WHERE $7::uuid IS NOT NULL
    ON CONFLICT DO NOTHING`,
  [userId, companyId, operationId, kind, attempt, outcome, step?.visitId ?? null, step?.phase ?? null, step?.issue ?? null]);
}

export async function loadSupportOperationVisits(kind: string) {
  return (await pool.query(`
    WITH affected AS (
      SELECT user_id, company_id, operation_id, kind
      FROM support_operation_attempts
      WHERE kind=$1 AND updated_at>=now()-interval '7 days'
        AND (outcome IN ('failed','partial') OR outcome='started' AND updated_at<now()-interval '15 minutes')
      ORDER BY updated_at DESC LIMIT 250
    ), visits AS (
      SELECT s.user_id,s.visit_id,min(s.occurred_at) AS started,max(s.occurred_at) AS last
      FROM affected a JOIN support_operation_steps s USING(user_id,company_id,operation_id,kind)
      GROUP BY s.user_id,s.visit_id ORDER BY last DESC LIMIT 50
    )
    SELECT v.user_id AS "userId",v.visit_id AS "visitId",v.started AS "startedAt",v.last AS "lastAt",
      (SELECT json_agg(json_build_object(
          'attempt', step.attempt, 'phase', step.phase, 'issue', step.issue, 'operationId', step.operation_id,
          'offset', greatest(0,floor(extract(epoch FROM step.occurred_at-v.started))::int))
          ORDER BY step.occurred_at, step.attempt, step.phase)
       FROM (
         SELECT s.operation_id,s.attempt,s.phase,s.issue,s.occurred_at
         FROM affected a JOIN support_operation_steps s USING(user_id,company_id,operation_id,kind)
         WHERE s.user_id=v.user_id AND s.visit_id=v.visit_id
         ORDER BY s.occurred_at DESC LIMIT 40
       ) step) AS steps
    FROM visits v ORDER BY v.last DESC`, [kind])).rows;
}

export async function loadSupportOperations() {
  return (await pool.query(`
    SELECT kind, count(*)::integer AS started,
      count(DISTINCT user_id)::integer AS "accountsStarted",
      count(DISTINCT user_id) FILTER (WHERE outcome='sent')::integer AS "accountsCompleted",
      count(DISTINCT user_id) FILTER (WHERE outcome='failed' OR outcome='started' AND updated_at<now()-interval '15 minutes')::integer AS "accountsWithIssues",
      count(*) FILTER (WHERE attempt>1)::integer AS retried,
      count(*) FILTER (WHERE outcome='sent')::integer AS sent,
      count(*) FILTER (WHERE outcome='partial')::integer AS partial,
      count(*) FILTER (WHERE outcome='failed')::integer AS failed,
      count(*) FILTER (WHERE outcome='started' AND updated_at<now()-interval '15 minutes')::integer AS unfinished
    FROM support_operation_attempts
    WHERE updated_at>=now()-interval '7 days'
    GROUP BY kind ORDER BY kind`)).rows;
}

export async function loadSupportOperationWeeks() {
  return (await pool.query(`
    WITH pilot(kind) AS (VALUES ('photo'), ('ad-schedule'), ('cost-import')),
    bounds AS (SELECT (date_trunc('day',now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow') AS today),
    recent AS (
      SELECT s.* FROM support_operation_steps s JOIN pilot p USING (kind), bounds b
      WHERE s.occurred_at >= b.today - interval '14 days' AND s.occurred_at < b.today
    ), runs AS (
      SELECT user_id,company_id,operation_id,kind,min(occurred_at) AS started,
        bool_or(phase='preview') AS previewed, bool_or(phase='submitted') AS submitted,
        bool_or(phase='sent') AS done,
        bool_or(phase='sent' AND attempt=1) AS first_done,
        bool_or(attempt>1) AS retried, bool_or(phase='sent' AND attempt>1) AS retry_done
      FROM recent GROUP BY user_id,company_id,operation_id,kind
    ), bucketed AS (
      SELECT r.*, CASE WHEN started >= b.today-interval '7 days' THEN 'current' ELSE 'previous' END AS period
      FROM runs r CROSS JOIN bounds b
    ), users_week AS (
      SELECT kind,period,user_id,count(*) AS repeats,bool_or(done) AS done,
        bool_or(previewed) AS previewed,bool_or(submitted) AS submitted,
        bool_or(first_done) AS first_done,bool_or(retried) AS retried,bool_or(retry_done) AS retry_done
      FROM bucketed GROUP BY kind,period,user_id
    ), failure AS (
      SELECT u.kind,u.period,u.user_id,COALESCE(last.phase,'opened') AS phase,
        row_number() OVER (PARTITION BY u.kind,u.period,u.user_id ORDER BY f.occurred_at) AS ranking
      FROM bucketed u JOIN recent f USING (user_id,company_id,operation_id,kind)
      LEFT JOIN LATERAL (SELECT s.phase FROM recent s WHERE s.user_id=f.user_id AND s.company_id=f.company_id
        AND s.operation_id=f.operation_id AND s.kind=f.kind AND s.attempt=f.attempt AND s.occurred_at<=f.occurred_at
        AND s.phase IN ('opened','preview','submitted') ORDER BY s.occurred_at DESC,
        array_position(ARRAY['opened','preview','submitted'],s.phase) DESC LIMIT 1) last ON true
      WHERE f.phase IN ('failed','partial')
    ), dominant AS (
      SELECT kind,period,phase,count(*)::int AS accounts,
        row_number() OVER (PARTITION BY kind,period ORDER BY count(*) DESC,phase) AS ranking
      FROM failure WHERE ranking=1 GROUP BY kind,period,phase
    )
    SELECT p.kind,w.period,count(u.user_id)::int AS started,
      count(*) FILTER (WHERE u.previewed)::int AS previewed,
      count(*) FILTER (WHERE u.submitted)::int AS submitted,
      count(*) FILTER (WHERE u.done)::int AS completed,
      count(*) FILTER (WHERE u.first_done)::int AS "firstSuccess",
      count(*) FILTER (WHERE u.retried)::int AS "retryAccounts",
      count(*) FILTER (WHERE u.retry_done)::int AS "retrySuccess",
      count(*) FILTER (WHERE u.repeats > 1)::int AS repeated,
      d.phase AS "firstIssue",d.accounts AS "affectedAccounts",
      (b.today-(CASE WHEN w.period='current' THEN 7 ELSE 14 END)*interval '1 day') AS "from",
      (b.today-(CASE WHEN w.period='current' THEN 0 ELSE 7 END)*interval '1 day') AS "until"
    FROM pilot p CROSS JOIN (VALUES ('current'),('previous')) w(period) CROSS JOIN bounds b
    LEFT JOIN users_week u ON u.kind=p.kind AND u.period=w.period
    LEFT JOIN dominant d ON d.kind=p.kind AND d.period=w.period AND d.ranking=1
    GROUP BY p.kind,w.period,d.phase,d.accounts,b.today ORDER BY p.kind,w.period
  `)).rows;
}

export async function loadSupportActivation(period: number, userId?: string) {
  const { rows } = await pool.query(`
    WITH cohort AS (
      SELECT u.id,u.created_at,u.email_verified_at
      FROM users u
      WHERE ($2::uuid IS NULL AND u.created_at>=now()-$1::int*interval '1 day') OR u.id=$2
    ), milestones AS (
      SELECT u.id,u.created_at,u.email_verified_at,shop.connected,report.opened
      FROM cohort u
      LEFT JOIN LATERAL (
        SELECT min(c.created_at) AS connected FROM company_memberships m
        JOIN marketplace_connections c ON c.company_id=m.company_id
        WHERE m.user_id=u.id AND c.owner_id=u.id::text
          AND c.marketplace IN ('ozon','wildberries') AND c.created_at>=u.email_verified_at
      ) shop ON true
      LEFT JOIN LATERAL (
        SELECT min(greatest(to_timestamp(v.bucket*60),shop.connected)) AS opened FROM support_visit_activity v
        WHERE v.user_id=u.id AND v.kind='first-report' AND v.section='dashboard'
          AND v.bucket>=floor(extract(epoch FROM shop.connected)/60)::bigint
      ) report ON true
    )
    SELECT count(*)::int AS registered,
      count(email_verified_at)::int AS confirmed,count(connected)::int AS connected,count(opened)::int AS "openedReport",
      round(percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM opened-created_at)))::int AS "medianSeconds",
      min(created_at) AS "registeredAt",min(email_verified_at) AS "confirmedAt",min(connected) AS "connectedAt",min(opened) AS "openedAt"
    FROM milestones`, [period, userId ?? null]);
  return rows[0];
}

export async function loadSupportVisits(userId: string, period: number) {
  const { rows } = await pool.query(`
    WITH entries AS (
      SELECT section,kind,bucket,active,
        coalesce(lower(active), bucket*60) AS started,
        coalesce(upper(active), bucket*60) AS finished
      FROM support_visit_activity
      WHERE user_id=$1 AND bucket>=extract(epoch FROM now()-$2*interval '1 day')::bigint / 60
    ), next_entries AS (
      SELECT *, max(finished) OVER (ORDER BY started,section,kind,bucket ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS preceding
      FROM entries
    ), numbered AS (
      SELECT *, sum(CASE WHEN preceding IS NULL OR started-preceding>1800 THEN 1 ELSE 0 END)
        OVER (ORDER BY started,section,kind,bucket) AS visit
      FROM next_entries
    ), visits AS (
      SELECT visit,min(started) AS started,max(finished) AS finished,range_agg(active) AS ranges,
        array_agg(DISTINCT section ORDER BY section) AS sections
      FROM numbered GROUP BY visit ORDER BY finished DESC LIMIT 50
    )
    SELECT to_timestamp(v.started) AS "startedAt",to_timestamp(v.finished) AS "lastAt",
      (SELECT coalesce(sum(upper(part)-lower(part)),0)::int FROM unnest(v.ranges) AS bounds(part)) AS seconds,
      v.sections, coalesce((SELECT json_agg(e ORDER BY e.at)
        FROM (SELECT kind,to_timestamp(n.started) AS at FROM numbered n
          WHERE n.visit=v.visit AND n.kind<>'engagement' ORDER BY n.started LIMIT 50) e), '[]') AS events
    FROM visits v ORDER BY v.finished DESC`, [userId, period]);
  return rows;
}

export async function recordSupportEngagement(userId: string, section: string, from: number, to: number) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: windows } = await client.query<{ day: string; start: number; end: number }>(`
      WITH sample AS (
        SELECT to_timestamp($1) AT TIME ZONE $3 AS first, to_timestamp($2) AT TIME ZONE $3 AS last
      )
      SELECT day::date::text AS day,
        extract(epoch FROM greatest(first, day) - day)::int AS start,
        extract(epoch FROM least(last, day + interval '1 day') - day)::int AS end
      FROM sample CROSS JOIN LATERAL generate_series(date_trunc('day', first), date_trunc('day', last), interval '1 day') days(day)
      WHERE last > day ORDER BY day`, [from, to, supportActivityTimezone]);
    for (const window of windows) {
      await client.query(`
        INSERT INTO support_engagement_windows(activity_day, user_id) VALUES($1,$2)
        ON CONFLICT DO NOTHING`, [window.day, userId]);
      const { rows: [previous] } = await client.query<{ covered: string }>(`
        SELECT covered::text FROM support_engagement_windows WHERE activity_day=$1 AND user_id=$2 FOR UPDATE`, [window.day, userId]);
      const { rows: [added] } = await client.query<{ seconds: number }>(`
        SELECT coalesce(sum(upper(part) - lower(part)),0)::int AS seconds
        FROM unnest(int4multirange(int4range($1,$2)) - $3::int4multirange) parts(part)`, [window.start, window.end, previous!.covered]);
      if (!added?.seconds) continue;
      await client.query(`
        UPDATE support_engagement_windows SET covered=covered + int4multirange(int4range($3,$4))
        WHERE activity_day=$1 AND user_id=$2`, [window.day, userId, window.start, window.end]);
      await client.query(`
        INSERT INTO support_engagement_sections(activity_day,user_id,section,seconds) VALUES($1,$2,$3,$4)
        ON CONFLICT(activity_day,user_id,section) DO UPDATE SET seconds=support_engagement_sections.seconds+EXCLUDED.seconds`,
      [window.day, userId, section, added.seconds]);
    }
    await client.query(`
      INSERT INTO support_visit_activity(user_id,section,kind,bucket,active)
      VALUES($1,$2,'engagement',$3::bigint / 60,int8multirange(int8range($3::bigint,$4::bigint)))
      ON CONFLICT(user_id,section,kind,bucket) DO UPDATE SET active =
        support_visit_activity.active + EXCLUDED.active`, [userId, section, from, to]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function loadSupportEngagement(period: number, userId?: string, range?: { from: string; to: string }) {
  const { rows: [data] } = await pool.query(`
    WITH current_day AS (
      SELECT (now() AT TIME ZONE $2)::date AS today,
        (SELECT min(activity_day) FROM support_engagement_sections) AS started
    ), limits AS (
      SELECT today, started, coalesce($4::date,today-$1::int+1) AS first,
        coalesce($5::date,today) AS last FROM current_day
    ), observations AS (
      SELECT s.*, s.activity_day >= first AS current_period
      FROM support_engagement_sections s, limits
      WHERE s.activity_day >= first-(last-first+1) AND s.activity_day <= last
        AND ($3::uuid IS NULL OR s.user_id=$3::uuid)
    ), sections AS (
      SELECT section, coalesce(sum(seconds) FILTER (WHERE current_period),0)::float8 AS seconds,
        coalesce(sum(seconds) FILTER (WHERE NOT current_period),0)::float8 AS previous,
        count(DISTINCT user_id) FILTER (WHERE current_period)::int AS users
      FROM observations GROUP BY section
    ), days AS (
      SELECT activity_day::text AS date, sum(seconds)::float8 AS seconds FROM observations GROUP BY activity_day
    )
    SELECT today::text, started::text AS "startedOn", first::text AS "from", last::text AS "to",
      coalesce(sum(seconds) FILTER (WHERE current_period),0)::float8 AS total,
      coalesce(sum(seconds) FILTER (WHERE NOT current_period),0)::float8 AS previous,
      count(DISTINCT user_id) FILTER (WHERE current_period)::int AS users,
      count(DISTINCT activity_day) FILTER (WHERE current_period)::int AS "activeDays",
      coalesce((SELECT json_agg(sections ORDER BY seconds DESC, section) FROM sections),'[]'::json) AS sections,
      coalesce((SELECT json_agg(days ORDER BY date) FROM days),'[]'::json) AS days
    FROM limits LEFT JOIN observations ON true GROUP BY today, started, first, last`,
  [period, supportActivityTimezone, userId ?? null, range?.from ?? null, range?.to ?? null]);
  return data;
}

export async function loadSupportActivityDetails(period: number, page: number, size: number, range?: { from: string; to: string }) {
  const { rows: [data] } = await pool.query(`
    WITH latest AS (
      SELECT (now() AT TIME ZONE $2)::date AS today
    ), limits AS (
      SELECT coalesce($5::date,today-$1::int+1) AS first, coalesce($6::date,today) AS last FROM latest
    ), visits AS (
      SELECT user_id, max(last_seen_at) AS last_seen, count(*)::int AS days
      FROM support_user_activity_days, limits WHERE activity_day BETWEEN first AND last GROUP BY user_id
    ), active AS (
      SELECT u.id, u.email, v.days, v.last_seen AS "lastActiveAt"
      FROM visits v JOIN users u ON u.id=v.user_id ORDER BY v.last_seen DESC,u.id LIMIT $3 OFFSET $4
    ), by_user AS (
      SELECT s.user_id, sum(s.seconds)::float8 AS seconds, array_agg(DISTINCT s.section ORDER BY s.section) AS sections
      FROM support_engagement_sections s JOIN active a ON a.id=s.user_id CROSS JOIN limits
      WHERE s.activity_day BETWEEN first AND last GROUP BY s.user_id
    ), reports AS (
      SELECT a.*, coalesce(b.seconds,0) AS seconds, coalesce(b.sections,'{}'::text[]) AS sections
      FROM active a LEFT JOIN by_user b ON b.user_id=a.id
    )
    SELECT first::text AS "from", last::text AS "to", (SELECT count(*)::int FROM visits) AS total,
      coalesce((SELECT json_agg(reports ORDER BY reports."lastActiveAt" DESC, reports.id) FROM reports),'[]'::json) AS users
    FROM limits`, [period, supportActivityTimezone, size, page * size, range?.from ?? null, range?.to ?? null]);
  return { ...data, pageSize: size };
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
