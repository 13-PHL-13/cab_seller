import { useEffect, useState, type FormEvent } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";

type Rule = { storeId: number | null; article: string; text: string };
type Settings = { editable: boolean; enabledAt: string | null; rules: Rule[] };
const endpoint = "/api/marketplace/inbox/reply-rules";
const blank = (): Rule => ({ storeId: null, article: "", text: "" });

export default function WbReviewReplies({ stores }: { stores: { id: number; storeName: string }[] }) {
  const [settings, setSettings] = useState<Settings>();
  const [rules, setRules] = useState<Rule[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  function assign(data: Settings) {
    setSettings(data); setRules(data.rules); setEnabled(Boolean(data.enabledAt));
  }
  useEffect(() => {
    const controller = new AbortController();
    void workspaceRequest<Settings>(endpoint, { signal: controller.signal }).then(assign)
      .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, []);
  const update = (index: number, patch: Partial<Rule>) =>
    setRules(current => current.map((rule, position) => position === index ? { ...rule, ...patch } : rule));
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !settings?.editable) return;
    if (enabled && !settings.enabledAt && !window.confirm("Отправлять шаблоны автоматически на новые отзывы ВБ с оценкой 5 звёзд?")) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await workspaceRequest<Settings>(endpoint, { method: "PUT", body: JSON.stringify({ enabled, rules }) });
      assign(result);
      setMessage(result.enabledAt ? "Автоответы включены для новых отзывов на 5 звёзд." : "Шаблоны сохранены. Автоответы выключены.");
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <section className="card" id="wb-review-auto-replies" aria-label="Настройки автоответов">
    <h2>{settings?.enabledAt ? "Автоответы включены" : settings?.editable ? "Автоответы выключены" : error || settings ? "Статус недоступен" : "Проверяем статус…"}</h2>
    <p className="card-sub">Для отправки нужен API-токен ВБ «Вопросы и отзывы» с правами чтения и записи.</p>
    <p className="card-sub">Для нового отзыва без ответа проверяем шаблон товара, затем магазина, затем общий. При скрытом имени подставим «Дорогой клиент».</p>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {settings?.editable ? <form onSubmit={save} className="form-grid">
      <label><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> Отправлять автоматически на новые отзывы</label>
      {rules.map((rule, index) => <fieldset key={index} className="card">
        <legend>{rule.article ? "Ответ для товара" : rule.storeId === null ? "Общий ответ" : "Ответ для магазина"}</legend>
        <label>Магазин <select value={rule.storeId ?? ""} onChange={event => update(index, { storeId: event.target.value ? Number(event.target.value) : null })}>
          <option value="">Все магазины ВБ</option>{stores.map(store => <option key={store.id} value={store.id}>{store.storeName}</option>)}
        </select></label>
        <label>Артикул продавца <input value={rule.article} maxLength={160} placeholder="Пустое поле — для всех товаров"
          onChange={event => update(index, { article: event.target.value })} /></label>
        <label>Текст ответа <textarea rows={3} required maxLength={4000} value={rule.text} onChange={event => update(index, { text: event.target.value })} /></label>
        <p className="card-sub">Предпросмотр · {rule.text.replaceAll("{имя}", "Алексей") || "Добавьте текст ответа"}</p>
        <div className="header-actions">
          <button className="btn btn-outline" type="button" onClick={() => update(index, { text: rule.text + "{имя}" })}>Вставить имя</button>
          <button className="btn btn-outline" type="button" onClick={() => setRules(current => current.filter((_, position) => position !== index))}>Удалить шаблон</button>
        </div>
      </fieldset>)}
      <div className="header-actions">
        <button type="button" className="btn btn-outline" disabled={rules.length >= 100} onClick={() => setRules(current => [...current, blank()])}>Добавить шаблон</button>
        <button type="submit" className="btn btn-primary" disabled={busy}>Сохранить настройки</button>
      </div>
    </form> : settings && <p className="card-sub">Настройки доступны владельцу и администратору.</p>}
  </section>;
}
