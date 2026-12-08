import { providerFetch } from './sync-context.ts';
import { moscowDate } from './dashboard-layout.ts';

type Json = Record<string, unknown>;
type Platform = 'ozon' | 'wildberries';
type Credentials = { apiKey: string; clientId?: string };
type Source = 'ВБ' | 'Лента ВБ' | 'Ozon FBO' | 'Ozon FBS' | 'Возвраты Ozon';

export type OrderLine = {
  id: string;
  orderNumber: string;
  date: string;
  orderedAt?: string;
  wbItemId?: string;
  ozonSku?: string;
  ozonOrderNumber?: string;
  source: Source;
  sku: string;
  name: string;
  units: number;
  amount: number | null;
  location: string;
  status: string;
  category: 'order' | 'cancelled' | 'refusal' | 'return';
  reason: string;
};

export type OrderSource = { source: Source; lines: OrderLine[]; error?: string };
const record = (value: unknown): Json => value !== null && typeof value === 'object' ? value as Json : {};
const rows = (value: unknown): Json[] => Array.isArray(value) ? value.map(record) : [];
const str = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const num = (value: unknown) => str(value).trim() && Number.isFinite(Number(value)) ? Number(value) : null;

function pick(input: Json, keys: string[]): Json {
  return Object.fromEntries(keys.filter(key => key in input).map(key => [key, input[key]]));
}

// Store only the fields required for sales reporting.
export function safeOrderPage(path: string, value: unknown): unknown {
  if (path === '/api/analytics/v1/order-feed') {
    const input = record(record(value).data);
    if (!Array.isArray(input.orders)) return {};
    return { data: {
      ...pick(input, ['currency', 'snapshotTime']),
      orders: rows(input.orders).map(item => pick(item, ['srid', 'createdAt', 'updatedAt', 'status', 'cancelType', 'nmId', 'destinationDistrict', 'sellerPrice'])),
    } };
  }
  if (path === '/api/v1/supplier/orders') {
    if (!Array.isArray(value)) return {};
    return rows(value).map(item => pick(item, ['srid', 'date', 'lastChangeDate', 'nmId', 'supplierArticle', 'subject', 'priceWithDisc', 'regionName', 'oblastOkrugName', 'countryName', 'isCancel']));
  }
  const input = record(value);
  if (path === '/v1/returns/list') {
    if (!Array.isArray(input.returns)) return {};
    return {
      has_next: input.has_next,
      returns: rows(input.returns).map(item => ({
        ...pick(item, ['id', 'posting_number', 'order_number', 'return_reason_name']),
        product: pick(record(item.product), ['offer_id', 'sku', 'name', 'quantity']),
        date: record(item.logistic).return_date,
        status: record(record(item.visual).status).display_name,
      })),
    };
  }
  if (!Array.isArray(input.postings)) return {};
  return {
    ...pick(input, ['cursor', 'has_next']),
    postings: rows(input.postings).map(item => ({
      ...pick(item, ['posting_number', 'order_number', 'created_at', 'in_process_at', 'status']),
      cancellation: pick(record(item.cancellation), ['cancel_reason', 'reason_name']),
      location: record(item.financial_data).cluster_to || record(item.analytics_data).region || record(item.analytics_data).city,
      products: rows(item.products).map(product => pick(product, ['offer_id', 'sku', 'name', 'quantity', 'price'])),
    })),
  };
}

type WbOrderStatus = { id: string; date: string; changed: string; status: string; reason: string; sku: string; location: string };
const wbCancelReasons: Record<string, string> = {
  app: 'Отказ до получения', receipt: 'Отказ при получении',
  expire: 'Истёк срок хранения в ПВЗ', other: 'Техническая отмена',
};

export function wbOrderFeedWindow(now = Date.now()) {
  const today = moscowDate(now);
  return { from: new Date(Date.parse(today) - 30 * 86400000).toISOString().slice(0, 10), to: today };
}

