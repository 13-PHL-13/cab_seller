import type { UnitAccrual } from "./unit-finance";

export type PriceProjection = { retainedRate: number; expensesPerUnit: number; netUnits: number };
type PricingDay = {
  revenue: number | null; expenses: number | null; commission?: number | null; commissionAndDifferences?: number | null;
  unitAccruals?: readonly UnitAccrual[];
};
const cents = (amount: number) => Math.round(amount * 100);

export function coveredPricingDays<T extends PricingDay & { date: string }>(
  sources: ReadonlyArray<readonly T[]>, { from, to }: { from: string; to: string },
) {
  const confirmed = new Map<string, T>();
  for (const days of sources) for (const day of days) {
    if (day.date >= from && day.date <= to && Number.isFinite(day.revenue) && Number.isFinite(day.expenses) && !confirmed.has(day.date)) {
      confirmed.set(day.date, day);
    }
  }
  return [...confirmed.values()];
}

export function pricingObservations(days: readonly PricingDay[]) {
  const result = { commission: 0, rest: 0, netUnits: 0, incomplete: false };
  for (const day of days) {
    if (day.revenue == null || day.expenses == null) continue;
    const commission = day.commissionAndDifferences ?? day.commission;
    const entries = day.unitAccruals;
    const revenue = cents(day.revenue);
    if (commission == null || !entries || entries.reduce((sum, entry) => sum + cents(entry.revenue), 0) !== revenue) {
      if (revenue !== 0 || day.expenses !== 0) result.incomplete = true;
      continue;
    }
    result.commission += cents(commission);
    result.rest += cents(day.expenses) - cents(commission);
    result.netUnits += entries.reduce((sum, entry) => sum + entry.bought, 0);
  }
  return result;
}

export function estimateNegativePayout(revenue: number, observations: ReturnType<typeof pricingObservations>): PriceProjection | null {
  const total = cents(revenue);
  const { commission, rest, netUnits, incomplete } = observations;
  if (incomplete || total <= 0 || !Number.isSafeInteger(netUnits) || netUnits <= 0 ||
      commission < 0 || commission >= total || rest < 0) return null;
  return { retainedRate: (total - commission) / total, expensesPerUnit: Math.ceil(rest / netUnits) / 100, netUnits };
}

/** Marketplace finance reports have monthly limits. Use calendar months even for a partial range. */
export function minimumFinanceWindows(from: string, to: string) {
  const windows: Array<{ from: string; to: string }> = [];
  let next = new Date(from + "T00:00:00Z");
  const limit = Date.parse(to);
  while (next.getTime() <= limit) {
    const month = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 1));
    windows.push({ from: next.toISOString().slice(0, 10),
      to: new Date(Math.min(limit, month.getTime() - 86_400_000)).toISOString().slice(0, 10) });
    next = month;
  }
  return windows;
}

export function recentClosedFinanceMonths(today: string) {
  const date = new Date(today + "T00:00:00Z");
  const year = date.getUTCFullYear(), month = date.getUTCMonth();
  const first = new Date(Date.UTC(year, month - month % 3 - 12, 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return minimumFinanceWindows(first, last).reverse();
}
