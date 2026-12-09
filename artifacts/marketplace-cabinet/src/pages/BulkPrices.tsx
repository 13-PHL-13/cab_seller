import WindowClose from "@/components/WindowClose";
import { useEffect, useRef, useState } from "react";
import { getStorePriceQuote, setMarketplacePrice, type StoreCatalog, type StoreCatalogCard, type StorePriceQuote } from "@/lib/cogs-api";
import { trackSupportAction, useSupportOperation } from "@/lib/support-engagement";

type Row = { card: StoreCatalogCard; quote?: StorePriceQuote; next?: number; requestId?: string; state: "ready" | "blocked" | "sent" | "review"; detail: string };
const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });
const price = (value?: number) => value === undefined ? "—" : rubles.format(value);
const limit = 20;

function checkPrice(card: StoreCatalogCard, quote: StorePriceQuote, mode: string, amount: number): Row {
  const digits = quote.marketplace === "wildberries" ? 1 : 100;
  const value = mode === "percent" ? (quote.current ?? 0) * (100 + amount) / 100 : amount;
  const next = Math.round(value * digits) / digits;
  const effective = Math.round(next * (100 - (quote.discount ?? 0))) / 100;
  const detail = quote.sizes?.some(size => size.id) ? "У товара отдельные цены размеров. Откройте товар для изменения."
    : quote.receipt && ["pending", "sending", "unknown"].includes(quote.receipt.status) ? "Сначала проверьте предыдущую заявку."
    : quote.current === undefined ? "Текущая цена ещё не подтверждена."
    : next === quote.current ? "Цена совпадает с действующей."
    : !Number.isFinite(next) || next <= 0 || next >= 1e12 ? "Укажите допустимую цену."
    : quote.marketplaceMinimum !== undefined && next < quote.marketplaceMinimum ? "Ниже минимальной цены площадки."
    : quote.oldPrice !== undefined && next >= quote.oldPrice ? "Цена должна быть меньше зачёркнутой."
    : quote.ourMinimum !== undefined && effective < quote.ourMinimum ? "Цена с действующей скидкой ниже нашего минимума." : "";
  return { card, quote, next, state: detail ? "blocked" : "ready", detail, requestId: detail ? undefined : crypto.randomUUID() };
}

