// Approved prototype UI, with server persistence and scoped lifecycle.
import {COST_KEY,loadCostState} from './costs-model.js';
import {UNIT_KEY,unitRows,summarizeAvailable,dateRange,listingKey,groupKey,setMatch,detachMatch,unitWorkbookSheets,unitReportStatus,unitRowStatus,unitCostFor,unitRisks} from './unit-model.js';
import {moscowDate} from '../lib/dashboard-model.ts';
import {abcPeriodDays,orderRatingKey} from '../lib/abc-preferences.ts';

import {xlsxWorkbook} from './unit-xlsx.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num=(n,d=0)=>n==null?'—':Number(n).toLocaleString('ru-RU',{maximumFractionDigits:d}),money=n=>n==null?'—':num(n,2)+' ₽',pct=n=>n==null?'—':num(n,1)+'%';
const arrow='<svg viewBox="0 0 20 20" aria-hidden="true"><path d="m7 4 6 6-6 6" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>';
const columns={abc:'ABC',xyz:'XYZ',margin:'Маржа до налогов',orders:'Заказы, шт.',returns:'Возвраты, шт.',cancellations:'Отмены, шт.',commission:'Комиссия',logistics:'Логистика',ads:'Реклама',drr:'ДРР',other:'Прочие удержания',tax:'Налоги',extra:'Доп. расходы',payout:'К выплате',markup:'Прибыль / себестоимость',buyoutRate:'Выкуп, %'};
const sortColumns=[['sku','Товар / артикул'],['bought','Выкупы, шт.'],['revenue','Выручка'],['cost','Себестоимость'],
 ['expenses','Расходы'],['profit','Прибыль'],['unitProfit','Прибыль / шт.'],['profitRate','Рентабельность']];
const summaryColumns=['bought','revenue','expenses','profit'];
const detailColumns=['cost','unitProfit','profitRate'];
const metricLabels={...columns,...Object.fromEntries(sortColumns)};
const expenseColumns=[['commission','Комиссия'],['logistics','Логистика и возвраты'],['ads','Реклама'],
 ['other','Прочие удержания'],['tax','Налоги'],['extra','Доп. расходы']];
