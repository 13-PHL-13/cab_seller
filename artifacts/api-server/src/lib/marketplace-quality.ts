import { providerFetch, SyncRejected } from './sync-context.ts';
import type { WbFinanceDay } from './marketplace-finance.ts';

const ozon = 'https://api-seller.ozon.ru';
const wb = 'https://seller-analytics-api.wildberries.ru';

export const qualitySources = {
  rating: { url: ozon + '/v1/rating/summary', marketplace: 'ozon' },
  history: { url: ozon + '/v1/rating/history', marketplace: 'ozon' },
  index: { url: ozon + '/v1/rating/index/fbs/info', marketplace: 'ozon' },
  postings: { url: ozon + '/v1/rating/index/fbs/posting/list', marketplace: 'ozon' },
  measurements: { url: wb + '/api/analytics/v1/warehouse-measurements', marketplace: 'wildberries' },
  penalties: { url: wb + '/api/analytics/v1/measurement-penalties', marketplace: 'wildberries' },
  deductions: { url: wb + '/api/analytics/v1/deductions', marketplace: 'wildberries' },
  antifraud: { url: wb + '/api/v1/analytics/antifraud-details', marketplace: 'wildberries' },
  labeling: { url: wb + '/api/v1/analytics/goods-labeling', marketplace: 'wildberries' },
  blocked: { url: wb + '/api/v1/analytics/banned-products/blocked', marketplace: 'wildberries' },
} as const;

export type QualitySource = keyof typeof qualitySources;
type ApiRecord = Record<string, unknown>;
type QualityRow = {
  id: string; title: string; date?: string; detail?: string; value?: number;
  previous?: number; unit?: string; charge?: number; reversal?: number; currency?: string; photos?: string[]; sellerSku?: string;
  productId?: string; rowId?: string; reason?: string; orderAmount?: number; itemId?: string;
  dimensions?: { length: number; width: number; height: number };
};

export function isQualitySource(value: unknown): value is QualitySource {
  return typeof value === 'string' && Object.hasOwn(qualitySources, value);
}

const obj = (value: unknown): ApiRecord => value !== null && typeof value === 'object' ? value as ApiRecord : {};
const list = (value: unknown) => Array.isArray(value) ? value.map(obj) : [];
const str = (value: unknown) => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const num = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const join = (values: unknown[], suffix: string) => values.every(value => num(value) !== undefined) ? values.join(' × ') + suffix : '';
function requiredList(value: unknown, field: string) {
  if (!Array.isArray(value) || value.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('Ответ площадки в неизвестном формате · ожидался список ' + field + '.');
  }
  return list(value);
}
const reports = (row: ApiRecord) => requiredList(obj(row.data).reports, 'data.reports');
const knownRatings = {
  rating_on_time: 'Доставки вовремя',
  rating_review_avg_score_total: 'Средняя оценка товаров',
  rating_ssl: 'Качество работы по FBO',
  rating_on_time_supply_delivery: 'Поставки вовремя',
  rating_order_accuracy: 'Поставки без расхождений',
  rating_on_time_supply_cancellation: 'Поставки закрыты вовремя',
  rating_reaction_time: 'Время до первого ответа',
  rating_average_response_time: 'Среднее время ответа',
  rating_replied_dialogs_ratio: 'Ответы в течение суток',
  rating_general_indicator_fbs_rfbs: 'Индекс ошибок FBS и rFBS',
};

function photoLinks(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((url): url is string =>
    typeof url === 'string' && /^https:\/\/static-basket-\d+\.(?:wbbasket|wb)\.ru\//i.test(url)
  ).slice(0, 8) : [];
}

const ratingUnits: Record<string, string> = {
  rating_review_avg_score_total: 'из 5',
};

