import test from 'node:test';
import assert from 'node:assert/strict';
import {validateImport,parseCsv,effectiveCost,mergeCosts,allocateDelivery,calculateAllocatedBatch,scenario,validApproval,demoCostState,COMPONENTS} from '../src/commerce/costs-model.js';
import {validateManualImport,MANUAL_HEADERS,priceCosts} from '../src/commerce/costs-manual.js';
import {unitRows,summarize,summarizeAvailable,groupKey,setMatch,detachMatch,dateRange,exportRows,unitReportStatus,unitRowStatus,unitWorkbookSheets,unitRisks,unitCostFor} from '../src/commerce/unit-model.js';
import {xlsxBytes,xlsxWorkbook} from '../src/commerce/unit-xlsx.js';
import {costTemplateRows, validateCatalogCostImport} from '../src/commerce/costs-catalog.js';
import {minimumPriceDates,minimumPriceMonth} from '../src/commerce/costs-controls.js';
import {loadUnitLossCount,unitReportPeriod} from '../src/commerce/unit.js';

test('a profitable overall SKU can hide a loss in one store',()=>{
 const scenarios={...base,costFor:listing=>listing.storeId==='1'?1000:0};
 const stores=unitRows({...scenarios,byStore:true});
 assert.equal(stores.length,2);
 assert.ok(unitRisks(stores.find(group=>group.store.id==='1').total).includes('Убыток'));
 assert.ok(!unitRisks(stores.find(group=>group.store.id==='2').total).includes('Убыток'));
 assert.equal(unitRows(scenarios).length,1);
 assert.deepEqual(unitRisks({profit:null,profitRate:null,revenue:null,drr:null}),[]);
});

test('loss alerts count current month report groups with the same links, before-tax margin and scope',async()=>{
 const period=unitReportPeriod('2026-12-09');
 assert.deepEqual(period,{from:'2026-12-01',to:'2026-12-09'});
 const scope={...period,storeIds:['2','1']};
 const listings=[
  {id:'ozon-loss',storeId:'1',sku:'A',costHistory:[{from:'2026-12-01',cost:97}]},
  {id:'wb-loss',storeId:'2',sku:'A',costHistory:[{from:'2026-12-01',cost:104}]},
  {id:'unknown',storeId:'2',sku:'B'},
 ];
 const saleDate='2026-12-05';
 const operations=listings.slice(0,2).map(l=>({id:l.id,listingId:l.id,storeId:l.storeId,
  saleDate,orderDate:saleDate,bought:1,revenue:100,commission:5}));
 operations.push({id:'earlier',listingId:'unknown',storeId:'2',saleDate:'2026-11-25',bought:0,logistics:300});
 const accrualLinks={retained:'wb-loss'};
 const state={version:1,links:{'["2","wb-loss"]':'listing:wb-loss'},settings:{1:{taxRate:20},2:{taxRate:20}},columns:[],accrualLinks};
 const signal=new AbortController().signal;
 const calls=[];
 const runtime={
  readScoped:key=>JSON.stringify(key.includes('unit-economics')?state:{version:1,records:[]}),
  sessionStores:()=>[{id:'1',platform:'ozon'},{id:'2',platform:'wb'}],
  loadUnitSnapshot:async(...args)=>{
   calls.push(args);
   return {listings,operations,source:'api',complete:false,pending:true};
  },
 };
 assert.deepEqual(await loadUnitLossCount(runtime,scope,signal),{count:2,pending:true});
 assert.deepEqual(calls[0],['2026-12-01','2026-12-09',signal,'sales',accrualLinks,['1','2']]);
 assert.deepEqual(await loadUnitLossCount(runtime,{...scope,storeIds:['1']},signal),{count:1,pending:true});
 assert.deepEqual(await loadUnitLossCount(runtime,{...scope,storeIds:['not-permitted']},signal),{count:0,pending:false});
 assert.equal(calls.length,2);
});

