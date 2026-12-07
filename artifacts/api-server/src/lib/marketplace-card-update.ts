import { createHash } from 'node:crypto';
import { retryAtFromHeaders, SyncDeferred } from './sync-context.ts';

type Json = Record<string, unknown>;
type Credentials = { apiKey: string; clientId?: string };
type Marketplace = 'ozon' | 'wildberries';
export type CardChanges = { name: string; description: string; brand: string; dimensions?: { length: number; width: number; height: number } };
const record = (value: unknown): Json => value && typeof value === 'object' ? value as Json : {};
const items = (value: unknown): Json[] => Array.isArray(value) ? value.map(record) : [];

const documentFields = ['type', 'number', 'productNumber', 'tradeName', 'applicant', 'startDate', 'endDate'] as const;
function writableDocument(document: Json) {
  return Object.fromEntries(documentFields.filter(key => document[key] != null).map(key => [key, document[key]]));
}

export function wbCardDocuments(value: unknown, includeVerdicts = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const source = record(value);
  const verdict = (field: unknown) => {
    const data = record(field);
    return Object.keys(data).length ? {
      status: data.status, reason: typeof data.reason === 'string' ? data.reason.slice(0, 1000) : null,
      ...(typeof data.verified === 'boolean' ? { verified: data.verified } : {}),
      ...(typeof data.isFullyChecked === 'boolean' ? { isFullyChecked: data.isFullyChecked } : {}),
    } : undefined;
  };
  return {
    ...(typeof source.excludeDocuments === 'boolean' ? { excludeDocuments: source.excludeDocuments } : {}),
    ...(Array.isArray(source.items) ? { items: items(source.items).map(item => ({
      ...writableDocument(item), ...(includeVerdicts ? { verdict: verdict(item.verdict) } : {}),
    })) } : {}),
    ...(includeVerdicts ? { overallVerdict: verdict(source.overallVerdict) } : {}),
  };
}

async function cardRequest(url: string, keys: Credentials, body: object) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
    headers: { 'Content-Type': 'application/json', ...(keys.clientId
      ? { 'Client-Id': keys.clientId, 'Api-Key': keys.apiKey } : { Authorization: keys.apiKey }) },
    body: JSON.stringify(body),
  });
  if (response.status === 429) throw new SyncDeferred(retryAtFromHeaders(response.headers, Date.now(), 60_000), 'provider', 'Площадка ограничила частоту запросов.');
  if (!response.ok) throw new Error(`Площадка вернула HTTP ${response.status}.`);
  const data = record(await response.json());
  if (data.error === true) throw new Error('Площадка отклонила запрос обновления карточки.');
  return data;
}

async function currentCard(marketplace: Marketplace, keys: Credentials, sku: string, externalId: string) {
  if (marketplace === 'ozon') {
    const payload = await cardRequest('https://api-seller.ozon.ru/v1/product/info/description', keys, { offer_id: sku, product_id: 0 });
    const row = record(payload.result);
    if (row.offer_id != null && String(row.offer_id) !== sku || typeof row.description !== 'string') {
      throw new Error('Ozon не подтвердил описание этой карточки.');
    }
    return row;
  }
  const payload = await cardRequest('https://content-api.wildberries.ru/content/v2/get/cards/list', keys, {
    settings: { cursor: { limit: 100 }, filter: { textSearch: externalId, withPhoto: -1 } },
  });
  const row = items(payload.cards).find(item => String(item.nmID) === externalId && item.vendorCode === sku);
  if (!row || !Array.isArray(row.sizes) || row.sizes.length === 0) throw new Error('ВБ не подтвердил карточку и её размеры.');
  return row;
}

