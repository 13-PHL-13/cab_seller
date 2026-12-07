import { pool } from '@workspace/db';
import { sendSellerNotification } from './mailer';

// This condition is shared by the cabinet and delivery worker. Grants are read again for each access.
const eventAccess = `
  (m.store_access='"all"'::jsonb OR m.store_access ? n.connection_id::text)
  AND (m.role IN ('owner','admin') OR (m.sections ? n.section AND (n.section<>'finance' OR m.can_see_finance)))
`;

export async function sellerNotifications(companyId: string, userId: string) {
  const [rules, events] = await Promise.all([
    pool.query(`
      SELECT c.id,c.store_name AS name,c.marketplace,COALESCE(r.kinds,'{}') AS kinds,r.email_since IS NOT NULL AS email
      FROM marketplace_connections c JOIN company_memberships m ON m.company_id=c.company_id AND m.user_id=$2
      LEFT JOIN seller_notification_rules r ON r.connection_id=c.id AND r.user_id=$2
      WHERE c.company_id=$1 AND c.marketplace IN ('ozon','wildberries')
        AND (m.store_access='"all"'::jsonb OR m.store_access ? c.id::text)
      ORDER BY c.store_name,c.id
    `, [companyId, userId]),
    pool.query(`
      SELECT n.id::text,n.title,n.href,n.kind,n.created_at AS "createdAt",c.store_name AS "storeName",c.marketplace,
        d.read_at AS "readAt",d.email_state AS "emailState"
      FROM seller_notification_events n JOIN marketplace_connections c ON c.id=n.connection_id
      JOIN company_memberships m ON m.company_id=c.company_id AND m.user_id=$2
      JOIN seller_notification_rules r ON r.connection_id=c.id AND r.user_id=$2 AND n.kind=ANY(r.kinds)
      LEFT JOIN seller_notification_deliveries d ON d.event_id=n.id AND d.user_id=$2
      WHERE c.company_id=$1 AND n.created_at>=r.enabled_at AND ${eventAccess}
      ORDER BY n.created_at DESC,n.id DESC LIMIT 60
    `, [companyId, userId]),
  ]);
  return { rules: rules.rows, events: events.rows };
}

export async function markSellerNoticeRead(companyId: string, userId: string, eventId: string) {
  const result = await pool.query(`
    INSERT INTO seller_notification_deliveries(user_id,event_id,read_at)
    SELECT $2,n.id,now() FROM seller_notification_events n JOIN marketplace_connections c ON c.id=n.connection_id
    JOIN company_memberships m ON m.company_id=c.company_id AND m.user_id=$2
    JOIN seller_notification_rules r ON r.connection_id=c.id AND r.user_id=$2 AND n.kind=ANY(r.kinds)
    WHERE c.company_id=$1 AND n.id=$3 AND n.created_at>=r.enabled_at AND ${eventAccess}
    ON CONFLICT(user_id,event_id) DO UPDATE SET read_at=COALESCE(seller_notification_deliveries.read_at,now())
  `, [companyId, userId, eventId]);
  return Boolean(result.rowCount);
}

export function startSellerNotificationEmail() {
  let busy = false;
  async function process() {
    if (busy) return;
    busy = true;
    try {
      const { rows } = await pool.query<{ user_id: string; event_id: string; email: string }>(`
        WITH candidates AS (
          SELECT n.id,m.user_id,u.email FROM seller_notification_events n
          JOIN marketplace_connections c ON c.id=n.connection_id
          JOIN seller_notification_rules r ON r.connection_id=c.id AND n.kind=ANY(r.kinds)
          JOIN company_memberships m ON m.company_id=c.company_id AND m.user_id=r.user_id
          JOIN users u ON u.id=m.user_id AND u.email_verified_at IS NOT NULL AND u.status='active'
          LEFT JOIN seller_notification_deliveries d ON d.event_id=n.id AND d.user_id=m.user_id
          WHERE r.email_since IS NOT NULL AND n.created_at>=r.email_since AND n.created_at>=now()-interval '1 day'
            AND d.email_state IS NULL AND ${eventAccess}
          ORDER BY n.created_at,n.id LIMIT 10
        ), claimed AS (
          INSERT INTO seller_notification_deliveries(user_id,event_id,email_state)
          SELECT user_id,id,'sending' FROM candidates
          ON CONFLICT(user_id,event_id) DO UPDATE SET email_state='sending',updated_at=now()
          WHERE seller_notification_deliveries.email_state IS NULL
          RETURNING user_id,event_id
        )
        SELECT claimed.user_id,claimed.event_id::text,candidates.email
        FROM claimed JOIN candidates ON candidates.id=claimed.event_id AND candidates.user_id=claimed.user_id
      `);
      for (const delivery of rows) {
        const state = await sendSellerNotification(delivery.email).then(() => 'sent', () => 'unknown');
        await pool.query(`
          UPDATE seller_notification_deliveries SET email_state=$3,updated_at=now() WHERE user_id=$1 AND event_id=$2
        `, [delivery.user_id, delivery.event_id, state]);
      }
      await pool.query(`
        UPDATE seller_notification_deliveries SET email_state='unknown',updated_at=now()
        WHERE email_state='sending' AND updated_at<now()-interval '15 minutes'
      `);
    } catch { /* The workspace notification remains available and an unsent claim is visible. */ }
    finally { busy = false; }
  }
  void process();
  const timer = setInterval(() => void process(), 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
