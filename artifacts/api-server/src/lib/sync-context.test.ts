import test from 'node:test';
import assert from 'node:assert/strict';
import { loadWbCatalogPrices } from './marketplace-catalog.ts';
import { syncPolicy, assertReplaySafe, retryAtFromHeaders, packSyncResult, unpackSyncResult, syncContext, providerFetch, SyncDeferred, mergeSyncStatuses, providerTransportFailure, deferredRetryAt } from './sync-context.ts';
import { campaignScheduleTiming, campaignTimingWithSkip, expiredCampaignWindow, nextCampaignInterval } from './campaign-schedule-timing.ts';

test('one skipped Moscow campaign interval includes early start and leaves adjacent intervals intact', () => {
  const date = (clock: string) => Date.parse('2026-12-07T' + clock + ':00+03:00');
  const hours = [8, 9, 10, 14];
  for (const early of [0, 15, 30, 45] as const) {
    const from = date('08:00') - early * 60_000;
    const next = date('14:00') - early * 60_000;
    const skip = nextCampaignInterval(hours, early, date('06:00'));
    assert.deepEqual(skip, { from, until: date('11:00') });
    assert.equal(campaignTimingWithSkip(hours, early, skip, date('07:00')).nextAt, next);
    assert.equal(campaignTimingWithSkip(hours, early, skip, from).scheduled, false);
    assert.equal(campaignTimingWithSkip(hours, early, skip, date('10:59')).nextAt, next);
    assert.equal(campaignTimingWithSkip(hours, early, skip, next).scheduled, true);
    assert.equal(nextCampaignInterval(hours, early, date('09:00'))?.from, next);
  }
});

test('early starts form one uninterrupted Moscow interval across midnight and the week boundary', () => {
  const start = Date.parse('2026-12-06T19:15:00Z');
  const end = Date.parse('2026-12-06T23:00:00Z');
  const slots = [167, 0, 1];
  assert.equal(campaignScheduleTiming(slots, 45, start - 1).nextAt, start);
  for (const now of [start, start + 45 * 60_000, end - 1]) {
    assert.deepEqual(campaignScheduleTiming(slots, 45, now), { scheduled: true, since: start, nextAt: end });
  }
  assert.equal(campaignScheduleTiming(slots, 45, end).scheduled, false);
});

test('transient returns failures back off without shortening marketplace limits', () => {
  const now = Date.parse('2026-12-05T07:00:00Z');
  const minute = 60_000;
  assert.equal(deferredRetryAt(new SyncDeferred(now + minute, 'network'), 3, now, 30), now + 4 * minute);
  assert.equal(deferredRetryAt(new SyncDeferred(now + minute, 'network'), 12, now, 30), now + 30 * minute);
  assert.equal(deferredRetryAt(new SyncDeferred(now + 60 * minute, 'provider'), 12, now, 30), now + 60 * minute);
  assert.equal(deferredRetryAt(new SyncDeferred(now + minute, 'budget'), 12, now, 30), now + minute);
});

test('transport diagnostics distinguish connection failures without exposing error details', () => {
  const failure = new TypeError('secret query string', { cause: new AggregateError([
    Object.assign(new Error('private IP'), { code: 'ECONNRESET' }),
    Object.assign(new Error('private DNS response'), { code: 'ENOTFOUND' }),
  ]) });
  const visible = providerTransportFailure(failure);
  assert.match(visible, /ECONNRESET/);
  assert.match(visible, /ENOTFOUND/);
  assert.doesNotMatch(visible, /secret|private/);
  assert.match(providerTransportFailure(new DOMException('private URL', 'TimeoutError')), /истекло время/);
});

test('WB editor can load seller and size prices without a product catalog snapshot', async () => {
  const priceUrl = 'https://discounts-prices-api.wildberries.ru/api/v2/list/goods/filter?limit=1000&offset=0';
  const prices = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assert.equal(url, priceUrl);
    assert.equal(init.method, 'GET');
    return Response.json({ data: { listGoods: [{
      nmID: 789, vendorCode: ' SKU-1 ', currencyIsoCode4217: 'RUB', discount: 20, editableSizePrice: true,
      sizes: [
        { sizeID: 10, techSizeName: 'S', price: 1500, discountedPrice: 1200, clubDiscountedPrice: 1150 },
        { sizeID: 11, techSizeName: 'M', price: 1750, discountedPrice: 1400 },
      ],
    }] } });
  } }, () => loadWbCatalogPrices({ apiKey: 'fixture' }));
  assert.deepEqual(prices, [{
    externalId: '789', sku: 'SKU-1', shown: '1200.00',
    sizePrices: [
      { id: '10', label: 'S', price: 1500, discounted: 1200, club: 1150 },
      { id: '11', label: 'M', price: 1750, discounted: 1400, club: null },
    ],
    setup: { currency: 'RUB', discount: 20, bySize: true, sizes: [
      { id: 10, label: 'S', price: 1500 }, { id: 11, label: 'M', price: 1750 },
    ] },
  }]);
});