export function parseQuality(source: QualitySource, value: unknown): { rows: QualityRow[]; truncated?: boolean } {
  const response = obj(value);
  if (source === 'rating') return { rows: requiredList(response.groups, 'groups').flatMap(group => requiredList(group.items, 'groups.items').map(item => ({
    id: str(item.rating), title: knownRatings[str(item.rating) as keyof typeof knownRatings] ?? str(item.name || item.rating), value: num(item.current_value),
    previous: num(item.past_value), unit: ({ PERCENT: '%', TIME: 'с' } as Record<string, string>)[str(item.value_type)],
    ...(!['PERCENT', 'TIME'].includes(str(item.value_type)) && { unit: ratingUnits[str(item.rating)] }),
  }))) };
  if (source === 'history') return { rows: requiredList(response.ratings, 'ratings').flatMap(item => requiredList(item.values, 'ratings.values').map(period => ({
    id: str(item.rating) + ':' + str(period.date_to), date: str(period.date_to),
    title: knownRatings[str(item.rating) as keyof typeof knownRatings] ?? str(item.rating), value: num(period.value), unit: ratingUnits[str(item.rating)],
    detail: [str(period.date_from), str(period.date_to)].filter(Boolean).join(' — '),
  }))) };
  if (source === 'index') {
    const index = num(response.index);
    if (index === undefined) throw new Error('Ответ Ozon в неизвестном формате · отсутствует числовой индекс ошибок.');
    return { rows: [{
      id: 'index', title: 'Индекс ошибок FBS и rFBS', value: index, unit: index === 0 ? '%' : undefined, charge: num(response.processing_costs_sum),
      currency: str(response.currency_code), detail: [response.period_from, response.period_to].map(str).filter(Boolean).join(' — ')
        || 'Последние 14 завершённых дней по правилам Ozon.',
    }] };
  }
  if (source === 'postings') return { truncated: response.has_next === true, rows: requiredList(response.errors, 'errors').map(item => ({
    id: str(item.posting_number), title: 'Отправление ' + str(item.posting_number), date: str(item.error_at),
    detail: [item.delivery_schema, item.posting_error_type].map(str).filter(Boolean).join(' · '),
    charge: num(item.charge_price), currency: str(item.charge_price_currency_code),
  })) };
  if (source === 'blocked') return { rows: requiredList(response.report, 'report').map(item => ({
    id: str(item.nmId), title: str(item.title || item.nmId), detail: str(item.reason), sellerSku: str(item.vendorCode), productId: str(item.nmId),
  })) };
  if (source === 'antifraud' || source === 'labeling') return { rows: requiredList(source === 'antifraud' ? response.details : response.report,
    source === 'antifraud' ? 'details' : 'report').map(item => {
    const productId = str(item.nmID);
    if (!productId) throw new Error('Ответ ВБ в неизвестном формате · отсутствует номер товара.');
    const date = str(item.date ?? item.dateFrom);
    const reason = source === 'antifraud' ? 'Самовыкуп' : 'Отсутствует или не распознана маркировка';
    const rowId = source === 'antifraud' ? [productId, date, item.dateTo].join(':') : [productId, date, item.incomeId, item.shkID].join(':');
    return { id: productId, productId, rowId, title: 'Артикул ВБ ' + productId, date, reason,
      detail: source === 'antifraud' ? [date, str(item.dateTo)].filter(Boolean).join(' — ') : reason,
      orderAmount: source === 'antifraud' ? num(item.sum) : undefined,
      charge: source === 'labeling' ? num(item.amount) : undefined, itemId: source === 'labeling' ? str(item.shkID) : undefined,
      currency: str(item.currency) || 'RUB', photos: photoLinks(item.photoUrls) };
  }) };
  const records = reports(response);
  return { truncated: Number(obj(response.data).total) > records.length, rows: records.map(item => {
    const productId = str(item.nmId);
    if (source === 'deductions') {
      const date = str(item.dtBonus);
      const reason = str(item.bonusType) || 'Подмена или неверное вложение';
      return { id: productId, productId, rowId: [productId, date, item.oldShkId, item.newShkId, reason].join(':'),
        title: 'Артикул ВБ ' + productId, date, reason, detail: [reason, str(item.newVendorCode)].filter(Boolean).join(' · '),
        sellerSku: str(item.oldVendorCode), itemId: str(item.oldShkId), charge: num(item.bonusSumm), currency: 'RUB', photos: photoLinks(item.photoUrls) };
    }
    const warehouse = join([item.length, item.width, item.height], ' см');
    const listing = join([item.lengthSup, item.widthSup, item.heightSup], ' см');
    const detail = [
      item.subjectName, warehouse && 'Склад ' + warehouse, listing && 'Карточка ' + listing,
      item.isValid === false && 'Замер отменён',
    ].filter(Boolean).join(' · ');
    const length = num(item.length), width = num(item.width), height = num(item.height);
    const dimensions = item.isValid !== false && length && width && height ? { length, width, height } : undefined;
    return {
      id: productId, productId, title: 'Артикул ВБ ' + productId, date: str(item.dt || item.dtBonus), detail,
      sellerSku: str(item.vendorCode || item.supplierArticle),
      reason: source === 'penalties' ? 'Занижение габаритов' : 'Замер склада',
      value: num(item.volume), unit: 'л', photos: photoLinks(item.photoUrls),
      charge: num(item.penaltyAmount), reversal: num(item.reversalAmount), currency: 'RUB',
      dimensions,
    };
  }) };
}

