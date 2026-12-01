import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { CostsPage } from "@/pages/Commerce";
import { getStoreCatalog, setStoreCatalogLink, setStoreCatalogVisibility, setStoreMinimum, type StoreCatalog as Catalog, type StoreCatalogCard } from "@/lib/cogs-api";
import "./section-data.css";

const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
const price = (value: string | null | undefined) => Number(value) > 0 ? rubles.format(Number(value)) : "Нет данных";
const platformName = (value: string) => value === "ozon" ? "Ozon" : "ВБ";
const cardKey = (card: StoreCatalogCard) => card.storeId + ":" + card.sellerSku;

function storefront(card: StoreCatalogCard, marketplace: string) {
  let id = card.externalId;
  if (marketplace === "ozon") {
    try { id = String(JSON.parse(card.marketplaceData).ozonSku ?? ""); } catch { return null; }
  }
  if (!/^[1-9]\d*$/.test(id)) return null;
  return marketplace === "ozon" ? `https://www.ozon.ru/product/${id}/` : `https://www.wildberries.ru/catalog/${id}/detail.aspx`;
}

function PriceChart({ card, compact }: { card: StoreCatalogCard; compact?: boolean }) {
  const history = card.history?.flatMap(point => Number(point.sellerPrice) > 0 ? [{
    label: date.format(new Date(point.capturedAt)), price: Number(point.sellerPrice),
  }] : []) ?? [];
  if (!history.length) return <span>Нет данных</span>;
  return (
    <ResponsiveContainer width="100%" height={compact ? 34 : 275}>
      <LineChart data={history} margin={{ top: 4, left: 0, right: compact ? 3 : 12, bottom: 4 }}>
        {!compact && <><XAxis dataKey="label" /><YAxis width={86} tickFormatter={value => rubles.format(value)} /><Tooltip formatter={value => rubles.format(Number(value))} /></>}
        <Line type="stepAfter" dataKey="price" name="Цена продавца" stroke="#14705c" strokeWidth={2} dot={history.length === 1} />
      </LineChart>
    </ResponsiveContainer>
  );
}

function StoreMinimumForm({ card, storeName }: { card: StoreCatalogCard; storeName: string }) {
  const [value, setValue] = useState(card.minimumPrice ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setMessage("");
    setError("");
    try {
      await setStoreMinimum(card.storeId, card.sellerSku, value);
      setMessage("Минимальная цена сохранена для этого товара и магазина.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить минимальную цену.");
    } finally {
      setSaving(false);
    }
  }

  return <form className="card" onSubmit={save}>
    <h2>Минимальная цена товара в магазине</h2>
    <p>{card.productName ?? card.cardName} · {card.sellerSku} · {storeName}</p>
    <div className="header-actions">
      <label>Наш минимум, ₽ <input className="input" inputMode="decimal" value={value}
        onChange={event => { setValue(event.target.value); setMessage(""); }} /></label>
      <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Сохраняем…" : "Сохранить"}</button>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
  </form>;
}

