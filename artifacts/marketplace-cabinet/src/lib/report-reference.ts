export type ReportPath = "/" | "/sales" | "/promotion/funnel" | "/products/minimum" | "/finance/unit" | `/dashboard/${string}`;
export function reportReference(path: ReportPath, filters: Record<string, string>) {
  return path + "?" + new URLSearchParams(filters);
}

export function internalReportReference(reference: string | undefined) {
  if (!reference || !reference.startsWith("/") || reference.startsWith("//") || /[\\\r\n]/.test(reference)) return undefined;
  const url = new URL(reference, "https://navigator.invalid");
  if (url.origin !== "https://navigator.invalid") return undefined;
  if (url.pathname === "/costs") url.pathname = "/products/minimum";
  if (url.pathname === "/unit") url.pathname = "/finance/unit";
  const paths = /^\/(?:$|sales(?:\/report\/orders)?$|dashboard\/\d+$|promotion\/funnel$|products\/minimum$|finance(?:\/unit)?$|inbox\/(?:feedbacks|questions|chats)$|inventory$|events$|quality$)/;
  return paths.test(url.pathname) ? url.pathname + url.search + url.hash : undefined;
}

function calendarDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = new Date(value + "T00:00:00Z");
  return Number.isFinite(stamp.valueOf()) && stamp.toISOString().slice(0, 10) === value;
}

export function chatReportReference(reference: string | undefined, period: string | undefined) {
  const route = internalReportReference(reference);
  if (!route) return { href: undefined, periodUnknown: Boolean(reference) };
  const url = new URL(route, "https://navigator.invalid");
  if (!/^\/(?:$|dashboard\/\d+$|sales$|promotion\/funnel$)/.test(url.pathname)) {
    return { href: route, periodUnknown: Boolean(period) };
  }
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (calendarDate(from) && calendarDate(to) && from <= to) return { href: route, periodUnknown: false };
  const saved = typeof period === "string" ? period.match(/^(\d{4}-\d{2}-\d{2})\s*[—–]\s*(\d{4}-\d{2}-\d{2})$/) : null;
  if (!saved || !calendarDate(saved[1]) || !calendarDate(saved[2]) || saved[1] > saved[2]) {
    return { href: route, periodUnknown: true };
  }
  url.searchParams.set("period", "current");
  url.searchParams.set("from", saved[1]);
  url.searchParams.set("to", saved[2]);
  return { href: url.pathname + url.search + url.hash, periodUnknown: false };
}
