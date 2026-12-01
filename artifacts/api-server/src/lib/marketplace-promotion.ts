import { createHash } from 'node:crypto';
import { providerFetch, retryAtFromHeaders, SyncDeferred, SyncRejected, syncContext } from './sync-context';
import { parsePerformanceCredentials, type OzonStoreCredentials } from './ozon-performance';

type Json = Record<string, unknown>;
export type Campaign = {
  id: string; name: string; type: string; status: string; settings: Array<{ name: string; value: string }>;
  searchItems?: number[];
};
export type CampaignDay = { id: string; date: string; orders: number | null; expense: number | null; orderAmount: number | null; placement?: string; views?: number | null; clicks?: number | null };
export type SearchTerm = { text: string; views: number | null; clicks: number | null; buyers: number | null; orders: number | null };
export type Action = { id: string; name: string; type: string; from: string; to: string; eligible: number | null; participating: number | null };
export type MarketingData = { campaigns: Campaign[]; days: CampaignDay[]; actions: Action[]; errors: string[]; campaignReportVersion?: number };
export type ActionProduct = { id: string; inAction: boolean; price: number | null; limit: number | null };

const record = (value: unknown): Json => value !== null && typeof value === 'object' ? value as Json : {};
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const number = (value: unknown): number | null => {
  const valueText = text(value).trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
  return valueText && Number.isFinite(Number(valueText)) ? Number(valueText) : null;
};

async function request(url: string, headers: Record<string, string>): Promise<Response> {
  const result = await providerFetch(url, { headers, signal: AbortSignal.timeout(25_000), redirect: 'error' });
  if (!result.ok) throw new Error(`Площадка отклонила запрос (HTTP ${result.status}). Проверьте доступ API.`);
  return result;
}

const bearer = new Map<string, { token: string; expires: number }>();
async function performanceHeaders(credentials: OzonStoreCredentials) {
  const input = parsePerformanceCredentials(credentials.performance);
  if (!input) throw new Error('Подключите Ozon Performance API в настройках магазина.');
  const key = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  let entry = bearer.get(key);
  if (!entry || entry.expires <= Date.now()) {
    const response = await fetch('https://api-performance.ozon.ru/api/client/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: input.clientId, client_secret: input.clientSecret, grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(15_000), redirect: 'error',
    });
    if (response.status === 429) throw new SyncDeferred(retryAtFromHeaders(response.headers, Date.now(), 60_000), 'provider', 'Ozon Performance API ограничил запросы.');
    if (response.status === 401 || response.status === 403) throw new SyncRejected(response.status);
    if (!response.ok) throw new Error('Performance API не подтвердил ключ магазина.');
    const body = record(await response.json());
    const token = text(body.access_token);
    if (!token) throw new Error('Ozon Performance API не вернул токен.');
    entry = { token, expires: Date.now() + Math.max(1_000, (number(body.expires_in) ?? 60) * 1000 - 15_000) };
    for (const [id, item] of bearer) if (item.expires <= Date.now()) bearer.delete(id);
    bearer.set(key, entry);
  }
  return { Authorization: `Bearer ${entry.token}` };
}

async function wbCampaigns(apiKey: string) {
  const result = new Map<string, Campaign>();
  let next = '';
  for (let page = 0; page < 60; page++) {
    const response = await request('https://advert-api.wildberries.ru/api/advert/v3/adverts?' + new URLSearchParams(next ? { next } : {}), { Authorization: apiKey });
    const data = record(await response.json());
    if (!Array.isArray(data.adverts)) throw new Error('ВБ не вернул список кампаний.');
    for (const row of list(data.adverts)) {
      const info = record(row.settings), id = text(row.advertId);
      if (!id) continue;
      const type = text(info.paymentType) === 'cpc' ? 'Оплата за клики' : text(info.paymentType) === 'cpm' ? 'Оплата за показы' : text(info.paymentType);
      const times = record(row.timestamps);
      result.set(id, {
        id, name: text(info.name) || 'Кампания ' + id, status: text(row.status), type,
        searchItems: list(row.nms).map(item => Number(item.nmId ?? item.nm_id)).filter(id => Number.isSafeInteger(id) && id > 0),
        settings: [
          { name: 'Тип оплаты', value: type },
          { name: 'Зоны показов', value: Array.isArray(info.placements) ? info.placements.map(text).join(', ') : '' },
          { name: 'Товаров в кампании', value: String(list(row.nms).length) },
          { name: 'Начало', value: text(times.started) }, { name: 'Окончание', value: text(times.ended) },
        ],
      });
    }
    const cursor = text(data.next);
    if (!cursor) return [...result.values()];
    if (cursor === next) break;
    next = cursor;
  }
  throw new Error('ВБ не вернул полный список кампаний.');
}

