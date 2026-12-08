// Preserved from the approved Dashboard-node-v1 prototype.
// Денежные входы — рубли; суммы складываются в копейках. API-адаптер передаёт
// операции со стабильными id и датами. Демо-генератор не является API площадки.
import {allocateDelivery,effectiveCost} from './costs-model.js';
export const UNIT_KEY='navigator-unit-economics-v1';
export const moneyRound=n=>Math.round((n+Number.EPSILON)*100)/100;
export const normalizeSku=s=>String(s??'').normalize('NFC').trim();
export const listingKey=l=>JSON.stringify([l.storeId,l.id]);
export const groupKey=(l,links={})=>links[listingKey(l)]||(l.unlinked?'listing:'+listingKey(l):'sku:'+normalizeSku(l.sku));
const sum=(rows,k)=>rows.reduce((n,r)=>n+Math.round((r[k]||0)*100),0)/100;
const fields=['orders','bought','cancellations','returns','revenue','commission','logistics','ads','other','tax','extra','cost'];
export function summarize(rows,unavailable=false){
 if(rows.some(r=>r.unknown)||(!rows.length&&unavailable))return {...Object.fromEntries([...fields,'expenses','payout','margin','profit','unitProfit','unitCost','profitRate','markup','drr','buyoutRate'].map(k=>[k,null])),missingCost:rows.reduce((n,r)=>n+(r.missingCost||0),0),missingTax:0};
 const r=Object.fromEntries(fields.map(k=>[k,sum(rows,k)]));
 if(rows.some(row=>row.fromAccrual)){r.orders=null;r.cancellations=null;}
 r.missingCost=rows.reduce((n,x)=>n+(x.missingCost||0),0);r.missingTax=rows.reduce((n,x)=>n+(x.missingTax||0),0);
 r.estimatedCost=rows.reduce((n,x)=>n+(x.estimatedCost||0),0);
 r.expenses=moneyRound(r.commission+r.logistics+r.ads+r.other+r.tax+r.extra);
 r.payout=moneyRound(r.revenue-r.commission-r.logistics-r.other);
 r.margin=moneyRound(r.revenue-(r.missingCost?0:r.cost)-r.commission-r.logistics-r.ads-r.other);
 r.profit=r.missingCost||r.missingTax||r.estimatedCost?null:moneyRound(r.margin-r.tax-r.extra);
 r.unitProfit=r.bought&&r.profit!==null?moneyRound(r.profit/r.bought):null;
 r.unitCost=r.bought&&!r.missingCost?moneyRound(r.cost/r.bought):null;
 r.profitRate=r.revenue&&r.profit!==null?r.profit/r.revenue*100:null;
 r.markup=r.cost&&r.profit!==null?r.profit/r.cost*100:null;
 r.drr=r.revenue?r.ads/r.revenue*100:null;
 const finished=r.bought+r.cancellations+r.returns;r.buyoutRate=r.cancellations!==null&&finished?r.bought/finished*100:null;
 return r;
}
export function summarizeAvailable(rows,unavailable=false) {
 const known=rows.filter(row=>!row.unknown);
 const partial=known.length<rows.length;
 return {...summarize(known,unavailable||partial),partial:partial&&known.length>0};
}
export function dateRange(from,to){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(from)||!/^\d{4}-\d{2}-\d{2}$/.test(to))throw Error('Выберите начало и конец периода.');
 const start=Date.parse(from+'T00:00:00Z'),end=Date.parse(to+'T00:00:00Z');
 if(!Number.isFinite(start)||!Number.isFinite(end)||new Date(start).toISOString().slice(0,10)!==from||new Date(end).toISOString().slice(0,10)!==to||start>end)throw Error('Начало периода должно быть не позже конца.');
 if((end-start)/86400000>365)throw Error('Выберите период не длиннее года.');
 return Array.from({length:(end-start)/86400000+1},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10));
}
export function unitCostFor(records, source, listing, market, date) {
 if(listing.unlinked)return {cost:null,estimated:false};
 const record=effectiveCost(records,listing.costSku||listing.sku,market);
 if(source!=='api')return {cost:record?.cost??listing.demoCost??null,estimated:false};
 const history=(listing.costHistory||[]);
 const [latest]=history.filter(item=>date&&item.from<=date).sort((a,b)=>b.from.localeCompare(a.from));
 if(latest)return {cost:latest.cost,estimated:false};
 const activeDate=record?.at ? new Date(Date.parse(record.at)+3*3600000) : null;
 const recordDate=activeDate && Number.isFinite(activeDate.getTime()) ? activeDate.toISOString().slice(0,10) : null;
 if(record&&date&&recordDate&&recordDate<=date)return {cost:record.cost,estimated:false};
 return {cost:record?.cost??null,estimated:Boolean(record)};
}
export function unitRisks(total) {
 return [
  ...(total.profit !== null && total.profit < 0 ? ['Убыток'] : []),
  ...(total.revenue > 0 && total.drr >= 30 ? ['ДРР от 30%'] : []),
  ...(total.revenue > 0 && total.profitRate !== null && total.profitRate >= 0 && total.profitRate < 5 ? ['Маржа ниже 5%'] : []),
 ];
}
export function unitRows({listings,operations,stores,links={},costFor,settings={},from,to,basis='sales',storeIds,platform='all',source='demo',complete=false,byStore=false}){
 dateRange(from,to);
 const allowed=new Map(stores.filter(s=>(platform==='all'||s.platform===platform)&&(!storeIds||storeIds.includes(s.id))).map(s=>[s.id,s]));
 const ls=new Map(listings.filter(l=>allowed.has(l.storeId)).map(l=>[listingKey(l),l]));
 const productKey=l=>byStore?JSON.stringify([l.storeId,groupKey(l,links)]):groupKey(l,links);
 // Дополнительные расходы распределяются по выручке полного месяца магазина,
 // до фильтра по товару/дню. Поэтому поиск не меняет прибыль единицы.
 const monthOps=new Map(),allocatedExtra=new Map();
 for(const o of operations){if(!allowed.has(o.storeId))continue;const date=basis==='orders'?o.orderDate:(o.saleDate||o.orderDate);if(!date)continue;const k=JSON.stringify([o.storeId,date.slice(0,7)]);if(!monthOps.has(k))monthOps.set(k,[]);monthOps.get(k).push(o);}
 for(const [key,ops] of monthOps){
  const [id,month]=JSON.parse(key),monthStart=month+'-01',next=new Date(monthStart+'T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth()+1);
  const monthEnd=new Date(next.getTime()-86400000).toISOString().slice(0,10);
  if(source==='api'&&(!complete||from>monthStart||to<monthEnd))continue;
  const total=Number(settings[id]?.monthly?.[month]||0),weights=ops.map(o=>Math.max(0,o.revenue));
  if(!weights.some(Boolean))continue;
  const allocations=allocateDelivery(total,weights);ops.forEach((o,i)=>allocatedExtra.set(o.id,allocations[i]));
 }
 const all=[];
 for(const o of operations){const l=ls.get(listingKey({storeId:o.storeId,id:o.listingId}));if(!l)continue;
  const date=basis==='orders'?o.orderDate:(o.saleDate||o.orderDate);
  if(!date)continue;
  const s=allowed.get(l.storeId),config=settings[s.id]||{};
  const costDate=o.fromAccrual&&o.bought<0&&!o.orderDate?null:o.orderDate||date;
  const resolved=costFor(l,s.platform,costDate);
  const evidence=resolved&&typeof resolved==='object'?resolved:{cost:costDate?resolved:null,estimated:false};
  const {cost,estimated}=evidence;
  if(basis==='sales'&&o.orderDate>=from&&o.orderDate<=to)all.push({...Object.fromEntries(fields.map(k=>[k,0])),id:o.id+':order',date:o.orderDate,storeId:o.storeId,listing:l,store:s,groupId:productKey(l),orders:o.orders,missingCost:0,missingTax:0});
  if(date<from||date>to)continue;
  const taxRate=config.taxRate??(source==='demo'?6:null);
  all.push({...o,orders:basis==='sales'?0:o.orders,date,listing:l,store:s,groupId:productKey(l),cost:cost===null?0:moneyRound(cost*o.bought),missingCost:cost===null?Math.abs(o.bought):0,estimatedCost:estimated?Math.abs(o.bought):0,missingTax:taxRate===null&&o.revenue?1:0,tax:moneyRound(o.revenue*Number(taxRate)/100),extra:allocatedExtra.get(o.id)||0});
 }
 if(source==='api'&&!complete){
  const reported=new Set(all.map(row=>listingKey(row.listing)));
  for(const l of ls.values()){
   const key=listingKey(l);
   if(reported.has(key))continue;
   all.push({...Object.fromEntries(fields.map(k=>[k,null])),id:'missing:'+key,date:from,listing:l,
    store:allowed.get(l.storeId),storeId:l.storeId,groupId:productKey(l),unknown:true,missingCost:0});
  }
 }
 // Даже товары без операций в периоде остаются в таблице.
 const groups=new Map();
 for(const l of ls.values()){
  const id=productKey(l), key=groupKey(l,links);
  if(!groups.has(id))groups.set(id,{id,sku:key.startsWith('sku:')?key.slice(4):l.sku,name:l.name,listings:[],rows:[],store:byStore?allowed.get(l.storeId):null});
  groups.get(id).listings.push(l);
 }
 for(const o of all)groups.get(o.groupId)?.rows.push(o);
 return [...groups.values()].map(g=>({...g,total:summarizeAvailable(g.rows),markets:[...new Set(g.listings.map(l=>allowed.get(l.storeId).platform))].map(platform=>{
  const members=g.listings.filter(l=>allowed.get(l.storeId).platform===platform),rows=g.rows.filter(o=>o.store.platform===platform);
  return {platform,total:summarizeAvailable(rows),stores:[...new Set(members.map(l=>l.storeId))].map(id=>({store:allowed.get(id),listings:members.filter(l=>l.storeId===id),rows:rows.filter(o=>o.storeId===id),total:summarizeAvailable(rows.filter(o=>o.storeId===id))}))};})}));
}
export function setMatch(links,listing,target){
 if(typeof target!=='string'||!target||target.length>500)throw Error('Выберите товар для объединения.');
 return {...links,[listingKey(listing)]:target};
}
export function detachMatch(links,listing){return setMatch(links,listing,'listing:'+listingKey(listing));}
const missingOperations = 'Не получены операции продаж и расходов по товарам.';

export function unitReportStatus(dataset, { connected, selected, matched, filtered, filterNeedsOperations = false }) {
 if (!connected) return { label: 'Нет подключённых магазинов', reason: 'Подключите магазин, чтобы получить отчёт.' };
 if (!selected) return { label: 'Пустой отбор', reason: 'Выберите хотя бы один магазин.' };
 if (!matched && filtered && !filterNeedsOperations) return { label: 'Пустой отбор', reason: 'По выбранным фильтрам товары не найдены.' };
 if (dataset.loading) return { label: 'Загружаем операции', reason: 'Таблица обновится автоматически.' };
 if (dataset.complete !== true && dataset.source !== 'demo') return {
  label: dataset.operations.length ? 'Неполная выгрузка' : dataset.pending ? 'Загружаем операции' : 'Операции недоступны',
  reason: dataset.operationNotice || missingOperations,
 };
 if (!matched) return { label: 'Пустой отчёт', reason: 'За выбранный период товаров в отчёте нет.' };
 return { label: 'Данные доступны', reason: '' };
}

export function unitRowStatus(total, { availability, unit = false } = {}) {
 if (total.bought === null) return availability?.reason ? availability : { label: 'Операции недоступны', reason: missingOperations };
 const reasons = [];
 if (total.partial) reasons.push('Показатели рассчитаны по карточкам с доступными начислениями.');
 if (total.missingCost) reasons.push('Не задана себестоимость части выкупленных товаров.');
 if (total.estimatedCost) reasons.push('Себестоимость на дату покупки не подтверждена. Для оценки взято текущее сохранённое значение.');
 if (total.missingTax) reasons.push('Не задана налоговая ставка магазина.');
 if (!total.bought) reasons.push('Выкупов за период нет, показатели на единицу не рассчитываются.');
 if (!total.revenue && total.profit !== null) reasons.push('При нулевой выручке рентабельность не рассчитывается.');
 return { label: total.partial || total.missingCost || total.missingTax || total.estimatedCost ? 'Неполный расчёт' : !total.bought && unit ? 'Нет выкупов' : 'Данные доступны',
  reason: reasons.join(' ') };
}

export function exportRows(groups,{unit=false,availability}={}){
 const header=['Уровень','Артикул продавца','Товар','Площадка','Магазин','Заказы, шт.','Выкупы, шт.','Выручка, ₽','Себестоимость, ₽','Расходы, ₽','Прибыль, ₽','Прибыль / шт., ₽','Рентабельность, %','Состояние','Причина'];
 const row=(level,g,t,market='',store='')=>{
  const d=unit?(t.bought||null):1,n=v=>v===null||d===null?null:moneyRound(v/d);
  const state=unitRowStatus(t,{availability,unit});
  return [level,g.sku,g.name,market,store,t.orders,t.bought,n(t.revenue),t.missingCost?null:n(t.cost),n(t.expenses),n(t.profit),t.unitProfit,t.profitRate===null?null:moneyRound(t.profitRate),state.label,state.reason];
 };
 return [header,...groups.flatMap(g=>[row('Товар',g,g.total),...g.markets.flatMap(m=>[row('Площадка',g,m.total,m.platform),...m.stores.map(s=>row('Магазин',g,s.total,m.platform,s.store.name))])])];
}

export function unitWorkbookSheets(groups, { unit, availability, scope }) {
 const [header, ...rows] = exportRows(groups, { unit, availability });
 const absoluteRows = unit ? exportRows(groups, { availability }).slice(1) : rows;
 const platformName = { wb: 'ВБ', ozon: 'Ozon' };
 return [['Товары', 'Товар'], ['Площадки', 'Площадка'], ['Магазины', 'Магазин']].map(([name, level], index) => {
  const notes = index === 0 ? scope : [];
  const headerRow = notes.length + 1;
  const detail = rows.flatMap((row, i) => {
   if(row[0] !== level) return [];
   const cells = [...row];
   cells[3] = platformName[cells[3]] ?? cells[3];
   return [unit ? [...cells, ...absoluteRows[i].slice(7, 11)] : cells];
  });
  const first = headerRow + 1, last = headerRow + detail.length;
  const totals = ['Итого по фильтру'];
  if (detail.length) {
   const range = c => c + first + ':' + c + last;
   const count = 'SUBTOTAL(103,' + range('A') + ')';
   const total = c => 'SUBTOTAL(109,' + range(c) + ')';
   const complete = c => 'SUBTOTAL(102,' + range(c) + ')=' + count;
   const formula = (checks, calculation) => ({ formula: 'IF(AND(' + [count+'>0',...checks].join(',') + '),' + calculation + ',"")' });
   for (const [i, c] of [[5, 'F'], [6, 'G']]) totals[i] = formula([complete(c)], total(c));
   const amounts = unit ? ['P','Q','R','S'] : ['H','I','J','K'];
   for (const [i, c] of amounts.entries()) totals[7+i] = unit
    ? formula([complete(c), complete('G'), total('G')+'<>0'], 'ROUND('+total(c)+'/'+total('G')+',2)')
    : formula([complete(c)], total(c));
   totals[11] = formula([complete(amounts[3]), complete('G'), total('G')+'<>0'], 'ROUND('+total(amounts[3])+'/'+total('G')+',2)');
   totals[12] = formula([complete(amounts[3]), complete(amounts[0]), total(amounts[0])+'<>0'],
    'ROUND(100*'+total(amounts[3])+'/'+total(amounts[0])+',2)');
  }
  return { name, rows: [...notes, unit ? [...header, 'Выручка всего', 'Себестоимость всего', 'Расходы всего', 'Прибыль всего'] : header,
    ...detail, ...detail.length ? [totals] : []], headerRow, filterEnd: last, columns: header.length, hiddenColumns: unit ? [16, 19] : undefined };
 });
}
