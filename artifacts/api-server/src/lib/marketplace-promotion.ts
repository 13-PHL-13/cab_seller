import { createHash } from 'node:crypto';
import { providerFetch, providerTransportFailure, retryAtFromHeaders, SyncDeferred, SyncRejected, syncContext } from './sync-context.ts';
import { parsePerformanceCredentials, type OzonStoreCredentials } from './ozon-performance.ts';

type Json = Record<string, unknown>;
type CampaignSetting = { name: string; value: string };
type CampaignItem = { id: string; title?: string; settings: CampaignSetting[] };
export type Campaign = {
  id: string; name: string; type: string; status: string; settings: CampaignSetting[];
  payment?: string;
  searchPlacement?: boolean;
  searchItems?: number[];
  items?: CampaignItem[];
  financeSettings?: CampaignSetting[];
  strategy?: string;
  placements?: string[];
  canChangeProducts?: boolean;
  budgetMode?: 'daily' | 'weekly';
  observedAt?: string;
};
export type CampaignDay = { id: string; date: string; orders: number | null; expense: number | null; orderAmount: number | null; placement?: string; views?: number | null; clicks?: number | null; carts?: number | null };
export type SearchTerm = { text: string; views: number | null; clicks: number | null; buyers: number | null; orders: number | null; campaignIds?: string[] };
export type Action = { id: string; name: string; type: string; from: string; to: string; eligible: number | null; participating: number | null; voucher?: boolean; autoAddDates?: string[] };
export type MarketingData = { campaigns: Campaign[]; days: CampaignDay[]; actions: Action[]; errors: string[]; campaignReportVersion?: number };

export function savedPromotionDays(
  current: CampaignDay[], reports: MarketingData[], from: string, to: string, today: string,
) {
  const dates = new Set(current.map(row => row.date));
  const saved: CampaignDay[] = [];
  for (const report of reports) {
    const available = report.days.filter(row => row.date >= from && row.date <= to && row.date < today && !dates.has(row.date));
    for (const row of available) dates.add(row.date);
    saved.push(...available);
  }
  return saved;
}
export type ActionProduct = {
  id: string; inAction: boolean; price: number | null; limit: number | null;
  currentPrice?: number | null; recommendedStock?: number | null; quarantined?: boolean;
  stock?: number | null; minStock?: number | null; boost?: number | null; minBoost?: number | null; maxBoost?: number | null;
  addMode?: string; minElastic?: number | null; maxElastic?: number | null;
};

const record = (value: unknown): Json => value !== null && typeof value === 'object' ? value as Json : {};
const list = (value: unknown): Json[] => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const number = (value: unknown): number | null => {
  const valueText = text(value).trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
  return valueText && Number.isFinite(Number(valueText)) ? Number(valueText) : null;
};
const rubles = (value: unknown, divisor: number) => {
  const amount = number(value);
  return amount === null ? '' : (amount / divisor).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
};
const wbPlacements: Record<string, string> = { combined: 'Все зоны', search: 'Поиск', recommendations: 'Рекомендации' };
const ozonPlacements: Record<string, string> = {
  PLACEMENT_PDP: 'Карточка товара', PLACEMENT_SEARCH_AND_CATEGORY: 'Поиск и рекомендации',
  PLACEMENT_TOP_PROMOTION: 'Поиск', PLACEMENT_OVERTOP: 'Поиск и главная (спецразмещение)',
  PLACEMENT_TAKEOVER: 'Первые четыре позиции', PLACEMENT_TILE_MAIN: 'Нативный баннер на главной',
};
const ozonStrategies: Record<string, string> = {
  MAX_VIEWS: 'Максимум показов', MAX_CLICKS: 'Максимум кликов в поиске и рекомендациях',
  TOP_MAX_CLICKS: 'Максимум кликов в поиске', TAKEOVER: 'Спецразмещение',
  TOP_PROMOTION: 'Вывод в топ', TARGET_BIDS: 'Средняя стоимость клика',
  TARGET_CIR: 'Целевой расход', NO_AUTO_STRATEGY: 'Ручная',
};
const paymentLabels: Record<string, string> = { CPC: 'Оплата за клик', CPM: 'Оплата за показы', CPO: 'Оплата за заказ' };

