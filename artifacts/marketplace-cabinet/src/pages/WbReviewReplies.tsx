import { useEffect, useRef, useState, type FormEvent } from "react";
import "./wb-tools.css";
import { Link } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { getStoreCatalog, type StoreCatalog } from "@/lib/cogs-api";

type Rule = { storeId: number | null; article: string; text: string };
type Settings = { editable: boolean; enabledAt: string | null; rules: Rule[] };
type Platform = "wildberries" | "ozon";
const endpointFor = (platform: Platform) => "/api/marketplace/inbox/" + (platform === "ozon" ? "ozon-review-rules" : "reply-rules");
export function WbReviewRepliesSummary({ platform = "wildberries" }: { platform?: Platform }) {
  const endpoint = endpointFor(platform);
  const label = platform === "ozon" ? "Ozon" : "ВБ";
  const [settings, setSettings] = useState<Settings>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void workspaceRequest<Settings>(endpoint, { signal: controller.signal }).then(setSettings).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [endpoint]);
  return <article className="card">
    <h3>Автоответы {label} на 5 звёзд</h3>
    <p>Отправляет подготовленный ответ на новые отзывы с оценкой 5 звёзд. Можно выбрать шаблон для товара, магазина или всей компании.</p>
    <p className="card-sub" role="status">{failed ? "Статус автоответов недоступен" : !settings ? "Проверяем настройки…" :
      (settings.enabledAt ? "Включены" : "Выключены") + " · Шаблонов " + settings.rules.length}</p>
    <Link className="btn btn-card-action" href={platform === "ozon" ? "/inbox/ozon-reviews?auto=1" : "/inbox/wb-auto-replies"}>
      {settings?.editable ? "Настроить автоответы" : "Открыть автоответы"} →
    </Link>
  </article>;
}

const blank = (): Rule => ({ storeId: null, article: "", text: "" });

function CatalogRuleProduct({ rule, platform, catalog, catalogError, onSelect }: {
  rule: Rule; platform: Platform; catalog?: StoreCatalog; catalogError: boolean; onSelect: (sku: string) => void;
}) {
  const [search, setSearch] = useState("");
  const normalize = (value: string) => value.trim().toLocaleLowerCase("ru");
  const scoped = catalog?.cards.filter(card => !card.archived && (!rule.storeId || card.storeId === rule.storeId)) ?? [];
  const matches = scoped.filter(card => normalize(card.sellerSku) === normalize(rule.article));
  const query = normalize(search);
  const suggestions = query ? scoped.filter(card => normalize(card.sellerSku).includes(query) ||
    normalize(card.productName || card.cardName).includes(query)).slice(0, 8) : [];
  const ready = catalog && (rule.storeId ? catalog.shops.some(shop => shop.id === rule.storeId && !!shop.sync?.updatedAt)
    : catalog.shops.length > 0 && catalog.shops.every(shop => !!shop.sync?.updatedAt));
  return <>
    <label>Найти товар в каталоге <input type="search" value={search}
      onChange={event => setSearch(event.target.value)} placeholder="Название или артикул" /></label>
    {catalogError && <p className="card-sub">Каталог недоступен. Можно ввести артикул вручную.</p>}
    {!catalog && !catalogError && <p className="card-sub" role="status">Получаем каталог {platform === "ozon" ? "Ozon" : "ВБ"}…</p>}
    {suggestions.length > 0 && <ul>{suggestions.map(card => <li key={card.storeId + ':' + card.sellerSku}>
      <button type="button" className="btn btn-outline" onClick={() => { onSelect(card.sellerSku); setSearch(""); }}>
        {card.productName || card.cardName} · {card.sellerSku} · {catalog?.shops.find(shop => shop.id === card.storeId)?.name}
      </button>
    </li>)}</ul>}
    {query && catalog && !suggestions.length && <p className="card-sub" role="status">В доступном каталоге совпадений нет.</p>}
    {rule.article.trim() && <p className="card-sub" role="status">{matches.length
      ? "Артикул найден в каталоге · " + matches.map(card => catalog?.shops.find(shop => shop.id === card.storeId)?.name).join(", ")
      : ready ? "Артикул не найден в выбранном каталоге. Проверьте его перед сохранением."
        : "Пока не можем сверить артикул с каталогом."}</p>}
  </>;
}

