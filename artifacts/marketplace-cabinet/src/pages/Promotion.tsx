import WindowClose from "@/components/WindowClose";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import DashboardChart from "@/components/DashboardChart";
import DataNotice from "@/components/DataNotice";
import ReportRefreshError from "@/components/ReportRefreshError";
import SortableTable, { type SortColumn } from "@/components/SortableTable";
import { OzonSellerActions } from "./OzonSellerActions";
import CampaignEditor, { CampaignForm, CampaignProductLabel, InlineCampaignField, type CampaignAction } from "./CampaignEditor";
import DashboardPage from "./Dashboard";
import WbBidRecommendation, { campaignParameterNumber, type SavedBidRecommendation } from "./WbBidRecommendation";
import WbCampaignPlanning from "./WbCampaignPlanning";
import PromotionThreshold from "./PromotionThreshold";
import WbClusterSettings from "./WbClusterSettings";
import { workspaceRequest } from "@/lib/collaboration-api";
import { formatMoscowDateTime } from "@/lib/format";
import { useSavedReport } from "@/lib/use-saved-report";
import type { CogsMinPriceResult, StoreCatalog } from "@/lib/cogs-api";
import { calendarDays, change, completeSum, coveredChartDates, money, moscowDate, quantity } from "@/lib/dashboard-model";
import "./section-data.css";
import "./dashboard-prototype.css";

type Day = { id: string; date: string; orders: number | null; expense: number | null; orderAmount: number | null; placement?: string; views?: number | null; clicks?: number | null; carts?: number | null };
type Setting = { name: string; value: string };
type CampaignItem = { id: string; title?: string; sellerSku?: string; settings: Setting[];
  bidRecommendation?: SavedBidRecommendation; placementCost?: number;
  availableStock?: number | null; stockIncomplete?: boolean; stockStale?: boolean };
type Campaign = {
  id: string; name: string; type: string; status: string; settings: Setting[];
  payment?: string; strategy?: string; searchPlacement?: boolean; scheduleEnabled?: boolean;
  commands?: CampaignAction[]; placements?: string[]; budgetMode?: "daily" | "weekly";
  details?: { itemKind: 'products' | 'objects'; items?: CampaignItem[];
    settings: Setting[]; detail?: string; pending: boolean; stale?: boolean; stockIssue?: string; stockUpdatedAt?: string | null };
};
type Action = { id: string; name: string; type: string; from: string; to: string; eligible: number | null; participating: number | null; autoAddDates?: string[]; placementEligible?: boolean; placementParticipating?: boolean };
type ActionDetail = {
  products: ActionProduct[];
  voucher?: boolean;
  otherActionsComplete?: boolean;
  otherActionsWaiting?: boolean;
  errors: { inAction?: boolean; detail: string }[];
  nextAttemptAt?: string;
  sync?: { stale: boolean; state?: string; issue?: string; updatedAt?: string };
  saleStockAt?: string; saleStockSource?: string;
};
const actionNeedsRefresh = (report: ActionDetail) => Boolean(report.nextAttemptAt || report.otherActionsWaiting ||
  (report.sync?.stale && report.sync.state !== "blocked"));
type ActionProduct = {
  id: string; name: string | null; sku: string | null; inAction: boolean; price: number | null; limit: number | null; minimum: string | null;
  currentPrice?: number | null; recommendedStock?: number | null; quarantined?: boolean;
  placementAmount?: number | null; boost?: number | null; minBoost?: number | null; maxBoost?: number | null;
  stock?: number | null; minStock?: number | null; commands?: Array<"price" | "add" | "remove">;
  saleStock?: number | null; saleStockConfirmed?: boolean;
  addMode?: string; minElastic?: number | null; maxElastic?: number | null;
  otherActions?: Array<{ id: string; name: string }>;
};
function actionIsRunning(action: Action, now = Date.now()) {
  const from = Date.parse(action.from.length === 10 ? action.from + "T00:00:00+03:00" : action.from);
  const to = Date.parse(action.to.length === 10 ? action.to + "T23:59:59.999+03:00" : action.to);
  return from <= now && now <= to;
}

function actionReadiness(item: ActionProduct, fresh: boolean, showPrice: boolean) {
  if (!fresh) return "Ждём полную выгрузку";
  if (item.inAction) return "Товар уже участвует";
  if (!item.commands?.includes("add")) return "Добавление недоступно для этой позиции или типа акции";
  if (item.quarantined) return "Площадка указала карантин";
  if (item.stock === 0) return "Товара нет в наличии";
  if (item.stock != null && item.minStock != null && item.stock < item.minStock) return "Остаток ниже требования акции";
  if (showPrice && (item.limit == null || item.limit <= 0)) return "Цена акции не подтверждена";
  if (showPrice && item.limit! < Number(item.minimum ?? 0)) return "Цена ниже внутреннего минимума";
  return item.stock == null ? "Остаток не подтверждён" : "Готов к добавлению";
}
type OrderComparisonSource = { label: string; updatedAt: string | null };
type Shop = { id: number; name: string; marketplace: string; campaigns: Campaign[]; days: Day[]; actions: Action[]; errors: string[]; sync?: { state: string }; placementNote?: string | null;
  orderComparisonSources?: { attributed: OrderComparisonSource; base: OrderComparisonSource };
  storeOrders?: { date: string; orders: number | null }[] };
type Marketing = { from: string; to: string; canSeeFinance: boolean; canManageCampaigns?: boolean; shops: Shop[] };
type View = "overview" | "campaigns" | "actions" | "search";
type SearchReport = {
  sku?: string;
  products: { sku: string; sellerSku: string; name: string }[];
  terms?: { text: string; views: number | null; clicks: number | null; buyers: number | null; orders: number | null; campaignIds?: string[] }[];
  partial?: boolean;
  from?: string;
  to?: string;
  detail?: string;
  totals?: { buyers: number | null; views: number | null };
  pending?: boolean;
  sync?: { stale: boolean; state?: string };
};

const SECTIONS = [
  ["campaigns", "Продвижение", "Заказы из рекламы"],
  ["actions", "Акции", "Акции по магазинам"],
  ["search", "Поисковые запросы", "Показы рекламы"],
] as const;
const shopLabel = (shop: Shop) => (shop.marketplace === "ozon" ? "Ozon" : "ВБ") + " · " + shop.name;
const promotionLink = (path: string, period: "current" | "previous") => period === "previous" ? path + "?period=previous" : path;
const campaignTypes: Record<string, string> = { cpc: "Оплата за клик", cpm: "Оплата за показы", cpo: "Оплата за заказ", SKU: "Продвижение товаров", SEARCH_PROMO: "Оплата за заказ", BANNER: "Баннеры", VIDEO_BANNER: "Видеобаннеры" };
const states: Record<string, string> = {
  "7": "Завершена", "9": "Активна", "11": "Приостановлена",
  "4": "Готова к запуску", "8": "Отменена",
  CAMPAIGN_STATE_RUNNING: "Активна",
  CAMPAIGN_STATE_INACTIVE: "Остановлена",
  CAMPAIGN_STATE_STOPPED: "Приостановлена из-за бюджета",
  CAMPAIGN_STATE_PLANNED: "Запланирована",
  CAMPAIGN_STATE_MODERATION_DRAFT: "Черновик",
  CAMPAIGN_STATE_MODERATION_IN_PROGRESS: "На модерации",
  CAMPAIGN_STATE_MODERATION_FAILED: "Модерация не пройдена",
  CAMPAIGN_STATE_FINISHED: "Завершена",
  CAMPAIGN_STATE_ARCHIVED: "В архиве",
  CAMPAIGN_STATE_UNKNOWN: "Статус не определён",
};
const isActiveCampaign = ({ status }: Campaign) => ["9", "CAMPAIGN_STATE_RUNNING"].includes(status);
const isPastCampaign = ({ status }: Campaign) => ["-1", "7", "8", "CAMPAIGN_STATE_ARCHIVED", "CAMPAIGN_STATE_FINISHED"].includes(status);
const isOzonReferralCampaign = ({ name }: Campaign) => /^REF_(VK|BLOGGER)(?:$|[\s_.\d-])/i.test(name.trim());
const isOzonUntitledCampaign = ({ name }: Campaign) => /^(?:кампания\s+)?\d+$/iu.test(name.trim());
const campaignOrder = (campaign: Campaign) => isActiveCampaign(campaign) ? 0 : isPastCampaign(campaign) ? 2 : 1;
const isOrderPayment = (campaign: Campaign) => [campaign.payment, campaign.type]
  .some(value => value && /^(cpo|search_promo)$|оплата за заказ/i.test(value));
const isPausedOzon = (campaign: Campaign) => ["CAMPAIGN_STATE_INACTIVE", "CAMPAIGN_STATE_STOPPED"].includes(campaign.status);

function CampaignProductAddition({ shop, campaign }: { shop: Shop; campaign: Campaign }) {
  const key = "campaign-products:" + shop.id + ":" + campaign.id;
  const [initial] = useState<string[]>(() => {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(key) ?? "[]");
      return Array.isArray(value) ? value.filter(id => typeof id === "string" && /^[1-9]\d{0,19}$/.test(id)) : [];
    } catch { return []; }
  });
  return <details className="campaign-inline-field" open={initial.length > 0 || undefined}>
    <summary>Добавить товары{initial.length ? " · выбрано " + initial.length : ""}</summary>
    <CampaignForm shop={shop} campaign={campaign} command="add" inline initialProducts={initial}
      onAccepted={() => sessionStorage.removeItem(key)} />
  </details>;
}

function PauseCampaign({ shop, campaign }: { shop: Shop; campaign: Campaign }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [receipts, setReceipts] = useState<{ accepted: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pause = campaign.commands?.includes("pause");
  const disableSchedule = campaign.scheduleEnabled && !isActiveCampaign(campaign);
  const actionLabel = pause ? "Остановить кампанию" : "Отключить расписание";
  useEffect(() => {
    setReceipts(undefined);
    setError("");
  }, [shop.id, campaign.id, campaign.status, campaign.scheduleEnabled]);
  if (!pause && !disableSchedule && !receipts && !error) return null;
  async function confirm() {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const result = await workspaceRequest<{ accepted: boolean; message: string }>(
        "/api/marketplace/promotion/campaign-command?" + new URLSearchParams({ storeId: String(shop.id) }), {
          method:"POST", body: JSON.stringify({ command:pause ? "pause" : "disable-schedule", campaignId:campaign.id, confirmed:true }),
        });
      setReceipts(result);
      dialog.current?.close();
      window.dispatchEvent(new Event("navigator:campaign-changed"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось проверить состояние кампании.");
      window.dispatchEvent(new Event("navigator:campaign-changed"));
    } finally { setBusy(false); }
  }
  return <div className="campaign-pause-control">
    {(pause || disableSchedule) && <button type="button" className="btn btn-outline" disabled={busy || Boolean(receipts?.accepted)}
      onClick={() => { setError(""); dialog.current?.showModal(); }}>{actionLabel}</button>}
    {receipts && <p role="status" className="card-sub">{receipts.message}</p>}
    <dialog ref={dialog} className="campaign-picker" aria-label={actionLabel}
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <div className="window-title"><h3>{campaign.name}</h3><WindowClose onClose={()=>dialog.current?.close()} disabled={busy}/></div>
      <p>{shopLabel(shop)}. {pause ? "Поставим кампанию на паузу и отключим автоматические запуски. Выбранные часы сохранятся."
        : "Отключим автоматические запуски этой кампании. Выбранные часы сохранятся."}</p>
      {error && <p role="alert">{error}</p>}
      <div className="header-actions">
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => dialog.current?.close()}>Отмена</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void confirm()}>{busy ? "Отправляем…" : "Подтвердить"}</button>
      </div>
    </dialog>
  </div>;
}

function series(rows: Day[], metric: "orders" | "orderAmount" | "expense" | "drr" | "views", dates: string[]) {
  const byDay = new Map<string, Day[]>();
  for (const row of rows) {
    const found = byDay.get(row.date) ?? [];
    found.push(row);
    byDay.set(row.date, found);
  }
  return dates.map(date => {
    const items = byDay.get(date) ?? [];
    if (metric !== "drr") return completeSum(items.map(item => item[metric]));
    const expense = completeSum(items.map(item => item.expense));
    const sales = completeSum(items.map(item => item.orderAmount));
    return expense !== null && sales !== null && sales > 0 ? expense / sales * 100 : null;
  });
}

function overviewSeries(shops: Shop[], previous: Map<number, Shop>, dates: string[], previousDates: string[], metric: "orders" | "orderAmount" | "expense") {
  const stores = shops.map(shop => ({
    current: series(shop.days, metric, dates),
    previous: series(previous.get(shop.id)?.days ?? [], metric, previousDates),
    base: metric === "orders" ? orderBase(shop, dates) : [],
  }));
  const displayedDates = coveredChartDates(dates, stores.map(store => store.current));
  const current = displayedDates.map((_, index) => completeSum(stores.map(store => store.current[index]).filter(value => value !== null)));
  const comparison = previousDates.slice(0, displayedDates.length).map((_, index) => {
    const comparable = stores.every(store => (store.current[index] === null) === (store.previous[index] === null));
    return comparable ? completeSum(stores.map(store => store.previous[index]).filter(value => value !== null)) : null;
  });
  const partial = current.some(value => value !== null) && stores.some(store => store.current.slice(0, displayedDates.length).includes(null));
  const base = displayedDates.map((_, index) => completeSum(stores.filter(store => store.current[index] !== null).map(store => store.base[index])));
  return { dates: displayedDates, current, comparison, partial, base };
}

function orderBase(shop: Shop, dates: string[]) {
  const orders = new Map(shop.storeOrders?.map(point => [point.date, point.orders]));
  return dates.map(date => orders.get(date) ?? null);
}

function OrderComparisonDetails({ shops }: { shops: Shop[] }) {
  return <details className="section-data-action">
    <summary>Как сравниваются заказы</summary>
    <p className="card-sub">Даты по Москве. График показывает заказы, которые площадка отнесла к рекламе. Сводка магазина показывает штуки по дате оформления.
      Площадки могут засчитать заказ в рекламу после клика, оплаты или добавления в корзину. При выборе даты видны обе цифры.
      Доля учитывает дни, когда в обоих отчётах есть данные и число рекламных заказов укладывается в общий итог.</p>
    {shops.map(shop => <div key={shop.id}>
      <strong>{shopLabel(shop)}</strong>
      {shop.orderComparisonSources ? Object.entries(shop.orderComparisonSources).map(([key, source]) =>
        <p className="card-sub" key={key}>{source.label} · {source.updatedAt ? formatMoscowDateTime(source.updatedAt) : 'Время загрузки уточняется'}</p>
      ) : <p className="card-sub">Источники ожидают загрузки.</p>}
    </div>)}
  </details>;
}