async function wbDays(apiKey: string, campaigns: Campaign[], from: string, to: string) {
  const ids = campaigns.filter(campaign => ['7', '9', '11'].includes(campaign.status)).map(campaign => campaign.id);
  const days: CampaignDay[] = [];
  for (let offset = 0; offset < ids.length; offset += 50) {
    const query = new URLSearchParams({ advertIds: ids.slice(offset, offset + 50).join(','), beginDate: from, endDate: to });
    const response = await request('https://advert-api.wildberries.ru/api/advert/v4/fullstats?' + query, { Authorization: apiKey });
    if (response.status === 204) continue;
    const data = record(await response.json());
    if (!Array.isArray(data.rows)) throw new Error('ВБ не вернул дневную статистику кампаний.');
    for (const item of list(data.rows)) {
      const date = text(item.date).slice(0, 10), id = text(item.advertId);
      if (!id || !date) continue;
      const rub = !item.currency || item.currency === 'RUB';
      days.push({ id, date, orders: number(item.orders), expense: rub ? number(item.sum) : null, orderAmount: rub ? number(item.sumPrice) : null, placement: text(item.placement), views: number(item.views), clicks: number(item.clicks) });
    }
  }
  return days;
}

async function wbActions(apiKey: string, from: string, to: string) {
  const actions: Action[] = [];
  for (let offset = 0; offset < 10_000; offset += 100) {
    const query = new URLSearchParams({ startDateTime: from + 'T00:00:00+03:00', endDateTime: to + 'T23:59:59+03:00', allPromo: 'true', limit: '100', offset: String(offset) });
    const response = await request('https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions?' + query, { Authorization: apiKey });
    const data = record(record(await response.json()).data);
    if (!Array.isArray(data.promotions)) throw new Error('ВБ не вернул календарь акций.');
    const items = list(data.promotions);
    for (const item of items) {
      const id = text(item.id);
      if (id) actions.push({ id, name: text(item.name), type: text(item.type), from: text(item.startDateTime), to: text(item.endDateTime), eligible: null, participating: null });
    }
    if (items.length < 100) return actions;
  }
  throw new Error('ВБ не вернул полный календарь акций.');
}

async function ozonCampaigns(headers: Record<string, string>) {
  const result = new Map<string, Campaign>();
  for (let page = 1; page <= 60; page++) {
    const response = await request('https://api-performance.ozon.ru/api/client/campaign?' + new URLSearchParams({ page: String(page), pageSize: '100' }), headers);
    const data = record(await response.json());
    if (!Array.isArray(data.list)) throw new Error('Ozon не вернул список кампаний.');
    const items = list(data.list);
    for (const row of items) {
      const id = text(row.id);
      if (!id) continue;
      result.set(id, {
        id, name: text(row.title) || 'Кампания ' + id, status: text(row.state), type: text(row.advObjectType || row.paymentType),
        settings: [
          { name: 'Тип оплаты', value: text(row.paymentType) },
          { name: 'Начало', value: text(row.fromDate) }, { name: 'Окончание', value: text(row.toDate) },
          { name: 'Зоны показов', value: Array.isArray(row.placement) ? row.placement.map(text).join(', ') : '' },
        ],
      });
    }
    if (items.length < 100) return [...result.values()];
  }
  throw new Error('Ozon не вернул полный список кампаний.');
}

function csvCells(line: string, separator: string) {
  const cells: string[] = [];
  let current = '', quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"' && quoted && line[index + 1] === '"') { current += '"'; index++; }
    else if (char === '"') quoted = !quoted;
    else if (char === separator && !quoted) { cells.push(current.trim()); current = ''; }
    else current += char;
  }
  return [...cells, current.trim()];
}

export function parseOzonCampaignDays(csv: string): CampaignDay[] {
  const [header, ...lines] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  if (!header) throw new Error('Ozon не вернул статистику кампаний.');
  const separator = header.includes(';') ? ';' : header.includes('\t') ? '\t' : ',';
  const titles = csvCells(header, separator).map(cell => cell.toLocaleLowerCase('ru'));
  const id = titles.findIndex(cell => /^(id|идентификатор)( кампании)?$/.test(cell));
  const day = titles.findIndex(cell => cell === 'дата');
  const expense = titles.findIndex(cell => /^расход/.test(cell));
  const orders = titles.findIndex(cell => /заказы.*(шт|штук)/.test(cell));
  const total = titles.findIndex(cell => /заказы.*(₽|руб)/.test(cell));
  const views = titles.findIndex(cell => cell === 'показы');
  const clicks = titles.findIndex(cell => cell === 'клики');
  if (id < 0 || day < 0 || [expense, orders, views, clicks].every(index => index < 0)) {
    throw new Error('Ozon вернул неизвестный формат отчёта по кампаниям.');
  }
  return lines.flatMap(line => {
    const cells = csvCells(line, separator);
    const date = cells[day]?.replace(/^(\d{2})\.(\d{2})\.(\d{4})$/, '$3-$2-$1');
    return cells[id] && /^\d{4}-\d{2}-\d{2}$/.test(date ?? '')
      ? [{ id: cells[id], date, orders: number(cells[orders]), expense: number(cells[expense]), orderAmount: number(cells[total]),
          views: number(cells[views]), clicks: number(cells[clicks]) }] : [];
  });
}