test('ordinary WB Basic budgets remain independent and conservative', () => {
  assert.equal(syncPolicy('https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products').interval, 1800000);
  assert.equal(syncPolicy('https://statistics-api.wildberries.ru/api/v1/supplier/sales').interval, 7200000);
  assert.equal(syncPolicy('https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed').interval, 43200000);
  assert.throws(() => syncPolicy('https://untrusted.example/api'), /не разрешён/);
});
test('WB scheduling uses a shared status budget and independent budgets per command', () => {
  const origin = 'https://advert-api.wildberries.ru';
  const status = syncPolicy(origin + '/adv/v1/promotion/count');
  const start = syncPolicy(origin + '/adv/v0/start?id=1');
  const pause = syncPolicy(origin + '/adv/v0/pause?id=1');
  assert.equal(status.interval, 15 * 60_000);
  assert.equal(start.interval, 12 * 60_000);
  assert.equal(pause.interval, 12 * 60_000);
  assert.notEqual(start.group, pause.group);
  assert.equal(start.group, syncPolicy(origin + '/adv/v0/start?id=2').group);
  assert.throws(() => assertReplaySafe(origin + '/adv/v0/start?id=1', 'GET'));
});
test('POST read methods can resume, while writes and redirects cannot enter the worker', () => {
  assert.doesNotThrow(() => assertReplaySafe('https://api-seller.ozon.ru/v3/product/list','POST'));
  const wbCampaignHistory = 'https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products/history';
  assert.doesNotThrow(() => assertReplaySafe(wbCampaignHistory, 'POST'));
  assert.equal(syncPolicy(wbCampaignHistory).group, 'wb:funnel');
  assert.equal(syncPolicy(wbCampaignHistory).interval, 30 * 60_000);
  assert.throws(() => assertReplaySafe(wbCampaignHistory, 'PUT'));
  assert.throws(() => assertReplaySafe('https://api-seller.ozon.ru/v1/product/import','POST'));
  assert.throws(() => assertReplaySafe('https://evil.example/v3/product/list','POST'));
  assert.throws(() => assertReplaySafe('https://statistics-api.wildberries.ru/api/v1/supplier/sales','DELETE'));
});
test('Retry-After HTTP dates and WB duration headers never cause an early retry', () => {
  const now = Date.parse('2026-11-20T00:00:00Z');
  assert.equal(retryAtFromHeaders(new Headers({ 'Retry-After': '7200' }), now, 60000), now + 7200000);
  assert.equal(retryAtFromHeaders(new Headers({ 'Retry-After': 'Fri, 20 Nov 2026 03:00:00 GMT' }), now, 60000), now + 10800000);
  assert.equal(retryAtFromHeaders(new Headers({ 'X-Ratelimit-Reset': '1800' }), now, 60000), now + 1800000);
  assert.equal(retryAtFromHeaders(new Headers({ 'X-Ratelimit-Retry': '3600', 'Retry-After': '1' }), now, 60000), now + 3600000);
  assert.equal(retryAtFromHeaders(new Headers({ 'X-Ratelimit-Retry': '30', 'Retry-After': '7200' }), now, 60000), now + 7200000);
});
test('persisted snapshots restore Map entries and nulls after a process restart', () => {
  const snapshot = { daily: new Map([['2026-11-20', { value: 0, missing: null }]]) };
  const restored = unpackSyncResult<typeof snapshot>(packSyncResult(snapshot));
  assert.ok(restored.daily instanceof Map);
  assert.deepEqual(restored.daily.get('2026-11-20'), { value: 0, missing: null });
});
test('worker context does not leak between concurrently served stores', async () => {
  const run = (store: string) => syncContext.run({ deferredUntil: [], fetch: async () => new Response(store) }, async () => (await providerFetch('https://example.invalid', {})).text());
  assert.deepEqual(await Promise.all([run('A'), run('B')]), ['A', 'B']);
  assert.equal(syncContext.getStore(), undefined);
  assert.ok(new SyncDeferred(Date.now() + 60000).message.includes('в фоне'));
});
test('a combined finance report discloses its oldest and waiting store',()=>{
  const combined=mergeSyncStatuses([
    {state:'ready',stale:false,updatedAt:'2026-11-20T10:00:00Z',nextAttemptAt:'2026-11-20T12:00:00Z'},
    {state:'waiting',stale:true,updatedAt:'2026-11-19T10:00:00Z',nextAttemptAt:'2026-11-20T18:00:00Z'},
  ]);
  assert.equal(combined.stale,true);assert.equal(combined.state,'waiting');
  assert.equal(combined.updatedAt,'2026-11-19T10:00:00Z');assert.equal(combined.nextAttemptAt,'2026-11-20T18:00:00Z');
});
test('an overdue check records only a closed start window including the configured lead', () => {
  const timestamp = (hour: string) => Date.parse('2026-12-07T' + hour + ':00+03:00');
  const hours = [8, 9, 10];
  assert.equal(expiredCampaignWindow(hours, 30, null, timestamp('07:30'), timestamp('08:10')), null);
  assert.deepEqual(expiredCampaignWindow(hours, 30, null, timestamp('07:30'), timestamp('11:12')),
    { from: timestamp('07:30'), until: timestamp('11:00') });
  assert.equal(expiredCampaignWindow(hours, 30, { from: timestamp('07:30'), until: timestamp('11:00') },
    timestamp('07:30'), timestamp('11:12')), null);
});
