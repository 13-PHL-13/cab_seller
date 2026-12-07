import test from 'node:test';
import assert from 'node:assert/strict';
import { completeSum,change,calendarDays,metricCoverage,metricSum,sameMetricCohort,chartCoverage,dailyMetricSum,sameDailyMetricCohort } from '../src/lib/dashboard-model.ts';
import {completedFinanceWindows,financePeriodAmounts,financeComparisonBaseline} from '../src/lib/finance-comparison.ts';
import { coveredChartDates, dashboardDatePrefix, limitDashboardWindow, moscowDate, platformPeriodMetric } from '../src/lib/dashboard-model.ts';
import { alignedFinanceResult, bankStatement, companyExpensePeriod, financeMarginComparison, financeMarginForRange, financeMetric, revenueContribution, shopExpenseComparison, shopRevenueAndSpend } from '../src/lib/finance-overview.ts';
import { currencyPurchase, promotionThreshold } from '../src/lib/seller-scenarios.ts';
import { readLocalCsv } from '../src/lib/local-csv.ts';

test('margin and profitability use the same covered period and company costs separately', () => {
  const current = { from: '2026-12-01', to: '2026-12-01' };
  const previous = { from: '2026-11-30', to: '2026-11-30' };
  const day = (date, revenue, expenses, cost, returns) => ({ date, revenue, expenses, cost, returns, sales: revenue + returns, articles: [], missingCost: [] });
  const shop = (id, marketplace, now, past) => ({ id, marketplace, current: { days: [now] }, previous: { days: [past] } });
  const shops = [
    shop(1, 'ozon', day(current.from, 720, 400, 62, 80), day(previous.from, 600, 350, 148, 50)),
    shop(2, 'wildberries', day(current.from, 480, 200, 108, 0), day(previous.from, 400, 240, 92, 0)),
  ];
  const data = { current, previous, shops, includeOwn: true, expenses: [{ date: current.from, amount: '90', category: 'Аренда' }] };
  const comparison = financeMarginComparison(data);
  assert.equal(comparison.previousMargin, 170);
  assert.equal(comparison.margin, 260);
  assert.equal(comparison.points.toFixed(1), '18.8');
  assert.equal(alignedFinanceResult(data, companyExpensePeriod(data, 'current').total).margin, 340);
  assert.deepEqual(revenueContribution(data).shops.map(({ amount, sales, returns, days }) => [amount, sales, returns, days]),
    [[120, 150, 30, 1], [80, 80, 0, 1]]);
  shops[1].previous.days[0].cost = null;
  assert.equal(financeMarginComparison(data).margin, null);
  assert.match(financeMarginComparison(data).reason, /себестоимость/);
  shops[1].current.days[0].cost = null;
  assert.equal(alignedFinanceResult(data).confirmedCostDays, 0);
});

test('company expense rows reconcile to the same period total and never allocate by marketplace', () => {
  const data = { includeOwn: true, shops: [], current: { from: '2026-11-06', to: '2026-12-05' },
    previous: { from: '2026-10-07', to: '2026-11-05' }, expenses: [
      { date: '2026-12-03', amount: '4200', category: 'Сервис' },
      { date: '2026-12-05', amount: '-200', category: 'Сервис' },
      { date: '2026-11-05', amount: '2500', category: 'Прочее' },
      { date: '2026-12-06', amount: '800', category: 'Прочее' },
    ] };
  const actual = companyExpensePeriod(data, 'current');
  assert.equal(actual.total, 4000);
  assert.equal(actual.rows.length, 2);
  assert.deepEqual(actual.categories, [{ category: 'Сервис', amount: 4000 }]);
  assert.equal(companyExpensePeriod(data, 'previous').total, 2500);
  assert.equal(companyExpensePeriod({ ...data, includeOwn: false }, 'current'), null);
});

