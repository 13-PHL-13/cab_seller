import test from 'node:test';
import assert from 'node:assert/strict';
import { getWildberriesSnapshot, getOzonSnapshot, loadWbCampaignFunnel } from './marketplace-data.ts';
import { assertReplaySafe, syncContext } from './sync-context.ts';
import { dashboardStoreData } from './dashboard-layout.ts';
import { loadProductsForImport, ozonCatalogImages } from './marketplace-catalog.ts';

test('Ozon catalog uses the explicit primary photo and retains the existing barcodes', async t => {
  const primary = 'https://example.invalid/main.jpg';
  const secondary = 'https://example.invalid/extra.jpg';
  t.mock.method(globalThis, 'fetch', async (request: string) => {
    const path = new URL(request).pathname;
    const response = path === '/v3/product/list'
      ? { result: { items: [{ product_id: 123 }] } }
      : { items: [{ offer_id: 'fixture', product_id: 123, primary_image: [primary],
        images: [secondary, primary], barcodes: ['0123456789', '0987654321'] }] };
    return new Response(JSON.stringify(response));
  });
  const [product] = await loadProductsForImport('ozon', { clientId: 'test', apiKey: 'test' });
  assert.deepEqual(product.images, [primary, secondary]);
  assert.deepEqual(JSON.parse(product.marketplaceData).barcodes, ['0123456789', '0987654321']);
  assert.deepEqual(ozonCatalogImages({ primary_image: primary, images: [secondary] }), [primary, secondary]);
  assert.deepEqual(ozonCatalogImages({ primary_image: [], images: [secondary] }), [secondary]);
});


const today=new Date().toISOString().slice(0,10);
const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
// Official ItemsResponse uses singular `statistic`, not `statistics`.
const funnel={data:{products:[{statistic:{selected:{openCount:20,cartCount:8,orderCount:5,buyoutCount:3,orderSum:500}}}]}};

test('WB campaign funnel reads exact product dates and preserves zero values in the worker', async () => {
  const date = '2026-12-08';
  const result = await syncContext.run({ deferredUntil: [], fetch: async (url, init) => {
    assert.equal(url, 'https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products/history');
    assertReplaySafe(url, init.method ?? 'GET');
    assert.deepEqual(JSON.parse(String(init.body)), { selectedPeriod: { start: date, end: date },
      nmIds: [123], skipDeletedNm: false, aggregationLevel: 'day' });
    return Response.json([{ product: { nmId: 123 }, history: [{ date, openCount: 12, cartCount: 0 }] }]);
  } }, () => loadWbCampaignFunnel({ apiKey: 'fixture' }, date, date, [123]));
  assert.deepEqual(result.rows, [{ id: 123, date, views: 12, carts: 0 }]);
});

test('WB funnel continues after the first 1000 products',async(t)=>{
  const offsets:number[]=[];
  t.mock.method(globalThis,'fetch',async(url:string,init?:RequestInit)=>{
    if(url.includes('/supplier/sales')){
      assert.equal(new URL(url).searchParams.get('dateFrom'),new Date(Date.parse(today)-89*86400000).toISOString().slice(0,10));
      return new Response('[]');
    }
    const offset=JSON.parse(String(init?.body)).offset;offsets.push(offset);
    return new Response(JSON.stringify({data:{products:Array.from({length:offset===0?1000:1},()=>({statistics:{selected:{openCount:1,cartCount:0,orderCount:0,buyoutCount:0}}}))}}));
  });
  const data=await getWildberriesSnapshot({apiKey:'fixture-pagination'},today,today);
  assert.deepEqual(offsets,[0,1000]);assert.equal(data.funnel.views,1001);
});

