import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials.ts';
import { SyncDeferred, SyncRejected } from './sync-context.ts';

const base = 'https://api-seller.ozon.ru';
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const list = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => typeof value === 'string' ? value : '';
const identifier = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
type Reserve = (url: string) => Promise<(headers: Headers) => Promise<number>>;

export function directSupplyRequest(value: unknown) {
  const input = record(value);
  const cluster = identifier(input.clusterId);
  const source = Array.isArray(input.items) ? input.items : [input];
  if (!cluster || !source.length || source.length > 100) return null;
  const items = new Map<number, number>();
  for (const value of source) {
    const row = record(value), sku = identifier(row.sku), quantity = identifier(row.quantity);
    if (!sku || !quantity || quantity > 2_147_483_647 || items.has(sku)) return null;
    items.set(sku, quantity);
  }
  return { cluster_info: { macrolocal_cluster_id: cluster, items: [...items].map(([sku, quantity]) => ({ sku, quantity })) }, deletion_sku_mode: 'FULL' };
}

async function post(connection: MarketplaceConnection, path: string, payload: object, reserve: Reserve) {
  const { clientId, apiKey } = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
  const url = base + path;
  const extend = await reserve(url);
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'Client-Id': clientId, 'Api-Key': apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  if (response.status === 429) throw new SyncDeferred(await extend(response.headers));
  if (!response.ok) throw new SyncRejected(response.status);
  return record(await response.json());
}

function issueCodes(value: unknown) {
  return [...new Set(list(value).flatMap(error => [
    error.error_message, ...(Array.isArray(error.error_reasons) ? error.error_reasons : []),
  ]).map(text).filter(value => /^[A-Z_]{3,70}$/.test(value)))].slice(0, 10);
}

export async function createOzonDirectDraft(connection: MarketplaceConnection,
  payload: NonNullable<ReturnType<typeof directSupplyRequest>>, reserve: Reserve) {
  try {
    const result = await post(connection, '/v1/draft/direct/create', payload, reserve);
    const draftId = identifier(result.draft_id);
    return { draftId, reasons: issueCodes(result.errors), message: draftId ? 'Черновик создан в Ozon.'
      : list(result.errors).length ? 'Ozon отклонил состав черновика.' : 'Ozon не подтвердил создание черновика.' };
  } catch (error) {
    if (error instanceof SyncDeferred || (error instanceof SyncRejected && error.status < 500 && error.status !== 408)) throw error;
    return { draftId: null, reasons: [], message: 'Ozon не подтвердил результат. Перед повтором проверьте состояние поставок в кабинете Ozon.' };
  }
}

export async function getOzonDirectDraft(connection: MarketplaceConnection, draftId: number, reserve: Reserve) {
  const result = await post(connection, '/v2/draft/create/info', { draft_id: draftId }, reserve);
  return {
    status: text(result.status), reasons: issueCodes(result.errors),
    warehouses: list(result.clusters).flatMap(cluster => list(cluster.warehouses).flatMap(item => {
      const warehouse = record(item.storage_warehouse);
      const id = identifier(warehouse.warehouse_id);
      const clusterId = identifier(cluster.macrolocal_cluster_id);
      return id && clusterId ? [{ id, clusterId, name: text(warehouse.name), address: text(warehouse.address),
        state: text(record(item.availability_status).state), restricted: !!text(item.restricted_bundle_id) }] : [];
    })),
  };
}

export function directSupplyTarget(value: unknown) {
  const input = record(value);
  const draft = identifier(input.draftId);
  const warehouse = identifier(input.warehouseId);
  const cluster = identifier(input.clusterId);
  if (!draft || !warehouse || !cluster) return null;
  return { draft_id: draft, supply_type: 'DIRECT', selected_cluster_warehouses: [
    { macrolocal_cluster_id: cluster, storage_warehouse_id: warehouse },
  ] };
}

