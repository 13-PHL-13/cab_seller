import { providerFetch, SyncDeferred, syncContext } from './sync-context.ts';

type Json = Record<string, unknown>;
type Keys = { apiKey: string; clientId?: string };
type Row = Record<string, string | number | null>;
type ReturnContinuation = { source: 'wb-pvz-returns' | 'ozon-pvz-returns'; cursor: number; seen?: number[]; startedAt: number; lastPage?: string };
type StockContinuation = { source: 'platform-stock' | 'seller-stock' | 'ozon-campaign-stock'; cursor: string; seen: string[]; startedAt: number; products: number };
type PickupContinuation = { cursor: string; seen: string[]; startedAt: number };
type SaleContinuation = { cursor: string; seen: string[]; startedAt: number };
type Page = { rows: Row[]; more?: boolean; continuation?: ReturnContinuation; stockContinuation?: StockContinuation; pickupContinuation?: PickupContinuation; saleContinuation?: SaleContinuation };
function returnProgress(source: ReturnContinuation['source']) {
  const saved = syncContext.getStore()?.inventoryProgress as Page | undefined;
  if (!saved?.continuation || saved.continuation.source !== source || !Array.isArray(saved.rows)) return undefined;
  return saved;
}
function continueReturns(rows: Map<string, Row>, continuation: ReturnContinuation, deferred?: SyncDeferred): Page {
  const sync = syncContext.getStore();
  if (sync && !deferred) sync.deferredUntil.push(Date.now() + 5_000);
  if (sync?.sourceTimes) sync.sourceTimes.push(continuation.startedAt);
  return { rows: [...rows.values()], more: true, continuation };
}
export function platformStockAmounts(report: Page, platform: string) {
  const keys = new Map<string, number | null>();
  for (const row of report.rows) {
    const article = String(row.article ?? '');
    if (!article) continue;
    const identifiers = platform === 'ozon'
      ? [row.sku && 'sku:' + row.sku, 'offer:' + article].filter((key): key is string => typeof key === 'string' && key.length > 0)
      : ['sku:' + article];
    for (const key of identifiers) {
      const previous = keys.get(key);
      const quantity = typeof row.available === 'number' && row.available >= 0 ? row.available : null;
      keys.set(key, quantity === null || previous === null ? null : (previous ?? 0) + quantity);
    }
  }
  return keys;
}
const record = (value: unknown): Json => value && typeof value === 'object' ? value as Json : {};
const list = (value: unknown) => {
  if (!Array.isArray(value)) throw new Error('Площадка вернула неизвестный формат складского отчёта.');
  return value.map(record);
};
const str = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const isId = (value: unknown) => /^[1-9]\d{0,19}$/.test(str(value));

const ozon = 'https://api-seller.ozon.ru';
const wbAnalytics = 'https://seller-analytics-api.wildberries.ru/api/analytics/v1/stocks-report/';
const wbSupplies = 'https://supplies-api.wildberries.ru/api/v1/supplies';
const wbRates = 'https://common-api.wildberries.ru/api/v1/tariffs/';
const wbWarehouses = 'https://marketplace-api.wildberries.ru/api/v3/warehouses';
export const ozonDeliverySources = ['ozon-logistics', 'ozon-pickup-planning', 'ozon-pickup-history'] as const;
export const wbDeliverySources = ['wb-pickup', 'wb-dbs', 'wb-dbw'] as const;
export const inventorySources = ['platform-stock', 'seller-stock', 'supplies', 'warehouses', 'box', 'pallet', 'return', 'removal-stock', 'removal-supply', 'ozon-pvz-returns', 'wb-pvz-returns', 'wb-stock-summary', 'wb-seller-stock-summary', 'wb-warehouse-remains', 'ozon-campaign-stock', 'ozon-sellable-stock', ...ozonDeliverySources, ...wbDeliverySources] as const;
export type InventorySource = typeof inventorySources[number];
export const supplyDetailSources = ['summary', 'items', 'packages', 'discrepancies'] as const;
export type SupplyDetailSource = typeof supplyDetailSources[number];
const ozonSupplyStates: Record<string, string> = {
  DATA_FILLING: 'Заполнение данных', READY_TO_SUPPLY: 'Готова к отгрузке', ACCEPTED_AT_SUPPLY_WAREHOUSE: 'Принята в точке сдачи',
  IN_TRANSIT: 'В пути', ACCEPTANCE_AT_STORAGE_WAREHOUSE: 'На приёмке', REPORTS_CONFIRMATION_AWAITING: 'Ждёт согласования актов',
  REPORT_REJECTED: 'Спор', COMPLETED: 'Завершена', REJECTED_AT_SUPPLY_WAREHOUSE: 'Отказ в приёмке', CANCELLED: 'Отменена', OVERDUE: 'Просрочена',
};
const wbSupplyStates = ['Не запланирована', 'Запланирована', 'Разрешена отгрузка', 'На приёмке', 'Принята', 'Выгружена'];

