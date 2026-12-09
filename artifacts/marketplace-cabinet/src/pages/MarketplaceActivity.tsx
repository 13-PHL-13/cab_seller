import { useSavedReport } from "@/lib/use-saved-report";
export type MarketplaceActivityEvent = {
  kind: "photo" | "photo-request" | "campaign-command" | "campaign-state";
  value: string;
  at: string;
  sentAt?: string | null;
  plannedAt?: string | null;
  confirmedAt?: string | null;
  plannedUntil?: string | null;
  reason?: string | null;
  source?: "manual" | "schedule" | null;
  accepted?: boolean | null;
  missed?: boolean;
};

const time = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Moscow" });
const photoLabels: Record<string, string> = { a: "Подтверждено фото А", b: "Подтверждено фото Б", original: "Подтверждено исходное фото" };
const commandLabels: Record<string, string> = { start: "Команда запуска", pause: "Команда паузы", stop: "Команда завершения" };
const stateLabels: Record<string, string> = { running: "Кампания активна", paused: "Кампания на паузе",
  ended: "Кампания завершена", budget: "Кампания остановлена по бюджету", ready: "Кампания готова к запуску" };

type PhotoIntervalTotal = { durationSeconds: number; confirmedChanges: number };
type IntervalOrders = {
  counts?: { at: string; variant: "a" | "b"; units: number | null }[];
  summary?: Record<"a" | "b", PhotoIntervalTotal>;
  updatedAt?: string;
  pending?: boolean;
};
const photoDuration = (seconds: number) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  if (hours) return hours + " ч" + (minutes ? " " + minutes + " мин" : "");
  if (minutes) return minutes + " мин";
  return Math.floor(seconds) + " с";
};
const photoShare = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 1 });
const intervalsNeedRefresh = (value: IntervalOrders) => Boolean(value.pending);

