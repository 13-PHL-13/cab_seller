import test from "node:test";
import assert from "node:assert/strict";
import { completedFinanceWindows, dashboardRevenueReport, dashboardWindow, dashboardStoreData } from "./dashboard-layout.ts";
import type { MarketplaceSnapshot } from "./marketplace-data.ts";
import { canReadCompanyFinance } from "../middlewares/requireCompanyAccess.ts";
import { GetMarketplaceDashboardResponse } from "../../../../lib/api-zod/src/generated/api.ts";
test("14-day windows shift at midnight Moscow time and remain contiguous", () => {
  const before = new Date("2026-11-19T20:59:59.999Z");
  assert.deepEqual(dashboardWindow("current", before), { from: "2026-11-06", to: "2026-11-19" });
  const now = new Date("2026-11-19T21:00:00Z");
  assert.deepEqual(dashboardWindow("current", now), {
    from: "2026-11-07",
    to: "2026-11-20",
  });
  assert.deepEqual(dashboardWindow("previous", now), {
    from: "2026-10-24",
    to: "2026-11-06",
  });
});
test("finance periods exclude the current Moscow day and contain consecutive 30-day windows", () => {
  assert.equal(completedFinanceWindows(new Date("2026-11-30T20:59:59Z")).current.to, "2026-11-29");
  assert.deepEqual(completedFinanceWindows(new Date("2026-11-30T21:00:00Z")), {
    current: { from: "2026-11-01", to: "2026-11-30" },
    previous: { from: "2026-10-02", to: "2026-10-31" },
  });
  assert.deepEqual(completedFinanceWindows(new Date("2026-12-15T09:00:00Z")).current,
    { from: "2026-11-15", to: "2026-12-14" });
});
test("unsupported metrics remain missing, never become zero or a different metric", () => {
  const snapshot = {
    daily: new Map([
      [
        "2026-11-20",
        {
          date: "2026-11-20",
          orders: 9,
          units: 5,
          revenue: 100,
          views: 20,
          cartAdds: 10,
        },
      ],
    ]),
    funnel: { orders: 9, units: 5, views: 20, cartAdds: 10 },
  };
  const ozon = dashboardStoreData(snapshot, "ozon");
  assert.equal(ozon.totals.bought, null);
  assert.equal(ozon.totals.orders, 9);
  assert.equal(ozon.daily[0].boughtAmount, null);
  const wb = dashboardStoreData(snapshot, "wildberries");
  assert.equal(wb.totals.orders, 9);
  assert.equal(wb.daily[0].views, null);
  assert.equal(wb.totals.bought, 5);
});

test("detailed and aggregate dashboards apply the same financial permission to both marketplaces", () => {
  const date = "2026-11-20";
  const ozon = {
    daily: new Map([[date, { date, orders: 3, units: 1, revenue: 117, views: 6, cartAdds: 4,
      boughtUnits: 1, boughtAmount: 45 }]]),
    funnel: { orders: 3, units: 1, views: 6, cartAdds: 4 },
  };
  const wb = {
    daily: new Map([[date, { date, orders: 4, units: 2, revenue: 182, views: 8, cartAdds: 6, orderAmount: 223 }]]),
    funnel: { orders: 4, units: 2, views: 8, cartAdds: 6 },
    orderAmount: 223, wbDailyFunnel: true,
  };
  const snapshots = new Map<"ozon" | "wildberries", MarketplaceSnapshot>([["ozon", ozon], ["wildberries", wb]]);
  for (const [role, granted, permitted] of [
    ["owner", false, true], ["admin", false, true], ["employee", true, true], ["employee", false, false],
  ] as const) {
    const canSeeFinance = canReadCompanyFinance({ canSeeFinance: granted }, role);
    assert.equal(canSeeFinance, permitted);
    const points = dashboardRevenueReport([date], snapshots, "all", 4, canSeeFinance);
    const legacy = GetMarketplaceDashboardResponse.parse({
      ...points, period: "7d", marketplace: "all", orders: 4, units: 2, funnels: [], partialErrors: [],
    });
    assert.equal(legacy.revenue, permitted ? 299 : null);
    assert.deepEqual(legacy.salesSeries, [{ date, ozonRevenue: permitted ? 117 : null,
      wildberriesRevenue: permitted ? 182 : null, totalRevenue: permitted ? 299 : null }]);
    assert.equal(dashboardRevenueReport([date], snapshots, "wildberries", 4, canSeeFinance).averageOrderValue,
      permitted ? 45.5 : null);
    assert.equal(legacy.orders, 4);
    for (const [platform, snapshot] of snapshots) {
      const detail = dashboardStoreData(snapshot, platform, canSeeFinance);
      assert.equal(detail.totals.orders, platform === "ozon" ? 3 : 4);
      assert.equal(detail.totals.bought, platform === "ozon" ? 1 : 2);
      for (const entry of [detail.totals, detail.daily[0]!]) {
        assert.equal(entry.orderAmount, permitted ? (platform === "ozon" ? 117 : 223) : null);
        assert.equal(entry.boughtAmount, permitted ? (platform === "ozon" ? 45 : 182) : null);
      }
    }
  }
});
