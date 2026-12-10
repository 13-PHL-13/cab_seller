// Approved prototype UI, with server persistence and scoped lifecycle.
import {COST_KEY,COMPONENTS,AVITO_COMPONENTS,SCENARIOS,round,number,effectiveCost,mergeCosts,calculateAllocatedBatch,scenario,validApproval,demoCostState,loadCostState} from './costs-model.js';
import {readTabularFile} from './costs-file.js';
import {MANUAL_HEADERS,validateManualImport,priceCosts} from './costs-manual.js';
import {costProducts,costTemplateRows,findCostProduct,validateCatalogCostImport} from './costs-catalog.js';
import {costDiagram,costDatalist,directCostForm,downloadCostTemplate,missingCostProducts,minimumPriceDates,minimumPriceMonth} from './costs-controls.js';
import {createSupportOperation} from '../lib/support-engagement';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=n=>Number(n).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})+' ₽';
const names={all:'Все площадки — общая себестоимость',wb:'ВБ',ozon:'Ozon'};
const options=(value,includeAll=true)=>Object.entries(names).filter(([key])=>includeAll||['wb','ozon'].includes(key)).map(([key,label])=>`<option value="${key}"${value===key?' selected':''}>${label}</option>`).join('');
export function initCosts(root,runtime){
 const {scopedKey,readScoped,currentCompany,permitted,permission,hasFinance}=runtime;
 const abort=new AbortController();
 const listen=(target,name,fn,options)=>target.addEventListener(name,fn,{...(typeof options==='boolean'?{capture:options}:options),signal:abort.signal});
 const storageKey=scopedKey(COST_KEY);let state;
 try{state=loadCostState(readScoped(COST_KEY));}catch{state=demoCostState();}
 if(!readScoped(COST_KEY)&&currentCompany()?.id!=='demo-main'){state.rows=[];for(const pool of Object.values(state.costPools))pool.total=0;}
 let tab='minimum',scope='all',minimumMarket='wb',minimumQuery='',draft=null,draftScope='all',notice='',addCount='1',manualDraft=null,minimumRecords=[],marketRecords={},marketQueries={},openMarkets=new Set(['wb']);
 let draftSource = null;
 let concurrentlyChanged = new Set();
 const beginImport = createSupportOperation('cost-import');
 const catalog=()=>costProducts(runtime.costCatalog(),scope);
 let saving=false, uploadSequence=0;
 const $=s=>root.querySelector(s),columns=()=>[...(scope==='avito'?AVITO_COMPONENTS:COMPONENTS),...state.customColumns];
 function inform(text,error=false){const status=$('#cost-status');status.textContent=text;status.classList.toggle('is-error',error);}
 function save(){try{runtime.persist('costs',state);return true;}catch{inform('Не удалось сохранить расчёт на сервере. Сохраните введённые значения и повторите.',true);return false;}}
 async function saveChanges(change, message, afterSave, onFailure) {
  if(saving)return;
  const original=structuredClone(state);
  change();
  saving=true;
  inform('Сохраняем изменения…');
  try {
   await runtime.persistConfirmed('costs',state);
   if(!abort.signal.aborted){afterSave?.();inform(message);$('#cost-status').scrollIntoView({block:'nearest'});}
  } catch(error) {
   state=original;
   if(!abort.signal.aborted){
    const explained = await onFailure?.(error);
    if (!explained) { renderContent(); inform(error.message,true); }
   }
  } finally {saving=false;}
 }
 function shell(){root.innerHTML=`<header class="cost-page-head"><div><h1>Себестоимость и минимальные цены</h1><p>От затрат на товар — к цене с нужной прибылью</p></div><span class="cost-local-badge">Расчёты компании</span></header><nav class="cost-tabs" aria-label="Разделы себестоимости">${[['minimum','Минимальные цены'],['upload','Загрузить себестоимость товаров'],['manual','Рассчитать себестоимость вручную']].map(([id,label])=>`<button type="button" data-cost-tab="${id}" aria-current="${tab===id?'page':'false'}">${label}</button>`).join('')}</nav><p class="cost-demo-note">Себестоимость и выбранные цены сохраняются на сервере компании. Период выплат и выручки можно выбрать в минимальных ценах. Выбор цены не отправляет её на маркетплейс.</p><p id="cost-status" class="cost-status" role="status" aria-live="polite">${esc(notice)}</p><div id="cost-content"></div><dialog id="cost-column-dialog" class="cost-column-dialog" aria-labelledby="cost-column-title"><form id="cost-column-form" autocomplete="off"><div class="window-title"><h2 id="cost-column-title">Добавить расход</h2><button type="button" class="window-close" data-cost-column-close aria-label="Закрыть окно"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div><p>Столбец появится в таблице, а общая сумма и способ распределения — над ней.</p><label>Название столбца<input name="columnName" id="cost-column-name" required maxlength="60" autocomplete="off" placeholder="Например, Упаковка"></label><p id="cost-column-error" class="cost-status is-error" role="alert"></p><div class="cost-actions"><button type="button" class="cost-secondary" id="cost-column-cancel">Отменить</button><button type="submit" class="cost-primary">Добавить столбец</button></div></form></dialog>
  <dialog class="cost-dialog cost-month-dialog" id="cost-month-dialog" aria-labelledby="cost-month-title">
   <div class="cost-month-heading">
    <h2 id="cost-month-title">Выберите месяц</h2>
    <button type="button" id="cost-month-close" class="window-close" aria-label="Закрыть выбор месяца">×</button>
   </div>
   <p>Доступны завершённые месяцы.</p>
   <div class="cost-month-year">
    <button type="button" class="cost-secondary" id="cost-month-previous" data-price-month-year="-1" aria-label="Предыдущий год">‹</button>
    <strong id="cost-month-year" aria-live="polite"></strong>
    <button type="button" class="cost-secondary" id="cost-month-next" data-price-month-year="1" aria-label="Следующий год">›</button>
   </div>
   <div class="cost-month-choices" id="cost-month-choices" role="group" aria-label="Месяцы"></div>
  </dialog>`;renderContent();}
 function renderContent(){for(const b of root.querySelectorAll('[data-cost-tab]'))b.setAttribute('aria-current',b.dataset.costTab===tab?'page':'false');if(tab==='upload')uploadView();else if(tab==='manual')manualView();else minimumView();}
 function scopeControl(id='cost-scope'){return `<label>Куда сохранить себестоимость<select id="${id}">${options(scope)}</select></label><p class="cost-hint">Общая применяется ко всем площадкам. Отдельная себестоимость площадки имеет приоритет; общая загрузка её не перезаписывает.</p>`;}
 const tableSorts = new Map();
 const textOrder = new Intl.Collator('ru', { numeric:true, sensitivity:'base' });
 function sortedRows(table, rows, value) {
  const sort = tableSorts.get(table);
  if (!sort) return rows;
  return [...rows].sort((left,right) => {
   const a = value(left,sort.key), b = value(right,sort.key);
   if (a == null || a === '') return b == null || b === '' ? 0 : 1;
   if (b == null || b === '') return -1;
   const order = typeof a === 'number' && typeof b === 'number' ? a-b : textOrder.compare(String(a),String(b));
   return sort.ascending ? order : -order;
  });
 }
 function sortHeader(table,key,title,{ numeric=false, extra='', className='', rowspan=1 }={}) {
  const sort = tableSorts.get(table);
  const active = sort?.key === key;
  const direction = active ? sort.ascending ? 'ascending' : 'descending' : '';
  return '<th scope="col" class="'+esc(className)+'" rowspan="'+rowspan+'"'+(active?' aria-sort="'+direction+'"':'')+'>'+
   '<button type="button" class="cost-sort-heading" data-sort-table="'+esc(table)+'" data-sort-key="'+esc(key)+'" data-sort-numeric="'+numeric+'">'+
   esc(title)+' <span aria-hidden="true">'+(active ? sort.ascending?'↑':'↓':'↕')+'</span></button>'+extra+'</th>';
 }
 function uploadView(){
  const records=state.records.filter(r=>r.scope===scope);
  $('#cost-content').innerHTML=`<section class="cost-panel" data-task-block data-cost-context><div class="cost-section-title" data-task-heading><div><h2>Загрузить себестоимость</h2><p>Скачайте таблицу своих товаров и заполните себестоимость за единицу в рублях.</p></div><button type="button" class="cost-secondary" id="cost-download-template">Скачать шаблон XLSX</button></div>${costDiagram("upload",esc)}<div class="cost-upload-settings">${scopeControl()}</div><label class="cost-file-zone" data-cost-drop="upload"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/></svg><strong>Перетащите файл сюда или выберите его</strong><span>XLSX или CSV · до 5 МБ</span><input id="cost-file" type="file" accept=".xlsx,.csv"></label><div id="cost-import-preview"></div></section>${directCostForm(catalog(),esc,money,state.records,scope)}${costDatalist(catalog(),esc)}<section class="cost-panel" data-task-block data-cost-context><div class="cost-section-title" data-task-heading><div><h2>Сохранённая себестоимость <span class="cost-count">${records.length}</span></h2><p>${esc(names[scope])}</p></div><button type="button" class="cost-secondary" data-cost-tab="manual">Рассчитать вручную</button></div>${records.length?`<div class="cost-table-wrap"><table class="cost-table"><thead><tr>${sortHeader('records','sku','Артикул продавца')}${sortHeader('records','cost','Себестоимость / шт.',{numeric:true})}${sortHeader('records','source','Источник')}${sortHeader('records','at','Обновлено')}</tr></thead><tbody>${sortedRows('records',records,(row,key)=>row[key]).slice(0,300).map(r=>`<tr><th>${esc(r.sku)}</th><td>${money(r.cost)}</td><td>${esc(r.source)}</td><td>${esc(new Date(r.at).toLocaleString('ru-RU'))}</td></tr>`).join('')}</tbody></table></div>${records.length>300?'<p class="cost-hint">Показаны первые 300 записей; все загруженные данные сохранены.</p>':''}`:'<p class="cost-empty">Здесь появятся загруженные или рассчитанные вами значения.</p>'}</section>`;
  if(draft)importPreview();
 }
 function importPreview(){
  const d=draft;
  const recordBySku=new Map(state.records.filter(item=>item.scope===draftScope).map(item=>[item.sku,item.cost]));
  const rows=d.items.map(item=>({...item,before:recordBySku.get(item.sku)}));
  const changed=rows.filter(item=>item.before!==undefined&&item.before!==item.cost).length;
  const added=rows.filter(item=>item.before===undefined).length;
  const future=d.items.filter(item=>item.future);
  const editableRows=[...d.errors,...future.map(item=>({...item,error:"Артикул пока отсутствует в каталоге"}))];
  const errors=editableRows.length && draftSource ? `<details class="section-data-action" open><summary>Исправить проблемные строки</summary>
   <form id="cost-fix-import">${editableRows.slice(0,30).map(item => `<fieldset class="section-data-action">
    <legend>Строка ${item.row} · ${esc(item.error)}</legend>
    <div class="form-grid">${draftSource[0].map((header, column) => header ? `<label>${esc(header)}
      <input name="${item.row}-${column}" value="${esc(draftSource[item.row - 1]?.[column] ?? '')}"></label>` : '').join('')}</div>
   </fieldset>`).join('')}
    <div class="cost-actions"><button type="submit" class="cost-secondary">Проверить исправления</button>
      ${d.errors.length?'<button type="button" class="cost-secondary" id="cost-download-errors">Скачать список ошибок</button>':''}</div>
   </form></details>` : '';
  const table=sortedRows('upload',rows,(row,key)=>row[key]).slice(0,50).map(row=>`<tr><th>${esc(row.sku)}</th><td>${row.before===undefined?'—':money(row.before)}</td><td>${money(row.cost)}</td><td>${concurrentlyChanged.has(row.sku)?'Значение изменили в другом окне':row.future?'Артикул пока отсутствует в каталоге':row.before===undefined?'Новая запись':row.before===row.cost?'Без изменения':'Обновление'}</td></tr>`).join('');
  $('#cost-import-preview').innerHTML=`<div class="cost-import-summary"><strong>Проверка файла · ${d.items.length-future.length} совпало с каталогом · ${future.length} ещё нет в каталоге · ${d.errors.length} ошибок</strong><span>Сохранение для «${esc(names[draftScope])}»</span><p>Новых значений ${added} · перезапишется ${changed}</p></div>${errors}<div class="cost-table-wrap"><table class="cost-table"><thead><tr>${sortHeader('upload','sku','Артикул продавца')}${sortHeader('upload','before','Было, ₽',{numeric:true})}${sortHeader('upload','cost','Станет, ₽',{numeric:true})}<th>Результат</th></tr></thead><tbody>${table}</tbody></table></div>${d.items.length>50?'<p class="cost-hint">Первые 50 строк предпросмотра. Сохранятся все проверенные строки.</p>':''}
   ${future.length?`<label class="form-field"><span><input id="cost-confirm-future" type="checkbox"> Сохранить себестоимость для ${future.length} будущих товаров по указанным артикулам</span></label>`:''}
   <div class="cost-actions"><button type="button" class="cost-primary" id="cost-apply-import"${d.errors.length||!d.items.length||future.length?' disabled':''}>Сохранить себестоимость (${d.items.length})</button><button type="button" class="cost-secondary" id="cost-cancel-import">Отменить</button></div>`;
 }
 function poolRows(cols){return cols.filter(c=>c.id!=='purchase').map(c=>{
  const pool=state.costPools[c.id]||{total:0,mode:'quantity'};
  return `<div class="cost-pool-row"><strong>${esc(c.label)}</strong><label>Общая стоимость, ₽<input type="number" min="0" step="0.01" value="${esc(Number(pool.total)===0?'':pool.total)}" placeholder="0" data-pool-total="${esc(c.id)}" aria-label="${esc(c.label)} — общая стоимость"></label><label>Распределить<select data-pool-mode="${esc(c.id)}" aria-label="${esc(c.label)} — способ распределения"><option value="quantity"${pool.mode==='quantity'?' selected':''}>По количеству</option><option value="value"${pool.mode==='value'?' selected':''}>По стоимости товара</option></select></label></div>`;
 }).join('');}
 function manualView(){
 const cols=columns(), expenses=cols.filter(c=>c.id!=='purchase');
 let calculated = new Map();
 if(tableSorts.has('manual')){
  try{calculated=new Map(calculateAllocatedBatch(state.rows,cols,state.costPools).map(row=>[row.id,row]));}catch{ /* Unfilled rows stay at the end. */ }
 }
 const rows=sortedRows('manual',state.rows,(row,key)=>{
  if(key==='sku')return row.sku;
  if(key==='purchase'||key==='qty'){
   const raw=key==='purchase'?row.values.purchase:row.qty;
   return raw==null||raw===''?null:number(raw);
  }
  const total=calculated.get(row.id);
  return key.startsWith('cost:')?total?.unitShares[key.slice(5)]:total?.[key];
 });
 $('#cost-content').innerHTML=`<section class="cost-panel" data-task-block data-cost-context><div class="cost-section-title" data-task-heading><div><h2>Рассчитать себестоимость вручную</h2><p>Заполните артикул поставщика, стоимость за единицу и закупленное количество. Количество используется для распределения общих расходов на поставку.</p></div></div>${costDiagram("manual",esc)}<div class="cost-manual-scope">${scopeControl()}</div>${costDatalist(catalog(),esc)}${state.needsAllocationReview?'<p class="cost-migration-note">Старый черновик переведён в общие расходы. Проверьте суммы и способы распределения перед сохранением. Сохранённая себестоимость товаров не изменена.</p>':''}<section class="cost-pools" aria-label="Распределение общих расходов"><div class="cost-pools-head"><h3>Общие расходы на поставку</h3><p>По стоимости товара — пропорционально закупочной стоимости × количеству. По количеству — одинаковая доля на каждую единицу.</p></div>${poolRows(cols)}<div class="cost-actions"><button type="button" class="cost-secondary" id="cost-save-pools">Сохранить общие расходы</button></div></section><div class="cost-table-wrap"><table class="cost-table cost-manual-table"><thead><tr>${sortHeader('manual','sku','Артикул поставщика',{rowspan:2,extra:'<span class="cost-required-mark">*</span>'})}${sortHeader('manual','purchase','Стоимость за единицу, ₽',{rowspan:2,numeric:true,extra:'<span class="cost-required-mark">*</span>'})}${sortHeader('manual','qty','Закупленное количество, шт.',{rowspan:2,numeric:true,extra:'<span class="cost-required-mark">*</span><small>Для распределения общих расходов на поставку</small>'})}<th colspan="${expenses.length}" scope="colgroup" class="cost-expense-group">Общие расходы на поставку</th>${sortHeader('manual','unitCost','Себестоимость, ₽ / шт.',{rowspan:2,numeric:true})}${sortHeader('manual','batchCost','Затраты по строке, ₽',{rowspan:2,numeric:true})}<th rowspan="2"><span class="cost-sr">Удалить строку</span></th></tr><tr>${expenses.map(c=>sortHeader('manual','cost:'+c.id,c.label+', ₽ / шт.',{numeric:true})).join('')}</tr></thead><tbody>${rows.map(row=>`<tr data-cost-row="${esc(row.id)}"><td><input aria-label="Артикул поставщика" list="cost-catalog-options" required data-row-field="sku" value="${esc(row.sku)}" maxlength="160"></td><td><input aria-label="Стоимость за единицу" required type="number" min="0" step="0.01" data-component="purchase" value="${esc(row.values.purchase??'')}"></td><td><input aria-label="Закупленное количество" required type="number" min="1" step="1" data-row-field="qty" value="${esc(row.qty)}"></td>${expenses.map(c=>`<td data-allocation="${esc(c.id)}">—</td>`).join('')}<td class="cost-result" data-result="unitCost">—</td><td data-result="batchCost">—</td><td><button type="button" class="cost-delete" data-remove-cost-row="${esc(row.id)}" aria-label="Удалить строку ${esc(row.sku)}">×</button></td></tr>`).join('')}</tbody></table></div><div class="cost-row-tools"><div class="cost-add-rows"><label>Добавить строк<select id="cost-row-count">${[1,5,10,20].map(n=>`<option value="${n}"${String(n)===addCount?' selected':''}>${n}</option>`).join('')}</select></label><button type="button" class="cost-secondary" id="cost-add-row">Добавить строки</button><button type="button" class="cost-secondary" id="cost-download-manual-template">Скачать шаблон</button></div><button type="button" class="cost-secondary" id="cost-add-column">Добавить столбец</button></div><label class="cost-file-zone" data-cost-drop="manual"><strong>Перетащите таблицу закупки или выберите файл</strong><span>XLSX или CSV · до 5 МБ</span><input id="cost-manual-file" type="file" accept=".xlsx,.csv" aria-label="Загрузить товары из Excel"></label><div id="cost-manual-import-preview"></div><div class="cost-manual-total" id="cost-batch-total"></div><aside class="cost-save-summary" id="cost-save-summary"></aside><p class="cost-hint">В столбцах расходов показаны распределённые затраты на единицу. Пустые добавленные строки не участвуют в расчёте. Себестоимость за единицу складывается из показанных сумм. Итог партии рассчитывается по фактическим расходам.</p><button type="button" class="cost-primary" id="cost-save-manual">Сохранить себестоимость →</button></section>`;recalculate();if(manualDraft)manualImportPreview();}
 function recalculate(){try{
  const result=calculateAllocatedBatch(state.rows,columns(),state.costPools),byId=new Map(result.map(r=>[r.id,r]));
  for(const tr of root.querySelectorAll('[data-cost-row]')){const r=byId.get(tr.dataset.costRow);for(const cell of tr.querySelectorAll('[data-result]'))cell.textContent=r?money(r[cell.dataset.result]):'—';for(const cell of tr.querySelectorAll('[data-allocation]'))cell.textContent=r?money(r.unitShares[cell.dataset.allocation]):'—';}
  $('#cost-batch-total').textContent=`Товаров: ${result.reduce((n,r)=>n+r.qty,0)} шт. · Общие расходы распределены: ${money(result.reduce((n,r)=>n+r.expenses,0))} · Затраты партии: ${money(result.reduce((n,r)=>n+r.batchCost,0))}`;$('#cost-save-manual').disabled=!result.length;$('#cost-save-summary').innerHTML=saveSummary(result);return result;
 }catch(error){for(const e of root.querySelectorAll('[data-result],[data-allocation]'))e.textContent='—';$('#cost-batch-total').textContent=error.message;$('#cost-save-manual').disabled=true;$('#cost-save-summary').innerHTML='<p>Исправьте данные, чтобы увидеть итог по площадкам.</p>';return null;}}
 function manualImportPreview(){const d=manualDraft;$('#cost-manual-import-preview').innerHTML=`<div class="cost-import-summary"><strong>Проверка файла: ${d.items.length} товаров · ошибок ${d.errors.length}</strong><p>Применение заменит строки ручной таблицы. Общие суммы расходов и способы распределения сохранятся.</p></div>${d.errors.length?'<ul class="cost-errors">'+d.errors.slice(0,30).map(e=>'<li>Строка '+e.row+': '+esc(e.error)+'</li>').join('')+'</ul>':''}<div class="cost-table-wrap"><table class="cost-table"><thead><tr>${sortHeader('manual-upload','sku','Артикул поставщика')}${sortHeader('manual-upload','purchase','Стоимость за единицу',{numeric:true})}${sortHeader('manual-upload','qty','Закупленное количество',{numeric:true})}</tr></thead><tbody>${sortedRows('manual-upload',d.items,(row,key)=>key==='purchase'?row.values.purchase:row[key]).slice(0,50).map(r=>'<tr><th>'+esc(r.sku)+'</th><td>'+money(r.values.purchase)+'</td><td>'+r.qty+'</td></tr>').join('')}</tbody></table></div><div class="cost-actions"><button type="button" class="cost-primary" id="cost-apply-manual-import"${d.errors.length?' disabled':''}>Перенести в таблицу расчёта (${d.items.length})</button><button type="button" class="cost-secondary" id="cost-cancel-manual-import">Отменить</button></div>`;}
 const marketStores=market=>runtime.sessionStores().filter(store=>store.platform===market||(market==='wb'&&store.platform==='wildberries'));
 const selectedStore=new URLSearchParams(location.search).get('store') ?? localStorage.getItem('navigator-active-store-id');
 const priceStores=Object.fromEntries(['wb','ozon'].map(market=>[market,marketStores(market).some(store=>String(store.id)===selectedStore)?selectedStore:'']));
 const pricePeriods=new Map(),priceDrafts=new Map();
 const periodKey=market=>market+':'+priceStores[market];
 const getPreviousDashboardFinance=market=>runtime.getPreviousDashboardFinance(market,priceStores[market]||undefined);
 function marketSkus(market){
  const records=marketRecords[market]||[];
  const storeSkus=priceStores[market]&&runtime.minimumPriceSkus?.(priceStores[market]);
  return [...new Set(records.map(r=>r.sku))].filter(sku=>(!storeSkus||storeSkus.has(sku))&&effectiveCost(records,sku,market)&&sku.toLowerCase().includes((marketQueries[market]||'').toLowerCase()));
 }
 function priceWindows(){
  const today=Date.now()+3*3600000,point=new Date(today),year=point.getUTCFullYear(),month=point.getUTCMonth();
  const days=(length)=>({from:new Date(Date.UTC(year,month,point.getUTCDate()-length)).toISOString().slice(0,10),
   to:new Date(Date.UTC(year,month,point.getUTCDate()-1)).toISOString().slice(0,10)});
  const calendar=(edge,length)=>({from:new Date(Date.UTC(year,edge-length,1)).toISOString().slice(0,10),
   to:new Date(Date.UTC(year,edge,0)).toISOString().slice(0,10)});
  const result=[7,14,30].map(length=>({key:String(length),label:length+' завершённых дней',...days(length)}));
  for(let offset=0;offset<12;offset++){
   const dates=calendar(month-offset,1);
   result.push({key:'month-'+dates.from,label:new Date(dates.from+'T12:00:00Z').toLocaleDateString('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'}),...dates});
  }
  for(let offset=0;offset<4;offset++){
   const dates=calendar(month-month%3-offset*3,3),start=new Date(dates.from+'T12:00:00Z');
   result.push({key:'quarter-'+dates.from,label:(Math.floor(start.getUTCMonth()/3)+1)+' квартал '+start.getUTCFullYear(),...dates});
  }
  return result;
 }
 function pricePeriodControls(market){
  const windows=priceWindows(),shops=marketStores(market),key=periodKey(market);
  const values=priceDrafts.get(key)??pricePeriods.get(key)??{...windows[2],preset:'30'};
  if(values.preset.startsWith('month-')&&!windows.some(window=>window.key===values.preset)){
   windows.push({key:values.preset,label:monthLabel(values.from)});
  }
  const storeControl=shops.length>1?'<label>Магазин<select data-price-store="'+market+'"><option value="">Все магазины '+esc(names[market])+'</option>'+
   shops.map(shop=>'<option value="'+esc(shop.id)+'"'+(priceStores[market]===String(shop.id)?' selected':'')+'>'+esc(shop.name)+'</option>').join('')+'</select></label>':'';
  return '<form data-price-period="'+market+'" class="cost-entry-form">'+storeControl+'<label>Период для расчёта<select name="preset">'+
   '<option value="">Свой период</option>'+windows.map(item=>'<option value="'+esc(item.key)+'"'+(item.key===values.preset?' selected':'')+'>'+esc(item.label)+'</option>').join('')+'</select></label>'+
   '<button type="button" class="cost-secondary cost-month-open" data-open-price-month="'+market+'">Выбрать месяц</button>'+
   '<label>Начало<input name="from" type="date" required value="'+esc(values.from)+'"></label>'+
   '<label>Конец<input name="to" type="date" required value="'+esc(values.to)+'"></label>'+
   '<button type="submit" class="cost-secondary">Показать расчёт за период</button></form>'+
   (pricePeriods.has(key) && (values.from!==windows[2].from || values.to!==windows[2].to)
    ? '<p class="cost-hint">Для текущих цен рекомендуем последние 30 завершённых дней. Выбранный период подходит для расчёта по условиям того времени.</p>':'');
 }
 async function submitPricePeriod(form){
  const market=form.dataset.pricePeriod;
  const fields=new FormData(form);
  const from=fields.get('from'),to=fields.get('to');
  if(!from||!to||from>to||to>priceWindows()[2].to||Date.parse(to)-Date.parse(from)>=93*86400000){
   inform('Выберите до 93 завершённых дней включительно.',true);return;
  }
  const chosen=fields.get('preset');
  const month=chosen==='month-'+from && minimumPriceMonth(Number(from.slice(0,4)),Number(from.slice(5,7))-1);
  const preset=month && month.from===from && month.to===to ? chosen
   : priceWindows().find(item=>item.key===chosen&&item.from===from&&item.to===to)?.key??'';
  const period={from,to,preset};
  pricePeriods.set(periodKey(market),period);
  priceDrafts.delete(periodKey(market));
  inform('Загружаем финансовые данные за выбранный период…');
  await runtime.loadFinance({from,to},{market,storeId:priceStores[market]||undefined});
 }
 const monthNames=new Intl.DateTimeFormat('ru-RU',{month:'long',timeZone:'UTC'});
 const monthLabel=from=>new Date(from+'T12:00:00Z').toLocaleDateString('ru-RU',{month:'long',year:'numeric',timeZone:'UTC'});
 let monthMarket, monthYear;
 function renderMonthPicker(){
  const form=root.querySelector('[data-price-period="'+monthMarket+'"]');
  const previous=$('#cost-month-previous'),next=$('#cost-month-next');
  const latest=priceWindows()[2].to, currentYear=Number(latest.slice(0,4));
  $('#cost-month-year').textContent=monthYear;
  previous.disabled=monthYear<=1000;
  next.disabled=monthYear>=currentYear;
  $('#cost-month-choices').innerHTML=Array.from({length:12},(_,month)=>{
   const {from,to}=minimumPriceMonth(monthYear,month);
   const selected=form?.elements.from.value===from&&form?.elements.to.value===to;
   return `<button type="button" class="cost-secondary" data-price-month-choice="${month}"
    aria-pressed="${selected}"${to>latest?' disabled':''}>${monthNames.format(new Date(from+'T12:00:00Z'))}</button>`;
  }).join('');
 }
 function savePriceDraft(form){
  const fields=new FormData(form);
  priceDrafts.set(periodKey(form.dataset.pricePeriod),{from:fields.get('from'),to:fields.get('to'),preset:fields.get('preset')});
 }
 const observedAmount=value=>value==null||value===''?NaN:number(value);
 const projectedPrice=(cost,markup,finance)=>scenario(cost,markup,observedAmount(finance.payouts),observedAmount(finance.revenue),finance.projection);
 function minimumEvidence(market, finance, cost){
  const payouts=observedAmount(finance.payouts),revenue=observedAmount(finance.revenue);
  const valid=projectedPrice(1,0,finance);
  const shops=runtime.sessionStores().filter(shop=>(shop.platform===(market==='wb'?'wildberries':'ozon')||shop.platform===market)
   &&(!finance.storeId||String(shop.id)===finance.storeId));
  const scope=shops.length?shops.map(shop=>shop.name).join(', '):names[market];
  const reason=cost===null?'Укажите себестоимость товара.':valid
   ? finance.projection ? 'Прогноз: после комиссии остаётся '+(valid.ratio*100).toLocaleString('ru-RU',{maximumFractionDigits:2})+
     '% новой цены, затем вычитаются прочие расходы '+money(finance.projection.expensesPerUnit)+' на единицу.'
     : 'К перечислению '+(valid.ratio*100).toLocaleString('ru-RU',{maximumFractionDigits:2})+'% от выручки.'
   : Number.isFinite(payouts)&&payouts<=0?'Для прогноза пока не хватает подтверждённых удержаний и количества реализованных единиц.'
    : finance.pending || !finance.from?'Ожидаем выручку и выплаты.':finance.message||'Нет подтверждённой выручки и выплат.';
  const coverage=finance.coveredStoreDays>0&&finance.coveredStoreDays<finance.totalStoreDays
   ? ' · Подтверждено по магазинам и дням: '+finance.coveredStoreDays+' из '+finance.totalStoreDays:'';
  return {valid,reason,detail:scope+' · '+finance.periodLabel+' · Выручка '+(Number.isFinite(revenue)?money(revenue):'—')+
   ' · К перечислению '+(Number.isFinite(payouts)?money(payouts):'—')+coverage};
 }
 function manualPriceControls(sku, market){
  const fast=!sku;
  const catalogMap=fast?new Map(costProducts(runtime.costCatalog(),market).map(product=>[product.sku,product.name])):null;
  const pick=fast?'<label>Товар<select name="sku" required><option value="">Выберите артикул</option>'+
   marketSkus(market).map((value)=>'<option value="'+esc(value)+'">'+esc(value+(catalogMap.has(value)?' · '+catalogMap.get(value):''))+'</option>').join('')+
   '</select></label>':'';
  const saved=state.approvals.filter((price)=>price.sku===sku&&price.market===market&&price.source==='manual');
  const evidence=minimumEvidence(market,getPreviousDashboardFinance(market));
  return '<details class="cost-formula"><summary>Назначить цену вручную</summary><p>'+
   esc(evidence.reason)+' '+esc(evidence.detail)+'</p>'+
   (saved.length?'<ul>'+saved.map((price)=>'<li>'+money(price.price)+' · '+esc(price.from||'без даты начала')+
    ' — '+esc(price.to||'без даты окончания')+
    (permission('approvePrices')?' <button type="button" class="cost-secondary" data-edit-minimum="'+esc(sku)+
     '" data-price="'+esc(price.price)+'" data-from="'+esc(price.from)+'" data-to="'+esc(price.to)+'">Изменить</button>':'')+
    '</li>').join('')+'</ul>':'')+
   '<form class="cost-direct-price" data-direct-price="'+esc(sku)+'" data-market="'+esc(market)+'">'+
   pick+'<label>Минимальная цена, ₽<input type="number" name="price" min="0.01" max="1000000000" step="0.01" required></label>'+
   '<label>Срок действия<select name="duration"><option value="">Свои даты</option><option value="7">7 дней</option><option value="14">14 дней</option><option value="30">30 дней</option></select></label>'+
   '<label>Действует с<input type="date" name="from"></label><label>Действует по<input type="date" name="to"></label>'+
   '<button class="cost-primary" type="submit"'+(permission('approvePrices')?'':' disabled')+'>Сохранить цену</button></form></details>';
 }
 async function saveManualMinimum(form){
  if(saving||!permission('approvePrices'))return;
  const market=form.dataset.market,sku=form.dataset.directPrice||form.elements.sku.value;
  const cost=effectiveCost(marketRecords[market],sku,market);
  const fields=new FormData(form);
  const price=number(fields.get('price')),from=fields.get('from'),to=fields.get('to');
  if(!cost||!Number.isFinite(price)||price<=0||price>1e9||from&&to&&from>to){
   inform('Проверьте цену и даты действия.',true);return;
  }
  const same=(entry)=>entry.source==='manual'&&entry.market===market&&entry.sku===sku;
  const samePeriod=(entry)=>entry.from===(form.dataset.previousFrom??from)&&entry.to===(form.dataset.previousTo??to);
  const other=state.approvals.filter((entry)=>same(entry)&&!samePeriod(entry));
  if(other.some((entry)=>(entry.from||'0000')<=(to||'9999')&&(from||'0000')<=(entry.to||'9999'))){
   inform('Период пересекается с сохранённой ценой. Выберите свободные даты или тот же период для обновления.',true);return;
  }
  await saveChanges(()=>{
   state.approvals=state.approvals.filter((entry)=>!same(entry)||!samePeriod(entry));
   state.approvals.push({sku,market,cost:cost.cost,price:round(price),source:'manual',from,to});
  }, 'Минимальная цена сохранена для '+sku+'.',()=>minimumView(market+'/'+form.dataset.directPrice));
 }
 function minimumView(savedFormKey){
  const drafts = new Map([...root.querySelectorAll('[data-direct-price]')].filter(form=>form.closest('details').open).map(form=>{
   const key=form.dataset.market+'/'+form.dataset.directPrice;
   return [key,{values:new FormData(form),previousFrom:form.dataset.previousFrom,previousTo:form.dataset.previousTo,
    focus:form.contains(document.activeElement)?document.activeElement.name:''}];
  }));
  $('#cost-content').innerHTML=`<h2 class="cost-minimum-heading">Минимальные цены по площадкам</h2>${costDiagram("minimum",esc)}<p class="cost-hint">Раскройте площадку. Выберите цену для каждого товара или отметьте весь столбец. Поиск ограничивает массовый выбор найденными товарами.</p>${Object.keys(names).filter(k=>k!=='all').map(market=>{
   const data=priceCosts(state,scope,market);marketRecords[market]=data.records;const f=getPreviousDashboardFinance(market),skus=marketSkus(market),valid=projectedPrice(1,0,f),ratio=valid?.ratio??NaN;
   return `<section class="cost-panel cost-market-panel" data-task-block data-cost-context data-price-market="${market}"><details class="cost-market" data-market-details="${market}"${openMarkets.has(market)?' open':''}><summary><strong>${esc(names[market])}</strong><span>Товаров: ${skus.length}</span></summary><div class="cost-market-body"><div class="cost-section-title" data-task-heading><div><h2>Минимальные цены · ${esc(names[market])}</h2><p>Себестоимость — затраты на единицу. Остальные суммы — цены продажи на площадке. Процент прибыли считается от себестоимости.</p></div></div>${pricePeriodControls(market)}<div class="cost-finance-grid">${[['revenue','Выручка, ₽'],['payouts','К перечислению, ₽'],['period','Период финансовых данных']].map(([key,label])=>`<label>${label}<input data-finance-key="${key}" data-market="${market}" readonly${key==='period'?' maxlength="60"':' type="number" min="0" step="0.01"'} value="${esc((key==='period'?f.periodLabel:f[key])??'')}"></label>`).join('')}<div class="cost-ratio"><span>${f.projection?'Доля цены после комиссии · прогноз':'К перечислению / Выручка'}</span><strong>${Number.isFinite(ratio)?(ratio*100).toLocaleString('ru-RU',{maximumFractionDigits:2})+'%':'—'}</strong></div></div><p class="cost-hint">${esc(f.source)} · ${esc(minimumEvidence(market,f).detail)}. ${esc(minimumEvidence(market,f).reason)}${f.updatedAt?' Обновлено: '+esc(new Date(f.updatedAt).toLocaleString('ru-RU')):''}</p><details class="cost-formula"><summary>Как рассчитываются цены и прибыль</summary><p>Коэффициент = сумма к перечислению после расходов площадки ÷ выручка. Цена = себестоимость × (1 + процент ÷ 100) ÷ коэффициент. Прибыль = цена × коэффициент − себестоимость. Цена округляется вверх до копеек.</p>${f.projection?'<p>При неположительном перечислении используем долю цены после комиссии. Прочие удержания делим на проданные единицы с учётом возвратов. При выбранной цене смоделированные расходы площадки и заданная прибыль покрываются. Это прогноз при сохранении структуры расходов.</p>':''}</details><p class="cost-hint">Текущий ручной расчёт применяется автоматически. Отдельная себестоимость площадки имеет приоритет над общей.</p>${data.error?`<p class="cost-status is-error">Исправьте ручной расчёт: ${esc(data.error)}</p>`:''}<label class="cost-search-label">Найти артикул<input data-minimum-search="${market}" value="${esc(marketQueries[market]||'')}" placeholder="Артикул продавца" type="search"></label>${skus.length?manualPriceControls("",market):""}<div data-minimum-table="${market}">${skus.length?minimumTable(skus,market,f):'<p class="cost-empty">Добавьте товары или загрузите себестоимость для этой площадки либо общую для всех.</p>'}</div></div></details></section>`;
  }).join('')}`;
  for(const panel of root.querySelectorAll('[data-price-market]')){
   const market=panel.dataset.priceMarket,finance=getPreviousDashboardFinance(market);
   const sold=finance.soldProducts||[];
   if(!sold.length)continue;
   const recorded=sold.filter(sku=>sku&&Boolean(effectiveCost(marketRecords[market],sku,market))).length;
   const total=sold.length,missing=total-recorded;
   const fullPeriod=finance.coveredStoreDays===finance.totalStoreDays;
   const coverage=missing?'Себестоимость указана для '+recorded+' из '+total+' продававшихся позиций.':
     fullPeriod?'Себестоимость указана для всех '+total+' продававшихся позиций.':'Себестоимость указана для всех '+total+' позиций в полученных отчётах.';
   panel.querySelector('.cost-section-title').insertAdjacentHTML('afterend',
    '<p class="cost-hint"><strong>'+coverage+'</strong>'+
    (missing?' <a href="/products/minimum?tab=upload&scope='+market+'">Заполнить себестоимость →</a>':'')+'</p>');
  }
  for(const form of root.querySelectorAll('[data-direct-price]')){
   const draft=drafts.get(form.dataset.market+'/'+form.dataset.directPrice);
   if(!draft||form.dataset.market+'/'+form.dataset.directPrice===savedFormKey)continue;
   form.closest('details').open=true;
   for(const [name,value] of draft.values)form.elements.namedItem(name).value=value;
   if(draft.previousFrom!==undefined)form.dataset.previousFrom=draft.previousFrom;
   if(draft.previousTo!==undefined)form.dataset.previousTo=draft.previousTo;
   if(draft.focus)form.elements.namedItem(draft.focus)?.focus({preventScroll:true});
  }
  syncBulkStates();
 }
 function minimumTable(skus,market,f){const records=marketRecords[market]||[],evidence=minimumEvidence(market,f),validFinance=Boolean(evidence.valid);return `<p class="cost-hint">Прокрутите таблицу, чтобы сравнить цены с разной прибылью.</p><div class="cost-table-wrap" tabindex="0" role="region" aria-label="Таблица минимальных цен · ${esc(names[market])}"><table class="cost-table cost-price-table"><thead><tr>${sortHeader(market,'sku','Артикул продавца',{className:'cost-sticky'})}${sortHeader(market,'cost','Себестоимость',{numeric:true,extra:'<small>Затраты на единицу</small>'})}${sortHeader(market,'0','Цена без убытка',{numeric:true})}${SCENARIOS.map(p=>`${sortHeader(market,String(p),'Цена с прибылью '+p+'%',{numeric:true,extra:`<small>На площадке · прибыль от себестоимости</small><label class="cost-bulk-choice"><input type="checkbox" data-bulk-markup="${p}" data-market="${market}"${validFinance?'':' disabled'} aria-label="Выбрать ${p}% для всех ${skus.length} товаров ${esc(names[market])}">Выбрать все (${skus.length})</label>`})}`).join('')}${sortHeader(market,'approved','Выбранная минимальная цена',{numeric:true})}</tr></thead><tbody>${sortedRows(market,skus,(sku,key)=>{
  if(key==='sku')return sku;
  if(key==='approved')return state.approvals.find(item=>item.sku===sku&&item.market===market)?.price;
  const cost=effectiveCost(records,sku,market)?.cost;
  return key==='cost'?cost:projectedPrice(cost,Number(key),f)?.price;
 }).slice(0,200).map((sku,index)=>{const cost=effectiveCost(records,sku,market),base=projectedPrice(cost.cost,0,f),approval=state.approvals.find(a=>a.sku===sku&&a.market===market&&a.source!=='manual'),valid=validApproval(approval,cost.cost,f);return `<tr data-minimum-sku="${esc(sku)}"><th class="cost-sticky">${esc(sku)}<details class="cost-mobile-price"><summary>Цена и себестоимость</summary><p>Себестоимость ${money(cost.cost)}<br>${base?'Цена без убытка '+money(base.breakeven):esc(evidence.reason)}<br>${esc(evidence.detail)}</p></details></th><td><strong>${money(cost.cost)}</strong><small>${cost.scope==='all'?'Общая себестоимость':esc(names[cost.scope])}</small></td><td><details class="cost-price-evidence"><summary>${base?money(base.breakeven):esc(evidence.reason)}</summary><p>${esc(evidence.detail)}<br>${base?esc(evidence.reason):''}</p></details></td>${SCENARIOS.map(p=>{const value=projectedPrice(cost.cost,p,f),checked=valid&&approval.markup===p;return `<td><label class="cost-scenario${checked?' is-approved':''}"><input type="radio" name="minimum-${market}-${index}" data-approve-sku="${esc(sku)}" data-market="${market}" data-markup="${p}"${checked?' checked':''}${value?'':' disabled'} aria-label="${esc(names[market])}: выбрать ${p}% для ${esc(sku)}"><strong>${value?money(value.price):'—'}</strong><span>Прибыль / шт.: ${value?money(value.profit):'—'}</span><em>${checked?'Минимальная цена':'Выбрать минимальную'}</em></label></td>`;}).join('')}<td>${approval?`<strong>${money(approval.price)}</strong><small class="${valid?'cost-ok':'cost-stale'}">${valid?'Выбрана':'Данные изменились — выберите заново'}</small>`:'<small>Автоцена не выбрана</small>'}${manualPriceControls(sku,market)}</td></tr>`;}).join('')}</tbody></table></div>${skus.length>200?`<p class="cost-hint">Показаны первые 200 строк. Выбор столбца применяется ко всем ${skus.length} найденным товарам, включая остальные строки.</p>`:''}<p class="cost-hint">Одна галочка в строке. Цены пока не отправляются на площадку.</p>`;}
 function syncBulkStates(){for(const input of root.querySelectorAll('[data-bulk-markup]')){const market=input.dataset.market,markup=Number(input.dataset.bulkMarkup),skus=marketSkus(market),f=getPreviousDashboardFinance(market),records=marketRecords[market];const count=skus.filter(sku=>{const a=state.approvals.find(a=>a.sku===sku&&a.market===market&&a.source!=='manual'),cost=effectiveCost(records,sku,market);return a?.markup===markup&&validApproval(a,cost.cost,f);}).length;input.checked=!!skus.length&&count===skus.length;input.indeterminate=count>0&&count<skus.length;}}
 function approveMinimum(input){const market=input.dataset.market,sku=input.dataset.approveSku;return choosePrices(market,[sku],Number(input.dataset.markup),true);}
 async function choosePrices(market,skus,markup,selected){if(!permission('approvePrices'))return;
  const records=priceCosts(state,scope,market).records,f=getPreviousDashboardFinance(market);if(!projectedPrice(1,0,f))return;
  const choices=[];for(const sku of skus){const cost=effectiveCost(records,sku,market),value=projectedPrice(cost?.cost,markup,f);if(!value)return;choices.push({sku,market,cost:cost.cost,markup,price:value.price,profit:value.profit,payouts:f.payouts,revenue:f.revenue,period:f.period,...(f.projection?{projection:f.projection}:{}),at:new Date().toISOString()});}
  const chosen=new Set(skus);
  await saveChanges(()=>{
   state.approvals=state.approvals.filter(a=>!(a.source!=='manual'&&a.market===market&&chosen.has(a.sku)&&(selected||a.markup===markup)));
   if(selected)state.approvals.push(...choices);
  },`${names[market]} · ${selected?'Минимум сохранён':'Выбор снят'}. Товаров: ${skus.length}.`,()=>{
   minimumMarket=market;
   minimumView();
  });
 }
 function saveSummary(result){const skus=result.map(r=>r.sku);return `<h3>Куда сохраняется себестоимость</h3><p>${scope==='all'?'Общая себестоимость — для всех площадок. Отдельные значения площадок сохранятся.':`${esc(names[scope])}: сохранится рассчитанная себестоимость ${skus.length} товаров. Остальные площадки не изменятся.`}</p><ul>${Object.keys(names).filter(k=>k!=='all').map(market=>{if(scope===market)return `<li><strong>${esc(names[market])}</strong><span>Текущий расчёт · ${skus.length} товаров</span></li>`;let separate=0,common=0,missing=0;for(const sku of skus){const r=effectiveCost(state.records,sku,market);if(r&&r.scope!=='all')separate++;else if(scope==='all'||r)common++;else missing++;}return `<li><strong>${esc(names[market])}</strong><span>${[separate?`Свои значения: ${separate} арт.`:'',common?`Общая себестоимость: ${common} арт.`:'',missing?`Не задана: ${missing} арт.`:''].filter(Boolean).join(' · ')||'Нет товаров'}</span></li>`;}).join('')}</ul>`;}

 listen(root,'click',e=>{const panel=e.target.closest('[data-price-market]');if(panel){minimumMarket=panel.dataset.priceMarket;minimumRecords=marketRecords[minimumMarket]||[];}},true);
 listen(root,'toggle',e=>{const market=e.target.dataset.marketDetails;if(market){if(e.target.open)openMarkets.add(market);else openMarkets.delete(market);}},true);
 listen(root,'click',async e=>{
  const target=e.target.closest('button');if(!target||target.disabled)return;
  if(!permitted('costs')||saving)return;if(target.dataset.removeCostRow&&!permission('editCosts'))return;
  if(['cost-save-manual','cost-save-pools','cost-apply-import','cost-apply-manual-import','cost-add-row','cost-add-column'].includes(target.id)&&!permission('editCosts'))return;
  if(target.dataset.openPriceMonth){
   monthMarket=target.dataset.openPriceMonth;
   const latest=priceWindows()[2].to;
   monthYear=Math.min(Number((target.form.elements.to.value||latest).slice(0,4)),Number(latest.slice(0,4)));
   renderMonthPicker();
   $('#cost-month-dialog').showModal();
   ($('#cost-month-choices [aria-pressed="true"]:not(:disabled)')||$('#cost-month-choices button:not(:disabled)'))?.focus();
   return;
  }
  if(target.hasAttribute('data-price-month-year')){
   monthYear+=Number(target.dataset.priceMonthYear);
   renderMonthPicker();
   if(target.disabled)$('#cost-month-choices button:not(:disabled)')?.focus();
   return;
  }
  if(target.id==='cost-month-close'){$('#cost-month-dialog').close();return;}
  if(target.hasAttribute('data-price-month-choice')){
   const form=root.querySelector('[data-price-period="'+monthMarket+'"]');
   if(!form)return;
   const {from,to}=minimumPriceMonth(monthYear,Number(target.dataset.priceMonthChoice));
   const preset='month-'+from, select=form.elements.preset;
   if(![...select.options].some(option=>option.value===preset)) select.add(new Option(monthLabel(from),preset));
   select.value=preset;
   form.elements.from.value=from;
   form.elements.to.value=to;
   savePriceDraft(form);
   $('#cost-month-dialog').close();
   form.querySelector('[data-open-price-month]').focus({preventScroll:true});
   return;
  }
  if(target.dataset.sortTable){
   const { sortTable:table, sortKey:key, sortNumeric:numeric } = target.dataset;
   const previous = tableSorts.get(table);
   tableSorts.set(table,{ key, ascending:previous?.key===key?!previous.ascending:numeric!=='true' });
   if(table==='upload')importPreview();
   else if(table==='manual-upload')manualImportPreview();
   else if(table==='records')uploadView();
   else if(table==='manual')manualView();
   else minimumView();
   root.querySelector('[data-sort-table="'+CSS.escape(table)+'"][data-sort-key="'+CSS.escape(key)+'"]')?.focus({preventScroll:true});
   return;
  }
  if(target.dataset.costTab){tab=target.dataset.costTab;notice='';inform('');renderContent();return;}
  if(target.dataset.editMinimum&&permission('approvePrices')){
   const form=target.closest('details').querySelector('form');
   const {price,from,to}=target.dataset;
   form.dataset.previousFrom=from;
   form.dataset.previousTo=to;
   form.elements.price.value=price;
   form.elements.duration.value='';
   form.elements.from.value=from;
   form.elements.to.value=to;
   form.elements.price.focus();
   return;
  }
  if(target.id==='cost-download-template'){
   downloadCostTemplate(costTemplateRows(catalog()),'Себестоимость товаров.xlsx',true);
   return;
  }
  if(target.id==='cost-download-manual-template'){
   const skus=[...new Set(catalog().map((product)=>product.sku))];
   downloadCostTemplate([MANUAL_HEADERS,...skus.map((sku)=>[sku,'',''])],'Ручной расчёт себестоимости.xlsx',true);
   return;
  }
  if(target.id==='cost-save-pools'){
   const totals=Object.values(state.costPools).map((pool)=>String(pool.total??'').trim()?number(pool.total):0);
   if(totals.some((value)=>!Number.isFinite(value)||value<0)){inform('Проверьте суммы расходов.',true);return;}
   await saveChanges(()=>{},'Общие расходы сохранены. Проверьте расчёт и сохраните себестоимость товаров.');
   return;
  }
  if(target.id==='cost-cancel-import'){draft=null;draftSource=null;uploadView();return;}
  if(target.id==='cost-download-errors'&&draft?.errors.length){
   const rows=[['Строка','Товар','Ошибка'],...draft.errors.map(item=>[item.row,item.sku??'',item.error])];
   downloadCostTemplate(rows,'Ошибки загрузки себестоимости.xlsx');
   return;
  }
  if(target.id==='cost-apply-import'&&draft&&!draft.errors.length){
   if(draft.items.some(item=>item.future)&&!$('#cost-confirm-future')?.checked)return;
   if (saving) return;
   const result = beginImport();
   let saved = false;
   await saveChanges(()=>{state.records=mergeCosts(state.records,draft.items.map(({sku,cost})=>({sku,cost})),draftScope);},
    'Себестоимость сохранена в разделе «Сохранённая себестоимость». Товаров: '+draft.items.length+'.',
    ()=>{saved=true;draft=null;draftSource=null;concurrentlyChanged.clear();uploadView();}, async error => {
     if (error.status !== 409) return false;
     try {
      const before = new Map(state.records.filter(item => item.scope === draftScope).map(item => [item.sku,item.cost]));
      state = loadCostState(JSON.stringify(await runtime.refreshCostState()));
      const after = new Map(state.records.filter(item => item.scope === draftScope).map(item => [item.sku,item.cost]));
      concurrentlyChanged = new Set(draft.items.filter(item => before.get(item.sku) !== after.get(item.sku)).map(item => item.sku));
      uploadView();
      inform('Данные обновились в другом окне. Проверьте последние сохранённые суммы и подтвердите ещё раз.', true);
      return true;
     } catch { return false; }
    });
   result(saved ? 'sent' : 'failed',saved ? undefined : 'request');
   return;
  }
  if(target.id==='cost-cancel-manual-import'){manualDraft=null;manualView();return;}
  if(target.id==='cost-apply-manual-import'&&manualDraft&&!manualDraft.errors.length){state.rows=manualDraft.items.map(r=>({...r,id:'r'+crypto.randomUUID()}));manualDraft=null;save();manualView();inform('Товары загружены. Общие расходы сохранены, себестоимость пересчитана.');return;}
  if(target.id==='cost-add-row'){const count=Number(addCount);if(![1,5,10,20].includes(count)||state.rows.length+count>1000){inform('В ручном расчёте допускается до 1000 строк.',true);return;}for(let i=0;i<count;i++)state.rows.push({id:'r'+crypto.randomUUID(),sku:'',color:'',size:'',qty:1,values:{purchase:''}});manualView();save();return;}
  if(target.dataset.removeCostRow){state.rows=state.rows.filter(r=>r.id!==target.dataset.removeCostRow);manualView();save();return;}
  if(target.id==='cost-add-column'){if(state.customColumns.length>=15){inform('Можно добавить до 15 столбцов.',true);return;}$('#cost-column-name').value='';$('#cost-column-error').textContent='';$('#cost-column-dialog').showModal();$('#cost-column-name').focus();return;}
  if(target.id==='cost-column-cancel'||target.hasAttribute('data-cost-column-close')){$('#cost-column-dialog').close();$('#cost-add-column')?.focus({preventScroll:true});return;}
  if(target.id==='cost-save-manual'){
   const result=recalculate();
   if(result?.length) await saveChanges(()=>{
    state.records=mergeCosts(state.records,result.map(r=>({sku:r.sku,cost:r.unitCost})),scope,'Ручной расчёт');
    state.needsAllocationReview=false;
   }, 'Себестоимость сохранена. Товаров: '+result.length+'.',()=>{tab='upload';renderContent();});
   return;
  }
 });
 listen(root,'input',e=>{if(!permitted('costs')||!hasFinance()||saving)return;if(!permission('editCosts')&&!e.target.dataset.minimumSearch)return;
  const el=e.target;if(el.dataset.minimumSearch){const market=el.dataset.minimumSearch;marketQueries[market]=el.value;const skus=marketSkus(market);root.querySelector('[data-minimum-table='+market+']').innerHTML=skus.length?minimumTable(skus,market,getPreviousDashboardFinance(market)):'<p class=cost-empty>Артикул не найден.</p>';syncBulkStates();return;}const tr=el.closest('[data-cost-row]');if(tr){const row=state.rows.find(r=>r.id===tr.dataset.costRow);if(el.dataset.rowField)row[el.dataset.rowField]=el.value;if(el.dataset.component)row.values[el.dataset.component]=el.value;recalculate();save();}
  if(el.dataset.poolTotal){const id=el.dataset.poolTotal;state.costPools[id]={...(state.costPools[id]||{mode:'quantity'}),total:el.value};recalculate();save();}
 });
 listen(root,'change',async e=>{
  const field=e.target;
  if(field.form?.matches('[data-direct-price]')){
   const {from,to,duration}=field.form.elements;
   if(field===to){duration.value='';return;}
   if((field===duration||field===from)&&duration.value){
    const dates=minimumPriceDates(from.value,Number(duration.value));
    from.value=dates.from;
    to.value=dates.to;
   }
   return;
  }
  const priceForm=e.target.form;
  if(priceForm?.dataset.pricePeriod){
   const market=priceForm.dataset.pricePeriod,field=e.target;
   if(field.dataset.priceStore){
    priceStores[market]=field.value;
    minimumMarket=market;
    const {from,to}=pricePeriods.get(periodKey(market))??{};
    minimumView();
    if(!getPreviousDashboardFinance(market).from)
     await runtime.loadFinance(from?{from,to}:undefined,{market,storeId:field.value||undefined});
    return;
   }
   const dates=field.name==='preset'&&(field.value.startsWith('month-')
    ? minimumPriceMonth(Number(field.value.slice(6,10)),Number(field.value.slice(11,13))-1)
    : priceWindows().find(item=>item.key===field.value));
   if(dates){priceForm.elements.to.value=dates.to;priceForm.elements.from.value=dates.from;}
   if(field.name!=='preset')priceForm.elements.preset.value='';
   savePriceDraft(priceForm);
   return;
  }
  if(!permitted('costs')||!hasFinance()||saving)return;if(!permission('editCosts')&&!e.target.matches('[data-approve-sku],[data-bulk-markup]'))return;
  const el=e.target;
  if(el.id==='cost-confirm-future'&&draft){
   $('#cost-apply-import').disabled=!el.checked||!draft.items.length||Boolean(draft.errors.length);
   return;
  }
  if(el.name==='key'&&el.form?.id==='cost-direct-form'){
   el.form.elements.identifier.value='';
   el.form.elements.amount.value='';
   el.form.elements.identifier.setAttribute('list',el.value==='sku'?'cost-catalog-options':'cost-options-'+el.value);
   $('#cost-current-value').textContent='';
   return;
  }
  if(el.name==='identifier'&&el.form?.id==='cost-direct-form'){
   const key=el.form.elements.key.value;
   const sku=findCostProduct(catalog(),{[key]:el.value}) || (key==='sku' ? el.value.trim() : '');
   const record=sku&&effectiveCost(state.records,sku,scope);
   const amount=el.form.elements.amount;
   $('#cost-current-value').textContent=record
    ? 'Сейчас: '+money(record.cost)+(record.scope!==scope?' · общая себестоимость':'')
    : sku?'Сохранённой себестоимости для этого товара пока нет.':'';
   amount.value=record ? String(record.cost) : '';
   return;
  }
  if(el.id==='cost-manual-file'&&el.files[0]){await prepareFile(el.files[0],'manual');return;}
  if(el.id==='cost-scope'){scope=el.value;state.scope=scope;draft=null;manualDraft=null;save();renderContent();return;}
  if(el.id==='cost-row-count'){addCount=el.value;return;}
  if(el.dataset.poolMode){const id=el.dataset.poolMode;state.costPools[id]={...(state.costPools[id]||{total:0}),mode:el.value};recalculate();save();return;}
  if(el.matches('[data-approve-sku]')){await approveMinimum(el);return;}
  if(el.dataset.bulkMarkup){await choosePrices(el.dataset.market,marketSkus(el.dataset.market),Number(el.dataset.bulkMarkup),el.checked);return;}
  if(el.id==='cost-file'&&el.files[0])await prepareFile(el.files[0],'upload');
 });

 async function prepareFile(file, kind) {
  if(saving||!permission('editCosts'))return;
  const sequence=++uploadSequence, currentScope=scope;
  if(kind==='upload') beginImport.observe('opened');
  inform('Проверяем файл…');
  try {
   const rows=await readTabularFile(file);
   if(sequence!==uploadSequence||tab!==kind||scope!==currentScope)return;
   if(kind==='manual'){manualDraft=validateManualImport(rows);manualImportPreview();}
   else {
    draft=validateCatalogCostImport(rows,catalog(),runtime.costCatalog());draftSource=rows;draftScope=currentScope;concurrentlyChanged.clear();importPreview();
    beginImport.observe('preview');
    if(draft.errors.length) beginImport()('failed','validation');
   }
   const errors=(kind==='manual'?manualDraft:draft).errors;
   inform(errors.length?'Исправьте отмеченные строки и загрузите файл снова.':'Файл проверен. Проверьте значения перед сохранением.',!!errors.length);
  }catch(error){
   if(sequence!==uploadSequence||tab!==kind||scope!==currentScope)return;
   if(kind==='manual'){manualDraft=null;$('#cost-manual-import-preview').innerHTML='';}
   else {draft=null;$('#cost-import-preview').innerHTML='';beginImport()('failed','file-format');}
   inform(error.message,true);
  }
 }
 listen(root,'dragover',event=>{
  const zone=event.target.closest('[data-cost-drop]');
  if(zone&&permission('editCosts')){event.preventDefault();zone.classList.add('is-dragging');}
 });
 listen(root,'dragleave',event=>event.target.closest('[data-cost-drop]')?.classList.remove('is-dragging'));
 listen(root,'drop',event=>{
  const zone=event.target.closest('[data-cost-drop]');
  if(!zone)return;
  event.preventDefault();zone.classList.remove('is-dragging');
  const file=event.dataTransfer.files[0];
  if(file)void prepareFile(file,zone.dataset.costDrop);
 });
 listen(root,'submit',async event=>{
  const form=event.target;
  if (form.id === 'cost-fix-import') {
   event.preventDefault();
   if (!draftSource || !draft || saving || !permission('editCosts')) return;
   const updated = draftSource.map(row => [...row]);
   for (const [field, value] of new FormData(form)) {
    const [row, column] = field.split('-').map(Number);
    updated[row - 1][column] = value;
   }
   try {
    draft = validateCatalogCostImport(updated, costProducts(runtime.costCatalog(), draftScope), runtime.costCatalog());
    draftSource = updated;
    importPreview();
    inform(draft.errors.length ? 'Есть строки, которые ещё нужно исправить.' : 'Исправления проверены. Проверьте итог и подтвердите сохранение.', !!draft.errors.length);
   } catch (error) { inform(error.message, true); }
   return;
  }
  if(form.matches('[data-direct-price]')){event.preventDefault();await saveManualMinimum(form);return;}
  if(!form.dataset.pricePeriod&&!['cost-direct-form','cost-copy-form'].includes(form.id))return;
  event.preventDefault();
  if(form.dataset.pricePeriod){await submitPricePeriod(form);return;}
  if(saving||!permission('editCosts'))return;
  const fields=new FormData(form);
  try {
   if(form.id==='cost-direct-form'){
    const value=fields.get('identifier');
    const key=fields.get('key');
    const sku=key==='sku'&&!catalog().length?String(value).trim():findCostProduct(catalog(),{[key]:value});
    const cost=number(fields.get('amount'));
    if(!sku||sku.length>160||!Number.isFinite(cost)||cost<0||cost>1e9)throw Error('Проверьте товар и себестоимость.');
    await saveChanges(()=>{state.records=mergeCosts(state.records,[{sku,cost}],scope,'Ручной ввод');},
      'Себестоимость сохранена для артикула '+sku+'.',uploadView);
   } else {
    const source=effectiveCost(state.records,fields.get('source'),scope);
    const missing=new Set(missingCostProducts(catalog(),state.records,scope).map((product)=>product.sku));
    const targets=fields.getAll('target').filter((sku)=>missing.has(sku));
    if(!source||!targets.length)throw Error('Выберите товар-источник и товары без себестоимости.');
    await saveChanges(()=>{state.records=mergeCosts(state.records,targets.map((sku)=>({sku,cost:source.cost})),scope,'Скопировано из '+source.sku);},
      'Себестоимость скопирована. Товаров: '+targets.length+'.',uploadView);
   }
  }catch(error){inform(error.message,true);}
 });

 root.costContext=()=>({section:tab==='minimum'?'Минимальные цены':tab==='manual'?'Ручной расчёт себестоимости':'Себестоимость',stores:names[tab==='minimum'?minimumMarket:scope],period:tab==='minimum'?getPreviousDashboardFinance(minimumMarket).periodLabel:'Текущие значения',reference:{kind:'costs',tab,scope:tab==='minimum'?minimumMarket:scope},data:structuredClone({scope:tab==='minimum'?minimumMarket:scope,totalRecords:tab==='minimum'?(marketRecords[minimumMarket]||[]).length:state.records.length,records:(tab==='minimum'?(marketRecords[minimumMarket]||[]):state.records).slice(0,200),manual:{rows:state.rows.slice(0,200),columns:columns(),costPools:state.costPools},finance:Object.fromEntries(Object.keys(names).filter(k=>k!=='all').map(k=>[k,getPreviousDashboardFinance(k)])),approvals:state.approvals.slice(0,200),note:'В контексте первые 200 строк; Выплаты и выручка за выбранный период; источник и полнота указаны в finance. Прибыль в процентах от себестоимости.'})});
 listen(document,'cost-source-open',e=>{
  const ref=e.detail;
  if(!ref||!['upload','manual','minimum'].includes(ref.tab))return;
  tab=ref.tab;
  if(Object.hasOwn(names,ref.scope)){
   if(tab==='minimum'&&ref.scope!=='all'){minimumMarket=ref.scope;openMarkets.add(ref.scope);}
   else scope=ref.scope;
  }
  renderContent();
  const form=$('#cost-direct-form');
  if(form&&permission('editCosts')&&typeof ref.sku==='string'&&Number.isFinite(ref.unitCost)&&ref.unitCost>=0&&ref.unitCost<=1e9){
   form.elements.namedItem('identifier').value=ref.sku;
   const amount=form.elements.namedItem('amount');
   amount.value=ref.unitCost.toFixed(2);
   form.scrollIntoView({block:'center',behavior:'instant'});
   amount.focus({preventScroll:true});
   inform('Себестоимость подставлена. Проверьте значения и сохраните при необходимости.');
  }else root.scrollIntoView({block:'start',behavior:'instant'});
 });
 listen(document,'dashboard-finance-updated',event=>{
  if(tab!=='minimum')return;
  const update=event.detail;
  if(!update||(priceStores[update.market]||undefined)===update.storeId){
   minimumView();
   if($('#cost-status').textContent==='Загружаем финансовые данные за выбранный период…' &&
     update && getPreviousDashboardFinance(update.market).from)inform('');
  }
 });
 listen(document,'dashboard-finance-error',e=>inform(e.detail.message,true));
 listen(window,'focus',()=>{if(tab==='minimum')minimumView();});
 listen(document,'visibilitychange',()=>{if(!document.hidden&&tab==='minimum')minimumView();});
 scope=state.scope;shell();
 $('.cost-tabs').insertAdjacentHTML('afterend',
  '<details class="section-data-action cost-update-help"><summary>Как обновить суммы</summary>'+
  '<ul><li><strong>Один товар.</strong> В разделе «Загрузить себестоимость товаров» выберите площадку и заполните форму для одного артикула.</li>'+
  '<li><strong>Несколько товаров.</strong> Скачайте шаблон, загрузите файл и сверьте столбцы «Было» и «Станет» перед сохранением.</li>'+
  '<li><strong>Минимальная цена.</strong> Раскройте ВБ или Ozon. Выберите результат расчёта или введите свою сумму и даты. Сохраняется внутренний минимум компании.</li></ul></details>'+
  '<p class="cost-hint"><a href="#commerce-value-history">История изменений ↓</a></p>');
 for(const [market,storeId] of Object.entries(priceStores)){
  if(storeId)void runtime.loadFinance(undefined,{market,storeId});
 }
 listen($('#cost-column-form'),'submit',event=>{event.preventDefault();const label=$('#cost-column-name').value.trim();if(!label){$('#cost-column-error').textContent='Введите название расхода.';return;}if(columns().some(c=>c.label.toLocaleLowerCase()===label.toLocaleLowerCase())){$('#cost-column-error').textContent='Расход с таким названием уже есть.';return;}const id='extra'+Date.now();state.customColumns.push({id,label});state.costPools[id]={total:0,mode:'quantity'};$('#cost-column-dialog').close();manualView();save();inform(`Добавлен расход «${label}»: заполните общую сумму и выберите распределение.`);$('#cost-add-column')?.focus({preventScroll:true});});
 return ()=>{abort.abort();root.replaceChildren();};
}
