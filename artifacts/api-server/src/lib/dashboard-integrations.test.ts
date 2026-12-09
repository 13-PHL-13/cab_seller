import { confirmedPhotoIntervals, countPhotoIntervalOrders, summarizePhotoIntervals, type PhotoConfirmation } from "./photo-interval-orders.ts";
import assert from 'node:assert/strict';
import { parseQuality } from './marketplace-quality.ts';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { loadWbPublicationErrors, safePublicationPage, wbPublicationIssue } from './product-publication-status.ts';
import { loadAttention } from './marketplace-attention.ts';
import { actionProductCommand, actionProductListReady, campaignCommand, loadActionProducts, loadOzonSearchTerms, loadWbCampaignBid, loadWbClusterSettings, performanceHeaders, wbClusterCommand, type Action, type ActionProduct, type Campaign } from './marketplace-promotion.ts';
import { matchOzonPaidOrders, parseOzonPaidOrders } from './ozon-paid-orders.ts';

test('дату оплаты за заказ Ozon сверяем по отправлению, SKU и московскому времени', () => {
  const rows = parseOzonPaidOrders('Период отчёта\nДата;Номер заказа;SKU;SKU продвигаемого товара;Количество\n09.12.2026;901-0001;123;555;2\n09.12.2026;901-0001;123;555;2\n09.12.2026;901-0001;555;555;1');
  const source = 'Ozon FBO' as const;
  const result = matchOzonPaidOrders(rows,[{source,lines:[{source,id:'posting:0',orderNumber:'901-0001-1',
    ozonOrderNumber:'901-0001',ozonSku:'123',date:'2026-12-09',orderedAt:'2026-12-08T20:55:00Z',
    sku:'SKU-123',name:'Учебный товар',units:2,amount:100,location:'',status:'delivering',category:'order',reason:''}]}]);
  assert.deepEqual(result,{days:[{date:'2026-12-08',orders:2}],unmatched:1});
  assert.throws(()=>parseOzonPaidOrders('Дата;Кампания;Заказы\n08.12.2026;3;6'));
});
import { assertReplaySafe, SyncDeferred, syncContext, syncPolicy } from './sync-context.ts';
import { loadInventory, loadOzonPickupBarcode, platformStockAmounts, safeInventoryPage, wbStockSummaryWindow } from './marketplace-inventory.ts';
import { sellerActionCommand } from './ozon-seller-actions.ts';
import { inspectOzonRealizationReport, parseOzonTableAmounts, placementReportColumns } from './ozon-report-table.ts';
import { directSupplyRequest, directSupplyTarget } from './ozon-direct-supply.ts';
import { campaignActivityState, campaignEarlyMinutes, campaignOrderHours, campaignOrderSources, campaignScheduleAction, campaignScheduleHours, campaignScheduleTiming, latestCampaignStatus, moscowHourSlot, ozonPlanningWindow } from './wb-campaign-planning.ts';
import { photoCatalogCard, photoPlan, photoRotation, timedPhotoSlot, photoTestDuration, photoUploadFormat, photoSize, photoStockCoverage, stockSupportedPhotoDays, summarizePhotoOrders, summarizePhotoSamples, verifiedPhotoSample, PHOTO_ROTATION_MINUTES } from './wb-photo-plan.ts';

test('Ozon temporary token failures retain the provider retry time without exposing its response', async t => {
  const credentials = { clientId: 'fixture', apiKey: 'fixture-key',
    performance: { clientId: 'fixture-token-check', clientSecret: 'fixture-secret' } };
  t.mock.method(globalThis, 'fetch', async () =>
    new Response('fixture-secret', { status: 503, headers: { 'Retry-After': '90' } }));
  const started = Date.now();
  await assert.rejects(performanceHeaders(credentials), error =>
    error instanceof SyncDeferred && error.retryAt >= started + 90_000 && error.problem === 'provider' &&
    error.message.includes('HTTP 503') && !error.message.includes('fixture-secret'));
});

test('stock coverage needs separate boundary observations for the same photo', () => {
  const now = Date.parse('2026-12-05T10:00:00Z');
  const before = { variant: 'a' as const, snapshotAt: now - 7_200_000, observedAt: now - 3_600_000, aggregate: false, quantity: 3 };
  const after = { ...before, snapshotAt: now, observedAt: now };
  const coverage = (observation: typeof before) => Object.values(photoStockCoverage('a', before.observedAt, now, before, observation))[0];
  assert.equal(coverage(after)?.stock, 'available');
  assert.equal(coverage({ ...after, quantity: 0 })?.stock, 'unknown');
  assert.equal(coverage({ ...after, snapshotAt: before.snapshotAt })?.stock, 'unknown');
  assert.deepEqual(photoStockCoverage('a', now - 4 * 3_600_000, now, before, after), {});
  assert.deepEqual(stockSupportedPhotoDays({ '2026-12-05': 'a' }, {
    '2026-12-05T07:00:00.000Z': { variant:'a', stock:'available', seconds:86_400 },
  }), {});
});

test('publication diagnostics keep the correct article, attempt and errors', async t => {
  const cleaned = safePublicationPage('/v1/product/import/info', { result: { items: [
    { offer_id: 'A', status: 'failed', errors: [{ field: 'vat', message: 'Неверная ставка', hidden: 'private' }] },
    { offer_id: 'B', status: 'imported', errors: [{ code: 'warning' }] },
  ] } });
  assert.deepEqual(cleaned.items, [
    { sellerSku: 'A', status: 'rejected', issues: [{ field: 'vat', message: 'Неверная ставка' }] },
    { sellerSku: 'B', status: 'accepted', issues: [{ field: '', message: 'warning' }] },
  ]);
  const updatedAt = '2026-12-04T12:00:00Z';
  const prev = { updatedAt: '2026-12-04T11:00:00Z', vendorCodes: ['A'], errors: { A: ['Старая ошибка'] } };
  const cursor = { updatedAt, batchUUID: 'batch-1' };
  const url = 'https://content-api.wildberries.ru/content/v2/cards/error/list';
  assertReplaySafe(url, 'POST');
  assert.equal(syncPolicy(url).interval, 30 * 60_000);
  const calls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (address: string, input: RequestInit) => {
    assert.equal(address, url);
    calls.push(JSON.parse(String(input.body)));
    const data = calls.length === 1
      ? { items: [{ updatedAt, vendorCodes: ['A', 'B'], errors: { A: ['Новая ошибка'], B: ['Соседний товар'] } }], cursor: { ...cursor, next: true } }
      : { items: [prev], cursor: { ...cursor, next: false } };
    return new Response(JSON.stringify(safePublicationPage('/content/v2/cards/error/list', { data, error: false })));
  });
  const response = await loadWbPublicationErrors({ apiKey: 'fixture' });
  assert.deepEqual(calls[1], { cursor: { limit: 100, ...cursor }, order: { ascending: false } });
  assert.equal(response.partial, false);
  assert.equal(wbPublicationIssue(response.items, 'A', new Date('2026-12-04T11:30:00Z'))?.issues[0].message, 'Новая ошибка');
  assert.equal(wbPublicationIssue(response.items, 'A', new Date('2026-12-04T12:30:00Z')), undefined);
});

test('photo uploads require decodable JPEG, PNG or WebP pixels', async () => {
  const source = sharp({ create: { width: 700, height: 900, channels: 3, background: '#2c7867' } });
  for (const format of ['png', 'jpeg', 'webp'] as const) {
    const image = await source.clone().toFormat(format).toBuffer();
    assert.deepEqual(await photoSize(image), { width: 700, height: 900 });
    assert.equal(await photoSize(image.subarray(0, Math.floor(image.length / 2))), null);
  }
  const jpegWithoutPixels = Buffer.from('ffd8ffc0001108038402bc03011100021100031100ffd9', 'hex');
  assert.equal(await photoSize(jpegWithoutPixels), null);
  assert.equal(await photoSize(Buffer.from('text disguised as a photo.jpg')), null);
  const rotated = await source.clone().jpeg().withMetadata({ orientation: 6 }).toBuffer();
  assert.deepEqual(await photoSize(rotated), { width: 900, height: 700 });
});
import { ozonPhotoGallery, ozonPhotoImport, ozonPhotoStat, selectOzonPhotoCard } from './ozon-photo-contract.ts';
import { loadMarketplaceOrders, orderUnitsByDay, type OrderLine } from './marketplace-orders.ts';
import { applyOzonPostings } from './marketplace-data.ts';

