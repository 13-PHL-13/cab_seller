import { randomUUID } from 'node:crypto';
import { pool } from '@workspace/db';
import { json, Router, type IRouter, type Request } from 'express';
import { requireUser } from '../middlewares/requireUser';
import { isSupportId, isSupportOperator, readSupportScreenshot, SUPPORT_SCREENSHOT_HOURS } from '../lib/support-policy';
import { engagementSections, listSignupSubmissions, loadSupportActivation, loadSupportActivity, loadSupportActivityDetails, loadSupportEngagement, loadSupportVisits, recordPageSpeed, recordSupportActivity,
  loadSupportOperations, loadSupportOperationVisits, loadSupportOperationWeeks, recordSupportEngagement, recordSupportEvent, recordSupportOperation, supportActivityTimezone, supportEventSections } from '../lib/support-store';
import { requireSameOrigin } from './auth';
import { loadFirstReportCoverage, recordFirstReportCoverage } from '../lib/support-store';

const router: IRouter = Router();
const operator = (req: Request) => isSupportOperator(req.userId, process.env.SUPPORT_OPERATOR_USER_IDS);
const pageSize = 25;
const operationKinds = ['photo', 'ad-schedule', 'bulk-price', 'connect-store', 'cost-import'];
const feedbackKinds = ['issue', 'idea'] as const;
const feedbackCategories = ['data', 'speed', 'operation', 'navigation', 'access', 'other'] as const;
const feedbackSections: readonly string[] = [...engagementSections, 'other'];
const feedbackLimit = 20;

router.use('/support', requireUser, (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/support', async (req, res) => {
  const [screenshots, views] = await Promise.all([
    pool.query(`SELECT id, section, created_at AS "createdAt", expires_at AS "expiresAt",
      image IS NOT NULL AND expires_at>now() AS active
      FROM support_screenshots WHERE user_id=$1 AND company_id=$2`, [req.userId, req.companyId]),
    pool.query(`SELECT v.screenshot_id AS "screenshotId", v.viewed_at AS "viewedAt", right(v.operator_id::text, 8) AS "operatorRef"
      FROM support_screenshot_views v
      WHERE v.user_id=$1 AND v.company_id=$2 ORDER BY v.viewed_at DESC LIMIT 20`, [req.userId, req.companyId]),
  ]);
  res.json({ canViewUsers: operator(req), screenshot: screenshots.rows[0] ?? null, views: views.rows });
});

router.get('/support/feedback', async (req, res) => {
  const { rows } = await pool.query(
    'SELECT id,kind,section,category,message,created_at AS "createdAt" FROM support_feedback WHERE user_id=$1 AND company_id=$2 ORDER BY created_at DESC,id DESC LIMIT 10',
    [req.userId, req.companyId],
  );
  res.json({ items: rows });
});

router.post('/support/feedback', requireSameOrigin, json({ limit: '12kb' }), async (req, res) => {
  const { id, kind, section, category } = req.body ?? {};
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!isSupportId(id) || !feedbackKinds.some(value => value === kind) || !feedbackSections.some(value => value === section) ||
      !feedbackCategories.some(value => value === category) || message.length < 3 || message.length > 1500) {
    res.status(400).json({ error: 'Выберите раздел и тему и добавьте описание от 3 до 1500 символов.' }); return;
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`support-feedback:${req.userId}`]);
    const { rows: [previous] } = await client.query(
      'SELECT id,kind,section,category,message,created_at AS "createdAt" FROM support_feedback WHERE id=$1 AND user_id=$2 AND company_id=$3',
      [id, req.userId, req.companyId],
    );
    if (previous) {
      await client.query('COMMIT');
      if (previous.kind !== kind || previous.section !== section || previous.category !== category || previous.message !== message) {
        res.status(409).json({ error: 'Это сообщение уже отправлено. Создайте новое обращение.' }); return;
      }
      res.json(previous); return;
    }
    const { rows: [{ count }] } = await client.query(
      `SELECT count(*)::int AS count FROM support_feedback WHERE user_id=$1 AND company_id=$2
       AND created_at>now()-interval '1 hour'`, [req.userId, req.companyId],
    );
    if (count >= feedbackLimit) {
      await client.query('COMMIT');
      res.set('Retry-After', '3600').status(429).json({ error: 'Достигнут лимит обращений. Повторите отправку позже.' }); return;
    }
    const { rows: [saved] } = await client.query(
      `INSERT INTO support_feedback(id,user_id,company_id,kind,section,category,message) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT(id) DO NOTHING RETURNING id,kind,section,category,message,created_at AS "createdAt"`,
      [id, req.userId, req.companyId, kind, section, category, message],
    );
    await client.query('COMMIT');
    if (!saved) { res.status(409).json({ error: 'Создайте новое обращение.' }); return; }
    res.status(201).json(saved);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

