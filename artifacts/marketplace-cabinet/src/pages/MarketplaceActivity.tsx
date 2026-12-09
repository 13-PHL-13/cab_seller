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

export function PhotoWindows({ events, nextChange, issue }: {
  events: MarketplaceActivityEvent[]; nextChange?: string | null; issue?: string | null;
}) {
  const [limit,setLimit]=useState(20);
  const photos=events.filter(event=>event.kind==="photo").sort((a,b)=>b.at.localeCompare(a.at));
  return <details className="marketplace-activity">
    <summary>Интервалы показа фото</summary>
    <p className="card-sub">Московское время. Интервал начинается с первой проверки, которая подтвердила фото. После отправки следующей замены площадке нужно время на обновление карточки.</p>
    {nextChange && <p>Следующая смена по плану · {time.format(new Date(nextChange))} МСК</p>}
    {issue && <p>{issue}</p>}
    {!photos.length && <p>Подтверждения появятся после первой проверки фото на площадке.</p>}
    <ol>{photos.slice(0,limit).map((photo,index)=>{
      const following=photos[index-1];
      return <li key={photo.at+photo.value}><div>
        <strong>{photoLabels[photo.value]}</strong>
        <p>Подтверждено · {time.format(new Date(photo.at))}</p>
        {photo.sentAt && <p>Отправлено · {time.format(new Date(photo.sentAt))}</p>}
        {following && <p>{following.sentAt ? "Следующая замена отправлена" : "Следующее фото подтверждено"} · {time.format(new Date(following.sentAt ?? following.at))}</p>}
      </div></li>;
    })}</ol>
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

