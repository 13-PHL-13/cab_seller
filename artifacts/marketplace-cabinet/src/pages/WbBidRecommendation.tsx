import { useEffect, useState } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";

export type SavedBidRecommendation = { base: number | null; updatedAt: string | null; stale: boolean };
type BidReport = { base?: number | null; current?: string | null; pending?: boolean; nextAttemptAt?: string;
  detail?: string; sync?: { updatedAt: string | null; stale: boolean; state: string } };

export function campaignParameterNumber(value?: string | null): number | null {
  const amount = value?.replace(/\s/g, "").match(/^(?:Топ-)?(\d+(?:[,.]\d+)?)(?:\s*(?:%|₽|[A-Z]{3}))?$/);
  return amount ? Number(amount[1]!.replace(",", ".")) : null;
}

export default function WbBidRecommendation({ storeId, campaignId, sku, current, saved }: {
  storeId: number; campaignId: string; sku: string; current?: string; saved?: SavedBidRecommendation;
}) {
  const [requested, setRequested] = useState(false);
  const [report, setReport] = useState<BidReport>();
  const [error, setError] = useState("");

  useEffect(() => {
    if (!requested) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ storeId: String(storeId), campaignId, sku });
    let timer: number;
    const read = () => void workspaceRequest<BidReport>("/api/marketplace/promotion/campaign-bid?" + query, {
      signal: controller.signal,
    }).then(value => {
      if (controller.signal.aborted) return;
      setReport(value);
      if (value.pending || (value.sync?.stale && value.sync.state !== "blocked")) {
        const delay = Date.parse(value.nextAttemptAt ?? "") - Date.now();
        timer = window.setTimeout(read, Number.isFinite(delay) ? Math.min(60_000, Math.max(3_000, delay + 1_000)) : 30_000);
      } else setRequested(false);
    }).catch((reason: Error) => {
      if (!controller.signal.aborted) {
        setError(reason.message);
        setRequested(false);
      }
    });
    read();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [requested, storeId, campaignId, sku]);

  const hasReport = report?.base !== undefined;
  const base = hasReport ? report.base : saved?.base;
  const stale = hasReport ? report.sync?.stale : saved?.stale;
  const currentBid = campaignParameterNumber(current ?? report?.current);
  const unit = (current ?? report?.current)?.match(/(?:₽|[A-Z]{3})$/)?.[0] ?? "";
  const comparison = currentBid === null || base == null ? null : currentBid < base ? "Ниже рекомендации"
    : currentBid > base ? "Выше рекомендации" : "На уровне рекомендации";
  return <div className="wb-bid-advice">
    {base != null && <>
      <small>ВБ рекомендует {base.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}{unit && " " + unit} для позиций 11–34</small>
      {comparison && <strong className={currentBid! < base ? "wb-bid-below" : undefined}>{comparison}</strong>}
      {stale && <small>Последняя сохранённая рекомендация</small>}
    </>}
    {base === null && <small>Для позиций 11–34 рекомендации пока нет.</small>}
    {requested && <small role="status">{report?.detail ?? "Проверяем рекомендацию ВБ…"}</small>}
    {error && <small role="status">{error}</small>}
    {!requested && (base === undefined || stale || error) && <button type="button" className="btn btn-sm btn-outline" onClick={() => {
      setError(""); setRequested(true);
    }}>{base === undefined ? "Проверить рекомендацию ВБ" : "Обновить рекомендацию ВБ"}</button>}
  </div>;
}