test('promotion estimate needs more units only when the contribution stays positive', () => {
  assert.deepEqual(promotionThreshold(50, 1000, 850, 400, 200, 200),
    { regular: 400, action: 250, target: 20000, required: 80, change: (80 / 50 - 1) * 100 });
  assert.equal(promotionThreshold(50, 1000, 600, 400, 200, 200).required, null);
  assert.equal(promotionThreshold(50, 1000, 850, 400, 200, NaN), null);
  assert.equal(promotionThreshold(1, 600.02, 600.01, 400, 200, 200).required, 2);
});

test('foreign purchase uses RUB per currency unit and shows no breakeven when payout is unknown', () => {
  assert.deepEqual(currencyPurchase(100, 10, 12, 100, .65), { batch: 1300, unit: 130, minimum: 200 });
  assert.deepEqual(currencyPurchase(100, 10, 1300 / 100, 100), { batch: 1400, unit: 140, minimum: null });
  assert.equal(currencyPurchase(100, 0, 12, 0), null);
});

test('revenue and spend compare matched days and suppress a cost delta across different coverage', () => {
  const period = (date, values) => ({ date, sales: null, returns: null, articles: [], missingCost: [], ...values });
  const data = { current: { from: '2026-12-01', to: '2026-12-02' }, previous: { from: '2026-11-29', to: '2026-11-30' } };
  const shop = { current: { days: [
    period('2026-12-01', { revenue: 100, expenses: 80, cost: null, partialCost: 40 }),
    period('2026-12-02', { revenue: 200, expenses: null, cost: 30 }),
  ] }, previous: { days: [
    period('2026-11-29', { revenue: 90, expenses: 20, cost: 40 }),
    period('2026-11-30', { revenue: 80, expenses: 20, cost: 0 }),
  ] } };
  assert.deepEqual(shopRevenueAndSpend(data, shop), {
    revenue: 100, spend: 120, platformSpend: 80, cost: 40, priorRevenue: 90, priorSpend: null,
    result: -20, days: 1, totalDays: 2, costDays: 1, confirmedCostDays: 0, missingCostSkus: 0, completeCost: false,
  });
  shop.current.days[0].cost = 40;
  assert.equal(shopRevenueAndSpend(data, shop).priorSpend, 60);
});

test('the statement accepts mapped columns and conserves repeated deposits without including debits', () => {
  const file = readLocalCsv('\uFEFFНомер,Сумма,Дата операции,Комментарий\r\n1,"1 200,50",01.12.2026,"Ozon, перевод"\r\n'
    + '2,"1 200,50",02.12.2026,Повтор\r\n3,-250,02.12.2026,Списание');
  assert.deepEqual(bankStatement(file, { date: 2, amount: 1 }), [
    { date: '2026-12-01', amount: 1200.5 }, { date: '2026-12-02', amount: 1200.5 },
  ]);
  assert.throws(() => bankStatement(file, { date: 1, amount: 1 }));
});
import { accumulateExpenseBars } from '../src/lib/store-finance-model.ts';

test('finance margin pairs revenue and expenses and discloses omitted costs', () => {
  const first = { date: '2026-11-01', revenue: 100, expenses: 70, cost: null };
  const second = { date: '2026-11-02', revenue: null, expenses: 200, cost: 50 };
  const data = { current: { from: first.date, to: second.date }, shops: [{ current: { days: [first, second] } }] };
  assert.equal(alignedFinanceResult(data, 10).margin, 30);
  assert.equal(alignedFinanceResult(data, 10).cost, null);
  assert.equal(alignedFinanceResult(data, 10).ownIncluded, null);
  first.cost = 20;
  second.revenue = 240;
  assert.equal(alignedFinanceResult(data, 10).margin, -10);
});

test('known product costs lower the provisional result without marking costs as complete', () => {
  const date = '2026-11-01';
  const day = { date, revenue: 100, expenses: 50, cost: null, partialCost: 25,
    missingCost: [{ sku: 'X', date, quantity: 1 }] };
  const data = { current: { from: date, to: date }, shops: [{ current: { days: [day] } }] };
  const result = alignedFinanceResult(data);
  assert.equal(result.knownCost, 25);
  assert.equal(result.cost, null);
  assert.equal(result.margin, 25);
  assert.equal(result.missingCosts, 1);
});

