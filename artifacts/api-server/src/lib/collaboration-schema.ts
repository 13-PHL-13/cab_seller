import { pool } from '@workspace/db';
import { sellerNotificationEventSchema } from './seller-notification-events.ts';
// Additive upgrade for existing installations, independent of Render's start command.
export async function ensureCollaborationSchema():Promise<void>{
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query("SELECT pg_advisory_xact_lock(hashtext('navigator-collaboration-v1'))");
  await client.query(`
   ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS due_time text;
   ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'task' CHECK (kind IN ('task','request'));
   ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS request_unread boolean NOT NULL DEFAULT false;
   ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS delegators text[] NOT NULL DEFAULT '{}';
   ALTER TABLE company_tasks ADD COLUMN IF NOT EXISTS context jsonb;
   ALTER TABLE seller_expenses ADD COLUMN IF NOT EXISTS request_key uuid;
   CREATE UNIQUE INDEX IF NOT EXISTS seller_expenses_request_key_idx ON seller_expenses(company_id,owner_id,request_key);
   CREATE TABLE IF NOT EXISTS seller_profiles (
     user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     profile jsonb NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now()
   );
   CREATE TABLE IF NOT EXISTS seller_notification_rules (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
     kinds text[] NOT NULL,
     enabled_at timestamptz NOT NULL DEFAULT now(),
     email_since timestamptz,
     PRIMARY KEY(user_id,connection_id)
   );
   ${sellerNotificationEventSchema}
   CREATE TABLE IF NOT EXISTS seller_notification_deliveries (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     event_id bigint NOT NULL REFERENCES seller_notification_events(id) ON DELETE CASCADE,
     read_at timestamptz,
     email_state text,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY(user_id,event_id)
   );
   CREATE INDEX IF NOT EXISTS company_tasks_active_source_idx ON company_tasks(company_id,(context->>'sourceKey'))
     WHERE status NOT IN ('completed','archived') AND context ? 'sourceKey';
   CREATE TABLE IF NOT EXISTS workspace_activity_reads (
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     event_key text NOT NULL,
     read_at timestamptz NOT NULL DEFAULT now(),
     cleared_at timestamptz,
     PRIMARY KEY(user_id,event_key)
   );
   CREATE TABLE IF NOT EXISTS company_task_reminders (
     task_id uuid NOT NULL REFERENCES company_tasks(id) ON DELETE CASCADE,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     remind_at timestamptz NOT NULL,
     acknowledged_at timestamptz,
     PRIMARY KEY(task_id,user_id)
   );
   CREATE INDEX IF NOT EXISTS company_task_reminders_due_idx ON company_task_reminders(user_id, remind_at)
     WHERE acknowledged_at IS NULL;
   CREATE TABLE IF NOT EXISTS marketplace_event_reminders (
     company_id uuid NOT NULL,
     user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
     source_key text NOT NULL,
     due_on date NOT NULL,
     context jsonb NOT NULL,
     PRIMARY KEY(company_id,user_id,source_key)
   );
   ALTER TABLE marketplace_event_reminders ADD COLUMN IF NOT EXISTS remind_at timestamptz;
   ALTER TABLE marketplace_event_reminders ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;
   ALTER TABLE ai_conversations ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;
   ALTER TABLE ai_conversations ADD COLUMN IF NOT EXISTS context_access jsonb;
   DO $$ BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='company_invitations'::regclass AND attname='notified_at' AND NOT attisdropped) THEN
       ALTER TABLE company_invitations ADD COLUMN notified_at timestamptz;
       UPDATE company_invitations SET notified_at=accepted_at WHERE accepted_at IS NOT NULL;
     END IF;
   END $$;
   ALTER TABLE company_invitations ADD COLUMN IF NOT EXISTS email_sent_at timestamptz;
   ALTER TABLE company_invitations ADD COLUMN IF NOT EXISTS email_attempt_at timestamptz;
   CREATE TABLE IF NOT EXISTS company_access_requests (
     id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
     membership_id uuid NOT NULL REFERENCES company_memberships(id) ON DELETE CASCADE,
     reason text NOT NULL,
     status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined')),
     resolution text,
     created_at timestamptz NOT NULL DEFAULT now(),
     resolved_at timestamptz
   );
   CREATE INDEX IF NOT EXISTS company_access_requests_membership_idx ON company_access_requests (membership_id, created_at DESC);
   CREATE UNIQUE INDEX IF NOT EXISTS company_access_requests_pending_idx ON company_access_requests (membership_id)
     WHERE status = 'pending';
   CREATE TABLE IF NOT EXISTS company_access_changes (
     id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     membership_id uuid NOT NULL REFERENCES company_memberships(id) ON DELETE CASCADE,
     actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
     actor_role text NOT NULL, previous_access jsonb NOT NULL, applied_access jsonb NOT NULL,
     changed_at timestamptz NOT NULL DEFAULT now()
   );
   CREATE INDEX IF NOT EXISTS company_access_changes_membership_idx ON company_access_changes(membership_id,changed_at DESC);
   CREATE INDEX IF NOT EXISTS company_invitations_inbox_idx ON company_invitations (email,expires_at);
   CREATE INDEX IF NOT EXISTS company_invitations_notices_idx ON company_invitations (created_by,accepted_at)
     WHERE accepted_at IS NOT NULL AND notified_at IS NULL;
   CREATE TABLE IF NOT EXISTS wb_campaign_schedules (
     connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
     campaign_id text NOT NULL,
     hours smallint[] NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY(connection_id,campaign_id)
   );
   CREATE TABLE IF NOT EXISTS wb_photo_tests (
     id uuid PRIMARY KEY,
     connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
     nm_id text NOT NULL,
     sku text NOT NULL,
     title text NOT NULL,
     campaign_id text NOT NULL,
     campaign_name text NOT NULL,
     state text NOT NULL DEFAULT 'queued',
     variant text,
     target text,
     start_day text NOT NULL,
     next_at timestamptz NOT NULL DEFAULT now(),
     lease_until timestamptz,
     verified_at timestamptz,
     stable_since timestamptz,
     attempt_at timestamptz,
     attempt_confirmed boolean,
     stop_requested boolean NOT NULL DEFAULT false,
     requested_photo text,
     before_hash text,
     original_hash text,
     gallery text,
     original bytea,
     image_a bytea,
     image_b bytea,
     samples jsonb NOT NULL DEFAULT '{}',
     report jsonb,
     detail text,
     created_at timestamptz NOT NULL DEFAULT now()
   );
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS ozon_sku text;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS ozon_stats jsonb NOT NULL DEFAULT '{}';
   ALTER TABLE wb_photo_tests ALTER COLUMN campaign_id DROP NOT NULL;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS ozon_import_task text;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS hourly_coverage jsonb NOT NULL DEFAULT '{}';
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS stock_observation jsonb;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS interval_minutes smallint;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS rotation_at timestamptz;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS rotation_started_at timestamptz;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS duration_days integer NOT NULL DEFAULT 28 CHECK (duration_days BETWEEN 1 AND 28);
   CREATE TABLE IF NOT EXISTS ozon_campaign_schedules (
     connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
     campaign_id text NOT NULL,
     hours smallint[] NOT NULL,
     enabled boolean NOT NULL DEFAULT false,
     updated_at timestamptz NOT NULL DEFAULT now(),
     next_at timestamptz NOT NULL DEFAULT now(),
     last_checked_at timestamptz,
     detail text,
     PRIMARY KEY(connection_id,campaign_id)
   );
   ALTER TABLE ozon_campaign_schedules ADD COLUMN IF NOT EXISTS early_start boolean NOT NULL DEFAULT false;
   ALTER TABLE ozon_campaign_schedules ADD COLUMN IF NOT EXISTS early_start_minutes smallint CHECK (early_start_minutes IN (0,15,30,45));
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT false;
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS ever_enabled boolean NOT NULL DEFAULT false;
   ALTER TABLE ozon_campaign_schedules ADD COLUMN IF NOT EXISTS ever_enabled boolean NOT NULL DEFAULT false;
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS early_start_minutes smallint NOT NULL DEFAULT 0 CHECK (early_start_minutes IN (0,15,30,45));
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS next_at timestamptz NOT NULL DEFAULT now();
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS last_checked_at timestamptz;
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS detail text;
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS skip_from timestamptz;
   ALTER TABLE wb_campaign_schedules ADD COLUMN IF NOT EXISTS skip_until timestamptz;
   ALTER TABLE ozon_campaign_schedules ADD COLUMN IF NOT EXISTS skip_from timestamptz;
   ALTER TABLE ozon_campaign_schedules ADD COLUMN IF NOT EXISTS skip_until timestamptz;
   ALTER TABLE wb_photo_tests ADD COLUMN IF NOT EXISTS finished_at timestamptz;
   CREATE TABLE IF NOT EXISTS marketplace_photo_activity (
     id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     test_id uuid NOT NULL REFERENCES wb_photo_tests(id) ON DELETE CASCADE,
     variant text NOT NULL CHECK (variant IN ('a','b','original')),
     sent_at timestamptz,
     verified_at timestamptz NOT NULL
   );
   CREATE INDEX IF NOT EXISTS marketplace_photo_activity_test_idx ON marketplace_photo_activity(test_id,verified_at DESC);
   CREATE TABLE IF NOT EXISTS marketplace_campaign_activity_state (
     connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
     campaign_id text NOT NULL,
     state text NOT NULL,
     seen_at timestamptz NOT NULL,
     changed_at timestamptz,
     PRIMARY KEY(connection_id,campaign_id)
   );
   CREATE TABLE IF NOT EXISTS marketplace_campaign_activity (
     id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
     campaign_id text NOT NULL,
     kind text NOT NULL CHECK (kind IN ('campaign-state','campaign-command')),
     value text NOT NULL,
     occurred_at timestamptz NOT NULL,
     source text,
     accepted boolean
   );
   ALTER TABLE marketplace_campaign_activity ADD COLUMN IF NOT EXISTS planned_at timestamptz;
   ALTER TABLE marketplace_campaign_activity ADD COLUMN IF NOT EXISTS planned_until timestamptz;
   ALTER TABLE marketplace_campaign_activity ADD COLUMN IF NOT EXISTS reason text;
   ALTER TABLE marketplace_campaign_activity ADD COLUMN IF NOT EXISTS missed boolean NOT NULL DEFAULT false;
   CREATE INDEX IF NOT EXISTS marketplace_campaign_activity_campaign_idx
     ON marketplace_campaign_activity(connection_id,campaign_id,occurred_at DESC);
   CREATE INDEX IF NOT EXISTS ozon_campaign_schedule_due_idx ON ozon_campaign_schedules(next_at) WHERE enabled;
   CREATE INDEX IF NOT EXISTS wb_campaign_schedule_due_idx ON wb_campaign_schedules(next_at) WHERE enabled;
   CREATE UNIQUE INDEX IF NOT EXISTS wb_photo_active_idx ON wb_photo_tests (connection_id,nm_id)
     WHERE state IN ('queued','running','review','restoring','applying');
   CREATE INDEX IF NOT EXISTS wb_photo_due_idx ON wb_photo_tests (next_at)
     WHERE state IN ('queued','running','restoring','report','applying');
   ALTER TABLE company_tasks DROP CONSTRAINT IF EXISTS company_tasks_status_check;
   ALTER TABLE company_tasks ADD CONSTRAINT company_tasks_status_check CHECK (status IN ('open','in_progress','review','revision','completed','archived'));
  `);
  await client.query('COMMIT');
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