test('confirmed postings fill a delayed Ozon chart without adding cancelled or duplicate lines', () => {
  const date = '2026-12-04';
  const order: OrderLine = { id: 'one', orderNumber: 'one', date, source: 'Ozon FBO', sku: 'one', name: 'Test',
    units: 3, amount: 450, location: '', status: 'delivering', category: 'order', reason: '' };
  const data = orderUnitsByDay([{ source: 'Ozon FBO', lines: [order, order, { ...order, id: 'cancelled', category: 'cancelled' }] },
    { source: 'Ozon FBS', lines: [], error: 'waiting' }], 'ozon', date, date);
  const point = { date, orders: 0, revenue: 0, units: 0, views: 0, cartAdds: 0, missing: { orders: false, revenue: false } };
  assert.equal(data.complete, false);
  const partial = { dayOpen: true, complete: false, analyticPresent: true, analyticStale: true };
  assert.equal(applyOzonPostings(point, undefined, partial), false);
  assert.equal(point.missing.orders, true);
  assert.equal(applyOzonPostings(point, data.totals.get(date), partial), true);
  assert.deepEqual([point.orders, point.revenue], [3, 450]);
  assert.equal(applyOzonPostings(point, { units: 2, amount: 350 }, { ...partial, complete: true, analyticStale: false }), false);
  assert.equal(point.orders, 3);

  const previousDay = { ...point, orders: 0, revenue: 0, missing: { orders: false, revenue: false } };
  const closed = { ...partial, dayOpen: false };
  assert.equal(applyOzonPostings(previousDay, undefined, closed), false);
  assert.equal(previousDay.missing.orders, false);
  assert.equal(applyOzonPostings(previousDay, data.totals.get(date), closed), true);
  assert.deepEqual([previousDay.orders, previousDay.revenue], [3, 450]);
});

test('non-ad photo tests pair weekdays and retain completely covered zero-order days', () => {
  const samples = { '2026-11-02': 'a', '2026-11-09': 'b', '2026-11-03': 'a' } as const;
  const units = new Map([['2026-11-09', 2], ['2026-11-03', 10]]);
  assert.deepEqual(summarizePhotoOrders(samples, units, true), {
    mode: 'orders', a: { dates: ['2026-11-02'], units: 0 }, b: { dates: ['2026-11-09'], units: 2 }, higher: 'b',
  });
  assert.equal(summarizePhotoOrders(samples, units, false).higher, null);
});

test('WB fallback warehouse report excludes goods in transit and repeated warehouse subtotals', async () => {
  const id = '219eaecf-e532-4bd8-9f15-8036ec1b042d';
  const result = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assertReplaySafe(url, init.method!);
    const path = new URL(url).pathname;
    if (path.endsWith('/warehouse_remains')) return Response.json({ data: { taskId: id } });
    if (path.endsWith('/' + id + '/status')) return Response.json({ data: { status: 'done' } });
    assert.ok(path.endsWith('/' + id + '/download'));
    return Response.json([{ nmId: 123, warehouses: [{ warehouseName: 'To the client', quantity: 8 },
      { warehouseName: 'Total in warehouses', quantity: 0 }] },
    { nmId: 456, warehouses: [{ warehouseName: 'Total in warehouses', quantity: 4 }, { warehouseName: 'Minsk', quantity: 4 }] }]);
  } }, () => loadInventory('wildberries', { apiKey: 'fixture' }, 'wb-warehouse-remains', '', ''));
  assert.deepEqual([...platformStockAmounts(result, 'wildberries')], [['sku:123', 0], ['sku:456', 4]]);
});

test('Ozon realization diagnostics expose column presence without any report values', () => {
  const csv = Buffer.from('Номер отправления;Артикул;Количество;Дата реализации;Дата возврата;Вид операции\n' +
    'private-order;private-product;1;2026-11-25;2026-11-28;Возврат');
  assert.deepEqual(inspectOzonRealizationReport(csv), {
    posting: true, product: true, quantity: true, saleDate: true, returnDate: true, operation: true,
  });
});

test('pickup returns use collection status and keep label codes out of saved rows', async () => {
  const ozon = { returns: [{ id: '1', product: { offer_id: 'SKU', name: 'Товар', quantity: 1 },
    target_place: { name: 'ПВЗ', address: 'Улица 1' }, storage: { arrived_moment: '2026-12-01T00:00:00Z' },
    logistic: { barcode: 'private-label' } }], has_next: true };
  const wb = { count: 3, report: [
    { srid: 'ready', nmId: 42, dstOfficeAddress: 'Улица 2', readyToReturnDt: '2026-12-01', completedDt: null, returnStatus: 'Готов к выдаче', kiz: 'private-code' },
    { srid: 'received', nmId: 43, dstOfficeAddress: 'Улица 2', readyToReturnDt: '2026-12-01', completedDt: '2026-12-02', returnStatus: 'Готов к выдаче' },
    { srid: 'in-transit', nmId: 44, dstOfficeAddress: 'Улица 2', readyToReturnDt: '2026-12-01', returnStatus: 'В пути в ПВЗ' },
  ] };
  await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    const path = new URL(url).pathname;
    assertReplaySafe(url, init.method ?? 'GET');
    if (path === '/v1/returns/list') assert.equal(JSON.parse(String(init.body)).filter.visual_status_name, 'ArrivedAtReturnPlace');
    else assert.equal(new URL(url).searchParams.get('status'), 'active');
    const page = safeInventoryPage(path, path === '/v1/returns/list' ? ozon : wb);
    assert.doesNotMatch(JSON.stringify(page), /private-/);
    return Response.json(page);
  } }, async () => {
    const ozonResult = await loadInventory('ozon', { clientId: 'client', apiKey: 'test' }, 'ozon-pvz-returns', '', '');
    assert.equal(ozonResult.rows[0]?.destination, 'ПВЗ · Улица 1');
    assert.equal(ozonResult.more, true);
    const wbResult = await loadInventory('wildberries', { apiKey: 'test' }, 'wb-pvz-returns', '', '2026-12-03');
    assert.deepEqual(wbResult.rows.map(row => row.id), ['ready']);
  });
});

test('WB returns resume from the saved offset after a provider delay', async () => {
  const offsets: string[] = [];
  const from = '2026-11-27', to = '2026-12-03';
  const keys = { apiKey: 'test' };
  const row = (srid: string) => ({ srid, nmId: 42, readyToReturnDt: to, returnStatus: 'Готов к выдаче' });
  const first = await syncContext.run({ deferredUntil: [], fetch: async url => {
    const offset = new URL(url).searchParams.get('offset')!;
    offsets.push(offset);
    if (offset === '0') return Response.json({ count: 2, report: [row('first')] });
    throw new SyncDeferred(Date.now() + 60000, 'provider');
  } }, () => loadInventory('wildberries', keys, 'wb-pvz-returns', from, to));
  assert.equal(first.more, true);
  assert.equal(first.continuation?.cursor, 1);
  const sourceTimes: number[] = [];
  const last = await syncContext.run({ deferredUntil: [], sourceTimes, inventoryProgress: first, fetch: async url => {
    offsets.push(new URL(url).searchParams.get('offset')!);
    return Response.json({ count: 2, report: [row('second')] });
  } }, () => loadInventory('wildberries', keys, 'wb-pvz-returns', from, to));
  assert.deepEqual(offsets, ['0', '1', '1']);
  assert.deepEqual(last.rows.map(row => row.id), ['first', 'second']);
  assert.equal(last.more, false);
  assert.deepEqual(sourceTimes, [first.continuation?.startedAt]);
});

test('pickup barcode accepts Ozon PNG and JSON envelope', async () => {
  const fixture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jENcAAAAASUVORK5CYII=', 'base64');
  for (const response of [new Response(fixture), Response.json({ file_content: fixture.toString('base64') })]) {
    await syncContext.run({ deferredUntil: [], fetch: async url => {
      assert.equal(new URL(url).pathname, '/v1/return/giveout/get-png');
      return response;
    } }, async () => {
      assert.equal(await loadOzonPickupBarcode({ clientId: 'client', apiKey: 'test' }, async () => 0), fixture.toString('base64'));
    });
  }
});

