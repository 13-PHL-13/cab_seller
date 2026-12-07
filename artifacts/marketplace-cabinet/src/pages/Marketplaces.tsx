import { useEffect, useState } from "react";
import { Link, useSearch } from "wouter";
import { Plug, RefreshCw } from "lucide-react";
import { formatMoney, formatMoscowDateTime, formatNumber } from "@/lib/format";
import { getMarketplaceStores, formatApiError } from "@/lib/marketplace-api";
import type { MarketplaceStore } from "@/lib/marketplace-api";
import { getDashboardWindow } from "@/lib/dashboard-api";
import { marketplaceCardMetric, type DashboardWindow } from "@/lib/dashboard-model";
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
  const selectedStore = new URLSearchParams(useSearch()).get("store") ?? localStorage.getItem("navigator-active-store-id") ?? "";
  const [dashboard, setDashboard] = useState<DashboardWindow>();
  const [stores, setStores] = useState<MarketplaceStore[]>([]);
  const [datasets, setDatasets] = useState<StoreDataset[]>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const [stats, storeRows, progress] = await Promise.allSettled([
        getDashboardWindow("current", "all", selectedStore, "platform"),
        getMarketplaceStores(),
        workspaceRequest<{ datasets: StoreDataset[] }>('/api/marketplace/integrations/status'),
      ]);
      if (stats.status === "fulfilled") setDashboard(stats.value);
      if (storeRows.status === "fulfilled") setStores(storeRows.value.stores);
      if (progress.status === "fulfilled") setDatasets(progress.value.datasets);
      const failure = [stats, storeRows, progress].find(result => result.status === "rejected");
      if (failure?.status === "rejected") setError(formatApiError(failure.reason));
    } catch (reason) {
      setError(formatApiError(reason));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { setDashboard(undefined); void refresh(); }, [selectedStore]);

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
          const platformStores = stores.filter(store => store.marketplace === id);
          const scope = platformStores.filter(store => !selectedStore || String(store.id) === selectedStore);
          const connected = platformStores.length > 0;
          const latest = platformStores.flatMap(store => store.lastSyncAt ? [store.lastSyncAt] : []).sort().at(-1);
          return <div className="card mp-card" key={id}>
            <div className="mp-head">
              <div><div style={{ fontWeight: 800, fontSize: 17 }}>{id === "ozon" ? "Ozon" : "Wildberries"}</div>
                <span className={`badge ${connected ? "badge-green" : "badge-gray"}`} style={{ marginTop: 5 }}>
                  {connected ? "Подключён" : loading ? "Проверяем подключение…" : error ? "Статус уточняется" : "Не подключён"}
                </span>
              </div>
              {latest && <span className="badge badge-blue">Обновлено {formatMoscowDateTime(latest)}</span>}
            </div>
            {selectedStore && connected && !scope.length ? <p className="card-sub">Вне выбранного магазина</p> : <>
              {dashboard && <p className="card-sub">{dashboard.from.split("-").reverse().join(".")} — {dashboard.to.split("-").reverse().join(".")}</p>}
              <div className="mp-stats">{([["orderAmount", "Сумма заказанных товаров"], ["orders", "Заказано, шт."],
                ["bought", "Выкуплено, шт."]] as const).map(([key, label]) => {
                const metric = marketplaceCardMetric(scope, dashboard, key);
                return <div className="mp-stat" key={key}><div className="l">{label}</div>
                  <div className="v">{metric.value == null ? (loading ? "…" : "—")
                    : key === "orderAmount" ? formatMoney(metric.value) : formatNumber(metric.value)}</div>
                  {metric.partial && metric.value !== null && <small>Доступные данные · {metric.days} из {metric.expectedDays} дн.</small>}
                  {metric.reasons.length > 0 && <small>{metric.reasons.join(" ")}</small>}
                </div>;
              })}</div>
            </>}
            <StoreProgress stores={platformStores} datasets={datasets} />
            <Link href={"/marketplace/" + (id === "ozon" ? "ozon" : "wb") + "?" + new URLSearchParams({
              store: scope.length && selectedStore ? selectedStore : "",
              ...(dashboard ? { from: dashboard.from, to: dashboard.to } : {}),
            })} className="btn btn-card-action">Подробнее →</Link>
          </div>;
        })}
      </div>
      <div className="info-banner">В этом разделе отображаются только площадки, для которых реализована серверная интеграция. Яндекс Маркет и Мегамаркет пока не подключены.</div>
    </>
  );
}