test('Ozon missing metrics remain null while available metrics survive',async(t)=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({result:{data:[{dimensions:[{id:today}],metrics:[100,null,5,2]}]}})));
  const data=dashboardStoreData(await getOzonSnapshot({clientId:'fixture',apiKey:'fixture'},today,today),'ozon');
  assert.equal(data.totals.orders,null);assert.equal(data.daily[0].orders,null);
  assert.equal(data.totals.orderAmount,100);assert.equal(data.totals.views,5);assert.equal(data.totals.carts,2);
});
test('WB sales rows have no quantity: count sold units, exclude returns, fill verified zero days',async(t)=>{
  t.mock.method(globalThis,'fetch',async(url:string)=>new Response(JSON.stringify(url.includes('/supplier/sales') ? [
    {date:today,saleID:'S1',finishedPrice:100},
    {date:today,saleID:'S2',finishedPrice:50},
    {date:today,saleID:'R1',finishedPrice:100},
  ] : funnel),{status:200}));
  const snapshot=await getWildberriesSnapshot({apiKey:'test-sales'},yesterday,today);
  assert.equal(snapshot.daily.get(today)?.units,2);
  assert.equal(snapshot.daily.get(today)?.revenue,150);
  assert.equal(snapshot.daily.get(yesterday)?.units,0);
  assert.equal(dashboardStoreData(snapshot,'wildberries').totals.bought,2);
});
test('concurrent dashboard windows share the WB sales feed',async(t)=>{
  let salesCalls=0;
  t.mock.method(globalThis,'fetch',async(url:string)=>{
    if(url.includes('/supplier/sales'))salesCalls++;
    await Promise.resolve();
    return new Response(JSON.stringify(url.includes('/supplier/sales')?[]:funnel),{status:200});
  });
  await Promise.all([getWildberriesSnapshot({apiKey:'test-shared'},today,today),getWildberriesSnapshot({apiKey:'test-shared'},yesterday,yesterday)]);
  assert.equal(salesCalls,1);
});
test('a funnel failure does not discard successful sales; unavailable metrics stay null',async(t)=>{
  t.mock.method(globalThis,'fetch',async(url:string)=>url.includes('/supplier/sales') ? new Response(JSON.stringify([{date:today,saleID:'S3',finishedPrice:80}])) : new Response('',{status:429,headers:{'X-Ratelimit-Retry':'20'}}));
  const snapshot=await getWildberriesSnapshot({apiKey:'test-funnel-fails'},today,today,true);
  const data=dashboardStoreData(snapshot,'wildberries');
  assert.equal(data.totals.views,null);assert.equal(data.totals.carts,null);
  assert.equal(data.totals.boughtAmount,80);assert.ok(snapshot.unavailable?.funnel);
});
test('sales 429 retains the funnel and suppresses repeated calls until retry time',async(t)=>{
  let salesCalls=0;
  t.mock.method(globalThis,'fetch',async(url:string)=>{
    if(url.includes('/supplier/sales')){salesCalls++;return new Response('',{status:429,headers:{'Retry-After':'60'}});}
    return new Response(JSON.stringify(funnel));
  });
  const first=await getWildberriesSnapshot({apiKey:'test-sales-fails'},today,today,true);
  const second=await getWildberriesSnapshot({apiKey:'test-sales-fails'},yesterday,today,true);
  assert.equal(salesCalls,1);
  for(const snapshot of [first,second]){
    const data=dashboardStoreData(snapshot,'wildberries');
    assert.equal(data.totals.views,20);assert.equal(data.totals.bought,null);
    assert.equal(data.totals.boughtAmount,null);assert.ok(data.daily.every(point=>point.bought===null&&point.boughtAmount===null));
  }
});

test('WB daily funnel uses order dates and sums rather than sales quantities',async(t)=>{
  t.mock.method(globalThis,'fetch',async(url:string,init?:RequestInit)=>{
    if(url.includes('/supplier/sales'))return new Response(JSON.stringify([{date:today,saleID:'S1',finishedPrice:80}]));
    const period=JSON.parse(String(init?.body)).selectedPeriod;
    const isToday=period.start===today;
    return new Response(JSON.stringify({data:{products:[{statistics:{selected:{openCount:isToday?30:10,cartCount:4,orderCount:isToday?7:2,orderSum:isToday?700:200,buyoutCount:1}}}]}}));
  });
  const snapshot=await getWildberriesSnapshot({apiKey:'daily-test'},yesterday,today,true);
  const data=dashboardStoreData(snapshot,'wildberries');
  assert.equal(data.daily.find(p=>p.date===today)?.orders,7);
  assert.equal(data.daily.find(p=>p.date===today)?.orderAmount,700);
  assert.equal(data.daily.find(p=>p.date===today)?.bought,1);
  assert.equal(data.daily.find(p=>p.date===today)?.boughtAmount,80);
  assert.equal(data.daily.find(p=>p.date===yesterday)?.orders,2);
});

test('a paused WB day does not fabricate daily zeroes or discard period totals',async(t)=>{
  t.mock.method(globalThis,'fetch',async(url:string,init?:RequestInit)=>{
    if(url.includes('/supplier/sales'))return new Response('[]');
    const period=JSON.parse(String(init?.body)).selectedPeriod;
    if(period.start===period.end)throw new Error('Дневная воронка загружается');
    return new Response(JSON.stringify(funnel));
  });
  const data=dashboardStoreData(await getWildberriesSnapshot({apiKey:'daily-paused'},yesterday,today,true),'wildberries');
  assert.equal(data.totals.orders,5);assert.equal(data.totals.views,20);
  assert.ok(data.daily.every(p=>p.orders===null&&p.views===null&&p.carts===null));
  assert.equal(data.totals.bought,0);
});


test('Ozon unavailable views do not erase orders or masquerade as zero views',async(t)=>{
  t.mock.method(globalThis,'fetch',async()=>new Response(JSON.stringify({result:{data:[{dimensions:[{id:today}],metrics:[100,3,null,null]}]}})));
  const data=dashboardStoreData(await getOzonSnapshot({clientId:'fixture',apiKey:'fixture'},today,today),'ozon');
  assert.equal(data.totals.orders,3);assert.equal(data.totals.orderAmount,100);
  assert.equal(data.totals.views,null);assert.equal(data.daily[0].views,null);assert.equal(data.totals.carts,null);
});
