import SortableTable from '@/components/SortableTable';
import { useMemo, useState } from "react";
import { Link } from "wouter";
import ReportRefreshError from "@/components/ReportRefreshError";
import { useSavedReport } from "@/lib/use-saved-report";
import { downloadAttachment } from "@/lib/download-attachment";
import { formatExactMoney, formatMoscowDateTime } from "@/lib/format";
import { sumAmounts } from "@/lib/finance-overview";
import "./section-data.css";

type Report = {
  store: { id: number; name: string };
  from?: string;
  to?: string;
  status?: string;
  nextAttemptAt?: string;
  sync?: { updatedAt: string | null; stale: boolean };
  stockAt?: string;
  stockPartial?: boolean;
  rows?: { sku: string; sellerSku: string; name: string; amount: number; available?: number | null; inTransit?: number | null }[];
};
const date = (value: string) => value.split("-").reverse().join(".");
const waitingForPlacement = (report: Report) => Boolean(report.nextAttemptAt);

export default function OzonPlacement({ storeId }: { storeId: string }) {
  const result = useSavedReport<Report>("/api/marketplace/dashboard/placement?" + new URLSearchParams({ storeId }), waitingForPlacement);
  const report = result?.data;
  const [search, setSearch] = useState("");
  const [fileLoading, setFileLoading] = useState(false);
  const [fileStatus, setFileStatus] = useState("");
  const [columns, setColumns] = useState<string[]>([]);
  const rows = useMemo(() => (report?.rows ?? []).filter(row =>
    [row.name, row.sellerSku, row.sku].some(value => value.toLowerCase().includes(search.trim().toLowerCase()))
  ).sort((a, b) => b.amount - a.amount), [report, search]);
  const total = sumAmounts((report?.rows ?? []).map(row => row.amount));
  const searchTotal = sumAmounts(rows.map(row => row.amount));
  const reportStatus = report?.nextAttemptAt
    ? report.status?.split(/Следующая попытка\s*:?/i)[0].trim() || "Ozon готовит отчёт о размещении."
    : report?.status;
  const sellerReportLink = <a className="btn btn-card-action" href="https://seller.ozon.ru/app/analytics/fulfillment-reports/products-warehousing-cost" target="_blank" rel="noopener noreferrer">Открыть стоимость размещения в Ozon →</a>;
  async function requestFile(mode: "columns" | "products" | "supplies") {
    if (fileLoading) return;
    setFileLoading(true);
    setFileStatus("Запрашиваем исходный отчёт у Ozon…");
    try {
      const response = await fetch("/api/marketplace/inventory/placement-file?" + new URLSearchParams({ storeId }), {
        method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (response.status === 202) {
        const pending: { retryAt?: string } = await response.json();
        setFileStatus(pending.retryAt ? "Ozon готовит отчёт. Повторите после " +
          formatMoscowDateTime(pending.retryAt) + "." : "Ozon готовит отчёт. Повторите позже.");
        return;
      }
      if (mode === "columns" && response.ok) {
        const result: { columns: string[] } = await response.json();
        setColumns(result.columns);
        setFileStatus(result.columns.length ? "Заголовки исходного файла" : "Заголовки не распознаны. Можно скачать оригинал.");
        return;
      }
      await downloadAttachment(response, "Ozon-placement.xlsx");
      setFileStatus("Файл отчёта загружен.");
    } catch (reason) {
      setFileStatus(reason instanceof Error ? reason.message : "Не удалось получить файл отчёта.");
    } finally {
      setFileLoading(false);
    }
  }
  return <div className="section-data-page">
    <header className="page-header"><div><h1>Стоимость размещения Ozon FBO</h1>
      {report && <p>Ozon · {report.store.name}</p>}
    </div><Link href={`/dashboard/${storeId}`}>К дашборду магазина →</Link></header>
    <ReportRefreshError report={result} />
    {!result && <p role="status">Проверяем отчёт о размещении…</p>}
    {reportStatus && <p role="status">{reportStatus}</p>}
    {report?.nextAttemptAt && <p className="card-sub">Следующая попытка {formatMoscowDateTime(report.nextAttemptAt)}.</p>}
    {report?.rows && <section className="card">
      <div className="header-actions">
        {report.rows.length > 0 && <>
          <Link className="btn btn-primary" href={`/promotion/actions/${storeId}?placement=1`}>Добавить товары в акции</Link>
          <Link className="btn btn-outline" href={`/promotion/campaigns/${storeId}?placement=1`}>Изменить продвижение</Link>
        </>}
        <label>Поиск <input className="input" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Название, артикул или SKU" /></label>
      </div>
      <h2>Итого по товарам в отчёте · {formatExactMoney(total)}</h2>
      {report.from && report.to && <p className="card-sub">{date(report.from)} — {date(report.to)}</p>}
      {search.trim() && <p role="status">Найдено товаров · {rows.length}. Сумма найденных строк · {formatExactMoney(searchTotal)}.</p>}
      {report.sync?.updatedAt && <p className="card-sub">Начисления загружены {new Date(report.sync.updatedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК{report.sync.stale ? " · обновляются" : ""}</p>}
      {report.stockAt && <p className="card-sub">Остатки FBO на {new Date(report.stockAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК{report.stockPartial ? " · по доступным данным" : ""}</p>}
      <p className="card-sub">Начисления взяты из отчёта за выбранный период. Прогноз и дату начала платного размещения можно сверить в Ozon Seller.</p>
      {sellerReportLink}
      {rows.length ? <SortableTable label="Стоимость размещения по товарам" rows={rows}
        rowKey={row => row.sku || row.sellerSku} initialSort={{ key: "amount", ascending: false }} columns={[
          { key: "name", title: "Товар", value: row => row.name, render: row => row.name || "Название недоступно" },
          { key: "article", title: "Артикул продавца", value: row => row.sellerSku, render: row => row.sellerSku || "—" },
          { key: "sku", title: "SKU Ozon", value: row => row.sku, render: row => row.sku || "—" },
          { key: "amount", title: "Стоимость размещения", value: row => row.amount, numeric: true, render: row => formatExactMoney(row.amount) },
          { key: "available", title: "Доступно на FBO, шт.", value: row => row.available ?? null, numeric: true },
          { key: "inTransit", title: "В поставках в пути, шт.", value: row => row.inTransit ?? null, numeric: true },
        ]} /> : <p>{search ? "Товары по поиску не найдены." : "В отчёте за этот период нет товаров с положительными начислениями за размещение."}</p>}
    </section>}
    <section className="card">
      <h2>Исходные отчёты Ozon за 30 завершённых дней</h2>
      {!report?.rows && (result?.error || reportStatus) && sellerReportLink}
      <button className="btn btn-card-action" type="button" disabled={fileLoading} onClick={() => void requestFile("products")}>
        Скачать отчёт по товарам
      </button>
      <button className="btn btn-card-action" type="button" disabled={fileLoading} onClick={() => void requestFile("supplies")}>
        Скачать отчёт по поставкам
      </button>
      {result?.error && <button className="btn btn-outline" type="button" disabled={fileLoading} onClick={() => void requestFile("columns")}>
        Проверить заголовки файла
      </button>}
      {fileStatus && <p role="status">{fileStatus}</p>}
      {columns.length > 0 && <ul>{columns.map(column => <li key={column}>{column}</li>)}</ul>}
    </section>
  </div>;
}
