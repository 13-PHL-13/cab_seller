import { useEffect, useState } from "react";
import { Link, useSearch } from "wouter";
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { chartNumber, useChartValueLabels } from "@/components/chart-value-labels";
import { workspaceRequest } from "@/lib/collaboration-api";
import { completeSum, money, quantity } from "@/lib/dashboard-model";
import "./section-data.css";

type Day = { id: string; date: string; orders: number | null; expense: number | null; orderAmount: number | null; placement?: string; views?: number | null; clicks?: number | null };
type Campaign = { id: string; name: string; type: string; status: string; settings: { name: string; value: string }[] };
type Action = { id: string; name: string; type: string; from: string; to: string; eligible: number | null; participating: number | null };
type ActionDetail = {
  products: { id: string; name: string | null; sku: string | null; inAction: boolean; price: number | null; limit: number | null; minimum: string | null; placementAmount?: number | null }[];
  errors: { inAction?: boolean; detail: string }[];
  nextAttemptAt?: string;
  sync?: { stale: boolean };
};
type Shop = { id: number; name: string; marketplace: string; campaigns: Campaign[]; days: Day[]; actions: Action[]; errors: string[]; sync?: { state: string }; placementNote?: string | null };
type Marketing = { from: string; to: string; canSeeFinance: boolean; shops: Shop[] };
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
const campaignTypes: Record<string, string> = { cpc: "Оплата за клик", cpm: "Оплата за показы", cpo: "Оплата за заказ", SKU: "Продвижение товаров", SEARCH_PROMO: "Оплата за заказ", BANNER: "Баннеры", VIDEO_BANNER: "Видеобаннеры" };
const states: Record<string, string> = { "7": "Завершена", "9": "Активна", "11": "Приостановлена", CAMPAIGN_STATE_RUNNING: "Активна", CAMPAIGN_STATE_FINISHED: "Завершена", CAMPAIGN_STATE_INACTIVE: "Приостановлена", CAMPAIGN_STATE_ARCHIVED: "В архиве", CAMPAIGN_STATE_PLANNED: "Запланирована" };

function series(rows: Day[], metric: "orders" | "expense" | "drr" | "views") {
  const byDay = new Map<string, Day[]>();
  for (const row of rows) {
    const found = byDay.get(row.date) ?? [];
    found.push(row);
    byDay.set(row.date, found);
  }
  return [...byDay].sort(([a], [b]) => a.localeCompare(b)).flatMap(([date, items]) => {
    const expense = completeSum(items.map(item => item.expense));
    const sales = completeSum(items.map(item => item.orderAmount));
    const value = metric === "drr" ? expense !== null && sales && sales > 0 ? expense / sales * 100 : null
      : completeSum(items.map(item => item[metric]));
    return value === null ? [] : [{ name: date.slice(8) + "." + date.slice(5, 7), value }];
  });
}

function Chart({ title, data, unit }: { title: string; data: Array<{ name: string; value: number }>; unit?: "money" | "percent" }) {
  const format = (value: number) => unit === "money" ? money(value) : unit === "percent" ? value.toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + "%" : quantity(value);
  const labelFormat = (value: number, compact: boolean) => !compact || unit === "percent" ? format(value)
    : chartNumber(value, true) + (unit === "money" ? " ₽" : "");
  const labels = useChartValueLabels(data, point => point.value, labelFormat, 72);
  return <section className="section-data-chart">
    <h3>{title}</h3>
    {data.length > 0 ? <div role="img" aria-label={title}><ResponsiveContainer width="100%" height={220} onResize={labels.onResize}>
      <BarChart data={labels.data} margin={{ top: 20, left: 0, right: 8, bottom: 2 }}>
        <CartesianGrid strokeDasharray="3 3" vertical={false} /><XAxis dataKey="name" minTickGap={14} />
        <YAxis tickFormatter={value => labelFormat(value, true)} width={64} />
        <Tooltip formatter={value => [format(Number(value)), title]} />
        <Bar dataKey="value" fill="#298376" radius={[3, 3, 0, 0]}>
          <LabelList dataKey="chartLabel" position="top" offset={5} className="chart-value-label" fill="#18312b" />
        </Bar>
      </BarChart>
    </ResponsiveContainer></div> : <p className="card-sub">Нет доступных данных за выбранный период.</p>}
  </section>;
}

