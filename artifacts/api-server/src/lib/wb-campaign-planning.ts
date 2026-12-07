import type { OrderLine, OrderSource } from "./marketplace-orders";
import { photoTestDay } from './wb-photo-plan.ts';

import { moscowHourSlot } from './campaign-schedule-timing.ts';
export { campaignEarlyMinutes, campaignScheduleTiming, moscowHourSlot, type CampaignEarlyMinutes } from './campaign-schedule-timing.ts';

export function campaignOrderHours(lines: OrderLine[], items: Set<string>, articles: Set<string>, window?: { from: string; to: string }) {
  const hours = Array<number>(168).fill(0);
  const datesWithOrders = Array.from({ length: 168 }, () => new Set<string>());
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
    const day = new Date(date.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
    if (window && (day < window.from || day > window.to)) continue;
    const slot = moscowHourSlot(date);
    hours[slot]! += line.units;
    datesWithOrders[slot]!.add(day);
  }
  return { hours, missingHours, daysWithOrders: datesWithOrders.map(values => values.size) };
}

export function campaignOrderCoverage(window?: { from: string; to: string }) {
  if (!window) return null;
  const covered = Array<number>(168).fill(0);
  for (let midnight = Date.parse(window.from + 'T00:00:00+03:00'); midnight <= Date.parse(window.to + 'T00:00:00+03:00'); midnight += 86400_000) {
    const slot = moscowHourSlot(new Date(midnight));
    for (let hour = 0; hour < 24; hour++) covered[slot + hour]!++;
  }
  return covered;
}

export function campaignOrderSources(sources: OrderSource[], platform: "ozon" | "wildberries",
  sync: { state: string; nextAttemptAt: string; issue?: string }) {
  const names = platform === "ozon" ? ["Ozon FBO", "Ozon FBS"] : ["ВБ"];
  const relevant = sources.filter(source => names.includes(source.source));
  const available = relevant.filter(source => !source.error);
  const missing = names.filter(name => !available.some(source => source.source === name));
  const pending = ["queued", "running", "waiting"].includes(sync.state);
  const errors = missing.map(name => {
    const issue = relevant.find(source => source.source === name)?.error?.split("Данные загружаются в фоне.")[0]?.trim();
    return issue ? name + " · " + issue.replace(/^(?:ВБ|Ozon):\s*/, "") : name;
  });
  const explanation = sync.issue && errors.every(error => names.includes(error)) ? ". " + sync.issue : "";
  const detail = errors.length
    ? (pending ? "Догружаются заказы: " : "Заказы пока недоступны: ") + errors.join(" · ") + explanation
    : undefined;
  return { available, detail, pending, nextOrdersAttemptAt: pending ? sync.nextAttemptAt : undefined };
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
