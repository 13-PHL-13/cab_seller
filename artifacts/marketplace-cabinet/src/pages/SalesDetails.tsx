import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Link, useLocation, useSearch } from "wouter";
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { chartNumber, useChartValueLabels } from "@/components/chart-value-labels";
import SortableTable, { type SortColumn } from "@/components/SortableTable";
import DashboardChart from "@/components/DashboardChart";
import { MonthOrderEvents } from "@/components/OrderEvents";
import { workspaceRequest } from "@/lib/collaboration-api";
import { useSavedReport } from "@/lib/use-saved-report";
import { getMarketplaceStores, type MarketplaceStore } from "@/lib/marketplace-api";
import { useCollaboration } from "@/components/CollaborationProvider";
import { calendarDays, change, money, moscowDate, quantity } from "@/lib/dashboard-model";
import { explainOrderChange } from "@/lib/order-change";
import SalesAttention from "./SalesAttention";
import DataNotice from "@/components/DataNotice";
import { SellerDeliveryReports } from "./Inventory";
import { getStoreCatalog, type StoreCatalog } from "@/lib/cogs-api";
import { formatMoscowDateTime } from "@/lib/format";
import { localCsvDate, readLocalCsv } from "@/lib/local-csv";
import "./section-data.css";

type Filters = { from: string; to: string; platform: string; store: string };
type Line = {
  id: string; orderNumber: string; date: string; source: string; sku: string; sellerSku: string;
  productId: string | null; name: string; units: number; amount: number | null; location: string;
  status: string; category: "order" | "cancelled" | "refusal" | "return"; reason: string;
};
type Shop = {
  id: number; name: string; marketplace: string; sourceFrom?: string; error?: string;
  orderCoverage?: { from: string; to: string } | null;
  sync?: { stale: boolean; nextAttemptAt: string };
  sources: Array<{ source: string; lines: Line[]; error?: string;
    sync?: { stale: boolean; state: string; updatedAt: string | null; nextAttemptAt: string } }>;
};
type Row = Line & { shop: Shop };
export type SalesOrderResult = { finance: boolean; shops: Shop[] };
type Result = SalesOrderResult;
type Summary = { key: string; name: string; sku: string; units: number; amount: number | null; rows: Row[] };
const selectedStore = (params: URLSearchParams) => params.get('store') ?? localStorage.getItem('navigator-active-store-id') ?? '';
const platformLabel = (value: string) => value === "ozon" ? "Ozon" : "ВБ";
const shopLabel = (shop: Pick<Shop, "marketplace" | "name">) => platformLabel(shop.marketplace) + " · " + shop.name;
const productKey = (row: Row) => row.productId ?? row.shop.id + ":" + (row.sku || row.id);

function useProductSearch(exactKey?: string, clearKeys: string[] = []) {
  const [location, navigate] = useLocation();
  const params = new URLSearchParams(useSearch());
  return [(exactKey ? params.get(exactKey) : null) ?? params.get('q') ?? '', (value: string) => {
    if (value) params.set('q', value); else params.delete('q');
    if (exactKey) params.delete(exactKey);
    for (const key of clearKeys) params.delete(key);
    navigate(location + (params.size ? '?' + params : '') + window.location.hash, { replace: true });
  }] as const;
}

function useOrders({ from, to, platform, store }: Filters, enabled = true) {
  const query = new URLSearchParams({ from, to, marketplace: platform, ...(store ? { storeId: store } : {}) }).toString();
  const [state, setState] = useState<{ query: string; value?: Result; error?: string }>({ query });
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const value = await workspaceRequest<Result>("/api/marketplace/sales?" + query);
        if (active) setState({ query, value });
      } catch (error) {
        if (active) setState(previous => ({ query, value: previous.query === query ? previous.value : undefined, error: error instanceof Error ? error.message : "Не удалось загрузить продажи." }));
      } finally {
        busy = false;
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 30_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [query, enabled]);
  return state.query === query ? state : { query };
}

function resultRows(data?: Result): Row[] {
  return data?.shops.flatMap(shop => shop.sources.flatMap(source => source.lines.map(line => ({ ...line, shop })))) ?? [];
}

function previousOrderRange(filters: Filters): Filters {
  const span = (Date.parse(filters.to) - Date.parse(filters.from)) + 86_400_000;
  return { ...filters,
    from: new Date(Date.parse(filters.from) - span).toISOString().slice(0, 10),
    to: new Date(Date.parse(filters.to) - span).toISOString().slice(0, 10) };
}

function hasOrderCoverage(data: Result | undefined, from: string) {
  return Boolean(data?.shops.length && data.shops.every(shop =>
    shop.sourceFrom === from && !shop.error && !shop.sync?.stale &&
    shop.sources.filter(source => !["Возвраты Ozon", "Лента ВБ"].includes(source.source)).length > 0 &&
    shop.sources.every(source => ["Возвраты Ozon", "Лента ВБ"].includes(source.source) || !source.error)));
}

function hasReturnCoverage(data: Result | undefined, from: string) {
  return hasOrderCoverage(data, from) && Boolean(data?.shops.every(shop =>
    shop.sources.every(source => !source.error) &&
    (shop.marketplace !== "ozon" || shop.sources.some(source => source.source === "Возвраты Ozon"))));
}

type OrderChartPeriod = { from: string; to: string; full: boolean; comparableRows?: Row[] };
function orderChartPeriod(filters: Filters, current: Result | undefined, previous: Result | undefined): OrderChartPeriod {
  const full = hasOrderCoverage(current, filters.from);
  const previousRange = previousOrderRange(filters);
  const sameStores = current?.shops.length === previous?.shops.length
    && current?.shops.every(shop => previous?.shops.some(other => shop.id === other.id));
  const comparableRows = full && sameStores && hasOrderCoverage(previous, previousRange.from)
    ? resultRows(previous).filter(row => row.category === "order") : undefined;
  return { from: filters.from, to: filters.to, full, comparableRows };
}

function OrderChartSummary({ rows, period }: { rows: Row[]; period?: OrderChartPeriod }) {
  const total = rows.reduce((sum, row) => sum + row.units, 0);
  const previous = period?.comparableRows?.reduce((sum, row) => sum + row.units, 0) ?? null;
  const delta = change(total, previous);
  const dates = period ? calendarDays(period.from, period.to) : [];
  return <p className="card-sub">
    <strong>{quantity(total)} шт.</strong>
    {period && <> · {period.from} — {period.to}{period.full ? ' · ' + dates.length + ' дн.' : ' · по загруженным заказам'}</>}
    {delta !== null && <> · {delta > 0 ? '+' : ''}{quantity(delta)}% к предыдущему периоду</>}
  </p>;
}

function EmptyOrdersChart({ full }: { full?: boolean }) {
  return <DataNotice state={full ? "empty" : "unavailable"}
    text={full ? "За выбранный период заказов без отмен нет." : "Заказы за выбранный период ещё не подтверждены."} />;
}

function Coverage({ data, error, from }: { data?: Result; error?: string; from: string }) {
  if (!data) return <DataNotice state={error ? "error" : "loading"} text={error ?? "Загружаем данные подключённых магазинов…"} />;
  const notices = data.shops.flatMap(shop => [
    shop.error, ...shop.sources.flatMap(source => source.error ? [source.source + " — " + source.error] : []),
    shop.sourceFrom && shop.sourceFrom > from ? "Доступные заказы с " + shop.sourceFrom + "." : undefined,
    shop.sync?.stale ? "Показаны сохранённые данные. Идёт обновление." : undefined,
  ].filter(Boolean).map(note => shopLabel(shop) + " — " + note));
  return <>{error && <p role="status">{error}</p>}{notices.length > 0 && <div className="info-banner" role="status">{notices.map(note => <p key={note}>{note}</p>)}</div>}
    {data.shops.some(shop => shop.sources.some(source => source.sync)) && <details className="section-data-action">
      <summary>Свежесть строк по источникам</summary>
      {data.shops.flatMap(shop => shop.sources.map(source => <p className="card-sub" key={shop.id + ':' + source.source}>
        {shopLabel(shop)} · {source.source} · {source.lines.length} строк
        {source.sync?.updatedAt && ' · данные на ' + formatMoscowDateTime(source.sync.updatedAt)}
        {source.sync?.stale && source.sync.state !== "blocked" && ' · следующая попытка ' + formatMoscowDateTime(source.sync.nextAttemptAt)}
      </p>))}
    </details>}
  </>;
}

function summaries(rows: Row[]) {
  const groups = new Map<string, Summary>();
  for (const row of rows) {
    const key = productKey(row);
    const current = groups.get(key) ?? { key, name: row.name || row.sellerSku || "Товар", sku: row.sellerSku, units: 0, amount: 0, rows: [] };
    current.units += row.units;
    current.amount = current.amount === null || row.amount === null ? null : current.amount + row.amount;
    current.rows.push(row);
    groups.set(key, current);
  }
  return [...groups.values()].sort((left, right) => right.units - left.units || left.name.localeCompare(right.name, "ru"));
}

function Bars({ data, label }: {
  data: Array<{ name: string; units: number; title?: string }>;
  label: string;
}) {
  const labels = useChartValueLabels(data, row => row.units, chartNumber, 44);
  if (!data.length) return <p className="card-sub">Нет данных за выбранный период.</p>;
  return <div aria-label={label} role="img" style={{ minWidth: 0 }}>
    <ResponsiveContainer width="100%" height={184} onResize={labels.onResize}>
    <BarChart data={labels.data} margin={{ top: 20, right: 6, left: 0, bottom: 8 }}>
      <CartesianGrid strokeDasharray="3 3" vertical={false} />
      <XAxis dataKey="name" minTickGap={10} />
      <YAxis allowDecimals={false} width={38} tickFormatter={value => chartNumber(value, true)} />
      <Tooltip labelFormatter={(label, rows) => rows[0]?.payload?.title ?? label} formatter={value => [quantity(Number(value)), "Единиц"]} />
      <Bar dataKey="units" name={label} fill="#298376" radius={[3, 3, 0, 0]}>
        <LabelList dataKey="chartLabel" position="top" offset={5} className="chart-value-label" fill="#18312b" />
      </Bar>
    </BarChart></ResponsiveContainer>
  </div>;
}

