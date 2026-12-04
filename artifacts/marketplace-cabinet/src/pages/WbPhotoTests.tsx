import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearch } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { getStoreCatalog, type StoreCatalog } from "@/lib/cogs-api";
import MarketplaceActivity, { type MarketplaceActivityEvent } from "./MarketplaceActivity";
import "./wb-tools.css";

type Metrics = { dates: string[]; views: number; clicks: number; ctr: number | null };
type Test = {
  history?: MarketplaceActivityEvent[];
  id: string; sku: string; title: string; campaign_name: string; state: string;
  marketplace?: "ozon" | "wildberries";
  variant: "a" | "b" | "original" | null; start_day: string; detail: string | null; has_original: boolean;
  report: { a: Metrics; b: Metrics; higher: "a" | "b" | null } | null; samples: Record<string, "a" | "b">;
};
type Screen = { tests: Test[]; card: { name: string; sellerSku: string } | null; marketplace?: "ozon" | "wildberries";
  campaigns: { id: string; name: string }[] | null; editable: boolean; detail?: string };
type Action = "stop" | "apply" | "restore" | "close";
const path = "/api/marketplace/wb-photo-tests";
const status: Record<string, string> = { queued: "Ожидает запуска", running: "Идёт тест", restoring: "Возвращаем исходное фото",
  report: "Собираем результаты", applying: "Меняем главное фото", review: "Требуется проверка", done: "Завершён" };
const actionLabels: Record<Action, string> = { stop: "Остановить и вернуть исходное фото", apply: "Поставить фото с более высоким CTR",
  restore: "Вернуть исходное фото", close: "Завершить после ручной проверки" };
const label = { a: "Фото А", b: "Фото Б", original: "Исходное фото" };
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });

function PhotoTestPicker() {
  const [catalog, setCatalog] = useState<StoreCatalog>();
  const [eligibility, setEligibility] = useState<{ id: number; eligible: string[]; detail?: string }[]>();
  const [query, setQuery] = useState("");
  const [store, setStore] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([getStoreCatalog(controller.signal, false, true),
      workspaceRequest<{ shops: { id: number; eligible: string[]; detail?: string }[] }>(path + "?picker=1", { signal: controller.signal }),
    ]).then(([data, status]) => { setCatalog(data); setEligibility(status.shops); }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось открыть список товаров.");
    });
    return () => controller.abort();
  }, []);
  const needle = query.trim().toLocaleLowerCase("ru");
  const cards = (catalog?.cards ?? []).filter(card => (!store || String(card.storeId) === store) &&
    (!needle || [card.cardName, card.productName ?? "", card.sellerSku, card.externalId].some(word => word.toLocaleLowerCase("ru").includes(needle))));
  const evaluated = cards.map(card => {
    const marketplace = catalog?.shops.find(shop => shop.id === card.storeId)?.marketplace;
    const storeInfo = eligibility?.find(entry => entry.id === card.storeId);
    let sku = card.externalId;
    if (marketplace === "ozon") {
      try { sku = String(JSON.parse(card.marketplaceData).ozonSku ?? ""); } catch { sku = ""; }
    }
    const reason = card.archived ? "Карточка в архиве" : !/^[1-9]\d{0,15}$/.test(card.externalId) || !sku ? "Площадка пока не передала код товара" :
      card.availableStock === 0 && !card.stockPartial ? "Товара нет в наличии" : storeInfo?.eligible.includes(sku) ? null :
      storeInfo?.detail ?? (marketplace === "ozon" ? "Товар не найден в активной кампании с оплатой за клик" : "Товар не найден в активной рекламной кампании");
    return { card, reason };
  });
  const products = evaluated.filter(item => item.reason === null);
  const unavailable = evaluated.filter(item => item.reason !== null);
  return <section className="card">
    <h2>Выберите товар для теста</h2>
    <p className="card-sub">Товар должен быть в наличии, а активная рекламная кампания должна показывать его покупателям. Сервис сравнивает кликабельность двух фото.</p>
    {error ? <p role="alert">{error}</p> : !catalog ? <p role="status">Загружаем товары…</p> : <>
      <div className="header-actions">
        <label>Товар <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Название, артикул или SKU" /></label>
        <label>Магазин <select value={store} onChange={event => setStore(event.target.value)}>
          <option value="">Все магазины</option>
          {catalog.shops.map(shop => <option key={shop.id} value={shop.id}>{shop.marketplace === "ozon" ? "Ozon" : "ВБ"} · {shop.name}</option>)}
        </select></label>
      </div>
      {!products.length && <p>По этим фильтрам пока нет товаров, доступных для теста.</p>}
      <ul className="photo-picker-list">
        {products.map(({ card }) => {
          const shop = catalog.shops.find(item => item.id === card.storeId);
          return <li key={card.storeId + ":" + card.externalId}>
            <div><strong>{card.productName ?? card.cardName}</strong>
              <small>{card.sellerSku} · {shop?.marketplace === "ozon" ? "Ozon" : "ВБ"} · {shop?.name}
                {card.availableStock != null && !card.stockPartial && " · доступно " + card.availableStock + " шт."}</small></div>
            <Link className="btn btn-outline" href={"/products/photo-tests?" +
              new URLSearchParams({ storeId: String(card.storeId), nmId: card.externalId })}>Выбрать</Link>
          </li>;
        })}
      </ul>
      {!!unavailable.length && <details>
        <summary>Товары, которые пока не могут участвовать в A/B-тестах · {unavailable.length}</summary>
        <ul className="photo-picker-list">{unavailable.map(({ card, reason }) =>
          <li key={card.storeId + ":" + card.sellerSku}><strong>{card.productName ?? card.cardName} · {card.sellerSku}</strong><span>{reason}</span></li>)}</ul>
      </details>}
    </>}
  </section>;
}

