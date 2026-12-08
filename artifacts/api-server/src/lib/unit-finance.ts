import { completedFinanceWindows, moscowDate } from "./dashboard-layout.ts";
import { minimumFinanceWindows } from "./minimum-price-model.ts";
import type { OrderSource } from "./marketplace-orders.ts";

export type UnitAccrual = {
  id: string;
  date: string;
  orderDate?: string;
  postingNumber?: string;
  sellerSku?: string;
  externalProductId?: string;
  revenue: number;
  bought: number;
  returns: number;
  commission: number;
  logistics: number;
  ads: number;
  other: number;
};

const rubles = (value: number) => Math.round(value * 100) / 100;

export type UnitFinanceDay = { date: string; operations: UnitAccrual[]; totalExpenses: number | null; revenue: number | null };

export function unitFinanceWindows(from: string, to: string, now = new Date()) {
  const { current, previous } = completedFinanceWindows(now);
  const end = to < current.to ? to : current.to;
  if (from > end) return [];
  const historical = from < previous.from
    ? minimumFinanceWindows(from.slice(0,7) + "-01",
      new Date(Math.min(Date.parse(end),Date.parse(previous.from)-86_400_000)).toISOString().slice(0,10))
       .map(range => {
         // Historical jobs are shared with the monthly backfill, even if
         // the opening or closing month is only partly selected.
         const start = new Date(range.from + "T00:00:00Z");
         const monthEnd = new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth()+1,0)).toISOString().slice(0,10);
         return {from:range.from, to:monthEnd};
       })
    : [];
  return [...[current,previous].filter(range => range.from <= end && range.to >= from),
    ...historical.reverse()];
}

export function recordOzonPostingDates(dates: Map<string, string | null>, sources: readonly OrderSource[], requested: ReadonlySet<string>) {
  for (const source of sources) {
    if (source.error || (source.source !== 'Ozon FBO' && source.source !== 'Ozon FBS')) continue;
    for (const line of source.lines) {
      const stamp = line.orderedAt ? Date.parse(line.orderedAt) : NaN;
      if (!Number.isFinite(stamp)) continue;
      const identifiers = [line.orderNumber, line.ozonOrderNumber].filter((id): id is string => Boolean(id && requested.has(id)));
      if (!identifiers.length) continue;
      const date = moscowDate(stamp);
      for (const id of identifiers) {
        if (!dates.has(id)) dates.set(id, date);
        else if (dates.get(id) !== date) dates.set(id, null);
      }
    }
  }
}

export function unitOperationsByOrder(days: readonly UnitFinanceDay[], from: string, to: string) {
  let accrualThrough: string | null = null;
  let unlinkedOperations = 0;
  let unlinkedRevenue = 0;
  let unlinkedExpenses = 0;
  const seen = new Set<string>();
  const selectedDays = days.flatMap(day => {
    if (accrualThrough === null || day.date > accrualThrough) accrualThrough = day.date;
    const operations = day.operations.filter(operation => {
      if (seen.has(operation.id)) return false;
      seen.add(operation.id);
      const orderDate = operation.orderDate;
      const stamp = orderDate ? Date.parse(orderDate) : NaN;
      if (orderDate && Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === orderDate) {
        return orderDate >= from && orderDate <= to;
      }
      if (day.date >= from && day.date <= to) {
        unlinkedOperations++;
        unlinkedRevenue += operation.revenue;
        unlinkedExpenses += operation.commission + operation.logistics + operation.ads + operation.other;
      }
      return false;
    });
    return operations.length ? [{ date: day.date, operations, totalExpenses: null, revenue: null }] : [];
  });
  return { days: selectedDays, accrualThrough, unlinkedOperations,
    unlinkedRevenue: rubles(unlinkedRevenue), unlinkedExpenses: rubles(unlinkedExpenses) };
}

export function unitAccrual(
  id: string, date: string, identity: Pick<UnitAccrual, 'sellerSku' | 'externalProductId' | 'orderDate' | 'postingNumber'>,
  revenue: number, net: number, quantity: number, commission = 0, logistics = 0,
): UnitAccrual | undefined {
  if (!identity.sellerSku && !identity.externalProductId) return undefined;
  return {
    ...identity, id, date, revenue, bought: quantity, returns: Math.max(0, -quantity),
    commission, logistics, ads: 0, other: rubles(revenue - net - commission - logistics),
  };
}
