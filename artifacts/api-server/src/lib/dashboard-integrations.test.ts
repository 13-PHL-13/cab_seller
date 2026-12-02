import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAttention } from './marketplace-attention.ts';
import { campaignCommand, type Campaign } from './marketplace-promotion.ts';
import { syncContext } from './sync-context.ts';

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
