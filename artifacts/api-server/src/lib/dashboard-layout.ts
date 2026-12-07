import type { MarketplaceSnapshot } from "./marketplace-data";

const moscowCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
});
export const moscowDate = (now: Date | number = Date.now()) => moscowCalendar.format(now);

export function dashboardWindow(
  view: "current" | "previous",
  now = new Date(),
) {
  const today = moscowDate(now);
  const shift = (days: number) =>
    new Date(Date.parse(today + "T00:00:00Z") + days * 86400000)
      .toISOString()
      .slice(0, 10);
  return view === "previous"
    ? { from: shift(-27), to: shift(-14) }
    : { from: shift(-13), to: today };
}

export function completedFinanceWindows(now = new Date()) {
  const today = dashboardWindow("current", now).to;
  const midnight = Date.parse(today + "T00:00:00Z");
  const date = (daysAgo: number) => new Date(midnight - daysAgo * 86400_000).toISOString().slice(0, 10);
  return {
    current: { from: date(30), to: date(1) },
    previous: { from: date(60), to: date(31) },
  };
}
export function dashboardStoreData(
  snapshot: MarketplaceSnapshot,
  platform: "ozon" | "wildberries",
  canSeeFinance = true,
) {
  const ozon = platform === "ozon";
  const points=[...snapshot.daily.values()];
  const missing=(point:typeof points[number],key:'views'|'carts'|'orders'|'revenue')=>point.missing?.[key] || (snapshot.metricSchemaVersion!==2 && snapshot.unavailable?.[key]);
  const buyoutTotal=(field:'boughtUnits'|'boughtAmount')=>points.length && points.every(point=>typeof point[field]==='number') ? points.reduce((sum,point)=>sum+point[field]!,0) : null;
  return {
    subscription:snapshot.subscription,
    ...(!ozon && snapshot.wbOrderCohort && { orderCohort: snapshot.wbOrderCohort }),
    reasons:{views:snapshot.unavailable?.views??snapshot.unavailable?.funnel??snapshot.unavailable?.funnelDays,carts:snapshot.unavailable?.carts??snapshot.unavailable?.funnel??snapshot.unavailable?.funnelDays,orders:snapshot.unavailable?.orders??(!ozon?snapshot.unavailable?.funnel??snapshot.unavailable?.funnelDays:undefined),bought:snapshot.unavailable?.buyouts??snapshot.unavailable?.sales,boughtAmount:snapshot.unavailable?.buyouts??snapshot.unavailable?.sales},
    totals: {
      views: snapshot.unavailable?.funnel || snapshot.unavailable?.views ? null : snapshot.funnel.views as number | null,
      carts: snapshot.unavailable?.funnel || snapshot.unavailable?.carts ? null : snapshot.funnel.cartAdds as number | null,
      orders: ozon ? snapshot.unavailable?.orders ? null : snapshot.funnel.orders : snapshot.unavailable?.funnel ? null : snapshot.funnel.orders,
      bought: ozon ? buyoutTotal('boughtUnits') : snapshot.unavailable?.sales ? null : points.reduce((n,p)=>n+p.units,0),
      orderAmount: !canSeeFinance ? null : ozon ? snapshot.unavailable?.revenue ? null : points.reduce((n,p)=>n+p.revenue,0) : snapshot.unavailable?.funnel ? null : snapshot.orderAmount??null,
      boughtAmount: !canSeeFinance ? null : ozon ? buyoutTotal('boughtAmount') : snapshot.unavailable?.sales
        ? null
        : [...snapshot.daily.values()].reduce((n, p) => n + p.revenue, 0),
    },
    daily: [...snapshot.daily.values()].map((p) => ({
      date: p.date,
      views: (ozon||snapshot.wbDailyFunnel) && !missing(p,'views') ? p.views : null,
      carts: (ozon||snapshot.wbDailyFunnel) && !missing(p,'carts') ? p.cartAdds : null,
      orders: (ozon||snapshot.wbDailyFunnel) && !missing(p,'orders') ? p.orders : null,
      bought: ozon ? p.boughtUnits??null : snapshot.unavailable?.sales ? null : p.units,
      orderAmount: !canSeeFinance ? null : ozon ? !missing(p,'revenue') ? p.revenue : null : p.orderAmount??null,
      boughtAmount: !canSeeFinance ? null : ozon ? p.boughtAmount??null : snapshot.unavailable?.sales ? null : p.revenue,
    })),
  };
}

export function dashboardRevenueReport(
  dates: string[],
  snapshots: ReadonlyMap<"ozon" | "wildberries", MarketplaceSnapshot>,
  marketplace: "all" | "ozon" | "wildberries",
  orders: number,
  canSeeFinance: boolean,
) {
  const salesSeries = dates.map(date => {
    if (!canSeeFinance) return { date, ozonRevenue: null, wildberriesRevenue: null, totalRevenue: null };
    const ozonRevenue = marketplace === "wildberries" ? 0 : snapshots.get("ozon")?.daily.get(date)?.revenue ?? 0;
    const wildberriesRevenue = marketplace === "ozon" ? 0 : snapshots.get("wildberries")?.daily.get(date)?.revenue ?? 0;
    return { date, ozonRevenue, wildberriesRevenue, totalRevenue: ozonRevenue + wildberriesRevenue };
  });
  const revenue = canSeeFinance ? salesSeries.reduce((sum, day) => sum + (day.totalRevenue ?? 0), 0) : null;
  const averageOrderValue = revenue === null
    ? null
    : orders > 0 && !(marketplace === "all" && snapshots.has("ozon")) ? revenue / orders : 0;
  return { revenue, revenueChangePercent: null, averageOrderValue, salesSeries };
}