const shortDate = (value: string) => value.slice(8) + "." + value.slice(5, 7);

function MetricDelta({ value, suffix = "%", inverse = false }: { value: number; suffix?: string; inverse?: boolean }) {
  const direction = value === 0 ? "neutral" : (value > 0) !== inverse ? "positive" : "negative";
  return <strong className={"promotion-delta " + direction}>{value > 0 ? "+" : ""}{quantity(value)}{suffix}</strong>;
}

function Chart({ title, dates, data, previous, categoryLabels, unit, toggle, ratioTotals, storeOrders, orderScope = "магазина", expenseShare, inverse = false }: {
  title: string; dates: string[]; data: Array<number | null>; previous?: Array<number | null>;
  categoryLabels?: string[]; unit?: "money" | "percent";
  toggle?: { open: boolean; change: () => void };
  ratioTotals?: { current: number | null; previous: number | null; days: number };
  storeOrders?: Array<number | null>;
  orderScope?: string;
  inverse?: boolean;
  expenseShare?: { total: Array<number | null>; previousTotal: Array<number | null> };
}) {
  const comparison = previous?.some(value => value !== null) ? previous : undefined;
  const chartSeries = [{ key: "current", label: title, color: "#2f7a6a", values: data }];
  const visible = toggle?.open ?? true;
  const known = data.flatMap((value, index) => value === null ? [] : [index]);
  const format = unit === "money" ? money : (value: number) => quantity(value) + (unit === "percent" ? "%" : "");
  const canCompare = known.length > 0 && previous && known.every(index => previous[index] != null);
  const total = ratioTotals ? ratioTotals.current : completeSum(known.map(index => data[index]));
  const previousTotal = ratioTotals ? ratioTotals.previous : canCompare ? completeSum(known.map(index => previous[index])) : null;
  const delta = unit === "percent" && total !== null && previousTotal !== null ? total - previousTotal : change(total, previousTotal);
  const last = dates.at(-1);
  const pairs = storeOrders ? known.filter(index => {
    const all=storeOrders[index];
    return all!==null && all>0 && data[index]!<=all;
  }) : [];
  const discrepant = storeOrders ? known.filter(index => storeOrders[index]!==null && data[index]!>storeOrders[index]!).length : 0;
  const base = storeOrders ? completeSum(pairs.map(index => storeOrders[index])) : null;
  const attributed = completeSum(pairs.map(index => data[index]));
  const ratioText = (orders: number | null, all: number | null) => orders !== null && all !== null && all > 0 && orders <= all
    ? quantity(orders / all * 100) + "%"
    : null;
  const share = ratioText(attributed, base);
  const dailyComparison = (orders:number|null,all:number|null) => {
    if(orders===null || all===null)return null;
    const counts="По отчёту рекламы · "+quantity(orders)+" шт. Сводка "+orderScope+" · "+quantity(all)+" шт. ";
    const dailyShare=ratioText(orders,all);
    return counts+(dailyShare?"Доля · "+dailyShare:orders>all
      ? "Рекламный отчёт и сводка используют разные правила учёта. Доля за день не рассчитывается."
      : "В сводке за день 0 шт. Доля не рассчитывается.");
  };
  const expenseDays = expenseShare ? known.filter(index => expenseShare.total[index] != null) : [];
  const shareOfSpend = (values: Array<number | null>, totals: Array<number | null>) => {
    const amount = completeSum(expenseDays.map(index => values[index]));
    const sum = completeSum(expenseDays.map(index => totals[index]));
    return amount !== null && sum !== null && sum > 0 ? amount / sum * 100 : null;
  };
  const campaignSpend = expenseShare ? shareOfSpend(data, expenseShare.total) : null;
  const previousSpend = expenseShare && comparison ? shareOfSpend(comparison, expenseShare.previousTotal) : null;
  const shareChange = change(campaignSpend, previousSpend);
  return <section className="section-data-chart">
    <div className="section-data-chart-head">
      <h3>{title}</h3>
      {toggle && <button className="btn btn-outline btn-sm" type="button" aria-expanded={visible}
        aria-label={(visible ? "Свернуть" : "Развернуть") + " график «" + title + "»"} onClick={toggle.change}>
        {visible ? "Свернуть" : "Развернуть"}
      </button>}
    </div>
    {visible && total !== null && <p className="promotion-metric-total">
      <strong>{format(total)}</strong>{delta !== null && <> <MetricDelta value={delta} suffix={unit === "percent" ? " п. п." : "%"} inverse={inverse} /></>}
    </p>}
    {visible && storeOrders && <p className="card-sub">{share
      ? <>Доля от заказов {orderScope} · <strong>{share}</strong> · {pairs.length} из {dates.length} дн. МСК</>
      : "Для доли нужны сопоставимые данные рекламного отчёта и сводки "+orderScope+"."}
      {discrepant>0 && <> Дней с превышением в рекламном отчёте · {discrepant}. Выберите дату, чтобы сравнить цифры.</>}
    </p>}
    {visible && !categoryLabels && dates[0] && last && <p className="card-sub">
      Период {shortDate(dates[0])} — {shortDate(last)} · учтено {ratioTotals?.days ?? known.length} из {dates.length} дн.
      {delta !== null && " · изменение к предыдущему периоду"}
    </p>}
    {visible && expenseShare && <p className="card-sub">{campaignSpend === null ? "Доля расходов магазина пока недоступна."
      : <>Доля от всех расходов на рекламу магазина · <strong>{quantity(campaignSpend)}%</strong>
        {shareChange !== null && <> <MetricDelta value={shareChange} inverse /> к предыдущему периоду</>}
        {" · "}{expenseDays.length} из {dates.length} дн.</>}</p>}
    {visible && <div className="prototype-dashboard">
      {comparison && <div className="comparison-legend">
        <span className="legend-item"><span className="legend-line" />Текущий период</span>
        <span className="legend-item"><span className="legend-line previous" />Предыдущий период</span>
      </div>}
      {dates.length ? <DashboardChart key={dates[0]} title={title} dates={dates} categoryLabels={categoryLabels} unit={unit} height={136} bar metricOnly
        metricNotes={storeOrders?.map((all, index) => dailyComparison(data[index], all))}
        series={comparison ? [...chartSeries, { key: "previous", label: "Предыдущий период", color: "#9baaa6", values: comparison, previous: true }] : chartSeries}
      /> : <DataNotice state="unavailable" text="Для этого графика ещё нет подтверждённых показателей." />}
    </div>}
  </section>;
}

function ShopAdOrders({ shop, previous, dates, previousDates, finance }: {
  shop: Shop; previous?: Shop; dates: string[]; previousDates: string[]; finance: boolean;
}) {
  return <AdOrdersChart ozon={shop.marketplace==="ozon"} finance={finance} storeOrders={orderBase(shop, dates)}
    counts={{ dates, current:series(shop.days,"orders",dates), comparison:series(previous?.days ?? [],"orders",previousDates) }}
    amounts={{ dates, current:series(shop.days,"orderAmount",dates), comparison:series(previous?.days ?? [],"orderAmount",previousDates) }} />;
}

function StoreOrderChart({ shop, previous, dates, previousDates }: {
  shop: Shop; previous?: Shop; dates: string[]; previousDates: string[];
}) {
  return <div id={"store-orders-"+shop.id}>
    <Chart title="Заказы Ozon · по дате оформления" dates={dates} data={orderBase(shop, dates)}
      previous={previous ? orderBase(previous, previousDates) : undefined} />
    <p className="card-sub">Все заказанные единицы магазина по Москве. Источник тот же, что в «Продажах» и на дашборде.</p>
  </div>;
}

function OzonAttribution({ children }: { children: ReactNode }) {
  return <details className="section-data-action">
    <summary>Атрибуция рекламы Ozon</summary>
    <p className="card-sub">Ozon относит к рекламе и покупки после более ранних кликов. В отчёте об оплате за клик нет номеров заказов для сверки по дате оформления.</p>
    {children}
  </details>;
}

function AdOrdersChart({ counts, amounts, finance, storeOrders, orderScope, toggle, ozon }: {
  counts: { dates: string[]; current: Array<number | null>; comparison?: Array<number | null> };
  amounts?: { dates: string[]; current: Array<number | null>; comparison?: Array<number | null> };
  finance: boolean;
  storeOrders?: Array<number | null>;
  orderScope?: string;
  toggle?: { open: boolean; change: () => void };
  ozon?: boolean;
}) {
  const [unit, setUnit] = useState<"count" | "money">("count");
  const showingMoney = finance && amounts && unit === "money";
  const data = showingMoney ? amounts : counts;
  return <>
    {finance && amounts && <div className="chart-units shop-switch" role="group" aria-label="Единица заказов из рекламы">
      <button type="button" aria-pressed={!showingMoney} onClick={() => setUnit("count")}>Штуки</button>
      <button type="button" aria-pressed={Boolean(showingMoney)} onClick={() => setUnit("money")}>Сумма, ₽</button>
    </div>}
    <Chart title={ozon ? (showingMoney ? "Сумма заказов по отчёту Ozon о рекламе" : "Заказы по отчёту Ozon о рекламе")
      : (showingMoney ? "Сумма заказов из рекламы" : "Заказы из рекламы")} dates={data.dates}
      data={data.current} previous={data.comparison} unit={showingMoney ? "money" : undefined} toggle={toggle}
      storeOrders={showingMoney ? undefined : storeOrders} orderScope={orderScope} />
  </>;
}

type PaidOrders = { days?: Array<{date:string;orders:number}>; unmatched?:number; issues?:string[]; stale?:boolean; detail?:string; pending?:boolean };
const refreshPaidOrders = (value: PaidOrders) => Boolean(value.pending || value.stale);

function OzonPaidOrders({shop,period,dates}:{shop:Shop;period:"current"|"previous";dates:string[]}) {
  const report = useSavedReport<PaidOrders>("/api/marketplace/promotion/ozon-paid-orders?"
    + new URLSearchParams({storeId:String(shop.id),period}),refreshPaidOrders);
  const matched = new Map(report?.data?.days?.map(row=>[row.date,row.orders]));
  return <details className="section-data-action">
    <summary>Сверка оплаты за заказ с продажами</summary>
    <p className="card-sub">Дата оформления берётся из той же выгрузки отправлений, что и в «Продажах». Сверяем номер заказа и SKU. Отчёт по оплате за клик даёт сводные показатели без номеров заказов.</p>
    {report?.data?.days && <>
      {report.data.stale && <p className="card-sub">Показана последняя сверка. Обновляем отчёт.</p>}
      {report.data.issues?.map(issue=><p className="card-sub" key={issue}>{issue}</p>)}
      {!!report.data.unmatched && <p className="card-sub">Без подтверждённой даты оформления · {quantity(report.data.unmatched)} шт.</p>}
      {matched.size>0 || !report.data.issues?.length
        ? <Chart title="Заказанные единицы с подтверждённой датой" dates={dates}
          data={dates.map(date=>matched.get(date) ?? (report.data?.unmatched || report.data?.issues?.length ? null : 0))}
          storeOrders={!report.data.unmatched && !report.data.issues?.length && !report.data.stale ? orderBase(shop, dates) : undefined}
          orderScope="магазина по дате оформления" />
        : <p>В полученном отчёте нет заказов с подтверждённой датой оформления за этот период.</p>}
    </>}
    {!report?.data?.days && <p role="status">{report?.data?.detail ?? report?.error ?? "Готовим сверку с отправлениями Ozon…"}</p>}
  </details>;
}