test('WB heatmap uses Moscow hours and excludes cancellations and unrelated cards', () => {
  const line: OrderLine = { id: '1', orderNumber: '1', date: '2026-12-07', orderedAt: '2026-12-06T22:01:00Z',
    wbItemId: '901', sku: 'test', name: 'test', source: 'ВБ', units: 1, amount: 250, location: '', status: '',
    category: 'order', reason: '' };
  const result = campaignOrderHours([
    line, { ...line, wbItemId: undefined, orderedAt: '2026-12-07T15:30:00' },
    { ...line, wbItemId: '902' }, { ...line, category: 'cancelled' }, { ...line, orderedAt: undefined },
  ], new Set(['901']), new Set(['test']));
  assert.equal(result.hours[1], 1);
  assert.equal(result.hours[15], 1);
  assert.equal(result.hours.reduce((sum, value) => sum + value), 2);
  assert.equal(result.missingHours, 1);
  assert.deepEqual(campaignScheduleHours([167, 2, 167]), [2, 167]);
  assert.deepEqual(campaignScheduleHours([]), []);
  for (const invalid of [[168], [-1], [1.5], ['8']]) assert.equal(campaignScheduleHours(invalid), undefined);
});

test('WB photo tests compare complete documented days and skip an outage during a change', () => {
  const start = '2026-12-03';
  const now = Date.parse('2026-12-05T00:25:00+03:00');
  assert.deepEqual(photoPlan(start, now), { target: 'b', sample: { date: '2026-12-04', variant: 'a' } });
  const before = new Date('2026-12-03T01:00:00+03:00');
  assert.equal(verifiedPhotoSample(start, now, 'a', before, new Date('2026-12-04T21:00:00+03:00')), null);
  assert.equal(verifiedPhotoSample(start, now, 'b', before, new Date('2026-12-04T23:00:00+03:00')), null);
  assert.deepEqual(verifiedPhotoSample(start, now, 'a', before, new Date('2026-12-04T23:00:00+03:00')), { date: '2026-12-04', variant: 'a' });
  assert.equal(photoPlan(start, Date.parse('2026-12-31T00:01:00+03:00')).target, 'original');
});

test('Ozon heatmap aligns FBO and FBS to Moscow and filters by advertising SKU and date', () => {
  const line: OrderLine = { id: '1', orderNumber: '1', date: '2026-12-07', orderedAt: '2026-12-06T22:01:00Z',
    ozonSku: '910', sku: 'article', name: 'product', source: 'Ozon FBO', units: 2, amount: null,
    location: '', status: '', category: 'order', reason: '' };
  const result = campaignOrderHours([
    line, { ...line, source: 'Ozon FBS', orderedAt: '2026-12-07T11:00:00+05:00' },
    { ...line, orderedAt: '2026-12-06T20:00:00Z' }, { ...line, ozonSku: '911' },
    { ...line, category: 'cancelled' }, { ...line, orderedAt: undefined },
  ], new Set(['910']), new Set(['article']), { from: '2026-12-07', to: '2026-12-07' });
  assert.equal(result.hours[1], 2);
  assert.equal(result.hours[9], 2);
  assert.equal(result.hours.reduce((sum, value) => sum + value), 4);
  assert.equal(result.missingHours, 2);
  assert.deepEqual(ozonPlanningWindow(Date.parse('2026-12-06T22:05:00Z')),
    { from: '2026-11-07', to: '2026-12-06', query: { from: '2026-11-06', to: '2026-12-07', sourceVersion: 3 } });
});

test('campaign order coverage distinguishes a confirmed zero from missing orders and preserves a partial Ozon report', () => {
  const retry = '2026-12-06T01:15:00.000Z';
  const fallback = { state: 'waiting', nextAttemptAt: retry, issue: 'Очередь соблюдает лимит.' };
  const waiting = campaignOrderSources([{ source: 'ВБ', lines: [], error: 'ВБ: лимит запросов. Данные загружаются в фоне. Следующая попытка: 04:15.' }], 'wildberries', fallback);
  assert.deepEqual(waiting, { available: [], detail: 'Догружаются заказы: ВБ · лимит запросов.', pending: true, nextOrdersAttemptAt: retry });
  const empty = { source: 'ВБ' as const, lines: [] };
  const ready = { state: 'ready', nextAttemptAt: retry };
  assert.deepEqual(campaignOrderSources([empty], 'wildberries', ready).available, [empty]);
  assert.equal(campaignOrderSources([empty], 'wildberries', ready).detail, undefined);
  const fbo = { source: 'Ozon FBO' as const, lines: [] };
  const fbs = { source: 'Ozon FBS' as const, lines: [], error: 'Площадка отклонила запрос (HTTP 403).' };
  const partial = campaignOrderSources([fbo, fbs], 'ozon', ready);
  assert.deepEqual(partial.available, [fbo]);
  assert.match(partial.detail ?? '', /Ozon FBS.*HTTP 403/);
  assert.equal(partial.nextOrdersAttemptAt, undefined);
});

test('Ozon loads hourly order sources independently without requesting returns', async () => {
  const calls: string[] = [];
  const response = await syncContext.run({
    deferredUntil: [],
    fetch: async (url, init) => {
      calls.push(new URL(url).pathname);
      const body = JSON.parse(String(init.body));
      assert.equal(body.sort_dir, 'ASC');
      assert.equal(Object.hasOwn(body, 'with'), false);
      if (url.includes('/fbs/')) return new Response(null, { status: 500 });
      return Response.json({ has_next: false, postings: [{
        posting_number: '42-1', created_at: '2026-12-03T01:00:00Z', in_process_at: '2026-12-04T13:30:00Z', status: 'delivered',
        products: [{ offer_id: 'article', sku: 910, quantity: 2 }],
      }] });
    },
  }, () => loadMarketplaceOrders('ozon', { apiKey: 'fixture', clientId: 'fixture' }, '2026-12-03', '2026-12-03', true));
  assert.deepEqual(calls.sort(), ['/v3/posting/fbo/list', '/v4/posting/fbs/list']);
  assert.equal(response.sources[0]?.lines[0]?.orderedAt, '2026-12-03T01:00:00Z');
  assert.equal(response.sources[0]?.lines[0]?.ozonSku, '910');
  assert.ok(response.sources[1]?.error);
});

test('Ozon order windows separate Moscow days exactly at midnight', async () => {
  const response = await syncContext.run({
    deferredUntil: [],
    fetch: async (__url, init) => {
      const { filter } = JSON.parse(String(init.body));
      assert.deepEqual(filter, { since: '2026-12-03T21:00:00.000Z', to: '2026-12-04T20:59:59.999Z' });
      return Response.json({ has_next: false, postings: ['2026-12-04T20:59:59Z', '2026-12-04T21:00:00Z'].map(time => ({
        posting_number: time, created_at: time, in_process_at: time, status: 'delivered',
        products: [{ sku: 910, quantity: 1, price: '150' }],
      })) });
    },
  }, () => loadMarketplaceOrders('ozon', { apiKey: 'fixture', clientId: 'fixture' }, '2026-12-04', '2026-12-04', false, true, true));
  assert.deepEqual(response.sources.map(source => source.lines.map(line => [line.date, line.orderedAt])), [
    [['2026-12-04', '2026-12-04T20:59:59Z']], [['2026-12-04', '2026-12-04T20:59:59Z']],
  ]);
});

test('Ozon schedule reconciles the current hour and respects restrictions imposed by the marketplace', () => {
  const active = 'CAMPAIGN_STATE_RUNNING', inactive = 'CAMPAIGN_STATE_INACTIVE';
  assert.equal(moscowHourSlot(new Date('2026-12-06T20:59:59Z')), 167);
  const slot = moscowHourSlot(new Date('2026-12-06T21:00:00Z'));
  assert.equal(slot, 0);
  assert.equal(campaignScheduleAction('ozon', inactive, [0, 1].includes(slot)), 'start');
  assert.equal(campaignScheduleAction('ozon', active, true), null);
  assert.equal(campaignScheduleAction('ozon', active, false), 'pause');
  assert.equal(campaignScheduleAction('ozon', inactive, false), null);
  for (const status of ['ARCHIVED', 'FINISHED', 'STOPPED', 'MODERATION_IN_PROGRESS']) {
    assert.equal(campaignScheduleAction('ozon', 'CAMPAIGN_STATE_' + status, true), null);
  }
  const campaign: Campaign = { id: '12', type: 'SKU', payment: 'CPC', name: 'Fixture', status: inactive, settings: [] };
  assert.deepEqual(campaignCommand('ozon', { campaignId: '12', command: 'start' }, campaign),
    { path: '/api/client/campaign/12/activate', method: 'POST', body: { campaignId: '12' } });
});

