import { useEffect, useState } from "react";
import { money, moscowDate } from "@/lib/dashboard-model";
import { currencyPurchase } from "@/lib/seller-scenarios";
import type { CommerceRuntime } from "@/commerce/runtime";

const value = (input: string) => input.trim() ? Number(input) : NaN;
const currencies = ["CNY", "USD", "EUR", "KZT", "TRY", "AED", "INR", "KRW", "JPY"] as const;

export default function CurrencyPurchase({ runtime }: { runtime: CommerceRuntime }) {
  const [market, setMarket] = useState("wb");
  const [sku, setSku] = useState("");
  const [currency, setCurrency] = useState<(typeof currencies)[number]>("CNY");
  const [date, setDate] = useState(moscowDate);
  const [currencyInputs, setCurrencyInputs] = useState({ amount: "", count: "", actual: "", charges: "", quotation: "", nominal: "1" });
  const [, receiveFinance] = useState(0);
  useEffect(() => {
    const refresh = () => receiveFinance(value => value + 1);
    document.addEventListener("dashboard-finance-updated", refresh);
    return () => document.removeEventListener("dashboard-finance-updated", refresh);
  }, []);
  const finance = runtime.getPreviousDashboardFinance(market);
  const payoutRate = finance.ready && Number(finance.revenue) > 0 ? Number(finance.payouts) / Number(finance.revenue) : undefined;
  const values = Object.fromEntries(Object.entries(currencyInputs).map(([key, amount]) => [key, value(amount)]));
  const rate = Number.isSafeInteger(values.nominal) && values.nominal > 0 ? values.quotation / values.nominal : NaN;
  const actual = currencyPurchase(values.amount, values.count, values.actual, values.charges, payoutRate);
  const reference = date && date <= moscowDate() ? currencyPurchase(values.amount, values.count, rate, values.charges, payoutRate) : null;
  const quoteDate = date.split("-").reverse().join("/");
  const quoteUrl = "https://www.cbr.ru/scripts/XML_daily.asp" + (date ? "?" + new URLSearchParams({ date_req: quoteDate }) : "");
  const fields = [
    ["amount", `Закупка за всю партию, ${currency}`, "0.01"],
    ["count", "Количество в партии, шт.", "1"],
    ["charges", "Дополнительные расходы на партию, ₽", "0.01"],
    ["actual", `Курс сделки, ₽ за 1 ${currency}`, "0.0001"],
    ["quotation", "Стоимость номинала по Банку России, ₽", "0.0001"],
    ["nominal", `Номинал котировки, ${currency}`, "1"],
  ] as const;
  return <details className="card">
    <summary>Валютный сценарий закупки</summary>
    <p className="card-sub">Сравните себестоимость партии по курсу сделки и по справочному курсу. Значения остаются в предварительном расчёте.</p>
    <div className="form-grid">
      <label className="form-field">Площадка<select className="select" aria-label="Площадка расчёта" value={market} onChange={event => {
        setMarket(event.target.value); setSku("");
      }}><option value="wb">ВБ</option><option value="ozon">Ozon</option></select></label>
      <label className="form-field">Артикул партии <input className="input" list="currency-purchase-skus" value={sku} onChange={event => setSku(event.target.value)} />
        <datalist id="currency-purchase-skus">{runtime.costCatalog().filter(item =>
          item.markets?.includes(market) || item.markets?.includes(market === "wb" ? "wildberries" : "ozon"))
          .filter(item => !sku || (item.sku + " " + item.name).toLocaleLowerCase("ru").includes(sku.toLocaleLowerCase("ru")))
          .slice(0, 60).map(item => <option key={item.sku} value={item.sku}>{item.name}</option>)}</datalist>
      </label>
      <label className="form-field">Валюта<select className="select" value={currency} onChange={event => {
        setCurrency(event.target.value as typeof currency); setCurrencyInputs(current => ({ ...current, actual: "", quotation: "", nominal: "1" }));
      }}>{currencies.map(item => <option key={item}>{item}</option>)}</select></label>
      <label className="form-field">Дата справочного курса<input className="input" type="date" max={moscowDate()} value={date} onChange={event => {
        setDate(event.target.value); setCurrencyInputs(current => ({ ...current, quotation: "" }));
      }} /></label>
      {fields.map(([key, label, step]) => <label className="form-field" key={key}>{label}
        <input className="input" type="number" min={key === "count" || key === "nominal" ? 1 : 0} step={step}
          value={currencyInputs[key]} onChange={event => setCurrencyInputs(current => ({ ...current, [key]: event.target.value }))} />
      </label>)}
    </div>
    <p className="card-sub"><a href={quoteUrl} target="_blank" rel="noreferrer">Открыть справочную котировку Банка России</a>.
      {" "}Перенесите стоимость и номинал. Для выходного или праздника проверьте дату действия курса в источнике.</p>
    <p className="card-sub">Цена без убытка использует долю выплат выбранной площадки за {finance.periodLabel ?? "период отчёта"}.
      {" "}Это оценка по данным площадки. Без подтверждённой доли доступна только себестоимость. Если дополнительных расходов нет, укажите 0.</p>
    {(actual || reference) && <div className="table-wrap" aria-live="polite">
      <table className="table">
        <caption>Расчёт партии{sku.trim() && " · " + sku.trim()}</caption>
        <thead><tr><th scope="col">Курс</th><th scope="col">Затраты на партию</th><th scope="col">Себестоимость / шт.</th><th scope="col">Цена без убытка</th></tr></thead>
        <tbody>{([["Курс сделки", actual], ["Справочный · " + date, reference]] as const).map(([label, result]) => result &&
          <tr key={label}><th scope="row">{label}</th><td>{money(result.batch)}</td><td>{money(result.unit)}</td><td>{result.minimum === null ? "Выплаты не подтверждены" : money(result.minimum)}</td></tr>)}</tbody>
      </table>
    </div>}
    {runtime.permission("editCosts") && actual && sku.trim() && <button className="btn btn-outline" type="button" onClick={() =>
      document.dispatchEvent(new CustomEvent("cost-source-open", { detail: { tab: "upload", scope: market, sku: sku.trim(), unitCost: actual.unit } }))}>
      Подставить в форму себестоимости
    </button>}
  </details>;
}
