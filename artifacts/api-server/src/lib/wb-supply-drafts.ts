import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { reserveMarketplaceRequest } from './marketplace-sync';
import { SyncDeferred, SyncRejected } from './sync-context';

const base = 'https://supplies-api.wildberries.ru/api/supplies/v1/drafts';
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const rows = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => typeof value === 'string' ? value : '';
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null;
export class WbDraftError extends Error {}
export const validWbDraftId = (value: unknown): value is string => typeof value === 'string'
  && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const validWbDraftSku = (value: unknown): value is string => typeof value === 'string'
  && value.length > 0 && value.length <= 150 && !/\s/.test(value);

async function request(connection: MarketplaceConnection, url: string, method: string, body?: object) {
  const reserve = await reserveMarketplaceRequest(connection, url);
  const { apiKey } = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
  let response: Response;
  try {
    response = await fetch(url, {
      method, headers: { Authorization: apiKey, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new WbDraftError(method === 'GET' ? 'ВБ не ответил на запрос черновиков.' : 'ВБ не подтвердил действие. Проверьте список черновиков перед повторной отправкой.');
  }
  if (response.status === 429) {
    const retry = await reserve(response.headers);
    await response.body?.cancel();
    throw new SyncDeferred(retry, 'provider', 'ВБ ограничил запросы к черновикам.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (method !== 'GET' && (response.status >= 500 || response.status === 408)) {
      throw new WbDraftError('ВБ не подтвердил действие. Проверьте черновик перед повторной отправкой.');
    }
    throw new SyncRejected(response.status);
  }
  if (response.status === 204) return null;
  return record(await response.json().catch(() => null));
}

export async function listWbSupplyDrafts(connection: MarketplaceConnection, id?: string) {
  if (id) {
    const result = await request(connection, base + '/' + id + '/items', 'GET');
    if (!Array.isArray(result?.items)) throw new WbDraftError('ВБ не вернул состав черновика.');
    return { items: rows(result.items).flatMap(item => validWbDraftSku(item.sku) ? [{
      sku: item.sku, quantity: count(item.quantity), title: text(item.title), article: text(item.vendorCode), size: text(item.techSize),
    }] : []) };
  }
  const result = await request(connection, base + '?limit=100&sort=updateDt&order=desc', 'GET');
  if (!Array.isArray(result?.drafts)) throw new WbDraftError('ВБ не вернул черновики поставок.');
  return {
    drafts: rows(result.drafts).flatMap(item => validWbDraftId(item.draftId) ? [{
      id: item.draftId, createdAt: text(item.createdAt), updatedAt: text(item.updatedAt),
      skuQuantity: count(item.skuQuantity), itemQuantity: count(item.itemQuantity),
    }] : []),
    more: (count(result.total) ?? 0) > result.drafts.length,
  };
}

export type DraftChange = { action: 'create' } | { action: 'delete'; id: string } |
  { action: 'add'; id: string; sku: string; quantity: number } | { action: 'remove'; id: string; sku: string };

export function checkWbDraftChange(body: unknown): DraftChange | undefined {
  const input = record(body);
  if (input.action === 'create') return { action: 'create' };
  if (!validWbDraftId(input.id)) return undefined;
  if (input.action === 'delete') return { action: 'delete', id: input.id };
  if (!validWbDraftSku(input.sku)) return undefined;
  if (input.action === 'remove') return { action: 'remove', id: input.id, sku: input.sku };
  const quantity = count(input.quantity);
  if (input.action === 'add' && quantity && quantity <= 999999) return { action: 'add', id: input.id, sku: input.sku, quantity };
  return undefined;
}

export async function changeWbSupplyDraft(connection: MarketplaceConnection, change: DraftChange) {
  if (change.action === 'create') {
    const result = await request(connection, base, 'POST');
    if (!validWbDraftId(result?.draftId)) throw new WbDraftError('ВБ не вернул номер черновика. Проверьте список перед повторным созданием.');
    return { id: result.draftId };
  }
  const url = base + '/' + change.id;
  if (change.action === 'delete') {
    const result = await request(connection, url, 'DELETE');
    if (result !== null) throw new WbDraftError('ВБ не подтвердил удаление. Проверьте список черновиков.');
    return {};
  }
  const result = await request(connection, url + '/items', change.action === 'add' ? 'POST' : 'DELETE',
    change.action === 'add' ? { items: [{ sku: change.sku, quantity: change.quantity }] } : { skus: [change.sku] });
  if (!Array.isArray(result?.results)) throw new WbDraftError('ВБ не подтвердил изменение состава. Проверьте черновик.');
  if (result.results.length) throw new SyncRejected(422);
  return { id: change.id };
}