export async function prepareCardChanges(marketplace: Marketplace, keys: Credentials, sku: string, externalId: string, changes: CardChanges) {
  const card = await currentCard(marketplace, keys, sku, externalId);
  const beforeDimensions = record(card.dimensions);
  const nextDimensions = marketplace === 'wildberries' && changes.dimensions
    ? { ...changes.dimensions, weightBrutto: beforeDimensions.weightBrutto } : undefined;
  if (nextDimensions && (typeof nextDimensions.weightBrutto !== 'number' || nextDimensions.weightBrutto <= 0)) {
    throw new Error('В карточке ВБ не указан вес в упаковке. Уточните его перед изменением габаритов.');
  }
  const displayed = (item: Json) => [item.length, item.width, item.height].map(value => typeof value === 'number' ? value : '—').join(' × ') + ' см';
  const fields = [
    ...(marketplace === 'wildberries' ? [
      { field: 'Название', before: String(card.title ?? ''), after: changes.name },
      { field: 'Бренд', before: String(card.brand ?? ''), after: changes.brand },
    ] : []),
    { field: 'Описание', before: String(card.description ?? ''), after: changes.description },
    ...(nextDimensions ? [{ field: 'Габариты в упаковке', before: displayed(beforeDimensions), after: displayed(nextDimensions) }] : []),
  ].filter(row => row.after.trim() && row.after !== row.before);
  const fingerprint = createHash('sha256').update(JSON.stringify([sku, externalId, fields, ...(nextDimensions ? [nextDimensions] : [])])).digest('hex');
  return { fields, fingerprint, card, dimensions: nextDimensions };
}

export async function sendCardChanges(marketplace: Marketplace, keys: Credentials, sku: string, plan: Awaited<ReturnType<typeof prepareCardChanges>>) {
  if (!plan.fields.length) return 'Карточка уже содержит эти значения.';
  if (marketplace === 'ozon') {
    const next = plan.fields[0].after;
    const reply = await cardRequest('https://api-seller.ozon.ru/v1/product/attributes/update', keys, { items: [
      { offer_id: sku, attributes: [{ id: 4191, complex_id: 0, values: [{ value: next }] }] },
    ] });
    const task = String(record(reply.result).task_id ?? reply.task_id ?? '');
    if (!/^[1-9]\d*$/.test(task)) throw new Error('Ozon не подтвердил номер задания. Проверьте карточку в кабинете.');
    return 'Ozon принял изменения на проверку. Задание № ' + task + '.';
  }
  const { card } = plan;
  // The WB method replaces the provided card. Carry the latest dimensions,
  // documents, characteristics, and all sizes from the confirmed read.
  const enriched = writableWbCard(card);
  for (const row of plan.fields) {
    if (row.field === 'Габариты в упаковке' && plan.dimensions) {
      enriched.dimensions = plan.dimensions;
      continue;
    }
    const key = row.field === 'Название' ? 'title' : row.field === 'Бренд' ? 'brand' : 'description';
    enriched[key] = row.after;
  }
  await cardRequest('https://content-api.wildberries.ru/content/v2/cards/update', keys, [enriched]);
  return 'ВБ принял изменения на проверку.';
}

function writableWbCard(card: Json) {
  const allowed = ['nmID', 'vendorCode', 'kizMarked', 'brand', 'title', 'gtin', 'description', 'dimensions', 'characteristics', 'sizes'];
  const fields = Object.fromEntries(allowed.filter(key => card[key] != null).map(key => [key, card[key]]));
  const documents = wbCardDocuments(card.documents);
  return documents ? { ...fields, documents } : fields;
}

export async function prepareWbDocumentChange(keys: Credentials, sku: string, externalId: string,
  change: { index: number; number: string } | { exempt: true }) {
  const card = await currentCard('wildberries', keys, sku, externalId);
  const before = wbCardDocuments(card.documents);
  const docs = before?.items ?? [];
  if ('exempt' in change && docs.length) throw new Error('У карточки уже есть документы ВБ. Сначала проверьте их в кабинете площадки.');
  if ('index' in change && !docs[change.index]) throw new Error('Документ изменился на площадке. Обновите список.');
  const after = 'exempt' in change ? { excludeDocuments: true }
    : { ...before, items: docs.map((item, index) => index === change.index ? { ...item, number: change.number } : item) };
  const fingerprint = createHash('sha256').update(JSON.stringify([sku, externalId, before, after])).digest('hex');
  return { before, after, fingerprint, card };
}

export async function sendWbDocumentChange(keys: Credentials, plan: Awaited<ReturnType<typeof prepareWbDocumentChange>>) {
  await cardRequest('https://content-api.wildberries.ru/content/v2/cards/update', keys,
    [{ ...writableWbCard(plan.card), documents: plan.after }]);
}
