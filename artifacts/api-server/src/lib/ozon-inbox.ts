import { providerFetch } from './sync-context.ts';

type Credentials = { clientId: string; apiKey: string };
export type OzonInboxFeature = 'reviews' | 'questions';
export const isOzonInboxFeature = (value: unknown): value is OzonInboxFeature => value === 'reviews' || value === 'questions';
const base = 'https://api-seller.ozon.ru';
const endpoints = {
  reviews: { list: '/v2/review/list', reply: '/v1/review/comment/create', result: 'comment_id' },
  questions: { list: '/v1/question/list', reply: '/v1/question/answer/create', result: 'answer_id' },
} as const;
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' ? value : '';
export const isOzonInboxCursor = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 240 && !/[\x00-\x1f\x7f]/.test(value);

export function safeOzonInboxPage(path: string, value: unknown) {
  const data = record(value);
  if (path === '/v1/roles') {
    const replyMethods = new Set<string>(Object.values(endpoints).map(endpoint => endpoint.reply));
    return { roles: Array.isArray(data.roles) ? data.roles.map(role => {
      const methods = record(role).methods;
      return { methods: Array.isArray(methods) ? methods.filter(method => typeof method === 'string' && replyMethods.has(method)) : [] };
    }) : undefined };
  }
  const feature = path === endpoints.reviews.list ? 'reviews' : 'questions';
  const rows = data[feature];
  return { has_next: data.has_next, last_id: data.last_id, [feature]: Array.isArray(rows) ? rows.map(value => {
    const row = record(value);
    return { id: text(row.id), sku: typeof row.sku === 'number' ? row.sku : text(row.sku), text: text(row.text),
      published_at: text(row.published_at), rating: typeof row.rating === 'number' ? row.rating : undefined };
  }) : undefined };
}

function request(credentials: Credentials, body: object): RequestInit {
  return {
    method: 'POST',
    headers: { 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: 'error',
  };
}

export async function loadOzonInboxEntries(credentials: Credentials, feature: OzonInboxFeature, cursor = '') {
  const endpoint = endpoints[feature];
  const query = feature === 'reviews' ? { limit: 20, sort_dir: 'DESC' }
    : { limit: 10, sort_dir: 'DESC', filter: { status: 'ALL' } };
  const response = await providerFetch(base + endpoint.list, request(credentials, { ...query, last_id: cursor }));
  if (!response.ok) throw new Error('Ozon: не удалось получить тексты (HTTP ' + response.status + ').');
  const data = record(await response.json());
  const source = data[feature];
  if (!Array.isArray(source)) throw new Error('Ozon вернул неизвестный формат списка.');
  const seen = new Set<string>();
  const items = source.map(record).flatMap(row => {
    const id = text(row.id);
    if (!id || !isOzonInboxCursor(id) || seen.has(id)) return [];
    seen.add(id);
    const rawSku = typeof row.sku === 'number' && Number.isSafeInteger(row.sku) ? String(row.sku) : text(row.sku);
    const sku = /^[1-9]\d*$/.test(rawSku) ? rawSku : '';
    return [{ id, sku, text: text(row.text), date: text(row.published_at),
      rating: typeof row.rating === 'number' && row.rating >= 1 && row.rating <= 5 ? row.rating : null }];
  });
  if (source.length && !items.length) throw new Error('Ozon не вернул идентификаторы обращений.');
  const grant = await providerFetch(base + '/v1/roles', request(credentials, {})).then(async roleResponse => {
    const roles = roleResponse.ok ? record(await roleResponse.json()).roles : null;
    return Array.isArray(roles) && roles.some(role => {
      const methods = record(role).methods;
      return Array.isArray(methods) && methods.includes(endpoint.reply);
    });
  }).catch(() => false);
  const next = data.has_next === true && isOzonInboxCursor(data.last_id) && data.last_id && data.last_id !== cursor ? data.last_id : null;
  return { items, canReply: grant, next, incomplete: data.has_next === true && !next };
}

export function prepareOzonInboxReply(credentials: Credentials, feature: OzonInboxFeature,
  entry: { id: string; sku: string }, message: string) {
  const endpoint = endpoints[feature];
  const sku = Number(entry.sku);
  if (feature === 'questions' && (!Number.isSafeInteger(sku) || sku <= 0)) return null;
  const payload = feature === 'reviews' ? { review_id: entry.id, text: message }
    : { question_id: entry.id, sku, text: message };
  return { url: base + endpoint.reply, init: request(credentials, payload), result: endpoint.result };
}

export function confirmedOzonInboxReply(value: unknown, key: 'comment_id' | 'answer_id') {
  return Boolean(text(record(value)[key]).trim());
}