test('minimum price periods include the first day and use the dashboard date by default', () => {
  assert.deepEqual(minimumPriceDates('2026-12-29', 7), { from: '2026-12-29', to: '2027-01-04' });
  assert.deepEqual(minimumPriceDates('', 14, Date.parse('2026-12-04T19:30:00Z')),
    { from: '2026-12-05', to: '2026-12-18' });
});
import {labelModules} from '../src/lib/label-barcode.ts';
test('import preserves leading zeros and a genuine zero; errors prevent partial application',()=>{
 const result=validateImport(parseCsv('\uFEFFАртикул продавца;Себестоимость\n0001;0\n"A;2";"1 200,50"'));
 assert.deepEqual(result.items,[{sku:'0001',cost:0},{sku:'A;2',cost:1200.5}]);
 assert.equal(validateImport([['Артикул продавца','Себестоимость'],['x',-1],['y',10],['y',20]]).errors.length,2);
 assert.throws(()=>validateImport([['Wrong','Header'],['x',1]]));
});
test('supplier template requires all three fields and rejects missing or fractional quantities',()=>{
 assert.equal(validateManualImport([MANUAL_HEADERS,['0001','100,25',7]]).items[0].qty,7);
 for(const qty of ['',0,-1,1.5])assert.equal(validateManualImport([MANUAL_HEADERS,['x',100,qty]]).errors.length,1);
});
test('allocation reconciles cents, quantity and value; blank draft rows do not become goods',()=>{
 assert.deepEqual(allocateDelivery(.01,[1,1,1]),[.01,0,0]);
 const rows=[{id:'a',sku:'a',qty:2,values:{purchase:100}},{id:'b',sku:'b',qty:1,values:{purchase:400}},{id:'blank',sku:'',qty:1,values:{purchase:''}}];
 const result=calculateAllocatedBatch(rows,COMPONENTS,{labels:{total:90,mode:'quantity'},bags:{total:60,mode:'value'}});
 assert.deepEqual(result.map(r=>r.unitCost),[140,470]);assert.equal(result.reduce((n,r)=>n+r.batchCost,0),750);
 assert.throws(()=>calculateAllocatedBatch([{id:'x',sku:'x',qty:1,values:{purchase:0}}],COMPONENTS,{delivery:{total:10,mode:'value'}}));
});
test('the unit price sums displayed amounts and an empty expense does not erase other allocations', () => {
  const rows = [{ id: 'x', sku: 'x', qty: 20, values: { purchase: 343.04 } }];
  const pools = Object.fromEntries(Object.entries({
    labels: 492.74, bags: 601.34, fulfillment: 793.17, delivery: 574.32,
  }).map(([key, total]) => [key, { total, mode: 'quantity' }]));
  const [result] = calculateAllocatedBatch(rows, COMPONENTS, pools);
  assert.equal(result.unitCost, 466.13);
  assert.equal(result.batchCost, 9322.37);
  pools.delivery.total = '';
  const [withoutDelivery] = calculateAllocatedBatch(rows, COMPONENTS, pools);
  assert.equal(withoutDelivery.unitCost, 437.41);
  assert.equal(withoutDelivery.unitShares.delivery, 0);
});

test('cost templates preserve codes and import rejects inconsistent or ambiguous identities', () => {
  const catalog = [
    { sku: '0001', name: 'Коврик', wb: ['001'], ozon: ['A'], markets: ['wb', 'ozon'] },
    { sku: '0002', name: 'Коврик', wb: ['002'], ozon: [], markets: ['wb'] },
  ];
  const [headers, first, second] = costTemplateRows(catalog);
  assert.equal(first[0], '0001');
  assert.deepEqual(validateCatalogCostImport([headers, [...first.slice(0, -1), 0], second], catalog).items, [{ sku: '0001', cost: 0 }]);
  assert.equal(validateCatalogCostImport([['Наименование товара', 'Себестоимость'], ['Коврик', '12,50']], catalog).errors.length, 1);
  assert.deepEqual(validateCatalogCostImport([['Код ВБ', 'Себестоимость'], ['002', '12,50']], catalog).items, [{ sku: '0002', cost: 12.5 }]);
  assert.equal(validateCatalogCostImport([headers, ['0001', 'Коврик', '002', '', 12]], catalog).errors.length, 1);
});

