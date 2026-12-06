import { createHash } from 'node:crypto';
import type { LedgerOperation, WbFinanceDay, WildberriesFinanceResult } from './marketplace-finance';
import type { OzonFinanceResult } from './marketplace-finance-ozon';
import { providerFetch } from './sync-context.ts';

type CostEntry = { productId: string; effectiveAt: Date; unitCost: string };
type ProductLink = { id: string; sku: string; externalId: string; costSku?: string };
type ReferenceCosts = ReadonlyMap<string, number>;
type DateWindow = { from: string; to: string };
type FinanceLine = { label: string; amount: number };
type FinanceArticle = { key: string; title: string; amount: number; details?: FinanceLine[] };
export type FinanceOverviewDay = {
  date: string;
  sales: number | null;
  returns: number | null;
  revenue: number | null;
  expenses: number | null;
  cost: number | null;
  partialCost?: number;
  referenceCost?: boolean;
  estimatedCost?: number;
  articles: FinanceArticle[];
  unclassified?: FinanceLine[];
  missingCost: Array<{ sku: string; date: string; quantity: number }>;
  operations?: LedgerOperation[];
  operationsTotal?: number;
  snapshot?: { id: string; from: string; to: string };
};
export function financeSnapshot(report: DateWindow & { marketplace: string }, day: Pick<FinanceOverviewDay, 'date' | 'revenue' | 'expenses' | 'operations' | 'operationsTotal'>) {
  const id = createHash('sha256').update(JSON.stringify([
    report.marketplace, report.from, report.to, day.date, day.revenue, day.expenses, day.operationsTotal, day.operations,
  ])).digest('hex');
  return { id, from: report.from, to: report.to };
}
const round = (value: number) => Math.round(value * 100) / 100;
const clean = (text: string) => text.trim().toLocaleLowerCase('ru-RU');
const validCurrency = (value: unknown) => typeof value === 'string' && ['RUB', 'RUR', '643'].includes(value.toUpperCase());

export function historicalProductCosts(day: Pick<WbFinanceDay, 'items' | 'itemsComplete'>, links: ProductLink[], history: CostEntry[], reference?: ReferenceCosts) {
  const bySku = new Map<string, Set<string>>();
  const byExternalId = new Map<string, Set<string>>();
  const byProduct = new Map<string, CostEntry[]>();
  const sellerSku = new Map(links.filter((link) => link.costSku).map((link) => [link.id, link.costSku!]));
  for (const { id, sku, externalId } of links) {
    if (sku) bySku.set(clean(sku), new Set([...(bySku.get(clean(sku)) ?? []), id]));
    if (externalId) byExternalId.set(externalId, new Set([...(byExternalId.get(externalId) ?? []), id]));
  }
  for (const entry of history) {
    const list = byProduct.get(entry.productId) ?? [];
    list.push(entry);
    byProduct.set(entry.productId, list);
  }
  let total = 0;
  let covered = 0;
  let referenceCost = false;
  const missingCost: FinanceOverviewDay['missingCost'] = [];
  for (const item of day.items) {
    const ids = new Set([...(bySku.get(clean(item.sellerSku)) ?? []), ...(byExternalId.get(item.externalProductId) ?? [])]);
    const end = Date.parse(item.purchasedOn + 'T23:59:59.999+03:00');
    const candidates = ids.size === 1 ? byProduct.get([...ids][0]!) ?? [] : [];
    let found: CostEntry | undefined;
    for (const entry of candidates) {
      if (entry.effectiveAt.getTime() <= end && (!found || entry.effectiveAt > found.effectiveAt)) found = entry;
    }
    const id = ids.size === 1 ? [...ids][0] : undefined;
    const historyCost = found && Number(found.unitCost) > 0 ? Number(found.unitCost) : undefined;
    const currentCost = ids.size > 1 ? undefined : reference?.get(clean((id && sellerSku.get(id)) || item.sellerSku));
    const cost = historyCost ?? currentCost;
    if (cost === undefined || !Number.isFinite(cost)) missingCost.push({ sku: item.sellerSku || item.externalProductId,
      date: item.purchasedOn, quantity: item.quantity });
    else {
      covered++;
      referenceCost ||= historyCost === undefined;
      total += Math.round(cost * 100) * item.quantity;
    }
  }
  return { cost: day.itemsComplete && missingCost.length === 0 && !referenceCost ? total / 100 : null, missingCost,
    ...(covered && (referenceCost || missingCost.length || !day.itemsComplete) ? { partialCost: total / 100 } : {}),
    ...(referenceCost ? { referenceCost } : {}) };
}

function wbArticles(day: WbFinanceDay): FinanceArticle[] {
  const values: Array<[string, string, number | null]> = [
    ['commission', 'Разница между выручкой и суммой к перечислению', day.commissionAndDifferences],
    ['delivery', 'Доставка', day.logistics], ['storage', 'Хранение', day.storage],
    ['acceptance', 'Приёмка', day.acceptance], ['penalties', 'Штрафы', day.penalties],
    ['deductions', 'Удержания', day.deductions - (day.advertising ?? 0)],
    ['ads', 'Реклама', day.advertising ?? null], ['adjustments', 'Корректировки начислений', -day.adjustments],
  ];
  return values.flatMap(([key, title, amount]) => amount != null && amount !== 0 ? [{ key, title, amount: round(amount) }] : []);
}

