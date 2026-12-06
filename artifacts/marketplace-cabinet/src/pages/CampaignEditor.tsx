import { useEffect, useRef, useState, type FormEvent } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";
import { getStoreCatalog, type StoreCatalog } from "@/lib/cogs-api";
import { useSavedReport } from "@/lib/use-saved-report";
import { campaignEarlyMinutes, campaignScheduleTiming, nextCampaignInterval } from "../../../api-server/src/lib/campaign-schedule-timing";
import { formatMoscowDateTime } from "@/lib/format";

type EditableCampaign = {
  id: string; name: string; type?: string; payment?: string; strategy?: string; commands?: CampaignAction[]; placements?: string[]; budgetMode?: "daily" | "weekly";
  details?: { items?: { id: string; title?: string; sellerSku?: string }[] };
};
type Result = { accepted: boolean; campaignId: string | null; message: string };
type Candidate = { id: string; title?: string; sellerSku?: string; placementCost?: number };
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
const placementLabels: Record<string, string> = { search: "Поиск", recommendations: "Рекомендации", combined: "Единая ставка" };

type EditorProps = {
  shop: { id: number; name: string; marketplace: string }; campaign?: EditableCampaign;
  historyCampaigns?: Pick<EditableCampaign, "id" | "name">[];
  onCreated?: (id: string) => void;
};

function DraftScheduleHistory({ shop, campaigns, onCopy }: { shop: EditorProps["shop"]; campaigns: NonNullable<EditorProps["historyCampaigns"]>;
  onCopy: (draft: { hours: number[]; earlyMinutes: number } | undefined) => void }) {
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<StoreCatalog>();
  const [productId, setProduct] = useState("");
  const [campaignId, setCampaign] = useState("");
  const [early, setEarly] = useState(0);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const ozon = shop.marketplace === "ozon";
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void getStoreCatalog(controller.signal).then(setCatalog).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Каталог недоступен.");
    });
    return () => controller.abort();
  }, [open]);
  const products = (catalog?.cards ?? []).filter(card => card.storeId === shop.id && !card.archived).flatMap(card => {
    let id = card.externalId;
    if (ozon) {
      try { id = String(JSON.parse(card.marketplaceData).ozonSku ?? ""); } catch { return []; }
    }
    return /^[1-9]\d{0,19}$/.test(id) ? [{ id, name: card.cardName, sku: card.sellerSku }] : [];
  });
  const source = useSavedReport<{ sku?: string; hours?: number[]; from?: string; to?: string; pending?: boolean; stale?: boolean;
    detail?: string; missingHours?: number }>(open && campaignId && productId
    ? `/api/marketplace/promotion/${ozon ? "ozon" : "wb"}-planning/${campaignId}?` +
      new URLSearchParams({ storeId: String(shop.id), sku: productId }) : "", data => Boolean(data.pending || data.stale));
  const data = source?.data;
  const usable = data?.sku === productId && data.hours?.length === 168 && !data.stale && !data.pending && !data.detail && !data.missingHours;
  const slots = usable ? data.hours!.flatMap((value, slot) => value > 0 ? [slot] : []) : [];
  const minutes = campaignEarlyMinutes(early) ?? 0;
  const timing = slots.length ? campaignScheduleTiming(slots, minutes) : undefined;
  const next = timing?.scheduled && timing.since !== null ? { from: timing.since, until: timing.nextAt } : nextCampaignInterval(slots, minutes);
  const reset = () => { setCopied(false); onCopy(undefined); };
  return <details className="section-data-action" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Подобрать часы по заказам товара</summary>
    <p className="card-sub">{ozon ? "Ozon FBO · создание отправления, FBS · переход в обработку." : "ВБ · время заказа из ленты."} Часы по Москве.</p>
    <label>Товар <select value={productId} onChange={event => { setProduct(event.target.value); reset(); }}>
      <option value="">Выберите товар магазина</option>
      {products.map(card => <option key={card.id} value={card.id}>{card.sku} · {card.name}</option>)}
    </select></label>
    <label>Предыдущая кампания <select value={campaignId} onChange={event => { setCampaign(event.target.value); reset(); }}>
      <option value="">Выберите кампанию для проверки товара</option>
      {campaigns.map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
    </select></label>
    <label>Начало показа <select value={early} onChange={event => { setEarly(Number(event.target.value)); reset(); }}>
      {[0,15,30,45].map(minutes => <option key={minutes} value={minutes}>{minutes ? "За " + minutes + " мин." : "По расписанию"}</option>)}
    </select></label>
    {(source?.error || error) && <p role="alert">{source?.error ?? error}</p>}
    {data && <p role="status">{data.from} — {data.to} · {data.detail ?? (usable ? "История подтверждена" : "Ждём полную историю заказов")}</p>}
    {timing && <p className="card-sub">Часов с заказами · {slots.length}.
      {next && <> Запуск {formatMoscowDateTime(next.from)} · остановка {formatMoscowDateTime(next.until)} МСК.</>}</p>}
    {!!slots.length && <button type="button" className="btn btn-outline" disabled={copied} onClick={() => {
      onCopy({ hours: slots, earlyMinutes: early }); setCopied(true);
    }}>{copied ? "Часы добавлены в черновик" : "Взять часы с заказами в черновик"}</button>}
    {copied && <p className="card-sub">После создания кампании расписание откроется как черновик. Для включения потребуется сохранить его отдельно.</p>}
  </details>;
}

