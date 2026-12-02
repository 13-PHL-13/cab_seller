import { useState, type FormEvent } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";

type EditableCampaign = {
  id: string; name: string; strategy?: string; commands?: CampaignAction[]; placements?: string[]; budgetMode?: "daily" | "weekly";
  details?: { items?: { id: string; title?: string; sellerSku?: string }[] };
};
type Result = { accepted: boolean; campaignId: string | null; message: string };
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

export default function CampaignEditor({ shop, campaign, onCreated }: {
  shop: { id: number; name: string; marketplace: string }; campaign?: EditableCampaign;
  onCreated?: (id: string) => void;
}) {
  const wb = shop.marketplace === "wildberries";
  const commands = campaign?.commands ?? [];
  const [selection, selectCommand] = useState<CampaignAction>();
  const [zone, setZone] = useState("search-and-category");
  const [limitEnabled, setLimitEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  const command = campaign ? selection && commands.includes(selection) ? selection : commands[0] : "create";
  if (!command) return <p className="card-sub">Для этой кампании площадка не предоставляет действий через API.</p>;

  const actionLabel = command === "create" ? "Создать кампанию" : command === "budget" && wb ? "Пополнить бюджет" : actions[command];
  const products = command === "add" || command === "remove" || command === "bid" || (command === "create" && wb);
  const placements = wb && (command === "create" || command === "placements");
  const productChoices = command === "remove" || command === "bid" ? campaign?.details?.items : undefined;
  const bidPlacements = Object.entries(placementLabels).filter(([key]) => !campaign?.placements?.length || campaign.placements.includes(key));
  const topPosition = command === "bid" && campaign?.strategy === "TOP_PROMOTION";
  const amountLabel = command === "daily-limit" ? "Дневной лимит, ₽"
    : command === "bid" && campaign?.strategy === "TARGET_CIR" ? "Целевой ДРР, %"
      : topPosition ? "Позиция в поиске"
        : command === "bid" ? "Ставка, ₽" : wb ? "Сумма пополнения, ₽"
          : campaign?.budgetMode === "daily" ? "Дневной бюджет, ₽" : "Недельный бюджет, ₽";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (result && !result.accepted)) return;
    const form = new FormData(event.currentTarget);
    const productIds = [...new Set([...form.getAll("selectedProduct").map(String),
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

  return <details className="section-data-action campaign-editor">
    <summary className="btn btn-card-action">{campaign ? "Управлять кампанией" : "Новая рекламная кампания"}</summary>
    <form className="form-grid" onSubmit={submit} key={command}>
      {campaign && <label>Действие <select value={command} onChange={event => { selectCommand(event.target.value as CampaignAction); setResult(undefined); setError(""); }}>
        {commands.map(key => <option key={key} value={key}>{key === "budget" && wb ? "Пополнить бюджет" : actions[key]}</option>)}
      </select></label>}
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
      {products && (productChoices?.length ? <label>Товары кампании
        <select name="selectedProduct" multiple size={Math.min(productChoices.length + 1, 6)} required>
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
      {error && <p role="alert" className="info-banner">{error}</p>}
      {result && <p role="status">{result.message}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy || Boolean(result)}>{busy ? "Ждём ответ площадки…" : actionLabel}</button>
      {result?.accepted && result.campaignId && onCreated && <button type="button" className="btn btn-outline" onClick={() => onCreated(result.campaignId!)}>Открыть созданную кампанию</button>}
      {result && result.campaignId === null && <button type="button" className="btn btn-outline" onClick={() => setResult(undefined)}>Подготовить новое действие</button>}
    </form>
  </details>;
}