async function ozonDays(headers: Record<string, string>, from: string, to: string) {
  const response = await request('https://api-performance.ozon.ru/api/client/statistics/daily?' + new URLSearchParams({ dateFrom: from, dateTo: to }), headers);
  return parseOzonCampaignDays(await response.text());
}

export async function loadWbSearchTerms(apiKey: string, from: string, to: string) {
  const campaigns = await wbCampaigns(apiKey);
  const items = campaigns.filter(campaign => ['7', '9', '11'].includes(campaign.status))
    .flatMap(campaign => [...new Set(campaign.searchItems)].map(nmId => ({ advertId: Number(campaign.id), nmId })))
    .filter(item => Number.isSafeInteger(item.advertId) && item.advertId > 0)
    .sort((a, b) => a.advertId - b.advertId || a.nmId - b.nmId);
  const terms = new Map<string, SearchTerm>();
  let partial = false;
  for (let offset = 0; offset < items.length; offset += 100) {
    const response = await providerFetch('https://advert-api.wildberries.ru/adv/v1/normquery/stats', {
      method: 'POST', headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to, items: items.slice(offset, offset + 100) }),
    }).catch(error => {
      if (offset && error instanceof SyncDeferred) return null;
      throw error;
    });
    if (!response) { partial = true; break; }
    if (response.status === 204) continue;
    if (!response.ok) throw new SyncRejected(response.status);
    const data = record(await response.json());
    if (!Array.isArray(data.items)) throw new Error('ВБ: в ответе нет статистики по поисковым кластерам.');
    for (const item of list(data.items)) for (const day of list(item.dailyStats)) {
      const stat = record(day.stat);
      const phrase = text(stat.normQuery).trim();
      if (!phrase) continue;
      const prior = terms.get(phrase);
      const sum = (field: 'views' | 'clicks' | 'orders') => {
        const value = number(stat[field]);
        return value === null || prior?.[field] === null ? null : (prior?.[field] ?? 0) + value;
      };
      terms.set(phrase, { text: phrase, views: sum('views'), clicks: sum('clicks'), orders: sum('orders'), buyers: null });
    }
  }
  return { terms: [...terms.values()].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, 15), partial, from, to };
}

export async function loadOzonSearchTerms(credentials: OzonStoreCredentials, sku: string, from: string, to: string) {
  const response = await providerFetch('https://api-seller.ozon.ru/v1/analytics/product-queries/details', {
    method: 'POST', headers: { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ skus: [sku], date_from: from + 'T00:00:00Z', date_to: to + 'T23:59:59Z',
      page: 0, page_size: 15, limit_by_sku: 15, sort_by: 'BY_SEARCHES', sort_dir: 'DESCENDING' }),
  });
  if (!response.ok) throw new SyncRejected(response.status);
  const data = record(await response.json());
  if (!Array.isArray(data.queries)) throw new Error('Ozon: в ответе нет поисковых запросов товара.');
  const period = record(data.analytics_period);
  return { terms: list(data.queries).flatMap((item): SearchTerm[] => {
    const phrase = text(item.query).trim();
    return phrase ? [{ text: phrase, buyers: number(item.unique_search_users), orders: number(item.order_count), views: null, clicks: null }] : [];
  }), partial: false, from: text(period.date_from).slice(0, 10) || from, to: text(period.date_to).slice(0, 10) || to };
}

async function ozonActions(credentials: OzonStoreCredentials) {
  const response = await request('https://api-seller.ozon.ru/v1/actions', { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey });
  const data = record(await response.json());
  if (!Array.isArray(data.result)) throw new Error('Ozon не вернул список акций.');
  return list(data.result).flatMap((item): Action[] => {
    const id = text(item.id);
    return id ? [{ id, name: text(item.title), type: text(item.action_type), from: text(item.date_start), to: text(item.date_end), eligible: number(item.potential_products_count), participating: number(item.participating_products_count) }] : [];
  });
}

