import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { reserveMarketplaceRequest } from './marketplace-sync';

type RecordValue = Record<string, unknown>;
export type StockChange = { warehouseId: number; article: string; sizeId?: number; expected: number; quantity: number; reserved?: number };
const record = (value: unknown): RecordValue => value && typeof value === 'object' ? value as RecordValue : {};
const rows = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const apiId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const quantity = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 100000;
const ozon = 'https://api-seller.ozon.ru';

export function validateStockChange(input: unknown, marketplace: string): StockChange | undefined {
  const value = record(input);
  if (!apiId(value.warehouseId) || !quantity(value.expected) || !quantity(value.quantity) || value.expected === value.quantity
    || typeof value.article !== 'string' || !value.article.trim() || value.article.length > 200) return;
  if (marketplace === 'wildberries' && !apiId(value.sizeId)) return;
  if (marketplace === 'ozon' && !quantity(value.reserved)) return;
  return {
    warehouseId: value.warehouseId, article: value.article, expected: value.expected, quantity: value.quantity,
    sizeId: marketplace === 'wildberries' ? Number(value.sizeId) : undefined,
    reserved: marketplace === 'ozon' ? Number(value.reserved) : undefined,
  };
}

export async function changeMarketplaceStock(connection: MarketplaceConnection, change: StockChange) {
  const wb = connection.marketplace === 'wildberries';
  const wbUrl = 'https://marketplace-api.wildberries.ru/api/v3/stocks/' + change.warehouseId;
  const readUrl = wb ? wbUrl : ozon + '/v2/product/info/stocks-by-warehouse/fbs';
  const writeUrl = wb ? wbUrl : ozon + '/v2/products/stocks';
  const keys = decryptCredentials<{ clientId?: string; apiKey: string }>(connection.credentialsCiphertext);
  const headers: Record<string, string> = { 'Content-Type': 'application/json',
    ...(wb ? { Authorization: keys.apiKey } : { 'Client-Id': keys.clientId ?? '', 'Api-Key': keys.apiKey }),
  };
  const retryWrite = await reserveMarketplaceRequest(connection, writeUrl);
  const retryRead = wb ? retryWrite : await reserveMarketplaceRequest(connection, readUrl);
  const request = (url: string, method: string, body: object) => fetch(url, {
    method, body: JSON.stringify(body), headers, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  const loaded = await request(readUrl, 'POST', wb ? { chrtIds: [change.sizeId] } : { offer_id: [change.article], limit: 1000 });
  if (loaded.status === 429) await retryRead(loaded.headers);
  if (!loaded.ok) return { status: 'rejected', message: 'Площадка не дала проверить текущий остаток (HTTP ' + loaded.status + ').' };
  const payload = record(await loaded.json().catch(() => null));
  const current = wb ? rows(payload.stocks).find(row => row.chrtId === change.sizeId)
    : rows(payload.products).find(row => row.offer_id === change.article && row.warehouse_id === change.warehouseId);
  const actual = wb ? current?.amount : current?.free_stock;
  if (!quantity(actual)) return { status: 'rejected', message: 'Площадка не подтвердила остаток этого товара на выбранном складе.' };
  if (actual !== change.expected || (!wb && current?.reserved !== change.reserved)) {
    return { status: 'rejected', message: 'На площадке изменился остаток или резерв. Доступно ' + actual + ' шт. Дождитесь обновления отчёта.' };
  }
  const body = wb ? { stocks: [{ chrtId: change.sizeId, amount: change.quantity }] }
    : { stocks: [{ offer_id: change.article, warehouse_id: change.warehouseId, stock: change.quantity }] };
  const unknown = { status: 'unknown', message: 'Площадка не подтвердила результат. Сверьте остаток в кабинете перед повтором.' };
  let response: Response;
  try { response = await request(writeUrl, wb ? 'PUT' : 'POST', body); }
  catch { return unknown; }
  if (response.status === 429) await retryWrite(response.headers);
  if (response.status === 408 || response.status >= 500) return unknown;
  if (!response.ok) return { status: 'rejected', message: 'Площадка отклонила остаток (HTTP ' + response.status + ').' };
  if (wb) return response.status === 204
    ? { status: 'accepted', message: 'ВБ принял запрос. Новый остаток появится в отчёте после обновления.' } : unknown;
  const result = record(await response.json().catch(() => null));
  const item = rows(result.result).find(row => row.offer_id === change.article && row.warehouse_id === change.warehouseId);
  if (item?.updated === true && rows(item.errors).length === 0) {
    return { status: 'applied', message: 'Ozon подтвердил изменение остатка.' };
  }
  if (item?.updated === false || rows(item?.errors).length) return { status: 'rejected', message: 'Ozon отклонил изменение остатка.' };
  return unknown;
}
