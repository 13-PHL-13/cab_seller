import { workspaceRequest as request } from "@/lib/collaboration-api";
import { orderAbcRatings, type SalesOrderResult } from "@/pages/SalesDetails";
export type State = Record<string, any>;
export interface CommerceBootstrap {
  companyId: string;
  states: Record<string, { state: State; revision: number }>;
  records: State[];
  stores: Array<{ id: string; name: string; platform: string }>;
  listings: State[];
  unlinked?: State[];
  catalog: Array<{ sku: string; name: string; markets: string[]; wb: string[]; ozon: string[] }>;
  updatedAt: string;
  permissions: { edit: boolean; approve: boolean; allStores: boolean };
  operationNotice?: string;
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
  refreshCostState: () => Promise<State>;
  getPreviousDashboardFinance: (market: string, storeId?: string) => State;
  minimumPriceSkus: (storeId: string) => Set<string>;
  getUnitSnapshot: () => State;
  loadUnitSnapshot?: (from: string, to: string, signal: AbortSignal, basis: "sales" | "orders",
    accrualLinks?: Record<string, string>, storeIds?: string[]) => Promise<State>;
  loadAbcRatings: (from: string, to: string, stores: string[], signal: AbortSignal) => Promise<ReturnType<typeof orderAbcRatings>>;
  dispose: () => void;
  loadFinance: (period?: { from: string; to: string }, scope?: { market: string; storeId?: string }) => Promise<void>;
}
export function makeRuntime(
  boot: CommerceBootstrap,
  companyName: string,
  onStatus: (text: string, error?: boolean) => void,
  onCostHistoryChange?: () => void,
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
        const result = await request<{ revision: number; historyChanges?: number }>(
          `/api/commerce/${kind}`,
          {
            method: "PUT",
            body: JSON.stringify({ revision: revisions[kind], state }),
          },
        );
        revisions[kind] = result.revision;
        if (!disposed && result.historyChanges) onCostHistoryChange?.();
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
  const financeRequests = new Map<string, AbortController>();
  const financeTimers = new Map<string, number>();
  const financeKey = (market: string, storeId?: string) => storeId ? market + ':' + storeId : market;
  const initialFinance = { ...finance.wb };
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
    refreshCostState: async () => {
      const latest = await request<CommerceBootstrap>("/api/commerce/bootstrap");
      if (disposed || latest.companyId !== boot.companyId) throw new Error("Выбрана другая компания. Откройте нужный каталог.");
      values.costs = latest.states.costs?.state ?? { ...empty, records: latest.records };
      revisions.costs = latest.states.costs?.revision ?? 0;
      failed = false;
      return structuredClone(values.costs);
    },
    getPreviousDashboardFinance: (m, storeId) => finance[financeKey(m, storeId)] ?? { ...initialFinance, storeId },
    minimumPriceSkus: (storeId) => new Set(boot.listings.filter(card => card.storeId === storeId && !card.historicalOnly)
      .map(card => String(card.costSku || card.sku))),
    getUnitSnapshot: () => ({
      listings: boot.listings.filter(item => !item.historicalOnly),
      operations: [],
      source: "api",
      complete: false,
      updatedAt: boot.updatedAt,
      operationNotice: boot.operationNotice,
      notice: boot.notice,
    }),
    async loadAbcRatings(from, to, selected, signal) {
      const earliest = new Date(Date.parse(to) - 90 * 86_400_000).toISOString().slice(0, 10);
      const first = from > earliest ? from : earliest;
      const urls = selected.length === boot.stores.length ? [""] : selected;
      const responses = await Promise.all(urls.map(storeId => request<SalesOrderResult>("/api/marketplace/sales?" +
        new URLSearchParams({ from: first, to, marketplace: "all", ...(storeId ? { storeId } : {}) }), { signal })));
      return orderAbcRatings({ finance: false, shops: responses.flatMap(result => result.shops) }, first, to);
    },
    loadUnitSnapshot: async (from, to, signal, basis, accrualLinks = {}, storeIds) => {
      type Accrual = { id: string; date: string; orderDate?: string; sellerSku?: string; externalProductId?: string;
        revenue: number; bought: number; returns: number; commission: number; logistics: number; ads: number; other: number };
      const result = await request<{ end: string; stores: Array<{ storeId: string; accrualThrough?: string | null;
        pending?: boolean; sourceError?: boolean; detail?: string; nextAttemptAt?: string | null;
        currentStock?: { updatedAt: string; zero: string[] } | null;
        unlinkedOperations?: number; unlinkedRevenue?: number; unlinkedExpenses?: number;
        days: Array<{ date: string; totalExpenses: number | null; revenue: number | null; operations: Accrual[] }> }> }>(
        "/api/commerce/unit-operations?" + new URLSearchParams({ from, to, basis, ...(storeIds?.length ? {stores:storeIds.join(",")} : {}) }), { signal });
      const listings = [...boot.listings, ...(boot.unlinked ?? [])];
      const withOperations = new Set<string>();
      const operations = [];
      const coverage = [];
      const round = (n: number) => Math.round(n * 100) / 100;
      for (const shop of result.stores) {
        const cards = listings.filter(item => item.storeId === shop.storeId);
        const unassigned = { noArticle: 0, ambiguous: 0, missingCard: 0 };
        const articles = new Map<string, { key: string; article: string; possible: { sku: string; id: string; name: string } | null; amount: number }>();
        let matchedOperations = 0;
        let knownExpenseDays = 0;
        let completeProductDays = 0;
        const seen = new Set<string>();
        for (const day of shop.days) {
          let assignedExpense = 0;
          let listedUnassigned = 0;
          let assignedRevenue = 0;
          for (const operation of day.operations) {
            const id = shop.storeId + ":" + operation.id;
            if (seen.has(id)) continue;
            seen.add(id);
            const candidates = operation.externalProductId ? cards.filter(card => card.externalProductId === operation.externalProductId) : [];
            const exact = candidates.length ? candidates : cards.filter(card => operation.sellerSku && card.sku === operation.sellerSku);
            const key = JSON.stringify([shop.storeId, operation.sellerSku ?? "", operation.externalProductId ?? ""]);
            const linked = exact.length === 0 && Object.hasOwn(accrualLinks, key)
              ? cards.filter(card => card.id === accrualLinks[key]) : [];
            const matching = exact.length ? exact : linked;
            const amount = Math.round((operation.commission + operation.logistics + operation.ads + operation.other) * 100);
            if (matching.length !== 1) {
              if (day.totalExpenses !== null) {
                listedUnassigned += amount;
                const article = operation.sellerSku || operation.externalProductId;
                const reason = !article ? "noArticle" : matching.length ? "ambiguous" : "missingCard";
                unassigned[reason] += amount;
                if (article && reason === "missingCard") {
                  const sku = operation.sellerSku?.trim().toLocaleLowerCase("ru");
                  const similar = sku ? cards.filter(card => String(card.sku).trim().toLocaleLowerCase("ru") === sku) : [];
                  const [candidate] = similar;
                  const possible = similar.length === 1 && candidate
                    ? { id: String(candidate.id), sku: String(candidate.sku), name: String(candidate.name) } : null;
                  articles.set(key, { key, article, possible, amount: (articles.get(key)?.amount ?? 0) + amount });
                }
              }
              continue;
            }
            matchedOperations++;
            withOperations.add(JSON.stringify([shop.storeId, matching[0].id]));
            assignedExpense += amount;
            assignedRevenue += operation.revenue;
            operations.push({ ...operation, id, storeId: shop.storeId, listingId: matching[0].id,
              saleDate: operation.date, orders: 0, cancellations: 0, fromAccrual: true });
          }
          const totalCents = day.totalExpenses === null ? null : Math.round(day.totalExpenses * 100);
          if (totalCents !== null) {
            unassigned.noArticle += totalCents - assignedExpense - listedUnassigned;
            knownExpenseDays++;
          }
          if (day.revenue !== null && round(day.revenue - assignedRevenue) === 0 && day.totalExpenses !== null &&
            totalCents === assignedExpense) completeProductDays++;
        }
        coverage.push({ storeId: shop.storeId, days: shop.days.length, completeProductDays, knownExpenseDays,
          cardCount: cards.length, matchedOperations, unassignedExpense: (unassigned.noArticle + unassigned.ambiguous + unassigned.missingCard) / 100,
          unassigned: { noArticle: unassigned.noArticle / 100, ambiguous: unassigned.ambiguous / 100, missingCard: unassigned.missingCard / 100 },
          unmatchedArticles: [...articles.values()].map(article => ({ ...article, amount: article.amount / 100 })),
          detail:shop.detail,nextAttemptAt:shop.nextAttemptAt,
          accrualThrough: shop.accrualThrough, unlinkedOperations: shop.unlinkedOperations, unlinkedRevenue: shop.unlinkedRevenue, unlinkedExpenses: shop.unlinkedExpenses });
      }
      const pending = result.stores.some(shop => shop.pending);
      const sourceError = result.stores.some(shop => shop.sourceError);
      const nextAttemptAt = result.stores.flatMap(shop=>shop.nextAttemptAt ? [shop.nextAttemptAt] : []).sort()[0];
      return { listings: listings.filter(item => !item.historicalOnly || withOperations.has(JSON.stringify([item.storeId, item.id]))),
        operations, source: "api", complete: false, coverage, end: result.end, pending, sourceError, nextAttemptAt,
        currentStock: Object.fromEntries(result.stores.flatMap(shop => shop.currentStock
          ? [[shop.storeId, { updatedAt: shop.currentStock.updatedAt, zero: new Set(shop.currentStock.zero) }]] : [])),
        notice: boot.notice, operationNotice: operations.length
          ? basis === "orders" ? "Подтверждённые начисления отнесены к дате заказа. Поздние начисления учитываются по мере поступления."
            : "Показаны подтверждённые товарные начисления. Даты заказов доступны только для связанных операций."
          : pending ? "Загружаем начисления и заказы в фоне. Таблица обновится автоматически."
            : sourceError ? "По части магазинов площадка пока не передала данные. Проверьте подключение в «Состоянии интеграций»."
              : "Площадки пока не передали сопоставленные товарные начисления за выбранный период." };
    },
    dispose: () => {
      disposed = true;
      for (const timer of financeTimers.values()) window.clearTimeout(timer);
      for (const controller of financeRequests.values()) controller.abort();
    },
    loadFinance: (period, scope) => loadFinance(period, scope),
  };

  async function loadFinance(period?: { from: string; to: string }, scope?: { market: string; storeId?: string }, retries = 20): Promise<void> {
      const storeId = scope?.storeId;
      const targets = [["wb", "wildberries"], ["ozon", "ozon"]].filter(([market]) => !scope || scope.market === market);
      const requestKeys = targets.map(([market]) => financeKey(market, storeId));
      const controller = new AbortController();
      for (const key of requestKeys) {
        window.clearTimeout(financeTimers.get(key));
        const previous = finance[key];
        if (period && previous && (period.from !== previous.from || period.to !== previous.to)) {
          finance[key] = { ...initialFinance, storeId, message: "Загружаем финансы за выбранный период." };
        }
        financeRequests.set(key, controller);
      }
      if (scope && period) {
        document.dispatchEvent(new CustomEvent("dashboard-finance-updated", { detail:scope }));
      }
      const filters = new URLSearchParams({ ...period, ...(storeId ? { storeId } : {}) });
      try {
        const response = await request<{
          from: string;
          to: string;
          sources: Record<
            string,
            { revenue: number | null; payout: number | null; payoutRate: number | null;
              projection?: { retainedRate: number; expensesPerUnit: number; netUnits: number } | null;
              soldProducts?: Array<{ storeId: string; sellerSku: string; externalProductId: string }>;
              coveredStoreDays: number; totalStoreDays: number; pending: boolean; error?: string } | null
          >;
        }>("/api/cogs/min-prices" + (filters.size ? "?" + filters : ""), { signal:controller.signal });
        if (disposed) return;
        for (const [m, target] of targets) {
          const key = financeKey(m, storeId);
          if (financeRequests.get(key) !== controller) continue;
          const s = response.sources[target];
          const ready = s?.payoutRate != null || Boolean(s?.projection);
          const partial = s && s.coveredStoreDays > 0 && s.coveredStoreDays < s.totalStoreDays;
          const coverage = partial ? "Данные по магазинам и дням периода · " + s.coveredStoreDays + " из " + s.totalStoreDays + "." : "";
          finance[key] = {
            period: response.from + "/" + response.to,
            from: response.from,
            to: response.to,
            periodLabel: `${formatDate(response.from)} — ${formatDate(response.to)}`,
            storeId,
            ready,
            payouts: s?.payout ?? null,
            revenue: s?.revenue ?? null,
            projection: s?.projection ?? null,
            soldProducts: s?.soldProducts?.map(item => {
              const cards = boot.listings.filter(card => card.storeId === item.storeId);
              const byId = cards.filter(card => item.externalProductId && card.externalProductId === item.externalProductId);
              const bySku = cards.filter(card => item.sellerSku && card.sku === item.sellerSku);
              const identity = byId.length ? byId : bySku;
              return identity.length === 1 ? String(identity[0].costSku || identity[0].sku) : null;
            }) ?? [],
            pending: Boolean(s?.pending),
            coveredStoreDays: s?.coveredStoreDays,
            totalStoreDays: s?.totalStoreDays,
            message: [s?.error ?? (s?.projection ? "Прогноз по доле комиссии и другим расходам на единицу." :
              ready ? "Расчёт по начислениям после расходов площадки." :
              "За этот период нет данных для расчёта цены."), coverage,
              partial && ready ? "Цена рассчитана по доступной части периода." : "",
              s?.pending && ready ? "Выгрузка обновляется." : ""].filter(Boolean).join(" "),
          };
          if (retries > 0 && s?.pending)
            financeTimers.set(key, window.setTimeout(() => void loadFinance(period, { market:m, storeId }, retries - 1), 60_000));
          document.dispatchEvent(new CustomEvent("dashboard-finance-updated", { detail:{ market:m, storeId } }));
        }
      } catch (e) {
        if (!disposed && requestKeys.some(key => financeRequests.get(key) === controller)) notify((e as Error).message, true);
      }
  }
}
