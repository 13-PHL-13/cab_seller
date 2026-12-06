export type MarketplaceActivityEvent = {
  kind: "photo" | "campaign-command" | "campaign-state";
  value: string;
  at: string;
  sentAt?: string | null;
  plannedAt?: string | null;
  confirmedAt?: string | null;
  source?: "manual" | "schedule" | null;
  accepted?: boolean | null;
  missed?: boolean;
};

const time = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Moscow" });
const photoLabels: Record<string, string> = { a: "Подтверждено фото А", b: "Подтверждено фото Б", original: "Подтверждено исходное фото" };
const commandLabels: Record<string, string> = { start: "Команда запуска", pause: "Команда паузы", stop: "Команда завершения" };
const stateLabels: Record<string, string> = { running: "Кампания активна", paused: "Кампания на паузе",
  ended: "Кампания завершена", budget: "Кампания остановлена по бюджету", ready: "Кампания готова к запуску" };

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

