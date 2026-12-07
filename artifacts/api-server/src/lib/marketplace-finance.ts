import { providerFetch, SyncDeferred, SyncRejected, syncContext } from './sync-context.ts';
import { unitAccrual, type UnitAccrual } from './unit-finance.ts';
export type WildberriesFinanceTotals = {
  retailAmount: number;
  sellerPayout: number;
  delivery: number;
  storage: number;
  acceptance: number;
  penalties: number;
  additionalPayments: number;
  deductions: number;
  acquiring: number;
  marketplaceReward: number;
};

export type WildberriesFinanceResult = {
  marketplace: "wildberries";
  currency: string | null;
  from: string;
  to: string;
  rowsCount: number;
  incomplete: boolean;
  totals: WildberriesFinanceTotals;
  soldItems: Array<{ sellerSku: string; externalProductId: string; quantity: number }>;
  dashboardDaily?: WbFinanceDay[];
  dashboardVersion?: number;
  unitAccrualsVersion?: number;
  catalogCost?: { matchedUnits: number; unmatchedUnits: number; costOfGoods: number };
};

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as UnknownRecord
    : {};
}

function amount(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string") return 0;
  const parsed = Number(value.trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : 0;
}

function textField(row: UnknownRecord, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (typeof value === "string" || typeof value === "number") {
      const text = String(value).trim();
      if (text) return text;
    }
  }
  return "";
}

const FIELDS = [
  "rrdId", "rrDate", "saleDt", "orderDt", "docTypeName", "sellerOperName", "currency", "retailAmount", "forPay", "vendorCode", "nmId", "quantity",
  "deliveryService", "paidStorage", "paidAcceptance", "penalty", "bonusTypeName",
  "additionalPayment", "deduction", "acquiringFee", "ppvzReward", "shkId",
];

const rubles = (value: number) => Math.round(value * 100) / 100;

export type LedgerOperation = {
  id: string | null; label: string; amount: number | null; posting?: string; payoutDate?: string;
  category?: string; code?: string; details?: Array<{ label: string; code?: string; amount: number | null }>;
  wbDeduction?: { product: string; item: string; reason: string; amount: number };
};

export type WbFinanceDay = {
  date: string;
  sales: number | null;
  returns: number | null;
  revenue: number | null;
  expenses: number | null;
  commissionAndDifferences: number | null;
  logistics: number;
  storage: number;
  acceptance: number;
  penalties: number;
  deductions: number;
  advertising?: number;
  adjustments: number;
  items: { sellerSku: string; externalProductId: string; purchasedOn: string; quantity: number }[];
  itemsComplete: boolean;
  operations?: LedgerOperation[];
  operationsTotal?: number;
  unitAccruals?: UnitAccrual[];
};

