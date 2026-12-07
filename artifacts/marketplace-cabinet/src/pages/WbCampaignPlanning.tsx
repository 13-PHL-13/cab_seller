import { useEffect, useState } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";
import { trackSupportAction, useSupportOperation } from "@/lib/support-engagement";
import { calendarDays, money, quantity, moscowDate } from "@/lib/dashboard-model";
import MarketplaceActivity, { ScheduleWindows, type MarketplaceActivityEvent } from "./MarketplaceActivity";
import { campaignEarlyMinutes, campaignScheduleTiming, campaignTimingWithSkip, nextCampaignInterval,
  type CampaignScheduleSkip } from "../../../api-server/src/lib/campaign-schedule-timing";
import "./wb-tools.css";

type Plan = { from?: string; to?: string; schedule?: number[] | null; hours?: number[]; updatedAt?: string | null;
  skip?: CampaignScheduleSkip | null;
  enabled?: boolean; earlyMinutes?: number; earlyStart?: boolean; canEnable?: boolean; history?: MarketplaceActivityEvent[]; scheduleDetail?: string | null; lastCheckedAt?: string; nextCheckAt?: string;
  stale?: boolean; pending?: boolean; detail?: string; missingHours?: number; editable?: boolean; products?: number | null;
  nextOrdersAttemptAt?: string; savedWindow?: { from: string; to: string }; daysWithOrders?: number[]; coveredDays?: number[] | null };
const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const hours = Array.from({ length: 24 }, (_, index) => index);
const everyHour = Array.from({ length: 168 }, (_, index) => index);
const timeLabel = (hour: number) => String(hour).padStart(2, "0") + ":00";
const startChoices = [{ minutes: 0, label: "По расписанию", example: "08:00" }, { minutes: 15, label: "За 15 минут", example: "07:45" },
  { minutes: 30, label: "За 30 минут", example: "07:30" }, { minutes: 45, label: "За 45 минут", example: "07:15" }];
const moscowDateTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Moscow" });
const moscowWeekHour = new Intl.DateTimeFormat("ru-RU", {
  weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Europe/Moscow",
});
const moscowMonday = Date.parse("2026-01-05T00:00:00+03:00");

type ComparisonDay = { date: string; orders: number | null; expense: number | null };

function CampaignChangeComparison({ history, data, shop, conflicts }: {
  history: MarketplaceActivityEvent[]; data: ComparisonDay[]; shop: string; conflicts: Array<{ name: string; from: string; to: string }>;
}) {
  const confirmed = history.filter(item => item.kind === "campaign-command" && item.accepted && item.confirmedAt && !item.missed)
    .slice().reverse().find(item => Number.isFinite(Date.parse(item.confirmedAt!)));
  const day = confirmed?.confirmedAt ? moscowDate(new Date(confirmed.confirmedAt)) : "";
  if (!day) return null;
  const shift = (days: number) => new Date(Date.parse(day) + days * 86_400_000).toISOString().slice(0, 10);
  const ranges = [{ from: shift(-7), to: shift(-1), title: "До изменения" }, { from: shift(1), to: shift(7), title: "После изменения" }];
  const byDate = new Map(data.map(row => [row.date, row]));
  const today = moscowDate();
  const overlapping = conflicts.filter(action => action.from.slice(0, 10) <= ranges[1].to && action.to.slice(0, 10) >= ranges[0].from);
  const changes = history.some(item => item !== confirmed && item.kind === "campaign-command" && item.confirmedAt &&
    moscowDate(new Date(item.confirmedAt)) >= ranges[0].from && moscowDate(new Date(item.confirmedAt)) <= ranges[1].to);
  return <details className="section-data-action">
    <summary>Сравнить до и после подтверждённого изменения · пилот</summary>
    <p>{shop} · изменение подтверждено {moscowDateTime.format(new Date(confirmed!.confirmedAt!))} МСК.</p>
    <p className="card-sub">Сравниваем по семь дней с одинаковым набором дней недели. День изменения исключён.</p>
    {ranges.map(range => {
      const matched = calendarDays(range.from, range.to).map(date => date < today ? byDate.get(date) : undefined);
      const rows = matched.filter((row): row is ComparisonDay => row !== undefined && (row.orders !== null || row.expense !== null));
      const total = (key: "orders" | "expense") => rows.length === 7 && rows.every(row => row[key] !== null)
        ? rows.reduce((sum, row) => sum + row[key]!, 0) : null;
      return <div key={range.from} className="section-data-action">
        <strong>{range.title} · {range.from} — {range.to}</strong>
        <p>Дней с данными · {rows.length} из 7. Заказано · {quantity(total("orders"))}. Расходы · {money(total("expense"))}.</p>
      </div>;
    })}
    {overlapping.length > 0 && <p className="card-sub">В периоде есть акции магазина · {overlapping.map(action => action.name).slice(0, 3).join(" · ")}.</p>}
    {changes && <p className="card-sub">Журнал содержит другие подтверждённые изменения в этих окнах.</p>}
    <p className="card-sub">Историческое наличие и неизменность состава товаров в этих окнах не подтверждены. Показано наблюдаемое изменение показателей кампании.</p>
  </details>;
}

