import { useEffect, useState } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";
import "./wb-tools.css";

type Plan = { from?: string; to?: string; schedule?: number[] | null; hours?: number[]; updatedAt?: string | null;
  stale?: boolean; pending?: boolean; detail?: string; missingHours?: number; editable?: boolean; products?: number };
const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const hours = Array.from({ length: 24 }, (_, index) => index);
const everyHour = Array.from({ length: 168 }, (_, index) => index);
const timeLabel = (hour: number) => String(hour).padStart(2, "0") + ":00";

export default function WbCampaignPlanning({ storeId, campaignId }: { storeId: number; campaignId: string }) {
  const path = `/api/marketplace/promotion/wb-planning/${encodeURIComponent(campaignId)}?storeId=${storeId}`;
  const [plan, setPlan] = useState<Plan>();
  const [draft, setDraft] = useState<number[]>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const result = await workspaceRequest<Plan>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPlan(result);
        if (result.pending || result.stale) timer = window.setTimeout(refresh, 45_000);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Данные кампании недоступны.");
      }
    };
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path]);
  const counts = plan?.hours;
  const max = Math.max(1, ...counts ?? []);
  const selected = draft ?? plan?.schedule ?? [];

  async function save() {
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      const result = await workspaceRequest<Plan>(path, { method: "PUT", body: JSON.stringify({ hours: selected }) });
      if (!result.schedule) throw new Error(result.detail ?? "Не удалось подтвердить сохранение расписания.");
      setPlan(previous => ({ ...previous, schedule: result.schedule, updatedAt: result.updatedAt }));
      setDraft(undefined);
      setFeedback("Расписание сохранено.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить расписание.");
    } finally { setBusy(false); }
  }

  return <section className="wb-planning">
    <h3>Когда заказывают</h3>
    <p className="card-sub">Все заказы товаров кампании, включая органические · Московское время</p>
    {plan?.from && <p className="card-sub">{plan.from} — {plan.to} · {plan.products} товаров кампании</p>}
    {!plan && !error && <p role="status">Загружаем заказы…</p>}
    {plan?.detail && <p role="status">{plan.detail}</p>}
    {plan?.stale && <p className="card-sub">Показана последняя доступная выгрузка.</p>}
    {counts && <HeatGrid label="Все заказы товаров кампании по часам">
      {(cell, day, hour) => {
        const count = counts[cell] ?? 0;
        return <span key={cell} className="wb-heat-cell" title={`${day} ${timeLabel(hour)} · ${count} шт.`}
          style={{ backgroundColor: count ? `rgba(39, 130, 107, ${0.15 + 0.50 * count / max})` : "#f1f6f3" }}>{count || "·"}</span>;
      }}
    </HeatGrid>}
    {!!plan?.missingHours && <p className="card-sub">Без указанного часа заказа · {plan.missingHours} шт.</p>}
    {plan && Object.hasOwn(plan, "schedule") && <>
      <h3>Расписание показов</h3>
      <p className="card-sub">Московское время · Расписание сохранится как план. Автоматическое переключение кампании отключено.</p>
      {plan.editable && <div className="header-actions">
        <button type="button" className="btn btn-outline" onClick={() => setDraft(everyHour)}>Все часы</button>
        <button type="button" className="btn btn-outline" onClick={() => setDraft([])}>Очистить</button>
      </div>}
      <HeatGrid label="Дни и часы работы кампании ВБ">
        {(cell, day, hour) => <button type="button" className="wb-heat-cell" key={cell}
          aria-label={day + " " + timeLabel(hour)} aria-pressed={selected.includes(cell)} disabled={busy || !plan.editable}
          onClick={() => setDraft(selected.includes(cell) ? selected.filter(value => value !== cell) : [...selected, cell])}>
          {selected.includes(cell) ? "✓" : "·"}
        </button>}
      </HeatGrid>
      <div className="header-actions">
        {plan.editable && <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={!draft || busy}>Сохранить расписание</button>}
        <span className="card-sub">Выбрано {selected.length} ч. из 168</span>
      </div>
    </>}
    {feedback && <p role="status">{feedback}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function HeatGrid({ label, children }: { label: string; children: (cell: number, day: string, hour: number) => React.ReactNode }) {
  return <div className="wb-heat-scroll" role="region" aria-label={label} tabIndex={0}>
    <div className="wb-heat-grid">
      <span aria-hidden="true" />{hours.map(hour => <span className="wb-heat-heading" key={hour}>{hour}</span>)}
      {days.flatMap((day, index) => [
        <strong key={day} className="wb-heat-heading">{day}</strong>,
        ...hours.map(hour => children(index * 24 + hour, day, hour)),
      ])}
    </div>
  </div>;
}