export function wbCampaignItems(rows: unknown, currency: string): CampaignItem[] {
  return list(rows).flatMap(row => {
    const id = text(row.nmId ?? row.nm_id);
    if (!/^[1-9]\d*$/.test(id)) return [];
    return [{ id, settings: list(row.bids).flatMap(bid => {
      const placement = text(bid.type);
      const amount = number(bid.value);
      if (!placement || amount === null) return [];
      const value = currency === 'RUB' ? rubles(amount, 100)
        : (amount / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + (currency ? ' ' + currency : '');
      return [{ name: wbPlacements[placement] ?? placement, value }];
    }) }];
  });
}

export function ozonCampaignItems(rows: unknown, strategy: string): CampaignItem[] {
  return list(rows).flatMap(row => {
    const id = text(row.sku);
    if (!/^[1-9]\d*$/.test(id)) return [];
    const cpc = number(row.bid);
    const drr = number(row.targetCir);
    const position = text(row.topPosition);
    const settings: CampaignSetting[] = [];
    if ((!strategy || strategy === 'TARGET_BIDS') && cpc !== null && cpc > 0) settings.push({ name: 'Ставка за клик', value: rubles(cpc, 1_000_000) });
    if ((!strategy || strategy === 'TARGET_CIR') && drr !== null && drr > 0) settings.push({ name: 'Целевой ДРР', value: drr.toLocaleString('ru-RU') + '%' });
    if ((!strategy || strategy === 'TOP_PROMOTION') && position && position !== '0') settings.push({ name: 'Позиция в поиске', value: /^\d+$/.test(position) ? 'Топ-' + position : position });
    return [{ id, title: text(row.title), settings }];
  });
}

export type CampaignDetailsData = { items?: CampaignItem[]; settings?: CampaignSetting[] };
export async function loadWbCampaignBid(credentials: OzonStoreCredentials, advertId: string, nmId: string) {
  if (wbId(advertId) === null || wbId(nmId) === null) throw new Error('Некорректный номер кампании или товара.');
  const query = new URLSearchParams({ advertId, nmId });
  const response = await providerFetch('https://advert-api.wildberries.ru/api/advert/v0/bids/recommendations?' + query, {
    headers: { Authorization: credentials.apiKey }, signal: AbortSignal.timeout(25_000), redirect: 'error',
  });
  if (!response.ok) throw new SyncRejected(response.status);
  const payload = record(await response.json());
  if (text(payload.advertId) !== advertId || text(payload.nmId) !== nmId || payload.paymentType !== 'cpc') {
    throw new Error('ВБ не вернул рекомендации для этого товара кампании.');
  }
  const range = (key: string) => {
    for (const level of list(payload.levels)) {
      const bid = number(record(level[key]).bidKopecks);
      if (bid !== null && bid > 0) return bid / 100;
    }
    return null;
  };
  return { top: range('range1To2'), middle: range('range3To10'), base: range('range11To34') };
}

export async function loadWbAdvertisingBalance(credentials: OzonStoreCredentials): Promise<CampaignDetailsData> {
  const response = await providerFetch('https://advert-api.wildberries.ru/adv/v1/balance', {
    headers: { Authorization: credentials.apiKey }, signal: AbortSignal.timeout(25_000), redirect: 'error',
  });
  if (!response.ok) throw new SyncRejected(response.status);
  const raw = record(await response.json());
  const currency = text(raw.currency);
  const fields = [['balance', 'Счёт продвижения ВБ'], ['net', 'Баланс для взаимозачёта'], ['bonus', 'Бонусы ВБ']] as const;
  return { settings: fields.flatMap(([key, name]) => {
    const value = number(raw[key]);
    return value === null ? [] : [{ name, value: currency === 'RUB' ? rubles(value, 1) : [value.toLocaleString('ru-RU'), currency].filter(Boolean).join(' ') }];
  }) };
}

export async function loadWbDailyLimit(credentials: OzonStoreCredentials, campaignId: string): Promise<CampaignDetailsData> {
  const query = new URLSearchParams({ advertIds: campaignId });
  const response = await providerFetch('https://advert-api.wildberries.ru/api/advert/v0/daily-limits?' + query, {
    headers: { Authorization: credentials.apiKey }, signal: AbortSignal.timeout(25_000), redirect: 'error',
  });
  if (!response.ok) throw new SyncRejected(response.status);
  const raw = record(await response.json());
  const limit = list(raw.adverts).find(item => text(item.advertId) === campaignId);
  if (typeof limit?.enabled !== 'boolean') throw new Error('ВБ не вернул дневной лимит кампании.');
  if (!limit.enabled) return { settings: [{ name: 'Дневной лимит', value: 'Выключен' }] };
  const currency = text(limit.currency);
  const amounts = [['dailyLimit', 'Дневной лимит'], ['spentToday', 'Потрачено сегодня'], ['requiredLimit', 'Рекомендуемый дневной лимит']] as const;
  return { settings: [
    ...amounts.flatMap(([key, name]) => {
      const amount = number(limit[key]);
      if (amount === null || (key === 'requiredLimit' && limit.valid !== false)) return [];
      const value = currency === 'RUB' ? rubles(amount, 100) :
        [(amount / 100).toLocaleString('ru-RU', { maximumFractionDigits: 2 }), currency].filter(Boolean).join(' ');
      return [{ name, value }];
    }),
    ...(typeof limit.carryOverEnabled === 'boolean' ? [{ name: 'Перенос остатка дневного лимита', value: limit.carryOverEnabled ? 'Включён' : 'Выключен' }] : []),
  ] };
}

export async function loadCampaignDetails(platform: 'ozon' | 'wildberries', credentials: OzonStoreCredentials, campaignId: string, mode?: string, strategy = ''): Promise<CampaignDetailsData> {
  if (!/^[1-9]\d{0,19}$/.test(campaignId)) throw new Error('Некорректный номер кампании.');
  if (platform === 'wildberries') {
    const id = Number(campaignId);
    if (!Number.isSafeInteger(id)) throw new Error('Некорректный номер кампании ВБ.');
    const response = await providerFetch('https://advert-api.wildberries.ru/api/advert/v2/budget', {
      method: 'POST', headers: { Authorization: credentials.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ advertIds: [id] }), signal: AbortSignal.timeout(25_000), redirect: 'error',
    });
    if (!response.ok) throw new SyncRejected(response.status);
    const raw = record(await response.json());
    if (!Array.isArray(raw.adverts)) throw new Error('ВБ не вернул остаток бюджета кампании.');
    const budget = list(raw.adverts).find(row => text(row.advertId) === campaignId);
    const remaining = budget ? number(budget.total) : null;
    const currency = text(budget?.currency);
    return { settings: remaining === null ? [] : [{ name: 'Остаток бюджета', value: currency === 'RUB'
      ? rubles(remaining, 1) : [remaining.toLocaleString('ru-RU'), currency].filter(Boolean).join(' ') }] };
  }
  const headers = await performanceHeaders(credentials);
  const root = 'https://api-performance.ozon.ru/api/client/campaign/' + campaignId;
  const readDetails = async (response: Response) => {
    try { return record(await response.json()); }
    catch (error) {
      if (error instanceof SyntaxError) throw new Error('Ozon: неожиданный формат ответа по кампании.');
      throw error;
    }
  };
  if (mode !== 'products') {
    const response = await request(root + '/objects', headers, 'Проверьте доступ Performance API и тип кампании.');
    const data = await readDetails(response);
    if (!Array.isArray(data.list)) throw new Error('Ozon: ответ по объектам кампании не содержит список. Проверьте тип кампании и доступ Performance API.');
    return { items: list(data.list).map(row => text(row.id)).filter(Boolean).map(id => ({ id, settings: [] })) };
  }
  const items = new Map<string, CampaignItem>();
  for (let page = 1; page <= 60; page++) {
    const response = await request(root + '/v2/products?' + new URLSearchParams({ page: String(page), pageSize: '100' }), headers,
      'Проверьте доступ Performance API и тип кампании.');
    const data = await readDetails(response);
    if (!Array.isArray(data.products)) throw new Error('Ozon: ответ по товарам кампании получен в неизвестном формате.');
    for (const item of ozonCampaignItems(data.products, strategy)) items.set(item.id, item);
    if (data.products.length < 100) return { items: [...items.values()] };
  }
  throw new Error('Ozon: достигнут предел страниц при получении товаров кампании.');
}

async function request(url: string, headers: Record<string, string>, accessDetail = 'Проверьте доступ API.'): Promise<Response> {
  const result = await providerFetch(url, { headers, signal: AbortSignal.timeout(25_000), redirect: 'error' });
  if (!result.ok) throw new SyncRejected(result.status, 'other', accessDetail);
  return result;
}

