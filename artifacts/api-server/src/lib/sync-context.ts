import { AsyncLocalStorage } from 'node:async_hooks';

const moscowTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow' });
export const marketplaceSyncTime = (time: number | string) => {
  const date = new Date(time);
  return Number.isFinite(date.getTime()) ? moscowTime.format(date) + ' МСК' : '—';
};

export type SyncProblem = 'subscription' | 'credential' | 'permission' | 'rate-limit' | 'transport' | 'provider' | 'response-shape';

export function savedSyncProblem(message: string | null | undefined): SyncProblem | null {
  if (!message) return null;
  if (/ограничени[ея] подписки|требуется premium/i.test(message)) return 'subscription';
  if (/HTTP 401|ключ (?:отклон[её]н|просрочен)/i.test(message)) return 'credential';
  if (/HTTP 403|недостаточно прав/i.test(message)) return 'permission';
  if (/HTTP 429|интервал запросов|лимит запросов/i.test(message)) return 'rate-limit';
  if (/тайм-?аут|сетев|DNS|TLS|TCP/i.test(message)) return 'transport';
  if (/неожиданн[ыо]й? формат ответа|ответ.*неизвестном формате|ответ.*не содержит список/i.test(message)) return 'response-shape';
  return 'provider';
}

export class SyncDeferred extends Error {
  readonly retryAt: number;
  readonly reason: 'budget' | 'provider' | 'network';
  readonly problem: SyncProblem;
  constructor(retryAt: number, reason: 'budget' | 'provider' | 'network' = 'budget', detail?: string, problem?: SyncProblem) {
    super(`${detail ? detail+' ' : ''}Данные загружаются в фоне. Следующая попытка: ${marketplaceSyncTime(retryAt)}.`);
    this.retryAt = retryAt;
    this.reason = reason;
    this.problem = problem ?? (reason === 'budget' ? 'rate-limit' : reason === 'network' ? 'transport' : 'provider');
  }
}
export class SyncRejected extends Error {
  readonly status: number;
  readonly reason: 'subscription' | 'other';
  readonly problem: SyncProblem;
  constructor(status: number,reason:'subscription'|'other'='other', diagnostic?: string) {
    super(reason==='subscription' ? 'Ozon: данные не загружены из-за ограничения подписки. Требуется Premium Plus или Premium Pro.' : `Площадка отклонила запрос (HTTP ${status}).` + (diagnostic ? ` ${diagnostic}` : ''));
    this.status=status;
    this.reason=reason;
    this.problem = reason === 'subscription' ? 'subscription' : status === 401 ? 'credential' : status === 403 ? 'permission' : 'provider';
  }
}

export type SyncContext = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  deferredUntil: number[];
  deferredErrors?: SyncDeferred[];
  sourceTimes?: number[];
  inventoryProgress?: unknown;
};
export const syncContext = new AsyncLocalStorage<SyncContext>();

// Provider parsers remain independently testable; only a worker supplies persistence.
export function providerFetch(url: string, init: RequestInit): Promise<Response> {
  return syncContext.getStore()?.fetch(url, init) ?? fetch(url, init);
}

