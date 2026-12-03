export function parentPage(path: string, search: string): string | undefined {
  const parts = path.split("/").filter(Boolean);
  const [section, detail, store, item] = parts;
  const query = new URLSearchParams(search);
  const period = query.get("period") === "previous" ? "previous" : "current";
  const withPeriod = (href: string) => period === "previous" ? href + "?period=previous" : href;
  if (section === "promotion" && detail) {
    if (detail === "actions" && item && query.get("return") === "prices") return "/products/prices";
    if (store && ["actions", "campaigns"].includes(detail) && query.get("placement") === "1" && !item) return "/inventory/ozon-placement/" + store;
    return withPeriod("/" + parts.slice(0, -1).join("/"));
  }
  if (section === "dashboard" && detail) return "/?" + new URLSearchParams({
    period, platform: query.get("returnPlatform") ?? "all", store: query.get("returnStore") ?? "",
    block: query.get("returnBlock") ?? "dashboard-view",
  });
  if (section === "sales" && detail === "report") return "/sales?" + new URLSearchParams({
    period, platform: query.get("platform") ?? "all", store: query.get("store") ?? "",
    block: ({ returns: "returns", geography: "sales-geography", delivery: "sales-delivery", orders: "all-orders" })[store ?? ""] ?? "orders-chart",
  });
  if (section === "sales" && (detail === "products" || detail === "abc-xyz")) return "/sales?" + new URLSearchParams({
    period, platform: query.get("platform") ?? "all", store: query.get("store") ?? "",
    block: detail === "abc-xyz" ? "sales-abc-xyz" : "sales-products",
  });
  if (section === "products" && query.get("return") === "quality") return "/quality?" + new URLSearchParams({ source: "blocked", store: query.get("store") ?? "" });
  if (section === "products" && detail) {
    if (detail === "card" || detail === "new") return "/products/catalog";
    if (detail === "photo-tests") return query.has("nmId") ? "/products/photo-tests" : "/products/catalog";
    if (store && item && (detail === "minimum" || detail === "prices")) return "/products/prices";
    if (detail === "documents" && store === "brands") return "/products/documents";
    return "/products";
  }
  if (section === "inventory" && detail === "ozon-placement" && store) {
    return query.get("return") === "inventory" ? "/inventory?" + new URLSearchParams({ section: "rates", store }) : "/dashboard/" + store;
  }
  if (section === "inventory" && detail === "supply") {
    const inventoryStore = query.get("store");
    return "/inventory?" + new URLSearchParams({ section: "supplies", ...(inventoryStore ? { store: inventoryStore } : {}) });
  }
  if (section === "inventory" && !detail && query.get("return") === "sales") {
    return "/sales?" + new URLSearchParams({ store: query.get("store") ?? "", block: "sales-geography" });
  }
  if (section === "inbox" && detail) return "/inbox" + (query.has("store") ? "?" + new URLSearchParams({ store: query.get("store")! }) : "");
  if (section === "finance" && detail) {
    query.set("section", "unit");
    return "/finance?" + query;
  }
  const pageParameter = { inventory: "section", finance: "section", quality: "source", events: "tab", settings: "section", team: "section", tasks: "view" }[section ?? ""];
  if (pageParameter && query.has(pageParameter)) {
    query.delete(pageParameter);
    return "/" + section + (query.size ? "?" + query : "");
  }
  if (section === "finance" && query.get("return") === "dashboard") {
    const dashboardStore = query.get("dashboardStore");
    return (dashboardStore ? "/dashboard/" + encodeURIComponent(dashboardStore) : "/") + "?" + new URLSearchParams({
      platform: query.get("platform") ?? "all", store: query.get("store") ?? "", block: "finance-summary", period,
    });
  }
  if (section === "marketplace" && detail) return "/marketplaces";
  if (section === "settings" && detail === "integrations") return "/settings";
  if (section === "invitations" && detail === "accept") return "/team";
  if (section === "invitations") return "/";
  if (section === "support" && detail === "users") return store ? "/support/users" : "/support";
  return undefined;
}
