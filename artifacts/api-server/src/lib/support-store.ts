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
