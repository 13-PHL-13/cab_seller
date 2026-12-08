import { calendarDays } from './dashboard-model.ts';
import { localCsvDate, readLocalCsv } from './local-csv.ts';

export type Range = { from: string; to: string };
type FinanceLine = { label: string; amount: number };
type Article = { key: string; title: string; amount: number; details?: FinanceLine[] };
export type FinanceDay = {
  date: string; sales: number | null; returns: number | null; revenue: number | null; expenses: number | null; cost: number | null;
  estimatedCost?: number;
  partialCost?: number;
  referenceCost?: boolean;
  articles: Article[]; missingCost: { sku: string; date: string; quantity: number }[];
  unclassified?: FinanceLine[];
  operations?: { id: string | null; label: string; amount: number | null; posting?: string; payoutDate?: string;
    category?: string; code?: string; details?: Array<{ label: string; code?: string; amount: number | null }> }[];
  operationsTotal?: number;
  snapshot?: { id: string; from: string; to: string };
};
export type FinancePeriod = { days: FinanceDay[]; detail?: string; waiting?: boolean; sync?: { stale: boolean; state: string; updatedAt?: string } };
export type FinanceShop = { id: number; name: string; marketplace: string; current: FinancePeriod; previous: FinancePeriod };
export type FinanceOverview = {
  current: Range; previous: Range; shops: FinanceShop[]; includeOwn: boolean;
  expenses: { date: string; amount: string; category: string; description: string }[];
};
export type AmountKey = 'sales' | 'returns' | 'revenue' | 'expenses' | 'cost';
type Period = 'current' | 'previous';
const cents = (value: number) => Math.round(value * 100);
export const sumAmounts = (values: Iterable<number>) => Array.from(values).reduce((sum, value) => sum + cents(value), 0) / 100;

export function companyExpensePeriod(data: FinanceOverview | undefined, period: Period) {
  if (!data?.includeOwn) return null;
  const range = data[period];
  const rows = data.expenses.filter(item => item.date >= range.from && item.date <= range.to && Number.isFinite(Number(item.amount)));
  const categories = new Map<string, number[]>();
  for (const row of rows) {
    const key = row.category || 'Без категории';
    const amounts = categories.get(key) ?? [];
    amounts.push(Number(row.amount));
    categories.set(key, amounts);
  }
  return { rows, total: sumAmounts(rows.map(row => Number(row.amount))),
    categories: [...categories].map(([category, amounts]) => ({ category, amount: sumAmounts(amounts) })) };
}

export function alignedFinanceResult(data: FinanceOverview, own: number | null = null) {
  const dates = new Set(calendarDays(data.current.from, data.current.to));
  const matched = data.shops.flatMap(shop => shop.current.days.filter(day =>
    dates.has(day.date) && day.revenue !== null && day.expenses !== null));
  const revenue = matched.length ? sumAmounts(matched.map(day => day.revenue!)) : null;
  const expenses = matched.length ? sumAmounts(matched.map(day => day.expenses!)) : null;
  const complete = matched.length > 0 && matched.length === dates.size * data.shops.length;
  const cost = complete && matched.every(day => day.cost !== null) ? sumAmounts(matched.map(day => day.cost!)) : null;
  const ownIncluded = complete ? own : null;
  const available = matched.flatMap(day => {
    const value = day.cost ?? day.partialCost ?? day.estimatedCost;
    return value == null ? [] : [value];
  });
  const knownCost = available.length && (cost !== null || available.some(value => value !== 0) ||
    matched.some(day => day.partialCost != null || day.estimatedCost != null)) ? sumAmounts(available) : null;
  const margin = revenue === null || expenses === null ? null : sumAmounts([revenue, -expenses, -(knownCost ?? 0), -(ownIncluded ?? 0)]);
  const missingCosts = new Set(matched.flatMap(day => day.missingCost?.map(item => item.sku) ?? []).filter(Boolean)).size;
  const confirmedCostDays = data.shops.length ? [...dates].filter(date => data.shops.every(shop =>
    shop.current.days.some(day => day.date === date && day.revenue != null && day.expenses != null && day.cost != null))).length : 0;
  const referenceCost = matched.some(day => day.referenceCost);
  const accrualCost = matched.some(day => day.estimatedCost != null);
  return { revenue, expenses, cost, knownCost, missingCosts, referenceCost, accrualCost, complete, ownIncluded, margin, confirmedCostDays, totalDays: dates.size,
    days: new Set(matched.map(day => day.date)).size,
    profitability: margin !== null && revenue !== null && revenue > 0 ? margin / revenue * 100 : null };
}