export async function loadWbOrderFeed(credentials: Credentials, from: string, to: string) {
  const path = '/api/analytics/v1/order-feed';
  const limit = 5000;
  const statuses = new Map<string, WbOrderStatus>();
  let snapshotTime = '';
  for (let offset = 0; offset < limit * 60; offset += limit) {
    const response = record(record(await getJson('https://seller-analytics-api.wildberries.ru' + path, credentials, {
      selectedPeriod: { start: from + 'T00:00:00+03:00', ...(to < wbOrderFeedWindow().to ? { end: to + 'T23:59:59+03:00' } : {}) },
      pagination: { offset, limit, ...(snapshotTime ? { snapshotTime } : {}) },
    })).data);
    if (!Array.isArray(response.orders)) throw new Error('ВБ: неожиданный ответ ленты заказов.');
    const items = rows(response.orders);
    for (const item of items) {
      const id = str(item.srid), status = str(item.status);
      if (!id || !['created', 'buyout', 'cancel', 'return', 'returnDefective'].includes(status)) continue;
      const reason = status === 'cancel' && Object.hasOwn(wbCancelReasons, str(item.cancelType)) ? wbCancelReasons[str(item.cancelType)]
        : status === 'returnDefective' ? 'Возврат по браку' : '';
      statuses.set(id, { id, status, reason, date: str(item.createdAt).slice(0, 10), changed: str(item.updatedAt).slice(0, 10),
        sku: str(item.nmId), location: str(item.destinationDistrict) });
    }
    if (items.length < limit) return { statuses: [...statuses.values()] };
    const next = str(response.snapshotTime);
    if (!next || (snapshotTime && next !== snapshotTime)) break;
    snapshotTime = next;
  }
  throw new Error('ВБ: ленту заказов не удалось загрузить полностью.');
}

export function applyWbOrderFeed(sources: OrderSource[], feed: WbOrderStatus[], articles: Map<string, string>, from: string, to: string): OrderSource[] {
  const orders = new Map(sources.flatMap(source => source.lines.map(line => [line.id, line] as const)));
  const statuses = new Map(feed.map(item => [item.id, item]));
  const matched = sources.map(source => ({ ...source, lines: source.lines.map(line => {
    const item = statuses.get(line.id);
    if (!item) return line;
    if (item.status === 'cancel') {
      const refusal = item.reason === wbCancelReasons.receipt || item.reason === wbCancelReasons.expire;
      return { ...line, status: refusal ? 'wb_refusal' : 'cancelled', category: refusal ? 'refusal' as const : 'cancelled' as const, reason: item.reason };
    }
    return { ...line, status: item.status === 'created' ? 'wb_created' : item.status === 'buyout' ? 'wb_buyout' : 'wb_return' };
  }) }));
  const returns = feed.flatMap((item): OrderLine[] => {
    if (!['return', 'returnDefective'].includes(item.status) || item.changed < from || item.changed > to) return [];
    const original = orders.get(item.id);
    return [{ id: item.id, orderNumber: item.id, date: item.changed, source: 'Лента ВБ',
      sku: original?.sku ?? articles.get(item.sku) ?? '', name: original?.name ?? '',
      units: 1, amount: null, location: original?.location ?? item.location, status: 'wb_return', category: 'return', reason: item.reason }];
  });
  return [...matched, { source: 'Лента ВБ', lines: returns }];
}