const bearer = new Map<string, { token: string; expires: number }>();
export async function performanceHeaders(credentials: OzonStoreCredentials) {
  const input = parsePerformanceCredentials(credentials.performance);
  if (!input) throw new Error('Ozon: подключите Performance API в настройках магазина.');
  const key = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  let entry = bearer.get(key);
  if (!entry || entry.expires <= Date.now()) {
    const response = await fetch('https://api-performance.ozon.ru/api/client/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: input.clientId, client_secret: input.clientSecret, grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(15_000), redirect: 'error',
    }).catch((error: unknown) => {
      throw new SyncDeferred(Date.now() + 60_000, 'network', 'Ozon: соединение для выдачи токена Performance API. ' + providerTransportFailure(error) + '.');
    });
    if (response.status === 429 || response.status === 408 || response.status >= 500) {
      const status = response.status;
      const retryAt = retryAtFromHeaders(response.headers, Date.now(), 60_000);
      await response.body?.cancel().catch(() => undefined);
      throw new SyncDeferred(retryAt, 'provider', 'Ozon: выдача токена Performance API вернула HTTP ' + status + '.',
        status === 429 ? 'rate-limit' : 'provider');
    }
    if (!response.ok) throw new SyncRejected(response.status, 'other', 'Проверьте доступ к Ozon Performance API.');
    const body = record(await response.json().catch(() => {
      throw new Error('Ozon: неожиданный формат ответа при выдаче токена Performance API.');
    }));
    const token = text(body.access_token);
    if (!token) throw new Error('Ozon: Performance API не вернул токен.');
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
    const observedAt = response.headers.get('x-navigator-fetched-at') ?? new Date().toISOString();
    const data = record(await response.json());
    if (!Array.isArray(data.adverts)) throw new Error('ВБ не вернул список кампаний.');
    for (const row of list(data.adverts)) {
      const info = record(row.settings), id = text(row.advertId);
      if (!id) continue;
      const type = text(info.paymentType) === 'cpc' ? 'Оплата за клики' : text(info.paymentType) === 'cpm' ? 'Оплата за показы' : text(info.paymentType);
      const times = record(row.timestamps);
      const placements = Array.isArray(info.placements) ? info.placements.map(text).filter(Boolean) : [];
      const items = Array.isArray(row.nms) ? wbCampaignItems(row.nms, text(row.currency)) : undefined;
      const canChangeNms = record(row.restrictions).canChangeNms;
      result.set(id, {
        id, name: text(info.name) || 'Кампания ' + id, status: text(row.status), type, payment: text(info.paymentType), observedAt,
        items, placements, canChangeProducts: typeof canChangeNms === 'boolean' ? canChangeNms : undefined,
        searchItems: items?.map(item => Number(item.id)).filter(Number.isSafeInteger),
        settings: [
          { name: 'Тип оплаты', value: type },
          { name: 'Зоны показов', value: placements.map(value => wbPlacements[value] ?? value).join(', ') },
          { name: 'Тип ставки', value: placements.length ? placements.includes('combined') ? 'Единая' : 'Ручная по зонам' : '' },
          { name: 'Товаров в кампании', value: items ? String(items.length) : '' },
          { name: 'Изменение состава товаров', value: typeof canChangeNms === 'boolean' ? canChangeNms ? 'Доступно в кабинете' : 'Ограничено площадкой' : '' },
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
      days.push({ id, date, orders: number(item.orders), expense: rub ? number(item.sum) : null, orderAmount: rub ? number(item.sum_price ?? item.sumPrice) : null, placement: text(item.placement), views: number(item.views), clicks: number(item.clicks), carts: number(item.atbs) });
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
    const observedAt = response.headers.get('x-navigator-fetched-at') ?? new Date().toISOString();
    const data = record(await response.json());
    if (!Array.isArray(data.list)) throw new Error('Ozon не вернул список кампаний.');
    const items = list(data.list);
    for (const row of items) {
      const id = text(row.id);
      if (!id) continue;
      const strategy = text(row.productAutopilotStrategy);
      const placement = (Array.isArray(row.placement) ? row.placement.map(text) : [text(row.placement)])
        .filter(value => value && value !== 'PLACEMENT_INVALID').map(value => ozonPlacements[value] ?? value).join(', ');
      const autopilot = record(row.autopilot);
      const addMode = text(autopilot.skuAddMode);
      const mode = text(row.productCampaignMode);
      const payment = text(row.paymentType);
      result.set(id, {
        id, name: text(row.title) || 'Кампания ' + id, status: text(row.state), type: text(row.advObjectType || row.paymentType), strategy, payment, observedAt,
        budgetMode: (number(row.dailyBudget) ?? 0) > 0 && (number(row.weeklyBudget) ?? 0) === 0 ? 'daily' : 'weekly',
        searchPlacement: (Array.isArray(row.placement) ? row.placement : [row.placement]).includes('PLACEMENT_TOP_PROMOTION'),
        settings: [
          { name: 'Тип оплаты', value: paymentLabels[payment] ?? payment },
          { name: 'Начало', value: text(row.fromDate) }, { name: 'Окончание', value: text(row.toDate) },
          { name: 'Зоны показов', value: placement },
          { name: 'Стратегия', value: ozonStrategies[strategy] ?? strategy },
          { name: 'Управление', value: mode === 'PRODUCT_CAMPAIGN_MODE_AUTO' ? 'Автоматическое' : mode === 'PRODUCT_CAMPAIGN_MODE_MANUAL' ? 'Ручное' : '' },
          { name: 'Добавление товаров', value: addMode === 'PRODUCT_CAMPAIGN_SKU_ADD_MODE_AUTO' ? 'Автоматическое' : addMode === 'PRODUCT_CAMPAIGN_SKU_ADD_MODE_MANUAL' ? 'Ручное' : '' },
          { name: 'Категория для автодобавления', value: addMode === 'PRODUCT_CAMPAIGN_SKU_ADD_MODE_AUTO' ? text(autopilot.categoryId) : '' },
        ],
        financeSettings: [
          { name: 'Общий бюджет', value: rubles(row.budget, 1_000_000) },
          { name: 'Дневной бюджет', value: rubles(row.dailyBudget, 1_000_000) },
          { name: 'Недельный бюджет', value: rubles(row.weeklyBudget, 1_000_000) },
        ],
      });
    }
    if (items.length < 100) return [...result.values()];
  }
  throw new Error('Ozon не вернул полный список кампаний.');
}

export function csvCells(line: string, separator: string) {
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
  const productTerms = new Map<string, Map<string, SearchTerm>>();
  const addTerm = (target: Map<string, SearchTerm>, stat: Record<string, unknown>, phrase: string, campaignId: string) => {
    const prior = target.get(phrase);
    const sum = (field: 'views' | 'clicks' | 'orders') => {
      const value = number(stat[field]);
      return value === null || prior?.[field] === null ? null : (prior?.[field] ?? 0) + value;
    };
    const ids = [...new Set([...(prior?.campaignIds ?? []), ...(/^[1-9]\d*$/.test(campaignId) ? [campaignId] : [])])];
    target.set(phrase, { text: phrase, views: sum('views'), clicks: sum('clicks'), orders: sum('orders'), buyers: null,
      ...(ids.length ? { campaignIds: ids } : {}) });
  };
  const top = (values: Map<string, SearchTerm>) => [...values.values()].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, 15);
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
      const campaignId = text(item.advertId ?? item.advert_id);
      addTerm(terms, stat, phrase, campaignId);
      const nmId = text(item.nmId ?? item.nm_id ?? item.nmID);
      if (/^[1-9]\d*$/.test(nmId)) {
        const product = productTerms.get(nmId) ?? new Map<string, SearchTerm>();
        addTerm(product, stat, phrase, campaignId);
        productTerms.set(nmId, product);
      }
    }
  }
  return { terms: top(terms), productTerms: Object.fromEntries([...productTerms].map(([id, values]) => [id, top(values)])), partial, from, to };
}

