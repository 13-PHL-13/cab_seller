import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { loadSettings } from "@/data/settings";

const endpoint = "/api/workspace/seller-notifications";
const types = [
  ["dailyReport", "Ежедневный отчёт о продажах", "Заказы и доступная выручка за вчера."],
  ["lowStock", "Низкие остатки", "Подтверждённый остаток на складах площадки меньше 10 шт."],
  ["newReviews", "Новые отзывы и вопросы", "Новые обращения ВБ и изменение подтверждённых счётчиков Ozon."],
  ["payouts", "Выплаты", "Подтверждённые выплаты Ozon и изменение суммы к выводу на ВБ."],
  ["priceChanges", "Изменение цен ваших товаров", "Цена продавца изменилась по данным площадки."],
  ["returns", "Возвраты к получению и к рассмотрению", "Площадка сообщила о возврате, по которому нужно действие."],
  ["integrationErrors", "Ошибки загрузки", "Площадка отклонила выгрузку или не ответила."],
] as const;
type Kind = typeof types[number][0];
type Rule = { id: number; name: string; marketplace: string; kinds: Kind[]; email: boolean };
type Notice = { id: string; title: string; href: string; kind: Kind; createdAt: string; storeName: string;
  marketplace: string; readAt?: string; emailState?: "sent" | "sending" | "unknown" };
type Report = { rules: Rule[]; events: Notice[] };
const platform = (name: string) => name === "ozon" ? "Ozon" : "ВБ";
const time = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Moscow" });

export default function SellerNotifications() {
  const [report, setReport] = useState<Report>();
  const [store, setStore] = useState("");
  const [draft, setDraft] = useState<Pick<Rule, "kinds" | "email">>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const next = await workspaceRequest<Report>(endpoint, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setReport(next); setError("");
        setStore(current => next.rules.some(rule => String(rule.id) === current) ? current : String(next.rules[0]?.id ?? ""));
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Уведомления недоступны."); }
    }
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [attempt]);
  const rule = report?.rules.find(rule => String(rule.id) === store);
  const current = draft ?? rule;
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !rule || busy) return;
    setBusy(true); setError(""); setStatus("");
    try {
      setReport(await workspaceRequest<Report>(endpoint + "/" + rule.id, { method: "PUT", body: JSON.stringify(draft) }));
      setDraft(undefined); setStatus("Настройки магазина сохранены.");
    } catch (error) { setError(error instanceof Error ? error.message : "Не удалось сохранить выбор."); }
    finally { setBusy(false); }
  }
  async function markRead(id: string) {
    try {
      await workspaceRequest(endpoint + "/read/" + encodeURIComponent(id), { method: "PUT" });
      setReport(previous => previous && { ...previous, events: previous.events.map(item => item.id === id
        ? { ...item, readAt: new Date().toISOString() } : item) });
    } catch (error) { setError(error instanceof Error ? error.message : "Не удалось отметить уведомление."); }
  }
  return <>
    <section className="card">
      <h2>Уведомления</h2>
      <p className="card-sub">Выберите события для магазина. Уведомления появятся здесь после получения данных.</p>
      {error && <p role="alert">{error}{" "}<button className="btn btn-outline" type="button" onClick={() => setAttempt(value => value + 1)}>Проверить снова</button></p>}
      {!report && !error && <p role="status">Загружаем настройки…</p>}
      {report && !report.rules.length && <p>Доступных магазинов пока нет.</p>}
      {rule && current && <form onSubmit={save}>
        <label className="form-field">Магазин<select value={store} disabled={busy} onChange={event => {
          setStore(event.target.value); setDraft(undefined); setStatus("");
        }}>{report?.rules.map(item => <option key={item.id} value={item.id}>{platform(item.marketplace)} · {item.name}</option>)}</select></label>
        <fieldset disabled={busy}>
          <legend>События</legend>
          {types.map(([key, label, description]) => <label className="notif-row" key={key}>
            <span><strong>{label}</strong><small className="card-sub"> · {description}</small></span>
            <input type="checkbox" checked={current.kinds.includes(key)} onChange={event => {
              const kinds = event.target.checked ? [...current.kinds, key] : current.kinds.filter(value => value !== key);
              setDraft({ kinds, email: current.email }); setStatus("");
            }} />
          </label>)}
        </fieldset>
        <label className="notif-row"><span><strong>Дублировать на подтверждённую почту аккаунта</strong>
          <small className="card-sub"> · Письмо содержит ссылку на кабинет.</small></span>
          <input type="checkbox" checked={current.email} disabled={busy} onChange={event =>
            setDraft({ kinds: current.kinds, email: event.target.checked })} /></label>
        <div className="header-actions">
          <button className="btn btn-primary" disabled={!draft || busy}>{busy ? "Сохраняем…" : "Сохранить настройки"}</button>
          {draft && <button className="btn btn-outline" type="button" disabled={busy} onClick={() => setDraft(undefined)}>Отменить</button>}
          {localStorage.getItem("navigator-sales-settings") && <button className="btn btn-outline" type="button" disabled={busy} onClick={() => {
            const saved: Partial<Record<Kind, boolean>> = loadSettings().notifications;
            const kinds = types.filter(([key]) => saved[key] === true).map(([key]) => key);
            setDraft({ kinds, email: current.email });
          }}>Взять прежний выбор с этого устройства</button>}
        </div>
        {status && <p role="status">{status}</p>}
      </form>}
    </section>
    {report && <section className="card">
      <h2>Последние уведомления</h2>
      {!report.events.length ? <p>Здесь появятся события по выбранным магазинам.</p> : <ul>
        {report.events.map(event => <li className="notif-row" key={event.id}>
          <div><strong>{event.title}</strong>
            <p className="card-sub">{platform(event.marketplace)} · {event.storeName} · {time.format(new Date(event.createdAt))} МСК
              {event.emailState === "sent" ? " · отправлено на почту" : event.emailState === "sending" ? " · отправляем на почту"
                : event.emailState === "unknown" ? " · доставка на почту не подтверждена" : ""}</p>
            <Link href={event.href} onClick={() => void markRead(event.id)}>Открыть раздел →</Link></div>
          {!event.readAt && <button type="button" className="btn btn-outline" onClick={() => void markRead(event.id)}>Прочитано</button>}
        </li>)}
      </ul>}
    </section>}
  </>;
}