export function financeCostCoverage(result: ReturnType<typeof alignedFinanceResult> | null) {
  if (!result || result.revenue === null || result.cost !== null) return '';
  if (result.missingCosts) return 'Есть продажи с неподтверждённой себестоимостью · ' + result.missingCosts + ' арт.';
  if (result.referenceCost) return 'Для части продаж использована текущая себестоимость. Значения на дату покупки отсутствуют.';
  if (result.accrualCost) return 'Ozon · себестоимость оценена по товарным начислениям.';
  if (!result.complete) return 'Финансовые начисления за часть периода ещё не получены.';
  return result.knownCost === null ? 'По этим начислениям пока нельзя сопоставить себестоимость с продажами.' :
    'Себестоимость сопоставлена только с частью начислений.';
}

export function financeMarginComparison(data: FinanceOverview, includeOwn = false) {
  const current = alignedFinanceResult(data, includeOwn ? companyExpensePeriod(data, 'current')?.total : null);
  const previous = alignedFinanceResult({ ...data, current: data.previous,
    shops: data.shops.map(shop => ({ ...shop, current: shop.previous })) },
    includeOwn ? companyExpensePeriod(data, 'previous')?.total : null);
  const reason = !current.complete || !previous.complete || current.totalDays !== previous.totalDays
    ? 'Для сравнения нужны начисления за одинаковое число дней по всем выбранным магазинам.'
    : current.cost === null || previous.cost === null
      ? 'Для сравнения нужна подтверждённая себестоимость в обоих периодах.'
      : includeOwn && (current.ownIncluded === null || previous.ownIncluded === null)
        ? 'Нужны собственные расходы за оба периода.' : null;
  return {
    previousMargin: reason ? null : previous.margin,
    previousProfitability: reason ? null : previous.profitability,
    margin: !reason && current.margin !== null && previous.margin !== null ? sumAmounts([current.margin, -previous.margin]) : null,
    points: !reason && current.profitability !== null && previous.profitability !== null ? current.profitability - previous.profitability : null,
    reason,
  };
}

export function revenueContribution(data: FinanceOverview) {
  const shops = data.shops.map(shop => {
    const selection = { ...data, shops: [shop] };
    const metric = financeMetric(selection, 'revenue');
    // Use the same set of dates for sales, returns and net revenue.
    const covered = new Set(metric.currentDates);
    const offsets = calendarDays(data.current.from, data.current.to)
      .flatMap((date, index) => covered.has(date) ? [index] : []);
    const past = calendarDays(data.previous.from, data.previous.to);
    const current = { ...shop.current, days: shop.current.days.filter(day => covered.has(day.date)) };
    const previous = { ...shop.previous, days: shop.previous.days.filter(day => offsets.some(index => past[index] === day.date)) };
    const paired = { ...data, shops: [{ ...shop, current, previous }] };
    const component = (key: 'sales' | 'returns') => {
      const amount = financeMetric(paired, key);
      return metric.comparison !== null && amount.matchedDays === offsets.length ? amount.comparison : null;
    };
    return { shop, amount: metric.comparison, days: metric.matchedDays, sales: component('sales'), returns: component('returns') };
  });
  const amounts = shops.flatMap(row => row.amount === null ? [] : [row.amount]);
  return { shops, total: amounts.length ? sumAmounts(amounts) : null, complete: shops.length === amounts.length };
}

export function financeMarginForRange(data: FinanceOverview | undefined, storeIds: number[], range: Range, period: Period) {
  if (!data) return null;
  const source = data[period];
  const shops = data.shops.filter(shop => storeIds.includes(shop.id)).map(shop => ({ ...shop, current: shop[period] }));
  const from = range.from > source.from ? range.from : source.from;
  const to = range.to < source.to ? range.to : source.to;
  if (!shops.length || from > to) return null;
  const result = alignedFinanceResult({ ...data, current: { from, to }, shops });
  return { ...result, complete: result.complete && shops.length === storeIds.length && from === range.from && to === range.to };
}