export async function loadOzonSearchTerms(credentials: OzonStoreCredentials, sku: string, from: string, to: string) {
  const base = 'https://api-seller.ozon.ru/v1/analytics/product-queries';
  const body = { skus: [sku], date_from: from + 'T00:00:00Z', date_to: to + 'T23:59:59Z',
    page: 0, page_size: 15, sort_by: 'BY_SEARCHES', sort_dir: 'DESCENDING' };
  const get = async (details: boolean) => {
    const response = await providerFetch(base + (details ? '/details' : ''), {
      method: 'POST', headers: { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, ...(details ? { limit_by_sku: 15 } : {}) }),
    });
    if (!response.ok) throw new SyncRejected(response.status);
    return record(await response.json());
  };
  let data: Json = {};
  let detailsRestricted = false;
  try { data = await get(true); }
  catch (error) {
    if (!(error instanceof SyncRejected) || error.status !== 403) throw error;
    detailsRestricted = true;
  }
  const period = record(data.analytics_period);
  const terms = list(data.queries).flatMap((item): SearchTerm[] => {
    const phrase = text(item.query).trim();
    return phrase ? [{ text: phrase, buyers: number(item.unique_search_users), orders: number(item.order_count), views: number(item.unique_view_users), clicks: null }] : [];
  });
  if (terms.length) return { terms, partial: false, from: text(period.date_from).slice(0, 10) || from, to: text(period.date_to).slice(0, 10) || to };
  const overview = await get(false);
  const overviewPeriod = record(overview.analytics_period);
  const item = list(overview.items).find(row => text(row.sku) === sku);
  const buyers = number(item?.unique_search_users);
  const views = number(item?.unique_view_users);
  const hasTotals = buyers !== null || views !== null;
  const detail = detailsRestricted
    ? (hasTotals ? 'Ozon ограничил доступ к текстам запросов (HTTP 403). Показаны сводные показатели по товару.'
      : 'Ozon ограничил доступ к текстам запросов (HTTP 403). Сводных показателей по товару за этот период тоже нет.')
    : (hasTotals ? 'Ozon вернул сводные показатели. Тексты запросов за этот период отсутствуют в ответе.'
      : 'Ozon не вернул показатели поиска по этому товару за выбранный период.');
  return { terms, partial: false, from: text(overviewPeriod.date_from).slice(0, 10) || from, to: text(overviewPeriod.date_to).slice(0, 10) || to,
    totals: hasTotals ? { buyers, views } : undefined, detail };
}

export function parseOzonAdvertisingPhrases(csv: string): SearchTerm[] {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const [index, line] of lines.slice(0, 20).entries()) {
    const separator = line.includes(';') ? ';' : line.includes('\t') ? '\t' : ',';
    const titles = csvCells(line, separator).map(cell => cell.toLocaleLowerCase('ru'));
    const phrase = titles.findIndex(cell => /^(поисков(ый запрос|ая фраза)|фраза|запрос)$/.test(cell));
    const metric = (key: RegExp) => titles.findIndex(cell => key.test(cell));
    const views = metric(/^показы/), clicks = metric(/^клики/), orders = metric(/^заказы(?:$|[, (])/);
    if (phrase < 0 || [views, clicks, orders].every(column => column < 0)) continue;
    const terms = new Map<string, SearchTerm>();
    for (const raw of lines.slice(index + 1)) {
      const cells = csvCells(raw, separator);
      const text = cells[phrase]?.trim();
      if (!text || /^(всего|итого)$/i.test(text)) continue;
      const existing = terms.get(text);
      const sum = (prior: number | null | undefined, column: number) => {
        const value = number(cells[column]);
        return value === null ? prior ?? null : (prior ?? 0) + value;
      };
      terms.set(text, { text, views: sum(existing?.views, views), clicks: sum(existing?.clicks, clicks),
        orders: sum(existing?.orders, orders), buyers: null });
    }
    return [...terms.values()].sort((a, b) => (b.clicks ?? b.views ?? -1) - (a.clicks ?? a.views ?? -1)).slice(0, 50);
  }
  throw new Error('Ozon: в отчёте рекламы не найдены столбцы с поисковыми фразами.');
}