test('label symbols preserve codes and validate the EAN checksum', () => {
  const ean = labelModules('4601234567893', 'EAN13');
  assert.equal(ean.length, 117);
  assert.equal(ean.slice(11, 14), '101');
  assert.throws(() => labelModules('4601234567894', 'EAN13'), /Контрольная/);
  assert.equal(labelModules('001234', 'CODE128').length, 88);
  assert.notEqual(labelModules('001234', 'CODE128'), labelModules('1234', 'CODE128'));
  assert.throws(() => labelModules('абв', 'CODE39'));
});
test('platform overrides survive common updates, and the draft feeds prices without mutating records',()=>{
 let records=mergeCosts([],[{sku:'x',cost:100}],'all');records=mergeCosts(records,[{sku:'x',cost:130}],'wb');records=mergeCosts(records,[{sku:'x',cost:90}],'all');
 assert.equal(effectiveCost(records,'x','wb').cost,130);assert.equal(effectiveCost(records,'x','ozon').cost,90);
 const state={...demoCostState(),records,rows:[{id:'x',sku:'x',qty:2,values:{purchase:200}}]};
 assert.equal(effectiveCost(priceCosts(state,'all','ozon').records,'x','ozon').cost,200);assert.equal(effectiveCost(records,'x','ozon').cost,90);
});
test('price uses markup on cost, rounds upward, and invalidates the selection after source changes',()=>{
 const v=scenario(503.02,25,330000,1000000);assert.equal(v.price,1905.38);assert.equal(v.breakeven,1524.31);assert.equal(v.profit,125.76);
 assert.equal(scenario(100,25,0,100),null);assert.equal(scenario(100,25,110,100),null);
 assert.equal(validApproval({cost:100,payouts:33,revenue:100,period:'2026-10'},100,{payouts:33,revenue:100,period:'2026-11'}),false);
});
test('negative realized payout remains visible and the modeled price covers unit costs',()=>{
 const projection={retainedRate:0.75,expensesPerUnit:475,netUnits:2};
 const price=scenario(300,20,-200,1000,projection);
 assert.equal(price.price,1113.34);
 assert.equal(price.profit,60.01);
 assert.equal(scenario(300,20,-200,1000),null);
});
const stores=[{id:'1',platform:'wb'},{id:'2',platform:'ozon'}],listings=stores.map(s=>({id:'p',storeId:s.id,sku:'001',name:'Product'}));
const op=(id,rev)=>({id,storeId:id,listingId:'p',orderDate:'2026-11-01',saleDate:'2026-11-05',orders:2,bought:1,cancellations:0,returns:0,revenue:rev,commission:10,logistics:5,ads:5,other:0});
const base={stores,listings,operations:[op('1',100),op('2',200)],from:'2026-11-01',to:'2026-11-30',costFor:()=>20,settings:{1:{taxRate:0},2:{taxRate:0}}};

test('a current cost is distinctly labelled when the sale predates it, including intentional zero', () => {
 const records = [{sku:'001',scope:'all',cost:0,at:'2026-11-21T22:00:00Z'}];
 assert.deepEqual(unitCostFor(records,'api',listings[0],'ozon','2026-11-21'),{cost:0,estimated:true});
 assert.deepEqual(unitCostFor(records,'api',listings[0],'ozon','2026-11-22'),{cost:0,estimated:false});
 const [group] = unitRows({...base,source:'api',operations:[base.operations[0]],
   costFor:(listing,market)=>unitCostFor(records,'api',listing,market,'2026-11-21')});
 assert.equal(group.total.missingCost,0);
 assert.equal(group.total.estimatedCost,1);
 assert.equal(group.total.cost,0);
 assert.equal(group.total.profit,80);
 assert.match(unitRowStatus(group.total).reason,/текущее сохранённое значение/);
});

