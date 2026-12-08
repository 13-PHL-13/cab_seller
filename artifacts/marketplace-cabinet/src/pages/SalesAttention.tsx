import SortableTable from "@/components/SortableTable";
import { useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { Link } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { money, moscowDate } from "@/lib/dashboard-model";
import { useCollaboration } from "@/components/CollaborationProvider";
import type { EventReminder } from "@/components/SourceTask";
import { useSavedReport } from "@/lib/use-saved-report";
import { datasetName, integrationProblemLabel, sourceName } from "@/lib/integration-labels";
import type { CommerceBootstrap } from "@/commerce/runtime";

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

type QueueSource = {
  storeId: number; kind: string; source?: string | null; state: string; problem?: string | null;
  from?: string | null; to?: string | null; lastRequestedAt?: string | null;
  nextAttemptAt?: string | null; currentConfiguration?: boolean;
};
type QueueItem = { key: string; shop: Shop; reason: string; action: string; href: string; priority: number; due?: string };

function DashboardQueue({ shops, store, saved }: { shops: Shop[] | null; store: string; saved: boolean }) {
  const [open, setOpen] = useState(false);
  const { workspace } = useCollaboration();
  const member = workspace?.members.find(person => person.userId === workspace.currentUserId);
  const can = (section: string) => workspace?.role === "owner" || workspace?.role === "admin" || Boolean(member?.sections.includes(section));
  const settings = useSavedReport<{ datasets: QueueSource[] }>(open && can("settings")
    ? "/api/marketplace/integrations/status" + (store ? "?" + new URLSearchParams({ storeId: store }) : "") : "");
  const reminders = useSavedReport<{ reminders: EventReminder[] }>(open && can("events") ? "/api/event-reminders" : "");
  const byId = new Map((shops ?? []).map(shop => [shop.id, shop]));
  const items: QueueItem[] = [];
  for (const shop of byId.values()) {
    if (can("inventory") && (shop.pickup?.count ?? 0) > 0) items.push({
      key: "pickup:" + shop.id, shop, priority: shop.pickup?.partial ? 3 : 1, action: "Открыть возвраты к получению",
      href: "/inventory?section=pickup-returns&store=" + shop.id,
      reason: "К получению · " + shop.pickup!.count + (shop.pickup?.partial ? " · последняя доступная выгрузка" : ""),
    });
    if (can("analytics")) for (const group of shop.groups) {
      if (group.error || (group.total ?? group.items.length) <= 0) continue;
      items.push({ key: group.kind + ":" + shop.id, shop, priority: group.kind === "cancellations" ? 1 : 2,
        action: "Открыть заявки", reason: title(group.kind) + " · " + requestCount(group) + (saved || shop.sync?.stale ? " · сохранённые данные" : ""),
        href: "/sales?" + new URLSearchParams({ platform: shop.marketplace, store: String(shop.id), block: "sales-attention" }) });
    }
  }
  for (const item of reminders?.data?.reminders ?? []) {
    const shop = byId.get(Number(item.context.storeIds[0]));
    if (shop && (item.remindAt ? item.due : item.dueDate <= moscowDate())) items.push({ key: item.source, shop, due: item.dueDate, priority: 0,
      reason: item.context.section, href: item.context.reference || "/events", action: "Открыть событие" });
  }
  const current = new Map<string, QueueSource>();
  for (const item of settings?.data?.datasets ?? []) {
    if (!byId.has(item.storeId) || item.currentConfiguration === false) continue;
    const key = [item.storeId, item.kind, item.source ?? ""].join(":");
    const previous = current.get(key);
    const order = (row: QueueSource) => (row.to ?? row.from ?? "") + "\u0001" + (row.lastRequestedAt ?? "");
    if (!previous || order(item) > order(previous)) current.set(key, item);
  }
  for (const [key, item] of current) {
    if (item.problem === "subscription" || item.problem === "rate-limit") continue;
    if (item.state !== "blocked" && !(item.state === "waiting" && Date.parse(item.nextAttemptAt ?? "") < Date.now() - 10 * 60_000)) continue;
    const label = (item.source && sourceName[item.source]) || datasetName[item.kind] || "Источник данных";
    items.push({ key, shop: byId.get(item.storeId)!, priority: ["orders", "inventory", "campaign-details", "promotion"].includes(item.kind) ? 2 : 3,
      reason: label + " · " + (integrationProblemLabel(item.problem) ?? "Обновление задерживается"),
      href: "/settings/integrations?" + new URLSearchParams({ storeId: String(item.storeId), kind: item.kind, ...(item.source ? { source: item.source } : {}) }),
      action: "Проверить источник" });
  }
  const ranked = items.sort((a, b) => a.priority - b.priority || (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
    shopName(a.shop).localeCompare(shopName(b.shop), "ru") || a.key.localeCompare(b.key)).slice(0, 5);
  const waiting = !shops || (can("settings") && !settings) || (can("events") && !reminders);
  const incomplete = settings?.error || reminders?.error || saved;
  return <details className="attention-clear" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Задачи на сегодня</summary>
    {open && <>
      <p className="card-sub">До пяти действий по доступным магазинам. Сначала напоминания со сроком и заявки, затем сбои загрузки.</p>
      {waiting && <p role="status">Проверяем доступные сигналы…</p>}
      {incomplete && <p role="status">Часть источников уточняется. Проверьте дату и состояние данных.</p>}
      {ranked.length ? <ol>{ranked.map(item => <li key={item.key} className="section-data-action">
        <strong>{shopName(item.shop)}</strong> · {item.reason}{item.due && " · срок " + dateLabel(item.due)}
        <div><Link href={item.href}>{item.action} →</Link></div>
      </li>)}</ol> : !waiting && !incomplete && <p>Срочных действий по доступным данным нет.</p>}
    </>}
  </details>;
}

function PlacementLine({ shop }: { shop: Shop }) {
  if (!shop.placement) return null;
  return <div className="attention-line">
    <Link href={`/inventory/ozon-placement/${shop.id}`}>Стоимость размещения Ozon FBO →</Link>
    <span>{shop.placement.amount === null ? shop.placement.detail || "Начисления уточняются" : money(shop.placement.amount)}
      {shop.placement.from && shop.placement.to && <small className="card-sub"> · {dateLabel(shop.placement.from)} — {dateLabel(shop.placement.to)}</small>}</span>
  </div>;
}

type LossScope = { from: string; to: string; storeIds: string[] };

function useLossAttention(scope: LossScope | undefined) {
  const from = scope?.from;
  const to = scope?.to;
  const stores = scope?.storeIds.join(",") ?? "";
  const key = [from,to,stores].join(":");
  const [result,setResult] = useState<{key:string;count:number}>();
  useEffect(()=>{
    if(!from||!to||!stores)return;
    const controller=new AbortController();
    const storeIds=stores.split(",");
    let timer:number|undefined;
    const load=async()=>{
      const [boot,{makeRuntime},{lossSkuCount}]=await Promise.all([
        workspaceRequest<CommerceBootstrap>("/api/commerce/bootstrap",{signal:controller.signal}),
        import("@/commerce/runtime"),import("@/commerce/unit.js"),
      ]);
      if(controller.signal.aborted)return;
      const runtime=makeRuntime(boot,"",()=>undefined);
      try {
        const unit=boot.states.unit?.state;
        const snapshot=await runtime.loadUnitSnapshot!(from,to,controller.signal,"sales",unit?.accrualLinks,storeIds);
        if(controller.signal.aborted)return;
        setResult({key,count:lossSkuCount(runtime,snapshot,{from,to,storeIds,links:unit?.links,settings:unit?.settings})});
        if(snapshot.pending)timer=window.setTimeout(refresh,45_000);
      } finally { runtime.dispose(); }
    };
    const refresh=()=>void load().catch(()=>undefined);
    refresh();
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[from,to,stores,key]);
  return result?.key===key ? result.count : 0;
}

export default function SalesAttention({ dashboard, platform, store, financeAlerts = [], soldWithoutCost = [], lossScope }: {
  dashboard?: boolean; platform: string; store: string;
  financeAlerts?: { id: number; name: string; amount: number; period: string; href: string }[];
  soldWithoutCost?: { id: number; name: string; platform: string; count: number }[];
  lossScope?: LossScope;
}) {
  const losses=useLossAttention(lossScope);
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
      <DashboardQueue shops={shops} store={store} saved={Boolean(error)} />
      {error && <p className="card-sub" role="status">{error}</p>}
      {!shops && !error && <p className="card-sub" role="status">Проверяем заявки магазинов…</p>}
      {shops && !error && !alerts.length && !financeAlerts.length && !soldWithoutCost.length && !losses && <p className="card-sub">По доступным данным срочных действий нет.</p>}
      {lossScope && losses > 0 && <div className="attention-line">
        <Link href={"/finance/unit?" + new URLSearchParams([
          ["loss","1"],["view","stores"],["from",lossScope.from],["to",lossScope.to],
          ...lossScope.storeIds.map(id=>["store",id]),
        ])}>
          Разобраться с {losses} {losses===1 ? "убыточным SKU" : "убыточными SKU"} →
        </Link>
        <span>По загруженным начислениям за выбранный период</span>
      </div>}
      {financeAlerts.map(item => <div className="attention-line" key={item.id}>
        <Link href={item.href}>{item.name} · расходы выше выручки →</Link>
        <span>{money(item.amount)} · {item.period}</span>
      </div>)}
      {soldWithoutCost.map(item => <div className="attention-line" key={"sold-" + item.id}>
        <Link href={"/products/minimum?tab=upload&scope=" + (item.platform === "wildberries" ? "wb" : "ozon")}>{item.name} · заполнить себестоимость →</Link>
        <span>Артикулов с продажами без себестоимости за период · {item.count}</span>
      </div>)}
      {alerts.map(({ shop, requests, saved }) => <div className="attention-shop" key={shop.id}>
        <h3>{shopName(shop)}</h3>
        {shop.error && <p className="card-sub">{shop.error}</p>}
        {saved && requests.some(group => !group.error) && <p className="card-sub">{savedRequests}</p>}
        {!!shop.missingCosts && <div className="attention-line">
          <Link href={"/products/minimum?tab=upload&scope=" + (shop.marketplace === "wildberries" ? "wb" : "ozon")}>Укажите себестоимость товаров →</Link>
          <span>В каталоге без себестоимости · {shop.missingCosts}</span>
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