function ProductRows({ items, finance, expandedKeys, onExpandedChange, period }: {
  items: Summary[];
  finance: boolean;
  expandedKeys?: ReadonlySet<string>;
  onExpandedChange?: (key: string, open: boolean) => void;
  period?: OrderChartPeriod;
}) {
  if (!items.length) return <DataNotice state={period?.full ? "empty" : "unavailable"}
    text={period?.full ? "За выбранный период заказов без отмен нет." : "Для рейтинга ещё нет подтверждённых заказов."} />;
  return <div className="sales-product-list">{items.map(item => <ProductRow key={item.key} item={item} finance={finance}
    expanded={expandedKeys?.has(item.key)} onExpandedChange={onExpandedChange} period={period} />)}</div>;
}

const shopChartColor = (marketplace: string) => marketplace === "ozon" ? "#157bee" : "#a02edd";

function ShopOrdersBars({ groups, label, ranked = false }: {
  groups: Array<{ name: string; title?: string; rows: Row[] }>;
  label: string;
  ranked?: boolean;
}) {
  const shopsById = new Map<number, { shop: Shop; units: number }>();
  const points = groups.map(({ name, title, rows }) => {
    const stores: Record<number, number> = {};
    let total = 0;
    for (const { units, shop } of rows) {
      total += units;
      stores[shop.id] = (stores[shop.id] ?? 0) + units;
      shopsById.set(shop.id, { shop, units: (shopsById.get(shop.id)?.units ?? 0) + units });
    }
    return { name, title, stores, units: total };
  });
  const shops = [...shopsById.values()].sort((a, b) =>
    a.shop.marketplace.localeCompare(b.shop.marketplace) || a.shop.id - b.shop.id);
  const chartData = points.map(point => ({
    ...point, topStore: shops.findLast(({ shop }) => point.stores[shop.id] > 0)?.shop.id,
  }));
  const labels = useChartValueLabels(chartData, point => point.units, chartNumber, 44);
  const description = ranked ? label + ". " + points.map(point => point.name + " — " + quantity(point.units) + " шт.").join(", ") : label;
  return <>
    <ul className="product-chart-stores">{shops.map(({ shop, units }) => <li key={shop.id}>
      <span aria-hidden="true" style={{ backgroundColor: shopChartColor(shop.marketplace) }} />
      {shopLabel(shop)} · {quantity(units)} шт.
    </li>)}</ul>
    <div role="img" aria-label={description} style={{ minWidth: 0 }}>
      <ResponsiveContainer width="100%" height={190} onResize={labels.onResize}>
        <BarChart data={labels.data} margin={{ top: 20, right: 6, left: 0, bottom: 8 }}>
          <CartesianGrid strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="name" minTickGap={ranked ? 10 : 14} interval={ranked ? 0 : undefined} tick={ranked ? { fontSize: 11 } : undefined} />
          <YAxis allowDecimals={false} width={38} tickFormatter={value => chartNumber(value, true)} />
          <Tooltip labelFormatter={(label, rows) => rows[0]?.payload?.title ?? label}
            formatter={(value, name) => [quantity(Number(value)) + " шт.", name]} />
          {shops.map(({ shop }) => <Bar key={shop.id} stackId="orders" name={shopLabel(shop)}
            dataKey={`stores.${shop.id}`} fill={shopChartColor(shop.marketplace)} stroke="white" strokeWidth={1}>
            <LabelList dataKey={day => day.stores[shop.id] > 0 ? shop.name : undefined}
              content={({ viewBox, value }) => {
                if (!viewBox || !("width" in viewBox) || typeof value !== "string") return null;
                const { x = 0, y = 0, width = 0, height = 0 } = viewBox;
                if (height < 12 || width < 13) return null;
                const vertical = value.length * 6 + 6 > width && height > width;
                const maxLength = Math.floor(((vertical ? height : width) - 6) / 5.8);
                if (maxLength < 3) return null;
                const cx = x + width / 2, cy = y + height / 2;
                return <text className="product-chart-shop-label" x={cx} y={cy} textAnchor="middle"
                  dominantBaseline="central" transform={vertical ? `rotate(-90 ${cx} ${cy})` : undefined}>
                  <title>{value}</title>{value.length <= maxLength ? value : value.slice(0, maxLength - 1) + "…"}
                </text>;
              }} />
            <LabelList dataKey={day => day.topStore === shop.id ? day.chartLabel : undefined}
              position="top" offset={5} className="chart-value-label" fill="#18312b" />
          </Bar>)}
        </BarChart>
      </ResponsiveContainer>
    </div>
  </>;
}

function ProductDailyBars({ rows, label = "Заказано по дням с разбивкой по магазинам", period }: { rows: Row[]; label?: string; period?: OrderChartPeriod }) {
  if (!rows.length) return <EmptyOrdersChart full={period?.full} />;
  const byDate = new Map<string, Row[]>();
  for (const row of rows) {
    const day = byDate.get(row.date);
    if (day) day.push(row);
    else byDate.set(row.date, [row]);
  }
  const groups = [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, rows]) => ({
    name: date.slice(8) + "." + date.slice(5, 7), rows,
  }));
  return <><OrderChartSummary rows={rows} period={period} /><ShopOrdersBars label={label} groups={groups} /></>;
}

function ProductRow({ item, finance, expanded, onExpandedChange, period }: {
  item: Summary;
  finance: boolean;
  expanded?: boolean;
  onExpandedChange?: (key: string, open: boolean) => void;
  period?: OrderChartPeriod;
}) {
  const [locallyOpen, setLocallyOpen] = useState(false);
  const open = expanded ?? locallyOpen;
  return <details open={open} onToggle={event => {
    const next = event.currentTarget.open;
    if (next === open) return;
    if (onExpandedChange) onExpandedChange(item.key, next);
    else setLocallyOpen(next);
  }}>
    <summary><strong>{item.name}</strong> <span>{item.sku} · {quantity(item.units)} шт.{finance ? " · " + money(item.amount) : ""}</span></summary>
    {open && <ProductDailyBars rows={item.rows} period={period && {
      ...period, comparableRows: period.comparableRows?.filter(row => productKey(row) === item.key),
    }} />}
  </details>;
}

const orderStatuses: Record<string, string> = {
  delivering: "В доставке", delivered: "Доставлен", cancelled: "Отменён", awaiting_packaging: "На сборке",
  awaiting_deliver: "Ожидает отгрузки", awaiting_registration: "Ожидает регистрации", arbitration: "Спорный",
  wb_created: "Создан", wb_buyout: "Выкуплен", wb_refusal: "Невыкуп", wb_return: "Возвращён",
};
const activeOrderStatuses = new Set(["wb_created", "awaiting_packaging", "awaiting_deliver", "awaiting_registration",
  "delivering", "awaiting_approve", "acceptance_in_progress", "sent_by_seller", "arbitration"]);
const orderView = [
  { id: "all", name: "Все заказы" }, { id: "active", name: "Активные заказы" },
  { id: "buyouts", name: "Выкупы ВБ" }, { id: "delivered", name: "Доставлено Ozon" },
  { id: "cancelled", name: "Отмены" }, { id: "refusal", name: "Невыкупы" }, { id: "return", name: "Возвраты" },
] as const;

