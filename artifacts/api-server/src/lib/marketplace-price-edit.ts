import { pool, type MarketplaceConnection } from "@workspace/db";
import { decryptCredentials } from "./marketplace-credentials";
import { reserveMarketplaceRequest } from "./marketplace-sync";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" ? value as Json : {};
const wbPrices = "https://discounts-prices-api.wildberries.ru";
const ozonPrices = "https://api-seller.ozon.ru/v1/product/import/prices";

export function decimalPrice(input: unknown): number | undefined {
  if (typeof input !== "string" && typeof input !== "number") return;
  const value = String(input).trim().replace(",", ".");
  return /^\d{1,12}(?:\.\d{1,2})?$/.test(value) && Number(value) > 0 ? Number(value) : undefined;
}

export function wbPriceSetup(value: unknown) {
  const input = object(value);
  if (input.currency !== "RUB" || !Array.isArray(input.sizes) || !input.sizes.length) return;
  const discount = input.discount;
  if (typeof discount !== "number" || discount < 0 || discount > 100 || !Number.isFinite(discount)) return;
  const sizes = input.sizes.flatMap(raw => {
    const row = object(raw);
    const amount = decimalPrice(row.price);
    const id = String(row.id ?? "");
    return amount && Number.isInteger(amount) && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))
      ? [{ id, label: String(row.label || id), price: amount }] : [];
  });
  if (sizes.length !== input.sizes.length) return;
  if (input.bySize) return { discount, sizes };
  if (!sizes.every(size => size.price === sizes[0].price)) return;
  return { discount, sizes: [{ id: "", label: "Все размеры", price: sizes[0].price }] };
}

export type PriceReceipt = {
  status: "sending" | "pending" | "applied" | "rejected" | "quarantined" | "unknown";
  taskId: string | null; requestedPrice: string; message: string | null;
  submittedAt: Date; nextCheckAt?: Date; historyConfirmed?: boolean;
};

export function wbHistoryOutcome(data: Json, taskId: string, externalId: string, sizeId: string, price: number) {
  if (String(data.uploadID) !== taskId || !Array.isArray(data.historyGoods)) return "incomplete";
  const lines = data.historyGoods.map(object).filter(row => String(row.nmID) === externalId && (!sizeId || String(row.sizeID) === sizeId));
  if (!lines.length) return "incomplete";
  if (lines.some(row => /quarantine|карантин/i.test(String(row.errorText ?? "")))) return "quarantined";
  const succeeded = lines.filter(row => Number(row.status) === 2 && !String(row.errorText ?? "").trim() && Number(row.price) === price);
  const rejected = lines.filter(row => Number(row.status) === 3 || Boolean(String(row.errorText ?? "").trim()));
  if (succeeded.length === lines.length) return "confirmed";
  if (rejected.length === lines.length) return "rejected";
  return succeeded.length > 0 && rejected.length > 0 ? "partial" : "incomplete";
}

export function wbCurrentPriceMatches(data: Json, externalId: string, sizeId: string, price: number) {
  const items = Array.isArray(data.listGoods) ? data.listGoods.map(object) : [];
  const goods = items.filter(row => String(row.nmID) === externalId && row.currencyIsoCode4217 === "RUB");
  const sizes = sizeId ? goods.filter(row => String(row.sizeID) === sizeId)
    : goods.flatMap(row => Array.isArray(row.sizes) ? row.sizes.map(object) : []);
  return sizes.length > 0 && sizes.every(row => Number(row.price) === price);
}

export async function sendMarketplacePrice(connection: MarketplaceConnection, card: { sellerSku: string; externalId: string },
  price: number, sizeId: string, preserved: { oldPrice?: number; marketplaceMinimum?: number }): Promise<{
    status: PriceReceipt["status"]; taskId?: string; message?: string;
  }> {
  const wb = connection.marketplace === "wildberries";
  const url = wb ? wbPrices + (sizeId ? "/api/v2/upload/task/size" : "/api/v2/upload/task") : ozonPrices;
  const limit = await reserveMarketplaceRequest(connection, url);
  const key = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const body = wb ? { data: [{ nmID: Number(card.externalId), ...(sizeId ? { sizeID: Number(sizeId) } : {}), price }] }
    : { prices: [{ offer_id: card.sellerSku, currency_code: "RUB", price: price.toFixed(2),
      ...(preserved.oldPrice ? { old_price: preserved.oldPrice.toFixed(2) } : {}),
      ...(preserved.marketplaceMinimum ? { min_price: preserved.marketplaceMinimum.toFixed(2) } : {}) }] };
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(20_000), redirect: "error",
      headers: { "Content-Type": "application/json", ...(wb ? { Authorization: key.apiKey } : { "Client-Id": key.clientId, "Api-Key": key.apiKey }) },
    });
  } catch {
    return { status: "unknown", message: "Площадка не подтвердила получение. Сверьте цену в её кабинете перед повтором." };
  }
  if (response.status === 429) {
    const until = await limit(response.headers);
    return { status: "rejected", message: "Площадка ограничила запросы до " + new Date(until).toLocaleString("ru-RU", { timeZone: "Asia/Yekaterinburg" }) + " (Екатеринбург)." };
  }
  if (response.status >= 500 || response.status === 408) return { status: "unknown", message: "Результат не подтверждён. Сверьте цену в кабинете площадки перед повтором." };
  if ([401, 403].includes(response.status)) return { status: "rejected", message: "Ключ площадки не даёт права менять цены." };
  const data = object(await response.json().catch(() => null));
  if (response.ok && wb) {
    const taskId = String(object(data.data).id ?? "");
    if (/^[1-9]\d*$/.test(taskId)) return { status: "pending", taskId, message: "ВБ принял заявку. Цена обновится после обработки." };
  }
  const results = Array.isArray(data.result) ? data.result.map(object) : [];
  const result = results.find(item => item.offer_id === card.sellerSku);
  if (response.ok && !wb && result?.updated === true && (!Array.isArray(result.errors) || result.errors.length === 0)) {
    return { status: "applied", message: "Ozon подтвердил изменение цены." };
  }
  const issues = Array.isArray(result?.errors) ? result.errors.map(error => object(error).code).filter(code => typeof code === "string").join(", ") : "";
  if (response.ok && (wb ? data.error !== true : !result)) return { status: "unknown", message: "Площадка вернула неожиданный ответ. Сверьте цену в её кабинете перед повтором." };
  return { status: "rejected", message: issues ? "Площадка отклонила цену · " + issues : "Площадка отклонила изменение цены." };
}