function CampaignPicker({ shop, campaign, selected, onSelect }: {
  shop: EditorProps["shop"]; campaign?: EditableCampaign; selected: string[]; onSelect: (ids: string[]) => void;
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
    const request = campaign
      ? workspaceRequest<{ products: Candidate[] }>("/api/marketplace/promotion/campaign-candidates?" +
        new URLSearchParams({ storeId: String(shop.id), campaignId: campaign.id }), { signal: controller.signal }).then(result => result.products)
      : getStoreCatalog(controller.signal).then(catalog => catalog.cards
        .filter(card => card.storeId === shop.id && !card.archived && /^[1-9]\d{0,15}$/.test(card.externalId))
        .map(card => ({ id: card.externalId, title: card.productName ?? card.cardName, sellerSku: card.sellerSku })));
    void request.then(value => { if (!controller.signal.aborted) setCandidates(value); })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [open, shop.id, campaign?.id]);
  const visible = candidates?.filter(item => [item.title, item.sellerSku, item.id].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    <button className="btn btn-outline" type="button" onClick={() => {
      setError(""); setCandidates(undefined); setSearch(""); setDraft(selected);
      dialog.current?.showModal(); setOpen(true);
    }}>{selected.length ? `Выбрано товаров: ${selected.length}` : "Выбрать товары"}</button>
    <dialog ref={dialog} className="campaign-picker" aria-label="Выбор товаров для кампании" onClose={() => setOpen(false)}>
      <h3>{campaign ? "Добавить товары в кампанию" : "Товары для новой кампании"}</h3>
      <p className="card-sub">Подбор из каталога магазина. Возможность добавления площадка проверяет при подтверждении.</p>
      <input className="input" type="search" aria-label="Название или артикул товара" placeholder="Название или артикул товара" value={search} onChange={event => setSearch(event.target.value)} />
      {error ? <p role="alert">{error}</p> : !candidates ? <p role="status">Загружаем каталог магазина…</p> :
        !visible?.length ? <p>Подходящие товары не найдены.</p> : <ul>
          {visible.map(item => <li key={item.id}><label><input type="checkbox" checked={draft.includes(item.id)}
            onChange={event => { const checked = event.target.checked; setDraft(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id)); }} />
            {[item.title, item.sellerSku, item.id, item.placementCost !== undefined ? "Платное размещение" : ""].filter(Boolean).join(" · ")}</label></li>)}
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
  return <CampaignManagement {...props} commands={commands} initial={commands[0]!} />;
}

function CampaignManagement(props: EditorProps & { commands: CampaignAction[]; initial: CampaignAction }) {
  const { commands, initial } = props;
  const [selected, select] = useState(initial);
  const current = commands.includes(selected) ? selected : initial;
  return <section className="campaign-management">
    <h3>Управление кампанией</h3>
    <label>Действие <select value={current} onChange={event => select(event.target.value as CampaignAction)}>
      {commands.map(command => <option key={command} value={command}>
        {command === "budget" && props.shop.marketplace === "wildberries" ? "Пополнить бюджет" : actions[command]}
      </option>)}
    </select></label>
    <CampaignForm {...props} key={current} command={current} />
  </section>;
}

export function InlineCampaignField(props: EditorProps & { command: CampaignAction; defaults?: { amount?: string; from?: string; to?: string; placement?: string; product?: string } }) {
  return <details className="campaign-inline-field"><summary>{actions[props.command]}</summary>
    <CampaignForm {...props} inline />
  </details>;
}

function CampaignForm({ shop, campaign, onCreated, command, defaults, inline, historyCampaigns }: EditorProps & {
  command: CampaignAction | "create";
  defaults?: { amount?: string; from?: string; to?: string; placement?: string; product?: string };
  inline?: boolean;
}) {
  const wb = shop.marketplace === "wildberries";
  const [selected, setSelected] = useState<string[]>(defaults?.product ? [defaults.product] : []);
  const [zone, setZone] = useState("search-and-category");
  const [limitEnabled, setLimitEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState<{ hours: number[]; earlyMinutes: number }>();
  const [review, setReview] = useState<{ body: Record<string, unknown>; label: string; products: number; amount?: string }>();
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
  const chooseProducts = (ids: string[]) => { setSelected(ids); setReview(undefined); };
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (result && !result.accepted)) return;
    const form = new FormData(event.currentTarget);
    const productIds = [...new Set([...selected, ...form.getAll("selectedProduct").map(String),
      ...String(form.get("products") ?? "").split(/[\s,;]+/).filter(Boolean)])];
    if (products && !productIds.length) { setError("Выберите хотя бы один товар."); return; }
    if (placements && !form.getAll("zones").length) { setError("Выберите место показов."); return; }
    if (command === "dates" && !form.get("from") && !form.get("to")) { setError("Укажите новую дату начала или окончания."); return; }
    const amount = String(form.get("amount") ?? "");
    setError("");
    setReview({
      body: { ...Object.fromEntries(form), productIds, placements: form.getAll("zones"), command, campaignId: campaign?.id, confirmed: true },
      label: campaign?.name ?? String(form.get("title") ?? ""),
      products: productIds.length,
      ...(amount ? { amount } : {}),
    });
  }
  async function send() {
    if (!review || busy) return;
    setBusy(true);
    setError("");
    setResult(undefined);
    try {
      const next = await workspaceRequest<Result>("/api/marketplace/promotion/campaign-command?" + new URLSearchParams({ storeId: String(shop.id) }), {
        method: "POST",
        body: JSON.stringify(review.body),
      });
      setResult(next);
      setReview(undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Проверьте кампанию в кабинете площадки.");
    } finally { setBusy(false); }
  }

  return <form className="form-grid campaign-edit-form" onSubmit={submit} onChange={() => setReview(undefined)}>
      {campaign && !inline && <h4>{actionLabel}</h4>}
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
      {command === "add" && campaign && <CampaignPicker shop={shop} campaign={campaign} selected={selected} onSelect={chooseProducts} />}
      {command === "create" && wb && <>
        <CampaignPicker shop={shop} selected={selected} onSelect={chooseProducts} />
        <details><summary>Указать артикулы ВБ вручную</summary><label>Артикулы ВБ (nmID)
          <textarea name="products" placeholder="Через пробел или с новой строки" rows={3} />
        </label></details>
      </>}
      {products && command !== "add" && command !== "create" && !defaults?.product && (productChoices?.length ? <fieldset className="campaign-product-options">
        <legend>Товары кампании</legend>
        {productChoices.map(item => <label key={item.id}><input type="checkbox" name="selectedProduct" value={item.id} />
          <span>{item.title || item.sellerSku || item.id}{item.sellerSku && item.title && <small>{item.sellerSku}</small>}</span></label>)}
      </fieldset> : <label>{wb ? "Артикулы ВБ (nmID)" : "SKU Ozon"}
        <textarea name="products" placeholder="Через пробел или с новой строки" rows={3} required />
      </label>)}
      {command === "dates" && <><label>Дата начала <input type="date" name="from" defaultValue={defaults?.from} /></label><label>Дата окончания <input type="date" name="to" defaultValue={defaults?.to} /></label></>}
      {command === "budget" && wb && <label>Источник средств <select name="funding"><option value="0">Счёт</option><option value="1">Баланс</option><option value="3">Бонусы</option></select></label>}
      {command === "bid" && wb && <label>Место показов <select name="placement" defaultValue={defaults?.placement}>
        {bidPlacements.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>}
      {command === "daily-limit" && <>
        <label>Дневной лимит <select name="enabled" value={limitEnabled ? "on" : "off"} onChange={event => setLimitEnabled(event.target.value === "on")}>
          <option value="on">Установить лимит</option><option value="off">Снять лимит</option>
        </select></label>
        {limitEnabled && <label><input name="carryOver" type="checkbox" /> Переносить остаток на следующий день</label>}
      </>}
      {topPosition ? <label>{amountLabel}<select name="amount" defaultValue={defaults?.amount}>
        {["4", "12", "20", "30"].map(position => <option key={position}>{position}</option>)}
      </select></label> : (command === "budget" || command === "bid" || (command === "create" && !wb) ||
        (command === "daily-limit" && limitEnabled)) && <label>{amountLabel}<input name="amount" inputMode="decimal" defaultValue={defaults?.amount} required /></label>}
      {command === "add" && targetDrr && <label>{amountLabel} <input name="amount" inputMode="decimal" placeholder="По умолчанию у площадки" /></label>}
      {error && <p role="alert" className="info-banner">{error}</p>}
      {result && <p role="status">{result.message}</p>}
      {review ? <section className="section-data-action" aria-label="Что отправим площадке">
        <h4>{actionLabel} · {shop.name}</h4>
        {review.label && <p>{review.label}</p>}
        {review.amount && <p>{amountLabel} · {review.amount}</p>}
        {review.products > 0 && <p>Товаров · {review.products}</p>}
        {Array.isArray(review.body.placements) && review.body.placements.length > 0 &&
          <p>Места показов · {review.body.placements.map(key => placementLabels[String(key)] ?? String(key)).join(' · ')}</p>}
        {command === "dates" && <p>{[review.body.from, review.body.to].filter(Boolean).map(String).join(' — ')}</p>}
        {command === "create" && !wb && <p className="card-sub">После создания откройте кампанию и добавьте товары.</p>}
        <div className="header-actions">
          <button type="button" disabled={busy} className="btn btn-outline" onClick={() => setReview(undefined)}>Вернуться к настройкам</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>
            {busy ? "Ждём ответ площадки…" : "Подтвердить и отправить"}
          </button>
        </div>
      </section> : <button type="submit" className="btn btn-primary" disabled={busy || Boolean(result)}>
        {inline && !["start", "pause", "stop", "add", "remove"].includes(command) ? "Проверить изменения" : actionLabel}
      </button>}
      {command === "create" && !result && !!historyCampaigns?.length && <DraftScheduleHistory shop={shop} campaigns={historyCampaigns} onCopy={setScheduleDraft} />}
      {result?.accepted && result.campaignId && onCreated && <button type="button" className="btn btn-outline" onClick={() => {
        if (scheduleDraft) sessionStorage.setItem(`campaign-draft:${shop.id}:${result.campaignId}`, JSON.stringify(scheduleDraft));
        onCreated(result.campaignId!);
      }}>Открыть созданную кампанию</button>}
      {result && (campaign || result.campaignId === null) && <button type="button" className="btn btn-outline" onClick={() => setResult(undefined)}>Подготовить новое действие</button>}
    </form>;
}
