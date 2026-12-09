import WindowClose from "@/components/WindowClose";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { getStorePriceQuote, setMarketplacePrice, type StoreCatalogCard, type StorePriceQuote } from "@/lib/cogs-api";

const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" });

export default function PriceEditor({ card, storeName, onClose }: { card: StoreCatalogCard; storeName: string; onClose: () => void }) {
  const [quote, setQuote] = useState<StorePriceQuote>();
  const [sizeId, setSize] = useState("");
  const [input, setInput] = useState("");
  const [belowAccepted, setBelowAccepted] = useState(false);
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const requestId = useRef(crypto.randomUUID());
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    void getStorePriceQuote(card.storeId, card.sellerSku, sizeId, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setQuote(value); setError(""); } })
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Не удалось получить текущую цену."); });
    return () => controller.abort();
  }, [card.storeId, card.sellerSku, sizeId, refresh]);
  const normalized = input.trim().replace(",", ".");
  const value = /^\d{1,12}(?:\.\d{1,2})?$/.test(normalized) ? Number(normalized) : 0;
  const valid = value > 0 && (quote?.marketplace !== "wildberries" || Number.isInteger(value));
  const discounted = quote?.discount === undefined ? value : Math.round(value * (100 - quote.discount)) / 100;
  const below = valid && quote?.ourMinimum !== undefined && discounted < quote.ourMinimum;
  const outside = valid && Boolean(quote?.marketplaceMinimum && value < quote.marketplaceMinimum || quote?.oldPrice && value >= quote.oldPrice);
  const receipt = quote?.receipt;
  const awaiting = receipt?.status === "pending";
  const uncertain = receipt?.status === "unknown" || receipt?.status === "sending";
  const canSubmit = valid && quote?.current !== undefined && value !== quote.current && !outside
    && !busy && !awaiting && (!below || belowAccepted) && (!uncertain || verified);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit || !quote?.current) return;
    setBusy(true);
    setError("");
    try {
      const result = await setMarketplacePrice(card.storeId, { sellerSku: card.sellerSku, sizeId, price: normalized,
        expectedPrice: quote.current, expectedDiscount: quote.discount, requestId: requestId.current,
        allowBelowMinimum: belowAccepted, verifiedInCabinet: verified });
      setQuote({ ...quote, current: result.status === "applied" ? Number(result.requestedPrice) : quote.current, receipt: result });
      if (result.status === "applied" || result.status === "pending") setInput("");
      setVerified(false);
      requestId.current = crypto.randomUUID();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Проверьте статус перед повтором."); }
    finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="card catalog-price-dialog" aria-labelledby="catalog-price-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit} className="catalog-price-form">
      <div className="window-title"><h2 id="catalog-price-title">Изменить цену продавца</h2><WindowClose onClose={onClose} disabled={busy}/></div>
      <p>{card.productName ?? card.cardName} · {card.sellerSku} · {storeName}</p>
      {quote?.sizes?.some(size => size.id) && <label>Размер
        <select className="select" value={sizeId} disabled={busy} onChange={event => {
          setSize(event.target.value); setQuote(current => current && { ...current, current: undefined, receipt: undefined });
          setInput(""); setBelowAccepted(false); setVerified(false); requestId.current = crypto.randomUUID();
        }}>
          <option value="">Выберите размер</option>
          {quote.sizes.map(size => <option key={size.id} value={size.id}>{size.label}</option>)}
        </select>
      </label>}
      {!quote && !error && <p role="status">Загружаем текущую цену…</p>}
      {quote && !quote.current && !quote.sizes?.length && <p>{quote.detail ?? "Дождитесь загрузки цен магазина."}</p>}
      {quote?.current !== undefined && <>
        <p>Текущая {quote.marketplace === "wildberries" ? "цена до скидки продавца" : "предельная цена Ozon"} · <strong>{rubles.format(quote.current)}</strong></p>
        {quote.discount !== undefined && <p>Скидка продавца · {quote.discount}%</p>}
        <label>Новая цена, ₽ <input className="input" inputMode={quote.marketplace === "wildberries" ? "numeric" : "decimal"}
          value={input} required disabled={busy || awaiting} onChange={event => { setInput(event.target.value); setBelowAccepted(false); }} /></label>
        {valid && <p>{rubles.format(quote.current)} → <strong>{rubles.format(value)}</strong>
          {quote.discount !== undefined && <> · После скидки продавца {rubles.format(discounted)}</>}</p>}
        {outside && <p role="alert">Цена должна быть не ниже минимума Ozon и ниже зачёркнутой цены, если она задана.</p>}
        {below && <label><input type="checkbox" checked={belowAccepted} onChange={event => setBelowAccepted(event.target.checked)} />
          Подтверждаю цену ниже нашего минимума {rubles.format(quote.ourMinimum!)}</label>}
      </>}
      {receipt && <p role="status">{receipt.message ?? "Заявка обрабатывается."} Запрошено {rubles.format(Number(receipt.requestedPrice))}.
        {receipt.taskId && <> Заявка ВБ №{receipt.taskId}.</>}
        {awaiting && receipt.nextCheckAt && <> Следующая сверка доступна с {new Date(receipt.nextCheckAt).toLocaleString("ru-RU", {
          timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit",
        })} МСК.</>}</p>}
      {uncertain && <label><input type="checkbox" checked={verified} onChange={event => setVerified(event.target.checked)} />
        Я сверил цену в кабинете площадки перед повтором</label>}
      {error && <p role="alert">{error}</p>}
      <div className="header-actions">
        {quote?.current !== undefined && <button className="btn btn-primary" type="submit" disabled={!canSubmit}>
          {busy ? "Отправляем…" : "Подтвердить и отправить"}
        </button>}
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setRefresh(current => current + 1)}>
          {receipt ? "Проверить результат" : "Обновить данные"}
        </button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={onClose}>Закрыть</button>
      </div>
    </form>
  </dialog>;
}
