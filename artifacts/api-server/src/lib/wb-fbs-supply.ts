import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { reserveMarketplaceRequest } from './marketplace-sync';
import { SyncDeferred, SyncRejected } from './sync-context';

const base = 'https://marketplace-api.wildberries.ru';
const asRecord = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const id = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const isSupplyId = (value: unknown): value is string => typeof value === 'string' && /^WB-GI-\d{1,18}$/.test(value);

async function request(store: MarketplaceConnection, path: string, method = 'GET', body?: object) {
  const url = base + path;
  const defer = await reserveMarketplaceRequest(store, url);
  const { apiKey } = decryptCredentials<{ apiKey: string }>(store.credentialsCiphertext);
  const result = await fetch(url, { method, redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { Authorization: apiKey, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined });
  if (result.status === 429) { await result.body?.cancel(); throw new SyncDeferred(await defer(result.headers)); }
  if (!result.ok) { await result.body?.cancel(); throw new SyncRejected(result.status); }
  return result.status === 204 ? {} : asRecord(await result.json());
}

export async function readWbFbsSupply(store: MarketplaceConnection, supplyId?: string) {
  if (supplyId) {
    if (!isSupplyId(supplyId)) throw new SyncRejected(400);
    const result = await request(store, '/api/marketplace/v3/supplies/' + supplyId + '/order-ids');
    if (!Array.isArray(result.orderIds)) throw new SyncRejected(502);
    return { assigned: result.orderIds.filter(id) };
  }
  const [supply, tasks] = await Promise.all([
    request(store, '/api/v3/supplies?limit=100&next=0'), request(store, '/api/v3/orders/new'),
  ]);
  if (!Array.isArray(supply.supplies) || !Array.isArray(tasks.orders)) throw new SyncRejected(502);
  return { supplies: supply.supplies.map(asRecord).filter(item => isSupplyId(item.id) && item.done === false)
      .map(item => ({ id: item.id, name: typeof item.name === 'string' ? item.name : item.id })),
    orders: tasks.orders.map(asRecord).filter(item => id(item.id)).map(item =>
      ({ id: item.id, article: typeof item.article === 'string' ? item.article : '', warehouse: id(item.warehouseId) ? item.warehouseId : null })),
    more: id(supply.next) };
}

export async function changeWbFbsSupply(store: MarketplaceConnection, input: unknown) {
  const form = asRecord(input);
  if (form.confirmed !== true) throw new SyncRejected(400);
  if (form.action === 'create' && typeof form.name === 'string' && form.name.trim() && form.name.length <= 128) {
    const result = await request(store, '/api/v3/supplies', 'POST', { name: form.name.trim() });
    if (!isSupplyId(result.id)) throw new SyncRejected(502);
    return { supplyId: result.id };
  }
  if (form.action !== 'add' || !isSupplyId(form.supplyId) || !Array.isArray(form.orders) ||
      !form.orders.length || form.orders.length > 100 || !form.orders.every(id)) throw new SyncRejected(400);
  const orders = [...new Set(form.orders)];
  await request(store, '/api/marketplace/v3/supplies/' + form.supplyId + '/orders', 'PATCH', { orders });
  return { supplyId: form.supplyId, accepted: true };
}