function ShopImpressions({ shop }: { shop: Shop }) {
  const isOzon = shop.marketplace === "ozon";
  const title = isOzon ? "Показы рекламы · все места размещения" : "Показы рекламы в поиске";
  const days = isOzon ? shop.days : shop.days.filter(day => day.placement === "search");
  return <Chart title={title} data={series(days, "views")} />;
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
        {!isOzon && <th scope="col">Клики</th>}<th scope="col">Заказы</th></tr></thead>
      <tbody>{report?.terms?.map(({ text, buyers, views, clicks, orders }, index) => <tr key={index + ":" + text}>
        <td>{text}</td><td>{quantity(isOzon ? buyers : views)}</td>{!isOzon && <td>{quantity(clicks)}</td>}<td>{quantity(orders)}</td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}

function CampaignDetails({ shop, campaign, full, finance }: { shop: Shop; campaign: Campaign; full: boolean; finance: boolean }) {
  const [expanded, setExpanded] = useState(full);
  const [hidden, setHidden] = useState<string[]>([]);
  const days = shop.days.filter(day => day.id === campaign.id);
  const metricCharts = [
    { id: "orders", title: "Заказы из рекламы" },
    ...(finance ? [{ id: "expense", title: "Расходы", unit: "money" }, { id: "drr", title: "ДРР", unit: "percent" }] : []),
  ] as const;
  return <article className="card section-data-campaign">
    <div className="card-head"><h2 className="card-title">{campaign.name}</h2><span>{states[campaign.status] ?? "Статус " + campaign.status}</span></div>
    {metricCharts.map((metric) => {
      if (metric.id !== "orders" && !expanded) return null;
      const visible = !hidden.includes(metric.id);
      return <div className="section-data-graph" key={metric.id}>
        <button className="btn btn-outline" aria-expanded={visible} onClick={() => setHidden(current => visible ? [...current, metric.id] : current.filter(id => id !== metric.id))}>
          {visible ? "Свернуть" : "Развернуть"}{visible ? <span className="screen-reader-only"> график «{metric.title}»</span> : " · " + metric.title}
        </button>
        {visible && <Chart title={metric.title} data={series(days, metric.id as "orders" | "expense" | "drr")} unit={"unit" in metric ? metric.unit as "money" | "percent" : undefined} />}
      </div>;
    })}
    {!full && finance && <button className="btn btn-outline" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      {expanded ? "Свернуть расходы и ДРР" : "Показать расходы и ДРР"}
    </button>}
    {full ? <div><h3>Настройки кампании</h3><dl>{campaign.settings.filter(item => item.value).map(item => <div key={item.name}><dt>{item.name}</dt><dd>{item.value}</dd></div>)}</dl></div> :
      <Link href={`/promotion/campaigns/${shop.id}/${campaign.id}`}>Открыть настройки кампании →</Link>}
  </article>;
}

function ActionProducts({ shopId, actionId, period, finance }: { shopId: number; actionId: string; period: string; finance: boolean }) {
  const [details, setDetails] = useState<ActionDetail>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    setDetails(undefined);
    setError("");
    const query = new URLSearchParams({ storeId: String(shopId), period });
    const refresh = () => void workspaceRequest<ActionDetail>(`/api/marketplace/promotion/actions/${actionId}?${query}`)
      .then(result => {
        if (!active) return;
        setDetails(result);
        setError("");
        if (result.nextAttemptAt || result.sync?.stale) timer = window.setTimeout(refresh, 45_000);
      })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Товары акции недоступны."); });
    refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [shopId, actionId, period]);
  if (error) return <p role="alert">{error}</p>;
  if (!details || details.nextAttemptAt) return <p role="status">Товары акции загружаются в фоне.</p>;
  const products = [...details.products].sort((a, b) => (b.placementAmount ?? 0) - (a.placementAmount ?? 0));
  return <>
    {details.errors.map(item => <p className="card-sub" key={String(item.inAction)}>{item.inAction === undefined ? "" : item.inAction ? "Участвуют · " : "Можно добавить · "}{item.detail}</p>)}
    {details.products.length === 0 && details.errors.length === 0 && <p>В этой акции нет товаров магазина.</p>}
    {details.products.length > 0 && <div className="table-wrap"><table className="data-table">
      <thead><tr><th>Товар</th><th>Участие</th>{finance && <><th>Цена по акции</th><th>Порог акции</th><th>Минимальная цена</th></>}</tr></thead>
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
        </tr>;
      })}</tbody>
    </table></div>}
  </>;
}

