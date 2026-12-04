import { workspaceRequest as request } from "@/lib/collaboration-api";
export type State = Record<string, any>;
export interface CommerceBootstrap {
  companyId: string;
  states: Record<string, { state: State; revision: number }>;
  records: State[];
  stores: Array<{ id: string; name: string; platform: string }>;
  listings: State[];
  catalog: Array<{ sku: string; name: string; markets: string[]; wb: string[]; ozon: string[] }>;
  updatedAt: string;
  permissions: { edit: boolean; approve: boolean; allStores: boolean };
  notice: string;
}
export interface CommerceRuntime {
  scopedKey: (key: string) => string;
  readScoped: (key: string) => string | null;
  currentCompany: () => { id: string; name: string };
  sessionStores: () => CommerceBootstrap["stores"];
  costCatalog: () => CommerceBootstrap["catalog"];
  permitted: (name: string) => boolean;
  hasFinance: () => boolean;
  permission: (name: string) => boolean;
  persist: (kind: string, state: State) => void;
  persistConfirmed: (kind: string, state: State) => Promise<void>;
  getPreviousDashboardFinance: (market: string) => State;
  getUnitSnapshot: () => State;
  dispose: () => void;
  loadFinance: (period?: { from: string; to: string }) => Promise<void>;
}
export function makeRuntime(
  boot: CommerceBootstrap,
  companyName: string,
  onStatus: (text: string, error?: boolean) => void,
): CommerceRuntime {
  const empty = {
    version: 2,
    scope: "all",
    records: boot.records,
    rows: [],
    customColumns: [],
    costPools: Object.fromEntries(
      ["labels", "bags", "fulfillment", "delivery"].map((k) => [
        k,
        { total: 0, mode: "quantity" },
      ]),
    ),
    approvals: [],
  };
  const values: Record<string, State> = {
    costs: boot.states.costs?.state ?? empty,
    unit: boot.states.unit?.state ?? {
      version: 1,
      links: {},
      settings: {},
      columns: [],
    },
  };
  const revisions: Record<string, number> = {
    costs: boot.states.costs?.revision ?? 0,
    unit: boot.states.unit?.revision ?? 0,
  };
  type Waiter = { resolve: () => void; reject: (error: unknown) => void };
  const pending = new Map<string, { state: State; waiters: Waiter[] }>();
  let running = false,
    failed = false,
    disposed = false;
  const notify = (text: string, error = false) => {
    if (!disposed) onStatus(text, error);
  };
  function enqueue(kind: string, state: State, waiter?: Waiter) {
    if (failed) throw Error("Сохранение остановлено после ошибки. Сохраните введённые значения и обновите страницу.");
    values[kind] = structuredClone(state);
    if (kind === "unit" && !boot.permissions.edit) return;
    const waiters = pending.get(kind)?.waiters ?? [];
    if (waiter) waiters.push(waiter);
    pending.set(kind, { state: values[kind], waiters });
    notify("Сохраняем изменения…");
    void flush();
  }
  async function flush() {
    if (running || failed) return;
    running = true;
    let active: Waiter[] = [];
    try {
      while (pending.size) {
        const [kind, { state, waiters }] = pending.entries().next().value!;
        active = waiters;
        pending.delete(kind);
        const result = await request<{ revision: number }>(
          `/api/commerce/${kind}`,
          {
            method: "PUT",
            body: JSON.stringify({ revision: revisions[kind], state }),
          },
        );
        revisions[kind] = result.revision;
        active.forEach((waiter) => waiter.resolve());
        active = [];
      }
      notify("Изменения сохранены на сервере");
    } catch (e) {
      failed = true;
      active.forEach((waiter) => waiter.reject(e));
      pending.forEach(({ waiters }) => waiters.forEach((waiter) => waiter.reject(e)));
      pending.clear();
      notify((e as Error).message, true);
    } finally {
      running = false;
    }
  }
  const formatDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("ru-RU", { timeZone: "UTC" });
  const finance: Record<string, State> = Object.fromEntries(
    ["wb", "ozon"].map((m) => [
      m,
      {
        period: "",
        periodLabel: "Последние 30 завершённых дней",
        payouts: null,
        revenue: null,
        ready: false,
        message: "Ожидаем выплаты и выручку.",
        source: "API площадки",
      },
    ]),
  );
  let financeRequest = 0;
  return {
    scopedKey: (k) => k,
    readScoped: (k) =>
      JSON.stringify(values[k.includes("unit-economics") ? "unit" : "costs"]),
    currentCompany: () => ({ id: boot.companyId, name: companyName }),
    sessionStores: () => boot.stores,
    costCatalog: () => boot.catalog ?? [],
    permitted: () => true,
    hasFinance: () => true,
    permission: (n) =>
      n === "approvePrices" ? boot.permissions.approve : boot.permissions.edit,
    persist: (kind, state) => enqueue(kind, state),
    persistConfirmed: (kind, state) => new Promise((resolve, reject) => enqueue(kind, state, { resolve, reject })),
    getPreviousDashboardFinance: (m) => finance[m],
    getUnitSnapshot: () => ({
      listings: boot.listings,
      operations: [],
      source: "api",
      complete: false,
      updatedAt: boot.updatedAt,
      notice: boot.notice,
    }),
    dispose: () => {
      disposed = true;
    },
    loadFinance: async (period) => {
      const requestId = ++financeRequest;
      try {
        const response = await request<{
          from: string;
          to: string;
          sources: Record<
            string,
            { revenue?: number; payout?: number; error?: string } | null
          >;
        }>("/api/cogs/min-prices" + (period ? "?" + new URLSearchParams(period) : ""));
        if (requestId !== financeRequest || disposed) return;
        for (const [m, target] of [
          ["wb", "wildberries"],
          ["ozon", "ozon"],
        ]) {
          const s = response.sources[target];
          const ready =
            !!s &&
            !s.error &&
            typeof s.revenue === "number" &&
            s.revenue > 0 &&
            typeof s.payout === "number" &&
            s.payout > 0 &&
            s.payout <= s.revenue;
          finance[m] = {
            ...finance[m],
            period: response.from + "/" + response.to,
            from: response.from,
            to: response.to,
            periodLabel: `${formatDate(response.from)} — ${formatDate(response.to)}`,
            ready,
            payouts: ready ? s!.payout : null,
            revenue: ready ? s!.revenue : null,
            message:
              s?.error ??
              (ready
                ? "Выплаты и выручка загружены."
                : "За этот период нет данных для расчёта цены."),
          };
        }
        if (!disposed)
          document.dispatchEvent(new CustomEvent("dashboard-finance-updated"));
      } catch (e) {
        if (!disposed && requestId === financeRequest) notify((e as Error).message, true);
      }
    },
  };
}