test('finance keeps the available cost when a period is missing a day', () => {
  const date = '2026-11-01';
  const data = { current: { from: date, to: '2026-11-02' }, shops: [{ current: { days: [
    { date, revenue: 100, expenses: 30, cost: 20 },
  ] } }] };
  const result = alignedFinanceResult(data);
  assert.equal(result.knownCost, 20);
  assert.equal(result.cost, null);
  assert.equal(result.margin, 50);
  data.shops[0].current.days[0] = { date, revenue: 100, expenses: 30, cost: null, estimatedCost: 0 };
  assert.equal(alignedFinanceResult(data).knownCost, 0);
});

test('orders margin uses covered dates and only the selected stores', () => {
  const data = {
    current: { from: '2026-11-01', to: '2026-11-03' },
    previous: { from: '2026-10-29', to: '2026-10-31' },
    shops: [{
      id: 1, current: { days: [
        { date: '2026-11-02', revenue: 100, expenses: 120, cost: null },
        { date: '2026-11-03', revenue: 30, expenses: null, cost: null },
      ] }, previous: { days: [{ date: '2026-10-31', revenue: 80, expenses: 20, cost: null }] },
    }, {
      id: 2, current: { days: [{ date: '2026-11-02', revenue: 1000, expenses: 0, cost: 0 }] },
      previous: { days: [] },
    }],
  };
  const current = financeMarginForRange(data, [1], { from: '2026-11-02', to: '2026-11-04' }, 'current');
  assert.equal(current.margin, -20);
  assert.equal(current.days, 1);
  assert.equal(current.cost, null);
  assert.equal(current.complete, false);
  const previous = financeMarginForRange(data, [1], { from: '2026-10-31', to: '2026-10-31' }, 'previous');
  assert.equal(previous.margin, 60);
  assert.equal(previous.complete, true);
  assert.equal(financeMarginForRange(data, [1], { from: '2026-11-04', to: '2026-11-04' }, 'current'), null);
});

test('expense bridge connects known expense categories and preserves gaps', () => {
  const { bars, total } = accumulateExpenseBars([100, null, 12.75]);
  assert.deepEqual(bars.map(bar => [bar.value, bar.from, bar.to]), [[100, 0, 100], [null, 100, 100], [12.75, 100, 112.75]]);
  assert.equal(total, 112.75);
});

test('known zero on days without sales does not stand in for missing product costs', () => {
  const day = (date, cost) => ({ date, cost });
  const data = {
    current: { from: '2026-11-01', to: '2026-11-02' },
    previous: { from: '2026-10-30', to: '2026-10-31' },
    shops: [{ current: { days: [day('2026-11-01', 0), day('2026-11-02', null)] },
      previous: { days: [day('2026-10-30', 0), day('2026-10-31', 0)] } }],
  };
  assert.equal(financeMetric(data, 'cost').current, null);
  assert.equal(financeMetric(data, 'cost').comparison, null);
  assert.equal(financeMetric(data, 'cost').previous, 0);
});

test('store expense comparison pairs dates and does not add an expense category twice', () => {
  const overview = { current: { from: '2026-11-01', to: '2026-11-02' }, previous: { from: '2026-10-30', to: '2026-10-31' } };
  const day = (date, revenue, expenses, fee) => ({ date, revenue, expenses, articles: [{ key: 'commission', title: 'Комиссия', amount: fee }] });
  const shop = {
    current: { days: [day('2026-11-01', 120, 150, 70), day('2026-11-02', null, 10, 5)] },
    previous: { days: [day('2026-10-30', 210, 130, 40)] },
  };
  const result = shopExpenseComparison(overview, shop);
  assert.equal(result.expenses - result.revenue, 30);
  assert.equal(result.breakdownTotal, 75);
  assert.equal(result.days, 1);
  assert.equal(result.rows[0].previous, null);
});

