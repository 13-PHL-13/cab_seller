import { useEffect, useMemo, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Link, useSearch } from "wouter";
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { chartNumber, useChartValueLabels } from "@/components/chart-value-labels";
import { workspaceRequest } from "@/lib/collaboration-api";
import { useCollaboration } from "@/components/CollaborationProvider";
import { calendarDays, change, money, quantity } from "@/lib/dashboard-model";
import SalesAttention from "./SalesAttention";
import { SellerDeliveryReports } from "./Inventory";
import "./section-data.css";

type Filters = { from: string; to: string; platform: string; store: string };
type Line = {
  id: string; orderNumber: string; date: string; source: string; sku: string; sellerSku: string;
  productId: string | null; name: string; units: number; amount: number | null; location: string;
  status: string; category: "order" | "cancelled" | "refusal" | "return"; reason: string;
};
type Shop = {
  id: number; name: string; marketplace: string; sourceFrom?: string; error?: string;
  sync?: { stale: boolean; nextAttemptAt: string };
  sources: Array<{ source: string; lines: Line[]; error?: string }>;
};
type Row = Line & { shop: Shop };
type Result = { finance: boolean; shops: Shop[] };
type Summary = { key: string; name: string; sku: string; units: number; amount: number | null; rows: Row[] };
const platformLabel = (value: string) => value === "ozon" ? "Ozon" : "ВБ";
const shopLabel = (shop: Shop) => platformLabel(shop.marketplace) + " · " + shop.name;
const productKey = (row: Row) => row.productId ?? row.shop.id + ":" + (row.sku || row.id);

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