async function ozonActions(credentials: OzonStoreCredentials) {
  const response = await request('https://api-seller.ozon.ru/v1/actions', { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey });
  const data = record(await response.json());
  if (!Array.isArray(data.result)) throw new Error('Ozon не вернул список акций.');
  return list(data.result).flatMap((item): Action[] => {
    const id = text(item.id);
    return id ? [{ id, name: text(item.title), type: text(item.action_type), from: text(item.date_start), to: text(item.date_end),
      eligible: number(item.potential_products_count), participating: number(item.participating_products_count), voucher: item.is_voucher_action === true,
      autoAddDates: Array.isArray(item.auto_add_dates) ? item.auto_add_dates.map(text).filter(Boolean) : [] }] : [];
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

async function actionProductsPage(marketplace: 'ozon' | 'wildberries', credentials: OzonStoreCredentials, actionId: number,
  inAction: boolean, products: Map<string, ActionProduct>) {
  const incomplete = () => new Error('Площадка не вернула полный список товаров акции.');
  const cursors = new Set<string>();
  let cursor = '';
  for (let page = 0; page < 100; page++) {
    let items: Json[];
    const previouslyLoaded = products.size;
    if (marketplace === 'wildberries') {
      const params = new URLSearchParams({ promotionID: String(actionId), inAction: String(inAction), limit: '1000', offset: String(page * 1000) });
      const response = await request('https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions/nomenclatures?' + params, { Authorization: credentials.apiKey });
      const data = record(record(await response.json()).data);
      if (!Array.isArray(data.nomenclatures)) throw new Error('ВБ не вернул товары акции.');
      items = list(data.nomenclatures);
      for (const item of items) {
        const id = text(item.id);
        if (!id) throw incomplete();
        const rubles = !item.currencyCode || item.currencyCode === 'RUB';
        products.set(id, { id, inAction, price: rubles && inAction ? number(item.price) : null, limit: rubles ? number(item.planPrice) : null });
      }
      if (items.length > 0 && products.size === previouslyLoaded) throw incomplete();
      if (items.length < 1000) return;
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
        if (!id) throw incomplete();
        products.set(id, {
          id, inAction, price: ozonMoney(item.action_price), limit: ozonMoney(item.max_action_price),
          currentPrice: ozonMoney(item.price), recommendedStock: number(item.recommended_stock),
          ...(typeof item.is_quarantined === 'boolean' && { quarantined: item.is_quarantined }),
          boost: number(item.current_boost), minBoost: number(item.min_boost), maxBoost: number(item.max_boost),
          addMode: text(item.add_mode),
          minElastic: ozonMoney(item.price_min_elastic), maxElastic: ozonMoney(item.price_max_elastic),
          stock: number(item.stock), minStock: number(item.min_stock),
        });
      }
      const next = text(result.last_id);
      const total = number(result.total);
      if (!next || !items.length) {
        if (total !== null ? products.size !== total : items.length >= 100) throw incomplete();
        return;
      }
      if (cursors.has(next) || products.size === previouslyLoaded) throw incomplete();
      cursors.add(next);
      cursor = next;
    }
  }
  throw incomplete();
}

export async function loadActionProducts(
  marketplace: 'ozon' | 'wildberries', credentials: OzonStoreCredentials, actionId: number, participantsOnly = false,
) {
  const participants = new Map<string, ActionProduct>(), candidates = new Map<string, ActionProduct>();
  if (participantsOnly) {
    await actionProductsPage(marketplace, credentials, actionId, true, participants);
    return { products: [...participants.values()], errors: [] };
  }
  const groups = await Promise.allSettled([
    actionProductsPage(marketplace, credentials, actionId, true, participants),
    actionProductsPage(marketplace, credentials, actionId, false, candidates),
  ]);
  return {
    products: [...participants.values(), ...candidates.values()],
    errors: groups.flatMap((group, index) => group.status === 'rejected' ? [{
      inAction: index === 0, detail: group.reason instanceof Error ? group.reason.message : 'Площадка не ответила.',
    }] : []),
  };
}

export function actionProductListReady(report: Pick<Awaited<ReturnType<typeof loadActionProducts>>, 'errors'> & { sync: { stale: boolean } }) {
  return !report.sync.stale && report.errors.length === 0;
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
          context.deferredErrors?.push(error);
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
    recover('Акции', isWb ? wbActions(credentials.apiKey, from,
      to >= new Date().toISOString().slice(0, 10) ? new Date(Date.parse(to) + 14 * 86_400_000).toISOString().slice(0, 10) : to
    ) : ozonActions(credentials)),
  ]);
  const days = campaigns.length
    ? await recover('Статистика', isWb ? wbDays(credentials.apiKey, campaigns, from, to) : headers!.then(value => ozonDays(value, from, to)))
    : [];
  return { campaigns, days, actions, errors, campaignReportVersion: 3 };
}

type CampaignRequest = { path: string; method: 'GET' | 'POST' | 'PATCH' | 'PUT'; body?: object };
const campaignDigits = /^[1-9]\d{0,19}$/;
const wbId = (value: string) => campaignDigits.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;

function campaignMoney(value: unknown, scale: number) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:[.,]\d{1,2})?$/.test(value)) return null;
  const amount = Math.round(Number(value.replace(',', '.')) * scale);
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function actionProductCommands(platform: 'ozon' | 'wildberries', action: Action, product: ActionProduct) {
  if (Date.parse(action.to) <= Date.now() || !Number.isFinite(Date.parse(action.to))) return [];
  if (platform === 'wildberries') return action.type === 'regular' && !product.inAction ? ['add'] : [];
  const voucher = action.voucher || /промокод|voucher|promo.?code/i.test(action.type + ' ' + action.name);
  const byPrice = /эластичн|скидка на сток|elastic|stock.?discount/i.test(action.type + ' ' + action.name);
  return [...(product.limit && product.limit > 0 ? [product.inAction ? 'price' : 'add'] : []),
    ...(product.inAction && (voucher || (byPrice && product.limit && product.limit > 0)) ? ['remove'] : [])];
}

export function actionProductCommand(platform: 'ozon' | 'wildberries', action: Action, product: ActionProduct, input: Json) {
  const command = text(input.command);
  const actionId = wbId(action.id);
  const productId = wbId(product.id);
  if (!actionId || !productId || !actionProductCommands(platform, action, product).includes(command)) return null;
  if (platform === 'wildberries') {
    return { path: '/api/v1/calendar/promotions/upload', body: { data: {
      promotionID: actionId, uploadNow: Date.parse(action.from) <= Date.now(), nomenclatures: [productId],
    } } };
  }
  const voucher = action.voucher || /промокод|voucher|promo.?code/i.test(action.type + ' ' + action.name);
  if (command === 'remove' && voucher) return { path: '/v2/actions/products/deactivate', body: { action_id: actionId, product_ids: [productId] } };
  const limit = Math.round((product.limit ?? 0) * 100);
  const price = campaignMoney(input.price, 100);
  if (price === null || (command === 'remove' ? price <= limit : !limit || price > limit)) return null;
  const stock = typeof input.stock === 'string' && /^\d{1,9}$/.test(input.stock) ? Number(input.stock) : null;
  if (voucher && (stock === null || stock < Math.max(1, product.minStock ?? 0))) return null;
  return { path: '/v1/actions/products/update', body: { action_id: actionId, products: [{
    product_id: productId, action_price: { amount: (price / 100).toFixed(2), currency: 'RUB' }, ...(voucher ? { stock } : {}),
  }] } };
}