test('WB shows saved days as partial without replacing official totals or filling missing days', () => {
 const [store] = [{ id: 1, storeName: 'WB', marketplace: 'wildberries' }];
 const window = { from: '2026-11-20', to: '2026-11-22', stores: [{
   ...store, data: { totals: { orders: null }, daily: [{date: '2026-11-20', orders: 3}, {date: '2026-11-21', orders: 0}, {date: '2026-11-22', orders: null}] },
 }] };
 assert.deepEqual(platformPeriodMetric([store], window, 'orders', true), { value: 3, partial: true });
 assert.deepEqual(platformPeriodMetric([store], window, 'orders', false), { value: null, partial: false });
 window.stores[0].data.totals.orders = 5;
 assert.deepEqual(platformPeriodMetric([store], window, 'orders', true), { value: 5, partial: false });
});

test('a new pending day keeps saved Ozon and WB orders available without inventing a total for today', () => {
 const stores = [{id: 1, storeName: 'Ozon', marketplace: 'ozon'}, {id: 2, storeName: 'ВБ', marketplace: 'wildberries'}];
 const from = '2026-12-01', to = '2026-12-02';
 const window = {from, to, stores: stores.map((store, index) => ({...store, data: {
   totals: {orders: null, orderAmount: null},
   daily: [{date: from, orders: index === 0 ? 3 : 0, orderAmount: index === 0 ? 100 : 0}, {date: to, orders: null, orderAmount: null}],
 }}))};
 assert.deepEqual(calendarDays(from, to).map(date => dailyMetricSum(stores, window, date, 'orders', true)), [3, null]);
 assert.deepEqual(platformPeriodMetric(stores, window, 'orders', true), {value: 3, partial: true});
 assert.deepEqual(platformPeriodMetric(stores, window, 'orderAmount', true), {value: 100, partial: true});
 assert.equal(sameDailyMetricCohort(stores, window, window, from, to, 'orders'), false);
});

test('the Moscow day changes at 21:00 UTC', () => {
 assert.equal(moscowDate(new Date('2026-12-04T20:59:59.999Z')), '2026-12-04');
 assert.equal(moscowDate(new Date('2026-12-04T21:00:00.000Z')), '2026-12-05');
});

test('aggregate totals compare covered days while the incomplete day stays on the chart', () => {
 const dates = calendarDays('2026-11-29', '2026-12-02');
 const stores = [{id: 1, storeName: 'Ozon', marketplace: 'ozon'}, {id: 2, storeName: 'ВБ', marketplace: 'wildberries'}];
 const report = (reportDates, values) => ({
   from: reportDates[0], to: reportDates.at(-1), stores: stores.map((store, index) => ({
     ...store, data: {
       totals: {orders: 999},
       daily: reportDates.map((date, day) => ({date, orders: values[index][day]})),
     },
   })),
 });
 const current = report(dates, [[null, 4, 0, 2], [null, 1, 0, null]]);
 const available = dashboardDatePrefix(stores, current, dates, ['orders']);
 assert.deepEqual(available, dates.slice(0, 3));
 assert.deepEqual(dates.map(date => dailyMetricSum(stores, current, date, 'orders')), [null, 5, 0, null]);
 assert.deepEqual(coveredChartDates(dates, [[0, 4, 0, null], [null, null, null, null]]), dates.slice(0, 3));
 const previousDates = calendarDays('2026-11-25', '2026-11-28');
 const previous = report(previousDates, [[1, 2, 3, 100], [4, 5, 6, 100]]);
 const limitedCurrent = limitDashboardWindow(current, available);
 const limitedPrevious = limitDashboardWindow(previous, previousDates.slice(0, available.length));
 assert.deepEqual(available.map(date => dailyMetricSum(stores, limitedCurrent, date, 'orders', true)), [null, 5, 0]);
 assert.equal(metricSum(stores, limitedCurrent, 'orders'), null);
 assert.equal(metricSum(stores, limitedPrevious, 'orders'), 21);
 const loaded = report(dates, [[0, 4, 0, 2], [0, 1, 0, 0]]);
 assert.equal(metricSum(stores, limitDashboardWindow(loaded, available), 'orders'), 5);
 assert.equal(dashboardDatePrefix(stores, loaded, dates, ['orders']).length, 4);
});