export function financeMetric(data: FinanceOverview, key: AmountKey) {
  const currentDates = calendarDays(data.current.from, data.current.to);
  const previousDates = calendarDays(data.previous.from, data.previous.to);
  const sources = data.shops.map(shop => ({
    current: new Map(shop.current.days.map(day => [day.date, day[key]])),
    previous: new Map(shop.previous.days.map(day => [day.date, day[key]])),
  }));
  const entries = (period: Period, dates: string[]) => dates.flatMap((date, offset) => sources.flatMap((source, store) => {
    const value = source[period].get(date);
    return value == null ? [] : [{ date, offset, store, value }];
  }));
  const current = entries('current', currentDates);
  const previous = entries('previous', previousDates);
  const paired = current.flatMap(item => {
    const prior = sources[item.store].previous.get(previousDates[item.offset]);
    return prior == null ? [] : [{ ...item, prior }];
  });
  const completeCurrent = sources.length > 0 && current.length === sources.length * currentDates.length;
  const completePrevious = sources.length > 0 && previous.length === sources.length * previousDates.length;
  // Known days without sales can contribute zero. The cost of the period
  // is available only when the costs of all sales and returns are covered.
  const allowCurrent = key !== 'cost' || completeCurrent;
  const allowPrevious = key !== 'cost' || completePrevious;
  const canCompare = allowCurrent && allowPrevious && paired.length > 0 && paired.length === current.length;
  const comparisonCurrent = canCompare ? sumAmounts(paired.map(item => item.value)) : null;
  const comparisonPrevious = canCompare ? sumAmounts(paired.map(item => item.prior)) : null;
  const comparison = comparisonCurrent === null || comparisonPrevious === null ? null : sumAmounts([comparisonCurrent, -comparisonPrevious]);
  return {
    current: allowCurrent && current.length ? sumAmounts(current.map(item => item.value)) : null,
    previous: allowPrevious && previous.length ? sumAmounts(previous.map(item => item.value)) : null,
    comparison, comparisonCurrent, comparisonPrevious, matchedDays: new Set(paired.map(item => item.offset)).size,
    currentDates: [...new Set(current.map(item => item.date))], previousDates: [...new Set(previous.map(item => item.date))],
    completeCurrent, completePrevious,
  };
}

export function financeWeeks(data: FinanceOverview) {
  const days = calendarDays(data.current.from, data.current.to);
  const previous = calendarDays(data.previous.from, data.previous.to);
  const sumDay = (date: string, period: Period) => {
    const values = data.shops.map(shop => shop[period].days.find(day => day.date === date)?.revenue);
    return values.length && values.every((value): value is number => value != null) ? sumAmounts(values) : null;
  };
  return Array.from({ length: Math.ceil(days.length / 7) }, (_, index) => {
    const offset = index * 7;
    const dates = days.slice(offset, offset + 7);
    const rows = dates.flatMap((date, day) => {
      const amount = sumDay(date, 'current');
      return amount === null ? [] : [{ date, amount, previous: sumDay(previous[offset + day], 'previous') }];
    });
    return {
      from: dates[0], to: dates.at(-1)!, count: rows.length,
      revenue: rows.length ? sumAmounts(rows.map(row => row.amount)) : null,
      previous: rows.length && rows.every(row => row.previous !== null) ? sumAmounts(rows.map(row => row.previous!)) : null,
    };
  });
}

export function shopExpenseComparison(data: FinanceOverview | undefined, shop: FinanceShop | undefined) {
  const current = shop?.current.days.filter(day => day.expenses !== null) ?? [];
  const currentDates = data ? calendarDays(data.current.from, data.current.to) : [];
  const previousDates = data ? calendarDays(data.previous.from, data.previous.to) : [];
  const previous = new Map(shop?.previous.days.map(day => [day.date, day]));
  const paired = current.map(day => previous.get(previousDates[currentDates.indexOf(day.date)]));
  const comparable = current.length > 0 && paired.every(day => day?.expenses != null);
  const items = new Map(current.flatMap(day => day.articles.map(article => [article.key, article.title] as const)));
  const rows = [...items].map(([key, title]) => ({
    key, title,
    amount: sumAmounts(current.flatMap(day => day.articles.filter(item => item.key === key).map(item => item.amount))),
    previous: comparable ? sumAmounts(paired.flatMap(day => day?.articles.filter(item => item.key === key).map(item => item.amount) ?? [])) : null,
  })).sort((a, b) => b.amount - a.amount);
  const breakdownTotal = sumAmounts(rows.map(item => item.amount));
  const previousBreakdownTotal = comparable
    ? sumAmounts(paired.flatMap(day => day?.articles.map(article => article.amount) ?? [])) : null;
  const days = current.filter(day => day.revenue !== null);
  const revenue = days.length ? sumAmounts(days.map(day => day.revenue!)) : null;
  const expenses = days.length ? sumAmounts(days.map(day => day.expenses!)) : null;
  const estimated = days.filter(day => day.estimatedCost != null);
  const costEstimate = estimated.some(day => day.estimatedCost !== 0) ? {
    cost: sumAmounts(estimated.map(day => day.estimatedCost!)),
    margin: sumAmounts(estimated.flatMap(day => [day.revenue!, -day.expenses!, -day.estimatedCost!])),
    days: estimated.length,
  } : null;
  return { rows, breakdownTotal, previousBreakdownTotal, revenue, expenses, days: days.length, totalDays: currentDates.length, costEstimate };
}

