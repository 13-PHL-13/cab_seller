import { useState, type FormEvent } from "react";
import { workspaceRequest } from "@/lib/collaboration-api";

type EditableCampaign = { id: string; name: string; type: string; payment?: string; strategy?: string; status: string };
type Result = { accepted: boolean; campaignId: string | null; message: string };
const actions = {
  rename: "Переименовать",
  dates: "Изменить даты",
  budget: "Изменить бюджет",
  placements: "Настроить места показов",
  add: "Добавить товары",
  remove: "Убрать товары",
  bid: "Изменить ставки",
  start: "Запустить кампанию",
  pause: "Остановить кампанию",
} as const;
type Action = keyof typeof actions;

export default function CampaignEditor({ shop, campaign, onCreated }: {
  shop: { id: number; name: string; marketplace: string }; campaign?: EditableCampaign;
  onCreated?: (id: string) => void;
}) {
  const wb = shop.marketplace === "wildberries";
  const available = campaign && (wb
    ? ["cpc", "cpm", "Оплата за клики", "Оплата за показы"].includes(campaign.payment ?? campaign.type) && ["4", "7", "9", "11"].includes(campaign.status)
    : campaign.type === "SKU" && (!campaign.payment || campaign.payment === "CPC") &&
      !["CAMPAIGN_STATE_ARCHIVED", "CAMPAIGN_STATE_FINISHED"].includes(campaign.status));
  const commands: Action[] = wb ? ["rename", "placements", "budget", "add", "remove", "bid", "start", "pause"]
    : ["dates", "budget", "add", "remove", ...(["TARGET_BIDS", "TARGET_CIR", "TOP_PROMOTION"].includes(campaign?.strategy ?? "") ? ["bid" as const] : []), "start", "pause"];
  const [command, selectCommand] = useState<Action | "create">(campaign ? wb ? "rename" : "dates" : "create");
  const [zone, setZone] = useState("search-and-category");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");
  if (campaign && !available) return null;

  const actionLabel = command === "create" ? "Создать кампанию" : command === "budget" && wb ? "Пополнить бюджет" : actions[command];
  const products = command === "add" || command === "remove" || command === "bid" || (command === "create" && wb);
  const placements = wb && (command === "create" || command === "placements");
  const amountLabel = command === "bid" && campaign?.strategy === "TARGET_CIR" ? "Целевой ДРР, %"
    : command === "bid" && campaign?.strategy === "TOP_PROMOTION" ? "Позиция в поиске"
      : command === "bid" ? "Ставка, ₽" : wb ? "Сумма пополнения, ₽" : "Недельный бюджет, ₽";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (result && !result.accepted)) return;
    const form = new FormData(event.currentTarget);
    const productIds = String(form.get("products") ?? "").split(/[\s,;]+/).filter(Boolean);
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
    <summary>{campaign ? "Изменить настройки кампании" : "Новая рекламная кампания"}</summary>
    <form className="form-grid" onSubmit={submit} key={command}>
      {campaign && <label>Действие <select value={command} onChange={event => { selectCommand(event.target.value as Action); setResult(undefined); setError(""); }}>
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
        <label><input type="checkbox" name="zones" value="search" defaultChecked /> Поиск</label>
        <label><input type="checkbox" name="zones" value="recommendations" /> Рекомендации</label>
      </fieldset>}
      {products && <label>{wb ? "Артикулы ВБ (nmID)" : "SKU Ozon"}
        <textarea name="products" placeholder="Через пробел или с новой строки" rows={3} required />
      </label>}
      {command === "dates" && <><label>Дата начала <input type="date" name="from" required /></label><label>Дата окончания <input type="date" name="to" required /></label></>}
      {command === "budget" && wb && <label>Источник средств <select name="funding"><option value="0">Счёт</option><option value="1">Баланс</option><option value="3">Бонусы</option></select></label>}
      {command === "bid" && wb && <label>Место показов <select name="placement"><option value="search">Поиск</option><option value="recommendations">Рекомендации</option><option value="combined">Единая ставка</option></select></label>}
      {(command === "budget" || command === "bid" || (command === "create" && !wb)) &&
        <label>{amountLabel}<input name="amount" inputMode="decimal" required /></label>}
      {error && <p role="alert" className="info-banner">{error}</p>}
      {result && <p role="status">{result.message}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy || Boolean(result)}>{busy ? "Ждём ответ площадки…" : actionLabel}</button>
      {result?.accepted && result.campaignId && onCreated && <button type="button" className="btn btn-outline" onClick={() => onCreated(result.campaignId!)}>Открыть созданную кампанию</button>}
      {result && result.campaignId === null && <button type="button" className="btn btn-outline" onClick={() => setResult(undefined)}>Подготовить новое действие</button>}
    </form>
  </details>;
}
