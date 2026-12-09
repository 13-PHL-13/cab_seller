import { csvCells } from './marketplace-promotion.ts';
import { moscowOrderDate, type OrderSource } from './marketplace-orders.ts';

export type PaidOrder = { order: string; sku: string; units: number };

export function parseOzonPaidOrders(csv: string): PaidOrder[] {
  const lines = csv.replace(/^\uFEFF/,'').split(/\r?\n/);
  for (const [index,line] of lines.slice(0,16).entries()) {
    const separator = line.includes(';') ? ';' : line.includes('\t') ? '\t' : ',';
    const titles = csvCells(line,separator).map(cell => cell.toLocaleLowerCase('ru').trim());
    const order = titles.findIndex(value => /^(номер заказа|order number|order_number)$/.test(value));
    const sku = titles.findIndex(value => /^(sku|sku товара|ozon id)$/.test(value));
    const quantity = titles.findIndex(value => /^(количество|quantity)(?:$|[,\s(])/.test(value));
    if (order === -1 || sku === -1 || quantity === -1) continue;
    return lines.slice(index+1).flatMap(raw => {
      const cells = csvCells(raw,separator);
      const units = Number(cells[quantity]);
      return /^[\d-]{3,40}$/.test(cells[order] ?? '') && /^[1-9]\d{0,19}$/.test(cells[sku] ?? '') &&
        Number.isSafeInteger(units) && units > 0 ? [{ order:cells[order]!, sku:cells[sku]!, units }] : [];
    });
  }
  throw new Error('Ozon: в отчёте об оплате за заказ отсутствуют номер заказа, SKU или количество.');
}

export function matchOzonPaidOrders(rows: PaidOrder[], sources: OrderSource[]) {
  const orders = new Map<string,{ byDate: Map<string, number>; key: string }>();
  const postings = new Set<string>();
  for (const line of sources.flatMap(source => source.lines)) {
    if (!line.ozonSku || line.category === 'return' || postings.has(line.id)) continue;
    const day = moscowOrderDate(line);
    if (!day) continue;
    postings.add(line.id);
    const key = (line.ozonOrderNumber ?? line.orderNumber) + ':' + line.ozonSku;
    const match = orders.get(key) ?? { byDate:new Map<string,number>(),key };
    match.byDate.set(day,(match.byDate.get(day) ?? 0)+line.units);
    orders.set(key,match);
    orders.set(line.orderNumber + ':' + line.ozonSku,match);
  }
  const days = new Map<string,number>();
  const counted = new Map<string,number>();
  let unmatched = 0;
  for (const row of rows) {
    const match = orders.get(row.order+':'+row.sku);
    const date = match?.byDate.size === 1 ? [...match.byDate.entries()][0] : undefined;
    if (!match || !date) { unmatched += row.units; continue; }
    const [day, available] = date;
    const units = Math.max(0,Math.min(row.units,available-(counted.get(match.key) ?? 0)));
    counted.set(match.key,(counted.get(match.key) ?? 0)+units);
    days.set(day,(days.get(day) ?? 0)+units);
  }
  return { days:[...days].map(([date,orders])=>({date,orders})),unmatched };
}