export function shopRevenueAndSpend(data: FinanceOverview | undefined, shop: FinanceShop | undefined) {
  if (!data || !shop) return null;
  const current = new Map(shop.current.days.map(day => [day.date, day]));
  const previous = new Map(shop.previous.days.map(day => [day.date, day]));
  const dates = calendarDays(data.current.from, data.current.to);
  const priorDates = calendarDays(data.previous.from, data.previous.to);
  const entries = dates.flatMap((date, index) => {
    const day = current.get(date);
    return day?.revenue != null && day.expenses != null
      ? [{ day, revenue: day.revenue, expenses: day.expenses, prior: previous.get(priorDates[index] ?? '') }]
      : [];
  });
  if (!entries.length) return null;
  const availableCosts = entries.flatMap(({ day }) => {
    const amount = day.cost ?? day.partialCost ?? day.estimatedCost;
    return amount == null ? [] : [amount];
  });
  const hasCost = availableCosts.length > 0;
  const completeCost = entries.every(({ day }) => day.cost != null && !day.referenceCost);
  const cost = hasCost ? sumAmounts(availableCosts) : null;
  const revenue = sumAmounts(entries.map(entry => entry.revenue));
  const platformSpend = sumAmounts(entries.map(entry => entry.expenses));
  const spend = sumAmounts([platformSpend, cost ?? 0]);
  const priorPairs = entries.flatMap(({ prior }) => prior?.revenue != null && prior.expenses != null
    ? [{ revenue: prior.revenue, expenses: prior.expenses,
        cost: prior.referenceCost ? null : prior.cost,
        anyCost: (prior.cost ?? prior.partialCost ?? prior.estimatedCost) != null }]
    : []);
  const priorRevenue = priorPairs.length === entries.length ? sumAmounts(priorPairs.map(row => row.revenue)) : null;
  const priorSpend = priorRevenue === null ||
    (hasCost ? !completeCost || priorPairs.some(row => row.cost === null) : priorPairs.some(row => row.anyCost))
    ? null
    : sumAmounts(priorPairs.flatMap(row => [row.expenses, row.cost ?? 0]));
  return {
    revenue, spend, platformSpend, cost, priorRevenue, priorSpend,
    result: sumAmounts([revenue, -spend]),
    days: entries.length,
    totalDays: dates.length,
    costDays: availableCosts.length,
    confirmedCostDays: entries.filter(({ day }) => day.cost != null && !day.referenceCost).length,
    missingCostSkus: new Set(entries.flatMap(({ day }) => day.missingCost?.map(item => item.sku) ?? []).filter(Boolean)).size,
    completeCost,
  };
}

export function bankStatement(text: string | ReturnType<typeof readLocalCsv>, columns?: { date: number; amount: number }) {
  const { headers, rows } = typeof text === 'string' ? readLocalCsv(text) : text;
  const picked = columns ?? {
    date: headers.findIndex(header => /^(дата|date)$/i.test(header)),
    amount: headers.findIndex(header => /^(сумма|amount|поступление|кредит)$/i.test(header)),
  };
  if (picked.date < 0 || picked.amount < 0 || picked.date === picked.amount) throw new Error('Выберите отдельные столбцы даты и суммы.');
  return rows.map((line, index) => {
    const date = localCsvDate(line[picked.date] ?? '');
    const raw = line[picked.amount];
    if (!raw?.trim()) return null;
    const money = raw?.replace(/\s/g, '').replace(',', '.') ?? '';
    if (!date || !/^-?\d{1,12}(?:\.\d{1,2})?$/.test(money)) {
      throw new Error(`Строка ${index + 2}. Проверьте дату и сумму в выбранных столбцах.`);
    }
    return { date, amount: Number(money) };
  }).filter((entry): entry is { date: string; amount: number } => entry !== null && entry.amount > 0);
}