export default function BulkPrices({ shop, cards, onClose }: { shop: StoreCatalog["shops"][number]; cards: StoreCatalogCard[]; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [input, setInput] = useState("");
  const [mode, setMode] = useState("price");
  const [busy, setBusy] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const beginSendingPrices = useSupportOperation("bulk-price");
  const [search, setSearch] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  const amount = Number(input.replace(",", "."));
  const amountValid = /^-?\d{1,12}(?:[.,]\d{1,2})?$/.test(input.trim())
    && (mode === "price" ? amount > 0 && (shop.marketplace !== "wildberries" || Number.isInteger(amount)) : amount > -100 && amount !== 0);
  const fixed = rows.filter(row => row.state === "sent" || row.state === "review");
  const ready = rows.filter(row => row.state === "ready");
  const visible = cards.filter(card => card.storeId === shop.id && !card.archived &&
    [card.sellerSku, card.productName ?? card.cardName].some(value => value.toLocaleLowerCase("ru-RU").includes(search.trim().toLocaleLowerCase("ru-RU"))));

  function invalidate() { setRows(current => current.filter(row => row.state === "sent" || row.state === "review")); }
  async function preview() {
    if (busy || !selected.length || !amountValid) return;
    setBusy(true);
    const checked: Row[] = [];
    try {
      for (const card of cards.filter(item => item.storeId === shop.id && selected.includes(item.sellerSku) &&
        !fixed.some(row => row.card.sellerSku === item.sellerSku))) {
        try {
          checked.push(checkPrice(card, await getStorePriceQuote(shop.id, card.sellerSku, ""), mode, amount));
        } catch {
          checked.push({ card, state: "blocked", detail: "Не удалось подтвердить цену магазина. Повторите проверку." });
        }
      }
      setRows([...fixed, ...checked]);
      if (checked.some(row => row.state === "ready")) trackSupportAction("price-previewed");
    } finally { setBusy(false); }
  }
  async function send() {
    if (busy || !ready.length) return;
    const finish = beginSendingPrices();
    setBusy(true);
    let sent = 0;
    try {
      for (const row of ready) {
        let next: Row;
        try {
          const receipt = await setMarketplacePrice(shop.id, { sellerSku: row.card.sellerSku, sizeId: "",
            price: String(row.next), expectedPrice: row.quote!.current!, expectedDiscount: row.quote?.discount,
            requestId: row.requestId!, allowBelowMinimum: false, verifiedInCabinet: false });
          next = { ...row, state: receipt.status === "rejected" ? "blocked" : "sent",
            detail: receipt.message ?? (receipt.status === "applied" ? "Цена подтверждена." : "Заявка передана. Статус доступен в карточке цены.") };
          if (receipt.status === "applied" || receipt.status === "pending") sent++;
        } catch {
          next = { ...row, state: "review", detail: "Отправка не подтверждена. Проверьте заявку в карточке цены перед повтором." };
        }
        setRows(current => current.map(item => item === row ? next : item));
      }
      if (sent) trackSupportAction("prices-submitted");
    } finally {
      finish(sent === ready.length ? "sent" : sent ? "partial" : "failed");
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="card catalog-price-dialog" aria-labelledby="bulk-price-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="catalog-price-form">
      <div className="window-title"><h2 id="bulk-price-title">Массовое изменение цен</h2><WindowClose onClose={onClose} disabled={busy}/></div>
      <p>{shop.marketplace === "ozon" ? "Ozon" : "ВБ"} · {shop.name}</p>
      <label>Найти товар<input className="input" type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
      <fieldset disabled={busy}>
        <legend>Выбрано {selected.length} из {limit}</legend>
        {visible.map(card => {
          const checked = selected.includes(card.sellerSku);
          return <label className="form-field" key={card.sellerSku}>
            <span>{card.productName ?? card.cardName} · {card.sellerSku}</span>
            <input type="checkbox" checked={checked} disabled={fixed.some(row => row.card.sellerSku === card.sellerSku) || !checked && selected.length >= limit}
              onChange={event => {
                const checkedNow = event.target.checked;
                setSelected(current => checkedNow && current.length < limit ? [...current, card.sellerSku] : current.filter(sku => sku !== card.sellerSku));
                invalidate();
              }} />
          </label>;
        })}
      </fieldset>
      <label>Изменение<select className="select" value={mode} disabled={busy} onChange={event => {
        setMode(event.target.value); setInput(""); invalidate();
      }}><option value="price">Одинаковая новая цена</option><option value="percent">Изменение в процентах</option></select></label>
      <label>{mode === "percent" ? "Изменение, %" : "Новая цена, ₽"}<input className="input" inputMode="decimal"
        value={input} disabled={busy} onChange={event => { setInput(event.target.value); invalidate(); }} /></label>
      <button className="btn btn-outline" type="button" disabled={busy || !selected.length || !amountValid} onClick={() => void preview()}>
        Проверить цены
      </button>
      {rows.length > 0 && <div aria-live="polite">
        {rows.map(row => <div className="section-data-action" key={row.card.sellerSku}>
          <strong>{row.card.sellerSku}</strong> · {price(row.quote?.current)} → {price(row.next)}
          <p>{row.detail || "Готово к отправке"}</p>
        </div>)}
      </div>}
      {busy && <p role="status">Обрабатываем выбранные товары…</p>}
      <div className="header-actions">
        <button className="btn btn-primary" type="button" disabled={busy || !ready.length} onClick={() => void send()}>
          Подтвердить и отправить · {ready.length}
        </button>
        <button className="btn btn-outline" type="button" disabled={busy} onClick={onClose}>Закрыть</button>
      </div>
    </div>
  </dialog>;
}
