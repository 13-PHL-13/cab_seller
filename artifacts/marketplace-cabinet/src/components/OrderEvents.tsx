import { useState } from "react";
import { Link } from "wouter";
import { useSavedReport } from "@/lib/use-saved-report";
import { calendarDays } from "@/lib/dashboard-model";

export type OrderEvent = { date: string; title: string; source: string; href: string };
export type EventScope = { from: string; to: string; platform: string; store: string };
const officialCalendar = "https://www.cbr.ru/other/holidays/";
const federalDays: Record<string, string> = {
  "01-01": "Новогодние каникулы", "01-02": "Новогодние каникулы", "01-03": "Новогодние каникулы",
  "01-04": "Новогодние каникулы", "01-05": "Новогодние каникулы", "01-06": "Новогодние каникулы",
  "01-07": "Рождество Христово", "01-08": "Новогодние каникулы", "02-23": "День защитника Отечества",
  "03-08": "Международный женский день", "05-01": "Праздник Весны и Труда",
  "05-09": "День Победы", "06-12": "День России", "11-04": "День народного единства",
};
const transferredDays: Record<string, string> = {
  "2026-01-09": "https://www.consultant.ru/document/cons_doc_LAW_515170/",
  "2026-03-09": officialCalendar,
  "2026-05-11": officialCalendar,
  "2026-12-31": "https://www.consultant.ru/document/cons_doc_LAW_515170/",
  "2027-02-22": "https://www.consultant.ru/document/cons_doc_LAW_544706/",
  "2027-05-03": officialCalendar,
  "2027-05-10": officialCalendar,
  "2027-06-14": officialCalendar,
  "2027-11-05": "https://www.consultant.ru/document/cons_doc_LAW_544706/",
  "2027-12-31": "https://www.consultant.ru/document/cons_doc_LAW_544706/",
};

export function useOrderEvents(scope: EventScope | undefined, source: "sales" | "dashboard", enabled: boolean) {
  const report = useSavedReport<{ events: OrderEvent[]; state: string }>(scope && enabled
    ? `/api/marketplace/${source}/order-events?` + new URLSearchParams({
      from: scope.from, to: scope.to, marketplace: scope.platform, ...(scope.store ? { storeId: scope.store } : {}),
    }) : "");
  const events = new Map<string, OrderEvent[]>();
  if (scope && enabled) {
    for (const date of calendarDays(scope.from, scope.to)) {
      const title = federalDays[date.slice(5)];
      const transferred = transferredDays[date];
      if (title || transferred) events.set(date, [{
        date, title: title || "Перенесённый выходной", source: "Федеральный календарь", href: transferred || officialCalendar,
      }]);
    }
    for (const event of report?.data?.events ?? []) events.set(event.date, [...(events.get(event.date) ?? []), event]);
  }
  const status = report?.error ? "Не удалось получить события магазинов."
    : report?.data?.state === "restricted" ? "События магазинов доступны с правом просмотра продвижения."
    : report?.data?.state === "partial" ? "Часть событий магазинов ещё не собрана."
    : scope && enabled && !report?.data ? "Получаем сохранённые события магазинов…" : undefined;
  return { events, status };
}

export function OrderEventList({ events, withDates = false }: { events: readonly OrderEvent[]; withDates?: boolean }) {
  return <ul className="order-event-list">{events.map(({ date, title, source, href }) => <li key={`${date}/${source}/${title}`}>
    {withDates && <>{date.slice(8)}.{date.slice(5, 7)} · </>}{href.startsWith("/") && !href.startsWith("//") ? <Link href={href}>{title}</Link>
      : <a href={href} rel="noreferrer" target="_blank">{title}</a>}
    <span className="card-sub"> · {source}</span>
  </li>)}</ul>;
}

export function MonthOrderEvents({ scope }: { scope: EventScope }) {
  const [enabled, setEnabled] = useState(false);
  const { events, status } = useOrderEvents(scope, "sales", enabled);
  const entries = [...events.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, values]) => values);
  return <details onToggle={event => setEnabled(event.currentTarget.open)}>
    <summary>События месяца</summary>
    {status && <p className="card-sub" role="status">{status}</p>}
    {entries.length > 0 ? <OrderEventList events={entries} withDates /> : !status && <p>За этот месяц событий в календаре нет.</p>}
  </details>;
}