function Coverage({ data, error, from }: { data?: Result; error?: string; from: string }) {
  if (!data) return <p role="status">{error ?? "Загружаем данные подключённых магазинов…"}</p>;
  const notices = data.shops.flatMap(shop => [
    shop.error, ...shop.sources.flatMap(source => source.error ? [source.source + " — " + source.error] : []),
    shop.sourceFrom && shop.sourceFrom > from ? "Доступные заказы с " + shop.sourceFrom + "." : undefined,
    shop.sync?.stale ? "Показаны сохранённые данные. Идёт обновление." : undefined,
  ].filter(Boolean).map(note => shopLabel(shop) + " — " + note));
  return <>{error && <p role="status">{error}</p>}{notices.length > 0 && <div className="info-banner" role="status">{notices.map(note => <p key={note}>{note}</p>)}</div>}</>;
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
    <ResponsiveContainer width="100%" height={240} onResize={labels.onResize}>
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
  if (!items.length) return <p className="card-sub">Нет данных о заказах за выбранный период.</p>;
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
  if (!points.length) return <p className="card-sub">Нет данных за выбранный период.</p>;
  const description = ranked ? label + ". " + points.map(point => point.name + " — " + quantity(point.units) + " шт.").join(", ") : label;
  return <>
    <ul className="product-chart-stores">{shops.map(({ shop, units }) => <li key={shop.id}>
      <span aria-hidden="true" style={{ backgroundColor: shopChartColor(shop.marketplace) }} />
      {shopLabel(shop)} · {quantity(units)} шт.
    </li>)}</ul>
    <div role="img" aria-label={description} style={{ minWidth: 0 }}>
      <ResponsiveContainer width="100%" height={ranked ? 240 : 250} onResize={labels.onResize}>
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

function OrdersTable({ items, finance }: { items: Row[]; finance: boolean }) {
  const [status, setStatus] = useState<(typeof orderView)[number]["id"]>("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  const filtered = items.filter(row => (status === "all" ? row.category !== "return"
    : status === "active" ? activeOrderStatuses.has(row.status)
    : status === "buyouts" ? row.status === "wb_buyout"
    : status === "delivered" ? row.shop.marketplace === "ozon" && row.status === "delivered"
    : row.category === status) &&
    (row.orderNumber + " " + row.sellerSku + " " + row.name).toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru")));
  return <>
    <div className="header-actions">
      <select className="select" aria-label="Статус заказа" value={status} onChange={event => { setStatus(event.target.value as typeof status); setLimit(50); }}>
        {orderView.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <input className="input" aria-label="Поиск по заказу или товару" placeholder="Номер заказа, артикул или товар" value={query} onChange={event => { setQuery(event.target.value); setLimit(50); }} />
    </div>
    {filtered.length ? <>
      <div className="table-wrap"><table className="table"><thead><tr><th>Дата</th><th>Магазин</th><th>Номер</th><th>Товар</th><th>Шт.</th>{finance && <th>Сумма заказа</th>}<th>Статус</th></tr></thead><tbody>
        {filtered.slice(0, limit).map(row => <tr key={row.shop.id + ":" + row.source + ":" + row.id}>
          <td>{row.date}</td><td>{shopLabel(row.shop)}{row.source.startsWith("Ozon ") ? " · " + row.source.split(" ")[1] : ""}</td><td>{row.orderNumber}</td>
          <td>{row.name || row.sellerSku}<small className="card-sub"> {row.sellerSku}</small></td><td>{quantity(row.units)}</td>
          {finance && <td>{money(row.amount)}</td>}<td>{orderStatuses[row.status] ?? (row.status || "Нет статуса")}{row.reason && <p className="card-sub">{row.reason}</p>}</td>
        </tr>)}
      </tbody></table></div>
      {limit < filtered.length && <button className="btn" onClick={() => setLimit(value => value + 50)}>Показать ещё заказы</button>}
    </> : <p className="card-sub">Нет доступных записей с этим фильтром.</p>}
    <p className="card-sub">Список ВБ по статистике может не включать заказы с неподтверждённой оплатой. Даты отмен Ozon показаны по заказу.</p>
  </>;
}

function Reasons({ items }: { items: Row[] }) {
  return <div className="table-wrap"><table className="table"><thead><tr><th>Событие</th><th>Товар</th><th>Единиц</th><th>Основная причина</th></tr></thead><tbody>
    {(["cancelled", "refusal", "return"] as const).flatMap(category => summaries(items.filter(item => item.category === category)).map(summary => {
      const counts = new Map<string, number>();
      for (const row of summary.rows) if (row.reason) counts.set(row.reason, (counts.get(row.reason) ?? 0) + row.units);
      const ordered = [...counts].sort((left, right) => right[1] - left[1]).slice(0, 5);
      const label = (entry: [string, number]) => entry[0] + " · " + Math.round(entry[1] / summary.units * 100) + "%";
      return <tr key={category + summary.key}><td>{category === "cancelled" ? "Отмена" : category === "refusal" ? "Невыкуп" : "Возврат"}</td><td>{summary.name}</td><td>{summary.units}</td><td>
        {ordered.length ? <ReasonList labels={ordered.map(label)} /> : "Площадка не передала причину"}
      </td></tr>;
    }))}
  </tbody></table></div>;
}

function ReasonList({ labels }: { labels: string[] }) {
  const [open, setOpen] = useState(false);
  return <div className={"sales-reasons" + (open ? " sales-reasons-open" : "")}>
    <button type="button" className="btn btn-outline btn-sm" aria-expanded={open} onClick={() => setOpen(value => !value)}>{labels[0]}</button>
    <ol>{labels.map(label => <li key={label}>{label}</li>)}</ol>
  </div>;
}

function Geography({ items, period }: { items: Row[]; period: OrderChartPeriod }) {
  const { workspace } = useCollaboration();
  const member = workspace?.members.find(candidate => candidate.userId === workspace.currentUserId);
  const canPlan = workspace?.role === "owner" || workspace?.role === "admin" || member?.sections.includes("inventory");
  const withLocation = items.filter(row => row.location);
  const shops = [...new Map(withLocation.map(row => [row.shop.id, row.shop])).values()];
  const [expanded, setExpanded] = useState<number[]>([]);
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
  if (!shops.length) return <p className="card-sub">Нет данных о географии за выбранный период.</p>;
  return ["ozon", "wildberries"].filter(platform => shops.some(shop => shop.marketplace === platform)).map(platform => {
    const place = platform === "ozon" ? "кластерам доставки" : "регионам доставки";
    const own = withLocation.filter(row => row.shop.marketplace === platform);
    return <div key={platform} className="sales-region">
      <h3>{platformLabel(platform)}</h3>
      <OrderChartSummary rows={own} period={{ ...period, comparableRows: period.comparableRows?.filter(row => row.location && row.shop.marketplace === platform) }} />
      <Bars label={"Заказано по " + place} data={byPlace(own)} />
      {shops.filter(shop => shop.marketplace === platform).map(shop => <details key={shop.id}
        onToggle={event => {
          const open = event.currentTarget.open;
          setExpanded(current => open ? [...new Set([...current, shop.id])] : current.filter(id => id !== shop.id));
        }}>
        <summary>{shopLabel(shop)}</summary>
        {expanded.includes(shop.id) && (() => {
          const own = withLocation.filter(row => row.shop.id === shop.id);
          const groups = byPlace(own);
          const ownPeriod = { ...period, comparableRows: period.comparableRows?.filter(row => row.location && row.shop.id === shop.id) };
          return <>
            <OrderChartSummary rows={own} period={ownPeriod} />
            <Bars label={"Заказано по " + place + " · " + shop.name} data={groups} />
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
        })()}
      </details>)}
    </div>;
  });
}

const periodKey = "navigator-abc-period";
const noPromptKey = "navigator-abc-hide-period-prompt";
const periods = [{ days: 91, title: "13 недель" }, { days: 30, title: "30 дней" }, { days: 14, title: "14 дней" }, { days: 7, title: "7 дней" }];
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
  const [query, setQuery] = useState("");
  const from = new Date(Date.parse(filters.to) - (period - 1) * 86400_000).toISOString().slice(0, 10);
  const { value, error } = useOrders({ ...filters, from });
  const available = value?.shops.filter(shop => shop.sources.some(source =>
    !["Возвраты Ozon", "Лента ВБ"].includes(source.source) && !source.error)) ?? [];
  const commonFrom = available.reduce((day, shop) => shop.sourceFrom && shop.sourceFrom > day ? shop.sourceFrom : day, from);
  const canCompare = Boolean(value?.shops.length && value.shops.every(shop => available.includes(shop)
    && shop.sourceFrom && !shop.error && !shop.sync?.stale
    && shop.sources.every(source => ["Возвраты Ozon", "Лента ВБ"].includes(source.source) || !source.error)));
  const items = summaries(resultRows(value).filter(row => row.category === "order" && (!canCompare || row.date >= commonFrom)));
  const total = items.reduce((acc, item) => acc + item.units, 0);
  const days = calendarDays(canCompare ? commonFrom : from, filters.to);
  const fullWeeks = Math.floor(days.length / 7);
  const weekOf = new Map(days.slice(days.length - fullWeeks * 7).map((day, index) => [day, Math.floor(index / 7)]));
  let cumulative = 0;
  const ranked = items.map(item => {
    const share = total ? cumulative / total : 0;
    cumulative += item.units;
    const weeks = Array.from({ length: fullWeeks }, () => 0);
    for (const row of item.rows) {
      const week = weekOf.get(row.date);
      if (week !== undefined) weeks[week] += row.units;
    }
    const mean = weeks.length ? weeks.reduce((sum, units) => sum + units, 0) / weeks.length : 0;
    const variation = mean > 0 ? Math.sqrt(weeks.reduce((sum, units) => sum + (units - mean) ** 2, 0) / weeks.length) / mean : null;
    return { ...item, share: total ? item.units / total : 0, cumulative: total ? cumulative / total : 0,
      mean: canCompare && fullWeeks >= 2 ? mean : null, variation: canCompare && fullWeeks >= 2 ? variation : null,
      abc: canCompare ? share < .8 ? "A" : share < .95 ? "B" : "C" : "—",
      xyz: canCompare && fullWeeks >= 2 && variation !== null ? variation <= .1 ? "X" : variation <= .25 ? "Y" : "Z" : "—" };
  });
  const pct = (ratio: number | null) => ratio === null ? "—" : ratio.toLocaleString("ru-RU", { style: "percent", maximumFractionDigits: 1 });
  const table = (entries: typeof ranked) => <div className="table-wrap abc-full-table" tabIndex={0} role="region" aria-label="Таблица ABC/XYZ"><table className="table">
    <thead><tr><th scope="col">Товар</th><th scope="col">Артикул</th><th scope="col">Заказано, шт.</th>
      {value?.finance && <th scope="col">Сумма заказов</th>}
      {mode !== "XYZ" && <><th scope="col">Доля количества</th><th scope="col">Накопленная доля</th><th scope="col">ABC</th></>}
      {mode !== "ABC" && <><th scope="col">В среднем за неделю, шт.</th><th scope="col">Колебание спроса</th><th scope="col">XYZ</th></>}</tr></thead>
    <tbody>{entries.map(item => <tr key={item.key}><td>{item.name}</td><td>{item.sku || "—"}</td><td>{quantity(item.units)}</td>
      {value?.finance && <td>{money(item.amount)}</td>}
      {mode !== "XYZ" && <><td>{pct(canCompare ? item.share : null)}</td><td>{pct(canCompare ? item.cumulative : null)}</td><td>{item.abc}</td></>}
      {mode !== "ABC" && <><td>{item.mean === null ? "—" : item.mean.toLocaleString("ru-RU", { maximumFractionDigits: 1 })}</td><td>{pct(item.variation)}</td><td>{item.xyz}</td></>}
    </tr>)}</tbody>
  </table></div>;
  const shortlist = (entries: typeof ranked) => <ul className="abc-shortlist">{entries.map(item => <li key={item.key}>
    <span>{item.name}{item.sku && <small>{item.sku}</small>}</span>
    <span><strong>{quantity(item.units)} шт.</strong>
      <small>{[mode !== "XYZ" && item.abc, mode !== "ABC" && item.xyz].filter(label => label && label !== "—").join(" · ")}</small>
    </span>
  </li>)}</ul>;
  const filtered = ranked.filter(item => (item.name + " " + item.sku).toLocaleLowerCase("ru-RU").includes(query.trim().toLocaleLowerCase("ru-RU")));
  return <section className="card" id="sales-abc-xyz">
    {full ? <h1>ABC/XYZ-анализ</h1> : <h2>ABC/XYZ-анализ</h2>}
      <div className="header-actions">
        <select className="select" aria-label="Период ABC и XYZ" value={period} onChange={event => {
          setPeriod(Number(event.target.value));
          setAsk(localStorage.getItem(noPromptKey) !== "yes");
        }}>{periods.map(item => <option key={item.days} value={item.days}>{item.title}</option>)}</select>
        <select className="select" aria-label="Таблица анализа" value={mode} onChange={event => setMode(event.target.value)}>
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
      {canCompare && <p className="card-sub">Учтено {days.length} дн. · {commonFrom} — {filters.to}</p>}
      {!canCompare && ranked.length > 0 && <p className="card-sub" role="status">Показан рейтинг по загруженным заказам. Классы появятся после загрузки данных всех выбранных магазинов.</p>}
      {canCompare && mode !== "ABC" && fullWeeks < 2 && <p className="card-sub">Для XYZ нужны две полные недели.</p>}
      {value && !ranked.length && <p className="card-sub">{canCompare ? "Заказов без отмен за учтённый период нет." : "Данные для рейтинга пока недоступны."}</p>}
      {full && ranked.length > 0 && <>
        <p className="card-sub">ABC показывает вклад товара в заказанное количество. XYZ оценивает стабильность заказов по полным неделям.</p>
        <label>Найти товар <input className="select" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Название или артикул" /></label>
        {filtered.length ? table(filtered) : <p>Товары по этому запросу не найдены.</p>}
      </>}
      {!full && ranked.length > 0 && <>
        <div className="grid-2-even">
          <div><h3>Больше всего заказали</h3>{shortlist(ranked.slice(0, 5))}</div>
          <div><h3>Меньше всего заказали</h3>{shortlist(ranked.slice(-5).reverse())}</div>
        </div>
        <Link className="btn btn-card-action" href={"/sales/abc-xyz?" + new URLSearchParams({ ...filters, days: String(period), mode, period: salesPeriod })}>Подробнее об ABC/XYZ →</Link>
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
  return <FullProductTable filters={{ from, to, platform: params.get("platform") ?? "all", store: params.get("store") ?? "" }} />;
}

export function SalesAbcXyzPage() {
  const params = new URLSearchParams(useSearch());
  const to = params.get("to");
  if (!to || !/^\d{4}-\d{2}-\d{2}$/.test(to) || !Number.isFinite(Date.parse(to)) || new Date(to).toISOString().slice(0, 10) !== to) {
    return <section className="card"><h1>ABC/XYZ-анализ</h1><Link href="/sales#sales-abc-xyz">Выбрать период в продажах →</Link></section>;
  }
  return <AbcXyz full filters={{ from: to, to, platform: params.get("platform") ?? "all", store: params.get("store") ?? "" }}
    initialDays={params.has("days") ? Number(params.get("days")) : undefined} initialMode={params.get("mode") ?? undefined} />;
}

export default function SalesDetails({ period = "current", ...filters }: Filters & { period?: string }) {
  const { value, error } = useOrders(filters);
  const { value: previous } = useOrders(previousOrderRange(filters), Boolean(value));
  const chartPeriod = orderChartPeriod(filters, value, previous);
  const all = useMemo(() => resultRows(value).sort((a, b) => b.date.localeCompare(a.date)), [value]);
  const orders = useMemo(() => all.filter(row => row.category === "order"), [all]);
  const products = useMemo(() => summaries(orders), [orders]);
  const leaders = products.slice(0, 5);
  return <div className="sales-details">
    <Coverage data={value} error={error} from={filters.from} />
    <section className="card" aria-labelledby="sales-top-products">
      <h2 id="sales-top-products">Самые продаваемые товары</h2>
      <p className="card-sub">Заказано за выбранный период, без отмен.</p>
      {leaders.length > 0 && <OrderChartSummary rows={leaders.flatMap(item => item.rows)} period={{
        ...chartPeriod, comparableRows: chartPeriod.comparableRows?.filter(row => leaders.some(item => item.key === productKey(row))),
      }} />}
      {value && <ShopOrdersBars ranked label="Самые продаваемые товары" groups={leaders.map(item => ({
        name: item.sku || item.rows[0]?.sku || "Артикул не указан",
        rows: item.rows,
        title: item.name,
      }))} />}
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
    <section className="card" id="returns"><h2>Причины отмен, невыкупов и возвратов</h2>
      {all.some(row => row.category !== "order") ? <Reasons items={all} /> : <p className="card-sub">Доступных записей за выбранный период нет.</p>}
    </section>
    <AbcXyz filters={filters} salesPeriod={period} />
    <section className="card" id="sales-geography"><h2>География продаж</h2><Geography items={orders} period={chartPeriod} /></section>
    <section className="card" id="sales-delivery"><h2>Доставка и самовывоз</h2>
      {filters.platform === "ozon" ? <p className="card-sub">Забор отправлений курьером Ozon доступен в разделе «Склады и фулфилмент».</p>
        : <SellerDeliveryReports store={filters.store} />}
    </section>
    <section className="card" id="all-orders"><h2>Все заказы</h2><OrdersTable items={all} finance={Boolean(value?.finance)} /></section>
  </div>;
}