function CampaignSettings({ shop, campaign, finance, canManage }: { shop: Shop; campaign: Campaign; finance: boolean; canManage?: boolean }) {
  const details = campaign.details;
  const settings = [...new Map([...campaign.settings, ...(details?.settings ?? [])].filter(item => item.value)
    .map(item => [item.name, item])).values()];
  const isProducts = details?.itemKind !== "objects";
  const showBids = isProducts && finance;
  const showAdvice = showBids && shop.marketplace === "wildberries" && (campaign.payment ?? campaign.type).toLowerCase() === "cpc";
  const can = (command: CampaignAction) => Boolean(canManage && campaign.commands?.includes(command));
  const amountText = (value?: string) => campaignParameterNumber(value)?.toString();
  const budgetField = campaign.budgetMode === "daily" ? "Дневной бюджет" : "Недельный бюджет";
  const settingField = (name: string): CampaignAction | null =>
    name === "Зоны показов" ? "placements" : name === "Начало" ? "dates" :
    name === "Дневной лимит" ? "daily-limit" : name === budgetField ? "budget" : null;
  const dates = {
    from: settings.find(setting => setting.name === "Начало")?.value.match(/^\d{4}-\d{2}-\d{2}/)?.[0],
    to: settings.find(setting => setting.name === "Окончание")?.value.match(/^\d{4}-\d{2}-\d{2}/)?.[0],
  };
  const parameterNames = new Set(details?.items?.flatMap(item => item.settings.map(setting => setting.name)));
  if (showAdvice) parameterNames.add("Поиск");
  const parameters: SortColumn<CampaignItem>[] = showBids ? [...parameterNames].map(name => {
    const value = (item: CampaignItem) => item.settings.find(setting => setting.name === name)?.value;
    const numeric = ["Поиск", "Рекомендации", "Все зоны", "Ставка за клик", "Целевой ДРР", "Позиция в поиске"].includes(name);
    return {
      key: name, title: name === "Поиск" ? "Ставка в поиске" : name === "Рекомендации" ? "Ставка в рекомендациях" : name,
      numeric, value: item => numeric ? campaignParameterNumber(value(item)) : value(item),
      render: item => <><span>{value(item) ?? "—"}</span>
        {numeric && can("bid") && <InlineCampaignField shop={shop} campaign={campaign} command="bid"
          defaults={{ product: item.id, amount: amountText(value(item)),
            placement: name === "Поиск" ? "search" : name === "Рекомендации" ? "recommendations" : name === "Все зоны" ? "combined" : undefined }} />}
        {showAdvice && name === "Поиск" && <WbBidRecommendation storeId={shop.id} campaignId={campaign.id}
          sku={item.id} current={value(item)} saved={item.bidRecommendation} />}</>,
    };
  }) : [];
  return <section>
    <h3>Настройки кампании</h3>
    <div className="header-actions">
      {(["rename", "start", "pause", "stop"] as const).filter(can).map(command =>
        <InlineCampaignField key={command} shop={shop} campaign={campaign} command={command} />)}
    </div>
    {settings.length > 0 ? <dl className="campaign-settings-grid campaign-settings-details">{settings.map((item, index) => {
      const command = settingField(item.name);
      return <div key={item.name + index}><dt>{item.name}</dt><dd>{item.value}
        {command && can(command) && <InlineCampaignField shop={shop} campaign={campaign} command={command}
          defaults={command === "dates" ? dates : { amount: command === "budget" && shop.marketplace === "wildberries" ? undefined : amountText(item.value) }} />}
      </dd></div>;
    })}</dl>
      : <p className="card-sub">Площадка пока не передала настройки кампании.</p>}
    {shop.marketplace === "wildberries" && finance && <div className="section-data-action">
      <h4>Автопополнение бюджета</h4>
      <p className="card-sub">Включите или выключите автопополнение в настройках кампании в ВБ. Ищите кампанию по названию или номеру {campaign.id}. Статус автопополнения в API ВБ недоступен.</p>
      <a className="btn btn-card-action" href="https://cmp.wildberries.ru/campaigns/list/all" target="_blank" rel="noopener noreferrer">Настроить автопополнение в ВБ ↗</a>
      <p className="card-sub">В кабинете ВБ счёт и баланс для взаимозачёта показаны вместе. <a href="https://cmp.wildberries.ru/campaigns/finances">Финансы ВБ Продвижения</a></p>
    </div>}
    <h3>{isProducts ? "Товары кампании" : "Объекты кампании"}</h3>
    {isProducts && !!campaign.details?.items?.length && <p className="card-sub">
      Доступный остаток на складах {shop.marketplace === "ozon" ? "Ozon FBO" : "ВБ FBW"}.
      {campaign.details.stockUpdatedAt && <> Последняя выгрузка · {new Date(campaign.details.stockUpdatedAt).toLocaleString("ru-RU")}.</>}
    </p>}
    {campaign.details?.stockIssue && <p className="card-sub" role="status">Остатки · {campaign.details.stockIssue}</p>}
    {shop.marketplace === "wildberries" && finance && !!details?.items?.length &&
      <WbClusterSettings storeId={shop.id} campaignId={campaign.id} products={details.items} editable={Boolean(canManage)} />}
    {can("add") && <CampaignProductAddition shop={shop} campaign={campaign} />}
    {can("remove") && <InlineCampaignField shop={shop} campaign={campaign} command="remove" />}
    {(["budget", "daily-limit", "dates", "placements"] as const).filter(command =>
      can(command) && !settings.some(item => settingField(item.name) === command)).map(command =>
      <InlineCampaignField key={command} shop={shop} campaign={campaign} command={command} />)}
    {can("bid") && parameters.length === 0 && <InlineCampaignField shop={shop} campaign={campaign} command="bid" />}
    {!details && <p className="card-sub" role="status">Информация о составе кампании пока недоступна.</p>}
    {details?.detail && <p className="card-sub" role={details.pending ? "status" : undefined}>{details.detail}</p>}
    {details?.stale && <p className="card-sub" role="status">Показаны сохранённые настройки. Идёт обновление.</p>}
    {campaign.type === "SEARCH_PROMO" && details?.itemKind === "objects" && <p className="card-sub">Ozon передаёт ставки за заказ в отчёте по товарам магазина. В этой карточке доступны объекты кампании.</p>}
    {details?.items?.length === 0 && <p className="card-sub">{isProducts ? "Площадка не вернула товары для этой кампании." : "Площадка не вернула объекты этой кампании."}</p>}
    {!!details?.items?.length && <SortableTable label={isProducts ? "Товары кампании" : "Объекты кампании"}
      rows={details.items} rowKey={item => item.id}
      rowClassName={item => isProducts && item.availableStock === 0 && !item.stockIncomplete && !item.stockStale ? "campaign-item-out-of-stock" : undefined}
      columns={[
        { key: "title", title: isProducts ? "Товар" : "Объект", value: item => item.title || item.sellerSku || item.id },
        { key: "sku", title: "Артикул", value: item => item.sellerSku },
        { key: "id", title: "ID на площадке", value: item => item.id },
        ...(isProducts ? [{ key: "stock", title: "На складах площадки", numeric: true, value: (item: CampaignItem) => item.availableStock,
          render: (item: CampaignItem) => item.availableStock == null ? "Остаток не подтверждён"
            : item.stockStale ? quantity(item.availableStock) + " шт. · по последней выгрузке"
            : item.availableStock === 0 && !item.stockIncomplete ? "0 шт. · Нет наличия"
            : (item.stockIncomplete ? "От " : "") + quantity(item.availableStock) + " шт." }] : []),
        ...(details.items.some(item => item.placementCost !== undefined) ? [{
          key: "placement", title: "Платное размещение", numeric: true, value: (item: CampaignItem) => item.placementCost,
          render: (item: CampaignItem) => item.placementCost === undefined ? "—"
            : <Link href={`/inventory/ozon-placement/${shop.id}`}>{money(item.placementCost)} →</Link>,
        }] : []),
        ...parameters,
      ]} />}
  </section>;
}

function ShopImpressions({ shop, previous, dates, previousDates }: { shop: Shop; previous?: Shop; dates: string[]; previousDates: string[] }) {
  const isOzon = shop.marketplace === "ozon";
  const title = isOzon ? "Показы рекламы · все места размещения" : "Показы рекламы в поиске";
  const days = (rows: Day[]) => isOzon ? rows : rows.filter(day => day.placement === "search");
  return <Chart title={title} dates={dates} data={series(days(shop.days), "views", dates)}
    previous={series(days(previous?.days ?? []), "views", previousDates)} />;
}

const searchNeedsRefresh = (report: Pick<SearchReport, "pending" | "sync">) =>
  Boolean(report.pending || (report.sync?.stale && report.sync.state !== "blocked"));

function searchComparison(report: Pick<SearchReport, "terms" | "from" | "to" | "partial" | "pending" | "sync"> | undefined,
  comparison: typeof report, metric: "buyers" | "clicks") {
  const ready = (data: typeof report) => Array.isArray(data?.terms) && !data?.partial && !data?.pending && !data?.sync?.stale && !!data?.from && !!data?.to;
  const comparable = ready(report) && ready(comparison) && calendarDays(report!.from!, report!.to!).length === calendarDays(comparison!.from!, comparison!.to!).length;
  const normalize = (text: string) => text.normalize("NFC").trim().toLocaleLowerCase("ru").replace(/\s+/g, " ");
  const byPhrase = new Map<string, number | null>();
  if (comparable) for (const term of comparison!.terms!) {
    const key = normalize(term.text);
    byPhrase.set(key, byPhrase.has(key) ? null : term[metric] ?? null);
  }
  return {
    comparable,
    prior: (text: string) => byPhrase.get(normalize(text)),
    render(term: NonNullable<SearchReport["terms"]>[number]) {
      const prior = byPhrase.get(normalize(term.text));
      if (!comparable) return "Ждём сопоставимый период";
      if (prior === undefined) return "Фразы не было в отчёте";
      if (prior === null || term[metric] == null) return "Показатель недоступен";
      const diff = change(term[metric], prior);
      return <>{quantity(prior)}{diff !== null && " · " + (diff > 0 ? "+" : "") + diff.toLocaleString("ru", { maximumFractionDigits: 1 }) + "%"}</>;
    },
  };
}

function ShopSearchTerms({ shop, period, sku, term, from, to, onSelectSku, clearTerm }: {
  shop: Shop; period: "current" | "previous"; sku: string; term?: string; from?: string; to?: string;
  onSelectSku: (sku: string) => void; clearTerm?: () => void;
}) {
  const [products, setProducts] = useState<{ storeId: number; rows: SearchReport["products"] }>();
  const isOzon = shop.marketplace === "ozon";
  const path = "/api/marketplace/promotion/search-terms?" +
    new URLSearchParams({ storeId: String(shop.id), period, ...(sku ? { sku } : {}), ...(from && to ? { from, to } : {}) });
  const saved = useSavedReport<SearchReport>(path, searchNeedsRefresh);
  const report = saved?.data;
  const shift = (day: string) => new Date(Date.parse(day) - 14 * 86400_000).toISOString().slice(0, 10);
  const previous = useSavedReport<SearchReport>(period === "current" && report?.terms && report.from && report.to && (!isOzon || report.sku)
    ? "/api/marketplace/promotion/search-terms?" + new URLSearchParams({
      storeId: String(shop.id), period: "previous", from: shift(report.from), to: shift(report.to), ...(isOzon ? { sku: report.sku! } : {}),
    }) : "", searchNeedsRefresh);
  const comparison = searchComparison(report, previous?.data, isOzon ? "buyers" : "clicks");
  const choices = report?.products.length ? report.products : products?.storeId === shop.id ? products.rows : [];
  useEffect(() => {
    if (report?.products.length) setProducts({ storeId: shop.id, rows: report.products });
  }, [shop.id, report]);
  const terms = report?.terms?.filter(row => !term || row.text === term) ?? [];
  const selectedProduct = choices.find(item => item.sku === (report?.sku ?? sku));
  const reportDates: Record<string, string> = report?.from && report.to ? { searchFrom: report.from, searchTo: report.to } : {};
  const searchOrigin = new URLSearchParams({ period, store: String(shop.id), ...reportDates, ...(report?.sku ? { sku: report.sku } : {}) });
  const columns: SortColumn<NonNullable<SearchReport["terms"]>[number]>[] = [
    { key: "text", title: isOzon ? "Запрос" : "Кластер", value: row => row.text },
  ];
  const metrics = isOzon ? [["buyers", "Искали товар"], ["views", "Увидели товар"], ["orders", "Заказы"]] as const
    : [["views", "Показы"], ["clicks", "Клики"], ["orders", "Заказы"]] as const;
  for (const [key, title] of metrics) if (terms.some(row => row[key] !== null)) {
    columns.push({ key, title, numeric: true, value: row => row[key], render: row => quantity(row[key]) });
  }
  if (period === "current") columns.push({ key: "compare", title: isOzon ? "Искали раньше · изменение" : "Клики раньше · изменение",
    value: row => comparison.prior(row.text), render: comparison.render, numeric: true });
  if (!isOzon) columns.push({ key: "campaigns", title: "Кампании", sortable: false, value: () => null, render: row => {
    const known = (row.campaignIds ?? []).filter(id => /^\d{1,20}$/.test(id));
    return known.length ? <ul>{known.map(id => <li key={id}>
      <Link href={`/promotion/campaigns/${shop.id}/${id}?` + new URLSearchParams({ period, return: "search", term: row.text, ...reportDates })}>
        {shop.campaigns.find(campaign => campaign.id === id)?.name ?? "Кампания №" + id}
      </Link></li>)}</ul> : <small>В выгрузке нет связи с кампанией</small>;
  } });
  return <section>
    <h3>{isOzon ? "Поисковые запросы по товару" : "Поисковые кластеры рекламы ВБ"}</h3>
    <p className="card-sub">{isOzon
      ? "Seller API · запросы, которые Ozon связал с выбранным товаром. Показы рекламы по всем размещениям показаны отдельно."
      : "Кластеры из рекламного отчёта ВБ. Один кластер может объединять несколько поисковых фраз."}</p>
    {isOzon && choices.length > 0 && <select className="select" aria-label="Товар для поисковых запросов"
      value={sku || report?.sku || choices[0]?.sku || ""} onChange={event => onSelectSku(event.target.value)}>
      {choices.map(item => <option key={item.sku} value={item.sku}>{item.sellerSku} · {item.name}</option>)}
    </select>}
    {isOzon && selectedProduct && <Link className="btn btn-card-action" href={"/products/catalog?" + new URLSearchParams({
      store: String(shop.id), article: selectedProduct.sellerSku, ozonSku: selectedProduct.sku, returnSearch: searchOrigin.toString(),
    })}>Открыть карточку товара →</Link>}
    <ReportRefreshError report={saved} />
    {isOzon && sku && saved?.error && !choices.length && <button className="btn btn-outline" type="button" onClick={() => onSelectSku("")}>
      Сбросить выбор товара
    </button>}
    {report?.detail && <p className="card-sub" role={report.pending ? "status" : undefined}>{report.detail}</p>}
    {!saved && <p className="card-sub" role="status">Загружаем поисковые запросы…</p>}
    {report?.from && report.to && <p className="card-sub">{report.from} — {report.to}</p>}
    {term && <p className="card-sub">Кластер «{term}». {report?.terms && !terms.length && "В текущей выгрузке отсутствует. "}
      <button type="button" className="btn btn-outline" onClick={clearTerm}>Все кластеры</button></p>}
    {comparison.comparable && <p className="card-sub">Сравнение · {previous?.data?.from} — {previous?.data?.to}</p>}
    {(report?.partial || report?.sync?.stale) && <p className="card-sub">
      {report.sync?.state === "blocked" ? "Показаны последние доступные данные. Обновление приостановлено."
        : "Показана доступная часть отчёта. Загрузка продолжается."}
    </p>}
    {report?.totals && <p className="card-sub">
      {report.totals.buyers !== null && <>Искали товар · <strong>{quantity(report.totals.buyers)}</strong></>}
      {report.totals.views !== null && <>{report.totals.buyers !== null && " · "}Увидели товар · <strong>{quantity(report.totals.views)}</strong></>}
    </p>}
    {report?.terms?.length === 0 && !report.detail && <p className="card-sub">За этот период площадка не вернула поисковых запросов.</p>}
    {terms.length > 0 && <SortableTable label={isOzon ? "Поисковые запросы товара Ozon" : "Поисковые кластеры ВБ"}
      rows={terms} columns={columns} rowKey={row => row.text} initialSort={{ key: isOzon ? "buyers" : "views", ascending: false }} />}
    {report?.terms && <SearchTermChart terms={report.terms} field={isOzon ? "buyers" : "clicks"}
      title={isOzon ? "Фразы по числу покупателей, искавших товар" : "Кластеры рекламы ВБ по кликам"} />}
  </section>;
}

function SearchTermChart({ terms, field, title }: { terms: NonNullable<SearchReport["terms"]>; field: "buyers" | "clicks"; title: string }) {
  const rows = terms.filter(term => term[field] !== null).sort((a, b) => b[field]! - a[field]!).slice(0, 6);
  const max = Math.max(1, ...rows.map(term => term[field]!));
  if (!rows.length) return null;
  return <section className="section-data-chart">
    <h4>{title}</h4>
    <ul className="abc-shortlist">{rows.map(term => <li key={term.text}>
      <span>{term.text}<span className="search-term-bar" aria-hidden="true"><span style={{ width: term[field]! / max * 100 + "%" }} /></span></span>
      <strong>{quantity(term[field])}</strong>
    </li>)}</ul>
  </section>;
}

