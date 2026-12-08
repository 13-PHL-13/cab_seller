import assert from "node:assert/strict";
import { parseQuality, wbQualityAccrual } from './marketplace-quality.ts';
import test from "node:test";
import { aggregateWildberriesFinance, matchedFinanceAmounts, wbFinanceDays } from "./marketplace-finance.ts";
import { financeOverviewDays, financeSnapshot, historicalProductCosts } from "./finance-overview.ts";
import { recordOzonPostingDates, unitFinanceWindows, unitOperationsByOrder, type UnitFinanceDay } from "./unit-finance.ts";
import type { OrderLine } from "./marketplace-orders.ts";

test("unit accruals reuse background finance windows across Moscow midnight", () => {
  const now = new Date("2026-12-07T21:00:00Z");
  assert.deepEqual(unitFinanceWindows("2026-12-01", "2026-12-08", now),
    [{ from: "2026-11-08", to: "2026-12-07" }]);
  assert.deepEqual(unitFinanceWindows("2026-12-08", "2026-12-08", now), []);
  assert.deepEqual(unitFinanceWindows("2026-09-27", "2026-11-08", now), [
    { from: "2026-11-08", to: "2026-12-07" },
    { from: "2026-10-09", to: "2026-11-07" },
    { from: "2026-10-01", to: "2026-10-31" },
    { from: "2026-09-01", to: "2026-09-30" },
  ]);
});

test("order-date reports include late accruals and returns, skip duplicates and disclose undated amounts", () => {
  const sale = { id: "s1", date: "2026-12-02", orderDate: "2026-11-29", sellerSku: "0001",
    revenue: 720, bought: 1, returns: 0, commission: 48, logistics: 32, ads: 0, other: 0 };
  const refund = { ...sale, id: "r1", date: "2026-12-05", revenue: -240, bought: -1, returns: 1, commission: -16, logistics: 0 };
  const outside = { ...sale, id: "s2", orderDate: "2026-12-01" };
  const unknown = { ...sale, id: "u1", date: "2026-11-30", orderDate: "2026-02-31", revenue: 16.01, commission: 5.41, logistics: 0 };
  const days: UnitFinanceDay[] = [
    { date: "2026-11-30", operations: [unknown], totalExpenses: 5.41, revenue: 16.01 },
    { date: "2026-12-02", operations: [sale, outside, sale], totalExpenses: 160, revenue: 1440 },
    { date: "2026-12-05", operations: [refund], totalExpenses: -16, revenue: -240 },
  ];
  const report = unitOperationsByOrder(days, "2026-11-27", "2026-11-30");
  assert.deepEqual(report.days, [
    { date: sale.date, operations: [sale], totalExpenses: null, revenue: null },
    { date: refund.date, operations: [refund], totalExpenses: null, revenue: null },
  ]);
  assert.equal(report.accrualThrough, "2026-12-05");
  assert.equal(report.unlinkedOperations, 1);
  assert.equal(report.unlinkedRevenue, 16.01);
  assert.equal(report.unlinkedExpenses, 5.41);
  assert.equal(days[1]?.operations.length, 3);
});

test('the finance snapshot changes with the original operation rows', () => {
  const range = { marketplace: 'wildberries', from: '2026-11-02', to: '2026-11-02' };
  const day = { date: range.from, revenue: 10000, expenses: 3345, operationsTotal: 1,
    operations: [{ id: 'original', label: 'Выплата', amount: 6655 }] };
  assert.deepEqual(financeSnapshot(range, day), financeSnapshot(range, { ...day }));
  assert.notEqual(financeSnapshot(range, day).id, financeSnapshot(range, {
    ...day, operations: [{ ...day.operations[0]!, id: 'later' }],
  }).id);
});

test("minimum-price inputs use matching days and account for losses on returns", () => {
  assert.deepEqual(matchedFinanceAmounts([
    { revenue: 1000.25, expenses: 325.10 },
    { revenue: -80, expenses: 20 },
    { revenue: 50, expenses: null },
    { revenue: null, expenses: 15 },
  ]), { revenueCents: 92025, payoutCents: 57515, coveredDays: 2 });
});