type ActionOperation = NonNullable<ReturnType<typeof actionProductCommand>>;
type ActionReceipt = { accepted: boolean; rejected?: string; uploadId?: string };

export function actionProductBatch(platform: 'ozon' | 'wildberries', action: Action, products: ActionProduct[],
  inputs: { productId: string; price?: string; stock?: string }[]) {
  if (inputs.length < 1 || inputs.length > 20 || new Set(inputs.map(item => item.productId)).size !== inputs.length) return null;
  const operations = inputs.map(item => {
    const product = products.find(entry => entry.id === item.productId);
    return product && actionProductCommand(platform, action, product, { ...item, command: 'add' });
  });
  if (operations.some(row => !row)) return null;
  const valid = operations.filter((row): row is ActionOperation => Boolean(row));
  const first = valid[0]!;
  if (platform === 'wildberries' && first.body.data) {
    return { ...first, body: { data: { ...first.body.data, nomenclatures: valid.flatMap(entry => entry.body.data?.nomenclatures ?? []) } } };
  }
  return first.path === '/v1/actions/products/update' && first.body.action_id !== undefined ? { ...first, body: {
    action_id: first.body.action_id, products: valid.flatMap(entry => entry.body.products ?? []),
  } } : null;
}

export async function submitActionProductCommands(platform: 'ozon' | 'wildberries', credentials: OzonStoreCredentials,
  operation: ActionOperation, command: string, productIds: string[],
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>): Promise<Array<ActionReceipt & { productId: string }>> {
  const wb = platform === 'wildberries';
  const url = (wb ? 'https://dp-calendar-api.wildberries.ru' : 'https://api-seller.ozon.ru') + operation.path;
  const headers: Record<string, string> = wb ? { Authorization: credentials.apiKey, 'Content-Type': 'application/json' }
    : { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' };
  const defer = await reserve(url);
  const response = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(operation.body),
    signal: AbortSignal.timeout(20_000), redirect: 'error',
  }).catch(() => undefined);
  if (!response || response.status === 408 || response.status >= 500) return productIds.map(productId => ({ productId, accepted: false }));
  if (response.status === 429) throw new SyncDeferred(await defer(response.headers), 'provider');
  if (!response.ok) throw new SyncRejected(response.status);
  const data = record(await response.json().catch(() => null));
  if (wb) {
    const uploadId = text(record(data.data).uploadID);
    return productIds.map(productId => ({ productId, accepted: wbId(uploadId) !== null, uploadId }));
  }
  const values = operation.path.endsWith('/deactivate') ? data.product_ids
    : command === 'remove' ? data.deactivated_product_ids : data.active_product_ids;
  return productIds.map(productId => {
    const rejected = list(data.rejected).find(row => text(row.product_id) === productId);
    return { productId, accepted: !rejected && Array.isArray(values) && values.some(id => text(id) === productId),
      ...(rejected ? { rejected: text(rejected.reason) || 'Ozon отклонил изменение товара.' } : {}) };
  });
}

export async function submitActionProductCommand(platform: 'ozon' | 'wildberries', credentials: OzonStoreCredentials,
  operation: ActionOperation, command: string, productId: string,
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>): Promise<ActionReceipt> {
  const [receipt] = await submitActionProductCommands(platform, credentials, operation, command, [productId], reserve);
  return receipt ?? { accepted: false };
}

export type CampaignAction = 'rename' | 'dates' | 'budget' | 'daily-limit' | 'placements' | 'add' | 'remove' | 'bid' | 'start' | 'pause' | 'stop';

const wbPayment = (campaign: Campaign) => {
  const value = (campaign.payment || campaign.type).toLowerCase();
  return ['cpc', 'оплата за клик', 'оплата за клики'].includes(value) ? 'cpc'
    : ['cpm', 'оплата за показы'].includes(value) ? 'cpm' : '';
};

export function isOzonClickCampaign(campaign: Campaign): boolean {
  const type = campaign.type.toUpperCase();
  const payment = campaign.payment?.toUpperCase();
  return (type === 'SKU' || type === 'CPC') && (!payment || payment === 'CPC');
}

export function campaignActions(platform: 'ozon' | 'wildberries', campaign: Campaign): CampaignAction[] {
  if (platform === 'ozon') {
    if (!isOzonClickCampaign(campaign) || ['CAMPAIGN_STATE_FINISHED', 'CAMPAIGN_STATE_ARCHIVED', 'CAMPAIGN_STATE_UNKNOWN'].includes(campaign.status)) return [];
    return ['budget', 'dates', 'add', 'remove',
      ...(['TARGET_BIDS', 'TARGET_CIR', 'TOP_PROMOTION'].includes(campaign.strategy ?? '') ? ['bid' as const] : []),
      ...(campaign.status === 'CAMPAIGN_STATE_RUNNING' ? ['pause' as const] : ['start' as const])];
  }
  const payment = wbPayment(campaign);
  if (!payment || !['4', '7', '8', '9', '11'].includes(campaign.status)) return [];
  if (['7', '8'].includes(campaign.status)) return ['rename'];
  return ['rename', 'budget', ...(payment === 'cpc' ? ['daily-limit' as const] : []),
    ...(payment === 'cpm' && !campaign.placements?.includes('combined') ? ['placements' as const] : []),
    ...(campaign.canChangeProducts !== false ? ['add' as const, 'remove' as const] : []), 'bid',
    ...(campaign.status === '9' ? ['pause' as const] : ['start' as const]),
    ...(['9', '11'].includes(campaign.status) ? ['stop' as const] : [])];
}

export function ozonBudgetMode(campaign: Campaign): 'daily' | 'weekly' {
  if (campaign.budgetMode) return campaign.budgetMode;
  const value = (name: string) => number(campaign.financeSettings?.find(setting => setting.name === name)?.value.replace('₽', '')) ?? 0;
  return value('Дневной бюджет') > 0 && value('Недельный бюджет') === 0 ? 'daily' : 'weekly';
}