test('rolling finance excludes today and uses two adjacent 30-day windows across month and year boundaries',()=>{
 assert.deepEqual(completedFinanceWindows('2026-12-01'),{
   current:{from:'2026-11-01',to:'2026-11-30'},previous:{from:'2026-10-02',to:'2026-10-31'},
 });
 for(const today of ['2026-01-20','2024-03-01','2026-03-31']){
   const { current, previous }=completedFinanceWindows(today);
   assert.equal(calendarDays(current.from,current.to).length,30);
   assert.equal(calendarDays(previous.from,previous.to).length,30);
   assert.equal(calendarDays(previous.to,current.from).length,2);
   assert.equal(calendarDays(current.to,today).length,2);
 }
});

test('finance projections never compare a partial month against a full month or mismatched stores',()=>{
 const amounts=(revenue,expenses)=>({revenue,expenses,commission:0,logistics:0,other:0});
 const report={from:'2026-10-01',to:'2026-10-31',dashboard:amounts(9999,9999),dailyDashboard:[{date:'2026-10-01',...amounts(100,50)},{date:'2026-10-02',...amounts(200,70)}]};
 assert.deepEqual(financePeriodAmounts(report,'2026-10-01','2026-10-02'),amounts(300,120));
 assert.equal(financePeriodAmounts(report,'2026-10-01','2026-10-03'),undefined);
 const broken=structuredClone(report);broken.dailyDashboard[0].revenue=null;
 assert.equal(financePeriodAmounts(broken,'2026-10-01','2026-10-02').revenue,null);
 const stores=[{id:1},{id:2}],current={1:{revenue:150},2:{revenue:null}},past={1:{revenue:100},2:{revenue:null}};
 assert.equal(financeComparisonBaseline(stores,current,past,'revenue'),100);
 assert.equal(change(150,financeComparisonBaseline(stores,current,past,'revenue')),50);
 assert.equal(financeComparisonBaseline(stores,{...current,2:{revenue:30}},past,'revenue'),null);
 assert.equal(change(150,financeComparisonBaseline(stores,current,{1:{revenue:0}},'revenue')),null);
});

test('platform charts retain available daily values and real zeroes without filling gaps or relaxing aggregate coverage',()=>{
 const stores=[{id:1,storeName:'A',marketplace:'wildberries'},{id:2,storeName:'B',marketplace:'wildberries'}];
 const day='2026-11-20';
 const window={from:day,to:day,stores:stores.map((store,index)=>({...store,data:{totals:{orders:index===0?5:null},daily:[{date:day,orders:index===0?5:null,bought:null}]}}))};
 window.stores[1].data.daily.push({date:'2026-11-19',orders:3,bought:null});
 assert.equal(dailyMetricSum(stores,window,day,'orders',true),5);
 assert.equal(dailyMetricSum(stores,window,day,'orders'),null);
 assert.equal(dailyMetricSum(stores,window,day,'bought',true),null);
 assert.equal(dailyMetricSum(stores,window,'2026-11-18','orders',true),null);
 window.stores[0].data.daily[0].orders=0;
 assert.equal(dailyMetricSum(stores,window,day,'orders',true),0);
 assert.deepEqual(chartCoverage(stores,window,['orders','bought']).included,[]);
 assert.equal(sameDailyMetricCohort(stores,window,window,day,day,'orders'),true);
 const previous=structuredClone(window);previous.stores[1].data.daily[0].orders=3;
 assert.equal(sameDailyMetricCohort(stores,window,previous,day,day,'orders'),false);
});