router.post('/support/activity', requireSameOrigin, async (req, res) => {
  await recordSupportActivity(req.userId!);
  res.sendStatus(204);
});

router.post('/support/diagnostics', requireSameOrigin, json({ limit: '1kb' }), async (req, res) => {
  const { source, problem, observedAt, requestRef, consent } = req.body ?? {};
  const time = typeof observedAt === 'string' ? Date.parse(observedAt) : NaN;
  if (consent !== true || typeof source !== 'string' || !/^[a-z][a-z0-9-]{1,60}$/.test(source)
      || !['subscription', 'credential', 'permission', 'rate-limit', 'transport', 'provider', 'response-shape'].includes(problem)
      || !Number.isFinite(time) || time > Date.now() + 60_000 || time < Date.now() - 86_400_000) {
    res.status(400).json({ error: 'Проверьте сведения и подтвердите отправку диагностики.' }); return;
  }
  const reference = typeof requestRef === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(requestRef) ? requestRef : null;
  const { rows: [diagnosis] } = await pool.query(`
    INSERT INTO support_diagnostics(id,user_id,company_id,source,problem,observed_at,request_ref)
    VALUES($1,$2,$3,$4,$5,$6,(SELECT request_ref FROM support_recent_errors
      WHERE user_id=$2 AND company_id=$3 AND request_ref=$7 LIMIT 1))
    ON CONFLICT(user_id,company_id,source,problem,observed_at) DO UPDATE SET source=EXCLUDED.source
    RETURNING id`,
  [randomUUID(), req.userId, req.companyId, source, problem, new Date(time), reference]);
  res.status(201).json({ id: diagnosis.id });
});

router.post('/support/engagement', requireSameOrigin, json({ limit: '1kb' }), async (req, res) => {
  const { section, from, to } = req.body ?? {};
  const now = Math.floor(Date.now() / 1000);
  if (!engagementSections.some(key => key === section) || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
      to - from < 1 || to - from > 35 || from < now - 300 || to > now + 5) {
    res.sendStatus(400);
    return;
  }
  const end = Math.min(now, to);
  if (end > from) await recordSupportEngagement(req.userId!, section, from, end);
  res.sendStatus(204);
});

router.post('/support/events', requireSameOrigin, json({ limit: '1kb' }), async (req, res) => {
  const { event } = req.body ?? {};
  if (typeof event !== 'string' || !Object.hasOwn(supportEventSections, event)) { res.sendStatus(400); return; }
  await recordSupportEvent(req.userId!, event as keyof typeof supportEventSections);
  res.sendStatus(204);
});

router.post('/support/first-report-coverage', requireSameOrigin, json({ limit: '1kb' }), async (req, res) => {
  const { marketplace, state } = req.body ?? {};
  if (!['ozon', 'wildberries', 'all'].includes(marketplace) || !['waiting', 'partial', 'empty', 'complete'].includes(state)) {
    res.sendStatus(400); return;
  }
  await recordFirstReportCoverage(req.userId!, req.companyRole ?? 'employee', marketplace, state);
  res.sendStatus(204);
});

router.post('/support/page-speed', requireSameOrigin, json({ limit: '1kb' }), async (req, res) => {
  const { section, milliseconds, stage = 'interface' } = req.body ?? {};
  const max = stage === 'interface' ? 30_000 : 86_400_000;
  if (!engagementSections.some(key => key === section) || !Number.isInteger(milliseconds) || milliseconds < 1 || milliseconds > max ||
      !['interface', 'saved', 'current'].includes(stage)) {
    res.sendStatus(400);
    return;
  }
  await recordPageSpeed(stage === 'interface' ? section : stage + ':' + section, milliseconds);
  res.sendStatus(204);
});

