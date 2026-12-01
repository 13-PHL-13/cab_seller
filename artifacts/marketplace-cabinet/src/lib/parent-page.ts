export function parentPage(path: string, search: string): string | undefined {
  const parts = path.split("/").filter(Boolean);
  const [section, detail, store, item] = parts;
  const query = new URLSearchParams(search);
  const period = query.get("period") === "previous" ? "previous" : "current";
  const withPeriod = (href: string) => period === "previous" ? href + "?period=previous" : href;
  if (section === "promotion" && detail) {
    if (detail === "actions" && item && query.get("return") === "prices") return "/products/prices";
    if (store && detail === "actions" && query.get("placement") === "1" && !item) return "/inventory/ozon-placement/" + store;
    return withPeriod("/" + parts.slice(0, -1).join("/"));
  }
  if (section === "dashboard" && detail) return "/?" + new URLSearchParams({
    period, platform: query.get("returnPlatform") ?? "all", store: query.get("returnStore") ?? "",
    block: query.get("returnBlock") ?? "dashboard-view",
  });
  if (section === "sales" && detail === "products") return "/sales?" + new URLSearchParams({
    period, platform: query.get("platform") ?? "all", store: query.get("store") ?? "", block: "sales-products",
  });
  if (section === "products" && detail) {
    if (store && item && (detail === "minimum" || detail === "prices")) return "/products/prices";
    if (detail === "documents" && store === "brands") return "/products/documents";
    return "/products";
  }
  if (section === "inventory" && detail === "ozon-placement" && store) return "/dashboard/" + store;
  if (section === "marketplace" && detail) return "/marketplaces";
  if (section === "invitations" && detail === "accept") return "/team";
  return undefined;
}
