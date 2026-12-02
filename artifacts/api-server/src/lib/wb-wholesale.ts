import type { MarketplaceConnection } from '@workspace/db';
import { decryptCredentials } from './marketplace-credentials';
import { reserveMarketplaceRequest } from './marketplace-sync';
import { SyncRejected } from './sync-context';

export type WholesaleTier = { level: number; minQuantity: number; wholesaleDiscount: number };
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const bounded = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && Number(value) >= min && Number(value) <= max;

export function parseWholesaleTiers(value: unknown, contiguous = false): WholesaleTier[] | undefined {
  if (!Array.isArray(value) || value.length > 3) return;
  const result: WholesaleTier[] = [];
  for (const row of value) {
    const tier = record(row);
    if (!bounded(tier.level, 1, 3) || !bounded(tier.minQuantity, 2, 1800) || !bounded(tier.wholesaleDiscount, 1, 50)) return;
    result.push({ level: tier.level, minQuantity: tier.minQuantity, wholesaleDiscount: tier.wholesaleDiscount });
  }
  result.sort((a, b) => a.level - b.level);
  if (result.some((item, index) => (contiguous && item.level !== index + 1) || result.slice(0, index).some(previous =>
    previous.level >= item.level || previous.minQuantity >= item.minQuantity || previous.wholesaleDiscount >= item.wholesaleDiscount))) return;
  return result;
}

export function wholesalePayload(previous: WholesaleTier[], tiers: WholesaleTier[]) {
  const next = tiers.map(tier => ({ ...tier }));
  const removed = previous.find(tier => tier.level > tiers.length);
  if (removed) next.push({ ...removed, wholesaleDiscount: 0 });
  return next;
}

export function wholesalePrice(price: number, discount: number) {
  return Math.round(price * (100 - discount)) / 100;
}

export async function sendWbWholesale(connection: MarketplaceConnection, nmId: number, tiers: WholesaleTier[]) {
  const url = 'https://discounts-prices-api.wildberries.ru/api/discounts-prices/v1/upload/task/b2b/wholesale';
  const defer = await reserveMarketplaceRequest(connection, url);
  const { apiKey } = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST', headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: [{ nmId, wholesaleDiscountThreshold: tiers }] }),
      signal: AbortSignal.timeout(20_000), redirect: 'error',
    });
  } catch { return { status: 'unknown', message: 'ВБ не подтвердил получение. Проверьте историю скидок перед повтором.' }; }
  if (response.status === 429) {
    const until = await defer(response.headers);
    return { status: 'rejected', message: 'ВБ ждёт разрешённое время запроса до ' + new Date(until).toLocaleString('ru-RU') + '.' };
  }
  if (response.status >= 500 || response.status === 408) return { status: 'unknown', message: 'ВБ не подтвердил результат. Проверьте историю скидок.' };
  if (!response.ok) throw new SyncRejected(response.status);
  const payload = record(await response.json().catch(() => null));
  const result = Array.isArray(payload.results) ? payload.results.map(record).find(item => item.nmId === nmId) : undefined;
  if (result?.success === true && bounded(payload.id, 1, Number.MAX_SAFE_INTEGER)) {
    return { status: 'accepted', taskId: payload.id, message: 'ВБ принял настройки скидок. Дождитесь их появления в истории изменений.' };
  }
  if (result?.success === false) return { status: 'rejected', message: 'ВБ отклонил скидки. Проверьте количество и процент на каждом уровне.' };
  return { status: 'unknown', message: 'ВБ вернул неизвестный результат. Сверьте историю скидок.' };
}
