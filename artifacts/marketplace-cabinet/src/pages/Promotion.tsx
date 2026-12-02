import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import DashboardChart from "@/components/DashboardChart";
import { OzonSellerActions } from "./OzonSellerActions";
import CampaignEditor, { type CampaignAction } from "./CampaignEditor";
import { workspaceRequest } from "@/lib/collaboration-api";
import { calendarDays, change, completeSum, coveredChartDates, money, quantity } from "@/lib/dashboard-model";
import "./section-data.css";
import "./dashboard-prototype.css";

type Day = { id: string; date: string; orders: number | null; expense: number | null; orderAmount: number | null; placement?: string; views?: number | null; clicks?: number | null };
type Setting = { name: string; value: string };
type Campaign = {
  id: string; name: string; type: string; status: string; settings: Setting[];
  payment?: string; strategy?: string; searchPlacement?: boolean;
  commands?: CampaignAction[]; placements?: string[]; budgetMode?: "daily" | "weekly";
  details?: { itemKind: 'products' | 'objects'; items?: { id: string; title?: string; sellerSku?: string; settings: Setting[] }[];
    settings: Setting[]; detail?: string; pending: boolean; stale?: boolean };
};
type Action = { id: string; name: string; type: string; from: string; to: string; eligible: number | null; participating: number | null };
type ActionDetail = {
  products: ActionProduct[];
  voucher?: boolean;
  errors: { inAction?: boolean; detail: string }[];
  nextAttemptAt?: string;
  sync?: { stale: boolean };
};
type ActionProduct = {
  id: string; name: string | null; sku: string | null; inAction: boolean; price: number | null; limit: number | null; minimum: string | null;
  placementAmount?: number | null; boost?: number | null; minBoost?: number | null; maxBoost?: number | null;
  stock?: number | null; minStock?: number | null; commands?: Array<"price" | "add" | "remove">;
};
type Shop = { id: number; name: string; marketplace: string; campaigns: Campaign[]; days: Day[]; actions: Action[]; errors: string[]; sync?: { state: string }; placementNote?: string | null;
  storeOrders?: { date: string; orders: number | null }[] };
