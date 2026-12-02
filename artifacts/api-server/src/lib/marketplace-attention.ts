import { providerFetch } from './sync-context.ts';

type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === 'object' ? value as Json : {};
const items = (value: unknown): Json[] => Array.isArray(value) ? value.map(record) : [];
const string = (value: unknown) => typeof value === 'number' || typeof value === 'string' ? String(value) : '';

export function safeAttentionPage(path: string, payload: unknown) {
  const value = record(payload);
  if (path === '/api/v1/claims') {
    if (!Array.isArray(value.claims)) return {};
    return { total: value.total, claims: items(value.claims).map(row => ({
      id: string(row.id), state: row.status, date: string(row.dt), article: string(row.nm_id), name: string(row.imt_name),
    })) };
  }
  if (path === '/v2/conditional-cancellation/list') {
    if (!Array.isArray(value.result)) return {};
    return { counter: value.counter, lastId: value.last_id, result: items(value.result).map(row => ({
      id: string(row.cancellation_id), date: string(row.order_date), article: string(row.posting_number), name: string(row.cancellation_reason_message),
    })) };
  }
  if (!Array.isArray(value.returns)) return {};
  return { returns: items(value.returns).map(row => {
    const product = record(row.product);
    return { id: string(row.return_id), date: string(row.created_at), article: string(row.posting_number), name: string(product.name) };
  }) };
}

type AttentionItem = { id: string; date: string; article: string; name: string };
type Group = { kind: 'cancellations' | 'returns'; items: AttentionItem[]; total: number | null; error?: string };

export async function loadAttention(platform: 'ozon' | 'wildberries', keys: { apiKey: string; clientId?: string }) {
  const load = async (kind: Group['kind'], url: string, body?: object): Promise<Group> => {
    try {
      const response = await providerFetch(url, {
        method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
        headers: keys.clientId ? { 'Client-Id': keys.clientId, 'Api-Key': keys.apiKey, 'Content-Type': 'application/json' } : { Authorization: keys.apiKey },
      });
      if (!response.ok) throw new Error(`Площадка вернула HTTP ${response.status}.`);
      const json = record(await response.json());
      const value = platform === 'wildberries' ? json.claims : kind === 'cancellations' ? json.result : json.returns;
      if (!Array.isArray(value)) throw new Error('Площадка вернула неизвестный формат заявки.');
      const rows = items(value).filter(item => platform !== 'wildberries' || item.state === 0);
      const list = rows.flatMap(row => {
        const id = string(row.id);
        return id ? [{ id, date: string(row.date), article: string(row.article), name: string(row.name) }] : [];
      });
      const count = platform === 'wildberries' ? json.total : kind === 'cancellations' ? json.counter : null;
      const total = typeof count === 'number' && count >= list.length
        ? count : value.length < (platform === 'wildberries' ? 100 : 50) ? list.length : null;
      return { kind, items: list, total };
    } catch (error) {
      return { kind, items: [], total: null, error: error instanceof Error ? error.message : 'Источник недоступен.' };
    }
  };
  const groups = platform === 'wildberries'
    ? await Promise.all([load('returns', 'https://returns-api.wildberries.ru/api/v1/claims?is_archive=false&limit=100&offset=0')])
    : await Promise.all([
      load('cancellations', 'https://api-seller.ozon.ru/v2/conditional-cancellation/list', { filters: { state: 'ON_APPROVAL' }, with: { counter: true }, limit: 50 }),
      load('returns', 'https://api-seller.ozon.ru/v2/returns/rfbs/list', { filter: { group_state: ['New'] }, last_id: 0, limit: 50 }),
    ]);
  return { groups };
}
