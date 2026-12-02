import { providerFetch, SyncRejected } from './sync-context';

const ozon = 'https://api-seller.ozon.ru';
const wb = 'https://seller-analytics-api.wildberries.ru';

export const qualitySources = {
  rating: { url: ozon + '/v1/rating/summary', marketplace: 'ozon' },
  history: { url: ozon + '/v1/rating/history', marketplace: 'ozon' },
  index: { url: ozon + '/v1/rating/index/fbs/info', marketplace: 'ozon' },
  postings: { url: ozon + '/v1/rating/index/fbs/posting/list', marketplace: 'ozon' },
  measurements: { url: wb + '/api/analytics/v1/warehouse-measurements', marketplace: 'wildberries' },
  penalties: { url: wb + '/api/analytics/v1/measurement-penalties', marketplace: 'wildberries' },
  blocked: { url: wb + '/api/v1/analytics/banned-products/blocked', marketplace: 'wildberries' },
} as const;

export type QualitySource = keyof typeof qualitySources;
type ApiRecord = Record<string, unknown>;
type QualityRow = {
  id: string; title: string; date?: string; detail?: string; value?: number;
  previous?: number; unit?: string; charge?: number; reversal?: number; currency?: string; photos?: string[]; sellerSku?: string;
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
const reports = (row: ApiRecord) => list(obj(row.data).reports);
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

export function parseQuality(source: QualitySource, value: unknown): { rows: QualityRow[]; truncated?: boolean } {
  const response = obj(value);
  if (source === 'rating') return { rows: list(response.groups).flatMap(group => list(group.items).map(item => ({
    id: str(item.rating), title: str(item.name || item.rating), value: num(item.current_value),
    previous: num(item.past_value), unit: ({ PERCENT: '%', TIME: 'с' } as Record<string, string>)[str(item.value_type)],
  }))) };
  if (source === 'history') return { rows: list(response.ratings).flatMap(item => list(item.values).map(period => ({
    id: str(item.rating) + ':' + str(period.date_to), date: str(period.date_to),
    title: knownRatings[str(item.rating) as keyof typeof knownRatings] ?? str(item.rating), value: num(period.value),
  }))) };
  if (source === 'index') return { rows: [{
    id: 'index', title: 'Индекс ошибок FBS и rFBS', value: num(response.index), charge: num(response.processing_costs_sum),
    currency: str(response.currency_code), detail: [response.period_from, response.period_to].map(str).filter(Boolean).join(' — '),
  }].filter(row => row.value !== undefined) };
  if (source === 'postings') return { truncated: response.has_next === true, rows: list(response.errors).map(item => ({
    id: str(item.posting_number), title: 'Отправление ' + str(item.posting_number), date: str(item.error_at),
    detail: [item.delivery_schema, item.posting_error_type].map(str).filter(Boolean).join(' · '),
    charge: num(item.charge_price), currency: str(item.charge_price_currency_code),
  })) };
  if (source === 'blocked') return { rows: list(response.report).map(item => ({
    id: str(item.nmId), title: str(item.title || item.nmId), detail: str(item.reason), sellerSku: str(item.vendorCode),
  })) };
  const records = reports(response);
  return { truncated: Number(obj(response.data).total) > records.length, rows: records.map(item => {
    const warehouse = join([item.length, item.width, item.height], ' см');
    const listing = join([item.lengthSup, item.widthSup, item.heightSup], ' см');
    const detail = [
      item.subjectName, warehouse && 'Склад ' + warehouse, listing && 'Карточка ' + listing,
      item.isValid === false && 'Замер отменён',
    ].filter(Boolean).join(' · ');
    const length = num(item.length), width = num(item.width), height = num(item.height);
    const dimensions = item.isValid !== false && length && width && height ? { length, width, height } : undefined;
    return {
      id: str(item.nmId), title: 'Артикул ВБ ' + str(item.nmId), date: str(item.dt || item.dtBonus), detail,
      value: num(item.volume), unit: 'л', photos: photoLinks(item.photoUrls),
      charge: num(item.penaltyAmount), reversal: num(item.reversalAmount), currency: 'RUB',
      dimensions,
    };
  }) };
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
  const data = await result.json();
  // The shared loader projects the response before saving and replaying it.
  return Array.isArray(obj(data).rows) ? data as ReturnType<typeof parseQuality> : parseQuality(source, data);
}