test("aggregates finance report amounts from numeric and string fields", () => {
  const result = aggregateWildberriesFinance([
    {
      retailAmount: "1200.50",
      ppvzForPay: "870.25",
      deliveryRub: "-65.5",
      storageFee: "10",
      acceptance: 2,
      penalty: "-15",
      additionalPayment: "4.25",
      deduction: "-3",
      acquiringFee: "18",
      ppvzReward: "90",
    },
    {
      retailAmount: 300,
      ppvzForPay: 210,
      deliveryRub: -20,
      storageFee: "0.50",
      acceptance: 0,
      penalty: 0,
      additionalPayment: 0,
      deduction: 0,
      acquiringFee: 6,
      ppvzReward: 20,
    },
  ]);

  assert.deepEqual(result, {
    retailAmount: 1500.5,
    sellerPayout: 1080.25,
    delivery: -85.5,
    storage: 10.5,
    acceptance: 2,
    penalties: -15,
    additionalPayments: 4.25,
    deductions: -3,
    acquiring: 24,
    marketplaceReward: 110,
  });
});

test("ignores missing, malformed and non-finite amounts without producing NaN", () => {
  const result = aggregateWildberriesFinance([
    { retailAmount: "not-a-number", ppvzForPay: null, deliveryRub: "Infinity" },
    null,
    "not-a-row",
    { retailAmount: " 1 234,50 " },
  ]);

  assert.equal(result.retailAmount, 1234.5);
  assert.equal(result.sellerPayout, 0);
  assert.equal(result.delivery, 0);
});

test("projects WB Finance API fields, subtracts returns and uses cost on the original sale date", () => {
  const rows = [
    { rrDate: "2026-11-02", saleDt: "2026-10-20T11:00:00Z", docTypeName: "Продажа", sellerOperName: "Продажа",
      vendorCode: "SKU-A", nmId: 123, quantity: 2, retailAmount: "1200.00", forPay: 1000,
      deliveryService: "30.50", paidStorage: 5, paidAcceptance: 2, acquiringFee: 20, ppvzReward: 75 },
    { rrDate: "2026-11-02", saleDt: "2026-10-20T11:00:00Z", docTypeName: "Возврат", sellerOperName: "Возврат",
      vendorCode: "SKU-A", nmId: 123, quantity: 1, retailAmount: 600, forPay: 500 },
  ];
  const [day] = wbFinanceDays(rows, "2026-11-01", "2026-11-02")!;
  assert.equal(day.revenue, 600);
  assert.equal(day.expenses, 137.5);
  assert.equal(day.items.length, 2);
  const links = [{ id: "1", sku: "sku-a", externalId: "123" }];
  const history = [
    { productId: "1", unitCost: "200.00", effectiveAt: new Date("2026-10-19T10:00:00Z") },
    { productId: "1", unitCost: "500.00", effectiveAt: new Date("2026-10-21T10:00:00Z") },
  ];
  assert.deepEqual(historicalProductCosts(day, links, history), { cost: 200, missingCost: [] });
  assert.equal(historicalProductCosts(day, links, history.slice(1)).cost, null);
  assert.equal(wbFinanceDays([{ ...rows[0], forPay: undefined }], "2026-11-01", "2026-11-02")?.[0].expenses, null);
  assert.equal(wbFinanceDays([{ ...rows[0], rrDate: undefined }], "2026-11-01", "2026-11-02"), undefined);
});


import { aggregateOzonAccruals,ozonDashboardFinance,ozonDailyDashboard,ozonExpenseBreakdown } from "./marketplace-finance-ozon.ts";
import { coveredPricingDays, estimateNegativePayout, minimumFinanceWindows, pricingObservations, recentClosedFinanceMonths } from "./minimum-price-model.ts";