test('a combined chart uses one complete store cohort for every stage and every day',()=>{
 const store=id=>({id,storeName:String(id),marketplace:id===1?'ozon':'wildberries'});
 const stores=[store(1),store(2)];
 const point={date:'2026-11-20',views:10,carts:2,orders:1,bought:0};
 const window={from:point.date,to:point.date,stores:stores.map(s=>({...s,data:{totals:{...point},daily:[{...point}]}}))};
 window.stores[0].data.totals.views=null;window.stores[0].data.daily[0].views=null;
 const metrics=['views','carts','orders','bought'];
 assert.deepEqual(chartCoverage(stores,window,metrics).included,[stores[1]]);
 assert.equal(metricSum(chartCoverage(stores,window,metrics).included,window,'orders'),1);
 window.stores[1].data.daily=[];
 assert.deepEqual(chartCoverage(stores,window,metrics).included,[]);
 assert.equal(metricSum(chartCoverage(stores,window,metrics).included,window,'orders'),null);
});
test('aggregate is unavailable when any selected store is missing, while a verified zero stays zero',()=>{
 assert.equal(completeSum([]),null);assert.equal(completeSum([100,null]),null);assert.equal(completeSum([100,undefined]),null);assert.equal(completeSum([NaN,3]),null);assert.equal(completeSum([0,0]),0);assert.equal(completeSum([12,8]),20);
});
test('a comparison does not invent a previous baseline or divide by zero',()=>{
 assert.equal(change(10,null),null);assert.equal(change(null,10),null);assert.equal(change(10,0),null);assert.equal(change(120,100),20);assert.equal(change(80,100),-20);
});
test('calendar axis includes exactly the real dates, including a leap day and month boundary',()=>{
 assert.deepEqual(calendarDays('2024-02-28','2024-03-01'),['2024-02-28','2024-02-29','2024-03-01']);assert.equal(calendarDays('2026-11-07','2026-11-20').length,14);
});
test('partial totals keep available stores and disclose unavailable or unsupported sources',()=>{
 const stores=[{id:1,storeName:'A',marketplace:'ozon'},{id:2,storeName:'B',marketplace:'wildberries'}];
 const current={stores:[{...stores[0],data:{totals:{orders:12,bought:null},daily:[{date:'2026-11-20',orders:12,bought:null}]}}]};
 assert.equal(metricSum(stores,current,'orders'),12);
 assert.deepEqual(metricCoverage(stores,current,'orders').excluded,[stores[1]]);
 assert.equal(metricSum(stores,current,'bought'),null);
 assert.equal(metricSum(stores,undefined,'orders'),null);
 const previous={stores:[{...stores[1],data:{totals:{orders:9},daily:[{date:'2026-11-06',orders:9}]}}]};
 assert.equal(sameMetricCohort(stores,current,previous,'orders'),false);
 assert.equal(sameMetricCohort(stores,current,current,'orders'),true);
 assert.equal(sameMetricCohort(stores,current,current,'bought'),false);
});


test('store finance retains expenses with missing profit inputs and signed adjustments', async()=>{
 const {storeFinanceBars}=await import('../src/lib/store-finance-model.ts');
 const bars=storeFinanceBars([172763,null,185713.7,null,null,null]);
 assert.deepEqual(bars[2],{value:185713.7,from:0,to:185713.7});
 assert.deepEqual(bars[1],{value:null,from:0,to:0});
 assert.deepEqual(storeFinanceBars([0,-250,Infinity])[1],{value:-250,from:0,to:-250});
 assert.equal(storeFinanceBars([0,-250,Infinity])[0].value,0);
 assert.equal(storeFinanceBars([0,-250,Infinity])[2].value,null);
 assert.ok(storeFinanceBars([null,null]).every(bar=>bar.value===null));
});
import { explainOrderChange } from '../src/lib/order-change.ts';

test('order change reconciles and keeps identical articles in different stores separate', () => {
  const order = (id, sku, units, amount) => ({
    shop: { id, name: 'Test', marketplace: 'ozon' }, sku, sellerSku: sku, productId: null,
    name: sku, units, amount,
  });
  const report = explainOrderChange([order(2, 'same', 7, 7)], [order(1, 'same', 12, 12), order(1, 'third', 3, 3)]);
  assert.equal(report.total.units, -8);
  assert.deepEqual(report.rows.map(row => row.units), [-12, 7, -3]);
  assert.equal(report.total.cents, -800);
  const missing = explainOrderChange([order(1, '', 2, null)], []);
  assert.equal(missing.unlinked.units, 2);
  assert.equal(missing.total.unknownAmounts, 1);
});
