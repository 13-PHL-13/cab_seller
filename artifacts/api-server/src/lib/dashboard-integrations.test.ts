import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAttention } from './marketplace-attention.ts';
import { campaignCommand, type Campaign } from './marketplace-promotion.ts';
import { syncContext } from './sync-context.ts';
import { loadInventory, safeInventoryPage } from './marketplace-inventory.ts';
import { sellerActionCommand } from './ozon-seller-actions.ts';
import { parseOzonTableAmounts, placementReportColumns } from './ozon-report-table.ts';
import { directSupplyRequest, directSupplyTarget } from './ozon-direct-supply.ts';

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
