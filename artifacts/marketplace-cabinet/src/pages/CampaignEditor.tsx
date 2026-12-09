import WindowClose from "@/components/WindowClose";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";
import { getStoreCatalog, type StoreCatalog } from "@/lib/cogs-api";
import { useSavedReport } from "@/lib/use-saved-report";
import { campaignEarlyMinutes, campaignScheduleTiming, nextCampaignInterval } from "../../../api-server/src/lib/campaign-schedule-timing";
import { formatMoscowDateTime } from "@/lib/format";
import CampaignScheduleTemplates, { useCampaignScheduleTemplates } from "./CampaignScheduleTemplates";
import { downloadCostTemplate } from "@/commerce/costs-controls.js";

type EditableCampaign = {
  id: string; name: string; type?: string; payment?: string; strategy?: string; commands?: CampaignAction[]; placements?: string[]; budgetMode?: "daily" | "weekly";
  scheduleEnabled?: boolean;
  details?: { items?: { id: string; title?: string; sellerSku?: string }[] };
};
type Result = { accepted: boolean; campaignId: string | null; message: string };
type Candidate = { id: string; title?: string; sellerSku?: string; placementCost?: number; image?: string | null;
  availableStock?: number | null; stockPartial?: boolean };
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
  initialProducts?: string[];
  onAccepted?: () => void;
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
  const past = useCampaignScheduleTemplates(open);
  const schedules = new Set(past?.data?.items.filter(item => item.storeId === shop.id).map(item => item.id));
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
      {campaigns.filter(campaign => schedules.has(campaign.id)).map(campaign => <option key={campaign.id} value={campaign.id}>{campaign.name}</option>)}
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
    let timer: number | undefined;
    async function load() {
      try {
        const result = campaign
          ? await workspaceRequest<{ products: Candidate[]; stockPending?: boolean }>("/api/marketplace/promotion/campaign-candidates?" +
            new URLSearchParams({ storeId: String(shop.id), campaignId: campaign.id }), { signal: controller.signal })
          : await loadWbCampaignCatalog(shop.id, controller.signal);
        if (controller.signal.aborted) return;
        setCandidates(result.products);
        setError("");
        if (result.stockPending) timer = window.setTimeout(load, 45_000);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Каталог пока не загрузился.");
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [open, shop.id, campaign?.id]);
  const visible = candidates?.filter(item => [item.title, item.sellerSku, item.id].join(" ").toLowerCase().includes(search.trim().toLowerCase()));
  return <>
    <button className="btn btn-outline" type="button" onClick={() => {
      setError(""); setCandidates(undefined); setSearch(""); setDraft(selected);
      dialog.current?.showModal(); setOpen(true);
    }}>{selected.length ? `Выбрано товаров: ${selected.length}` : "Выбрать товары"}</button>
    <dialog ref={dialog} className="campaign-picker" aria-label="Выбор товаров для кампании" onClose={() => setOpen(false)}>
      <div className="window-title"><h3>{campaign ? "Добавить товары в кампанию" : "Товары для новой кампании"}</h3><WindowClose onClose={()=>dialog.current?.close()}/></div>
      <p className="card-sub">Подбор из каталога магазина. Возможность добавления площадка проверяет при подтверждении.</p>
      <input className="input" type="search" aria-label="Название или артикул товара" placeholder="Название или артикул товара" value={search} onChange={event => setSearch(event.target.value)} />
      {error ? <p role="alert">{error}</p> : !candidates ? <p role="status">Загружаем каталог магазина…</p> :
        !visible?.length ? <p>Подходящие товары не найдены.</p> : <ul>
          {visible.map(item => <li key={item.id}><label className="campaign-catalog-product"><input type="checkbox" checked={draft.includes(item.id)}
            disabled={!campaign && !draft.includes(item.id) && item.availableStock === 0 && !item.stockPartial}
            onChange={event => { const checked = event.target.checked; setDraft(previous => checked ? [...previous, item.id] : previous.filter(id => id !== item.id)); }} />
            <CampaignProductLabel item={item} showStock={!campaign} /></label></li>)}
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

const wbArticle = /^[1-9]\d{0,15}$/;
const templateTitle = "Товары для кампании ВБ";
const templateArticle = "Артикул ВБ (nmID)";
function loadWbCampaignCatalog(storeId: number, signal: AbortSignal) {
  return getStoreCatalog(signal, false, true, true, "wildberries", storeId).then(catalog => ({
    stockPending:catalog.shops.find(shop=>shop.id===storeId)?.stockPending,
    products:catalog.cards.filter(card => card.storeId === storeId && !card.archived && wbArticle.test(card.externalId))
      .map(card => ({ id:card.externalId, title:card.productName ?? card.cardName, sellerSku:card.sellerSku,
        image:card.image, availableStock:card.availableStock, stockPartial:card.stockPartial })),
  }));
}

export function CampaignProductLabel({ item, showStock }: { item: Candidate; showStock: boolean }) {
  const stock = item.availableStock == null || (item.availableStock === 0 && item.stockPartial)
    ? "Остаток пока не подтверждён" : item.availableStock === 0 ? "Нет в наличии · 0 шт."
      : "Доступно · " + item.availableStock + " шт." + (item.stockPartial ? " по доступным складам" : "");
  return <>
    {item.image && <img className="campaign-catalog-image" src={item.image} alt="" loading="lazy" />}
    <span><strong>{item.title || item.sellerSku || item.id}</strong>
      <small className="card-sub">{[item.sellerSku, item.id, item.placementCost !== undefined ? "Платное размещение" : ""].filter(Boolean).join(" · ")}</small>
      {showStock && <small className="campaign-stock-label" data-in-stock={Boolean(item.availableStock && item.availableStock > 0)}>
        {stock}
      </small>}
    </span>
  </>;
}

function WbManualCampaignProducts({ storeId }: { storeId: number }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Candidate[]>();
  const [entries, setEntries] = useState([""]);
  const [error, setError] = useState("");
  const [fileStatus, setFileStatus] = useState("");
  const fileVersion = useRef(0);
  useEffect(() => {
    if (!open || items) return;
    const control = new AbortController();
    void loadWbCampaignCatalog(storeId, control.signal).then(value => {
      if (!control.signal.aborted) setItems(value.products);
    }).catch(() => { if (!control.signal.aborted) setError("Каталог и остатки пока не загрузились."); });
    return () => control.abort();
  }, [open, items, storeId]);
  useEffect(() => () => { fileVersion.current++; }, []);
  async function importTemplate(file: File) {
    setError(""); setFileStatus("");
    const version = ++fileVersion.current;
    try {
      if (!/\.xlsx$/i.test(file.name)) throw new Error("Выберите файл XLSX по нашему шаблону.");
      const { readTabularFile } = await import("@/commerce/costs-file.js");
      const rows = await readTabularFile(file) as string[][];
      if (version !== fileVersion.current) return;
      if (rows[0]?.[0] !== templateTitle || rows[1]?.[0] !== templateArticle ||
          rows.some(row => row.slice(1).some(cell => String(cell ?? "").trim()))) {
        throw new Error("Файл не соответствует шаблону. Скачайте шаблон и заполните столбец «Артикул ВБ (nmID)».");
      }
      const articles = rows.slice(2).map(row => String(row[0] ?? "").trim()).filter(Boolean);
      if (!articles.length || articles.length > 50 || articles.some(id => !wbArticle.test(id) || !Number.isSafeInteger(Number(id)))) {
        throw new Error("В шаблоне должно быть от 1 до 50 числовых артикулов ВБ.");
      }
      setEntries([...new Set(articles)]);
      setFileStatus("Проверены артикулы из шаблона · " + new Set(articles).size + ".");
    } catch (reason) {
      if (version === fileVersion.current) setError(reason instanceof Error ? reason.message : "Не удалось открыть XLSX.");
    }
  }
  return <details className="section-data-action" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Ввести артикулы ВБ вручную или из Excel</summary>
    <p className="card-sub">Впишите номер карточки ВБ. Для найденных в каталоге товаров покажем название и остаток.</p>
    {entries.map((entry, index) => {
      const id = entry.trim(), article = items?.find(item => item.id === id);
      return <div className="campaign-manual-product" key={index}>
        <label className="form-field">Артикул ВБ {index + 1}<input name="wbProduct" className="input"
          inputMode="numeric" maxLength={16} autoComplete="off" value={entry} onChange={event => {
            const value = event.target.value; setEntries(before => before.map((text, i) => i === index ? value : text));
          }} /></label>
        {article ? <span className="campaign-catalog-product"><CampaignProductLabel item={article} showStock /></span>
          : id && <small className="card-sub">{!wbArticle.test(id) ? "Введите числовой артикул ВБ." :
            items ? "Артикул пока не найден в каталоге этого магазина." : "Загружаем каталог."}</small>}
        {entries.length > 1 && <button type="button" className="btn btn-outline" onClick={() => setEntries(before => before.filter((_, i) => i !== index))}>
          Убрать строку {index + 1}</button>}
      </div>;
    })}
    <div className="header-actions">
      <button type="button" className="btn btn-outline" disabled={entries.length >= 50} onClick={() => setEntries(before => [...before,""])}>Добавить артикул</button>
      <button type="button" className="btn btn-outline" onClick={() =>
        downloadCostTemplate([[templateTitle],[templateArticle],[""]], "Товары для кампании ВБ.xlsx", false)}>Скачать шаблон Excel</button>
    </div>
    <label className="campaign-file-picker"><strong>Загрузить заполненный шаблон</strong>
      <span>Файл Excel (.xlsx) с артикулами ВБ</span>
      <input type="file" accept=".xlsx" onChange={event => {
        const file = event.currentTarget.files?.[0];
        if (file) void importTemplate(file);
        event.currentTarget.value = "";
      }} /></label>
    {error && <p role="alert">{error}</p>}
    {fileStatus && <p role="status">{fileStatus}</p>}
  </details>;
}

export default function CampaignEditor(props: EditorProps) {
  if (!props.campaign) return <details className="section-data-action campaign-editor">
    <summary className="btn btn-primary">Новая рекламная кампания</summary>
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
  const needsScheduleNote = props.command === "start" && props.campaign?.scheduleEnabled;
  return <div className={needsScheduleNote ? "campaign-start-scheduled" : undefined}>
    <details className="campaign-inline-field"><summary>{actions[props.command]}{needsScheduleNote ? " *" : ""}</summary>
      <CampaignForm {...props} inline />
    </details>
    {needsScheduleNote && <p className="card-sub">* Кампания работает по расписанию и может быть на паузе. Ручной запуск отключит расписание, выбранные часы сохранятся.</p>}
  </div>;
}

export function CampaignForm({ shop, campaign, onCreated, onAccepted, initialProducts, command, defaults, inline, historyCampaigns }: EditorProps & {
  command: CampaignAction | "create";
  defaults?: { amount?: string; from?: string; to?: string; placement?: string; product?: string };
  inline?: boolean;
}) {
  const wb = shop.marketplace === "wildberries";
  const [selected, setSelected] = useState<string[]>(defaults?.product ? [defaults.product] : initialProducts ?? []);
  const [zone, setZone] = useState("search-and-category");
  const [payment, setPayment] = useState("cpc");
  const [unifiedBid, setUnifiedBid] = useState(false);
  const [limitEnabled, setLimitEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const [scheduleDraft, setScheduleDraft] = useState<{ hours: number[]; earlyMinutes: number }>();
  const [review, setReview] = useState<{ body: Record<string, unknown>; label: string; products: number; amount?: string }>();
  const actionLabel = command === "create" ? "Создать кампанию" : command === "budget" && wb ? "Пополнить бюджет" : actions[command];
  const products = command === "add" || command === "remove" || command === "bid" || (command === "create" && wb);
  const unified = payment === "cpm" && unifiedBid;
  const placements = wb && ((command === "create" && !unified) || command === "placements");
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
    if (command === "create") {
      form.set("title", String(form.get("campaignTitle") ?? "").trim());
      form.delete("campaignTitle");
      if (!form.get("title")) { setError("Введите название кампании."); return; }
    }
    const manualIds = form.getAll("wbProduct").map(value => String(value).trim()).filter(Boolean);
    if (manualIds.some(id => !wbArticle.test(id) || !Number.isSafeInteger(Number(id)))) { setError("Проверьте артикулы ВБ в отдельных полях."); return; }
    form.delete("wbProduct");
    const productIds = [...new Set([...selected, ...manualIds, ...form.getAll("selectedProduct").map(String),
      ...String(form.get("products") ?? "").split(/[\s,;]+/).filter(Boolean)])];
    if (command === "create" && wb && productIds.length > 50) { setError("В одну кампанию можно выбрать до 50 товаров."); return; }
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
      if (next.accepted) onAccepted?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Проверьте кампанию в кабинете площадки.");
    } finally { setBusy(false); }
  }

  return <form className="form-grid campaign-edit-form" onSubmit={submit} onChange={() => setReview(undefined)}>
      {campaign && !inline && <h4>{actionLabel}</h4>}
      {command === "start" && campaign?.scheduleEnabled && !inline && <p className="card-sub">
        * Кампания работает по расписанию и сейчас может быть на паузе. Ручной запуск отключит расписание, выбранные часы сохранятся.
      </p>}
      {(command === "create" || command === "rename") && <label className="form-field campaign-title-field"><strong>Название кампании</strong>
        <input className="input" name={command === "create" ? "campaignTitle" : "title"} autoComplete="off" maxLength={100}
          placeholder="Например, Чехлы · поиск · декабрь" defaultValue={campaign?.name}
          title="Укажите название, по которому вы найдёте кампанию в списке." required />
        <small>По названию вы сможете найти кампанию в списке.</small>
      </label>}
      {command === "create" && wb && <>
        <label>Оплата <select name="payment" value={payment} onChange={event => {
          setPayment(event.target.value); setReview(undefined);
        }}><option value="cpc">За клик</option><option value="cpm">За показы</option></select></label>
        {payment === "cpm" && <label>Тип ставки
          <select name="bidType" value={unified ? "unified" : "manual"} onChange={event => {
            setUnifiedBid(event.target.value === "unified"); setReview(undefined);
          }}><option value="manual">Ручная ставка</option><option value="unified">Единая ставка</option></select>
        </label>}
        {unified && <p className="card-sub">ВБ использует одну ставку для поиска, каталога и рекомендаций.</p>}
      </>}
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
        <label><input type="checkbox" name="zones" value="search" defaultChecked={command === "create" || Boolean(campaign?.placements?.includes("search"))} /> Поиск</label>
        <label><input type="checkbox" name="zones" value="recommendations" defaultChecked={command === "create" || Boolean(campaign?.placements?.includes("recommendations"))} /> Рекомендации</label>
      </fieldset>}
      {command === "add" && campaign && <CampaignPicker shop={shop} campaign={campaign} selected={selected} onSelect={chooseProducts} />}
      {command === "create" && wb && <>
        <CampaignPicker shop={shop} selected={selected} onSelect={chooseProducts} />
        <WbManualCampaignProducts storeId={shop.id} />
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
        {command === "create" && wb && <p>{review.body.payment === "cpc" ? "Оплата за клик"
          : review.body.bidType === "unified" ? "За показы · единая ставка" : "За показы · ручная ставка"}</p>}
        {Array.isArray(review.body.placements) && review.body.placements.length > 0 &&
          <p>Места показов · {review.body.placements.map(key => placementLabels[String(key)] ?? String(key)).join(' · ')}</p>}
        {command === "dates" && <p>{[review.body.from, review.body.to].filter(Boolean).map(String).join(' — ')}</p>}
        {command === "create" && !wb && <p className="card-sub">{review.products ? "Ozon создаёт кампанию отдельно. Выбранные товары будут готовы к добавлению в её настройках." : "После создания откройте кампанию и добавьте товары."}</p>}
        <div className="header-actions">
          <button type="button" disabled={busy} className="btn btn-outline" onClick={() => setReview(undefined)}>Вернуться к настройкам</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>
            {busy ? "Ждём ответ площадки…" : "Подтвердить и отправить"}
          </button>
        </div>
      </section> : <button type="submit" className="btn btn-primary" disabled={busy || Boolean(result)}>
        {inline && !["start", "pause", "stop", "add", "remove"].includes(command) ? "Проверить изменения" : actionLabel}
      </button>}
      {command === "create" && !result && <>
        <CampaignScheduleTemplates onCopy={setScheduleDraft} />
        {!!historyCampaigns?.length && <DraftScheduleHistory shop={shop} campaigns={historyCampaigns} onCopy={draft => {
          if (draft) setScheduleDraft(draft);
        }} />}
      </>}
      {result?.accepted && result.campaignId && onCreated && <button type="button" className="btn btn-outline" onClick={() => {
        if (scheduleDraft) sessionStorage.setItem(`campaign-draft:${shop.id}:${result.campaignId}`, JSON.stringify(scheduleDraft));
        if (!wb && selected.length) sessionStorage.setItem(`campaign-products:${shop.id}:${result.campaignId}`, JSON.stringify(selected));
        onCreated(result.campaignId!);
      }}>Открыть созданную кампанию</button>}
      {result && (campaign || result.campaignId === null) && <button type="button" className="btn btn-outline" onClick={() => setResult(undefined)}>Подготовить новое действие</button>}
    </form>;
}