export function safeInventoryPage(path: string, value: unknown): unknown {
  const payload = record(value);
  if (path === '/api/analytics/v1/item-returns' && Array.isArray(payload.report)) return {
    count: payload.count, report: list(payload.report).map(item => ({
      srid: item.srid, nmId: item.nmId, subjectName: item.subjectName, brand: item.brand,
      dstOfficeAddress: item.dstOfficeAddress, readyToReturnDt: item.readyToReturnDt, completedDt: item.completedDt,
      expiredDt: item.expiredDt, returnStatus: item.returnStatus,
    })),
  };
  if (path === '/v1/returns/list' && Array.isArray(payload.returns)) return {
    has_next: payload.has_next,
    returns: list(payload.returns).map(item => {
      const product = record(item.product);
      const place = record(item.target_place);
      const storage = record(item.storage);
      return {
        id: item.id, product: { offer_id: product.offer_id, name: product.name, quantity: product.quantity },
        target_place: { name: place.name, address: place.address },
        storage: { arrived_moment: storage.arrived_moment, tariffication_start_date: storage.tariffication_start_date,
          utilization_forecast_date: storage.utilization_forecast_date },
      };
    }),
  };
  if (/^\/api\/v3\/(?:click-collect|dbs|dbw)\/orders\/new$/.test(path)) {
    if (value === null) return null;
    return { orders: payload.orders === null ? null : Array.isArray(payload.orders) ? list(payload.orders).map(order => ({
      id: order.id, article: order.article, createdAt: order.createdAt, warehouseId: order.warehouseId,
      ddate: order.ddate, deliveryType: order.deliveryType,
    })) : undefined };
  }
  if (path === '/api/v1/supplies' && Array.isArray(value)) return list(value).map(item => ({
    supplyID: item.supplyID, preorderID: item.preorderID, statusID: item.statusID,
    createDate: item.createDate, supplyDate: item.supplyDate, factDate: item.factDate,
  }));
  if (path === '/v2/warehouse/list' && Array.isArray(payload.warehouses)) return {
    has_next: payload.has_next, warehouses: list(payload.warehouses).map(item => ({
      warehouse_id: item.warehouse_id, name: item.name, is_rfbs: item.is_rfbs, status: item.status,
      address_info: { address: record(item.address_info).address },
    })),
  };
  if (/^\/api\/v1\/supplies\/[1-9]\d*$/.test(path)) {
    const { phone: _phone, supplierAssignName: _name, ...fields } = payload;
    return fields;
  }
  if (/^\/api\/supplies\/v1\/discrepancies\/[1-9]\d*$/.test(path) && Array.isArray(value)) {
    return list(value).map(batch => ({
      packageCode: batch.packageCode,
      items: Array.isArray(batch.items) ? list(batch.items).map(({ skuScans: _scans, ...item }) => item) : [],
    }));
  }
  return value;
}

