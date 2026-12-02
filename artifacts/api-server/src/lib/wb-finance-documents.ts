import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { providerFetch, SyncRejected } from './sync-context';

const base = 'https://documents-api.wildberries.ru/api/v1/documents/';
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const str = (value: unknown) => typeof value === 'string' ? value : '';
export const documentId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
export const documentExtension = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9]{1,8}$/i.test(value);

export async function loadWbFinanceDocuments(apiKey: string, from: string, to: string) {
  const query = new URLSearchParams({ locale: 'ru', beginTime: from, endTime: to, sort: 'date', order: 'desc', limit: '50' });
  const response = await providerFetch(base + 'list?' + query, { headers: { Authorization: apiKey } });
  if (!response.ok) throw new SyncRejected(response.status);
  const list = record(record(await response.json()).data).documents;
  if (!Array.isArray(list) && list !== null) throw new Error('ВБ не вернул список документов.');
  const documents = (list ?? []).flatMap(value => {
    const item = record(value);
    return documentId(item.serviceName) ? [{ id: item.serviceName, name: str(item.name), category: str(item.category),
      createdAt: str(item.creationTime), extensions: Array.isArray(item.extensions) ? item.extensions.filter(documentExtension) : [] }] : [];
  });
  return { documents, truncated: list?.length === 50 };
}

export const wbDocumentUrl = (id: string, extension: string) => base + 'download?' + new URLSearchParams({ serviceName: id, extension });

export async function getWbFinanceDocument(connection: MarketplaceConnection, url: string, onLimit: (headers: Headers) => Promise<unknown>) {
  const maxSize = 34 * 1024 * 1024;
  const { apiKey } = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
  const response = await fetch(url, { headers: { Authorization: apiKey }, signal: AbortSignal.timeout(30_000), redirect: 'error' });
  if (response.status === 429) await onLimit(response.headers);
  if (!response.ok) {
    await response.body?.cancel();
    throw new SyncRejected(response.status);
  }
  if (Number(response.headers.get('content-length')) > maxSize) {
    await response.body?.cancel();
    throw new Error('Скачайте этот файл из кабинета ВБ. Он больше 25 МБ.');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('ВБ не вернул файл.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxSize) {
        await reader.cancel();
        throw new Error('Скачайте этот файл из кабинета ВБ. Он больше 25 МБ.');
      }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  const file = record(record(JSON.parse(Buffer.concat(chunks).toString('utf8'))).data);
  const document = str(file.document);
  if (!/^[a-z0-9+/]+={0,2}$/i.test(document)) throw new Error('ВБ вернул файл в неизвестном формате.');
  return { fileName: str(file.fileName).replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 160), file: Buffer.from(document, 'base64') };
}
