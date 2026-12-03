import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { loadAttention } from './marketplace-attention.ts';
import { actionProductCommand, campaignCommand, loadOzonSearchTerms, loadWbCampaignBid, type Action, type ActionProduct, type Campaign } from './marketplace-promotion.ts';
import { assertReplaySafe, syncContext } from './sync-context.ts';
import { loadInventory, safeInventoryPage } from './marketplace-inventory.ts';
import { sellerActionCommand } from './ozon-seller-actions.ts';
import { parseOzonTableAmounts, placementReportColumns } from './ozon-report-table.ts';
import { directSupplyRequest, directSupplyTarget } from './ozon-direct-supply.ts';
import { campaignOrderHours, campaignScheduleHours } from './wb-campaign-planning.ts';
import { photoPlan, summarizePhotoSamples, verifiedPhotoSample } from './wb-photo-plan.ts';
import type { OrderLine } from './marketplace-orders.ts';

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
        assert.deepEqual(JSON.parse(String(init.body)), { filter: { group_state: ['New'] }, last_id: 0, limit: 50 });
        return Response.json({ returns: [] });
      }
      return Response.json({ result: [], counter: 0 });
    },
  }, () => loadAttention('ozon', { clientId: 'mock', apiKey: 'mock' }));
  assert.deepEqual(groups.groups.map(group => [group.kind, group.total, group.error]), [
    ['cancellations', 0, undefined], ['returns', 0, undefined],
  ]);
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