export function providerTransportFailure(error: unknown): string {
  const reasons: Record<string, string> = {
    ENOTFOUND: 'DNS не нашёл адрес провайдера',
    EAI_AGAIN: 'DNS временно не ответил',
    EHOSTUNREACH: 'сервер провайдера недостижим',
    ENETUNREACH: 'нет маршрута к сети провайдера',
    ECONNREFUSED: 'сетевое соединение отклонено',
    ECONNRESET: 'сетевое соединение сброшено',
    UND_ERR_SOCKET: 'провайдер закрыл соединение до ответа',
    UND_ERR_CONNECT_TIMEOUT: 'таймаут подключения',
    UND_ERR_HEADERS_TIMEOUT: 'таймаут получения заголовков HTTP',
    ETIMEDOUT: 'таймаут сетевого соединения',
    CERT_HAS_EXPIRED: 'истёк срок HTTPS-сертификата',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'не подтверждён HTTPS-сертификат',
    SELF_SIGNED_CERT_IN_CHAIN: 'не подтверждена цепочка HTTPS-сертификатов',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'не подтверждена цепочка HTTPS-сертификатов',
    ERR_TLS_CERT_ALTNAME_INVALID: 'HTTPS-сертификат выдан для другого домена',
    ERR_SSL_WRONG_VERSION_NUMBER: 'ошибка согласования TLS',
  };
  const pending = [error];
  const matched = new Set<string>();
  for (let i = 0; i < pending.length && i < 12; i++) {
    const item = pending[i];
    if (!item || typeof item !== 'object') continue;
    const { name, code, cause, errors } = item as { name?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
    if (name === 'TimeoutError') matched.add('истекло время ожидания ответа');
    if (typeof code === 'string' && Object.hasOwn(reasons, code)) matched.add(reasons[code]! + ` (${code})`);
    if (cause) pending.push(cause);
    if (Array.isArray(errors)) pending.push(...errors.slice(0, 4));
  }
  return matched.size ? [...matched].join(', ') : 'сетевой клиент не получил HTTP-ответ';
}

export function retryAtFromHeaders(headers: Headers, now: number, fallbackMs: number): number {
  const candidates: number[] = [];
  const seconds = headers.get('X-Ratelimit-Retry');
  if (seconds !== null && seconds.trim() && Number.isFinite(Number(seconds)) && Number(seconds) >= 0) {
    candidates.push(now + Math.max(1000, Number(seconds) * 1000));
  }
  const retry = headers.get('Retry-After');
  if (retry !== null && retry.trim()) {
    if (Number.isFinite(Number(retry)) && Number(retry) >= 0) candidates.push(now + Math.max(1000, Number(retry) * 1000));
    else {
      const date = Date.parse(retry);
      if (Number.isFinite(date)) candidates.push(Math.max(now + 1000, date));
    }
  }
  if (candidates.length) return Math.max(...candidates);
  // WB Reset is a duration, unlike GitHub's epoch timestamp.
  const reset = headers.get('X-Ratelimit-Reset');
  return now + Math.max(fallbackMs, reset && Number.isFinite(Number(reset)) ? Number(reset) * 1000 : 0);
}

export function deferredRetryAt(error: SyncDeferred, failures: number, now: number, capMinutes: number): number {
  if (error.reason === 'budget') return error.retryAt;
  const backoffMinutes = Math.min(capMinutes, 2 ** Math.min(Math.max(0, failures - 1), 7));
  return Math.max(error.retryAt, now + backoffMinutes * 60_000);
}

export function syncPolicy(url: string): { group: string; interval: number; ttl: number } {
  const { hostname, pathname } = new URL(url);
  // Conservative ordinary Basic profiles, official snapshot 2026-10-18.
  // Response headers can extend these waits, never shorten them.
  if (hostname.endsWith('.wildberries.ru')) {
    if (hostname === 'content-api.wildberries.ru' && ['/content/v2/cards/error/list', '/content/v2/cards/limits'].includes(pathname)) {
      return { group: 'wb:card-limits', interval: 30 * 60_000, ttl: 2 * 3600_000 };
    }
    if (pathname.includes('/sales-funnel/')) return { group: 'wb:funnel', interval: 30 * 60_000, ttl: 2 * 3600_000 };
    if (pathname === '/api/v1/supplier/sales') return { group: 'wb:sales', interval: 2 * 3600_000, ttl: 2 * 3600_000 };
    if (pathname === '/api/v1/supplier/orders') return { group: 'wb:orders', interval: 3 * 3600_000, ttl: 6 * 3600_000 };
    if (pathname === '/api/analytics/v1/order-feed') return { group: 'wb:order-feed', interval: 3 * 3600_000, ttl: 6 * 3600_000 };
    if (hostname === 'returns-api.wildberries.ru') return { group: 'wb:claims', interval: 3600_000, ttl: 3600_000 };
    if (hostname === 'feedbacks-api.wildberries.ru') return { group: 'wb:inbox', interval: 12 * 60_000, ttl: 3600_000 };
    if (hostname === 'buyer-chat-api.wildberries.ru') return { group: 'wb:chat:' + pathname, interval: 3600_000, ttl: 3600_000 };
    if (pathname === '/api/communications/v2/news') return { group: 'wb:news', interval: 3600_000, ttl: 6 * 3600_000 };
    if (hostname === 'documents-api.wildberries.ru') return { group: 'wb:documents:' + pathname, interval: 24 * 3600_000, ttl: 24 * 3600_000 };
    if (pathname === '/api/v2/stocks-report/products/products') return { group: 'wb:stock-summary', interval: 60 * 60_000, ttl: 2 * 3600_000 };
    if (pathname === '/api/v1/warehouse_remains') return { group: 'wb:warehouse-remains:create', interval: 3600_000, ttl: 2 * 3600_000 };
    if (pathname.startsWith('/api/v1/warehouse_remains/tasks/')) {
      const status = pathname.endsWith('/status');
      return { group: 'wb:warehouse-remains:' + (status ? 'status' : 'download'), interval: 15 * 60_000, ttl: status ? 0 : 2 * 3600_000 };
    }
    if (pathname.includes('/stocks-report/')) return { group: 'wb:stocks-report', interval: 20_000, ttl: 3600_000 };
    if (hostname === 'marketplace-api.wildberries.ru' && /^\/api\/v3\/stocks\/[1-9]\d*$/.test(pathname)) return { group: 'wb:stock-edit', interval: 30_000, ttl: 3600_000 };
    if (['/api/analytics/v1/warehouse-measurements', '/api/analytics/v1/measurement-penalties', '/api/v1/analytics/banned-products/blocked',
      '/api/analytics/v1/deductions', '/api/v1/analytics/antifraud-details', '/api/v1/analytics/goods-labeling'].includes(pathname)) {
      return { group: 'wb:quality:' + pathname, interval: 6 * 3600_000, ttl: 6 * 3600_000 };
    }
    if (hostname === 'supplies-api.wildberries.ru') {
      if (pathname.startsWith('/api/supplies/v1/discrepancies/')) return { group: 'wb:supply-discrepancies', interval: 60_000, ttl: 3600_000 };
      if (pathname.startsWith('/api/supplies/v1/drafts')) return { group: 'wb:supply-drafts', interval: 2000, ttl: 30000 };
      return { group: pathname === '/api/v1/supplies' ? 'wb:supplies' : 'wb:' + pathname.replace(/\/\d+(?=\/|$)/, '/:id'), interval: 30 * 60_000, ttl: 3600_000 };
    }
    if (pathname.startsWith('/api/v1/tariffs/')) return { group: 'wb:tariffs:' + pathname, interval: 3600_000, ttl: 24 * 3600_000 };
    if (hostname === 'advert-api.wildberries.ru' && pathname === '/api/advert/v4/fullstats') return { group: 'wb:ads-stats', interval: 3600_000, ttl: 6 * 3600_000 };
    if (hostname === 'content-api.wildberries.ru' && pathname.startsWith('/content/v3/media/')) {
      return { group: 'wb:media', interval: 30 * 60_000, ttl: 0 };
    }
    if (hostname === 'advert-api.wildberries.ru' && /\/normquery\/(get-(bids|minus)|set-minus|bids)$/.test(pathname)) {
      return { group: 'wb:cluster:' + pathname, interval: 12 * 60_000, ttl: pathname.includes('/get-') ? 12 * 60_000 : 0 };
    }
    if (hostname === 'advert-api.wildberries.ru' && pathname === '/adv/v1/normquery/stats') return { group: 'wb:search-clusters', interval: 30 * 60_000, ttl: 6 * 3600_000 };
    if (hostname === 'advert-api.wildberries.ru' && /^\/(?:adv\/v(?:0|1|2)\/(?:auction\/(?:nms|placements)|seacat\/save-ad|budget\/deposit|rename|start|pause|stop)|api\/advert\/(?:v1\/bids|v0\/daily-limits))$/.test(pathname)) {
      return { group: 'wb:campaign-write:' + pathname, interval: 12 * 60_000, ttl: 0 };
    }
    if (hostname === 'advert-api.wildberries.ru' && pathname === '/adv/v1/promotion/count') return { group: 'wb:ads-count', interval: 15 * 60_000, ttl: 15 * 60_000 };
    if (hostname === 'advert-api.wildberries.ru' && pathname === '/api/advert/v3/adverts') return { group: 'wb:ads-list', interval: 60 * 60_000, ttl: 6 * 3600_000 };
    if (hostname === 'advert-api.wildberries.ru' && pathname === '/api/advert/v2/budget') return { group: 'wb:ads-budget', interval: 15 * 60_000, ttl: 3600_000 };
    if (hostname === 'advert-api.wildberries.ru' && pathname === '/api/advert/v0/bids/recommendations') return { group: 'wb:ads-recommended-bid', interval: 3 * 60_000, ttl: 3600_000 };
    if (hostname === 'dp-calendar-api.wildberries.ru') return { group: 'wb:calendar', interval: 60 * 60_000, ttl: 6 * 3600_000 };
    if (pathname.includes('/sales-reports/')) return { group: 'wb:finance', interval: 12 * 3600_000, ttl: 12 * 3600_000 };
    if (pathname === '/api/analytics/v1/item-returns') return { group: 'wb:item-returns', interval: 30 * 60_000, ttl: 3600_000 };
    if (pathname === '/api/v1/account/balance') return { group: 'wb:balance', interval: 24 * 3600_000, ttl: 24 * 3600_000 };
    if (hostname.startsWith('discounts-prices-api.')) return { group: 'wb:prices', interval: 15 * 60_000, ttl: 6 * 3600_000 };
    return { group: `wb:${hostname}`, interval: 60_000, ttl: 6 * 3600_000 };
  }
  if (hostname === 'api-seller.ozon.ru') {
    if (pathname === '/v1/product/import/info') return { group: 'ozon:' + pathname, interval: 1000, ttl: 5 * 60_000 };
    if (pathname === '/v2/products/stocks') return { group: 'ozon:stock-edit', interval: 30_000, ttl: 3600_000 };
    if(pathname==='/v1/seller/info')return {group:'ozon:subscription',interval:1000,ttl:3600_000};
    if (pathname === '/v1/finance/accrual/types') {
      return { group: 'ozon:/v1/finance/accrual/by-day', interval: 1000, ttl: 24 * 3600_000 };
    }
    // 50/day baseline for analytics; use one shared budget for all dimensions.
    if (pathname === '/v1/analytics/data') return { group: 'ozon:analytics', interval: 60_000, ttl: 2 * 3600_000 };
    if (/^\/v[34]\/posting\/fb[os]\/list$/.test(pathname)) return { group: 'ozon:' + pathname, interval: 1000, ttl: 5 * 60_000 };
    if (pathname === '/v1/returns/list') return { group: 'ozon:' + pathname, interval: 5000, ttl: 20 * 60_000 };
    if (pathname === '/v4/product/info/stocks') return { group: 'ozon:' + pathname, interval: 1000, ttl: 30 * 60_000 };
    return { group: `ozon:${pathname}`, interval: 1000, ttl: pathname.includes('/finance/') || pathname.startsWith('/v2/conditional-cancellation/') || pathname.startsWith('/v2/returns/rfbs/') ? 3600_000 : 6 * 3600_000 };
  }
  if (hostname === 'api-performance.ozon.ru') {
    const group = 'ozon:performance:' + pathname.replace(/^(\/api\/client\/campaign\/)[1-9]\d{0,19}(?=\/)/, '$1:id');
    return { group, interval: pathname.endsWith('/orders/generate') ? 60_000 : 1000, ttl: 6 * 3600_000 };
  }
  throw new Error('Этот адрес не разрешён общему загрузчику.');
}

export function assertReplaySafe(url: string, method: string): void {
  const target = new URL(url);
  if (method.toUpperCase() === 'GET' && target.origin === 'https://seller-analytics-api.wildberries.ru'
    && /^\/api\/v1\/warehouse_remains(?:\/tasks\/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\/(?:status|download))?$/i.test(target.pathname)) return;
  if (method.toUpperCase() === 'GET' && target.origin === 'https://api-performance.ozon.ru'
    && /^\/api\/client\/campaign\/[1-9]\d{0,19}\/(?:v2\/products|objects)$/.test(target.pathname)) return;
  if (method.toUpperCase() === 'GET' && target.origin === 'https://supplies-api.wildberries.ru'
    && /^(?:\/api\/v1\/supplies\/[1-9]\d{0,18}(?:\/(?:goods|package))?|\/api\/supplies\/v1\/discrepancies\/[1-9]\d{0,18})$/.test(target.pathname)) return;
  const allowed = new Set([
    'POST https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products',
    'POST https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/products/history',
    'POST https://seller-analytics-api.wildberries.ru/api/analytics/v3/sales-funnel/grouped/history',
    'GET https://statistics-api.wildberries.ru/api/v1/supplier/sales',
    'GET https://statistics-api.wildberries.ru/api/v1/supplier/orders',
    'POST https://seller-analytics-api.wildberries.ru/api/analytics/v1/order-feed',
    'GET https://returns-api.wildberries.ru/api/v1/claims',
    'GET https://marketplace-api.wildberries.ru/api/v3/click-collect/orders/new',
    'GET https://marketplace-api.wildberries.ru/api/v3/dbs/orders/new',
    'GET https://marketplace-api.wildberries.ru/api/v3/dbw/orders/new',
    'GET https://feedbacks-api.wildberries.ru/api/v1/questions',
    'GET https://feedbacks-api.wildberries.ru/api/v1/feedbacks',
    'GET https://buyer-chat-api.wildberries.ru/api/v1/seller/chats',
    'GET https://buyer-chat-api.wildberries.ru/api/v1/seller/events',
    'GET https://common-api.wildberries.ru/api/communications/v2/news',
    'GET https://documents-api.wildberries.ru/api/v1/documents/list',
    'POST https://api-seller.ozon.ru/v3/chat/list',
    'POST https://api-seller.ozon.ru/v3/chat/history',
    'POST https://seller-analytics-api.wildberries.ru/api/analytics/v1/stocks-report/wb-warehouses',
    'POST https://seller-analytics-api.wildberries.ru/api/v2/stocks-report/products/products',
    'POST https://seller-analytics-api.wildberries.ru/api/analytics/v1/stocks-report/seller-warehouses',
    'GET https://seller-analytics-api.wildberries.ru/api/analytics/v1/warehouse-measurements',
    'GET https://seller-analytics-api.wildberries.ru/api/analytics/v1/measurement-penalties',
    'GET https://seller-analytics-api.wildberries.ru/api/analytics/v1/deductions',
    'GET https://seller-analytics-api.wildberries.ru/api/v1/analytics/antifraud-details',
    'GET https://seller-analytics-api.wildberries.ru/api/v1/analytics/goods-labeling',
    'GET https://seller-analytics-api.wildberries.ru/api/v1/analytics/banned-products/blocked',
    'POST https://supplies-api.wildberries.ru/api/v1/supplies',
    'GET https://marketplace-api.wildberries.ru/api/v3/warehouses',
    'GET https://common-api.wildberries.ru/api/v1/tariffs/box',
    'GET https://common-api.wildberries.ru/api/v1/tariffs/pallet',
    'GET https://common-api.wildberries.ru/api/v1/tariffs/return',
    'POST https://api-seller.ozon.ru/v4/product/info/stocks',
    'POST https://api-seller.ozon.ru/v1/analytics/stocks',
    'POST https://api-seller.ozon.ru/v2/product/info/stocks-by-warehouse/fbs',
    'POST https://api-seller.ozon.ru/v1/seller/ozon-logistics/info',
    'POST https://api-seller.ozon.ru/v1/warehouse/fbs/pickup/planning/list',
    'POST https://api-seller.ozon.ru/v1/warehouse/fbs/pickup/history/list',
    'POST https://api-seller.ozon.ru/v1/rating/summary',
    'POST https://api-seller.ozon.ru/v1/rating/history',
    'POST https://api-seller.ozon.ru/v1/rating/index/fbs/info',
    'POST https://api-seller.ozon.ru/v1/rating/index/fbs/posting/list',
    'POST https://api-seller.ozon.ru/v2/warehouse/list',
    'POST https://api-seller.ozon.ru/v3/supply-order/list',
    'POST https://api-seller.ozon.ru/v3/supply-order/get',
    'POST https://api-seller.ozon.ru/v1/supply-order/bundle',
    'POST https://api-seller.ozon.ru/v1/removal/from-stock/list',
    'POST https://api-seller.ozon.ru/v1/removal/from-supply/list',
    'GET https://advert-api.wildberries.ru/api/advert/v3/adverts',
    'GET https://advert-api.wildberries.ru/api/advert/v0/bids/recommendations',
    'POST https://advert-api.wildberries.ru/api/advert/v2/budget',
    'GET https://advert-api.wildberries.ru/adv/v1/balance',
    'GET https://advert-api.wildberries.ru/api/advert/v0/daily-limits',
    'GET https://seller-analytics-api.wildberries.ru/api/analytics/v1/item-returns',
    'GET https://advert-api.wildberries.ru/api/advert/v4/fullstats',
    'POST https://advert-api.wildberries.ru/adv/v1/normquery/stats',
    'POST https://advert-api.wildberries.ru/adv/v0/normquery/get-bids',
    'POST https://advert-api.wildberries.ru/adv/v0/normquery/get-minus',
    'GET https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions',
    'GET https://dp-calendar-api.wildberries.ru/api/v1/calendar/promotions/nomenclatures',
    'POST https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed',
    'GET https://finance-api.wildberries.ru/api/v1/account/balance',
    'POST https://content-api.wildberries.ru/content/v2/get/cards/list',
    'POST https://content-api.wildberries.ru/content/v2/cards/error/list',
    'POST https://content-api.wildberries.ru/content/v2/get/cards/trash',
    'GET https://discounts-prices-api.wildberries.ru/api/v2/list/goods/filter',
    'POST https://api-seller.ozon.ru/v1/analytics/data',
    'POST https://api-seller.ozon.ru/v1/product/import/info',
    'POST https://api-seller.ozon.ru/v1/analytics/product-queries/details',
    'POST https://api-seller.ozon.ru/v1/analytics/product-queries',
    'POST https://api-seller.ozon.ru/v1/seller/info',
    'POST https://api-seller.ozon.ru/v2/review/count',
    'POST https://api-seller.ozon.ru/v1/question/count',
    'POST https://api-seller.ozon.ru/v2/review/list',
    'POST https://api-seller.ozon.ru/v2/review/info',
    'POST https://api-seller.ozon.ru/v1/question/list',
    'POST https://api-seller.ozon.ru/v1/roles',
    'POST https://api-seller.ozon.ru/v1/description-category/tree',
    'POST https://api-seller.ozon.ru/v1/finance/accrual/by-day',
    'POST https://api-seller.ozon.ru/v1/finance/cash-flow-statement/list',
    'POST https://api-seller.ozon.ru/v1/finance/accrual/types',
    'POST https://api-seller.ozon.ru/v1/finance/realization/by-day',
    'POST https://api-seller.ozon.ru/v3/product/list',
    'POST https://api-seller.ozon.ru/v3/product/info/list',
    'POST https://api-seller.ozon.ru/v5/product/info/prices',
    'POST https://api-seller.ozon.ru/v1/product/certificate/list',
    'POST https://api-seller.ozon.ru/v1/brand/company-certification/list',
    'POST https://api-seller.ozon.ru/v3/posting/fbo/list',
    'POST https://api-seller.ozon.ru/v4/posting/fbs/list',
    'POST https://api-seller.ozon.ru/v1/returns/list',
    'POST https://api-seller.ozon.ru/v2/conditional-cancellation/list',
    'POST https://api-seller.ozon.ru/v2/returns/rfbs/list',
    'GET https://api-seller.ozon.ru/v1/actions',
    'POST https://api-seller.ozon.ru/v2/actions/products',
    'POST https://api-seller.ozon.ru/v2/actions/candidates',
    'POST https://api-seller.ozon.ru/v1/seller-actions/list',
    'POST https://api-seller.ozon.ru/v1/seller-actions/products/list',
    'POST https://api-seller.ozon.ru/v1/seller-actions/products/candidates',
    'GET https://api-performance.ozon.ru/api/client/campaign',
    'GET https://api-performance.ozon.ru/api/client/statistics/daily',
  ]);
  if (!allowed.has(`${method.toUpperCase()} ${target.origin}${target.pathname}`)) throw new Error('Автоматический повтор разрешён только для проверенных методов чтения.');
}

export function packSyncResult(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item instanceof Map ? { __syncMap: [...item] } : item);
}
export function unpackSyncResult<T>(value: string): T {
  return JSON.parse(value, (_key, item) => item && Array.isArray(item.__syncMap) ? new Map(item.__syncMap) : item) as T;
}

export type DatasetStatus = { state: string; updatedAt: string | null; nextAttemptAt: string; stale: boolean };
export function mergeSyncStatuses(statuses: DatasetStatus[]): DatasetStatus {
  const stale = statuses.some(status=>status.stale);
  return {
    state: statuses.some(status=>status.state==='blocked') ? 'blocked' : stale ? 'waiting' : 'ready',
    stale,
    updatedAt: statuses.some(status=>!status.updatedAt) ? null : statuses.map(status=>status.updatedAt!).sort()[0] ?? null,
    nextAttemptAt: statuses.map(status=>status.nextAttemptAt).sort().at(-1) ?? new Date().toISOString(),
  };
}