export default function StoreCatalog({ view = "catalog", storeId, sellerSku }: {
  view?: "catalog" | "prices" | "minimum" | "history" | "archive";
  storeId?: string;
  sellerSku?: string;
}) {
  const [data, setData] = useState<Catalog | null>(null);
  const [filter, setFilter] = useState("");
  const [shop, setShop] = useState("");
  const [loadingError, setLoadingError] = useState("");
  const [interactionError, setInteractionError] = useState("");
  const [edit, setEdit] = useState<{ card: StoreCatalogCard; type: "link" | "visibility"; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const withBuyerPrices = view === "prices";

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const catalog = await getStoreCatalog(controller.signal, withBuyerPrices);
        if (controller.signal.aborted) return;
        setData(catalog);
        setLoadingError("");
        if (catalog.shops.length) timer = window.setTimeout(load, 45_000);
      } catch (error) {
        if (!controller.signal.aborted) setLoadingError(error instanceof Error ? error.message : "Каталог недоступен.");
      }
    };
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [withBuyerPrices]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!edit || saving) return;
    setSaving(true);
    setInteractionError("");
    try {
      const { card, type, value } = edit;
      if (type === "link") await setStoreCatalogLink(card.storeId, card.sellerSku, value || null);
      else await setStoreCatalogVisibility(card.storeId, card.sellerSku, !card.archived);
      setEdit(null);
      setData(await getStoreCatalog(undefined, withBuyerPrices));
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : "Не удалось сохранить изменение.");
    } finally { setSaving(false); }
  }

  const shopMap = new Map(data?.shops.map(item => [item.id, item]));
  const selectedCard = data?.cards.find(card => String(card.storeId) === storeId && card.sellerSku === sellerSku);
  if (view === "minimum") return <div className="section-data-page">
    <Link href="/products/prices">← К ценам</Link>
    {storeId && sellerSku && (loadingError ? <p role="alert">{loadingError}</p>
      : !data ? <p role="status">Загружаем выбранный товар…</p>
      : !selectedCard?.productId || !data.canEdit || !data.canSeeFinance
        ? <p>Минимальная цена для этой карточки недоступна.</p>
        : <StoreMinimumForm key={cardKey(selectedCard)} card={selectedCard} storeName={shopMap.get(selectedCard.storeId)?.name ?? ""} />)}
    <CostsPage />
  </div>;

  const needle = filter.trim().toLocaleLowerCase("ru");
  const visible = (data?.cards ?? []).filter(card =>
    Boolean(card.archived) === (view === "archive") && (!shop || String(card.storeId) === shop) && [card.sellerSku, card.cardName, card.productName ?? "", card.productSku ?? ""]
      .some(value => value.toLocaleLowerCase("ru").includes(needle))
  );
  const groups = new Map<string, StoreCatalogCard[]>();
  for (const card of visible) {
    const key = card.productId ?? cardKey(card);
    const current = groups.get(key) ?? [];
    current.push(card);
    groups.set(key, current);
  }

  function renderCard(card: StoreCatalogCard) {
    const location = shopMap.get(card.storeId);
    if (!location) return null;
    const url = storefront(card, location.marketplace);
    return <li key={cardKey(card)} className="catalog-store-card">
      <span>{platformName(location.marketplace)} · {location.name}</span>
      <span>{card.sellerSku} {card.manual && <small>Связь задана вручную</small>}</span>
      {url && <a href={url} target="_blank" rel="noopener noreferrer">Открыть на витрине ↗</a>}
      {data?.canEdit && <button type="button" className="btn btn-outline btn-sm" onClick={() => { setInteractionError(""); setEdit({ card, type: "link", value: card.productId ?? "" }); }}>
        {card.productId ? "Изменить связь" : "Связать с товаром"}
      </button>}
      {data?.canEdit && <button type="button" className="btn btn-outline btn-sm" onClick={() => { setInteractionError(""); setEdit({ card, type: "visibility", value: "" }); }}>
        {card.archived ? "Восстановить" : location.marketplace === "ozon" ? "В архив Ozon" : "В корзину ВБ"}
      </button>}
    </li>;
  }

  return <div className="section-data-page">
    <header className="page-header">
      <div><h1>{view === "catalog" ? "Каталог" : view === "prices" ? "Цены" : view === "archive" ? "Архив и корзина" : "История цен"}</h1></div>
      <div className="header-actions">
        <Link className="btn btn-outline" href="/products">Каталог</Link>
        <Link className="btn btn-outline" href="/products/prices">Цены</Link>
        <Link className="btn btn-outline" href="/products/archive">Архив и корзина</Link>
        <Link className="btn btn-outline" href="/products/documents">Документы</Link>
        {data?.canSeeFinance && <Link className="btn btn-outline" href="/products/minimum">Себестоимость и минимальные цены</Link>}
        {view === "catalog" && data?.canEdit && <Link className="btn btn-primary" href="/products/new">Создать товар</Link>}
      </div>
    </header>
    {loadingError && <p role="alert">{loadingError}</p>}
    {!data && !loadingError && <p role="status">Загружаем каталог…</p>}
    {data && (view === "history" ? <section className="card">
      {selectedCard ? <><h2>{selectedCard.productName ?? selectedCard.cardName}</h2><p>{shopMap.get(selectedCard.storeId)?.name} · {selectedCard.sellerSku}</p><PriceChart card={selectedCard} /></> : <p>История для этой карточки недоступна.</p>}
    </section> : <>
      <section className="card">
        {withBuyerPrices && data.buyerStatus?.map(item => <p key={item.storeId} role="status">{shopMap.get(item.storeId)?.name} · {item.detail}</p>)}
        <div className="header-actions">
          <label>Поиск <input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Название или артикул" /></label>
          <label>Магазин <select value={shop} onChange={event => setShop(event.target.value)}><option value="">Все магазины</option>{data.shops.map(item =>
            <option value={item.id} key={item.id}>{platformName(item.marketplace)} · {item.name}</option>)}</select></label>
        </div>
        <details><summary>Загрузка товаров</summary>
          {data.shops.length ? <ul>{data.shops.map(item => <li key={item.id}>{platformName(item.marketplace)} · {item.name} — {item.error ??
            (item.sync?.updatedAt ? `Обновлено ${new Date(item.sync.updatedAt).toLocaleString("ru-RU")}${item.sync.stale ? ". Обновляется" : ""}` : "В очереди")}</li>)}</ul>
            : <p>Подключите магазин в разделе «Подключения API».</p>}
        </details>
      </section>
      <section className="card">
        {(view === "catalog" || view === "archive") && [...groups].map(([key, cards]) => {
          const first = cards[0];
          return <details key={key} className="section-data-action">
            <summary>{first.productName ?? first.cardName} · {first.productSku ?? first.sellerSku} · {cards.length} {cards.length === 1 ? "карточка" : cards.length < 5 ? "карточки" : "карточек"}</summary>
            {first.productId && <Link href={`/products/card/${first.productId}`}>Открыть товар</Link>}
            <ul className="catalog-store-cards">{cards.map(renderCard)}</ul>
          </details>;
        })}
        {view === "catalog" && !shop && data.products.filter(product => !data.cards.some(card => card.productId === product.id)).filter(product =>
          [product.name, product.sku].some(value => value.toLocaleLowerCase("ru").includes(needle))
        ).map(product => <div key={product.id}><Link href={`/products/card/${product.id}`}>{product.name} · {product.sku}</Link></div>)}
        {view === "prices" && data.canSeeFinance && visible.length > 0 && <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th>Товар</th><th>Магазин</th><th>Цена продавца</th><th>Цена по акции</th><th>Цена покупателя</th><th>Минимум в кабинете</th><th>Наш минимум</th><th>История цен</th></tr></thead>
            <tbody>{visible.map(card => <tr key={cardKey(card)}>
              <td>{card.productName ?? card.cardName}<br /><small>{card.sellerSku}</small></td><td>{shopMap.get(card.storeId)?.name}</td>
              <td>{price(card.sellerPrice)}</td><td>{card.promotion && Number(card.promotionPrice) > 0
                ? <Link href={`/promotion/actions/${card.storeId}/${card.promotion.id}`} title={card.promotion.name}>{price(card.promotionPrice)} →</Link>
                : price(card.promotionPrice)}</td><td>{card.buyerPrice != null ? <>
                  {rubles.format(card.buyerPrice)}
                  {card.buyerPriceAt && <small className="card-sub"> · {date.format(new Date(card.buyerPriceAt))}</small>}
                </> : "Нет данных"}</td><td>{price(card.marketplaceMinimum)}</td>
              <td>{price(card.minimumPrice)} {data.canEdit && card.productId && <Link className="btn btn-outline btn-sm"
                href={`/products/minimum/${card.storeId}/${encodeURIComponent(card.sellerSku)}`}>Настроить минимум</Link>}</td>
              <td><Link className="catalog-sparkline" href={`/products/prices/${card.storeId}/${encodeURIComponent(card.sellerSku)}`} aria-label={`История цены ${card.sellerSku}`}>
                <PriceChart card={card} compact />
              </Link></td>
            </tr>)}</tbody>
          </table>
        </div>}
        {view === "prices" && !data.canSeeFinance && <p>Для просмотра цен нужен доступ к финансовым данным.</p>}
        {!visible.length && (shop || view !== "catalog" || !data.products.length) && <p>{needle || shop ? "По выбранным фильтрам карточек нет." : "Карточки появятся после загрузки из магазинов."}</p>}
      </section>
    </>)}
    {interactionError && !edit && <p role="alert">{interactionError}</p>}
    {edit && <div className="card catalog-edit" id="catalog-edit">
      <form onSubmit={save}>
        <h2>{edit.type === "link" ? "Изменить связь карточки" : edit.card.archived ? "Восстановить карточку?" : "Скрыть карточку на площадке?"}</h2>
        <p>{edit.card.cardName} · {shopMap.get(edit.card.storeId)?.name}</p>
        {edit.type === "link" ? <label>Товар <select autoFocus value={edit.value} onChange={event => setEdit({ ...edit, value: event.target.value })}>
          <option value="">Без связи</option>{data?.products.map(product => <option key={product.id} value={product.id}>{product.name} · {product.sku}</option>)}
        </select></label> : null}
        <div className="header-actions">
          <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Сохраняем…" : edit.type === "visibility" ? "Подтвердить" : "Сохранить"}</button>
          <button className="btn btn-outline" type="button" disabled={saving} onClick={() => setEdit(null)}>Отмена</button>
        </div>
        {interactionError && <p role="alert">{interactionError}</p>}
      </form>
    </div>}
  </div>;
}
