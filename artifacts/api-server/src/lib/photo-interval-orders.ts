import { photoTestDay, type Photo } from "./wb-photo-plan.ts";
import type { OrderLine, OrderSource } from "./marketplace-orders.ts";

export type PhotoConfirmation = { variant: Photo; sent_at: Date | null; verified_at: Date };
type Interval = { variant: "a" | "b"; from: number; to: number };

export function confirmedPhotoIntervals(rows: PhotoConfirmation[], minutes: number, lastBoundary?: Date | null): Interval[] {
  return rows.flatMap((row, index) => {
    const next = rows[index + 1];
    const following = next ? next.sent_at ?? next.verified_at : lastBoundary;
    if (!following || row.variant === "original") return [];
    const from = row.verified_at.getTime();
    const to = Math.min(following.getTime(), from + minutes * 60_000);
    return to > from ? [{ variant:row.variant, from, to }] : [];
  });
}

export function summarizePhotoIntervals(rows: PhotoConfirmation[], intervals: Interval[]) {
  const totals = { a: { durationSeconds: 0, confirmedChanges: 0 }, b: { durationSeconds: 0, confirmedChanges: 0 } };
  for (const { variant, from, to } of intervals) totals[variant].durationSeconds += (to - from) / 1_000;
  rows.forEach(({ variant, sent_at }, index) => {
    if (variant !== "original" && (sent_at || index > 0)) totals[variant].confirmedChanges += 1;
  });
  return totals;
}

export function countPhotoIntervalOrders(intervals: Interval[], sources: OrderSource[], expected: string[],
  matches: (line: OrderLine) => boolean, updatedAt: number) {
  const available = sources.filter(source => expected.includes(source.source) && !source.error);
  const covered = expected.every(name => available.some(source => source.source === name));
  const unknown = new Set<string>();
  const seen = new Set<string>();
  const orders: Array<{ at: number; units: number }> = [];
  if (covered) for (const source of available) for (const line of source.lines) {
    const key = source.source + ":" + line.id;
    if (line.category !== "order" || seen.has(key) || !matches(line)) continue;
    seen.add(key);
    const stamp = line.orderedAt;
    const at = stamp?.includes("T") ? Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp) ? stamp : stamp + "+03:00") : NaN;
    if (!Number.isFinite(at)) unknown.add(line.date);
    else orders.push({ at, units:line.units });
  }
  return intervals.map(interval => {
    const comparable = covered && updatedAt >= interval.to &&
      !unknown.has(photoTestDay(interval.from)) && !unknown.has(photoTestDay(interval.to - 1));
    const units = comparable ? orders.reduce((sum, order) =>
      order.at >= interval.from && order.at < interval.to ? sum + order.units : sum, 0) : null;
    return { at:new Date(interval.from).toISOString(), variant:interval.variant, units };
  });
}
