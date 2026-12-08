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