async function request(url: string, keys: Keys, body?: object) {
  const response = await providerFetch(url, {
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: keys.clientId ? { 'Client-Id': keys.clientId, 'Api-Key': keys.apiKey, 'Content-Type': 'application/json' }
      : { Authorization: keys.apiKey, 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('Площадка вернула HTTP ' + response.status + '.');
  return response.status === 204 ? null : await response.json();
}

export function wbPickupReturnWindow(day: string) {
  return { from: new Date(Date.parse(day) - 29 * 86_400_000).toISOString().slice(0, 10), to: day };
}

export const wbStockSummaryUrl = 'https://seller-analytics-api.wildberries.ru/api/v2/stocks-report/products/products';
const wbWarehouseReport = 'https://seller-analytics-api.wildberries.ru/api/v1/warehouse_remains';

export function wbStockSummaryWindow(now = Date.now()) {
  const startOfToday = Math.floor((now + 3 * 3_600_000) / 86_400_000) * 86_400_000;
  const day = (ago: number) => new Date(startOfToday - ago * 86_400_000).toISOString().slice(0, 10);
  return { from: day(28), to: day(1) };
}

async function wbInventory(source: InventorySource, keys: Keys, day: string, from: string): Promise<Page> {
  if (source === 'wb-warehouse-remains') {
    const created = record(record(await request(wbWarehouseReport + '?locale=en&groupByNm=true', keys)).data);
    const id = str(created.taskId);
    if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) throw new Error('ВБ: не передан номер складского отчёта.');
    const task = wbWarehouseReport + '/tasks/' + id;
    const state = str(record(record(await request(task + '/status', keys)).data).status).toLowerCase();
    if (state === 'failed' || state === 'error' || state === 'purged') throw new SyncDeferred(Date.now() + 2 * 3600_000, 'provider', 'ВБ: складской отчёт не сформирован. Запросим новый.');
    if (state !== 'done') throw new SyncDeferred(Date.now() + 15 * 60_000, 'budget', 'ВБ формирует складской отчёт.');
    const download = await request(task + '/download', keys);
    if (download === null) return { rows: [] };
    const totals = new Map<string, number | null>();
    for (const item of list(download)) {
      const article = str(item.nmId);
      if (!isId(article)) throw new Error('ВБ: в складском отчёте отсутствует артикул.');
      const all = list(item.warehouses).filter(row => str(row.warehouseName).trim().toLowerCase() === 'total in warehouses');
      const count = all.length === 1 ? num(all[0]!.quantity) : null;
      const previous = totals.get(article);
      totals.set(article, count === null || previous === null ? null : (previous ?? 0) + count);
    }
    return { rows: [...totals].map(([article, available]) => ({ article, available, region: 'Все склады ВБ' })) };
  }
  if (source === 'wb-stock-summary' || source === 'wb-seller-stock-summary') {
    const seller = source === 'wb-seller-stock-summary';
    const rows = new Map<string, Row>();
    const limit = 1000;
    for (let offset = 0; offset < limit * 10; offset += limit) {
      const response = record(await request(wbStockSummaryUrl, keys, {
        currentPeriod: { start: from, end: day }, stockType: seller ? 'mp' : 'wb', skipDeletedNm: true,
        orderBy: { field: 'avgOrders', mode: 'desc' },
        availabilityFilters: ['deficient', 'actual', 'balanced', 'nonActual', 'nonLiquid', 'invalidData'],
        limit, offset,
      }));
      const data = record(response.data).items;
      if (!Array.isArray(data)) throw new Error('ВБ: в резервной сводке не передан список товаров.');
      for (const entry of list(data)) {
        const item = entry;
        const metrics = record(entry.metrics);
        if (!isId(item.nmID)) throw new Error('ВБ: в сводке остатков отсутствует артикул.');
        rows.set(str(item.nmID), { article: str(item.nmID), title: str(item.name), region: seller ? 'Все склады продавца' : 'Все склады ВБ',
          available: num(metrics.stockCount), sold: num(metrics.buyoutCount) });
      }
      if (data.length < limit) return { rows: [...rows.values()] };
    }
    return { rows: [...rows.values()], more: true };
  }
  if (source === 'wb-pvz-returns') {
    const { from, to } = wbPickupReturnWindow(day);
    const saved = returnProgress(source);
    const rows = new Map(saved?.rows.map(row => [String(row.id), row]));
    const startedAt = saved?.continuation?.startedAt ?? Date.now();
    let offset = saved?.continuation?.cursor ?? 0;
    let lastPage = saved?.continuation?.lastPage;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      const query = new URLSearchParams({ dateFrom: from, dateTo: to, status: 'active', limit: '1000', offset: String(offset) });
      let response: unknown;
      try { response = await request('https://seller-analytics-api.wildberries.ru/api/analytics/v1/item-returns?' + query, keys); }
      catch (error) {
        if (!(error instanceof SyncDeferred) || !offset) throw error;
        return continueReturns(rows, { source, cursor: offset, startedAt, lastPage }, error);
      }
      if (response === null) {
        if (saved) syncContext.getStore()?.sourceTimes?.push(startedAt);
        return { rows: [...rows.values()] };
      }
      const page = record(response);
      if (!Array.isArray(page.report)) throw new Error('ВБ: в ответе отсутствует отчёт о возвратах.');
      const items = list(page.report);
      const marker = items.length + ":" + str(items[0]?.srid) + ":" + str(items.at(-1)?.srid);
      if (items.length && marker === lastPage) return { rows: [...rows.values()], more: true };
      lastPage = marker;
      for (const item of items.filter(item => str(item.returnStatus).trim().toLocaleLowerCase('ru-RU') === 'готов к выдаче' &&
        !item.completedDt && (!item.expiredDt || str(item.expiredDt).slice(0, 10) >= to))) {
        const id = str(item.srid);
        if (!id) throw new Error('ВБ: в строке отчёта о возвратах отсутствует идентификатор.');
        rows.set(id, { id, article: str(item.nmId), title: [str(item.subjectName), str(item.brand)].filter(Boolean).join(' · '),
          destination: str(item.dstOfficeAddress), date: str(item.readyToReturnDt).slice(0, 10),
          deadline: str(item.expiredDt).slice(0, 10), status: str(item.returnStatus) });
      }
      offset += items.length;
      if (Number(page.count) > offset && !items.length) return { rows: [...rows.values()], more: true };
      if (items.length < 1000 && !(Number(page.count) > offset)) {
        if (saved) syncContext.getStore()?.sourceTimes?.push(startedAt);
        return { rows: [...rows.values()], more: false };
      }
    }
    return continueReturns(rows, { source, cursor: offset, startedAt, lastPage });
  }
  if (source === 'wb-pickup' || source === 'wb-dbs' || source === 'wb-dbw') {
    const kind = source === 'wb-pickup' ? 'click-collect' : source === 'wb-dbs' ? 'dbs' : 'dbw';
    const response = await request('https://marketplace-api.wildberries.ru/api/v3/' + kind + '/orders/new', keys);
    const payload = record(response);
    if (response === null || payload.orders === null) return { rows: [] };
    if (!Array.isArray(payload.orders)) throw new Error('ВБ: в ответе отсутствует список новых заказов.');
    return { rows: list(payload.orders).map(order => ({
      id: str(order.id), article: str(order.article), date: str(order.createdAt),
      deadline: str(order.ddate), warehouse: str(order.warehouseId), scheme: str(order.deliveryType),
    })) };
  }
  if (source === 'platform-stock' || source === 'seller-stock') {
    const payload = await request(wbAnalytics + (source === 'platform-stock' ? 'wb-warehouses' : 'seller-warehouses'), keys, { limit: 5000 });
    const items = list(record(record(payload).data).items);
    return { rows: items.map(item => ({
      article: str(item.nmId), size: str(item.chrtId), warehouse: str(item.warehouseName) || str(item.warehouseId),
      warehouseId: str(item.warehouseId),
      region: str(item.regionName), available: num(item.quantity), toBuyer: num(item.inWayToClient), fromBuyer: num(item.inWayFromClient),
    })), more: items.length === 5000 };
  }
  if (source === 'supplies') {
    const items = list(await request(wbSupplies + '?limit=100', keys, { statusIDs: [1, 2, 3, 4, 5, 6] }));
    return { rows: items.map(item => ({
      id: str(item.supplyID) || str(item.preorderID), status: wbSupplyStates[Number(item.statusID) - 1] ?? 'Статус уточняется',
      detailId: str(item.supplyID) || str(item.preorderID), preorder: item.supplyID == null ? '1' : '',
      date: str(item.supplyDate) || str(item.createDate), acceptedAt: str(item.factDate),
      stage: typeof item.statusID === 'number' && item.statusID < 5 ? 'action' : '',
    })), more: items.length === 100 };
  }
  if (source === 'warehouses') {
    const items = list(await request(wbWarehouses, keys));
    return { rows: items.map(item => ({ id: str(item.id), warehouse: str(item.name), scheme: 'FBS',
      status: item.isDeleting ? 'Удаляется' : item.isProcessing ? 'Обрабатывается' : '' })) };
  }
  const sourceFields: Record<string, string[]> = {
    box: ['boxDeliveryBase', 'boxDeliveryLiter', 'boxStorageBase', 'boxStorageLiter'],
    pallet: ['palletDeliveryValueBase', 'palletDeliveryValueLiter', 'palletStorageValueExpr'],
    return: ['deliveryDumpSupOfficeBase', 'deliveryDumpSupCourierBase', 'deliveryDumpSupReturnExpr'],
  };
  const fields = sourceFields[source];
  if (!fields) throw new Error('Показатель склада ВБ недоступен.');
  const result = record(await request(wbRates + source + '?date=' + day, keys));
  const items = list(record(record(result.response).data).warehouseList);
  return { rows: items.map(item => Object.fromEntries([['warehouse', str(item.warehouseName)], ...fields.map(field => [field, str(item[field])])])) };
}

async function ozonInventory(source: InventorySource, keys: Keys, from: string, to: string): Promise<Page> {
  if (source === 'ozon-pvz-returns') {
    const saved = returnProgress(source);
    const rows = new Map(saved?.rows.map(row => [String(row.id), row]));
    const cursors = new Set(saved?.continuation?.seen ?? [0]);
    const startedAt = saved?.continuation?.startedAt ?? Date.now();
    let lastId = saved?.continuation?.cursor ?? 0;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      let response: unknown;
      try { response = await request(ozon + '/v1/returns/list', keys, {
        filter: { visual_status_name: 'ArrivedAtReturnPlace' }, limit: 100, last_id: lastId,
      }); } catch (error) {
        if (!(error instanceof SyncDeferred) || !lastId) throw error;
        return continueReturns(rows, { source, cursor: lastId, seen: [...cursors], startedAt }, error);
      }
      const page = record(response);
      const items = list(page.returns);
      for (const item of items) {
        const id = str(item.id);
        if (!id) throw new Error('Ozon не передал номер возврата.');
        const product = record(item.product);
        const place = record(item.target_place);
        const storage = record(item.storage);
        rows.set(id, {
          id, article: str(product.offer_id), title: str(product.name), quantity: num(product.quantity),
          destination: [str(place.name), str(place.address)].filter(Boolean).join(' · '),
          date: str(storage.arrived_moment).slice(0, 10), paidFrom: str(storage.tariffication_start_date).slice(0, 10),
          deadline: str(storage.utilization_forecast_date).slice(0, 10),
        });
      }
      if (page.has_next !== true) {
        if (saved) syncContext.getStore()?.sourceTimes?.push(startedAt);
        return { rows: [...rows.values()] };
      }
      const nextId = Number(items.at(-1)?.id);
      if (!Number.isSafeInteger(nextId) || nextId <= 0 || cursors.has(nextId)) return { rows: [...rows.values()], more: true };
      cursors.add(nextId);
      lastId = nextId;
    }
    return continueReturns(rows, { source, cursor: lastId, seen: [...cursors], startedAt });
  }
  if (source === 'ozon-sellable-stock') {
    const context = syncContext.getStore();
    const saved = context?.inventoryProgress as Page | undefined;
    const progress = saved?.saleContinuation;
    const rows = new Map((progress ? saved!.rows : []).map(row => [String(row.article), row]));
    const seen = new Set(progress?.seen);
    const startedAt = progress?.startedAt ?? Date.now();
    let cursor = progress?.cursor ?? '';
    const pending = (): Page => ({ rows: [...rows.values()], more: true, saleContinuation: { cursor, seen: [...seen], startedAt } });
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      try {
        const result = record(record(await request(ozon + '/v3/product/list', keys, {
          limit: 1000, filter: { visibility: 'IN_SALE' }, ...(cursor ? { last_id: cursor } : {}),
        })).result);
        const items = list(result.items);
        for (const item of items) {
          const article = str(item.offer_id);
          if (!article) throw new Error('Ozon не передал артикул товара в продаже.');
          rows.set(article, { article });
        }
        const next = str(result.last_id);
        const total = num(result.total_items) ?? num(result.total);
        if ((total !== null && rows.size >= total) || !items.length || !next) {
          if (total !== null && rows.size < total) throw new Error('Ozon вернул неполный список товаров в продаже.');
          if (progress) context?.sourceTimes?.push(startedAt);
          return { rows: [...rows.values()] };
        }
        if (seen.has(next)) throw new Error('Ozon повторил курсор списка товаров в продаже.');
        seen.add(next);
        cursor = next;
      } catch (error) {
        if (error instanceof SyncDeferred && cursor) return pending();
        throw error;
      }
    }
    context?.deferredUntil.push(Date.now() + 5_000);
    return pending();
  }
  if (source === 'ozon-campaign-stock') {
    const context = syncContext.getStore();
    const saved = context?.inventoryProgress as Page | undefined;
    const progress = saved?.stockContinuation?.source === source ? saved.stockContinuation : undefined;
    const rows = new Map((progress ? saved!.rows : []).map(row=>[String(row.article),row]));
    const seen = new Set(progress?.seen);
    const startedAt = progress?.startedAt ?? Date.now();
    let cursor = progress?.cursor ?? '';
    const pending = (): Page => ({ rows:[...rows.values()], more:true, stockContinuation:{ source, cursor, seen:[...seen], startedAt, products:rows.size } });
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      let page: Json;
      try {
        page = record(await request(ozon + '/v4/product/info/stocks', keys, {
          limit: 1000, filter: { visibility: 'ALL' }, ...(cursor ? { cursor } : {}),
        }));
      } catch (error) {
        if (error instanceof SyncDeferred && cursor) return pending();
        throw error;
      }
      const items = list(page.items);
      for (const item of items) {
        const article = str(item.offer_id);
        if (!article) continue;
        const entries = list(item.stocks);
        const fbo = entries.filter(stock => str(stock.type).toLowerCase() === 'fbo');
        const skuIds = [...new Set(fbo.map(stock => str(stock.sku)).filter(isId))];
        const available = fbo.map(stock => {
          const present = num(stock.present), reserved = num(stock.reserved);
          return present === null || reserved === null ? null : Math.max(0, present - reserved);
        });
        rows.set(article, { article, sku: skuIds.length === 1 ? skuIds[0]! : null,
          available: available.some(value => value === null) || (!fbo.length && entries.some(stock => !str(stock.type))) ? null
            : available.reduce<number>((sum, value) => sum + (value ?? 0), 0) });
      }
      cursor = str(page.cursor);
      if (!cursor || items.length === 0 || (typeof page.total_items === 'number' && rows.size >= page.total_items)) {
        if (typeof page.total_items === 'number' && rows.size < page.total_items) throw new Error('Ozon вернул неполный список остатков.');
        if (progress) context?.sourceTimes?.push(startedAt);
        return { rows: [...rows.values()], more:false };
      }
      if (seen.has(cursor)) throw new Error('Ozon повторил курсор отчёта остатков.');
      seen.add(cursor);
    }
    context?.deferredUntil.push(Date.now()+5_000);
    return pending();
  }
  if (source === 'ozon-logistics') {
    const info = record(await request(ozon + '/v1/seller/ozon-logistics/info', keys, {}));
    if (typeof info.ozon_logistics_enabled !== 'boolean') throw new Error('Ozon не передал состояние подключения доставки.');
    const schemas = Array.isArray(info.available_schemas) ? info.available_schemas.filter(item => item === 'FBO' || item === 'FBS') : [];
    return { rows: [{ status: info.ozon_logistics_enabled ? 'Подключена' : 'Требуется подключение', scheme: schemas.join(', ') }] };
  }
  if (source === 'ozon-pickup-planning') {
    const payload = record(await request(ozon + '/v1/warehouse/fbs/pickup/planning/list', keys, {}));
    return { rows: list(record(payload.result).warehouses).map(row => ({
      id: str(row.warehouse_id), warehouse: str(row.warehouse_name), deadline: str(row.last_pickup_plan_date_at),
      status: row.is_pickup_planned === true ? 'Запланирован' : row.is_pickup_planned === false ? 'Не запланирован' : null,
      ready: row.has_postings_to_be_planned === true ? 'Есть' : row.has_postings_to_be_planned === false ? 'Нет' : null,
    })) };
  }
  if (source === 'ozon-pickup-history') {
    const statuses: Record<string, string> = { courier_called: 'Вызван продавцом', courier_cancelled: 'Вызов отменён',
      courier_assigned: 'Назначен Ozon', courier_not_assigned: 'Не назначен' };
    const context = syncContext.getStore();
    const saved = context?.inventoryProgress as Page | undefined;
    const progress = saved?.pickupContinuation;
    const key = (row: Row) => [row.id, row.date, row.status, row.updated].join(':');
    const rows = new Map((progress ? saved!.rows : []).map(row => [key(row), row]));
    const seen = new Set(progress?.seen);
    const startedAt = progress?.startedAt ?? Date.now();
    let cursor = progress?.cursor ?? '';
    const pending = (): Page => ({ rows: [...rows.values()], more: true, pickupContinuation: { cursor, seen: [...seen], startedAt } });
    for (let index = 0; index < 5; index++) {
      try {
        const payload = record(await request(ozon + '/v1/warehouse/fbs/pickup/history/list', keys, { limit: 100, ...(cursor && { cursor }) }));
        const result = record(payload.result);
        for (const row of list(result.history)) {
          const entry = { id: str(row.warehouse_id), warehouse: str(row.warehouse_name), date: str(row.planned_date),
            status: statuses[str(row.status)] ?? str(row.status), updated: str(row.updated_at) };
          rows.set(key(entry), entry);
        }
        cursor = str(result.cursor);
        if (!cursor) {
          context?.sourceTimes?.push(startedAt);
          return { rows: [...rows.values()] };
        }
        if (seen.has(cursor)) return { rows: [...rows.values()], more: true };
        seen.add(cursor);
      } catch (error) {
        if (!(error instanceof SyncDeferred)) throw error;
        return pending();
      }
    }
    context?.deferredUntil.push(Date.now() + 5000);
    return pending();
  }
  if (source === 'platform-stock' || source === 'seller-stock') return ozonWarehouseStock(keys, source);
  if (source === 'warehouses') {
    const page = record(await request(ozon + '/v2/warehouse/list', keys, { limit: 100 }));
    return { rows: list(page.warehouses).map(item => ({
      id: str(item.warehouse_id), warehouse: str(item.name), scheme: item.is_rfbs ? 'rFBS' : 'FBS',
      status: str(item.status), address: str(record(item.address_info).address),
    })), more: page.has_next === true };
  }
  if (source === 'supplies') {
    const page = record(await request(ozon + '/v3/supply-order/list', keys, {
      filter: { states: Object.keys(ozonSupplyStates) }, limit: 50, sort_by: 'ORDER_CREATION', sort_dir: 'DESC',
    }));
    if (!Array.isArray(page.order_ids)) throw new Error('Ozon не вернул список идентификаторов поставок.');
    const ids = page.order_ids.filter(isId).map(str);
    if (!ids.length) return { rows: [] };
    const result = record(await request(ozon + '/v3/supply-order/get', keys, { order_ids: ids }));
    return { rows: list(result.orders).map(item => ({
      id: str(item.order_number) || str(item.order_id), detailId: str(item.order_id), status: ozonSupplyStates[str(item.state)] ?? str(item.state),
      date: str(item.created_date), warehouse: str(record(item.dropoff_warehouse).name),
      destination: [...new Set((Array.isArray(item.supplies) ? list(item.supplies) : []).map(s => str(record(s.storage_warehouse).name)).filter(Boolean))].join(', '),
      deadline: str(item.data_filling_deadline_utc),
      stage: ['DATA_FILLING', 'READY_TO_SUPPLY', 'REPORTS_CONFIRMATION_AWAITING', 'REPORT_REJECTED'].includes(str(item.state)) ? 'action' : '',
    })), more: ids.length === 50 };
  }
  if (source !== 'removal-stock' && source !== 'removal-supply') throw new Error('Показатель склада Ozon недоступен.');
  const result = record(await request(ozon + '/v1/removal/' + (source === 'removal-stock' ? 'from-stock' : 'from-supply') + '/list',
    keys, { date_from: from, date_to: to, limit: 100 }));
  const items = list(result.returns_summary_report_rows);
  return { rows: items.map(item => ({
    id: str(item.return_id), article: str(item.offer_id), title: str(item.name), status: str(item.return_state),
    quantity: num(item.quantity_for_return), date: str(item.return_created_at), warehouse: str(item.clearing_warehouse_name),
    destination: str(item.destination_warehouse_name), price: num(item.preliminary_delivery_price) ?? str(item.preliminary_delivery_price),
  })), more: items.length === 100 };
}

