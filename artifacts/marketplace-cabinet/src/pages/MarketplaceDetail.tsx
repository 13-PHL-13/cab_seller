import { useEffect, useState } from "react";
import { Link, useRoute, useSearch } from "wouter";
import DashboardChart, { Change } from "@/components/DashboardChart";
import DataNotice from "@/components/DataNotice";
import { getDashboardWindow } from "@/lib/dashboard-api";
import { calendarDays, change, completeSum, coveredChartDates, dailyMetricSum, metricSum,
  marketplaceCardMetric, money, quantity, sameDailyMetricCohort, type DashboardWindow } from "@/lib/dashboard-model";
import { formatApiError } from "@/lib/marketplace-api";
import { EmptyState } from "@/components/ui-bits";
import "./dashboard-prototype.css";

export default function MarketplaceDetailPage() {
  const [match, params] = useRoute("/marketplace/:id");
  const id = match ? (params?.id ?? "") : "";
  const valid = id === "ozon" || id === "wb";
  const marketplace = id === "ozon" ? "ozon" : "wildberries";
  const query = new URLSearchParams(useSearch());
  const store = query.get("store") ?? "";
  const from = query.get("from"), to = query.get("to");
  const [current, setCurrent] = useState<DashboardWindow>();
  const [previous, setPrevious] = useState<DashboardWindow>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!valid) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    setError("");
    setCurrent(undefined);
    setPrevious(undefined);
    const dates = from && to ? { from, to } : undefined;
    getDashboardWindow("current", marketplace, store, "platform", dates).then((value) => { if (active) { setCurrent(value); setError(""); } })
      .catch((reason) => { if (active) setError(formatApiError(reason)); })
      .finally(() => { if (active) setLoading(false); });
    void getDashboardWindow("previous", marketplace, store, "platform", dates)
      .then(value => { if (active) setPrevious(value); }).catch(() => undefined);
    return () => { active = false; };
  }, [valid, marketplace, store, from, to]);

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
  const orders = marketplaceCardMetric(stores, current, "orders");
  const bought = marketplaceCardMetric(stores, current, "bought");
  const amount = marketplaceCardMetric(stores, current, "orderAmount");

  return <>
    <div className="page-header"><div><h1>{name}</h1><div className="subtitle">
      {current ? shortDate(current.from) + " — " + shortDate(current.to) + " · " + allDates.length + " дн." : "Показатели площадки"}
      {store && stores[0] && " · " + stores[0].storeName}
    </div></div></div>
    {error ? <div className="info-banner" role="alert">{error}</div> : null}
    {current?.partialErrors.map((item) => <div className="info-banner" role="status" key={item}>{item}</div>)}
    <div className="kpi-grid">
      {([["Сумма заказанных товаров", money(amount.value), amount], ["Заказано, шт.", quantity(orders.value), orders],
        ["Выкуплено, шт.", quantity(bought.value), bought], ["Просмотры", quantity(metricSum(stores, current, "views")), null]] as const)
        .map(([label, value, metric]) => <div className="kpi-card" key={label}><div><div className="kpi-label">{label}</div>
          <div className="kpi-value">{loading ? "…" : value}</div>
          {metric?.partial && metric.value !== null && <p className="card-sub">Доступные данные · {metric.days} из {metric.expectedDays} дн.</p>}
          {!!metric?.reasons.length && <p className="card-sub">{metric.reasons.join(" ")}</p>}
        </div></div>)}
    </div>
    <div className="card">
      <h2 className="card-title">Сумма заказов по дням</h2>
      {known.length > 0 && <p className="card-sub"><strong>{money(total)}</strong> · {shortDate(dates[0])} — {shortDate(dates.at(-1)!)}
        {" · " + known.length + " из " + allDates.length + " дн."}
        {delta !== null && <> · <Change value={total} previous={completeSum(known.map(index => comparableValues[index]))} /> к предыдущему периоду</>}
      </p>}
      {dates.length ? <div className="prototype-dashboard"><DashboardChart title="Сумма заказов" dates={dates} bar unit="money"
        series={[
          { key: "current", label: "Сумма заказов", color: marketplace === "ozon" ? "#157bee" : "#a02edd", values },
          ...(comparableValues.some(value => value !== null)
            ? [{ key: "previous", label: "Предыдущий период", color: "#9baaa6", values: comparableValues, previous: true }] : []),
        ]} /></div> : loading ? <DataNotice state="loading" /> : !error && (current && !stores.length
          ? <DataNotice state="disconnected" />
          : <DataNotice state="unavailable" text="Сумма заказов за выбранный период пока недоступна." />)}
    </div>
    <Link className="btn btn-card-action" href="/settings?section=api">Настроить подключение →</Link>
  </>;
}
