import type { OrderLine } from "./marketplace-orders";

const moscowTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Moscow", weekday: "short", hour: "2-digit", hourCycle: "h23" });
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function campaignOrderHours(lines: OrderLine[], items: Set<string>, articles: Set<string>) {
  const hours = Array<number>(168).fill(0);
  let missingHours = 0;
  for (const line of lines) {
    if (line.category !== "order" || !(line.wbItemId ? items.has(line.wbItemId) : articles.has(line.sku))) continue;
    const time = line.orderedAt ?? "";
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(time)) {
      missingHours += line.units;
      continue;
    }
    // WB Statistics supplies local Moscow timestamps when the offset is omitted.
    const date = new Date(/[zZ]$|[+-]\d{2}:\d{2}$/.test(time) ? time : time + "+03:00");
    if (!Number.isFinite(date.getTime())) { missingHours += line.units; continue; }
    const parts = moscowTime.formatToParts(date);
    const day = weekdays.indexOf(parts.find(part => part.type === "weekday")?.value ?? "");
    const hour = Number(parts.find(part => part.type === "hour")?.value);
    if (day >= 0 && hour >= 0 && hour < 24) hours[day * 24 + hour]! += line.units;
    else missingHours += line.units;
  }
  return { hours, missingHours };
}

export function campaignScheduleHours(value: unknown): number[] | undefined {
  if (!Array.isArray(value) || value.length > 168 || value.some(hour => !Number.isInteger(hour) || hour < 0 || hour >= 168)) return;
  return [...new Set<number>(value)].sort((a, b) => a - b);
}
