import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { providerFetch, SyncDeferred, SyncRejected } from './sync-context';

const base = 'https://api-seller.ozon.ru/v1/seller-actions/';
type Keys = { clientId: string; apiKey: string };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const list = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
const str = (value: unknown) => typeof value === 'string' ? value : '';
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const id = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;
const headers = (keys: Keys) => ({ 'Client-Id': keys.clientId, 'Api-Key': keys.apiKey, 'Content-Type': 'application/json' });

export function safeSellerActionsPage(path: string, value: unknown) {
  const raw = object(value);
  if (path.endsWith('/seller-actions/list')) return {
    total: raw.total,
    actions: Array.isArray(raw.actions) ? list(raw.actions).map(action => {
      const params = object(action.action_parameters);
      return {
        action_id: action.action_id, is_turn_on: action.is_turn_on, sku_count: action.sku_count, is_participated: action.is_participated,
        action_parameters: Object.fromEntries(['title', 'status', 'type', 'date_start', 'date_end', 'discount_type', 'discount_value',
          'budget', 'budget_spent', 'min_order_amount'].flatMap(key => Object.hasOwn(params, key) ? [[key, params[key]]] : [])),
      };
    }) : undefined,
  };
  return {
    has_next: raw.has_next, cursor: raw.cursor,
    products: Array.isArray(raw.products) ? list(raw.products).map(item => Object.fromEntries(['product_id', 'name', 'offer_id', 'action_price', 'base_price', 'currency',
      'discount_percent', 'is_active'].flatMap(key => Object.hasOwn(item, key) ? [[key, item[key]]] : []))) : undefined,
  };
}

function actionsResponse(raw: unknown) {
  const result = object(raw);
  if (!Array.isArray(result.actions)) throw new Error('Ozon не вернул список собственных акций.');
  return { total: finite(result.total), actions: list(result.actions).flatMap(item => {
    const actionId = id(item.action_id);
    if (!actionId) return [];
    const params = object(item.action_parameters);
    return [{
      id: actionId, title: str(params.title), status: str(params.status), type: str(params.type),
      active: typeof item.is_turn_on === 'boolean' ? item.is_turn_on : null,
      from: str(params.date_start), to: str(params.date_end), count: finite(item.sku_count), discountType: str(params.discount_type),
      discount: finite(params.discount_value), budget: finite(params.budget), spent: finite(params.budget_spent),
      minimumOrder: finite(params.min_order_amount), hasProducts: item.is_participated === true,
    }];
  }) };
}

export async function loadOzonSellerActions(keys: Keys, offset = 0) {
  const response = await providerFetch(base + 'list', { method: 'POST', headers: headers(keys), body: JSON.stringify({ limit: 100, offset }) });
  if (!response.ok) throw new SyncRejected(response.status);
  return actionsResponse(await response.json());
}

export async function loadOzonSellerActionProducts(keys: Keys, actionId: number, candidates: boolean, cursor?: number) {
  const response = await providerFetch(base + 'products/' + (candidates ? 'candidates' : 'list'), {
    method: 'POST', headers: headers(keys), body: JSON.stringify({ action_id: actionId, limit: 100, ...(cursor ? { cursor } : {}) }),
  });
  if (!response.ok) throw new SyncRejected(response.status);
  const result = object(await response.json());
  if (!Array.isArray(result.products)) throw new Error('Ozon не вернул товары акции.');
  return { next: result.has_next === true ? id(result.cursor) : null, products: list(result.products).map(item => ({
    id: id(item.product_id), article: str(item.offer_id), title: str(item.name), currency: str(item.currency),
    price: finite(item.base_price), actionPrice: finite(item.action_price), discount: finite(item.discount_percent),
  })) };
}

export async function changeOzonSellerActionActivity(connection: MarketplaceConnection, actionId: number, active: boolean,
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>) {
  const keys = decryptCredentials<Keys>(connection.credentialsCiphertext);
  const url = base + 'change-activity';
  const listUrl = base + 'list';
  const defer = await reserve(url);
  const deferRead = await reserve(listUrl);
  const post = (path: string, body: object) => fetch(path, {
    method: 'POST', body: JSON.stringify(body), headers: headers(keys), signal: AbortSignal.timeout(15_000), redirect: 'error',
  });
  const current = await post(listUrl, { action_ids: [String(actionId)], limit: 1 });
  if (current.status === 429) throw new SyncDeferred(await deferRead(current.headers));
  if (!current.ok) throw new SyncRejected(current.status);
  const action = actionsResponse(await current.json()).actions.find(item => item.id === actionId);
  if (!action || action.active === null || action.status === 'ENDED') throw new SyncRejected(409);
  if (action.active === active) return { confirmed: true, message: active ? 'Акция уже включена.' : 'Акция уже выключена.' };
  if (active && !action.hasProducts && action.type !== 'MULTI_LEVEL_DISCOUNT_ON_AMOUNT') throw new SyncRejected(422);
  try {
    const result = await post(url, { action_id: actionId, is_turn_on: active });
    if (result.status === 429) throw new SyncDeferred(await defer(result.headers));
    if (result.status === 408 || result.status >= 500) return { confirmed: false, message: 'Ozon не подтвердил изменение. Проверьте статус акции.' };
    if (!result.ok) throw new SyncRejected(result.status);
    return { confirmed: true, message: active ? 'Ozon принял включение акции.' : 'Ozon принял отключение акции.' };
  } catch (error) {
    if (error instanceof SyncDeferred || error instanceof SyncRejected) throw error;
    return { confirmed: false, message: 'Ozon не подтвердил изменение. Проверьте статус акции.' };
  }
}
