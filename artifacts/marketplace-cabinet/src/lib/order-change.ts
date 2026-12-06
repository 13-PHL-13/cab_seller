export type ChangeOrder = {
  shop: { id: number; name: string; marketplace: string };
  sku: string;
  sellerSku: string;
  productId: string | null;
  name: string;
  units: number;
  amount: number | null;
};

function contribution() {
  return { units: 0, cents: 0, unknownAmounts: 0, lines: 0 };
}

export function explainOrderChange(current: ChangeOrder[], previous: ChangeOrder[]) {
  const total = contribution();
  const unlinked = contribution();
  const products = new Map<string, ReturnType<typeof contribution> & { product: ChangeOrder }>();
  function accumulate(target: ReturnType<typeof contribution>, line: ChangeOrder, sign: number) {
    target.units += line.units * sign;
    target.lines++;
    if (line.amount === null || !Number.isFinite(line.amount)) target.unknownAmounts++;
    else target.cents += Math.round(line.amount * 100) * sign;
  }
  for (const [lines, sign] of [[current, 1], [previous, -1]] as const) {
    for (const line of lines) {
      accumulate(total, line, sign);
      const identity = line.sku || line.productId || line.sellerSku;
      if (!identity) {
        accumulate(unlinked, line, sign);
        continue;
      }
      const key = [line.shop.id, line.sku ? "marketplace" : line.productId ? "catalog" : "seller", identity].join(":");
      const entry = products.get(key) ?? { ...contribution(), product: line };
      accumulate(entry, line, sign);
      products.set(key, entry);
    }
  }
  const rows = Array.from(products, ([key, entry]) => ({ key, ...entry }))
    .filter(entry => entry.units !== 0 || entry.cents !== 0 || entry.unknownAmounts > 0)
    .sort((a, b) => Math.abs(b.units) - Math.abs(a.units) || Math.abs(b.cents) - Math.abs(a.cents));
  return { total, unlinked, rows };
}
