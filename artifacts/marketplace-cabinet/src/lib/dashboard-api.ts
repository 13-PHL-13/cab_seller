import { workspaceRequest } from "./collaboration-api";
import type { DashboardWindow } from "./dashboard-model";
export const getDashboardWindow = (
  view: "current" | "previous",
  marketplace = "all",
  storeId = "",
  section: "dashboard" | "sales" | "funnel" | "platform" = "dashboard",
  dates?: { from: string; to: string },
) =>
  workspaceRequest<DashboardWindow>(
    (section === "sales" ? "/api/marketplace/sales/dashboard?"
      : section === "funnel" ? "/api/marketplace/promotion/dashboard?" : "/api/marketplace/dashboard?") +
      new URLSearchParams({
        layout: section === "platform" ? "platform" : "prototype",
        period: "30d",
        view,
        marketplace,
        ...(storeId ? { storeId } : {}),
        ...(dates ?? {}),
      }),
  );