async function getJson(url: string, credentials: Credentials, body?: object): Promise<unknown> {
  const headers: Record<string, string> = credentials.clientId
    ? { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' }
    : { Authorization: credentials.apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const response = await providerFetch(url, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`Площадка отклонила запрос (HTTP ${response.status}).`);
  return response.json();
}

async function wbOrders(credentials: Credentials, from: string, to: string): Promise<OrderLine[]> {
  const path = '/api/v1/supplier/orders';
  const result = new Map<string, OrderLine>();
  let dateFrom = from;
  for (let page = 0; page < 80; page++) {
    const raw = await getJson('https://statistics-api.wildberries.ru' + path + '?' + new URLSearchParams({ dateFrom, flag: '0' }), credentials);
    if (!Array.isArray(raw)) throw new Error('ВБ вернул неожиданный ответ на список заказов.');
    const items = rows(safeOrderPage(path, raw));
    for (const item of items) {
      const id = str(item.srid);
      const date = str(item.date).slice(0, 10);
      if (!id || !date || date < from || date > to) continue;
      const region = str(item.regionName).trim();
      const district = str(item.oblastOkrugName).trim();
      const country = str(item.countryName).trim();
      const location = region || (district ? "Округ: " + district : country ? "Страна: " + country : "");
      result.set(id, {
        id, orderNumber: id, date, source: 'ВБ', sku: str(item.supplierArticle), name: str(item.subject),
        orderedAt: str(item.date), wbItemId: str(item.nmId),
        units: 1, amount: num(item.priceWithDisc), location,
        status: item.isCancel === true ? 'Отменён' : 'Заказан',
        category: item.isCancel === true ? 'cancelled' : 'order', reason: '',
      });
    }
    if (items.length < 80_000) return [...result.values()];
    const next = str(items.at(-1)?.lastChangeDate);
    if (!next || next === dateFrom) break;
    dateFrom = next;
  }
  throw new Error('Список заказов ВБ не удалось загрузить полностью.');
}

async function ozonOrders(credentials: Credentials, path: string, source: Source, from: string, to: string, byHour: boolean, moscow: boolean): Promise<OrderLine[]> {
  const offset = moscow ? '+03:00' : '+05:00';
  const filter = {
    since: new Date(from + 'T00:00:00' + offset).toISOString(),
    to: new Date(to + 'T23:59:59.999' + offset).toISOString(),
  };
  const result = new Map<string, OrderLine>();
  let cursor = '';
  for (let page = 0; page < 80; page++) {
    const payload = record(await getJson('https://api-seller.ozon.ru' + path, credentials, {
      filter, cursor, limit: 100, sort_dir: 'ASC',
      ...(byHour ? {} : { with: { analytics_data: true, financial_data: true } }),
    }));
    if (!Array.isArray(payload.postings)) throw new Error('Ozon вернул неожиданный ответ на список отправлений.');
    for (const item of rows(payload.postings)) {
      const number = str(item.posting_number);
      const orderedAt = str(source === 'Ozon FBO' ? item.created_at : item.in_process_at);
      const fallbackTime = str(item.in_process_at || item.created_at);
      const stamp = Date.parse(byHour || moscow ? orderedAt || fallbackTime : fallbackTime);
      if (!number || !Number.isFinite(stamp)) continue;
      const date = moscow ? moscowDate(stamp) : new Date(stamp + 5 * 3600_000).toISOString().slice(0, 10);
      if (date < from || date > to) continue;
      const cancelled = str(item.status) === 'cancelled';
      for (const [index, product] of rows(item.products).entries()) {
        const units = num(product.quantity);
        if (units === null || units <= 0) continue;
        const price = record(product.price);
        const unitPrice = (price.currency && price.currency !== 'RUB') ? null : num(price.amount ?? product.price);
        const id = number + ':' + index;
        result.set(id, {
          id, orderNumber: number, date, source, sku: str(product.offer_id || product.sku),
          ozonSku: str(product.sku), ozonOrderNumber: str(item.order_number) || undefined, orderedAt: orderedAt || fallbackTime,
          name: str(product.name), units, amount: unitPrice === null ? null : unitPrice * units,
          location: str(item.location), status: str(item.status), category: cancelled ? 'cancelled' : 'order',
          reason: str(record(item.cancellation).cancel_reason || record(item.cancellation).reason_name),
        });
      }
    }
    if (payload.has_next === false) return [...result.values()];
    const next = str(payload.cursor);
    if (!next || next === cursor) break;
    cursor = next;
  }
  throw new Error('Список отправлений Ozon не удалось загрузить полностью.');
}

async function ozonReturns(credentials: Credentials, from: string, to: string, moscow: boolean): Promise<OrderLine[]> {
  const result = new Map<string, OrderLine>();
  const offset = moscow ? '+03:00' : '+05:00';
  let lastId = 0;
  for (let page = 0; page < 80; page++) {
    const payload = record(await getJson('https://api-seller.ozon.ru/v1/returns/list', credentials, {
      filter: { logistic_return_date: {
        time_from: new Date(from + 'T00:00:00' + offset).toISOString(),
        time_to: new Date(to + 'T23:59:59.999' + offset).toISOString(),
      } }, limit: 500, last_id: lastId,
    }));
    if (!Array.isArray(payload.returns)) throw new Error('Ozon вернул неожиданный ответ на список возвратов.');
    const items = rows(payload.returns);
    for (const item of items) {
      const id = str(item.id);
      const stamp = Date.parse(str(item.date ?? record(item.logistic).return_date));
      if (!id || !Number.isFinite(stamp)) continue;
      const date = moscow ? moscowDate(stamp) : new Date(stamp + 5 * 3600_000).toISOString().slice(0, 10);
      const product = record(item.product);
      const units = num(product.quantity);
      if (date < from || date > to || units === null || units <= 0) continue;
      result.set(id, {
        id, orderNumber: str(item.posting_number || item.order_number), date, source: 'Возвраты Ozon',
        sku: str(product.offer_id || product.sku), name: str(product.name), units, amount: null,
        location: '', status: str(item.status ?? record(record(item.visual).status).display_name),
        category: 'return', reason: str(item.return_reason_name),
      });
    }
    if (payload.has_next === false) return [...result.values()];
    const next = num(items.at(-1)?.id);
    if (next === null || !Number.isSafeInteger(next) || next === lastId) break;
    lastId = next;
  }
  throw new Error('Список возвратов Ozon не удалось загрузить полностью.');
}

export function moscowOrderDate(line: OrderLine) {
  const stamp = line.orderedAt ? Date.parse(line.orderedAt) : NaN;
  return Number.isFinite(stamp) ? moscowDate(stamp) : line.date;
}

export function orderUnitsByDay(sources: OrderSource[], platform: Platform, from: string, to: string,
  match: (line: OrderLine) => boolean = () => true, moscow = false) {
  const expected: Source[] = platform === 'ozon' ? ['Ozon FBO', 'Ozon FBS'] : ['ВБ'];
  const verified = sources.filter(source => expected.includes(source.source) && !source.error);
  const complete = expected.every(source => verified.some(entry => entry.source === source));
  const totals = new Map<string, { units: number; amount: number | null }>();
  const seen = new Set<string>();
  for (const { lines } of verified) for (const line of lines) {
    const key = line.source + ':' + line.id;
    const date = moscow && platform === 'ozon' ? moscowOrderDate(line) : line.date;
    if (line.category !== 'order' || date < from || date > to || seen.has(key) || !match(line)) continue;
    seen.add(key);
    const value = totals.get(date) ?? { units: 0, amount: 0 };
    value.units += line.units;
    value.amount = line.amount === null || value.amount === null ? null : value.amount + line.amount;
    totals.set(date, value);
  }
  return { totals, complete };
}

export async function loadMarketplaceOrders(platform: Platform, credentials: Credentials, from: string, to: string, byHour = false, postingsOnly = false, moscow = false) {
  const tasks: [Source, Promise<OrderLine[]>][] = platform === 'wildberries'
    ? [['ВБ', wbOrders(credentials, from, to)]]
    : [
      ['Ozon FBO', ozonOrders(credentials, '/v3/posting/fbo/list', 'Ozon FBO', from, to, byHour, moscow)],
      ['Ozon FBS', ozonOrders(credentials, '/v4/posting/fbs/list', 'Ozon FBS', from, to, byHour, moscow)],
    ];
  if (platform === 'ozon' && !byHour && !postingsOnly) tasks.push(['Возвраты Ozon', ozonReturns(credentials, from, to, moscow)]);
  const sources = await Promise.all(tasks.map(async ([source, load]): Promise<OrderSource> => {
    try { return { source, lines: await load }; }
    catch (error) { return { source, lines: [], error: error instanceof Error ? error.message : 'Источник недоступен.' }; }
  }));
  return { sources };
}