async function ozonStockDetails(keys: Keys, source: StockContinuation['source'], items: Json[]): Promise<Row[]> {
  const rows: Row[] = [];
  if (source === 'platform-stock') {
    const skus = [...new Set(items.flatMap(item => list(item.stocks)).filter(stock => str(stock.type).toLowerCase() === 'fbo' && isId(stock.sku)).map(stock => str(stock.sku)))];
    for (let offset = 0; offset < skus.length; offset += 100) {
      const page = record(await request(ozon + '/v1/analytics/stocks', keys, { skus: skus.slice(offset, offset + 100) }));
      rows.push(...list(page.items).map(item => ({
        article: str(item.offer_id), title: str(item.name), sku: str(item.sku), warehouse: str(item.warehouse_name), region: str(item.cluster_name),
        warehouseId: str(item.warehouse_id), clusterId: str(item.cluster_id), available: num(item.available_stock_count),
        inTransit: num(item.inbound_replenishment), confirmedTransit: num(item.transit_stock_count), pendingSupply: num(item.requested_stock_count),
        forRemoval: num(item.outbound_returns_ready_to_ship), inactive: num(item.stock_not_being_sold),
        days: num(item.idc_cluster), demand: num(item.ads_cluster), turnover: str(item.turnover_grade_cluster),
      })));
    }
    return rows;
  }
  const offers = [...new Set(items.filter(item => list(item.stocks).some(stock => ['fbs', 'rfbs'].includes(str(stock.type).toLowerCase())))
    .map(item => str(item.offer_id)).filter(Boolean))];
  for (let offset = 0; offset < offers.length; offset += 100) {
    let cursor = '';
    const seen = new Set<string>();
    do {
      const page = record(await request(ozon + '/v2/product/info/stocks-by-warehouse/fbs', keys,
        { offer_id: offers.slice(offset, offset + 100), limit: 1000, ...(cursor && { cursor }) }));
      rows.push(...list(page.products).map(item => ({
        article: str(item.offer_id), warehouse: str(item.warehouse_name) || str(item.warehouse_id), warehouseId: str(item.warehouse_id),
        available: num(item.free_stock), reserved: num(item.reserved), present: num(item.present),
      })));
      if (page.has_next !== true) break;
      cursor = str(page.cursor);
      if (!cursor || seen.has(cursor) || seen.size >= 100) throw new Error('Ozon не передал следующую страницу остатков продавца.');
      seen.add(cursor);
    } while (cursor);
  }
  return rows;
}