function OrdersTable({ items, finance, preview, full }: { items: Row[]; finance: boolean; preview?: boolean; full: boolean }) {
  const params = new URLSearchParams(useSearch());
  const order = params.get("order");
  const [, navigate] = useLocation();
  const posting = params.get('posting');
  const productSku = params.get("productSku");
  const [status, setStatus] = useState<(typeof orderView)[number]["id"]>(() =>
    orderView.find(item => item.id === params.get("status"))?.id ?? "all");
  const [query, setQuery] = useProductSearch('posting', ["productSku", "productId", "marketplaceSku", "catalogProduct"]);
  const [limit, setLimit] = useState(50);
  const filtered = items.filter(row => (status === "all" ? row.category !== "return"
    : status === "active" ? activeOrderStatuses.has(row.status)
    : status === "buyouts" ? row.status === "wb_buyout"
    : status === "delivered" ? row.shop.marketplace === "ozon" && row.status === "delivered"
    : row.category === status) &&
    (order ? row.orderNumber === order && String(row.shop.id) === selectedStore(params) && row.shop.marketplace === params.get("platform")
      : posting ? row.orderNumber === posting
      : params.has("marketplaceSku") ? row.category === "order" && row.sku === params.get("marketplaceSku")
      : params.has("catalogProduct") ? row.category === "order" && row.productId === params.get("catalogProduct")
      : productSku ? row.category === "order" && (row.sellerSku === productSku || row.sku === params.get("productId"))
      : (row.orderNumber + " " + row.sellerSku + " " + row.name).toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru"))));
  return <>
    {!preview && <div className="header-actions">
      <select className="select" aria-label="Статус заказа" value={status} onChange={event => { setStatus(event.target.value as typeof status); setLimit(50); }}>
        {orderView.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      {order ? <p className="card-sub">Заказ из события · {order}</p>
        : <input className="input" aria-label="Поиск по заказу или товару" placeholder="Номер заказа, артикул или товар" value={query} onChange={event => { setQuery(event.target.value); setLimit(50); }} />}
      {order && <button type="button" className="btn btn-outline" onClick={() => {
        params.delete("order");
        navigate("/sales/report/orders?" + params);
      }}>К общему поиску</button>}
      {productSku && <button type="button" className="btn btn-outline" onClick={() => setQuery("")}>Снять отбор по артикулу {productSku}</button>}
    </div>}
    {filtered.length ? <>
      <SortableTable label="Все заказы" rows={filtered} limit={preview ? 5 : limit} sticky={!preview}
        rowKey={row => row.shop.id + ":" + row.source + ":" + row.id} columns={[
          { key: "date", title: "Дата", value: row => row.date },
          { key: "shop", title: "Магазин", value: row => shopLabel(row.shop),
            render: row => shopLabel(row.shop) + (row.source.startsWith("Ozon ") ? " · " + row.source.split(" ")[1] : "") },
          { key: "number", title: "Номер", value: row => row.orderNumber },
          { key: "product", title: "Товар", value: row => row.name || row.sellerSku },
          { key: "sku", title: "Артикул", value: row => row.sellerSku },
          { key: "units", title: "Шт.", value: row => row.units, numeric: true, render: row => quantity(row.units) },
          ...(finance ? [{ key: "amount", title: "Сумма заказа", value: (row: Row) => row.amount, numeric: true, render: (row: Row) => money(row.amount) }] : []),
          { key: "status", title: "Статус", value: row => orderStatuses[row.status] ?? (row.status || "Нет статуса") },
          { key: "reason", title: "Причина", value: row => row.reason },
        ]} />
      {!preview && limit < filtered.length && <button className="btn" onClick={() => setLimit(value => value + 50)}>Показать ещё заказы</button>}
    </> : order ? <DataNotice state={full ? "filtered" : "unavailable"}
      text={full ? "Заказ с этим номером не найден в выбранном магазине за указанный день." : "История за выбранный день ещё не подтверждена."}
      action={<Link className="btn btn-outline" href="/sales#all-orders">Выбрать другой период в продажах</Link>} />
      : !preview && (status !== "all" || query.trim()) ? <DataNotice state="filtered"
      text={full ? undefined : "Среди загруженных заказов нет совпадений с фильтром."}
      action={<button className="btn btn-outline" type="button" onClick={() => {
        setStatus("all");
        setQuery("");
        setLimit(50);
      }}>Сбросить фильтры заказов</button>} />
      : <DataNotice state={full ? "empty" : "unavailable"}
        text={full ? "За выбранный период заказов нет." : "Заказы за выбранный период пока не подтверждены."} />}
    <p className="card-sub">Список ВБ по статистике может не включать заказы с неподтверждённой оплатой. Даты отмен Ozon показаны по заказу.</p>
  </>;
}

function Reasons({ items, preview }: { items: Row[]; preview?: boolean }) {
  const [platform, setPlatform] = useState("all");
  const rows = ["ozon", "wildberries"].filter(value => platform === "all" || platform === value).flatMap(marketplace =>
    (["cancelled", "refusal", "return"] as const).flatMap(category => summaries(items.filter(item => item.shop.marketplace === marketplace && item.category === category)).map(summary => {
      const counts = new Map<string, number>();
      for (const row of summary.rows) if (row.reason) counts.set(row.reason, (counts.get(row.reason) ?? 0) + row.units);
      const ordered = [...counts].sort((left, right) => right[1] - left[1]).slice(0, 5);
      const label = (entry: [string, number]) => entry[0] + " · " + Math.round(entry[1] / summary.units * 100) + "%";
      return { key: marketplace + category + summary.key, marketplace: marketplace === "ozon" ? "Ozon" : "ВБ", product: summary.name, units: summary.units, reasons: ordered.map(label),
        event: category === "cancelled" ? "Отмена" : category === "refusal" ? "Невыкуп" : "Возврат" };
    })));
  return <><label>Площадка <select value={platform} onChange={event => setPlatform(event.target.value)}>
    <option value="all">Все площадки</option><option value="ozon">Ozon</option><option value="wildberries">ВБ</option>
  </select></label>
  {rows.length ? <SortableTable label="Причины отмен, невыкупов и возвратов" rows={rows} rowKey={row => row.key} limit={preview ? 5 : undefined}
    initialSort={{ key: "units", ascending: false }} columns={[
      { key: "marketplace", title: "Площадка", value: row => row.marketplace },
      { key: "event", title: "Событие", value: row => row.event },
      { key: "product", title: "Товар", value: row => row.product },
      { key: "units", title: "Единиц", value: row => row.units, numeric: true },
      { key: "reason", title: "Основная причина", value: row => row.reasons[0],
        render: row => row.reasons.length ? <ReasonList labels={row.reasons} /> : "Площадка не передала причину" },
    ]} /> : <p className="card-sub">По выбранной площадке события за период пока не получены.</p>}</>;
}

function ReasonList({ labels }: { labels: string[] }) {
  const [open, setOpen] = useState(false);
  return <div className={"sales-reasons" + (open ? " sales-reasons-open" : "")}>
    <button type="button" className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{labels[0]}</button>
    <ol>{labels.map(label => <li key={label}>{label}</li>)}</ol>
  </div>;
}

function Geography({ items, period, shops }: { items: Row[]; period: OrderChartPeriod; shops: Shop[] }) {
  const { workspace } = useCollaboration();
  const member = workspace?.members.find(candidate => candidate.userId === workspace.currentUserId);
  const canPlan = workspace?.role === "owner" || workspace?.role === "admin" || member?.sections.includes("inventory");
  const withLocation = items.filter(row => row.location);
  const [expanded, setExpanded] = useState<number[]>([]);
  const [expandedProducts, setExpandedProducts] = useState<ReadonlySet<string>>(() => new Set());
  const byPlace = (rows: Row[]) => {
    const places = new Map<string, { name: string; units: number; rows: Row[] }>();
    for (const row of rows) {
      const point = places.get(row.location) ?? { name: row.location, units: 0, rows: [] };
      point.units += row.units;
      point.rows.push(row);
      places.set(row.location, point);
    }
    return [...places.values()].sort((a, b) => b.units - a.units);
  };
  if (!shops.length) return <DataNotice state="unavailable" text="География появится, когда будут доступны заказы выбранных магазинов." />;
  return ["ozon", "wildberries"].filter(platform => shops.some(shop => shop.marketplace === platform)).map(platform => {
    const place = platform === "ozon" ? "кластерам доставки" : "регионам доставки";
    const own = withLocation.filter(row => row.shop.marketplace === platform);
    const platformShops = shops.filter(shop => shop.marketplace === platform);
    const storeBody = (shop: Shop) => {
          const own = withLocation.filter(row => row.shop.id === shop.id);
          if (!own.length) return <p className="card-sub">{shop.error || shop.sources.find(source => source.error)?.error ||
            (items.some(row => row.shop.id === shop.id) ? "Для загруженных заказов площадка не передала регионы доставки." : "Заказов с географией за выбранный период пока нет.")}</p>;
          const groups = byPlace(own);
          const ownPeriod = { ...period, comparableRows: period.comparableRows?.filter(row => row.location && row.shop.id === shop.id) };
          return <>
            <OrderChartSummary rows={own} period={ownPeriod} />
            <Bars label={"Заказано по " + place + " · " + shop.name} data={groups} />
            <details>
              <summary>География по артикулам</summary>
              {summaries(own).map(item => {
                const key = shop.id + ":" + item.key;
                const productPeriod = { ...ownPeriod, comparableRows: ownPeriod.comparableRows?.filter(row => productKey(row) === item.key) };
                return <details key={key} onToggle={event => {
                  const open = event.currentTarget.open;
                  setExpandedProducts(current => {
                    const next = new Set(current);
                    if (open) next.add(key);
                    else next.delete(key);
                    return next;
                  });
                }}>
                  <summary>{item.name} · {item.sku || "Артикул не указан"} · {quantity(item.units)} шт.</summary>
                  {expandedProducts.has(key) && <><OrderChartSummary rows={item.rows} period={productPeriod} />
                    <Bars label={"По " + place + " · " + (item.sku || item.name)} data={byPlace(item.rows)} /></>}
                </details>;
              })}
            </details>
            {groups.map(group => <details key={group.name}><summary>{group.name} · {quantity(group.units)} шт.</summary>
              <ProductRows items={summaries(group.rows)} finance={false} period={{
                ...ownPeriod, comparableRows: ownPeriod.comparableRows?.filter(row => row.location === group.name),
              }} />
              {canPlan && <div className="header-actions">
                {summaries(group.rows).map(item => <Link className="btn btn-outline" key={item.key}
                  href={"/inventory?" + new URLSearchParams({ store: String(shop.id), region: group.name,
                    article: item.rows[0]?.sku || item.sku, return: "sales" })}>
                  Планировать пополнение · {item.sku || item.name}
                </Link>)}
              </div>}
            </details>)}
          </>;
    };
    if (platformShops.length === 1) return <div key={platform} className="sales-region">
      <h3>{shopLabel(platformShops[0])}</h3>{storeBody(platformShops[0])}
    </div>;
    return <div key={platform} className="sales-region">
      <h3>{platformLabel(platform)}</h3>
      {own.length > 0 && <><OrderChartSummary rows={own} period={{ ...period, comparableRows: period.comparableRows?.filter(row => row.location && row.shop.marketplace === platform) }} />
        <Bars label={"Заказано по " + place} data={byPlace(own)} /></>}
      {platformShops.map(shop => <details key={shop.id} onToggle={event => {
        const open = event.currentTarget.open;
        setExpanded(current => open ? [...new Set([...current, shop.id])] : current.filter(id => id !== shop.id));
      }}><summary>{shopLabel(shop)}</summary>{expanded.includes(shop.id) && storeBody(shop)}</details>)}
    </div>;
  });
}

const periodKey = "navigator-abc-period";
const noPromptKey = "navigator-abc-hide-period-prompt";
const periods = [{ days: 91, title: "13 недель" }, { days: 30, title: "30 дней" }, { days: 14, title: "14 дней" }, { days: 7, title: "7 дней" }];
const pct = (ratio: number | null) => ratio === null ? "—" : ratio.toLocaleString("ru-RU", { style: "percent", maximumFractionDigits: 1 });

function coveredForAbc(shop: Shop) {
  const sources = shop.sources.filter(source => !["Возвраты Ozon", "Лента ВБ"].includes(source.source));
  return Boolean(shop.sourceFrom && !shop.error && !shop.sync?.stale && sources.length && sources.every(source => !source.error));
}

function abcOrderCoverage(shop: Shop, to: string) {
  if (shop.orderCoverage !== undefined) return shop.orderCoverage;
  return coveredForAbc(shop) ? { from: shop.sourceFrom!, to } : null;
}

function rankAbcOrders(rows: Row[], from: string, to: string, covered: boolean) {
  const items = summaries(rows.filter(row => row.date >= from && row.date <= to));
  const total = items.reduce((sum, item) => sum + item.units, 0);
  const days = calendarDays(from, to);
  const fullWeeks = Math.floor(days.length / 7);
  const weekOf = new Map(days.slice(days.length - fullWeeks * 7).map((day, index) => [day, Math.floor(index / 7)]));
  let cumulative = 0;
  return items.map((item, index) => {
    const lowerShare = total ? cumulative / total : 0;
    cumulative += item.units;
    const weeks = Array.from({ length: fullWeeks }, () => 0);
    for (const row of item.rows) {
      const week = weekOf.get(row.date);
      if (week !== undefined) weeks[week] += row.units;
    }
    const mean = covered && fullWeeks >= 2 ? weeks.reduce((sum, units) => sum + units, 0) / fullWeeks : null;
    const variation = mean !== null && mean > 0
      ? Math.sqrt(weeks.reduce((sum, units) => sum + (units - mean) ** 2, 0) / fullWeeks) / mean : null;
    return { ...item, position: index + 1, share: covered && total ? item.units / total : null,
      cumulative: covered && total ? cumulative / total : null, mean, variation,
      fullWeeks: covered ? fullWeeks : null,
      zeroDays: covered ? days.length - new Set(item.rows.map(row => row.date)).size : null,
      abc: covered && total ? lowerShare < .8 ? "A" : lowerShare < .95 ? "B" : "C" : null,
      xyz: variation === null ? null : variation <= .1 ? "X" : variation <= .25 ? "Y" : "Z" };
  });
}

function abcScope(shops: Shop[], from: string, to: string) {
  const coverage = shops.map(shop => ({ shop, range: abcOrderCoverage(shop, to) }));
  const commonFrom = coverage.reduce((day, item) => item.range && item.range.from > day ? item.range.from : day, from);
  const commonTo = coverage.reduce((day, item) => item.range && item.range.to < day ? item.range.to : day, to);
  const canCompare = coverage.length > 0 && coverage.every(item => item.range) && commonFrom <= commonTo;
  return { coverage, commonFrom, commonTo, canCompare };
}

export function orderAbcRatings(result: SalesOrderResult, from: string, to: string) {
  const { commonFrom, commonTo, canCompare } = abcScope(result.shops, from, to);
  const orders = resultRows(result).filter(row => row.category === "order");
  const total = new Map<string, { abc: string | null; xyz: string | null }>();
  const stores = new Map<string, { abc: string | null; xyz: string | null }>();
  function assign(map: typeof total, ranks: ReturnType<typeof rankAbcOrders>) {
    for (const rank of ranks) {
      for (const row of rank.rows) {
        if (row.sellerSku) map.set(row.shop.id + ":" + row.sellerSku, { abc: rank.abc, xyz: rank.xyz });
      }
    }
  }
  if (canCompare) assign(total, rankAbcOrders(orders, commonFrom, commonTo, true));
  for (const shop of result.shops) {
    const range = abcOrderCoverage(shop, to);
    if (range) assign(stores, rankAbcOrders(orders.filter(row => row.shop.id === shop.id),
      canCompare ? commonFrom : range.from, canCompare ? commonTo : range.to, true));
  }
  return { total, stores, from: canCompare ? commonFrom : null, to: canCompare ? commonTo : null };
}

function CatalogWithoutOrders({ filters, orders, sales }: { filters: Filters; orders: Row[]; sales?: Result }) {
  const [result, setResult] = useState<StoreCatalog>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void getStoreCatalog(controller.signal, false, false, true).then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(() => { if (!controller.signal.aborted) setError("Не удалось загрузить каталог выбранных магазинов."); });
    return () => controller.abort();
  }, [filters.store]);
  if (error) return <DataNotice state="error" text={error} />;
  if (!result || !sales) return <p role="status">Проверяем каталог и покрытие заказов…</p>;
  const shops = result.shops.filter(shop => (!filters.store || String(shop.id) === filters.store)
    && (filters.platform === "all" || shop.marketplace === filters.platform));
  const shopById = new Map(shops.map(shop => [shop.id, shop]));
  const completed = new Set(sales.shops.filter(shop => {
    const range = abcOrderCoverage(shop, filters.to);
    return range && range.from <= filters.from && range.to >= filters.to;
  }).map(shop => shop.id));
  const identities = new Set(orders.filter(row => row.date >= filters.from && row.date <= filters.to)
    .flatMap(row => [row.sku, row.sellerSku].filter(Boolean).map(id => row.shop.id + ":" + id)));
  const rows = result.cards.filter(card => shopById.has(card.storeId) && !card.archived
    && ![card.externalId, card.sellerSku].some(id => identities.has(card.storeId + ":" + id)));
  return <>
    <p className="card-sub">Сопоставление заказов и действующих карточек по магазину и артикулу площадки. Период {filters.from} — {filters.to}.</p>
    {shops.some(shop => shop.error || shop.sync?.stale) && <p role="status">Каталог покрыт частично. Часть карточек могла не загрузиться.</p>}
    {rows.length ? <SortableTable label="Карточки без подтверждённых заказов" rows={rows}
      rowKey={card => card.storeId + ":" + card.externalId + ":" + card.sellerSku} columns={[
        { key: "name", title: "Карточка", value: card => card.cardName || card.productName || card.sellerSku },
        { key: "sku", title: "Артикул", value: card => card.sellerSku },
        { key: "shop", title: "Магазин", value: card => shopLabel(shopById.get(card.storeId)!) },
        { key: "orders", title: "Заказано, шт.", value: card => completed.has(card.storeId) ? 0 : null,
          render: card => completed.has(card.storeId) ? "0" : "Заказы за весь период ещё не подтверждены" },
      ]} /> : <p className="card-sub">Среди загруженных карточек нет товаров для этого отбора.</p>}
  </>;
}

function AbcXyz({ filters, full = false, initialDays, initialMode, salesPeriod = "current" }: {
  filters: Filters; full?: boolean; initialDays?: number; initialMode?: string; salesPeriod?: string;
}) {
  const [period, setPeriod] = useState(() => {
    const saved = initialDays ?? Number(localStorage.getItem(periodKey));
    return periods.some(item => item.days === saved) ? saved : 91;
  });
  const [ask, setAsk] = useState(false);
  const [hide, setHide] = useState(false);
  const [defaultPeriod, setDefaultPeriod] = useState(period);
  const [mode, setMode] = useState(initialMode === "ABC" || initialMode === "XYZ" ? initialMode : "ABC/XYZ");
  const [query, setQuery] = useProductSearch();
  const [classFilter, setClassFilter] = useState(() => new URLSearchParams(window.location.search).get("class") ?? "");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [withoutOrders, setWithoutOrders] = useState(false);
  const [fullOnMobile, setFullOnMobile] = useState(false);
  const from = new Date(Date.parse(filters.to) - (period - 1) * 86400_000).toISOString().slice(0, 10);
  const { value, error } = useOrders({ ...filters, from });
  const shops = value?.shops ?? [];
  const { coverage, commonFrom, commonTo, canCompare } = abcScope(shops, from, filters.to);
  const orders = resultRows(value).filter(row => row.category === "order");
  const ranked = rankAbcOrders(orders, canCompare ? commonFrom : from, canCompare ? commonTo : filters.to, canCompare);
  const days = calendarDays(canCompare ? commonFrom : from, canCompare ? commonTo : filters.to);
  const showAbc = mode !== "XYZ" && canCompare;
  const showMean = mode !== "ABC" && ranked.some(item => item.mean !== null);
  const showXyz = showMean && ranked.some(item => item.variation !== null);
  const groups = new Map<number, Row[]>();
  for (const row of orders) {
    const shopRows = groups.get(row.shop.id);
    if (shopRows) shopRows.push(row);
    else groups.set(row.shop.id, [row]);
  }
  const positions = new Map<string, Array<{ shop: Shop; ranking: (typeof ranked)[number] }>>();
  for (const [id, shopRows] of groups) {
    const shop = shopRows[0].shop;
    const range = abcOrderCoverage(shop, filters.to);
    for (const ranking of rankAbcOrders(shopRows, canCompare ? commonFrom : range?.from ?? from,
      canCompare ? commonTo : range?.to ?? filters.to, Boolean(range))) {
      const list = positions.get(ranking.key) ?? [];
      list.push({ shop, ranking });
      positions.set(ranking.key, list);
    }
  }
  const breakdown = (key: string) => <ul className="abc-store-ranks">
    {(positions.get(key) ?? []).map(({ shop, ranking }) => <li key={shop.id}>
      <span>{shopLabel(shop)}</span>
      <strong>{ranking.position}-е место · {quantity(ranking.units)} шт.</strong>
      {ranking.abc && <span>{[mode !== "XYZ" && ranking.abc, mode !== "ABC" && ranking.xyz].filter(Boolean).join(" · ")}</span>}
      {!ranking.abc && <small>По загруженным заказам</small>}
      {full && <Link href={"/sales/abc-xyz?" + new URLSearchParams({ ...filters, store: String(shop.id), platform: shop.marketplace, days: String(period), mode })}>Открыть магазин →</Link>}
    </li>)}
  </ul>;
  const columns: SortColumn<(typeof ranked)[number]>[] = [
    { key: "position", title: "Место", value: item => item.position, numeric: true },
    { key: "product", title: "Товар", value: item => item.name, render: item => (value?.shops.length ?? 0) > 1
      ? <button type="button" className="abc-rank-toggle" aria-expanded={expanded.has(item.key)} onClick={() => setExpanded(current => {
        const next = new Set(current);
        if (next.has(item.key)) next.delete(item.key);
        else next.add(item.key);
        return next;
      })}>{item.name}<ChevronDown size={14} aria-hidden="true" /></button>
      : item.name },
    { key: "sku", title: "Артикул", value: item => item.sku || null },
    { key: "units", title: "Заказано, шт.", value: item => item.units, render: item => quantity(item.units), numeric: true },
    { key: "orderDays", title: "Дней с заказами", value: item => new Set(item.rows.map(row => row.date)).size, numeric: true },
  ];
  if (value?.finance && ranked.some(item => item.amount !== null)) columns.push({ key: "amount", title: "Сумма заказов", value: item => item.amount, render: item => money(item.amount), numeric: true });
  if (showAbc) columns.push(
    { key: "share", title: "Доля количества", value: item => item.share, render: item => pct(item.share), numeric: true },
    { key: "cumulative", title: "Накопленная доля", value: item => item.cumulative, render: item => pct(item.cumulative), numeric: true },
    { key: "abc", title: "ABC", value: item => item.abc, render: item => item.abc &&
      <details><summary>{item.abc}</summary><p>Доля штук {pct(item.share)}. Накопленная доля {pct(item.cumulative)}. Границы групп 80% и 95%.</p></details> },
  );
  if (full) columns.push({ key: "zero-days", title: "Дней без заказов", value: item => item.zeroDays, numeric: true });
  if (full && mode !== "ABC") columns.push({ key: "weeks", title: "Полных недель", value: item => item.fullWeeks, numeric: true });
  if (showMean) columns.push({ key: "mean", title: "В среднем за неделю, шт.", value: item => item.mean, render: item => item.mean === null ? "—" : quantity(item.mean), numeric: true });
  if (showXyz) columns.push(
    { key: "variation", title: "Колебание спроса", value: item => item.variation, render: item => pct(item.variation), numeric: true },
    { key: "xyz", title: "XYZ", value: item => item.xyz, render: item => item.xyz && item.variation !== null
      ? <details><summary>{item.xyz}</summary><p>Колебание {pct(item.variation)} по {item.fullWeeks} полным неделям. Границы 10% и 25%.</p></details> : item.xyz },
  );
  const shortlist = (entries: typeof ranked) => <ul className="abc-shortlist">{entries.map(item => <li key={item.key}>
    <div>{(value?.shops.length ?? 0) > 1 ? <details><summary>{item.name}</summary>{breakdown(item.key)}</details> : item.name}
      {item.sku && <small>{item.sku}</small>}</div>
    <span><strong>{quantity(item.units)} шт.</strong>
      <small>{[mode !== "XYZ" && item.abc, mode !== "ABC" && item.xyz].filter(label => label && label !== "—").join(" · ")}</small>
    </span>
  </li>)}</ul>;
  const filtered = ranked.filter(item => (item.name + " " + item.sku).toLocaleLowerCase("ru-RU").includes(query.trim().toLocaleLowerCase("ru-RU")) &&
    (!classFilter || [item.abc, item.xyz, (item.abc ?? "") + (item.xyz ?? "")].includes(classFilter)));
  const detailHref = (group = "") => "/sales/abc-xyz?" + new URLSearchParams({
    ...filters, days: String(period), mode, period: salesPeriod, ...(group ? { class: group } : {}),
  });
  const segment = (key: string) => ranked.filter(item => [item.abc, item.xyz, (item.abc ?? "") + (item.xyz ?? "")].includes(key));
  const classNames = { A: "Основной вклад", B: "Средний вклад", C: "Небольшой вклад", X: "Ровный спрос", Y: "Умеренные колебания", Z: "Нестабильный спрос" };
  const groupsForMode = mode === "ABC" ? ["A", "B", "C"] : mode === "XYZ" ? ["X", "Y", "Z"] :
    showXyz ? ["AX", "AY", "AZ", "BX", "BY", "BZ", "CX", "CY", "CZ"] : ["A", "B", "C"];
  return <section className="card" id="sales-abc-xyz">
    {full ? <h1>ABC/XYZ-анализ</h1> : <h2>ABC/XYZ-анализ</h2>}
      <p className="card-sub">ABC показывает вклад по количеству заказов. XYZ показывает устойчивость спроса. Например, AZ — высокий вклад при нерегулярном спросе.</p>
      <details className="section-data-action">
        <summary>Что означают A, B, C, X, Y, Z</summary>
        <p>Сортируем товары по заказанным штукам. Группа зависит от накопленной доли перед добавлением товара.</p>
        <ul><li>A · меньше 80%</li><li>B · от 80% до 95%</li><li>C · от 95%</li></ul>
        <p>Устойчивость считаем по колебанию недельных заказов минимум за две полные недели.</p>
        <ul><li>X · до 10% включительно</li><li>Y · свыше 10% до 25% включительно</li><li>Z · свыше 25%</li></ul>
      </details>
      <div className="header-actions">
        <select className="select" aria-label="Период ABC и XYZ" value={period} onChange={event => {
          setPeriod(Number(event.target.value));
          setAsk(localStorage.getItem(noPromptKey) !== "yes");
        }}>{periods.map(item => <option key={item.days} value={item.days}>{item.title}</option>)}</select>
        <select className="select" aria-label="Таблица анализа" value={mode} onChange={event => { setMode(event.target.value); setClassFilter(""); }}>
          {["ABC/XYZ", "ABC", "XYZ"].map(item => <option key={item}>{item}</option>)}
        </select>
      </div>
      <details className="section-data-action">
        <summary>Настройки</summary>
        <label>Выбрать основной период <select className="select" value={defaultPeriod} onChange={event => setDefaultPeriod(Number(event.target.value))}>
          {periods.map(item => <option key={item.days} value={item.days}>{item.title}</option>)}
        </select></label>
        <button className="btn" onClick={() => { localStorage.setItem(periodKey, String(defaultPeriod)); setPeriod(defaultPeriod); setAsk(false); }}>Сохранить основной период</button>
      </details>
      {ask && <div className="info-banner">Сохранить выбранный период как основной?
        <button className="btn" onClick={() => { localStorage.setItem(periodKey, String(period)); setDefaultPeriod(period); setAsk(false); }}>Да</button>
        <button className="btn" onClick={() => { if (hide) localStorage.setItem(noPromptKey, "yes"); setAsk(false); }}>Нет</button>
        <label><input type="checkbox" checked={hide} onChange={event => setHide(event.target.checked)} /> Больше не спрашивать</label>
      </div>}
      <Coverage data={value} error={error} from={from} />
      {canCompare && <p className="card-sub">Учтено {days.length} дн. · {commonFrom} — {commonTo} · {shops.map(shopLabel).join(", ")}</p>}
      {canCompare && commonTo < filters.to && <p className="card-sub">Последние дни вне общего подтверждённого периода.</p>}
      {coverage.length > 0 && <details className="section-data-action">
        <summary>Какие даты подтверждены по магазинам</summary>
        <ul>{coverage.map(({shop, range}) => <li key={shop.id}>{shopLabel(shop)} · {range
          ? `${range.from} — ${range.to}` : "Период ещё не подтверждён"}</li>)}</ul>
      </details>}
      {!canCompare && ranked.length > 0 && <p className="card-sub" role="status">Показан рейтинг по загруженным заказам. Для общих классов нужен подтверждённый период всех выбранных магазинов.</p>}
      {canCompare && mode !== "ABC" && days.length < 14 && <p className="card-sub">Для XYZ нужны две полные недели.</p>}
      {value && !ranked.length && <p className="card-sub">{canCompare ? "Заказов без отмен за учтённый период нет." : "Данные для рейтинга пока недоступны."}</p>}
      {canCompare && ranked.length > 0 && (showAbc || showXyz) && <section aria-label="Распределение товаров по группам ABC и XYZ">
        <h3>{showAbc && showXyz ? "Матрица ассортимента" : "Группы товаров"}</h3>
        <p className="card-sub">ABC оценивает вклад в количество заказов, XYZ — устойчивость спроса по полным неделям.</p>
        <div className="abc-matrix">
          {groupsForMode.map(key => {
            const entries = segment(key);
            const label = entries.length + " товаров · " + quantity(entries.reduce((sum, item) => sum + item.units, 0)) + " шт.";
            const summary = <><strong>{key}</strong><span>{label}</span></>;
            const title = key.split("").map(letter => classNames[letter as keyof typeof classNames]).join(", ");
            return full ? <button key={key} type="button" title={title} disabled={!entries.length}
              aria-pressed={classFilter === key} onClick={() => setClassFilter(value => value === key ? "" : key)}>{summary}</button>
              : entries.length ? <Link key={key} href={detailHref(key)} title={title}>{summary}</Link> : <span key={key} title={title}>{summary}</span>;
          })}
        </div>
        {full && classFilter && <button type="button" className="btn btn-outline" onClick={() => setClassFilter("")}>Все группы</button>}
      </section>}
      {full && <label className="form-field"><span>Карточки без заказов</span>
        <input type="checkbox" checked={withoutOrders} onChange={event => setWithoutOrders(event.target.checked)} /></label>}
      {full && withoutOrders && <CatalogWithoutOrders key={filters.store} filters={{ ...filters, from }} orders={orders} sales={value} />}
      {full && !withoutOrders && ranked.length > 0 && <>
        <p className="card-sub">ABC показывает вклад товара в заказанное количество. XYZ оценивает стабильность заказов по полным неделям.</p>
        <label>Найти товар <input className="select" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Название или артикул" /></label>
        {filtered.length ? <><button className="btn btn-outline abc-mobile-toggle" type="button"
          onClick={() => setFullOnMobile(value => !value)}>{fullOnMobile ? "Показать компактный список" : "Показать полную таблицу"}</button>
          <div className={"abc-full-table" + (fullOnMobile ? " abc-full-table--mobile" : "")}><SortableTable label="Таблица ABC/XYZ" rows={filtered} columns={columns} rowKey={item => item.key} sticky="product"
          initialSort={{ key: "position", ascending: true }} expanded={item => expanded.has(item.key) && breakdown(item.key)} /></div>
          <ul className={"abc-mobile-list" + (fullOnMobile ? " abc-mobile-list--closed" : "")}>{filtered.map(item => <li key={item.key}>
            <details><summary><span>{item.name}</span><strong>{quantity(item.units)} шт.
              {item.abc || item.xyz ? ` · ${item.abc ?? ""}${item.xyz ?? ""}` : ""}</strong></summary>
              <dl>{columns.filter(column => !["product", "units", "abc", "xyz"].includes(column.key))
                .map(column => <div key={column.key}><dt>{column.title}</dt><dd>{column.render ? column.render(item) : column.value(item) ?? "—"}</dd></div>)}</dl>
              {breakdown(item.key)}
            </details>
          </li>)}</ul></>
          : <p>Товары по этому запросу не найдены.</p>}
      </>}
      {!full && ranked.length > 0 && <>
        <div className="grid-2-even">
          <div><h3>Больше всего заказали</h3>{shortlist(ranked.slice(0, 5))}</div>
          <div><h3>Меньше всего заказали</h3>{shortlist(ranked.slice(-5).reverse())}</div>
        </div>
        <Link className="btn btn-card-action" href={detailHref()}>Подробнее об ABC/XYZ →</Link>
      </>}
  </section>;
}

function FullProductTable({ filters }: { filters: Filters }) {
  const { value, error } = useOrders(filters);
  const { value: previous } = useOrders(previousOrderRange(filters), Boolean(value));
  const chartPeriod = orderChartPeriod(filters, value, previous);
  const [ascending, setAscending] = useState(false);
  const [overviewOpen, setOverviewOpen] = useState(true);
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const orders = useMemo(() => resultRows(value).filter(row => row.category === "order"), [value]);
  const products = useMemo(() => summaries(orders), [orders]);
  const anyExpanded = overviewOpen || products.some(item => expandedKeys.has(item.key));

  function changeExpanded(key: string, open: boolean) {
    setExpandedKeys(current => {
      if (current.has(key) === open) return current;
      const next = new Set(current);
      if (open) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  function toggleAllCharts() {
    setOverviewOpen(!anyExpanded);
    setExpandedKeys(new Set(anyExpanded ? [] : products.map(item => item.key)));
  }

  return <div className="sales-details">
    <div className="page-header"><h1>Продажи по всем товарам</h1></div>
    <Coverage data={value} error={error} from={filters.from} />
    {products.length > 0 && <div className="sales-product-chart-control">
      <button className="btn btn-primary" type="button" aria-controls="sales-product-charts" aria-expanded={anyExpanded}
        onClick={toggleAllCharts}>
        {anyExpanded ? "Свернуть всё" : "Развернуть всё"} <ChevronDown size={15} aria-hidden="true" />
      </button>
    </div>}
    <div id="sales-product-charts">
      {value && <details className="card sales-product-overview" open={overviewOpen} onToggle={event => setOverviewOpen(event.currentTarget.open)}>
        <summary><strong>Динамика заказов по всем товарам</strong></summary>
        <p className="card-sub">Заказано за выбранный период, без отмен.</p>
        {overviewOpen && <ProductDailyBars rows={orders} period={chartPeriod} label="Заказы по всем товарам по дням с разбивкой по магазинам" />}
      </details>}
      <section className="card">
        <button className="btn" onClick={() => setAscending(current => !current)}>{ascending ? "Сначала наиболее продаваемые" : "Сначала наименее продаваемые"}</button>
        <ProductRows items={ascending ? [...products].reverse() : products} finance={Boolean(value?.finance)}
          expandedKeys={expandedKeys} onExpandedChange={changeExpanded} period={chartPeriod} />
      </section>
    </div>
  </div>;
}

export function SalesProductPage() {
  const params = new URLSearchParams(useSearch());
  const from = params.get("from"), to = params.get("to");
  const valid = (day: string | null) => Boolean(day && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day);
  if (!from || !to || !valid(from) || !valid(to) || from > to) {
    return <div className="card"><h1>Продажи по всем товарам</h1><Link href="/sales">Выбрать период в продажах →</Link></div>;
  }
  return <FullProductTable filters={{ from, to, platform: params.get("platform") ?? "all", store: selectedStore(params) }} />;
}

export function SalesAbcXyzPage() {
  const params = new URLSearchParams(useSearch());
  const [, navigate] = useLocation();
  const [stores, setStores] = useState<MarketplaceStore[]>([]);
  const platform = params.get("platform") ?? "all";
  const store = selectedStore(params);
  useEffect(() => {
    let active = true;
    void getMarketplaceStores().then(result => { if (active) setStores(result.stores); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  const to = params.get("to");
  if (!to || !/^\d{4}-\d{2}-\d{2}$/.test(to) || !Number.isFinite(Date.parse(to)) || new Date(to).toISOString().slice(0, 10) !== to) {
    return <section className="card"><h1>ABC/XYZ-анализ</h1><Link href="/sales#sales-abc-xyz">Выбрать период в продажах →</Link></section>;
  }
  function changeScope(key: "platform" | "store", selected: string) {
    const next = new URLSearchParams(params);
    next.set(key, selected);
    if (key === "platform") next.delete("store");
    navigate("/sales/abc-xyz?" + next);
  }
  return <><div className="header-actions abc-scope">
    <label>Площадка <select className="select" value={platform} onChange={event => changeScope("platform", event.target.value)}>
      <option value="all">Все площадки</option><option value="ozon">Ozon</option><option value="wildberries">ВБ</option>
    </select></label>
    <label>Магазин <select className="select" value={store} onChange={event => changeScope("store", event.target.value)}>
      <option value="">Все магазины</option>
      {store && !stores.some(item => String(item.id) === store) && <option value={store}>Выбранный магазин</option>}
      {stores.filter(item => platform === "all" || item.marketplace === platform).map(item =>
        <option key={item.id} value={String(item.id)}>{platformLabel(item.marketplace)} · {item.storeName}</option>)}
    </select></label>
  </div><AbcXyz full filters={{ from: to, to, platform, store }}
    initialDays={params.has("days") ? Number(params.get("days")) : undefined} initialMode={params.get("mode") ?? undefined} /></>;
}

const salesReports = {
  returns: 'Причины отмен, невыкупов и возвратов',
  geography: 'География продаж',
  delivery: 'Доставка и самовывоз',
  orders: 'Все заказы',
} as const;
type SalesReport = keyof typeof salesReports;

export function SalesReportPage({ name }: { name: string }) {
  const params = new URLSearchParams(useSearch());
  const from = params.get("from"), to = params.get("to");
  const validDate = (value: string | null): value is string => value !== null && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!Object.hasOwn(salesReports, name) || !validDate(from) || !validDate(to) || from > to) {
    return <section className="card"><h1>Продажи</h1><Link className="btn btn-card-action" href="/sales">Выбрать период и отчёт →</Link></section>;
  }
  return <SalesDetails detail={name as SalesReport} from={from} to={to}
    platform={params.get("platform") ?? "all"} store={selectedStore(params)} period={params.get("period") ?? "current"} />;
}

type SeasonCard = { sellerSku: string; externalId: string };
function SeasonMonth({ filters, month, interest, keyword, card, onTotal }: {
  filters: Filters; month: string; interest: number; keyword: string; card?: SeasonCard;
  onTotal: (month: string, total: number | null) => void;
}) {
  const from = month + "-01";
  const start = new Date(from + "T00:00:00Z");
  const to = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  const { value, error } = useOrders({ ...filters, from, to });
  const covered = hasOrderCoverage(value, from);
  const orders = resultRows(value).filter(row => row.category === "order" &&
    (card ? (row.sellerSku === card.sellerSku || row.sku === card.externalId)
      : (row.name + " " + row.sellerSku).toLocaleLowerCase("ru").includes(keyword)));
  const total = covered ? orders.reduce((sum, row) => sum + row.units, 0) : null;
  const orderLink = new URLSearchParams({ from, to, platform: filters.platform, store: filters.store,
    ...(card ? { productSku: card.sellerSku, productId: card.externalId } : { q: keyword }) });
  useEffect(() => { onTotal(month, total); }, [month, onTotal, total]);
  return <tr><th scope="row">{month}</th><td>{quantity(interest)}</td>
    <td>{total !== null ? quantity(total)
      : error ? "Не удалось получить заказы" : value ? "Период подтверждён частично" : "Загружаем…"}</td>
    <td><Link href={"/sales/report/orders?" + orderLink}>Заказы за {month} →</Link>
      <MonthOrderEvents scope={{ ...filters, from, to }} /></td></tr>;
}

function SeasonExperiment({ filters }: { filters: Filters }) {
  const [keyword, setKeyword] = useState("");
  const [phrase, setPhrase] = useState("");
  const [catalog, setCatalog] = useState<StoreCatalog>();
  const [catalogError, setCatalogError] = useState(false);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [fileName, setFileName] = useState("");
  const [region, setRegion] = useState("");
  const [months, setMonths] = useState<{ month: string; interest: number }[]>([]);
  const [error, setError] = useState("");
  const [compare, setCompare] = useState(false);
  const [reading, setReading] = useState(false);
  const [totals, setTotals] = useState<Record<string, number | null>>({});
  useEffect(() => {
    if (!catalogOpen || catalog || catalogError) return;
    const controller = new AbortController();
    void getStoreCatalog(controller.signal, false, false, true).then(value => {
      if (!controller.signal.aborted) setCatalog(value);
    }).catch(() => { if (!controller.signal.aborted) setCatalogError(true); });
    return () => controller.abort();
  }, [catalogOpen, catalog, catalogError]);
  const scope = new Map((catalog?.shops ?? []).filter(shop => (!filters.store || String(shop.id) === filters.store)
    && (filters.platform === "all" || shop.marketplace === filters.platform)).map(shop => [shop.id, shop]));
  const catalogKey = (card: StoreCatalog["cards"][number]) => `${card.storeId}:${card.externalId}:${card.sellerSku}`;
  const choices = (catalog?.cards ?? []).filter(card => !card.archived && scope.has(card.storeId) && card.sellerSku);
  const chosen = choices.find(card => catalogKey(card) === selected);
  const [phrasePeriod, setPhrasePeriod] = useState("current");
  const [phrasePreview, setPhrasePreview] = useState(false);
  let sourceSku = chosen?.externalId;
  if (chosen && scope.get(chosen.storeId)?.marketplace === "ozon") {
    try { sourceSku = String(JSON.parse(chosen.marketplaceData).ozonSku ?? ""); } catch { sourceSku = undefined; }
  }
  const phrases = useSavedReport<{ terms: { text: string }[]; from?: string; to?: string; source?: string; detail?: string;
    partial?: boolean; pending?: boolean }>(catalogOpen && chosen && sourceSku
    ? "/api/marketplace/promotion/seasonal-phrases?" + new URLSearchParams({ storeId: String(chosen.storeId), sku: sourceSku, period: phrasePeriod }) : "",
    data => Boolean(data.pending || data.partial));
  const search = keyword.trim().toLocaleLowerCase("ru");
  const options = choices.filter(card => card === chosen || !search ||
    `${card.sellerSku} ${card.cardName} ${card.productName ?? ""}`.toLocaleLowerCase("ru").includes(search));
  const target = chosen ? { ...filters, store: String(chosen.storeId), platform: scope.get(chosen.storeId)!.marketplace } : filters;
  const changeProduct = (value: string) => {
    const next = choices.find(card => catalogKey(card) === value);
    setSelected(value);
    setPhrasePreview(false);
    if (next) setPhrase(next.cardName || next.sellerSku);
    setCompare(false);
  };
  const receiveTotal = useCallback((month: string, total: number | null) => {
    setTotals(current => current[month] === total ? current : { ...current, [month]: total });
  }, []);
  async function read(file: File) {
    setReading(true);
    setError("");
    setMonths([]);
    setFileName("");
    setTotals({});
    setCompare(false);
    try {
      if (file.size > 1_000_000) throw new Error("Выберите CSV размером до 1 МБ.");
      const csv = readLocalCsv(await file.text());
      const dateIndex = csv.headers.findIndex(header => /^(дата|месяц|период|date|month)$/i.test(header));
      const valueIndex = csv.headers.findIndex(header => /^(число запросов|количество запросов|запросы|запросов|показы|число показов|queries|count)$/i.test(header));
      if (dateIndex < 0 || valueIndex < 0) throw new Error("Укажите в CSV колонки «Месяц» и «Число запросов».");
      const currentMonth = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit" }).format(new Date());
      const rows = csv.rows.flatMap(row => {
        const raw = row[dateIndex] ?? "";
        const month = localCsvDate(/^\d{4}-\d{2}$/.test(raw) ? raw + "-01" : raw)?.slice(0, 7);
        const number = (row[valueIndex] ?? "").replace(/\s/g, "");
        return month && month < currentMonth && /^\d+$/.test(number) && Number.isSafeInteger(Number(number))
          ? [{ month, interest: Number(number) }] : [];
      });
      if (!rows.length) throw new Error("В выписке нет строк с закрытым месяцем и количеством запросов.");
      if (new Set(rows.map(row => row.month)).size !== rows.length) throw new Error("Оставьте одну запись на месяц для выбранного региона и фразы.");
      setMonths(rows.sort((a, b) => a.month.localeCompare(b.month)).slice(-3));
      setFileName(file.name);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось прочитать CSV.");
    } finally { setReading(false); }
  }
  const monthDates = months.map(row => row.month + "-01");
  return <details id="sales-seasonality" className="card sales-seasonal" onToggle={event => { if (event.currentTarget.open) setCatalogOpen(true); }}>
    <summary>Сезонность по заказам и поисковому интересу · эксперимент</summary>
    <ol className="season-steps" aria-label="Порядок сравнения">
      <li><strong>Выберите товар и магазин</strong><span>По ним возьмём заказы.</span></li>
      <li><strong>Выгрузите запросы из Вордстата</strong><span>Укажите фразу и регион.</span></li>
      <li><strong>Добавьте CSV</strong><span>Сверим месяцы и покажем, где есть оба показателя.</span></li>
      <li><strong>Сравните динамику</strong><span>Посмотрите, растёт ли интерес вместе с заказами.</span></li>
    </ol>
    <details className="section-data-action"><summary>Как пользоваться сравнением</summary>
      <p>Откройте <a href="https://wordstat.yandex.ru/" target="_blank" rel="noreferrer">Вордстат</a>, введите поисковую фразу, выберите регион и выгрузите помесячную динамику. Добавьте полученный CSV или заполните шаблон ниже.</p>
      <p>Сравнение охватывает до трёх последних закрытых месяцев. Заказы идут из выбранного магазина. Поисковый интерес — из Вордстата по выбранному региону. Если одного показателя нет, месяц остаётся в таблице с пояснением. CSV обрабатывается в браузере.</p>
    </details>
    <div className="form-grid">
      <label className="form-field">Название или артикул товара<input className="input" value={keyword} onChange={event => {
        setKeyword(event.target.value); setSelected(""); setCompare(false);
      }} /></label>
      {!!choices.length && <label className="form-field">Товар и магазин
        <select className="select" value={chosen ? selected : ""} onChange={event => changeProduct(event.target.value)}>
          <option value="">Искать заказы по введённому тексту</option>
          {(chosen && !options.slice(0, 100).includes(chosen) ? [chosen, ...options.slice(0, 99)] : options.slice(0, 100)).map(card =>
            <option key={catalogKey(card)} value={catalogKey(card)}>{shopLabel(scope.get(card.storeId)!)} · {card.sellerSku} · {card.cardName}</option>)}
        </select>
        {options.length > 100 && <small>Уточните название или артикул, чтобы показать нужную карточку.</small>}
      </label>}
      <label className="form-field">Поисковая фраза Вордстата<input className="input" value={phrase}
        placeholder="Можно оставить название товара" onChange={event => { setPhrase(event.target.value); setCompare(false); setPhrasePreview(false); }} /></label>
      {chosen && sourceSku && <>
        <label className="form-field">Период рекламных фраз <select value={phrasePeriod} onChange={event => setPhrasePeriod(event.target.value)}>
          <option value="current">Текущие две недели</option><option value="previous">Предыдущие две недели</option>
        </select></label>
        <label className="form-field">Фразы для выбранной карточки
          <select value="" onChange={event => { if (event.target.value) { setPhrase(event.target.value); setCompare(false); setPhrasePreview(false); } }}>
            <option value="">Выберите сохранённую фразу</option>
            {phrases?.data?.terms.map(term => <option value={term.text} key={term.text}>{term.text}</option>)}
          </select>
          <small>{phrases?.error ?? phrases?.data?.detail ?? (phrases?.data
            ? [phrases.data.source, phrases.data.from && phrases.data.to ? phrases.data.from + " — " + phrases.data.to : "",
              phrases.data.partial ? "Неполная выгрузка" : !phrases.data.terms.length ? "Фраз по этой карточке нет" : ""].filter(Boolean).join(" · ")
            : "Читаем данные выбранного магазина…")}</small>
        </label>
      </>}
      <label className="form-field">Регион Вордстата<input className="input" value={region} onChange={event => { setRegion(event.target.value); setCompare(false); }} /></label>
      <label className="form-field">CSV Вордстата<input className="input season-file" type="file" accept=".csv,text/csv" disabled={reading}
        aria-describedby="season-file-guide" onChange={event => {
        const file = event.target.files?.[0];
        if (file) void read(file);
        event.target.value = "";
      }} /></label>
    </div>
    {catalog?.canEdit && chosen?.productId && phrase.trim() && <div className="section-data-action">
      <button className="btn btn-outline" type="button" onClick={() => setPhrasePreview(value => !value)} aria-expanded={phrasePreview}>
        Предпросмотр фразы в карточке
      </button>
      {phrasePreview && <div>
        <p>{scope.get(chosen.storeId)?.name} · {chosen.sellerSku} · {phrase.trim()}</p>
        <Link className="btn btn-card-action" href={"/products/card/" + chosen.productId} onClick={() =>
          sessionStorage.setItem("seasonal-phrase:" + chosen.productId, JSON.stringify({
            storeId: chosen.storeId, sellerSku: chosen.sellerSku, phrase: phrase.trim().slice(0, 400),
          }))}>Открыть черновик карточки</Link>
      </div>}
    </div>}
    {catalogError && <p className="card-sub">Каталог недоступен. Можно сравнивать по введённому артикулу.
      {" "}<button className="btn btn-outline" type="button" onClick={() => setCatalogError(false)}>Повторить загрузку каталога</button></p>}
    <p className="card-sub" id="season-file-guide">Колонки «Месяц» и «Число запросов» · до 1 МБ.
      {" "}<a download="wordstat-template.csv" href={"data:text/csv;charset=utf-8," + encodeURIComponent("\uFEFFМесяц;Число запросов\r\n")}>Скачать шаблон CSV</a></p>
    {reading && <p role="status">Читаем CSV…</p>}
    {error && <p role="alert">{error}</p>}
    {months.length > 0 && <p className="card-sub">{fileName} · {months.length} мес. · {months[0].month} — {months.at(-1)?.month}.</p>}
    <button className="btn btn-outline" type="button" disabled={!months.length || (!chosen && !search) || !region.trim() || compare}
      onClick={() => { setTotals({}); setCompare(true); }}>Сравнить с заказами</button>
    {compare && <>
      <h3>Поисковый интерес · запросы Вордстата</h3>
      <DashboardChart title="Запросы" dates={monthDates} categoryLabels={months.map(row => row.month)}
        series={[{ key: "queries", label: "Поисковые запросы", color: "#2f7a6a", values: months.map(row => row.interest) }]} bar metricOnly />
      <h3>Заказы выбранного товара · штуки</h3>
      <DashboardChart title="Заказано" dates={monthDates} categoryLabels={months.map(row => row.month)}
        series={[{ key: "orders", label: "Штуки", color: "#2f7a6a", values: months.map(row => totals[row.month] ?? null) }]} bar metricOnly />
      <div className="table-wrap">
      <table className="table">
        <caption>Вордстат · «{phrase.trim() || chosen?.cardName || keyword.trim()}» · {region.trim()} · {chosen ? shopLabel(scope.get(chosen.storeId)!) + " · " + chosen.sellerSku : `по фильтру «${keyword.trim()}»`}</caption>
        <thead><tr><th scope="col">Месяц</th><th scope="col">Вордстат, запросов</th><th scope="col">Кабинет, заказано шт.</th><th scope="col">Детали</th></tr></thead>
        <tbody>{months.map(row => <SeasonMonth key={row.month} {...row} filters={target} card={chosen}
          keyword={search} onTotal={receiveTotal} />)}</tbody>
      </table>
      </div>
    </>}
  </details>;
}

function comparableOrderWindows(current: Result | undefined, previous: Result | undefined, selected: Filters, prior: Filters) {
  if (!current || !previous) return null;
  const currentDays = calendarDays(selected.from, selected.to), previousDays = calendarDays(prior.from, prior.to);
  const previousShops = new Map(previous.shops.map(shop => [shop.id, shop]));
  const byShop = current.shops.flatMap(shop => {
    const other = previousShops.get(shop.id);
    const now = abcOrderCoverage(shop, selected.to), before = other && abcOrderCoverage(other, prior.to);
    if (!now || !before) return [];
    const indices = currentDays.flatMap((date, index) =>
      date >= now.from && date <= now.to && previousDays[index] >= before.from && previousDays[index] <= before.to ? [index] : []);
    return indices.length ? [{ shop, indices }] : [];
  });
  const common = currentDays.flatMap((_, index) => byShop.every(entry => entry.indices.includes(index)) ? [index] : []);
  if (!byShop.length || !common.length) return null;
  const from = common[0]!, to = common.at(-1)!;
  const ids = new Set(byShop.map(entry => entry.shop.id));
  const a = { ...selected, from: currentDays[from], to: currentDays[to] };
  const b = { ...prior, from: previousDays[from], to: previousDays[to] };
  const rows = (data: Result, range: Filters) => resultRows(data).filter(row => row.category === "order" &&
    ids.has(row.shop.id) && row.date >= range.from && row.date <= range.to);
  return { a, b, stores: byShop.map(entry => entry.shop), others: current.shops.filter(shop => !ids.has(shop.id)),
    recent: rows(current, a), earlier: rows(previous, b) };
}

function SalesChangeReport({ filters }: { filters: Filters }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(30);
  const today = moscowDate();
  const yesterday = new Date(Date.parse(today) - 86_400_000).toISOString().slice(0, 10);
  const closed = { ...filters, to: filters.to < today ? filters.to : yesterday };
  const valid = closed.to >= closed.from;
  const prior = valid ? previousOrderRange(closed) : closed;
  const { value: current, error: currentError } = useOrders(closed, open && valid);
  const { value: previous, error: previousError } = useOrders(prior, open && valid);
  const scope = valid && comparableOrderWindows(current, previous, closed, prior);
  const comparison = scope && explainOrderChange(scope.recent, scope.earlier);
  const finance = current?.finance && previous?.finance;
  const signed = (value: number, format: (number: number) => string) => (value > 0 ? "+" : "") + format(value);
  return <details className="card sales-change-report" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><strong>Что изменило число заказов</strong></summary>
    {open && (!valid ? <p>Выберите период хотя бы с одним завершённым днём по Москве.</p> : <>
      <p className="card-sub">Сравните заказанные штуки без отмен и откройте строки товаров с самым большим изменением.</p>
      <p className="card-sub">Выбрано {closed.from} — {closed.to} и {prior.from} — {prior.to}.</p>
      {(currentError || previousError) && <p role="status">{currentError ?? previousError}</p>}
      {!comparison && ([[closed, current, "Текущий"], [prior, previous, "Предыдущий"]] as const).map(([range, result, label]) =>
        <div className="section-data-action" key={label}>
          <p>{label} период · {range.from} — {range.to}</p>
          {result?.shops.map(shop => <p className="card-sub" key={shop.id}>{shopLabel(shop)} · {hasOrderCoverage({ ...result, shops: [shop] }, range.from)
            ? "Заказы подтверждены" : "Есть пропуски"}{' '}
            <Link href={"/settings/integrations?" + new URLSearchParams({ storeId: String(shop.id), kind: "orders", from: range.from, to: range.to })}>Проверить источник →</Link>
          </p>)}
        </div>)}
      {comparison && scope ? <>
        <p>Сравниваем {scope.a.from} — {scope.a.to} и {scope.b.from} — {scope.b.to} · {calendarDays(scope.a.from, scope.a.to).length} дн. · {scope.stores.map(shopLabel).join(", ")}.</p>
        {!!scope.others.length && <p className="card-sub">Ждём сопоставимые выгрузки · {scope.others.map(shopLabel).join(", ")}.</p>}
        <p><strong>{quantity(scope.recent.reduce((sum, row) => sum + row.units, 0))} шт. сейчас</strong>
          {" · " + quantity(scope.earlier.reduce((sum, row) => sum + row.units, 0)) + " шт. раньше · "}
          <strong>{signed(comparison.total.units, quantity)} шт.</strong>
          {finance && <> · {comparison.total.unknownAmounts ? "Сумма подтверждена частично" : signed(comparison.total.cents / 100, money)}</>}
        </p>
        {comparison.unlinked.lines > 0 && <p className="card-sub">Без идентификатора карточки · {comparison.unlinked.lines} строк · вклад {signed(comparison.unlinked.units, quantity)} шт.</p>}
        {!comparison.rows.length ? <p>По сопоставимым товарам изменений нет.</p> : <>
          <SortableTable label="Вклад товаров в изменение заказов" rows={comparison.rows} rowKey={row => row.key} limit={limit} columns={[
            { key: "item", title: "Товар и магазин", value: row => row.product.name, render: ({ product }) =>
              <>{product.name || product.sellerSku || product.sku}<br /><small>{shopLabel(product.shop)} · {product.sellerSku || product.sku}</small></> },
            { key: "units", title: "Вклад, шт.", value: row => row.units, render: row => signed(row.units, quantity) },
            ...(finance ? [{ key: "amount", title: "Вклад, ₽", value: (row: typeof comparison.rows[number]) => row.unknownAmounts ? "" : row.cents,
              render: (row: typeof comparison.rows[number]) => row.unknownAmounts ? "Сумма уточняется" : signed(row.cents / 100, money) }] : []),
            { key: "orders", title: "Строки заказов", value: row => row.lines, render: ({ product }) => {
              const identity: Record<string, string> = product.sku ? { marketplaceSku: product.sku } : product.productId
                ? { catalogProduct: product.productId } : { productSku: product.sellerSku };
              const link = (range: Filters) => "/sales/report/orders?" + new URLSearchParams({
                ...range, ...identity, store: String(product.shop.id), platform: product.shop.marketplace,
              });
              return <><Link href={link(scope.a)}>Текущий</Link>{" · "}<Link href={link(scope.b)}>Предыдущий</Link></>;
            } },
          ]} />
          {comparison.rows.length > limit && <button className="btn btn-card-action" type="button" onClick={() => setLimit(count => count + 30)}>
            Показать ещё товары · {limit} из {comparison.rows.length}
          </button>}
        </>}
      </> : <DataNotice state={(current && previous) || currentError || previousError ? "partial" : "loading"}
        text={(current && previous) || currentError || previousError ? "У выбранных магазинов пока нет совпадающих подтверждённых дней в обоих периодах. Выберите другой период или проверьте загрузку." : "Проверяем заказы за два периода…"} />}
    </>)}
  </details>;
}

export default function SalesDetails({ period = "current", detail, ...filters }: Filters & { period?: string; detail?: SalesReport }) {
  const [deliveryStores, setDeliveryStores] = useState<MarketplaceStore[]>();
  useEffect(() => {
    if (detail !== "delivery") return;
    let active = true;
    void getMarketplaceStores().then(result => { if (active) setDeliveryStores(result.stores); })
      .catch(() => { if (active) setDeliveryStores([]); });
    return () => { active = false; };
  }, [detail]);
  const deliveryPlatform = filters.store ? deliveryStores?.find(shop => String(shop.id) === filters.store)?.marketplace : filters.platform;
  const { value, error } = useOrders(filters);
  const { value: previous } = useOrders(previousOrderRange(filters), Boolean(value));
  const chartPeriod = orderChartPeriod(filters, value, previous);
  const all = useMemo(() => resultRows(value).sort((a, b) => b.date.localeCompare(a.date)), [value]);
  const orders = useMemo(() => all.filter(row => row.category === "order"), [all]);
  const products = useMemo(() => summaries(orders), [orders]);
  const leaders = products.slice(0, 5);
  const returnCoverage = hasReturnCoverage(value, filters.from);
  const searchParams = new URLSearchParams(useSearch());
  const posting = searchParams.get('posting');
  const qualityReport = detail === 'orders' && filters.platform === 'ozon' && posting && filters.store
    ? '/quality?' + new URLSearchParams({ source: 'postings', store: filters.store })
    : null;
  const reportLink = (name: SalesReport) => '/sales/report/' + name + '?' + new URLSearchParams({ ...filters, period });
  const orderList = <section className="card" id="all-orders">{!detail && <h2>{salesReports.orders}</h2>}
    <OrdersTable items={all} finance={Boolean(value?.finance)} preview={!detail} full={chartPeriod.full} />
    {!detail && <Link className="btn btn-card-action" href={reportLink("orders")}>Открыть все заказы →</Link>}
  </section>;
  return <div className="sales-details">
    {detail && <header className="page-header"><div>
      {qualityReport && <Link className="btn btn-outline btn-sm" href={qualityReport}>К отчёту качества</Link>}
      <h1>{salesReports[detail]}</h1>
      {detail === 'orders' && searchParams.get('origin') === 'orders-chart' && <p className="card-sub">
        Заказы из точки графика за {filters.from} по Москве. График показывает сводку площадки, здесь загружаются отдельные строки.
        {!chartPeriod.full && ' Если список пока неполный, строки появятся по мере подтверждения выгрузки.'}
      </p>}
      {qualityReport && <p className="card-sub">Отправление {posting} · {filters.from} — {filters.to}</p>}
    </div></header>}
    <Coverage data={value} error={error} from={filters.from} />
    {(!detail || detail === "orders") && orderList}
    {!detail && <AbcXyz filters={filters} salesPeriod={period} />}
    {!detail && <>
    <section className="card" aria-labelledby="sales-top-products">
      <h2 id="sales-top-products">Самые продаваемые товары</h2>
      <p className="card-sub">Заказано за выбранный период, без отмен.</p>
      {leaders.length > 0 && <OrderChartSummary rows={leaders.flatMap(item => item.rows)} period={{
        ...chartPeriod, comparableRows: chartPeriod.comparableRows?.filter(row => leaders.some(item => item.key === productKey(row))),
      }} />}
      {leaders.length > 0 ? <ShopOrdersBars ranked label="Самые продаваемые товары" groups={leaders.map(item => ({
        name: item.sku || item.rows[0]?.sku || "Артикул не указан",
        rows: item.rows,
        title: item.name,
      }))} /> : value && <EmptyOrdersChart full={chartPeriod.full} />}
      <Link className="btn btn-card-action" href={"/sales/products?" + new URLSearchParams({ ...filters, period })}>Открыть продажи по товарам →</Link>
    </section>
    <section className="card" id="sales-products">
      <h2>Продажи по товарам</h2>
      <p className="card-sub">Рейтинг по заказанным единицам без отмен.</p>
      <div className="grid-2-even">
        <div><h3>Больше всего заказали</h3><ProductRows items={leaders} finance={Boolean(value?.finance)} period={chartPeriod} /></div>
        <div><h3>Меньше всего заказали</h3><ProductRows items={products.slice(-5).reverse()} finance={Boolean(value?.finance)} period={chartPeriod} /></div>
      </div>
      <Link className="btn btn-card-action" href={"/sales/products?" + new URLSearchParams({ ...filters, period })}>Открыть полную таблицу →</Link>
    </section>
    <SalesAttention platform={filters.platform} store={filters.store} />
    </>}
    {(!detail || detail === "returns") && <section className="card" id="returns">{!detail && <h2>{salesReports.returns}</h2>}
      <p className="card-sub">{filters.from} — {filters.to} · {calendarDays(filters.from, filters.to).length} дн.</p>
      {all.some(row => row.category !== "order") ? <>
        {!returnCoverage && <DataNotice state="partial" text="Показаны полученные записи. Часть источников за этот период ещё недоступна." />}
        <Reasons items={all} preview={!detail} />
      </> : <DataNotice state={returnCoverage ? "empty" : "unavailable"}
        text={returnCoverage ? "В полученных отчётах записей за этот период нет." : "Сведения об отменах, невыкупах и возвратах ещё не подтверждены."} />}
      {!detail && <Link className="btn btn-card-action" href={reportLink("returns")}>Открыть отчёт по возвратам и отменам →</Link>}
    </section>}
    {(!detail || detail === "geography") && <section className="card" id="sales-geography">
      {!detail && <h2>{salesReports.geography}</h2>}
      <Geography items={orders} period={chartPeriod} shops={value?.shops ?? []} />
      {!detail && <Link className="btn btn-card-action" href={reportLink("geography")}>Открыть географию продаж →</Link>}
    </section>}
    {(!detail || detail === "delivery") && <section className="card" id="sales-delivery">{!detail && <h2>{salesReports.delivery}</h2>}
      {!detail ? <p className="card-sub">Доставка покупателям и самовывоз по данным магазинов</p> : <>
        {filters.store && !deliveryStores && <p role="status">Определяем площадку магазина…</p>}
        {filters.store && deliveryStores && !deliveryPlatform && <p>Выбранный магазин недоступен.</p>}
        {deliveryPlatform && deliveryPlatform !== "wildberries" && <Link className="btn btn-card-action" href={'/inventory?' + new URLSearchParams({
          section: 'warehouses', store: filters.store, report: 'ozon-pickup-history',
        })}>Открыть забор и историю выездов курьера Ozon →</Link>}
        {deliveryPlatform && deliveryPlatform !== "ozon" && <SellerDeliveryReports store={filters.store} />}
      </>}
      {!detail && <Link className="btn btn-card-action" href={reportLink("delivery")}>Открыть отчёт о доставке →</Link>}
    </section>}
    {!detail && <SeasonExperiment key={filters.platform + ":" + filters.store} filters={filters} />}
    {!detail && <SalesChangeReport filters={filters} />}
  </div>;
}