function ozonMoney(value: unknown) {
  const amount = record(value);
  const currency = text(amount.currency_code ?? amount.currency);
  if (currency && currency !== 'RUB') return null;
  if ('units' in amount) {
    const units = number(amount.units), nanos = number(amount.nanos) ?? 0;
    return units === null ? null : units + nanos / 1e9;
  }
  return number(amount.amount ?? amount.value ?? value);
}

async function actionProductsPage(marketplace: 'ozon' | 'wildberries', credentials: OzonStoreCredentials, actionId: number, inAction: boolean) {
  const products: ActionProduct[] = [];
  let cursor = '';
  for (let page = 0; page < 100; page++) {
    let items: Json[];
    if (marketplace === 'wildberries') {
      const params = new URLSearchParams({ promotionID: String(actionId), inAction: String(inAction), limit: '1000', offset: String(page * 1000) });
      const response = await request('https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions/nomenclatures?' + params, { Authorization: credentials.apiKey });
      const data = record(record(await response.json()).data);
      if (!Array.isArray(data.nomenclatures)) throw new Error('ВБ не вернул товары акции.');
      items = list(data.nomenclatures);
      for (const item of items) {
        const id = text(item.id);
        if (!id) continue;
        const rubles = !item.currencyCode || item.currencyCode === 'RUB';
        products.push({ id, inAction, price: rubles && inAction ? number(item.price) : null, limit: rubles ? number(item.planPrice) : null });
      }
      if (items.length < 1000) return products;
    } else {
      const response = await providerFetch('https://api-seller.ozon.ru/v2/actions/' + (inAction ? 'products' : 'candidates'), {
        method: 'POST', headers: { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action_id: actionId, limit: 100, last_id: cursor }), signal: AbortSignal.timeout(25_000),
      });
      if (!response.ok) throw new Error(`Площадка отклонила запрос (HTTP ${response.status}).`);
      const data = record(await response.json());
      const result = 'result' in data ? record(data.result) : data;
      if (!Array.isArray(result.products)) throw new Error('Ozon не вернул товары акции.');
      items = list(result.products);
      for (const item of items) {
        const id = text(item.id ?? item.product_id);
        if (id) products.push({ id, inAction, price: inAction ? ozonMoney(item.action_price) : null, limit: ozonMoney(item.max_action_price) });
      }
      const next = text(result.last_id);
      if (!next && items.length < 100) return products;
      if (!items.length) return products;
      if (!next || next === cursor) break;
      cursor = next;
    }
  }
  throw new Error('Площадка не вернула полный список товаров акции.');
}

export async function loadActionProducts(
  marketplace: 'ozon' | 'wildberries', credentials: OzonStoreCredentials, actionId: number,
) {
  const groups = await Promise.allSettled([true, false].map(inAction => actionProductsPage(marketplace, credentials, actionId, inAction)));
  return {
    products: groups.flatMap(group => group.status === 'fulfilled' ? group.value : []),
    errors: groups.flatMap((group, index) => group.status === 'rejected' ? [{
      inAction: index === 0, detail: group.reason instanceof Error ? group.reason.message : 'Площадка не ответила.',
    }] : []),
  };
}

export async function loadMarketing(
  marketplace: 'ozon' | 'wildberries',
  credentials: OzonStoreCredentials,
  from: string,
  to: string,
): Promise<MarketingData> {
  const errors: string[] = [];
  const recover = async <T>(name: string, task: Promise<T[]>): Promise<T[]> => {
    try { return await task; }
    catch (error) {
      if (error instanceof SyncDeferred) {
        const context = syncContext.getStore();
        if (context && !context.deferredUntil.includes(error.retryAt)) {
          context.deferredUntil.push(error.retryAt);
          context.deferredMessages?.push(error.message);
        }
      }
      errors.push(name + ' — ' + (error instanceof Error ? error.message : 'Нет ответа площадки.'));
      return [];
    }
  };
  const isWb = marketplace === 'wildberries';
  const headers = isWb ? undefined : performanceHeaders(credentials);
  const [campaigns, actions] = await Promise.all([
    recover('Кампании', isWb ? wbCampaigns(credentials.apiKey) : headers!.then(ozonCampaigns)),
    recover('Акции', isWb ? wbActions(credentials.apiKey, from, to) : ozonActions(credentials)),
  ]);
  const days = campaigns.length
    ? await recover('Статистика', isWb ? wbDays(credentials.apiKey, campaigns, from, to) : headers!.then(value => ozonDays(value, from, to)))
    : [];
  return { campaigns, days, actions, errors, campaignReportVersion: 2 };
}