test('early-start choices retain the end of the slot and work across midnight', () => {
  const time = (value: string) => Date.parse('2026-12-07T' + value + ':00+03:00');
  for (const [minutes, before, start] of [[15, '07:44', '07:45'], [30, '07:29', '07:30'], [45, '07:14', '07:15']] as const) {
    assert.equal(campaignEarlyMinutes(minutes), minutes);
    assert.equal(campaignScheduleTiming([8], minutes, time(before)).nextAt, time(start));
    assert.equal(campaignScheduleTiming([8], minutes, time(before)).scheduled, false);
    assert.deepEqual(campaignScheduleTiming([8], minutes, time(start)), { scheduled: true, since: time(start), nextAt: time('09:00') });
    assert.equal(campaignScheduleTiming([8], minutes, time('08:59')).scheduled, true);
    assert.equal(campaignScheduleTiming([8], minutes, time('09:00')).scheduled, false);
  }
  for (const value of [-15, 20, 60, '15', null, true]) assert.equal(campaignEarlyMinutes(value), undefined);
  assert.equal(campaignEarlyMinutes(0), 0);
  assert.equal(campaignScheduleTiming([8], 0, time('07:45')).nextAt, time('08:00'));
  assert.deepEqual(campaignScheduleTiming([8, 9], 45, time('08:44')), { scheduled: true, since: time('07:15'), nextAt: time('10:00') });
  assert.equal(campaignScheduleTiming([0], 45, Date.parse('2026-12-06T23:15:00+03:00')).scheduled, true);
  assert.equal(campaignScheduleTiming([], 45, time('07:45')).scheduled, false);
});

test('touching slots form one campaign interval with a single start and a single pause', () => {
  const time = (value: string) => Date.parse('2026-12-07T' + value + ':00+03:00');
  for (const current of ['07:30', '08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '10:59']) {
    assert.deepEqual(campaignScheduleTiming([8, 9, 10], 30, time(current)), {
      scheduled: true, since: time('07:30'), nextAt: time('11:00'),
    });
  }
  assert.equal(campaignScheduleTiming([8, 9, 10], 30, time('07:29')).nextAt, time('07:30'));
  assert.equal(campaignScheduleTiming([8, 9, 10], 30, time('11:00')).scheduled, false);
  assert.deepEqual(campaignScheduleTiming([8, 10], 30, time('09:00')), {
    scheduled: false, since: time('09:00'), nextAt: time('09:30'),
  });
  const wrap = campaignScheduleTiming([167, 0, 1], 15, time('00:00'));
  assert.equal(wrap.since, Date.parse('2026-12-06T22:45:00+03:00'));
  assert.equal(wrap.nextAt, time('02:00'));
  const all = campaignScheduleTiming(Array.from({ length: 168 }, (_, slot) => slot), 45, time('08:00'));
  assert.equal(all.scheduled, true);
  assert.equal(all.since, null);
  assert.ok(all.nextAt > time('11:00'));
});

test('WB starts ready or paused campaigns and pauses active campaigns', () => {
  for (const status of ['4', '11']) {
    assert.equal(campaignScheduleAction('wildberries', status, true), 'start');
    assert.equal(campaignScheduleAction('wildberries', status, false), null);
  }
  assert.equal(campaignScheduleAction('wildberries', '9', true), null);
  assert.equal(campaignScheduleAction('wildberries', '9', false), 'pause');
  for (const status of ['-1', '7', '8', 'unexpected']) {
    assert.equal(campaignScheduleAction('wildberries', status, true), null);
    assert.equal(campaignScheduleAction('wildberries', status, false), null);
  }
});

test('WB pickup returns treats HTTP 204 as a successful empty report', async () => {
  await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assert.equal(new URL(url).pathname, '/api/analytics/v1/item-returns');
    assert.equal(new URL(url).searchParams.get('status'), 'active');
    assert.equal(init.method, 'GET');
    return new Response(null, { status: 204 });
  } }, async () => {
    assert.deepEqual(await loadInventory('wildberries', { apiKey: 'fixture' }, 'wb-pvz-returns', '', '2026-12-04'), { rows: [] });
  });
});

test('WB stock summary uses platform warehouses and preserves a confirmed zero', async () => {
  const window = wbStockSummaryWindow(Date.parse('2026-12-04T21:15:00Z'));
  assert.deepEqual(window, { from: '2026-11-07', to: '2026-12-04' });
  const result = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assertReplaySafe(url, init.method!);
    assert.equal(new URL(url).pathname, '/api/v2/stocks-report/products/products');
    const body = JSON.parse(String(init.body));
    assert.equal(body.stockType, 'wb');
    assert.deepEqual(body.currentPeriod, { start: window.from, end: window.to });
    return Response.json({ data: { items: [
      { nmID: 123, name: 'Товар А', metrics: { stockCount: 0, buyoutCount: 28 } },
      { nmID: 456, name: 'Товар Б', metrics: { buyoutCount: 10 } },
    ] } });
  } }, () => loadInventory('wildberries', { apiKey: 'fixture' }, 'wb-stock-summary', window.from, window.to));
  assert.deepEqual(result.rows.map(row => [row.article, row.available, row.sold]), [['123', 0, 28], ['456', null, 10]]);
});

test('WB cluster reads filter by the selected pair and writes use the documented units', async () => {
  const product = { id: '543', settings: [] };
  const campaign: Campaign = { id: '123', name: 'Тест', type: 'cpm', payment: 'cpm', status: '9', settings: [], placements: ['search'], items: [product] };
  const result = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assertReplaySafe(url, init.method!);
    assert.deepEqual(JSON.parse(String(init.body)), { items: [{ advert_id: 123, nm_id: 543 }] });
    return url.endsWith('/get-bids') ? Response.json({ bids: [
      { advert_id: 123, nm_id: 543, norm_query: 'чехол', bid_kopecks: 4500, currency: 'RUB' },
      { advert_id: 123, nm_id: 999, norm_query: 'чужая', bid_kopecks: 9000 },
    ] }) : Response.json({ items: [{ advert_id: 123, nm_id: 543, norm_queries: ['ткань'] }] });
  } }, () => loadWbClusterSettings('fixture', campaign.id, product.id));
  assert.deepEqual(result.bids, [{ phrase: 'чехол', amount: 45, currency: 'RUB' }]);
  assert.deepEqual(result.minus, ['ткань']);
  assert.equal(wbClusterCommand({ command: 'bid', phrase: 'чехол', amount: '12.50' }, campaign, '999'), null);
  assert.equal(wbClusterCommand({ command: 'bid', phrase: 'чехол', amount: '12.50' }, { ...campaign, payment: 'cpc' }, '543'), null);
  assert.deepEqual(wbClusterCommand({ command: 'bid', phrase: 'чехол', amount: '12.50' }, campaign, '543')?.body,
    { bids: [{ advertId: 123, nmId: 543, normQuery: 'чехол', bidMinorUnits: 1250 }] });
});

test('WB seller warehouse summary keeps the seller and platform scopes separate', async () => {
  const keys = { apiKey: 'fixture' };
  const from = '2026-11-07', to = '2026-12-04';
  const values = await syncContext.run({ deferredUntil: [], fetch: async (_url, init) => {
    const stockType = JSON.parse(String(init.body)).stockType;
    assert.ok(stockType === 'mp' || stockType === 'wb');
    return Response.json({ data: { items: [{ nmID: 123, metrics: { stockCount: stockType === 'mp' ? 7 : 12 } }] } });
  } }, () => Promise.all([
    loadInventory('wildberries', keys, 'wb-stock-summary', from, to),
    loadInventory('wildberries', keys, 'wb-seller-stock-summary', from, to),
  ]));
  assert.deepEqual(values.map(result => [result.rows[0]?.region, result.rows[0]?.available]), [
    ['Все склады ВБ', 12], ['Все склады продавца', 7],
  ]);
});