const option=(id,label,value)=>`<option value="${esc(id)}"${id===value?' selected':''}>${esc(label)}</option>`;
let noteIndex=0;
function unitNote(label,message){
 const id='unit-note-'+(++noteIndex);
 return `<span class="metric-note"><button type="button" class="metric-note-trigger" popovertarget="${id}" aria-label="${esc(label)}"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" aria-hidden="true"><circle cx="8" cy="8" r="6.3"/><path d="M8 7.2v4" stroke-linecap="round"/><circle cx="8" cy="5" r=".65" fill="currentColor" stroke="none"/></svg></button><span class="metric-note-panel" role="note" id="${id}" popover="auto">${esc(message)}</span></span>`;
}
function isUnitComplete(dataset,stores,{from,to,basis='sales',platform='all',storeIds}){
 if(!dataset.coverage)return dataset.complete;
 const expected=dateRange(from,to).length;
 const selected=stores.filter(store=>(platform==='all'||store.platform===platform)&&(!storeIds||storeIds.includes(store.id)));
 return basis==='sales'&&selected.length>0&&selected.every(store=>dataset.coverage.some(row=>row.storeId===store.id&&row.completeProductDays===expected));
}
export function unitReportPeriod(today=moscowDate()) {
 return {from:today.slice(0,7)+'-01',to:today};
}
function readUnitState(runtime) {
 try {
  const state=JSON.parse(runtime.readScoped(UNIT_KEY));
  if(state?.version===1&&state.links&&state.settings&&Array.isArray(state.columns))return state;
 }catch{}
 return {version:1,links:{},settings:{},columns:[]};
}
const isLoss=group=>group.total.profit<0;
function reportGroups(dataset,stores,options,saved,costFor) {
 return unitRows({...dataset,...options,stores,links:saved.links,settings:saved.settings,costFor});
}
export async function loadUnitLossCount(runtime,{from,to,storeIds},signal) {
 const saved=readUnitState(runtime);
 const stores=runtime.sessionStores();
 const selected=stores.filter(store=>storeIds.includes(store.id)).map(store=>store.id);
 if(!selected.length)return {count:0,pending:false};
 const options={from,to,basis:'sales',storeIds:selected};
 const dataset=await runtime.loadUnitSnapshot(from,to,signal,options.basis,saved.accrualLinks,selected);
 const records=loadCostState(runtime.readScoped(COST_KEY)).records;
 const complete=isUnitComplete(dataset,stores,options);
 const costFor=(listing,market,date)=>unitCostFor(records,dataset.source,listing,market,date);
 const count=reportGroups({...dataset,complete},stores,options,saved,costFor).filter(isLoss).length;
 return {count,pending:Boolean(dataset.pending)};
}
export function initUnitEconomics(root,runtime){
 const {currentCompany,sessionStores,permitted,hasFinance,permission,scopedKey,readScoped,getUnitSnapshot}=runtime;
 const PLATFORMS={wb:'ВБ',ozon:'Ozon'};
 const abort=new AbortController();
 const listen=(target,name,fn,options)=>target.addEventListener(name,fn,{...(typeof options==='boolean'?{capture:options}:options),signal:abort.signal});
 const $=s=>root.querySelector(s),stores=()=>sessionStores(),editable=()=>permission('editCosts');
 let saved=readUnitState(runtime);
 const params=new URLSearchParams(location.search);
 let {from,to}=unitReportPeriod();
 try { dateRange(params.get('from'),params.get('to')); from=params.get('from');to=params.get('to'); } catch {}
 const requestedStores=[...new Set([...params.getAll('store'),...(params.get('stores')??'').split(',')].filter(Boolean))];
 const platform=params.get('platform')==='wildberries'?'wb':params.get('platform');
 const filters={from,to,platform:Object.hasOwn(PLATFORMS,platform)?platform:'all',
  stores:requestedStores.length?requestedStores.filter(id=>stores().some(store=>store.id===id)):null,
  query:'',condition:params.get('loss')==='1'?'loss':'all',basis:params.get('basis')==='orders'?'orders':'sales',byStore:params.get('view')==='stores'};
 const scopedStores=()=>stores().filter(store=>(filters.platform==='all'||store.platform===filters.platform)&&
  (filters.stores===null||filters.stores.includes(store.id)));
 const scopeKey=()=>[filters.from,filters.to,filters.basis,scopedStores().map(store=>store.id).join(',')].join(':');
 let opened=new Set(),marketOpened=new Set(),details=new Set(),unit=false,sort='profit',ascending=false,metric='revenue',chartProduct=params.get('product'),groups=[],dataset=null,costState=null,days=[],message='',availability,selectedStores=[];
 const compactWidth=760;
 let compact=root.clientWidth>0&&root.clientWidth<compactWidth;
 function status(text,error=false){message=text;const s=$('#ue-status');if(s){s.textContent=text;s.classList.toggle('ue-error',error);}}
 function persist(){try{runtime.persist('unit',saved);return true;}catch{status('Не удалось сохранить изменения на сервере.',true);return false;}}
 function costFor(l,market,date){return unitCostFor(costState.records,dataset.source,l,market,date);}
 let ratings=null, ratingKey='', ratingRequest, ratingTimer, ratingNotice='';
 function loadRatings(force=false) {
  if (!runtime.loadAbcRatings) return;
  const storeIds=scopedStores().map(store=>store.id), key=[filters.to,abcPeriodDays(),...storeIds].join(':');
  if (!storeIds.length || !filters.from || !filters.to || filters.from>filters.to) {
   ratingRequest?.abort();clearTimeout(ratingTimer);ratingKey='';ratings=null;ratingNotice='';return;
  }
  if (ratingKey===key&&(!force||ratingRequest)) return;
  if (ratingKey!==key) { ratings=null;ratingNotice='Загружаем классификацию по заказам…'; }
  ratingKey=key;ratingRequest?.abort();clearTimeout(ratingTimer);
  const controller=new AbortController();ratingRequest=controller;
  runtime.loadAbcRatings(filters.to,storeIds,controller.signal).then(result=>{
   if (controller.signal.aborted||abort.signal.aborted) return;
   ratings=result;ratingRequest=undefined;
   ratingNotice=result.from?'ABC/XYZ по заказам · '+result.from+' — '+result.to+
    '. Для XYZ нужны две полные недели и заказы товара.':
    'Общий ABC/XYZ появится после подтверждения заказов всех выбранных магазинов. В расшифровке доступны классы по загруженным магазинам.';
   ratingTimer=setTimeout(()=>{if(!document.hidden)loadRatings(true);},120_000);refresh();
  }).catch(()=>{
   if (controller.signal.aborted||abort.signal.aborted) return;
   ratingRequest=undefined;ratingNotice='Классификация по заказам временно недоступна.';
   ratingTimer=setTimeout(()=>{if(!document.hidden)loadRatings(true);},120_000);refresh();
  });
 }
 function abcClass(listings,key,byStore) {
  if (!ratings || !listings?.length) return '—';
  const lookup=byStore?ratings.stores:ratings.total;
  const labels=new Set(listings.map(item=>lookup.get(orderRatingKey(item.storeId,item.sku))?.[key]).filter(Boolean));
  return labels.size===0?'—':labels.size===1?[...labels][0]:'Смешано';
 }
 let loadedUnit=null, unitRequest, requestedUnit='', unitTimer, loadFailure='';
 function retryUnit() { if(!document.hidden)loadUnit(true); }
 function loadUnit(force=false){
  if(!runtime.loadUnitSnapshot)return;
  const {from,to,basis}=filters,key=scopeKey(),storeIds=scopedStores().map(store=>store.id);
  if (!storeIds.length) {unitRequest?.abort();unitRequest=undefined;clearTimeout(unitTimer);requestedUnit='';loadFailure='';return;}
  if(requestedUnit===key&&(!force||unitRequest))return;
  if(requestedUnit!==key)loadFailure='';
  requestedUnit=key;unitRequest?.abort();clearTimeout(unitTimer);
  const controller=new AbortController();unitRequest=controller;
  runtime.loadUnitSnapshot(from,to,controller.signal,basis,saved.accrualLinks,storeIds).then(value=>{
   if(!controller.signal.aborted&&!abort.signal.aborted){
    unitRequest=undefined;loadFailure='';loadedUnit={key,value};refresh();
    const next=Date.parse(value.nextAttemptAt??'')-Date.now();
    unitTimer=setTimeout(retryUnit,value.pending ? Math.max(30_000, Math.min(120_000, Number.isFinite(next)?next:30_000)) : 120_000);
   }
  }).catch(error=>{
   if(!controller.signal.aborted&&!abort.signal.aborted){
    unitRequest=undefined;loadFailure=error.message||'Не удалось прочитать операции.';
    refresh();
    if(!error.status||error.status===408||error.status===429||error.status>=500)
     unitTimer=setTimeout(retryUnit, Math.max(30_000, Math.min(120_000,(error.retryAt??0)-Date.now())));
   }
  });
 }
 function compute(){dataset=loadedUnit?.key===scopeKey()?loadedUnit.value:{...getUnitSnapshot(currentCompany()?.id),loading:!loadFailure};costState=loadCostState(readScoped(COST_KEY));const q=filters.query.trim().toLocaleLowerCase('ru');
  dataset={...dataset,complete:isUnitComplete(dataset,stores(),{...filters,storeIds:filters.stores})};
  groups=reportGroups(dataset,stores(),{...filters,storeIds:filters.stores},saved,costFor).filter(g=>(!q||[g.sku,g.name,...g.listings.map(l=>l.sku)].join(' ').toLocaleLowerCase('ru').includes(q))&&(filters.condition==='all'||filters.condition==='loss'&&isLoss(g)||filters.condition==='missing'&&(g.total.missingCost>0||g.listings.some(l=>costFor(l,stores().find(s=>s.id===l.storeId).platform,filters.to).cost===null))));
  groups.sort((a,b)=>{const av=sort==='sku'?a.sku:a.total[sort],bv=sort==='sku'?b.sku:b.total[sort];if(av===null)return bv===null?0:1;if(bv===null)return -1;return (typeof av==='string'?av.localeCompare(bv,'ru',{numeric:true}):av-bv)*(ascending?1:-1);});if(chartProduct&&loadedUnit?.key===scopeKey()&&!groups.some(g=>g.id===chartProduct))chartProduct=null;
 }
 function shell(){if(!permitted('unit')||!hasFinance()){root.innerHTML='<h1>Юнит-экономика</h1><p class="ue-note">Для просмотра нужны доступ к разделу и право видеть финансы.</p>';return;}
  root.innerHTML=`<header class="ue-page-head"><div><span class="ue-eyebrow">Аналитика товаров</span><h1>Юнит-экономика</h1><p>Один товар — общая картина по всем площадкам и магазинам</p></div><span class="ue-badge">Данные компании</span></header><section class="ue-filters" aria-label="Фильтры юнит-экономики"><label>Период с<input type="date" id="ue-from" value="${filters.from}"></label><label>по<input type="date" id="ue-to" value="${filters.to}"></label><label>Площадка<select id="ue-platform">${option('all','Все площадки',filters.platform)}${Object.entries(PLATFORMS).filter(([id])=>stores().some(s=>s.platform===id)).map(([id,n])=>option(id,n,filters.platform)).join('')}</select></label><label>Отчёт по магазину<select id="ue-one-store">
    ${option('all','Все выбранные магазины',filters.stores?.length===1?filters.stores[0]:'all')}
    ${stores().map(s=>option(s.id,shopLabel(s),filters.stores?.length===1?filters.stores[0]:'all')).join('')}</select></label><details class="ue-store-picker"><summary id="ue-store-label">Все магазины</summary><div><label class="ue-check"><input type="checkbox" id="ue-all-stores"${filters.stores===null?' checked':''}>Все доступные магазины</label>${stores().map(s=>`<label class="ue-check" data-store-platform="${s.platform}"><input type="checkbox" data-ue-store="${esc(s.id)}"${filters.stores===null||filters.stores.includes(s.id)?' checked':''}>${esc(s.name)}<small>${PLATFORMS[s.platform]}</small></label>`).join('')}</div></details><label class="ue-search">Найти товар<input id="ue-search" type="search" placeholder="Артикул продавца или название" value="${esc(filters.query)}"></label></section><div class="ue-controls"><div class="ue-segment" role="group" aria-label="Способ расчёта"><button data-ue-basis="sales">По дате продажи</button><button data-ue-basis="orders">По дате заказа</button></div><p id="ue-basis-help"></p></div><div class="ue-controls"><div class="ue-segment" role="group" aria-label="Группировка товаров"><button type="button" data-ue-view="overall" aria-pressed="${!filters.byStore}">Общий итог</button><button type="button" data-ue-view="stores" aria-pressed="${filters.byStore}">По магазинам</button></div><label class="ue-check"><input type="checkbox" id="ue-loss"${filters.condition==='loss'?' checked':''}>Вывести убыточные товары</label></div><p class="ue-note" id="ue-source-note"></p><p id="ue-status" role="status" aria-live="polite">${esc(message)}</p><div id="ue-content"></div><dialog id="ue-dialog" class="ue-dialog" aria-labelledby="ue-dialog-title"></dialog>`;refresh();
 }
 function statusText(state){return state.reason||state.label;}
 function metricValue(total,key,listings,byStore=false){
  if(key==='abc'||key==='xyz')return abcClass(listings,key,byStore);
  if(['profitRate','drr','markup','buyoutRate'].includes(key))return pct(total[key]);
  if(['bought','orders','returns','cancellations'].includes(key))return num(total[key]);
  if(key==='unitProfit')return money(total.unitProfit);
  if(total[key]==null||(key==='cost'&&total.missingCost)||(key==='tax'&&total.missingTax))return '—';
  return money(unit?(total.bought?total[key]/total.bought:null):total[key]);
 }
 function costHint(total,key){
  if(key==='cost'&&total.missingCost)return '<small class="ue-error">Укажите себестоимость</small>';
  if(key==='cost'&&total.estimatedCost)return unitNote('Как учтена себестоимость','Оценка по текущей себестоимости.');
  if(key==='margin'&&total.missingCost)return unitNote('Как рассчитана маржа','Без учёта себестоимости товаров.');
  return '';
 }
 function cells(t,extras,listings,byStore=false){

  return [...sortColumns.slice(1).map(([key])=>key),...extras].map(key=>`<td${key==='profit'?(' class="ue-profit'+(t.profit<0?' ue-negative':'')+'"'):''}>${esc(metricValue(t,key,listings,byStore))}${costHint(t,key)}</td>`).join('');
 }
 function reportNote(total){
  const reason=unitRowStatus(total,{availability,unit}).reason;
  return reason?unitNote('О расчёте показателей по товару',reason):'';
 }
 function riskLabels(total){return unitRisks(total).map(label=>'<small class="ue-risk">'+esc(label)+'</small>').join('');}
 function stockNote(total, listings, brief=false){
  if(!listings.length || !listings.every(listing => {
   const stock = dataset.currentStock?.[listing.storeId];
   const market = stores().find(store => store.id === listing.storeId)?.platform;
   return stock?.zero.has(market === 'ozon' ? 'offer:' + listing.sku : 'sku:' + listing.externalProductId);
  })) return '';
  if(brief)return '<small class="ue-card-stock">Остаток на площадке · 0 шт.</small>';
  const fees = [['комиссия',total.commission],['логистика и возвраты',total.logistics],['реклама',total.ads],
   ['прочие удержания',total.other],['налоги',total.tax],['доп. расходы',total.extra]]
   .filter(([,value]) => value > 0).map(([label,value]) => label + ' — ' + money(value));
  const parts = new Set(listings.map(listing => stores().find(store => store.id === listing.storeId)?.platform === 'ozon' ? 'Ozon FBO' : 'ВБ FBW'));
  const stamp = listings.length === 1 ? ' · ' + new Date(dataset.currentStock[listings[0].storeId].updatedAt)
   .toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'}) + ' МСК' : '';
  return '<small class="ue-stock-note"><strong>Сейчас на складе ' + [...parts].join(' и ') + ' — 0 шт.</strong>' + esc(stamp) +
   '<br>' + (fees.length ? 'За выбранный период учтены ' + esc(fees.join(', ')) + '. Площадка может начислить услуги и возвраты после продажи.' :
    'Выкупы и начисления в отчёте относятся к выбранному периоду.') + '</small>';
 }
 function groupHtml(g,extras){const open=opened.has(g.id);return `<tr class="ue-product${g.total.profit<0?' ue-loss-row':''}"><th scope="row"><button class="ue-tree" data-ue-group="${esc(g.id)}" aria-expanded="${open}">${arrow}<span><strong>${esc(g.name)}</strong><small>Арт. ${esc(g.sku)} · ${g.store?esc(shopLabel(g.store)):g.markets.length+' площадок · '+g.listings.length+' предложений'}</small>${riskLabels(g.total)}${stockNote(g.total,g.listings)}</span></button>${reportNote(g.total)}</th>${cells(g.total,extras,g.listings,Boolean(g.store))}<td><button class="ue-link" data-ue-chart-product="${esc(g.id)}">График</button></td></tr>${open?g.markets.map(m=>{const key=JSON.stringify([g.id,m.platform]),mo=marketOpened.has(key);return `<tr class="ue-platform-row"><th scope="row"><button class="ue-tree" data-ue-market="${esc(key)}" aria-expanded="${mo}">${arrow}<span><span class="market-dot ${m.platform}"></span><strong>${PLATFORMS[m.platform]}</strong><small>${m.stores.length} магазинов</small></span></button></th>${cells(m.total,extras,m.stores.flatMap(store=>store.listings),Boolean(g.store))}<td></td></tr>${mo?m.stores.map(s=>{const sk=JSON.stringify([g.id,s.store.id]),detail=details.has(sk);return `<tr class="ue-store-row${s.total.profit<0?' ue-loss-row':''}"><th scope="row"><span class="ue-store-name">${esc(s.store.name)}<small>${s.listings.map(l=>esc(l.sku)).join(', ')}</small>${stockNote(s.total,s.listings)}</span>${reportNote(s.total)}</th>${cells(s.total,extras,s.listings,true)}<td><button class="ue-link" data-ue-detail="${esc(sk)}" aria-expanded="${detail}">${detail?'Скрыть':'Расходы'}</button></td></tr>${detail?`<tr class="ue-detail"><td colspan="${9+extras.length}"><div class="ue-expense-grid">${expenseRows(s.total).map(([n,v])=>`<div><span>${n}</span><strong>${v}</strong></div>`).join('')}</div><a href="/products/minimum">Себестоимость и минимальные цены →</a></td></tr>`:''}`;}).join(''):''}`;}).join(''):''}`;}
 function shopLabel(shop){return PLATFORMS[shop.platform]+' · '+shop.name;}
 function mobileMetrics(total,keys,listings,byStore){
  return `<dl class="ue-card-metrics">${keys.map(key=>`<div>
    <dt>${metricLabels[key]}</dt><dd${key==='profit'&&total.profit<0?' class="ue-negative"':''}>
    ${esc(metricValue(total,key,listings,byStore))}${costHint(total,key)}</dd></div>`).join('')}</dl>`;
 }
 function rowExplanation(total){
  const reason=unitRowStatus(total,{availability,unit}).reason;
  return reason?`<p class="ue-card-explanation">О расчёте показателей ${esc(reason)}</p>`:'';
 }
 function expenseRows(total){
  return expenseColumns.map(([key,label])=>[label,money(unit?(total.bought&&total[key]!=null?total[key]/total.bought:null):total[key])]);
 }
 function mobileStore(group,entry,extras){
  const key=JSON.stringify([group.id,entry.store.id]),show=details.has(key);
  return `<li class="ue-card-store"><h4>${esc(entry.store.name)}</h4><p class="ue-card-meta">${entry.listings.map(item=>esc(item.sku)).join(', ')}</p>
    ${mobileMetrics(entry.total,summaryColumns,entry.listings,true)}
    <button type="button" class="ue-btn ue-card-expand" data-ue-detail="${esc(key)}" aria-expanded="${show}">${show?'Скрыть расходы':'Показатели и расходы магазина'}</button>
    ${show?`<div class="ue-card-expanded">
     ${mobileMetrics(entry.total,[...detailColumns,...extras],entry.listings,true)}
     ${stockNote(entry.total,entry.listings)}${rowExplanation(entry.total)}
     <dl class="ue-card-metrics">${expenseRows(entry.total).map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
     <a class="ue-link" href="/products/minimum">Себестоимость и минимальные цены →</a>
    </div>`:stockNote(entry.total,entry.listings,true)}</li>`;
 }
 function mobileMarket(group,market,extras){
  const key=JSON.stringify([group.id,market.platform]),show=marketOpened.has(key);
  return `<li class="ue-card-market"><button type="button" class="ue-tree" data-ue-market="${esc(key)}" aria-expanded="${show}">
    ${arrow}<span><strong>${PLATFORMS[market.platform]}</strong><small class="ue-card-meta">Магазинов · ${market.stores.length}</small></span>
    </button>${mobileMetrics(market.total,summaryColumns)}
    ${show?`<div class="ue-card-expanded">${mobileMetrics(market.total,[...detailColumns,...extras],market.stores.flatMap(store=>store.listings),Boolean(group.store))}
      ${rowExplanation(market.total)}<ul class="ue-card-stores">${market.stores.map(entry=>mobileStore(group,entry,extras)).join('')}</ul></div>`:''}</li>`;
 }
 function mobileProduct(group,extras){
  const show=opened.has(group.id),byStore=Boolean(group.store);
  return `<li class="ue-card-product${group.total.profit<0?' ue-card-loss':''}">
    <button type="button" class="ue-tree" data-ue-group="${esc(group.id)}" aria-expanded="${show}">${arrow}<span>
     <strong>${esc(group.name)}</strong><small class="ue-card-meta">Арт. ${esc(group.sku)} · ${byStore?esc(shopLabel(group.store)):`Площадок ${group.markets.length} · предложений ${group.listings.length}`}</small>
    </span></button>
    ${riskLabels(group.total)}${mobileMetrics(group.total,summaryColumns,group.listings,byStore)}${rowExplanation(group.total)}
    ${show?`<div class="ue-card-expanded">
      ${mobileMetrics(group.total,[...detailColumns,...extras],group.listings,byStore)}
      ${stockNote(group.total,group.listings)}
      <button type="button" class="ue-btn" data-ue-chart-product="${esc(group.id)}">График товара</button>
      <ul class="ue-card-markets">${group.markets.map(market=>mobileMarket(group,market,extras)).join('')}</ul>
    </div>`:stockNote(group.total,group.listings,true)}</li>`;
 }
 function emptyProducts(){
  return esc(statusText(availability))+(availability.label==='Пустой отбор'?'<br><button class="ue-btn" id="ue-reset-filters">Сбросить фильтры</button>'
   :availability.label==='Нет подключённых магазинов'?'<br><a href="/settings">Открыть подключения</a>':'');
 }
 function productReport(total,extras){
  if(compact)return groups.length?`<section class="ue-mobile-products" aria-label="Прибыльность товаров">
    <details class="ue-card-totals" id="ue-card-totals"><summary>Итого · ${groups.length} товаров</summary>
     ${mobileMetrics(total,[...summaryColumns,...detailColumns,...extras])}${rowExplanation(total)}</details>
    <ul class="ue-card-products">${groups.map(group=>mobileProduct(group,extras)).join('')}</ul>
   </section>`:`<div class="ue-empty">${emptyProducts()}</div>`;
  const headings=sortColumns.map(([key,label])=>`<th scope="col"${sort===key?` aria-sort="${ascending?'ascending':'descending'}"`:''}>
   <button type="button" data-ue-sort="${key}">${label} ${sort===key?(ascending?'↑':'↓'):''}</button></th>`).join('');
  const body=groups.map(group=>groupHtml(group,extras)).join('')||`<tr><td colspan="${9+extras.length}" class="ue-empty">${emptyProducts()}</td></tr>`;
  return `<div class="ue-table-scroll" tabindex="0" role="region" aria-label="Таблица прибыльности товаров"><table class="ue-table">
   <thead><tr>${headings}${extras.map(key=>`<th scope="col">${columns[key]}</th>`).join('')}<th scope="col"><span class="ue-sr">Действия</span></th></tr></thead>
   <tbody>${body}</tbody>${groups.length?`<tfoot><tr><th scope="row">Итого · ${groups.length} товаров</th>${cells(total,extras)}<td></td></tr></tfoot>`:''}
  </table></div>`;
 }
 function mobileSorting(){
  return `<label>Сортировка<select id="ue-mobile-sort">${sortColumns.map(([key,label])=>option(key,label,sort)).join('')}</select></label>
   <button type="button" class="ue-btn" id="ue-mobile-sort-order" aria-label="Порядок сортировки · ${ascending?'по возрастанию':'по убыванию'}">
    ${ascending?'↑ Возрастание':'↓ Убывание'}</button>`;
 }
 function unassignedDetails(rows){
  const known=rows.filter(row=>row.knownExpenseDays&&row.unassigned);
  if(!known.length)return '';
  return '<details class="section-data-action"><summary>Расходы без привязки к товару</summary>'+known.map(row=>{
   const shop=selectedStores.find(store=>store.id===row.storeId);
   const catalog='/products/catalog?'+new URLSearchParams({store:row.storeId});
   const reasons=[['noArticle','Начислено на магазин без артикула'],['ambiguous','Найдено несколько карточек'],['missingCard','Артикул отсутствует в связях каталога']];
   return '<div><strong>'+esc(shopLabel(shop))+' · '+money(row.unassignedExpense)+'</strong><p>'+num(row.cardCount)+' карточек · '+
    num(row.matchedOperations)+' сопоставленных операций</p><ul>'+reasons.map(([key,label])=>'<li>'+label+' · '+money(row.unassigned[key])+'</li>').join('')+
    '</ul>'+((row.unmatchedArticles??[]).length?'<details><summary>Артикулы, которые стоит сверить</summary><ul>'+
      row.unmatchedArticles.slice(0,30).map(item=>'<li>'+esc(item.article)+' · '+money(item.amount)+
        (item.possible?' · возможное совпадение <a href="'+esc(catalog+'&'+new URLSearchParams({article:item.possible.sku}))+'">'+esc(item.possible.sku)+'</a>'+
          (editable()?' <button type="button" class="ue-btn" data-ue-accrual="'+esc(item.key)+'">Проверить связь</button>':''):'')+'</li>').join('')+'</ul></details>':'')+
    '<a class="ue-btn" href="'+esc(catalog)+'">Связи карточек магазина</a></div>';
  }).join('')+'</details>';
 }
 function selectedCoverage(){
  return (dataset.coverage??[]).filter(row=>selectedStores.some(store=>store.id===row.storeId));
 }
 function refresh(){if(!permitted('unit')||!hasFinance())return;try{loadRatings();compute();loadUnit();}catch(e){status(e.message,true);return;}
  $('#ue-basis-help').textContent=filters.basis==='sales'?'Заказы — на дату оформления, выкупы и связанные показатели — на дату продажи.':'Результат продажи относится к дате оформления заказа. Недавние заказы ещё могут измениться.';
  for(const b of root.querySelectorAll('[data-ue-basis]'))b.setAttribute('aria-pressed',b.dataset.ueBasis===filters.basis);
  selectedStores=scopedStores();
  availability=unitReportStatus(dataset,{connected:stores().length,selected:selectedStores.length,matched:groups.length,
    filtered:Boolean(filters.query.trim())||filters.condition!=='all',filterNeedsOperations:filters.condition==='loss'});
  $('#ue-store-label').textContent=filters.stores===null?'Все магазины':selectedStores.length===1
   ?shopLabel(selectedStores[0]):`Магазины: ${selectedStores.length}`;
  $('#ue-one-store').value=filters.stores?.length===1?filters.stores[0]:'all';
  const coverage=selectedCoverage();
  const scope=coverage.map(row=>{
   const shop=selectedStores.find(store=>store.id===row.storeId);
   if(filters.basis==='orders'){
    const through=row.accrualThrough?'последняя дата начислений '+new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeZone:'UTC'}).format(new Date(row.accrualThrough)):'даты начислений пока не подтверждены';
    const unlinked=row.unlinkedOperations?' · без даты заказа '+row.unlinkedOperations+' операций за период. Выручка '+money(row.unlinkedRevenue)+', расходы '+money(row.unlinkedExpenses):'';
    return shopLabel(shop)+' · '+through+unlinked+(row.detail?' · '+row.detail:'');
   }
   return shopLabel(shop)+' · '+row.days+' дн. по отчётам'+(row.knownExpenseDays&&row.unassignedExpense!==0?' · не распределено по товарам '+money(row.unassignedExpense):'')+(row.detail?' · '+row.detail:'');
  });
  const cutoff=dataset.end&&dataset.end<filters.to
   ? dataset.end<filters.from ? 'Финансовые начисления за выбранные даты ещё не закрыты.' :
     'Начисления учитываются по '+new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeZone:'UTC'}).format(new Date(dataset.end))+' включительно.'
   : '';
  const reportNotes=[availability.reason,cutoff,loadFailure,...scope].filter(Boolean).join(' ');
  $('#ue-source-note').innerHTML=esc(availability.label)+(reportNotes?' '+unitNote('Как загружены данные отчёта',reportNotes):'');
  for(const l of root.querySelectorAll('[data-store-platform]'))l.hidden=filters.platform!=='all'&&l.dataset.storePlatform!==filters.platform;
  const checks=[...root.querySelectorAll('[data-ue-store]')];$('#ue-all-stores').checked=filters.stores===null||checks.every(c=>c.checked);$('#ue-all-stores').indeterminate=checks.some(c=>c.checked)&&!checks.every(c=>c.checked);
  const active=document.activeElement,fa=['data-ue-group','data-ue-market','data-ue-detail','data-ue-sort','data-ue-unit','data-ue-chart-product','data-ue-column'].find(a=>active?.hasAttribute(a)),fv=fa?active.getAttribute(fa):null,fi=active?.closest('#ue-content')?active.id:null;
  const expandedTools=['ue-columns','ue-card-totals'].filter(id=>$('#'+id)?.open);
  const activeSummary=active?.matches('summary')&&expandedTools.includes(active.parentElement?.id)?active.parentElement.id:null;
  const total=summarizeAvailable(groups.flatMap(g=>g.rows),dataset.complete!==true),extras=['abc','xyz','margin',...saved.columns.filter(k=>k in columns&&!['abc','xyz','margin'].includes(k))];
  const profitNotes=[
   total.estimatedCost?'Для части продаж показана текущая себестоимость. Для расчёта прибыли нужна себестоимость на дату покупки.':'',
   total.missingTax?'Не задана налоговая ставка магазина. Прибыль после налогов не рассчитана. Настройте её в «Расходы и налоги».':'',
  ].filter(Boolean).join(' ');
  $('#ue-content').innerHTML=`<div class="ue-kpis">${[['Выручка',money(total.revenue)],['Выкуплено',total.bought===null?'—':num(total.bought)+' шт.'],['Расходы площадок и налоги',money(total.expenses)],['Прибыль',money(total.profit)],['Прибыль на единицу',money(total.unitProfit)]].map(([label,value],i)=>`<div${i===3?' class="ue-kpi-main"':''}><span class="metric-heading">${label}${i===3&&profitNotes?unitNote('Как рассчитана прибыль',profitNotes):''}</span><strong>${value}</strong></div>`).join('')}</div>${total.missingCost?`<p class="ue-warning ue-error">Маржа до налогов · <strong>${money(total.margin)}</strong>. Без учета себестоимости товаров. <a href="/products/minimum">Укажите себестоимость!</a></p>`:''}
  ${unassignedDetails(coverage)}
  <section class="ue-chart-card" data-task-block><div class="ue-section-head" data-task-heading><div><h2>Динамика ${chartProduct?'товара':'всех товаров'}</h2><p>${chartProduct?esc(groups.find(g=>g.id===chartProduct)?.name):'По выбранным магазинам и товарам'} · ${filters.from} — ${filters.to}</p></div></div><div class="ue-chart-tools"><label>Показатель<select id="ue-chart-metric">${[['revenue','Выручка, ₽'],['profit','Прибыль, ₽'],['margin','Маржа до налогов, ₽'],['orders','Заказы, шт.'],['bought','Выкупы, шт.'],['returns','Возвраты, шт.']].map(([id,n])=>option(id,n,metric)).join('')}</select></label>${chartProduct?'<button class="ue-btn" id="ue-chart-reset">Все товары</button>':''}</div><div id="ue-chart"></div><div id="ue-day" hidden></div></section>
  <section class="ue-table-card${compact?' ue-table-compact':''}"><div class="ue-section-head"><div><h2>Товары <span class="ue-count">${groups.length}</span></h2><p>${filters.byStore?'Итоги по каждому товару в конкретном магазине.':'Общий итог по товару. Раскройте товар, чтобы увидеть площадки и магазины.'}</p></div><div class="ue-actions"><button class="ue-btn" id="ue-match">Связи товаров</button><button class="ue-btn" id="ue-settings">Расходы и налоги</button><button class="ue-btn" id="ue-export">Скачать Excel</button></div></div><div class="ue-table-tools"><div class="ue-segment" role="group" aria-label="Единицы таблицы"><button data-ue-unit="total" aria-pressed="${!unit}">Всего</button><button data-ue-unit="unit" aria-pressed="${unit}">На единицу</button></div><label>Показать<select id="ue-condition">${[['all','Все товары'],['loss','Убыточные'],['missing','Без себестоимости']].map(([k,n])=>option(k,n,filters.condition)).join('')}</select></label>${compact?mobileSorting():''}<button class="ue-btn" id="ue-expand">${opened.size?'Свернуть товары':'Развернуть товары'}</button><details class="ue-column-picker" id="ue-columns"><summary>${compact?'Показатели':'Столбцы'}</summary><div>${Object.entries(columns).filter(([key])=>!['abc','xyz','margin'].includes(key)).map(([k,n])=>`<label class="ue-check"><input type="checkbox" data-ue-column="${k}"${extras.includes(k)?' checked':''}>${n}</label>`).join('')}</div></details></div><p class="ue-unit-note">${unit?'Денежные показатели — на одну выкупленную единицу. Количества — за период.':'Денежные показатели и количества — за выбранный период.'} Рентабельность — прибыль / выручка.</p><p class="ue-unit-note">${esc(ratingNotice)} <a href="/sales/abc-xyz?${esc(new URLSearchParams({to:filters.to, ...(selectedStores.length===1 ? {store:selectedStores[0].id} : {})}))}">${ratings?.from?'Как считаются группы':'ABC/XYZ-анализ'}</a></p>${productReport(total,extras)}</section><details class="ue-definitions"><summary>Как считаются показатели</summary><p>Расходы = комиссия + логистика + реклама + прочие удержания + налоги + дополнительные расходы. Прибыль = выручка − себестоимость выкупленных товаров − расходы. Возвраты в снимке уже учтены в выручке и выкупах. Расходы на возвраты входят в логистику.</p><p>Рентабельность = прибыль / выручка. Прибыль к себестоимости = прибыль / себестоимость. Проценты групп рассчитываются из сумм. Без выкупов показатели на единицу не рассчитываются.</p><p>Расходы на поставку уже включены в себестоимость и повторно не добавляются. Дополнительные расходы магазина за месяц распределяются по выручке полного месяца. Расходы без связи с товаром сверяются со сводкой по финансам.</p><p>Налог рассчитывается от выручки по указанной ставке магазина. Себестоимость берётся из истории на дату заказа. Для иной системы налогообложения нужен соответствующий источник данных.</p></details>`;
  for(const id of expandedTools){const entry=$('#'+id);if(entry)entry.open=true;}
  drawChart();
  const ft=fa?[...root.querySelectorAll('['+fa+']')].find(e=>e.getAttribute(fa)===fv)
   :activeSummary?$('#'+activeSummary+'>summary'):fi?$('#'+CSS.escape(fi)):null;
  ft?.focus({preventScroll:true});
 }
 function drawChart(){const rows=(chartProduct?groups.filter(g=>g.id===chartProduct):groups).flatMap(g=>g.rows),dates=dateRange(filters.from,filters.to);days=dates.map(date=>({date,total:summarizeAvailable(rows.filter(r=>r.date===date),dataset.complete!==true)}));const valid=days.map(d=>d.total[metric]).filter(v=>v!==null),low=Math.min(0,...valid),high=Math.max(1,...valid),span=high-low,W=Math.max(160,$('#ue-chart').clientWidth),H=155,L=66,R=12,T=14,B=32,step=(W-L-R)/dates.length,y=v=>T+(high-v)/span*(H-T-B);
  $('#ue-chart').innerHTML=`<div class="ue-plot"><svg class="ue-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc($('#ue-chart-metric').selectedOptions[0].text)} по дням"><title>Наведите на день или выберите его клавишей Tab, чтобы увидеть данные.</title>${[0,.5,1].map(f=>{const v=low+span*f;return `<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" stroke="#dfeae5"/><text x="${L-10}" y="${y(v)+4}" text-anchor="end">${valid.length?num(Math.abs(v)>=10000?v/1000:v,0):''}${Math.abs(v)>=10000?' тыс.':''}</text>`;}).join('')}${days.map((d,i)=>{const v=d.total[metric],x=L+i*step;return `<g data-ue-day="${i}" tabindex="0" role="button" aria-label="${d.date}: ${v===null?esc(statusText(unitRowStatus(d.total,{availability,unit}))):num(v)}"><rect class="ue-hit" x="${x}" y="0" width="${step}" height="${H}" fill="transparent"/>${v===null?`<text x="${x+step/2}" y="${y(0)-8}" text-anchor="middle">—</text>`:`<rect class="ue-bar${v<0?' ue-bar-negative':''}" x="${x+step*.22}" y="${Math.min(y(v),y(0))}" width="${step*.56}" height="${Math.max(1,Math.abs(y(v)-y(0)))}" rx="3"/>`}${i%Math.max(1,Math.ceil(dates.length/Math.max(1,Math.floor((W-L-R)/42))))===0?`<text x="${x+step/2}" y="${H-8}" text-anchor="middle">${d.date.slice(8)}.${d.date.slice(5,7)}</text>`:''}</g>`;}).join('')}</svg></div>`;$('.ue-chart').style.minWidth=W+'px';
 }
 function showDay(el){const day=days[Number(el.dataset.ueDay)];if(!day)return;const t=day.total;$('#ue-day').innerHTML=`<strong>${new Date(day.date+'T12:00:00Z').toLocaleDateString('ru-RU',{day:'numeric',month:'long'})}</strong><div>${[['Заказы',t.orders===null?'—':num(t.orders)+' шт.'],['Выкупы',t.bought===null?'—':num(t.bought)+' шт.'],['Возвраты',t.returns===null?'—':num(t.returns)+' шт.'],['Выручка',money(t.revenue)],['Расходы',money(t.expenses)],['Прибыль',money(t.profit)]].map(([n,v])=>`<span>${n}<b>${v}</b></span>`).join('')}</div>`;const state=unitRowStatus(t,{availability,unit});if(state.reason)$('#ue-day').insertAdjacentHTML('beforeend','<p>'+esc(state.reason)+'</p>');if(t.missingCost&&metric==='margin')$('#ue-day').insertAdjacentHTML('beforeend','<p class="ue-error">Без учета себестоимости товаров</p>');$('#ue-day').hidden=false;}
 function dialog(title,body){const d=$('#ue-dialog');d.innerHTML=`<div class="ue-dialog-head"><h2 id="ue-dialog-title">${title}</h2><button type="button" class="window-close" data-ue-close aria-label="Закрыть окно"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div>${body}<p id="ue-dialog-error" role="alert"></p>`;d.showModal();}
 function accrualMatch(key){
  for(const row of selectedCoverage()){
   const item=row.unmatchedArticles?.find(entry=>entry.key===key&&entry.possible);
   if(item)return {row,item,shop:selectedStores.find(store=>store.id===row.storeId)};
  }
  return null;
 }
 function accrualDialog(match){
  const {shop,item}=match;
  dialog('Связать начисления с карточкой',`<p>${esc(shopLabel(shop))}</p><dl>
   <dt>Артикул в финансовом отчёте</dt><dd>${esc(item.article)} · ${money(item.amount)} за выбранный период</dd>
   <dt>Карточка в каталоге</dt><dd>${esc(item.possible.name)} · ${esc(item.possible.sku)}</dd></dl>
   <p>Связь применяется только к этому магазину. После сохранения таблица и Excel пересчитаются за выбранные даты.</p>
   <button type="button" class="ue-primary" data-ue-confirm-accrual="${esc(item.key)}">Подтвердить связь</button>`);
 }
 async function saveAccrualLink(key,id,button){
  if(!editable()||button.disabled)return;
  const links={...saved.accrualLinks};
  if(id)links[key]=id;else delete links[key];
  const next={...saved,accrualLinks:links};
  button.disabled=true;
  try {
   await runtime.persistConfirmed('unit',next);
   saved=next;
   $('#ue-dialog').close();
   requestedUnit='';loadedUnit=null;
   refresh();
  }catch(error){
   $('#ue-dialog-error').textContent=error.message||'Не удалось сохранить связь.';
  }finally{button.disabled=false;}
 }
 function matchDialog(){const ls=dataset.listings.filter(l=>stores().some(s=>s.id===l.storeId)),opts=new Map();for(const l of ls)opts.set(groupKey(l,saved.links),l);
  const accrualLinks=Object.entries(saved.accrualLinks??{}).flatMap(([key,id])=>{
   let value;try{value=JSON.parse(key);}catch{return [];}
   if(!Array.isArray(value)||value.length!==3)return [];
   const [storeId,sku,externalId]=value,shop=stores().find(s=>s.id===storeId);
   if(!shop)return [];
   const card=ls.find(l=>l.storeId===storeId&&l.id===id);
   return [`<li>${esc(shopLabel(shop))} · ${esc(sku||externalId)} → ${esc(card?.sku??'Карточка недоступна')}
     ${editable()?'<button type="button" class="ue-btn" data-ue-remove-accrual="'+esc(key)+'">Снять связь начислений</button>':''}</li>`];
  });
  dialog('Связи товаров',`<p>Совпадающие артикулы объединяются автоматически. Можно связать разные артикулы или отделить ошибочное совпадение. Связь не меняет себестоимость предложений.</p><div class="ue-match-list">${ls.map(l=>`<div><strong>${esc(l.sku)}<small>${esc(shopLabel(stores().find(s=>s.id===l.storeId)))} · ${esc(l.name)}</small></strong><label>Общий товар<select data-ue-match="${esc(listingKey(l))}"${editable()?'':' disabled'}>${[...opts].map(([key,item])=>option(key,key.startsWith('sku:')?key.slice(4):item.sku+' · отдельный товар',groupKey(l,saved.links))).join('')}</select></label><button class="ue-btn" data-ue-detach="${esc(listingKey(l))}"${editable()?'':' disabled'}>Отделить</button><button class="ue-link" data-ue-auto="${esc(listingKey(l))}"${editable()?'':' disabled'}>По артикулу</button></div>`).join('')}</div>
   ${accrualLinks.length?'<h3>Подтверждённые связи начислений</h3><ul>'+accrualLinks.join('')+'</ul>':''}
   <p class="ue-note">Изменение связей доступно сотрудникам с правом изменять себестоимость. Сохраняется отдельно для этой компании.</p>`);
 }
 function settingsDialog(){dialog('Расходы и налоги',`<p>Дополнительные расходы за ${filters.from.slice(0,7)} распределяются по выручке полного месяца магазина. Расходы на поставку повторно не вводите.</p><form id="ue-settings-form" autocomplete="off"><div class="ue-settings-list">${stores().map(s=>`<div><strong>${PLATFORMS[s.platform]} · ${esc(s.name)}</strong><label>Налог от выручки, %<input type="number" min="0" max="100" step="0.01" data-ue-tax="${esc(s.id)}" value="${esc(saved.settings[s.id]?.taxRate??'')}" required${editable()?'':' disabled'}></label><label>Доп. расходы за месяц, ₽<input type="number" min="0" step="0.01" data-ue-extra="${esc(s.id)}" value="${esc(saved.settings[s.id]?.monthly?.[filters.from.slice(0,7)]??0)}" required${editable()?'':' disabled'}></label></div>`).join('')}</div><p class="ue-note">Укажите ставку налога от выручки для каждого магазина. Если ставка не задана, прибыль после налогов не рассчитывается.</p><button class="ue-primary" type="submit"${editable()?'':' disabled'}>Сохранить</button></form>`);}
 function listing(key){return dataset.listings.find(l=>listingKey(l)===key&&stores().some(s=>s.id===l.storeId));}
 listen(root,'click',e=>{const b=e.target.closest('button');if(!b)return;
  if(b.hasAttribute('data-ue-close')){$('#ue-dialog').close();return;}
  if(b.dataset.ueAccrual||b.dataset.ueConfirmAccrual){
   const match=accrualMatch(b.dataset.ueAccrual||b.dataset.ueConfirmAccrual);
   if(match&&editable()){
    if(b.dataset.ueAccrual)accrualDialog(match);
    else void saveAccrualLink(match.item.key,match.item.possible.id,b);
   }
   return;
  }
  if(b.dataset.ueRemoveAccrual){void saveAccrualLink(b.dataset.ueRemoveAccrual,null,b);return;}
  for(const [attr,set] of [['ueGroup',opened],['ueMarket',marketOpened],['ueDetail',details]])if(b.dataset[attr]){set.has(b.dataset[attr])?set.delete(b.dataset[attr]):set.add(b.dataset[attr]);refresh();return;}
  if(b.dataset.ueSort){ascending=sort===b.dataset.ueSort?!ascending:false;sort=b.dataset.ueSort;refresh();return;}
  if(b.id==='ue-mobile-sort-order'){ascending=!ascending;refresh();return;}
  if(b.dataset.ueView){filters.byStore=b.dataset.ueView==='stores';chartProduct=null;
   for(const button of root.querySelectorAll('[data-ue-view]'))button.setAttribute('aria-pressed',String((button.dataset.ueView==='stores')===filters.byStore));
   refresh();return;}
  if(b.dataset.ueUnit){unit=b.dataset.ueUnit==='unit';refresh();return;}
  if(b.dataset.ueBasis){filters.basis=b.dataset.ueBasis;refresh();return;}
  if(b.dataset.ueChartProduct){chartProduct=b.dataset.ueChartProduct;refresh();$('.ue-chart-card').scrollIntoView({block:'start',behavior:'instant'});return;}
  if(b.id==='ue-reset-filters'){Object.assign(filters,{platform:'all',stores:null,query:'',condition:'all'});shell();return;}
  if(b.id==='ue-chart-reset'){chartProduct=null;refresh();return;}
  if(b.id==='ue-expand'){if(opened.size){opened.clear();marketOpened.clear();details.clear();}else for(const g of groups){opened.add(g.id);for(const m of g.markets)marketOpened.add(JSON.stringify([g.id,m.platform]));}refresh();return;}
  if(b.id==='ue-match'){matchDialog();return;}if(b.id==='ue-settings'){settingsDialog();return;}
  if(b.dataset.ueDetach||b.dataset.ueAuto){if(!editable())return;const key=b.dataset.ueDetach||b.dataset.ueAuto,l=listing(key);if(!l)return;const old=saved.links;saved.links=b.dataset.ueDetach?detachMatch(old,l):{...old};if(b.dataset.ueAuto)delete saved.links[key];if(!persist()){saved.links=old;return;}$('#ue-dialog').close();refresh();matchDialog();return;}
  if(b.id==='ue-export'){
   const coverage=selectedCoverage();
   const orderBasis=filters.basis==='orders';
   const scope=[
    ['Юнит-экономика',currentCompany().name],
    ['Период',filters.from,filters.to,orderBasis?'По дате заказа':'По дате продажи',unit?'На единицу':'Всего'],
    ['Выбранные магазины',selectedStores.map(shopLabel).join(', ')],
    ['Охват',availability.label,availability.reason,dataset.source==='demo'?'Демонстрационные данные':'API'],
    ['Сложение сумм','Используйте итог одного листа. Остальные листы показывают детализацию той же суммы.'],
    ...coverage.length?[orderBasis
     ? ['Магазин','Последняя дата начислений','Операции без даты заказа','Выручка без даты заказа, ₽','Расходы без даты заказа, ₽']
     : ['Магазин','Дни с операциями','Полные дни по товарам','Расходы без связи с товаром, ₽']]:[],
    ...coverage.map(row=>{
     const shop=shopLabel(selectedStores.find(store=>store.id===row.storeId));
     return orderBasis ? [shop,row.accrualThrough,row.unlinkedOperations,row.unlinkedRevenue,row.unlinkedExpenses]
      : [shop,row.days,row.completeProductDays,row.knownExpenseDays?row.unassignedExpense:null];
    }),
   ];
   const sheets=unitWorkbookSheets(groups,{unit,availability,scope});
   const url=URL.createObjectURL(new Blob([xlsxWorkbook(sheets)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
   const file=document.createElement('a');
   file.href=url;file.download=`Юнит-экономика ${filters.from} ${filters.to}.xlsx`;file.click();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
   status('Файл Excel сформирован по выбранным магазинам и товарам.');
  }
 });
 listen(root,'change',e=>{const el=e.target;
  if(el.id==='ue-from'||el.id==='ue-to'){try{const from=$('#ue-from').value,to=$('#ue-to').value;dateRange(from,to);filters.from=from;filters.to=to;status('');refresh();}catch(error){status(error.message,true);}return;}
  if(el.id==='ue-platform'){filters.platform=el.value;refresh();return;}
  if(el.id==='ue-one-store'){
   filters.stores=el.value==='all'?null:[el.value];
   if(el.value!=='all'&&stores().find(store=>store.id===el.value)?.platform!==filters.platform){
    filters.platform='all';$('#ue-platform').value='all';
   }
   $('#ue-all-stores').checked=filters.stores===null;
   for(const check of root.querySelectorAll('[data-ue-store]'))check.checked=filters.stores===null||filters.stores.includes(check.dataset.ueStore);
   chartProduct=null;refresh();return;
  }
  if(el.dataset.ueStore||el.id==='ue-all-stores'){if(el.id==='ue-all-stores')for(const c of root.querySelectorAll('[data-ue-store]'))c.checked=el.checked;const checks=[...root.querySelectorAll('[data-ue-store]')];filters.stores=checks.every(c=>c.checked)?null:checks.filter(c=>c.checked).map(c=>c.dataset.ueStore);refresh();return;}
  if(el.id==='ue-loss'){filters.condition=el.checked?'loss':'all';refresh();return;}
  if(el.id==='ue-condition'){filters.condition=el.value;$('#ue-loss').checked=el.value==='loss';refresh();return;}
  if(el.id==='ue-mobile-sort'){sort=el.value;ascending=sort==='sku';refresh();return;}
  if(el.id==='ue-chart-metric'){metric=el.value;drawChart();$('#ue-day').hidden=true;return;}
  if(el.dataset.ueColumn){const old=saved.columns;saved.columns=[...root.querySelectorAll('[data-ue-column]:checked')].map(c=>c.dataset.ueColumn);if(!persist())saved.columns=old;refresh();return;}
  if(el.dataset.ueMatch){if(!editable())return;const l=listing(el.dataset.ueMatch);if(!l)return;const old=saved.links;saved.links=setMatch(old,l,el.value);if(!persist())saved.links=old;refresh();}
 });
 listen(root,'input',e=>{if(e.target.id==='ue-search'){filters.query=e.target.value;refresh();}});
 listen(root,'submit',e=>{if(e.target.id!=='ue-settings-form')return;e.preventDefault();if(!editable())return;const old=saved.settings,next=JSON.parse(JSON.stringify(old));for(const s of stores()){const rate=Number(root.querySelector(`[data-ue-tax="${CSS.escape(s.id)}"]`).value),extra=Number(root.querySelector(`[data-ue-extra="${CSS.escape(s.id)}"]`).value);if(!Number.isFinite(rate)||rate<0||rate>100||!Number.isFinite(extra)||extra<0){$('#ue-dialog-error').textContent='Проверьте ставку и сумму расходов.';return;}next[s.id]={...next[s.id],taxRate:rate,monthly:{...next[s.id]?.monthly,[filters.from.slice(0,7)]:extra}};}saved.settings=next;if(!persist()){saved.settings=old;return;}$('#ue-dialog').close();status('Расходы и ставки сохранены для магазинов этой компании.');refresh();});
 for(const event of ['pointerover','focusin'])listen(root,event,e=>{const el=e.target.closest('[data-ue-day]');if(el)showDay(el);});
 for(const event of ['pointerout','focusout'])listen(root,event,e=>{if(e.target.closest('[data-ue-day]')&&!e.relatedTarget?.closest?.('[data-ue-day]'))$('#ue-day').hidden=true;});
 listen(root,'keydown',e=>{if(e.key==='Escape'&&$('#ue-day'))$('#ue-day').hidden=true;});
 root.unitContext=()=>({section:'Юнит-экономика',demo:dataset?.source==='demo',stores:stores().filter(s=>(filters.stores===null||filters.stores.includes(s.id))&&(filters.platform==='all'||s.platform===filters.platform)).map(s=>s.name).join(', '),period:filters.from+' — '+filters.to,reference:{kind:'unit',filters:{...filters},product:chartProduct},data:{companyId:currentCompany()?.id,filters:{...filters},source:dataset?.source,products:groups.filter(g=>!chartProduct||g.id===chartProduct).map(g=>({sku:g.sku,name:g.name,total:g.total,markets:g.markets.map(m=>({platform:m.platform,total:m.total,stores:m.stores.map(s=>({id:s.store.id,name:s.store.name,total:s.total}))}))}))}});
 listen(document,'unit-source-open',e=>{if(!permitted('unit')||!hasFinance())return;const ref=e.detail;if(ref?.filters){Object.assign(filters,ref.filters);filters.stores=Array.isArray(filters.stores)?filters.stores.filter(id=>stores().some(s=>s.id===id)):null;}chartProduct=ref?.product||null;shell();});
 listen(document,'visibilitychange',retryUnit);listen(window,'online',retryUnit);
 listen(document,'unit-data-updated',e=>{if(e.detail.companyId===currentCompany()?.id)shell();});
 listen(window,'hashchange',()=>{if(location.hash==='#unit')shell();});
 let observedWidth=0;
 const resize=new ResizeObserver(entries=>{
  const width=entries[0].contentRect.width;
  if(width<=0||Math.abs(width-observedWidth)<=1)return;
  observedWidth=width;
  const nextCompact=width<compactWidth;
  if(nextCompact!==compact){compact=nextCompact;if($('#ue-content'))refresh();}
  else if(!root.hidden&&$('#ue-chart'))drawChart();
 });
 resize.observe(root);shell();
 return ()=>{abort.abort();unitRequest?.abort();ratingRequest?.abort();clearTimeout(unitTimer);clearTimeout(ratingTimer);resize.disconnect();root.replaceChildren();};
}