router.post('/support/operation', requireSameOrigin, json({ limit: '1kb' }), async (req, res) => {
  const { operationId, kind, attempt, outcome, visitId, phase, issue } = req.body ?? {};
  const stepOutcome = phase === 'opened' || phase === 'preview' || phase === 'submitted' ? 'started' : phase;
  const hasStep = visitId !== undefined || phase !== undefined || issue !== undefined;
  if (!req.companyId || typeof operationId !== 'string' || !isSupportId(operationId) ||
    !operationKinds.includes(kind) ||
    !Number.isInteger(attempt) || attempt < 1 || attempt > 100 ||
    !['started', 'sent', 'partial', 'failed'].includes(outcome) ||
    (hasStep && (typeof visitId !== 'string' || !isSupportId(visitId) ||
      !['opened', 'preview', 'submitted', 'sent', 'partial', 'failed'].includes(phase) || stepOutcome !== outcome ||
      (issue !== undefined && (phase !== 'failed' || !['file-format', 'validation', 'request'].includes(issue)))))) {
    res.sendStatus(400); return;
  }
  await recordSupportOperation(req.userId!, req.companyId, operationId, kind, attempt, outcome, hasStep ? { visitId, phase, issue } : undefined);
  res.sendStatus(204);
});

router.post('/support/screenshots', requireSameOrigin, json({ limit: '3mb' }), async (req, res) => {
  const { section, description, screenshot, consent } = req.body ?? {};
  if (consent !== true || typeof section !== 'string' || !section.trim() || section.length > 100 ||
      typeof description !== 'string' || !description.trim() || description.length > 500) {
    res.status(400).json({ error: 'Укажите раздел, опишите ошибку и подтвердите доступ поддержки.' });
    return;
  }
  const image = readSupportScreenshot(screenshot);
  if (!image) {
    res.status(400).json({ error: 'Выберите снимок в формате PNG размером до 2 МБ.' });
    return;
  }
  const result = await pool.query(`
    INSERT INTO support_screenshots(id,user_id,company_id,section,description,image,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,now()+$7*interval '1 hour')
    ON CONFLICT(user_id,company_id) DO UPDATE SET id=EXCLUDED.id, section=EXCLUDED.section,
      description=EXCLUDED.description, image=EXCLUDED.image, expires_at=EXCLUDED.expires_at, created_at=now(), revoked_at=NULL
    RETURNING id, section, created_at AS "createdAt", expires_at AS "expiresAt", true AS active`,
  [randomUUID(), req.userId, req.companyId, section.trim(), description.trim(), image, SUPPORT_SCREENSHOT_HOURS]);
  res.status(201).json(result.rows[0]);
});

router.delete('/support/screenshots/:id', requireSameOrigin, async (req, res) => {
  if (!isSupportId(req.params.id)) { res.sendStatus(404); return; }
  await pool.query(`UPDATE support_screenshots SET image=NULL, description='', revoked_at=now()
    WHERE id=$1 AND user_id=$2 AND company_id=$3 AND image IS NOT NULL`, [req.params.id, req.userId, req.companyId]);
  res.sendStatus(204);
});

router.use('/support/users', (req, res, next) => {
  if (!operator(req)) {
    res.status(403).json({ error: 'Реестр доступен сотрудникам поддержки.' });
    return;
  }
  next();
});

function registryPeriod(value: unknown) {
  return value === '7' ? 7 : value === '90' ? 90 : 30;
}

router.get('/support/users/feedback', async (req, res) => {
  const period = registryPeriod(req.query.period);
  const { kind, section, category } = req.query;
  if (kind !== undefined || section !== undefined || category !== undefined) {
    if (!feedbackKinds.some(value => value === kind) || !feedbackSections.some(value => value === section) ||
        !feedbackCategories.some(value => value === category)) {
      res.status(400).json({ error: 'Выберите существующую группу обращений.' }); return;
    }
    const page = Math.max(1, Math.min(1000, Math.trunc(Number(req.query.page)) || 1));
    const { rows } = await pool.query(
      `SELECT id,user_id AS "userId",company_id AS "companyId",kind,section,category,message,created_at AS "createdAt"
       FROM support_feedback WHERE created_at>=now()-$1::int*interval '1 day' AND kind=$2 AND section=$3 AND category=$4
       ORDER BY created_at DESC,id DESC LIMIT $5 OFFSET $6`,
      [period, kind, section, category, pageSize + 1, (page - 1) * pageSize],
    );
    res.json({ items: rows.slice(0, pageSize), more: rows.length > pageSize }); return;
  }
  const { rows } = await pool.query(
    `SELECT kind,section,category,count(*)::int AS count,count(DISTINCT user_id)::int AS users,max(created_at) AS "lastAt"
     FROM support_feedback WHERE created_at>=now()-$1::int*interval '1 day'
     GROUP BY kind,section,category ORDER BY count DESC, max(created_at) DESC,kind,section,category`, [period],
  );
  res.json({ groups: rows });
});
function customRegistryRange(query: Request['query']) {
  const { from, to } = query;
  if (from === undefined && to === undefined) return undefined;
  const isDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: supportActivityTimezone }).format(new Date());
  if (!isDay(from) || !isDay(to) || to > today || from > to || Date.parse(to) - Date.parse(from) >= 90 * 86_400_000) return null;
  return { from, to };
}