async function ozonWarehouseStock(keys: Keys, source: StockContinuation['source']): Promise<Page> {
  const context = syncContext.getStore();
  const saved = context?.inventoryProgress as Page | undefined;
  const progress = saved?.stockContinuation?.source === source ? saved.stockContinuation : undefined;
  const keyOf = (row: Row) => JSON.stringify([row.article, row.sku, row.warehouseId || row.warehouse, row.clusterId]);
  const rows = new Map((progress ? saved!.rows : []).map(row => [keyOf(row), row]));
  const startedAt = progress?.startedAt ?? Date.now();
  let products = progress?.products ?? 0;
  let cursor = progress?.cursor ?? '';
  const seen = new Set(progress?.seen);
  const pending = (retry = false): Page => {
    context?.sourceTimes?.push(startedAt);
    if (retry) context?.deferredUntil.push(Date.now() + 5000);
    return { rows: [...rows.values()], more: true,
      stockContinuation: { source, cursor, seen: [...seen], startedAt, products } };
  };
  for (let batch = 0; batch < 5; batch++) {
    try {
      const page = record(await request(ozon + '/v4/product/info/stocks', keys,
        { limit: 1000, filter: { visibility: 'ALL' }, ...(cursor && { cursor }) }));
      const items = list(page.items);
      for (const row of await ozonStockDetails(keys, source, items)) rows.set(keyOf(row), row);
      products += items.length;
      const next = str(page.cursor);
      if (typeof page.total_items === 'number' && products >= page.total_items || (!next && typeof page.total_items !== 'number')) {
        context?.sourceTimes?.push(startedAt);
        return { rows: [...rows.values()] };
      }
      if (!next || !items.length || seen.has(next)) return { rows: [...rows.values()], more: true };
      cursor = next;
      seen.add(cursor);
    } catch (error) {
      if (!(error instanceof SyncDeferred)) throw error;
      return pending();
    }
  }
  return pending(true);
}