function AdPhrasesOzon({ shop, period, campaignId, onSelectCampaign }: {
  shop: Shop; period: "current" | "previous"; campaignId: string; onSelectCampaign: (campaignId: string) => void;
}) {
  const campaigns = shop.campaigns.filter(item => item.payment === "CPC" && item.searchPlacement);
  const availableCampaignId = campaigns.some(campaign => campaign.id === campaignId) ? campaignId : "";
  const saved = useSavedReport<Omit<SearchReport, "products">>(availableCampaignId ? "/api/marketplace/promotion/ad-phrases?" +
    new URLSearchParams({ storeId: String(shop.id), campaignId: availableCampaignId, period }) : "", searchNeedsRefresh);
  const report = saved?.data;
  const baseline = useSavedReport<Omit<SearchReport, "products">>(period === "current" && availableCampaignId && report?.terms
    ? "/api/marketplace/promotion/ad-phrases?" + new URLSearchParams({
      storeId: String(shop.id), campaignId: availableCampaignId, period: "previous",
    }) : "", searchNeedsRefresh);
  const comparison = searchComparison(report, baseline?.data, "clicks");
  return <section className="section-data-action">
    <h3>Поисковые фразы рекламы Ozon</h3>
    {campaigns.length ? <><p className="card-sub">Отчёт по рекламным запросам доступен через Performance API для CPC-кампаний с размещением в верхних позициях поиска.</p>
    <label>Кампания в поиске <select className="select" value={availableCampaignId} onChange={event => onSelectCampaign(event.target.value)}>
      <option value="">Выбрать кампанию</option>
      {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
    </select></label></> : <p className="card-sub">Для текста рекламных запросов нужна CPC-кампания с размещением в верхних позициях поиска.</p>}
    {campaignId && !availableCampaignId && <p className="card-sub" role="status">Выбранная кампания недоступна за этот период.</p>}
    <ReportRefreshError report={saved} />
    {availableCampaignId && !saved && <p role="status">Готовим данные кампании…</p>}
    {report?.detail && <p role="status">{report.detail}</p>}
    {report?.terms?.length === 0 && !report.pending && !report.detail && <p>За выбранный период площадка не вернула поисковых фраз.</p>}
    {report?.terms && <>
      <p className="card-sub">{report.from} — {report.to}</p>
      {comparison.comparable && <p className="card-sub">Сравнение · {baseline?.data?.from} — {baseline?.data?.to}</p>}
      <SearchTermChart terms={report.terms} field="clicks" title="Рекламные фразы по кликам" />
      {report.terms.length > 0 && <SortableTable label="Поисковые фразы рекламы Ozon" rows={report.terms}
        rowKey={term => term.text} initialSort={{ key: "clicks", ascending: false }} columns={[
          { key: "term", title: "Фраза", value: term => term.text },
          { key: "views", title: "Показы", value: term => term.views, numeric: true, render: term => quantity(term.views) },
          { key: "clicks", title: "Клики", value: term => term.clicks, numeric: true, render: term => quantity(term.clicks) },
          { key: "orders", title: "Заказы", value: term => term.orders, numeric: true, render: term => quantity(term.orders) },
          ...(period === "current" ? [{ key: "compare", title: "Клики раньше · изменение", numeric: true,
            value: (term: NonNullable<SearchReport["terms"]>[number]) => comparison.prior(term.text), render: comparison.render }] : []),
        ]} />}
    </>}
  </section>;
}

function CampaignDetails({ shop, previous, campaign, full, finance, canManage, dates, previousDates, period, embedded = false }: {
  shop: Shop; previous?: Shop; campaign: Campaign; full: boolean; finance: boolean; canManage?: boolean;
  dates: string[]; previousDates: string[]; period: "current" | "previous"; embedded?: boolean;
}) {
  const [expanded, setExpanded] = useState(full || embedded);
  const [hidden, setHidden] = useState<string[]>([]);
  const days = shop.days.filter(day => day.id === campaign.id);
  const previousDays = previous?.days.filter(day => day.id === campaign.id) ?? [];
  const currentDateSet = new Set(dates);
  const comparison = [...new Set([...previousDates, ...dates])].map(date => {
    const source = currentDateSet.has(date) ? days : previousDays;
    return { date, orders: series(source, "orders", [date])[0] ?? null,
      expense: finance ? series(source, "expense", [date])[0] ?? null : null };
  });
  const ratio = (rows: Day[], range: string[]) => {
    const expenses = series(rows, "expense", range);
    const byDay = range.map(date => completeSum(rows.filter(row => row.date === date).map(row => row.orderAmount)));
    const confirmed = expenses.flatMap((amount, index) => amount !== null && byDay[index] !== null ? [index] : []);
    const sum = confirmed.reduce((acc, index) => acc + byDay[index]!, 0);
    return { sum, expense: confirmed.reduce((acc, index) => acc + expenses[index]!, 0), keys: confirmed.join(","), days: confirmed.length };
  };
  const metricCharts: { id: "orders" | "expense" | "drr"; title: string; unit?: "money" | "percent" }[] = [
    { id: "orders", title: "Заказы из рекламы" },
    ...(finance ? [{ id: "expense", title: "Расходы", unit: "money" }, { id: "drr", title: "ДРР", unit: "percent" }] as const : []),
  ];
  return <article className={embedded ? "section-data-campaign" : "card section-data-campaign"}>
    {!embedded && <div className="card-head"><h3 className="card-title">{campaign.name}</h3><span>{states[campaign.status] ?? "Статус " + campaign.status}</span></div>}
    {metricCharts.map((metric) => {
      if (metric.id === "drr" && !expanded) return null;
      const visible = !hidden.includes(metric.id);
      const currentRatio = metric.id === "drr" ? ratio(days, dates) : undefined;
      const previousRatio = currentRatio ? ratio(previousDays, previousDates) : undefined;
      const toggle = { open: visible, change: () => setHidden(current => visible ? [...current, metric.id] : current.filter(id => id !== metric.id)) };
      const adChart = metric.id === "orders" && <AdOrdersChart finance={finance} ozon={shop.marketplace==="ozon"}
        toggle={shop.marketplace==="ozon" ? undefined : toggle} storeOrders={orderBase(shop, dates)}
        counts={{ dates, current:series(days,"orders",dates), comparison:series(previousDays,"orders",previousDates) }}
        amounts={{ dates, current:series(days,"orderAmount",dates), comparison:series(previousDays,"orderAmount",previousDates) }} />;
      return <div className="section-data-graph" key={metric.id}>
        {metric.id === "orders" ? shop.marketplace==="ozon" ? <OzonAttribution>{adChart}</OzonAttribution>
          : <>{adChart}{visible && <OrderComparisonDetails shops={[shop]} />}</>
          : <Chart title={metric.title} dates={dates} data={series(days, metric.id, dates)}
          previous={series(previousDays, metric.id, previousDates)} unit={metric.unit}
          inverse expenseShare={metric.id === "expense" ? {
            total: series(shop.days, "expense", dates),
            previousTotal: series(previous?.days ?? [], "expense", previousDates),
          } : undefined}
          ratioTotals={currentRatio ? {
            current: currentRatio.sum > 0 ? currentRatio.expense / currentRatio.sum * 100 : null,
            previous: previousRatio && previousRatio.keys === currentRatio.keys && previousRatio.sum > 0 ? previousRatio.expense / previousRatio.sum * 100 : null,
            days: currentRatio.days,
          } : undefined}
          toggle={toggle} />}
      </div>;
    })}
    {!full && !embedded && finance && <button className="btn btn-outline" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? "Свернуть ДРР" : "Показать ДРР"}
    </button>}
    {full && days.some(day => day.views != null || day.clicks != null || day.carts != null) && <details className="section-data-action">
      <summary>Статистика рекламы по дням</summary>
      <p className="card-sub">{shop.marketplace === "ozon" ? "Ozon Performance" : "ВБ Продвижение"} · статистика кампании по календарным дням.</p>
      <SortableTable<{ date: string; views: number | null; clicks: number | null; carts: number | null }> label="Статистика рекламы по дням" rows={dates.map(date => ({ date,
        views: completeSum(days.filter(row => row.date === date).map(row => row.views)),
        clicks: completeSum(days.filter(row => row.date === date).map(row => row.clicks)),
        carts: completeSum(days.filter(row => row.date === date).map(row => row.carts)),
      }))} rowKey={row => row.date} columns={[
        { key: "date", title: "Дата", value: row => row.date },
        { key: "views", title: "Показы", value: row => row.views, numeric: true, render: row => quantity(row.views) },
        { key: "clicks", title: "Клики", value: row => row.clicks, numeric: true, render: row => quantity(row.clicks) },
        ...(days.some(day => day.carts != null) ? [{ key: "carts", title: "Добавили в корзину", value: (row: { carts: number | null }) => row.carts, numeric: true, render: (row: { carts: number | null }) => quantity(row.carts) }] : []),
      ]} />
    </details>}
    {full ? <><WbCampaignPlanning key={shop.id + ":" + campaign.id} storeId={shop.id} campaignId={campaign.id} ozon={shop.marketplace === "ozon"}
      comparison={comparison} shop={shopLabel(shop) + " · " + campaign.name} conflicts={shop.actions} />
      {canManage && <PauseCampaign shop={shop} campaign={campaign} />}
      <CampaignSettings shop={shop} campaign={campaign} finance={finance} canManage={canManage} />
    </> : !embedded &&
      <Link className="btn btn-card-action" href={promotionLink(`/promotion/campaigns/${shop.id}/${campaign.id}`, period)}>Открыть настройки кампании →</Link>}
  </article>;
}