export default function Promotion({ view = "overview", storeId, campaignId, actionId }: { view?: View; storeId?: string; campaignId?: string; actionId?: string }) {
  const [data, setData] = useState<Marketing>();
  const [error, setError] = useState("");
  const [period, setPeriod] = useState<"current" | "previous">("current");
  const [allCollapsed, setAllCollapsed] = useState(false);
  const [openActions, setOpenActions] = useState<Set<string>>(() => new Set(storeId && actionId ? [storeId + ":" + actionId] : []));
  const searchParams = useSearch();
  const placement = view === "actions" && Boolean(storeId) && new URLSearchParams(searchParams).get("placement") === "1";
  useEffect(() => {
    let active = true;
    setData(undefined); setError("");
    const query = new URLSearchParams({ period, ...(storeId ? { storeId } : {}), ...(placement ? { placement: "1" } : {}) });
    const refresh = () => void workspaceRequest<Marketing>("/api/marketplace/promotion?" + query)
      .then(result => { if (active) { setData(result); setError(""); } })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Продвижение не загрузилось."); });
    refresh();
    const timer = window.setInterval(refresh, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [storeId, period, placement]);
  const title = view === "overview" ? "Продвижение и акции" : SECTIONS.find(item => item[0] === view)?.[1];
  const shops = data?.shops ?? [];
  const advertisement = shops.flatMap(shop => shop.days);
  const campaign = campaignId ? shops[0]?.campaigns.find(item => item.id === campaignId) : undefined;
  return <div className="section-data-page">
    <header className="page-header">
      <div><h1>{campaign?.name ?? title}</h1>{storeId && shops[0] && <p>{shopLabel(shops[0])}</p>}</div>
      <select className="select" aria-label="Период продвижения" value={period} onChange={event => setPeriod(event.target.value as typeof period)}>
        <option value="current">Текущие две недели</option><option value="previous">Предыдущие две недели</option>
      </select>
    </header>
    <nav className="header-actions" aria-label="Продвижение и акции">
      {view !== "overview" && <Link className="btn btn-outline" href="/promotion">К обзору</Link>}
      {SECTIONS.map(([id, label]) => <Link className={"btn " + (id === view ? "btn-primary" : "btn-outline")} key={id} href={`/promotion/${id}`}>{label}</Link>)}
      <Link className="btn btn-outline" href="/promotion/funnel">Воронка ВБ</Link>
    </nav>
    {error && <p className="info-banner" role="alert">{error}</p>}
    {!data && !error && <p role="status">Загружаем данные продвижения…</p>}
    {data && shops.length === 0 && <p className="info-banner">Нет доступных магазинов.</p>}
    {shops.some(shop => shop.errors.length > 0) && <details className="info-banner" open={advertisement.length === 0}>
      <summary>Доступность данных по магазинам</summary>
      {shops.flatMap(shop => shop.errors.map(note => <p key={shop.id + ":" + note}>{shopLabel(shop)} · {note}</p>))}
    </details>}
    {view === "overview" && data && SECTIONS.map(([id, label, graphTitle]) => {
      const points = id === "campaigns" ? series(advertisement, "orders")
        : shops.filter(shop => shop.actions.length > 0 || (shop.sync && !shop.errors.some(note => note.startsWith("Акции")))).map(shop => ({ name: shopLabel(shop), value: shop.actions.length }));
      return <article className="card" key={id}><h2>{label}</h2>
        {id === "search" ? shops.map(shop => <div key={shop.id}><p className="card-sub">{shopLabel(shop)}</p><ShopImpressions shop={shop} /></div>)
          : <Chart title={graphTitle} data={points} />}
        <Link href={`/promotion/${id}`}>Подробнее →</Link></article>;
    })}
    {view === "campaigns" && !storeId && shops.map(shop => <article className="card" key={shop.id}>
      <div className="card-head"><h2>{shopLabel(shop)}</h2><Link href={`/promotion/campaigns/${shop.id}`}>Подробнее →</Link></div>
      <Chart title="Заказы из рекламы" data={series(shop.days, "orders")} />
    </article>)}
    {view === "campaigns" && storeId && shops[0] && (campaignId
      ? campaign ? <CampaignDetails shop={shops[0]} campaign={campaign} full finance={Boolean(data?.canSeeFinance)} /> : <p>Кампания недоступна.</p>
      : <>
        <button className="btn btn-outline section-data-collapse" aria-expanded={!allCollapsed} onClick={() => setAllCollapsed(value => !value)}>{allCollapsed ? "Развернуть всё" : "Свернуть всё"}</button>
        {shops[0].campaigns.length === 0 && <p>Нет доступных кампаний.</p>}
        {[...new Set(shops[0].campaigns.map(item => item.type))].map(type => <section className="section-data-page" key={type}>
          <h2>{campaignTypes[type.toLowerCase()] ?? campaignTypes[type] ?? (type || "Кампании")}</h2>
          {shops[0].campaigns.filter(item => item.type === type).map(item => allCollapsed
            ? <article className="card" key={item.id}><Link href={`/promotion/campaigns/${storeId}/${item.id}`}>{item.name} →</Link></article>
            : <CampaignDetails key={item.id} shop={shops[0]} campaign={item} full={false} finance={Boolean(data?.canSeeFinance)} />)}
        </section>)}
      </>)}
    {view === "actions" && shops.map(shop => <article className="card" key={shop.id}>
      <div className="card-head"><h2>{shopLabel(shop)}</h2>
        {!storeId && <Link href={`/promotion/actions/${shop.id}`}>Акции магазина →</Link>}
      </div>
      {placement && <div className="header-actions">
        <Link href={`/inventory/ozon-placement/${shop.id}`}>К стоимости размещения →</Link>
        <Link href={`/promotion/actions/${shop.id}`}>Все акции магазина</Link>
      </div>}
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
        {openActions.has(shop.id + ":" + action.id) && <ActionProducts shopId={shop.id} actionId={action.id} period={period} finance={Boolean(data?.canSeeFinance)} />}
      </details>)}
    </article>)}
    {view === "search" && data && shops.map(shop => <article className="card" key={shop.id}>
      <h2>{shopLabel(shop)}</h2>
      <ShopImpressions shop={shop} />
      <ShopSearchTerms key={period + ":" + shop.id} shop={shop} period={period} />
    </article>)}
  </div>;
}
