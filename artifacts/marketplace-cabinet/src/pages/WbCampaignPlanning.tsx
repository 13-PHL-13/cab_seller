import { useEffect, useId, useState } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";
import { trackSupportAction, useSupportOperation } from "@/lib/support-engagement";
import { calendarDays, completeSum, money, quantity, moscowDate } from "@/lib/dashboard-model";
import MarketplaceActivity, { ScheduleWindows, type MarketplaceActivityEvent } from "./MarketplaceActivity";
import CampaignScheduleTemplates from "./CampaignScheduleTemplates";
import { useSavedReport } from "@/lib/use-saved-report";
import DashboardChart from "@/components/DashboardChart";
import { campaignEarlyMinutes, campaignScheduleTiming, campaignTimingWithSkip, nextCampaignInterval,
  type CampaignScheduleSkip } from "../../../api-server/src/lib/campaign-schedule-timing";
import "./wb-tools.css";

type Plan = { from?: string; to?: string; schedule?: number[] | null; hours?: number[]; updatedAt?: string | null;
  skip?: CampaignScheduleSkip | null;
  enabled?: boolean; earlyMinutes?: number; earlyStart?: boolean; canEnable?: boolean; history?: MarketplaceActivityEvent[]; scheduleDetail?: string | null; lastCheckedAt?: string; nextCheckAt?: string;
  stale?: boolean; pending?: boolean; detail?: string; missingHours?: number; editable?: boolean; products?: number | null;
  nextOrdersAttemptAt?: string; savedWindow?: { from: string; to: string }; daysWithOrders?: number[]; coveredDays?: number[] | null;
  items?: Array<{ id: string; title: string; sellerSku?: string }> };
const days = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const weekdayLabels = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
const hours = Array.from({ length: 24 }, (_, index) => index);
const everyHour = Array.from({ length: 168 }, (_, index) => index);
const timeLabel = (hour: number) => String(hour).padStart(2, "0") + ":00";
const startChoices = [{ minutes: 0, label: "По расписанию", example: "08:00" }, { minutes: 15, label: "За 15 минут", example: "07:45" },
  { minutes: 30, label: "За 30 минут", example: "07:30" }, { minutes: 45, label: "За 45 минут", example: "07:15" }];
const moscowDateTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Moscow" });
type PlanningMetric = "orders" | "views" | "carts";
const metricLabel = { orders:"Заказы", views:"Переходы в карточку", carts:"Добавления в корзину" };
type DailyFunnel = { from?: string; to?: string; selected?: number; waiting?: boolean; pending?: boolean; detail?: string; nextAttemptAt?: string; errors?: string[];
  rows?: Array<{ id: number; date: string; views: number; carts: number }> };
const dailyFunnelLoading = (report: DailyFunnel) => Boolean(report.waiting || report.pending);

const orderTotals = (counts: number[]) => ({
  byHour: hours.map(hour => days.reduce((sum, _, day) => sum + (counts[day * 24 + hour] ?? 0), 0)),
  byDay: days.map((_, day) => hours.reduce((sum, hour) => sum + (counts[day * 24 + hour] ?? 0), 0)),
});

function PlanningChart({ title, labels, values }: { title: string; labels: string[]; values: Array<number | null> }) {
  return <div className="prototype-dashboard campaign-planning-chart">
    <h4>{title}</h4>
    <DashboardChart title={title} dates={labels} categoryLabels={labels} metricOnly bar
      series={[{ key:"total", label:title, color:"#227c70", values }]} />
  </div>;
}

function MetricSelector({ metric, onChange, label }: {
  metric: PlanningMetric; onChange: (metric: PlanningMetric) => void; label: string;
}) {
  const name = useId();
  return <fieldset className="campaign-metric-options">
    <legend>{label}</legend>
    {Object.entries(metricLabel).map(([value, title]) => <label key={value}>
      <input type="radio" name={name} value={value} checked={metric === value}
        onChange={() => onChange(value as PlanningMetric)} />
      {title}
    </label>)}
  </fieldset>;
}