function CampaignDisclosure({ title, count, children, onToggle }: {
  title: string; count: number; children: ReactNode; onToggle: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  return <details className="campaign-disclosure" onToggle={event => {
    setOpen(event.currentTarget.open); onToggle(event.currentTarget.open);
  }}>
    <summary className="card campaign-disclosure-summary">{title} <span className="campaign-disclosure-count">({quantity(count)})</span></summary>
    {open && <div className="section-data-page">{children}</div>}
  </details>;
}

function CampaignList({ shop, previous, finance, dates, previousDates, period, canManage, todayReport }: {
  shop: Shop; previous?: Shop; finance: boolean; dates: string[]; previousDates: string[];
  period: "current" | "previous"; canManage?: boolean; todayReport?: Marketing;
}) {
  const [allExpanded, setAllExpanded] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const isOzon = shop.marketplace === "ozon";
  const listKey = 'navigator-campaigns:' + shop.id;
  const [query, setQuery] = useState(() => sessionStorage.getItem(listKey + ':query') ?? '');
  const [scheduledOnly, setScheduledOnly] = useState(() => sessionStorage.getItem(listKey + ':scheduled') === '1');
  const [openedGroups, setOpenedGroups] = useState<Set<string>>(new Set());
  const today = moscowDate();
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const todayShop = todayReport?.shops.find(item => item.id === shop.id);
  const statisticsAt = Date.parse(todayShop?.orderComparisonSources?.attributed.updatedAt ?? "");
  const reportThrough = todayReport && todayShop && Number.isFinite(statisticsAt)
    && !todayShop.errors.some(reason => /^(Статистика|Кампании) —/.test(reason))
    ? moscowDate(statisticsAt) : "";
  const ozonHasOrderMetric = isOzon && (todayShop?.days.length === 0 || todayShop?.days.some(day => day.orders != null));
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !shop.campaigns.length) return;
    restored.current = true;
    const top = Number(sessionStorage.getItem(listKey + ':scroll'));
    if (!(top > 0)) return;
    const frame = requestAnimationFrame(() => window.scrollTo(0, top));
    return () => cancelAnimationFrame(frame);
  }, [listKey, shop.campaigns.length]);
  const remember = () => sessionStorage.setItem(listKey + ':scroll', String(window.scrollY));
  const renderCampaign = (campaign: Campaign) => {
    const open = overrides[campaign.id] ?? allExpanded;
    const current = shop.days.filter(day => day.id === campaign.id);
    const prior = previous?.days.filter(day => day.id === campaign.id) ?? [];
    const metrics = (rows: Day[], range: string[]) => {
      const summarize = (key: "orders" | "orderAmount" | "expense") =>
        completeSum(series(rows, key, range).filter((value) => value !== null));
      const expenses = series(rows, "expense", range);
      const amounts = series(rows, "orderAmount", range);
      const comparable = expenses.flatMap((value, index) => value !== null && amounts[index] !== null ? [index] : []);
      const spend = completeSum(comparable.map(index => expenses[index]));
      const revenue = completeSum(comparable.map(index => amounts[index]));
      return { orders: summarize("orders"), amount: summarize("orderAmount"), expense: summarize("expense"),
        drr: spend !== null && revenue !== null && revenue > 0 ? spend / revenue * 100 : null };
    };
    const values = metrics(current, dates), previousValues = metrics(prior, previousDates);
    const latestCampaign = todayShop?.campaigns.find(item => item.id === campaign.id);
    const dailyRows = todayShop?.days.filter(day => day.id === campaign.id) ?? [];
    // A successful daily report may omit a campaign/day with no orders.
    // A present row with a missing metric still represents unknown data.
    const isCoveredCampaign = Boolean(latestCampaign && (isOzon ? ozonHasOrderMetric : ["7", "9", "11"].includes(latestCampaign.status)));
    const [dayCount, priorDay] = [today, yesterday].map(date => {
      const rows = dailyRows.filter(row => row.date === date);
      if (rows.length > 0) return completeSum(rows.map(row => row.orders));
      return todayReport && isCoveredCampaign && date >= todayReport.from && date <= todayReport.to && date <= reportThrough ? 0 : null;
    });
    const dayDelta = dayCount === 0 && priorDay === 0 ? 0 : change(dayCount, priorDay);
    const rows = [["orders", isOzon ? "Заказы по атрибуции" : "Заказы"], ...(finance ? [["amount", isOzon ? "Сумма по атрибуции" : "Сумма заказов"], ["expense", "Расходы"], ["drr", "ДРР"]] : [])] as [keyof typeof values, string][];
    return <article className="card campaign-overview" key={campaign.id}>
        <div className="card-head">
          <h3>{isOzonUntitledCampaign(campaign) ? "Кампания #" + campaign.id : campaign.name}</h3>
          <div className="campaign-statuses">
            <span>{states[campaign.status] ?? "Статус " + campaign.status}</span>
            {campaign.scheduleEnabled && <span className="campaign-schedule-badge">Показы по времени</span>}
            {canManage && <PauseCampaign shop={shop} campaign={campaign} />}
          </div>
        </div>
        <p className="card-sub">Период {dates[0] && shortDate(dates[0])} — {dates.at(-1) && shortDate(dates.at(-1)!)} · {dates.length} дн.</p>
        <dl className="campaign-settings-grid">{rows.map(([key, title]) => {
          const value = values[key], priorValue = previousValues[key], delta = change(value, priorValue);
          if (key === "orders") return <div key={key}><dt>{title}</dt><dd className="campaign-orders-values">
            <span className="campaign-orders-period">{value === null ? "—" : quantity(value)}
              {delta !== null && <> <MetricDelta value={delta} /></>}</span>
            {isOzon ? <details className="campaign-order-attribution">
              <summary>Сегодня и вчера по рекламному отчёту</summary>
              <p className="card-sub">Сегодня · {dayCount === null ? "—" : quantity(dayCount)} · вчера · {priorDay === null ? "—" : quantity(priorDay)}
                {dayDelta !== null && <> <MetricDelta value={dayDelta} /></>}</p>
              <p className="card-sub">Заказы с датой оформления видны в сводке магазина.</p>
            </details> : <span className="campaign-orders-today">
              <span><strong>Сегодня, МСК · {dayCount === null ? "—" : quantity(dayCount)}</strong>
                {dayDelta !== null && <> <span className="campaign-daily-delta" title="Изменение к вчерашнему дню">
                  <MetricDelta value={dayDelta} /><span className="sr-only"> к вчерашнему дню</span>
                </span></>}</span>
              <span>{dayCount === null ? "Ждём отчёт площадки" :
                priorDay === null ? "За вчера данных пока нет" : "Вчера " + quantity(priorDay) +
                  (priorDay === 0 && dayCount > 0 ? " · +" + quantity(dayCount) + " шт. роста с нуля" : "")}</span>
            </span>}
          </dd></div>;
          return <div key={key}><dt>{title}</dt><dd>{value === null ? "—" : key === "drr" ? quantity(value) + "%" : money(value)}
            {delta !== null && <> <MetricDelta value={delta} inverse={key === "expense" || key === "drr"} /></>}</dd></div>;
        })}</dl>
        <button className="btn btn-outline" type="button" aria-expanded={open}
          onClick={() => setOverrides((state) => ({ ...state, [campaign.id]: !open }))}>{open ? "Свернуть графики" : "Развернуть графики"}</button>
        {open && <CampaignDetails shop={shop} previous={previous} campaign={campaign} full={false} embedded
          finance={finance} dates={dates} previousDates={previousDates} period={period} />}
        <Link className="btn btn-card-action" href={promotionLink(`/promotion/campaigns/${shop.id}/${campaign.id}`, period)}
          onClick={remember}>Открыть настройки кампании →</Link>
      </article>;
  };
  const renderTypes = (campaigns: Campaign[]) => {
    const byType = new Map<string, Campaign[]>();
    for (const campaign of campaigns) {
      const group = byType.get(campaign.type) ?? [];
      group.push(campaign);
      byType.set(campaign.type, group);
    }
    return [...byType].map(([type, items]) => <section className="section-data-page" key={type}>
      <h2 className="campaign-type-heading">
        {campaignTypes[type.toLowerCase()] ?? campaignTypes[type] ?? (type || "Кампании")}
      </h2>
      {items.map(renderCampaign)}
    </section>);
  };
  if (!shop.campaigns.length) return <p>Нет доступных кампаний.</p>;
  const search = query.trim().toLocaleLowerCase("ru-RU");
  const matching = shop.campaigns.filter(campaign => (!scheduledOnly || campaign.scheduleEnabled)
    && (!search || [campaign.name, campaign.id, ...(campaign.details?.items ?? []).flatMap(item => [item.sellerSku ?? "", item.id])]
      .some(value => value.toLocaleLowerCase("ru-RU").includes(search))));
  const archived = matching.filter(isPastCampaign);
  const live = matching.filter(campaign => !isPastCampaign(campaign));
  const scheduled = live.filter(campaign => campaign.scheduleEnabled && !isOrderPayment(campaign));
  const paidForOrders = live.filter(isOrderPayment);
  const stopped = live.filter(campaign => isOzon && isPausedOzon(campaign) && !campaign.scheduleEnabled && !isOrderPayment(campaign));
  const active = live.filter(campaign => !scheduled.includes(campaign) && !paidForOrders.includes(campaign) && !stopped.includes(campaign));
  const userCampaigns = active.filter(campaign => !isOzonReferralCampaign(campaign) && !isOzonUntitledCampaign(campaign))
    .sort((first, second) => campaignOrder(first) - campaignOrder(second));
  const referralCampaigns = active.filter(isOzonReferralCampaign);
  const untitledCampaigns = active.filter(campaign => !isOzonReferralCampaign(campaign) && isOzonUntitledCampaign(campaign));
  const closedGroups: Array<[string, Campaign[]]> = [
    ["orders", paidForOrders], ["stopped", stopped], ["ref", referralCampaigns], ["untitled", untitledCampaigns], ["archive", archived],
  ];
  const visible = [...scheduled, ...(isOzon ? userCampaigns : active),
    ...closedGroups.flatMap(([key, items]) => openedGroups.has(key) ? items : [])];
  const graphsOpen = visible.some(campaign => overrides[campaign.id] ?? allExpanded);
  const disclosure = (key: string, title: string, items: Campaign[]) => items.length > 0 &&
    <CampaignDisclosure title={title} count={items.length} onToggle={open => setOpenedGroups(before => {
      const next = new Set(before); if (open) next.add(key); else next.delete(key); return next;
    })}>{items.map(renderCampaign)}</CampaignDisclosure>;

  return <>
    <div className="header-actions">
      <label>Найти кампанию<input className="input" type="search" value={query} placeholder="Название, ID или известный артикул"
        onChange={event => {
          setQuery(event.target.value);
          sessionStorage.setItem(listKey + ':query', event.target.value);
          sessionStorage.removeItem(listKey + ':scroll');
        }} /></label>
      <label><input type="checkbox" checked={scheduledOnly} onChange={event => {
        setScheduledOnly(event.target.checked);
        sessionStorage.setItem(listKey + ':scheduled', event.target.checked ? '1' : '0');
        sessionStorage.removeItem(listKey + ':scroll');
      }} /> Только с расписанием</label>
    </div>
    {!matching.length && <p className="card-sub">По этому фильтру кампаний нет.</p>}
    {matching.length > 0 && <div className={"campaign-graph-controls" + (graphsOpen ? " is-sticky" : "")}>
      <button type="button" className="btn btn-primary" aria-expanded={graphsOpen}
        onClick={() => { setAllExpanded(!graphsOpen); setOverrides({}); }}>{graphsOpen ? "Свернуть графики" : "Развернуть графики"}</button>
    </div>}
    {scheduled.length > 0 && <section className="section-data-page"><h2 className="campaign-status-heading">Показы по времени</h2>
      {scheduled.sort((first, second) => campaignOrder(first) - campaignOrder(second)).map(renderCampaign)}
    </section>}
    {isOzon ? <>
      <section className="section-data-page">
        <h2 className="campaign-status-heading">Ваши кампании</h2>
        {userCampaigns.length ? userCampaigns.map(renderCampaign) : <p className="card-sub">Нет пользовательских кампаний.</p>}
      </section>
      {disclosure("ref", "Кампании Ozon · REF_VK и REF_Blogger", referralCampaigns)}
      {disclosure("untitled", "Кампании Ozon без названия", untitledCampaigns)}
    </> : renderTypes(active.sort((first, second) => campaignOrder(first) - campaignOrder(second)))}
    {disclosure("orders", "Оплата за заказ", paidForOrders)}
    {disclosure("stopped", "Остановленные кампании", stopped)}
    {disclosure("archive", "Архивные кампании", archived)}
  </>;
}

const actionProductLabels = { price: "Изменить цену", add: "Добавить в акцию", remove: "Убрать из акции" };

type Opportunity = { id: string; name: string; sku: string; quantity?: number | null; image?: string | null; actions?: string[] };
type OpportunityResult = { products?: Opportunity[]; campaigns?: Array<{id: string; name: string}>;
  actions?: Array<{id: string; name: string}>; excludedAuto?: boolean; provisional?: boolean; message?: string;
  awaitingComposition?: boolean; stockCount?:number; includedStockCount?:number; stockPending?:boolean; stockUpdatedAt?:string };

function StoreProductChoice({ shop, mode, period, onOpenCampaign }: {
  shop: Shop; mode: "campaigns" | "actions"; period: "current" | "previous"; onOpenCampaign?: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const actionDialog = useRef<HTMLDialogElement>(null);
  const [loaded, setLoaded] = useState<OpportunityResult>();
  const [opened, setOpened] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [step, setStep] = useState<"list" | "existing" | "create">("list");
  const [target, setTarget] = useState("");
  const [actionDetail, setActionDetail] = useState<ActionDetail>();
  const campaigns = mode === "campaigns";
  const title = campaigns ? "Товары в наличии, не участвующие в продвижении" : "Товары, не участвующие в акциях";
  const params = new URLSearchParams({ storeId: String(shop.id), period });
  const products = loaded?.products ?? [];
  const targets = campaigns ? loaded?.campaigns ?? [] : (loaded?.actions ?? [])
    .filter(action => selection.every(id => products.find(product => product.id === id)?.actions?.includes(action.id)));
  const chosenCampaign = shop.campaigns.find(item => item.id === target);
  const detailUrl = "/api/marketplace/promotion/actions/" + target;
  const cap = campaigns ? 50 : 20;

  async function load() {
    setLoading(true);
    setError("");
    try {
      setLoaded(await workspaceRequest<OpportunityResult>("/api/marketplace/promotion/" +
        (campaigns ? "unpromoted" : "action-opportunities") + "?" + params));
    } catch (err) { setError((err as Error).message || "Список пока недоступен."); }
    finally { setLoading(false); }
  }

  async function prepareAction() {
    if (!target || loading) return;
    setLoading(true);
    setError("");
    try {
      const details = await workspaceRequest<ActionDetail>(detailUrl + "?" + params);
      if (details.sync?.stale || details.nextAttemptAt || details.errors.length ||
        selection.some(id => !details.products.some(item => item.id === id && item.commands?.includes("add"))))
        throw Error("Площадка обновила список кандидатов. Обновите список и проверьте выбор.");
      setActionDetail(details);
      dialog.current?.close();
    } catch (err) { setError((err as Error).message); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    if (actionDetail) actionDialog.current?.showModal();
  }, [actionDetail]);
  useEffect(() => {
    if (!opened || loading || (!loaded?.message && !loaded?.stockPending) || step !== "list") return;
    const timer = window.setTimeout(() => void load(), 30_000);
    return () => window.clearTimeout(timer);
  }, [opened, loading, loaded, step, shop.id, period]);

  return <>
    <button className="btn btn-primary" type="button" onClick={() => {
      setSelection([]); setStep("list"); setTarget(""); setQuery(""); setActionDetail(undefined);
      setOpened(true);
      dialog.current?.showModal(); void load();
    }}>{title}</button>
    <dialog ref={dialog} className="campaign-picker" aria-label={title} onClose={() => setOpened(false)}>
      <div className="window-title"><h3>{title}</h3><WindowClose onClose={()=>dialog.current?.close()}/></div><p className="card-sub">{shopLabel(shop)}</p>
      {loaded?.excludedAuto && <p className="card-sub">ВБ не передаёт участников автоакций. Их участие можно проверить в календаре ВБ.</p>}
      {loading && <p role="status">Проверяем выгрузку площадки…</p>}
      {(error || loaded?.message) && <p role="status">{error || loaded?.message}{" "}
        <button type="button" className="btn btn-outline" disabled={loading} onClick={() => void load()}>Обновить список</button></p>}
      {campaigns && loaded?.stockCount !== undefined && <p className="card-sub">Товаров с остатком · {loaded.stockCount}. Уже в рекламе по полученным спискам · {loaded.includedStockCount}.</p>}
      {!campaigns && loaded?.stockUpdatedAt && <p className="card-sub">
        Остатки площадки на {formatMoscowDateTime(loaded.stockUpdatedAt)}{loaded.stockPending && " · обновляются"}
      </p>}
      {step === "list" && !!products.length && <>
        <label>Найти товар <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Название или артикул" /></label>
        <p className="card-sub">Товаров в списке · {products.length}. Выбрано {selection.length} из {cap} за одну операцию.</p>
        <ul>{products.filter(item => (item.name + " " + item.sku).toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru")))
          .map(item => <li key={item.id}><label className="campaign-catalog-product"><input type="checkbox" checked={selection.includes(item.id)}
            disabled={selection.length >= cap && !selection.includes(item.id)} onChange={event => setSelection(current =>
              event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))} />
            <CampaignProductLabel showStock item={{ id:item.id, title:item.name, sellerSku:item.sku, image:item.image,
              availableStock:item.quantity, stockPartial:loaded?.stockPending }} /></label></li>)}</ul>
        <div className="header-actions">
          <button type="button" className="btn btn-primary" disabled={!selection.length || loading || loaded?.provisional} onClick={() => setStep("existing")}>
            {campaigns ? "Добавить в действующую рекламную кампанию" : "Выбрать акцию"}</button>
          {campaigns && <button type="button" className="btn btn-outline" disabled={!selection.length || loading || loaded?.provisional} onClick={() => setStep("create")}>
            Создать новую рекламную кампанию</button>}
        </div>
      </>}
      {!loading && (campaigns ? !loaded?.awaitingComposition : !loaded?.provisional) && loaded?.products?.length === 0 && <p>{campaigns ? "По полученным данным товаров с остатком вне этих кампаний нет." :
        "В каталоге нет товаров вне перечисленных акций."}</p>}
      {step === "existing" && <>
        <p>Выбрано товаров · {selection.length}</p>
        <label>{campaigns ? "Кампания" : "Акция"} <select value={target} onChange={event => { setTarget(event.target.value); setError(""); }}>
          <option value="">Выберите {campaigns ? "кампанию" : "акцию"}</option>
          {targets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {!targets.length && <p className="card-sub">Нет доступной {campaigns ? "кампании" : "акции"} для выбранных товаров.</p>}
        {campaigns && chosenCampaign && <CampaignForm key={target} shop={shop} campaign={chosenCampaign} command="add"
          initialProducts={selection} onAccepted={() => { dialog.current?.close(); onOpenCampaign?.(target); }} />}
        {!campaigns && <button type="button" className="btn btn-primary" disabled={!target || loading} onClick={() => void prepareAction()}>Проверить и добавить</button>}
      </>}
      {step === "create" && <>
        <p>Выбранные товары · {products.filter(item => selection.includes(item.id)).map(item => item.sku).join(", ")}</p>
        <CampaignForm shop={shop} command="create" initialProducts={selection} historyCampaigns={shop.campaigns} onCreated={id => {
          dialog.current?.close(); onOpenCampaign?.(id);
        }} />
      </>}
      <div className="header-actions">
        {step !== "list" && <button type="button" className="btn btn-outline" disabled={loading}
          onClick={() => { setStep("list"); setTarget(""); }}>К выбору товаров</button>}
        <button type="button" className="btn btn-outline" onClick={() => dialog.current?.close()}>Закрыть</button>
      </div>
    </dialog>
    {actionDetail && <ActionBatchPicker dialog={actionDialog} shop={shop}
      products={actionDetail.products.filter(item => selection.includes(item.id))} initialSelection={selection} finance
      url={detailUrl + "/batch-add?" + params} readUrl={detailUrl + "?" + params} onSaved={() => { setActionDetail(undefined); setLoaded(undefined); }} />}
  </>;
}

function ActionProductEditor({ product, voucher, wb, url, onSaved, initialCommand }: {
  product: ActionProduct; voucher?: boolean; wb: boolean; url: string; onSaved: () => void; initialCommand?: keyof typeof actionProductLabels;
}) {
  const [command, setCommand] = useState(initialCommand);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ message: string; error: boolean }>();
  const [review, setReview] = useState<{ price: string; stock: string }>();
  if (!command) return <div className="row-actions">
    {product.commands?.filter(key => initialCommand ? key === initialCommand : key !== "add")
      .map(key => <button type="button" className="btn btn-sm btn-outline" key={key} onClick={() => setCommand(key)}>{actionProductLabels[key]}</button>)}
  </div>;
  const needsPrice = !wb && (command !== "remove" || !voucher);
  const needsStock = voucher && command !== "remove";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    if (!review) {
      setReview({ price: String(fields.get("price") ?? ""), stock: String(fields.get("stock") ?? "") });
      return;
    }
    setBusy(true);
    setStatus(undefined);
    try {
      const receipt = await workspaceRequest<{ accepted: boolean; message: string }>(url, {
        method: "POST",
        body: JSON.stringify({ command, productId: product.id, price: review.price, stock: review.stock, confirmed: true }),
      });
      setStatus({ message: receipt.message, error: !receipt.accepted });
      if (receipt.accepted) onSaved();
    } catch (error) {
      setStatus({ message: error instanceof Error ? error.message : "Площадка не ответила.", error: true });
    } finally { setBusy(false); }
  }
  const actionPrice = needsPrice ? Number(review?.price) : product.limit;
  return <form onSubmit={submit} onChange={() => setReview(undefined)} className="action-product-form">
    <strong>{actionProductLabels[command]}</strong>
    <small>{product.name ?? product.sku ?? product.id} · {wb ? "ВБ" : "Ozon"}</small>
    <small>На складах площадки · {product.saleStock == null ? "остаток пока не подтверждён"
      : quantity(product.saleStock) + " шт." + (product.saleStockConfirmed ? "" : " по сохранённой выгрузке")}</small>
    {product.stock != null && <small>Для участия в акции · {quantity(product.stock)} шт.</small>}
    {Number(product.minimum) > 0 && <small>Наш минимум · {money(Number(product.minimum))}</small>}
    {needsPrice && <label>Предельная цена Ozon, ₽
      <input className="input" name="price" type="number" inputMode="decimal" step="0.01"
        min={command === "remove" ? (Math.round((product.limit ?? 0) * 100) + 1) / 100 : 0.01}
        max={command === "remove" ? undefined : product.limit ?? undefined}
        defaultValue={command === "remove" ? undefined : product.price ?? product.limit ?? undefined} required />
    </label>}
    {needsPrice && !voucher && <small>Ozon обновит предельную цену и в карточке товара.</small>}
    {needsPrice && command === "remove" && product.limit !== null && <small>Чтобы выйти из акции, укажите цену выше {money(product.limit)}.</small>}
    {needsStock && <label>Количество для промокода
      <input className="input" name="stock" type="number" min={Math.max(1, product.minStock ?? 0)} step={1}
        defaultValue={product.stock ?? product.minStock ?? undefined} required />
    </label>}
    {wb && product.limit !== null && <span>Цена по условиям ВБ {money(product.limit)}</span>}
    {review && <div className="section-data-action">
      <strong>Проверьте перед отправкой</strong>
      {needsPrice && <p>Предельная цена Ozon · {money(Number(review.price))}</p>}
      {needsStock && <p>Количество для промокода · {review.stock} шт.</p>}
      {Number(product.minimum) > 0 && actionPrice != null && actionPrice > 0 && actionPrice < Number(product.minimum) &&
        <p role="status">Цена по акции ниже вашего минимума.</p>}
      <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => setReview(undefined)}>Вернуться к условиям</button>
    </div>}
    {status && <p role={status.error ? "alert" : "status"}>{status.message}</p>}
    <div className="row-actions">
      <button type="submit" className="btn btn-sm btn-primary" disabled={busy || Boolean(status && !status.error)}>{review ? "Подтвердить" : "Предпросмотр"}</button>
      <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={() => { setCommand(undefined); setStatus(undefined); setReview(undefined); }}>Закрыть</button>
    </div>
  </form>;
}

