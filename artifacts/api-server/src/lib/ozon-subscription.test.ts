import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOzonSubscription,safeSellerInfo,metricAccessReason,PREMIUM_REQUIRED,loadOzonInboxCounter} from './ozon-subscription.ts';
import {assertReplaySafe,syncContext} from './sync-context.ts';
import { confirmedOzonInboxReply, loadOzonInboxEntries, prepareOzonInboxReply, safeOzonInboxPage, prepareOzonReviewComments, parseOzonReviewComments } from './ozon-inbox.ts';

test('seller-info distinguishes the exact Ozon subscription tiers',()=>{
  for(const [type,label,advanced] of [['UNSPECIFIED','Без Премиум',false],['PREMIUM_LITE','Premium Lite',false],['PREMIUM','Premium',false],['PREMIUM_PLUS','Premium Plus',true],['PREMIUM_PRO','Premium Pro',true]] as const){
    const actual=parseOzonSubscription({subscription:{type,is_premium:type!=='UNSPECIFIED'}});
    assert.equal(actual.type,type);assert.equal(actual.label,label);assert.equal(actual.advancedAnalytics,advanced);
  }
});
test('unknown or contradictory subscription replies never grant or invent a tier',()=>{
  assert.equal(parseOzonSubscription({}).type,'UNKNOWN');
  assert.equal(parseOzonSubscription({subscription:{type:'Профессиональный',is_premium:true}}).advancedAnalytics,null);
  assert.equal(parseOzonSubscription({subscription:{type:'PREMIUM_PRO',is_premium:false}}).type,'UNKNOWN');
  assert.equal(parseOzonSubscription({subscription:{type:'UNSPECIFIED',is_premium:true}}).type,'UNKNOWN');
});
test('only subscription fields survive the seller-info privacy boundary',()=>{
  assert.deepEqual(safeSellerInfo({company:{inn:'private-tax-id',legal_name:'private-name'},ratings:[{premium:true}],subscription:{type:'PREMIUM_PLUS',is_premium:true,secret:'private'}}),{subscription:{type:'PREMIUM_PLUS',is_premium:true}});
});
test('subscription labels cannot conceal permissions, rate limits or transport failures',()=>{
  const lite=parseOzonSubscription({subscription:{type:'PREMIUM_LITE',is_premium:true}});
  const plus=parseOzonSubscription({subscription:{type:'PREMIUM_PLUS',is_premium:true}});
  assert.equal(metricAccessReason(lite,'Ozon не передал показатель «просмотры».'),'Ozon не передал показатель «просмотры».');
  for(const message of ['Ошибка HTTP 401','Права API отклонены: 403','Данные загружаются в фоне.','Площадка не ответила.'])assert.equal(metricAccessReason(lite,message),message);
  assert.equal(metricAccessReason(undefined,'subscription gate',true),PREMIUM_REQUIRED);
  assert.notEqual(metricAccessReason(plus,'subscription gate',true),PREMIUM_REQUIRED);
  assert.equal(metricAccessReason(undefined,'Ozon не передал показатель.'),'Ozon не передал показатель.');
});

test('Ozon reviews and questions use their separate counters and preserve zero', async () => {
  const requests: string[] = [];
  await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    requests.push(new URL(url).pathname);
    assert.equal(init.method, 'POST');
    assert.equal(init.body, '{}');
    return url.endsWith('/review/count')
      ? Response.json({ total: 4, new: 0, unprocessed: 99 })
      : Response.json({ all: 0, new: '0', unprocessed: 0 });
  } }, async () => {
    const credential = { clientId: 'mock', apiKey: 'mock' };
    assert.deepEqual(await loadOzonInboxCounter(credential, 'reviews'), { count: 4, newCount: 0, unprocessedCount: undefined });
    assert.deepEqual(await loadOzonInboxCounter(credential, 'questions'), { count: 0, newCount: undefined, unprocessedCount: 0 });
  });
  assert.deepEqual(requests, ['/v2/review/count', '/v1/question/count']);
});