function dailyActivityValues(data: DailyFunnel | undefined, metric: "views" | "carts") {
  const dates = data?.from && data.to ? calendarDays(data.from, data.to) : [];
  const values = dates.map(date => {
    const rows = data?.rows?.filter(row => row.date === date) ?? [];
    return rows.length && rows.length === data?.selected ? completeSum(rows.map(row => row[metric])) : null;
  });
  return { dates, values, weekdays: weekdayLabels.map((_, day) => completeSum(dates.flatMap((date, index) =>
    (new Date(date).getUTCDay() + 6) % 7 === day && values[index] != null ? [values[index]!] : []))) };
}

function DailyActivity({ metric, report }: {
  metric: "views" | "carts"; report: ReturnType<typeof useSavedReport<DailyFunnel>>;
}) {
  const data = report?.data;
  const { dates, values, weekdays } = dailyActivityValues(data, metric);
  const known = values.filter((value): value is number => value !== null);
  const waiting = data && dailyFunnelLoading(data);
  const retryAt = Date.parse(data?.nextAttemptAt ?? "");
  const retry = Number.isFinite(retryAt) ? ` Следующая попытка · ${moscowDateTime.format(retryAt)} МСК.` : "";
  return <div className="prototype-dashboard campaign-daily-activity">
    <p className="card-sub">ВБ передаёт этот показатель по дням, включая органический трафик. Почасовая разбивка доступна для заказов.</p>
    {report?.error && <p role="alert">{report.error}</p>}
    {!report?.data && !report?.error && <p role="status">Загружаем дневную статистику ВБ…</p>}
    {waiting && <p role="status">{known.length ? "Загрузка продолжается. Показаны подтверждённые дни." :
      data.detail ?? "Дневная статистика выбранных товаров ожидает загрузки."}{retry}</p>}
    {data?.errors?.map(message => <p className="card-sub" key={message}>{message}</p>)}
    {known.length ? <><p>{metricLabel[metric]} · <strong>{quantity(known.reduce((sum, value) => sum + value, 0))}</strong>
      {" · " + data!.from + " — " + data!.to + " · " + known.length + " из " + dates.length + " дн."}</p>
      <HeatGrid label={metricLabel[metric] + " · покрытие по дням"} dayTotals={weekdays}>
        {(cell, day, hour) => <span key={cell} className="wb-heat-cell wb-heat-unavailable"
          title={day + " " + timeLabel(hour) + " · ВБ не передаёт данные за час"}>—</span>}
      </HeatGrid>
        <DashboardChart title={metricLabel[metric] + " по дням · ВБ"} dates={dates} metricOnly bar
          series={[{ key:metric,label:metricLabel[metric],color:"#227c70",values }]} /></> :
      data && !waiting && <p>По этому набору товаров пока нет подтверждённых дней.</p>}
  </div>;
}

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
  const [ordersScope, setOrdersScope] = useState("");
  const [productDraft, setProductDraft] = useState<string[]>();
  const [included, setIncluded] = useState<string[]>();
  const [historyMetric, setHistoryMetric] = useState<PlanningMetric>("orders");
  const [scheduleMetric, setScheduleMetric] = useState<PlanningMetric>("orders");
  const [draft, setDraft] = useState<number[]>();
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
  const [selectedDay, setSelectedDay] = useState(0);
  const [historyDay, setHistoryDay] = useState("");
  const beginSave = useSupportOperation("ad-schedule");
  const productQuery = included?.length ? "&" + new URLSearchParams({ products:included.join(",") }) : "";
  const daily = useSavedReport<DailyFunnel>(!ozon && (historyMetric !== "orders" || scheduleMetric !== "orders")
    ? path + productQuery + "&analytics=1" : "", dailyFunnelLoading);
  useEffect(() => {
    const refresh = () => setCheck(value => value + 1);
    window.addEventListener("navigator:campaign-changed", refresh);
    return () => window.removeEventListener("navigator:campaign-changed", refresh);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const result = await workspaceRequest<Plan>(path + productQuery, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setPlan(result);
        setOrdersScope(productQuery);
        setLoadError("");
      } catch (reason) {
        if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : "Данные кампании недоступны.");
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 45_000);
      }
    };
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path, check, productQuery]);
  const counts = ordersScope === productQuery ? plan?.hours : undefined;
  const totals = counts ? orderTotals(counts) : undefined;
  const scheduleWeekdays = scheduleMetric === "orders" ? totals?.byDay.map((value, day) =>
    value === 0 && plan?.coveredDays && !plan.coveredDays.slice(day * 24, (day + 1) * 24).some(Boolean) ? null : value)
    : dailyActivityValues(daily?.data, scheduleMetric).weekdays;
  const hourEvidence = (slot: number) => {
    const coverage = plan?.coveredDays?.[slot];
    const ordered = plan?.daysWithOrders?.[slot];
    return coverage == null ? 'Покрытие не подтверждено' : `История ${coverage} дн. · с заказами ${ordered ?? 0}${coverage < 3 ? ' · мало наблюдений' : ''}`;
  };
  const max = Math.max(1, ...counts ?? []);
  const selected = draft ?? plan?.schedule ?? [];
  const enabled = plan?.enabled ?? false;
  const earlyMinutes = earlyDraft ?? plan?.earlyMinutes ?? (plan?.earlyStart ? 15 : 0);
  const exampleStart = startChoices.find(choice => choice.minutes === earlyMinutes)?.example ?? "08:00";
  const selectedSet = new Set(selected);
  const dayHours = hours.map(hour => hour + selectedDay * 24);
  const hasChanges = !!draft || earlyDraft !== undefined;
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

  async function save(nextEnabled: boolean, stopOnly = false) {
    if (busy) return;
    const finish = beginSave();
    setBusy(true);
    setFeedback("");
    setError("");
    try {
      const result = await workspaceRequest<Plan>(path, { method: "PUT", body: JSON.stringify({
        hours: stopOnly ? savedHours : selected, enabled: nextEnabled, earlyMinutes: stopOnly ? savedEarly : earlyMinutes,
      }) });
      if (!result.schedule) throw new Error(result.detail ?? "Не удалось подтвердить сохранение расписания.");
      finish("sent");
      trackSupportAction("schedule-saved");
      setPlan(previous => ({ ...previous, schedule: result.schedule, updatedAt: result.updatedAt, earlyMinutes: result.earlyMinutes,
        enabled: result.enabled, earlyStart: result.earlyStart, scheduleDetail: result.scheduleDetail, skip: result.skip }));
      setCheck(value => value + 1);
      if (!stopOnly) { setDraft(undefined); setEarlyDraft(undefined); }
      setFeedback(result.enabled ? "Расписание сохранено. Автоуправление включено. Фактическое состояние кампании появится после сверки с площадкой." :
        "Расписание сохранено. Автоуправление выключено.");
      window.dispatchEvent(new Event("navigator:campaign-changed"));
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
    <p className="card-sub">{included?.length ? "Выбранные товары · " + included.length : "Все товары кампании"} · Московское время</p>
    {Boolean(plan?.items?.length) && <details className="section-data-action campaign-product-filter">
      <summary><strong>Выбрать товары для статистики</strong>
        <span>{included?.length ? included.length + ' из ' + plan!.items!.length : 'Все ' + plan!.items!.length}</span></summary>
      <div className="campaign-product-filter-actions">
        <button type="button" className="btn btn-outline" onClick={() => setProductDraft(plan!.items!.map(card => card.id))}>Выбрать все</button>
        <button type="button" className="btn btn-outline" onClick={() => setProductDraft([])}>Снять выбор</button>
      </div>
      <ul>{plan!.items!.map(item => {
        const ids = productDraft ?? included ?? plan!.items!.map(card => card.id);
        return <li key={item.id}><label><input type="checkbox" checked={ids.includes(item.id)} onChange={event =>
          setProductDraft(event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))} />
          {item.title}{item.sellerSku && item.sellerSku !== item.title ? " · " + item.sellerSku : ""}</label></li>;
      })}</ul>
      <div className="header-actions">
        <button type="button" className="btn btn-outline" onClick={() => { setProductDraft(undefined); setIncluded(undefined); }}>Показать все товары</button>
        <button type="button" className="btn btn-primary" disabled={!productDraft?.length} onClick={() => {
          setIncluded(productDraft?.length === plan?.items?.length ? undefined : productDraft); setProductDraft(undefined);
        }}>Применить выбор</button>
      </div>
    </details>}
    {!ozon && <MetricSelector metric={historyMetric} onChange={setHistoryMetric} label="Показатель истории товаров" />}
    {historyMetric === "orders" && <>
    <p className="card-sub">Учитываются все заказы выбранных товаров, включая заказы без рекламы. {ozon
      ? "FBO — время создания отправления. FBS — время перехода в обработку."
      : "Время заказа берём из статистики ВБ. Отмены исключены."}</p>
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
    {ordersScope !== productQuery && !loadError && <p role="status">Уточняем заказы выбранных товаров…</p>}
    </>}
    {historyMetric !== "orders" && <DailyActivity metric={historyMetric} report={daily} />}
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
        <strong>{plan.enabled ? "Показы по расписанию запущены" : "Показы по расписанию остановлены"}</strong>
        {plan.scheduleDetail && <span>{plan.scheduleDetail}</span>}
        {plan.updatedAt && <small>Расписание сохранено · {moscowDateTime.format(new Date(plan.updatedAt))} МСК</small>}
      </div>
      {plan.lastCheckedAt && <p className="card-sub">Последняя сверка · {moscowDateTime.format(new Date(plan.lastCheckedAt))} МСК</p>}
      {plan.enabled && plan.nextCheckAt && <p className="card-sub">Следующая проверка · {moscowDateTime.format(new Date(plan.nextCheckAt))} МСК</p>}
      {plan.editable && <CampaignScheduleTemplates exclude={{ storeId, id:campaignId }} onCopy={copied => {
        setDraft(copied.hours); setEarlyDraft(copied.earlyMinutes);
      }} />}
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
      {!ozon && <MetricSelector metric={scheduleMetric} onChange={setScheduleMetric} label="Показатель для расписания" />}
      {scheduleMetric !== "orders" && <p className="card-sub">
        ВБ передаёт {metricLabel[scheduleMetric].toLocaleLowerCase('ru')} по дням. Суммы видны справа, часы можно выбрать вручную.
        {daily?.error ? ' ' + daily.error : daily?.data?.pending || daily?.data?.waiting ? ' Дневные данные догружаются.' : ''}
      </p>}
      {scheduleMetric === "orders" && totals && !plan.coveredDays &&
        <p className="card-sub">Итоги по доступным заказам. Полное покрытие периода пока не подтверждено.</p>}
      <HeatGrid label={ozon ? "Дни и часы работы кампании Ozon" : "Дни и часы работы кампании ВБ"}
        onGroupToggle={plan.editable && !busy ? toggleSlots : undefined} selected={selectedSet}
        counts={scheduleMetric === "orders" ? counts : undefined} dayTotals={scheduleWeekdays}>
        {(cell, day, hour) => {
          const hourly = scheduleMetric === "orders" ? counts : undefined;
          const count = hourly?.[cell] ?? 0;
          const isSelected = selectedSet.has(cell);
          const label = day + " " + timeLabel(hour) + (hourly ? ", заказано " + count + " шт. · " + hourEvidence(cell)
            : scheduleMetric !== "orders" ? " · данные за час недоступны" : "");
          return <button type="button" className="wb-heat-cell" key={cell} data-has-orders={count > 0 || undefined}
            aria-label={label} aria-pressed={isSelected} disabled={busy || !plan.editable} title={label}
            style={!isSelected && count ? { backgroundColor: `rgba(25, 161, 105, ${0.25 + 0.27 * count / max})` } : undefined}
            onClick={() => toggleSlots([cell])}>
            {count || (!hourly && isSelected ? "✓" : scheduleMetric !== "orders" ? "—" : null)}
          </button>;
        }}
      </HeatGrid>
      {scheduleMetric === "orders" && totals && <PlanningChart title="Заказы по часам, МСК" labels={hours.map(timeLabel)} values={totals.byHour} />}
      {hasChanges && <div className="campaign-schedule-status" aria-label="Сохранённое расписание">
        <strong>Сейчас сохранено</strong>
        {!plan.enabled || !savedHours.length ? <span>Автоуправление выключено</span> : savedHours.length === 168
          ? <span>Показы все часы недели</span> : savedWindow.since !== null && <span>
            {moscowDateTime.format(savedWindow.since)} · пауза {moscowDateTime.format(savedWindow.nextAt)} МСК
          </span>}
      </div>}
      {!!selected.length && <div className="campaign-schedule-status" aria-label="Расчёт расписания">
        <strong>{enabled ? (hasChanges ? "После сохранения изменений" : "Ближайший интервал по расписанию")
          : "Предпросмотр запуска по расписанию"}</strong>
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
        {plan.editable && (enabled
          ? <button type="button" className="btn btn-primary campaign-schedule-stop" disabled={busy} onClick={() => void save(false,true)}>Остановить показы по расписанию</button>
          : <button type="button" className="btn btn-primary" disabled={busy || !selected.length || !plan.canEnable} onClick={() => void save(true)}>Запустить показы по расписанию</button>)}
        {plan.editable && hasChanges && <button type="button" className="btn btn-outline"
          disabled={busy || enabled && (!selected.length || !plan.canEnable)} onClick={() => void save(enabled)}>
          {enabled ? "Сохранить изменения" : "Сохранить часы без запуска"}</button>}
        {enabled && <small className="card-sub">Остановка расписания отключит автоматические переключения. Паузу кампании можно поставить отдельно.</small>}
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

function HeatGrid({ label, children, onGroupToggle, selected, counts, dayTotals }: {
  label: string; children: (cell: number, day: string, hour: number) => React.ReactNode;
  onGroupToggle?: (slots: number[]) => void; selected?: ReadonlySet<number>; counts?: number[]; dayTotals?: Array<number | null>;
}) {
  const group = (key: string | number, title: string, slots: number[]) => onGroupToggle
    ? <button key={key} type="button" className="wb-heat-heading wb-heat-group" title={title} aria-label={title}
        aria-pressed={slots.every(slot => selected?.has(slot))} onClick={() => onGroupToggle(slots)}>{key}</button>
    : <strong key={key} className="wb-heat-heading">{key}</strong>;
  const { byHour, byDay } = counts ? orderTotals(counts) : { byHour: [], byDay: [] };
  const daily = dayTotals ?? (counts ? byDay : undefined);
  const dayMax = Math.max(1, ...(daily ?? []).map(value => value ?? 0));
  const bar = (total: number, max: number, key: string, title: string) => <span key={key} className="wb-heat-total-bar"
    aria-label={title + " · " + total + " шт."} title={title + " · " + total + " шт."}>
    <strong>{total}</strong><i aria-hidden="true" style={{ height: Math.round(total / Math.max(1,max) * 20) + "px" }} />
  </span>;
  return <div className="wb-heat-scroll" role="region" aria-label={label} tabIndex={0}>
    <div className={"wb-heat-grid" + (daily ? " has-totals" : "")}>
      <span aria-hidden="true" />{hours.map(hour => group(hour, `Все дни в ${timeLabel(hour)}`, days.map((_, day) => day * 24 + hour)))}
      {daily && <strong className="wb-heat-total">За день</strong>}
      {days.flatMap((day, index) => [
        group(day, `Все часы · ${day}`, hours.map(hour => index * 24 + hour)),
        ...hours.map(hour => children(index * 24 + hour, day, hour)),
        ...(daily ? [<span key={"day-" + index} className="wb-heat-day-total"
          title={day + " · " + (daily[index] == null ? "данные недоступны" : quantity(daily[index]!))}>
          <strong>{daily[index] == null ? "—" : quantity(daily[index]!)}</strong>
          <i aria-hidden="true" style={{ width: ((daily[index] ?? 0) / dayMax * 100) + "%" }} />
        </span>] : []),
      ])}
      {counts && <>
        <strong className="wb-heat-total" title="Сумма заказов по всем дням для каждого часа">Итого</strong>
        {hours.map(hour => bar(byHour[hour]!, Math.max(...byHour), "hour-" + hour, timeLabel(hour) + " · сумма за все дни"))}
        <strong className="wb-heat-total" title="За всю неделю">{byDay.reduce((sum, value) => sum + value, 0)}</strong>
      </>}
    </div>
  </div>;
}