function FilePreview({ file, title }: { file?: File; title: string }) {
  const [src, setSource] = useState("");
  useEffect(() => {
    if (!file) { setSource(""); return; }
    const url = URL.createObjectURL(file);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} alt={title} /> : null;
}

export default function WbPhotoTests() {
  const query = new URLSearchParams(useSearch());
  const nmId = query.get("nmId"), storeId = query.get("storeId");
  const cardMode = Boolean(nmId && storeId);
  const url = path + (cardMode ? "?" + query.toString() : "");
  const [data, setData] = useState<Screen>();
  const [chosen, setChosen] = useState("");
  const [a, setA] = useState<File>();
  const [b, setB] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [confirm, setConfirm] = useState<{ id: string; action: Action }>();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    setData(undefined);
    const controller = new AbortController();
    const refresh = () => void workspaceRequest<Screen>(url, { signal: controller.signal }).then(setData)
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    refresh();
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [url]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!a || !b || !chosen || !nmId || !ready) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const form = new FormData();
      form.append("a", a);
      form.append("b", b);
      form.append("nmId", nmId);
      form.append("campaignId", chosen);
      const response = await fetch(url, { method: "POST", credentials: "include", body: form });
      const reply = await response.json().catch(() => null);
      if (!response.ok) throw new Error(reply?.error ?? "Не удалось поставить тест в очередь.");
      setData(await workspaceRequest<Screen>(url));
      setFeedback("Тест поставлен в очередь. Перед заменой сохраним исходное фото.");
      setReady(false);
      setA(undefined);
      setB(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось создать тест.");
    } finally { setBusy(false); }
  }

  async function act() {
    if (!confirm) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await workspaceRequest(path + "/" + confirm.id, { method: "PATCH", body: JSON.stringify({ action: confirm.action }) });
      setConfirm(undefined);
      setData(await workspaceRequest<Screen>(url));
      setFeedback(confirm.action === "close" ? "Тест закрыт." : "Действие поставлено в очередь.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось изменить тест.");
    } finally { setBusy(false); }
  }

  const tests = data?.tests ?? [];
  const active = tests.some(test => !["done", "report"].includes(test.state));
  const ozon = data?.marketplace === "ozon";
  const platform = ozon ? "Ozon" : "ВБ";
  const formats = ozon ? "image/jpeg,image/png" : "image/jpeg,image/png,image/webp";
  return <div className="section-data-page">
    <header className="page-header"><h1>{cardMode ? "Сравнить два фото" : "A/B-тест главного фото"}</h1>
      <Link className="btn btn-outline" href={cardMode ? "/products/photo-tests" : "/products/catalog"}>{cardMode ? "Все тесты" : "К каталогу"}</Link>
    </header>
    {!data && !error && <p role="status">Загружаем тесты…</p>}
    {data?.detail && <p role="status">{data.detail}</p>}
    {!cardMode && data?.editable && <PhotoTestPicker />}
    {cardMode && data?.card && <section className="card">
      <h2>{data.card.name} · {data.card.sellerSku} · {platform}</h2>
      <p className="card-sub">Варианты чередуются каждые два дня по Москве. Для сравнения берём полные дни с подтверждённым фото и одинаковыми днями недели.</p>
      <p className="card-sub">До запуска проверьте, что товар в наличии и участвует в показах выбранной кампании.</p>
      {active ? <p>У этой карточки уже идёт тест.</p>
        : data.editable && (data.campaigns?.length ? <form className="wb-photo-form" onSubmit={submit}>
          <label>Рекламная кампания <select required value={chosen} onChange={event => setChosen(event.target.value)}>
            <option value="">Выберите активную кампанию</option>
            {data.campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
          </select></label>
          <div className="wb-photo-grid">
            <label>Фото А <input required type="file" accept={formats} onChange={event => { setA(event.target.files?.[0]); setReady(false); }} />
              <FilePreview file={a} title="Предпросмотр фото А" /></label>
            <label>Фото Б <input required type="file" accept={formats} onChange={event => { setB(event.target.files?.[0]); setReady(false); }} />
              <FilePreview file={b} title="Предпросмотр фото Б" /></label>
          </div>
          <p className="card-sub">{ozon ? "JPG или PNG, до 10 МБ на файл. Для сравнения используем показы и клики из выбранной кампании Ozon."
            : "JPG, PNG или WebP, от 700 × 900 пикселей, до 10 МБ на файл."} Тест длится 28 дней. По завершении вернём исходное фото.</p>
          <label className="wb-photo-check"><input type="checkbox" checked={ready} onChange={event => setReady(event.target.checked)} />
            Разрешаю менять первое фото этой карточки {platform} во время теста</label>
          <button className="btn btn-primary" type="submit" disabled={busy || !ready || !chosen || !a || !b}>Запустить тест</button>
        </form> : data.campaigns && <p>Добавьте товар в активную кампанию {platform}{ozon ? " с оплатой за клик" : ""}, чтобы получить показы и клики для сравнения.</p>)}
    </section>}
    {feedback && <p role="status">{feedback}</p>}
    {error && <p role="alert">{error}</p>}
    {data && !tests.length && !cardMode && <section className="card"><h2>История тестов</h2><p>Созданных тестов пока нет.</p></section>}
    {tests.map(test => <details className="card wb-photo-test" key={test.id}>
      <summary><strong>{test.title} · {test.sku}</strong><span>{status[test.state] ?? test.state}</span></summary>
      <p>{test.marketplace === "ozon" ? "Ozon" : "ВБ"} · {test.campaign_name} · Старт {test.start_day}</p>
      {test.variant && <p>Последнее подтверждённое фото · {label[test.variant]}</p>}
      {test.detail && <p role="status">{test.detail}</p>}
      <div className="wb-photo-grid">{(["a", "b"] as const).map(variant => <figure key={variant}>
        <img src={path + "/" + test.id + "/image/" + variant} alt={label[variant]} loading="lazy" />
        <figcaption>{label[variant]}</figcaption>
        {test.report && <dl>
          <dt>Сопоставимых дней</dt><dd>{test.report[variant].dates.length}</dd>
          <dt>Показы</dt><dd>{number.format(test.report[variant].views)}</dd>
          <dt>Клики</dt><dd>{number.format(test.report[variant].clicks)}</dd>
          <dt>CTR</dt><dd>{test.report[variant].ctr === null ? "—" : number.format(test.report[variant].ctr) + "%"}</dd>
        </dl>}
      </figure>)}</div>
      {test.history && <MarketplaceActivity events={test.history} photoTest />}
      {!test.report && <p className="card-sub">Подтверждённых полных дней · {Object.keys(test.samples).length}</p>}
      {test.report && <p>{test.report.higher ? "Выше CTR за сопоставимые дни · " + label[test.report.higher]
        : test.report.a.ctr === null ? "Пока недостаточно сопоставимых показов." : "CTR вариантов совпал."}</p>}
      <div className="header-actions">
        {test.has_original && <a className="btn btn-outline" href={path + "/" + test.id + "/image/original"} download>Скачать исходное фото</a>}
        {data?.editable && (["queued", "running", "restoring"].includes(test.state) ? ["stop"]
          : test.state === "review" ? ["close"] : test.state === "done" && test.variant === "original" && test.report?.higher ? ["apply"]
          : test.state === "done" && test.variant && test.variant !== "original" && test.has_original ? ["restore"] : []).map(value =>
          <button key={value} className="btn btn-outline" type="button" disabled={busy} onClick={() => setConfirm({ id: test.id, action: value as Action })}>
            {actionLabels[value as Action]}
          </button>)}
      </div>
      {confirm?.id === test.id && <div className="wb-photo-confirm" role="group" aria-label="Подтверждение действия">
        <strong>{actionLabels[confirm.action]}?</strong>
        {confirm.action === "close" && <p>Если нужно, загрузите исходное фото в кабинет продавца перед завершением теста.</p>}
        <div className="header-actions">
          <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void act()}>Подтвердить</button>
          <button className="btn btn-outline" type="button" disabled={busy} onClick={() => setConfirm(undefined)}>Отмена</button>
        </div>
      </div>}
    </details>)}
  </div>;
}