test('Ozon uses the posted SKU and quantity for an accrual-date cost estimate, with gaps for refunds', () => {
  const date = '2026-12-01';
  const money = (amount: number) => ({ amount, currency: 'RUB' });
  const posting = (sale: number, quantity?: number) => ({
    date, accrued_category: 'POSTING', total_amount: money(sale),
    posting: { products: [{ sku: 42, quantity, commission: { sale_amount: money(sale), commission: money(0) } }] },
  });
  const links = [{ id: 'product', sku: 'offer', externalId: '42' }];
  const history = [{ productId: 'product', unitCost: '199.50', effectiveAt: new Date('2026-11-28T00:00:00Z') }];
  const overview = (rows: ReturnType<typeof posting>[]) => financeOverviewDays({
    marketplace: 'ozon', currency: 'RUB', from: date, to: date, totals: aggregateOzonAccruals(rows),
    dailyDashboard: ozonDailyDashboard(rows, date, date), soldItems: [], productSalesError: null, productSalesMetric: null,
  }, links, history)[0]!;
  assert.equal(overview([posting(800, 2)]).estimatedCost, 399);
  assert.equal(overview([posting(800, 2)]).cost, null);
  assert.equal(overview([posting(800)]).estimatedCost, undefined);
  assert.equal(overview([posting(800, 2), posting(-400, 1)]).estimatedCost, undefined);
});

test('product accruals retain returns and leave a multi-item Ozon charge unassigned', () => {
  const date = '2026-12-01';
  const rows = wbFinanceDays([{ rrdId: '1456', nmId: 42, vendorCode: '0007', rrDate: date,
    orderDt: '2026-11-27', docTypeName: 'Возврат', retailAmount: 100, forPay: 70, deliveryService: 10,
    quantity: 1 }], date, date);
  const [refund] = rows?.[0]?.unitAccruals ?? [];
  assert.ok(refund);
  assert.equal(refund.orderDate, '2026-11-27');
  assert.equal(refund.revenue, -100);
  assert.equal(refund.bought, -1);
  assert.equal(refund.returns, 1);
  assert.equal(refund.logistics, 10);
  const money = (amount: number) => ({ amount, currency: 'RUB' });
  const product = { sku: 42, quantity: 2, commission: { sale_amount: money(210), commission: money(-47) } };
  const ozon = ozonDailyDashboard([{ accrual_id: 'one', date, accrued_category: 'POSTING', total_amount: money(163),
    posting: { products: [product] } }, { accrual_id: 'many', date, accrued_category: 'POSTING', total_amount: money(100),
    posting: { products: [product, { ...product, sku: 43 }] } }], date, date);
  assert.deepEqual(ozon?.[0]?.unitAccruals.map(row => [row.id, row.externalProductId, row.revenue]), [['one', '42', 210]]);
});

test('Ozon splits a posting only when the products reconcile to its signed net amount', () => {
  const date = '2026-12-04';
  const money = (amount: number) => ({ amount, currency: 'RUB' });
  const products = [
    { sku: 11, quantity: 2, commission: { sale_amount: money(600), commission: money(-120) },
      delivery: { total_accrued: money(-44) } },
    { sku: 12, quantity: 1, commission: { sale_amount: money(-100), commission: money(20) } },
  ];
  const operation = (net: number) => ({ accrual_id: 'test', date, accrued_category: 'POSTING', total_amount: money(net),
    unit_number: '111-222-1', posting: { products } });
  const [matched] = ozonDailyDashboard([operation(356)], date, date) ?? [];
  assert.deepEqual(matched?.unitAccruals.map(item => [item.externalProductId, item.postingNumber,
    item.revenue, item.bought, item.returns, item.commission, item.logistics, item.other]),
    [['11', '111-222-1', 600, 2, 0, 120, 44, 0], ['12', '111-222-1', -100, -1, 1, -20, 0, 0]]);
  assert.equal(new Set(matched?.unitAccruals.map(item => item.id)).size, 2);
  assert.deepEqual(ozonDailyDashboard([operation(355.99)], date, date)?.[0]?.unitAccruals, []);
});