test('Ozon warehouse reports read the second catalogue page and resume from saved progress', async () => {
  const keys = { clientId: 'fixture', apiKey: 'fixture' };
  for (const source of ['platform-stock', 'seller-stock'] as const) {
    const cursors: string[] = [];
    let stop = true;
    const context = { deferredUntil: [], inventoryProgress: undefined as unknown, fetch: async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const path = new URL(url).pathname;
      if (path === '/v4/product/info/stocks') {
        cursors.push(body.cursor ?? '');
        if (body.cursor && stop) throw new SyncDeferred(Date.now() + 1_000);
        const type = source === 'platform-stock' ? 'fbo' : 'fbs';
        return Response.json(body.cursor ? { total_items: 2, items: [{ offer_id: 'b', stocks: [{ type, sku: 42 }] }] }
          : { total_items: 2, cursor: 'second', items: [{ offer_id: 'a', stocks: [{ type, sku: 41 }] }] });
      }
      if (path === '/v1/analytics/stocks') return Response.json({ items: body.skus.map((sku: string) => ({
        offer_id: sku === '41' ? 'a' : 'b', sku: Number(sku), available_stock_count: 2, warehouse_id: 101,
      })) });
      assert.equal(path, '/v2/product/info/stocks-by-warehouse/fbs');
      return Response.json({ has_next: false, products: body.offer_id.map((offer_id: string) => ({
        offer_id, free_stock: 2, reserved: 0, present: 2, warehouse_id: 102,
      })) });
    } };
    const first = await syncContext.run(context, () => loadInventory('ozon', keys, source, '', ''));
    assert.deepEqual(first.rows.map(row => row.article), ['a']);
    assert.equal(first.stockContinuation?.cursor, 'second');
    stop = false;
    context.inventoryProgress = first;
    const complete = await syncContext.run(context, () => loadInventory('ozon', keys, source, '', ''));
    assert.deepEqual(complete.rows.map(row => row.article), ['a', 'b']);
    assert.deepEqual(cursors, ['', 'second', 'second']);
    assert.equal(complete.more, undefined);
  }
});

test('campaign stock uses available Ozon FBO units and keeps unknown stock distinct from zero', async () => {
  const cursors: unknown[] = [];
  const result = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assert.equal(new URL(url).pathname, '/v4/product/info/stocks');
    const request = JSON.parse(String(init.body));
    cursors.push(request.cursor);
    return Response.json(request.cursor ? { total_items: 3, items: [
      { offer_id: 'unknown', stocks: [{ type: 'fbo', present: 2 }] },
    ] } : { cursor: 'next-page', total_items: 3, items: [
      { offer_id: 'fbo', stocks: [{ type: 'fbo', sku: 745, present: 9, reserved: 4 }, { type: 'fbs', present: 10, reserved: 0 }] },
      { offer_id: 'fbs-only', stocks: [{ type: 'fbs', present: 3, reserved: 0 }] },
    ] });
  } }, () => loadInventory('ozon', { clientId: 'fixture', apiKey: 'fixture' }, 'ozon-campaign-stock', '', ''));
  assert.deepEqual(cursors, [undefined, 'next-page']);
  assert.deepEqual(result, { rows: [
    { article: 'fbo', sku: '745', available: 5 }, { article: 'fbs-only', sku: null, available: 0 }, { article: 'unknown', sku: null, available: null },
  ], more: false });
});

test('Ozon photo selection takes sale status and FBO quantities from the same paginated report', async () => {
  const cursors: Array<string | undefined> = [];
  const result = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assert.equal(new URL(url).pathname, '/v4/product/info/stocks');
    const request = JSON.parse(String(init.body));
    assert.equal(request.filter.visibility, 'IN_SALE');
    cursors.push(request.cursor);
    return Response.json(request.cursor
      ? { items: [{ offer_id: 'second', stocks: [{ type:'fbs', present:12, reserved:0 }] }], cursor: 'done', total_items: 2 }
      : { items: [{ offer_id: 'first', stocks: [{ type:'fbo', sku:123, present:7, reserved:2 }] }], cursor: 'next', total_items: 2 });
  } }, () => loadInventory('ozon', { clientId: 'fixture', apiKey: 'fixture' }, 'ozon-sellable-stock', '', ''));
  assert.deepEqual(cursors, [undefined, 'next']);
  assert.deepEqual(result, { rows: [{ article: 'first', sku:'123', available:5 }, { article: 'second', sku:null, available:0 }], more:false });
});

test('WB sends a unified CPM campaign without manual placements and preserves manual campaigns', () => {
  const create = { command: 'create', title: 'Проверочная', productIds: ['42'], payment: 'cpm' };
  assert.deepEqual(campaignCommand('wildberries', { ...create, bidType: 'unified', placements: [] }),
    { path: '/adv/v2/seacat/save-ad', method: 'POST', body: { name: 'Проверочная', nms: [42], bid_type: 'unified', payment_type: 'cpm' } });
  assert.equal(campaignCommand('wildberries', { ...create, bidType: 'unified', payment: 'cpc' }), null);
  assert.equal(campaignCommand('wildberries', { ...create, bidType: 'unified', placements: ['search'] }), null);
  const manual = campaignCommand('wildberries', { ...create, payment: 'cpc', placements: ['search'] });
  assert.deepEqual(manual?.body, { name: 'Проверочная', nms: [42], bid_type: 'manual', payment_type: 'cpc', placement_types: ['search'] });
});

test('campaign cards prefer a newer verified status over a cached campaign list', () => {
  const pause = { state: 'paused', at: new Date('2026-12-04T09:49:54Z') };
  assert.equal(latestCampaignStatus('wildberries', '9', '2026-12-04T09:32:00Z', pause), '11');
  assert.equal(latestCampaignStatus('wildberries', '9', '2026-12-04T09:50:00Z', pause), '9');
  assert.equal(latestCampaignStatus('ozon', 'CAMPAIGN_STATE_RUNNING', undefined, pause), 'CAMPAIGN_STATE_INACTIVE');
  assert.equal(latestCampaignStatus('ozon', 'CAMPAIGN_STATE_ARCHIVED', undefined, { ...pause, state: 'ended' }), 'CAMPAIGN_STATE_ARCHIVED');
});

test('campaign history distinguishes active ads, pauses and budget stops', () => {
  assert.equal(campaignActivityState('wildberries', '9'), 'running');
  assert.equal(campaignActivityState('wildberries', '11'), 'paused');
  assert.equal(campaignActivityState('ozon', 'CAMPAIGN_STATE_STOPPED'), 'budget');
  assert.equal(campaignActivityState('ozon', 'CAMPAIGN_STATE_MODERATION_IN_PROGRESS'), undefined);
});

test('Ozon photo replacement sends the offer ID and preserves the ordered gallery and color image', () => {
  const gallery = ozonPhotoGallery({ images: ['original', 'side', 'package'], primary_image: ['original'], color_image: ['swatch'] });
  assert.deepEqual(gallery, { primary: 'original', photos: ['side', 'package'], color: 'swatch' });
  assert.deepEqual(ozonPhotoImport('offer_12', 'https://test.invalid/photo.jpg', gallery!.photos, gallery!.color), {
    items: [{ offer_id: 'offer_12', primary_image: 'https://test.invalid/photo.jpg', images: ['side', 'package'], color_image: 'swatch' }],
  });
  assert.equal(ozonPhotoGallery({ images: ['original'], primary_image: ['first', 'second'] }), null);
  const row = { sku: '900123', campaignId: '12', date: '2026-12-04', views: '200', clicks: '13' };
  assert.deepEqual(ozonPhotoStat([row, { ...row, sku: '900222' }], '900123', '12', '2026-12-04'),
    { nmId: '900123', advertId: '12', date: '2026-12-04', views: 200, clicks: 13 });
  assert.equal(ozonPhotoStat([row, row], row.sku, row.campaignId, row.date), undefined);
  assert.equal(ozonPhotoStat([{ ...row, clicks: '0', views: '0' }], row.sku, row.campaignId, row.date), undefined);
});

test('photo tests resolve the catalog link to the product ID and keep the Ozon advertising SKU', () => {
  const ozon = { externalId: '10120', sku: '10120', productId: '71003', nmId: '' };
  const another = { externalId: '12500', sku: '12500', productId: '10120', nmId: '' };
  const expected = { card: ozon, productId: '71003', campaignItemId: '10120' };
  assert.deepEqual(photoCatalogCard('ozon', [another, ozon], '10120'), expected);
  assert.deepEqual(photoCatalogCard('ozon', [another, ozon], '71003'), expected);
  assert.equal(photoCatalogCard('ozon', [ozon], '99'), null);
  assert.equal(photoCatalogCard('ozon', [{ ...ozon, productId: '' }], '10120'), null);
  assert.equal(photoCatalogCard('ozon', [{ ...ozon, sku: '' }], '10120')?.campaignItemId, null);
  const wb = { externalId: '90420', nmId: '90420', sku: '', productId: '' };
  assert.deepEqual(photoCatalogCard('wildberries', [wb], '90420'), { card: wb, productId: '90420', campaignItemId: '90420' });
});

