import { providerFetch } from './sync-context';

type Json = Record<string, unknown>;
type Platform = 'ozon' | 'wildberries';
type Credentials = { apiKey: string; clientId?: string };
type Source = 'ВБ' | 'Ozon FBO' | 'Ozon FBS' | 'Возвраты Ozon';

export type OrderLine = {
  id: string;
  orderNumber: string;
  date: string;
  source: Source;
  sku: string;
  name: string;
  units: number;
  amount: number | null;
  location: string;
  status: string;
  category: 'order' | 'cancelled' | 'return';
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
  if (path === '/api/v1/supplier/orders') {
    if (!Array.isArray(value)) return {};
    return rows(value).map(item => pick(item, ['srid', 'date', 'lastChangeDate', 'supplierArticle', 'subject', 'priceWithDisc', 'regionName', 'isCancel']));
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

async function getJson(url: string, credentials: Credentials, body?: object): Promise<unknown> {
  const headers: Record<string, string> = credentials.clientId
    ? { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' }
    : { Authorization: credentials.apiKey };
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
      result.set(id, {
        id, orderNumber: id, date, source: 'ВБ', sku: str(item.supplierArticle), name: str(item.subject),
        units: 1, amount: num(item.priceWithDisc), location: str(item.regionName),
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

async function ozonOrders(credentials: Credentials, path: string, source: Source, from: string, to: string): Promise<OrderLine[]> {
  const filter = {
    since: new Date(from + 'T00:00:00+05:00').toISOString(),
    to: new Date(to + 'T23:59:59.999+05:00').toISOString(),
  };
  const result = new Map<string, OrderLine>();
  let cursor = '';
  for (let page = 0; page < 80; page++) {
    const payload = record(await getJson('https://api-seller.ozon.ru' + path, credentials, {
      filter, cursor, limit: 100, sort_dir: source === 'Ozon FBO' ? 'ASC' : 'asc',
      with: { analytics_data: true, financial_data: true },
    }));
    if (!Array.isArray(payload.postings)) throw new Error('Ozon вернул неожиданный ответ на список отправлений.');
    for (const item of rows(payload.postings)) {
      const number = str(item.posting_number);
      const stamp = Date.parse(str(item.in_process_at || item.created_at));
      if (!number || !Number.isFinite(stamp)) continue;
      const date = new Date(stamp + 5 * 3600_000).toISOString().slice(0, 10);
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

async function ozonReturns(credentials: Credentials, from: string, to: string): Promise<OrderLine[]> {
  const result = new Map<string, OrderLine>();
  let lastId = 0;
  for (let page = 0; page < 80; page++) {
    const payload = record(await getJson('https://api-seller.ozon.ru/v1/returns/list', credentials, {
      filter: { logistic_return_date: {
        time_from: new Date(from + 'T00:00:00+05:00').toISOString(),
        time_to: new Date(to + 'T23:59:59.999+05:00').toISOString(),
      } }, limit: 500, last_id: lastId,
    }));
    if (!Array.isArray(payload.returns)) throw new Error('Ozon вернул неожиданный ответ на список возвратов.');
    const items = rows(payload.returns);
    for (const item of items) {
      const id = str(item.id);
      const stamp = Date.parse(str(item.date ?? record(item.logistic).return_date));
      if (!id || !Number.isFinite(stamp)) continue;
      const date = new Date(stamp + 5 * 3600_000).toISOString().slice(0, 10);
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

export async function loadMarketplaceOrders(platform: Platform, credentials: Credentials, from: string, to: string) {
  const tasks: [Source, Promise<OrderLine[]>][] = platform === 'wildberries'
    ? [['ВБ', wbOrders(credentials, from, to)]]
    : [
      ['Ozon FBO', ozonOrders(credentials, '/v3/posting/fbo/list', 'Ozon FBO', from, to)],
      ['Ozon FBS', ozonOrders(credentials, '/v4/posting/fbs/list', 'Ozon FBS', from, to)],
      ['Возвраты Ozon', ozonReturns(credentials, from, to)],
    ];
  const sources = await Promise.all(tasks.map(async ([source, load]): Promise<OrderSource> => {
    try { return { source, lines: await load }; }
    catch (error) { return { source, lines: [], error: error instanceof Error ? error.message : 'Источник недоступен.' }; }
  }));
  return { sources };
}