function ActionProducts({ shop, actionId, period, finance, article }: { shop: Shop; actionId: string; period: string; finance: boolean; article?: string }) {
  const [refreshKey, setRefreshKey] = useState(0);
  const picker = useRef<HTMLDialogElement>(null);
  const batchPicker = useRef<HTMLDialogElement>(null);
  const [candidate, setCandidate] = useState("");
  const [query, setQuery] = useState(article ?? "");
  const shopId = shop.id;
  const wb = shop.marketplace === "wildberries";
  const basePath = `/api/marketplace/promotion/actions/${actionId}`;
  const report = useSavedReport<ActionDetail>(basePath + "?" + new URLSearchParams({ storeId: String(shopId), period }), actionNeedsRefresh, refreshKey);
  const details = report?.data;
  if (!details) return report?.error ? <ReportRefreshError report={report} />
    : <DataNotice state="loading" text="Проверяем участников акции и товары, которые можно добавить…" />;
  if (details.nextAttemptAt && !details.products.length) return <DataNotice state="loading"
    text={"Площадка ещё не передала список товаров. Следующая попытка " + formatMoscowDateTime(details.nextAttemptAt) + "."} />;
  const operationsReady = !report?.error && !details.nextAttemptAt && !details.sync?.stale && !details.errors.length;
  const products = details.products.map(product => operationsReady ? product : { ...product, commands: [] })
    .sort((a, b) => (b.placementAmount ?? 0) - (a.placementAmount ?? 0));
  const canManage = products.some(product => product.commands?.some(command => command !== "add"));
  const candidates = products.filter(product => !product.inAction && product.commands?.includes("add"));
  const currentCandidate = candidates.find(product => product.id === candidate);
  const commandUrl = basePath + "/command?" + new URLSearchParams({ storeId: String(shop.id) });
  const canBatch = !details.voucher && candidates.length > 1;
  const showBoost = !wb && products.some(product => product.boost != null || product.minBoost != null || product.maxBoost != null);
  return <>
    <ReportRefreshError report={report} />
    {products.length > 0 && <p className="card-sub">Участвуют · {quantity(products.filter(product => product.inAction).length)} из загруженных.
      {" "}Кандидаты · {quantity(products.filter(product => !product.inAction).length)} из загруженных.
      {details.sync?.updatedAt && " Список от " + formatMoscowDateTime(details.sync.updatedAt) + "."}</p>}
    {details.saleStockAt && <p className="card-sub">{details.saleStockSource} · {formatMoscowDateTime(details.saleStockAt)}.</p>}
    {(details.sync?.stale || details.nextAttemptAt) && !details.errors.length && <p role="status" className="card-sub">
      Показан сохранённый список. Действия появятся после обновления.{details.sync?.issue && " " + details.sync.issue}
    </p>}
    {details.errors.some(item => item.inAction !== undefined) && <p role="status" className="card-sub">
      Выгрузка товаров неполная. Изменения доступны после полной загрузки.
    </p>}
    {wb && products.length > 0 && <p className="card-sub">Календарь ВБ принимает добавление товаров по условиям акции. Цену продавца можно менять в разделе «Цены».</p>}
    {details.errors.map(item => <p className="card-sub" key={String(item.inAction)}>{item.inAction === undefined ? "" : item.inAction ? "Участвуют · " : "Можно добавить · "}{item.detail}</p>)}
    {candidates.length > 0 && <button className="btn btn-card-action" type="button" onClick={() => {
      setQuery(article ?? ""); setCandidate(candidates.find(product => product.sku === article)?.id ?? ""); picker.current?.showModal();
    }}>Добавить товары</button>}
    {canBatch && <button className="btn btn-outline" type="button" onClick={() => batchPicker.current?.showModal()}>
      Добавить сразу несколько товаров
    </button>}
    {canBatch && <ActionBatchPicker dialog={batchPicker} shop={shop} products={candidates} loadedAt={report?.receivedAt} finance={finance}
      url={basePath + "/batch-add?" + new URLSearchParams({ storeId: String(shop.id) })}
      readUrl={basePath + "?" + new URLSearchParams({ storeId: String(shop.id), period })}
      onSaved={() => setRefreshKey(key => key + 1)} />}
    {finance && !!products.length && <PromotionThreshold key={shop.id + ":" + actionId} shop={shop}
      products={products} stale={!operationsReady} />}
    <dialog ref={picker} className="campaign-picker" aria-label="Добавить товары в акцию">
      <div className="window-title"><h3>Товары, подходящие для акции</h3><WindowClose onClose={()=>picker.current?.close()}/></div>
      <input type="search" className="input" aria-label="Поиск товара для акции" placeholder="Название или артикул" value={query} onChange={event => setQuery(event.target.value)} />
      <ul>{candidates.filter(product => [product.name, product.sku, product.id].join(" ").toLowerCase().includes(query.trim().toLowerCase())).map(product =>
        <li key={product.id}><label><input type="radio" name="actionCandidate" checked={candidate === product.id} onChange={() => setCandidate(product.id)} />
          {product.name ?? "Товар " + product.id}{product.sku && " · " + product.sku}
          {product.placementAmount != null && " · Платное размещение FBO"}
          {product.saleStock != null ? " · на складах " + quantity(product.saleStock) + " шт."
            + (product.saleStockConfirmed ? "" : " по сохранённой выгрузке") : " · остаток пока не подтверждён"}
        </label></li>)}</ul>
      {currentCandidate && <ActionProductEditor key={currentCandidate.id} product={currentCandidate} wb={wb} voucher={details.voucher}
        initialCommand="add" url={commandUrl} onSaved={() => { picker.current?.close(); setRefreshKey(key => key + 1); }} />}
      <button className="btn btn-outline" type="button" onClick={() => picker.current?.close()}>Закрыть</button>
    </dialog>
    {details.products.length === 0 && details.errors.length === 0 && <p>В этой акции нет товаров магазина.</p>}
    {!products.length && <a className="btn btn-outline" href={wb ? "https://seller.wildberries.ru/" : "https://seller.ozon.ru/app/highlights/list"}>
      Проверить состав в кабинете площадки →
    </a>}
    {!!products.length && <details className="section-data-action">
      <summary>Готовность товаров к акции</summary>
      <SortableTable label="Проверка готовности товаров" rows={products}
        rowKey={product => product.id + ":" + product.inAction} limit={20} columns={[
          { key: "product", title: "Товар", value: product => product.name || product.sku || product.id },
          { key: "status", title: "Что проверить", value: product => actionReadiness(product, operationsReady, finance) },
          { key: "stock", title: "Подтверждённый остаток", value: product => product.stock, numeric: true },
          ...(finance ? [{ key: "price", title: "Порог акции", value: (product: ActionProduct) => product.limit, numeric: true,
            render: (product: ActionProduct) => money(product.limit) }] : []),
        ]} />
    </details>}
    {!!products.length && <SortableTable label="Товары акции" rows={products}
      rowKey={product => product.id + ":" + String(product.inAction)} columns={[
        { key: "product", title: "Товар", value: product => product.name ?? "Товар " + product.id,
          render: product => <>{product.name ?? "Товар " + product.id}
            {product.placementAmount != null && <p className="dashboard-coverage">Платное размещение FBO · {money(product.placementAmount)}</p>}</> },
        { key: "sku", title: "Артикул", value: product => product.sku },
        { key: "saleStock", title: "Остаток на складах площадки", value: product => product.saleStock, numeric: true,
          render: product => product.saleStock == null ? "Пока не подтверждён" : quantity(product.saleStock) + " шт."
            + (product.saleStockConfirmed ? "" : " по сохранённой выгрузке") },
        { key: "participation", title: "Участие", value: product => product.inAction ? "Участвует" : "Можно добавить",
          render: product => <>{product.inAction ? "Участвует" : "Можно добавить"}
            {product.quarantined && <p className="card-sub">Ozon указал карантин товара</p>}
            {/AUTO/i.test(product.addMode ?? "") && <p className="card-sub">{product.inAction ? "Автодобавлен" : "Автодобавление"}</p>}</> },
        { key: "otherActions", title: "Другие акции", value: product => product.otherActions?.map(action => action.name).join(", "),
          render: product => product.otherActions?.length ? <ul className="action-product-links">{product.otherActions.map(action => <li key={action.id}>
            <Link href={promotionLink("/promotion/actions/" + shop.id + "/" + action.id, period === "previous" ? "previous" : "current")}>{action.name}</Link>
          </li>)}</ul> : details.otherActionsComplete ? "Нет участия" : details.otherActionsWaiting ? "Участие уточняется" : "Данные неполные" },
        ...(finance ? [
          ...(!wb && products.some(product => product.currentPrice != null) ? [{
            key: "current", title: "Текущая цена Ozon", value: (product: ActionProduct) => product.currentPrice, numeric: true,
            render: (product: ActionProduct) => money(product.currentPrice ?? null),
          }] : []),
          { key: "price", title: wb ? "Цена по акции" : "Предельная цена Ozon", value: (product: ActionProduct) => product.price, numeric: true,
            render: (product: ActionProduct) => money(product.price && product.price > 0 ? product.price : null) },
          { key: "limit", title: "Порог акции", value: (product: ActionProduct) => product.limit, numeric: true,
            render: (product: ActionProduct) => money(product.limit && product.limit > 0 ? product.limit : null) },
          { key: "minimum", title: "Наш минимум", value: (product: ActionProduct) => Number(product.minimum) || null, numeric: true,
            render: (product: ActionProduct) => {
              const minimum = Number(product.minimum);
              const effective = product.inAction ? product.price : product.limit;
              return <>{minimum > 0 ? money(minimum) : "Не задана"}
                {minimum > 0 && effective != null && effective > 0 && effective < minimum && <p className="dashboard-coverage">
                  {product.inAction ? "Товар в акции ниже минимальной цены" : "Порог акции ниже минимальной цены"}
                </p>}</>;
            } },
        ] : []),
        ...(!wb && products.some(product => product.stock != null || product.minStock != null || product.recommendedStock != null) ? [{
          key: "stock", title: "Остаток для акции", value: (product: ActionProduct) => product.stock, numeric: true,
          render: (product: ActionProduct) => <>{product.stock == null ? '—' : quantity(product.stock) + ' шт.'}
            {product.minStock != null && <p className="card-sub">Минимум · {quantity(product.minStock)} шт.</p>}
            {product.recommendedStock != null && <p className="card-sub">Рекомендация Ozon · {quantity(product.recommendedStock)} шт.</p>}</>,
        }] : []),
        ...(showBoost ? [{ key: "boost", title: "Бустинг Ozon", value: (product: ActionProduct) => product.boost, numeric: true,
          render: (product: ActionProduct) => <>{product.boost == null ? "—" : quantity(product.boost) + "%"}
            {product.minBoost != null && product.maxBoost != null && <small className="card-sub"> · {quantity(product.minBoost)}–{quantity(product.maxBoost)}%</small>}
            {finance && product.minElastic != null && product.maxElastic != null &&
              <p className="card-sub">Цены для бустинга {money(product.minElastic)} — {money(product.maxElastic)}</p>}
          </> }] : []),
        ...(canManage ? [{ key: "actions", title: "Действия", sortable: false, value: () => null,
          render: (product: ActionProduct) => <ActionProductEditor product={product} wb={wb} voucher={details.voucher}
            url={commandUrl} onSaved={() => setRefreshKey(key => key + 1)} /> }] : []),
      ]} />}
  </>;
}

