import { FinanceWaterfall } from "@/components/FinanceWaterfall";
import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useSearch } from "wouter";
import { ArrowUp, ChevronDown, CircleAlert, ClipboardPen, Sparkles } from "lucide-react";
import {
  getMarketplaceStores,
  type MarketplaceStore,
  type OzonFinanceReport,
  type OzonExpenseBreakdown,
} from "@/lib/marketplace-api";
import { workspaceRequest as request } from "@/lib/collaboration-api";
import { formatExactMoney, formatMoscowDateTime } from "@/lib/format";
import { getDashboardWindow } from "@/lib/dashboard-api";
import { reportReference, type ReportPath } from "@/lib/report-reference";
import SourceCoverage from "@/components/SourceCoverage";
import { useInvitationCount } from "@/components/InvitationInbox";
import SalesDetails from "./SalesDetails";
import SalesAttention from "./SalesAttention";
import {completedFinanceWindows,financeComparisonBaseline} from '@/lib/finance-comparison';
import {alignedFinanceResult,companyExpensePeriod,financeMarginComparison,financeMarginForRange,financeMetric,shopExpenseComparison,shopRevenueAndSpend,sumAmounts,type FinanceOverview,type Range} from '@/lib/finance-overview';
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
  moscowDate,
  marketplaceCardMetric,
  money,
  quantity,
  type BlockContext,
  type DashboardMetric,
  type DashboardPoint,
  type DashboardStore,
  type DashboardWindow,
} from "@/lib/dashboard-model";
import { captureDashboardBlock } from "@/lib/dashboard-snapshot";
import { commerceContext } from "@/commerce/context";
import { useCollaboration } from "@/components/CollaborationProvider";
import { useAiWorkspace } from "@/components/AiWorkspace";
import DashboardChart, {
  Change,
  type ChartSeries,
} from "@/components/DashboardChart";
import { storeFinanceBars } from "@/lib/store-finance-model";
import { trackFirstReportCoverage, trackSupportAction, useReportSpeed } from "@/lib/support-engagement";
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
function fallbackWindow(today: string, previous: boolean) {
  const to = previous ? new Date(Date.parse(today) - 14 * 86400000).toISOString().slice(0, 10) : today;
  const from = new Date(Date.parse(to) - 13 * 86400000)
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
  completeOn?: string,
): DashboardPoint[] {
  return dates.map(
    (date) =>
      Object.fromEntries([
        ["date", date],
        ...keys.map((key) => [
          key,
          dailyMetricSum(stores,window,date,key,partial && date !== completeOn),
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
  finance,
  partial=false,
}: {
  stores: MarketplaceStore[];
  finance?: FinanceOverview;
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
  );
  const ids = stores.map(store => store.id);
  const result = financeMarginForRange(finance, ids, window, "current");
  const prior = previous ? financeMarginForRange(finance, ids, previous, "previous") : null;
  const marginToday = today ? financeMarginForRange(finance, ids, { from: today, to: today }, "current") : null;
  return (
    <div className="commerce-summary">
      {[
        [kind, kind === "orders" ? "Заказано" : "Выкуплено"],
        [kind === "orders" ? "orderAmount" : "boughtAmount", "Сумма"],
      ].map(([key, label]) => {
        const metric = key as DashboardMetric,
          amount = key.includes("Amount"),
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
                <span>Сегодня, МСК</span>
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
      {finance && <div className="commerce-metric">
        <span className="metric-caption">Маржа</span>
        <div className="metric-periods">
          <div>
            <span>{result?.days ?? 0} дн.</span>
            <span><strong>{money(result?.margin ?? null)}</strong>{" "}
              {result?.complete && prior?.complete && result.days === prior.days && (result.cost === null) === (prior.cost === null) &&
                <Change value={result.margin} previous={prior.margin} />}
            </span>
          </div>
          <div><span>Сегодня</span><strong>{money(marginToday?.margin ?? null)}</strong></div>
        </div>
        {result?.margin != null && result.cost === null && <small className="cost-warning"><CostCoverage result={result} /></small>}
      </div>}
    </div>
  );
}
const DashboardReference = createContext((block: string) => reportReference("/", { block }));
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
  headerLinks,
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
  headerLinks?: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null),
    { createTask, canCreate, workspace } = useCollaboration(),
    ai = useAiWorkspace(),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const reference = useContext(DashboardReference);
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
  const provenance = sourceData as { sourceUpdatedAt?: string; coverage?: Array<{ excluded: unknown[] }> } | null;
  const context: BlockContext = {
    section: title,
    stores: storeText,
    period,
    storeIds: stores.map((s) => String(s.id)),
    sourceUpdatedAt: provenance?.sourceUpdatedAt,
    partial: provenance?.coverage?.some(item => item.excluded.length > 0),
    reference: reference(id),
  };
  async function task(opener: HTMLButtonElement) {
    if (!ref.current) return;
    setError("");
    setBusy(true);
    try {
      const image = await captureDashboardBlock(ref.current);
      createTask({ ...context, image }, opener);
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
          {headerLinks}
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
                  onClick={event => void task(event.currentTarget)}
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
                      dashboardAiContext({
                        ...context,
                        sectionId: window.location.pathname === "/sales" ? "analytics" : "dashboard",
                        at: new Date().toISOString(),
                        definitions:
                          "Пропущенные значения обозначены null. Это отсутствие данных, а не нулевые показатели.",
                      }, sourceData),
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
function dashboardAiContext(source: Record<string, unknown>, data: unknown) {
  const json = JSON.stringify({ ...source, data });
  return json.length <= 20_000 ? json : commerceContext(source, data);
}

export default function DashboardPage({ storeId, view = "dashboard", embedded = false }: {
  storeId?: string;
  view?: "dashboard" | "sales" | "funnel";
  embedded?: boolean;
} = {}) {
  const search = useSearch(),
    initial = new URLSearchParams(search);
  const pinnedFrom = initial.get("from") ?? "";
  const pinnedTo = initial.get("to") ?? "";
  const pinned = /^\d{4}-\d{2}-\d{2}$/.test(pinnedFrom) && /^\d{4}-\d{2}-\d{2}$/.test(pinnedTo);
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
    [financeRefreshing, setFinanceRefreshing] = useState(false),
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
          if (!initial.has("block") && !storeId && store && !result.stores.some((s) => String(s.id) === store))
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
      setPeriod(params.get("period") === "previous" ? "previous" : "current");
      if (!storeId) {
        setPlatform(view === "funnel" ? "wildberries" : params.get("platform") ?? "all");
        setStore(params.get("store") ?? "");
      }
      const timer = window.setTimeout(
        () =>
          document
            .getElementById(params.get("block") ?? "")
            ?.scrollIntoView({ block: "start", behavior: "smooth" }),
        100,
      );
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [search, storeId, view, loading]);
  const available = stores.filter(
      (s) => platform === "all" || s.marketplace === platform,
    ),
    selected = available.filter((s) => !store || String(s.id) === store),
    platforms = [...new Set(selected.map((s) => s.marketplace))];
  const today = moscowDate(),
    { current: financeCurrent, previous: financePrevious } = completedFinanceWindows(today),
    chosen = windows[period] ?? fallbackWindow(today, period === "previous"),
    previous = period === "current" ? windows.previous : undefined,
    dates = calendarDays(chosen.from, chosen.to);
  const wbStores = selected.filter((item) => item.marketplace === "wildberries");
  const currentWindow = windows[period];
  const invitations = useInvitationCount();
  const [firstReportDismissed, setFirstReportDismissed] = useState(false);
  const firstMarketplace = localStorage.getItem("navigator-first-marketplace") === "wb" ? "wb" : "ozon";
  const firstReportPending = localStorage.getItem("navigator-first-report-pending") === "1";
  const linkToBlock = (block: string) => {
    const pathname: ReportPath = storeId ? `/dashboard/${storeId}` : view === "sales" ? "/sales" : view === "funnel" ? "/promotion/funnel" : "/";
    const range = windows.current ?? (pinned ? { from: pinnedFrom, to: pinnedTo } : fallbackWindow(today, false));
    return reportReference(pathname, { block, store, platform, period, from: range.from, to: range.to });
  };
  const recordedReport = useRef(false);
  const hasOrderHistory = currentWindow?.stores.some(entry =>
    entry.data?.daily.some(point => point.orders != null)) ?? false;
  useReportSpeed(view === "dashboard" ? "dashboard" : "sales",
    [view, storeId, store, platform, period].join(":"),
    !embedded && view !== "funnel" && hasOrderHistory,
    selected.length > 0 && selected.every(item => currentWindow?.syncByStore?.[item.id]?.stale === false));
  useEffect(() => {
    if (view !== "dashboard" || !hasOrderHistory || recordedReport.current) return;
    recordedReport.current = true;
    trackSupportAction("first-report");
  }, [view, hasOrderHistory]);
  const coverage = selected.map((item) => {
    const data = currentWindow?.stores.find((entry) => entry.id === item.id)?.data;
    const byDate = new Map(data?.daily.map((point) => [point.date, point]));
    const missing = dates.filter(date => byDate.get(date)?.orders == null);
    const buyoutDays = dates.filter(date => byDate.get(date)?.bought != null).length;
    const funnelDays = dates.filter(date => {
      const point = byDate.get(date);
      return point?.views != null && point.carts != null && point.orders != null;
    }).length;
    const sync = currentWindow?.syncByStore?.[item.id];
    const retry = sync?.stale && missing.length && sync.state !== "blocked" ? Date.parse(sync.nextAttemptAt) : NaN;
    return { item, missing, retry, buyoutDays, funnelDays, through: dates[missing.length ? dates.indexOf(missing[0]) - 1 : dates.length - 1] };
  });
  const coverageDates = coverage.map((entry) => entry.through).filter(Boolean).sort();
  const fullThrough = coverageDates.length === coverage.length ? coverageDates[0] : undefined;
  const firstReportStore = coverage.find(({ missing }) => missing.length < dates.length)?.item ?? selected[0] ?? stores[0];
  const firstReportOrders = firstReportPending ? marketplaceCardMetric(selected, currentWindow, "orders").value : null;
  const firstReportComplete = coverage.length > 0 && coverage.every(({ missing }) => missing.length === 0) && firstReportOrders !== null;
  const firstReportState = firstReportComplete ? firstReportOrders === 0 ? "empty" : "complete" : hasOrderHistory ? "partial" : "waiting";
  const trackedCoverage = useRef(new Set<string>());
  useEffect(() => {
    if (view !== "dashboard" || embedded || !firstReportPending || !selected.length || loading) return;
    const market = selected.every(item => item.marketplace === selected[0].marketplace) ? selected[0].marketplace : "all";
    const key = market + ":" + firstReportState;
    if (trackedCoverage.current.has(key)) return;
    trackedCoverage.current.add(key);
    trackFirstReportCoverage(market, firstReportState);
  }, [view, embedded, firstReportPending, selected, loading, firstReportState]);
  const nextRetry = Math.min(...coverage.map(entry => entry.retry).filter(time => time > Date.now()));
  const storeName = selected[0]?.storeName;
  const storeHref = (item: MarketplaceStore, block: string) => "/dashboard/" + item.id + "?" + new URLSearchParams({
    period, returnPlatform: platform, returnStore: store, returnBlock: block,
  });
  useEffect(() => {
    let active = true;
    setLoading(true);
    setWindows({});
    const refresh = () => { void Promise.allSettled([
      getDashboardWindow("current", platform, store, view, pinned ? { from: pinnedFrom, to: pinnedTo } : undefined),
      getDashboardWindow("previous", platform, store, view, pinned ? { from: pinnedFrom, to: pinnedTo } : undefined),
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
    const midnight = Date.parse(moscowDate() + "T00:00:00+03:00") + 86400000;
    const midnightTimer = window.setTimeout(refresh, Math.max(0, midnight - Date.now()));
    const refreshVisible = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearTimeout(midnightTimer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [platform, store, view, pinned, pinnedFrom, pinnedTo]);
  useEffect(() => {
    setFinanceOverview(undefined);
    setOzonReports({});
    setPreviousOzonReports({});
    setFinanceErrors([]);
    setFinanceRefreshing(false);
    if (!canFinance || !stores.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const detailedStores = new Set<number>();
    const detailedRequests = new Set<number>();
    const ozon = selected.filter(s => s.marketplace === 'ozon');
    const filter = storeId ?? store;
    const query = new URLSearchParams({ marketplace: platform, ...(filter ? { storeId: filter } : {}) });
    let overviewPending = false;
    const refreshDetails = async (id: number) => {
      if (signal.aborted || document.hidden || detailedRequests.has(id)) return;
      detailedRequests.add(id);
      try {
        const [current, previous] = await Promise.allSettled([financeCurrent, financePrevious].map(range =>
          request<OzonFinanceReport>('/api/marketplace/finance/ozon?' + new URLSearchParams({ ...range, storeId: String(id) }), { signal })));
        if (signal.aborted) return;
        if (current.status === 'fulfilled') setOzonReports(saved => ({ ...saved, [id]: current.value }));
        if (previous.status === 'fulfilled') setPreviousOzonReports(saved => ({ ...saved, [id]: previous.value }));
      } finally { detailedRequests.delete(id); }
    };
    const refreshFinance = async () => {
      if (signal.aborted || document.hidden || overviewPending) return;
      overviewPending = true;
      setFinanceRefreshing(true);
      detailedStores.forEach(id => void refreshDetails(id));
      try {
        const value = await request<FinanceOverview>("/api/marketplace/finance/overview?" + query, { signal });
        if (signal.aborted) return;
        setFinanceOverview(value);
        setFinanceErrors(value.shops.flatMap(shop => shop.current.detail
          ? [platformName(shop.marketplace) + " · " + shop.name + ". " + shop.current.detail] : []));
      } catch (error) {
        if (!signal.aborted) setFinanceErrors([error instanceof Error ? error.message : "Не удалось получить сводку по финансам."]);
      } finally {
        overviewPending = false;
        if (!signal.aborted) setFinanceRefreshing(false);
      }
    };
    const observed = new Map<Element, number>();
    for (const shop of ozon) {
      for (const kind of ["revenue", "expenses"]) {
        const element = document.getElementById(`store-${shop.id}-${kind}`);
        if (element) observed.set(element, shop.id);
      }
    }
    const visiblePanels = new Set<Element>();
    const observer = typeof IntersectionObserver === "function" ? new IntersectionObserver(entries => {
      const wasVisible = new Set(detailedStores);
      for (const entry of entries) {
        if (entry.isIntersecting) visiblePanels.add(entry.target);
        else visiblePanels.delete(entry.target);
      }
      detailedStores.clear();
      for (const panel of visiblePanels) {
        const id = observed.get(panel);
        if (id === undefined) continue;
        detailedStores.add(id);
        if (!wasVisible.has(id)) void refreshDetails(id);
      }
    }, { rootMargin: "420px 0px" }) : undefined;
    if (observer) observed.forEach((_, element) => observer.observe(element));
    else ozon.forEach(shop => detailedStores.add(shop.id));
    const onVisibility = () => { if (!document.hidden) void refreshFinance(); };
    void refreshFinance();
    const timer = window.setInterval(() => void refreshFinance(), 30_000);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      controller.abort();
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
    };
  }, [canFinance, stores, platform, store, storeId, today]);
  const companyExtra = companyExpensePeriod(financeOverview, "current");
  const extra = companyExtra?.total ?? null;
  const previousExtra = companyExpensePeriod(financeOverview, "previous");
  const financeUpdated = financeOverview?.shops.map(shop => shop.current.sync?.updatedAt)
    .filter((value): value is string => !!value).sort()[0];
  const marginFor = (own: MarketplaceStore[]) => financeOverview
    ? alignedFinanceResult({ ...financeOverview, shops: financeOverview.shops.filter(shop => own.some(store => store.id === shop.id)) })
    : null;
  const totalMargin = marginFor(selected);
  const compareMargin = (own: MarketplaceStore[]) => financeOverview
    ? financeMarginComparison({ ...financeOverview, shops: financeOverview.shops.filter(shop => own.some(store => store.id === shop.id)) })
    : null;
  const marginChange = compareMargin(selected);
  const financeLink = (section: string, marketplace: string, storeId: string) => "/finance?" +
    new URLSearchParams({ section, platform: marketplace, store: storeId, ...financeCurrent });
  const finances = useMemo(
    () =>
      Object.fromEntries(
        selected.map((s) => {
          const result = blankFinance();
          const shop = financeOverview?.shops.find(item => item.id === s.id);
          if (shop && financeOverview) {
            const data = { ...financeOverview, shops: [shop] };
            for (const key of ["revenue", "expenses"] as const) result[key] = financeMetric(data, key).current;
            const balance = alignedFinanceResult(data);
            result.cost = balance.knownCost;
            result.margin = balance.margin;
            result.profitability = balance.profitability;
            result.ads = shopExpenseComparison(financeOverview, shop).rows.find(row => row.key === "ads")?.amount ?? null;
          }
          if (s.marketplace === "ozon") result.ads = ozonReports[s.id]?.expenseBreakdown?.ads ?? result.ads;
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
      result.ads = shopExpenseComparison(financeOverview, shop).rows.find(row => row.key === "ads")?.previous ?? null;
    }
    const currentReport = ozonReports[store.id];
    const pastReport = previousOzonReports[store.id];
    if (store.marketplace === "ozon" && currentReport?.from === financeCurrent.from && currentReport.to === financeCurrent.to &&
      pastReport?.from === financePrevious.from && pastReport.to === financePrevious.to &&
      currentReport.expenseBreakdown?.complete && pastReport.expenseBreakdown?.complete) {
      result.ads = pastReport.expenseBreakdown.ads;
    }
    return [store.id,result];
  })) as Record<number,Finance>;
  const financeBaseline=(own:MarketplaceStore[],key:FinanceKey)=>financeComparisonBaseline(own,finances,previousFinances,key);
  const financeComparisonTitle=`Сравнение с ${dateLabel(financePrevious.from)} — ${dateLabel(financePrevious.to)} по тем же магазинам и соответствующим дням.`;
  const financePeriodTitle = `${dateLabel(financeCurrent.from)} — ${dateLabel(financeCurrent.to)} · 30 дн.`;
  const totals = Object.fromEntries(
    metricLabels.map(([key]) => [
      key,
      key === "extra"
        ? extra
        : key === "margin" || key === "profitability"
          ? totalMargin?.[key] ?? null
        : completeSum(selected.map((s) => finances[s.id]?.[key]).filter(v=>typeof v==='number' && Number.isFinite(v))),
    ]),
  ) as Finance;
  useEffect(() => {
    ai.setAnalytics(
      dashboardAiContext({
        section: heading,
        stores: selected.map((s) => s.storeName).join(", "),
        storeIds: selected.map((s) => String(s.id)),
        sectionId: view === "sales" ? "analytics" : view === "funnel" ? "funnel" : "dashboard",
        period: datesLabel(chosen),
        reference: linkToBlock(view === "funnel" ? "funnel-chart" : "orders-chart"),
        sourceUpdatedAt: selected.map(item => chosen.syncByStore?.[item.id]?.updatedAt)
          .filter((value): value is string => Boolean(value)).sort()[0],
        coverage: keys.map(key=>({metric:key,excluded:metricCoverage(selected,chosen,key).excluded})),
        finances: canFinance ? totals : undefined,
        missingValues: "null означает отсутствие данных",
      }, chosen.stores.filter(item => selected.some(shop => shop.id === item.id))),
    );
  }, [windows, period, platform, store, financeOverview, ozonReports, extra, canFinance, heading]);
  useEffect(() => {
    const scrollArea = root.current?.closest("main");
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
      setTopVisible(Math.max(window.scrollY, scrollArea?.scrollTop ?? 0) > 300);
      setFixed((anchor.current?.getBoundingClientRect().top ?? 0) < 12);
      setControlRight(
        Math.max(
          12,
          window.innerWidth -
            (root.current?.getBoundingClientRect().right ?? window.innerWidth),
        ),
      );
    };
    scrollArea?.addEventListener("scroll", update, { passive: true });
    window.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    const observer = new ResizeObserver(update);
    if (root.current) observer.observe(root.current);
    update();
    return () => {
      scrollArea?.removeEventListener("scroll", update);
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
    const coveredDates = dashboardDatePrefix(own, chosen, dates, metrics);
    return {
      coveredDates,
      chartWindow: limitDashboardWindow(chosen, coveredDates),
      chartPrevious: previous && limitDashboardWindow(previous, calendarDays(previous.from, previous.to).slice(0, coveredDates.length)),
    };
  }
  const buyoutPeriods = chartPeriods(wbStores, ["bought"]);
  const funnelPeriods = chartPeriods(wbStores, ["views", "carts", "orders", "bought"]);
  function chart(
    kind: "orders" | "bought" | "funnel",
    own: MarketplaceStore[],
    id: string,
    aggregate: boolean,
    visible: ReturnType<typeof chartPeriods>,
  ) {
    const { coveredDates, chartWindow, chartPrevious } = visible;
    const coverageMetrics = groupMetrics(kind);
    const coherent = aggregate && kind !== "orders";
    const currentOwn=coherent?chartCoverage(own,chartWindow,coverageMetrics).included:own;
    const previousOwn=coherent?chartCoverage(own,chartPrevious,coverageMetrics).included:own;
    const sameGroup=!coherent||currentOwn.length>0&&currentOwn.map(s=>s.id).sort().join(',')===previousOwn.map(s=>s.id).sort().join(',');
    const currentPoints = dayPoints(currentOwn, chosen, dates, !coherent, aggregate ? today : undefined),
      previousDates = chartPrevious
        ? calendarDays(chartPrevious.from, chartPrevious.to)
        : [],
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
    const comparable=(key:DashboardMetric,index:number)=>!!previousDates[index]&&sameGroup&&sameMetricCohort(currentOwn,chartWindow,chartPrevious,key,true)&&(coherent||sameDailyMetricCohort(own,chartWindow,chartPrevious,dates[index],previousDates[index],key));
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
    const coverageForDate = (day: string) => {
      const present = new Set(own.filter(store => {
        const point = chosen.stores.find(item => item.id === store.id)?.data.daily.find(item => item.date === day);
        return metrics.every(metric => typeof point?.[metric] === "number");
      }).map(store => store.id));
      const missing = own.filter(store => !present.has(store.id));
      return !own.length ? null : "Данные по " + present.size + " из " + own.length + " магазинов." +
        (missing.length ? " Ожидаем: " + missing.map(store => platformName(store.marketplace) + " · " + store.storeName).join(", ") + "." : "");
    };
    const coverageLabels = { orders: 'Заказы', orderAmount: 'Сумма заказов', bought: 'Выкупы',
      boughtAmount: 'Сумма выкупов', views: 'Переходы', carts: 'Корзина' };
    const gapByStore = own.map(store => {
      const points = new Map(chosen.stores.find(item => item.id === store.id)?.data.daily.map(day => [day.date, day]));
      return { store, gaps: metrics.map(metric => ({
        metric,
        days: dates.filter(day => typeof points.get(day)?.[metric] !== 'number'),
      })) };
    }).filter(item => item.gaps.some(gap => gap.days.length > 0));
    return (
      <>
      <p className="dashboard-coverage" role="note">
        {datesLabel(chosen)} · МСК
        {coveredDates.length === 0 ? " · Полных дней пока нет"
          : coveredDates.length < dates.length ? " · Данные по " + dateLabel(chartWindow.to) + ", последние дни ещё загружаются" : " · " + dates.length + " дн."}
      </p>
      {kind === "orders" && !loading && !!own.length && <p className="card-sub">Завершённых сопоставимых дней · {
        dates.filter((date, index) => date < today && metrics.every(metric => comparable(metric, index))).length
      }. Точка за сегодня может измениться до полуночи по Москве.</p>}
      {!loading && <CoverageNotice stores={own} window={chartWindow} metrics={coherent?coverageMetrics:metrics} previous={chartPrevious} coherent={coherent} />}
      {!loading && dates.includes(today) && gapByStore.some(item => item.gaps.some(gap => gap.days.includes(today))) &&
        <p className="card-sub">Сегодня по Москве. {coverageForDate(today)}</p>}
      {!loading && gapByStore.map(({store, gaps}) => <SourceCoverage key={store.id} store={store.id} sync={chosen.syncByStore?.[store.id]}
        problem={gaps.flatMap(({metric}) => chosen.stores.find(item => item.id === store.id)?.data.reasons?.[metric] ?? [])[0]}
        covered={dates.length - new Set(gaps.flatMap(gap => gap.days)).size} total={dates.length} />)}
      {!loading && gapByStore.length > 0 && <details className="store-finance-details">
        <summary>Покрытие графика по магазинам</summary>
        {gapByStore.map(({ store, gaps }) => <div key={store.id}>
          <p><strong>{platformName(store.marketplace)} · {store.storeName}</strong></p>
          {gaps.map(({metric, days}) => <p className="card-sub" key={metric}>
            {coverageLabels[metric as keyof typeof coverageLabels] ?? metric} · {dates.length - days.length} из {dates.length} дн.
            {days.length ? " · отсутствуют " + days.map(dateLabel).join(", ") : ""}
          </p>)}
          <Link className="btn btn-outline btn-sm" href={"/settings/integrations?storeId=" + store.id}>Состояние источников магазина →</Link>
        </div>)}
        {metrics.map(metric => <p className="card-sub" key={metric}>
          {coverageLabels[metric as keyof typeof coverageLabels] ?? metric} · сравнимых дней {dates.filter((_, index) => comparable(metric, index)).length} из {dates.length}.
        </p>)}
      </details>}
      <DashboardChart
        title={label}
        dates={dates}
        series={
          kind === "funnel" && aggregate
            ? series.filter((s) => !s.previous)
            : series
        }
        current={currentPoints}
        currentDay={today}
        metricNotes={dates.map(coverageForDate)}
        orderEventScope={kind === "orders" && view !== "funnel" ? {
          source: view === "sales" ? "sales" : "dashboard", from: chosen.from, to: chosen.to,
          platform: own.length > 0 && own.every(shop => shop.marketplace === own[0].marketplace) ? own[0].marketplace : "all",
          store: own.length === 1 ? String(own[0].id) : "",
        } : undefined}
        priorToRange={previousPoints.at(-1)}
        priorDayComparable={(metric, index) => index > 0
          ? sameDailyMetricCohort(own, chosen, chosen, dates[index], dates[index - 1], metric)
          : Boolean(previousDates.at(-1) && Date.parse(dates[0]) - Date.parse(previousDates.at(-1)!) === 86_400_000 &&
            sameDailyMetricCohort(own, chosen, chartPrevious, dates[0], previousDates.at(-1)!, metric))}
        dayReportHref={kind === "orders" ? (day: string) => "/sales/report/orders?" + new URLSearchParams({
          from: day, to: day, origin: "orders-chart", platform: own.length > 0 && own.every(shop => shop.marketplace === own[0].marketplace) ? own[0].marketplace : "all",
          ...(own.length === 1 ? { store: String(own[0].id) } : {}),
        }) : undefined}
        previous={previousPoints.map((p,index)=>Object.fromEntries(Object.entries(p).map(([key,value])=>[key,key==='date'||comparable(key as DashboardMetric,index)?value:null])) as DashboardPoint)}
        unit={kind === "funnel" ? "count" : unit}
        bar={kind === "bought" || (aggregate && kind === "orders")}
        height={view === "funnel" ? 126 : undefined}
        emptyMessage={kind !== "orders" ? undefined
          : storesLoaded && stores.length === 0 ? "Магазины ещё не подключены"
            : errors.length && !hasOrderHistory ? "Не удалось загрузить заказы"
              : "Ждём данные по заказам"}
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
      <div className="platform-funnel-legend matched-funnel-metrics">
        {(
          [
            ["views", "Переходы"],
            ["carts", "Корзина"],
            ["orders", "Заказали"],
            ["bought", "Выкупили"],
          ] as const
        ).map(([key, label]) => {
          const period = platformPeriodMetric(own, chartWindow, key, true);
          const previousStep = ({ carts: ["views", "корзины / переходы"], orders: ["carts", "заказы / корзины"],
            bought: ["orders", "выкупы / заказы"] } as const)[key as "carts" | "orders" | "bought"];
          const denominator = previousStep ? platformPeriodMetric(own, chartWindow, previousStep[0], true) : null;
          const cohort = key === "bought" ? own.map(store => chartWindow.stores.find(item => item.id === store.id)?.data.orderCohort) : [];
          const cohortOrders = completeSum(cohort.map(item => item?.orders));
          const cohortBought = completeSum(cohort.map(item => item?.bought));
          const conversion = key === "bought"
            ? cohortOrders != null && cohortOrders > 0 && cohortBought != null ? cohortBought / cohortOrders * 100 : null
            : period.value != null && !period.partial && denominator?.value != null && !denominator.partial && denominator.value > 0
              ? period.value / denominator.value * 100 : null;
          return (
          <span className="legend-item" key={key}>
            <span className={"stage-dot " + key} />
            {label}
            {[...new Set(selectedStores.map(store=>chartWindow.stores.find(item=>item.id===store.id)?.data.reasons?.[key]).filter((reason):reason is string=>!!reason&&/Требуется Premium/.test(reason)))].map(reason=><small key={reason} className="card-sub" style={{display:'block'}}>{key==='views'?'Просмотры':label} — {reason.replace('Требуется','требуется')}</small>)}
            {previousStep && <small className="card-sub" style={{display:'block'}}>
              {key === "bought" ? conversion == null
                ? cohortOrders === 0 ? "Доля выкупа · в выбранный период заказов не было"
                  : "Доля выкупа · ждём отчёт по датам исходных заказов"
                : quantity(conversion) + "% выкупа по датам исходных заказов"
                : conversion === null ? "Конверсия недоступна" : quantity(conversion) + "% · " + previousStep[1]}
            </small>}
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
    sourceUpdatedAt: own.map(item => chosen.syncByStore?.[item.id]?.updatedAt)
      .filter((value): value is string => Boolean(value)).sort()[0],
    coverage: keys.map(key=>({metric:key,excluded:metricCoverage(own,chosen,key).excluded})),
  });
  if (embedded) return <div className="prototype-dashboard">
    <h2>Воронка ВБ</h2>
    {loading ? <p role="status">Загружаем воронку…</p> : wbStores.length ? <>
      {funnelMetrics(wbStores, funnelPeriods.chartWindow, funnelPeriods.chartPrevious)}
      {chart("funnel", wbStores, "funnel-total", false, funnelPeriods)}
    </> : <p className="card-sub">Данные магазина пока недоступны.</p>}
  </div>;
  return (
    <DashboardReference.Provider value={linkToBlock}><div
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
      {view === "dashboard" && !storeId && storesLoaded && !firstReportDismissed &&
        (invitations > 0 || firstReportPending || !stores.length && (workspace?.role === "owner" || workspace?.role === "admin")) &&
        <section className="card" aria-label="Первый отчёт">
          <h2>Первый отчёт</h2>
          <ol>
            <li>Вход в кабинет подтверждён</li>
            <li>{firstReportStore ? "Подключён магазин · " + firstReportStore.storeName : "Подключите магазин"}</li>
            <li>{firstReportState === "complete" ? "Отчёт с заказами готов" :
              firstReportState === "empty" ? "Заказы за весь период загружены · 0 заказов" :
              firstReportState === "partial" ? "Отчёт с заказами доступен частично" :
              stores.length ? "Заказы ещё загружаются" : "После подключения появится отчёт с заказами"}</li>
          </ol>
          <div className="header-actions">
            {invitations > 0 ? <Link className="btn btn-primary" href="/invitations">Открыть приглашения</Link>
              : !stores.length && (workspace?.role === "owner" || workspace?.role === "admin")
                ? <Link className="btn btn-primary" href={"/settings?section=api&connect=" + firstMarketplace}>Подключить {firstMarketplace === "wb" ? "ВБ" : "Ozon"}</Link>
                : hasOrderHistory ? <Link className="btn btn-primary" href={linkToBlock("orders-chart")}>Открыть отчёт с заказами</Link>
                  : firstReportStore ? <Link className="btn btn-outline" href={"/settings/integrations?storeId=" + firstReportStore.id}>Проверить загрузку</Link>
                    : <Link className="btn btn-outline" href="/team?section=access">Проверить доступ</Link>}
            {(hasOrderHistory || invitations === 0) && <button className="btn btn-outline" type="button" onClick={() => {
              localStorage.removeItem("navigator-first-report-pending");
              setFirstReportDismissed(true);
            }}>Скрыть подсказку</button>}
          </div>
        </section>}
      <header className="page-header">
        <div className="page-title">
          <h1>
            {heading}
          </h1>
          {storeId && <p>{storeName}</p>}
          {storesLoaded && store && !stores.some(item => String(item.id) === store) &&
            <p role="alert">Магазин из ссылки недоступен. Проверьте доступ в разделе «Компания и команда».</p>}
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
                  {datesLabel(windows.current ?? fallbackWindow(today, false))}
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
          <p>{fullThrough ? "Данные по заказам до " + dateLabel(fullThrough) : hasOrderHistory ? "Заказы загружены частично"
            : errors.length > 0 ? "Не удалось загрузить заказы" : "Ждём первую загрузку заказов"}
            {Number.isFinite(nextRetry) && " · Следующая попытка " + formatMoscowDateTime(nextRetry)}</p>
          {!fullThrough && <Link className="btn btn-card-action" href={"/settings/integrations?" + new URLSearchParams({
            kind: "orders", from: chosen.from, to: chosen.to, ...(store ? { storeId: store } : {}),
          })}>Проверить загрузку заказов →</Link>}
          {!fullThrough && hasOrderHistory && selected.some(item => !currentWindow?.stores.some(row => row.id === item.id && row.data.daily.some(day => day.orders != null))) &&
            platforms.map(market => {
              const metric = marketplaceCardMetric(selected.filter(item => item.marketplace === market), currentWindow, "orders");
              return <p className="card-sub" key={market}>{platformName(market)} · {metric.value === null ? "Ждём загрузку" :
                "Подтверждено " + quantity(metric.value) + " шт. · " + metric.days + " из " + metric.expectedDays + " дн."}</p>;
            })}
          <details>
          <summary className="btn btn-card-action">
            <span className="card-details-closed">Подробнее о загрузке данных</span>
            <span className="card-details-open">Свернуть сведения о загрузке</span>
          </summary>
          {coverage.map(({ item, missing, through, retry, buyoutDays, funnelDays }) => <div key={item.id}>
            <p><strong>{platformName(item.marketplace)} · {item.storeName}</strong> · {through ? "Заказы по " + dateLabel(through) : "Начало периода не покрыто"}</p>
            {missing.length > 0 && <p>Неполные дни: {missing.map(dateLabel).join(", ")}</p>}
            {view !== "sales" && <p>Выкупы · {buyoutDays} из {dates.length} дн.
              {item.marketplace === "wildberries" && <> · Воронка · {funnelDays} из {dates.length} дн.</>}
            </p>}
            {retry > Date.now() && <p>Следующая попытка {formatMoscowDateTime(retry)}</p>}
          </div>)}
          {coverage.some(({ missing }) => missing.length > 0) && <p>Время завершения загрузки пока неизвестно.</p>}
          <p className="card-sub">У выкупов и финансов свои источники. Покрытие и причины ожидания указаны в соответствующих карточках.</p>
          {errors.map(error => <p key={error}>{error}</p>)}
          </details>
        </div>}
        {!loading && !selected.length && errors.map(error => <p key={error} role="status">{error}</p>)}
      </header>
      {storeId && storesLoaded && !selected.length && <div className="acc-empty" role="status">Магазин недоступен.</div>}
      {!storeId && !loading && !stores.length && (
        <div className="acc-empty">
          <h3>Начнём с магазина</h3>
          <p>Если вас пригласили в компанию, примите приглашение в кабинете. Для своего магазина сначала добавьте ключ API. После первой загрузки здесь появится график заказов.</p>
          <Link href={"/settings?section=api" + (localStorage.getItem("navigator-first-marketplace") === "wb" ? "&connect=wb"
            : localStorage.getItem("navigator-first-marketplace") === "ozon" ? "&connect=ozon" : "")}
            className="btn btn-card-action">Подключить магазин →</Link>
          <Link href="/invitations" className="btn btn-outline">Проверить приглашения</Link>
        </div>
      )}
      {view === "dashboard" && selected.length > 0 && <SalesAttention dashboard platform={platform} store={store}
        financeAlerts={canFinance ? selected.flatMap(shop => {
          const result = shopExpenseComparison(financeOverview, financeOverview?.shops.find(item => item.id === shop.id));
          if (result.revenue === null || result.expenses === null || result.expenses <= result.revenue) return [];
          return [{ id: shop.id, name: platformName(shop.marketplace) + " · " + shop.storeName,
            amount: sumAmounts([result.expenses, -result.revenue]),
            period: result.days === result.totalDays ? financePeriodTitle : financePeriodTitle + ` · учтено ${result.days} из ${result.totalDays} дней`,
            href: "#store-" + shop.id + "-revenue" }];
        }) : []} />}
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
                finance={financeOverview}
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
                  const ownPeriods = chartPeriods(own, [kind]);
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
                      period={datesLabel(ownPeriods.chartWindow)}
                      sourceData={contextData(own)}
                      marketplace={p}
                      headerUnits={unitControls(id)}
                      headerLinks={view === "dashboard" && !storeId && <div className="dashboard-store-links">{own.map(item => (
                        <Link key={item.id} href={storeHref(item, id)}>Дашборд магазина «{item.storeName}»</Link>
                      ))}</div>}
                      headerSummary={open && <Summary stores={own} partial window={ownPeriods.chartWindow}
                        previous={ownPeriods.chartPrevious} current={windows.current} kind={kind} finance={financeOverview} />}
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
                          {chart(kind, own, id, false, ownPeriods)}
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
        title={view === "sales" ? "Динамика выкупов по датам продажи · ВБ" : "Выкупы по датам продажи · ВБ"}
        stores={wbStores}
        period={datesLabel(buyoutPeriods.chartWindow)}
        sourceData={contextData(wbStores)}
        headerUnits={unitControls("bought-total")}
        headerSummary={<Summary stores={wbStores} partial window={buyoutPeriods.chartWindow} previous={buyoutPeriods.chartPrevious} current={windows.current} kind="bought" finance={financeOverview} />}
      >
        {chart("bought", wbStores, "bought-total", false, buyoutPeriods)}
      </Block>}
      {view !== "sales" && wbStores.length > 0 && <Block
        id="funnel-chart"
        title="Воронка продаж · ВБ"
        stores={wbStores}
        period={datesLabel(funnelPeriods.chartWindow)}
        sourceData={contextData(wbStores)}
      >
        {funnelMetrics(wbStores, funnelPeriods.chartWindow, funnelPeriods.chartPrevious)}
        {chart("funnel", wbStores, "funnel-total", false, funnelPeriods)}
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
            {financeOverview && financeRefreshing && <p className="card-sub" role="status">
              {financeUpdated ? "Данные на " + formatMoscowDateTime(financeUpdated) : "Показана последняя доступная сводка"} · обновляем
            </p>}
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
                    {key === "extra" && financeOverview && !financeOverview.includeOwn ? <strong>Учитываются по компании</strong> : <FinanceValue
                      value={totals[key]}
                      percent={key === "profitability"}
                    />}
                    {(key === "margin" || key === "profitability") && <MarginChange comparison={marginChange} metric={key} />}
                    {key !== "margin" && key !== "profitability" && (key !== "cost" || totalMargin?.cost != null)
                      && (key !== "extra" || financeOverview?.includeOwn) && <Change
                      value={totals[key]}
                      previous={key === "extra" ? previousExtra?.total ?? null : financeBaseline(selected,key)}
                      title={financeComparisonTitle}
                      inverse={["expenses", "cost", "ads", "extra"].includes(key)}
                    />}
                  </div>
                  {key === "cost" && totalMargin?.cost == null && (totalMargin?.knownCost == null
                    ? <CostWarning />
                    : <p className="cost-warning"><CostCoverage result={totalMargin} /></p>)}
                  {(key === "margin" || key === "profitability") && totalMargin?.margin != null && totalMargin.cost === null &&
                    <p className="cost-warning"><CostCoverage result={totalMargin} /></p>}
                  {(key === "margin" || key === "profitability") && <p className="card-sub">
                    {key === "margin" && <>Маржа магазинов до собственных расходов компании. <Link href={financeLink("overview", platform, store)}>Открыть финансовый результат →</Link><br /></>}
                    {financeComparisonTitle}{marginChange?.reason && " " + marginChange.reason}
                    {marginChange?.reason && <>{' '}<Link href={financeLink("cost", platform, store)}>Проверить покрытие данных →</Link></>}
                  </p>}
                  {key !== "margin" && key !== "profitability" && <p className="card-sub">{financeComparisonTitle}</p>}
                  {key === "extra" && <p className="card-sub">
                    {financeOverview && !financeOverview.includeOwn
                      ? "Собственные расходы ведутся по компании целиком. В отчёте по отдельному магазину они не распределены."
                      : "Расходы, внесённые в сервис по компании. Услуги Ozon FBO показаны в карточке магазина."}
                  </p>}
                  {key === "extra" && financeOpen.has(key) && companyExtra && <div className="finance-breakdown">
                    {companyExtra.categories.length ? <dl>{companyExtra.categories.map(row =>
                      <div className="finance-row" key={row.category}><dt>{row.category}</dt><dd><FinanceValue value={row.amount} /></dd></div>)}</dl>
                      : <p className="card-sub">За этот период нет записей о собственных расходах.</p>}
                    {previousExtra && <p className="card-sub">Прошлый период · {money(previousExtra.total)}</p>}
                    {canOpenFinance && <Link className="btn btn-card-action" href={financeLink("cost", "all", "") + "#company-expenses"}>Открыть записи расходов →</Link>}
                  </div>}
                  {key !== "extra" && financeOpen.has(key) && (
                    <div className="finance-breakdown">
                      {platforms.map((p) => {
                        const own = selected.filter(store => store.marketplace === p);
                        const balance = key === "margin" || key === "profitability" || key === "cost" ? marginFor(own) : null;
                        const value = key === "margin" || key === "profitability" ? balance?.[key] ?? null :
                          completeSum(own.map(store => finances[store.id]?.[key]).filter(value => typeof value === "number" && Number.isFinite(value)));
                        return (
                        <div className="finance-row" key={p}>
                          <Market platform={p} />
                          <div className="finance-market-values">
                            <FinanceValue value={value} percent={key === "profitability"} />
                            {(key === "margin" || key === "profitability") && <MarginChange comparison={compareMargin(own)} metric={key} />}
                            {key !== "margin" && key !== "profitability" && (key !== "cost" || balance?.cost != null) && <Change value={value} previous={financeBaseline(own,key)}
                              inverse={['expenses','cost','ads','extra'].includes(key)} title={financeComparisonTitle} />}
                            {balance?.margin != null && balance.cost === null && (key !== "cost" || value !== null) &&
                              <p className="cost-warning"><CostCoverage result={balance} /></p>}
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}
                  {key !== 'extra' && selected.some(s=>finances[s.id]?.[key]===null || finances[s.id]?.[key]===undefined) && <p className="dashboard-coverage">Показатель пока недоступен: {selected.filter(s=>finances[s.id]?.[key]==null).map(s=>`${platformName(s.marketplace)} · ${s.storeName}`).join(', ')}.</p>}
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
                  spend = shopRevenueAndSpend(financeOverview, shopFinance),
                  storeMargin = marginFor([s]),
                  marginValue = storeMargin?.margin ?? finance.margin,
                  costValue = storeMargin?.knownCost ?? null;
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
                        <p className="card-sub finance-period-label">{financePeriodTitle}</p>
                        <StoreRevenueAndSpend result={spend} costHref={financeLink("cost", s.marketplace, String(s.id))} period={financeCurrent} />
                        <details className="store-finance-details">
                          <summary>Расшифровка выручки и расходов</summary>
                          {spend && <FinanceWaterfall revenue={spend.revenue} expenses={spend.platformSpend}
                            cost={spend.cost} profit={spend.result} estimatedCost={!spend.completeCost} />}
                        <p className={"store-revenue store-margin" + ((marginValue ?? 0) < 0 ? " store-balance-deficit" : "")}>
                          {storeMargin?.cost == null ? "Оценка маржи" : "Маржа"} <FinanceValue value={marginValue} />
                        </p>
                        <p className="store-revenue">
                          Выручка: <FinanceValue value={finance.revenue} />
                          <Change value={finance.revenue} previous={financeBaseline([s],'revenue')} title={financeComparisonTitle} />
                        </p>
                        <StoreBalanceSummary result={comparison} />
                        {storeMargin?.cost != null && marginValue != null && marginValue < 0 && <p className="store-finance-note store-balance-deficit">
                          С учётом себестоимости расходы выше выручки на {money(-marginValue)}.
                        </p>}
                        {isOzon && comparison.costEstimate && <p className="store-finance-note">
                          Оценка маржи по дате начисления · {money(comparison.costEstimate.margin)}.
                          Себестоимость {money(comparison.costEstimate.cost)} · учтено {comparison.costEstimate.days} из {comparison.totalDays} дн.
                        </p>}
                        <Waterfall finance={{ ...finance, cost: costValue, margin: marginValue }} name={s.storeName} isOzon={isOzon} breakdown={ozonBreakdown}
                          pairedExpenses={storeMargin?.expenses ?? null} completeCost={storeMargin?.cost != null} />
                        </details>
                        {isOzon && marginValue === null && finance.revenue !== null && <p className="store-finance-note">
                          Для маржи нужны подтверждённые продажи по товарам и их себестоимость на дату продажи.
                        </p>}
                        {costValue === null && <CostWarning />}
                        <div className="profitability">
                          <span>Рентабельность</span>
                          {storeMargin?.profitability == null && finance.profitability === null ? <strong>Не рассчитана</strong> : <FinanceValue value={storeMargin?.profitability ?? finance.profitability} percent />}
                        </div>
                        {marginValue !== null && storeMargin?.cost == null && <p className="cost-warning"><CostCoverage result={storeMargin} /></p>}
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
                        <p className="card-sub finance-period-label">{financePeriodTitle}</p>
                        {isOzon ? (
                          <OzonExpenseDetails
                            breakdown={ozonBreakdown}
                            current={ozonReports[s.id]}
                            previous={shopFinance?.current.days.length === 30 ? previousOzonReports[s.id] : undefined}
                            from={financePrevious.from}
                            to={financePrevious.to}
                            comparisonTitle={financeComparisonTitle}
                            storeId={s.id}
                          />
                        ) : <>
                        <div className="expenses-total">
                          <FinanceValue value={finance.expenses} />
                          {change(finance.expenses, financeBaseline([s], "expenses")) !== null && <Change value={finance.expenses} previous={financeBaseline([s], "expenses")} inverse title={financeComparisonTitle} />}
                        </div>
                        <ExpenseDriver rows={comparison.rows.map(row => ({ ...row, label: row.title }))}
                          currentTotal={finance.expenses} previousTotal={financeBaseline([s], "expenses")} />
                        {[...comparison.rows].sort((a, b) => b.amount - a.amount).map(({ key, title: label, amount: value, previous }) => {
                          const share = comparison.breakdownTotal > 0 ? value / comparison.breakdownTotal * 100 : null;
                          const isAdvertising = key === "ads";
                          const Line = isAdvertising ? "summary" : "div";
                          const line = (
                            <Line className={isAdvertising ? "ozon-expense-summary" : undefined}>
                              <span className="expense-line">
                                <span className={isAdvertising ? "ozon-expense-label" : undefined}>
                                  {isAdvertising && <ChevronDown size={14} aria-hidden="true" />}{label}
                                </span>
                                <span className="expense-amount">
                                  <FinanceValue value={value} />
                                  {change(value, previous) !== null && <Change value={value} previous={previous} inverse title={financeComparisonTitle} />}
                                  <ExpenseVariance value={value} previous={previous} share={share} previousTotal={comparison.previousBreakdownTotal} />
                                  {share !== null && <small>
                                    Доля в расшифровке{" "}
                                    {share.toLocaleString("ru-RU", {
                                          maximumFractionDigits: 1,
                                        }) + "%"}
                                  </small>}
                                </span>
                              </span>
                              {share !== null && <span className="expense-progress">
                                <span style={{ width: Math.max(0, Math.min(100, share)) + "%", background: platformColor(s.marketplace) }} />
                              </span>}
                            </Line>
                          );
                          return isAdvertising ? <DeferredExpenseDetail key={key} disclosureKey={'ads:' + s.id} summary={line}>
                            <ExpenseSource storeId={s.id} kind="campaigns" ledger={{ amount: value, ...financeCurrent }} />
                          </DeferredExpenseDetail> : <div className="expense-item" key={key}>{line}</div>;
                        })}
                        </>}
                        {(isOzon ? ozonBreakdown?.ads == null : !comparison.rows.some(row => row.key === "ads")) &&
                          <DeferredExpenseDetail disclosureKey={'ads:' + s.id} title="Реклама · расходы по кампаниям"><ExpenseSource storeId={s.id} kind="campaigns" /></DeferredExpenseDetail>}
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
            const scrollArea = root.current?.closest("main");
            const target = scrollArea && getComputedStyle(scrollArea).overflowY === "auto" ? scrollArea : window;
            target.scrollTo({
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
    </div></DashboardReference.Provider>
  );
}
function CostWarning() {
  return <p className="cost-warning"><CircleAlert size={15} aria-hidden="true" /> <Link href="/products/minimum?tab=upload">Укажите себестоимость товара</Link></p>;
}

function CostCoverage({ result }: { result: ReturnType<typeof financeMarginForRange> }) {
  return <Link href="/products/minimum?tab=upload">
    {result?.knownCost == null ? "Без учёта себестоимости товаров" :
      result.missingCosts ? "Оценка · себестоимость загружена не для всех товаров" : "Оценка по доступной себестоимости"}
  </Link>;
}

type ExpenseDetailsResult = { from?: string; to?: string; rows?: { id?: string; name?: string; sku?: string; sellerSku?: string; amount: number }[];
  status?: string; partial?: boolean; sync?: { stale: boolean } };

function DeferredExpenseDetail({ title, summary, disclosureKey, children }: {
  title?: string; summary?: React.ReactNode; disclosureKey?: string; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(() => disclosureKey ? sessionStorage.getItem('navigator-expense:' + disclosureKey) === '1' : false);
  return <details className="section-data-action expense-item" open={open} onToggle={event => {
    const next = event.currentTarget.open;
    setOpen(next);
    if (disclosureKey) sessionStorage.setItem('navigator-expense:' + disclosureKey, next ? '1' : '0');
  }}>
    {summary ?? <summary>{title}</summary>}
    {open && children}
  </details>;
}

function ExpenseSource({ storeId, kind, ledger }: { storeId: number; kind: "campaigns" | "placement"; ledger?: Range & { amount: number } }) {
  const [data, setData] = useState<ExpenseDetailsResult>();
  const showAllKey = 'navigator-expense-rows:' + storeId + ':' + kind;
  const [showAll, setShowAll] = useState(() => sessionStorage.getItem(showAllKey) === '1');
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const load = () => void request<ExpenseDetailsResult>(
      "/api/marketplace/dashboard/" + (kind === "campaigns" ? "campaign-expenses" : "placement") + "?storeId=" + storeId,
      { signal: controller.signal },
    ).then(result => {
      if (controller.signal.aborted) return;
      setData(result);
      if (!result.rows || result.sync?.stale) timer = window.setTimeout(load, 45_000);
    }).catch((error: Error) => { if (!controller.signal.aborted) setData({ status: error.message }); });
    setData(undefined);
    load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [storeId, kind]);
  const rows = data?.rows?.slice().sort((a, b) => b.amount - a.amount);
  const statsTotal = rows ? sumAmounts(rows.map(row => row.amount)) : null;
  const comparison = ledger && statsTotal !== null && data?.from === ledger.from && data?.to === ledger.to && !data.partial && !data.sync?.stale
    ? sumAmounts([ledger.amount, -statsTotal]) : null;
  return <>
    <p role="status" className="store-finance-note">{!data ? "Загружаем расшифровку…" : data.status ??
      [data.from && data.to ? dateLabel(data.from) + " — " + dateLabel(data.to) : "",
        data.partial || data.sync?.stale ? "Показаны доступные данные" : "",
        kind === "campaigns" ? "По статистике рекламного кабинета. Сумма может отличаться от начислений." : "По отчёту Ozon о размещении товаров."].filter(Boolean).join(" · ")}</p>
    {kind === "campaigns" && ledger && <p className="store-finance-note">Начислено по финансовому отчёту · {formatExactMoney(ledger.amount)} · {dateLabel(ledger.from)} — {dateLabel(ledger.to)}</p>}
    {kind === "campaigns" && statsTotal !== null && <p className="store-finance-note">Сумма строк рекламного отчёта · {formatExactMoney(statsTotal)} · {rows?.length ?? 0} кампаний.
      {comparison !== null && <> Разница между начислениями и рекламным отчётом · {formatExactMoney(comparison)}.</>}
    </p>}
    {rows?.length === 0 && <p className="store-finance-note">В доступной выгрузке нет строк с расходами.</p>}
    {Boolean(rows?.length) && <ul className="ozon-expense-items">{(showAll ? rows : rows?.slice(0, 10))?.map((row, index) => <li key={row.id ?? row.sku ?? index}>
      <span>{kind === "campaigns" && row.id ? <Link href={`/promotion/campaigns/${storeId}/${row.id}`}>{row.name} →</Link>
        : [row.name, row.sellerSku].filter(Boolean).join(" · ") || row.sku || "Товар"}</span>
      <FinanceValue value={row.amount} />
    </li>)}</ul>}
    {(rows?.length ?? 0) > 10 && <button type="button" className="btn btn-outline" aria-expanded={showAll} onClick={() => {
      sessionStorage.setItem(showAllKey, showAll ? '0' : '1'); setShowAll(!showAll);
    }}>
      {showAll ? "Показать 10 крупнейших расходов" : `Показать все расходы · ${rows?.length}`}
    </button>}
    <Link className="btn btn-card-action" href={kind === "campaigns" ? `/promotion/campaigns/${storeId}` : `/inventory/ozon-placement/${storeId}`}>
      {kind === "campaigns" ? "Перейти к настройкам кампаний" : "Открыть все расходы на размещение по товарам"} →
    </Link>
  </>;
}

function OzonExpenseDetails({ breakdown, current, previous, from, to, comparisonTitle, storeId }: {
  breakdown?: OzonExpenseBreakdown;
  current?: OzonFinanceReport;
  previous?: OzonFinanceReport;
  from: string;
  to: string;
  comparisonTitle: string;
  storeId: number;
}) {
  if (!breakdown) return <p className="store-finance-note">Расшифровка начислений Ozon пока недоступна.</p>;
  const spending = [breakdown.expenses, breakdown.ads, breakdown.fbo];
  const amount = spending.some(value => value !== null) ? sumAmounts(spending.filter((value): value is number => value !== null)) : null;
  const priorDays = calendarDays(from, to).map(date =>
    previous?.dailyDashboard?.find(day => day.date === date)?.expenseBreakdown);
  const currentDays = current ? calendarDays(current.from, current.to).map(date =>
    current.dailyDashboard?.find(day => day.date === date)?.expenseBreakdown) : [];
  const previousExpense = completeSum(priorDays.map(day => day?.complete ? completeSum([day.expenses, day.ads, day.fbo]) : null));
  const articles = [
    ...breakdown.articles,
    ...(breakdown.ads === null ? [] : [{ key: "ads", label: "Реклама", amount: breakdown.ads, details: [] }]),
    ...(breakdown.fbo === null ? [] : [{ key: "fbo", label: "Услуги FBO", amount: breakdown.fbo, details: breakdown.fboDetails ?? [] }]),
  ].map(article => {
    const valueOn = (day?: OzonExpenseBreakdown) => !day ? null : article.key === "ads" ? day.ads :
      article.key === "fbo" ? day.fbo : day.articles.find(entry => entry.key === article.key)?.amount ?? (day.complete ? 0 : null);
    const measured = currentDays.length === priorDays.length ? completeSum(currentDays.map(valueOn)) : null;
    const previous = measured !== null && Math.round(measured * 100) === Math.round(article.amount * 100) ? completeSum(priorDays.map(valueOn)) : null;
    return { ...article, previous };
  }).sort((a, b) => b.amount - a.amount);
  return <>
    <div className="expenses-total">
      <FinanceValue value={amount} />
      {breakdown.complete && change(amount, previousExpense) !== null && <Change value={amount} previous={previousExpense} inverse title={comparisonTitle} />}
      {!breakdown.complete && amount !== null && <small>По подтверждённым начислениям</small>}
    </div>
    {breakdown.complete && <ExpenseDriver rows={articles} currentTotal={amount} previousTotal={previousExpense} />}
    {articles.map(article => {
      const prior = article.previous;
      const share = amount !== null && amount > 0 ? article.amount / amount * 100 : null;
      if (!article.details.length && article.key !== "ads" && article.key !== "fbo") return <div className="expense-item" key={article.key}>
        <div className="expense-line"><span>{article.label}</span><span className="expense-amount">
          <FinanceValue value={article.amount} />
          {change(article.amount, prior) !== null && <Change value={article.amount} previous={prior} inverse title={comparisonTitle} />}
          <ExpenseVariance value={article.amount} previous={prior} share={share} previousTotal={previousExpense} />
          {share !== null && <small>Доля расходов {quantity(share)}%</small>}
        </span></div>
        {share !== null && share > 0 && <div className="expense-progress"><span style={{ width: Math.min(100, share) + "%", background: platformColor("ozon") }} /></div>}
      </div>;
      return <DeferredExpenseDetail key={article.key} disclosureKey={article.key === "ads" ? 'ads:' + storeId : undefined}
        summary={<summary className="ozon-expense-summary">
          <span className="expense-line">
          <span className="ozon-expense-label"><ChevronDown size={14} aria-hidden="true" />{article.label}</span>
          <span className="expense-amount">
            <FinanceValue value={article.amount} />
            {change(article.amount, prior) !== null && <Change value={article.amount} previous={prior} inverse title={comparisonTitle} />}
            <ExpenseVariance value={article.amount} previous={prior} share={share} previousTotal={previousExpense} />
            {share !== null && <small>Доля подтверждённых статей {share.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}%</small>}
          </span>
          </span>
          {share !== null && share > 0 && <span className="expense-progress">
            <span style={{ width: Math.min(100, share) + "%", background: platformColor("ozon") }} />
          </span>}
        </summary>}>
        {!!article.details.length && <ul className="ozon-expense-items">
          {[...article.details].sort((a, b) => b.amount - a.amount).map(item => <li key={item.label}><span>{item.label}</span><FinanceValue value={item.amount} /></li>)}
        </ul>}
        {article.key === "ads" && <ExpenseSource storeId={storeId} kind="campaigns" ledger={current && { amount: article.amount, from: current.from, to: current.to }} />}
        {article.key === "fbo" && <DeferredExpenseDetail title="Из них размещение по товарам"><ExpenseSource storeId={storeId} kind="placement" /></DeferredExpenseDetail>}
      </DeferredExpenseDetail>;
    })}
    {!breakdown.complete && <p className="store-finance-note">Для полного итога нужна сверка начислений Ozon.</p>}
    {breakdown.complete && amount === 0 && !breakdown.articles.length && <p className="store-finance-note">За этот период расходов нет.</p>}
  </>;
}

function ExpenseDriver({ rows, currentTotal, previousTotal }: {
  rows: { label: string; amount: number; previous: number | null }[]; currentTotal: number | null; previousTotal: number | null;
}) {
  if (currentTotal === null || previousTotal === null || rows.some(row => row.previous === null)
      || sumAmounts(rows.map(row => row.amount)) !== currentTotal || sumAmounts(rows.map(row => row.previous!)) !== previousTotal) return null;
  const [largest] = rows.map(row => ({ label: row.label, change: sumAmounts([row.amount, -row.previous!]) }))
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change));
  if (!largest?.change) return null;
  return <p className="store-finance-note">Сильнее всего изменилась статья «{largest.label}» · {largest.change > 0 ? "+" : "−"}{money(Math.abs(largest.change))} к прошлому периоду.</p>;
}

function ExpenseVariance({ value, previous, share, previousTotal }: { value: number; previous: number | null;
  share: number | null; previousTotal: number | null }) {
  if (previous === null) return null;
  const amountChange = sumAmounts([value, -previous]);
  const shareChange = share !== null && previousTotal !== null && previousTotal > 0 ? share - previous / previousTotal * 100 : null;
  const rounded = shareChange === null ? null : Math.round(shareChange * 10) / 10;
  return <small>Изменение {amountChange > 0 ? "+" : ""}{money(amountChange)}
    {rounded !== null && <> · доля {rounded > 0 ? "+" : ""}{quantity(rounded)} п. п.</>}
  </small>;
}

function MarginChange({ comparison, metric }: {
  comparison: ReturnType<typeof financeMarginComparison> | null; metric: "margin" | "profitability";
}) {
  const delta = metric === "margin" ? comparison?.margin : comparison?.points;
  if (delta == null) return null;
  const value = metric === "margin" ? formatExactMoney(delta)
    : new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 }).format(delta) + " п. п.";
  return <span className="card-sub">{delta > 0 && "+"}{value} к предыдущему периоду</span>;
}

function StoreRevenueAndSpend({ result, costHref, period }: {
  result: ReturnType<typeof shopRevenueAndSpend>; costHref: string; period: Range;
}) {
  if (!result) return <p className="store-finance-note">Для сравнения нужны выручка и расходы за одни и те же дни.</p>;
  const values = [
    { label: "Выручка после возвратов", amount: result.revenue, previous: result.priorRevenue },
    { label: result.cost === null ? "Расходы площадки" : result.completeCost ? "Расходы с себестоимостью" : "Расходы с известной себестоимостью",
      amount: result.spend, previous: result.priorSpend },
  ];
  const upper = Math.max(0, ...values.map(value => value.amount));
  const lower = Math.min(0, ...values.map(value => value.amount));
  const range = upper - lower || 1;
  const zero = upper / range * 100;
  const balanceLabel = !result.completeCost || result.days < result.totalDays ? "Предварительный результат " + money(result.result)
    : result.result < 0 ? "Расходы выше выручки на " + money(-result.result)
    : result.result > 0 ? "Осталось после учтённых расходов " + money(result.result)
    : "Учтённые расходы равны выручке";
  return <figure className="store-spend-chart" aria-label="Сравнение выручки и расходов">
    <figcaption>
      <strong className={result.result < 0 ? "store-balance-deficit" : undefined}>{balanceLabel}</strong>
      <small>Начисления {result.days} из {result.totalDays} дн. · Себестоимость подтверждена за {result.confirmedCostDays} из {calendarDays(period.from, period.to).length} дн.</small>
    </figcaption>
    <div className="store-spend-plot" aria-hidden="true">
      <div className="store-spend-zero" style={{ top: zero + "%" }} />
      {values.map(value => <div className="store-spend-column" key={value.label}>
        <div className="store-spend-mark" style={{ top: Math.min(zero, (upper - value.amount) / range * 100) + "%",
          height: Math.abs(value.amount) / range * 100 + "%" }} />
      </div>)}
    </div>
    <dl className="store-spend-legend">
      {values.map(value => <div key={value.label}>
        <dt>{value.label}</dt>
        <dd>{money(value.amount)}</dd>
        {value.previous !== null && <dd className="card-sub">
          <Change value={value.amount} previous={value.previous} title="К сопоставимым дням прошлого периода" />
          <span> к прошлому периоду</span>
        </dd>}
      </div>)}
    </dl>
    <p className="card-sub">
      В столбце расходов · расходы площадки {money(result.platformSpend)}
      {result.cost !== null ? " + себестоимость " + money(result.cost) : " · себестоимость пока не учтена"}.
    </p>
    {!result.completeCost && <p className="card-sub">
      <Link href={costHref}>
        {result.missingCostSkus ? "Открыть пропуски · " + result.missingCostSkus + " арт." : "Проверить себестоимость магазина"} →
      </Link>
    </p>}
    {result.priorSpend === null && <p className="card-sub">Расходы без сравнения · для сравнения нужны те же статьи и дни в прошлом периоде.</p>}
  </figure>;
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

function Waterfall({ finance, name, isOzon, breakdown, pairedExpenses, completeCost }: {
  finance: Finance; name: string; isOzon: boolean; breakdown?: OzonExpenseBreakdown;
  pairedExpenses: number | null; completeCost: boolean;
}) {
  const wbSplit = !isOzon && finance.expenses !== null && finance.ads !== null;
  const reportedExpenses = pairedExpenses ?? finance.expenses;
  const knownOzonExpenses = [breakdown?.expenses, breakdown?.ads, breakdown?.fbo]
    .filter((amount): amount is number => amount != null);
  const marketplaceExpenses = reportedExpenses ?? (isOzon && knownOzonExpenses.length ? sumAmounts(knownOzonExpenses) : null);
  const total = marketplaceExpenses === null ? null : sumAmounts([marketplaceExpenses, finance.cost ?? 0]);
  const rows = [
    { label: ["Выручка"], amount: finance.revenue, tone: "revenue" },
    { label: ["Себесто-", "имость"], amount: finance.cost, tone: "cost" },
    { label: [(isOzon || wbSplit) ? "Прочие" : "Расходы", (isOzon || wbSplit) ? "расходы" : "площадки"],
      amount: isOzon ? breakdown?.expenses ?? null : wbSplit ? sumAmounts([finance.expenses!, -finance.ads!]) : finance.expenses, tone: "expense" },
    { label: ["Реклама"], amount: isOzon ? breakdown?.ads ?? null : finance.ads, tone: "expense" },
    { label: isOzon ? ["Услуги", "FBO"] : ["Доп.", "расходы"], amount: isOzon ? breakdown?.fbo ?? null : finance.extra, tone: "expense" },
    { label: ["Расходы", "итого"], amount: total, tone: "total" },
    { label: ["Маржа"], amount: finance.margin, tone: "margin" },
  ].map(({ label, tone, amount }) => ({ label, tone, ...storeFinanceBars([amount])[0] }));
  const low = Math.min(0, ...rows.map(bar => bar.to));
  const high = Math.max(0, ...rows.map(bar => bar.to));
  const span = high - low || 1;
  const middle = low + span / 2;
  const ticks = high === low ? [0]
    : low === 0 || high === 0 ? [low, middle, high]
    : -low < span / 8 ? [0, high / 2, high]
    : high < span / 8 ? [low, low / 2, 0] : [low, 0, high];
  const y = (value: number) => 190 - (value - low) / span * 150;
  const fill = (tone: string, value: number | null) => tone === "revenue" ? "#2f7a6a" :
    tone === "margin" ? (value !== null && value < 0 ? "#ad4141" : "#83af99") :
    tone === "total" ? "#80543b" : tone === "expense" ? "#e3b598" : "#c4d9cd";
  const chart = (compact: boolean) => {
    const width = compact ? 320 : 640;
    const left = compact ? 6 : 72;
    const right = width - 7;
    const step = (right - left) / rows.length;
    const barWidth = Math.min(50, step * 0.62);
    const shortMoney = new Intl.NumberFormat("ru-RU", { notation: "compact", maximumFractionDigits: 0 });
    return <svg className={"waterfall" + (compact ? " waterfall-compact" : " waterfall-wide")}
      viewBox={`0 0 ${width} 245`} role="img" aria-label={"Финансовые показатели магазина " + name}>
      <title>Суммы в рублях. Расходы итого включают доступную себестоимость.</title>
      {ticks.map(tick =>
        <g key={tick}>
          <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} className="grid-line" />
          {!compact && <text x={left - 6} y={y(tick) + 4} textAnchor="end" className="waterfall-axis">{quantity(tick)}</text>}
        </g>)}
      {rows.map((bar, column) => {
        const x = left + step * (column + 0.5);
        const caption = bar.tone === "cost" ? "Себестоимость" : bar.label.join(" ");
        const color = fill(bar.tone, bar.value);
        return <g key={caption}>
          <title>{caption + " · " + (bar.value === null ? "сумма неизвестна" : money(bar.value))}</title>
          {bar.value !== null && (bar.tone === "total" ?
            <line className="waterfall-total" x1={x - barWidth / 2} x2={x + barWidth / 2} y1={y(bar.to)} y2={y(bar.to)}
              stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" /> :
            <rect x={x - barWidth / 2} y={Math.min(y(0), y(bar.to))} width={barWidth}
              height={Math.abs(y(0) - y(bar.to))} rx={4} fill={color} />)}
          <text x={x} y={bar.to < 0 ? y(bar.to) + 14 : y(bar.to) - 8} textAnchor="middle" className="waterfall-value">
            {bar.value === null ? "—" : compact ? shortMoney.format(bar.value) : money(bar.value)}
          </text>
          {bar.label.map((line, index) => <text key={line} x={x} y={217 + index * 12} textAnchor="middle" className="waterfall-label">{line}</text>)}
        </g>;
      })}
    </svg>;
  };
  return <>
    {total !== null && <p className="store-finance-note">{reportedExpenses === null ? "Итого по доступным статьям начислений и себестоимости." :
      completeCost ? "Итого включена себестоимость товаров." :
      finance.cost === null ? "Итого показаны расходы площадки. Добавьте себестоимость для полного расчёта." :
      "Итого включена доступная себестоимость. По части товаров или дней расчёт предварительный."}</p>}
    {isOzon && breakdown && !breakdown.complete && <p className="store-finance-note">Показаны доступные статьи начислений Ozon.</p>}
    <div className="store-finance-chart">
      {chart(false)}
      {chart(true)}
      <details className="store-finance-exact">
        <summary>Точные суммы</summary>
        <dl>{rows.map(({ label, value, tone }) => <div key={tone + label.join(" ")}>
          <dt>{tone === "cost" ? "Себестоимость" : label.join(" ")}</dt><dd>{formatExactMoney(value)}</dd>
        </div>)}</dl>
      </details>
    </div>
  </>;
}
