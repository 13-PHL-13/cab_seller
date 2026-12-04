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

export type CampaignEarlyMinutes = 0 | 15 | 30 | 45;

export function campaignEarlyMinutes(value: unknown): CampaignEarlyMinutes | undefined {
  return value === 0 || value === 15 || value === 30 || value === 45 ? value : undefined;
}

export function campaignScheduleTiming(hours: readonly number[], earlyMinutes: CampaignEarlyMinutes, now = Date.now()) {
  const hour = 3_600_000;
  const anchor = Math.floor(now / hour) * hour;
  const weekSlots = 168;
  const chosen = new Set(hours.filter(slot => Number.isInteger(slot) && slot >= 0 && slot < weekSlots));
  if (chosen.size === 0 || chosen.size === weekSlots) {
    // An uninterrupted weekly schedule has no switching boundary.
    return { scheduled: chosen.size === weekSlots, since: null, nextAt: anchor + 24 * hour };
  }
  const current = moscowHourSlot(new Date(now));
  const selected = (offset: number) => chosen.has((current + offset + weekSlots) % weekSlots);
  const early = earlyMinutes * 60_000;
  const startAt = (offset: number) => anchor + offset * hour - early;
  const scheduled = selected(0) || (selected(1) && now >= startAt(1));

  if (scheduled) {
    let first = selected(0) ? 0 : 1;
    let after = first + 1;
    while (selected(first - 1)) first--;
    while (selected(after)) after++;
    return { scheduled, since: startAt(first), nextAt: anchor + after * hour };
  }

  let next = 1;
  let previous = -1;
  while (!selected(next)) next++;
  while (!selected(previous)) previous--;
  return { scheduled, since: anchor + (previous + 1) * hour, nextAt: startAt(next) };
}

const wbStates: Record<string, string> = { '4': 'ready', '9': 'running', '11': 'paused', '7': 'ended', '8': 'ended', '-1': 'ended' };
const ozonStates: Record<string, string> = {
  CAMPAIGN_STATE_RUNNING: 'running', CAMPAIGN_STATE_INACTIVE: 'paused', CAMPAIGN_STATE_STOPPED: 'budget',
  CAMPAIGN_STATE_FINISHED: 'ended', CAMPAIGN_STATE_ARCHIVED: 'ended',
};

export function campaignActivityState(platform: string, status: string): string | undefined {
  const states = platform === 'ozon' ? ozonStates : platform === 'wildberries' ? wbStates : {};
  return Object.hasOwn(states, status) ? states[status] : undefined;
}

export function latestCampaignStatus(platform: 'ozon' | 'wildberries', current: string, currentAt: string | undefined,
  observation?: { state: string; at: Date }) {
  if (!observation || observation.at.getTime() <= (Date.parse(currentAt ?? '') || 0) ||
      campaignActivityState(platform, current) === observation.state) return current;
  const states: Record<string, string> = platform === 'wildberries'
    ? { ready: '4', running: '9', paused: '11', ended: '7' }
    : { running: 'CAMPAIGN_STATE_RUNNING', paused: 'CAMPAIGN_STATE_INACTIVE',
      budget: 'CAMPAIGN_STATE_STOPPED', ended: 'CAMPAIGN_STATE_FINISHED' };
  return Object.hasOwn(states, observation.state) ? states[observation.state]! : current;
}

export function campaignScheduleAction(platform: 'ozon' | 'wildberries', status: string, scheduled: boolean) {
  const state = campaignActivityState(platform, status);
  if (state === 'running') return scheduled ? null : 'pause';
  if (state === 'paused' || state === 'ready') return scheduled ? 'start' : null;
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