router.get('/support/users/activity', async (req, res) => {
  res.json(await loadSupportActivity(registryPeriod(req.query.period)));
});

router.get('/support/users/activity/details', async (req, res) => {
  const range = customRegistryRange(req.query);
  if (range === null) { res.status(400).json({ error: 'Выберите день или период до 90 дней, не позднее сегодня.' }); return; }
  const page = typeof req.query.page === 'string' && /^\d{1,4}$/.test(req.query.page) ? Number(req.query.page) : 0;
  res.json(await loadSupportActivityDetails(registryPeriod(req.query.period), page, pageSize, range));
});

router.get('/support/users/engagement', async (req, res) => {
  const user = req.query.user;
  if (user !== undefined && !isSupportId(user)) { res.sendStatus(404); return; }
  const range = customRegistryRange(req.query);
  if (range === null) { res.status(400).json({ error: 'Выберите день или период до 90 дней, не позднее сегодня.' }); return; }
  res.json(await loadSupportEngagement(registryPeriod(req.query.period), typeof user === 'string' ? user : undefined, range));
});

router.get('/support/users/activation', async (req, res) => {
  const user = req.query.user;
  if (user !== undefined && !isSupportId(user)) { res.sendStatus(404); return; }
  const period = registryPeriod(req.query.period);
  if (typeof user === 'string') {
    const [activation, coverage] = await Promise.all([loadSupportActivation(period, user), loadFirstReportCoverage(period, user)]);
    res.json({ ...activation, coverage });
    return;
  }
  const [activation, submissions, coverage] = await Promise.all([loadSupportActivation(period), listSignupSubmissions(period), loadFirstReportCoverage(period)]);
  res.json({ ...activation, submissions, coverage });
});

router.get('/support/users/:userId/visits', async (req, res) => {
  if (!isSupportId(req.params.userId)) { res.sendStatus(404); return; }
  res.json({ visits: await loadSupportVisits(req.params.userId, registryPeriod(req.query.period)) });
});

router.get('/support/users/health', async (_req, res) => {
  const [queue, sources, speed, operations, weeks] = await Promise.all([
    pool.query(`
      SELECT count(*) FILTER (WHERE state='queued')::int AS queued,
        count(*) FILTER (WHERE state='running')::int AS running,
        count(*) FILTER (WHERE state='waiting')::int AS waiting,
        count(*) FILTER (WHERE state='blocked')::int AS blocked,
        count(*) FILTER (WHERE state IN ('queued','waiting') AND next_attempt_at<now())::int AS due,
        min(next_attempt_at) FILTER (WHERE state IN ('queued','waiting') AND next_attempt_at<now()) AS "oldestDue"
      FROM marketplace_sync_jobs`),
    pool.query(`
      WITH jobs AS (
        SELECT connection_id,kind,count(*) FILTER (WHERE state IN ('waiting','blocked'))::int AS issues,
          count(*) FILTER (WHERE result IS NOT NULL)::int AS saved,
          max(updated_at) FILTER (WHERE result IS NOT NULL) AS "lastResult",
          min(next_attempt_at) FILTER (WHERE state IN ('waiting','queued')) AS "nextAttempt",
          (array_agg(coalesce(last_problem,CASE WHEN last_error ~ 'HTTP 403' THEN 'permission' WHEN last_error ~ 'HTTP 429' THEN 'rate-limit' END)
            ORDER BY next_attempt_at DESC NULLS LAST) FILTER (WHERE state IN ('waiting','blocked') AND last_error IS NOT NULL))[1] AS problem,
          (array_agg(coalesce(params->>'inventorySource',params->>'campaignMode',params->>'inboxTab')
            ORDER BY next_attempt_at DESC NULLS LAST) FILTER (WHERE state IN ('waiting','blocked') AND last_error IS NOT NULL))[1] AS source,
          (array_agg(params ORDER BY updated_at DESC NULLS LAST) FILTER (WHERE result IS NOT NULL))[1] AS "savedParams",
          (array_agg(result_count ORDER BY updated_at DESC NULLS LAST) FILTER (WHERE result IS NOT NULL))[1] AS "resultCount"
        FROM marketplace_sync_jobs GROUP BY connection_id,kind
      ), rates AS (
        SELECT connection_id,kind,sum(completed)::int AS completed,sum(incomplete)::int AS incomplete
        FROM marketplace_sync_health_days
        WHERE day >= (now() AT TIME ZONE 'Europe/Moscow')::date - 6
        GROUP BY connection_id,kind
      )
      SELECT c.id AS "storeId",c.store_name AS "storeName",c.marketplace,j.kind,
        j.issues,j.saved,j."lastResult",j."nextAttempt",j.problem,j.source,j."resultCount",
        j."savedParams"->>'from' AS "savedFrom",j."savedParams"->>'to' AS "savedTo",r.completed,r.incomplete
      FROM jobs j JOIN marketplace_connections c ON c.id=j.connection_id
      LEFT JOIN rates r ON r.connection_id=c.id AND r.kind=j.kind
      ORDER BY j.issues DESC,j."lastResult" DESC NULLS LAST,c.id,j.kind LIMIT 120`),
    pool.query(`SELECT section,sum(samples)::int AS samples,sum(over_two_seconds)::int AS slow,
      round(sum(total_ms)::numeric/sum(samples))::int AS "averageMs",
      ARRAY[sum(latency_buckets[1])::int, sum(latency_buckets[2])::int, sum(latency_buckets[3])::int,
        sum(latency_buckets[4])::int, sum(latency_buckets[5])::int] AS buckets
      FROM support_page_speed WHERE day >= (now() AT TIME ZONE 'Europe/Moscow')::date - 6
      GROUP BY section ORDER BY "averageMs" DESC,section`),
    loadSupportOperations(),
    loadSupportOperationWeeks(),
  ]);
  res.json({ queue: queue.rows[0], sources: sources.rows, speed: speed.rows, operations, weeks, checkedAt: new Date().toISOString() });
});

