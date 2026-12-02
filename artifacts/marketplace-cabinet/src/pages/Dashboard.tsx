import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useSearch } from "wouter";
import { ArrowUp, ChevronDown, ClipboardPen, Sparkles } from "lucide-react";
import {
  getMarketplaceStores,
  type MarketplaceStore,
  type OzonFinanceReport,
  type OzonExpenseBreakdown,
} from "@/lib/marketplace-api";
import { workspaceRequest as request } from "@/lib/collaboration-api";
import { getDashboardWindow } from "@/lib/dashboard-api";
import SalesDetails from "./SalesDetails";
import SalesAttention from "./SalesAttention";
import {completedFinanceWindows,financeComparisonBaseline} from '@/lib/finance-comparison';
import {financeMetric,shopExpenseComparison,sumAmounts,type FinanceOverview} from '@/lib/finance-overview';
import {
  completeSum,
  change,
  metricCoverage,
  chartCoverage,
  dashboardDatePrefix,
  limitDashboardWindow,
  dailyMetricSum,
  sameDailyMetricCohort,
  metricSum,
  platformPeriodMetric,
  sameMetricCohort,
  calendarDays,
  money,
  quantity,
  type BlockContext,
  type DashboardMetric,
  type DashboardPoint,
  type DashboardStore,
  type DashboardWindow,
} from "@/lib/dashboard-model";
import { captureDashboardBlock } from "@/lib/dashboard-snapshot";
import { useCollaboration } from "@/components/CollaborationProvider";
import { useAiWorkspace } from "@/components/AiWorkspace";
import DashboardChart, {
  Change,
  type ChartSeries,
} from "@/components/DashboardChart";
import { storeFinanceBars } from "@/lib/store-finance-model";
import "./dashboard-prototype.css";
const platformName = (platform: string) =>
  platform === "ozon" ? "Ozon" : "ВБ";
const platformClass = (platform: string) =>
  platform === "ozon" ? "ozon" : "wb";
const platformColor = (platform: string) =>
  platform === "ozon" ? "#157bee" : "#a02edd";
const keys: DashboardMetric[] = [
  "views",
  "carts",
  "orders",
  "bought",
  "orderAmount",
  "boughtAmount",
];
const metricLabels = [
  ["margin", "Маржа"],
  ["profitability", "Рентабельность"],
  ["revenue", "Выручка"],
  ["expenses", "Расходы"],
  ["cost", "Себестоимость"],
  ["ads", "Реклама"],
  ["extra", "Доп. расходы"],
] as const;
type FinanceKey = (typeof metricLabels)[number][0];
type Finance = Record<FinanceKey, number | null>;
const blankFinance = (): Finance => ({
  margin: null,
  profitability: null,
  revenue: null,
  expenses: null,
  cost: null,
  ads: null,
  extra: null,
});
function localToday() {
  return new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10);
}
function fallbackWindow() {
  const to = localToday(),
    from = new Date(Date.parse(to + "T00:00:00Z") - 13 * 86400000)
      .toISOString()
      .slice(0, 10);
  return { from, to, stores: [], partialErrors: [] } as DashboardWindow;
}
const dateLabel = (date: string) =>
  new Date(date + "T12:00:00Z").toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
  });
