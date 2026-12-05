import test from 'node:test';
import assert from 'node:assert/strict';
import {parseOzonSubscription,safeSellerInfo,metricAccessReason,PREMIUM_REQUIRED,loadOzonInboxCounter} from './ozon-subscription.ts';
import {syncContext} from './sync-context.ts';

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
