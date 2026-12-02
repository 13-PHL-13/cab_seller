import { useEffect, useState } from "react";
import { Link, useRoute } from "wouter";
import DashboardChart from "@/components/DashboardChart";
import { getDashboardWindow } from "@/lib/dashboard-api";
import { calendarDays, change, completeSum, coveredChartDates, dailyMetricSum, metricSum,
  money, quantity, sameDailyMetricCohort, type DashboardWindow } from "@/lib/dashboard-model";
import { formatApiError } from "@/lib/marketplace-api";
import { EmptyState } from "@/components/ui-bits";
import "./dashboard-prototype.css";

export default function MarketplaceDetailPage() {
  const [match, params] = useRoute("/marketplace/:id");
  const id = match ? (params?.id ?? "") : "";
  const valid = id === "ozon" || id === "wb";
  const marketplace = id === "ozon" ? "ozon" : "wildberries";
  const [current, setCurrent] = useState<DashboardWindow>();
  const [previous, setPrevious] = useState<DashboardWindow>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!valid) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    setCurrent(undefined);
    setPrevious(undefined);
    const store = localStorage.getItem("navigator-active-store-id") ?? "";
    getDashboardWindow("current", marketplace, store, "platform").then((value) => { if (active) { setCurrent(value); setError(""); } })
      .catch((reason) => { if (active) setError(formatApiError(reason)); })
      .finally(() => { if (active) setLoading(false); });
    void getDashboardWindow("previous", marketplace, store, "platform")
      .then(value => { if (active) setPrevious(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [valid, marketplace]);

  if (!valid) return <EmptyState icon={null} title="Площадка не найдена" text="Доступны только Ozon и Wildberries." action={<Link href="/marketplaces" className="btn btn-primary">К маркетплейсам</Link>} />;

  const allDates = current ? calendarDays(current.from, current.to) : [];
  const previousDates = previous ? calendarDays(previous.from, previous.to) : [];
  const stores = current?.stores ?? [];
  const dates = coveredChartDates(allDates, stores.map(store => {
    const days = new Map(store.data.daily.map(point => [point.date, point.orderAmount]));
    return allDates.map(day => days.get(day));
  }));
  const values = dates.map(day => dailyMetricSum(stores, current, day, "orderAmount", true));
  const comparableValues = dates.map((day, index) => previousDates[index] &&
    sameDailyMetricCohort(stores, current, previous, day, previousDates[index], "orderAmount")
    ? dailyMetricSum(stores, previous, previousDates[index], "orderAmount", true) : null);
  const known = values.flatMap((value, index) => value === null ? [] : [index]);
  const total = completeSum(known.map(index => values[index]));
  const delta = change(total, completeSum(known.map(index => comparableValues[index])));
  const shortDate = (day: string) => day.slice(8) + "." + day.slice(5, 7);
  const name = marketplace === "ozon" ? "Ozon" : "Wildberries";

  return <>
    <div className="page-header"><div><h1>{name}</h1><div className="subtitle">Реальные данные API за 30 дней</div></div><div className="header-actions"><Link href="/marketplaces" className="btn btn-outline">Все площадки</Link><Link href="/settings" className="btn btn-outline">Настройки API</Link></div></div>
    {error ? <div className="info-banner" role="alert">{error}</div> : null}
    {current?.partialErrors.map((item) => <div className="info-banner" role="status" key={item}>{item}</div>)}
    <div className="kpi-grid">
      {[["Сумма заказов", money(total)], ["Заказано, шт.", quantity(metricSum(stores, current, "orders"))],
        ["Выкуплено, шт.", quantity(metricSum(stores, current, "bought"))], ["Просмотры", quantity(metricSum(stores, current, "views"))]]
        .map(([label, value]) => <div className="kpi-card" key={label}><div><div className="kpi-label">{label}</div>
          <div className="kpi-value">{loading ? "…" : value}</div></div></div>)}
    </div>
    <div className="card">
      <h2 className="card-title">Сумма заказов по дням</h2>
      {known.length > 0 && <p className="card-sub"><strong>{money(total)}</strong> · {shortDate(dates[0])} — {shortDate(dates.at(-1)!)}
        {" · " + known.length + " из " + allDates.length + " дн."}
        {delta !== null && " · " + (delta > 0 ? "+" : "") + quantity(delta) + "% к предыдущему периоду"}
      </p>}
      {dates.length ? <div className="prototype-dashboard"><DashboardChart title="Сумма заказов" dates={dates} bar unit="money"
        series={[
          { key: "current", label: "Сумма заказов", color: marketplace === "ozon" ? "#157bee" : "#a02edd", values },
          ...(comparableValues.some(value => value !== null)
            ? [{ key: "previous", label: "Предыдущий период", color: "#9baaa6", values: comparableValues, previous: true }] : []),
        ]} /></div> : <div className="empty-state">{loading ? "Загружаем…" : "Нет данных за выбранный период."}</div>}
    </div>
  </>;
}
