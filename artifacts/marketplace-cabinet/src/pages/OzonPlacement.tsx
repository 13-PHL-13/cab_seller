import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { money } from "@/lib/dashboard-model";
import "./section-data.css";

type Report = {
  store: { id: number; name: string };
  from?: string;
  to?: string;
  status?: string;
  nextAttemptAt?: string;
  rows?: { sku: string; sellerSku: string; name: string; amount: number }[];
};
const date = (value: string) => value.split("-").reverse().join(".");

export default function OzonPlacement({ storeId }: { storeId: string }) {
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const refresh = () => void workspaceRequest<Report>(
      "/api/marketplace/dashboard/placement?" + new URLSearchParams({ storeId }), { signal: controller.signal }
    ).then(value => {
      if (controller.signal.aborted) return;
      setReport(value);
      setError("");
      if (value.nextAttemptAt) timer = window.setTimeout(refresh, 35_000);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Отчёт недоступен.");
    });
    refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [storeId]);
  const rows = useMemo(() => (report?.rows ?? []).filter(row =>
    [row.name, row.sellerSku, row.sku].some(value => value.toLowerCase().includes(search.trim().toLowerCase()))
  ).sort((a, b) => b.amount - a.amount), [report, search]);
  const total = (report?.rows ?? []).reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100;
  return <div className="section-data-page">
    <header className="page-header"><div><h1>Стоимость размещения Ozon FBO</h1>
      {report && <p>Ozon · {report.store.name}</p>}
    </div><Link href={`/dashboard/${storeId}`}>К дашборду магазина →</Link></header>
    {error && <p role="alert">{error}</p>}
    {!report && !error && <p role="status">Проверяем отчёт о размещении…</p>}
    {report?.status && <p role="status">{report.status}</p>}
    {report?.rows && <section className="card">
      <div className="header-actions">
        {report.rows.length > 0 && <Link className="btn btn-primary" href={`/promotion/actions/${storeId}?placement=1`}>Добавить товары в акции</Link>}
        <label>Поиск <input className="input" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Название, артикул или SKU" /></label>
      </div>
      {report.from && report.to && <h2>{date(report.from)} — {date(report.to)} · {money(total)}</h2>}
      {rows.length ? <div className="table-wrap"><table className="table">
        <thead><tr><th>Товар</th><th>Артикул продавца</th><th>SKU Ozon</th><th>Стоимость размещения</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.sku || row.sellerSku}><td>{row.name || "Название недоступно"}</td>
          <td>{row.sellerSku || "—"}</td><td>{row.sku || "—"}</td><td>{money(row.amount)}</td></tr>)}</tbody>
      </table></div> : <p>{search ? "Товары по поиску не найдены." : "В отчёте за этот период нет товаров с положительными начислениями за размещение."}</p>}
    </section>}
  </div>;
}