router.get('/support/users/health/operation-visits', async (req, res) => {
  const kind = req.query.kind;
  if (typeof kind !== 'string' || !operationKinds.includes(kind)) { res.sendStatus(400); return; }
  res.json({ visits: await loadSupportOperationVisits(kind) });
});

router.get('/support/users', async (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0,254) : '';
  const period = registryPeriod(req.query.period);
  const today = req.query.today === '1';
  const page = typeof req.query.page === 'string' && /^\d{1,4}$/.test(req.query.page) ? Number(req.query.page) : 0;
  const [totals, matching, users] = await Promise.all([
    pool.query(`SELECT count(*)::integer AS total,
      (count(*) FILTER (WHERE created_at>=now()-$1*interval '1 day'))::integer AS registered,
      (count(*) FILTER (WHERE created_at>=now()-$1*interval '1 day' AND email_verified_at IS NOT NULL))::integer AS confirmed
      FROM users`, [period]),
    pool.query(`SELECT count(*)::integer AS total FROM users WHERE (strpos(lower(email),lower($1))>0 OR $1='')
      AND (NOT $2::boolean OR (last_login_at AT TIME ZONE $3)::date=(now() AT TIME ZONE $3)::date)`, [search, today, supportActivityTimezone]),
    pool.query(`WITH selected AS (
      SELECT id, email, status, created_at AS "createdAt", email_verified_at AS "verifiedAt", last_login_at AS "lastLoginAt"
      FROM users WHERE (strpos(lower(email),lower($1))>0 OR $1='')
        AND (NOT $4::boolean OR (last_login_at AT TIME ZONE $5)::date=(now() AT TIME ZONE $5)::date)
      ORDER BY created_at DESC, id LIMIT $2 OFFSET $3
    ) SELECT s.*, (SELECT max(last_seen_at) FROM support_user_activity_days WHERE user_id=s.id) AS "lastActiveAt",
      (SELECT sum(seconds)::float8 FROM support_engagement_sections WHERE user_id=s.id) AS "totalSeconds"
      FROM selected s ORDER BY s."createdAt" DESC,s.id`, [search, pageSize, page * pageSize, today, supportActivityTimezone]),
  ]);
  res.json({ totals: totals.rows[0], matching: matching.rows[0].total, users: users.rows, pageSize });
});

