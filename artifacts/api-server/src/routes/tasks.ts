import { and, asc, desc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { Router, type IRouter } from 'express';
import { db, pool, companyMembershipsTable, companyTaskMessagesTable, companyTasksTable, usersTable } from '@workspace/db';
import { requireUser } from '../middlewares/requireUser';
import { requireCompanySection } from '../middlewares/requireCompanyAccess';
import { taskTransition, validateDeadline, validateTaskReminder, type TaskAction } from '../lib/task-policy';
import { parseTaskBlock, mayReceiveBlock, visibleTaskContext, validTaskSourceKey, type TaskBlockContext } from '../lib/task-block';
import { requireSameOrigin } from './auth';
import { actions as accessActions } from '../lib/workspace-access';
const router: IRouter = Router();
router.use('/tasks', requireUser, requireCompanySection('tasks'));
router.use('/tasks', (_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
const uuid = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
const canIssue = (req: import('express').Request) => req.companyRole === 'owner' || req.companyRole === 'admin' || Boolean(req.companyPermissions?.canIssueTasks);
const involved = (task: {createdBy:string;assigneeUserId:string|null;delegators:string[]}, id:string) => task.createdBy === id || task.assigneeUserId === id || task.delegators.includes(id);

const taskMember = (companyId: string) => and(eq(companyMembershipsTable.companyId, companyId),
  sql`(${companyMembershipsTable.role} IN ('owner','admin') OR ${companyMembershipsTable.sections} ? 'tasks')`);

function requestGrant(companyId: string, requester: string) {
  const expandedAction = sql.join(accessActions.map(key =>
    sql`(h.applied_access->${key}::text = 'true'::jsonb AND h.previous_access->${key}::text IS DISTINCT FROM 'true'::jsonb)`), sql` OR `);
  return and(ne(companyMembershipsTable.userId, requester), sql`EXISTS (
    SELECT 1 FROM company_memberships m
    JOIN users u ON u.id = m.user_id
    WHERE m.company_id = ${companyId} AND m.user_id = ${requester} AND (
      EXISTS (
        SELECT 1 FROM company_invitations i
        WHERE i.company_id = m.company_id AND i.email = u.email
          AND i.created_by = ${companyMembershipsTable.userId}
          AND i.revoked_at IS NULL AND i.accepted_at >= m.created_at
      ) OR EXISTS (
        SELECT 1 FROM company_access_changes h
        WHERE h.membership_id = m.id AND h.actor_user_id = ${companyMembershipsTable.userId} AND (
          (h.applied_access->>'role' = 'admin' AND h.previous_access->>'role' <> 'admin')
          OR NOT ((h.previous_access->'sections') @> (h.applied_access->'sections'))
          OR (h.previous_access->>'storeAccess' <> 'all' AND (
            h.applied_access->>'storeAccess' = 'all'
            OR NOT ((h.previous_access->'storeAccess') @> (h.applied_access->'storeAccess'))
          ))
          OR ${expandedAction}
        )
      )
    )
  )`);
}

router.get('/tasks/request-recipients', async(req,res,next)=>{
  try {
    const recipients = await db.select({userId:usersTable.id,email:usersTable.email})
      .from(companyMembershipsTable).innerJoin(usersTable,eq(companyMembershipsTable.userId,usersTable.id))
      .where(and(taskMember(req.companyId!), requestGrant(req.companyId!,req.userId!)))
      .orderBy(asc(usersTable.email));
    res.json({recipients});
  } catch (error) { next(error); }
});

router.get('/tasks/source-links', async(req,res,next)=>{
 try {
  const keys = typeof req.query.keys === 'string' ? req.query.keys.split('~') : [];
  if (!keys.length || keys.length > 100 || keys.some(key => !validTaskSourceKey(key))) { res.sendStatus(400); return; }
  const rows = await db.select({ task: companyTasksTable, assignee: usersTable.email }).from(companyTasksTable)
    .leftJoin(usersTable,eq(companyTasksTable.assigneeUserId,usersTable.id))
    .where(and(eq(companyTasksTable.companyId,req.companyId!),eq(companyTasksTable.kind,'task'),
      inArray(sql<string>`${companyTasksTable.context}->>'sourceKey'`, keys)))
    .orderBy(sql`(${companyTasksTable.status} IN ('completed','archived')) ASC`,desc(companyTasksTable.updatedAt));
  const seen = new Set<string>();
  res.json({ links: rows.flatMap(({task,assignee}) => {
    const source = visibleTaskContext(req.companyPermissions,task.context).context?.sourceKey;
    if (!source || seen.has(source)) return [];
    seen.add(source);
    const owns = involved(task,req.userId!);
    return [{ source, id: owns ? task.id : null, assignee: assignee?.split('@')[0] ?? null,
      ...(owns && { dueDate:task.dueDate, dueTime:task.dueTime, updatedAt:task.updatedAt, status:task.status }) }];
  }) });
 }catch(error){next(error);}
});
router.use('/event-reminders', requireUser, requireCompanySection('events'), (_req, res, next) => {
  res.setHeader('Cache-Control','private, no-store'); next();
});
router.get('/event-reminders', async(req,res,next)=>{
  try {
    const rows = await pool.query<{ source: string; dueDate: string; context: TaskBlockContext }>(`
      SELECT source_key AS source, due_on::text AS "dueDate", context,
        CASE WHEN acknowledged_at IS NULL THEN remind_at END AS "remindAt",
        acknowledged_at IS NULL AND COALESCE(remind_at<=now(),false) AS due
      FROM marketplace_event_reminders
      WHERE company_id=$1 AND user_id=$2 ORDER BY due_on,source_key
    `, [req.companyId,req.userId]);
    res.json({ reminders:rows.rows.filter(row=>req.companyPermissions && mayReceiveBlock(req.companyPermissions,row.context)) });
  } catch (error) { next(error); }
});
router.put('/event-reminders', requireSameOrigin, async(req,res,next)=>{
  try {
    let context: TaskBlockContext | null;
    try { context = parseTaskBlock(req.body?.context); } catch { res.sendStatus(400); return; }
    const dueDate = req.body?.dueDate;
    if (!context?.sourceKey || context.sectionId !== 'events' || !context.reference?.startsWith('/events?') ||
      typeof dueDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || !Number.isFinite(Date.parse(dueDate)) ||
      new Date(Date.parse(dueDate)).toISOString().slice(0,10) !== dueDate) { res.sendStatus(400); return; }
    if (!req.companyPermissions || !mayReceiveBlock(req.companyPermissions,context)) { res.sendStatus(403); return; }
    let remindAt:Date|null=null;
    if(req.body?.dueTime!==undefined) {
      try { remindAt=validateTaskReminder(dueDate,req.body.dueTime); }
      catch(error){res.status(400).json({error:(error as Error).message});return;}
    }
    const result = await pool.query(`
      INSERT INTO marketplace_event_reminders(company_id,user_id,connection_id,source_key,due_on,context,remind_at)
      SELECT c.company_id,$2,c.id,$4,$5,$6,$7 FROM marketplace_connections c WHERE c.company_id=$1 AND c.id=$3
      ON CONFLICT(company_id,user_id,source_key) DO UPDATE
      SET due_on=EXCLUDED.due_on,context=EXCLUDED.context,remind_at=EXCLUDED.remind_at,acknowledged_at=NULL
    `, [req.companyId,req.userId,Number(context.storeIds[0]),context.sourceKey,dueDate,JSON.stringify(context),remindAt]);
    res.sendStatus(result.rowCount ? 204 : 404);
  } catch (error) { next(error); }
});
router.post('/event-reminders/acknowledge',requireSameOrigin,async(req,res,next)=>{
 try {
  const {source,remindAt}=req.body??{};
  if(!validTaskSourceKey(source)||typeof remindAt!=='string'||!Number.isFinite(Date.parse(remindAt))){res.sendStatus(400);return;}
  await pool.query(`
    UPDATE marketplace_event_reminders SET acknowledged_at=now()
    WHERE company_id=$1 AND user_id=$2 AND source_key=$3 AND remind_at=$4
      AND remind_at<=now() AND acknowledged_at IS NULL
  `,[req.companyId,req.userId,source,remindAt]);
  res.sendStatus(204);
 }catch(error){next(error);}
});
router.delete('/event-reminders', requireSameOrigin, async(req,res,next)=>{
  try {
    const source = req.query.source;
    if (typeof source !== 'string' || !validTaskSourceKey(source)) { res.sendStatus(400); return; }
    await pool.query('DELETE FROM marketplace_event_reminders WHERE company_id=$1 AND user_id=$2 AND source_key=$3',
      [req.companyId,req.userId,source]);
    res.sendStatus(204);
  } catch (error) { next(error); }
});
router.get('/tasks', async(req,res,next)=>{
 try {
  const rows=await db.select().from(companyTasksTable).where(and(eq(companyTasksTable.companyId,req.companyId!),or(eq(companyTasksTable.createdBy,req.userId!),eq(companyTasksTable.assigneeUserId,req.userId!),sql`${req.userId!} = ANY(${companyTasksTable.delegators})`))).orderBy(desc(companyTasksTable.updatedAt));
  const ids=rows.map(t=>t.id);
  const messages=ids.length?await db.select().from(companyTaskMessagesTable).where(inArray(companyTaskMessagesTable.taskId,ids)).orderBy(companyTaskMessagesTable.createdAt):[];
  const users=await db.select({id:usersTable.id,email:usersTable.email}).from(usersTable).innerJoin(companyMembershipsTable,eq(usersTable.id,companyMembershipsTable.userId)).where(eq(companyMembershipsTable.companyId,req.companyId!));
  const names=new Map(users.map(u=>[u.id,u.email]));
  const reminders = await pool.query<{taskId:string; remindAt:Date; due:boolean; acknowledgedAt:Date|null}>(`
    SELECT task_id AS "taskId", remind_at AS "remindAt", remind_at<=now() AS due, acknowledged_at AS "acknowledgedAt"
    FROM company_task_reminders
    WHERE user_id=$1 AND task_id=ANY($2::uuid[])
    ORDER BY remind_at,task_id
  `, [req.userId, ids]);
  const byTask = new Map(reminders.rows.map(row => [row.taskId,row]));
  const active = new Set(rows.filter(task=>!['completed','archived'].includes(task.status)).map(task=>task.id));
  const pending = reminders.rows.flatMap(({taskId,remindAt,due,acknowledgedAt})=>
    !acknowledgedAt && active.has(taskId) ? [{taskId,remindAt,due}] : []);
  res.json({reminders:pending,tasks:rows.map(t=>({...t,...visibleTaskContext(req.companyPermissions,t.context),creatorEmail:names.get(t.createdBy),assigneeEmail:names.get(t.assigneeUserId??''),remindAt:byTask.get(t.id)?.remindAt,messages:messages.filter(m=>m.taskId===t.id).map(m=>({...m,authorEmail:names.get(m.authorUserId)}))}))});
 }catch(error){next(error);}
});
router.post('/tasks',requireSameOrigin,async(req,res,next)=>{
 try{
  const kind=req.body?.kind??'task';
  if(kind!=='task'&&kind!=='request'){res.status(400).json({error:'Выберите тип задачи.'});return;}
  const isRequest=kind==='request';
  if(isRequest&&req.body?.companyId!==req.companyId){res.status(409).json({error:'Активная компания изменилась. Откройте форму заново.'});return;}
  const title=typeof req.body?.title==='string'?req.body.title.trim().slice(0,180):'';
  const description=typeof req.body?.description==='string'?req.body.description.trim().slice(0,4000):'';
  const assignee=req.body?.assigneeUserId;
  if(!title||!uuid(assignee)){res.status(400).json({error:isRequest?'Введите тему запроса и выберите руководителя.':'Укажите поручение и выберите исполнителя.'});return;}
  const self = assignee === req.userId;
  if(isRequest&&self){res.status(403).json({error:'Выберите руководителя, который предоставил вам доступ к этой компании.'});return;}
  if(!isRequest&&!self&&!canIssue(req)){res.status(403).json({error:'У вашей роли нет права выдавать поручения.'});return;}
  let remindAt: Date | null = null;
  if (self || req.body?.reminderDate !== undefined || req.body?.reminderTime !== undefined) {
    try { remindAt = validateTaskReminder(req.body?.reminderDate, req.body?.reminderTime); }
    catch(error){res.status(400).json({error:(error as Error).message});return;}
  }
  let deadline;try{deadline=validateDeadline(req.body?.dueDate,req.body?.dueTime);}catch(error){res.status(400).json({error:(error as Error).message});return;}
  let context;try{context=parseTaskBlock(req.body?.context);}catch(error){res.status(400).json({error:(error as Error).message});return;}
  if(context && !['owner','admin'].includes(req.companyRole??'') && (!req.companyPermissions || !mayReceiveBlock(req.companyPermissions,context))){res.status(403).json({error:'Нет доступа к аналитике поручения.'});return;}
  const result=await db.transaction(async tx=>{
   const [member]=await tx.select().from(companyMembershipsTable).where(and(taskMember(req.companyId!),
     eq(companyMembershipsTable.userId,assignee),isRequest?requestGrant(req.companyId!,req.userId!):undefined)).limit(1).for('share');
   if(!member&&isRequest){
     res.status(403).json({error:'Выберите руководителя, который предоставил вам доступ к этой компании.'});
     return null;
   }
   if(!member)throw new Error('У исполнителя нет доступа к поручениям этой компании.');
   if(context&&!mayReceiveBlock(member,context))throw new Error('У исполнителя нет доступа к поручениям этой компании.');
   if(!isRequest&&context?.sourceKey){
    const source = context.sourceKey;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${req.companyId! + ":" + source}, 0))`);
    const [existing] = await tx.select().from(companyTasksTable).where(and(eq(companyTasksTable.companyId,req.companyId!),eq(companyTasksTable.kind,'task'),
      sql`${companyTasksTable.status} NOT IN ('completed','archived')`,
      eq(sql<string>`${companyTasksTable.context}->>'sourceKey'`, source))).orderBy(desc(companyTasksTable.updatedAt)).limit(1);
    if (existing) {
      if (!self && !remindAt && involved(existing,req.userId!)) return existing;
      res.status(409).json({error:'По этому событию уже есть открытое поручение. Обновите экран источника.'});
      return null;
    }
   }
   const [task]=await tx.insert(companyTasksTable).values({companyId:req.companyId!,createdBy:req.userId!,assigneeUserId:assignee,kind,
     requestUnread:isRequest,title,description,...deadline,context}).returning();
   if (remindAt) await tx.execute(sql`
     INSERT INTO company_task_reminders(task_id,user_id,remind_at) VALUES (${task.id},${assignee},${remindAt.toISOString()})
   `);
   await tx.insert(companyTaskMessagesTable).values({taskId:task.id,authorUserId:req.userId!,body:isRequest?'Отправлен запрос':'Создано поручение',type:'status'});return task;
  }).catch(error=>{if((error as Error).message==='У исполнителя нет доступа к поручениям этой компании.'){res.status(400).json({error:(error as Error).message});return null;}throw error;});
  if(result)res.status(201).json(result);
 }catch(error){next(error);}
});
router.post('/tasks/:id/request-seen',requireSameOrigin,async(req,res,next)=>{
 try {
  if(!uuid(req.params.id)){res.sendStatus(400);return;}
  const {rowCount}=await pool.query(`
    UPDATE company_tasks SET request_unread=false
    WHERE id=$1 AND company_id=$2 AND assignee_user_id=$3 AND kind='request'
  `,[req.params.id,req.companyId,req.userId]);
  res.sendStatus(rowCount ? 204 : 404);
 } catch(error){next(error);}
});
router.put('/tasks/:id/reminder',requireSameOrigin,async(req,res,next)=>{
 try {
  if(!uuid(req.params.id)){res.sendStatus(400);return;}
  let remindAt;
  try { remindAt = validateTaskReminder(req.body?.reminderDate, req.body?.reminderTime); }
  catch(error){res.status(400).json({error:(error as Error).message});return;}
  const result=await pool.query(`
    INSERT INTO company_task_reminders(task_id,user_id,remind_at)
    SELECT id,$3,$4 FROM company_tasks WHERE id=$1 AND company_id=$2
      AND (created_by=$3 OR assignee_user_id=$3 OR $3::text=ANY(delegators))
      AND status NOT IN ('completed','archived')
    ON CONFLICT(task_id,user_id) DO UPDATE SET remind_at=EXCLUDED.remind_at,acknowledged_at=NULL
  `,[req.params.id,req.companyId,req.userId,remindAt]);
  res.sendStatus(result.rowCount ? 204 : 404);
 } catch(error){next(error);}
});
router.post('/tasks/:id/reminder/acknowledge',requireSameOrigin,async(req,res,next)=>{
 try {
  const remindAt = typeof req.body?.remindAt==='string' ? new Date(req.body.remindAt) : null;
  if(!uuid(req.params.id)||!remindAt||!Number.isFinite(remindAt.getTime())){res.sendStatus(400);return;}
  await pool.query(`
    UPDATE company_task_reminders r SET acknowledged_at=now() FROM company_tasks t
    WHERE r.task_id=t.id AND t.id=$1 AND t.company_id=$2 AND r.user_id=$3
      AND r.remind_at=$4 AND r.remind_at<=now() AND r.acknowledged_at IS NULL
  `,[req.params.id,req.companyId,req.userId,remindAt]);
  res.sendStatus(204);
 } catch(error){next(error);}
});
router.patch('/tasks/:id',async(req,res,next)=>{
 if(!uuid(req.params.id)){res.status(404).json({error:'Поручение не найдено.'});return;}
 try{
  const result=await db.transaction(async tx=>{
   const [task]=await tx.select().from(companyTasksTable).where(and(eq(companyTasksTable.id,req.params.id),eq(companyTasksTable.companyId,req.companyId!))).for('update').limit(1);
   if(!task||!involved(task,req.userId!))return {code:404,error:'Поручение не найдено.'};
   const body=typeof req.body?.body==='string'?req.body.body.trim().slice(0,4000):'';
   const action=req.body?.action as TaskAction;
   let status;try{status=taskTransition(task,req.userId!,action,body);}catch(error){return {code:403,error:(error as Error).message};}
   const update:Partial<typeof companyTasksTable.$inferInsert>={status,updatedAt:new Date()};
   const isRequest=task.kind==='request';
   let system={start:'Взял в работу',
    submit:isRequest?'Ответ на запрос направлен автору на проверку.':'Поручение направлено постановщику на проверку.',
    accept:isRequest?'Ответ принят. Запрос закрыт.':'Результат принят. Поручение выполнено.',
    revise:isRequest?'Запрос возвращён на доработку.':'Поручение возвращено исполнителю на доработку.',
    delegate:''}[action];
   if(action==='delegate'){
    const target=req.body?.assigneeUserId;
    if(!uuid(target)||target===req.userId||target===task.createdBy)return {code:400,error:'Выберите другого исполнителя.'};
    const [member]=await tx.select({email:usersTable.email,permissions:companyMembershipsTable}).from(companyMembershipsTable).innerJoin(usersTable,eq(usersTable.id,companyMembershipsTable.userId)).where(and(eq(companyMembershipsTable.companyId,req.companyId!),eq(companyMembershipsTable.userId,target),sql`(${companyMembershipsTable.role} IN ('owner','admin') OR ${companyMembershipsTable.sections} ? 'tasks')`)).limit(1);
    if(!member)return {code:400,error:'У исполнителя нет доступа к поручениям этой компании.'};
    if(task.context&&!mayReceiveBlock(member.permissions,{...task.context,storeIds:task.context.storeIds??[]}))return {code:403,error:'У исполнителя нет доступа к аналитике поручения.'};
    update.assigneeUserId=target;update.delegators=[...new Set([...task.delegators,req.userId!])];
    if(isRequest)update.requestUnread=true;
    system=isRequest?`Запрос передан: ${member.email}.`:`Поручение передано: ${member.email}. Первоначальный постановщик сохранён.`;
   }
   if(body)await tx.insert(companyTaskMessagesTable).values({taskId:task.id,authorUserId:req.userId!,body});
   await tx.insert(companyTaskMessagesTable).values({taskId:task.id,authorUserId:req.userId!,body:system,type:'status'});
   const [updated]=await tx.update(companyTasksTable).set(update).where(eq(companyTasksTable.id,task.id)).returning();
   return {code:200,task:{...updated,...visibleTaskContext(req.companyPermissions,updated.context)}};
  });
  res.status(result.code).json(result.error?{error:result.error}:result.task);
 }catch(error){next(error);}
});
router.post('/tasks/:id/messages',async(req,res,next)=>{
 if(!uuid(req.params.id)){res.status(404).json({error:'Поручение не найдено.'});return;}
 try{
  const [task]=await db.select().from(companyTasksTable).where(and(eq(companyTasksTable.id,req.params.id),eq(companyTasksTable.companyId,req.companyId!))).limit(1);
  if(!task||!involved(task,req.userId!)){res.status(404).json({error:'Поручение не найдено.'});return;}
  const body=typeof req.body?.body==='string'?req.body.body.trim().slice(0,4000):'';
  if(!body){res.status(400).json({error:'Введите комментарий.'});return;}
  const [message]=await db.insert(companyTaskMessagesTable).values({taskId:task.id,authorUserId:req.userId!,body}).returning();res.status(201).json(message);
 }catch(error){next(error);}
});
export default router;