test('a missing counterpart never erases a confirmed SKU amount or becomes zero', () => {
 const [sku] = unitRows({ ...base, source: 'api', operations: [base.operations[0]] });
 assert.equal(sku.total.revenue, 100);
 assert.equal(sku.total.bought, 1);
 assert.equal(sku.total.partial, true);
 assert.deepEqual(sku.markets.map(market => market.total.revenue), [100, null]);
 assert.equal(summarizeAvailable(sku.rows, true).revenue, 100);
 assert.equal(summarizeAvailable(sku.rows.filter(row => row.unknown), true).revenue, null);
});

test('unit workbook preserves each amount once per level and recalculates filtered weighted totals', () => {
 const groups = unitRows(base);
 const sheets = unitWorkbookSheets(groups, { scope: [['Период',base.from,base.to]], unit: false });
 assert.deepEqual(sheets.map(sheet=>sheet.name), ['Товары','Площадки','Магазины']);
 assert.deepEqual(sheets.map(sheet=>sheet.rows.slice(sheet.headerRow,sheet.filterEnd).map(row=>row[10])), [[220],[60,160],[60,160]]);
 assert.equal(sheets[0].rows[2][1], '001');
 assert.match(sheets[1].rows.at(-1)[10].formula, /SUBTOTAL\(109,K2:K3\)/);
 const weighted = unitWorkbookSheets(groups, { scope: [], unit: true });
 assert.match(weighted[2].rows.at(-1)[10].formula, /SUBTOTAL\(109,S2:S3\)\/SUBTOTAL\(109,G2:G3\)/);
 const xml = new TextDecoder().decode(xlsxWorkbook(weighted));
 assert.ok(xml.includes('sheet name="Магазины"') && xml.includes('autoFilter ref="A1:O3"') && xml.includes('hidden="1"'));
 assert.ok(xml.includes('fullCalcOnLoad="1"'));
});
test('unit hierarchy reconciles amounts, dates and explicitly matched seller SKUs',()=>{
 const [g]=unitRows(base);assert.equal(g.markets.length,2);assert.equal(g.total.profit,220);assert.equal(g.total.unitProfit,110);
 assert.equal(summarize(g.markets.map(m=>m.total)).profit,g.total.profit);
 assert.equal(unitRows({...base,to:'2026-11-01'})[0].total.bought,0);
 const ls=[listings[0],{...listings[1],sku:'OZ-1'}];let links=setMatch({},ls[1],groupKey(ls[0]));assert.equal(unitRows({...base,listings:ls,links}).length,1);
 links=detachMatch(links,ls[1]);assert.equal(unitRows({...base,listings:ls,links}).length,2);
 assert.throws(()=>dateRange('2026-02-30','2026-03-01'));
});
test('unavailable operations are unknown, while a complete source can contain an actual zero',()=>{
 const [g]=unitRows({...base,operations:[],source:'api'});assert.equal(g.total.revenue,null);assert.equal(g.total.bought,null);assert.equal(g.total.profit,null);assert.equal(g.total.missingCost,0);
 assert.equal(summarize([],true).revenue,null);assert.equal(summarize([]).revenue,0);
 assert.equal(unitRows({...base,source:'api',settings:{}})[0].total.profit,220);
 assert.equal(unitRows({...base,costFor:()=>null})[0].total.profit,null);
 assert.equal(demoCostState().rows.length,0);assert.equal(demoCostState().finance.wb.revenue,null);
});
test('monthly overhead is allocated before product filtering and no cost is counted twice',()=>{
 const operations=[op('1',100),{...op('1',200),id:'second',listingId:'q'}];
 const groups=unitRows({...base,listings:[listings[0],{...listings[0],id:'q',sku:'002'}],operations,settings:{1:{taxRate:0,monthly:{'2026-11':100.01}}}});
 assert.equal(summarize(groups.map(g=>g.total)).extra,100.01);
 assert.equal(groups[0].total.extra,33.34);
});
test('Excel export keeps SKU text and never converts a cell to an executable formula',()=>{
 const rows=exportRows(unitRows(base));assert.equal(rows[1][1],'001');
 const bytes=xlsxBytes([['001','=HYPERLINK("x")','<unsafe>']]),text=new TextDecoder().decode(bytes);
 assert.equal(new DataView(bytes.buffer).getUint32(0,true),0x04034b50);assert.ok(text.includes('t="inlineStr"'));assert.ok(!text.includes('<f>'));assert.ok(text.includes('&lt;unsafe&gt;'));
});