test('Ozon uses a confirmed Moscow order date without assigning an ambiguous or unrelated number', () => {
  const id = '111-222-1';
  const unit = '111-222';
  const unrelated = '555-000-1';
  const line = (values: Partial<OrderLine>): OrderLine => ({ id, orderNumber: id, ozonOrderNumber: unit,
    orderedAt:'2026-12-01T21:30:00Z', date:'2026-12-01', source:'Ozon FBO', sku:'SKU', name:'Тестовый товар',
    units:1, amount:100, location:'', status:'confirmed', category:'order', reason:'', ...values });
  const selected = new Set([id, unit, unrelated]);
  const dates = new Map<string,string|null>();
  recordOzonPostingDates(dates, [
    {source:'Ozon FBO',lines:[line({})]},
    {source:'Возвраты Ozon',lines:[line({orderNumber:unrelated, orderedAt:'2026-12-02T22:00:00Z'})]},
    {source:'Ozon FBS',lines:[line({orderNumber:unrelated})],error:'Данные повреждены'},
  ], selected);
  assert.deepEqual([...dates], [[id,'2026-12-02'],[unit,'2026-12-02']]);
  recordOzonPostingDates(dates, [{source:'Ozon FBS',lines:[line({orderNumber:'111-222-2',orderedAt:'2026-12-02T21:00:00Z'})]}],selected);
  assert.deepEqual([...dates], [[id,'2026-12-02'],[unit,null]]);
});