function requiredAmount(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const number = Number(String(value).replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(number) ? number : null;
}

export function wbFinanceDays(input: unknown[], from: string, to: string): WbFinanceDay[] | undefined {
  const days = new Map<string, WbFinanceDay>();
  for (const value of input) {
    const row = record(value);
    const date = textField(row, 'rrDate').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < from || date > to) return undefined;
    const day = days.get(date) ?? {
      date, sales: 0, returns: 0, revenue: 0, expenses: 0, commissionAndDifferences: 0, logistics: 0, storage: 0,
      acceptance: 0, penalties: 0, deductions: 0, advertising: 0, adjustments: 0, items: [], itemsComplete: true,
      operations: [], operationsTotal: 0, unitAccruals: [],
    };
    const type = textField(row, 'docTypeName').toLocaleLowerCase('ru-RU');
    const operation = textField(row, 'sellerOperName').toLocaleLowerCase('ru-RU');
    const returned = type.includes('возврат');
    const sold = type.includes('продаж');
    const payout = sold || returned ? requiredAmount(row.forPay ?? row.ppvzForPay) : 0;
    if (returned || sold) {
      const retail = requiredAmount(row.retailAmount);
      const accrued = requiredAmount(row.forPay ?? row.ppvzForPay);
      if (returned) day.returns = day.returns === null || retail === null ? null : day.returns + Math.abs(retail);
      else day.sales = day.sales === null || retail === null ? null : day.sales + retail;
      day.commissionAndDifferences = day.commissionAndDifferences === null || retail === null || accrued === null
        ? null : day.commissionAndDifferences + (returned ? -Math.abs(retail) + Math.abs(accrued) : retail - accrued);
      const quantity = Math.abs(amount(row.quantity));
      if (quantity) {
        const sellerSku = textField(row, 'vendorCode', 'saName');
        const externalProductId = textField(row, 'nmId');
        const purchasedOn = textField(row, 'saleDt').slice(0, 10);
        if ((!sellerSku && !externalProductId) || !/^\d{4}-\d{2}-\d{2}$/.test(purchasedOn)
          || operation && !['продажа', 'возврат'].includes(operation)) day.itemsComplete = false;
        else day.items.push({ sellerSku, externalProductId, purchasedOn, quantity: returned ? -quantity : quantity });
      } else if (retail !== 0) day.itemsComplete = false;
    }
    day.logistics += amount(row.deliveryService ?? row.deliveryRub);
    day.storage += amount(row.paidStorage ?? row.storageFee);
    day.acceptance += amount(row.paidAcceptance ?? row.acceptance);
    day.penalties += amount(row.penalty);
    const deduction = amount(row.deduction);
    day.deductions += deduction;
    const detail = textField(row, 'bonusTypeName', 'bonus_type_name');
    if (/(?:вб|wb|wildberries)[\s.\-]*продвижени/iu.test(`${operation} ${detail}`)) {
      day.advertising = (day.advertising ?? 0) + deduction;
    }
    day.adjustments += amount(row.additionalPayment);
    day.operationsTotal = (day.operationsTotal ?? 0) + 1;
    {
      const expense = amount(row.deliveryService ?? row.deliveryRub) + amount(row.paidStorage ?? row.storageFee) +
        amount(row.paidAcceptance ?? row.acceptance) + amount(row.penalty) + deduction - amount(row.additionalPayment);
      day.operations!.push({ id: textField(row, 'rrdId') || null,
        label: textField(row, 'sellerOperName', 'docTypeName') || 'Начисление ВБ',
        amount: payout === null ? null : rubles((returned ? -Math.abs(payout) : payout) - expense),
        ...(deduction !== 0 && textField(row, 'shkId') && { wbDeduction: { product: textField(row, 'nmId'),
          item: textField(row, 'shkId'), reason: detail || operation, amount: rubles(deduction) } }) });
      const id = textField(row, 'rrdId');
      const retail = sold || returned ? requiredAmount(row.retailAmount) : 0;
      const externalProductId = textField(row, 'nmId');
      const sellerSku = textField(row, 'vendorCode', 'saName');
      const orderDate = textField(row, 'orderDt').slice(0, 10);
      if (id && payout !== null && retail !== null) {
        const revenue = returned ? -Math.abs(retail) : retail;
        const proceeds = returned ? -Math.abs(payout) : payout;
        const quantity = sold || returned ? (returned ? -1 : 1) * Math.abs(amount(row.quantity)) : 0;
        const accrual = unitAccrual(id, date, { sellerSku, externalProductId: /^[1-9]\d*$/.test(externalProductId) ? externalProductId : undefined,
          orderDate: /^\d{4}-\d{2}-\d{2}$/.test(orderDate) ? orderDate : undefined },
        revenue, proceeds - expense, quantity, rubles(revenue - proceeds), amount(row.deliveryService ?? row.deliveryRub));
        if (accrual) (day.unitAccruals ??= []).push(accrual);
      }
    }
    days.set(date, day);
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map(day => ({
    ...day,
    revenue: day.sales === null || day.returns === null ? null : rubles(day.sales - day.returns),
    expenses: day.commissionAndDifferences === null ? null : rubles(
      day.commissionAndDifferences + day.logistics + day.storage + day.acceptance + day.penalties + day.deductions - day.adjustments),
  }));
}

export function matchedFinanceAmounts(days: ReadonlyArray<{ revenue: number | null; expenses: number | null }>) {
  let revenueCents = 0;
  let payoutCents = 0;
  let coveredDays = 0;
  for (const day of days) {
    if (day.revenue == null || day.expenses == null || !Number.isFinite(day.revenue) || !Number.isFinite(day.expenses)) continue;
    const revenue = Math.round(day.revenue * 100);
    revenueCents += revenue;
    payoutCents += revenue - Math.round(day.expenses * 100);
    coveredDays++;
  }
  return { revenueCents, payoutCents, coveredDays };
}

export function aggregateWildberriesFinance(rows: unknown[]): WildberriesFinanceTotals {
  const totals: WildberriesFinanceTotals = {
    retailAmount: 0,
    sellerPayout: 0,
    delivery: 0,
    storage: 0,
    acceptance: 0,
    penalties: 0,
    additionalPayments: 0,
    deductions: 0,
    acquiring: 0,
    marketplaceReward: 0,
  };

  for (const raw of rows) {
    const row = record(raw);
    totals.retailAmount += amount(row["retailAmount"]);
    totals.sellerPayout += amount(row.forPay ?? row.ppvzForPay);
    totals.delivery += amount(row.deliveryService ?? row.deliveryRub);
    totals.storage += amount(row.paidStorage ?? row.storageFee);
    totals.acceptance += amount(row.paidAcceptance ?? row.acceptance);
    totals.penalties += amount(row["penalty"]);
    totals.additionalPayments += amount(row["additionalPayment"]);
    totals.deductions += amount(row["deduction"]);
    totals.acquiring += amount(row["acquiringFee"]);
    totals.marketplaceReward += amount(row["ppvzReward"]);
  }

  for (const key of Object.keys(totals) as Array<keyof WildberriesFinanceTotals>) {
    totals[key] = Math.round(totals[key] * 100) / 100;
  }
  return totals;
}

async function financeRequest(
  url: string,
  apiKey: string,
  body: Record<string, unknown>,
): Promise<unknown[]> {
  let response: Response;
  try {
    response = await providerFetch(url, {
      method: "POST",
      headers: {
        Authorization: apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    if (error instanceof SyncDeferred || error instanceof SyncRejected) throw error;
    throw new Error("Финансовый API Wildberries не ответил. Повторите попытку позже.");
  }

  if (response.status === 204) return [];
  if (response.status === 401 || response.status === 403) {
    throw new Error("Wildberries отклонил запрос. Проверьте наличие прав категории «Финансы» у API-ключа.");
  }
  if (response.status === 429) {
    throw new Error("Wildberries ограничил частоту финансовых запросов. Подождите не менее минуты перед повторной загрузкой.");
  }
  if (!response.ok) {
    throw new Error(`Финансовый API Wildberries вернул ошибку ${response.status}.`);
  }

  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error("Wildberries вернул неожиданный формат финансового отчёта.");
  }
  return payload;
}

export async function getWildberriesFinanceReport(
  apiKey: string,
  from: string,
  to: string,
): Promise<WildberriesFinanceResult> {
  const byId = new Map<string, unknown>();
  let rrdId = 0;
  for (;;) {
    const page = await financeRequest(
      "https://finance-api.wildberries.ru/api/finance/v1/sales-reports/detailed", apiKey,
      { dateFrom: `${from}T00:00:00`, dateTo: `${to}T23:59:59`, period: "daily", limit: 100000, rrdId, fields: FIELDS },
    );
    for (let i=0; i<page.length; i++) {
      const id = record(page[i]).rrdId;
      byId.set(id === undefined ? `single:${i}` : String(id), page[i]);
    }
    if (page.length < 100000) break;
    const next = Number(record(page[page.length-1]).rrdId);
    if (!Number.isSafeInteger(next) || next <= rrdId) throw new Error('ВБ: курсор финансового отчёта не продвинулся.');
    rrdId = next;
  }
  const rows = [...byId.values()];
  const currencies = new Set(rows.map(row => record(row).currency).filter(Boolean));
  if (currencies.size > 1) throw new Error('ВБ: отчёт содержит разные валюты; складывать суммы нельзя.');

  const currency = rows.map((row) => record(row)["currency"])
    .find((value): value is string => typeof value === "string") ?? null;

  const soldItemsByIdentity = new Map<string, { sellerSku: string; externalProductId: string; quantity: number }>();
  for (const raw of rows) {
    const row = record(raw);
    const docType = textField(row, "docTypeName", "doc_type_name").toLocaleLowerCase("ru-RU");
    if (!docType.includes("продаж") && !docType.includes("возврат")) continue;
    const sellerSku = textField(row, "vendorCode", "saName", "sa_name", "supplierArticle");
    const externalProductId = textField(row, "nmId", "nm_id", "nmID");
    if (!sellerSku && !externalProductId) continue;
    const qty = Math.abs(amount(row["quantity"]));
    if (!qty) continue;
    const signedQuantity = docType.includes("возврат") ? -qty : qty;
    const identity = `${sellerSku.toLocaleLowerCase("ru-RU")}\u0000${externalProductId}`;
    const previous = soldItemsByIdentity.get(identity);
    if (previous) previous.quantity += signedQuantity;
    else soldItemsByIdentity.set(identity, { sellerSku, externalProductId, quantity: signedQuantity });
  }

  return {
    marketplace: "wildberries",
    currency,
    from,
    to,
    rowsCount: rows.length,
    incomplete: false,
    dashboardVersion: 3,
    unitAccrualsVersion: 1,
    dashboardDaily: wbFinanceDays(rows, from, to),
    totals: aggregateWildberriesFinance(rows),
    soldItems: [...soldItemsByIdentity.values()].filter((item) => item.quantity !== 0),
  };
}