type Marketing = { from: string; to: string; canSeeFinance: boolean; canManageCampaigns?: boolean; shops: Shop[] };
type View = "overview" | "campaigns" | "actions" | "search";
type SearchReport = {
  sku?: string;
  products: { sku: string; sellerSku: string; name: string }[];
  terms?: { text: string; views: number | null; clicks: number | null; buyers: number | null; orders: number | null }[];
  partial?: boolean;
  from?: string;
  to?: string;
  detail?: string;
  pending?: boolean;
  sync?: { stale: boolean };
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
const isActiveOzonCampaign = ({ status }: Campaign) => status === "CAMPAIGN_STATE_RUNNING";
const isPastOzonCampaign = ({ status }: Campaign) => status === "CAMPAIGN_STATE_ARCHIVED" || status === "CAMPAIGN_STATE_FINISHED";
const isOzonReferralCampaign = ({ name }: Campaign) => /^REF_(VK|BLOGGER)(?![A-ZА-Я0-9])/i.test(name.trim());
const ozonCampaignOrder = (campaign: Campaign) => isActiveOzonCampaign(campaign) ? 0 : isPastOzonCampaign(campaign) ? 2 : 1;

function series(rows: Day[], metric: "orders" | "expense" | "drr" | "views", dates: string[]) {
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

function overviewSeries(shops: Shop[], previous: Map<number, Shop>, dates: string[], previousDates: string[], metric: "orders" | "expense") {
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

const shortDate = (value: string) => value.slice(8) + "." + value.slice(5, 7);

function MetricDelta({ value, suffix = "%" }: { value: number; suffix?: string }) {
  const direction = value > 0 ? "positive" : value < 0 ? "negative" : "neutral";
  return <strong className={"promotion-delta " + direction}>{value > 0 ? "+" : ""}{quantity(value)}{suffix}</strong>;
}

function Chart({ title, dates, data, previous, categoryLabels, unit, toggle, ratioTotals, storeOrders, orderScope = "магазина", expenseShare }: {
  title: string; dates: string[]; data: Array<number | null>; previous?: Array<number | null>;
  categoryLabels?: string[]; unit?: "money" | "percent";
  toggle?: { open: boolean; change: () => void };
  ratioTotals?: { current: number | null; previous: number | null; days: number };
  storeOrders?: Array<number | null>;
  orderScope?: string;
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
  const pairs = storeOrders ? known.filter(index => storeOrders[index] != null) : [];
  const base = storeOrders ? completeSum(pairs.map(index => storeOrders[index])) : null;
  const attributed = completeSum(pairs.map(index => data[index]));
  const ratioText = (orders: number | null, all: number | null) => orders !== null && all !== null && all > 0 && orders <= all
    ? quantity(orders) + " из " + quantity(all) + " заказов " + orderScope + " · " + quantity(orders / all * 100) + "%"
    : null;
  const share = ratioText(attributed, base);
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
    {visible && total !== null && <p className="card-sub">
      <strong>{format(total)}</strong>{delta !== null && <> <MetricDelta value={delta} suffix={unit === "percent" ? " п. п." : "%"} /></>}
      {!categoryLabels && dates[0] && last && <> · {shortDate(dates[0])} — {shortDate(last)} · {ratioTotals?.days ?? known.length} из {dates.length} дн.
        {delta !== null && " · изменение к предыдущему периоду"}
      </>}
    </p>}
    {visible && storeOrders && <p className="card-sub">{share
      ? <>Доля заказов из рекламы · <strong>{share}</strong> · {pairs.length} из {dates.length} дн.</>
      : "Доля от заказов " + orderScope + " пока недоступна для этих данных."}</p>}
    {visible && expenseShare && <p className="card-sub">{campaignSpend === null ? "Доля расходов магазина пока недоступна."
      : <>Доля от всех расходов на рекламу магазина · <strong>{quantity(campaignSpend)}%</strong>
        {shareChange !== null && <> <MetricDelta value={shareChange} /> к предыдущему периоду</>}
        {" · "}{expenseDays.length} из {dates.length} дн.</>}</p>}
    {visible && <div className="prototype-dashboard">
      {comparison && <div className="comparison-legend">
        <span className="legend-item"><span className="legend-line" />Текущий период</span>
        <span className="legend-item"><span className="legend-line previous" />Предыдущий период</span>
      </div>}
      {dates.length ? <DashboardChart key={dates[0]} title={title} dates={dates} categoryLabels={categoryLabels} unit={unit} height={136} bar metricOnly
        metricNotes={storeOrders?.map((all, index) => ratioText(data[index], all))}
        series={comparison ? [...chartSeries, { key: "previous", label: "Предыдущий период", color: "#9baaa6", values: comparison, previous: true }] : chartSeries}
      /> : <p className="card-sub">Нет доступных данных.</p>}
    </div>}
  </section>;
}

function CampaignSettings({ campaign, finance }: { campaign: Campaign; finance: boolean }) {
  const details = campaign.details;
  const settings = [...campaign.settings, ...(details?.settings ?? [])].filter(item => item.value);
  const isProducts = details?.itemKind !== "objects";
  const showBids = isProducts && finance;
  return <section>
    <h3>Настройки кампании</h3>
    {settings.length > 0 ? <dl>{settings.map(item => <div key={item.name}><dt>{item.name}</dt><dd>{item.value}</dd></div>)}</dl>
      : <p className="card-sub">Площадка пока не передала настройки кампании.</p>}
    <h3>{isProducts ? "Товары кампании" : "Объекты кампании"}</h3>
    {!details && <p className="card-sub" role="status">Информация о составе кампании пока недоступна.</p>}
    {details?.detail && <p className="card-sub" role={details.pending ? "status" : undefined}>{details.detail}</p>}
    {details?.stale && <p className="card-sub" role="status">Показаны сохранённые настройки. Идёт обновление.</p>}
    {campaign.type === "SEARCH_PROMO" && details?.itemKind === "objects" && <p className="card-sub">Ozon передаёт ставки за заказ в отчёте по товарам магазина. В этой карточке доступны объекты кампании.</p>}
    {details?.items?.length === 0 && <p className="card-sub">{isProducts ? "Площадка не вернула товары для этой кампании." : "Площадка не вернула объекты этой кампании."}</p>}
    {details?.items && details.items.length > 0 && <div className="table-wrap"><table className="table">
      <thead><tr><th scope="col">{isProducts ? "Товар" : "Объект"}</th><th scope="col">ID на площадке</th>{showBids && <th scope="col">Ставки и параметры</th>}</tr></thead>
      <tbody>{details.items.map(item => <tr key={item.id}>
        <td>{item.title || item.sellerSku || item.id}{item.title && item.sellerSku && <small className="card-sub"> · {item.sellerSku}</small>}</td>
        <td>{item.id}</td>
        {showBids && <td>{item.settings.length > 0 ? item.settings.map(setting => <div key={setting.name}>{setting.name} · <strong>{setting.value}</strong></div>) : "Нет данных"}</td>}
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function ShopImpressions({ shop, previous, dates, previousDates }: { shop: Shop; previous?: Shop; dates: string[]; previousDates: string[] }) {
  const isOzon = shop.marketplace === "ozon";
  const title = isOzon ? "Показы рекламы · все места размещения" : "Показы рекламы в поиске";
  const days = (rows: Day[]) => isOzon ? rows : rows.filter(day => day.placement === "search");
  return <Chart title={title} dates={dates} data={series(days(shop.days), "views", dates)}
    previous={series(days(previous?.days ?? []), "views", previousDates)} />;
}

function ShopSearchTerms({ shop, period }: { shop: Shop; period: "current" | "previous" }) {
  const [sku, setSku] = useState("");
  const [report, setReport] = useState<SearchReport>();
  const [error, setError] = useState("");
  const isOzon = shop.marketplace === "ozon";
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ storeId: String(shop.id), period, ...(sku ? { sku } : {}) });
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const result = await workspaceRequest<SearchReport>("/api/marketplace/promotion/search-terms?" + query, { signal: controller.signal });
        if (!controller.signal.aborted) { setReport(result); setError(""); }
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось загрузить запросы.");
      } finally {
        busy = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [shop.id, period, sku]);
  return <section>
    <h3>{isOzon ? "Поисковые запросы по товару" : "Поисковые кластеры рекламы ВБ"}</h3>
    {isOzon && Boolean(report?.products.length) && <select className="select" aria-label="Товар для поисковых запросов"
      value={sku || report?.sku || ""} onChange={event => {
        setSku(event.target.value);
        setError("");
        setReport(current => current && { products: current.products });
      }}>
      {report?.products.map(item => <option key={item.sku} value={item.sku}>{item.sellerSku} · {item.name}</option>)}
    </select>}
    {error && <p className="card-sub" role="alert">{error}</p>}
    {report?.detail && <p className="card-sub" role={report.pending ? "status" : undefined}>{report.detail}</p>}
    {!error && !report?.detail && !report?.terms && <p className="card-sub" role="status">Загружаем поисковые запросы…</p>}
    {report?.from && report.to && <p className="card-sub">{report.from} — {report.to}</p>}
    {(report?.partial || report?.sync?.stale) && <p className="card-sub">Показана доступная часть отчёта. Загрузка продолжается.</p>}
    {report?.terms?.length === 0 && <p className="card-sub">За этот период площадка не вернула поисковых запросов.</p>}
    {Boolean(report?.terms?.length) && <div className="table-wrap"><table>
      <thead><tr><th scope="col">{isOzon ? "Запрос" : "Кластер"}</th><th scope="col">{isOzon ? "Искали товар" : "Показы"}</th>
        {isOzon && <th scope="col">Увидели товар</th>}
        {!isOzon && <th scope="col">Клики</th>}<th scope="col">Заказы</th></tr></thead>
      <tbody>{report?.terms?.map(({ text, buyers, views, clicks, orders }, index) => <tr key={index + ":" + text}>
        <td>{text}</td><td>{quantity(isOzon ? buyers : views)}</td>{isOzon ? <td>{quantity(views)}</td> : <td>{quantity(clicks)}</td>}<td>{quantity(orders)}</td>
      </tr>)}</tbody>
    </table></div>}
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

function AdPhrasesOzon({ shop, period }: { shop: Shop; period: "current" | "previous" }) {
  const campaigns = shop.campaigns.filter(item => item.payment === "CPC" && item.searchPlacement);
  const [campaignId, setCampaignId] = useState("");
  const [report, setReport] = useState<Omit<SearchReport, "products">>();
  useEffect(() => {
    if (!campaignId) return;
    const controller = new AbortController();
    let timer: number | undefined;
    setReport(undefined);
    const query = new URLSearchParams({ storeId: String(shop.id), campaignId, period });
    const load = () => void workspaceRequest<Omit<SearchReport, "products">>("/api/marketplace/promotion/ad-phrases?" + query, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setReport(result);
        if (result.pending) timer = window.setTimeout(load, 30_000);
      }).catch(error => { if (!controller.signal.aborted) setReport({ detail: error instanceof Error ? error.message : "Не удалось загрузить отчёт." }); });
    load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [shop.id, period, campaignId]);
  return <section className="section-data-action">
    <h3>Поисковые фразы рекламы Ozon</h3>
    {campaigns.length ? <label>Кампания в поиске <select className="select" value={campaignId} onChange={event => setCampaignId(event.target.value)}>
      <option value="">Выбрать кампанию</option>
      {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
    </select></label> : <p className="card-sub">Для отчёта нужна CPC-кампания с размещением в поиске.</p>}
    {campaignId && !report && <p role="status">Готовим данные кампании…</p>}
    {campaignId && report?.detail && <p role="status">{report.detail}</p>}
    {campaignId && report?.terms?.length === 0 && <p>За выбранный период площадка не вернула поисковых фраз.</p>}
    {campaignId && report?.terms && <>
      <p className="card-sub">{report.from} — {report.to}</p>
      <SearchTermChart terms={report.terms} field="clicks" title="Рекламные фразы по кликам" />
      {report.terms.length > 0 && <div className="table-wrap"><table className="data-table">
        <thead><tr><th>Фраза</th><th>Показы</th><th>Клики</th><th>Заказы</th></tr></thead>
        <tbody>{report.terms.map(term => <tr key={term.text}><td>{term.text}</td><td>{quantity(term.views)}</td><td>{quantity(term.clicks)}</td><td>{quantity(term.orders)}</td></tr>)}</tbody>
      </table></div>}
    </>}
  </section>;
}

function CampaignDetails({ shop, previous, campaign, full, finance, canManage, dates, previousDates, period }: {
  shop: Shop; previous?: Shop; campaign: Campaign; full: boolean; finance: boolean; canManage?: boolean;
  dates: string[]; previousDates: string[]; period: "current" | "previous";
}) {
  const [expanded, setExpanded] = useState(full);
  const [hidden, setHidden] = useState<string[]>([]);
  const days = shop.days.filter(day => day.id === campaign.id);
  const previousDays = previous?.days.filter(day => day.id === campaign.id) ?? [];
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
  return <article className="card section-data-campaign">
    <div className="card-head"><h3 className="card-title">{campaign.name}</h3><span>{states[campaign.status] ?? "Статус " + campaign.status}</span></div>
    {metricCharts.map((metric) => {
      if (metric.id === "drr" && !expanded) return null;
      const visible = !hidden.includes(metric.id);
      const currentRatio = metric.id === "drr" ? ratio(days, dates) : undefined;
      const previousRatio = currentRatio ? ratio(previousDays, previousDates) : undefined;
      return <div className="section-data-graph" key={metric.id}>
        <Chart title={metric.title} dates={dates} data={series(days, metric.id, dates)}
          previous={series(previousDays, metric.id, previousDates)} unit={metric.unit}
          storeOrders={metric.id === "orders" ? orderBase(shop, dates) : undefined}
          expenseShare={metric.id === "expense" ? {
            total: series(shop.days, "expense", dates),
            previousTotal: series(previous?.days ?? [], "expense", previousDates),
          } : undefined}
          ratioTotals={currentRatio ? {
            current: currentRatio.sum > 0 ? currentRatio.expense / currentRatio.sum * 100 : null,
            previous: previousRatio && previousRatio.keys === currentRatio.keys && previousRatio.sum > 0 ? previousRatio.expense / previousRatio.sum * 100 : null,
            days: currentRatio.days,
          } : undefined}
          toggle={{ open: visible, change: () => setHidden(current => visible ? [...current, metric.id] : current.filter(id => id !== metric.id)) }} />
      </div>;
    })}
    {!full && finance && <button className="btn btn-outline" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? "Свернуть ДРР" : "Показать ДРР"}
    </button>}
    {full ? <><CampaignSettings campaign={campaign} finance={finance} />
      {canManage && <CampaignEditor shop={shop} campaign={campaign} />}
    </> :
      <Link className="btn btn-card-action" href={promotionLink(`/promotion/campaigns/${shop.id}/${campaign.id}`, period)}>Открыть настройки кампании →</Link>}
  </article>;
}

function CampaignDisclosure({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <details className="campaign-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="card campaign-disclosure-summary">{title} <span className="campaign-disclosure-count">({quantity(count)})</span></summary>
    {open && <div className="section-data-page">{children}</div>}
  </details>;
}

function CampaignList({ shop, previous, finance, dates, previousDates, period }: {
  shop: Shop; previous?: Shop; finance: boolean; dates: string[]; previousDates: string[];
  period: "current" | "previous";
}) {
  const [allCollapsed, setAllCollapsed] = useState(false);
  const isOzon = shop.marketplace === "ozon";
  const renderCampaign = (campaign: Campaign) => allCollapsed
    ? <article className="card" key={campaign.id}>
        <div className="card-head">
          <Link href={promotionLink(`/promotion/campaigns/${shop.id}/${campaign.id}`, period)}>{campaign.name} →</Link>
          <span>{states[campaign.status] ?? "Статус " + campaign.status}</span>
        </div>
      </article>
    : <CampaignDetails key={campaign.id} shop={shop} previous={previous} campaign={campaign} full={false}
        finance={finance} dates={dates} previousDates={previousDates} period={period} />;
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
  const userCampaigns = shop.campaigns.filter(campaign => !isOzonReferralCampaign(campaign))
    .sort((first, second) => ozonCampaignOrder(first) - ozonCampaignOrder(second));
  const referralCampaigns = shop.campaigns.filter(isOzonReferralCampaign);

  return <>
    <button className="btn btn-outline section-data-collapse" aria-expanded={!allCollapsed}
      onClick={() => setAllCollapsed(value => !value)}>{allCollapsed ? "Развернуть всё" : "Свернуть всё"}</button>
    {isOzon ? <>
      <section className="section-data-page">
        <h2 className="campaign-status-heading">Ваши кампании</h2>
        {userCampaigns.length ? userCampaigns.map(renderCampaign) : <p className="card-sub">Нет пользовательских кампаний.</p>}
      </section>
      {referralCampaigns.length > 0 && <CampaignDisclosure title="Кампании Ozon · REF_VK и REF_Blogger" count={referralCampaigns.length}>
        {referralCampaigns.map(renderCampaign)}
      </CampaignDisclosure>}
    </> : renderTypes(shop.campaigns)}
  </>;
}

const actionProductLabels = { price: "Изменить цену", add: "Добавить в акцию", remove: "Убрать из акции" };

function ActionProductEditor({ product, voucher, wb, url, onSaved }: {
  product: ActionProduct; voucher?: boolean; wb: boolean; url: string; onSaved: () => void;
}) {
  const [command, setCommand] = useState<keyof typeof actionProductLabels>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ message: string; error: boolean }>();
  if (!command) return <div className="row-actions">
    {product.commands?.map(key => <button type="button" className="btn btn-sm btn-outline" key={key} onClick={() => setCommand(key)}>{actionProductLabels[key]}</button>)}
  </div>;
  const needsPrice = !wb && (command !== "remove" || !voucher);
  const needsStock = voucher && command !== "remove";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    if (!window.confirm([actionProductLabels[command!], product.name ?? product.id,
      needsPrice && "Предельная цена Ozon " + fields.get("price") + " ₽",
      needsStock && "Количество " + fields.get("stock"), wb && product.limit != null && "Цена по условиям ВБ " + money(product.limit)].filter(Boolean).join("\n"))) return;
    setBusy(true);
    setStatus(undefined);
    try {
      const receipt = await workspaceRequest<{ accepted: boolean; message: string }>(url, {
        method: "POST",
        body: JSON.stringify({ command, productId: product.id, price: fields.get("price"), stock: fields.get("stock"), confirmed: true }),
      });
      setStatus({ message: receipt.message, error: !receipt.accepted });
      if (receipt.accepted) onSaved();
    } catch (error) {
      setStatus({ message: error instanceof Error ? error.message : "Площадка не ответила.", error: true });
    } finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="action-product-form">
    <strong>{actionProductLabels[command]}</strong>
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
    {status && <p role={status.error ? "alert" : "status"}>{status.message}</p>}
    <div className="row-actions">
      <button type="submit" className="btn btn-sm btn-primary" disabled={busy || Boolean(status && !status.error)}>Подтвердить</button>
      <button type="button" className="btn btn-sm btn-outline" disabled={busy} onClick={() => { setCommand(undefined); setStatus(undefined); }}>Закрыть</button>
    </div>
  </form>;
}

function ActionProducts({ shop, actionId, period, finance }: { shop: Shop; actionId: string; period: string; finance: boolean }) {
  const [details, setDetails] = useState<ActionDetail>();
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const shopId = shop.id;
  const wb = shop.marketplace === "wildberries";
  const basePath = `/api/marketplace/promotion/actions/${actionId}`;
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    const query = new URLSearchParams({ storeId: String(shopId), period });
    const refresh = () => void workspaceRequest<ActionDetail>(`${basePath}?${query}`)
      .then(result => {
        if (!active) return;
        setDetails(result);
        setError("");
        if (result.nextAttemptAt || result.sync?.stale) timer = window.setTimeout(refresh, 45_000);
      })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Товары акции недоступны."); });
    refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [shopId, basePath, period, refreshKey]);
  if (error) return <p role="alert">{error}</p>;
  if (!details || details.nextAttemptAt) return <p role="status">Товары акции загружаются в фоне.</p>;
  const products = [...details.products].sort((a, b) => (b.placementAmount ?? 0) - (a.placementAmount ?? 0));
  const canManage = products.some(product => product.commands?.length);
  const showBoost = !wb && products.some(product => product.boost != null || product.minBoost != null || product.maxBoost != null);
  return <>
    {details.sync?.stale && <p role="status" className="card-sub">Показан сохранённый список. Действия появятся после обновления.</p>}
    {wb && products.length > 0 && <p className="card-sub">Календарь ВБ принимает добавление товаров по условиям акции. Цену продавца можно менять в разделе «Цены».</p>}
    {details.errors.map(item => <p className="card-sub" key={String(item.inAction)}>{item.inAction === undefined ? "" : item.inAction ? "Участвуют · " : "Можно добавить · "}{item.detail}</p>)}
    {details.products.length === 0 && details.errors.length === 0 && <p>В этой акции нет товаров магазина.</p>}
    {details.products.length > 0 && <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Товар</th><th>Участие</th>{finance && <><th>{wb ? "Цена по акции" : "Предельная цена Ozon"}</th><th>Порог акции</th><th>Наш минимум</th></>}
        {showBoost && <th>Бустинг Ozon</th>}{canManage && <th>Действия</th>}</tr></thead>
      <tbody>{products.map(product => {
        const minimum = Number(product.minimum);
        const effective = product.inAction ? product.price : product.limit;
        const below = minimum > 0 && effective !== null && effective > 0 && effective < minimum;
        return <tr key={product.id + ":" + String(product.inAction)}>
          <td>{product.name ?? "Товар " + product.id}{product.sku && <p className="card-sub">{product.sku}</p>}
            {product.placementAmount != null && <p className="dashboard-coverage">Платное размещение FBO · {money(product.placementAmount)}</p>}</td>
          <td>{product.inAction ? "Участвует" : "Можно добавить"}</td>
          {finance && <>
            <td>{product.price && product.price > 0 ? money(product.price) : "Нет данных"}</td>
            <td>{product.limit && product.limit > 0 ? money(product.limit) : "Нет данных"}</td>
            <td>{minimum > 0 ? money(minimum) : "Не задана"}{below && <p className="dashboard-coverage">{product.inAction ? "Товар в акции ниже минимальной цены" : "Порог акции ниже минимальной цены"}</p>}</td>
          </>}
          {showBoost && <td>{product.boost == null ? "—" : quantity(product.boost) + "%"}
            {product.minBoost != null && product.maxBoost != null && <small className="card-sub"> · {quantity(product.minBoost)}–{quantity(product.maxBoost)}%</small>}
          </td>}
          {canManage && <td><ActionProductEditor product={product} wb={wb} voucher={details.voucher}
            url={basePath + "/command?" + new URLSearchParams({ storeId: String(shop.id) })} onSaved={() => setRefreshKey(key => key + 1)} /></td>}
        </tr>;
      })}</tbody>
    </table></div>}
  </>;
}

export default function Promotion({ view = "overview", storeId, campaignId, actionId }: { view?: View; storeId?: string; campaignId?: string; actionId?: string }) {
  const [data, setData] = useState<Marketing>();
  const [comparison, setComparison] = useState<Marketing>();
  const [error, setError] = useState("");
  const [openActions, setOpenActions] = useState<Set<string>>(() => new Set(storeId && actionId ? [storeId + ":" + actionId] : []));
  const [location, navigate] = useLocation();
  const searchParams = new URLSearchParams(useSearch());
  const period = searchParams.get("period") === "previous" ? "previous" : "current";
  const placement = view === "actions" && Boolean(storeId) && searchParams.get("placement") === "1";
  const compare = period === "current" && view !== "actions";
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setData(undefined); setError(""); setComparison(undefined);
    const query = new URLSearchParams({ period, ...(storeId ? { storeId } : {}), ...(campaignId ? { campaignId } : {}), ...(placement ? { placement: "1" } : {}) });
    const previousQuery = new URLSearchParams({ period: "previous", ...(storeId ? { storeId } : {}) });
    const refresh = () => {
      void workspaceRequest<Marketing>("/api/marketplace/promotion?" + query, { signal })
        .then(result => { if (!signal.aborted) { setData(result); setError(""); } })
        .catch(reason => { if (!signal.aborted) setError(reason instanceof Error ? reason.message : "Продвижение не загрузилось."); });
      if (compare) void workspaceRequest<Marketing>("/api/marketplace/promotion?" + previousQuery, { signal })
        .then(result => { if (!signal.aborted) setComparison(result); })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [storeId, campaignId, period, placement, compare]);
  const title = view === "overview" ? "Продвижение и акции" : SECTIONS.find(item => item[0] === view)?.[1];
  const shops = data?.shops ?? [];
  const dates = data ? calendarDays(data.from, data.to) : [];
  const advertisement = shops.flatMap(shop => shop.days);
  const previous = compare && data && comparison && Date.parse(comparison.to) + 86_400_000 === Date.parse(data.from) ? comparison : undefined;
  const previousDates = previous ? calendarDays(previous.from, previous.to) : [];
  const previousShops = new Map(previous?.shops.map(shop => [shop.id, shop]));
  const overviewOrders = view === "overview" ? overviewSeries(shops, previousShops, dates, previousDates, "orders") : undefined;
  const overviewExpenses = view === "overview" && data?.canSeeFinance
    ? overviewSeries(shops, previousShops, dates, previousDates, "expense") : undefined;
  const impressions = (shop: Shop) => <ShopImpressions shop={shop} previous={previousShops.get(shop.id)} dates={dates} previousDates={previousDates} />;
  const campaign = campaignId ? shops[0]?.campaigns.find(item => item.id === campaignId) : undefined;
  return <div className="section-data-page">
    <header className="page-header">
      <div><h1>{campaign?.name ?? title}</h1>{storeId && shops[0] && <p>{shopLabel(shops[0])}</p>}</div>
      <select className="select" aria-label="Период продвижения" value={period} onChange={event => {
        if (event.target.value === "previous") searchParams.set("period", "previous");
        else searchParams.delete("period");
        const suffix = searchParams.toString();
        navigate(location + (suffix ? "?" + suffix : ""), { replace: true });
      }}>
        <option value="current">Текущие две недели</option><option value="previous">Предыдущие две недели</option>
      </select>
    </header>
    <nav className="header-actions" aria-label="Продвижение и акции">
      {view !== "overview" && storeId && <Link className="btn btn-outline" href={promotionLink("/promotion", period)}>К обзору</Link>}
      {SECTIONS.map(([id, label]) => view === "overview" && data
        ? <a className="btn btn-outline" key={id} href={"#promotion-" + id}>{label}</a>
        : <Link className={"btn " + (id === view ? "btn-primary" : "btn-outline")} key={id} href={promotionLink(`/promotion/${id}`, period)}>{label}</Link>)}
      <Link className="btn btn-outline" href={promotionLink("/promotion/funnel", period)}>Воронка ВБ</Link>
    </nav>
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
          : id === "campaigns" && overviewOrders ? <>
            {overviewOrders.dates.length < dates.length && <p className="card-sub">Показаны данные за {overviewOrders.dates[0].slice(5).split("-").reverse().join(".")} — {overviewOrders.dates.at(-1)?.slice(5).split("-").reverse().join(".")}. Последние дни ещё загружаются.</p>}
            {overviewOrders.partial && <p className="card-sub">Данные по доступным магазинам и датам.</p>}
            <Chart title={graphTitle} dates={overviewOrders.dates} data={overviewOrders.current} previous={overviewOrders.comparison}
              storeOrders={overviewOrders.base} orderScope={shops.length > 1 ? "выбранных магазинов" : "магазина"} />
            {overviewExpenses && <>
              {overviewExpenses.partial && <p className="card-sub">Расходы по доступным магазинам и датам.</p>}
              <Chart title="Расходы на рекламу" unit="money" dates={overviewExpenses.dates}
                data={overviewExpenses.current} previous={overviewExpenses.comparison} />
            </>}
          </>
          : <Chart title={graphTitle} dates={actionShops.map(shop => String(shop.id))} categoryLabels={actionShops.map(shopLabel)}
            data={actionShops.map(shop => shop.actions.length)} />}
        <Link className="btn btn-card-action" aria-label={`Подробнее о разделе «${label}»`}
          href={promotionLink(`/promotion/${id}`, period)}>Подробнее →</Link></article>;
    })}
    {view === "campaigns" && !campaignId && shops.map(shop => <article className="card" key={shop.id}>
      <div className="card-head"><h2>{shopLabel(shop)}</h2></div>
      {data?.canManageCampaigns && <CampaignEditor shop={shop} onCreated={id => navigate(`/promotion/campaigns/${shop.id}/${id}`)} />}
      <Chart title="Заказы из рекламы" dates={dates} data={series(shop.days, "orders", dates)}
        previous={series(previousShops.get(shop.id)?.days ?? [], "orders", previousDates)} storeOrders={orderBase(shop, dates)} />
      {data?.canSeeFinance && <Chart title="Расходы на рекламу" unit="money" dates={dates} data={series(shop.days, "expense", dates)}
        previous={series(previousShops.get(shop.id)?.days ?? [], "expense", previousDates)} />}
      {!storeId && <Link className="btn btn-card-action" aria-label={`Подробнее о продвижении магазина «${shop.name}»`}
        href={promotionLink(`/promotion/campaigns/${shop.id}`, period)}>Подробнее →</Link>}
    </article>)}
    {view === "campaigns" && storeId && shops[0] && (campaignId
      ? campaign ? <CampaignDetails key={campaign.id} shop={shops[0]} previous={previousShops.get(shops[0].id)} campaign={campaign} full
          finance={Boolean(data?.canSeeFinance)} canManage={data?.canManageCampaigns} dates={dates} previousDates={previousDates} period={period} /> : <p>Кампания недоступна.</p>
      : <CampaignList key={shops[0].id} shop={shops[0]} previous={previousShops.get(shops[0].id)} finance={Boolean(data?.canSeeFinance)}
          dates={dates} previousDates={previousDates} period={period} />)}
    {view === "actions" && shops.map(shop => <article className="card" key={shop.id}>
      <div className="card-head"><h2>{shopLabel(shop)}</h2>
        {!storeId && <Link href={promotionLink(`/promotion/actions/${shop.id}`, period)}>Акции магазина →</Link>}
      </div>
      {placement && <div className="header-actions">
        <Link href={`/inventory/ozon-placement/${shop.id}`}>К стоимости размещения →</Link>
        <Link href={promotionLink(`/promotion/actions/${shop.id}`, period)}>Все акции магазина</Link>
      </div>}
      {shop.marketplace === "ozon" && !placement && !actionId && <OzonSellerActions storeId={shop.id} />}
      {shop.placementNote && <p role="status">{shop.placementNote}</p>}
      {!shop.actions.length && !shop.placementNote && <p>{placement ? "Нет акций, в которые можно добавить товары с платным размещением." : "Нет доступных акций."}</p>}
      {shop.actions.filter(action => !actionId || actionId === action.id).map(action => <details className="section-data-action" key={action.id} open={openActions.has(shop.id + ":" + action.id)} onToggle={event => {
        const key = shop.id + ":" + action.id;
        const open = event.currentTarget.open;
        setOpenActions(current => { const next = new Set(current); if (open) next.add(key); else next.delete(key); return next; });
      }}>
        <summary>{action.name}</summary>
        <p>{action.from.slice(0, 10)} — {action.to.slice(0, 10)}</p>
        {action.participating !== null && <p>В акции · {quantity(action.participating)} товаров</p>}
        {action.eligible !== null && <p>Можно добавить · {quantity(action.eligible)} товаров</p>}
        <p className="card-sub">Дневные заказы и расходы по этой акции пока недоступны.</p>
        {openActions.has(shop.id + ":" + action.id) && <ActionProducts key={period} shop={shop} actionId={action.id} period={period} finance={Boolean(data?.canSeeFinance)} />}
      </details>)}
    </article>)}
    {view === "search" && data && shops.map(shop => <article className="card" key={shop.id}>
      <h2>{shopLabel(shop)}</h2>
      <ShopSearchTerms key={period + ":" + shop.id} shop={shop} period={period} />
      {shop.marketplace === "ozon" && <AdPhrasesOzon shop={shop} period={period} />}
      <details className="section-data-action"><summary>Статистика рекламных показов</summary>{impressions(shop)}</details>
    </article>)}
  </div>;
}