test('unit economics shares reasons with Excel while preserving numeric zero and blank unknown values', () => {
  const report = { source: 'api', complete: false, operations: [], operationNotice: 'Операции ожидают подтверждения.' };
  const scope = { connected: 2, selected: 2, matched: 1, filtered: false };
  const availability = unitReportStatus(report, scope);
  const unknownGroups = unitRows({ ...base, ...report });
  const unknownRow = exportRows(unknownGroups, { availability })[1];
  assert.equal(unknownRow[6], null);
  assert.deepEqual(unknownRow.slice(-2), [availability.label, availability.reason]);
  assert.deepEqual(unitRowStatus(unknownGroups[0].total, { availability }), availability);
  const zero = exportRows(unitRows({ ...base, ...report, complete: true }))[1];
  assert.equal(zero[6], 0);
  assert.equal(zero[7], 0);
  assert.match(zero.at(-1), /Выкупов за вычетом возвратов нет/);
  assert.equal(unitReportStatus(report, { ...scope, connected: 0 }).label, 'Нет подключённых магазинов');
  assert.equal(unitReportStatus(report, { ...scope, matched: 0, filtered: true }).label, 'Пустой отбор');
  assert.equal(unitReportStatus(report, { ...scope, matched: 0, filtered: true, filterNeedsOperations: true }).label,
    'Операции недоступны');
  const missingInputs = exportRows(unitRows({ ...base, source: 'api', settings: {}, costFor: () => null }))[1];
  assert.equal(missingInputs[10], null);
  assert.match(missingInputs.at(-1), /себестоимость/);
});

test('unit margin without complete cost uses available cost and excludes taxes', () => {
 const [group] = unitRows({ ...base, costFor: listing => listing.storeId === '1' ? 20 : null });
 assert.equal(group.total.margin, 240);
 assert.equal(group.total.missingCost, 1);
 assert.equal(group.total.profit, null);
 assert.equal(group.markets[0].total.margin, 60);
});

test('unit economics uses before-tax amounts with or without legacy tax settings', () => {
 const [group] = unitRows({ ...base, settings: { 1:{taxRate:6}, 2:{taxRate:20} },
  costFor:()=>({cost:20,estimated:true}) });
 assert.equal(group.total.profit,220);
 assert.equal(group.total.unitProfit,110);
 assert.equal(group.total.expenses,40);
 assert.equal(group.total.estimatedCost,2);
 assert.match(unitRowStatus(group.total).reason,/Себестоимость на дату покупки/);
});

test('minimum price month selection covers a whole month across leap years and year changes', () => {
  assert.deepEqual(minimumPriceMonth(2024, 1), { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(minimumPriceMonth(2026, 3), { from: '2026-04-01', to: '2026-04-30' });
  assert.deepEqual(minimumPriceMonth(2026, -1), { from: '2025-12-01', to: '2025-12-31' });
});
