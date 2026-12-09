import { pool } from '@workspace/db';

const scope = `
  WITH accessible_tasks AS (
    SELECT t.* FROM company_tasks t
    JOIN company_memberships member ON member.company_id=t.company_id AND member.user_id=$1
    WHERE t.company_id=$2
      AND (member.role IN ('owner','admin') OR member.sections ? 'tasks')
      AND (t.assignee_user_id=$1 OR t.created_by=$1 OR $1::uuid::text=ANY(t.delegators))
  ), activity AS (
    SELECT 'task:' || t.id AS key, t.kind, t.id AS target, t.title, NULL::text AS detail,
      t.created_at AS occurred_at, CASE WHEN t.kind='request' AND NOT t.request_unread THEN t.updated_at END AS seen_at,
      NULL::text AS company_name, NULL::uuid AS company_id, NULL::uuid AS member_id
    FROM accessible_tasks t WHERE (t.assignee_user_id=$1 OR $1::uuid::text=ANY(t.delegators)) AND t.created_by<>$1
    UNION ALL
    SELECT 'comment:' || message.id, CASE WHEN task.kind='request' THEN 'request-comment' ELSE 'task-comment' END,
      task.id, task.title, left(message.body, 200), message.created_at, NULL, NULL, NULL, NULL
    FROM accessible_tasks task JOIN company_task_messages message ON message.task_id=task.id
    WHERE message.author_user_id<>$1 AND message.type='comment'
    UNION ALL
    SELECT 'reminder:' || task.id || ':' || extract(epoch FROM reminder.remind_at)::bigint,
      CASE WHEN task.kind='request' THEN 'request-reminder' ELSE 'task-reminder' END,
      task.id, task.title, NULL, reminder.remind_at, reminder.acknowledged_at, NULL, NULL, NULL
    FROM accessible_tasks task JOIN company_task_reminders reminder ON reminder.task_id=task.id
    WHERE reminder.user_id=$1 AND reminder.remind_at<=now()
      AND (reminder.acknowledged_at IS NOT NULL OR task.status NOT IN ('completed','archived'))
    UNION ALL
    SELECT 'invitation:' || invitation.id, 'invitation', invitation.id, invitation.email, NULL,
      invitation.accepted_at, invitation.notified_at, company.name, company.id, invited.id
    FROM company_invitations invitation
    JOIN company_memberships member ON member.company_id=invitation.company_id AND member.user_id=$1
      AND member.role IN ('owner','admin')
    JOIN companies company ON company.id=invitation.company_id
    LEFT JOIN users invited ON invited.email=invitation.email
    WHERE invitation.created_by=$1 AND invitation.accepted_at IS NOT NULL
  ), inbox AS (
    SELECT activity.*, coalesce(state.read_at,activity.seen_at) AS read_at
    FROM activity LEFT JOIN workspace_activity_reads state ON state.user_id=$1 AND state.event_key=activity.key
    WHERE state.cleared_at IS NULL
  )
`;

export async function workspaceActivity(userId: string, companyId: string | undefined, before?: string, beforeKey?: string) {
  const result = await pool.query(`${scope}
    SELECT key,kind,target,title,detail,occurred_at AS "occurredAt",read_at AS "readAt",
      company_name AS "companyName",company_id AS "companyId",member_id AS "memberId",
      (SELECT count(*)::int FROM inbox WHERE read_at IS NULL) AS unread
    FROM inbox
    WHERE $3::timestamptz IS NULL OR (date_trunc('milliseconds',occurred_at),key)<($3::timestamptz,$4::text)
    ORDER BY date_trunc('milliseconds',occurred_at) DESC,key DESC LIMIT 41
  `, [userId,companyId ?? null,before ?? null,beforeKey ?? null]);
  const events = result.rows.slice(0,40).map(({ unread: _unread, ...event }) => event);
  return { events, unread: result.rows[0]?.unread ?? 0, more: result.rows.length > 40 };
}

export async function updateWorkspaceActivity(userId: string, companyId: string | undefined, operation: 'read'|'read-all'|'clear-read', key?: string) {
  await pool.query(`${scope}
    INSERT INTO workspace_activity_reads AS previous(user_id,event_key,read_at,cleared_at)
    SELECT $1,key,COALESCE(read_at,now()),CASE WHEN $3='clear-read' THEN now() END
    FROM inbox WHERE ($3='read' AND key=$4)
      OR ($3='read-all' AND read_at IS NULL)
      OR ($3='clear-read' AND read_at IS NOT NULL)
    ON CONFLICT (user_id,event_key) DO UPDATE
    SET cleared_at=COALESCE(previous.cleared_at,EXCLUDED.cleared_at)
  `, [userId,companyId ?? null,operation,key ?? null]);
}