export default function WbReviewReplies({ stores, platform = "wildberries", eligibleStores }: {
  stores: { id: number; storeName: string }[]; platform?: Platform; eligibleStores?: ReadonlySet<number>;
}) {
  const endpoint = endpointFor(platform);
  const label = platform === "ozon" ? "Ozon" : "ВБ";
  const limit = platform === "ozon" ? 3000 : 4000;
  const [settings, setSettings] = useState<Settings>();
  const [rules, setRules] = useState<Rule[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [catalog, setCatalog] = useState<StoreCatalog>();
  const [catalogError, setCatalogError] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  function assign(data: Settings) {
    setSettings(data); setRules(data.rules); setEnabled(Boolean(data.enabledAt));
  }
  useEffect(() => {
    const controller = new AbortController();
    void workspaceRequest<Settings>(endpoint, { signal: controller.signal }).then(assign)
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [endpoint]);
  useEffect(() => {
    if (!settings?.editable) return;
    const controller = new AbortController();
    void getStoreCatalog(controller.signal, false, false, true, platform).then(data => {
      if (!controller.signal.aborted) setCatalog(data);
    }).catch(() => { if (!controller.signal.aborted) setCatalogError(true); });
    return () => controller.abort();
  }, [settings?.editable, platform]);
  const update = (index: number, patch: Partial<Rule>) =>
    setRules(current => current.map((rule, position) => position === index ? { ...rule, ...patch } : rule));
  function addRule() {
    setRules(current => [...current, blank()]);
    requestAnimationFrame(() => Array.from(form.current?.querySelectorAll('textarea') ?? []).at(-1)?.focus());
  }

  function insertName(index: number) {
    const input = form.current?.querySelector<HTMLTextAreaElement>(`textarea[name="reply-${index}"]`);
    if (!input) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (input.value.length - (end - start) + "{имя}".length > 4000) return;
    update(index, { text: input.value.slice(0, start) + "{имя}" + input.value.slice(end) });
    requestAnimationFrame(() => {
      input.focus();
      input.setSelectionRange(start + "{имя}".length, start + "{имя}".length);
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !settings?.editable) return;
    if (enabled && !settings.enabledAt && !window.confirm("Отправлять шаблоны автоматически на новые отзывы " + label + " с оценкой 5 звёзд?")) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await workspaceRequest<Settings>(endpoint, { method: "PUT", body: JSON.stringify({ enabled, rules }) });
      assign(result);
      setMessage(result.enabledAt ? "Автоответы включены для новых отзывов на 5 звёзд." : "Шаблоны сохранены. Автоответы выключены.");
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="card" id={platform === "ozon" ? "ozon-review-auto-replies" : "wb-review-auto-replies"} aria-label="Настройки автоответов">
    <h2>{settings?.enabledAt ? "Автоответы включены" : settings?.editable ? "Автоответы выключены" : error || settings ? "Статус недоступен" : "Проверяем статус…"}</h2>
    <p className="card-sub">{platform === "ozon"
      ? "Автоответы работают для отзывов с текстом, фото или видео в магазинах с подтверждённым доступом."
      : "Для отправки нужен API-токен ВБ «Вопросы и отзывы» с правами чтения и записи."}</p>
    <p className="card-sub">Для нового отзыва без ответа проверяем шаблон товара, затем магазина, затем общий.{platform === "wildberries" && " При скрытом имени подставим «Дорогой клиент»."}</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {settings?.editable ? <form ref={form} onSubmit={save} className="wb-review-form">
      <label className="wb-photo-check"><input type="checkbox" checked={enabled} disabled={busy}
        onChange={event => setEnabled(event.target.checked)} /> Отправлять автоматически на новые отзывы с оценкой 5 звёзд</label>
      {rules.map((rule, index) => <fieldset key={index} className="wb-review-rule" disabled={busy}>
        <legend>{rule.article ? "Ответ для товара" : rule.storeId === null ? "Общий ответ" : "Ответ для магазина"}</legend>
        <div className="wb-review-scope">
          <label>Магазин <select value={rule.storeId ?? ""} onChange={event => update(index, { storeId: event.target.value ? Number(event.target.value) : null })}>
            <option value="">Все магазины {label}</option>{stores.map(store => <option key={store.id} value={store.id}>
              {label} · {store.storeName}{eligibleStores && !eligibleStores.has(store.id) ? " · доступ не подтверждён" : ""}
            </option>)}
          </select></label>
          <label>Артикул продавца <input value={rule.article} maxLength={160} placeholder="Пустое поле — для всех товаров"
            onChange={event => update(index, { article: event.target.value })} /></label>
        </div>
        <CatalogRuleProduct key={rule.storeId ?? 'all'} rule={rule} platform={platform} catalog={catalog} catalogError={catalogError}
          onSelect={article => update(index, { article })} />
        <label>Текст ответа <textarea name={"reply-" + index} rows={4} required maxLength={limit} value={rule.text}
          onChange={event => update(index, { text: event.target.value })} /></label>
        <div className="wb-review-tools">
          {platform === "wildberries" && <button className="btn btn-outline" type="button" onClick={() => insertName(index)}>Вставить имя</button>}
          <small className="card-sub">{rule.text.length} / {limit.toLocaleString("ru-RU")}</small>
        </div>
        {rule.text.trim() && <div className="wb-review-preview">
          <p className="card-sub">Предпросмотр {rule.article ? "ответа для товара " + rule.article : rule.storeId ? "ответа для магазина" : "общего ответа"}</p>
          <p>{rule.text.replaceAll("{имя}", platform === "ozon" ? "Дорогой клиент" : "Алексей")}</p>
          <p className="card-sub">{rule.article ? "Сработает при совпадении товара и выбранного магазина."
            : rule.storeId ? "Сработает в выбранном магазине, если для товара нет своего шаблона."
              : "Сработает, если у товара и магазина нет своего шаблона."}</p>
          {platform === "wildberries" && rule.text.includes("{имя}") && <p className="card-sub">При скрытом имени: {rule.text.replaceAll("{имя}", "Дорогой клиент")}</p>}
        </div>}
        <button className="btn btn-outline wb-review-remove" type="button"
          onClick={() => setRules(current => current.filter((_, position) => position !== index))}>Удалить шаблон</button>
      </fieldset>)}
      <div className="wb-review-actions">
        <button type="button" className="btn btn-outline" disabled={busy || rules.length >= 100} onClick={addRule}>Добавить шаблон</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Сохраняем…" : "Сохранить настройки"}</button>
      </div>
    </form> : settings && <p className="card-sub">Настройки доступны владельцу и администратору.</p>}
  </section>;
}