export async function loadWbClusterSettings(apiKey: string, campaignId: string, productId: string) {
  const advertId = wbId(campaignId), nmId = wbId(productId);
  if (!advertId || !nmId) throw new Error('ВБ: выберите кампанию и товар.');
  const read = async (method: 'get-bids' | 'get-minus') => {
    const response = await providerFetch('https://advert-api.wildberries.ru/adv/v0/normquery/' + method, {
      method: 'POST', headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ advert_id: advertId, nm_id: nmId }] }),
    });
    if (!response.ok) throw new SyncRejected(response.status);
    return record(await response.json());
  };
  const [rates, excludes] = await Promise.allSettled([read('get-bids'), read('get-minus')]);
  const failure = [rates, excludes].find(result => result.status === 'rejected' && !(result.reason instanceof SyncRejected));
  if (failure?.status === 'rejected') throw failure.reason;
  const rejected = (result: PromiseSettledResult<Json>) => result.status === 'rejected' && result.reason instanceof SyncRejected ? result.reason.status : null;
  const bids = rates.status === 'fulfilled' && Array.isArray(rates.value.bids)
    ? list(rates.value.bids).flatMap(row => {
      const phrase = text(row.norm_query), amount = number(row.bid_kopecks);
      return text(row.advert_id) === campaignId && text(row.nm_id) === productId && phrase && amount !== null
        ? [{ phrase, amount: amount / 100, currency: text(row.currency) }] : [];
    }) : null;
  const minus = excludes.status === 'fulfilled' && Array.isArray(excludes.value.items)
    ? list(excludes.value.items).filter(row => text(row.advert_id) === campaignId && text(row.nm_id) === productId)
        .flatMap(row => Array.isArray(row.norm_queries) ? row.norm_queries.map(text).filter(Boolean) : []) : null;
  return { bids, minus, bidsStatus: rejected(rates), minusStatus: rejected(excludes) };
}

export function wbClusterCommand(body: Json, campaign: Campaign, productId: string): CampaignRequest | null {
  const advertId = wbId(campaign.id), nmId = wbId(productId);
  if (!advertId || !nmId || !['4', '9', '11'].includes(campaign.status) || !campaign.items?.some(item => item.id === productId)) return null;
  const phrase = (value: unknown) => typeof value === 'string' && value.length <= 200 ? value.trim() : '';
  if (body.command === 'minus' && Array.isArray(body.phrases) && body.phrases.length <= 1000) {
    const terms = body.phrases.map(phrase);
    if (terms.some(term => !term)) return null;
    return { path: '/adv/v0/normquery/set-minus', method: 'POST',
      body: { advert_id: advertId, nm_id: nmId, norm_queries: [...new Set(terms)] } };
  }
  const amount = campaignMoney(body.amount, 100), term = phrase(body.phrase);
  return body.command === 'bid' && amount && term && canSetWbClusterBid(campaign)
    ? { path: '/api/advert/v1/normquery/bids', method: 'POST',
        body: { bids: [{ advertId, nmId, normQuery: term, bidMinorUnits: amount }] } }
    : null;
}

export function canSetWbClusterBid(campaign: Campaign) {
  return wbPayment(campaign) === 'cpm' && Boolean(campaign.placements?.includes('search') && !campaign.placements.includes('combined'));
}

export function wbCampaignStatusCommand(campaignId: string, command: 'start' | 'pause' | 'stop'): CampaignRequest | null {
  return wbId(campaignId) === null ? null : { path: '/adv/v0/' + command + '?id=' + campaignId, method: 'GET' };
}