router.get('/support/users/:userId', async (req, res) => {
  const { userId } = req.params;
  if (!isSupportId(userId)) { res.sendStatus(404); return; }
  const [user, companies, connections, screens, views, errors, diagnostics] = await Promise.all([
    pool.query(`SELECT id, email, status, created_at AS "createdAt", email_verified_at AS "verifiedAt",
      last_login_at AS "lastLoginAt" FROM users WHERE id=$1`, [userId]),
    pool.query(`SELECT c.id, c.name, m.role FROM company_memberships m
      JOIN companies c ON c.id=m.company_id WHERE m.user_id=$1 ORDER BY c.name`, [userId]),
    pool.query(`SELECT c.id, c.company_id AS "companyId", c.marketplace, c.store_name AS "storeName",
      c.last_sync_at AS "lastSyncAt", issue.kind AS "dataset", issue.code AS "providerStatus", issue.next_attempt_at AS "nextAttemptAt"
      FROM company_memberships m JOIN marketplace_connections c ON c.company_id=m.company_id
      LEFT JOIN LATERAL (
        SELECT j.kind, substring(j.last_error FROM 'HTTP ([0-9]{3})') AS code, j.next_attempt_at
        FROM marketplace_sync_jobs j WHERE j.connection_id=c.id
          AND j.state IN ('waiting','blocked') AND j.last_error ~ 'HTTP [0-9]{3}'
        ORDER BY j.next_attempt_at DESC LIMIT 1
      ) issue ON true
      WHERE m.user_id=$1 AND (m.role IN ('owner','admin') OR m.store_access='"all"'::jsonb OR m.store_access ? c.id::text)
      ORDER BY c.store_name`, [userId]),
    pool.query(`SELECT s.id, s.company_id AS "companyId", s.section, s.description,
      s.created_at AS "createdAt", s.expires_at AS "expiresAt"
      FROM support_screenshots s JOIN company_memberships m ON m.user_id=s.user_id AND m.company_id=s.company_id
      WHERE s.user_id=$1 AND s.image IS NOT NULL AND s.expires_at>now() ORDER BY s.created_at DESC`, [userId]),
    pool.query(`SELECT v.screenshot_id AS "screenshotId", v.viewed_at AS "viewedAt", u.email AS "operatorEmail"
      FROM support_screenshot_views v JOIN users u ON u.id=v.operator_id
      WHERE v.user_id=$1 ORDER BY v.viewed_at DESC LIMIT 20`, [userId]),
    pool.query(`SELECT company_id AS "companyId",section, request_ref AS "requestRef", status, occurred_at AS "occurredAt"
      FROM support_recent_errors WHERE user_id=$1 AND occurred_at>now()-interval '30 days'
      ORDER BY occurred_at DESC LIMIT 20`, [userId]),
    pool.query(`SELECT d.id, d.company_id AS "companyId", d.source, d.problem,
      d.observed_at AS "observedAt", d.request_ref AS "requestRef"
      FROM support_diagnostics d JOIN company_memberships m ON m.user_id=d.user_id AND m.company_id=d.company_id
      WHERE d.user_id=$1 AND d.created_at>now()-interval '30 days' ORDER BY d.created_at DESC LIMIT 20`, [userId]),
  ]);
  if (!user.rows[0]) { res.sendStatus(404); return; }
  res.json({ user: user.rows[0], companies: companies.rows, connections: connections.rows, screenshots: screens.rows, views: views.rows, errors: errors.rows,
    diagnostics: diagnostics.rows });
});

router.post('/support/users/:userId/screenshots/:id/views', requireSameOrigin, async (req, res) => {
  const { userId, id } = req.params;
  if (!isSupportId(userId) || !isSupportId(id)) { res.sendStatus(404); return; }
  const { rows } = await pool.query(`
    WITH current_share AS (
      SELECT s.id,s.user_id,s.company_id,s.image FROM support_screenshots s
      JOIN company_memberships m ON m.user_id=s.user_id AND m.company_id=s.company_id
      WHERE s.id=$1 AND s.user_id=$2 AND s.image IS NOT NULL AND s.expires_at>clock_timestamp()
      FOR UPDATE OF s
    ), view_log AS (
      INSERT INTO support_screenshot_views(screenshot_id,operator_id,user_id,company_id)
      SELECT id,$3,user_id,company_id FROM current_share RETURNING screenshot_id
    )
    SELECT current_share.image FROM current_share JOIN view_log ON view_log.screenshot_id=current_share.id`,
  [id, userId, req.userId]);
  if (!rows[0]) {
    res.status(404).json({ error: 'Доступ к снимку истёк или отозван.' });
    return;
  }
  res.set('X-Content-Type-Options', 'nosniff').type('png').send(rows[0].image);
});

export default router;