type SupplyTarget = NonNullable<ReturnType<typeof directSupplyTarget>>;
const localTime = (value: string) => /^20\d{2}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(value);
const dateLabel = (offset: number) => new Date(Date.now() + 3 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
const reasons = (value: unknown) => Array.isArray(value) ? value.map(text).filter(v => /^[A-Z_]{3,70}$/.test(v)) : [];

export async function getOzonSupplySlots(connection: MarketplaceConnection, orderId: number, reserve: Reserve) {
  const response = await post(connection, '/v1/supply-order/timeslot/get', { supply_order_id: orderId }, reserve);
  if (!Array.isArray(response.timeslots)) throw new SyncRejected(502);
  return { slots: list(response.timeslots).flatMap(slot => {
      const from = text(slot.from), to = text(slot.to);
      return localTime(from) && localTime(to) && Date.parse(from) < Date.parse(to) ? [{ from, to }] : [];
    }), timezone: text(list(response.timezone)[0]?.iana_name) };
}

export async function changeOzonSupplySlot(connection: MarketplaceConnection, orderId: number,
  from: string, to: string, reserve: Reserve) {
  const { slots } = await getOzonSupplySlots(connection, orderId, reserve);
  if (!slots.some(slot => slot.from === from && slot.to === to)) throw new SyncRejected(409);
  const result = await post(connection, '/v1/supply-order/timeslot/update',
    { supply_order_id: orderId, timeslot: { from, to } }, reserve);
  return { operationId: text(result.operation_id), reasons: reasons(result.errors) };
}

export async function getOzonSupplySlotStatus(connection: MarketplaceConnection, operationId: string, reserve: Reserve) {
  const result = await post(connection, '/v1/supply-order/timeslot/status', { operation_id: operationId }, reserve);
  return { status: text(result.status), reasons: reasons(result.errors) };
}

export async function getOzonDirectTimeslots(connection: MarketplaceConnection, target: SupplyTarget, reserve: Reserve) {
  const payload = await post(connection, '/v2/draft/timeslot/info', { ...target, date_from: dateLabel(0), date_to: dateLabel(13) }, reserve);
  const timeslots = record(record(payload.result).drop_off_warehouse_timeslots);
  return { timezone: text(timeslots.warehouse_timezone), reason: text(payload.error_reason), slots: list(timeslots.days).flatMap(day =>
    list(day.timeslots).flatMap(slot => {
      const start = text(slot.from_in_timezone);
      const end = text(slot.to_in_timezone);
      return localTime(start) && localTime(end) ? [{ start, end }] : [];
    })) };
}

export async function requestOzonDirectSupply(connection: MarketplaceConnection, target: SupplyTarget, start: string, end: string, reserve: Reserve) {
  const draft = await getOzonDirectDraft(connection, target.draft_id, reserve);
  const warehouse = target.selected_cluster_warehouses[0]!;
  if (draft.status !== 'SUCCESS' || !draft.warehouses.some(item => item.clusterId === warehouse.macrolocal_cluster_id &&
      item.id === warehouse.storage_warehouse_id && item.state === 'FULL_AVAILABLE' && !item.restricted)) throw new SyncRejected(409);
  const available = await getOzonDirectTimeslots(connection, target, reserve);
  if (!available.slots.some(slot => slot.start === start && slot.end === end)) throw new SyncRejected(409);
  try {
    const result = await post(connection, '/v2/draft/supply/create', { ...target,
      timeslot: { from_in_timezone: start, to_in_timezone: end } }, reserve);
    return { reasons: reasons(result.error_reasons), submitted: identifier(result.draft_id) === target.draft_id };
  } catch (error) {
    if (error instanceof SyncDeferred || (error instanceof SyncRejected && error.status < 500 && error.status !== 408)) throw error;
    return { reasons: [], submitted: false };
  }
}

export async function getOzonDirectSupplyStatus(connection: MarketplaceConnection, draftId: number, reserve: Reserve) {
  const payload = await post(connection, '/v2/draft/supply/create/status', { draft_id: draftId }, reserve);
  return { orderId: identifier(payload.order_id), status: text(payload.status), reasons: reasons(payload.error_reasons) };
}