export function PhotoWindows({ events, nextChange, verifiedAt, testId, storeId, timed }: {
  events: MarketplaceActivityEvent[]; nextChange?: string | null; verifiedAt?: string | null;
  testId:string; storeId?:number; timed:boolean;
}) {
  const [limit,setLimit] = useState(20);
  const [open,setOpen] = useState(false);
  const photos = events.filter(event => event.kind==="photo").sort((a,b)=>b.at.localeCompare(a.at));
  const report = useSavedReport<IntervalOrders>(open && storeId
    ? "/api/marketplace/wb-photo-tests/" + testId + "/interval-orders?storeId=" + storeId : "",
    intervalsNeedRefresh, Date.parse(verifiedAt ?? photos[0]?.at ?? "") || 0);
  const totals = report?.data?.summary;
  const totalDuration = totals ? totals.a.durationSeconds + totals.b.durationSeconds : 0;
  const counts = new Map(report?.data?.counts?.map(item => [Date.parse(item.at),item.units]));
  const pending = events.find(event=>event.kind==="photo-request");
  const count = (variant:"a"|"b") => {
    const received = report?.data?.counts?.filter(item=>item.variant===variant && item.units!==null) ?? [];
    return received.length ? received.reduce((total,item)=>total+item.units!,0) : null;
  };
  const when = (value?:string|null) => value ? <time dateTime={value}>{time.format(new Date(value))}</time> : "—";
  const display = (value?:number|null) => value == null ? "—" : value.toLocaleString("ru-RU");
  return <details className="marketplace-activity photo-intervals" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Интервалы показа фото</summary>
    <div className="photo-interval-totals" aria-label="Итоги подтверждённых показов">
      {(["a", "b"] as const).map(variant => {
        const total = totals?.[variant];
        return <div key={variant}>
          <strong>{variant === "a" ? "Фото А" : "Фото Б"}</strong>
          <dl>
            <dt>Заказано, шт.</dt><dd>{display(count(variant))}</dd>
            <dt>Подтверждённое время</dt>
            <dd>{total ? photoDuration(total.durationSeconds) : "—"}{total && totalDuration > 0 &&
              <small>{photoShare.format(total.durationSeconds / totalDuration)} времени А и Б</small>}</dd>
            <dt>Подтверждённые смены</dt><dd>{display(total?.confirmedChanges)}</dd>
          </dl>
        </div>;
      })}
    </div>
    <p className="card-sub">Московское время. Учитываем время с подтверждения фото до следующей отправки или последней проверки в пределах выбранного интервала.
      {report?.data?.updatedAt && <> Данные о заказах на {time.format(new Date(report.data.updatedAt))} МСК.</>}</p>
    {open && (report?.error || (timed && photos.length > 1 && (!report?.data || report.data.pending))) &&
      <p className="card-sub" role="status">{report?.error ?? "Обновляем заказы. Прочерк означает, что данные за интервал ещё не подтверждены."}</p>}
    {nextChange && <p>Следующая смена по плану · {time.format(new Date(nextChange))} МСК</p>}
    {photos.length===0 ? <p>Подтверждения появятся после первой проверки фото на площадке.</p>
      : <table role="table" className="photo-interval-table" aria-label="Интервалы показа и заказы">
        <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Фото</th><th role="columnheader" scope="col">Отправлено</th><th role="columnheader" scope="col">Подтверждено</th>
          <th role="columnheader" scope="col">Следующая замена отправлена</th><th role="columnheader" scope="col">Заказано, шт.</th></tr></thead>
        <tbody role="rowgroup">{photos.slice(0,limit).map((photo,index)=>{
          const following = photos[index-1];
          const sent = following?.sentAt ?? (!following && pending && Date.parse(pending.at)>Date.parse(photo.at) ? pending.at : null);
          return <tr role="row" key={photo.at+photo.value}>
            <th role="rowheader" scope="row">{photo.value==="a" ? "Фото А" : photo.value==="b" ? "Фото Б" : "Исходное фото"}</th>
            <td role="cell" data-label="Отправлено">{when(photo.sentAt)}</td>
            <td role="cell" data-label="Подтверждено">{when(photo.at)}</td>
            <td role="cell" data-label="Следующая замена отправлена">{when(sent)}</td>
            <td role="cell" data-label="Заказано, шт.">{display(counts.get(Date.parse(photo.at)))}</td>
          </tr>;
        })}</tbody>
      </table>}
    {photos.length>limit && <button type="button" className="btn btn-outline btn-sm" onClick={()=>setLimit(value=>value+20)}>Показать более ранние записи</button>}
  </details>;
}

