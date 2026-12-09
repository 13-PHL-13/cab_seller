import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

type HistoryResponse = { items: Array<{ kind: string; before: { amount: number } | null; after: { amount: number } | null }> };
type FeedbackResponse = { items: Array<{ message: string }>; more?: boolean };
type RankingResponse = { groups: Array<{ count: number; users: number; section: string }> };

async function responseJson<T>(response: Promise<Response>): Promise<T> {
  const result = await response;
  assert.equal(result.status, 200);
  return (await result.json()) as T;
}

test('support registry and temporary screens enforce account access in PostgreSQL', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/marketplace_sync_test');
  const schema = 'support_test_' + randomUUID().replaceAll('-', '');
  url.searchParams.set('options', '-csearch_path=' + schema);
  process.env.DATABASE_URL = url.toString();
  process.env.SESSION_SECRET = 'isolated-test-session-secret-used-only-for-support-fixtures';
  const { pool } = await import('@workspace/db');
  const { hashToken, sessionCookie } = await import('./auth.ts');
  const { ensureSupportSchema, purgeExpiredSupportScreenshots, recordSignupSubmission, recordSupportError } = await import('./support-store.ts');
  const { default: express } = await import('express');
  const { default: supportRouter } = await import('../routes/support.ts');
  const { default: workspaceRouter } = await import('../routes/workspace.ts');
  const { default: tasksRouter } = await import('../routes/tasks.ts');
  const { default: authRouter } = await import('../routes/auth.ts');
  const { default: marketplaceRouter } = await import('../routes/marketplace.ts');
  const { default: commerceRouter, ensureCommerceSchema } = await import('../routes/commerce.ts');
  const { default: cogsRouter } = await import('../routes/cogs.ts');
  const { ensureStoreCatalogSchema } = await import('./store-catalog.ts');
  const { AI_CONNECTION_ID, createAiChatRouter } = await import('../routes/ai-chat.ts');
  const { requireUser } = await import('../middlewares/requireUser.ts');
  const { ensureCollaborationSchema } = await import('./collaboration-schema.ts');
  const { campaignActivity, observeCampaignActivity, recordCampaignCommand } = await import('./campaign-activity.ts');
  const { runDueCampaignSchedules, saveCampaignSchedule } = await import('./campaign-schedule.ts');
  const { moscowHourSlot } = await import('./wb-campaign-planning.ts');
  const { encryptCredentials } = await import('./marketplace-credentials.ts');
  const host = express();
  host.use('/api', supportRouter);
  host.use('/api', express.json(), workspaceRouter);
  host.use('/api', tasksRouter);
  host.use('/api', authRouter);
  const completions: string[] = [];
  host.use('/api/marketplace/ai-chat', express.json(), requireUser, createAiChatRouter(async (_config, _messages, context) => {
    completions.push(context);
    return 'Ответ с контрольной цифрой';
  }));
  host.use('/api', express.json(), marketplaceRouter);
  host.use('/api', express.json(), commerceRouter, cogsRouter);
  const server = host.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.APP_ORIGIN = origin;
  const operator = randomUUID();
  const reporter = randomUUID();
  const outsider = randomUUID();
  const company = randomUUID();
  const otherCompany = randomUUID();
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRwcAAAAASUVORK5CYII=';
  const request = (path: string, token?: string, options?: RequestInit) => fetch(origin + '/api' + (/^\/(workspace|tasks|marketplace|event-reminders|commerce|cogs)(?:[/?]|$)/.test(path) ? '' : '/support') + path, {
    ...options,
    headers: {
      Origin: origin,
      ...(token ? { Cookie: sessionCookie(token, 3600).split(';')[0] } : {}),
      ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
      ...options?.headers,
    },
  });
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(`
      CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, status text NOT NULL,
        password_hash text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(), email_verified_at timestamptz, last_login_at timestamptz);
      CREATE TABLE email_verification_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
        token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, owner_user_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, active_company_id uuid,
        token_hash text NOT NULL, expires_at timestamptz NOT NULL, last_seen_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
      CREATE TABLE company_memberships (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, company_id uuid NOT NULL,
        role text NOT NULL, sections jsonb NOT NULL DEFAULT '[]', store_access jsonb NOT NULL DEFAULT '"all"',
        can_see_finance bool, can_edit_cogs bool, can_approve_prices bool, can_issue_tasks bool, token_limit integer,
        created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (company_id,user_id));
      CREATE TABLE company_invitations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, email text NOT NULL,
        role text NOT NULL, sections jsonb, store_access jsonb, can_see_finance bool, can_edit_cogs bool, can_approve_prices bool,
        can_issue_tasks bool, token_limit integer, token_hash text NOT NULL, expires_at timestamptz NOT NULL,
        accepted_at timestamptz, revoked_at timestamptz, created_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE company_tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, title text NOT NULL,
        description text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'open', priority text NOT NULL DEFAULT 'normal',
        due_date text, assignee_user_id uuid, created_by uuid NOT NULL,
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE company_task_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), task_id uuid NOT NULL,
        author_user_id uuid NOT NULL, body text NOT NULL, type text NOT NULL DEFAULT 'comment', created_at timestamptz DEFAULT now());
      CREATE TABLE ai_conversations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL,
        created_by uuid NOT NULL, title text NOT NULL DEFAULT 'Новый диалог', context text NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE ai_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL,
        role text NOT NULL, content text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE marketplace_connections (id serial PRIMARY KEY, company_id uuid NOT NULL, owner_id text NOT NULL DEFAULT 'fixture',
        marketplace text NOT NULL, store_name text NOT NULL, credentials_ciphertext text NOT NULL DEFAULT '',
        seller_revision text, paused_at timestamptz,
        last_sync_at timestamptz, analytics_retry_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now());
      CREATE TABLE marketplace_sync_jobs (connection_id integer, kind text, state text, last_error text, next_attempt_at timestamptz,
        result text, updated_at timestamptz, completed_at timestamptz, params jsonb, last_problem text, result_count integer);
      CREATE TABLE marketplace_sync_health_days (day date, connection_id integer, kind text, completed integer, incomplete integer);
      CREATE TABLE marketplace_sync_budgets (id text PRIMARY KEY, next_allowed_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE seller_expenses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, owner_id uuid NOT NULL,
        expense_date text NOT NULL, category text NOT NULL, description text NOT NULL DEFAULT '', amount numeric NOT NULL, currency text NOT NULL DEFAULT 'RUB',
        created_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE cogs_products (id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id),
        seller_sku text NOT NULL, unit_cost numeric NOT NULL DEFAULT 0, marketplace text NOT NULL, publication_status text NOT NULL);
    `);
    await ensureSupportSchema();
    await ensureSupportSchema();
    await ensureCollaborationSchema();
    await ensureCommerceSchema();
    await ensureStoreCatalogSchema();
    await ensureCollaborationSchema();
    await pool.query('INSERT INTO companies(id,name) VALUES($1,$3),($2,$4)', [company, otherCompany, 'Компания клиента', 'Другая компания']);
    for (const [id, token, companyId] of [
      [operator, 'operator-fixture', otherCompany],
      [reporter, 'client-fixture', company],
      [outsider, 'outsider-fixture', otherCompany],
    ]) {
      await pool.query("INSERT INTO users(id,email,status,email_verified_at) VALUES($1,$2,'active',now())", [id, token + '@example.invalid']);
      await pool.query("INSERT INTO company_memberships(id,user_id,company_id,role) VALUES($1,$2,$3,'owner')", [randomUUID(), id, companyId]);
      await pool.query("INSERT INTO sessions(id,user_id,active_company_id,token_hash,expires_at) VALUES($1,$2,$3,$4,now()+interval '1 hour')",
        [randomUUID(), id, companyId, hashToken(token)]);
    }

    const store = (await pool.query("INSERT INTO marketplace_connections(company_id,owner_id,marketplace,store_name,last_sync_at) VALUES($1,$2,'ozon','Тестовый магазин',now()) RETURNING id", [company, reporter])).rows[0];
    await t.test('invitation delivery starts immediately and an overlapping resend keeps the original link', async mail => {
      const email = 'invitation-fixture@example.invalid';
      const previousKey = process.env.BREVO_API_KEY, previousSender = process.env.BREVO_SENDER_EMAIL;
      process.env.BREVO_API_KEY = 'isolated-mail-fixture';
      process.env.BREVO_SENDER_EMAIL = 'sender@example.invalid';
      let noticeFirst!: () => void;
      const firstStarted = new Promise<void>(resolve => { noticeFirst = resolve; });
      let finish!: () => void;
      const completeFirst = new Promise<void>(resolve => { finish = resolve; });
      const links: string[] = [];
      const localFetch = fetch;
      mail.mock.method(globalThis, 'fetch', async (target: string | URL | Request, init?: RequestInit) => {
        if (target !== 'https://api.brevo.com/v3/smtp/email') return localFetch(target, init);
        const message = JSON.parse(String(init?.body));
        assert.equal(message.to[0].email, email);
        links.push(/https?:\/\/\S+\/invitations\/accept\?token=\S+/.exec(message.textContent)![0]);
        if (links.length === 1) { noticeFirst(); await completeFirst; }
        return new Response(null, { status: 201 });
      });
      const path = '/workspace/invitations';
      const input = { companyId: company, email, role: 'employee',
        permissions: { sections: ['dashboard'], storeAccess: 'all', canSeeFinance: false, canEditCogs: false,
          canApprovePrices: false, canIssueTasks: false } };
      const create = () => request(path, 'client-fixture', { method: 'POST', body: JSON.stringify(input) });
      const attempt = create();
      try {
        await Promise.race([firstStarted, attempt.then(async response => {
          if (links.length === 0) assert.fail('The mail transport was not called: ' + await response.clone().text());
        })]);
        const row = (await pool.query('SELECT id, token_hash FROM company_invitations WHERE company_id=$1 AND email=$2', [company, email])).rows[0]!;
        const resend = () => request(path + '/' + row.id + '/resend', 'client-fixture', { method: 'POST' });
        assert.equal((await create()).status, 409);
        assert.equal((await resend()).status, 409);
        assert.equal(links.length, 1);
        finish();
        const first = await attempt;
        assert.equal(first.status, 201);
        assert.equal((await first.json() as { link: string; emailSent: boolean }).link, links[0]);
        assert.equal((await resend()).status, 409);
        assert.equal((await pool.query('SELECT token_hash FROM company_invitations WHERE id=$1', [row.id])).rows[0]!.token_hash, row.token_hash);
        await pool.query("UPDATE company_invitations SET email_attempt_at=now()-interval '2 minutes',email_sent_at=now()-interval '2 minutes' WHERE id=$1", [row.id]);
        assert.deepEqual((await Promise.all([resend(),resend()])).map(res => res.status).sort(), [200,409]);
        assert.equal(links.length, 2);
      } finally {
        finish();
        await attempt.catch(() => undefined);
        if (previousKey === undefined) delete process.env.BREVO_API_KEY; else process.env.BREVO_API_KEY = previousKey;
        if (previousSender === undefined) delete process.env.BREVO_SENDER_EMAIL; else process.env.BREVO_SENDER_EMAIL = previousSender;
      }
    });
    await t.test('saves atomic price and cost history only for actual company changes', async () => {
      const product = randomUUID();
      await pool.query("INSERT INTO cogs_products(id,company_id,seller_sku,unit_cost,marketplace,publication_status) VALUES($1,$2,'COST-1',90,'ozon','published')", [product, company]);
      await pool.query("INSERT INTO marketplace_product_links(connection_id,seller_sku,product_id,item,updated_at) VALUES($1,'COST-1',$2,'{}',now())", [store.id, product]);
      const initial = {
        version: 2, scope: 'all', rows: [], customColumns: [], costPools: {}, approvals: [],
        records: [{ sku: 'COST-1', scope: 'ozon', cost: 90, source: 'Каталог товаров', at: new Date().toISOString() }],
      };
      const save = (revision: number, state: typeof initial | Record<string, unknown>) => request('/commerce/costs', 'client-fixture', {
        method: 'PUT', body: JSON.stringify({ revision, state }),
      });
      const seeded = await (await save(0, initial)).json();
      assert.deepEqual(seeded, { revision: 1, historyChanges: 0 });
      const changed = { ...initial, records: [{ ...initial.records[0]!, cost: 125, source: 'Загрузка файла' }],
        approvals: [{ sku: 'COST-1', market: 'ozon', source: 'manual', cost: 125, price: 210, from: '2026-12-01', to: '2026-12-10' }] };
      const concurrent = await Promise.all([save(1, changed), save(1, changed)]);
      assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 409]);
      assert.deepEqual(await (await concurrent.find(result => result.ok)!.json()), { revision: 2, historyChanges: 2 });
      assert.deepEqual(await (await save(2, changed)).json(), { revision: 3, historyChanges: 0 });
      const history = await responseJson<HistoryResponse>(request('/commerce/history?sku=COST-1', 'client-fixture'));
      assert.deepEqual(history.items.map(entry =>
        [entry.kind, entry.before?.amount ?? null, entry.after?.amount]), [['minimum', null, 210], ['cost', 90, 125]]);
      const storePath = `/cogs/store-catalog/${store.id}/minimum`;
      const minimum = (value: string) => request(storePath, 'client-fixture', { method: 'PUT', body: JSON.stringify({ sellerSku: 'COST-1', minimum: value }) });
      for (const value of ['220.50', '220.50', '225', '']) assert.equal((await minimum(value)).status, 204);
      const scoped = await responseJson<HistoryResponse>(request(storePath + '/history?sku=COST-1', 'client-fixture'));
      assert.deepEqual(scoped.items.map(entry =>
        [entry.before?.amount ?? null, entry.after?.amount ?? null]), [[225, null], [220.5, 225], [null, 220.5]]);
      assert.deepEqual((await responseJson<HistoryResponse>(request('/commerce/history', 'outsider-fixture'))).items, []);
      assert.deepEqual((await responseJson<HistoryResponse>(request(storePath + '/history?sku=COST-1', 'outsider-fixture'))).items, []);
    });
    await t.test('expense retries share one confirmed entry and preserve its date outside the current report', async () => {
      const requestKey = randomUUID();
      const payload = { expenseDate: '2026-12-07', category: 'Тестовый расход', amount: '123,45', description: '', requestKey };
      const save = (input = payload) => request('/marketplace/finance/expenses', 'client-fixture', { method: 'POST', body: JSON.stringify(input) });
      const concurrent = await Promise.all([save(), save()]);
      assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 201]);
      const entries = await Promise.all(concurrent.map(result => result.json() as Promise<{ id: string; expenseDate: string }>));
      assert.equal(entries[0].id, entries[1].id);
      assert.equal(entries[0].expenseDate, payload.expenseDate);
      assert.equal((await save({ ...payload, amount: '124.45' })).status, 409);
      const record = await request('/marketplace/finance/expenses/' + entries[0].id, 'client-fixture');
      assert.equal(record.status, 200);
      assert.equal((await record.json() as { expenseDate: string }).expenseDate, payload.expenseDate);
      assert.equal((await request('/marketplace/finance/expenses/' + entries[0].id, 'outsider-fixture')).status, 404);
    });
    await t.test('scoped event tasks deduplicate and access checks reflect live membership', async () => {
      const agent = randomUUID();
      const extra = (await pool.query("INSERT INTO marketplace_connections(company_id,marketplace,store_name) VALUES($1,'wildberries','Одноимённый магазин') RETURNING id",[company])).rows[0];
      const key = `events:${store.id}:return-101`;
      await pool.query("INSERT INTO users(id,email,status) VALUES($1,'agent@example.invalid','active')",[agent]);
      await pool.query(`INSERT INTO company_memberships(user_id,company_id,role,sections,store_access,can_see_finance,can_edit_cogs,can_approve_prices)
        VALUES($1,$2,'employee','["events","tasks","dashboard","products"]',$3::jsonb,true,true,false)`,[agent,company,JSON.stringify([String(store.id)])]);
      await pool.query("INSERT INTO sessions(user_id,active_company_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",[agent,company,hashToken('agent-fixture')]);
      const access = (action: string, id: number) => request('/workspace/action-access?' + new URLSearchParams({
        member:agent, store:String(id), action,
      }), 'client-fixture');
      const permitted = async (action: string, id: number) => ((await (await access(action,id)).json()) as { allowed: boolean }).allowed;
      assert.equal(await permitted('dashboard', store.id),true);
      assert.equal(await permitted('price', store.id),false);
      assert.equal(await permitted('dashboard', extra.id),false);
      const noticeEndpoint = '/workspace/seller-notifications';
      const rule = (id: number, token: string, email: boolean) => request(noticeEndpoint + '/' + id, token, {
        method: 'PUT', body: JSON.stringify({ kinds: ['returns'], email }),
      });
      assert.equal((await rule(store.id, 'client-fixture', true)).status, 200);
      assert.equal((await rule(extra.id, 'client-fixture', false)).status, 200);
      assert.equal((await rule(store.id, 'agent-fixture', false)).status, 200);
      assert.equal((await rule(extra.id, 'agent-fixture', true)).status, 404);
      const insertNotice = (id: number) => pool.query(`
        INSERT INTO seller_notification_events(connection_id,source_key,kind,section,title,href)
        VALUES($1,'attention:101','returns','dashboard','Возврат к проверке',$2) ON CONFLICT DO NOTHING
      `, [id, '/dashboard/' + id]);
      await Promise.all([insertNotice(store.id), insertNotice(store.id), insertNotice(extra.id)]);
      const notices = async (token: string) => {
        const result = await request(noticeEndpoint, token);
        assert.equal(result.status, 200);
        return result.json() as Promise<{ rules: Array<{ id: number; kinds: string[]; email: boolean }>;
          events: Array<{ id: string; href: string; readAt: string | null }> }>;
      };
      const ownNotices = await notices('client-fixture');
      assert.deepEqual(ownNotices.events.map(event => event.href).sort(), ['/dashboard/' + store.id, '/dashboard/' + extra.id].sort());
      assert.equal(ownNotices.rules.find(rule => rule.id === store.id)?.email, true);
      const agentNotices = await notices('agent-fixture');
      assert.deepEqual(agentNotices.rules.map(rule => [rule.id, rule.email]), [[store.id, false]]);
      assert.deepEqual(agentNotices.events.map(event => event.href), ['/dashboard/' + store.id]);
      assert.equal((await notices('agent-fixture')).events.length, 1);
      const readNotice = (id: string) => request(noticeEndpoint + '/read/' + id, 'agent-fixture', { method: 'PUT' });
      assert.equal((await readNotice(ownNotices.events.find(event => event.href === '/dashboard/' + extra.id)!.id)).status, 404);
      assert.equal((await readNotice(agentNotices.events[0]!.id)).status, 200);
      assert.ok((await notices('agent-fixture')).events[0]?.readAt);
      assert.equal((await notices('client-fixture')).events.find(event => event.id === agentNotices.events[0]!.id)?.readAt, null);
      const body = JSON.stringify({title:'Проверить событие', assigneeUserId:agent, dueDate:'2099-12-30',context:{
        sectionId:'events', section:'Возврат',stores:'Ozon',period:'Сегодня',storeIds:[String(store.id)], sourceKey:key,
        reference:'/events?event=return-101',
      }});
      const creates = await Promise.all([1,2].map(()=>request('/tasks','client-fixture',{method:'POST',body})));
      assert.deepEqual(creates.map(response=>response.status),[201,201]);
      const tasks = await Promise.all(creates.map(response=>response.json() as Promise<{ id: string }>));
      assert.equal(tasks[0].id,tasks[1].id);
      const personal={title:'Личное напоминание',assigneeUserId:agent,dueDate:'2099-12-30'};
      const createReminder=(data:object)=>request('/tasks','agent-fixture',{method:'POST',body:JSON.stringify(data)});
      assert.equal((await createReminder(personal)).status,400);
      const created=await createReminder({...personal,reminderDate:'2099-12-30',reminderTime:'08:15'});
      assert.equal(created.status,201);
      const {id:personalId}=await created.json() as {id:string};
      const queue=async(token:string)=>(await (await request('/tasks',token)).json() as {
        reminders:{taskId:string;remindAt:string;due:boolean}[];
      }).reminders.find(row=>row.taskId===personalId);
      assert.deepEqual(await queue('agent-fixture'),{taskId:personalId,remindAt:'2099-12-30T03:15:00.000Z',due:false});
      assert.equal(await queue('client-fixture'),undefined);
      await pool.query("UPDATE company_task_reminders SET remind_at=date_trunc('minutes',now()) WHERE task_id=$1",[personalId]);
      await ensureCollaborationSchema();
      const dueTaskReminder=await queue('agent-fixture');
      assert.equal(dueTaskReminder?.due,true);
      const acknowledge=(token:string)=>request('/tasks/'+personalId+'/reminder/acknowledge',token,{
        method:'POST',body:JSON.stringify({remindAt:dueTaskReminder?.remindAt}),
      });
      assert.equal((await acknowledge('client-fixture')).status,204);
      assert.equal((await queue('agent-fixture'))?.due,true);
      assert.equal((await acknowledge('agent-fixture')).status,204);
      assert.equal(await queue('agent-fixture'),undefined);
      const ownTasks = await (await request('/tasks','agent-fixture')).json() as {
        tasks: {id:string;remindAt?:string}[];
      };
      assert.equal(ownTasks.tasks.find(task=>task.id===personalId)?.remindAt,dueTaskReminder?.remindAt);
      await pool.query("DELETE FROM company_tasks WHERE id=$1",[personalId]);
      const source = '/tasks/source-links?' + new URLSearchParams({keys:key});
      const linked = async () => ((await (await request(source,'agent-fixture')).json()) as { links: { id: string | null }[] }).links;
      assert.equal((await linked())[0]?.id,tasks[0].id);
      const reminder = JSON.stringify({ context: JSON.parse(body).context, dueDate: '2099-12-30' });
      const savedReminders = async (token: string) =>
        ((await (await request('/event-reminders', token)).json()) as { reminders: { dueDate: string }[] }).reminders;
      const saves = await Promise.all([1, 2].map(() => request('/event-reminders','agent-fixture',{ method: 'PUT', body: reminder })));
      assert.deepEqual(saves.map(response => response.status), [204, 204]);
      assert.deepEqual((await savedReminders('agent-fixture')).map(row => row.dueDate), ['2099-12-30']);
      assert.deepEqual(await savedReminders('client-fixture'), []);
      await pool.query(`UPDATE company_memberships SET store_access='[]' WHERE user_id=$1 AND company_id=$2`,[agent,company]);
      assert.deepEqual(await notices('agent-fixture'), { rules: [], events: [] });
      assert.equal(await permitted('dashboard',store.id),false);
      assert.deepEqual(await linked(),[]);
      assert.deepEqual(await savedReminders('agent-fixture'), []);
      assert.equal((await request('/event-reminders','agent-fixture',{ method: 'PUT',body: reminder })).status, 403);
      assert.equal((await request('/event-reminders?' + new URLSearchParams({ source: key }),'agent-fixture',{ method: 'DELETE' })).status, 204);
      await pool.query('DELETE FROM company_tasks WHERE id=$1',[tasks[0].id]);
      await pool.query('DELETE FROM company_memberships WHERE user_id=$1',[agent]);
      await pool.query('DELETE FROM sessions WHERE user_id=$1',[agent]);
      await pool.query('DELETE FROM users WHERE id=$1',[agent]);
      await pool.query('DELETE FROM marketplace_connections WHERE id=$1',[extra.id]);
    });
    await pool.query("INSERT INTO marketplace_sync_jobs VALUES($1,'orders','waiting','HTTP 429',now(),'saved-orders',now())", [store.id]);
    await pool.query("INSERT INTO marketplace_sync_health_days VALUES((now() AT TIME ZONE 'Europe/Moscow')::date,$1,'orders',3,1)", [store.id]);
    const changeAt = (seconds: number) => new Date(Date.now() - (60 - seconds) * 1000).toISOString();
    const initial = changeAt(0), sentAt = changeAt(5), active = changeAt(10), stale = changeAt(3), paused = changeAt(20);
    const observe = (status: string, observedAt: string) => observeCampaignActivity(store.id, 'ozon', [{ id: '501', status, observedAt }]);
    await observe('CAMPAIGN_STATE_INACTIVE', initial);
    assert.deepEqual(await campaignActivity(store.id, '501'), []);
    await recordCampaignCommand(store.id, '501', 'start', 'schedule', { accepted: true, requestedAt: sentAt });
    await Promise.all([
      observe('CAMPAIGN_STATE_RUNNING', active),
      observe('CAMPAIGN_STATE_RUNNING', active),
      observe('CAMPAIGN_STATE_INACTIVE', stale),
    ]);
    await observe('CAMPAIGN_STATE_INACTIVE', paused);
    const campaignEvents = await campaignActivity(store.id, '501');
    assert.deepEqual(campaignEvents.map(row => [row.kind, row.value, row.at.toISOString()]),
      [['campaign-state', 'paused', paused], ['campaign-state', 'running', active], ['campaign-command', 'start', sentAt]]);
    assert.deepEqual(await campaignActivity(store.id, '502'), []);
    await recordSupportError({ userId: reporter, companyId: company, originalUrl: '/api/marketplace/sales?hidden=fixture', id: 'support-error-fixture' } as import('express').Request, 502);
    process.env.SUPPORT_OPERATOR_USER_IDS = operator;
    await t.test('ranks feedback, deduplicates retries and keeps customer and operator views separate', async () => {
      const payload = { id: randomUUID(), kind: 'issue', section: 'minimum', category: 'data', message: 'Проблема с данными' };
      const submit = (body = payload, token = 'client-fixture') => request('/feedback', token, { method: 'POST', body: JSON.stringify(body) });
      const duplicate = await Promise.all([submit(), submit()]);
      assert.deepEqual(duplicate.map(result => result.status).sort(), [200, 201]);
      assert.equal((await submit({ ...payload, message: 'Другое сообщение' })).status, 409);
      assert.equal((await submit({ ...payload, id: randomUUID(), section: 'secret-url' })).status, 400);
      assert.equal((await submit({ ...payload, id: randomUUID(), message: 'Ещё одна проблема' }, 'outsider-fixture')).status, 201);
      assert.equal((await submit({ ...payload, id: randomUUID(), kind: 'idea', section: 'sales', category: 'navigation', message: 'Предложение по меню' })).status, 201);
      const mine = await responseJson<FeedbackResponse>(request('/feedback', 'client-fixture'));
      assert.equal(mine.items.length, 2);
      assert.equal(mine.items.some(item => item.message === 'Ещё одна проблема'), false);
      assert.equal((await request('/users/feedback', 'client-fixture')).status, 403);
      const ranking = await responseJson<RankingResponse>(request('/users/feedback?period=7', 'operator-fixture'));
      assert.deepEqual(ranking.groups.map(item =>
        [item.count, item.users, item.section]), [[2, 2, 'minimum'], [1, 1, 'sales']]);
      const detail = await responseJson<FeedbackResponse>(request('/users/feedback?period=7&kind=issue&section=minimum&category=data', 'operator-fixture'));
      assert.equal(detail.items.length, 2);
      assert.equal(detail.more, false);
    });
    assert.equal((await request('/users')).status, 401);
    assert.equal((await request('/users', 'client-fixture')).status, 403);
    const reportEvent = { method: 'POST', body: JSON.stringify({ event: 'first-report' }) };
    const events = await Promise.all([request('/events', 'client-fixture', reportEvent), request('/events', 'client-fixture', reportEvent)]);
    assert.ok(events.every(event => event.status === 204));
    assert.equal((await pool.query("SELECT count(*)::int AS count FROM support_visit_activity WHERE user_id=$1 AND kind='first-report'", [reporter])).rows[0].count, 1);
    assert.equal((await request('/users/activation?period=7', 'client-fixture')).status, 403);
    await Promise.all([recordSignupSubmission(202), recordSignupSubmission(400), recordSignupSubmission(400)]);
    const activation = await (await request('/users/activation?period=7', 'operator-fixture')).json() as {
      registered: number; connected: number; openedReport: number;
      submissions: Array<{ status: number; count: number }>;
    };
    assert.equal(activation.registered, 3);
    assert.equal(activation.connected, 1);
    assert.equal(activation.openedReport, 1);
    assert.deepEqual(activation.submissions, [{ status: 202, count: 1 }, { status: 400, count: 2 }]);
    assert.equal((await request('/users/health', 'client-fixture')).status, 403);
    const timing = (section: string, milliseconds: number) => request('/page-speed', 'client-fixture', {
      method: 'POST', body: JSON.stringify({ section, milliseconds }),
    });
    assert.equal((await timing('arbitrary-url', 100)).status, 400);
    assert.equal((await timing('products', 1200)).status, 204);
    assert.equal((await timing('products', 2800)).status, 204);
    const operationId = randomUUID();
    const attempt = (number: number, outcome: string, id: string = operationId) => request('/operation', 'client-fixture', {
      method: 'POST', body: JSON.stringify({ operationId: id, kind: 'ad-schedule', attempt: number, outcome }),
    });
    assert.equal((await attempt(1, 'failed')).status, 204);
    assert.equal((await attempt(2, 'sent')).status, 204);
    assert.equal((await attempt(2, 'started')).status, 204);
    assert.equal((await attempt(1, 'failed')).status, 204);
    assert.equal((await attempt(1, 'invalid')).status, 400);
    assert.equal((await attempt(1, 'started', 'not-an-operation')).status, 400);
    const health = await (await request('/users/health', 'operator-fixture')).json() as {
      sources: Array<{ saved: number; completed: number; incomplete: number }>;
      speed: Array<{ section: string; averageMs: number; samples: number; slow: number; buckets: number[] }>;
      operations: Array<{ kind: string; started: number; sent: number; retried: number; failed: number }>;
    };
    assert.deepEqual(health.operations, [{ kind: 'ad-schedule', started: 1, retried: 1, sent: 1, partial: 0, failed: 0, unfinished: 0,
      accountsStarted: 1, accountsCompleted: 1, accountsWithIssues: 0 }]);
    assert.deepEqual([health.sources[0].saved, health.sources[0].completed, health.sources[0].incomplete], [1, 3, 1]);
    assert.deepEqual(health.speed, [{ section: 'products', averageMs: 2000, samples: 2, slow: 1, buckets: [1, 1, 0, 0, 0] }]);
    await t.test('owners can inspect minimal deduplicated operation steps associated with a visit', async () => {
      const operationId = randomUUID();
      const visitId = randomUUID();
      const phase = (phase: string, outcome: string, issue?: string) => request('/operation', 'client-fixture', {
        method: 'POST', body: JSON.stringify({ operationId, visitId, kind: 'cost-import', attempt: 1, phase, outcome, issue,
          arbitraryText: 'this must not be persisted' }),
      });
      assert.equal((await phase('opened', 'started')).status, 204);
      assert.equal((await phase('preview', 'started')).status, 204);
      assert.equal((await phase('preview', 'started')).status, 204);
      assert.equal((await phase('failed', 'failed', 'arbitrary')).status, 400);
      assert.equal((await phase('failed', 'failed', 'validation')).status, 204);
      const visitPath = '/users/health/operation-visits?kind=cost-import';
      assert.equal((await request(visitPath, 'client-fixture')).status, 403);
      const result = await request(visitPath, 'operator-fixture');
      assert.equal(result.status, 200);
      const { visits } = await result.json() as { visits: { userId: string; visitId: string; steps: Array<Record<string, unknown>> }[] };
      assert.equal(visits.length, 1);
      assert.equal(visits[0].userId, reporter);
      assert.equal(visits[0].visitId, visitId);
      assert.deepEqual(visits[0].steps.map(step => [step.phase, step.issue]), [['opened', null], ['preview', null], ['failed', 'validation']]);
      assert.ok(visits[0].steps.every(step => Object.keys(step).sort().join(",") === "attempt,issue,offset,operationId,phase"));
    });
    await t.test('closed-week cohorts count accounts once and identify the first failed step', async () => {
      const { loadSupportOperationWeeks } = await import('./support-store.ts');
      const insert = async (id: string, visit: string, offset: number, phase: string, when: number) => pool.query(`
        INSERT INTO support_operation_steps(user_id,company_id,operation_id,kind,attempt,visit_id,phase,occurred_at)
        VALUES($1,$2,$3,'cost-import',1,$4,$5,
          (date_trunc('day',now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow')-$6::int*interval '1 day'+$7::int*interval '1 minute')
      `,[reporter,company,id,visit,phase,when,offset]);
      const again = randomUUID(), first = randomUUID(), historical = randomUUID(), visit = randomUUID();
      await insert(first,visit,1,'opened',2);
      await insert(first,visit,2,'preview',2);
      await insert(first,visit,3,'failed',2);
      await insert(again,randomUUID(),6,'sent',2);
      await insert(historical,randomUUID(),1,'opened',9);
      const rows = (await loadSupportOperationWeeks()).filter(row=>row.kind==='cost-import');
      assert.deepEqual(rows.map(row=>[row.period,row.started,row.completed,row.repeated,row.firstIssue]),
        [['current',1,1,1,'preview'],['previous',1,0,0,null]]);
    });
    const speed = (stage: string) => request('/page-speed', 'client-fixture', {
      method: 'POST', body: JSON.stringify({ section: 'finance', stage, milliseconds: 61_000 }),
    });
    assert.equal((await speed('interface')).status, 400);
    assert.equal((await speed('current')).status, 204);
    const measured = await (await request('/users/health', 'operator-fixture')).json() as typeof health;
    assert.deepEqual(measured.speed.find(row => row.section === 'current:finance'),
      { section: 'current:finance', averageMs: 61_000, samples: 1, slow: 1, buckets: [0, 0, 0, 1, 0] });
    const result = await (await request('/users?search=client&period=7', 'operator-fixture')).json() as {
      totals: unknown; users: Array<{ id: string; passwordHash?: string }>;
    };
    assert.deepEqual(result.totals, { total: 3, registered: 3, confirmed: 3 });
    assert.equal(result.users[0].id, reporter);
    assert.equal(result.users[0].passwordHash, undefined);
    assert.equal((await request('/activity', undefined, { method: 'POST' })).status, 401);
    assert.equal((await request('/activity', 'client-fixture', { method: 'POST', headers: { Origin: 'https://foreign.invalid' } })).status, 403);
    assert.equal((await request('/users/activity', 'client-fixture')).status, 403);
    const beforeActivity = await (await request('/users/activity?period=7', 'operator-fixture')).json() as { startedOn: string | null };
    assert.equal(beforeActivity.startedOn, null);
    const beats = await Promise.all([
      request('/activity', 'client-fixture', { method: 'POST' }),
      request('/activity', 'client-fixture', { method: 'POST' }),
      request('/activity', 'outsider-fixture', { method: 'POST' }),
    ]);
    assert.ok(beats.every(beat => beat.status === 204));
    await pool.query(`
      INSERT INTO support_user_activity_days(activity_day, user_id, last_seen_at)
      SELECT activity_day-7, user_id, last_seen_at-interval '7 days'
      FROM support_user_activity_days WHERE user_id=$1`, [reporter]);
    const activity = await (await request('/users/activity?period=7', 'operator-fixture')).json() as {
      online: number; today: string; startedOn: string; currentTotal: number; previousTotal: number;
      days: Array<{ date: string; active: number }>;
    };
    assert.equal(activity.online, 2);
    assert.equal(activity.currentTotal, 2);
    assert.equal(activity.previousTotal, 1);
    assert.deepEqual(activity.days, [
      { date: activity.startedOn, active: 1 }, { date: activity.today, active: 2 },
    ]);
    const sampleEnd = Math.floor(Date.now() / 1000) - 2;
    const sample = (section: string, from: number, to: number) => ({
      method: 'POST', body: JSON.stringify({ section, from, to }),
    });
    assert.equal((await request('/engagement', undefined, sample('sales', sampleEnd - 20, sampleEnd))).status, 401);
    assert.equal((await request('/engagement', 'client-fixture', sample('/sales/secret', sampleEnd - 20, sampleEnd))).status, 400);
    assert.equal((await request('/users/engagement', 'client-fixture')).status, 403);
    assert.equal((await request('/engagement', 'client-fixture', sample('sales', sampleEnd - 20, sampleEnd))).status, 204);
    assert.equal((await request('/engagement', 'client-fixture', sample('finance', sampleEnd - 25, sampleEnd - 10))).status, 204);
    assert.equal((await request('/engagement', 'client-fixture', sample('sales', sampleEnd - 20, sampleEnd))).status, 204);
    assert.equal((await request('/engagement', 'outsider-fixture', sample('sales', sampleEnd - 8, sampleEnd))).status, 204);
    const engagement = await (await request('/users/engagement?period=7', 'operator-fixture')).json() as {
      total: number; users: number; sections: Array<{ section: string; seconds: number }>;
    };
    assert.equal(engagement.total, 33);
    assert.equal(engagement.users, 2);
    assert.deepEqual(engagement.sections.map(({ section, seconds }) => [section, seconds]), [['sales', 28], ['finance', 5]]);
    const activityDetails = '/users/activity/details?' + new URLSearchParams({ from: activity.today, to: activity.today });
    assert.equal((await request(activityDetails, 'client-fixture')).status, 403);
    const expanded = await (await request(activityDetails, 'operator-fixture')).json() as {
      from: string; to: string; users: { id: string; seconds: number; days: number; sections: string[] }[];
    };
    assert.equal(expanded.from, activity.today);
    assert.equal(expanded.to, activity.today);
    const reporterDetails = expanded.users.find(user => user.id === reporter);
    assert.deepEqual([reporterDetails?.seconds, reporterDetails?.days, reporterDetails?.sections], [25, 1, ['finance', 'sales']]);
    assert.equal((await request('/users/activity/details?from=2026-02-31&to=2026-03-01', 'operator-fixture')).status, 400);
    const person = await (await request('/users/engagement?period=7&user=' + reporter, 'operator-fixture')).json() as { total: number };
    assert.equal(person.total, 25);
    const visitsPath = `/users/${reporter}/visits?period=7`;
    assert.equal((await request(visitsPath, 'client-fixture')).status, 403);
    assert.equal((await request('/events', 'client-fixture', { method: 'POST', body: JSON.stringify({ event: '/arbitrary/text' }) })).status, 400);
    const savedEvent = { method: 'POST', body: JSON.stringify({ event: 'schedule-saved' }) };
    assert.equal((await request('/events', 'client-fixture', savedEvent)).status, 204);
    assert.equal((await request('/events', 'client-fixture', savedEvent)).status, 204);
    const response = await request(visitsPath, 'operator-fixture');
    assert.equal(response.status, 200);
    const history = await response.json() as { visits: Array<{ seconds: number; sections: string[]; events: Array<{ kind: string }> }> };
    assert.equal(history.visits.length, 1);
    assert.equal(history.visits[0]?.seconds, 25);
    assert.deepEqual(history.visits[0]?.sections, ['campaigns', 'dashboard', 'finance', 'sales']);
    assert.deepEqual(history.visits[0]?.events.map(event => event.kind).sort(), ['first-report', 'schedule-saved']);
    const upload = (consent: boolean) => request('/screenshots', 'client-fixture', { method: 'POST', body: JSON.stringify({ section: 'Продажи', description: 'Ошибка в графике', screenshot: png, consent }) });
    assert.equal((await upload(false)).status, 400);
    const sent = await upload(true);
    assert.equal(sent.status, 201);
    const share = await sent.json() as { id: string };
    const viewPath = `/users/${reporter}/screenshots/${share.id}/views`;
    const diagnostics = { source: 'orders', problem: 'permission', observedAt: new Date().toISOString(),
      requestRef: 'support-error-fixture' };
    const publishDiagnostics = (consent: boolean) => request('/diagnostics', 'client-fixture', {
      method: 'POST', body: JSON.stringify({ ...diagnostics, consent }),
    });
    assert.equal((await publishDiagnostics(false)).status, 400);
    const report = await publishDiagnostics(true);
    assert.equal(report.status, 201);
    const receipt = await report.json() as { id: string };
    assert.deepEqual(await (await publishDiagnostics(true)).json(), receipt);
    assert.equal((await request(viewPath, 'outsider-fixture', { method: 'POST' })).status, 403);
    assert.equal((await request(viewPath, 'operator-fixture', { method: 'POST', headers: { Origin: 'https://foreign.invalid' } })).status, 403);
    const details = await (await request(`/users/${reporter}`, 'operator-fixture')).json() as {
      screenshots: Array<{ id: string }>; connections: Array<{ providerStatus: string }>; errors: Array<{ requestRef: string }>;
      diagnostics: Array<{ id: string; source: string; requestRef: string }>;
    };
    assert.equal(details.screenshots[0].id, share.id);
    assert.equal(details.connections[0].providerStatus, '429');
    assert.equal(details.errors[0].requestRef, 'support-error-fixture');
    assert.equal(details.diagnostics[0].id, receipt.id);
    assert.equal(details.diagnostics[0].source, 'orders');
    assert.equal(details.diagnostics[0].requestRef, 'support-error-fixture');
    const image = await request(viewPath, 'operator-fixture', { method: 'POST' });
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('cache-control'), 'private, no-store');
    assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), png);
    const customer = await (await request('', 'client-fixture')).json() as {
      views: Array<{ screenshotId: string; operatorRef: string; operatorEmail?: string }>;
    };
    assert.equal(customer.views[0].screenshotId, share.id);
    assert.equal(customer.views[0].operatorRef, operator.slice(-8));
    assert.equal(customer.views[0].operatorEmail, undefined);
    await request(`/screenshots/${share.id}`, 'outsider-fixture', { method: 'DELETE' });
    assert.equal((await request(viewPath, 'operator-fixture', { method: 'POST' })).status, 200);
    await request(`/screenshots/${share.id}`, 'client-fixture', { method: 'DELETE' });
    assert.equal((await request(viewPath, 'operator-fixture', { method: 'POST' })).status, 404);
    const renewed = await (await upload(true)).json() as { id: string };
    await pool.query("UPDATE support_screenshots SET expires_at=now()-interval '1 second' WHERE id=$1", [renewed.id]);
    assert.equal((await request(`/users/${reporter}/screenshots/${renewed.id}/views`, 'operator-fixture', { method: 'POST' })).status, 404);
    await purgeExpiredSupportScreenshots();
    assert.equal((await pool.query('SELECT image FROM support_screenshots WHERE id=$1', [renewed.id])).rows[0].image, null);
    assert.equal((await pool.query('SELECT count(*)::integer AS count FROM support_screenshot_views')).rows[0].count, 2);
    const invite = randomUUID();
    await pool.query(`
      INSERT INTO company_invitations(id,company_id,email,role,sections,store_access,token_hash,expires_at,created_by)
      VALUES($1,$2,'outsider-fixture@example.invalid','employee','["products"]',$5, $3,now()+interval '1 day',$4)
    `, [invite, company, hashToken('unused-email-link-fixture'), reporter, JSON.stringify([String(store.id)])]);
    const inboxPath = '/workspace/invitation-inbox';
    const inbox = async (token: string) => await (await request(inboxPath, token)).json() as {
      received: Array<{ id: string }>; notices: Array<{ id: string; memberId: string }>;
    };
    assert.deepEqual((await inbox('operator-fixture')).received, []);
    assert.equal((await inbox('outsider-fixture')).received[0]?.id, invite);
    const previewPath = inboxPath + '/' + invite + '/access';
    assert.equal((await request(previewPath, 'operator-fixture')).status, 404);
    const previewResponse = await request(previewPath, 'outsider-fixture');
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json() as { sections: string[]; stores: { id: number }[] };
    assert.deepEqual(preview.sections, ['products']);
    assert.deepEqual(preview.stores.map(shop => shop.id), [store.id]);
    assert.equal((await request(inboxPath + '/' + invite + '/accept', 'operator-fixture', { method: 'POST' })).status, 404);
    const attempts = await Promise.all([1, 2].map(() => request(inboxPath + '/' + invite + '/accept', 'outsider-fixture', { method: 'POST' })));
    assert.ok(attempts.every(result => result.status === 200));
    assert.deepEqual((await pool.query(
      'SELECT role,sections,store_access FROM company_memberships WHERE user_id=$1 AND company_id=$2',
      [outsider, company])).rows, [{ role: 'employee', sections: ['products'], store_access: [String(store.id)] }]);
    assert.deepEqual((await inbox('outsider-fixture')).received, []);
    assert.equal((await inbox('client-fixture')).notices[0]?.memberId, outsider);
    assert.equal((await request(inboxPath + '/' + invite + '/seen', 'outsider-fixture', { method: 'POST' })).status, 204);
    assert.equal((await inbox('client-fixture')).notices[0]?.id, invite);
    assert.equal((await request(inboxPath + '/' + invite + '/seen', 'client-fixture', { method: 'POST' })).status, 204);
    assert.deepEqual((await inbox('client-fixture')).notices, []);

    const queue = '/workspace/access-requests';
    const editor = `/workspace/members/${outsider}/access`;
    const ask = { method: 'POST', body: JSON.stringify({ companyId: company, reason: 'Нужен доступ к финансовому отчёту.' }) };
    const created = await request(queue, 'outsider-fixture', ask);
    assert.equal(created.status, 201);
    const { id: accessRequestId } = await created.json() as { id: string };
    assert.equal((await request(queue, 'outsider-fixture', ask)).status, 409);
    const requestsFor = async (token: string) => (await (await request(queue, token)).json() as {
      requests: Array<{ id: string; status: string }>;
    }).requests;
    assert.deepEqual(await requestsFor('operator-fixture'), []);
    assert.equal((await requestsFor('client-fixture'))[0]?.id, accessRequestId);

    const currentAccess = async () => {
      const response = await request('/workspace', 'client-fixture');
      assert.equal(response.status, 200);
      const workspace = await response.json() as { members: Array<{ userId: string; accessRevision?: string; canSeeFinance: boolean }> };
      return workspace.members.find(member => member.userId === outsider)!;
    };
    const permissions = { sections: ['products', 'finance'], storeAccess: [String(store.id)], canSeeFinance: true,
      canEditCogs: false, canApprovePrices: false, canIssueTasks: false };
    const grant = { companyId: company, revision: (await currentAccess()).accessRevision, requestId: accessRequestId, role: 'employee', permissions };
    const patch = (token: string, data: object) => request(editor, token, { method: 'PATCH', body: JSON.stringify(data) });
    assert.equal((await patch('outsider-fixture', grant)).status, 403);
    assert.equal((await patch('client-fixture', { ...grant, permissions: { ...permissions, storeAccess: ['2147483647'] } })).status, 400);
    assert.equal((await requestsFor('outsider-fixture'))[0]?.status, 'pending');
    const decisions = await Promise.all([patch('client-fixture', grant), patch('client-fixture', grant)]);
    assert.deepEqual(decisions.map(item => item.status).sort(), [204, 409]);
    assert.equal((await requestsFor('outsider-fixture'))[0]?.status, 'approved');
    assert.equal((await currentAccess()).canSeeFinance, true);
    const reduction = { companyId: company, revision: (await currentAccess()).accessRevision, role: 'employee',
      permissions: { ...permissions, sections: ['products'], canSeeFinance: false } };
    assert.equal((await patch('client-fixture', reduction)).status, 204);
    assert.equal((await currentAccess()).canSeeFinance, false);

    const newRequest = await request(queue, 'outsider-fixture', ask);
    assert.equal(newRequest.status, 201);
    const { id: declinedId } = await newRequest.json() as { id: string };
    assert.equal((await patch('client-fixture', { companyId: company, requestId: declinedId, decision: 'declined', resolution: 'Доступ пока не требуется.' })).status, 204);
    assert.equal((await requestsFor('outsider-fixture')).find(item => item.id === declinedId)?.status, 'declined');
    assert.equal((await currentAccess()).canSeeFinance, false);
    const historyPath = editor + '-history';
    const accessHistory = async (token: string) => {
      const response = await request(historyPath, token);
      assert.equal(response.status, 200);
      return (await response.json() as { changes: Array<{ before: { canSeeFinance: boolean }; after: { canSeeFinance: boolean } }> }).changes;
    };
    assert.deepEqual((await accessHistory('outsider-fixture')).map(change => [change.before.canSeeFinance, change.after.canSeeFinance]),
      [[true, false], [false, true]]);
    assert.deepEqual(await accessHistory('client-fixture'), await accessHistory('outsider-fixture'));
    assert.deepEqual(await accessHistory('operator-fixture'), []);

    await t.test('Ozon schedule persists the lead time and updates a saved plan', async () => {
      const read = async () => (await pool.query(`
        SELECT hours,enabled,early_start,early_start_minutes,detail,next_at<=now() AS due
        FROM ozon_campaign_schedules WHERE connection_id=$1 AND campaign_id='501'
      `, [store.id])).rows[0];

      for (const lead of [15, 30, 45, 0] as const) {
        const saved = await saveCampaignSchedule('ozon', store.id, '501', [8, 9, 10], true, lead);
        assert.deepEqual(saved.hours, [8, 9, 10]);
        assert.equal(saved.early_start_minutes, lead);
        assert.deepEqual(await read(), {
          hours: [8, 9, 10], enabled: true, early_start: lead > 0, early_start_minutes: lead, detail: null, due: true,
        });
      }
      await saveCampaignSchedule('ozon', store.id, '501', [8], false, 0);
      assert.deepEqual(await read(), { hours: [8], enabled: false, early_start: false, early_start_minutes: 0, detail: null, due: true });
    });

    await t.test('WB scheduler starts and pauses campaigns under shared request limits', async scheduleTest => {
      await pool.query('ALTER TABLE marketplace_sync_jobs ADD COLUMN revision text, ADD COLUMN generation timestamptz');
      const encryptedWb = encryptCredentials({ apiKey: 'schedule-test-fixture' });
      const { rows: [wbStore] } = await pool.query(`
        INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
        VALUES($1,'wildberries','Расписание ВБ',$2) RETURNING id
      `, [company, encryptedWb]);
      // Existing plans keep their hours and require an explicit opt-in.
      await pool.query("INSERT INTO wb_campaign_schedules(connection_id,campaign_id,hours) VALUES($1,'601',ARRAY[8]::smallint[])", [wbStore.id]);
      const readWbSchedule = async (id: string) => (await pool.query(
        'SELECT enabled,early_start_minutes,detail FROM wb_campaign_schedules WHERE connection_id=$1 AND campaign_id=$2', [wbStore.id, id])).rows[0];
      assert.deepEqual(await readWbSchedule('601'), { enabled: false, early_start_minutes: 0, detail: null });
      await pool.query("UPDATE wb_campaign_schedules SET enabled=true,hours=$2,early_start_minutes=45,next_at=now()-interval '2 seconds' WHERE connection_id=$1 AND campaign_id='601'",
        [wbStore.id, Array.from({ length: 168 }, (_, index) => index)]);
      await pool.query("INSERT INTO wb_campaign_schedules(connection_id,campaign_id,hours,enabled,next_at) SELECT $1,'602',hours,true,now()-interval '1 second' FROM wb_campaign_schedules WHERE connection_id=$1 AND campaign_id='601'", [wbStore.id]);
      const commands: string[] = [];
      let wbStatus = 11;
      const wbFetch = scheduleTest.mock.method(globalThis, 'fetch', async (request: string) => {
        const provider = new URL(request);
        assert.equal(provider.origin, 'https://advert-api.wildberries.ru');
        commands.push(provider.pathname + provider.search);
        if (provider.pathname === '/adv/v1/promotion/count') return Response.json({
          adverts: [{ status: wbStatus, advert_list: [{ advertId: 601 }] }, { status: 11, advert_list: [{ advertId: 602 }] }],
        });
        assert.equal(provider.searchParams.get('id'), '601');
        if (provider.pathname === '/adv/v0/start') wbStatus = 9;
        else if (provider.pathname === '/adv/v0/pause') wbStatus = 11;
        else throw new Error('Unexpected fixture command');
        return new Response(null, { status: 200 });
      });
      try {
        await runDueCampaignSchedules('wildberries');
        assert.deepEqual(commands, ['/adv/v1/promotion/count', '/adv/v0/start?id=601']);
        assert.match((await readWbSchedule('602')).detail, /Ждём доступ/);
        assert.ok((await campaignActivity(wbStore.id, '601')).some(row => row.kind === 'campaign-command' && row.value === 'start'));
        await pool.query("UPDATE wb_campaign_schedules SET next_at=now() WHERE connection_id=$1 AND campaign_id='601'", [wbStore.id]);
        await runDueCampaignSchedules('wildberries');
        assert.equal(commands.length, 2);
        await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=now()");
        // An accepted launch can be returned as paused until Wildberries confirms the change.
        wbStatus = 11;
        await pool.query("UPDATE wb_campaign_schedules SET next_at=now() WHERE connection_id=$1 AND campaign_id='601'", [wbStore.id]);
        await runDueCampaignSchedules('wildberries');
        assert.deepEqual(commands.slice(2), ['/adv/v1/promotion/count']);
        assert.match((await readWbSchedule('601')).detail, /принял команду для текущего интервала/);
        wbStatus = 9;
        await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=now()");
        await pool.query("UPDATE marketplace_campaign_activity_state SET seen_at=now()-interval '16 minutes' WHERE connection_id=$1 AND campaign_id='601'", [wbStore.id]);
        const outsideHours = (moscowHourSlot(new Date()) + 12) % 168;
        await pool.query("UPDATE wb_campaign_schedules SET hours=ARRAY[$2::smallint],next_at=now() WHERE connection_id=$1 AND campaign_id='601'", [wbStore.id, outsideHours]);
        await runDueCampaignSchedules('wildberries');
        assert.deepEqual(commands.slice(3), ['/adv/v1/promotion/count', '/adv/v0/pause?id=601']);
        const wbEvents = await campaignActivity(wbStore.id, '601');
        assert.ok(wbEvents.some(row => row.kind === 'campaign-state' && row.value === 'running'));
        assert.ok(wbEvents.some(row => row.kind === 'campaign-command' && row.value === 'pause'));
      } finally { wbFetch.mock.restore(); }
    });
    await t.test('task attachments are withheld after revocation while the task remains usable', async () => {
      const taskId = randomUUID();
      const context = { section: 'Отчёт', stores: 'Магазин', period: 'Период', storeIds: ['11'],
        reference: '/?store=11', image: { dataUrl: 'data:image/png;base64,' + png, width: 120, height: 80, at: new Date().toISOString() } };
      await pool.query(`INSERT INTO company_tasks(id,company_id,title,assignee_user_id,created_by,context)
        VALUES($1,$2,'Проверить отчёт',$3,$4,$5)`, [taskId, company, reporter, operator, context]);
      await pool.query(`UPDATE company_memberships SET role='employee',sections='["tasks","dashboard"]',
        store_access='["11"]',can_see_finance=true WHERE user_id=$1 AND company_id=$2`, [reporter, company]);
      const reportResponse = await request('/tasks', 'client-fixture');
      assert.equal(reportResponse.headers.get('cache-control'), 'private, no-store');
      const reportTasks = await reportResponse.json() as { tasks: Array<{ context: typeof context | null }> };
      assert.deepEqual(reportTasks.tasks[0]?.context, context);
      await pool.query(`UPDATE company_memberships SET can_see_finance=false WHERE user_id=$1 AND company_id=$2`, [reporter, company]);
      const limited = await (await request('/tasks', 'client-fixture')).json() as {
        tasks: Array<{ title: string; context: typeof context | null; contextUnavailable: boolean }>
      };
      assert.equal(limited.tasks[0]?.title, 'Проверить отчёт');
      assert.equal(limited.tasks[0]?.context, null);
      assert.equal(limited.tasks[0]?.contextUnavailable, true);
      const update = await request('/tasks/' + taskId, 'client-fixture', { method: 'PATCH', body: JSON.stringify({ action: 'start' }) });
      assert.equal(update.status, 200);
      const body = await update.json() as { status: string; context: typeof context | null; contextUnavailable: boolean };
      assert.deepEqual([body.status, body.context, body.contextUnavailable], ['in_progress', null, true]);
    });
    await t.test('AI history retains store and finance permissions after the attachment is removed', async () => {
      await pool.query(`INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
        VALUES($1,$2,'Тестовый ИИ',$3)`, [company, AI_CONNECTION_ID,
        encryptCredentials({ baseUrl: 'https://model.example.invalid/v1', apiKey: 'fixture', model: 'test-model' })]);
      const id = String(store.id);
      const other = (await pool.query(`INSERT INTO marketplace_connections(company_id,marketplace,store_name)
        VALUES($1,'wildberries','Второй магазин') RETURNING id`, [company])).rows[0];
      const secondId = String(other.id);
      const context = JSON.stringify({ section: 'Отчёт магазина', storeIds: [id], data: { orderAmount: 100 } });
      const secondContext = JSON.stringify({ section: 'Заказы', storeIds: [secondId], data: { orders: 2 } });
      const post = (path: string, body: object) => request('/marketplace/ai-chat' + path, 'client-fixture',
        { method: 'POST', body: JSON.stringify(body) });
      const get = (path = '', token = 'client-fixture') => request('/marketplace/ai-chat' + path, token);
      const grant = (storeIds: string[], finance: boolean) => pool.query(`
        UPDATE company_memberships SET role='employee',sections='["dashboard"]',
        store_access=$3::jsonb,can_see_finance=$4 WHERE user_id=$1 AND company_id=$2
      `, [reporter, company, JSON.stringify(storeIds), finance]);
      const question = { role: 'user', content: 'Сколько заказано?' };
      await grant([id], true);
      const created = await post('/new', { title: 'Контрольный остаток', context });
      assert.equal(created.status, 201);
      const { conversationId } = await created.json() as { conversationId: string };
      assert.equal((await post('', { conversationId, messages: [question], context })).status, 200);
      assert.equal((await post('', { conversationId, messages: [question], context: secondContext })).status, 403);
      await grant([id, secondId], true);
      assert.equal((await post('', { conversationId, messages: [question], context: secondContext })).status, 200);
      assert.equal((await post('', { conversationId, messages: [question], context: '{}' })).status, 200);
      assert.deepEqual(completions, [context, secondContext, '{}']);
      const detached = await (await get('?id=' + conversationId)).json() as { context: string; messages: unknown[] };
      assert.equal(detached.context, '{}');
      assert.equal(detached.messages.length, 6);
      await grant([id], true);
      assert.equal((await get('?id=' + conversationId)).status, 403);

      const legacy = await pool.query(`INSERT INTO ai_conversations(company_id,created_by,title,context)
        VALUES($1,$2,'Старый снимок',$3) RETURNING id`, [company, reporter,
        JSON.stringify({ section: 'Заказы', data: [{ id, orders: 1 }] })]);
      const legacyId = legacy.rows[0].id;
      await grant([], true);
      const list = (await (await get('/list')).json() as { chats: { id: string; title: string; context: string; contextUnavailable: boolean }[] }).chats;
      for (const hiddenId of [conversationId, legacyId]) {
        const outline = list.find(chat => chat.id === hiddenId);
        assert.equal(outline?.contextUnavailable, true);
        assert.equal(outline?.title, 'Чат с ограниченным доступом');
        assert.equal(outline?.context, '{}');
        const denied = await get('?id=' + hiddenId);
        assert.equal(denied.status, 403);
        assert.doesNotMatch(await denied.text(), /Контрольный остаток|Старый снимок|контрольной цифрой/);
      }
      assert.equal((await post('', { conversationId, messages: [question], context: '{}' })).status, 403);
      assert.equal((await post('/new', { context })).status, 403);
      assert.equal(completions.length, 3);
      assert.equal((await post('/new', { context: '{}' })).status, 201);
      await grant([id, secondId], false);
      assert.equal((await get('?id=' + conversationId)).status, 403);
      assert.equal((await get('?id=' + legacyId)).status, 200);
      await grant([id, secondId], true);
      assert.equal((await get('?id=' + conversationId)).status, 200);
      assert.equal((await get('?id=' + conversationId, 'outsider-fixture')).status, 403);
      await pool.query(`UPDATE company_memberships SET sections='["dashboard"]',can_see_finance=true
        WHERE user_id=$1 AND company_id=$2`, [outsider, company]);
      const colleague = await get('?id=' + conversationId, 'outsider-fixture');
      assert.equal(colleague.status, 200);
      assert.deepEqual(await colleague.json(), { conversationId: null, messages: [] });
    });
    await t.test('an expired verification letter can be renewed once and used to sign in', async auth => {
      process.env.BREVO_API_KEY = 'isolated-mail-fixture';
      process.env.BREVO_SENDER_EMAIL = 'sender@example.invalid';
      const account = { email: 'unverified@example.invalid', password: 'example-password-for-isolated-test' };
      const letters: string[] = [];
      const localFetch = fetch;
      auth.mock.method(globalThis, 'fetch', async (target: string, init?: RequestInit) => {
        assert.equal(target, 'https://api.brevo.com/v3/smtp/email');
        const message = JSON.parse(String(init?.body));
        assert.equal(message.to[0].email, account.email);
        letters.push(message.textContent);
        return new Response(null, { status: 201 });
      });
      const submit = (path: string, body: object) => localFetch(origin + '/api/auth/' + path, {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      try {
        assert.equal((await submit('register', account)).status, 202);
        assert.equal(letters.length, 1);
        const readToken = (index: number) => /verify-email\?token=([^\s]+)/.exec(letters[index])![1];
        await pool.query("UPDATE email_verification_tokens SET created_at=now()-interval '45 minutes',expires_at=now()-interval '15 minutes'");
        assert.equal((await submit('verify-email', { token: readToken(0) })).status, 400);
        const rejected = await submit('resend-verification', { ...account, password: 'different-test-password' });
        assert.equal(rejected.status, 202);
        assert.equal(letters.length, 1);
        const [first, second] = await Promise.all([submit('resend-verification', account), submit('resend-verification', account)]);
        assert.equal(first.status, 202);
        assert.deepEqual(await first.json(), await rejected.json());
        assert.equal(second.status, 202);
        assert.equal(letters.length, 2);
        assert.equal((await submit('verify-email', { token: readToken(1) })).status, 200);
        assert.equal((await submit('login', account)).status, 200);
        assert.equal((await submit('resend-verification', account)).status, 202);
        assert.equal(letters.length, 2);
      } finally {
        delete process.env.BREVO_API_KEY;
        delete process.env.BREVO_SENDER_EMAIL;
      }
    });

    await t.test('photo tests belong to a store and editors preserve an active test cadence', async () => {
      const photoCompany=randomUUID(), photographer=randomUUID(), owner=randomUUID(), viewer=randomUUID();
      await pool.query("INSERT INTO companies(id,name) VALUES($1,'Компания A/B-тестов')",[photoCompany]);
      const [wb,ozon]=(await pool.query<{id:number}>(`
        INSERT INTO marketplace_connections(company_id,marketplace,store_name)
        VALUES($1,'wildberries','ВБ'),($1,'ozon','Ozon') RETURNING id
      `,[photoCompany])).rows;
      for (const [id,token,role,scope] of [
        [photographer,'photo-editor','admin','"all"'],[owner,'photo-owner','owner','"all"'],
        [viewer,'photo-viewer','employee',JSON.stringify([String(wb.id)])],
      ]) {
        await pool.query("INSERT INTO users(id,email,status,email_verified_at) VALUES($1,$2,'active',now())",[id,token+'@example.invalid']);
        await pool.query("INSERT INTO company_memberships(user_id,company_id,role,sections,store_access) VALUES($1,$2,$3,'[\"products\"]',$4::jsonb)",
          [id,photoCompany,role,scope]);
        await pool.query("INSERT INTO sessions(user_id,active_company_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
          [id,photoCompany,hashToken(token as string)]);
      }
      const id=randomUUID();
      await pool.query(`INSERT INTO wb_photo_tests(id,connection_id,nm_id,sku,title,campaign_name,start_day,state,interval_minutes,duration_days)
        VALUES($1,$2,'1001','WB-1','Товар','ВБ','2026-12-09','running',60,28)`,[id,wb.id]);
      const reports='/marketplace/wb-photo-tests';
      const list=(token:string,storeId?:number)=>responseJson<{
        editable:boolean; stores:{id:number}[]; tests:{id:string;connection_id:number;duration_days:number;interval_minutes:number}[];
      }>(request(reports+(storeId?'?storeId='+storeId:''),token));
      assert.deepEqual((await list('photo-editor',wb.id)).tests.map(test=>test.id),[id]);
      const all=await list('photo-owner');
      assert.equal(all.editable,true);
      assert.ok(all.tests.some(test=>test.connection_id===wb.id));
      assert.equal((await list('photo-owner',ozon.id)).tests.length,0);
      const visible=await list('photo-viewer');
      assert.deepEqual(visible.stores.map(store=>store.id),[wb.id]);
      assert.equal(visible.editable,false);
      assert.equal((await request(reports+'?storeId='+ozon.id,'photo-viewer')).status,403);
      const settings=(token:string,intervalMinutes:number,durationDays:number)=>request(reports+'/'+id,token,
        {method:'PATCH',body:JSON.stringify({action:'settings',intervalMinutes,durationDays})});
      assert.equal((await settings('photo-viewer',60,10)).status,403);
      assert.equal((await settings('photo-owner',30,10)).status,409);
      assert.equal((await settings('photo-owner',60,0)).status,400);
      assert.equal((await settings('photo-owner',60,10)).status,200);
      assert.equal((await list('photo-editor',wb.id)).tests[0].duration_days,10);
      await pool.query("UPDATE wb_photo_tests SET state='queued' WHERE id=$1",[id]);
      assert.equal((await settings('photo-editor',30,10)).status,200);
      assert.equal((await list('photo-owner',wb.id)).tests[0].interval_minutes,30);
      const finish = (token: string, testId: string, variant: string) => request(reports + '/' + testId, token,
        { method: 'PATCH', body: JSON.stringify({ action: 'finish', variant }) });
      const testState = async (testId: string) => (await pool.query(`
        SELECT state,variant,target,requested_photo,(finished_at IS NOT NULL) AS finished,
          (rotation_at IS NOT NULL) AS rotating,(attempt_at IS NOT NULL) AS sent
        FROM wb_photo_tests WHERE id=$1
      `, [testId])).rows[0];
      await pool.query(`
        UPDATE wb_photo_tests SET state='running',variant='a',original=decode('01','hex'),
          verified_at=now(),rotation_at=now()+interval '30 minutes'
        WHERE id=$1
      `, [id]);
      assert.equal((await finish('photo-viewer', id, 'a')).status, 403);
      assert.equal((await finish('photo-editor', id, 'original')).status, 400);
      assert.equal((await responseJson<{state:string}>(finish('photo-editor', id, 'a'))).state, 'done');
      assert.deepEqual(await testState(id), {
        state:'done', variant:'a', target:null, requested_photo:'a', finished:true, rotating:false, sent:false,
      });
      assert.equal((await responseJson<{state:string}>(finish('photo-owner', id, 'a'))).state, 'done');
      assert.equal((await finish('photo-owner', id, 'b')).status, 409);

      const ozonId = randomUUID();
      await pool.query(`
        INSERT INTO wb_photo_tests(id,connection_id,nm_id,sku,ozon_sku,title,campaign_name,start_day,
          state,interval_minutes,variant,original,verified_at,rotation_at)
        VALUES($1,$2,'1002','OZ-2','2002','Товар','Ozon','2026-12-09','running',60,'b',
          decode('01','hex'),now(),now()+interval '1 hour')
      `, [ozonId, ozon.id]);
      assert.equal((await responseJson<{state:string}>(finish('photo-owner', ozonId, 'a'))).state, 'applying');
      assert.deepEqual(await testState(ozonId), {
        state:'applying', variant:'b', target:null, requested_photo:'a', finished:false, rotating:false, sent:false,
      });
      await pool.query(`
        UPDATE wb_photo_tests SET state='running',target='a',requested_photo=NULL,attempt_at=now(),attempt_confirmed=true
        WHERE id=$1
      `, [ozonId]);
      assert.equal((await responseJson<{state:string}>(finish('photo-owner', ozonId, 'b'))).state, 'applying');
      assert.deepEqual(await testState(ozonId), {
        state:'applying', variant:'b', target:'a', requested_photo:'b', finished:false, rotating:false, sent:true,
      });
    });

    await t.test('manager requests use access history and the existing task lifecycle', async () => {
      const requestCompany=randomUUID();
      const employee=randomUUID(), inviter=randomUUID(), grantor=randomUUID(), colleague=randomUUID();
      await pool.query("INSERT INTO companies(id,name) VALUES($1,'Запросы учебной компании')",[requestCompany]);
      for(const [token,id,role] of [
        ['requester',employee,'employee'],['inviter',inviter,'owner'],['grantor',grantor,'admin'],['other-manager',colleague,'admin'],
      ]) {
        await pool.query("INSERT INTO users(id,email,status,email_verified_at) VALUES($1,$2,'active',now())",[id,token+'@example.invalid']);
        await pool.query(`INSERT INTO company_memberships(user_id,company_id,role,sections,can_issue_tasks)
          VALUES($1,$2,$3,'["tasks"]',false)`,[id,requestCompany,role]);
        await pool.query("INSERT INTO sessions(user_id,active_company_id,token_hash,expires_at) VALUES($1,$2,$3,now()+interval '1 hour')",
          [id,requestCompany,hashToken(token)]);
      }
      await pool.query(`INSERT INTO company_invitations(company_id,email,role,token_hash,expires_at,accepted_at,created_by)
        VALUES($1,'requester@example.invalid','employee','request-test',now()+interval '1 hour',now(),$2),
          ($1,'requester@example.invalid','employee','pending-test',now()+interval '1 hour',NULL,$3)`,
        [requestCompany,inviter,colleague]);
      const prior={role:'employee',sections:['dashboard'],storeAccess:['1'],canSeeFinance:false};
      await pool.query(`INSERT INTO company_access_changes(membership_id,actor_user_id,actor_role,previous_access,applied_access)
        SELECT id,$2::uuid,'admin',$4::jsonb,$5::jsonb FROM company_memberships WHERE user_id=$1 AND company_id=$6
        UNION ALL SELECT id,$3::uuid,'admin',$5::jsonb,$4::jsonb FROM company_memberships WHERE user_id=$1 AND company_id=$6`,
        [employee,grantor,colleague,JSON.stringify(prior),JSON.stringify({...prior,sections:['dashboard','tasks']}),requestCompany]);
      const recipients=await responseJson<{recipients:{userId:string}[]}>(request('/tasks/request-recipients','requester'));
      assert.deepEqual(recipients.recipients.map(person=>person.userId),[grantor,inviter]);
      const payload={kind:'request',companyId:requestCompany,title:'Проверить отчёт',dueDate:'2099-12-30',dueTime:'09:30'};
      const post=(data:object, token='requester')=>request('/tasks',token,{method:'POST',body:JSON.stringify(data)});
      for(const target of [colleague,employee,outsider]){
        assert.equal((await post({...payload,assigneeUserId:target})).status,403);
      }
      assert.equal((await post({...payload,companyId:otherCompany,assigneeUserId:inviter})).status,409);
      assert.equal((await post({...payload,kind:'task',assigneeUserId:inviter})).status,403);
      assert.equal((await post({...payload,dueDate:'',assigneeUserId:inviter})).status,400);
      const created=await post({...payload,assigneeUserId:inviter,reminderDate:'2099-12-28',reminderTime:'08:15'});
      assert.equal(created.status,201);
      const {id}=await created.json() as {id:string};
      const activity=(token:string)=>responseJson<{events:{key:string;kind:string;target:string;readAt:string|null}[];unread:number}>(
        request('/workspace/activity',token));
      const mark=(token:string,operation:string,key?:string)=>request('/workspace/activity',token,
        {method:'POST',body:JSON.stringify({operation,key})});
      const initialActivity=await activity('inviter');
      assert.ok(initialActivity.events.some(event=>event.kind==='request'&&event.target===id&&!event.readAt));
      assert.ok(initialActivity.events.some(event=>event.kind==='invitation'&&!event.readAt));
      assert.equal((await activity('other-manager')).events.length,0);
      assert.equal((await mark('inviter','clear-read')).status,204);
      assert.equal((await activity('inviter')).events.length,initialActivity.events.length);
      assert.equal((await mark('inviter','read','task:'+id)).status,204);
      assert.ok((await activity('inviter')).events.find(event=>event.target===id)?.readAt);
      const inbox=(token:string)=>responseJson<{
        tasks:{id:string;kind:string;requestUnread:boolean;status:string;assigneeUserId:string;dueTime:string;messages:{body:string}[]}[];
        reminders:{taskId:string}[];
      }>(request('/tasks',token));
      const requesterTasks=await inbox('requester');
      assert.equal(requesterTasks.tasks.find(task=>task.id===id)?.kind,'request');
      const incoming=await inbox('inviter');
      const entry=incoming.tasks.find(task=>task.id===id);
      assert.equal(entry?.requestUnread,true);
      assert.equal(entry?.dueTime,'09:30');
      assert.deepEqual(entry?.messages.map(message=>message.body),['Отправлен запрос']);
      assert.ok(incoming.reminders.some(reminder=>reminder.taskId===id));
      assert.equal((await inbox('other-manager')).tasks.length,0);
      const seen=(token:string)=>request(`/tasks/${id}/request-seen`,token,{method:'POST'});
      assert.equal((await seen('requester')).status,404);
      assert.equal((await seen('inviter')).status,204);
      assert.equal((await inbox('inviter')).tasks.find(task=>task.id===id)?.requestUnread,false);
      assert.ok((await inbox('inviter')).reminders.some(reminder=>reminder.taskId===id));
      const patch=(token:string,action:string,body='',assigneeUserId?:string)=>request(`/tasks/${id}`,token,
        {method:'PATCH',body:JSON.stringify({action,body,assigneeUserId})});
      assert.equal((await patch('inviter','start')).status,200);
      assert.equal((await request(`/tasks/${id}/messages`,'inviter',{method:'POST',body:JSON.stringify({body:'Начал проверку'})})).status,201);
      assert.ok((await activity('requester')).events.some(event=>event.kind==='request-comment'&&event.target===id));
      assert.equal((await patch('inviter','delegate','',grantor)).status,200);
      assert.equal((await inbox('grantor')).tasks.find(task=>task.id===id)?.requestUnread,true);
      assert.equal((await patch('grantor','submit','Результат проверки')).status,200);
      assert.equal((await patch('requester','revise','Уточните период')).status,200);
      assert.equal((await patch('grantor','submit','Период уточнён')).status,200);
      assert.equal((await patch('requester','accept')).status,200);
      assert.equal((await inbox('requester')).tasks.find(task=>task.id===id)?.status,'completed');
      const ordinary=await post({title:'Обычное поручение',assigneeUserId:employee,dueDate:'2099-12-30'},'inviter');
      assert.equal(ordinary.status,201);
      assert.equal((await ordinary.json() as {kind:string}).kind,'task');
      assert.ok((await activity('requester')).events.some(event=>event.kind==='task'));
      assert.equal((await mark('requester','read-all')).status,204);
      assert.equal((await activity('requester')).unread,0);
      assert.equal((await mark('requester','clear-read')).status,204);
      assert.equal((await activity('requester')).events.length,0);
      assert.equal((await inbox('requester')).tasks.find(task=>task.id===id)?.status,'completed');
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});
