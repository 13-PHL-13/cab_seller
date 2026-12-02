import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials.ts';
import { providerFetch, SyncDeferred, SyncRejected } from './sync-context.ts';

const base = 'https://api-seller.ozon.ru/v1/seller-actions/';
type Keys = { clientId: string; apiKey: string };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const list = (value: unknown) => Array.isArray(value) ? value.map(object) : [];
const str = (value: unknown) => typeof value === 'string' ? value : '';
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const id = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;
const headers = (keys: Keys) => ({ 'Client-Id': keys.clientId, 'Api-Key': keys.apiKey, 'Content-Type': 'application/json' });

export function sellerActionCommand(raw: unknown) {
  const input = object(raw);
  const { mechanic, title, from, to, discount, discountType, minimumOrder } = input;
  const actionId = input.actionId === undefined ? null : id(input.actionId);
  if ((input.actionId !== undefined && !actionId) ||
      (mechanic !== 'discount' && mechanic !== 'discount-with-condition' && mechanic !== 'voucher')) return null;
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 256) return null;
  if (typeof from !== 'string' || typeof to !== 'string' ||
      ![from, to].every(value => /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
        Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value) ||
      from >= to || Date.parse(to) <= Date.now() || (!actionId && Date.parse(from) <= Date.now())) return null;

  const actionParameters = { title: title.trim(), date_start: from, date_end: to };
  const discountValue = finite(discount);
  const minimum = finite(minimumOrder);
  if (mechanic === 'discount') {
    if (!actionId && (discountValue === null || discountValue <= 0 || discountValue > 100)) return null;
    return { actionId, mechanic, actionParameters: actionId ? actionParameters : { ...actionParameters, min_action_percent: discountValue } };
  }
  if (discountType !== 'PERCENT' && discountType !== 'CURRENCY') return null;
  if (mechanic === 'voucher') {
    const budget = id(input.budget);
    const count = id(input.codeCount);
    const voucherType = input.voucherType;
    if (!budget || discountValue === null || discountValue <= 0 ||
        (discountType === 'PERCENT' && discountValue >= 100) || (discountType === 'CURRENCY' && discountValue > budget)) return null;
    if (!actionId && (!count || (voucherType !== 'ONE' && voucherType !== 'UNIQUE' && voucherType !== 'MULTIPLE') ||
        typeof input.publicCode !== 'boolean')) return null;
    return { actionId, mechanic, discountType, actionParameters: {
      ...actionParameters, budget, discount_value: discountValue,
      ...(!actionId ? { discount_type: discountType,
        voucher_parameters: { count_codes: count, is_private: input.publicCode, type: voucherType } } : {}),
    } };
  }
  if (minimum === null || minimum <= 0 || discountValue === null || discountValue <= 0 ||
      discountValue >= (discountType === 'PERCENT' ? 100 : minimum + 0.01)) return null;
  return { actionId, mechanic, discountType, actionParameters: {
    ...actionParameters, discount_value: discountValue, min_order_amount: minimum,
    ...(actionId ? {} : { discount_type: discountType }),
  } };
}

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

export const ozonVoucherUrl = base + 'voucher/get';

export async function loadOzonVoucherLink(connection: MarketplaceConnection, actionId: number, extendLimit: (headers: Headers) => Promise<number>) {
  const keys = decryptCredentials<Keys>(connection.credentialsCiphertext);
  const response = await fetch(ozonVoucherUrl, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: headers(keys), body: JSON.stringify({ action_id: actionId }) });
  if (response.status === 429) throw new SyncDeferred(await extendLimit(response.headers));
  if (!response.ok) throw new SyncRejected(response.status);
  const file = str(object(await response.json()).file);
  if (!file) throw new Error('Ozon ещё не сформировал файл промокодов.');
  return file;
}

export async function saveOzonSellerAction(connection: MarketplaceConnection, command: NonNullable<ReturnType<typeof sellerActionCommand>>,
  reserve: (url: string) => Promise<(headers: Headers) => Promise<number>>) {
  const keys = decryptCredentials<Keys>(connection.credentialsCiphertext);
  async function post(url: string, body: object) {
    const defer = await reserve(url);
    const response = await fetch(url, {
      method: 'POST', body: JSON.stringify(body), headers: headers(keys), signal: AbortSignal.timeout(15_000), redirect: 'error',
    });
    if (response.status === 429) throw new SyncDeferred(await defer(response.headers));
    if (!response.ok) throw new SyncRejected(response.status);
    return response.json();
  }
  const { actionId, mechanic, actionParameters } = command;
  if (actionId) {
    const current = await post(base + 'list', { action_ids: [String(actionId)], limit: 1 });
    const action = actionsResponse(current).actions.find(item => item.id === actionId);
    const expectedType = mechanic === 'discount' ? 'DISCOUNT' : mechanic === 'voucher' ? 'VOUCHER_DISCOUNT' : 'DISCOUNT_WITH_CONDITION';
    if (!action || action.type !== expectedType || action.status === 'ENDED' ||
        (mechanic !== 'discount' && action.discountType !== command.discountType)) throw new SyncRejected(409);
    if (mechanic === 'voucher' && action.active !== false && 'budget' in actionParameters && actionParameters.budget !== action.budget) {
      throw new SyncRejected(422);
    }
  }
  try {
    const result = await post(base + (actionId ? 'update/' : 'create/') + mechanic,
      actionId ? { action_id: actionId, action_parameters: actionParameters } : actionParameters);
    const savedId = id(object(result).action_id);
    if (savedId && (!actionId || savedId === actionId)) return { actionId: savedId, message: actionId ? 'Ozon принял изменения акции.' : 'Ozon создал акцию. Товары и включение доступны в её карточке.' };
  } catch (error) {
    if (error instanceof SyncDeferred || (error instanceof SyncRejected && error.status < 500 && error.status !== 408)) throw error;
  }
  return { actionId: null, message: 'Ozon не подтвердил результат. Проверьте список акций перед повторной отправкой.' };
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
