export type UnitAccrual = {
  id: string;
  date: string;
  orderDate?: string;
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

export function unitAccrual(
  id: string, date: string, identity: Pick<UnitAccrual, 'sellerSku' | 'externalProductId' | 'orderDate'>,
  revenue: number, net: number, quantity: number, commission = 0, logistics = 0,
): UnitAccrual | undefined {
  if (!identity.sellerSku && !identity.externalProductId) return undefined;
  return {
    ...identity, id, date, revenue, bought: quantity, returns: Math.max(0, -quantity),
    commission, logistics, ads: 0, other: rubles(revenue - net - commission - logistics),
  };
}