test('a negative historical payout can yield a price from known expenses and confirmed units', () => {
  const entry = { id: 'test', date: '2026-11-28', revenue: 1000, bought: 2, returns: 0, commission: 250,
    logistics: 0, ads: 0, other: 0 };
  const day = { revenue: 1000, expenses: 1200, commission: 250, unitAccruals: [entry] };
  const observed = pricingObservations([day]);
  const projection = estimateNegativePayout(1000, observed);
  assert.deepEqual(projection, { retainedRate: 0.75, expensesPerUnit: 475, netUnits: 2 });
  assert.equal(estimateNegativePayout(1000, pricingObservations([{ ...day, unitAccruals: [] }])), null);
  assert.deepEqual(minimumFinanceWindows('2026-09-27', '2026-11-30'), [
    { from: '2026-09-27', to: '2026-09-30' }, { from: '2026-10-01', to: '2026-10-31' }, { from: '2026-11-01', to: '2026-11-30' },
  ]);
  const months = recentClosedFinanceMonths('2026-12-09');
  assert.deepEqual(months[0], { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(months.at(-1), { from: '2025-10-01', to: '2025-10-31' });
});

test('the minimum-price calculation keeps saved overlapping days while an exact report is pending', () => {
  const row = (date: string, revenue: number | null, expenses: number | null) => ({ date, revenue, expenses });
  const latest = [row('2026-12-01', null, null), row('2026-12-02', 1000, 300), row('2026-12-03', 0, 0)];
  const saved = [row('2026-12-01', 200, 50), row('2026-12-02', 900, 300), row('2026-11-30', 350, 90)];
  assert.deepEqual(matchedFinanceAmounts(coveredPricingDays([latest,saved], { from:'2026-12-01', to:'2026-12-03' })),
    { revenueCents:120000, payoutCents:85000, coveredDays:3 });
});

test("Ozon breaks down nested fees without adding ledger rows or changing totals", () => {
  const date = "2026-11-30";
  const money = (amount: number) => ({ amount: String(amount), currency: "RUB" });
  const fee = (type_id: number, value: number) => ({ type_id, accrued: money(value) });
  const types = new Map([[7, { name: "Warehouse", description: "Хранение на складе" }]]);
  const rows = [
    { accrual_id: "single", date, accrued_category: "NON_ITEM", total_amount: money(-50.01), non_item_fee: fee(7, -50.01) },
    { accrual_id: "compound", date, accrued_category: "ITEM", total_amount: money(-9.99),
      item_fees: { fees: [{ fees: [fee(7, -11), fee(89, 1.01)] }] } },
  ];
  const operations = ozonDailyDashboard(rows, date, date, types)?.[0]?.operations;
  assert.deepEqual(operations?.map(({ label, category, code, amount }) => [label, category, code, amount]), [
    ["Хранение на складе", "NON_ITEM", "7", -50.01],
    ["Услуга по товару", "ITEM", undefined, -9.99],
  ]);
  assert.deepEqual(operations?.[1]?.details, [
    { label: "Хранение на складе", code: "7", amount: -11 },
    { label: "Тип начисления № 89", code: "89", amount: 1.01 },
  ]);
});

test("Ozon separates promotion and FBO, reconciles delivery services and retains ordinary charges", () => {
  const labels = ["Логистика", "Обратная логистика", "Доставка до места выдачи силами Ozon",
    "Продвижение и реклама", "Размещение товаров на складах Ozon", "Эквайринг",
    "Обеспечение материалами для упаковки товара", "Прочие начисления", "Доставка до места выдачи",
    "Обработка возвратов, отмен и невыкупов партнёрами", "Упаковка товара партнёрами",
    "Подписка Управление отзывами", "Подписка Premium", "Аналитика Premium"];
  const types = new Map(labels.map((name, index) => [index + 1, { name, description: "" }]));
  const money = (amount: number) => ({ amount: String(amount), currency: "RUB" });
  const fee = (id: number, amount: number) => ({ type_id: id, accrued: money(amount) });
  const nonItem = (id: number, amount: number) => ({
    accrued_category: "NON_ITEM", total_amount: money(amount), non_item_fee: fee(id, amount),
  });
  const posting = {
    accrued_category: "POSTING", total_amount: money(74029),
    posting: { products: [{
      commission: { sale_amount: money(172763), commission: money(-89837) },
      delivery: { total_accrued: money(-8897), services: [
        fee(1, -6754), fee(2, -1350), fee(3, -100), fee(9, -513), fee(10, -180),
      ] },
    }] },
  };
  const rows = [posting, nonItem(4, -64960), nonItem(5, -14775), nonItem(6, -1349),
    nonItem(7, -40), nonItem(8, 30000), nonItem(11, -80), nonItem(12, -2478),
    nonItem(13, -745), nonItem(14, -4250)];
  const view = ozonExpenseBreakdown(rows, types);
  assert.ok(view.complete);
  assert.equal(view.expenses, 74453);
  assert.equal(view.ads, 68183);
  assert.equal(view.fbo, 14775);
  assert.deepEqual(view.fboDetails?.map(item => item.amount), [14775]);
  assert.equal((view.expenses ?? 0) + (view.ads ?? 0) + (view.fbo ?? 0), ozonDashboardFinance(rows).expenses);
  assert.deepEqual(view.articles.find(article => article.key === "delivery")?.details.map(item => item.amount), [6754, 1350, 100]);
  assert.equal(view.articles.find(article => article.key === "partner")?.amount, 2122);
  assert.equal(view.articles.find(article => article.key === "penalties")?.amount, 40);
  assert.ok(!view.articles.some(article => ["ads", "fbo"].includes(article.key)));
  const partial = ozonExpenseBreakdown([...rows, nonItem(100, -50)], types);
  assert.equal(partial.complete, false);
  assert.equal(partial.expenses, view.expenses);
  assert.equal(partial.unclassified[0]?.amount, 50);
});

test('daily accrual projections preserve true empty days and reject undated or out-of-period rows',()=>{
 const rows=[{date:'2026-10-01',accrued_category:'ITEM',total_amount:{amount:'-10',currency:'RUB'}},{date:'2026-10-03',accrued_category:'ITEM',total_amount:{amount:'-20',currency:'RUB'}}];
 const days=ozonDailyDashboard(rows,'2026-10-01','2026-10-03');
 assert.equal(days?.length,3);assert.equal(days?.[0].expenses,10);assert.equal(days?.[1].expenses,0);assert.equal(days?.[2].expenses,20);
 assert.equal(ozonDailyDashboard([...rows,{accrued_category:'ITEM'}],'2026-10-01','2026-10-03'),undefined);
 assert.equal(ozonDailyDashboard(rows,'2026-10-02','2026-10-03'),undefined);
});

test('Ozon dashboard reconciles realized revenue and net accruals including refunds',()=>{
  const posting=(sale:number,net:number,fee:number,delivery:number)=>({accrued_category:'POSTING',total_amount:{amount:String(net),currency:'RUB'},posting:{products:[{commission:{sale_amount:{amount:String(sale)},commission:{amount:String(fee)}},delivery:{total_accrued:{amount:String(delivery)}}}]}});
  const result=ozonDashboardFinance([posting(1000,750,-100,-150),posting(-200,-180,20,0),{accrued_category:'ITEM',total_amount:{amount:'-50',currency:'RUB'}}]);
  assert.deepEqual(result,{revenue:800,expenses:280,commission:80,logistics:150,other:50});
  assert.equal(ozonDashboardFinance([{accrued_category:'POSTING',total_amount:{amount:'750'}}]).revenue,null);
  assert.equal(ozonDashboardFinance([{accrued_category:'POSTING',total_amount:{amount:'750'}}]).expenses,null);
  assert.equal(ozonDashboardFinance([]).revenue,0);
  const deliveryOnly={accrued_category:'POSTING',total_amount:{amount:'-30',currency:'RUB'},posting:{products:[{delivery:{total_accrued:{amount:'-30'}}}]}};
  assert.deepEqual(ozonDashboardFinance([posting(1000,750,-100,-150),deliveryOnly]),{revenue:1000,expenses:280,commission:100,logistics:180,other:0});
  assert.equal(ozonDashboardFinance([{...deliveryOnly,total_amount:{amount:'400',currency:'RUB'}}]).revenue,null);
});

test("aggregates Ozon accrual totals by top-level category without double counting", () => {
  const result = aggregateOzonAccruals([
    { accrued_category: "POSTING", total_amount: { amount: "120.25", currency: "RUB" } },
    { accrued_category: "ITEM", total_amount: { amount: "-10.10", currency: "RUB" } },
    { accrued_category: "NON_ITEM", total_amount: { amount: "5", currency: "RUB" } },
    { accrued_category: "CONTAINER_FEES", total_amount: { amount: "-2.15", currency: "RUB" } },
    { accrued_category: "FUTURE_CATEGORY", total_amount: { amount: "1", currency: "RUB" } },
    { accrued_category: "POSTING", total_amount: { currency: "RUB" } },
  ]);

  assert.deepEqual(result, {
    accrued: 114,
    posting: 120.25,
    item: -10.1,
    nonItem: 5,
    containerFees: -2.15,
    other: 1,
    accrualsCount: 6,
    missingAmountRows: 1,
  });
});

test("WB advertising deductions stay inside the published expense total", () => {
  const base = { rrDate: "2026-11-02", retailAmount: 0, forPay: 0 };
  const [day] = wbFinanceDays([
    { ...base, deduction: 30, bonusTypeName: "ВБ.Продвижение" },
    { ...base, deduction: 5, bonusTypeName: "Прочее удержание" },
    { ...base, deduction: -3, bonusTypeName: "Корректировка ВБ.Продвижение" },
  ], "2026-11-02", "2026-11-02")!;
  assert.equal(day.advertising, 27);
  assert.equal(day.deductions, 32);
  assert.equal(day.expenses, 32);
});

test("WB quality rows link only to a unique deduction for the same item, date, reason and signed value", () => {
  const [retention] = parseQuality('deductions', { data: { reports: [{
    dtBonus: '2026-11-01T21:30:00Z', nmId: 42, oldShkId: 111, newShkId: 222, bonusType: 'Подмена FBW', bonusSumm: 120,
  }] } }).rows;
  assert.ok(retention);
  const row = { rrDate: '2026-11-02', nmId: 42, shkId: 111, sellerOperName: 'Удержание',
    bonusTypeName: 'Подмена FBW', forPay: 0, retailAmount: 0, deduction: 120 };
  const ledger = (entries: unknown[]) => wbFinanceDays(entries, '2026-11-02', '2026-11-02')!;
  const days = ledger([
    { ...row, rrdId: 10 }, { ...row, rrdId: 11, deduction: -120 }, { ...row, rrdId: 12, shkId: 222 },
    { ...row, rrdId: 13, bonusTypeName: 'Прочее' }, { ...row, rrdId: 14, nmId: 43 },
  ]);
  assert.deepEqual(wbQualityAccrual('deductions', retention, days), { date: '2026-11-02', id: '10' });
  assert.equal(wbQualityAccrual('deductions', retention, ledger([{ ...row, rrdId: 10 }, { ...row, rrdId: 20 }])), null);
  assert.equal(wbQualityAccrual('antifraud', retention, days), null);
  assert.deepEqual(wbQualityAccrual('deductions', { ...retention, charge: -120 }, days), { date: '2026-11-02', id: '11' });
});