export function loadInventory(platform: 'ozon' | 'wildberries', keys: Keys, source: InventorySource, from: string, to: string) {
  return platform === 'ozon' ? ozonInventory(source, keys, from, to) : wbInventory(source, keys, to, from);
}

export const ozonPickupBarcodeUrl = ozon + '/v1/return/giveout/get-png';
export async function loadOzonPickupBarcode(keys: Keys, onLimit: (headers: Headers) => Promise<number>): Promise<string> {
  const response = await providerFetch(ozonPickupBarcodeUrl, {
    method: 'POST', body: '{}',
    signal: AbortSignal.timeout(25_000), redirect: 'error',
    headers: { 'Client-Id': keys.clientId ?? '', 'Api-Key': keys.apiKey, 'Content-Type': 'application/json' },
  });
  if (response.status === 429) throw new SyncDeferred(await onLimit(response.headers), 'provider');
  if (!response.ok) throw new Error([401, 403].includes(response.status)
    ? 'Ozon отклонил доступ к штрихкоду (HTTP ' + response.status + '). Проверьте права ключа на возвраты.'
    : 'Ozon не выдал штрихкод (HTTP ' + response.status + ').');
  const body = Buffer.from(await response.arrayBuffer());
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (body.length > 1_000_000) throw new Error('Ozon вернул слишком большой файл штрихкода.');
  const image = body.subarray(0, 8).equals(signature) ? body : Buffer.from(str(record(JSON.parse(body.toString())).file_content), 'base64');
  if (!image.subarray(0, 8).equals(signature)) throw new Error('Ozon не передал изображение штрихкода.');
  return image.toString('base64');
}

