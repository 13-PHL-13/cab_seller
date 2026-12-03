import type { OrderLine } from "./marketplace-orders";
import { photoTestDay } from './wb-photo-plan.ts';

const moscowTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Moscow", weekday: "short", hour: "2-digit", hourCycle: "h23" });
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function moscowHourSlot(date: Date) {
  const parts = moscowTime.formatToParts(date);
  return weekdays.indexOf(parts.find(part => part.type === "weekday")?.value ?? "") * 24 +
    Number(parts.find(part => part.type === "hour")?.value);
}

export function campaignOrderHours(lines: OrderLine[], items: Set<string>, articles: Set<string>, window?: { from: string; to: string }) {
  const hours = Array<number>(168).fill(0);
  let missingHours = 0;
  for (const line of lines) {
    const product = line.wbItemId || line.ozonSku;
    if (line.category !== "order" || !(product ? items.has(product) : articles.has(line.sku))) continue;
    const time = line.orderedAt ?? "";
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(time)) {
      missingHours += line.units;
      continue;
    }
    // WB Statistics supplies local Moscow timestamps when the offset is omitted.
    const date = new Date(/[zZ]$|[+-]\d{2}:\d{2}$/.test(time) ? time : time + "+03:00");
    if (!Number.isFinite(date.getTime())) { missingHours += line.units; continue; }
    if (window) {
      const day = new Date(date.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
      if (day < window.from || day > window.to) continue;
    }
    hours[moscowHourSlot(date)]! += line.units;
  }
  return { hours, missingHours };
}

export function ozonScheduleAction(status: string, scheduled: boolean) {
  if (status === 'CAMPAIGN_STATE_RUNNING') return scheduled ? null : 'pause';
  if (status === 'CAMPAIGN_STATE_INACTIVE') return scheduled ? 'start' : null;
  return null;
}

export function ozonPlanningWindow(now = Date.now()) {
  const day = 86_400_000;
  return {
    from: photoTestDay(now - 30 * day),
    to: photoTestDay(now - day),
    query: { from: photoTestDay(now - 31 * day), to: photoTestDay(now), sourceVersion: 3 },
  };
}

export function campaignScheduleHours(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length > 168 || value.some(hour => !Number.isInteger(hour) || hour < 0 || hour >= 168)) return;
  return [...new Set<number>(value)].sort((a, b) => a - b);
}