test('WB photo results use matched weekdays and only the selected product and campaign', () => {
  const make = (date: string, views: number, clicks: number) => ({ advertId: 5, nmId: 10, date, views, clicks });
  const result = summarizePhotoSamples({ '2026-12-04': 'a', '2026-12-11': 'b', '2026-12-12': 'b' }, [
    make('2026-12-04', 100, 3), make('2026-12-11', 100, 5), make('2026-12-12', 800, 50),
    { ...make('2026-12-11', 500, 500), nmId: 11 }, { ...make('2026-12-11', 500, 500), advertId: 6 },
    make('2026-12-13', 500, 500),
  ], '10', '5');
  assert.deepEqual(result, { a: { dates: ['2026-12-04'], views: 100, clicks: 3, ctr: 3 },
    b: { dates: ['2026-12-11'], views: 100, clicks: 5, ctr: 5 }, higher: 'b' });
});

test('sends the documented Ozon return filter and preserves a confirmed zero', async () => {
  const groups = await syncContext.run({
    deferredUntil: [],
    fetch: async (url, init) => {
      if (url.endsWith('/rfbs/list')) {
        assert.deepEqual(JSON.parse(String(init.body)), { filter: { group_state: ['New'] }, limit: 50 });
        return Response.json({ returns: [] });
      }
      return Response.json({ result: [], counter: 0 });
    },
  }, () => loadAttention('ozon', { clientId: 'mock', apiKey: 'mock' }));
  assert.deepEqual(groups.groups.map(group => [group.kind, group.total, group.error]), [
    ['cancellations', 0, undefined], ['returns', 0, undefined],
  ]);
});

test('Ozon follows the promo cursor, deduplicates rows and checks the total before allowing changes', async () => {
  for (const premature of [false, true]) {
    const cursors: string[] = [];
    const report = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
      const body = JSON.parse(String(init.body));
      assert.equal(body.limit, 100);
      assert.equal(body.action_id, 72);
      if (url.endsWith('/candidates')) return Response.json({ products: [{ id: 4 }], total: 1 });
      cursors.push(body.last_id);
      if (!body.last_id) return Response.json({ products: [{ id: 1 }, { id: 2 }], last_id: 'page-2', total: 3 });
      assert.equal(body.last_id, 'page-2');
      return Response.json({ products: premature ? [] : [{ id: 2 }, { id: 3 }], total: 3 });
    } }, () => loadActionProducts('ozon', { clientId: 'mock', apiKey: 'mock' }, 72));
    assert.deepEqual(cursors, ['', 'page-2']);
    assert.deepEqual(report.products.map(item => item.id), premature ? ['1', '2', '4'] : ['1', '2', '3', '4']);
    assert.deepEqual(report.errors.map(error => error.inAction), premature ? [true] : []);
    assert.equal(actionProductListReady({ ...report, sync: { stale: false } }), !premature);
    assert.equal(actionProductListReady({ ...report, sync: { stale: true } }), false);
  }
});

test('WB preserves loaded promo pages and keeps the two product lists independent', async () => {
  for (const fail of [false, true]) {
    const offsets: string[] = [];
    const report = await syncContext.run({ deferredUntil: [], fetch: async url => {
      const params = new URL(url).searchParams;
      assert.equal(params.get('limit'), '1000');
      if (params.get('inAction') === 'true') return Response.json({ data: { nomenclatures: [{ id: 4000 }] } });
      const offset = params.get('offset')!;
      offsets.push(offset);
      if (offset === '0') return Response.json({ data: { nomenclatures: Array.from({ length: 1000 }, (_, i) => ({ id: i + 1 })) } });
      assert.equal(offset, '1000');
      return fail ? new Response(null, { status: 403 })
        : Response.json({ data: { nomenclatures: [{ id: 1001 }] } });
    } }, () => loadActionProducts('wildberries', { clientId: '', apiKey: 'mock' }, 72));
    assert.deepEqual(offsets, ['0', '1000']);
    assert.equal(report.products[0].id, '4000');
    assert.equal(report.products.length, fail ? 1001 : 1002);
    assert.deepEqual(report.errors.map(error => error.inAction), fail ? [false] : []);
    assert.equal(actionProductListReady({ ...report, sync: { stale: false } }), !fail);
  }
});

test('campaign writes use provider units and keep WB deposits separate from Ozon budgets', () => {
  const wb: Campaign = { id: '101', name: 'Test', type: 'cpc', payment: 'cpc', status: '9', settings: [] };
  const ozon: Campaign = { id: '102', name: 'Test', type: 'SKU', payment: 'CPC', status: 'CAMPAIGN_STATE_RUNNING', settings: [] };
  assert.deepEqual(campaignCommand('ozon', { command: 'budget', amount: '1500,25' }, ozon),
    { path: '/api/client/campaign/102', method: 'PATCH', body: { weeklyBudget: '1500250000' } });
  assert.deepEqual(campaignCommand('wildberries', { command: 'budget', amount: '1500', funding: '1' }, wb),
    { path: '/adv/v1/budget/deposit?id=101', method: 'POST', body: { sum: 1500, type: 1, return: true } });
  assert.equal(campaignCommand('wildberries', { command: 'budget', amount: '1500.25', funding: '1' }, wb), null);
  assert.equal(campaignCommand('ozon', { command: 'start' }, { ...ozon, status: 'CAMPAIGN_STATE_ARCHIVED' }), null);
  assert.equal(campaignCommand('ozon', { command: 'append', productIds: ['42'] }, ozon), null);
});

test('campaign commands follow WB status and protect non-replayable actions', () => {
  const wb: Campaign = { id: '101', name: 'Test', type: 'cpc', status: '11', settings: [], placements: ['search'] };
  assert.deepEqual(campaignCommand('wildberries', { command: 'stop' }, wb), { path: '/adv/v0/stop?id=101', method: 'GET' });
  assert.throws(() => assertReplaySafe('https://advert-api.wildberries.ru/adv/v0/stop?id=101', 'GET'));
  assert.equal(campaignCommand('wildberries', { command: 'pause' }, wb), null);
  assert.equal(campaignCommand('wildberries', { command: 'stop' }, { ...wb, status: '7' }), null);
  assert.equal(campaignCommand('wildberries', { command: 'bid', amount: '10', productIds: ['42'], placement: 'recommendations' }, wb), null);
  assert.deepEqual(campaignCommand('wildberries', { command: 'daily-limit', amount: '19,50', enabled: 'on', carryOver: 'on' }, wb),
    { path: '/api/advert/v0/daily-limits', method: 'PUT', body: { advertIds: [101], enabled: true, dailyLimit: 1950, carryOverEnabled: true } });
});

test('existing Ozon campaigns can change a single date and their current budget type', () => {
  const ozon: Campaign = { id: '102', name: 'Test', type: 'SKU', status: 'CAMPAIGN_STATE_RUNNING', settings: [], budgetMode: 'daily' };
  assert.deepEqual(campaignCommand('ozon', { command: 'budget', amount: '550' }, ozon),
    { path: '/api/client/campaign/102', method: 'PATCH', body: { dailyBudget: '550000000' } });
  assert.deepEqual(campaignCommand('ozon', { command: 'dates', to: '2026-12-31' }, ozon),
    { path: '/api/client/campaign/102', method: 'PATCH', body: { toDate: '2026-12-31' } });
  assert.equal(campaignCommand('ozon', { command: 'dates', to: '2026-02-31' }, ozon), null);
});

test('Ozon search preserves summary counts when the store cannot read phrase details', async () => {
  const requests: string[] = [];
  const search = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    const path = new URL(url).pathname;
    requests.push(path);
    assert.deepEqual(JSON.parse(String(init.body)).skus, ['42']);
    if (path.endsWith('/details')) return new Response(null, { status: 403 });
    return Response.json({ items: [{ sku: 42, unique_search_users: 0, unique_view_users: 7 }] });
  } }, () => loadOzonSearchTerms({ clientId: 'mock', apiKey: 'mock' }, '42', '2026-11-20', '2026-12-01'));
  assert.deepEqual(requests, ['/v1/analytics/product-queries/details', '/v1/analytics/product-queries']);
  assert.deepEqual(search.terms, []);
  assert.deepEqual(search.totals, { buyers: 0, views: 7 });
  assert.match(search.detail ?? '', /403/);
});