async function wbSupplyDetail(keys: Keys, id: string, preorder: boolean, source: SupplyDetailSource): Promise<Page> {
  const url = wbSupplies + '/' + id;
  const query = new URLSearchParams({ isPreorderID: String(preorder) });
  if (source === 'summary') {
    const item = record(await request(url + '?' + query, keys));
    if (typeof item.statusID !== 'number') throw new Error('ВБ не вернул данные поставки.');
    return { rows: [{
      id, status: wbSupplyStates[item.statusID - 1] ?? 'Статус уточняется',
      date: str(item.supplyDate), acceptedAt: str(item.factDate), warehouse: str(item.warehouseName),
      destination: str(item.actualWarehouseName), transit: str(item.transitWarehouseName),
      quantity: num(item.quantity), accepted: num(item.acceptedQuantity), available: num(item.readyForSaleQuantity),
      corrected: num(item.correctedQuantity), difference: num(item.discrepancies),
      rejection: str(item.rejectReason),
    }] };
  }
  if (source === 'items') {
    query.set('limit', '1000');
    const items = list(await request(url + '/goods?' + query, keys));
    return { more: items.length === 1000, rows: items.map(item => ({
      article: str(item.vendorCode) || str(item.nmID), nmId: str(item.nmID), size: str(item.techSize), barcode: str(item.barcode),
      quantity: num(item.quantity), accepted: num(item.acceptedQuantity), available: num(item.readyForSaleQuantity),
    })) };
  }
  if (source === 'packages') return { rows: list(await request(url + '/package', keys)).map(box => ({
    code: str(box.packageCode), quantity: num(box.quantity),
  })) };
  const batches = list(await request('https://supplies-api.wildberries.ru/api/supplies/v1/discrepancies/' + id, keys));
  return { rows: batches.flatMap(batch => list(batch.items).map(item => ({
    code: str(batch.packageCode), article: str(item.declaredSku), actualSku: str(item.actualSku),
    quantity: num(item.declaredAmount), accepted: num(item.actualAmount), difference: num(item.discrepancyQuantity),
    reason: ({ surplus: 'Излишек', shortage: 'Недостача', 're-sorting': 'Пересорт' } as Record<string, string>)[str(item.discrepancyType)] ?? 'Расхождение',
  }))) };
}

