export type MarketplaceActivityEvent = {
  kind: "photo" | "campaign-command" | "campaign-state";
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

export function ScheduleWindows({ events, currentIssue }: { events: MarketplaceActivityEvent[]; currentIssue?: string | null }) {
  const byPlan = new Map<string, MarketplaceActivityEvent>();
  for (const event of events) {
    if (event.kind !== "campaign-command" || event.source !== "schedule" || !event.plannedAt) continue;
    const key = event.plannedAt + ":" + event.value;
    const previous = byPlan.get(key);
    if (!previous || event.confirmedAt && !previous.confirmedAt) byPlan.set(key, event);
  }
  return <details className="marketplace-activity">
    <summary>Интервалы расписания и подтверждения</summary>
    <p className="card-sub">Московское время. Подтверждение — первое чтение нового статуса с площадки. Фактическое время смены статуса может быть раньше.</p>
    {currentIssue && <p role="status">{currentIssue}</p>}
    {!byPlan.size && <p>Новые записи появятся после запуска или пропуска окна по расписанию.</p>}
    <ol>{Array.from(byPlan.values()).slice(0, 20).map(event => {
      const planned = Date.parse(event.plannedAt!);
      const confirmed = event.confirmedAt ? Date.parse(event.confirmedAt) : null;
      const delay = confirmed === null ? null : Math.max(0, Math.round((confirmed - planned) / 60_000));
      const label = event.missed ? "Окно пропущено" : confirmed !== null
        ? delay ? `Статус подтверждён через ${delay} мин.` : "Статус подтверждён вовремя"
        : event.accepted ? "Команда принята, ждём статус" : "Площадка не подтвердила приём команды";
      return <li key={event.plannedAt + ":" + event.value}><div>
        <strong>{commandLabels[event.value]} · {label}</strong>
        <p>План · {time.format(planned)}{event.plannedUntil && " — " + time.format(new Date(event.plannedUntil))}</p>
        {!event.missed && <p>Отправка · {time.format(new Date(event.at))}</p>}
        {confirmed !== null && <p>Первое подтверждение · {time.format(confirmed)}</p>}
        {event.missed && <p>{event.reason || "Интервал закончился до подтверждённого запуска."}</p>}
      </div></li>;
    })}</ol>
  </details>;
}

export default function MarketplaceActivity({ events, photoTest = false }: { events: MarketplaceActivityEvent[]; photoTest?: boolean }) {
  return <details className="marketplace-activity">
    <summary>{photoTest ? "История смены фото и работы кампании" : "История работы кампании"}</summary>
    <p className="card-sub">Московское время. Статус показан на момент, когда сервис увидел изменение на площадке. В журнале доступны последние 80 событий кампании.</p>
    {!events.length ? <p className="card-sub">Событий пока нет.</p> : <ol aria-label="События по времени">
      {events.map((event, index) => {
        const labels = event.kind === "photo" ? photoLabels : event.kind === "campaign-state" ? stateLabels : commandLabels;
        return <li key={event.kind + event.at + index}>
          <time dateTime={event.at}>{time.format(new Date(event.at))}</time>
          <div><strong>{event.missed ? "Запуск пропущен" : labels[event.value] ?? "Обновление"}</strong>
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

