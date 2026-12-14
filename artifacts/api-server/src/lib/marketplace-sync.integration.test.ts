import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';

test('WB order feed separates refusals from cancellations and keeps the original order on return', async t => {
  const { applyWbOrderFeed, loadWbOrderFeed, safeOrderPage, wbOrderFeedWindow } = await import('./marketplace-orders.ts');
  const { syncPolicy, assertReplaySafe } = await import('./sync-context.ts');
  const url = 'https://seller-analytics-api.wildberries.ru/api/analytics/v1/order-feed';
  const { from, to } = wbOrderFeedWindow();
  const page = { data: { orders: [
    { srid: 'refusal', nmId: 1, status: 'cancel', cancelType: 'receipt', createdAt: from, updatedAt: to, clientName: 'private' },
    { srid: 'cancel', nmId: 1, status: 'cancel', cancelType: 'app', createdAt: from, updatedAt: to },
    { srid: 'returned', nmId: 1, status: 'returnDefective', createdAt: from, updatedAt: to },
    { srid: 'bought', nmId: 1, status: 'buyout', createdAt: from, updatedAt: to },
  ] } };
  const safe = safeOrderPage(new URL(url).pathname, page);
  assert.doesNotMatch(JSON.stringify(safe), /clientName|private/);
  assertReplaySafe(url, 'POST');
  assert.equal(syncPolicy(url).interval, 3 * 3600_000);
  t.mock.method(globalThis, 'fetch', async (request: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(request, url);
    assert.equal(init?.method, 'POST');
    assert.equal(new Headers(init?.headers).get('Content-Type'), 'application/json');
    assert.deepEqual(JSON.parse(String(init?.body)).pagination, { offset: 0, limit: 5000 });
    return new Response(JSON.stringify(safe));
  });
  const feed = await loadWbOrderFeed({ apiKey: 'fixture' }, from, to);
  const sources = applyWbOrderFeed([{ source: 'ВБ', lines: page.data.orders.map(({ srid }) => ({
    id: srid, orderNumber: srid, date: from, source: 'ВБ', sku: 'test-item', name: 'Товар', location: '',
    units: 1, amount: 125, status: '', category: 'order', reason: '',
  })) }], feed.statuses, new Map(), from, to);
  assert.deepEqual(sources.flatMap(source => source.lines.map(row => [row.category, row.reason])), [
    ['refusal', 'Отказ при получении'], ['cancelled', 'Отказ до получения'],
    ['order', ''], ['order', ''], ['return', 'Возврат по браку'],
  ]);
  assert.equal(sources[0].lines[3].status, 'wb_buyout');
  assert.equal(sources[1].lines[0].date, to);
});