const dayInMoscow = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit' });
const normalizeReason = (value: string) => value.trim().toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ');

export function wbQualityAccrual(source: QualitySource, row: QualityRow, days: readonly WbFinanceDay[]) {
  if ((source !== 'deductions' && source !== 'labeling') || !row.itemId || !row.productId || !row.date || !row.charge) return null;
  const date = new Date(row.date);
  if (!Number.isFinite(date.getTime())) return null;
  const expectedDate = dayInMoscow.format(date);
  const matches = new Set<string>();
  for (const day of days) {
    if (day.date !== expectedDate) continue;
    for (const operation of day.operations ?? []) {
      const item = operation.wbDeduction;
      if (!operation.id || !item || item.item !== row.itemId || item.product !== row.productId
        || Math.round(item.amount * 100) !== Math.round(row.charge * 100)) continue;
      if (source === 'labeling' ? /маркиров|(?:^|\s)киз(?:\s|$)/i.test(item.reason)
        : normalizeReason(item.reason) === normalizeReason(row.reason ?? '')) matches.add(operation.id);
    }
  }
  return matches.size === 1 ? { date: expectedDate, id: [...matches][0]! } : null;
}

// Persist the normalized rows only.
export function safeQualityPage(path: string, raw: unknown): unknown {
  const source = (Object.keys(qualitySources) as QualitySource[]).find(key => new URL(qualitySources[key].url).pathname === path);
  return source ? parseQuality(source, raw) : { rows: [] };
}

export async function loadQuality(credentials: { apiKey: string; clientId?: string }, source: QualitySource, from = '', to = '') {
  const config = qualitySources[source];
  const url = new URL(config.url);
  const dateFrom = from && new Date(from + 'T00:00:00+03:00').toISOString();
  const dateTo = to && new Date(to + 'T23:59:59.999+03:00').toISOString();
  if (source === 'blocked') {
    url.search = new URLSearchParams({ sort: 'nmId', order: 'asc' }).toString();
  } else if (source === 'antifraud') {
    url.search = new URLSearchParams({ date: to }).toString();
  } else if (source === 'labeling') {
    url.search = new URLSearchParams({ dateFrom: from, dateTo: to }).toString();
  } else if (config.marketplace === 'wildberries') {
    url.search = new URLSearchParams({ dateFrom, dateTo, limit: '1000' }).toString();
  }
  const filter = { date_from: dateFrom, date_to: dateTo };
  const body = source === 'history' ? { ...filter, ratings: Object.keys(knownRatings) }
    : source === 'postings' ? { filter, cursor: '', limit: 100 } : {};
  const init = config.marketplace === 'ozon'
    ? { method: 'POST', headers: { 'Client-Id': credentials.clientId ?? '', 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : { method: 'GET', headers: { Authorization: credentials.apiKey } };
  const result = await providerFetch(url.toString(), init as RequestInit);
  if (!result.ok) throw new SyncRejected(result.status);
  if (result.status === 204) return { rows: [] };
  const data = await result.json();
  // The shared loader projects the response before saving and replaying it.
  return Array.isArray(obj(data).rows) ? data as ReturnType<typeof parseQuality> : parseQuality(source, data);
}
