import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { chartNumber, placeValueLabels } from "./chart-value-labels";
import { OrderEventList, type EventScope, useOrderEvents } from "./OrderEvents";
import {
  change,
  money,
  quantity,
  type DashboardPoint,
  type DashboardMetric,
} from "@/lib/dashboard-model";
export interface ChartSeries {
  key: string;
  label: string;
  color: string;
  values: Array<number | null>;
  previous?: boolean;
  dash?: string;
}
const short = (n: number) =>
  n >= 1000
    ? (n / 1000).toLocaleString("ru-RU", { maximumFractionDigits: 1 }) + " тыс."
    : quantity(n);
export function Change({
  value,
  previous,
  inverse = false,
  title,
}: {
  value: number | null;
  previous: number | null;
  inverse?: boolean;
  title?:string;
}) {
  const delta = change(value, previous);
  return (
    <span
      title={title}
      className={
        "metric-change " +
        (delta === null || delta === 0
          ? "neutral"
          : delta > 0 !== inverse
            ? "positive"
            : "negative")
      }
    >
      {delta === null
        ? "Сравнение недоступно"
        : (delta > 0 ? "+" : "") +
          delta.toLocaleString("ru-RU", { maximumFractionDigits: 1 }) +
          "%"}
    </span>
  );
}
export default function DashboardChart({
  title,
  dates,
  series,
  current,
  previous,
  bar = false,
  unit = "count",
  height,
  categoryLabels,
  metricOnly = false,
  metricNotes,
  currentDay,
  dayReportHref,
  priorDayComparable,
  priorToRange,
  emptyMessage,
  orderEventScope,
}: {
  title: string;
  dates: string[];
  series: ChartSeries[];
  current?: DashboardPoint[];
  previous?: DashboardPoint[];
  bar?: boolean;
  unit?: "count" | "money" | "percent";
  height?: number;
  categoryLabels?: string[];
  metricOnly?: boolean;
  metricNotes?: Array<string | null>;
  currentDay?: string;
  dayReportHref?: (date: string) => string;
  priorDayComparable?: (metric: DashboardMetric, index: number) => boolean;
  priorToRange?: DashboardPoint;
  emptyMessage?: string;
  orderEventScope?: EventScope & { source: "sales" | "dashboard" };
}) {
  const container = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(800),
    [selected, setActive] = useState<number | null>(null),
    hits = useRef<Array<SVGGElement | null>>([]);
  const active = selected !== null && selected < dates.length ? selected : null;
  const [showEvents, setShowEvents] = useState(false);
  const { events: orderEvents, status: orderEventsStatus } = useOrderEvents(orderEventScope, orderEventScope?.source ?? "dashboard", showEvents);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.max(1, Math.floor(entry.contentRect.width))),
    );
    if (container.current) observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const compact = width < 520;
  const W = width,
    H = height ?? (bar ? 146 : 138),
    left = compact ? 42 : 62,
    right = compact ? 12 : 18,
    top = bar ? 25 : 16,
    bottom = H - 34,
    step = Math.max(1, W - left - right) / Math.max(1, dates.length),
    x = (i: number) => left + (i + 0.5) * step;
  const lastDate = dates.length - 1;
  const [tabDate, setTabDate] = useState(0);
  const selectDate = (index: number) => {
    setTabDate(index);
    setActive(index);
  };
  const dateSpacing = Math.max(1, Math.ceil((categoryLabels ? 64 : 37) / step));
  const all = series
      .flatMap((s) => s.values)
      .filter((v): v is number => v !== null && Number.isFinite(v)),
    hasNegative = all.some(value => value < 0),
    peak = Math.max(1, ...all.map(value => Math.abs(value))),
    upper = peak * 1.12,
    power = 10 ** Math.floor(Math.log10(upper / 4)),
    tick =
      ([1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5, 6, 8, 10].find(
        (n) => n * power >= upper / 4,
      ) ?? 10) * power,
    max = (metricOnly && unit === "count" ? Math.ceil(tick) : tick) * 4,
    min = hasNegative ? -max : 0,
    tickAt = (k: number) => min + ((max - min) * k) / 4,
    y = (n: number) => bottom - ((n - min) / (max - min)) * (bottom - top),
    divisor =
      unit === "money"
        ? max >= 1000000
          ? 1000000
          : max >= 1000
            ? 1000
            : 1
        : 1;
  const dateLabel = (date: string, full = false) =>
    new Date(date + "T12:00:00Z").toLocaleDateString("ru-RU", {
      day: full ? "numeric" : "2-digit",
      month: full ? "long" : "2-digit",
    });
  const slotLabel = (index: number, full = false) => categoryLabels?.[index] ?? dateLabel(dates[index], full);
  const axisLabel = (index: number) => {
    const name = slotLabel(index);
    const maxChars = Math.max(4, Math.floor(step * dateSpacing / 7));
    return categoryLabels && name.length > maxChars ? name.slice(0, maxChars - 1) + "…" : name;
  };
  const formatPercent = (value: number) => chartNumber(value) + "%";
  const metricValue = (value: number | null) => unit === "money" ? money(value)
    : unit === "percent" && value !== null ? formatPercent(value) : quantity(value);
  const currentDayIndex = currentDay ? dates.indexOf(currentDay) : -1;
  const currentDayStatus = currentDayIndex < 0 ? null : series.some(item => !item.previous && item.values[currentDayIndex] != null)
    ? "Сегодня · день ещё идёт" : "Сегодня · ожидаем данные";
  const valueLabels = placeValueLabels(series.flatMap((line, lineIndex) => {
    const last = line.values.findLastIndex(value => value !== null && Number.isFinite(value));
    const peak = line.values.reduce<number>((max, value) => value === null ? max : Math.max(max, value), -Infinity);
    return line.values.flatMap((value, index) => value === null || !Number.isFinite(value) ? [] : [{
      key: lineIndex + ":" + index,
      x: x(index), y: Math.max(11, y(value) - 8),
      text: unit === "money"
        ? metricOnly ? chartNumber(value, compact) + " ₽" : chartNumber(value / divisor)
        : unit === "percent" ? formatPercent(value) : chartNumber(value, compact),
      priority: (line.previous ? -10 : 0) + (index === last ? 4 : value === peak ? 3 : 0),
      color: line.previous ? "#596a62" : "#18312b",
    }]);
  }), left - (metricOnly && unit === "money" ? 11 : 7), W - 2);
  function segments(values: Array<number | null>) {
    const parts: Array<Array<[number, number]>> = [];
    let part: Array<[number, number]> = [];
    values.forEach((v, i) => {
      if (v === null) {
        if (part.length) parts.push(part);
        part = [];
      } else part.push([x(i), y(v)]);
    });
    if (part.length) parts.push(part);
    return parts;
  }
  const rows = title.includes("Воронка")
    ? [
        ["views", "Перешли в карточку"],
        ["carts", "Добавили в корзину"],
        ["orders", "Заказали"],
        ["bought", "Выкупили"],
      ]
    : title.includes("Выкуп")
      ? [
          ["bought", "Выкуплено"],
          ["boughtAmount", "Сумма"],
          ["margin", "Маржа"],
        ]
      : [
          ["orders", "Заказано"],
          ["orderAmount", "Сумма"],
          ["margin", "Маржа"],
        ];
  return (
    <div
      className="dashboard-chart"
    >
      {currentDayStatus && <p className="chart-day-status card-sub">{currentDayStatus} · МСК</p>}
      {orderEventScope && <label className="chart-day-status card-sub">
        <input type="checkbox" checked={showEvents} onChange={event => setShowEvents(event.target.checked)} /> Показать события
      </label>}
      {showEvents && orderEventsStatus && <p className="chart-day-status card-sub" role="status">{orderEventsStatus}</p>}
      <div className="plot" ref={container}>
        <svg
          className="time-chart"
          data-chart-unit={unit}
          viewBox={`0 0 ${W} ${H}`}
          role="group"
          aria-label={title}
          onPointerLeave={(event) => {
            if (!dayReportHref && event.pointerType !== "touch") setActive(null);
          }}
          onPointerCancel={() => setActive(null)}
        >
          <title>{title}</title>
          {unit === "money" && (
            <text x={left} y={12} className="chart-axis-unit">
              {divisor === 1000000
                ? "млн ₽"
                : divisor === 1000
                  ? "тыс. ₽"
                  : "₽"}
            </text>
          )}
          {[0, 1, 2, 3, 4].map((k) => (
            <g key={k}>
              <line
                x1={left}
                x2={W - right}
                y1={y(tickAt(k))}
                y2={y(tickAt(k))}
                className="grid-line"
              />
              <text
                x={left - 10}
                y={y(tickAt(k)) + 4}
                textAnchor="end"
                className="axis-label"
                opacity={all.length ? 1 : 0}
              >
                {unit === "money"
                  ? (tickAt(k) / divisor).toLocaleString("ru-RU", {
                      maximumFractionDigits: 2,
                    })
                  : unit === "percent" ? formatPercent(tickAt(k)) : short(tickAt(k))}
              </text>
            </g>
          ))}
          {currentDayStatus?.includes("ожидаем") && <rect x={left + currentDayIndex * step} y={top}
            width={step} height={bottom - top} fill="#d8ad56" opacity=".14" aria-hidden="true" />}
          {dates.map((date, i) => (
            <g key={date}>
              <line
                x1={x(i)}
                x2={x(i)}
                y1={top}
                y2={bottom}
                className="vertical-grid"
              />
              {(i === lastDate || i % dateSpacing === 0 && lastDate - i >= dateSpacing) && <text
                x={x(i)}
                y={H - 11}
                textAnchor="middle"
                className="date-label"
              >
                {axisLabel(i)}
              </text>}
            </g>
          ))}
          {(bar
            ? series
            : [...series].sort(
                (a, b) => Number(!!b.previous) - Number(!!a.previous),
              )
          ).map((s, index) => (
            <g key={`${s.key}-${index}`}>
              {bar && index === 0 ? (
                s.values.map((v, i) =>
                  v === null ? null : (
                    <g key={i}>
                      <rect
                        x={x(i) - step * 0.3}
                        y={Math.min(y(0), y(v))}
                        width={step * 0.6}
                        height={Math.abs(y(0) - y(v))}
                        rx={Math.min(8, step * 0.25)}
                        fill={s.color}
                      />
                    </g>
                  ),
                )
              ) : (
                <>
                  {segments(s.values).map((points, i) => (
                    <polyline
                      key={i}
                      points={points.map((p) => p.join(",")).join(" ")}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={s.previous ? 1.8 : 2.6}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      strokeDasharray={
                        s.dash ?? (s.previous ? "6 5" : undefined)
                      }
                    />
                  ))}
                  {s.values.map((v, i) =>
                    v === null ? null : (
                      <circle
                        key={i}
                        cx={x(i)}
                        cy={y(v)}
                        r={s.previous ? 2.6 : 3.4}
                        fill="white"
                        stroke={s.color}
                        strokeWidth={1.7}
                      />
                    ),
                  )}
                </>
              )}
            </g>
          ))}
          {valueLabels.map(item => <text key={item.key} x={item.x} y={item.y}
            fill={item.color} textAnchor="middle" className="chart-value-label" aria-hidden="true">{item.text}</text>)}
          {dates.map((date, index) => orderEvents.has(date) && <circle key={date}
            cx={x(index)} cy={bottom + 7} r={2.8} fill="#9a641d" aria-hidden="true" />)}
          {!all.length && (
            <text
              x={W / 2}
              y={H / 2}
              textAnchor="middle"
              className="no-chart-data"
            >
              {emptyMessage ?? "Показатели пока недоступны"}
            </text>
          )}
          {dates.map((date, i) => (
            <g
              key={date}
              ref={(el) => {
                hits.current[i] = el;
              }}
              className={"chart-date-hit " + (active === i ? "is-active" : "")}
              tabIndex={i === Math.min(tabDate, lastDate) ? 0 : -1}
              role="button"
              aria-expanded={active === i}
              aria-label={slotLabel(i) + (i === currentDayIndex && currentDayStatus ? " · " + currentDayStatus : "")
                + (orderEvents.has(date) ? " · есть события" : "")
                + (metricOnly ? ": показать показатели" : ": показать все показатели")}
              onPointerEnter={event => { if (event.pointerType !== "touch") selectDate(i); }}
              onClick={() => selectDate(i)}
              onFocus={() => selectDate(i)}
              onBlur={() => { if (!dayReportHref) setActive(null); }}
              onKeyDown={(e) => {
                let next: number | null = null;
                if (e.key === "ArrowLeft" || e.key === "ArrowUp") next = Math.max(0, i - 1);
                if (e.key === "ArrowRight" || e.key === "ArrowDown") next = Math.min(lastDate, i + 1);
                if (e.key === "Home") next = 0;
                if (e.key === "End") next = lastDate;
                if (next !== null) {
                  e.preventDefault();
                  hits.current[next]?.focus();
                }
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  selectDate(i);
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setActive(null);
                }
              }}
            >
              <rect
                x={left + i * step}
                y={top}
                width={step}
                height={H - top - 3}
                fill="transparent"
              />
              <line
                className="chart-hover-guide"
                x1={x(i)}
                x2={x(i)}
                y1={top}
                y2={bottom}
              />
            </g>
          ))}
        </svg>
      </div>
      {compact && !categoryLabels && dates.length > 0 && <label className="chart-date-select">
        <span>Дата графика</span>
        <select value={active ?? ""} onChange={event => {
          if (event.target.value === "") setActive(null);
          else selectDate(Number(event.target.value));
        }}
          onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setActive(null); } }}>
          <option value="">Выберите дату</option>
          {dates.map((date, index) => <option key={date} value={index}>{slotLabel(index, true)}</option>)}
        </select>
      </label>}
      <div
        data-chart-kind={metricOnly ? "metric" : title.includes("Воронка") ? "funnel" : "commerce"}
        className={"chart-detail-dock " + (active !== null ? "is-open" : "")}
      >
        {active === null ? (
          <p className="chart-detail-hint">
            <span className="chart-hover-hint">Наведите на {categoryLabels ? "столбец" : "дату графика"}, чтобы увидеть показатели</span>
            <span className="chart-tap-hint">Нажмите на график, чтобы увидеть показатели{!categoryLabels && " за день"}</span>
          </p>
        ) : (
          <div
            className="chart-tooltip"
            role="region"
            aria-label={categoryLabels ? "Показатели выбранного магазина" : "Показатели за выбранную дату"}
          >
            <div className="chart-detail-header">
              <strong>{slotLabel(active, true)}</strong>
              {active === currentDayIndex && currentDayStatus && <span>{currentDayStatus} · МСК</span>}
            </div>
            <div className="chart-tooltip-rows">
              {metricOnly ? <div className="chart-tooltip-row">
                <span className="chart-tooltip-label">{title}</span>
                <strong>{metricValue(series[0]?.values[active] ?? null)}</strong>
                {metricNotes?.[active] && <span className="chart-tooltip-detail">{metricNotes[active]}</span>}
                {series.some(item => item.previous) && <span className="chart-tooltip-detail previous">
                  Пред. период: {metricValue(series.find(item => item.previous)?.values[active] ?? null)}
                </span>}
              </div> : rows.map(([key, name]) => {
                const metric = key as DashboardMetric,
                  value = current?.[active]?.[metric] ?? null,
                  prior = priorDayComparable && !priorDayComparable(metric, active) ? null : active
                    ? (current?.[active - 1]?.[metric] ?? null)
                    : ((priorToRange ?? previous?.at(-1))?.[metric] ?? null),
                  comparison = previous?.[active]?.[metric] ?? null,
                  format = key.includes("Amount") || key === "margin" ? money : quantity;
                return (
                  <div className="chart-tooltip-row" key={key}>
                    <span className="chart-tooltip-label">{name}</span>
                    <strong>
                      {key.includes("Amount") || key === "margin"
                        ? money(value)
                        : quantity(value)}
                    </strong>
                    <span className="chart-tooltip-detail">
                      Предыдущий день: {format(prior)}{' '}
                      {prior !== null && <Change value={value} previous={prior} />}
                    </span>
                    <span className="chart-tooltip-detail previous">
                      Сопоставимый день прошлого периода: {format(comparison)}{' '}
                      {comparison !== null && <Change value={value} previous={comparison} />}
                    </span>
                  </div>
                );
              })}
            </div>
            {!metricOnly && metricNotes?.[active] && <p className="chart-tooltip-detail">{metricNotes[active]}</p>}
            {showEvents && orderEvents.has(dates[active]) && <OrderEventList events={orderEvents.get(dates[active]) ?? []} />}
            {showEvents && !orderEvents.has(dates[active]) && !orderEventsStatus && <p className="card-sub">На эту дату нет событий календаря.</p>}
            {dayReportHref && <Link className="btn btn-card-action" href={dayReportHref(dates[active])}>
              Открыть заказы за этот день →
            </Link>}
          </div>
        )}
      </div>
    </div>
  );
}