export function campaignCommand(platform: 'ozon' | 'wildberries', value: unknown, campaign?: Campaign): CampaignRequest | null {
  const input = record(value);
  const command = text(input.command);
  const title = text(input.title).trim();
  const wb = platform === 'wildberries';
  const productIds = Array.isArray(input.productIds) ? [...new Set(input.productIds.map(text))] : [];
  const productsValid = productIds.length > 0 && productIds.length <= (wb ? 50 : 500) &&
    productIds.every(id => wb ? wbId(id) !== null : campaignDigits.test(id) && BigInt(id) <= 18446744073709551615n);
  const root = '/api/client/campaign';
  const budget = campaignMoney(input.amount, wb ? 1 : 1_000_000);
  const placements = Array.isArray(input.placements) ? [...new Set(input.placements.map(text))] : [];
  const zonesValid = placements.length > 0 && placements.every(zone => ['search', 'recommendations'].includes(zone));
  if (command === 'create' && !campaign && title.length > 0 && title.length <= 100) {
    const bidType = input.bidType === undefined ? 'manual' : text(input.bidType);
    const payment = text(input.payment);
    if (wb && productsValid && (bidType === 'unified' ? payment === 'cpm' && placements.length === 0
      : bidType === 'manual' && zonesValid && ['cpc', 'cpm'].includes(payment))) {
      return { path: '/adv/v2/seacat/save-ad', method: 'POST', body: {
        name: title, nms: productIds.map(Number), bid_type: bidType, payment_type: payment,
        ...(bidType === 'manual' ? { placement_types: placements } : {}),
      } };
    }
    if (!wb && budget && ['search', 'search-and-category'].includes(text(input.placement))) {
      const search = input.placement === 'search';
      const strategy = text(input.strategy);
      if (!(search ? ['TOP_MAX_CLICKS', 'TOP_PROMOTION'] : ['MAX_CLICKS', 'TARGET_BIDS', 'TARGET_CIR']).includes(strategy)) return null;
      return { path: root + '/cpc/v2/product', method: 'POST', body: {
        title, weeklyBudget: String(budget), placement: search ? 'PLACEMENT_TOP_PROMOTION' : 'PLACEMENT_SEARCH_AND_CATEGORY',
        productAutopilotStrategy: strategy,
      } };
    }
  }
  if (!campaign || !campaignDigits.test(campaign.id) || !campaignActions(platform, campaign).includes(command as CampaignAction)) return null;
  const id = campaign.id;
  if (wb) {
    const advertId = wbId(id);
    if (!advertId) return null;
    if (command === 'rename' && title && title.length <= 100) return { path: '/adv/v0/rename', method: 'POST', body: { advertId, name: title } };
    if (command === 'budget' && budget && /^\d{1,12}$/.test(text(input.amount)) && [0, 1, 3].includes(Number(input.funding))) {
      return { path: '/adv/v1/budget/deposit?id=' + id, method: 'POST', body: { sum: budget, type: Number(input.funding), return: true } };
    }
    if (command === 'start' || command === 'pause' || command === 'stop') return wbCampaignStatusCommand(id, command);
    if (command === 'daily-limit') {
      const limit = campaignMoney(input.amount, 100);
      if (input.enabled === 'off') return { path: '/api/advert/v0/daily-limits', method: 'PUT', body: { advertIds: [advertId], enabled: false } };
      if (input.enabled === 'on' && limit && limit >= 1000) return {
        path: '/api/advert/v0/daily-limits', method: 'PUT',
        body: { advertIds: [advertId], enabled: true, dailyLimit: limit, carryOverEnabled: input.carryOver === 'on' },
      };
    }
    if (command === 'placements' && zonesValid) return { path: '/adv/v0/auction/placements', method: 'PUT', body: {
      placements: [{ advert_id: advertId, placements: { search: placements.includes('search'), recommendations: placements.includes('recommendations') } }],
    } };
    if (productsValid && (command === 'add' || command === 'remove')) return { path: '/adv/v0/auction/nms', method: 'PATCH', body: {
      nms: [{ advert_id: advertId, nms: { [command === 'add' ? 'add' : 'delete']: productIds.map(Number) } }],
    } };
    const bid = campaignMoney(input.amount, 100);
    if (command === 'bid' && productsValid && bid && /^[a-z]+$/.test(text(input.placement)) &&
        ['search', 'recommendations', 'combined'].includes(text(input.placement)) &&
        (!campaign.placements?.length || campaign.placements.includes(text(input.placement)))) return {
      path: '/api/advert/v1/bids', method: 'PATCH', body: {
        bids: [{ advert_id: advertId, nm_bids: productIds.map(nmId => ({ nm_id: Number(nmId), bid_kopecks: bid, placement: input.placement })) }],
      },
    };
    return null;
  }
  const path = root + '/' + id;
  if (command === 'start' || command === 'pause') return { path: path + (command === 'start' ? '/activate' : '/deactivate'), method: 'POST', body: { campaignId: id } };
  if (command === 'budget' && budget) return { path, method: 'PATCH', body: { [ozonBudgetMode(campaign) === 'daily' ? 'dailyBudget' : 'weeklyBudget']: String(budget) } };
  if (command === 'dates') {
    const dates = [text(input.from), text(input.to)];
    const valid = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
    const [fromDate, toDate] = dates;
    if ((fromDate || toDate) && dates.every(date => !date || valid(date)) && (!fromDate || !toDate || fromDate <= toDate)) {
      return { path, method: 'PATCH', body: { ...(fromDate ? { fromDate } : {}), ...(toDate ? { toDate } : {}) } };
    }
  }
  if (productsValid && command === 'add') {
    const rawTarget = text(input.amount).trim();
    const targetCir = rawTarget ? Number(rawTarget.replace(',', '.')) : undefined;
    if (targetCir !== undefined && (campaign.strategy !== 'TARGET_CIR' || !(targetCir >= 10 && targetCir <= 100))) return null;
    return { path: path + '/products', method: 'POST', body: { bids: productIds.map(sku => ({ sku, ...(targetCir !== undefined ? { targetCir } : {}) })) } };
  }
  if (productsValid && command === 'remove') return { path: path + '/products/delete', method: 'POST', body: { sku: productIds } };
  if (productsValid && command === 'bid') {
    const value = campaignMoney(input.amount, 1_000_000);
    const targetCir = typeof input.amount === 'string' ? Number(input.amount.replace(',', '.')) : NaN;
    const topPosition = text(input.amount);
    const bid = campaign.strategy === 'TARGET_BIDS' && value ? { bid: String(value) }
      : campaign.strategy === 'TARGET_CIR' && targetCir >= 10 && targetCir <= 100 ? { targetCir }
        : campaign.strategy === 'TOP_PROMOTION' && ['4', '12', '20', '30'].includes(topPosition) ? { topPosition } : null;
    if (bid) return { path: path + '/products', method: 'PUT', body: { bids: productIds.map(sku => ({ sku, ...bid })) } };
  }
  return null;
}

export async function submitCampaignCommand(platform: 'ozon' | 'wildberries', credentials: OzonStoreCredentials,
  operation: CampaignRequest, reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>) {
  const url = (platform === 'ozon' ? 'https://api-performance.ozon.ru' : 'https://advert-api.wildberries.ru') + operation.path;
  const headers = platform === 'ozon' ? await performanceHeaders(credentials) : { Authorization: credentials.apiKey };
  const defer = await reserve(url);
  const requestedAt = new Date().toISOString();
  const response = await fetch(url, {
    method: operation.method, headers: { ...headers, 'Content-Type': 'application/json' },
    body: operation.body ? JSON.stringify(operation.body) : undefined,
    signal: AbortSignal.timeout(20_000), redirect: 'error',
  }).catch(() => undefined);
  if (!response || response.status === 408 || response.status >= 500) return { accepted: false, campaignId: null, requestedAt };
  if (response.status === 429) throw new SyncDeferred(await defer(response.headers), 'provider');
  if (!response.ok) throw new SyncRejected(response.status);
  const result: unknown = await response.json().catch(() => null);
  if (platform === 'wildberries' && operation.path === '/api/advert/v0/daily-limits') {
    const limits = list(record(result).adverts);
    const rejected = limits.find(row => row.belowMinLimit === true);
    if (rejected) {
      const minimum = number(rejected.requiredLimit);
      throw new Error(minimum === null ? 'ВБ отклонил слишком низкий дневной лимит.' : 'Дневной лимит ниже минимума ВБ: ' +
        (minimum / 100).toLocaleString('ru-RU') + ' в валюте магазина.');
    }
    if (!limits.length) return { accepted: false, campaignId: null, requestedAt };
  }
  if (operation.path === '/api/advert/v1/normquery/bids') {
    if (list(record(result).failed).length) throw new Error('ВБ отклонил ставку для поискового кластера.');
    if (!list(record(result).success).length) return { accepted: false, campaignId: null, requestedAt };
  }
  const id = text(record(result).campaignId ?? result);
  return { accepted: true, campaignId: campaignDigits.test(id) ? id : null, requestedAt };
}
