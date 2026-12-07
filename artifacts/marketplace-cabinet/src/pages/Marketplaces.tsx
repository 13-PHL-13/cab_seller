import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Plug, RefreshCw } from "lucide-react";
import { formatMoney, formatMoscowDateTime, formatNumber } from "@/lib/format";
import { getMarketplaceConnections, getMarketplaceDashboard, getMarketplaceStores, formatApiError } from "@/lib/marketplace-api";
import type { MarketplaceConnection, MarketplaceDashboard, MarketplaceStore } from "@/lib/marketplace-api";
import { workspaceRequest } from "@/lib/collaboration-api";
import { latestDataset, ordersState, type StoreDataset } from "@/lib/integration-status";

function StoreProgress({ stores, datasets }: { stores: MarketplaceStore[]; datasets?: StoreDataset[] }) {
  if (!stores.length) return null;
  return <ul className="mp-store-progress">{stores.map(store => {
    const rows = datasets?.filter(row => row.storeId === store.id) ?? [];
    const current = rows.filter(row => row.currentConfiguration !== false);
    const active = latestDataset(current.filter(row => row.kind === "orders"));
    const snapshot = latestDataset(current.filter(row => row.kind === "snapshot"));
    const savedOrders = rows.filter(row => row.kind === "orders" && row.hasSavedResult)
      .sort((a, b) => (b.sourceUpdatedAt ?? "").localeCompare(a.sourceUpdatedAt ?? ""))[0];
    const keyProblem = current.some(row => row.state === "blocked" && ["credential", "permission"].includes(row.problem ?? ""));
    return <li key={store.id}>
      <div><strong>{store.storeName}</strong>
        <small>{keyProblem ? "Проверьте ключ или его права" : current.some(row => row.state === "ready")
          ? "Текущее подключение отвечает" : "Состояние ключа в журнале загрузок"}</small>
        <small>{datasets ? ordersState(active) : "Состояние выгрузки в журнале"}</small>
        {savedOrders && (active?.state !== "ready" || active !== savedOrders) && <small>
          Сохранённые заказы{savedOrders.sourceUpdatedAt ? ' · ' + formatMoscowDateTime(savedOrders.sourceUpdatedAt) : ''}
          {savedOrders.currentConfiguration === false ? ' · предыдущее подключение' : ''}
        </small>}
        <small>{snapshot?.state === "ready" && snapshot.hasSavedResult ? 'Отчёт доступен' : 'Состояние отчёта в журнале загрузок'}</small>
      </div>
      <div className="header-actions">
        <Link className="btn btn-outline" href={'/dashboard/' + store.id}>Дашборд магазина →</Link>
        <Link className="btn btn-outline" href={'/settings/integrations?storeId=' + store.id}>Загрузки →</Link>
      </div>
    </li>;
  })}</ul>;
}

export default function MarketplacesPage() {
  const [connections, setConnections] = useState<MarketplaceConnection[]>([]);
  const [dashboard, setDashboard] = useState<MarketplaceDashboard | null>(null);
  const [stores, setStores] = useState<MarketplaceStore[]>([]);
  const [datasets, setDatasets] = useState<StoreDataset[]>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const [rows, stats, storeRows, progress] = await Promise.allSettled([
        getMarketplaceConnections(),
        getMarketplaceDashboard("30d", "all"),
        getMarketplaceStores(),
        workspaceRequest<{ datasets: StoreDataset[] }>('/api/marketplace/integrations/status'),
      ]);
      if (rows.status === "fulfilled") setConnections(rows.value);
      if (stats.status === "fulfilled") setDashboard(stats.value);
      if (storeRows.status === "fulfilled") setStores(storeRows.value.stores);
      if (progress.status === "fulfilled") setDatasets(progress.value.datasets);
      const failure = [rows, stats, storeRows, progress].find(result => result.status === "rejected");
      if (failure?.status === "rejected") setError(formatApiError(failure.reason));
    } catch (reason) {
      setError(formatApiError(reason));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); }, []);

  return (
    <>
      <div className="page-header">
        <div><h1>Маркетплейсы</h1><div className="subtitle">Состояние подключений и реальные показатели за 30 дней</div></div>
        <div className="header-actions">
          <button className="btn btn-outline btn-sm" onClick={() => void refresh()} disabled={loading}><RefreshCw size={14} /> Обновить</button>
          <Link href="/settings?section=api" className="btn btn-outline"><Plug size={15} /> Настроить API</Link>
        </div>
      </div>
      {error ? <div className="info-banner" role="alert">{error}</div> : null}
      {dashboard?.partialErrors.map((item) => <div className="info-banner" role="status" key={item}>{item}</div>)}
      <div className="grid-2-even">
        {(["ozon", "wildberries"] as const).map((id) => {
          const connection = connections.find((item) => item.marketplace === id);
          const funnel = dashboard?.funnels.find((item) => item.marketplace === id);
          const revenue = dashboard?.revenue == null ? null : dashboard.salesSeries.reduce(
            (sum, day) => sum + ((id === "ozon" ? day.ozonRevenue : day.wildberriesRevenue) ?? 0), 0,
          );
          const connected = connection?.connected ?? false;
          return <div className="card mp-card" key={id}>
            <div className="mp-head">
              <div><div style={{ fontWeight: 800, fontSize: 17 }}>{id === "ozon" ? "Ozon" : "Wildberries"}</div>
                <span className={`badge ${connected ? "badge-green" : "badge-gray"}`} style={{ marginTop: 5 }}>{connected ? "Подключён" : "Не подключён"}</span>
              </div>
              {connection?.lastSyncAt ? <span className="badge badge-blue">Обновлено {new Date(connection.lastSyncAt).toLocaleString("ru-RU")}</span> : null}
            </div>
            <div className="mp-stats">
              <div className="mp-stat"><div className="l">Выручка</div><div className="v">{connected && revenue !== null ? formatMoney(revenue) : '—'}</div></div>
              <div className="mp-stat"><div className="l">Заказы</div><div className="v">{funnel?.orders != null ? formatNumber(funnel.orders) : '—'}</div></div>
              <div className="mp-stat"><div className="l">Выкуплено, шт.</div><div className="v">{funnel?.purchases != null ? formatNumber(funnel.purchases) : '—'}</div></div>
            </div>
            <StoreProgress stores={stores.filter(store => store.marketplace === id)} datasets={datasets} />
            <Link href={"/marketplace/" + (id === "ozon" ? "ozon" : "wb")} className="btn btn-card-action">Подробнее →</Link>
          </div>;
        })}
      </div>
      <div className="info-banner">В этом разделе отображаются только площадки, для которых реализована серверная интеграция. Яндекс Маркет и Мегамаркет пока не подключены.</div>
    </>
  );
}
