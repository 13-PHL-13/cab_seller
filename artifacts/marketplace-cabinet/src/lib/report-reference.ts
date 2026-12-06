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