export function ScheduleWindows({ events, currentIssue, nextCheckAt }: {
  events: MarketplaceActivityEvent[]; currentIssue?: string | null; nextCheckAt?: string | null;
}) {
  const byPlan = new Map<string, MarketplaceActivityEvent>();
  for (const event of events) {
    if (event.kind !== "campaign-command" || event.source !== "schedule" || !event.plannedAt) continue;
    const key = event.plannedAt + ":" + event.value;
    const previous = byPlan.get(key);
    if (!previous || event.confirmedAt && !previous.confirmedAt) byPlan.set(key, event);
  }
  const attachedPauses = new Set<string>();
  for (const event of byPlan.values()) {
    if (event.value === "start" && event.plannedUntil && byPlan.has(event.plannedUntil + ":pause")) {
      attachedPauses.add(event.plannedUntil + ":pause");
    }
  }
  return <details className="marketplace-activity">
    <summary>Интервалы расписания и подтверждения</summary>
    <p className="card-sub">Московское время. Подтверждение — первое чтение нового статуса с площадки. Фактическое время смены статуса может быть раньше.</p>
    {currentIssue && <p role="status">{currentIssue}</p>}
    {nextCheckAt && <p>Следующая проверка · {time.format(new Date(nextCheckAt))} МСК</p>}
    {!byPlan.size && <p>Новые записи появятся после запуска или пропуска окна по расписанию.</p>}
    <ol>{Array.from(byPlan.entries()).filter(([key]) => !attachedPauses.has(key)).slice(0, 20).map(([key,event]) => {
      const planned = Date.parse(event.plannedAt!);
      const confirmed = event.confirmedAt ? Date.parse(event.confirmedAt) : null;
      const delay = confirmed === null ? null : Math.max(0, Math.round((confirmed - planned) / 60_000));
      const label = event.missed ? "Окно пропущено" : confirmed !== null
        ? delay ? `Статус подтверждён через ${delay} мин.` : "Статус подтверждён вовремя"
        : event.accepted ? "Команда принята, ждём статус" : "Площадка не подтвердила приём команды";
      const pause = event.value === "start" && event.plannedUntil ? byPlan.get(event.plannedUntil + ":pause") : undefined;
      return <li key={key}><div>
        <strong>{commandLabels[event.value]} · {label}</strong>
        <p>План · {time.format(planned)}{event.plannedUntil && " — " + time.format(new Date(event.plannedUntil))}</p>
        {!event.missed && <p>Отправка · {time.format(new Date(event.at))}</p>}
        {confirmed !== null && <p>Первое подтверждение · {time.format(confirmed)}</p>}
        {event.missed && <p>{event.reason || "Интервал закончился до подтверждённого запуска."}</p>}
        {pause && <p>Пауза · отправка {time.format(new Date(pause.at))} · {pause.confirmedAt
          ? "подтверждена " + time.format(new Date(pause.confirmedAt))
          : pause.accepted ? "принята, ждём статус" : "приём команды пока не подтверждён"}</p>}
        {!event.missed && confirmed === null && event === byPlan.values().next().value && currentIssue &&
          <p className="card-sub">Состояние последней попытки · {currentIssue}</p>}
      </div></li>;
    })}</ol>
  </details>;
}

export default function MarketplaceActivity({ events, photoTest = false }: { events: MarketplaceActivityEvent[]; photoTest?: boolean }) {
  return <details className="marketplace-activity">
    <summary>{photoTest ? "История A/B-теста" : "История работы кампании"}</summary>
    <p className="card-sub">Московское время. {photoTest ? "Подтверждение появляется, когда сервис проверил главное фото в карточке."
      : "Статус показан на момент, когда сервис увидел изменение на площадке. В журнале доступны последние 80 событий кампании."}</p>
    {!events.length ? <p className="card-sub">Событий пока нет.</p> : <ol aria-label="События по времени">
      {events.map((event, index) => {
        const labels = event.kind === "photo" ? photoLabels : event.kind === "campaign-state" ? stateLabels : commandLabels;
        const requestPhoto = event.value === "a" ? "фото А" : event.value === "b" ? "фото Б" : "исходное фото";
        const eventLabel = event.kind === "photo-request" ? (event.accepted ? "Площадка приняла замену · " : "Проверяем приём замены · ") + requestPhoto
          : event.missed ? "Запуск пропущен" : labels[event.value] ?? "Обновление";
        return <li key={event.kind + event.at + index}>
          <time dateTime={event.at}>{time.format(new Date(event.at))}</time>
          <div><strong>{eventLabel}</strong>
            {event.kind === "photo" && event.sentAt && <small>Замена отправлена · {time.format(new Date(event.sentAt))}</small>}
            {event.missed && <small>Окно показа прошло. Команда за прошедшее окно больше не отправляется.</small>}
            {event.kind === "campaign-command" && !event.missed && <small>{event.source === "schedule" ? "По расписанию" : "Вручную"} · {event.accepted
              ? "Площадка приняла команду" : "Площадка пока не подтвердила приём"}</small>}
            {event.plannedAt && <small>По плану · {time.format(new Date(event.plannedAt))}</small>}
            {event.confirmedAt && <small>Состояние подтверждено · {time.format(new Date(event.confirmedAt))}</small>}
          </div>
        </li>;
      })}
    </ol>}
  </details>;
}

import { useState } from "react";