function datesLabel(window: DashboardWindow) {
  return dateLabel(window.from) + " — " + dateLabel(window.to);
}
function Market({ platform }: { platform: string }) {
  return (
    <span className="market-name">
      <span className={"market-dot " + platformClass(platform)} />
      {platformName(platform)}
    </span>
  );
}
function Toggle({
  open,
  onClick,
  label,
  primary = false,
}: {
  open: boolean;
  onClick: () => void;
  label: string;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      className={"toggle " + (primary ? "primary" : "")}
      aria-expanded={open}
      aria-label={`${open ? "Свернуть" : "Развернуть"} ${label}`}
      onClick={onClick}
    >
      <span>{open ? "Свернуть" : "Развернуть"}</span>
      <ChevronDown className="chevron" size={15} />
    </button>
  );
}
function CoverageNotice({stores,window,metrics,previous,coherent=false}:{stores:MarketplaceStore[];window:DashboardWindow;metrics:DashboardMetric[];previous?:DashboardWindow;coherent?:boolean}) {
  const missing=chartCoverage(stores,window,metrics).excluded;
  const changed=previous && metrics.some(key=>metricCoverage(stores,window,key,true).included.map(s=>s.id).sort().join(',')!==metricCoverage(stores,previous,key,true).included.map(s=>s.id).sort().join(','));
  if(!missing.length && !changed)return null;
  const names=missing.map(s=>`${platformName(s.marketplace)} · ${s.storeName}`).join(', ');
  const reasons=[...new Set(missing.flatMap(store=>metrics.map(key=>window.stores.find(s=>s.id===store.id)?.data.reasons?.[key]).filter((reason):reason is string=>!!reason)))].join(' ');
  if(coherent&&missing.length)return <p className="dashboard-coverage" role="note">{missing.map(store=>{
    const reasons=[...new Set(metrics.map(key=>window.stores.find(s=>s.id===store.id)?.data.reasons?.[key]).filter(Boolean))];
    const premium=reasons.find(reason=>/Требуется Premium/.test(reason!));
    return `${platformName(store.marketplace)} · ${store.storeName} — ${premium?premium.replace('Требуется','требуется'):'не все данные загружены'}`;
  }).join('; ')}. {chartCoverage(stores,window,metrics).included.length?'График без этих магазинов.':'Нет магазинов с полным набором показателей.'}</p>;
  const available = metrics.some(key => metricCoverage(stores, window, key, true).included.length > 0);
  return <p className="dashboard-coverage" role="note" title={changed ? 'Сравнение скрыто: за периоды доступен разный состав магазинов.' : undefined}>{missing.length ? `${available ? 'Показаны доступные данные. ' : ''}Часть данных ещё не загружена: ${names}.` : 'Сравнение периодов недоступно.'} {reasons}</p>;
}
function sumMetric(
  stores: MarketplaceStore[],
  window: DashboardWindow | undefined,
  key: DashboardMetric,
) {
  return metricSum(stores,window,key);
}
function dayPoints(
  stores: MarketplaceStore[],
  window: DashboardWindow | undefined,
  dates: string[],
  partial = false,
): DashboardPoint[] {
  return dates.map(
    (date) =>
      Object.fromEntries([
        ["date", date],
        ...keys.map((key) => [
          key,
          dailyMetricSum(stores,window,date,key,partial),
        ]),
      ]) as DashboardPoint,
  );
}
function FinanceValue({
  value,
  percent = false,
}: {
  value: number | null;
  percent?: boolean;
}) {
  return (
    <strong>
      {percent
        ? value === null
          ? "Нет данных"
          : value.toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + "%"
        : money(value)}
    </strong>
  );
}
function Summary({
  stores,
  window,
  previous,
  current,
  kind,
  partial=false,
}: {
  stores: MarketplaceStore[];
  window: DashboardWindow;
  previous?: DashboardWindow;
  current?: DashboardWindow;
  kind: "orders" | "bought";
  partial?:boolean;
}) {
  const today = current?.to;
  const daily = dayPoints(
    stores,
    current,
    today
      ? [
          today,
          new Date(Date.parse(today + "T00:00:00Z") - 86400000)
            .toISOString()
            .slice(0, 10),
        ]
      : [],
    partial,
  );
  return (
    <div className="commerce-summary">
      {[
        [kind, kind === "orders" ? "Заказано" : "Выкуплено"],
        [kind === "orders" ? "orderAmount" : "boughtAmount", "Сумма"],
        ["margin", "Маржа"],
      ].map(([key, label]) => {
        const metric = key as DashboardMetric,
          amount = key.includes("Amount") || key === "margin",
          formatter = amount ? money : quantity;
        const period = platformPeriodMetric(stores, window, metric, partial);
        return (
          <div className="commerce-metric" key={key}>
            <span className="metric-caption">{label}</span>
            <div className="metric-periods">
              <div>
                <span>{calendarDays(window.from, window.to).length} дн.</span>
                <span>
                  <strong>
                    {formatter(period.value)}
                  </strong>{" "}
                  {period.partial ? <small>По доступным дням</small> : <Change
                    value={sumMetric(stores, window, metric)}
                    previous={sameMetricCohort(stores,window,previous,metric) ? sumMetric(stores, previous, metric) : null}
                  />}
                </span>
              </div>
              <div>
                <span>Сегодня</span>
                <span>
                  <strong>{formatter(daily[0]?.[metric] ?? null)}</strong>{" "}
                  <Change
                    value={daily[0]?.[metric] ?? null}
                    previous={!partial||today&&sameDailyMetricCohort(stores,current,current,today,new Date(Date.parse(today+'T00:00:00Z')-86400000).toISOString().slice(0,10),metric)?daily[1]?.[metric]??null:null}
                  />
                </span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
function Block({
  id,
  title,
  stores,
  period,
  sourceData,
  toggle,
  children,
  small = false,
  financeCard = false,
  marketplace,
  headerUnits,
  headerSummary,
}: {
  id: string;
  title: string;
  stores: MarketplaceStore[];
  period: string;
  sourceData: unknown;
  toggle?: ReactNode;
  children: ReactNode;
  small?: boolean;
  financeCard?: boolean;
  marketplace?: string;
  headerUnits?: ReactNode;
  headerSummary?: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null),
    { createTask, canCreate, workspace } = useCollaboration(),
    ai = useAiWorkspace(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const member = workspace?.members.find(
      (m) => m.userId === workspace.currentUserId,
    ),
    finance =
      workspace?.role === "owner" ||
      workspace?.role === "admin" ||
      member?.canSeeFinance;
  const storeText =
    stores
      .map((s) => `${s.storeName} · ${platformName(s.marketplace)}`)
      .join(", ") || "Нет подключённых магазинов";
  const context: BlockContext = {
    section: title,
    stores: storeText,
    period,
    storeIds: stores.map((s) => String(s.id)),
    reference:
      "/?" +
      new URLSearchParams({
        block: id,
        store: stores.length === 1 ? String(stores[0].id) : "",
        platform:
          stores.length &&
          stores.every((s) => s.marketplace === stores[0].marketplace)
            ? stores[0].marketplace
            : "all",
      }).toString(),
  };
  async function task() {
    if (!ref.current) return;
    setError("");
    setBusy(true);
    try {
      const image = await captureDashboardBlock(ref.current);
      createTask({ ...context, image });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      id={id}
      ref={ref}
      className={
        small
          ? "store-panel"
          : financeCard
            ? "finance-card"
            : "chart-card aggregate"
      }
    >
      <div
        className={
          small
            ? "store-panel-heading"
            : financeCard
              ? "finance-card-head"
              : marketplace
                ? "platform-heading"
                : "chart-heading"
        }
      >
        <div className="chart-title-stack">
          {small ? (
            <h4>{title}</h4>
          ) : financeCard ? (
            <h3>{title}</h3>
          ) : marketplace ? (
            <h3>
              <Market platform={marketplace} />
            </h3>
          ) : (
            <h2>{title}</h2>
          )}
          {headerUnits}
        </div>
        {headerSummary && <div className="orders-metrics">{headerSummary}</div>}
        <div className="task-heading-actions">
          {toggle}
          {finance && (
            <div className="analytics-action-row">
              {canCreate && (
                <button
                  type="button"
                  className="task-from-analytics"
                  disabled={busy}
                  onClick={() => void task()}
                >
                  <ClipboardPen size={16} />
                  <span>Поручить</span>
                </button>
              )}
              {ai.allowed && (
                <button
                  type="button"
                  className="ask-ai-button"
                  disabled={ai.busy}
                  onClick={() =>
                    void ai.openBlock(
                      JSON.stringify({
                        ...context,
                        data: sourceData,
                        at: new Date().toISOString(),
                        definitions:
                          "Пропущенные значения обозначены null. Это отсутствие данных, а не нулевые показатели.",
                      }),
                    )
                  }
                >
                  <Sparkles size={16} />
                  <span>Спросить ИИ</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {error && (
        <p className="task-error" role="alert">
          {error}
        </p>
      )}
      {children}
    </section>
  );
}
export default function DashboardPage({ storeId, view = "dashboard" }: {
  storeId?: string;
  view?: "dashboard" | "sales" | "funnel";
} = {}) {
  const search = useSearch(),
    initial = new URLSearchParams(search);
  const [platform, setPlatform] = useState(view === "funnel" ? "wildberries" : initial.get("platform") ?? "all"),
    [store, setStore] = useState(
      storeId ?? initial.get("store") ??
        (view === "funnel" ? "" : localStorage.getItem("navigator-active-store-id")) ??
        "",
    ),
    [period, setPeriod] = useState<"current" | "previous">(initial.get("period") === "previous" ? "previous" : "current");
  const [stores, setStores] = useState<MarketplaceStore[]>([]),
    [windows, setWindows] = useState<{
      current?: DashboardWindow;
      previous?: DashboardWindow;
    }>({}),
    [loading, setLoading] = useState(true),
    [errors, setErrors] = useState<string[]>([]);
  const [ordersExpanded, setOrdersExpanded] = useState(true);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set()),
    [financeOpen, setFinanceOpen] = useState<Set<string>>(new Set(metricLabels.map((m) => m[0]))),
    [units, setUnits] = useState<Record<string, "count" | "money">>({});
  const [financeOverview, setFinanceOverview] = useState<FinanceOverview>(),
    [ozonReports,setOzonReports]=useState<Record<number,OzonFinanceReport>>({}),
    [previousOzonReports,setPreviousOzonReports]=useState<Record<number,OzonFinanceReport>>({}),
    [financeErrors, setFinanceErrors] = useState<string[]>([]),
    [topVisible, setTopVisible] = useState(false),
    [fixed, setFixed] = useState(false),
    [controlRight, setControlRight] = useState(20);
  const [storesLoaded, setStoresLoaded] = useState(false);
  const root = useRef<HTMLDivElement>(null),
    anchor = useRef<HTMLDivElement>(null),
    { workspace } = useCollaboration(),
    ai = useAiWorkspace();
  const member = workspace?.members.find(
      (m) => m.userId === workspace.currentUserId,
    ),
    canSeeMoney = (
      workspace?.role === "owner" ||
      workspace?.role === "admin" ||
      !!member?.canSeeFinance);
  const canFinance = view === "dashboard" && canSeeMoney;
  const canOpenFinance = workspace?.role === "owner" || workspace?.role === "admin" || member?.sections.includes("finance");
  const heading = storeId ? "Дашборд магазина" : view === "sales" ? "Продажи" : view === "funnel" ? "Воронка ВБ" : "Главная (Дашборд)";
  useEffect(() => {
    let active = true;
    void getMarketplaceStores()
      .then((result) => {
        if (active) {
          setStores(result.stores);
          setStoresLoaded(true);
          if (!storeId && store && !result.stores.some((s) => String(s.id) === store))
            setStore("");
        }
      })
      .catch((e) => {
        if (active) setErrors([e.message]);
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(search);
    if (params.has("block")) {
      if (!storeId) {
        setPlatform(view === "funnel" ? "wildberries" : params.get("platform") ?? "all");
        setStore(params.get("store") ?? "");
      }
      setTimeout(
        () =>
          document
            .getElementById(params.get("block") ?? "")
            ?.scrollIntoView({ block: "start", behavior: "smooth" }),
        100,
      );
    }
  }, [search, storeId, view]);
  const available = stores.filter(
      (s) => platform === "all" || s.marketplace === platform,
    ),
    selected = available.filter((s) => !store || String(s.id) === store),
    platforms = [...new Set(selected.map((s) => s.marketplace))];
  const today = localToday(),
    { current: financeCurrent, previous: financePrevious } = completedFinanceWindows(today),
    chosen = windows[period] ?? fallbackWindow(),
    previous = period === "current" ? windows.previous : undefined,
    dates = calendarDays(chosen.from, chosen.to);
  const wbStores = selected.filter((item) => item.marketplace === "wildberries");
  const currentWindow = windows[period];
  const coverage = selected.map((item) => {
    const data = currentWindow?.stores.find((entry) => entry.id === item.id)?.data;
    const byDate = new Map(data?.daily.map((point) => [point.date, point]));
    const missing = dates.filter((date) => {
      const point = byDate.get(date);
      return !point || point.orders === null || (item.marketplace === "wildberries" &&
        view !== "sales" && [point.views, point.carts, point.bought].some((value) => value === null));
    });
    const sync = currentWindow?.syncByStore?.[item.id];
    const retry = sync?.stale && missing.length && sync.state !== "blocked" ? Date.parse(sync.nextAttemptAt) : NaN;
    return { item, missing, retry, through: dates[missing.length ? dates.indexOf(missing[0]) - 1 : dates.length - 1] };
  });
  const coverageDates = coverage.map((entry) => entry.through).filter(Boolean).sort();
  const fullThrough = coverageDates.length === coverage.length ? coverageDates[0] : undefined;
  const nextRetry = Math.min(...coverage.map(entry => entry.retry).filter(time => time > Date.now()));
  const retryLabel = (time: number) => new Date(time).toLocaleString("ru-RU", { timeZone: "Asia/Yekaterinburg", dateStyle: "short", timeStyle: "short" });
  const storeName = selected[0]?.storeName;
  const storeHref = (item: MarketplaceStore, block: string) => "/dashboard/" + item.id + "?" + new URLSearchParams({
    period, returnPlatform: platform, returnStore: store, returnBlock: block,
  });
  useEffect(() => {
    let active = true;
    setLoading(true);
    setWindows({});
    const refresh = () => { void Promise.allSettled([
      getDashboardWindow("current", platform, store, view),
      getDashboardWindow("previous", platform, store, view),
    ]).then((results) => {
      if (!active) return;
      const next: typeof windows = {},
        warnings: string[] = [];
      results.forEach((r, i) => {
        if (r.status === "fulfilled") {
          next[i === 0 ? "current" : "previous"] = r.value;
          warnings.push(...r.value.partialErrors);
        } else
          warnings.push(r.reason?.message ?? "Не удалось загрузить данные.");
      });
      setWindows(saved => ({ ...saved, ...next }));
      setErrors([...new Set(warnings)]);
      setLoading(false);
    }); };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [platform, store, view]);
  useEffect(() => {
    let active = true;
    setFinanceOverview(undefined);
    setOzonReports({});
    setPreviousOzonReports({});
    setFinanceErrors([]);
    if (!canFinance || !stores.length) return;
    const ozon=selected.filter(s=>s.marketplace==='ozon');
    const filter = storeId ?? store;
    const query = new URLSearchParams({ marketplace: platform, ...(filter ? { storeId: filter } : {}) });
    const refreshFinance = () => {
    void request<FinanceOverview>("/api/marketplace/finance/overview?" + query).then((result) => {
      if (!active) return;
      setFinanceOverview(result);
      setFinanceErrors(result.shops.flatMap(shop => shop.current.detail
        ? [platformName(shop.marketplace) + " · " + shop.name + ". " + shop.current.detail] : []));
    }).catch(error => {
      if (active) setFinanceErrors([error instanceof Error ? error.message : "Не удалось получить сводку по финансам."]);
    });
    void Promise.all(ozon.map(async s=>({store:s,results:await Promise.allSettled([
      request<OzonFinanceReport>('/api/marketplace/finance/ozon?'+new URLSearchParams({...financeCurrent,storeId:String(s.id)})),
      request<OzonFinanceReport>('/api/marketplace/finance/ozon?'+new URLSearchParams({...financePrevious,storeId:String(s.id)})),
    ])}))).then(results=>{
      if(!active)return;
      const next:Record<number,OzonFinanceReport>={};
      const past:Record<number,OzonFinanceReport>={};
      results.forEach(({store,results:[current,previous]})=>{
        if(current.status==='fulfilled')next[store.id]=current.value;
        if(previous.status==='fulfilled')past[store.id]=previous.value;
      });
      setOzonReports(next);setPreviousOzonReports(past);
    });
    };
    refreshFinance();
    const timer = window.setInterval(refreshFinance, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [canFinance, stores, platform, store, storeId, today]);
  const extra = financeOverview?.includeOwn ? sumAmounts(financeOverview.expenses
    .filter(item => item.date >= financeCurrent.from && item.date <= financeCurrent.to)
    .map(item => Number(item.amount))) : null;
  const finances = useMemo(
    () =>
      Object.fromEntries(
        selected.map((s) => {
          const result = blankFinance();
          const shop = financeOverview?.shops.find(item => item.id === s.id);
          if (shop && financeOverview) {
            const data = { ...financeOverview, shops: [shop] };
            for (const key of ["revenue", "expenses", "cost"] as const) result[key] = financeMetric(data, key).current;
          }
          if (s.marketplace === "ozon") result.ads = ozonReports[s.id]?.expenseBreakdown?.ads ?? null;
          return [s.id, result];
        }),
      ),
    [financeOverview,ozonReports, selected.map((s) => s.id).join(",")],
  ) as Record<number, Finance>;
  const previousFinances=Object.fromEntries(selected.map(store=>{
    const shop=financeOverview?.shops.find(item=>item.id===store.id);
    const result=blankFinance();
    if (shop && financeOverview) {
      const data={...financeOverview,shops:[shop]};
      for (const key of ["revenue", "expenses", "cost"] as const) {
        const metric=financeMetric(data,key);
        if(metric.current!==null && metric.comparison!==null) result[key]=sumAmounts([metric.current,-metric.comparison]);
      }
    }
    return [store.id,result];
  })) as Record<number,Finance>;
  const financeBaseline=(own:MarketplaceStore[],key:FinanceKey)=>financeComparisonBaseline(own,finances,previousFinances,key);
  const financeComparisonTitle=`Сравнение с ${dateLabel(financePrevious.from)} — ${dateLabel(financePrevious.to)} по тем же магазинам и соответствующим дням.`;
  const totals = Object.fromEntries(
    metricLabels.map(([key]) => [
      key,
      key === "extra"
        ? extra
        : completeSum(selected.map((s) => finances[s.id]?.[key]).filter(v=>typeof v==='number' && Number.isFinite(v))),
    ]),
  ) as Finance;
  useEffect(() => {
    ai.setAnalytics(
      JSON.stringify({
        section: heading,
        stores: selected.map((s) => s.storeName).join(", "),
        period: datesLabel(chosen),
        data: chosen.stores,
        coverage: keys.map(key=>({metric:key,excluded:metricCoverage(selected,chosen,key).excluded})),
        finances: canFinance ? totals : undefined,
        missingValues: "null означает отсутствие данных",
      }),
    );
  }, [windows, period, platform, store, financeOverview, ozonReports, extra, canFinance, heading]);
  useEffect(() => {
    const update = () => {
      const button = anchor.current?.querySelector("button");
      if (button && !anchor.current?.classList.contains("is-fixed")) {
        anchor.current?.style.setProperty(
          "--control-width",
          button.offsetWidth + "px",
        );
        anchor.current?.style.setProperty(
          "--control-height",
          button.offsetHeight + "px",
        );
      }
      setTopVisible(window.scrollY > 300);
      setFixed((anchor.current?.getBoundingClientRect().top ?? 0) < 12);
      setControlRight(
        Math.max(
          12,
          window.innerWidth -
            (root.current?.getBoundingClientRect().right ?? window.innerWidth),
        ),
      );
    };
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    const observer = new ResizeObserver(update);
    if (root.current) observer.observe(root.current);
    update();
    return () => {
      window.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    let pending = false,
      lastWidth = 0;
    const element = root.current;
    if (!element) return;
    const fit = () => {
      pending = false;
      for (const block of element.querySelectorAll<HTMLElement>(
        ".metric-periods",
      )) {
        if (!block.getClientRects().length) continue;
        block.style.setProperty("--metric-scale", "1");
        let scale = 1;
        for (const row of [...block.children]) {
          const label = row.firstElementChild as HTMLElement,
            value = row.lastElementChild as HTMLElement;
          if (!label || !value) continue;
          const available = row.clientWidth - 8,
            needed = label.getBoundingClientRect().width + value.scrollWidth;
          if (needed > available) scale = Math.min(scale, available / needed);
        }
        block.style.setProperty(
          "--metric-scale",
          String(Math.max(0.55, Math.min(1, scale - 0.015))),
        );
      }
    };
    const schedule = () => {
      if (!pending) {
        pending = true;
        queueMicrotask(fit);
      }
    };
    const mutation = new MutationObserver(schedule);
    mutation.observe(element, { childList: true, subtree: true });
    const resize = new ResizeObserver((entries) => {
      const width = entries[0].contentRect.width;
      if (Math.abs(width - lastWidth) > 0.5) {
        lastWidth = width;
        schedule();
      }
    });
    resize.observe(element);
    schedule();
    return () => {
      mutation.disconnect();
      resize.disconnect();
    };
  }, []);
  const toggleOne = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const anyExpanded =
    ordersExpanded || financeOpen.size > 0;
  function toggleAll() {
    const next = !anyExpanded;
    let destination: string | undefined;
    if (!next && fixed) {
      const block = [
        ...root.current!.querySelectorAll<HTMLElement>(":scope > section"),
      ].find((el) => el.getBoundingClientRect().bottom > 96);
      destination = block?.dataset.primary ?? block?.id;
    }
    setOrdersExpanded(next);
    setCollapsed(new Set());
    setFinanceOpen(new Set(next ? metricLabels.map((m) => m[0]) : []));
    if (destination)
      requestAnimationFrame(() =>
        document
          .getElementById(destination!)
          ?.scrollIntoView({ block: "start" }),
      );
  }
  const unitControls = (id: string) => !canSeeMoney ? null : (
    <div className="chart-unit-bar">
      <div
        className="chart-unit-switch"
        role="group"
        aria-label={"Единицы графика " + id}
      >
        {(
          [
            ["count", "Штуки"],
            ["money", "Сумма, ₽"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={(units[id] ?? "count") === key}
            onClick={() => setUnits((u) => ({ ...u, [id]: key }))}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
  function groupMetrics(kind: "orders" | "bought" | "funnel"): DashboardMetric[] {
    if (kind === "funnel") return ["views", "carts", "orders", "bought"];
    if (!canSeeMoney) return [kind];
    return kind === "orders" ? ["orders", "orderAmount"] : ["bought", "boughtAmount"];
  }
  function chartPeriods(own: MarketplaceStore[], metrics: DashboardMetric[]) {
    const visibleDates = dashboardDatePrefix(own, chosen, dates, metrics);
    return {
      visibleDates,
      chartWindow: limitDashboardWindow(chosen, visibleDates),
      chartPrevious: previous && limitDashboardWindow(previous, calendarDays(previous.from, previous.to).slice(0, visibleDates.length)),
    };
  }
  const buyoutPeriods = chartPeriods(wbStores, ["bought"]);
  const funnelPeriods = chartPeriods(wbStores, ["views", "carts", "orders", "bought"]);
  function chart(
    kind: "orders" | "bought" | "funnel",
    own: MarketplaceStore[],
    id: string,
    aggregate: boolean,
    visible = { visibleDates: dates, chartWindow: chosen, chartPrevious: previous },
  ) {
    const { visibleDates, chartWindow, chartPrevious } = visible;
    const coverageMetrics = groupMetrics(kind);
    const coherent = aggregate && kind !== "orders";
    const currentOwn=coherent?chartCoverage(own,chartWindow,coverageMetrics).included:own;
    const previousOwn=coherent?chartCoverage(own,chartPrevious,coverageMetrics).included:own;
    const sameGroup=!coherent||currentOwn.length>0&&currentOwn.map(s=>s.id).sort().join(',')===previousOwn.map(s=>s.id).sort().join(',');
    const currentPoints = dayPoints(currentOwn, chartWindow, visibleDates,!coherent),
      previousDates = chartPrevious
        ? calendarDays(chartPrevious.from, chartPrevious.to)
        : visibleDates,
      previousPoints = dayPoints(previousOwn, chartPrevious, previousDates,!coherent),
      unit = canSeeMoney ? units[id] ?? "count" : "count",
      label =
        kind === "funnel"
          ? "Воронка продаж"
          : kind === "orders"
            ? "Заказы"
            : "Выкупы";
    const metrics: DashboardMetric[] =
      kind === "funnel"
        ? ["views", "carts", "orders", "bought"]
        : [
            unit === "money"
              ? kind === "orders"
                ? "orderAmount"
                : "boughtAmount"
              : kind,
          ];
    const colors = ["#d63dd0", "#8651d0", "#16a59c", "#4184d4"];
    const comparable=(key:DashboardMetric,index:number)=>sameGroup&&sameMetricCohort(currentOwn,chartWindow,chartPrevious,key,true)&&(coherent||sameDailyMetricCohort(own,chartWindow,chartPrevious,visibleDates[index],previousDates[index],key));
    const series: ChartSeries[] = metrics.flatMap((key, i) => [
      {
        key,
        label: key,
        color:
          kind === "funnel"
            ? colors[i]
            : aggregate
              ? "#2f7a6a"
              : platformColor(own[0]?.marketplace ?? ""),
        values: currentPoints.map((p) => p[key]),
        dash:
          kind === "funnel"
            ? i === 1
              ? "9 3"
              : i === 3
                ? "3 3"
                : undefined
            : undefined,
      },
      {
        key,
        label: "Предыдущий период",
        color: "#9baaa6",
        previous: true,
        values: previousPoints.map((p,index) => comparable(key,index) ? p[key] : null),
      },
    ]);
    return (
      <>
      <p className="dashboard-coverage" role="note">
        {datesLabel(chartWindow)} · {visibleDates.length} дн.
        {chartWindow.to !== chosen.to && " · Последние дни ещё загружаются"}
      </p>
      {!loading && <CoverageNotice stores={own} window={chartWindow} metrics={coherent?coverageMetrics:metrics} previous={chartPrevious} coherent={coherent} />}
      <DashboardChart
        title={label}
        dates={visibleDates}
        series={
          kind === "funnel" && aggregate
            ? series.filter((s) => !s.previous)
            : series
        }
        current={currentPoints}
        previous={previousPoints.map((p,index)=>Object.fromEntries(Object.entries(p).map(([key,value])=>[key,key==='date'||comparable(key as DashboardMetric,index)?value:null])) as DashboardPoint)}
        unit={kind === "funnel" ? "count" : unit}
        bar={kind === "bought" || (aggregate && kind === "orders")}
        height={view === "funnel" ? 126 : undefined}
      />
      </>
    );
  }
  function funnelMetrics(selectedStores: MarketplaceStore[], chartWindow: DashboardWindow, chartPrevious?: DashboardWindow) {
    const own=selectedStores;
    const currentDay = windows.current?.to ?? today,
      yesterday = new Date(Date.parse(currentDay + "T00:00:00Z") - 86400000)
        .toISOString()
        .slice(0, 10),
      points = dayPoints(own, windows.current, [currentDay, yesterday],true);
    return (
      <div className="platform-funnel-legend">
        {(
          [
            ["views", "Переходы"],
            ["carts", "Корзина"],
            ["orders", "Заказали"],
            ["bought", "Выкупили"],
          ] as const
        ).map(([key, label]) => {
          const period = platformPeriodMetric(own, chartWindow, key, true);
          return (
          <span className="legend-item" key={key}>
            <span className={"stage-dot " + key} />
            {label}
            {[...new Set(selectedStores.map(store=>chartWindow.stores.find(item=>item.id===store.id)?.data.reasons?.[key]).filter((reason):reason is string=>!!reason&&/Требуется Premium/.test(reason)))].map(reason=><small key={reason} className="card-sub" style={{display:'block'}}>{key==='views'?'Просмотры':label} — {reason.replace('Требуется','требуется')}</small>)}
            <div className="metric-periods">
              <div>
                <span>{calendarDays(chartWindow.from, chartWindow.to).length} дн.</span>
                <span>
                  <strong>{quantity(period.value)}</strong>{" "}
                  {period.partial ? <small>По доступным дням</small> : <Change
                    value={sumMetric(own, chartWindow, key)}
                    previous={sameMetricCohort(own,chartWindow,chartPrevious,key) ? sumMetric(own, chartPrevious, key) : null}
                  />}
                </span>
              </div>
              <div>
                <span>Сегодня</span>
                <span>
                  <strong>
                    {quantity(
                      points[0][key],
                    )}
                  </strong>
                  <Change value={points[0][key]} previous={sameDailyMetricCohort(own,windows.current,windows.current,currentDay,yesterday,key)?points[1][key]:null} />
                </span>
              </div>
            </div>
          </span>
          );
        })}
      </div>
    );
  }
  const contextData = (own: MarketplaceStore[]) => ({
    from: chosen.from,
    to: chosen.to,
    stores: chosen.stores.filter((s) => own.some((o) => o.id === s.id)),
    coverage: keys.map(key=>({metric:key,excluded:metricCoverage(own,chosen,key).excluded})),
  });
  return (
    <div
      id="dashboard-view"
      className="prototype-dashboard"
      ref={root}
      tabIndex={-1}
      style={
        {
          "--dashboard-control-right": controlRight + "px",
        } as React.CSSProperties
      }
    >
      <header className="page-header">
        <div className="page-title">
          <h1>
            {heading}
          </h1>
          {storeId && <p>{storeName}</p>}
        </div>
        <div className="toolbar">
          <div className="filters">
            <label className="filter">
              <span>Период графиков</span>
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value as typeof period)}
              >
                <option value="current">
                  {datesLabel(windows.current ?? fallbackWindow())}
                </option>
                <option value="previous">
                  {windows.previous
                    ? datesLabel(windows.previous)
                    : "Предыдущие 2 недели"}
                </option>
              </select>
            </label>
            {!storeId && view !== "funnel" && <label className="filter">
              <span>Площадки</span>
              <select
                value={platform}
                onChange={(e) => {
                  setPlatform(e.target.value);
                  setStore("");
                  localStorage.removeItem("navigator-active-store-id");
                  window.dispatchEvent(new Event("dashboard-store-changed"));
                }}
              >
                <option value="all">Все площадки</option>
                {[...new Set(stores.map((s) => s.marketplace))].map((p) => (
                  <option key={p} value={p}>
                    {platformName(p)}
                  </option>
                ))}
              </select>
            </label>}
            {!storeId && <label className="filter">
              <span>Магазины</span>
              <select
                value={store}
                onChange={(e) => {
                  setStore(e.target.value);
                  if (e.target.value)
                    localStorage.setItem(
                      "navigator-active-store-id",
                      e.target.value,
                    );
                  else localStorage.removeItem("navigator-active-store-id");
                  window.dispatchEvent(new Event("dashboard-store-changed"));
                }}
              >
                <option value="">Все магазины</option>
                {available.map((s) => (
                  <option key={s.id} value={s.id}>
                    {platformName(s.marketplace)} · {s.storeName}
                  </option>
                ))}
              </select>
            </label>}
          </div>
          <div
            ref={anchor}
            className={"global-toggle-anchor " + (fixed ? "is-fixed" : "")}
          >
            <button
              id="global-toggle"
              type="button"
              className="toggle primary"
              onClick={toggleAll}
              aria-expanded={anyExpanded}
            >
              {anyExpanded ? "Свернуть всё" : "Развернуть всё"}
              <ChevronDown className="chevron" size={15} />
            </button>
          </div>
        </div>
        <div className="marketplace-key">
          {platforms.map((p) => (
            <Market key={p} platform={p} />
          ))}
        </div>
        {selected.filter(store=>store.marketplace==='ozon').map(store=>{
          const subscription=chosen.stores.find(item=>item.id===store.id)?.data.subscription;
          return <p className="card-sub" key={'subscription-'+store.id} title={subscription?.checkedAt ? 'Проверено по API Ozon: '+new Date(subscription.checkedAt).toLocaleString('ru-RU',{timeZone:'Asia/Yekaterinburg'}) : undefined}>{store.storeName} · Тариф Ozon: {subscription?.label??'Тариф уточняется'}</p>;
        })}
        {loading && (
          <p role="status">Загружаем данные подключённых магазинов…</p>
        )}
        {!loading && selected.length > 0 && <div className="dashboard-source-status">
          <p>{fullThrough ? "Данные по " + dateLabel(fullThrough) : "Данные загружены частично"}
            {Number.isFinite(nextRetry) && " · Следующая попытка " + retryLabel(nextRetry)}</p>
          <details>
          <summary className="btn btn-card-action">
            <span className="card-details-closed">Подробнее о загрузке данных</span>
            <span className="card-details-open">Свернуть сведения о загрузке</span>
          </summary>
          {coverage.map(({ item, missing, through, retry }) => <div key={item.id}>
            <p><strong>{platformName(item.marketplace)} · {item.storeName}</strong> · {through ? "Данные по " + dateLabel(through) : "Начало периода не покрыто"}</p>
            {missing.length > 0 && <p>Неполные дни: {missing.map(dateLabel).join(", ")}</p>}
            {retry > Date.now() && <p>Следующая попытка {retryLabel(retry)}</p>}
          </div>)}
          {coverage.some(({ missing }) => missing.length > 0) && <p>Время завершения загрузки пока неизвестно.</p>}
          {errors.map(error => <p key={error}>{error}</p>)}
          </details>
        </div>}
        {!loading && !selected.length && errors.map(error => <p key={error} role="status">{error}</p>)}
      </header>
      {view !== "funnel" && !loading && <nav className="dashboard-shortcuts header-actions" aria-label={view === "sales" ? "Блоки продаж" : "Блоки дашборда"}>
        {view === "dashboard" && selected.length > 0 && <a className="btn btn-outline" href="#sales-attention">Требует внимания</a>}
        <a className="btn btn-outline" href="#orders-chart">{view === "sales" ? "Динамика заказов" : "Заказы"}</a>
        <a className="btn btn-outline" href="#orders-breakdown">Заказы по {view === "sales" ? "магазинам" : "площадкам"}</a>
        {wbStores.length > 0 && <a className="btn btn-outline" href="#bought-chart">Выкупы ВБ</a>}
        {view === "sales" ? <>
          <a className="btn btn-outline" href="#sales-top-products">Самые продаваемые товары</a>
          <a className="btn btn-outline" href="#sales-products">Продажи по товарам</a>
          <a className="btn btn-outline" href="#returns">Отмены и возвраты</a>
          <a className="btn btn-outline" href="#sales-abc-xyz">ABC/XYZ-анализ</a>
          <a className="btn btn-outline" href="#sales-geography">География продаж</a>
          <a className="btn btn-outline" href="#sales-delivery">Доставка и самовывоз</a>
          <a className="btn btn-outline" href="#all-orders">Все заказы</a>
        </> : <>
          {wbStores.length > 0 && <a className="btn btn-outline" href="#funnel-chart">Воронка ВБ</a>}
          {canFinance && <><a className="btn btn-outline" href="#finance-summary">Сводка по финансам</a>
            <a className="btn btn-outline" href="#stores-section">По магазинам</a></>}
        </>}
      </nav>}
      {storeId && storesLoaded && !selected.length && <div className="acc-empty" role="status">Магазин недоступен.</div>}
      {!storeId && !loading && !stores.length && (
        <div className="acc-empty">
          <h3>Начнём с магазина</h3>
          <p>Подключите магазин или попросите владельца открыть доступ.</p>
          <a href="/settings">Магазины и подключения →</a>
        </div>
      )}
      {view === "dashboard" && selected.length > 0 && <SalesAttention dashboard platform={platform} store={store} />}
      {view !== "funnel" && (() => {
        const kind = "orders";
        const graphStores = selected;
        const orderPeriods = chartPeriods(graphStores, ["orders"]);
        const chartTitle = view === "sales" ? "Динамика заказов" : "Заказы";
        const breakdown = view === "sales" ? graphStores.map(item => ({
          p: item.marketplace, own: [item], label: platformName(item.marketplace) + " · " + item.storeName, key: String(item.id),
        })) : [...new Set(graphStores.map(item => item.marketplace))].map(p => ({
          p, own: graphStores.filter(item => item.marketplace === p), label: platformName(p), key: p,
        }));
        const grouping = view === "sales" ? " по магазинам" : " по площадкам";
        return (
        <Fragment key={kind}>
          <Block
            id={kind + "-chart"}
            title={chartTitle}
            stores={graphStores}
            period={datesLabel(orderPeriods.chartWindow)}
            sourceData={contextData(graphStores)}
            headerUnits={unitControls(kind + "-total")}
            headerSummary={
              <Summary
                stores={graphStores}
                window={orderPeriods.chartWindow}
                previous={orderPeriods.chartPrevious}
                current={windows.current}
                kind={kind}
                partial
              />
            }
          >
            {chart(kind, graphStores, kind + "-total", true, orderPeriods)}
          </Block>
          <section className="breakdown-section" id="orders-breakdown" data-primary={kind + "-chart"}>
            <div className="section-heading">
              <h2>Заказы{grouping}</h2>
              <Toggle
                open={ordersExpanded}
                primary
                label={
                  "графики " +
                  "заказов" +
                  grouping
                }
                onClick={() => {
                  setOrdersExpanded(open => !open);
                  setCollapsed(
                    (c) =>
                      new Set([...c].filter((key) => !key.startsWith("orders"))),
                  );
                }}
              />
            </div>
            {ordersExpanded && (
              <div className="platform-charts">
                {breakdown.map(({ p, own, label, key }) => {
                  const id = kind + "-" + key,
                    open = !collapsed.has(id);
                  return (
                    <Block
                      key={key}
                      id={id}
                      title={
                        "Заказы" +
                        " · " +
                        label
                      }
                      stores={own}
                      period={datesLabel(chosen)}
                      sourceData={contextData(own)}
                      marketplace={p}
                      headerUnits={unitControls(id)}
                      toggle={
                        <Toggle
                          open={open}
                          label={
                            "заказы" +
                            " " +
                            label
                          }
                          onClick={() => toggleOne(id)}
                        />
                      }
                    >
                      {view === "dashboard" && !storeId && <div className="dashboard-store-links">{own.map(item => (
                        <Link key={item.id} href={storeHref(item, id)}>Дашборд магазина «{item.storeName}»</Link>
                      ))}</div>}
                      <div className="platform-commerce">
                        <Summary
                          stores={own}
                          partial
                          window={chosen}
                          previous={previous}
                          current={windows.current}
                          kind={kind}
                        />
                      </div>
                      {open && (
                        <>
                          <div className="comparison-legend">
                            <span className="legend-item">
                              <span
                                className={"legend-line " + platformClass(p)}
                              />
                              Текущий период
                            </span>
                            <span className="legend-item">
                              <span className="legend-line previous" />
                              Предыдущий период
                            </span>
                          </div>
                          {chart(kind, own, id, false)}
                        </>
                      )}
                    </Block>
                  );
                })}
              </div>
            )}
          </section>
        </Fragment>
      );})()}
      {view !== "funnel" && wbStores.length > 0 && <Block
        id="bought-chart"
        title={view === "sales" ? "Динамика выкупов · ВБ*" : "Выкупы · ВБ*"}
        stores={wbStores}
        period={datesLabel(buyoutPeriods.chartWindow)}
        sourceData={contextData(wbStores)}
        headerUnits={unitControls("bought-total")}
        headerSummary={<Summary stores={wbStores} partial window={buyoutPeriods.chartWindow} previous={buyoutPeriods.chartPrevious} current={windows.current} kind="bought" />}
      >
        {chart("bought", wbStores, "bought-total", false, buyoutPeriods)}
        <p className="card-sub">* Ozon на стандартном тарифе не передаёт ежедневные выкупы для этого графика.</p>
      </Block>}
      {view !== "sales" && wbStores.length > 0 && <Block
        id="funnel-chart"
        title="Воронка продаж · ВБ*"
        stores={wbStores}
        period={datesLabel(funnelPeriods.chartWindow)}
        sourceData={contextData(wbStores)}
      >
        {funnelMetrics(wbStores, funnelPeriods.chartWindow, funnelPeriods.chartPrevious)}
        {chart("funnel", wbStores, "funnel-total", false, funnelPeriods)}
        <p className="card-sub">* Ozon на стандартном тарифе не передаёт все этапы воронки для этого графика.</p>
      </Block>}
      {view === "sales" && !loading && <SalesDetails from={chosen.from} to={chosen.to} platform={platform} store={store} period={period} />}
      {canFinance && (
        <>
          <section className="finance-section" id="finance-summary">
            <div className="section-heading">
              <div>
                <h2>Сводка по финансам</h2>
                <div className="month">Последние 30 завершённых дней</div>
                <p className="month-note">Начисления с {dateLabel(financeCurrent.from)} по {dateLabel(financeCurrent.to)}. Новые операции появляются после обработки площадкой.</p>
              </div>
              <Toggle
                primary
                open={financeOpen.size === 7}
                label="разбивки всех финансовых карточек"
                onClick={() =>
                  setFinanceOpen(
                    new Set(
                      financeOpen.size === 7
                        ? []
                        : metricLabels.map((m) => m[0]),
                    ),
                  )
                }
              />
            </div>
            {financeErrors.map((message) => (
              <p className="dashboard-warning" key={message}>
                {message}
              </p>
            ))}
            {financeOverview?.shops.map(shop => {
              const dates=shop.current.days.filter(day=>day.revenue!==null || day.expenses!==null).map(day=>day.date);
              return dates.length && dates.length<30 ? <p className="dashboard-warning" key={shop.id}>
                {platformName(shop.marketplace)} · {shop.name}. Начисления за {dates.length} из 30 дн. · {dateLabel(dates[0])} — {dateLabel(dates.at(-1)!)}.
              </p> : null;
            })}
            <div className="finance-grid">
              {metricLabels.map(([key, label]) => (
                <Block
                  id={"finance-" + key}
                  title={label}
                  stores={selected}
                  period={financeCurrent.from + " — " + financeCurrent.to}
                  sourceData={{
                    value: totals[key],
                    stores: selected.map((s) => ({
                      id: s.id,
                      value: finances[s.id]?.[key],
                    })),
                  }}
                  financeCard
                  key={key}
                  toggle={
                    <Toggle
                      open={financeOpen.has(key)}
                      label={label.toLowerCase() + " по площадкам"}
                      onClick={() =>
                        setFinanceOpen((current) => {
                          const next = new Set(current);
                          if (next.has(key)) next.delete(key);
                          else next.add(key);
                          return next;
                        })
                      }
                    />
                  }
                >
                  {" "}
                  <div className="finance-value">
                    <FinanceValue
                      value={totals[key]}
                      percent={key === "profitability"}
                    />
                    <Change
                      value={totals[key]}
                      previous={financeBaseline(selected,key)}
                      title={financeComparisonTitle}
                      inverse={["expenses", "cost", "ads", "extra"].includes(
                        key,
                      )}
                    />
                  </div>
                  {key === "extra" && <p className="card-sub">Расходы, внесённые в сервис. Начисления Ozon за услуги FBO показаны в карточке магазина.</p>}
                  {financeOpen.has(key) && (
                    <div className="finance-breakdown">
                      {platforms.map((p) => (
                        <div className="finance-row" key={p}>
                          <Market platform={p} />
                          <div className="finance-market-values">
                            <FinanceValue
                              value={completeSum(
                                selected
                                  .filter((s) => s.marketplace === p)
                                  .map((s) => finances[s.id]?.[key]).filter(v=>typeof v==='number' && Number.isFinite(v)),
                              )}
                              percent={key === "profitability"}
                            />
                            <Change value={completeSum(selected.filter(store=>store.marketplace===p).map(store=>finances[store.id]?.[key]).filter(value=>typeof value==='number'&&Number.isFinite(value)))} previous={financeBaseline(selected.filter(store=>store.marketplace===p),key)} inverse={['expenses','cost','ads','extra'].includes(key)} title={financeComparisonTitle} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {key !== 'extra' && selected.some(s=>finances[s.id]?.[key]===null || finances[s.id]?.[key]===undefined) && <p className="dashboard-coverage">Итог без данных: {selected.filter(s=>finances[s.id]?.[key]==null).map(s=>`${platformName(s.marketplace)} · ${s.storeName}`).join(', ')}.</p>}
                </Block>
              ))}
            </div>
            {canOpenFinance && <Link className="btn btn-card-action" href={"/finance?" + new URLSearchParams({
              platform, store: storeId ?? store, return: "dashboard", dashboardStore: storeId ?? "", period,
            })}>Открыть финансовый отчёт →</Link>}
          </section>
          <section className="stores-section" id="stores-section">
            <div className="section-heading">
              <div>
                <h2>По магазинам</h2>
                <p className="month-note">
                  Подробно по каждому подключённому магазину
                </p>
              </div>
            </div>
            <div className="stores-list">
              {selected.map((s) => {
                const finance = finances[s.id] ?? blankFinance(),
                  shopFinance = financeOverview?.shops.find(shop => shop.id===s.id),
                  isOzon = s.marketplace === "ozon",
                  ozonBreakdown = ozonReports[s.id]?.expenseBreakdown,
                  comparison = shopExpenseComparison(financeOverview, shopFinance),
                  costKnown = shopFinance != null && financeOverview != null &&
                    financeMetric({ ...financeOverview, shops: [shopFinance] }, "cost").completeCurrent;
                return (
                  <article className="store" key={s.id}>
                    <div className="store-title">
                      <span
                        className={"market-dot " + platformClass(s.marketplace)}
                      />
                      <h3>
                        {platformName(s.marketplace)}{" "}
                        <span className="store-name">— {s.storeName}</span>
                      </h3>
                    </div>
                    <div className="store-panels">
                      <Block
                        id={"store-" + s.id + "-revenue"}
                        title="Выручка и расходы"
                        stores={[s]}
                        period={financeCurrent.from + " — " + financeCurrent.to}
                        sourceData={isOzon ? { ...finance, expenses: ozonBreakdown?.expenses ?? null, ads: ozonBreakdown?.ads ?? null, extra: null, fbo: ozonBreakdown?.fbo ?? null } : finance}
                        small
                      >
                        <p className="store-revenue">
                          Выручка: <FinanceValue value={finance.revenue} />
                          <Change value={finance.revenue} previous={financeBaseline([s],'revenue')} title={financeComparisonTitle} />
                        </p>
                        <StoreBalanceSummary result={comparison} />
                        <Waterfall finance={{ ...finance, cost: costKnown ? finance.cost : null }} name={s.storeName} isOzon={isOzon} breakdown={ozonBreakdown} />
                        <div className="profitability">
                          <span>Рентабельность</span>
                          {finance.profitability === null ? <strong>Не рассчитана</strong> : <FinanceValue value={finance.profitability} percent />}
                        </div>
                      </Block>
                      <Block
                        id={"store-" + s.id + "-expenses"}
                        title="Расходы"
                        stores={[s]}
                        period={financeCurrent.from + " — " + financeCurrent.to}
                        sourceData={{
                          expenses: isOzon ? ozonBreakdown?.expenses : finance.expenses,
                          items: isOzon ? ozonBreakdown?.articles : comparison.rows,
                        }}
                        small
                      >
                        {isOzon ? (
                          <OzonExpenseDetails
                            breakdown={ozonBreakdown}
                            previous={shopFinance?.current.days.length === 30 ? previousOzonReports[s.id] : undefined}
                            from={financePrevious.from}
                            to={financePrevious.to}
                            comparisonTitle={financeComparisonTitle}
                          />
                        ) : <>
                        <div className="expenses-total">
                          <FinanceValue value={finance.expenses} />
                          {change(finance.expenses, financeBaseline([s], "expenses")) !== null && <Change value={finance.expenses} previous={financeBaseline([s], "expenses")} inverse title={financeComparisonTitle} />}
                        </div>
                        {comparison.rows.map(({ key, title: label, amount: value, previous }) => {
                          const share = comparison.breakdownTotal > 0 ? value / comparison.breakdownTotal * 100 : null;
                          return (
                            <div className="expense-item" key={key}>
                              <div className="expense-line">
                                <span>{label}</span>
                                <span className="expense-amount">
                                  <FinanceValue value={value} />
                                  {change(value, previous) !== null && <Change value={value} previous={previous} inverse title={financeComparisonTitle} />}
                                  {share !== null && <small>
                                    Доля в расшифровке{" "}
                                    {share.toLocaleString("ru-RU", {
                                          maximumFractionDigits: 1,
                                        }) + "%"}
                                  </small>}
                                </span>
                              </div>
                              {share !== null && <div className="expense-progress">
                                <span style={{ width: Math.max(0, Math.min(100, share)) + "%", background: platformColor(s.marketplace) }} />
                              </div>}
                              {label === "Логистика" && <p className="store-finance-note">Разбивка доставок, отмен и возвратов пока не загружена.</p>}
                            </div>
                          );
                        })}
                        </>}
                      </Block>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        </>
      )}
      {topVisible && (
        <button
          className="dashboard-back-top"
          style={{ right: controlRight }}
          aria-label="Вернуться в начало страницы"
          onClick={() => {
            root.current?.focus({ preventScroll: true });
            window.scrollTo({
              top: 0,
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)")
                .matches
                ? "instant"
                : "smooth",
            });
          }}
        >
          <ArrowUp size={22} />
        </button>
      )}
    </div>
  );
}
function OzonExpenseDetails({ breakdown, previous, from, to, comparisonTitle }: {
  breakdown?: OzonExpenseBreakdown;
  previous?: OzonFinanceReport;
  from: string;
  to: string;
  comparisonTitle: string;
}) {
  if (!breakdown) return <p className="store-finance-note">Расшифровка начислений Ozon пока недоступна.</p>;
  const amount = breakdown.expenses;
  const priorDays = calendarDays(from, to).map(date =>
    previous?.dailyDashboard?.find(day => day.date === date)?.expenseBreakdown);
  const previousExpense = completeSum(priorDays.map(day => day?.complete ? day.expenses : null));
  return <>
    <div className="expenses-total">
      <FinanceValue value={amount} />
      {breakdown.complete && change(amount, previousExpense) !== null && <Change value={amount} previous={previousExpense} inverse title={comparisonTitle} />}
      {!breakdown.complete && amount !== null && <small>По подтверждённым начислениям</small>}
    </div>
    {breakdown.articles.map(article => {
      const prior = completeSum(priorDays.map(day =>
        !day?.complete ? null : day.articles.find(entry => entry.key === article.key)?.amount ?? 0));
      const share = amount !== null && amount > 0 ? article.amount / amount * 100 : null;
      return <details className="expense-item ozon-expense-article" key={article.key}>
        <summary className="ozon-expense-summary">
          <span className="expense-line">
          <span className="ozon-expense-label"><ChevronDown size={14} aria-hidden="true" />{article.label}</span>
          <span className="expense-amount">
            <FinanceValue value={article.amount} />
            {breakdown.complete && change(article.amount, prior) !== null && <Change value={article.amount} previous={prior} inverse title={comparisonTitle} />}
            {share !== null && <small>Доля подтверждённых статей {share.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}%</small>}
          </span>
          </span>
          {share !== null && share > 0 && <span className="expense-progress">
            <span style={{ width: Math.min(100, share) + "%", background: platformColor("ozon") }} />
          </span>}
        </summary>
        <ul className="ozon-expense-items">
          {article.details.map(item => <li key={item.label}><span>{item.label}</span><FinanceValue value={item.amount} /></li>)}
        </ul>
      </details>;
    })}
    {!breakdown.complete && <p className="store-finance-note">Для полного итога нужна сверка начислений Ozon.</p>}
    {breakdown.complete && amount === 0 && !breakdown.articles.length && <p className="store-finance-note">За этот период расходов нет.</p>}
  </>;
}

function StoreBalanceSummary({ result }: { result: ReturnType<typeof shopExpenseComparison> }) {
  if (result.revenue === null || result.expenses === null) {
    return <p className="store-finance-note">Для сравнения нужны выручка и расходы за одни и те же дни.</p>;
  }
  const difference = sumAmounts([result.revenue, -result.expenses]);
  const share = result.revenue > 0 ? result.expenses / result.revenue * 100 : null;
  return <div className="store-balance-summary">
    <dl>
      <div><dt>Выручка после возвратов</dt><dd>{money(result.revenue)}</dd></div>
      <div><dt>Всего расходов площадки</dt><dd>{money(result.expenses)}</dd></div>
    </dl>
    <strong className={difference < 0 ? "store-balance-deficit" : undefined}>
      {difference < 0 ? "Расходы выше выручки на " + money(-difference) : "Разница после расходов площадки " + money(difference)}
    </strong>
    <small>До учёта себестоимости и собственных расходов · {result.days} из {result.totalDays} дн.
      {share !== null && " · расходы " + share.toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + "% от выручки"}
    </small>
  </div>;
}

function Waterfall({ finance, name, isOzon, breakdown }: {
  finance: Finance; name: string; isOzon: boolean; breakdown?: OzonExpenseBreakdown;
}) {
  const rows: [string, number | null][] = [
    ["Выручка", finance.revenue], ["Себестоимость", finance.cost],
    ["Расходы", isOzon ? breakdown?.expenses ?? null : finance.expenses],
    ["Реклама", isOzon ? breakdown?.ads ?? null : finance.ads],
    [isOzon ? "Услуги FBO" : "Доп. расходы", isOzon ? breakdown?.fbo ?? null : finance.extra],
    ["Маржа", finance.margin],
  ];
  const bars = storeFinanceBars(rows.map(([, value]) => value));
  const low = Math.min(0, ...bars.map(bar => bar.to));
  const high = Math.max(0, ...bars.map(bar => bar.to));
  const span = high - low || 1;
  const largest = Math.max(1, Math.abs(low), high);
  const y = (value: number) => 190 - (value - low) / span * 150;
  const incomplete = bars.some(bar => bar.value === null);
  return <>
    <p className="store-finance-note">{incomplete
      ? isOzon && breakdown && !breakdown.complete
        ? "Расшифровка начислений неполная. Показаны подтверждённые суммы."
        : "Расчёт прибыли не завершён. Показаны только известные суммы."
      : "Показаны отдельные финансовые показатели."}</p>
    <div className="store-finance-chart">
      <ul className="store-finance-mobile-bars" aria-label={"Финансовые показатели магазина " + name}>
        {rows.map(([label, value], index) => <li key={label}>
          <div><span>{label}</span><strong>{money(value)}</strong></div>
          <div className="store-finance-mobile-track" aria-hidden="true">
            {value !== null && <span className={index === 0 ? "is-revenue" : ""} style={{ width: Math.abs(value) / largest * 100 + "%" }} />}
          </div>
        </li>)}
      </ul>
      <svg className="waterfall" viewBox="0 0 640 245" role="img" aria-label={"Финансовые показатели магазина " + name}>
        <title>Известные суммы показаны отдельными столбцами. Прочерк — данные не загружены.</title>
        {(high === low ? [0] : [0, 1, 2]).map(index => {
          const tick = low + span * index / 2;
          return <g key={index}>
            <line x1={72} x2={633} y1={y(tick)} y2={y(tick)} className="grid-line" />
            <text x={66} y={y(tick) + 4} textAnchor="end" className="waterfall-axis">{quantity(tick)}</text>
          </g>;
        })}
        {rows.map(([label], index) => {
          const bar = bars[index], x = [118, 215, 308, 401, 494, 587][index];
          const lines = label === "Себестоимость" ? ["Себесто-", "имость"] : label === "Доп. расходы" ? ["Доп.", "расходы"] : [label];
          return <g key={label}>
            <title>{label}: {bar.value === null ? "данные не загружены" : money(bar.value)}</title>
            {bar.value !== null && <rect x={x - 24} y={Math.min(y(0), y(bar.to))} width={48} height={Math.abs(y(0) - y(bar.to))} rx={4} fill={index === 0 ? "#2f7a6a" : index === 5 ? "#83af99" : "#c4d9cd"} />}
            <text x={x} y={bar.value === null ? y(0) - 8 : bar.to < 0 ? y(bar.to) + 15 : y(bar.to) - 8} textAnchor="middle" className="waterfall-value">{bar.value === null ? "—" : money(bar.value)}</text>
            {lines.map((line, row) => <text key={line} x={x} y={214 + row * 14} textAnchor="middle" className="waterfall-label">{line}</text>)}
          </g>;
        })}
      </svg>
    </div>
  </>;
}