test('Ozon list access and the reply grant are checked separately for each feature', async () => {
  const credentials = { clientId: 'mock', apiKey: 'mock' };
  await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    const path = new URL(url).pathname;
    assertReplaySafe(url, init.method ?? 'GET');
    if (path === '/v1/roles') return Response.json({ roles: [{ methods: ['/v1/question/answer/create'] }] });
    if (path === '/v2/review/list') {
      assert.equal(JSON.parse(String(init.body)).limit, 20);
      return Response.json({ reviews: [], has_next: false });
    }
    assert.equal(path, '/v1/question/list');
    assert.equal(JSON.parse(String(init.body)).last_id, 'page2');
    return Response.json({ questions: [{ id: 'question1', sku: 123, text: 'Какой размер?', author_name: 'Лишнее поле' }], has_next: true, last_id: 'page3' });
  } }, async () => {
    assert.deepEqual(await loadOzonInboxEntries(credentials, 'reviews'), { items: [], next: null, canReply: false, incomplete: false });
    const report = await loadOzonInboxEntries(credentials, 'questions', 'page2');
    assert.deepEqual(report, { items: [{ id: 'question1', sku: '123', text: 'Какой размер?', date: '', rating: null }],
      next: 'page3', canReply: true, incomplete: false });
    const submission = prepareOzonInboxReply(credentials, 'questions', report.items[0]!, 'Размер M')!;
    assert.equal(new URL(submission.url).pathname, '/v1/question/answer/create');
    assert.throws(() => assertReplaySafe(submission.url, 'POST'));
    assert.deepEqual(JSON.parse(String(submission.init.body)), { question_id: 'question1', sku: 123, text: 'Размер M' });
    assert.equal(confirmedOzonInboxReply({ answer_id: 'answer1' }, submission.result), true);
    assert.equal(confirmedOzonInboxReply({}, submission.result), false);
    assert.equal(prepareOzonInboxReply(credentials, 'questions', { id: 'question1', sku: '' }, 'Размер M'), null);
    const reviewReply = prepareOzonInboxReply(credentials, 'reviews', { id: 'review1', sku: '' }, 'Спасибо за отзыв')!;
    assert.equal(new URL(reviewReply.url).pathname, '/v1/review/comment/create');
    assert.throws(() => assertReplaySafe(reviewReply.url, 'POST'));
    assert.deepEqual(JSON.parse(String(reviewReply.init.body)), { review_id: 'review1', text: 'Спасибо за отзыв' });
    assert.equal(confirmedOzonInboxReply({ comment_id: 'comment1' }, reviewReply.result), true);
  });
  let checkedRoles = false;
  await syncContext.run({ deferredUntil: [], fetch: async url => {
    if (url.endsWith('/v1/roles')) checkedRoles = true;
    return Response.json({}, { status: 403 });
  } }, async () => {
    await assert.rejects(() => loadOzonInboxEntries(credentials, 'reviews'), /HTTP 403/);
  });
  assert.equal(checkedRoles, false);
});

test('Ozon cached inbox pages retain product and message fields without customer metadata', () => {
  const page = safeOzonInboxPage('/v1/question/list', {
    questions: [{ id: 'item1', sku: '123', text: 'Какой размер?', author_name: 'Покупатель', product_url: 'https://example.invalid' }],
  });
  assert.match(JSON.stringify(page), /Какой размер/);
  assert.doesNotMatch(JSON.stringify(page), /Покупатель|example\.invalid/);
  assert.deepEqual(safeOzonInboxPage('/v1/roles', {
    roles: [{ name: 'Admin', methods: ['/v1/question/answer/create', '/v1/product/update'] }],
  }), { roles: [{ methods: ['/v1/question/answer/create'] }] });
});

test('Ozon review filters and task links use supported API requests', async () => {
  const credentials = { clientId: 'mock', apiKey: 'mock' };
  const example = { id: 'review-1', sku: 123, status: 'VIEWED', rating: 5, comments_amount: 0, photos_amount: 1, author_name: 'private' };
  const since = '2026-12-10T12:10:00.000Z';
  await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assertReplaySafe(url, init.method ?? 'GET');
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body));
    if (path === '/v1/roles') return Response.json({ roles: [{ methods: ['/v1/review/comment/create'] }] });
    if (path === '/v2/review/info') {
      assert.deepEqual(body, { review_id: 'review-1' });
      return Response.json(example);
    }
    if (path === '/v2/review/count') return Response.json({ total: 7, new: 0, viewed: 2 });
    assert.deepEqual(body, {
      limit: 20, last_id: 'page-2', sort_dir: 'ASC', filters: { status: 'VIEWED', published_from: since },
    });
    return Response.json({ reviews: [example, { ...example, id: 'rating-only', photos_amount: 0 }], has_next: true, last_id: 'page-3' });
  } }, async () => {
    const list = await loadOzonInboxEntries(credentials, 'reviews', 'page-2', { oldest: true, status: 'VIEWED', publishedFrom: since });
    const row = { id: 'review-1', sku: '123', text: '', date: '', rating: 5, reviewStatus: 'VIEWED', comments: 0, hasContent: true };
    assert.deepEqual(list, { items: [row, { ...row, id: 'rating-only', hasContent: false }], canReply: true, next: 'page-3', incomplete: false });
    assert.deepEqual((await loadOzonInboxEntries(credentials, 'reviews', '', { id: 'review-1' })).items, [row]);
    assert.deepEqual(await loadOzonInboxCounter(credentials, 'reviews'), { count: 7, newCount: 0, unprocessedCount: 2 });
    assert.doesNotMatch(JSON.stringify(safeOzonInboxPage('/v2/review/info', example)), /private/);
    const command = prepareOzonInboxReply(credentials, 'reviews', row, 'Спасибо', true)!;
    assert.deepEqual(JSON.parse(String(command.init.body)), { review_id: row.id, text: 'Спасибо', mark_review_as_processed: true });
  });
});

test('Ozon review comments show seller publication status without returning author metadata', () => {
  const credentials = { clientId: 'mock', apiKey: 'mock' };
  const request = prepareOzonReviewComments(credentials, 'review-1');
  assert.deepEqual(JSON.parse(String(request.body)), { review_id: 'review-1', limit: 100, offset: 0, sort_dir: 'DESC' });
  const comments = parseOzonReviewComments({ comments: [
    { id: '123', text: 'Спасибо', is_owner: true, is_published: false, is_rejected: true, deviation_reason: 'Модерация', author: 'private' },
  ] });
  assert.deepEqual(comments, [
    { id: '123', text: 'Спасибо', date: '', seller: true, rejected: true, published: false, reason: 'Модерация' },
  ]);
});
