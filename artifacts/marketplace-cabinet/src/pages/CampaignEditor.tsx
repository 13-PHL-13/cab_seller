import { useEffect, useRef, useState, type FormEvent } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";

type EditableCampaign = {
  id: string; name: string; type?: string; payment?: string; strategy?: string; commands?: CampaignAction[]; placements?: string[]; budgetMode?: "daily" | "weekly";
  details?: { items?: { id: string; title?: string; sellerSku?: string }[] };
};
type Result = { accepted: boolean; campaignId: string | null; message: string };
type Candidate = { id: string; title?: string; sellerSku?: string };
type BidAdvice = { top?: number | null; middle?: number | null; base?: number | null; current?: string | null; detail?: string };
const actions = {
  rename: "Переименовать",
  dates: "Изменить даты",
  budget: "Изменить бюджет",
  "daily-limit": "Изменить дневной лимит",
  placements: "Настроить места показов",
  add: "Добавить товары",
  remove: "Убрать товары",
  bid: "Изменить ставки",
  start: "Запустить кампанию",
  pause: "Приостановить кампанию",
  stop: "Завершить кампанию",
} as const;
export type CampaignAction = keyof typeof actions;
const placementLabels = { search: "Поиск", recommendations: "Рекомендации", combined: "Единая ставка" };

type EditorProps = {
  shop: { id: number; name: string; marketplace: string }; campaign?: EditableCampaign;
  onCreated?: (id: string) => void;
};

function CampaignPicker({ shop, campaign, selected, onSelect }: {
  shop: EditorProps["shop"]; campaign: EditableCampaign; selected: string[]; onSelect: (ids: string[]) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ storeId: String(shop.id), campaignId: campaign.id });
    void workspaceRequest<{ products: Candidate[] }>("/api/marketplace/promotion/campaign-candidates?" + params, {
      signal: controller.signal,
    }).then(value => { if (!controller.signal.aborted) setCandidates(value.products); })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [open, shop.id, campaign.id]);
  const visible = candidates?.filter(item => [item.title, item.sellerSku, item.id].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    <button className="btn btn-outline" type="button" onClick={() => {
      setError(""); setCandidates(undefined); setSearch(""); setDraft(selected);
      dialog.current?.showModal(); setOpen(true);
    }}>{selected.length ? `Выбрано товаров: ${selected.length}` : "Выбрать товары"}</button>
    <dialog ref={dialog} className="campaign-picker" aria-label="Выбор товаров для кампании" onClose={() => setOpen(false)}>
      <h3>Добавить товары в кампанию</h3>
      <p className="card-sub">Подбор из каталога магазина. Возможность добавления площадка проверяет при подтверждении.</p>
      <input className="input" type="search" aria-label="Название или артикул товара" placeholder="Название или артикул товара" value={search} onChange={event => setSearch(event.target.value)} />
      {error ? <p role="alert">{error}</p> : !candidates ? <p role="status">Загружаем каталог магазина…</p> :
        !visible?.length ? <p>Подходящие товары не найдены.</p> : <ul>
          {visible.map(item => <li key={item.id}><label><input type="checkbox" checked={draft.includes(item.id)}
            onChange={event => { const checked = event.target.checked; setDraft(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id)); }} />
            {[item.title, item.sellerSku, item.id].filter(Boolean).join(" · ")}</label></li>)}
        </ul>}
      <div className="header-actions">
        <button type="button" className="btn btn-outline" onClick={() => dialog.current?.close()}>Закрыть</button>
        <button type="button" className="btn btn-primary" disabled={!candidates} onClick={() => {
          onSelect(draft.filter(id => candidates?.some(item => item.id === id))); dialog.current?.close();
        }}>Выбрать · {draft.length}</button>
      </div>
    </dialog>
  </>;
}

export default function CampaignEditor(props: EditorProps) {
  if (!props.campaign) return <details className="section-data-action campaign-editor">
    <summary className="btn btn-card-action">Новая рекламная кампания</summary>
    <CampaignForm {...props} command="create" />
  </details>;
  const commands = props.campaign.commands ?? [];
  if (!commands.length) return <p className="card-sub">Для этой кампании площадка не предоставляет действий через API.</p>;
  return <div className="campaign-edit-grid">
    {commands.map(command => <CampaignForm {...props} key={command} command={command} />)}
  </div>;
}

