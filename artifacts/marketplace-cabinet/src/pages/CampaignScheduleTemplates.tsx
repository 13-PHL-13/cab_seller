import { useState } from "react";
import { useSavedReport } from "@/lib/use-saved-report";

export type ScheduleDraft = { hours: number[]; earlyMinutes: number };
export type ScheduleTemplate = ScheduleDraft & { storeId: number; id: string; enabled: boolean; name: string; shop: string; marketplace: string };

export function useCampaignScheduleTemplates(open: boolean) {
  return useSavedReport<{ items: ScheduleTemplate[] }>(open ? "/api/marketplace/promotion/schedule-templates" : "");
}

export default function CampaignScheduleTemplates({ exclude, onCopy }: {
  exclude?: { storeId: number; id: string }; onCopy: (draft: ScheduleDraft) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [feedback, setFeedback] = useState("");
  const data = useCampaignScheduleTemplates(open);
  const options = (data?.data?.items ?? []).filter(item => !exclude || item.storeId !== exclude.storeId || item.id !== exclude.id);
  const key = (entry: ScheduleTemplate) => entry.storeId + ":" + entry.id;
  const source = options.find(item => key(item) === selected);
  return <details className="section-data-action schedule-template-settings" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Скопировать расписание другой кампании</summary>
    <p className="card-sub">Доступны кампании из ваших магазинов, где показы по времени включены или включались раньше. Копируются часы и ранний запуск.</p>
    {data?.error ? <p role="alert">{data.error}</p> : !data?.data ? <p role="status">Загружаем расписания…</p>
      : options.length === 0 ? <p>Подходящих расписаний пока нет.</p>
        : <div className="form-grid">
          <label className="form-field"><span>Кампания и магазин</span><select aria-label="Кампания и магазин" value={source ? selected : ""} onChange={event => {
            setSelected(event.target.value); setFeedback("");
          }}>
            <option value="">Выберите кампанию</option>
            {options.map(entry => <option key={key(entry)} value={key(entry)}>
              {entry.marketplace === "ozon" ? "Ozon" : "ВБ"} · {entry.shop} · {entry.name} · {entry.enabled ? "по расписанию" : "расписание остановлено"}
            </option>)}
          </select></label>
          <button type="button" className="btn btn-outline" disabled={!source} onClick={() => {
            if (!source) return;
            onCopy({ hours: source.hours, earlyMinutes: source.earlyMinutes });
            setFeedback("Скопировано " + source.hours.length + " ч. в черновик. Для применения подтвердите расписание.");
          }}>Скопировать часы</button>
        </div>}
    {feedback && <p role="status">{feedback}</p>}
  </details>;
}