export function financeOverviewDays(report: WildberriesFinanceResult | OzonFinanceResult, links: ProductLink[], history: CostEntry[], reference?: ReferenceCosts): FinanceOverviewDay[] {
  if (report.currency && !validCurrency(report.currency)) return [];
  if (report.marketplace === 'wildberries') return report.dashboardDaily?.map(day => ({
    date: day.date, sales: day.sales, returns: day.returns, revenue: day.revenue, expenses: day.expenses,
    operations: day.operations?.slice(0, 200), operationsTotal: day.operationsTotal, snapshot: financeSnapshot(report, day),
    ...historicalProductCosts(day, links, history, reference), articles: wbArticles(day),
  })) ?? [];
  return report.dailyDashboard?.map(day => {
    const estimate = day.accruedSales ? historicalProductCosts(day.accruedSales, links, history, reference) : undefined;
    return {
      date: day.date, sales: day.sales ?? null, returns: day.returns ?? null, revenue: day.revenue,
      expenses: day.expenses,
      operations: day.operations?.slice(0, 200), operationsTotal: day.operationsTotal, snapshot: financeSnapshot(report, day),
      cost: day.revenue === 0 && day.sales === 0 && day.returns === 0 && day.accruedSales?.itemsComplete !== false ? 0 : null,
      ...(estimate?.cost != null && { estimatedCost: estimate.cost }),
      ...(estimate?.partialCost != null && { partialCost: estimate.partialCost, referenceCost: estimate.referenceCost }),
      missingCost: estimate?.missingCost ?? [],
      articles: day.expenseBreakdown ? [
        ...day.expenseBreakdown.articles.map(article => ({
          key: article.key, title: article.label, amount: article.amount, details: article.details,
        })),
        ...(day.expenseBreakdown.ads == null || day.expenseBreakdown.ads === 0 ? [] : [
          { key: 'ads', title: 'Реклама Ozon', amount: day.expenseBreakdown.ads },
        ]),
        ...(day.expenseBreakdown.fbo == null || day.expenseBreakdown.fbo === 0 ? [] : [
          { key: 'fbo', title: 'Услуги FBO', amount: day.expenseBreakdown.fbo, details: day.expenseBreakdown.fboDetails },
        ]),
      ] : [],
      ...(day.expenseBreakdown?.unclassified.length ? { unclassified: day.expenseBreakdown.unclassified } : {}),
    };
  }) ?? [];
}

const jsonObject = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
const moneyValue = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? round(value) : null;
export type FinanceBalance = {
  current?: number | null;
  withdrawable?: number | null;
  statements?: Array<DateWindow & { opening: number | null; closing: number | null; due: number | null; paid: number | null; payouts?: number[] }>;
};

export async function fetchFinanceBalance(platform: 'ozon' | 'wildberries', keys: { apiKey: string; clientId?: string }, window?: DateWindow): Promise<FinanceBalance> {
  if (platform === 'wildberries') {
    const response = await providerFetch('https://finance-api.wildberries.ru/api/v1/account/balance', { headers: { Authorization: keys.apiKey } });
    if (!response.ok) throw new Error('ВБ: баланс временно недоступен.');
    const balance = jsonObject(await response.json());
    if (!validCurrency(balance.currency)) throw new Error('ВБ не вернул баланс в рублях.');
    return { current: moneyValue(balance.current), withdrawable: moneyValue(balance.for_withdraw) };
  }
  if (!window || !keys.clientId) throw new Error('Ozon: не задан период финансового отчёта.');
  const response = await providerFetch('https://api-seller.ozon.ru/v1/finance/cash-flow-statement/list', {
    method: 'POST', headers: { 'Client-Id': keys.clientId, 'Api-Key': keys.apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: { from: window.from + 'T00:00:00Z', to: window.to + 'T23:59:59Z' },
      page: 1, page_size: 20, with_details: true }),
  });
  if (!response.ok) throw new Error('Ozon: отчёт по выплатам временно недоступен.');
  const result = jsonObject(jsonObject(await response.json()).result);
  if (!Array.isArray(result.details)) throw new Error('Ozon не вернул детализацию выплат.');
  const statements = result.details.flatMap(value => {
    const row = jsonObject(value), range = jsonObject(row.period);
    const from = typeof range.begin === 'string' ? range.begin.slice(0, 10) : '';
    const to = typeof range.end === 'string' ? range.end.slice(0, 10) : '';
    if (!from || !to || from < window.from || to > window.to) return [];
    const currency = Array.isArray(result.cash_flows) ? result.cash_flows.map(jsonObject)
      .find(flow => jsonObject(flow.period).id === range.id)?.currency_code : null;
    const payment = jsonObject(row.payments);
    const payouts = Array.isArray(row.payments) ? row.payments.map(jsonObject)
      : Object.hasOwn(payment, 'payment') ? [payment] : null;
    const amounts = payouts?.every(payout => validCurrency(payout.currency_code) && moneyValue(payout.payment) !== null)
      ? payouts.map(payout => moneyValue(payout.payment)!) : null;
    const rub = validCurrency(currency);
    return [{ from, to, opening: rub ? moneyValue(row.begin_balance_amount) : null,
      closing: rub ? moneyValue(row.end_balance_amount) : null, due: rub ? moneyValue(row.invoice_transfer) : null,
      paid: amounts ? round(amounts.reduce((sum, amount) => sum + amount, 0)) : null,
      ...(amounts ? { payouts: amounts } : {}) }];
  });
  return { statements };
}
