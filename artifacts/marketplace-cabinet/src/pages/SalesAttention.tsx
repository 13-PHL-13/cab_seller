import { useEffect, useState } from "react";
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
  placement?: { from?: string; to?: string; amount: number | null; detail?: string } | null };
const title = (kind: Group["kind"]) => kind === "cancellations" ? "Отмены к рассмотрению" : "Возвраты к рассмотрению";

export default function SalesAttention({ dashboard, platform, store }: { dashboard?: boolean; platform: string; store: string }) {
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
  if (shops?.length === 0) return dashboard ? <section className="card dashboard-attention" id="sales-attention">
    <h2>Требует внимания</h2><p className="card-sub">Нет доступных заявок по выбранным магазинам.</p>
  </section> : null;
  return <section className={dashboard ? "card dashboard-attention" : "card"} id="sales-attention">
    <h2>{dashboard ? "Требует внимания" : "Заявки к рассмотрению"}</h2>
    {error && <p role="status">{error}</p>}
    {!shops && !error && <p role="status">Проверяем заявки магазинов…</p>}
    {shops?.map(shop => <div key={shop.id}>
      <h3>{shop.marketplace === "ozon" ? "Ozon" : "ВБ"} · {shop.name}</h3>
      {shop.error && <p className="card-sub">{shop.error}</p>}
      {shop.sync?.stale && <p className="card-sub">Заявки обновляются.</p>}
      {dashboard && shop.placement && <div className="section-data-action">
        <Link href={`/inventory/ozon-placement/${shop.id}`}>Стоимость размещения Ozon FBO →</Link>
        <p>{shop.placement.amount === null ? shop.placement.detail : money(shop.placement.amount)}</p>
      </div>}
      {shop.groups.map(group => <div className="section-data-action" key={group.kind}>
        <p>{title(group.kind)} · {group.error ? "Нет данных" : group.total ?? `Показано ${group.items.length}`}</p>
        {group.error && <p className="card-sub">{group.error}</p>}
        {dashboard && group.items.length > 0 && <Link href={"/sales?" + new URLSearchParams({ platform: shop.marketplace, store: String(shop.id), block: "sales-attention" })}>Открыть заявки →</Link>}
        {!dashboard && group.items.length > 0 && <div className="table-wrap">
          <table className="data-table"><thead><tr><th>Дата</th><th>{shop.marketplace === "ozon" ? "Отправление" : "Артикул ВБ"}</th><th>Сведения</th></tr></thead>
            <tbody>{group.items.map(item => <tr key={item.id}><td>{item.date.slice(0, 10)}</td><td>{item.article}</td><td>{item.name || "Нет данных"}</td></tr>)}</tbody>
          </table>
        </div>}
      </div>)}
    </div>)}
  </section>;
}
