const moscowTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Moscow", weekday: "short", hour: "2-digit", hourCycle: "h23" });
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function moscowHourSlot(date: Date) {
  const parts = moscowTime.formatToParts(date);
  return weekdays.indexOf(parts.find(part => part.type === "weekday")?.value ?? "") * 24 +
    Number(parts.find(part => part.type === "hour")?.value);
}

export type CampaignEarlyMinutes = 0 | 15 | 30 | 45;
export type CampaignScheduleSkip = { from: number; until: number };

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

export function nextCampaignInterval(hours: readonly number[], earlyMinutes: CampaignEarlyMinutes, now = Date.now()) {
  if (hours.length === 0 || hours.length === 168) return null;
  const current = campaignScheduleTiming(hours, earlyMinutes, now);
  const waiting = current.scheduled ? campaignScheduleTiming(hours, earlyMinutes, current.nextAt) : current;
  const next = campaignScheduleTiming(hours, earlyMinutes, waiting.nextAt);
  return next.scheduled && next.since !== null ? { from: next.since, until: next.nextAt } : null;
}

export function campaignTimingWithSkip(hours: readonly number[], earlyMinutes: CampaignEarlyMinutes,
  skip: CampaignScheduleSkip | null, now = Date.now()) {
  const timing = campaignScheduleTiming(hours, earlyMinutes, now);
  if (!skip || now >= skip.until) return timing;
  if (now >= skip.from) {
    return { scheduled: false, since: skip.from, nextAt: campaignScheduleTiming(hours, earlyMinutes, skip.until).nextAt };
  }
  return !timing.scheduled && timing.nextAt === skip.from
    ? { ...timing, nextAt: campaignScheduleTiming(hours, earlyMinutes, skip.until).nextAt }
    : timing;
}

export function expiredCampaignWindow(hours: readonly number[], earlyMinutes: CampaignEarlyMinutes,
  skip: CampaignScheduleSkip | null, due: number, now: number) {
  const planned = campaignTimingWithSkip(hours, earlyMinutes, skip, due);
  return planned.scheduled && planned.since !== null && planned.nextAt <= now
    ? { from: planned.since, until: planned.nextAt } : null;
}