export async function refreshWbPriceReceipt(connection: MarketplaceConnection, sellerSku: string, sizeId: string, externalId: string) {
  const params = [connection.id, sellerSku, sizeId];
  const select = 'SELECT status,task_id AS "taskId",requested_price::text AS "requestedPrice",message,submitted_at AS "submittedAt",next_check_at AS "nextCheckAt",history_confirmed AS "historyConfirmed" FROM marketplace_price_changes WHERE connection_id=$1 AND seller_sku=$2 AND size_id=$3';
  let { rows: [receipt] } = await pool.query<PriceReceipt>(select, params);
  if (receipt?.status !== "pending" || !receipt.taskId) return receipt;
  const claimed = await pool.query(`
    UPDATE marketplace_price_changes SET next_check_at=now()+interval '2 minutes'
    WHERE connection_id=$1 AND seller_sku=$2 AND size_id=$3 AND task_id=$4 AND status='pending' AND next_check_at<=now()
    RETURNING next_check_at AS "nextCheckAt"
  `, [...params, receipt.taskId]);
  if (!claimed.rowCount) return receipt;
  receipt.nextCheckAt = claimed.rows[0]?.nextCheckAt;
  const taskId = receipt.taskId;
  const requestedPrice = Number(receipt.requestedPrice);
  const { apiKey } = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  async function readPriceData(url: string) {
    const defer = await reserveMarketplaceRequest(connection, url);
    const response = await fetch(url, { headers: { Authorization: apiKey }, signal: AbortSignal.timeout(15_000), redirect: "error" });
    if (response.status === 429) await defer(response.headers);
    return response.ok ? object(object(await response.json()).data) : null;
  }
  try {
    let status: PriceReceipt["status"] = "pending";
    let message = "ВБ подтвердил обработку заявки. Сверяем текущую цену.";
    let historyConfirmed = receipt.historyConfirmed ?? false;
    if (!historyConfirmed) {
      const data = await readPriceData(wbPrices + "/api/v2/history/goods/task?" + new URLSearchParams({ uploadID: taskId, limit: "100", offset: "0" }));
      if (!data) return receipt;
      const outcome = wbHistoryOutcome(data, taskId, externalId, sizeId, requestedPrice);
      historyConfirmed = outcome === "confirmed";
      if (outcome === "rejected" || outcome === "quarantined") status = outcome;
      if (outcome === "quarantined") message = "ВБ отправил цену в карантин. Проверьте товар в кабинете ВБ.";
      if (outcome === "rejected") message = "ВБ отклонил изменение цены.";
      if (outcome === "partial") message = "ВБ применил часть изменений. Уточняем состояние товара и размера.";
      if (outcome === "incomplete") message = "Строка заявки ещё не подтверждена ВБ. Проверим тот же номер.";
    } else {
      const url = sizeId ? "/api/v2/list/goods/size/nm?" + new URLSearchParams({ nmID: externalId, limit: "1000", offset: "0" })
        : "/api/v2/list/goods/filter?" + new URLSearchParams({ filterNmID: externalId, limit: "1", offset: "0" });
      const current = await readPriceData(wbPrices + url);
      if (!current) return receipt;
      if (wbCurrentPriceMatches(current, externalId, sizeId, requestedPrice)) {
        status = "applied";
        message = "ВБ подтвердил изменение цены. Текущая цена совпадает с заявкой.";
      } else message = "Заявка обработана. Цена в каталоге пока отличается от запрошенной.";
    }
    await pool.query(`
      UPDATE marketplace_price_changes SET status=$5,message=$6,history_confirmed=$7
      WHERE connection_id=$1 AND seller_sku=$2 AND size_id=$3 AND task_id=$4 AND status='pending'
    `, [...params, taskId, status, message, historyConfirmed]);
    ({ rows: [receipt] } = await pool.query<PriceReceipt>(select, params));
  } catch { /* Keep the accepted request pending when verification is deferred. */ }
  return receipt;
}