test('WB returns the recommendation for the requested CPC item in account currency units', async () => {
  const advice = await syncContext.run({ deferredUntil: [], fetch: async url => {
    assert.equal(new URL(url).searchParams.get('nmId'), '42');
    assert.equal(new URL(url).searchParams.get('advertId'), '11');
    return Response.json({ advertId: 11, nmId: 42, paymentType: 'cpc', levels: [
      { range1To2: { bidKopecks: 4950 }, range3To10: { bidKopecks: 4000 }, range11To34: { bidKopecks: 0 } },
      { range11To34: { bidKopecks: 3755 } },
    ] });
  } }, () => loadWbCampaignBid({ clientId: 'mock', apiKey: 'mock' }, '11', '42'));
  assert.deepEqual(advice, { top: 49.5, middle: 40, base: 37.55 });
});

test('marketplace actions validate thresholds and use the current provider methods', () => {
  const action: Action = { id: '102', name: 'Эластичный бустинг', type: 'elastic', from: '2000-01-01', to: '2099-01-01', eligible: 1, participating: 1 };
  const product: ActionProduct = { id: '201', inAction: true, price: 100, limit: 150 };
  assert.deepEqual(actionProductCommand('ozon', action, product, { command: 'price', price: '123,45' }), {
    path: '/v1/actions/products/update', body: { action_id: 102, products: [{ product_id: 201, action_price: { amount: '123.45', currency: 'RUB' } }] },
  });
  assert.equal(actionProductCommand('ozon', action, product, { command: 'price', price: '150,01' }), null);
  assert.equal(actionProductCommand('ozon', action, product, { command: 'remove', price: '150' }), null);
  assert.deepEqual(actionProductCommand('ozon', { ...action, voucher: true }, product, { command: 'remove' }),
    { path: '/v2/actions/products/deactivate', body: { action_id: 102, product_ids: [201] } });
  assert.deepEqual(actionProductCommand('wildberries', { ...action, type: 'regular' }, { ...product, inAction: false }, { command: 'add' }),
    { path: '/api/v1/calendar/promotions/upload', body: { data: { promotionID: 102, uploadNow: true, nomenclatures: [201] } } });
  assert.equal(actionProductCommand('wildberries', { ...action, type: 'regular' }, product, { command: 'remove' }), null);
});

test('seller action requests keep create and edit contracts distinct', () => {
  const from = new Date(Date.now() + 86_400_000).toISOString();
  const to = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const fields = { mechanic: 'discount-with-condition', title: '  Декабрь  ', from, to,
    discount: 5, discountType: 'PERCENT', minimumOrder: 2000 };
  const parameters = { title: 'Декабрь', date_start: from, date_end: to, discount_value: 5, min_order_amount: 2000 };
  assert.deepEqual(sellerActionCommand(fields)?.actionParameters, { ...parameters, discount_type: 'PERCENT' });
  assert.deepEqual(sellerActionCommand({ ...fields, actionId: 17 })?.actionParameters, parameters);
  assert.equal(sellerActionCommand({ ...fields, actionId: '17' }), null);
  assert.equal(sellerActionCommand({ ...fields, to: from }), null);
  const voucher = { ...fields, mechanic: 'voucher', budget: 5000, codeCount: 10, voucherType: 'UNIQUE', publicCode: false };
  const voucherParams = sellerActionCommand(voucher)?.actionParameters;
  assert.deepEqual(voucherParams, {
    title: 'Декабрь', date_start: from, date_end: to, budget: 5000, discount_value: 5, discount_type: 'PERCENT',
    voucher_parameters: { count_codes: 10, is_private: false, type: 'UNIQUE' },
  });
  assert.equal(sellerActionCommand({ ...voucher, codeCount: 0 }), null);
  assert.equal(Object.hasOwn(sellerActionCommand({ ...voucher, actionId: 17 })!.actionParameters, 'voucher_parameters'), false);
});

test('delivery queues cache assembly details without buyer data', () => {
  const source = { orders: [{ id: 7, article: 'A', createdAt: '<date>', warehouseId: 12,
    deliveryType: 'dbs', address: { fullAddress: 'customer address' }, orderCode: 'private', comment: 'customer note' }] };
  for (const kind of ['dbs', 'dbw', 'click-collect']) {
    const result = safeInventoryPage('/api/v3/' + kind + '/orders/new', source);
    assert.deepEqual(result, { orders: [{ id: 7, article: 'A', createdAt: '<date>', warehouseId: 12, ddate: undefined, deliveryType: 'dbs' }] });
  }
});

test('direct FBO uses one SKU and binds a booking to its draft and warehouse', () => {
  assert.deepEqual(directSupplyRequest({ sku: 72664, clusterId: 95, quantity: 6 }), {
    cluster_info: { macrolocal_cluster_id: 95, items: [{ sku: 72664, quantity: 6 }] }, deletion_sku_mode: 'FULL',
  });
  assert.equal(directSupplyRequest({ sku: 72664, clusterId: 95, quantity: 1.2 }), null);
  assert.deepEqual(directSupplyTarget({ draftId: 18, clusterId: 95, warehouseId: 61 }), {
    draft_id: 18, supply_type: 'DIRECT', selected_cluster_warehouses: [{ macrolocal_cluster_id: 95, storage_warehouse_id: 61 }],
  });
  assert.equal(directSupplyTarget({ draftId: 18, clusterId: 95, warehouseId: 0 }), null);
});

test('delivery reports preserve an empty marketplace response without creating orders', async () => {
  for (const response of [new Response(null, { status: 204 }), Response.json({ orders: null }), Response.json(null)]) {
    const report = await syncContext.run({ deferredUntil: [], fetch: async () => response },
      () => loadInventory('wildberries', { apiKey: 'mock' }, 'wb-pickup', '', ''));
    assert.deepEqual(report.rows, []);
  }
  assert.deepEqual(safeInventoryPage('/api/v3/dbs/orders/new', { orders: null }), { orders: null });
  assert.equal(safeInventoryPage('/api/v3/dbw/orders/new', null), null);
});

test('placement format inspection reports headers only', () => {
  const input = Buffer.from('Отчёт Ozon\nSKU;Артикул продавца;Начислено, руб.\n123;ABC;400');
  assert.deepEqual(placementReportColumns(input), ['SKU', 'Артикул продавца', 'Начислено, руб.']);
});

test('placement reads UTF-16 exports and rejects ambiguous money columns', () => {
  const content = Buffer.from('\uFEFFSKU (Озон)\tАртикул товара продавца\tК оплате за размещение, ₽\n123\tЧГД121\t400,25', 'utf16le');
  assert.deepEqual(parseOzonTableAmounts(content, 'placement'), [{ sku: '123', sellerSku: 'ЧГД121', name: '', amount: 400.25 }]);
  const ambiguous = Buffer.from('Ozon SKU;Плата за размещение;Стоимость размещения\n123;100;300');
  assert.throws(() => parseOzonTableAmounts(ambiguous, 'placement'), /не найдены столбцы/);
});

test('placement sums current FBO product-report charges across days and warehouses', () => {
  const content = Buffer.from([
    'Дата;SKU;Артикул;Категория товара;Описательный тип;Склад;Признак товара;Суммарный объем в миллилитрах;Кол-во экземпляров;Платный объем в миллилитрах;Кол-во платных экземпляров;"Начисленная\nстоимость\nразмещения"',
    '01.12.2026;123;ABC;Дом;Чехол;Склад 1;;68000;12;32000;5;400,25',
    '02.12.2026;123;ABC;Дом;Чехол;Склад 2;;40000;9;12000;2;9,75',
    '02.12.2026;456;DEF;Дом;Чехол;Склад 2;;16000;3;0;0;0',
  ].join('\n'));
  assert.deepEqual(parseOzonTableAmounts(content, 'placement'), [{ sku: '123', sellerSku: 'ABC', name: '', amount: 410 }]);
  assert.ok(placementReportColumns(content).some(value => value.replace(/\s+/g, ' ') === 'Начисленная стоимость размещения'));
});