function CampaignForm({ shop, campaign, onCreated, command }: EditorProps & { command: CampaignAction | "create" }) {
  const wb = shop.marketplace === "wildberries";
  const [selected, setSelected] = useState<string[]>([]);
  const [bidProduct, setBidProduct] = useState("");
  const [bidAdvice, setBidAdvice] = useState<BidAdvice>();
  const [bidLoading, setBidLoading] = useState(false);
  const [zone, setZone] = useState("search-and-category");
  const [limitEnabled, setLimitEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const actionLabel = command === "create" ? "Создать кампанию" : command === "budget" && wb ? "Пополнить бюджет" : actions[command];
  const products = command === "add" || command === "remove" || command === "bid" || (command === "create" && wb);
  const placements = wb && (command === "create" || command === "placements");
  const productChoices = command === "remove" || command === "bid" ? campaign?.details?.items : undefined;
  const bidPlacements = Object.entries(placementLabels).filter(([key]) => !campaign?.placements?.length || campaign.placements.includes(key));
  const topPosition = command === "bid" && campaign?.strategy === "TOP_PROMOTION";
  const targetDrr = campaign?.strategy === "TARGET_CIR" && (command === "bid" || command === "add");
  const amountLabel = command === "daily-limit" ? "Дневной лимит, ₽"
    : targetDrr ? "Целевой ДРР, %"
      : topPosition ? "Позиция в поиске"
        : command === "bid" ? "Ставка, ₽" : wb ? "Сумма пополнения, ₽"
          : campaign?.budgetMode === "daily" ? "Дневной бюджет, ₽" : "Недельный бюджет, ₽";
  const canCheckBid = wb && command === "bid" && (campaign?.payment || campaign?.type)?.toLowerCase() === "cpc";
  async function checkBid() {
    if (!campaign || !bidProduct || bidLoading) return;
    setBidLoading(true);
    setBidAdvice(undefined);
    try {
      const params = new URLSearchParams({ storeId: String(shop.id), campaignId: campaign.id, sku: bidProduct });
      setBidAdvice(await workspaceRequest<BidAdvice>("/api/marketplace/promotion/campaign-bid?" + params));
    } catch (reason) {
      setBidAdvice({ detail: reason instanceof Error ? reason.message : "Рекомендация ВБ недоступна." });
    } finally { setBidLoading(false); }
  }
  const currentBid = bidAdvice?.current ? Number(bidAdvice.current.replace(/[^\d,.]/g, "").replace(",", ".")) : NaN;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (result && !result.accepted)) return;
    const form = new FormData(event.currentTarget);
    const productIds = [...new Set([...selected, ...form.getAll("selectedProduct").map(String),
      ...String(form.get("products") ?? "").split(/[\s,;]+/).filter(Boolean)])];
    if (products && !productIds.length) { setError("Выберите хотя бы один товар."); return; }
    if (placements && !form.getAll("zones").length) { setError("Выберите место показов."); return; }
    if (command === "dates" && !form.get("from") && !form.get("to")) { setError("Укажите новую дату начала или окончания."); return; }
    const amount = form.get("amount");
    const details = [campaign?.name ?? form.get("title"), amount ? amountLabel + " — " + amount : "", products ? `Товаров: ${productIds.length}` : ""].filter(Boolean);
    if (!window.confirm(`${actionLabel}\n${shop.name}\n${details.join("\n")}`)) return;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      const next = await workspaceRequest<Result>("/api/marketplace/promotion/campaign-command?" + new URLSearchParams({ storeId: String(shop.id) }), {
        method: "POST",
        body: JSON.stringify({ ...Object.fromEntries(form), productIds, placements: form.getAll("zones"), command, campaignId: campaign?.id, confirmed: true }),
      });
      setResult(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Проверьте кампанию в кабинете площадки.");
    } finally { setBusy(false); }
  }

  return <form className="form-grid campaign-edit-form" onSubmit={submit}>
      {campaign && <h4>{actionLabel}</h4>}
      {(command === "create" || command === "rename") && <label>Название <input name="title" maxLength={100} defaultValue={campaign?.name} required /></label>}
      {command === "create" && wb && <label>Оплата <select name="payment"><option value="cpc">За клик</option><option value="cpm">За показы</option></select></label>}
      {command === "create" && !wb && <>
        <label>Места показов <select name="placement" value={zone} onChange={event => setZone(event.target.value)}>
          <option value="search-and-category">Поиск и рекомендации</option><option value="search">Поиск</option>
        </select></label>
        <label>Стратегия <select name="strategy" key={zone}>{zone === "search" ? <>
          <option value="TOP_MAX_CLICKS">Максимум кликов в поиске</option><option value="TOP_PROMOTION">Вывод в топ</option>
        </> : <>
          <option value="MAX_CLICKS">Максимум кликов в поиске и рекомендациях</option><option value="TARGET_BIDS">Средняя стоимость клика</option>
          <option value="TARGET_CIR">Целевой расход</option>
        </>}</select></label>
      </>}
      {placements && <fieldset><legend>Места показов</legend>
        <label><input type="checkbox" name="zones" value="search" defaultChecked={campaign?.placements?.includes("search") ?? true} /> Поиск</label>
        <label><input type="checkbox" name="zones" value="recommendations" defaultChecked={campaign?.placements?.includes("recommendations") ?? false} /> Рекомендации</label>
      </fieldset>}
      {command === "add" && campaign && <CampaignPicker shop={shop} campaign={campaign} selected={selected} onSelect={setSelected} />}
      {products && command !== "add" && (productChoices?.length ? <label>Товары кампании
        <select name="selectedProduct" multiple size={Math.min(productChoices.length + 1, 6)} required
          onChange={event => { setBidProduct(event.target.selectedOptions.length === 1 ? event.target.value : ""); setBidAdvice(undefined); }}>
          {productChoices.map(item => <option key={item.id} value={item.id}>{[item.title, item.sellerSku, item.id].filter(Boolean).join(" · ")}</option>)}
        </select>
      </label> : <label>{wb ? "Артикулы ВБ (nmID)" : "SKU Ozon"}
        <textarea name="products" placeholder="Через пробел или с новой строки" rows={3} required />
      </label>)}
      {command === "dates" && <><label>Новая дата начала <input type="date" name="from" /></label><label>Новая дата окончания <input type="date" name="to" /></label></>}
      {command === "budget" && wb && <label>Источник средств <select name="funding"><option value="0">Счёт</option><option value="1">Баланс</option><option value="3">Бонусы</option></select></label>}
      {command === "bid" && wb && <label>Место показов <select name="placement">
        {bidPlacements.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>}
      {canCheckBid && <>
        <button className="btn btn-outline" type="button" disabled={!bidProduct || bidLoading} onClick={() => void checkBid()}>
          {bidLoading ? "Запрашиваем рекомендацию…" : "Проверить ставку выбранного товара"}
        </button>
        {bidAdvice && <div role="status">
          {bidAdvice.detail ?? (bidAdvice.base == null ? "ВБ пока не рассчитал ставку для позиций 11–34." : <>
            <span>Рекомендация ВБ для позиций 11–34 · {bidAdvice.base.toLocaleString("ru-RU")}{bidAdvice.current?.includes("₽") ? " ₽" : ""}</span>
            {Number.isFinite(currentBid) && <p>Текущая ставка поиска {currentBid < bidAdvice.base ? "ниже рекомендации" : currentBid > bidAdvice.base ? "выше рекомендации" : "совпадает с рекомендацией"}.</p>}
          </>)}
        </div>}
      </>}
      {command === "daily-limit" && <>
        <label>Дневной лимит <select name="enabled" value={limitEnabled ? "on" : "off"} onChange={event => setLimitEnabled(event.target.value === "on")}>
          <option value="on">Установить лимит</option><option value="off">Снять лимит</option>
        </select></label>
        {limitEnabled && <label><input name="carryOver" type="checkbox" /> Переносить остаток на следующий день</label>}
      </>}
      {topPosition ? <label>{amountLabel}<select name="amount">
        {["4", "12", "20", "30"].map(position => <option key={position}>{position}</option>)}
      </select></label> : (command === "budget" || command === "bid" || (command === "create" && !wb) ||
        (command === "daily-limit" && limitEnabled)) && <label>{amountLabel}<input name="amount" inputMode="decimal" required /></label>}
      {command === "add" && targetDrr && <label>{amountLabel} <input name="amount" inputMode="decimal" placeholder="По умолчанию у площадки" /></label>}
      {error && <p role="alert" className="info-banner">{error}</p>}
      {result && <p role="status">{result.message}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy || Boolean(result)}>{busy ? "Ждём ответ площадки…" : actionLabel}</button>
      {result?.accepted && result.campaignId && onCreated && <button type="button" className="btn btn-outline" onClick={() => onCreated(result.campaignId!)}>Открыть созданную кампанию</button>}
      {result && (campaign || result.campaignId === null) && <button type="button" className="btn btn-outline" onClick={() => setResult(undefined)}>Подготовить новое действие</button>}
    </form>;
}