test('PostgreSQL queue survives restart, shares pages, honours 429 and credential rotation', { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname === '/marketplace_sync_test', 'Use only the dedicated ephemeral CI database');
  process.env.DATABASE_URL = url.toString();
  process.env.SESSION_SECRET = 'isolated-sync-test-fixture';
  const { pool } = await import('@workspace/db');
  const { encryptCredentials } = await import('./marketplace-credentials.ts');
  const { datasetStatuses, ensureMarketplaceSyncSchema, queueCampaignRefresh, sellerDatasetRevision, sharedDataset, sharedPromotion, sharedSnapshot, sharedSalesOrders, sharedWbCampaignOrders, startMarketplaceSync, workOne } = await import('./marketplace-sync.ts');
  const { packSyncResult, providerFetch, SyncDeferred } = await import('./sync-context.ts');
  const { ensureGeneratedReportsSchema, isOzonReportFile, ozonPlacementReportParams } = await import('./ozon-generated-reports.ts');
  assert.ok(isOzonReportFile('https://ir.ozone.ru/s3/item-picture-6/example.csv'));
  assert.ok(!isOzonReportFile('https://ir.ozone.ru.example.invalid/example.csv'));
  assert.ok(!isOzonReportFile('https://user@ir.ozone.ru/example.csv'));
  await pool.query(`CREATE TABLE marketplace_connections(id serial PRIMARY KEY,company_id uuid NOT NULL,marketplace text NOT NULL,store_name text NOT NULL,credentials_ciphertext text NOT NULL,last_sync_at timestamptz)`);
  await ensureMarketplaceSyncSchema();
  await ensureGeneratedReportsSchema();
  const companyId = '00000000-0000-0000-0000-000000000001';
  const ciphertext = encryptCredentials({ apiKey: 'fixture-basic-opaque' });
  const inserted = await pool.query(`INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext) VALUES($1,'wildberries','fixture',$2) RETURNING id`, [companyId,ciphertext]);
  const connection = { id: inserted.rows[0].id, companyId, marketplace: 'wildberries', storeName: 'fixture', credentialsCiphertext: ciphertext } as Parameters<typeof sharedDataset>[0];
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response(JSON.stringify({ value: 7 })); });
  const handlers = {
    snapshot: async () => ({ daily: new Map([['day', await (await providerFetch('https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=fixture', {})).json()]]) }),
    finance: async () => ({ value: 1 }), catalog: async () => [], buyouts:async()=>({daily:new Map()}),subscription:async()=>({type:"UNKNOWN",isPremium:null,advancedAnalytics:null,label:"Unknown",checkedAt:null}),
  };
  try {
    await t.test('Ozon reviews can recover access after activation and persist a single submitted reply', async scenario => {
      const { canSendOzonReviewReplies, ensureOzonReviewReplySchema, ozonReviewAccess, pendingOzonReviewReplies, readOzonReviewComments,
        readOzonReviewReplySettings, writeOzonReviewReplySettings, sendOzonReviewReply } = await import('./ozon-review-replies.ts');
      const { loadOzonInboxCounter } = await import('./ozon-subscription.ts');
      const credentials = { clientId: 'review-fixture', apiKey: 'fixture-key' };
      const encrypted = encryptCredentials(credentials);
      const record = await pool.query(`INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
        VALUES($1,'ozon','review-fixture',$2) RETURNING id`, [companyId, encrypted]);
      const ozon = { ...connection, id: record.rows[0].id, marketplace: 'ozon', credentialsCiphertext: encrypted };
      let entitled = false;
      let sent = 0;
      let published = false;
      const provider = scenario.mock.method(globalThis, 'fetch', async (url: Parameters<typeof fetch>[0]) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v2/review/count') return entitled ? Response.json({ total: 7, new: 2, viewed: 1 })
          : Response.json({ message: 'Permission denied' }, { status: 403 });
        if (path === '/v1/review/comment/create') { sent++; return Response.json({ comment_id: 'confirmed-reply' }); }
        assert.equal(path, '/v1/review/comment/list');
        return Response.json({ comments: [{ id: 'confirmed-reply', is_owner: true, is_published: published }] });
      });
      try {
        await pool.query('CREATE TABLE IF NOT EXISTS companies(id uuid PRIMARY KEY)');
        await pool.query('INSERT INTO companies(id) VALUES($1) ON CONFLICT DO NOTHING', [companyId]);
        await ensureOzonReviewReplySchema();
        const reviewHandlers = { ...handlers, 'ozon-inbox-access': async () => loadOzonInboxCounter(credentials, 'reviews') };
        await assert.rejects(ozonReviewAccess(ozon), SyncDeferred);
        await workOne(reviewHandlers);
        await assert.rejects(ozonReviewAccess(ozon), { status: 403 });
        entitled = true;
        await pool.query(`UPDATE marketplace_sync_pages SET expires_at=now()-interval '1 second',fetched_at=now()-interval '21 minutes'
          WHERE connection_id=$1`, [ozon.id]);
        await pool.query("UPDATE marketplace_sync_jobs SET next_attempt_at=now() WHERE connection_id=$1", [ozon.id]);
        await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=now()-interval '1 second'");
        await workOne(reviewHandlers);
        const access = await ozonReviewAccess(ozon);
        assert.equal(access.sync.stale, false);
        assert.equal(access.unprocessedCount, 3);
        const settings = await writeOzonReviewReplySettings(companyId, [ozon.id],
          { enabled: true, rules: [{ storeId: ozon.id, article: '', text: 'Спасибо за отзыв' }] });
        assert.deepEqual(await readOzonReviewReplySettings(companyId), settings);
        const item = { id: 'review', sku: '123', text: '', date: '', rating: 5 };
        await assert.rejects(canSendOzonReviewReplies(ozon), SyncDeferred);
        await pool.query(`UPDATE marketplace_sync_jobs SET updated_at=now()-interval '3 hours',state='waiting',
          next_attempt_at=now()+interval '1 hour' WHERE connection_id=$1 AND kind='ozon-inbox-access'`, [ozon.id]);
        await workOne({ ...reviewHandlers, 'ozon-inbox-entries': async () =>
          ({ items: [item], canReply: true, next: null, incomplete: false }) });
        assert.equal((await ozonReviewAccess(ozon)).sync.stale, true);
        assert.equal(await canSendOzonReviewReplies(ozon), true);
        await sendOzonReviewReply(ozon, item, 'Спасибо за отзыв', settings);
        // Set only a fixture's budget clock back before exercising another process's durable claim.
        await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=now()-interval '1 second'");
        await assert.rejects(sendOzonReviewReply(ozon, item, 'Спасибо за отзыв'), { status: 409 });
        assert.equal(sent, 1);
        assert.deepEqual([...await pendingOzonReviewReplies(ozon, ['review'])], ['review']);
        published = true;
        assert.equal((await readOzonReviewComments(ozon, credentials, 'review'))[0].published, true);
        assert.equal((await pendingOzonReviewReplies(ozon, ['review'])).size, 0);
      } finally {
        provider.mock.restore();
        await pool.query('DELETE FROM ozon_review_reply_settings WHERE company_id=$1', [companyId]);
        await pool.query('DELETE FROM marketplace_connections WHERE id=$1', [ozon.id]);
      }
    });
    await t.test('Ozon status updates preserve composition and interrupted campaign reads recover through the queue', async (scenario) => {
      const { loadCampaignDetails } = await import('./marketplace-promotion.ts');
      const credentials = { clientId: 'fixture-campaign-ozon', apiKey: 'fixture-key',
        performance: { clientId: 'fixture-campaign-performance', clientSecret: 'fixture-secret' } };
      const encrypted = encryptCredentials(credentials);
      const record = await pool.query(`INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
        VALUES($1,'ozon','campaign-fixture',$2) RETURNING id`, [companyId, encrypted]);
      const ozon = { ...connection, id: record.rows[0].id, marketplace: 'ozon', credentialsCiphertext: encrypted } as typeof connection;
      const params = { campaignId: '4321', campaignMode: 'products' };
      const reason = 'Не удалось обработать ответ площадки.';
      const composition = { items: [{ id: '89', settings: [] }] };
      const jobs = async () => (await pool.query(`SELECT kind,state,params->>'sourceVersion' AS version
        FROM marketplace_sync_jobs WHERE connection_id=$1 ORDER BY kind`, [ozon.id])).rows;
      const block = () => pool.query(`UPDATE marketplace_sync_jobs SET state='blocked',last_error=$2
        WHERE connection_id=$1 AND kind='campaign-details'`, [ozon.id, reason]);
      try {
        await assert.rejects(sharedDataset(ozon, 'campaign-details', params), SyncDeferred);
        await assert.rejects(sharedDataset(ozon, 'promotion', {}), SyncDeferred);
        await pool.query(`UPDATE marketplace_sync_jobs SET state='ready',updated_at=now(),next_attempt_at=now()+interval '6 hours',result=$2
          WHERE connection_id=$1`, [ozon.id, packSyncResult(composition)]);
        await queueCampaignRefresh(ozon, 'status');
        assert.deepEqual(await jobs(), [
          { kind: 'campaign-details', state: 'ready', version: null },
          { kind: 'promotion', state: 'queued', version: null },
        ]);
        await queueCampaignRefresh(ozon);
        assert.equal((await jobs())[0].state, 'queued');
        await block();
        const fallback = await sharedDataset<typeof composition>(ozon, 'campaign-details', params);
        assert.equal(fallback.sync.stale, true);
        assert.deepEqual(fallback.items, composition.items);
        assert.deepEqual((await jobs())[0], { kind: 'campaign-details', state: 'queued', version: '3' });
        await block();
        await sharedDataset(ozon, 'campaign-details', params);
        assert.equal((await jobs())[0].state, 'blocked');

        let productReads = 0;
        scenario.mock.method(globalThis, 'fetch', async (request: Parameters<typeof fetch>[0]) => {
          const url = new URL(String(request));
          if (url.pathname === '/api/client/token') {
            return Response.json({ access_token: 'fixture-bearer', expires_in: 60 });
          }
          assert.equal(url.pathname, '/api/client/campaign/4321/v2/products');
          return ++productReads === 1 ? new Response('interrupted JSON') : Response.json({ products: [{ sku: '93' }] });
        });
        const run = () => workOne({ ...handlers, 'campaign-details': (store, job) =>
          loadCampaignDetails('ozon', credentials, job.campaignId!, job.campaignMode) });
        await pool.query(`UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now()
          WHERE connection_id=$1 AND kind='campaign-details'`, [ozon.id]);
        assert.equal(await run(), true);
        const interrupted = await sharedDataset<typeof composition>(ozon, 'campaign-details', params);
        assert.equal(interrupted.sync.state, 'waiting');
        assert.match(interrupted.sync.issue ?? '', /неожиданный формат ответа со списком товаров кампании/);
        assert.deepEqual(interrupted.items, composition.items);
        await delay(1100);
        await pool.query(`UPDATE marketplace_sync_jobs SET next_attempt_at=now()
          WHERE connection_id=$1 AND kind='campaign-details'`, [ozon.id]);
        assert.equal(await run(), true);
        const recovered = await sharedDataset<typeof composition>(ozon, 'campaign-details', params);
        assert.equal(recovered.sync.stale, false);
        assert.deepEqual(recovered.items, [{ id: '93', title: '', settings: [] }]);
        assert.equal(productReads, 2);
      } finally {
        await pool.query('DELETE FROM marketplace_sync_jobs WHERE connection_id=$1', [ozon.id]);
        await pool.query('DELETE FROM marketplace_connections WHERE id=$1', [ozon.id]);
      }
    });
    await t.test('the WB campaign funnel returns to the queue once when the read endpoint becomes available', async () => {
      const { moscowDate } = await import('./dashboard-layout.ts');
      const day = moscowDate();
      const params = { from: day, to: day, sku: '123' };
      const fromFixture = "connection_id=$1 AND kind='wb-campaign-funnel'";
      const reason = 'Не удалось обработать ответ площадки.';
      const block = () => pool.query(`UPDATE marketplace_sync_jobs SET state='blocked',last_error=$2,
        next_attempt_at=now()+interval '1 hour',failures=1 WHERE ${fromFixture}`, [connection.id, reason]);
      try {
        await assert.rejects(sharedDataset(connection, 'wb-campaign-funnel', params), SyncDeferred);
        await block();
        await ensureMarketplaceSyncSchema();
        const { rows: [repaired] } = await pool.query(`SELECT state, params->>'sourceVersion' AS version, failures
          FROM marketplace_sync_jobs WHERE ${fromFixture}`, [connection.id]);
        assert.deepEqual(repaired, { state: 'queued', version: '2', failures: 0 });
        await block();
        await ensureMarketplaceSyncSchema();
        await assert.rejects(sharedDataset(connection, 'wb-campaign-funnel', params), new RegExp(reason));
      } finally {
        await pool.query(`DELETE FROM marketplace_sync_jobs WHERE ${fromFixture}`, [connection.id]);
      }
    });
    await t.test('store pause survives schema restart and Performance credentials keep Seller orders', async () => {
      const seller = encryptCredentials({ apiKey: 'test-key', clientId: '91' });
      const { rows: [saved] } = await pool.query(`
        INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
        VALUES($1,'ozon','Ozon fixture',$2) RETURNING id`, [companyId, seller]);
      const ozon = { id: saved.id, companyId, marketplace: 'ozon', storeName: 'Ozon fixture', credentialsCiphertext: seller } as typeof connection;
      const window = { from: '2026-11-07', to: '2026-11-09', calendar: 'moscow' as const };
      await assert.rejects(sharedDataset(ozon, 'orders', window), SyncDeferred);
      await pool.query(`UPDATE marketplace_sync_jobs SET result=$1,state='ready',updated_at=now(),next_attempt_at=now()+interval '1 hour'
        WHERE connection_id=$2`, [packSyncResult({ sources: [{ source: 'Ozon FBO', lines: [{ id: 'test-1' }] }] }), ozon.id]);
      const revised = { ...ozon, sellerRevision: sellerDatasetRevision(ozon),
        credentialsCiphertext: encryptCredentials({ apiKey: 'test-key', clientId: '91', performance: { clientId: 'perf', clientSecret: 'test-secret' } }) };
      await pool.query('UPDATE marketplace_connections SET credentials_ciphertext=$2,seller_revision=$3,paused_at=now() WHERE id=$1',
        [ozon.id, revised.credentialsCiphertext, revised.sellerRevision]);
      await ensureMarketplaceSyncSchema();
      const paused = { ...revised, pausedAt: new Date() };
      const savedOrders = await sharedDataset<{ sources: unknown[] }>(paused, 'orders', window);
      assert.equal(savedOrders.sources.length, 1);
      assert.equal(savedOrders.sync.state, 'paused');
      assert.equal((await datasetStatuses([paused])).find(row => row.kind === 'orders')?.currentConfiguration, true);
      await assert.rejects(sharedDataset(paused, 'finance', window), /на паузе/);
      assert.equal(await workOne(handlers), false);
      await pool.query('UPDATE marketplace_connections SET paused_at=NULL WHERE id=$1', [ozon.id]);
      assert.equal(await workOne(handlers), true);
      assert.equal((await sharedDataset<{ value: number }>(revised, 'finance', window)).value, 1);
      await pool.query('DELETE FROM marketplace_connections WHERE id=$1', [ozon.id]);
    });
    await t.test('historical audit only counts matching observations for the active store and issues aggregate results', async () => {
      const { auditSignalHistory } = await import('./audit-signal-history.ts');
      const revision = createHash('sha256').update(ciphertext).digest('hex');
      const observedAt = '2026-12-04T21:15:00Z';
      const add = (id: string, kind: string, params: object, result: object, updatedAt: string, sourceRevision = revision) =>
        pool.query(`INSERT INTO marketplace_sync_jobs(id,connection_id,revision,kind,params,result,updated_at,state)
          VALUES($1,$2,$3,$4,$5,$6,$7,'ready')`,
        [id, connection.id, sourceRevision, kind, JSON.stringify(params), packSyncResult(result), updatedAt]);
      await add('audit-stock', 'inventory', { inventorySource: 'wb-stock-summary', to: '2026-12-03' },
        { rows: [{ article: '101', available: 0 }, { article: '102', available: 5 }, { article: '103', available: null }] }, observedAt);
      await add('audit-current-campaign', 'promotion', {}, {
        campaigns: [{ status: '9', observedAt, items: [{ id: '101' }, { id: '103' }] },
          { status: '9', observedAt: '2026-12-04T20:59:00Z', items: [{ id: '102' }] }],
      }, observedAt);
      await add('audit-former-revision', 'supply-detail', {}, { rows: [] }, observedAt, 'old-key');
      await add('audit-current-day', 'orders', {}, {}, '2026-12-05T21:00:00Z');
      const summary = await auditSignalHistory(connection, new Date('2026-12-06T00:00:00Z'));
      assert.deepEqual(summary, { marketplace: 'wildberries', from: '2026-11-22', before: '2026-12-06',
        savedDaysBySource: { 'wb-stock-summary': 1, promotion: 1 },
        daysWithKnownStock: 1, daysWithKnownActiveCampaignProducts: 1, wbSameDayProductMatches: 1, wbSameDayZeroStockMatches: 1 });
      assert.doesNotMatch(JSON.stringify(summary), /101|102|103|old-key/);
      await pool.query("DELETE FROM marketplace_sync_jobs WHERE id LIKE 'audit-%'");
    });
    await t.test('WB campaign orders reuse only confirmed closed days while the new window is pending', async () => {
      const window = { from: '2026-11-10', to: '2026-11-17' };
      const old = { from: '2026-11-09', to: '2026-11-15', sourceVersion: 2 };
      const lines = ['2026-11-09', '2026-11-10', '2026-11-14', '2026-11-15'].map(date => ({ id: date, date }));
      await assert.rejects(sharedDataset(connection, 'orders', old), SyncDeferred);
      await pool.query(`UPDATE marketplace_sync_jobs SET result=$1,state='ready',updated_at=$2,next_attempt_at=now()+interval '1 hour'
        WHERE connection_id=$3 AND kind='orders'`,
      [packSyncResult({ sources: [{ source: 'ВБ', lines }] }), new Date('2026-11-15T11:00:00Z'), connection.id]);
      const result = await sharedWbCampaignOrders(connection, window.from, window.to);
      assert.deepEqual(result.savedWindow, { from: '2026-11-10', to: '2026-11-14' });
      assert.equal(result.sync.stale, true);
      assert.equal(result.sync.state, 'waiting');
      assert.deepEqual(result.sources[0]?.lines.map(line => line.date), ['2026-11-10', '2026-11-14']);
      const rotated = { ...connection, credentialsCiphertext: encryptCredentials({ apiKey: 'rotated' }) };
      await assert.rejects(sharedWbCampaignOrders(rotated, window.from, window.to), SyncDeferred);
      await pool.query(`UPDATE marketplace_sync_jobs SET result=$1,state='ready',updated_at=now(),next_attempt_at=now()+interval '1 hour'
        WHERE connection_id=$2 AND kind='orders' AND params->>'from'=$3`,
      [packSyncResult({ sources: [{ source: 'ВБ', lines: [] }] }), connection.id, window.from]);
      const ready = await sharedWbCampaignOrders(connection, window.from, window.to);
      assert.equal(ready.savedWindow, undefined);
      assert.deepEqual(ready.sources[0]?.lines, []);
      await pool.query("DELETE FROM marketplace_sync_jobs WHERE connection_id=$1 AND kind='orders'", [connection.id]);
    });
    await t.test('WB sales reuse the saved full range without creating a second order job', async () => {
      await assert.rejects(sharedDataset(connection, 'orders', { from: '2026-11-01', to: '2026-11-30' }), SyncDeferred);
      await pool.query(`UPDATE marketplace_sync_jobs SET result=$1,state='ready',updated_at=now(),next_attempt_at=now()+interval '1 hour'
        WHERE connection_id=$2 AND kind='orders'`, [packSyncResult({ sources: [{ source: 'ВБ',
        lines: ['2026-11-07', '2026-11-08'].map(date => ({ id: date, date })) }] }), connection.id]);
      const result = await sharedSalesOrders(connection, '2026-11-08', '2026-11-08');
      assert.equal(result.sync.stale, false);
      assert.deepEqual(result.sources[0]?.lines.map(line => line.date), ['2026-11-08']);
      const { rows } = await pool.query("SELECT count(*)::int AS count FROM marketplace_sync_jobs WHERE connection_id=$1 AND kind='orders'", [connection.id]);
      assert.equal(rows[0].count, 1);
      await pool.query("DELETE FROM marketplace_sync_jobs WHERE connection_id=$1 AND kind='orders'", [connection.id]);
    });
    await t.test('Ozon reuses both delivery schemes and returns from a complete Moscow coverage window', async () => {
      const seller = encryptCredentials({ apiKey: 'fixture-ozon-sales', clientId: '123' });
      const { rows: [row] } = await pool.query(`
        INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
        VALUES($1,'ozon','Ozon orders range fixture',$2) RETURNING id
      `, [companyId, seller]);
      const ozon = { ...connection, id: row.id, marketplace: 'ozon', credentialsCiphertext: seller };
      const range = { from: '2026-11-01', to: '2026-11-30', calendar: 'moscow' as const };
      const date = '2026-11-08';
      const save = (incomplete: boolean) => pool.query(`
        UPDATE marketplace_sync_jobs SET result=$2,state='ready',updated_at=now()
        WHERE connection_id=$1 AND kind='orders' AND params->>'from'=$3
      `, [ozon.id, packSyncResult({ sources: [
        { source: 'Ozon FBO', lines: [{ id: 'older', date: '2026-11-07' }, { id: 'fbo', date }] },
        { source: 'Ozon FBS', lines: [{ id: 'fbs', date }] },
        { source: 'Возвраты Ozon', lines: [], ...(incomplete && { error: 'Выгрузка неполная' }) },
      ] }), range.from]);
      try {
        await assert.rejects(sharedDataset(ozon, 'orders', range), SyncDeferred);
        await save(true);
        await assert.rejects(sharedSalesOrders(ozon, date, date), SyncDeferred);
        await pool.query("DELETE FROM marketplace_sync_jobs WHERE connection_id=$1 AND params->>'from'=$2", [ozon.id, date]);
        await save(false);
        const report = await sharedSalesOrders(ozon, date, date);
        assert.equal(report.sync.stale, false);
        assert.deepEqual(report.sources.map(source => source.lines.map(line => line.id)), [['fbo'], ['fbs'], []]);
        const count = await pool.query("SELECT count(*)::int AS count FROM marketplace_sync_jobs WHERE connection_id=$1", [ozon.id]);
        assert.equal(count.rows[0].count, 1);
      } finally {
        await pool.query("DELETE FROM marketplace_sync_jobs WHERE connection_id=$1", [ozon.id]);
        await pool.query("DELETE FROM marketplace_connections WHERE id=$1", [ozon.id]);
      }
    });
    await assert.rejects(sharedDataset(connection, 'snapshot', { from: 'a', to: 'b' }), SyncDeferred);
    await Promise.all([sharedDataset(connection,'snapshot',{from:'a',to:'b'}).catch(()=>{}),sharedDataset(connection,'snapshot',{from:'a',to:'b'}).catch(()=>{})]);
    assert.equal(Number((await pool.query('SELECT count(*) FROM marketplace_sync_jobs')).rows[0].count),1);
    await workOne(handlers);
    const restored = await sharedDataset<{daily:Map<string,{value:number}>}>(connection,'snapshot',{from:'a',to:'b'});
    assert.equal(restored.daily.get('day')?.value,7);
    assert.equal(calls,1);
    const health = () => pool.query('SELECT completed,incomplete FROM marketplace_sync_health_days WHERE connection_id=$1 AND kind=\'snapshot\' ORDER BY day DESC LIMIT 1', [connection.id]).then(result => result.rows[0]);
    assert.deepEqual(await health(), { completed: 1, incomplete: 0 });
    // A second consumer/period reuses the persisted page, even with fresh handlers.
    await sharedDataset(connection,'snapshot',{from:'c',to:'d'}).catch(()=>{});
    await workOne({...handlers});
    assert.equal(calls,1);
    // Expired worker leases are recovered without losing saved pages.
    await pool.query("UPDATE marketplace_sync_jobs SET state='running',lease_until=now()-interval '1 minute',lease_token='dead-process'");
    await workOne({...handlers});
    assert.equal(calls,1);
    // New uncached page must wait for the persisted seller budget.
    const delayedHandlers = {...handlers, snapshot: async () => providerFetch('https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=other', {})};
    await pool.query("UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now()");
    await workOne(delayedHandlers);
    assert.equal(calls,1);
    assert.ok((await pool.query("SELECT 1 FROM marketplace_sync_jobs WHERE state='waiting' AND next_attempt_at>now()+interval '1 hour'")).rowCount);
    const beforeLimited = await health();
    // A provider 429 extends the durable budget; recreating a worker cannot bypass it.
    await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=now()-interval '1 minute'");
    await pool.query("UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now()");
    t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response('',{status:429,headers:{'Retry-After':'10800'}});});
    await workOne(delayedHandlers);
    assert.ok((await pool.query("SELECT 1 FROM marketplace_sync_budgets WHERE next_allowed_at>now()+interval '2 hours'")).rowCount);
    assert.equal(calls,2);
    assert.match((await pool.query("SELECT last_error FROM marketplace_sync_jobs WHERE state='waiting' ORDER BY next_attempt_at DESC LIMIT 1")).rows[0].last_error,/HTTP 429/);
    assert.ok((await datasetStatuses([connection])).some(row => row.problem === 'rate-limit' && row.currentConfiguration));
    assert.deepEqual(await health(), beforeLimited);
    // Rotated credentials cannot read the old result. Updating lastSyncAt can.
    const rotated = { ...connection, credentialsCiphertext: encryptCredentials({ apiKey: 'rotated-fixture' }) };
    await assert.rejects(sharedDataset(rotated,'snapshot',{from:'a',to:'b'}),SyncDeferred);
    const statusAfterRotation = await datasetStatuses([rotated]);
    assert.ok(statusAfterRotation.some(row => row.problem === 'rate-limit' && !row.currentConfiguration));
    assert.ok(statusAfterRotation.some(row => row.currentConfiguration && row.state === 'queued' && row.problem === null));
    assert.ok(statusAfterRotation.every(row => row.storeId === connection.id && !('revision' in row)));
    // Model a stop after saving the first page, before writing a dataset result.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    const requestedPages: string[] = [];
    const fetchSalesPage = async (cursor: string) =>
      (await providerFetch(`https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=${cursor}`, {})).json();
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      const cursor = new URL(url).searchParams.get('dateFrom')!;
      requestedPages.push(cursor);
      return Response.json({ cursor });
    });
    const restartWindow = { from: 'restart', to: 'restart' };
    await assert.rejects(sharedDataset(connection, 'snapshot', restartWindow), SyncDeferred);
    await workOne({ ...handlers, snapshot: () => fetchSalesPage('first') });
    await pool.query(`UPDATE marketplace_sync_jobs SET state='running', lease_until=now()-interval '1 minute',
      lease_token='interrupted-between-pages', result=NULL, updated_at=NULL WHERE kind='snapshot';
      UPDATE marketplace_sync_pages SET expires_at=now()-interval '1 minute'`);
    await assert.rejects(sharedDataset(connection, 'wb-funnel-week', restartWindow), SyncDeferred);
    const restartHandlers = {
      ...handlers,
      snapshot: async () => ({ pages: [await fetchSalesPage('first'), await fetchSalesPage('second')] }),
      'wb-funnel-week': async () => ({ days: [] }),
    };
    // A new worker reclaims the interrupted job but must still honor the saved request interval.
    await workOne(restartHandlers);
    assert.deepEqual(requestedPages, ['first']);
    const recoveringJobs = await pool.query('SELECT kind, state, next_attempt_at FROM marketplace_sync_jobs ORDER BY kind');
    assert.deepEqual(recoveringJobs.rows.map(({ kind, state }) => [kind, state]), [
      ['snapshot', 'waiting'], ['wb-funnel-week', 'queued'],
    ]);
    assert.ok(recoveringJobs.rows[0].next_attempt_at.getTime() > Date.now());
    await pool.query(`UPDATE marketplace_sync_budgets SET next_allowed_at=now()-interval '1 minute';
      UPDATE marketplace_sync_jobs SET next_attempt_at=now() WHERE kind='snapshot';
      UPDATE marketplace_sync_jobs SET next_attempt_at=now()+interval '1 minute' WHERE kind='wb-funnel-week'`);
    await workOne(restartHandlers);
    assert.deepEqual(requestedPages, ['first', 'second']);
    const resumed = await sharedDataset<{ pages: { cursor: string }[] }>(connection, 'snapshot', restartWindow);
    assert.deepEqual(resumed.pages, [{ cursor: 'first' }, { cursor: 'second' }]);
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    const crashWindow = { from: 'process-restart', to: 'process-restart' };
    const ozonCiphertext = encryptCredentials({ apiKey: 'ozon-restart-fixture', clientId: '99' });
    const ozonId = (await pool.query(`INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
      VALUES($1,'ozon','restart-report-fixture',$2) RETURNING id`, [companyId, ozonCiphertext])).rows[0].id;
    await assert.rejects(sharedDataset(connection, 'snapshot', crashWindow), SyncDeferred);
    const startProcess = (mode: 'stop-after-first' | 'resume') => spawn(process.execPath, [
      '--experimental-strip-types', '--import', './scripts/test-ts-loader.mjs', '--input-type=module', '--eval', `
        import { workOne } from './src/lib/marketplace-sync.ts';
        import { providerFetch, SyncDeferred } from './src/lib/sync-context.ts';
        import { loadOzonPlacementFile } from './src/lib/ozon-generated-reports.ts';
        import { pool } from '@workspace/db';
        const mode = ${JSON.stringify(mode)};
        const ozon = (await pool.query('SELECT * FROM marketplace_connections WHERE id=$1', [${JSON.stringify(ozonId)}])).rows[0];
        const reportStore = { id: ozon.id, companyId: ozon.company_id, marketplace: 'ozon', credentialsCiphertext: ozon.credentials_ciphertext };
        globalThis.fetch = async url => {
          const endpoint = new URL(url);
          if (endpoint.pathname.endsWith('/create')) {
            process.stdout.write('REPORT:CREATE\\n');
            return Response.json({ code: 'fixture-report-5608' });
          }
          if (endpoint.pathname.endsWith('/info')) return Response.json({ result: mode === 'stop-after-first'
            ? { status: 'processing' } : { status: 'success', report_type: 'seller_placement_by_products', file: 'https://s3.ozone.ru/fixture.csv' } });
          if (endpoint.pathname.endsWith('fixture.csv')) return new Response('Артикул;Стоимость\\nFIXTURE;12');
          const cursor = endpoint.searchParams.get('dateFrom');
          process.stdout.write('REQUEST:' + cursor + '\\n');
          return Response.json({ cursor });
        };
        try {
          const report = await loadOzonPlacementFile(reportStore, false, { from: '2026-12-01', to: '2026-12-04' });
          if (mode === 'stop-after-first') throw new Error('Expected processing report');
          process.stdout.write('REPORT:DOWNLOADED:' + report.toString('utf8').includes('FIXTURE') + '\\n');
        } catch (error) {
          if (mode !== 'stop-after-first' || !(error instanceof SyncDeferred)) throw error;
        }
        const page = async cursor => (await providerFetch(
          'https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=' + cursor, {}
        )).json();
        await workOne({ snapshot: async () => {
          const first = await page('first-process');
          if (mode === 'stop-after-first') {
            process.stdout.write('PAGE_PERSISTED\\n');
            await new Promise(() => {});
          }
          return { pages: [first, await page('second-process')] };
        } });
        await pool.end();
      `,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    const firstWorker = startProcess('stop-after-first');
    const firstExit = once(firstWorker, 'exit');
    let phaseOne = '';
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Worker did not persist the first page')), 10_000);
        firstWorker.stdout.on('data', chunk => {
          phaseOne += chunk.toString();
          if (phaseOne.includes('PAGE_PERSISTED')) { clearTimeout(timeout); resolve(); }
        });
        firstWorker.once('exit', code => { clearTimeout(timeout); reject(new Error('Initial worker stopped: ' + code)); });
      });
      assert.match(phaseOne, /REQUEST:first-process/);
      assert.match(phaseOne, /REPORT:CREATE/);
      assert.equal((await pool.query('SELECT code FROM marketplace_generated_reports WHERE connection_id=$1', [ozonId])).rows[0].code,
        'fixture-report-5608');
      assert.equal((await pool.query("SELECT count(*)::int AS count FROM marketplace_sync_pages")).rows[0].count, 1);
    } finally {
      if (firstWorker.exitCode === null) firstWorker.kill('SIGKILL');
      await firstExit;
    }
    // Skip the normal lease and retry interval without changing their stored values in production.
    await pool.query(`UPDATE marketplace_sync_jobs SET lease_until=now()-interval '1 second';
      UPDATE marketplace_sync_budgets SET next_allowed_at=now()-interval '1 second'`);
    const restartedWorker = startProcess('resume');
    let phaseTwo = '', workerError = '';
    restartedWorker.stdout.on('data', chunk => { phaseTwo += chunk.toString(); });
    restartedWorker.stderr.on('data', chunk => { workerError += chunk.toString(); });
    const [exitCode] = await once(restartedWorker, 'close');
    assert.equal(exitCode, 0, workerError);
    assert.doesNotMatch(phaseTwo, /REQUEST:first-process/);
    assert.doesNotMatch(phaseTwo, /REPORT:CREATE/);
    assert.match(phaseTwo, /REPORT:DOWNLOADED:true/);
    assert.match(phaseTwo, /REQUEST:second-process/);
    const recoveredProcess = await sharedDataset<{ pages: { cursor: string }[] }>(connection, 'snapshot', crashWindow);
    assert.deepEqual(recoveredProcess.pages, [{ cursor: 'first-process' }, { cursor: 'second-process' }]);
    await t.test('Ozon retries placement creation only after a confirmed connection failure', async reportTest => {
      const { loadOzonPlacementFile } = await import('./ozon-generated-reports.ts');
      const reportStore = { id: ozonId, companyId, marketplace: 'ozon', credentialsCiphertext: ozonCiphertext } as typeof connection;
      const productsWindow = { from: '2026-11-01', to: '2026-11-30' };
      let productCreates = 0;
      let supplyCreates = 0;
      reportTest.mock.method(globalThis, 'fetch', async (url: string) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/by-products/create')) {
          if (++productCreates === 1) throw new TypeError('fetch failed', {
            cause: Object.assign(new Error('connection timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
          });
          return Response.json({ code: 'retry-report-fixture' });
        }
        if (path.endsWith('/by-supplies/create')) {
          supplyCreates++;
          throw new DOMException('request timed out', 'TimeoutError');
        }
        if (path.endsWith('/info')) return Response.json({ result: {
          status: 'success', report_type: 'seller_placement_by_products', file: 'https://s3.ozone.ru/retry-fixture.csv',
        } });
        assert.equal(path, '/retry-fixture.csv');
        return new Response('Артикул;Стоимость\nFIXTURE;12');
      });
      const products = () => loadOzonPlacementFile(reportStore, false, productsWindow);
      await assert.rejects(products(), (error: unknown) => error instanceof SyncDeferred &&
        error.reason === 'network' && error.retryAt > Date.now());
      const pending = await pool.query(`SELECT requested_at,retry_at FROM marketplace_generated_reports
        WHERE connection_id=$1 AND code IS NULL`, [ozonId]);
      assert.equal(pending.rows.length, 1);
      assert.equal(pending.rows[0].requested_at, null);
      assert.ok(pending.rows[0].retry_at.getTime() > Date.now());
      await assert.rejects(products(), (error: unknown) => error instanceof SyncDeferred && error.reason === 'budget');
      assert.equal(productCreates, 1);
      await pool.query(`UPDATE marketplace_generated_reports SET retry_at=now()
        WHERE connection_id=$1 AND code IS NULL AND requested_at IS NULL`, [ozonId]);
      assert.match((await products()).toString('utf8'), /FIXTURE/);
      await products();
      assert.equal(productCreates, 2);

      const supplies = () => loadOzonPlacementFile(reportStore, true, productsWindow);
      await assert.rejects(supplies(), /Подтверждение создания не получено/);
      await assert.rejects(supplies(), (error: unknown) => error instanceof SyncDeferred && error.reason === 'provider');
      await pool.query(`UPDATE marketplace_generated_reports SET requested_at=now()-interval '2 minutes'
        WHERE connection_id=$1 AND code IS NULL AND requested_at IS NOT NULL`, [ozonId]);
      await assert.rejects(supplies(), /подтверждение создания отчёта отсутствует/);
      assert.equal(supplyCreates, 1);
    });
    await t.test('startup repairs a previous FBO connection timeout for the exact report window', async legacyTest => {
      const { loadOzonPlacementFile } = await import('./ozon-generated-reports.ts');
      const reportStore = { id: ozonId, companyId, marketplace: 'ozon', credentialsCiphertext: ozonCiphertext } as typeof connection;
      const window = ozonPlacementReportParams();
      const key = createHash('sha256').update(JSON.stringify([ozonId, ozonCiphertext, 'placement', window.from, window.to])).digest('hex');
      const markFailure = (error: string) => pool.query(`UPDATE marketplace_sync_jobs SET state='blocked',
        next_attempt_at=now()+interval '58 minutes',failures=1,last_error=$2,last_problem='provider'
        WHERE connection_id=$1 AND kind='placement'`, [ozonId, error]);
      const job = async () => (await pool.query(
        "SELECT state,next_attempt_at,last_error FROM marketplace_sync_jobs WHERE connection_id=$1 AND kind='placement'", [ozonId],
      )).rows[0];
      const report = async () => (await pool.query('SELECT requested_at,retry_at,code FROM marketplace_generated_reports WHERE id=$1', [key])).rows[0];
      const known = 'Ozon: таймаут подключения (UND_ERR_CONNECT_TIMEOUT) при запросе формирования отчёта. Подтверждение создания не получено.';
      await assert.rejects(sharedDataset(reportStore, 'placement', window), SyncDeferred);
      await pool.query(`INSERT INTO marketplace_generated_reports (id,connection_id,requested_at,retry_at)
        VALUES($1,$2,now()-interval '3 minutes',now()+interval '1 minute')`, [key, ozonId]);
      await markFailure(known.replace('UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'));
      await ensureGeneratedReportsSchema();
      assert.equal((await job()).state, 'blocked');
      assert.ok((await report()).requested_at);
      await markFailure(known);
      await pool.query('UPDATE marketplace_generated_reports SET requested_at=now() WHERE id=$1', [key]);
      await ensureGeneratedReportsSchema();
      assert.equal((await job()).state, 'blocked');
      assert.ok((await report()).requested_at);
      await pool.query("UPDATE marketplace_generated_reports SET requested_at=now()-interval '3 minutes' WHERE id=$1", [key]);
      await Promise.all([ensureGeneratedReportsSchema(), ensureGeneratedReportsSchema()]);
      const queued = await job();
      const released = await report();
      assert.equal(queued.state, 'queued');
      assert.equal(queued.last_error, null);
      assert.equal(released.requested_at, null);
      assert.ok(queued.next_attempt_at.getTime() >= released.retry_at.getTime());
      let creates = 0;
      legacyTest.mock.method(globalThis, 'fetch', async (url: string) => {
        const path = new URL(url).pathname;
        if (path.endsWith('/by-products/create')) {
          creates++;
          return Response.json({ code: 'legacy-retry-fixture' });
        }
        if (path.endsWith('/info')) return Response.json({ result: {
          status: 'success', report_type: 'seller_placement_by_products', file: 'https://s3.ozone.ru/legacy-fixture.csv',
        } });
        assert.equal(path, '/legacy-fixture.csv');
        return new Response('Артикул;Стоимость\nFIXTURE;12');
      });
      const products = () => loadOzonPlacementFile(reportStore, false, window);
      await assert.rejects(products(), SyncDeferred);
      assert.equal(creates, 0);
      await pool.query('UPDATE marketplace_generated_reports SET retry_at=now() WHERE id=$1', [key]);
      await products();
      await ensureGeneratedReportsSchema();
      await products();
      assert.equal(creates, 1);
      assert.equal((await report()).code, 'legacy-retry-fixture');
    });
    await pool.query('DELETE FROM marketplace_connections WHERE id=$1', [ozonId]);
    // A terminal failure in one source must not stop good sources refreshing,
    // and its HTTP request must never be automatically replayed.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    let terminalCalls=0;
    t.mock.method(globalThis,'fetch',async(url:string)=>{
      terminalCalls++;
      return url.includes('/supplier/sales') ? new Response('secret must not be stored',{status:403}) : new Response('{"value":2}');
    });
    const partialHandlers={...handlers,snapshot:async()=>{
      const results=await Promise.allSettled([
        providerFetch('https://statistics-api.wildberries.ru/api/v1/supplier/sales?dateFrom=terminal',{}),
        providerFetch('https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products',{method:'POST',body:'{}'}),
      ]);
      assert.equal(results[0].status,'rejected');assert.equal(results[1].status,'fulfilled');
      return {daily:new Map(),unavailable:{sales:'HTTP 403'}};
    }};
    await sharedDataset(connection,'snapshot',{from:'terminal',to:'terminal'}).catch(()=>{});
    await workOne(partialHandlers);
    assert.equal(terminalCalls,2);
    await pool.query("UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now()");
    await workOne(partialHandlers);
    assert.equal(terminalCalls,2);
    assert.equal((await sharedDataset(connection,'snapshot',{from:'terminal',to:'terminal'})).sync.state,'ready');
    assert.equal((await pool.query("SELECT 1 FROM marketplace_sync_pages WHERE payload LIKE '%secret must not be stored%'")).rowCount,0);
    // Subscription can be enabled without rotating the seller key. Retry the
    // subscription gate after its bounded cache interval, not every UI poll.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    const ozonCipher=encryptCredentials({clientId:'fixture-ozon',apiKey:'fixture'});
    await pool.query("UPDATE marketplace_connections SET marketplace='ozon',credentials_ciphertext=$2 WHERE id=$1",[connection.id,ozonCipher]);
    const ozon={...connection,marketplace:'ozon',credentialsCiphertext:ozonCipher};
    const { actionProductListReady } = await import('./marketplace-promotion.ts');
    const promo = { actionId: 72 };
    const candidate = { id: '102', inAction: false, price: null, limit: 100 };
    const promoReport = { products: [candidate], errors: [] as { inAction: boolean; detail: string }[] };
    type PromoReport = typeof promoReport;
    await assert.rejects(sharedDataset(ozon, 'action-products', promo), SyncDeferred);
    await workOne({ ...handlers, 'action-products': async () => promoReport });
    const availablePromo = await sharedDataset<PromoReport>(ozon, 'action-products', promo);
    assert.equal(actionProductListReady(availablePromo), true);
    await pool.query("UPDATE marketplace_sync_jobs SET state='queued',next_attempt_at=now() WHERE kind='action-products'");
    const incomplete = { products: [], errors: [{ inAction: false, detail: 'Ozon не вернул полную страницу кандидатов.' }] };
    await workOne({ ...handlers, 'action-products': async () => incomplete });
    const savedPromo = await sharedDataset<PromoReport>(ozon, 'action-products', promo);
    assert.deepEqual(savedPromo.products, [candidate]);
    assert.equal(savedPromo.sync.updatedAt, availablePromo.sync.updatedAt);
    assert.equal(savedPromo.sync.state, 'waiting');
    assert.equal(savedPromo.sync.issue, incomplete.errors[0].detail);
    assert.equal(actionProductListReady(savedPromo), false);
    await pool.query("UPDATE marketplace_sync_jobs SET next_attempt_at=now() WHERE kind='action-products'");
    await workOne({ ...handlers, 'action-products': async () => ({ products: [], errors: [] }) });
    const emptyPromo = await sharedDataset<PromoReport>(ozon, 'action-products', promo);
    assert.deepEqual(emptyPromo.products, []);
    assert.equal(actionProductListReady(emptyPromo), true);
    await pool.query("DELETE FROM marketplace_sync_jobs WHERE kind='action-products'");
    const pickup = { inventorySource: 'ozon-pvz-returns' as const };
    await assert.rejects(sharedDataset(ozon, 'inventory', pickup), SyncDeferred);
    await assert.rejects(sharedDataset(ozon, 'inventory', { ...pickup, sourceVersion: 2 }), SyncDeferred);
    await pool.query(`UPDATE marketplace_sync_jobs SET state='waiting',next_attempt_at=now()+interval '24 hours',
      last_error=CASE WHEN params ? 'sourceVersion' THEN 'Ozon: площадка вернула HTTP 429. Данные загружаются в фоне.'
        ELSE 'Ozon: площадка не ответила. Данные загружаются в фоне. Следующая попытка: завтра.' END WHERE kind='inventory'`);
    await ensureMarketplaceSyncSchema();
    const pickupWaits = await pool.query("SELECT last_error,next_attempt_at FROM marketplace_sync_jobs WHERE kind='inventory'");
    assert.ok(pickupWaits.rows.find(row => row.last_error.includes('не ответила')).next_attempt_at.getTime() < Date.now() + 120_000);
    assert.ok(pickupWaits.rows.find(row => row.last_error.includes('HTTP 429')).next_attempt_at.getTime() > Date.now() + 23 * 3600_000);
    await pool.query("DELETE FROM marketplace_sync_jobs WHERE kind='inventory'");
    const {getOzonBuyouts}=await import('./ozon-buyouts.ts');
    const subscriptionHandlers={...handlers,buyouts:()=>getOzonBuyouts({clientId:'fixture-ozon',apiKey:'fixture'},'2026-11-20','2026-11-20')};
    t.mock.method(globalThis,'fetch',async()=>new Response('subscription required; private provider body',{status:403}));
    await sharedDataset(ozon,'buyouts',{from:'2026-11-20',to:'2026-11-20'}).catch(()=>{});
    await workOne(subscriptionHandlers);
    const {SyncRejected}=await import('./sync-context.ts');
    await assert.rejects(sharedDataset(ozon,'buyouts',{from:'2026-11-20',to:'2026-11-20'}),(error:unknown)=>error instanceof SyncRejected && error.reason==='subscription');
    assert.ok((await pool.query("SELECT 1 FROM marketplace_sync_jobs WHERE state='waiting' AND next_attempt_at>now()+interval '5 hours'")).rowCount);
    await pool.query("UPDATE marketplace_sync_pages SET expires_at=now()-interval '1 minute'; UPDATE marketplace_sync_jobs SET next_attempt_at=now(); UPDATE marketplace_sync_budgets SET next_allowed_at=now()-interval '1 minute'");
    t.mock.method(globalThis,'fetch',async()=>new Response('{"rows":[{"delivery_commission":{"quantity":2,"amount":300}}]}'));
    await workOne(subscriptionHandlers);
    const unlocked=await sharedDataset<{daily:Map<string,{units:number}>}>(ozon,'buyouts',{from:'2026-11-20',to:'2026-11-20'});
    assert.equal(unlocked.daily.get('2026-11-20')?.units,2);
    // All analytics dimensions share the durable non-Premium 50/day budget.
    let analyticsCalls=0;
    t.mock.method(globalThis,'fetch',async()=>{analyticsCalls++;return new Response('{}');});
    const quotaHandlers={...subscriptionHandlers,snapshot:async()=>{
      await providerFetch('https://api-seller.ozon.ru/v1/analytics/data',{method:'POST',body:JSON.stringify({case:analyticsCalls?'second':'first'})});
      return {daily:new Map()};
    }};
    await sharedDataset(ozon,'snapshot',{from:'quota-1',to:'quota-1'}).catch(()=>{});await workOne(quotaHandlers);
    await pool.query("UPDATE marketplace_sync_budgets SET request_count=50,request_day=to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD'),next_allowed_at=now()-interval '1 minute' WHERE request_count>0");
    await sharedDataset(ozon,'snapshot',{from:'quota-2',to:'quota-2'}).catch(()=>{});await workOne(quotaHandlers);
    assert.equal(analyticsCalls,1);
    // The exact plan comes from seller/info, not from a guessed access error.
    // Upgrading releases only subscription gates, while the raw seller-info
    // company/tax/ratings fields never enter the page cache or dataset result.
    await pool.query("UPDATE marketplace_sync_jobs SET state='waiting',next_attempt_at=now()+interval '6 hours',last_error='Ozon: данные не загружены из-за ограничения подписки. Требуется Premium Plus или Premium Pro.' WHERE connection_id=$1 AND kind='buyouts'",[ozon.id]);
    const {getOzonSubscription}=await import('./ozon-subscription.ts');
    const planHandlers={...quotaHandlers,subscription:()=>getOzonSubscription({clientId:'fixture-ozon',apiKey:'fixture'})};
    t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({company:{inn:'private-company-tax-id',legal_name:'private-company-name'},ratings:[{premium:true}],subscription:{type:'PREMIUM_PLUS',is_premium:true}})));
    await sharedDataset(ozon,'subscription',{}).catch(()=>{});await workOne(planHandlers);
    const plan=await sharedDataset<{type:string;advancedAnalytics:boolean;checkedAt:string}>(ozon,'subscription',{});
    assert.equal(plan.type,'PREMIUM_PLUS');assert.equal(plan.advancedAnalytics,true);assert.ok(plan.checkedAt);
    assert.ok((await pool.query("SELECT 1 FROM marketplace_sync_jobs WHERE connection_id=$1 AND kind='buyouts' AND state='queued'",[ozon.id])).rowCount);
    assert.equal((await pool.query("SELECT 1 FROM marketplace_sync_pages WHERE payload LIKE '%private-company%' UNION ALL SELECT 1 FROM marketplace_sync_jobs WHERE result LIKE '%private-company%'")).rowCount,0);
    // A previous deployment worker cannot leave an old finance result marked
    // ready after the new schema migration (zero-downtime deployment overlap).
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    await sharedDataset(ozon,'finance',{from:'rollout',to:'rollout'}).catch(()=>{});
    await workOne(planHandlers);
    const oldFinance=await sharedDataset(ozon,'finance',{from:'rollout',to:'rollout'});
    assert.equal(oldFinance.sync.state,'queued');
    const { ozonFinanceDashboardVersion } = await import('./marketplace-finance-ozon.ts');
    await workOne({...planHandlers,finance:async()=>({value:2,dashboardVersion:ozonFinanceDashboardVersion,dashboardDiagnostics:{postingRows:0}})});
    assert.equal((await sharedDataset(ozon,'finance',{from:'rollout',to:'rollout'})).sync.state,'ready');
    // A change of calendar window keeps saved days visible while new jobs are queued.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    {
      const { dashboardStoreData, dashboardWindow } = await import('./dashboard-layout.ts');
      const date = (offset: number) => new Date(Date.parse(dashboardWindow('current').to) + offset * 86400000).toISOString().slice(0, 10);
      const oldRange = { from: date(-4), to: date(-1) };
      const currentRange = { from: date(-3), to: date(0) };
      const knownDay = date(-2), zeroDay = date(-3), yesterday = date(-1);
      const campaign = { id: '1', name: 'Тестовая кампания', type: 'SKU', status: 'CAMPAIGN_STATE_RUNNING', settings: [] };
      const promo = (orders: number) => ({
        campaigns: [campaign], actions: [], errors: [], campaignReportVersion: 3,
        days: [{ id: '1', date: knownDay, orders, expense: 10, orderAmount: 100, views: 15 }],
      });
      await assert.rejects(sharedPromotion(ozon, oldRange.from, oldRange.to), SyncDeferred);
      await workOne({ ...handlers, promotion: async () => promo(3) });
      const saved = await sharedPromotion(ozon, currentRange.from, currentRange.to);
      assert.equal(saved.sync.stale, true);
      assert.deepEqual(saved.days.map(point => [point.date, point.orders]), [[knownDay, 3]]);
      assert.match(saved.errors.join(' '), /сохранённые данные/);
      await workOne({ ...handlers, promotion: async () => promo(0) });
      const fresh = await sharedPromotion(ozon, currentRange.from, currentRange.to);
      assert.deepEqual(fresh.days.map(point => point.orders), [0]);
      assert.equal(fresh.sync.stale, false);

      await assert.rejects(sharedDataset(ozon, 'orders', { from: yesterday, to: yesterday, sourceVersion: 4 }), SyncDeferred);
      const line = { source: 'Ozon FBO', category: 'order', date: yesterday, id: 'yesterday', units: 4, amount: 600 };
      await workOne({ ...handlers, orders: async () => ({ sources: [{ source: 'Ozon FBO', lines: [line] }] }) });
      await assert.rejects(sharedDataset(ozon, 'orders', { from: currentRange.to, to: currentRange.to, sourceVersion: 4 }), SyncDeferred);
      const late = { ...line, date: currentRange.to, id: 'late', units: 1, amount: 100, orderedAt: yesterday + 'T20:59:59Z' };
      await workOne({ ...handlers, orders: async () => ({ sources: [{ source: 'Ozon FBO', lines: [late] }] }) });
      await assert.rejects(sharedDataset(ozon, 'snapshot', oldRange), SyncDeferred);
      const point = { date: knownDay, revenue: 700, orders: 4, units: 0, views: 0, cartAdds: 0, missing: { views: true, carts: true } };
      await workOne({ ...handlers, snapshot: async () => ({
        daily: new Map([[knownDay, point], [zeroDay, { ...point, date: zeroDay, revenue: 0, orders: 0 }],
          [yesterday, { ...point, date: yesterday, revenue: 0, orders: 0 }]]),
        funnel: { orders: 4, units: 0, views: 0, cartAdds: 0 }, metricSchemaVersion: 2,
      }) });
      const snapshot = await sharedSnapshot(ozon, currentRange.from, currentRange.to);
      const restored = dashboardStoreData(snapshot, 'ozon');
      assert.equal(snapshot.sync.state, 'waiting');
      assert.equal(restored.daily.find(p => p.date === knownDay)?.orders, 4);
      assert.equal(restored.daily.find(p => p.date === zeroDay)?.orders, 0);
      assert.equal(restored.daily.find(p => p.date === yesterday)?.orders, 5);
      assert.equal(restored.daily.find(p => p.date === yesterday)?.orderAmount, 700);
      assert.deepEqual(snapshot.operationalOrdersDays, [yesterday]);
      assert.equal(restored.daily.find(p => p.date === currentRange.to)?.orders, null);
      assert.equal(restored.totals.orders, null);
    }
    // WB daily history resumes one permitted request at a time, retaining
    // its period totals and successful sales while a later day is deferred.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    await pool.query("UPDATE marketplace_connections SET marketplace='wildberries',credentials_ciphertext=$2 WHERE id=$1",[connection.id,ciphertext]);
    const {getWildberriesSnapshot}=await import('./marketplace-data.ts');
    const {dashboardStoreData}=await import('./dashboard-layout.ts');
    const day=new Date().toISOString().slice(0,10),prior=new Date(Date.now()-86400000).toISOString().slice(0,10);
    let wbCalls=0;
    t.mock.method(globalThis,'fetch',async(url:string)=>{
      wbCalls++;
      return new Response(url.includes('/supplier/sales')?'[]':JSON.stringify({data:{products:[{statistics:{selected:{openCount:10,cartCount:3,orderCount:2,buyoutCount:1,orderSum:200}}}]}}));
    });
    const wbHandlers={...handlers,snapshot:()=>getWildberriesSnapshot({apiKey:'fixture'},prior,day,true)};
    await sharedDataset(connection,'snapshot',{from:prior,to:day}).catch(()=>{});
    await workOne(wbHandlers);
    let wbData=dashboardStoreData(await sharedDataset(connection,'snapshot',{from:prior,to:day}),'wildberries');
    assert.equal(wbData.totals.orders,2);assert.ok(wbData.daily.every(p=>p.orders===null));
    for(let attempt=0;attempt<2;attempt++){
      await pool.query("UPDATE marketplace_sync_budgets SET next_allowed_at=now()-interval '1 minute'; UPDATE marketplace_sync_jobs SET next_attempt_at=now()");
      await workOne(wbHandlers);
    }
    wbData=dashboardStoreData(await sharedDataset(connection,'snapshot',{from:prior,to:day}),'wildberries');
    assert.ok(wbData.daily.every(p=>p.orders===2&&p.views===10));
    assert.equal(wbCalls,4); // one period, one sales feed, two daily pages
    const tomorrow = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
    const shifted = dashboardStoreData(await sharedSnapshot(connection, day, tomorrow), 'wildberries');
    assert.equal(shifted.totals.orders, null); // older period totals never cross the boundary
    assert.equal(shifted.daily.find(point => point.date === day)?.orders, 2);
    assert.equal(shifted.daily.some(point => point.date === tomorrow && point.orders !== null), false);
    assert.equal(shifted.totals.bought, null);
    assert.equal(wbCalls, 4); // reading the replacement window does not call WB

    // The new weekly worker gives the current rolling window durable daily rows.
    // A different requested window can use them before its period totals arrive.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    const moscowDay = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
    const weekStart = new Date(Date.parse(moscowDay) - 6 * 86400000).toISOString().slice(0, 10);
    await assert.rejects(sharedSnapshot(connection, weekStart, moscowDay), SyncDeferred);
    const weekHandlers = { ...handlers, 'wb-funnel-week': async () => ({ days: [
      [weekStart, { orders: 11, views: 30, cartAdds: 15, orderAmount: 1500 }],
      [moscowDay, { orders: 4, views: 16, cartAdds: 9, orderAmount: 800 }],
    ] }) };
    await workOne(weekHandlers);
    const weekData = dashboardStoreData(await sharedSnapshot(connection, weekStart, moscowDay), 'wildberries');
    assert.equal(weekData.daily.find(point => point.date === moscowDay)?.orders, 4);
    assert.equal(weekData.daily.find(point => point.date === weekStart)?.orders, 11);
    assert.equal(weekData.totals.orders, null);
    assert.equal(Number((await pool.query("SELECT count(*) FROM marketplace_sync_jobs WHERE kind='wb-funnel-day' AND result IS NOT NULL")).rows[0].count), 2);

    // A missing date outside the grouped window stays queued across requests.
    // Its persisted retry deadline survives a later overlapping dashboard read.
    const missingDay = new Date(Date.parse(weekStart) - 86400000).toISOString().slice(0, 10);
    const overdue = { from: missingDay, to: missingDay };
    const uncovered = dashboardStoreData(await sharedSnapshot(connection, missingDay, moscowDay), 'wildberries');
    assert.equal(uncovered.daily.find(point => point.date === missingDay)?.orders ?? null, null);
    const pause = new Date(Date.now() + 30 * 60_000);
    await pool.query("UPDATE marketplace_sync_jobs SET state='waiting',next_attempt_at=$2 WHERE kind='wb-funnel-day' AND params->>'from'=$1", [missingDay, pause]);
    await sharedSnapshot(connection, missingDay, moscowDay);
    const { rows: dailyJobs } = await pool.query("SELECT state,next_attempt_at FROM marketplace_sync_jobs WHERE kind='wb-funnel-day' AND params->>'from'=$1", [missingDay]);
    assert.equal(dailyJobs[0].state, 'waiting');
    assert.equal(dailyJobs[0].next_attempt_at.getTime(), pause.getTime());
    await pool.query("UPDATE marketplace_sync_jobs SET next_attempt_at=now()-interval '1 minute' WHERE kind='wb-funnel-day' AND params->>'from'=$1", [missingDay]);
    await workOne({ ...weekHandlers, 'wb-funnel-day': async (_connection, params) => {
      assert.deepEqual(params, overdue);
      return { orders: 17, views: 35, cartAdds: 9, orderAmount: 2500 };
    } });
    const recovered = dashboardStoreData(await sharedSnapshot(connection, missingDay, moscowDay), 'wildberries');
    assert.equal(recovered.daily.find(point => point.date === missingDay)?.orders, 17);
    assert.equal(recovered.daily.find(point => point.date === weekStart)?.orders, 11);

    // Card publication diagnostics use a read-only queue and omit unrelated response data.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    const { loadWbPublicationErrors } = await import('./product-publication-status.ts');
    const checkedAt = new Date().toISOString();
    await assert.rejects(sharedDataset(connection, 'product-publication', {}), SyncDeferred);
    t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
      assert.equal(address, 'https://content-api.wildberries.ru/content/v2/cards/error/list');
      assert.deepEqual(JSON.parse(String(init.body)), { cursor: { limit: 100 }, order: { ascending: false } });
      return new Response(JSON.stringify({ error: false, data: {
        items: [{ vendorCodes: ['fixture-sku'], updatedAt: checkedAt, errors: { 'fixture-sku': ['Проверьте наименование'] }, hidden: 'fixture-private' }],
        cursor: { next: false },
      } }));
    });
    await workOne({ ...handlers, 'product-publication': () => loadWbPublicationErrors({ apiKey: 'fixture' }) });
    const publication = await sharedDataset<Awaited<ReturnType<typeof loadWbPublicationErrors>>>(connection, 'product-publication', {});
    assert.deepEqual(publication.items, [{ sellerSku: 'fixture-sku', updatedAt: checkedAt, issues: [{ field: '', message: 'Проверьте наименование' }] }]);
    assert.ok((await pool.query("SELECT 1 FROM marketplace_sync_budgets WHERE next_allowed_at>now()+interval '29 minutes'")).rowCount);
    assert.doesNotMatch((await pool.query('SELECT payload FROM marketplace_sync_pages')).rows[0].payload, /fixture-private/);

    // Finance 400s must use the normal 12-hour interval. Repair only the
    // five-day delay produced by an old finance 400, preserving other waits.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    await assert.rejects(sharedDataset(connection, 'finance', { from: 'invalid' }), SyncDeferred);
    t.mock.method(globalThis, 'fetch', async () => new Response('invalid fields', { status: 400 }));
    await workOne({ ...handlers, finance: async () => {
      await providerFetch('https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed', { method: 'POST' });
    } });
    const failed = (await pool.query("SELECT state,next_attempt_at FROM marketplace_sync_jobs WHERE params->>'from'='invalid'")).rows[0];
    assert.equal(failed.state, 'blocked');
    const current = (await pool.query('SELECT next_allowed_at FROM marketplace_sync_budgets')).rows[0].next_allowed_at.getTime();
    assert.ok(Math.abs(current - (failed.next_attempt_at.getTime()+11*3600_000)) < 10_000);
    const legacy = new Date(failed.next_attempt_at.getTime()+119*3600_000-1000);
    await pool.query('UPDATE marketplace_sync_budgets SET next_allowed_at=$1', [legacy]);
    await assert.rejects(sharedDataset(connection, 'finance', { from: 'corrected', sourceVersion: 2 }), SyncDeferred);
    await pool.query("UPDATE marketplace_sync_jobs SET state='waiting',next_attempt_at=$1 WHERE params->>'from'='corrected'", [legacy]);
    await ensureMarketplaceSyncSchema();
    const repaired = legacy.getTime()-108*3600_000;
    assert.equal((await pool.query('SELECT next_allowed_at FROM marketplace_sync_budgets')).rows[0].next_allowed_at.getTime(), repaired);
    assert.equal((await pool.query("SELECT next_attempt_at FROM marketplace_sync_jobs WHERE params->>'from'='corrected'")).rows[0].next_attempt_at.getTime(), repaired);
    const unrelated = new Date(legacy.getTime()+60_000);
    await pool.query('UPDATE marketplace_sync_budgets SET next_allowed_at=$1', [unrelated]);
    await ensureMarketplaceSyncSchema();
    assert.equal((await pool.query('SELECT next_allowed_at FROM marketplace_sync_budgets')).rows[0].next_allowed_at.getTime(), unrelated.getTime());

    await t.test('Ozon in-sale stock resumes from the saved cursor after a wait', async () => {
      const { loadInventory } = await import('./marketplace-inventory.ts');
      await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
      const ciphertext = encryptCredentials({ clientId:'99', apiKey:'fixture-sellable' });
      const row = (await pool.query(`INSERT INTO marketplace_connections(company_id,marketplace,store_name,credentials_ciphertext)
        VALUES($1,'ozon','fixture-sellable',$2) RETURNING id`, [companyId,ciphertext])).rows[0];
      const ozon = { ...connection, id:row.id, marketplace:'ozon', credentialsCiphertext:ciphertext };
      const params = { inventorySource:'ozon-sellable-stock', sourceVersion:4 } as const;
      const cursors: Array<string | undefined> = [];
      const fetchMock = t.mock.method(globalThis, 'fetch', async (address:string, init:RequestInit) => {
        assert.equal(new URL(address).pathname,'/v4/product/info/stocks');
        const { cursor, filter } = JSON.parse(String(init.body));
        assert.equal(filter.visibility,'IN_SALE');
        cursors.push(cursor);
        return Response.json({ total_items:2, cursor:cursor ? 'last' : 'second',
          items:[{ offer_id:cursor ? 'second' : 'first', stocks:[{ type:'fbo', present:3, reserved:1 }] }] });
      });
      try {
        await assert.rejects(sharedDataset(ozon,'inventory',params),SyncDeferred);
        const inventory = { ...handlers, inventory: () => loadInventory('ozon',{ clientId:'99', apiKey:'fixture-sellable' },'ozon-sellable-stock','','') };
        assert.equal(await workOne(inventory),true);
        const saved = (await pool.query('SELECT state,partial_result FROM marketplace_sync_jobs')).rows[0];
        assert.equal(saved.state,'waiting');
        assert.ok(saved.partial_result);
        await pool.query('TRUNCATE marketplace_sync_pages,marketplace_sync_budgets');
        await pool.query('UPDATE marketplace_sync_jobs SET next_attempt_at=now()');
        assert.equal(await workOne(inventory),true);
        const result = await sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(ozon,'inventory',params);
        assert.deepEqual(cursors,[undefined,'second']);
        assert.deepEqual(result.rows.map(item=>[item.article,item.available]),[['first',2],['second',2]]);
      } finally { fetchMock.mock.restore(); }
    });

    // On startup, a failed refresh must not prevent already queued work
    // from running. Jobs whose persisted deadline is in the future still wait.
    await pool.query('TRUNCATE marketplace_sync_jobs,marketplace_sync_pages,marketplace_sync_budgets');
    await assert.rejects(sharedDataset(connection, 'finance', { from: 'overdue' }), SyncDeferred);
    await assert.rejects(sharedDataset(connection, 'finance', { from: 'future' }), SyncDeferred);
    await pool.query("UPDATE marketplace_sync_jobs SET state='waiting',next_attempt_at=CASE WHEN params->>'from'='future' THEN now()+interval '30 minutes' ELSE now()-interval '1 minute' END");
    const originalQuery = pool.query;
    let seedFailed = false;
    const queryMock = t.mock.method(pool, 'query', function (...args: Parameters<typeof originalQuery>) {
      if (typeof args[0] === 'string' && args[0].includes("marketplace IN ('ozon','wildberries')")) {
        seedFailed = true;
        return Promise.reject(new Error('Fixture: scheduler query failed'));
      }
      return Reflect.apply(originalQuery, pool, args);
    });
    const stop = startMarketplaceSync(handlers);
    try {
      const deadline = Date.now() + 5000;
      const getJobs = () => pool.query("SELECT params->>'from' AS period, state FROM marketplace_sync_jobs ORDER BY period");
      let jobs = await getJobs();
      while (jobs.rows[1]?.state !== 'ready' && Date.now() < deadline) {
        await delay(25);
        jobs = await getJobs();
      }
      assert.equal(seedFailed, true);
      assert.deepEqual(jobs.rows, [
        { period: 'future', state: 'waiting' },
        { period: 'overdue', state: 'ready' },
      ]);
    } finally {
      stop();
      queryMock.mock.restore();
    }

    const stopScheduled = startMarketplaceSync({
      ...handlers,
      attention: async () => ({ groups: [] }),
    });
    try {
      const deadline = Date.now() + 5000;
      const scheduled = () => pool.query("SELECT kind FROM marketplace_sync_jobs WHERE connection_id=$1 AND kind='attention'", [connection.id]);
      let result = await scheduled();
      while (!result.rowCount && Date.now() < deadline) {
        await delay(25);
        result = await scheduled();
      }
      assert.equal(result.rowCount, 1, 'the dashboard attention source is scheduled without a page request');
    } finally { stopScheduled(); }
  } finally { await pool.end(); }
});