export default function WbCampaignPlanning({ storeId, campaignId, ozon = false, comparison, shop = "", conflicts = [] }: {
  storeId: number; campaignId: string; ozon?: boolean; comparison?: ComparisonDay[]; shop?: string;
  conflicts?: Array<{ name: string; from: string; to: string }>;
}) {
  const path = `/api/marketplace/promotion/${ozon ? "ozon" : "wb"}-planning/${encodeURIComponent(campaignId)}?storeId=${storeId}`;
  const [plan, setPlan] = useState<Plan>();
  const [draft, setDraft] = useState<number[]>();
  const [autoDraft, setAutoDraft] = useState<boolean>();
  const [earlyDraft, setEarlyDraft] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [copiedDraft, setCopiedDraft] = useState<{ hours: number[]; earlyMinutes: number } | null>(() => {
    try {
      const value = JSON.parse(sessionStorage.getItem(`campaign-draft:${storeId}:${campaignId}`) ?? "null");
      const hours = Array.isArray(value?.hours) ? [...new Set<number>(value.hours.filter((slot: unknown) =>
        typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < 168))] : [];
      return hours.length ? { hours, earlyMinutes: campaignEarlyMinutes(value.earlyMinutes) ?? 0 } : null;
    } catch { return null; }
  });
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [check, setCheck] = useState(0);
  const [weekView, setWeekView] = useState(() => !window.matchMedia("(max-width: 640px)").matches);
  const [selectedDay, setSelectedDay] = useState(0);
  const [historyDay, setHistoryDay] = useState("");
  const beginSave = useSupportOperation("ad-schedule");
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const result = await workspaceRequest<Plan>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPlan(result);
        setLoadError("");
      } catch (reason) {
        if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : "Данные кампании недоступны.");
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 45_000);
      }
    };
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path, check]);
  const counts = plan?.hours;
  const hourEvidence = (slot: number) => {
    const coverage = plan?.coveredDays?.[slot];
    const ordered = plan?.daysWithOrders?.[slot];
    return coverage == null ? 'Покрытие не подтверждено' : `История ${coverage} дн. · с заказами ${ordered ?? 0}${coverage < 3 ? ' · мало наблюдений' : ''}`;
  };
  const max = Math.max(1, ...counts ?? []);
  const selected = draft ?? plan?.schedule ?? [];
  const enabled = autoDraft ?? plan?.enabled ?? false;
  const earlyMinutes = earlyDraft ?? plan?.earlyMinutes ?? (plan?.earlyStart ? 15 : 0);
  const exampleStart = startChoices.find(choice => choice.minutes === earlyMinutes)?.example ?? "08:00";
  const selectedSet = new Set(selected);
  const dayHours = hours.map(hour => hour + selectedDay * 24);
  const intervals = new Map<number, number>();
  for (const slot of dayHours) {
    if (!selectedSet.has(slot)) continue;
    const interval = campaignScheduleTiming(selected, campaignEarlyMinutes(earlyMinutes) ?? 0, moscowMonday + 3_600_000 * slot);
    if (interval.since !== null) intervals.set(interval.since, interval.nextAt);
  }
  const hasChanges = !!draft || autoDraft !== undefined || earlyDraft !== undefined;
  const historyAnchor = Date.parse(historyDay + "T00:00:00+03:00");
  const historyWindows = new Map<number, number>();
  if (Number.isFinite(historyAnchor) && selected.length > 0 && selected.length < 168) {
    for (const hour of hours) {
      const window = campaignScheduleTiming(selected, campaignEarlyMinutes(earlyMinutes) ?? 0, historyAnchor + hour * 3_600_000);
      if (window.scheduled && window.since !== null) historyWindows.set(window.since, window.nextAt);
    }
  }
  useEffect(() => {
    if (hasChanges) {
      beginSave.observe("opened");
      beginSave.observe("preview");
    }
  }, [hasChanges]);
  const skip = plan?.skip ?? null;
  const nextSchedule = campaignTimingWithSkip(selected, campaignEarlyMinutes(earlyMinutes) ?? 0, hasChanges ? null : skip);
  const nextWindow = nextSchedule.scheduled ? nextSchedule
    : campaignScheduleTiming(selected, campaignEarlyMinutes(earlyMinutes) ?? 0, nextSchedule.nextAt);
  const nextStart = nextSchedule.scheduled ? nextWindow.since : nextSchedule.nextAt;
  const savedHours = plan?.schedule ?? [];
  const savedEarly = plan?.earlyMinutes ?? (plan?.earlyStart ? 15 : 0);
  const savedTiming = campaignTimingWithSkip(savedHours, campaignEarlyMinutes(savedEarly) ?? 0, skip);
  const savedWindow = savedTiming.scheduled ? savedTiming
    : campaignScheduleTiming(savedHours, campaignEarlyMinutes(savedEarly) ?? 0, savedTiming.nextAt);
  const skippable = nextCampaignInterval(savedHours, campaignEarlyMinutes(savedEarly) ?? 0);
  const lastConfirmation = plan?.history?.find(event => event.kind === "campaign-state");
  const toggleSlots = (slots: number[]) => {
    const next = new Set(selectedSet);
    const remove = slots.every(slot => next.has(slot));
    for (const slot of slots) {
      if (remove) next.delete(slot);
      else next.add(slot);
    }
    setDraft([...next]);
  };

  async function save() {
    const finish = beginSave();
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      const result = await workspaceRequest<Plan>(path, { method: "PUT", body: JSON.stringify({ hours: selected, enabled, earlyMinutes }) });
      if (!result.schedule) throw new Error(result.detail ?? "Не удалось подтвердить сохранение расписания.");
      finish("sent");
      trackSupportAction("schedule-saved");
      setPlan(previous => ({ ...previous, schedule: result.schedule, updatedAt: result.updatedAt, earlyMinutes: result.earlyMinutes,
        enabled: result.enabled, earlyStart: result.earlyStart, scheduleDetail: result.scheduleDetail, skip: result.skip }));
      setCheck(value => value + 1);
      setDraft(undefined);
      setAutoDraft(undefined);
      setEarlyDraft(undefined);
      setFeedback(result.enabled ? "Расписание сохранено. Автоуправление включено. Фактическое состояние кампании появится после сверки с площадкой." :
        "Расписание сохранено. Автоуправление выключено.");
    } catch (reason) {
      finish("failed", "request");
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить расписание.");
    } finally { setBusy(false); }
  }

  async function changeSkip(from: number | null) {
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const result = await workspaceRequest<{ skip: CampaignScheduleSkip | null }>(path,
        { method: "PATCH", body: JSON.stringify({ skipFrom: from }) });
      setPlan(previous => previous && { ...previous, skip: result.skip });
      setFeedback(result.skip ? "Разовый пропуск сохранён." : "Разовый пропуск отменён.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось изменить разовый пропуск.");
    } finally {
      setCheck(value => value + 1);
      setBusy(false);
    }
  }

  return <section className="wb-planning">
    <h3>Когда заказывают</h3>
    <p className="card-sub">Все заказы товаров кампании, включая органические · Московское время</p>
    <p className="card-sub">{ozon ? "FBO — время создания отправления. FBS — время перехода в обработку."
      : "ВБ — время заказа из статистики магазина. Заказы учитываются без отмен."}</p>
    {plan?.from && <p className="card-sub">{plan.from} — {plan.to}
      {plan.products == null ? " · Состав кампании не подтверждён" : ` · Товаров в кампании ${plan.products}`}
    </p>}
    {!plan && !loadError && <p role="status">Загружаем заказы…</p>}
    {loadError && <p role="alert">{loadError}</p>}
    {plan?.detail && <p role="status">{plan.detail}</p>}
    {counts && plan?.stale && <p className="card-sub">{plan.savedWindow
      ? `Сохранённые заказы за ${plan.savedWindow.from} — ${plan.savedWindow.to}.`
      : "Показана последняя доступная выгрузка."}</p>}
    {plan?.nextOrdersAttemptAt && <p className="card-sub">Следующая загрузка заказов · {moscowDateTime.format(new Date(plan.nextOrdersAttemptAt))} МСК</p>}
    {counts && <HeatGrid label="Все заказы товаров кампании по часам" counts={counts}>
      {(cell, day, hour) => {
        const count = counts[cell] ?? 0;
        return <span key={cell} className="wb-heat-cell" data-has-orders={count > 0 || undefined} title={`${day} ${timeLabel(hour)} · ${count} шт. · ${hourEvidence(cell)}`}
          style={{ backgroundColor: count ? `rgba(25, 161, 105, ${0.40 + 0.48 * count / max})` : "#f1f6f3" }}>{count || null}</span>;
      }}
    </HeatGrid>}
    {counts && <details className="section-data-action">
      <summary>Сколько дней учтено для каждого часа</summary>
      <label>День недели <select value={selectedDay} onChange={event => setSelectedDay(Number(event.target.value))}>
        {days.map((day, index) => <option value={index} key={day}>{day}</option>)}
      </select></label>
      <ul>{dayHours.map((slot, hour) => <li key={slot}>{timeLabel(hour)} · {hourEvidence(slot)}</li>)}</ul>
    </details>}
    {!!plan?.missingHours && <p className="card-sub">Без указанного часа заказа · {plan.missingHours} шт.</p>}
    {plan && Object.hasOwn(plan, "schedule") && <>
      <h3>Расписание показов</h3>
      {plan.editable && copiedDraft && <div className="info-banner">
        <p>Есть черновик часов из истории товара · {copiedDraft.hours.length} ч.</p>
        <button type="button" className="btn btn-outline" onClick={() => {
          setDraft(copiedDraft.hours); setEarlyDraft(copiedDraft.earlyMinutes); setCopiedDraft(null);
          sessionStorage.removeItem(`campaign-draft:${storeId}:${campaignId}`);
        }}>Подставить часы в расписание</button>
      </div>}
      <p className="card-sub">{plan.canEnable
        ? "Московское время. Сервис запускает и приостанавливает кампанию по расписанию. Ручной запуск или пауза в Навигаторе выключает автоуправление."
        : "Московское время · Для этой кампании расписание сейчас доступно как план."}</p>
      <div className="campaign-schedule-status" data-enabled={Boolean(plan.enabled)}>
        <strong>{plan.enabled ? "Показы по времени включены" : "Автоуправление выключено"}</strong>
        {plan.scheduleDetail && <span>{plan.scheduleDetail}</span>}
        {plan.updatedAt && <small>Расписание сохранено · {moscowDateTime.format(new Date(plan.updatedAt))} МСК</small>}
      </div>
      {plan.lastCheckedAt && <p className="card-sub">Последняя сверка · {moscowDateTime.format(new Date(plan.lastCheckedAt))} МСК</p>}
      {plan.enabled && plan.nextCheckAt && <p className="card-sub">Следующая проверка · {moscowDateTime.format(new Date(plan.nextCheckAt))} МСК</p>}
      {plan.editable && <label className="wb-photo-check"><input type="checkbox" checked={enabled}
        disabled={busy || (!plan.canEnable && !enabled)} onChange={event => setAutoDraft(event.target.checked)} /> Автоматически запускать и приостанавливать кампанию</label>}
      {(plan.canEnable || earlyMinutes > 0) && <div className="campaign-start-option">
        <label className="wb-photo-check"><span>Время запуска</span>
          <select aria-label="Время запуска" value={earlyMinutes} disabled={busy || !plan.editable || !plan.canEnable}
            onChange={event => setEarlyDraft(Number(event.target.value))}>
            {startChoices.map(choice => <option key={choice.minutes} value={choice.minutes}>{choice.label}</option>)}
          </select>
        </label>
        <details className="campaign-start-help">
          <summary>Как работает ранний запуск</summary>
          <p>Для соседних часов 08:00–11:00 сервис запланирует один запуск в {exampleStart} МСК и одну паузу в 11:00. Между ними команды переключения не отправляются.</p>
        </details>
      </div>}
      {plan.editable && <div className="header-actions">
        <button type="button" className="btn btn-outline" onClick={() => setDraft(everyHour)}>Все часы</button>
        <button type="button" className="btn btn-outline" onClick={() => setDraft([])}>Очистить</button>
      </div>}
      <div className="header-actions" role="group" aria-label="Вид расписания">
        <button type="button" className="btn btn-outline" aria-pressed={!weekView} onClick={() => setWeekView(false)}>Один день</button>
        <button type="button" className="btn btn-outline" aria-pressed={weekView} onClick={() => setWeekView(true)}>Вся неделя</button>
      </div>
      {!weekView && <div className="campaign-day-editor">
        <div className="header-actions">
          <label className="form-field">День недели
            <select className="select" value={selectedDay} onChange={event => setSelectedDay(Number(event.target.value))}>
              {days.map((day, index) => <option key={day} value={index}>{day}</option>)}
            </select>
          </label>
          {plan.editable && <button type="button" className="btn btn-outline" disabled={busy}
            onClick={() => toggleSlots(dayHours)}>{dayHours.every(slot => selectedSet.has(slot)) ? "Очистить день" : "Выбрать весь день"}</button>}
        </div>
        <div className="campaign-day-hours" role="group" aria-label={days[selectedDay] + " · часы по Москве"}>
          {dayHours.map((slot, hour) => <button type="button" key={slot} className="btn btn-outline"
            aria-label={timeLabel(hour) + (counts ? ` · заказано ${counts[slot] ?? 0} шт. · ${hourEvidence(slot)}` : "")}
            aria-pressed={selectedSet.has(slot)} disabled={busy || !plan.editable} onClick={() => toggleSlots([slot])}>
            {timeLabel(hour)}{(counts?.[slot] ?? 0) > 0 && <small>{counts![slot]} шт.</small>}
          </button>)}
        </div>
        <div className="campaign-schedule-status" aria-live="polite">
          <strong>{days[selectedDay]} · интервалы по Москве</strong>
          {selected.length === 168 ? <span>Показы без плановой паузы</span>
            : !intervals.size ? <span>Часы в этот день не выбраны</span>
            : Array.from(intervals, ([from, until]) => <span key={from}>Запуск {moscowWeekHour.format(from)} · пауза {moscowWeekHour.format(until)}</span>)}
        </div>
      </div>}
      {weekView && <HeatGrid label={ozon ? "Дни и часы работы кампании Ozon" : "Дни и часы работы кампании ВБ"}
        onGroupToggle={plan.editable && !busy ? toggleSlots : undefined} selected={selectedSet} counts={counts}>
        {(cell, day, hour) => {
          const count = counts?.[cell] ?? 0;
          const isSelected = selectedSet.has(cell);
          const label = day + " " + timeLabel(hour) + (counts ? ", заказано " + count + " шт. · " + hourEvidence(cell) : "");
          return <button type="button" className="wb-heat-cell" key={cell} data-has-orders={count > 0 || undefined}
            aria-label={label} aria-pressed={isSelected} disabled={busy || !plan.editable} title={label}
            style={!isSelected && count ? { backgroundColor: `rgba(25, 161, 105, ${0.25 + 0.27 * count / max})` } : undefined}
            onClick={() => toggleSlots([cell])}>
            {count || (!counts && isSelected ? "✓" : null)}
          </button>;
        }}
      </HeatGrid>}
      {hasChanges && <div className="campaign-schedule-status" aria-label="Сохранённое расписание">
        <strong>Сейчас сохранено</strong>
        {!plan.enabled || !savedHours.length ? <span>Автоуправление выключено</span> : savedHours.length === 168
          ? <span>Показы все часы недели</span> : savedWindow.since !== null && <span>
            {moscowDateTime.format(savedWindow.since)} · пауза {moscowDateTime.format(savedWindow.nextAt)} МСК
          </span>}
      </div>}
      {!!selected.length && <div className="campaign-schedule-status" aria-label="Расчёт расписания">
        <strong>{enabled ? (hasChanges ? "После сохранения" : "Ближайший интервал по расписанию")
          : (hasChanges ? "После сохранения автоуправление будет выключено" : "Предпросмотр. Автоуправление выключено")}</strong>
        {selected.length === 168 ? <span>Показы все часы недели, без запланированной паузы.</span>
          : nextStart !== null && <span>{nextSchedule.scheduled ? "Текущий интервал с " : "Ближайший запуск "}
            {moscowDateTime.format(nextStart)} · пауза {moscowDateTime.format(nextWindow.nextAt)} МСК</span>}
      </div>}
      {!!selected.length && <details className="campaign-start-help">
        <summary>Проверить расписание на прошлой дате</summary>
        <p>Предпросмотр выбранных часов по Москве. Команды на площадку не отправляются.</p>
        <label>Дата для проверки<input type="date" value={historyDay}
          max={new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow",year:"numeric",month:"2-digit",day:"2-digit"}).format()}
          onChange={event => setHistoryDay(event.target.value)} /></label>
        {Number.isFinite(historyAnchor) && <div aria-live="polite">
          {selected.length === 168 ? <p>Показы без плановой паузы.</p> : historyWindows.size ? <ul>
            {Array.from(historyWindows, ([start, pause]) => <li key={start}>Запуск {moscowDateTime.format(start)} · пауза {moscowDateTime.format(pause)} МСК</li>)}
          </ul> : <p>По выбранным часам на эту дату нет интервалов.</p>}
        </div>}
      </details>}
      {skip && <div className="campaign-schedule-status">
        <strong>Разовый пропуск</strong>
        <span>{moscowDateTime.format(skip.from)} — {moscowDateTime.format(skip.until)} МСК</span>
        {hasChanges && <small>При сохранении нового расписания пропуск сбросится.</small>}
        {plan.editable && plan.canEnable && skip.from > Date.now() && <button type="button" className="btn btn-outline"
          disabled={busy || hasChanges} onClick={() => void changeSkip(null)}>Отменить пропуск</button>}
      </div>}
      {plan.editable && plan.canEnable && plan.enabled && !skip && !hasChanges && skippable && <details className="campaign-start-help">
        <summary>Пропустить ближайший запуск один раз</summary>
        <p>Кампания пропустит интервал {moscowDateTime.format(skippable.from)} — {moscowDateTime.format(skippable.until)} МСК.
          После этого снова действует сохранённое расписание.</p>
        <button type="button" className="btn btn-outline" disabled={busy}
          onClick={() => void changeSkip(skippable.from)}>Подтвердить пропуск</button>
      </details>}
      {hasChanges && !selected.length && <p className="card-sub">После сохранения у расписания не будет выбранных часов.</p>}
      {lastConfirmation && <p className="card-sub">Последнее подтверждённое состояние площадки · {moscowDateTime.format(new Date(lastConfirmation.at))} МСК. Подробности в журнале кампании.</p>}
      {feedback && <p className="campaign-schedule-feedback" role="status">{feedback}</p>}
      <div className="header-actions">
        {plan.editable && <button type="button" className="btn btn-primary" onClick={() => void save()}
          disabled={!hasChanges || busy || (enabled && (!selected.length || !plan.canEnable))}>Сохранить расписание</button>}
        <span className="card-sub">Выбрано {selected.length} ч. из 168</span>
        {counts && <span className="card-sub">
          В выбранные часы · {selected.reduce((sum, cell) => sum + (counts[cell] ?? 0), 0)} из {counts.reduce((sum, value) => sum + value, 0)} заказано, шт.
        </span>}
      </div>
    </>}
    {plan?.history && <>
      <ScheduleWindows events={plan.history} currentIssue={plan.scheduleDetail} nextCheckAt={plan.enabled ? plan.nextCheckAt : null} />
      <MarketplaceActivity events={plan.history} />
      {comparison && <CampaignChangeComparison history={plan.history} data={comparison} shop={shop} conflicts={conflicts} />}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function HeatGrid({ label, children, onGroupToggle, selected, counts }: {
  label: string; children: (cell: number, day: string, hour: number) => React.ReactNode;
  onGroupToggle?: (slots: number[]) => void; selected?: ReadonlySet<number>; counts?: number[];
}) {
  const group = (key: string | number, title: string, slots: number[]) => onGroupToggle
    ? <button key={key} type="button" className="wb-heat-heading wb-heat-group" title={title} aria-label={title}
        aria-pressed={slots.every(slot => selected?.has(slot))} onClick={() => onGroupToggle(slots)}>{key}</button>
    : <strong key={key} className="wb-heat-heading">{key}</strong>;
  return <div className="wb-heat-scroll" role="region" aria-label={label} tabIndex={0}>
    <div className="wb-heat-grid">
      <span aria-hidden="true" />{hours.map(hour => group(hour, `Все дни в ${timeLabel(hour)}`, days.map((_, day) => day * 24 + hour)))}
      {days.flatMap((day, index) => [
        group(day, `Все часы · ${day}`, hours.map(hour => index * 24 + hour)),
        ...hours.map(hour => children(index * 24 + hour, day, hour)),
      ])}
      {counts && <>
        <strong className="wb-heat-total" title="Сумма заказов по всем дням для каждого часа">Итого</strong>
        {hours.map(hour => {
          const total = days.reduce((sum, _, day) => sum + (counts[day * 24 + hour] ?? 0), 0);
          return <span key={"total-" + hour} className="wb-heat-total"
            title={timeLabel(hour) + " · всего " + total + " шт."}>{total}</span>;
        })}
      </>}
    </div>
  </div>;
}