function ActionBatchPicker({ dialog, shop, products, url, readUrl, onSaved, loadedAt, finance, initialSelection = [] }: {
  dialog: { current: HTMLDialogElement | null }; shop: Shop; products: ActionProduct[]; url: string; readUrl: string; onSaved: () => void; loadedAt?: number; finance: boolean; initialSelection?: string[];
}) {
  const wb = shop.marketplace === "wildberries";
  const [selected, setSelected] = useState<string[]>(initialSelection);
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receipts, setReceipts] = useState<Record<string, string>>({});
  const [verification, setVerification] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);
  const chosen = products.filter(item => selected.includes(item.id));
  const actionPrice = (item: ActionProduct) => wb ? item.limit : item.limit && Math.min(item.limit, item.price && item.price > 0 ? item.price : item.limit);
  const market = wb ? "wildberries" : "ozon";
  const estimate = useSavedReport<CogsMinPriceResult>(finance && review ? "/api/cogs/min-prices?" +
    new URLSearchParams({storeId:String(shop.id),marketplace:market}) : "");
  const catalog = useSavedReport<StoreCatalog>(finance && review ? "/api/cogs/store-catalog?base=1" : "");
  const earnings = estimate?.data?.sources?.[market];
  const payoutRate = earnings && !earnings.pending && earnings.coveredStoreDays > 0 && earnings.coveredStoreDays === earnings.totalStoreDays &&
    earnings.revenue != null && earnings.payout != null && earnings.revenue > 0 && earnings.payout >= 0 && earnings.payout <= earnings.revenue
    ? earnings.payout / earnings.revenue : null;
  const economics = new Map(chosen.map(item => {
    const matches = catalog?.data?.cards?.filter(card => card.storeId === shop.id &&
      (card.externalId === item.id || Boolean(item.sku && card.sellerSku === item.sku))) ?? [];
    const ids = new Set(matches.map(card => card.productId).filter(Boolean));
    const row = ids.size === 1 ? estimate?.data?.rows?.find(entry=>ids.has(entry.productId)) : undefined;
    const cost = row && Number.isFinite(row.unitCost) && row.unitCost > 0 ? row.unitCost : null;
    const price = actionPrice(item);
    const deductions = price != null && payoutRate != null ? Math.round(price * (1 - payoutRate) * 100) / 100 : null;
    const margin = price != null && cost != null && deductions != null ? Math.round((price - cost - deductions) * 100) / 100 : null;
    return [item.id,{cost,deductions,margin}];
  }));
  const calculated = [...economics.values()].filter(result=>result.margin !== null);
  const threshold = (item: ActionProduct) => Math.round(Number(item.minimum) * 100) / 100;
  const validPrice = (item: ActionProduct) => actionPrice(item) != null && actionPrice(item)! > 0 && actionPrice(item)! >= threshold(item);
  const blocked = chosen.some(item => !validPrice(item) || item.stock === 0 || item.quarantined ||
    item.stock != null && item.minStock != null && item.stock < item.minStock);
  const ready = chosen.filter(item => validPrice(item) && item.stock != null && item.stock > 0 &&
    !(item.minStock != null && item.stock < item.minStock)).length;
  async function confirm() {
    if (!review || !chosen.length || blocked || busy || Object.keys(receipts).length > 0) return;
    setError(""); setBusy(true);
    try {
      const result = await workspaceRequest<{ receipts: { productId: string; accepted: boolean; rejected?: string; uploadId?: string }[] }>(url, {
        method: "POST", body: JSON.stringify({ confirmed: true, items: chosen.map(item => ({
          productId: item.id, ...(wb ? {} : { price: actionPrice(item)!.toFixed(2) }),
        })) }),
      });
      setReceipts(Object.fromEntries(result.receipts.map(item => [item.productId, item.accepted ?
        item.uploadId ? "ВБ принял задачу № " + item.uploadId : "Площадка приняла команду" :
        item.rejected ?? "Результат неизвестен. Проверьте участие перед повтором."])));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось подтвердить результат."); }
    finally { setBusy(false); }
  }
  async function checkResult() {
    if (checking) return;
    setChecking(true); setError("");
    try {
      const result = await workspaceRequest<ActionDetail>(readUrl);
      const confirmed = !result.sync?.stale && !result.nextAttemptAt && !result.errors.length;
      setVerification(Object.fromEntries(chosen.map(item => [item.id, confirmed && result.products.some(p => p.id === item.id && p.inAction)
        ? "Повторная выгрузка подтвердила участие." : confirmed ? "Площадка пока не показала товар среди участников." : "Проверка ждёт полной выгрузки."])));
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Проверка участия недоступна."); }
    finally { setChecking(false); }
  }
  function close() {
    const submitted = Object.keys(receipts).length > 0 || Boolean(error);
    setSelected([]); setReview(false); setReceipts({}); setVerification({}); setQuery(""); setError("");
    if (submitted) onSaved();
  }
  return <dialog ref={dialog} className="campaign-picker" aria-label="Добавить несколько товаров в акцию"
    onClose={close} onCancel={event => { if (busy || checking) event.preventDefault(); }}>
    <div className="window-title"><h3>{review ? "Проверьте цены перед добавлением" : "Добавить несколько товаров"}</h3><WindowClose onClose={()=>dialog.current?.close()} disabled={busy||checking}/></div>
    <p className="card-sub">{shopLabel(shop)} · выбрано {selected.length} из 20</p>
    {review && <p className="card-sub">По подтверждённым условиям готовы {ready} из {chosen.length}. Остаток и пересечения с акциями показаны по доступным данным.
      {loadedAt && " Список получен " + formatMoscowDateTime(loadedAt) + "."}</p>}
    {review && finance && <p className="card-sub" role="status">
      Оценка экономики · рассчитано {calculated.length} из {chosen.length}, убыточных или без запаса маржи {calculated.filter(item=>item.margin! <= 0).length}.
      {estimate?.data?.from && <> Коэффициент удержаний по завершённым дням {estimate.data.from} — {estimate.data.to} этого магазина.</>}
      {' '}Расчёт на штуку, фактические расходы акции могут отличаться.
    </p>}
    {review ? <ul>{chosen.map(item => <li key={item.id}>
      <strong>{item.name || item.sku || item.id}</strong>
      {finance && <p>Сейчас {money(item.currentPrice ?? item.price)} → в акции {money(actionPrice(item))} · Наш минимум {money(Number(item.minimum) || null)}</p>}
      {finance && (() => {
        const result = economics.get(item.id)!;
        return <p className="card-sub">Себестоимость {money(result.cost)} · оценка удержаний {money(result.deductions)} · {
          result.margin === null ? (result.cost === null ? "Нет подтверждённой себестоимости" : "Не хватает данных по удержаниям")
            : result.margin < 0 ? "Убыточно по оценке · " + money(result.margin) : result.margin === 0 ? "Без запаса маржи"
              : "Положительный результат по оценке · " + money(result.margin)
        }</p>;
      })()}
      {!validPrice(item) && <p role="alert">{actionPrice(item) == null || actionPrice(item)! <= 0 ? "Цена акции не подтверждена." : "Цена ниже внутреннего минимума."}</p>}
      <p className="card-sub">{item.stock == null ? "Остаток для акции не подтверждён." : "Остаток для акции · " + quantity(item.stock) + " шт."}
        {item.minStock != null && " Требуется · " + quantity(item.minStock) + " шт."}
        {item.stock === 0 && " Сейчас товара нет."}</p>
      <p className="card-sub">{item.otherActions?.length ? "Другие акции · " + item.otherActions.map(action => action.name).join(", ")
        : item.otherActions ? "Другие акции не найдены в выгрузке." : "Участие в других акциях не подтверждено."}</p>
      {receipts[item.id] && <p role="status">{receipts[item.id]}</p>}
      {verification[item.id] && <p role="status">{verification[item.id]}</p>}
    </li>)}</ul> : <>
      <input type="search" className="input" aria-label="Найти товар в акции" value={query} onChange={event => setQuery(event.target.value)} />
      <ul>{products.filter(item => [item.name, item.sku, item.id].join(" ").toLowerCase().includes(query.trim().toLowerCase()))
        .map(item => <li key={item.id}><label><input type="checkbox" checked={selected.includes(item.id)}
          disabled={!selected.includes(item.id) && selected.length >= 20}
          onChange={event => setSelected(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />
          {[item.name, item.sku, item.id].filter(Boolean).join(" · ")}
        </label></li>)}</ul>
    </>}
    {error && <p role="alert">{error}</p>}
    <div className="header-actions">
      {!review ? <button type="button" className="btn btn-primary" disabled={!chosen.length} onClick={() => setReview(true)}>Проверить выбранные товары</button>
        : Object.keys(receipts).length === 0 && <>
          <button type="button" className="btn btn-outline" disabled={busy || Boolean(error)} onClick={() => setReview(false)}>Назад</button>
          <button type="button" className="btn btn-primary" disabled={busy || blocked || Boolean(error)} onClick={() => void confirm()}>
            {busy ? "Ждём ответ площадки…" : "Подтвердить добавление"}
          </button>
        </>}
      {Object.keys(receipts).length > 0 && <button type="button" className="btn btn-outline" disabled={checking}
        onClick={() => void checkResult()}>{checking ? "Сверяем участие…" : "Сверить участие по новой выгрузке"}</button>}
      <button type="button" className="btn btn-outline" disabled={busy || checking} onClick={() => dialog.current?.close()}>Закрыть</button>
    </div>
  </dialog>;
}

export default function Promotion({ view = "overview", storeId, campaignId, actionId }: { view?: View; storeId?: string; campaignId?: string; actionId?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<{ period: "current" | "previous"; data: Marketing }>();
  const [comparison, setComparison] = useState<Marketing>();
  const [error, setError] = useState("");
  const [openActions, setOpenActions] = useState<Set<string>>(() => new Set(storeId && actionId ? [storeId + ":" + actionId] : []));
  const [actionFilter, setActionFilter] = useState("all");
  const [searchSkus, setSearchSkus] = useState<Record<number, string>>({});
  const [searchCampaigns, setSearchCampaigns] = useState<Record<number, string>>({});
  const [location, navigate] = useLocation();
  const searchParams = new URLSearchParams(useSearch());
  const period = searchParams.get("period") === "previous" ? "previous" : "current";
  const searchStore = view === "search" ? searchParams.get("store") ?? localStorage.getItem("navigator-active-store-id") ?? "" : "";
  const activeStore = storeId || searchStore;
  const data = loaded?.period === period ? loaded.data : undefined;
  const placement = view === "actions" && Boolean(storeId) && searchParams.get("placement") === "1";
  const compare = period === "current" && view !== "actions";
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoaded(undefined); setError(""); setComparison(undefined);
    const query = new URLSearchParams({ period, ...(activeStore ? { storeId: activeStore } : {}), ...(campaignId ? { campaignId } : {}), ...(placement ? { placement: "1" } : view === "actions" && storeId ? { placement: "mark" } : {}) });
    const previousQuery = new URLSearchParams({ period: "previous", ...(activeStore ? { storeId: activeStore } : {}) });
    const refresh = () => {
      void workspaceRequest<Marketing>("/api/marketplace/promotion?" + query, { signal })
        .then(result => { if (!signal.aborted) { setLoaded({ period, data: result }); setError(""); } })
        .catch(reason => { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Продвижение не загрузилось."); });
      if (compare) void workspaceRequest<Marketing>("/api/marketplace/promotion?" + previousQuery, { signal })
        .then(result => { if (!signal.aborted) setComparison(result); })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener("navigator:campaign-changed", refresh);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener("navigator:campaign-changed", refresh); };
  }, [activeStore, storeId, campaignId, period, placement, compare, view]);
  const currentOrders = useSavedReport<Marketing>(period === "previous" && view === "campaigns" && storeId && !campaignId
    ? "/api/marketplace/promotion?" + new URLSearchParams({ period:"current", storeId }) : "");
  const title = view === "overview" ? "Продвижение и акции" : SECTIONS.find(item => item[0] === view)?.[1];
  const shops = data?.shops ?? [];
  const dates = data ? calendarDays(data.from, data.to) : [];
  const advertisement = shops.flatMap(shop => shop.days);
  const previous = compare && data && comparison && Date.parse(comparison.to) + 86_400_000 === Date.parse(data.from) ? comparison : undefined;
  const previousDates = previous ? calendarDays(previous.from, previous.to) : [];
  const previousShops = new Map(previous?.shops.map(shop => [shop.id, shop]));
  const ozonShops = shops.filter(shop => shop.marketplace==="ozon");
  const wbShops = shops.filter(shop => shop.marketplace!=="ozon");
  const overviewOrders = view === "overview" ? overviewSeries(wbShops, previousShops, dates, previousDates, "orders") : undefined;
  const overviewAdAmounts = view === "overview" && data?.canSeeFinance
    ? overviewSeries(wbShops, previousShops, dates, previousDates, "orderAmount") : undefined;
  const overviewExpenses = view === "overview" && data?.canSeeFinance
    ? overviewSeries(shops, previousShops, dates, previousDates, "expense") : undefined;
  const impressions = (shop: Shop) => <ShopImpressions shop={shop} previous={previousShops.get(shop.id)} dates={dates} previousDates={previousDates} />;
  const campaign = campaignId ? shops[0]?.campaigns.find(item => item.id === campaignId) : undefined;
  return <div className="section-data-page promotion-page" ref={root}>
    <header className="page-header">
      <div><h1>{campaign?.name ?? title}</h1>{storeId && shops[0] && <p>{shopLabel(shops[0])}</p>}</div>
      <div className="shop-switch" role="group" aria-label="Период продвижения">
        {([["current","Текущие две недели"],["previous","Предыдущие две недели"]] as const).map(([value,label]) =>
        <button type="button" key={value} aria-pressed={period===value} onClick={() => {
        if (value === "previous") searchParams.set("period", "previous");
        else searchParams.delete("period");
        if (view === "search") {
          searchParams.delete("searchFrom");
          searchParams.delete("searchTo");
        }
        const suffix = searchParams.toString();
        navigate(location + (suffix ? "?" + suffix : ""), { replace: true });
      }}>{label}</button>)}
      </div>
    </header>
    {view === "actions" && (actionId || searchParams.get("return") === "overview") &&
      <Link className="btn btn-outline" href={promotionLink("/promotion", period) + "#promotion-actions"}>К акциям в обзоре</Link>}
    {view === "campaigns" && storeId && searchParams.get("return") === "search" &&
      <Link className="btn btn-outline" href={"/promotion/search?" + new URLSearchParams({
        store: storeId, period, term: searchParams.get("term") ?? "",
        ...(searchParams.get("searchFrom") && searchParams.get("searchTo") ? {
          searchFrom: searchParams.get("searchFrom")!, searchTo: searchParams.get("searchTo")!,
        } : {}),
      })}>К поисковым кластерам →</Link>}
    {storeId && searchParams.get("return") === "catalog" &&
      <Link className="btn btn-outline" href={"/products/catalog?" + new URLSearchParams({
        store: storeId, article: searchParams.get("article") ?? "",
      })}>К товару магазина →</Link>}
    {storeId && searchParams.get("return") === "stock" &&
      <Link className="btn btn-outline" href={"/inventory?" + new URLSearchParams({
        section: "supplies", store: storeId, article: searchParams.get("article") ?? "", region: searchParams.get("region") ?? "",
      })}>К расчёту пополнения →</Link>}
    {error && <p className="info-banner" role="alert">{error}</p>}
    {!data && !error && <p role="status">Загружаем данные продвижения…</p>}
    {data && shops.length === 0 && <p className="info-banner">Нет доступных магазинов.</p>}
    {shops.some(shop => shop.errors.length > 0) && <details className="info-banner" open={advertisement.length === 0}>
      <summary>Доступность данных по магазинам</summary>
      {shops.flatMap(shop => shop.errors.map(note => <p key={shop.id + ":" + note}>{shopLabel(shop)} · {note}</p>))}
    </details>}
    {view === "overview" && data && SECTIONS.map(([id, label, graphTitle]) => {
      const actionShops = id === "actions" ? shops.filter(shop => shop.actions.length > 0 || (shop.sync && !shop.errors.some(note => note.startsWith("Акции")))) : [];
      return <article className="card" id={"promotion-" + id} key={id}><h2>{label}</h2>
        {id === "search" ? shops.map(shop => <div key={shop.id}><p className="card-sub">{shopLabel(shop)}</p>{impressions(shop)}</div>)
          : id === "campaigns" ? <>
            {ozonShops.map(shop => <StoreOrderChart key={shop.id} shop={shop} previous={previousShops.get(shop.id)}
              dates={dates} previousDates={previousDates} />)}
            {overviewOrders && wbShops.length > 0 && <>
            {overviewOrders.dates.length > 0 && overviewOrders.dates.length < dates.length && <p className="card-sub">Показаны данные за {overviewOrders.dates[0].slice(5).split("-").reverse().join(".")} — {overviewOrders.dates.at(-1)?.slice(5).split("-").reverse().join(".")}. Последние дни ещё загружаются.</p>}
            {overviewOrders.partial && <p className="card-sub">Данные по доступным магазинам и датам.</p>}
            <AdOrdersChart counts={overviewOrders} amounts={overviewAdAmounts} finance={Boolean(data?.canSeeFinance)}
              storeOrders={overviewOrders.base} orderScope={wbShops.length > 1 ? "выбранных магазинов ВБ" : "магазина ВБ"} />
            <OrderComparisonDetails shops={wbShops} />
            </>}
            {ozonShops.length > 0 && <OzonAttribution>{ozonShops.map(shop => <section key={shop.id}>
              <h3>{shopLabel(shop)}</h3>
              <ShopAdOrders shop={shop} previous={previousShops.get(shop.id)} dates={dates} previousDates={previousDates}
                finance={Boolean(data?.canSeeFinance)} />
            </section>)}</OzonAttribution>}
            {overviewExpenses && <>
              {overviewExpenses.partial && <p className="card-sub">Расходы по доступным магазинам и датам.</p>}
              <Chart title="Расходы на рекламу" unit="money" inverse dates={overviewExpenses.dates}
                data={overviewExpenses.current} previous={overviewExpenses.comparison} />
            </>}
          </>
          : <Chart title={graphTitle} dates={actionShops.map(shop => String(shop.id))} categoryLabels={actionShops.map(shopLabel)}
            data={actionShops.map(shop => shop.actions.length)} />}
        {id === "actions" && actionShops.some(shop => shop.actions.length > 0) &&
          <nav className="promotion-action-links" aria-label="Акции по магазинам">
            {actionShops.filter(shop => shop.actions.length > 0).map(shop => <div key={shop.id}>
              <Link href={promotionLink(`/promotion/actions/${shop.id}`, period)}>{shopLabel(shop)}</Link>
              <ul>{shop.actions.slice(0, 3).map(action => <li key={action.id}>
                <Link href={`/promotion/actions/${shop.id}/${action.id}?` + new URLSearchParams({ period, return: "overview" })}>
                  {action.name}
                </Link></li>)}</ul>
            </div>)}
          </nav>}
        <Link className="btn btn-card-action" href={promotionLink(`/promotion/${id}`, period)}>Открыть «{label}» →</Link></article>;
    })}
    {view === "campaigns" && !campaignId && shops.map(shop => {
      const adOrders = <ShopAdOrders shop={shop} previous={previousShops.get(shop.id)} dates={dates} previousDates={previousDates}
        finance={Boolean(data?.canSeeFinance)} />;
      return <article className="card" key={shop.id}>
      <div className="card-head"><h2>{shopLabel(shop)}</h2>
        <Link className="btn btn-outline" href={promotionLink(`/promotion/actions/${shop.id}`, period)}>Акции магазина →</Link></div>
      {shop.marketplace==="ozon" && <StoreOrderChart shop={shop} previous={previousShops.get(shop.id)} dates={dates} previousDates={previousDates} />}
      {shop.marketplace==="ozon" ? <OzonAttribution>{adOrders}</OzonAttribution> : adOrders}
      {storeId && shop.marketplace==="ozon" && <OzonPaidOrders shop={shop} dates={dates} period={period} />}
      {data?.canSeeFinance && <Chart title="Расходы на рекламу" unit="money" inverse dates={dates} data={series(shop.days, "expense", dates)}
        previous={series(previousShops.get(shop.id)?.days ?? [], "expense", previousDates)} />}
      {!storeId && <Link className="btn btn-card-action" aria-label={`Открыть кампании магазина «${shop.name}»`}
        href={promotionLink(`/promotion/campaigns/${shop.id}`, period)}>Открыть кампании магазина →</Link>}
    </article>; })}
    {view === "campaigns" && storeId && !campaignId && shops[0]?.marketplace === "wildberries" &&
      <section className="card" id="promotion-wb-funnel"><DashboardPage storeId={storeId} view="funnel" embedded /></section>}
    {view === "campaigns" && storeId && !campaignId && shops[0] && data?.canManageCampaigns &&
      <div className="promotion-create-actions">
        <CampaignEditor shop={shops[0]} historyCampaigns={shops[0].campaigns} onCreated={id => navigate(promotionLink(`/promotion/campaigns/${shops[0].id}/${id}`, period))} />
        <StoreProductChoice shop={shops[0]} mode="campaigns" period={period}
          onOpenCampaign={id => navigate(promotionLink(`/promotion/campaigns/${shops[0].id}/${id}`, period))} />
      </div>}
    {view === "campaigns" && storeId && shops[0] && (campaignId
      ? campaign ? <CampaignDetails key={campaign.id} shop={shops[0]} previous={previousShops.get(shops[0].id)} campaign={campaign} full
          finance={Boolean(data?.canSeeFinance)} canManage={data?.canManageCampaigns} dates={dates} previousDates={previousDates} period={period} /> : <p>Кампания недоступна.</p>
      : <CampaignList key={shops[0].id} shop={shops[0]} previous={previousShops.get(shops[0].id)} finance={Boolean(data?.canSeeFinance)}
          dates={dates} previousDates={previousDates} period={period} canManage={data?.canManageCampaigns}
          todayReport={period === "current" ? data : currentOrders?.data} />)}
    {view === "actions" && shops.map(shop => <article className="card" key={shop.id}>
      <div className="card-head"><h2>{shopLabel(shop)}</h2>
        {!storeId && <Link href={promotionLink(`/promotion/actions/${shop.id}`, period)}>Акции магазина →</Link>}
      </div>
      {shop.marketplace === "wildberries" && <div className="section-data-action">
        <p className="card-sub">В кабинете ВБ выберите «Товары и цены → Календарь акций».</p>
        <a className="btn btn-card-action" href="https://seller.wildberries.ru/promo-calendar" target="_blank" rel="noreferrer">Открыть календарь акций ВБ →</a>
      </div>}
      {shop.marketplace === "ozon" && <section className="section-data-action">
        <h3>Цель для 10% бустинга на завтра</h3>
        <p className="card-sub">Ozon показывает целевую и текущую долю акционных продаж в своём кабинете. В таблице товаров ниже указан бустинг, который Ozon рассчитал для каждой позиции акции.</p>
        <a className="btn btn-card-action" href="https://seller.ozon.ru/app/highlights/list" target="_blank" rel="noreferrer">Проверить выполнение цели в Ozon →</a>
      </section>}
      {!actionId && shop.actions.length > 0 && <label>Участие <select className="select" value={actionFilter} onChange={event => setActionFilter(event.target.value)}>
        <option value="all">Все акции</option><option value="participating">Участвуем</option>
        <option value="eligible">Можно добавить товары</option><option value="auto">Есть даты автодобавления</option>
      </select></label>}
      {placement && <div className="header-actions">
        <Link href={`/inventory/ozon-placement/${shop.id}`}>К стоимости размещения →</Link>
        <Link href={promotionLink(`/promotion/actions/${shop.id}`, period)}>Все акции магазина</Link>
      </div>}
      {!placement && !actionId && period === "current" && data?.canManageCampaigns && <StoreProductChoice shop={shop} mode="actions" period={period} />}
      {shop.marketplace === "ozon" && !placement && !actionId && <OzonSellerActions storeId={shop.id} />}
      {shop.placementNote && <p role="status">{shop.placementNote}</p>}
      {!shop.actions.length && !shop.placementNote && <p>{placement ? "Нет акций, в которые можно добавить товары с платным размещением." : "Нет доступных акций."}</p>}
      {shop.actions.filter(action => actionId ? actionId === action.id : actionFilter === "participating" ? (action.participating ?? 0) > 0
        : actionFilter === "eligible" ? (action.eligible ?? 0) > 0 : actionFilter === "auto" ? Boolean(action.autoAddDates?.length || action.type === "auto") : true)
        .map(action => <details className="section-data-action" key={action.id} open={openActions.has(shop.id + ":" + action.id)} onToggle={event => {
        const key = shop.id + ":" + action.id;
        const open = event.currentTarget.open;
        setOpenActions(current => { const next = new Set(current); if (open) next.add(key); else next.delete(key); return next; });
      }}>
        <summary>{action.name}
          {actionIsRunning(action) && <span className="campaign-schedule-badge">Идёт</span>}
          <span className="action-summary-meta">{action.from.slice(0, 10)} — {action.to.slice(0, 10)}
            {action.participating !== null && " · " + (action.from.slice(0, 10) > moscowDate() ? "Запланировано " : "Участвует ") + quantity(action.participating) + " шт."}
          </span>
        </summary>
        {action.placementParticipating && <p className="dashboard-coverage">Участвуют товары с платным размещением</p>}
        {action.placementEligible && <p className="dashboard-coverage">Можно добавить товар с платным размещением</p>}
        <p>{action.from.slice(0, 10)} — {action.to.slice(0, 10)}</p>
        {shop.marketplace === "wildberries" && action.type === "auto" ? <p className="card-sub">
          ВБ не передаёт состав автоакции через API. Проверьте товары в календаре ВБ.
        </p> : <>
          {action.participating !== null && <p>В акции · {quantity(action.participating)} товаров</p>}
          {action.eligible !== null && <p>Можно добавить · {quantity(action.eligible)} товаров</p>}
        </>}
        {Boolean(action.autoAddDates?.length) && <p>Даты автодобавления · {action.autoAddDates?.map(date => date.slice(0, 10)).join(", ")}</p>}
        <p className="card-sub">Дневные заказы и расходы по этой акции пока недоступны.</p>
        {openActions.has(shop.id + ":" + action.id) && <ActionProducts key={period} shop={shop} actionId={action.id} period={period}
          finance={Boolean(data?.canSeeFinance)} article={searchParams.get("article") ?? undefined} />}
      </details>)}
    </article>)}
    {view === "search" && data && shops.map(shop => <article className="card" key={shop.id}>
      <h2>{shopLabel(shop)}</h2>
      {shop.marketplace === "ozon" && <AdPhrasesOzon shop={shop} period={period} campaignId={searchCampaigns[shop.id] ?? ""}
        onSelectCampaign={campaignId => setSearchCampaigns(previous => ({ ...previous, [shop.id]: campaignId }))} />}
      <ShopSearchTerms shop={shop} period={period} sku={searchSkus[shop.id]
        ?? (searchParams.get("store") === String(shop.id) ? searchParams.get("sku") ?? "" : "")}
        term={searchParams.get("store") === String(shop.id) ? searchParams.get("term") ?? "" : ""}
        from={searchParams.get("store") === String(shop.id) ? searchParams.get("searchFrom") ?? undefined : undefined}
        to={searchParams.get("store") === String(shop.id) ? searchParams.get("searchTo") ?? undefined : undefined}
        clearTerm={() => { searchParams.delete("term"); navigate(location + "?" + searchParams, { replace: true }); }}
        onSelectSku={sku => setSearchSkus(previous => ({ ...previous, [shop.id]: sku }))} />
      <details className="section-data-action"><summary>Статистика рекламных показов</summary>{impressions(shop)}</details>
    </article>)}
  </div>;
}
