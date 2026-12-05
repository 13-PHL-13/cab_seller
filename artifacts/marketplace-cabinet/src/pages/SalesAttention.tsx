import SortableTable from "@/components/SortableTable";
import { useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { Link } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { money } from "@/lib/dashboard-model";

type Group = {
  kind: "cancellations" | "returns";
  items: { id: string; date: string; article: string; name: string }[];
  total: number | null;
  error?: string;
};
type Shop = { id: number; marketplace: string; name: string; groups: Group[]; error?: string; sync?: { stale: boolean };
  missingCosts?: number; belowMinimum?: number;
  pickup?: { count: number | null; partial?: boolean; detail?: string } | null;
  placement?: { from?: string; to?: string; amount: number | null; detail?: string } | null };
const title = (kind: Group["kind"]) => kind === "cancellations" ? "Отмены к рассмотрению" : "Возвраты к рассмотрению";
const shopName = (shop: Shop) => `${shop.marketplace === "ozon" ? "Ozon" : "ВБ"} · ${shop.name}`;
const dateLabel = (day: string) => day.split("-").reverse().join(".");
const hasNoRequests = (group: Group) => group.total === 0 && group.items.length === 0 && !group.error;
const requestCount = (group: Group) => group.error ? "не удалось получить заявки"
  : group.total ?? (group.items.length ? `Показано ${group.items.length}` : "Количество уточняется");
const savedRequests = "Показаны заявки из последней выгрузки.";

function PlacementLine({ shop }: { shop: Shop }) {
  if (!shop.placement) return null;
  return <div className="attention-line">
    <Link href={`/inventory/ozon-placement/${shop.id}`}>Стоимость размещения Ozon FBO →</Link>
    <span>{shop.placement.amount === null ? shop.placement.detail || "Начисления уточняются" : money(shop.placement.amount)}
      {shop.placement.from && shop.placement.to && <small className="card-sub"> · {dateLabel(shop.placement.from)} — {dateLabel(shop.placement.to)}</small>}</span>
  </div>;
}

export default function SalesAttention({ dashboard, platform, store, financeAlerts = [] }: {
  dashboard?: boolean; platform: string; store: string;
  financeAlerts?: { id: number; name: string; amount: number; period: string; href: string }[];
}) {
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setShops(null);
    setError("");
    const query = new URLSearchParams({ marketplace: platform, ...(store ? { storeId: store } : {}) });
    const refresh = () => void workspaceRequest<{ shops: Shop[] }>(`/api/marketplace/${dashboard ? "dashboard" : "sales"}/attention?${query}`)
      .then(result => { if (active) { setShops(result.shops); setError(""); } })
      .catch(result => { if (active) setError(result instanceof Error ? result.message : "Не удалось проверить заявки."); });
    refresh();
    const timer = window.setInterval(refresh, 45_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [dashboard, platform, store]);
  if (dashboard) {
    const byStore = shops?.map(shop => {
      const saved = Boolean(error || shop.sync?.stale);
      return {
        shop,
        saved,
        requests: saved ? shop.groups : shop.groups.filter(group => !hasNoRequests(group)),
        clear: saved ? [] : shop.groups.filter(hasNoRequests),
      };
    }) ?? [];
    const alerts = byStore.filter(({ shop, requests }) => requests.length || shop.error || shop.sync?.stale || shop.missingCosts || shop.belowMinimum ||
      (shop.placement && (shop.placement.amount !== 0 || shop.placement.detail)) ||
      (shop.pickup && (shop.pickup.count !== 0 || shop.pickup.partial)));
    const clear = byStore.filter(({ shop, clear }) => clear.length || shop.placement?.amount === 0 && !shop.placement.detail);
    return <section className="card dashboard-attention" id="sales-attention">
      <h2 className="attention-heading"><CircleAlert size={20} aria-hidden="true" />Требует внимания</h2>
      {error && <p className="card-sub" role="status">{error}</p>}
      {!shops && !error && <p className="card-sub" role="status">Проверяем заявки магазинов…</p>}
      {shops && !error && !alerts.length && !financeAlerts.length && <p className="card-sub">По доступным данным срочных действий нет.</p>}
      {financeAlerts.map(item => <div className="attention-line" key={item.id}>
        <Link href={item.href}>{item.name} · расходы выше выручки →</Link>
        <span>{money(item.amount)} · {item.period}</span>
      </div>)}
      {alerts.map(({ shop, requests, saved }) => <div className="attention-shop" key={shop.id}>
        <h3>{shopName(shop)}</h3>
        {shop.error && <p className="card-sub">{shop.error}</p>}
        {saved && requests.some(group => !group.error) && <p className="card-sub">{savedRequests}</p>}
        {!!shop.missingCosts && <div className="attention-line">
          <Link href={"/products/minimum?tab=upload&scope=" + (shop.marketplace === "wildberries" ? "wb" : "ozon")}>Укажите себестоимость товаров →</Link>
          <span>Без себестоимости · {shop.missingCosts}</span>
        </div>}
        {!!shop.belowMinimum && <div className="attention-line">
          <Link href="/products/minimum">Цена продавца ниже заданного минимума →</Link><span>Товаров · {shop.belowMinimum}</span>
        </div>}
        {shop.placement && (shop.placement.amount !== 0 || shop.placement.detail) && <PlacementLine shop={shop} />}
        {shop.pickup && (shop.pickup.count !== 0 || shop.pickup.partial) && <div className="attention-line">
          <Link href={'/inventory?section=pickup-returns&store=' + shop.id}>Возвраты к получению →</Link>
          <span>{shop.pickup.count === null ? shop.pickup.detail : shop.pickup.partial ? `В последней доступной выгрузке · ${shop.pickup.count}` : shop.pickup.count}</span>
        </div>}
        {requests.map(group => <div className="attention-line" key={group.kind}>
          <span>{title(group.kind)} · {requestCount(group)}</span>
          {group.error && <span className="card-sub">{group.error}</span>}
          {group.items.length > 0 && <Link href={"/sales?" + new URLSearchParams({ platform: shop.marketplace, store: String(shop.id), block: "sales-attention" })}>Открыть заявки →</Link>}
        </div>)}
      </div>)}
      {clear.length > 0 && <details className="attention-clear">
        <summary>Показатели без заявок и начислений</summary>
        {clear.map(({ shop, clear: groups }) => <div className="attention-shop" key={shop.id}>
          <h3>{shopName(shop)}</h3>
          {shop.placement?.amount === 0 && !shop.placement.detail && <PlacementLine shop={shop} />}
          {groups.map(group => <div className="attention-line" key={group.kind}>{title(group.kind)} · 0</div>)}
        </div>)}
      </details>}
    </section>;
  }
  if (shops?.length === 0) return null;
  return <section className="card" id="sales-attention">
    <h2>Заявки к рассмотрению</h2>
    {error && <p role="status">{error}</p>}
    {!shops && !error && <p role="status">Проверяем заявки магазинов…</p>}
    {shops?.map(shop => <div key={shop.id}>
      <h3>{shopName(shop)}</h3>
      {shop.error && <p className="card-sub">{shop.error}</p>}
      {(error || shop.sync?.stale) && shop.groups.some(group => !group.error) && <p className="card-sub">{savedRequests}</p>}
      {shop.groups.map(group => <div className="section-data-action" key={group.kind}>
        <p>{title(group.kind)} · {requestCount(group)}</p>
        {group.error && <p className="card-sub">{group.error}</p>}
        {group.items.length > 0 && <SortableTable label={title(group.kind)} rows={group.items} rowKey={item => item.id}
          columns={[
            { key: "date", title: "Дата", value: item => item.date, render: item => item.date.slice(0, 10) },
            { key: "article", title: shop.marketplace === "ozon" ? "Отправление" : "Артикул ВБ", value: item => item.article },
            { key: "name", title: "Сведения", value: item => item.name, render: item => item.name || "Площадка не указала" },
          ]} />}
      </div>)}
    </div>)}
  </section>;
}
