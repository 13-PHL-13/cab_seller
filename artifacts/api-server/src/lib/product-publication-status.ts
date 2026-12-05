import { providerFetch, SyncDeferred } from './sync-context.ts';

const ozonUrl = 'https://api-seller.ozon.ru/v1/product/import/info';
const wbUrl = 'https://content-api.wildberries.ru/content/v2/cards/error/list';
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown, limit = 250) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export type PublicationIssue = { field: string; message: string };
type OzonResult = { sellerSku: string; status: 'accepted' | 'rejected' | 'waiting'; issues: PublicationIssue[] };
type WbIssue = { sellerSku: string; updatedAt: string; issues: PublicationIssue[] };
type WbPage = { items: WbIssue[]; cursor: { updatedAt: string; batchUUID: string; next: boolean } };

function ozonResult(payload: unknown): OzonResult[] {
  return list(object(object(payload).result).items).map(object).flatMap(item => {
    const sellerSku = text(item.offer_id, 160);
    const issues = list(item.errors).slice(0, 20).map(object).flatMap(issue => {
      const message = text(issue.message) || text(issue.description) || text(issue.code);
      return message ? [{ field: text(issue.field, 100), message }] : [];
    });
    const status = item.status === 'failed' ? 'rejected' : item.status === 'imported' ? 'accepted' : 'waiting';
    return sellerSku ? [{ sellerSku, status, issues }] : [];
  });
}

function wbPage(payload: unknown): WbPage {
  const data = object(object(payload).data);
  const cursor = object(data.cursor);
  const items = list(data.items).map(object).flatMap(batch => {
    const updatedAt = text(batch.updatedAt, 50);
    if (!Number.isFinite(Date.parse(updatedAt))) return [];
    const bySku = object(batch.errors);
    return list(batch.vendorCodes).flatMap(value => {
      const sellerSku = text(value, 160);
      const issues = list(bySku[sellerSku]).slice(0, 20).flatMap(raw => {
        const message = text(raw);
        return message ? [{ field: '', message }] : [];
      });
      return sellerSku && issues.length ? [{ sellerSku, updatedAt, issues }] : [];
    });
  });
  return { items, cursor: { updatedAt: text(cursor.updatedAt, 50), batchUUID: text(cursor.batchUUID, 80), next: cursor.next === true } };
}

export function safePublicationPage(path: string, payload: unknown) {
  if (path === new URL(ozonUrl).pathname && Array.isArray(object(object(payload).result).items)) return { items: ozonResult(payload) };
  if (path === new URL(wbUrl).pathname && object(payload).error !== true &&
      Array.isArray(object(object(payload).data).items) && typeof object(object(object(payload).data).cursor).next === 'boolean') return wbPage(payload);
  throw new Error('Площадка не передала читаемый статус карточки.');
}

export async function loadOzonPublication(credentials: Record<string, string>, taskId: string) {
  const response = await providerFetch(ozonUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Client-Id': credentials.clientId, 'Api-Key': credentials.apiKey },
    body: JSON.stringify({ task_id: Number(taskId) }),
  });
  return response.json() as Promise<{ items: OzonResult[] }>;
}

export async function loadWbPublicationErrors(credentials: Record<string, string>) {
  const items: WbIssue[] = [];
  const seen = new Set<string>();
  let position: Pick<WbPage['cursor'], 'updatedAt' | 'batchUUID'> | undefined;
  for (let page = 0; page < 10; page++) {
    const response = await providerFetch(wbUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: credentials.apiKey },
      body: JSON.stringify({ cursor: { limit: 100, ...position }, order: { ascending: false } }),
    }).catch(error => {
      if (error instanceof SyncDeferred && page > 0) return null;
      throw error;
    });
    if (!response) break;
    const data = await response.json() as WbPage;
    items.push(...data.items);
    if (!data.cursor.next) return { items, partial: false };
    const { updatedAt, batchUUID } = data.cursor;
    const key = updatedAt + ':' + batchUUID;
    if (!updatedAt || !batchUUID || seen.has(key)) break;
    seen.add(key);
    position = { updatedAt, batchUUID };
  }
  return { items, partial: true };
}

export function wbPublicationIssue(items: WbIssue[], sellerSku: string, submittedAt: Date) {
  return items.filter(item => item.sellerSku === sellerSku && Date.parse(item.updatedAt) >= submittedAt.getTime())
    .sort((first, second) => Date.parse(second.updatedAt) - Date.parse(first.updatedAt))[0];
}