async function ozonSupplyDetail(keys: Keys, id: string, source: SupplyDetailSource): Promise<Page> {
  const data = record(await request(ozon + '/v3/supply-order/get', keys, { order_ids: [id] }));
  const order = list(data.orders).find(item => str(item.order_id) === id);
  if (!order) throw new Error('Ozon не вернул выбранную поставку.');
  const supplies = list(order.supplies);
  if (source === 'summary') {
    const slot = record(record(order.timeslot).timeslot);
    return { rows: [{
      id: str(order.order_number) || id, status: ozonSupplyStates[str(order.state)] ?? str(order.state),
      date: str(order.created_date), warehouse: str(record(order.dropoff_warehouse).name),
      destination: [...new Set(supplies.map(supply => str(record(supply.storage_warehouse).name)).filter(Boolean))].join(', '),
      deadline: str(order.data_filling_deadline_utc), slot: [slot.from, slot.to].map(str).filter(Boolean).join(' — '),
    }] };
  }
  const bundles = new Map<string, string>();
  for (const supply of supplies) {
    const bundle = str(supply.bundle_id);
    if (bundle) bundles.set(bundle, str(record(supply.storage_warehouse).name));
  }
  const rows: Row[] = [];
  let more = bundles.size > 10;
  for (const [bundleId, warehouse] of [...bundles].slice(0, 10)) {
    try {
      const page = record(await request(ozon + '/v1/supply-order/bundle', keys, {
        bundle_ids: [bundleId], limit: 100, is_asc: true, sort_field: 'SKU',
      }));
      more ||= page.has_next === true;
      for (const item of list(page.items)) rows.push({
        article: str(item.offer_id) || str(item.sku), title: str(item.name), warehouse,
        barcode: str(item.barcode), quantity: num(item.quantity), inPackage: num(item.quant),
      });
    } catch (error) {
      if (!(error instanceof SyncDeferred) || !rows.length) throw error;
      return { rows, more: true };
    }
  }
  return { rows, more };
}

export function loadSupplyDetail(platform: 'ozon' | 'wildberries', keys: Keys, id: string, preorder: boolean, source: SupplyDetailSource) {
  return platform === 'ozon' ? ozonSupplyDetail(keys, id, source) : wbSupplyDetail(keys, id, preorder, source);
}