test('placement reads XLSX rows with implicit cell addresses and blank cells', () => {
  const name = Buffer.from('xl/worksheets/sheet1.xml');
  const sheet = Buffer.from(
    '<worksheet><sheetData>' +
    '<row><c t="inlineStr"><is><t>SKU</t></is></c><c/>' +
    '<c t="inlineStr"><is><t>Артикул продавца</t></is></c>' +
    '<c t="inlineStr"><is><t>Сумма размещения</t></is></c></row>' +
    '<row><c><v>100</v></c><c t="s"/><c t="inlineStr"><is><t>DEMO</t></is></c><c><v>12.5</v></c></row>' +
    '<row><c r="A3"><v>100</v></c><c r="C3" t="inlineStr"><is><t>DEMO</t></is></c><c><v>4.25</v></c></row>' +
    '</sheetData></worksheet>',
  );
  const checksum = crc32(sheet);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(sheet.length, 18);
  local.writeUInt32LE(sheet.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(sheet.length, 20);
  central.writeUInt32LE(sheet.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + sheet.length, 16);
  const workbook = Buffer.concat([local, name, sheet, central, name, end]);

  assert.deepEqual(parseOzonTableAmounts(workbook, 'placement'),
    [{ sku: '100', sellerSku: 'DEMO', name: '', amount: 16.75 }]);
});
test('quality detects malformed reports and keeps a confirmed zero distinct', () => {
  for (const source of ['blocked', 'postings', 'measurements', 'labeling', 'antifraud', 'deductions'] as const) {
    assert.throws(() => parseQuality(source, {}), /неизвестном формате/);
  }
  assert.deepEqual(parseQuality('blocked', { report: [] }).rows, []);
  assert.deepEqual(parseQuality('measurements', { data: { reports: [], total: 0 } }).rows, []);
  assert.equal(parseQuality('postings', { has_next: true, errors: [] }).truncated, true);
  const index = parseQuality('index', { index: 0 }).rows[0];
  assert.equal(index?.value, 0);
  assert.equal(index?.unit, '%');
  assert.throws(() => parseQuality('index', { index: '0' }), /неизвестном формате/);
  const charge = parseQuality('labeling', { report: [{ nmID: 23, amount: 1500, shkID: 45, incomeId: 67, date: '2026-11-05' }] }).rows[0];
  assert.equal(charge?.productId, '23');
  assert.equal(charge?.charge, 1500);
  assert.equal(charge?.rowId, '23:2026-11-05:67:45');
});
test('photo rotation waits for its confirmed boundary and resumes once after downtime',()=>{
 const start='2026-12-08', at=Date.parse(start+'T08:00:00+03:00');
 for(const interval of PHOTO_ROTATION_MINUTES){
  const due=new Date(at+interval*60_000);
  assert.equal(photoRotation(start,at,'original',null),'a');
  assert.equal(photoRotation(start,due.getTime()-1,'a',due),'a');
  assert.equal(photoRotation(start,due.getTime(),'a',due),'b');
  assert.equal(photoRotation(start,due.getTime()+4*60*60_000,'a',due),'b');
 }
 assert.equal(photoRotation(start,Date.parse('2027-01-06T00:00:00+03:00'),'b',null),'original');
});
test('Ozon preview resolves a wrapped v3 card and a standalone primary image', () => {
  const card = { product_id: 882, offer_id: 'sku-882', primary_image: 'primary', images: ['side'], color_image: '' };
  assert.deepEqual(selectOzonPhotoCard({ result: { items: [card] } }, '882', 'sku-882'), card);
  assert.equal(selectOzonPhotoCard({ items: [card] }, '882', 'different'), undefined);
  assert.deepEqual(ozonPhotoGallery(card), { primary: 'primary', photos: ['side'], color: undefined });
});

test('photo tests retain their planned boundaries after an outage and accept one to 28 days', () => {
  const start = new Date('2026-12-10T07:30:00Z');
  const next = (mins: number) => start.getTime() + mins * 60_000;
  assert.equal(photoTestDuration(undefined),28);
  assert.equal(photoTestDuration('1'),1);
  assert.equal(photoTestDuration('28'),28);
  for (const invalid of ['0','29',' 7','3.5','01',['4']]) assert.equal(photoTestDuration(invalid), null);
  assert.deepEqual(timedPhotoSlot(start,next(29),30,1), { target: 'a', next: new Date(next(30)) });
  assert.deepEqual(timedPhotoSlot(start,next(30),30,1), { target: 'b', next: new Date(next(60)) });
  assert.deepEqual(timedPhotoSlot(start,next(120),30,1), { target: 'a', next: new Date(next(150)) });
  assert.equal(timedPhotoSlot(start,next(1440),30,1).target,'original');
});

test('A/B upload crosses the filename and MIME with the actual format', () => {
  const buffer=Buffer.concat([Buffer.from([0xff,0xd8,0xff]),Buffer.alloc(40)]);
  assert.equal(photoUploadFormat('card.jpg','image/jpeg',buffer,false),'image/jpeg');
  assert.equal(photoUploadFormat('card.png','image/png',buffer,false),null);
  assert.equal(photoUploadFormat('card.jpg','image/png',buffer,false),null);
  assert.equal(photoUploadFormat('Главное фото карточки','image/jpeg',buffer,true),'image/jpeg');
  assert.equal(photoUploadFormat('Главное фото карточки','image/jpeg',buffer,false),null);
});

test('direct Ozon supply supports multiple distinct items within one cluster', () => {
  const prepared=directSupplyRequest({clusterId:11,items:[{sku:21,quantity:5},{sku:22,quantity:7}]});
  assert.deepEqual(prepared?.cluster_info,{macrolocal_cluster_id:11,items:[{sku:21,quantity:5},{sku:22,quantity:7}]});
  assert.equal(directSupplyRequest({clusterId:11,items:[{sku:21,quantity:5},{sku:21,quantity:7}]}),null);
});

test('photo timeline keeps confirmed zero, excludes transitions, and leaves uncovered intervals blank', () => {
 const at = (time: string) => new Date("2026-12-09T"+time+"+03:00");
 const intervals = confirmedPhotoIntervals([
   {variant:'a',sent_at:null,verified_at:at('08:00:00')},
   {variant:'b',sent_at:at('08:40:00'),verified_at:at('08:50:00')},
   {variant:'a',sent_at:at('09:30:00'),verified_at:at('09:45:00')},
 ],60);
 const order = (time:string,id:string) => ({
   source:'ВБ' as const,id,orderNumber:id,date:'2026-12-09',orderedAt:'2026-12-09T'+time,
   sku:'fixture',name:'Товар',units:2,amount:null,location:'',status:'',category:'order' as const,reason:'',
 });
 const lines = [order('08:01:00','1'),order('08:01:00','1'),order('08:40:00','2')];
 const snapshot = at('09:45:00').getTime();
 assert.deepEqual(countPhotoIntervalOrders(intervals,[{source:'ВБ',lines}],['ВБ'],()=>true,snapshot)
   .map(item=>item.units),[2,0]);
 assert.deepEqual(countPhotoIntervalOrders(intervals,[{source:'ВБ',lines}],['ВБ'],()=>true,at('09:00:00').getTime())
   .map(item=>item.units),[2,null]);
 assert.deepEqual(countPhotoIntervalOrders(intervals,[],['ВБ'],()=>true,snapshot).map(item=>item.units),[null,null]);
});

test('photo totals use verified duration and count changes per photo without counting the initial display', () => {
  const at = (time: string) => new Date('2026-12-09T' + time + '+03:00');
  const photos: PhotoConfirmation[] = [
    { variant: 'a', sent_at: null, verified_at: at('08:00:00') },
    { variant: 'b', sent_at: at('08:40:00'), verified_at: at('08:50:00') },
    { variant: 'a', sent_at: at('09:30:00'), verified_at: at('09:45:00') },
  ];
  const intervals = confirmedPhotoIntervals(photos, 60, at('10:05:00'));
  assert.deepEqual(summarizePhotoIntervals(photos, intervals), {
    a: { durationSeconds: 3600, confirmedChanges: 1 },
    b: { durationSeconds: 2400, confirmedChanges: 1 },
  });
  assert.deepEqual(summarizePhotoIntervals(photos.slice(0, 1), []), {
    a: { durationSeconds: 0, confirmedChanges: 0 },
    b: { durationSeconds: 0, confirmedChanges: 0 },
  });
});
