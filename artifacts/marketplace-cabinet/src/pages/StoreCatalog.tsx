import SortableTable from '@/components/SortableTable';
import { useCollaboration } from "@/components/CollaborationProvider";
import DataNotice from '@/components/DataNotice';
import CommerceHistory from '@/components/CommerceHistory';
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { LabelList, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { chartNumber, useChartValueLabels } from "@/components/chart-value-labels";
import { CostsPage } from "@/pages/Commerce";
import { completedFinanceWindows } from "@/lib/finance-comparison";
import { moscowDate } from "@/lib/dashboard-model";
import { useSavedReport } from "@/lib/use-saved-report";
import { catalogBarcodes, getCogsMinPrices, getStoreCatalog, setStoreCatalogLink, setStoreCatalogVisibility, setStoreMinimum, type StoreCatalog as Catalog, type StoreCatalogCard } from "@/lib/cogs-api";
import PriceEditor from "./PriceEditor";
import BulkPrices from "./BulkPrices";
import WholesaleEditor from "./WholesaleEditor";
import "./section-data.css";

const rubles = new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 2 });
const priceLabel = new Intl.NumberFormat("ru-RU", {
  style: "currency", currency: "RUB", minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const date = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });
const price = (value: string | number | null | undefined) => Number(value) > 0 ? rubles.format(Number(value)) : "Нет данных";
const platformName = (value: string) => value === "ozon" ? "Ozon" : "ВБ";
const cardKey = (card: StoreCatalogCard) => card.storeId + ":" + card.sellerSku;

function ozonCatalogSku(card: StoreCatalogCard) {
  try { return String(JSON.parse(card.marketplaceData).ozonSku ?? ""); } catch { return ""; }
}

function storefront(card: StoreCatalogCard, marketplace: string) {
  const id = marketplace === "ozon" ? ozonCatalogSku(card) : card.externalId;
  if (!/^[1-9]\d*$/.test(id)) return null;
  return marketplace === "ozon" ? `https://www.ozon.ru/product/${id}/` : `https://www.wildberries.ru/catalog/${id}/detail.aspx`;
}

function CatalogBuyerPrice({ card, marketplace }: { card: StoreCatalogCard; marketplace?: string }) {
  if (marketplace === "wildberries") return <>
    <span>ВБ API не передаёт персональную цену покупателя.</span>
    {card.wbSizePrices?.length ? <details className="section-data-action">
      <summary>Цены ВБ по размерам</summary>
      {card.wbPriceAt && <p className="card-sub">Проверено {date.format(new Date(card.wbPriceAt))}</p>}
      <ul>{card.wbSizePrices.map((size, index) => <li key={size.id || index}>
        <strong>{size.label}</strong> · цена продавца {price(size.price)} · со скидкой продавца {price(size.discounted)}
        {" · "}ВБ Клуб {size.club == null ? "цена не передана" : price(size.club)}
      </li>)}</ul>
    </details> : null}
  </>;
  return <>
    {card.buyerPrice == null ? "В отчёте нет цены этого товара" : rubles.format(card.buyerPrice)}
    {card.buyerPriceAt && <small className="card-sub"> · снимок {date.format(new Date(card.buyerPriceAt))}
      {card.buyerPriceStale && " · ждём обновления"}</small>}
  </>;
}

function CatalogSellerPrice({ card }: { card: StoreCatalogCard }) {
  const sizes = (card.wbSizePrices ?? []).flatMap(size => size.discounted ?? size.price ?? []);
  if (sizes.length < 2 || Math.min(...sizes) === Math.max(...sizes)) return <>{price(card.sellerPrice)}</>;
  return <>{price(Math.min(...sizes))} — {price(Math.max(...sizes))}<small className="card-sub">ВБ · цены размеров после скидки продавца, где она указана</small></>;
}

function PromotionReadiness({ card, shop }: { card: StoreCatalogCard; shop: Catalog["shops"][number] }) {
  const [open, setOpen] = useState(false);
  const article = shop.marketplace === "ozon" ? card.sellerSku : card.externalId;
  const report = useSavedReport<{ matches: { name: string; href: string; updatedAt: string }[];
    stock: number | null; checkedAt: string | null; stockConfirmed: boolean; stockSource: string }>(open && article
    ? "/api/marketplace/promotion/product-signals?" + new URLSearchParams({ storeId: String(shop.id), article }) : "");
  const data = report?.data;
  return <details className="section-data-action" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Готовность к акциям и продвижению</summary>
    <p>{platformName(shop.marketplace)} · {shop.name} · {card.sellerSku}</p>
    {report?.error ? <p role="status">{report.error}</p> : !data && <p role="status">Сверяем сохранённые остатки и участие товара…</p>}
    {data && <p className="card-sub">Остаток · {data.stockConfirmed && data.stock !== null ? data.stock + " шт."
      : data.stock !== null ? data.stock + " шт. по сохранённой выгрузке" : "Пока не подтверждён"}
      {" · "}{data.stockSource}{data.checkedAt && " · " + date.format(new Date(data.checkedAt))}
      {data.stockConfirmed && data.stock === 0 && " · Товар отсутствует на складе площадки."}</p>}
    <p className="card-sub">Цена продавца · {price(card.sellerPrice)} · Наш минимум · {Number(card.minimumPrice) > 0 ? price(card.minimumPrice) : "Не задан или недоступен"}
      {card.catalogUpdatedAt && " · каталог от " + date.format(new Date(card.catalogUpdatedAt))}</p>
    {data && !data.matches.length && <p>Участие и доступные акции для этого товара пока не подтверждены.</p>}
    {data && data.matches.length > 0 && <ul>{data.matches.map(match => {
      const url = new URL(match.href, window.location.origin);
      url.searchParams.set("return", "catalog");
      url.searchParams.set("article", card.sellerSku);
      return <li key={match.href}><Link href={url.pathname + url.search}>{match.name} →</Link>
        {" · "}{date.format(new Date(match.updatedAt))}</li>;
    })}</ul>}
    <div className="header-actions">
      <Link className="btn btn-outline" href={`/promotion/actions/${shop.id}`}>Открыть акции магазина →</Link>
      <Link className="btn btn-outline" href={"/inventory?" + new URLSearchParams({ store: String(shop.id), section: "stock" })}>Проверить остатки →</Link>
    </div>
  </details>;
}

function PriceChart({ card, compact }: { card: StoreCatalogCard; compact?: boolean }) {
  const history = card.history?.flatMap(point => Number(point.sellerPrice) > 0 ? [{
    label: date.format(new Date(point.capturedAt)), day: point.capturedAt.slice(0, 10), price: Number(point.sellerPrice),
  }] : []) ?? [];
  const labels = useChartValueLabels(history, point => point.price, (value, shorten) =>
    shorten && value >= 10_000 ? chartNumber(value, true) + " ₽" : priceLabel.format(value), 80, 30);
  if (!history.length) return compact
    ? <span className="card-sub">Сохранённых цен пока нет</span>
    : <DataNotice state="empty" text="Для этой карточки пока нет сохранённых цен продавца. История появится после получения цены." />;
  const latest = history.at(-1)!;
  const first = history[0];
  const delta = latest.price - first.price;
  return <>
    {compact && <strong className="catalog-sparkline-value" aria-label={"Последняя цена " + rubles.format(latest.price)}>
      {rubles.format(latest.price)}
    </strong>}
    {!compact && <p className="card-sub">
      <strong>{priceLabel.format(latest.price)}</strong> · {first.day === latest.day ? latest.day : first.day + " — " + latest.day}
      {" · " + new Set(history.map(point => point.day)).size + " дн. с записью цены"}
      {history.length > 1 && <> · {delta > 0 ? "+" : ""}{priceLabel.format(delta)} с первой записи</>}
    </p>}
    <ResponsiveContainer width="100%" height={compact ? 34 : 185} onResize={compact ? undefined : labels.onResize}>
      <LineChart data={compact ? history : labels.data} margin={{ top: compact ? 4 : 23, left: 0, right: compact ? 3 : 10, bottom: 4 }}>
        {!compact && <XAxis dataKey="label" minTickGap={18} padding={{ left: 30, right: 30 }} />}
        {!compact && <YAxis width={70} tickFormatter={value => chartNumber(value, true) + " ₽"} />}
        {!compact && <Tooltip formatter={value => rubles.format(Number(value))} />}
        <Line type="stepAfter" dataKey="price" name="Цена продавца" stroke="#14705c" strokeWidth={2} dot={history.length === 1}>
          {!compact && <LabelList dataKey="chartLabel" position="top" offset={6} className="chart-value-label" fill="#18312b" />}
        </Line>
      </LineChart>
    </ResponsiveContainer>
  </>;
}

function StoreMinimumForm({ card, store }: { card: StoreCatalogCard; store: Catalog["shops"][number] }) {
  const [value, setValue] = useState(card.minimumPrice ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const [margin, setMargin] = useState("0");
  const [calculating, setCalculating] = useState(false);
  const windows = completedFinanceWindows(moscowDate());
  const [primary, setPrimary] = useState(windows.current);
  const [secondary, setSecondary] = useState(windows.previous);
  const [compare, setCompare] = useState(false);
  const [estimates, setEstimates] = useState<Array<{ from: string; to: string; minimumPrice: number | null; error: string | null; revenue: number | null;
    payout: number | null; payoutRate: number | null; targetMargin: number; coveredDays: number; totalDays: number }>>([]);
  const [calculationError, setCalculationError] = useState("");

  async function calculate() {
    if (!card.productId || calculating) return;
    const marginValue = Number(margin);
    if (!margin.trim() || !Number.isFinite(marginValue) || marginValue < 0 || marginValue > 60) {
      setCalculationError("Введите целевую маржу от 0 до 60%.");
      return;
    }
    const ranges = compare ? [primary, secondary] : [primary];
    if (ranges.some(range => !range.from || !range.to || range.from > range.to || range.to > windows.current.to ||
      Date.parse(range.to) - Date.parse(range.from) >= 30 * 86_400_000)) {
      setCalculationError("В каждом периоде выберите до 30 завершённых дней включительно.");
      return;
    }
    setCalculating(true);
    setEstimates([]);
    setCalculationError("");
    try {
      const productId = card.productId;
      const results = await Promise.allSettled(ranges.map(range =>
        getCogsMinPrices(marginValue, { storeId: card.storeId, productId, ...range })));
      setEstimates(results.map((response, index) => {
      if (response.status === "rejected") return { ...ranges[index], minimumPrice: null, error: response.reason instanceof Error
        ? response.reason.message : "Отчёт этого периода недоступен.", revenue: null, payout: null, payoutRate: null,
        targetMargin: marginValue, coveredDays: 0, totalDays: 0 };
      const result = response.value;
      const selected = result.rows.find(row => row.productId === card.productId)
        ?.marketplaces.find(row => row.marketplace === store.marketplace);
      const source = result.sources[store.marketplace];
      return { from: result.from, to: result.to, revenue: source?.revenue ?? null, payout: source?.payout ?? null,
        coveredDays: source?.coveredStoreDays ?? 0, totalDays: source?.totalStoreDays ?? 0,
        payoutRate: selected?.payoutRate ?? null, targetMargin: result.targetMarginPercent,
        minimumPrice: selected?.minimumPrice ?? null,
        error: selected?.error ?? (selected ? null : "Расчёт для магазина недоступен."),
      };
      }));
    } catch (reason) {
      setCalculationError(reason instanceof Error ? reason.message : "Не удалось рассчитать цену.");
    } finally {
      setCalculating(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setMessage("");
    setError("");
    try {
      await setStoreMinimum(card.storeId, card.sellerSku, value);
      setMessage(value.trim() ? "Минимальная цена сохранена для этого товара и магазина." : "Внутренний минимум для товара снят.");
      setHistoryRevision(previous => previous + 1);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить минимальную цену.");
    } finally {
      setSaving(false);
    }
  }

  return <><form className="card" onSubmit={save}>
    <h2>Минимальная цена товара в магазине</h2>
    <p>{card.productName ?? card.cardName} · {card.sellerSku} · {store.name}</p>
    <p className="card-sub">Введите свой минимум или подставьте рассчитанный. Пустое поле при сохранении снимает внутренний минимум. Цена продажи на площадке задаётся в разделе «Цены».</p>
    <p className="card-sub">Выручка магазина берётся после возвратов. По умолчанию используются последние 30 завершённых дней, включая вчера.</p>
    <label><input type="checkbox" checked={compare} disabled={calculating} onChange={event => {
      setCompare(event.target.checked); setEstimates([]);
    }} /> Сравнить два периода</label>
    {(compare ? [[primary, setPrimary], [secondary, setSecondary]] as const : [[primary, setPrimary]] as const)
      .map(([range, setRange], index) => <fieldset key={index} className="header-actions" disabled={calculating}>
        <legend>{index === 0 ? "Основной период" : "Период сравнения"}</legend>
        <label>С <input type="date" aria-label={index === 0 ? "Основной период с" : "Период сравнения с"} value={range.from}
          max={windows.current.to} onChange={event => { setRange({ ...range, from: event.target.value }); setEstimates([]); }} /></label>
        <label>По <input type="date" aria-label={index === 0 ? "Основной период по" : "Период сравнения по"} value={range.to}
          max={windows.current.to} onChange={event => { setRange({ ...range, to: event.target.value }); setEstimates([]); }} /></label>
      </fieldset>)}
    <div className="header-actions">
      <label>Целевая маржа, % <input className="input" type="number" min={0} max={60} step="any" value={margin}
        disabled={calculating} onChange={event => {
          setMargin(event.target.value);
          setEstimates([]);
          setCalculationError("");
        }} /></label>
      <button className="btn btn-outline" type="button" disabled={calculating} onClick={() => void calculate()}>
        {calculating ? "Считаем…" : "Рассчитать минимум"}
      </button>
    </div>
    {calculationError && <p role="alert">{calculationError}</p>}
    {estimates.map((estimate, index) => <div role="status" key={index}>
      <p>Финансовый отчёт {store.marketplace === "ozon" ? "Ozon" : "ВБ"} за {
        date.format(new Date(estimate.from + "T12:00:00"))} — {date.format(new Date(estimate.to + "T12:00:00"))}</p>
      {(estimate.revenue !== null || estimate.payout !== null) && <p>
        Выручка после возвратов {estimate.revenue === null ? "—" : rubles.format(estimate.revenue)} ·
        К перечислению {estimate.payout === null ? "—" : rubles.format(estimate.payout)} · Данные за {estimate.coveredDays} из {estimate.totalDays} дн.
      </p>}
      {estimate.payoutRate !== null && <p>Доля к перечислению по отчёту {
        new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 2 }).format(estimate.payoutRate)} ·
        Целевая маржа из формы {estimate.targetMargin.toLocaleString("ru-RU")}%</p>}
      {estimate.minimumPrice !== null ? <div className="header-actions">
        <strong>{rubles.format(estimate.minimumPrice)}</strong>
        <button className="btn btn-outline" type="button" onClick={() => setValue(String(estimate.minimumPrice))}>Подставить в поле</button>
      </div> : <p>{estimate.error ?? "Расчёт пока недоступен."}</p>}
    </div>)}
    {estimates.length === 2 && estimates[0].minimumPrice !== null && estimates[1].minimumPrice !== null &&
      <p>Минимум в основном периоде относительно второго · {rubles.format(estimates[0].minimumPrice - estimates[1].minimumPrice)}</p>}
    <div className="header-actions">
      <label>Наш минимум, ₽ <input className="input" inputMode="decimal" value={value}
        onChange={event => { setValue(event.target.value); setMessage(""); }} /></label>
      <button className="btn btn-primary" type="submit" disabled={saving}>{saving ? "Сохраняем…" : "Сохранить"}</button>
    </div>
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
  </form><CommerceHistory revision={historyRevision} store={{ id: card.storeId, sku: card.sellerSku }} /></>;
}

function CatalogPhoto({ image }: { image?: string | null }) {
  if (!image || !/^https?:\/\//i.test(image)) return null;
  return <img className="catalog-thumbnail" src={image} alt="" width={44} height={44}
    loading="lazy" decoding="async" onError={event => { event.currentTarget.hidden = true; }} />;
}

export default function StoreCatalog({ view = "catalog", storeId, sellerSku }: {
  view?: "overview" | "catalog" | "prices" | "minimum" | "history" | "archive";
  storeId?: string;
  sellerSku?: string;
}) {
  const [data, setData] = useState<Catalog | null>(null);
  const { workspace } = useCollaboration();
  const member = workspace?.members.find(member => member.userId === workspace.currentUserId);
  const canReadPromotion = workspace?.role === "owner" || workspace?.role === "admin" || member?.sections.includes("funnel");
  const [location, navigate] = useLocation();
  const query = new URLSearchParams(useSearch());
  const filter = query.get('article') ?? "";
  const wbCard = view === "catalog" ? query.get("wbCard") : null;
  const ozonSku = view === "catalog" ? query.get("ozonSku") : null;
  const searchOrigin = new URLSearchParams(query.get("returnSearch") ?? "");
  const quality = query.get("quality") ?? "";
  const fromQuality = view === "catalog" && ["measurements", "penalties", "blocked"].includes(quality);
  const setFilter = (value: string) => {
    if (value) query.set('article', value); else query.delete('article');
    query.delete('wbCard');
    query.delete('ozonSku');
    navigate(location + (query.size ? '?' + query : '') + window.location.hash, { replace: true });
  };
  const [shop, setShop] = useState(() => query.get('store') ?? "");
  const [sorting, setSorting] = useState("stock");
  const [loadingError, setLoadingError] = useState("");
  const [loadingExtras, setLoadingExtras] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [interactionError, setInteractionError] = useState("");
  const [edit, setEdit] = useState<{ card: StoreCatalogCard; type: "link" | "visibility"; value: string } | null>(null);
  const [priceCard, setPriceCard] = useState<StoreCatalogCard>();
  const [bulkPriceStore, setBulkPriceStore] = useState<Catalog["shops"][number]>();
  const [wholesaleCard, setWholesaleCard] = useState<StoreCatalogCard>();
  const [saving, setSaving] = useState(false);
  const withBuyerPrices = view === "prices";
  const withStock = view === "catalog";

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const catalog = await getStoreCatalog(controller.signal, withBuyerPrices, withStock);
        if (controller.signal.aborted) return;
        setData(catalog);
        setLoadingError("");
        if (catalog.shops.length) timer = window.setTimeout(load, 45_000);
      } catch (error) {
        if (!controller.signal.aborted) setLoadingError(error instanceof Error ? error.message : "Каталог недоступен.");
      } finally {
        if (!controller.signal.aborted) setLoadingExtras(false);
      }
    };
    async function loadFirst() {
      if (withBuyerPrices || withStock) {
        try {
          const catalog = await getStoreCatalog(controller.signal, false, false, true);
          if (controller.signal.aborted) return;
          setData(catalog);
          setLoadingError("");
          setLoadingExtras(Boolean(catalog.shops.length));
        } catch {
          // The complete request can succeed even if the initial request failed.
        }
      }
      if (!controller.signal.aborted) void load();
    }
    void loadFirst();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [withBuyerPrices, withStock, loadAttempt]);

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
      setData(await getStoreCatalog(undefined, withBuyerPrices, withStock));
    } catch (error) {
      setInteractionError(error instanceof Error ? error.message : "Не удалось сохранить изменение.");
    } finally { setSaving(false); }
  }

  const shopMap = new Map(data?.shops.map(item => [item.id, item]));
  const selectedCard = data?.cards.find(card => String(card.storeId) === storeId && card.sellerSku === sellerSku);
  const selectedShop = selectedCard && shopMap.get(selectedCard.storeId);
  if (view === "minimum") return <div className="section-data-page">
    <Link href="/products/prices">← К ценам</Link>
    {storeId && sellerSku && (loadingError ? <p role="alert">{loadingError}</p>
      : !data ? <p role="status">Загружаем выбранный товар…</p>
      : !data.canSeeFinance || !data.canEdit ? <p>Для настройки минимальной цены нужны права на финансы и изменение себестоимости.</p>
      : !selectedCard || !selectedShop ? <p>Карточка не найдена в выбранном магазине. Проверьте артикул в каталоге.</p>
      : !selectedCard.productId ? <p>Свяжите карточку с товаром в <Link href="/products/catalog">каталоге</Link>, чтобы рассчитать минимальную цену.</p>
      : <StoreMinimumForm key={cardKey(selectedCard)} card={selectedCard} store={selectedShop} />)}
    <CostsPage />
  </div>;

  const needle = filter.trim().toLocaleLowerCase("ru");
  const visible = (data?.cards ?? []).filter(card =>
    (!shop || String(card.storeId) === shop) &&
    (ozonSku ? shopMap.get(card.storeId)?.marketplace === "ozon" && ozonCatalogSku(card) === ozonSku
      : wbCard
      ? shopMap.get(card.storeId)?.marketplace === "wildberries" && card.externalId === wbCard
      : Boolean(card.archived) === (view === "archive") && [card.sellerSku, card.cardName, card.productName ?? "", card.productSku ?? ""]
        .some(value => value.toLocaleLowerCase("ru").includes(needle)))
  );
  const standaloneProducts = view === "catalog" && !shop && !wbCard && !ozonSku ? (data?.products ?? []).filter(product =>
    !data?.cards.some(card => card.productId === product.id) &&
    [product.name, product.sku].some(value => value.toLocaleLowerCase("ru").includes(needle))) : [];
  const groups = new Map<string, StoreCatalogCard[]>();
  for (const card of visible) {
    const key = card.productId ?? cardKey(card);
    const current = groups.get(key) ?? [];
    current.push(card);
    groups.set(key, current);
  }
  const countStock = (cards: StoreCatalogCard[]) => {
    const known = cards.flatMap(card => typeof card.availableStock === "number" ? [card.availableStock] : []);
    return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
  };
  const sortedGroups = [...groups].map(([id, cards]) => ({ id, cards, stock: countStock(cards) })).sort((a, b) => {
    const first = a.cards[0]!, second = b.cards[0]!;
    const byName = (first.productName ?? first.cardName).localeCompare(second.productName ?? second.cardName, "ru", { numeric: true });
    if (sorting === "article") return (first.productSku ?? first.sellerSku).localeCompare(second.productSku ?? second.sellerSku, "ru", { numeric: true }) || byName;
    if (sorting === "stock") return (b.stock ?? -1) - (a.stock ?? -1) || byName;
    return byName;
  });

  function renderCard(card: StoreCatalogCard) {
    const location = shopMap.get(card.storeId);
    if (!location) return null;
    const url = storefront(card, location.marketplace);
    const codes = location.marketplace === "ozon" ? catalogBarcodes(card.marketplaceData) : [];
    return <li key={cardKey(card)} className="catalog-store-card">
      <CatalogPhoto image={card.image} />
      <span>{platformName(location.marketplace)} · {location.name}</span>
      <span>Артикул продавца · {card.sellerSku} {card.manual && <small>Связь задана вручную</small>}</span>
      <small>{card.archived ? location.marketplace === 'ozon' ? 'В архиве Ozon' : 'В корзине ВБ' : 'Есть в каталоге площадки'}
        {card.visibilityChangedAt && card.archived ? ' · изменено ' + date.format(new Date(card.visibilityChangedAt))
          : card.catalogUpdatedAt ? ' · проверено ' + date.format(new Date(card.catalogUpdatedAt)) : ''}</small>
      {location.marketplace === "ozon" && <small>{codes.length ? "Штрихкоды Ozon · " + codes.join(" · ") : "Ozon пока не передал штрихкод"}</small>}
      {withStock && <span>Доступно {card.availableStock == null ? "—" : card.availableStock + " шт."}{card.stockPartial && card.availableStock != null && " · по доступным складам"}</span>}
      {withStock && canReadPromotion && !card.archived && <PromotionReadiness card={card} shop={location} />}
      {url && <a href={url} target="_blank" rel="noopener noreferrer">Открыть на витрине ↗</a>}
      {!card.archived && <Link className="btn btn-outline btn-sm" href={"/products/barcodes?" +
        new URLSearchParams({ store: String(card.storeId), sku: card.sellerSku })}>Штрихкоды и этикетки</Link>}
      {location.marketplace === 'ozon' && <Link className="btn btn-outline btn-sm" href={'/products/documents?' + new URLSearchParams({
        store: String(card.storeId), article: card.sellerSku,
      })}>Документы магазина</Link>}
      {data?.canEdit && !card.archived && /^[1-9]\d{0,15}$/.test(card.externalId) &&
        <Link className="btn btn-outline btn-sm" href={"/products/photo-tests?" + new URLSearchParams({ storeId: String(card.storeId), nmId: card.externalId })}>Сравнить два фото</Link>}
      {data?.canEdit && <button type="button" className="btn btn-outline btn-sm" onClick={() => { setInteractionError(""); setEdit({ card, type: "link", value: card.productId ?? "" }); }}>
        {card.productId ? "Изменить связь" : "Связать с товаром"}
      </button>}
      {data?.canEdit && <button type="button" className="btn btn-outline btn-sm" onClick={() => { setInteractionError(""); setEdit({ card, type: "visibility", value: "" }); }}>
        {card.archived ? "Восстановить" : location.marketplace === "ozon" ? "В архив Ozon" : "В корзину ВБ"}
      </button>}
    </li>;
  }

  if (view === "overview") {
    const branches = [
      { title: "A/B-тест главного фото", path: "/products/photo-tests", detail: "Выберите товар и сравните два варианта по кликам и показам" },
      { title: "Каталог", path: "/products/catalog", detail: data ? groups.size + " товаров с карточками в магазинах" : "Карточки товаров и связи с каталогом" },
      { title: "Штрихкоды товаров", path: "/products/barcodes", detail: "Генерация ВБ, выгрузка кодов Ozon и печать этикеток" },
      ...(data?.canSeeFinance ? [{ title: "Цены", path: "/products/prices", detail: visible.filter(card => Number(card.sellerPrice) > 0).length + " карточек с ценой продавца" }] : []),
      ...(data?.canSeeFinance ? [{ title: "Себестоимость и минимальные цены", path: "/products/minimum", detail: data.products.length + " товаров во внутреннем каталоге" }] : []),
      { title: "Архив и корзина", path: "/products/archive", detail: data ? data.cards.filter(card => card.archived).length + " скрытых карточек" : "Архив Ozon и корзина ВБ" },
      { title: "Документы", path: "/products/documents", detail: "Сертификаты и декларации на товары" },
      { title: "Права на бренд", path: "/products/documents/brands", detail: "Требования Ozon к подтверждению прав на бренды из каталога" },
    ];
    return <div className="section-data-page">
      <header className="page-header"><h1>Товары и цены</h1></header>
      {loadingError && <p role="alert">{loadingError}</p>}
      {branches.map(branch => <section className="card" key={branch.path}>
        <h2>{branch.title}</h2><p className="card-sub">{branch.detail}</p>
        {branch.path === "/products/catalog" && <ul>{[...groups.values()].slice(0, 5).map(([card]) =>
          <li key={cardKey(card!)}>{card!.productName ?? card!.cardName} · {card!.productSku ?? card!.sellerSku}</li>)}</ul>}
        <Link className="btn btn-card-action" href={branch.path}>Открыть «{branch.title}» →</Link>
      </section>)}
    </div>;
  }

  return <div className="section-data-page">
    <header className="page-header">
      <div>
        {fromQuality && <Link className="btn btn-outline btn-sm" href={'/quality?' + new URLSearchParams({
          source: quality, store: query.get('store') ?? '',
        })}>К отчёту качества</Link>}
        {searchOrigin.size > 0 && <Link className="btn btn-outline btn-sm" href={"/promotion/search?" + searchOrigin}>К поисковым запросам →</Link>}
        <h1>{view === "catalog" ? "Каталог" : view === "prices" ? "Цены" : view === "archive" ? "Архив и корзина" : "История цен"}</h1>
      </div>
      {view === "catalog" && <div className="header-actions">
        <Link className="btn btn-outline" href="/products/photo-tests">A/B-тест главного фото</Link>
        {data?.canEdit && <Link className="btn btn-primary" href="/products/new">Создать товар</Link>}
      </div>}
    </header>
    {loadingError && <div>
      <p role="alert">{loadingError}</p>
      <button className="btn btn-outline" type="button" onClick={() => setLoadAttempt(value => value + 1)}>Повторить загрузку каталога</button>
    </div>}
    {!data && !loadingError && <p role="status">Загружаем каталог…</p>}
    {loadingExtras && <p className="card-sub" role="status">{withStock ? "Каталог открыт. Уточняем остатки." : "Каталог открыт. Уточняем цены на витрине."}</p>}
    {data && (view === "history" ? <section className="card">
      {!data.canSeeFinance ? <DataNotice state="unavailable" text="Для просмотра истории цен нужен доступ к финансам." />
        : selectedCard ? <><h2>{selectedCard.productName ?? selectedCard.cardName}</h2><p>{selectedShop?.name} · {selectedCard.sellerSku}</p><PriceChart card={selectedCard} /></>
        : <DataNotice state="unavailable" text={shopMap.get(Number(storeId))?.error ?? "Карточка не найдена в каталоге выбранного магазина."}
          action={<Link className="btn btn-outline" href={'/products/catalog?' + new URLSearchParams({ store: storeId ?? '', article: sellerSku ?? '' })}>Открыть каталог</Link>} />}
    </section> : <>
      <section className="card">
        {wbCard && <p className="card-sub">Артикул ВБ · {wbCard} <button className="btn btn-outline btn-sm"
          type="button" onClick={() => setFilter("")}>Сбросить артикул ВБ</button></p>}
        {withBuyerPrices && data.buyerStatus?.map(item => <p key={item.storeId} role="status">{shopMap.get(item.storeId)?.name} · {item.detail}</p>)}
        <div className="header-actions">
          <label>Поиск <input value={filter} onChange={event => setFilter(event.target.value)} placeholder="Название или артикул" /></label>
          <label>Магазин <select value={shop} onChange={event => setShop(event.target.value)}><option value="">Все магазины</option>{data.shops.map(item =>
            <option value={item.id} key={item.id}>{platformName(item.marketplace)} · {item.name}</option>)}</select></label>
          {withStock && <label>Сортировка <select value={sorting} onChange={event => setSorting(event.target.value)}>
            <option value="stock">Сначала больше остатков</option><option value="name">По названию</option><option value="article">По артикулу</option>
          </select></label>}
        </div>
        <details><summary>Загрузка товаров</summary>
          {data.shops.length ? <ul>{data.shops.map(item => <li key={item.id}>{platformName(item.marketplace)} · {item.name} — {item.error ??
            (item.sync?.updatedAt ? `Обновлено ${new Date(item.sync.updatedAt).toLocaleString("ru-RU")}${item.sync.stale ? ". Обновляется" : ""}` : "В очереди")}</li>)}</ul>
            : <p>Подключите магазин в разделе «Подключения API».</p>}
        </details>
      </section>
      <section className="card">
        {(view === "catalog" || view === "archive") && sortedGroups.map(({ id: key, cards, stock }) => {
          const ordered = [...cards].sort((a, b) => Number(shopMap.get(b.storeId)?.marketplace === "wildberries")
            - Number(shopMap.get(a.storeId)?.marketplace === "wildberries") || (data.shops.findIndex(shop => shop.id === a.storeId) - data.shops.findIndex(shop => shop.id === b.storeId)));
          const first = ordered[0]!;
          const image = ordered.find(card => card.image)?.image;
          return <details key={key} className="section-data-action" open={wbCard || ozonSku ? true : undefined}>
            <summary className="catalog-group-summary">
              <span className="catalog-summary-photo"><CatalogPhoto image={image} /></span>
              <span className="catalog-summary-title"><strong>{first.productName ?? first.cardName}</strong>
                <small className="card-sub">{first.productSku ?? first.sellerSku} · {cards.length} {cards.length === 1 ? "карточка" : cards.length < 5 ? "карточки" : "карточек"}</small></span>
              {withStock && <strong className="catalog-summary-stock">{stock === null ? "Остатки уточняются" : "Доступно " + stock + " шт."}
                {stock !== null && cards.some(card => card.stockPartial || card.availableStock == null) && <small>по доступным данным</small>}</strong>}
            </summary>
            {first.productId && <Link href={`/products/card/${first.productId}`}>Открыть товар</Link>}
            {first.productId && ordered.length > 1 && <details className="section-data-action">
              <summary>Сравнить связанные карточки по магазинам</summary>
              <ul>{ordered.map(card => {
                const shop = shopMap.get(card.storeId);
                if (!shop) return null;
                return <li key={cardKey(card)} className="section-data-action">
                  <strong>{platformName(shop.marketplace)} · {shop.name} · {card.sellerSku}</strong>
                  <p className="card-sub">{card.archived ? "В архиве" : "В каталоге"}
                    {card.catalogUpdatedAt && " · карточка проверена " + date.format(new Date(card.catalogUpdatedAt))}</p>
                  {withStock && <p className="card-sub">Остаток площадки · {card.availableStock == null ? "уточняется"
                    : card.availableStock + " шт." + (card.stockPartial ? " · по доступным складам" : "")}</p>}
                  {data.canSeeFinance && <p className="card-sub">Цена продавца · {card.sellerPrice == null ? "уточняется" : card.sellerPrice + " ₽"}{" "}
                    <Link href={"/products/prices/" + card.storeId + "/" + encodeURIComponent(card.sellerSku)}>Открыть цену</Link>
                  </p>}
                </li>;
              })}</ul>
            </details>}
            <ul className="catalog-store-cards">{ordered.map(renderCard)}</ul>
          </details>;
        })}
        {standaloneProducts.map(product => <div key={product.id}><Link href={`/products/card/${product.id}`}>{product.name} · {product.sku}</Link></div>)}
        {view === "prices" && data.canSeeFinance && visible.length > 0 && <>
          {data.canEdit && <div className="header-actions">
            <button type="button" className="btn btn-outline" disabled={!shopMap.has(Number(shop))}
              onClick={() => setBulkPriceStore(shopMap.get(Number(shop)))}>Массовое изменение цен</button>
            {!shopMap.has(Number(shop)) && <small className="card-sub">Выберите один магазин, чтобы изменить несколько цен.</small>}
          </div>}
          <ul className="catalog-price-cards" aria-label="Цены товаров">
            {visible.map(card => {
              const shop = shopMap.get(card.storeId);
              const history = '/products/prices/' + card.storeId + '/' + encodeURIComponent(card.sellerSku);
              return <li key={cardKey(card)}>
                <strong>{card.productName ?? card.cardName}</strong>
                <p className="card-sub">{card.sellerSku}{shop && ' · ' + platformName(shop.marketplace) + ' · ' + shop.name}</p>
                <dl>
                  <div><dt>Цена продавца</dt><dd><CatalogSellerPrice card={card} /></dd></div>
                  <div><dt>Наш минимум</dt><dd>{price(card.minimumPrice)}</dd></div>
                </dl>
                {data.canEdit && <button className="btn btn-outline" type="button" onClick={() => setPriceCard(card)}>Изменить цену</button>}
                <details>
                  <summary>Другие цены и история</summary>
                  <dl>
                    <div><dt>Цена по акции</dt><dd>{card.promotion && Number(card.promotionPrice) > 0
                      ? <Link href={'/promotion/actions/' + card.storeId + '/' + card.promotion.id + '?return=prices'}>{price(card.promotionPrice)} →</Link>
                      : price(card.promotionPrice)}</dd></div>
                    <div><dt>Цена покупателя</dt><dd><CatalogBuyerPrice card={card} marketplace={shop?.marketplace} /></dd></div>
                    <div><dt>Минимум площадки</dt><dd>{price(card.marketplaceMinimum)}</dd></div>
                  </dl>
                  <div className="header-actions">
                    <Link className="btn btn-outline" href={history}>История цены</Link>
                    {data.canEdit && card.productId && <Link className="btn btn-outline"
                      href={'/products/minimum/' + card.storeId + '/' + encodeURIComponent(card.sellerSku)}>Настроить минимум</Link>}
                    {shop?.marketplace === 'wildberries' && <button className="btn btn-outline" type="button"
                      onClick={() => setWholesaleCard(card)}>Оптовые цены ВБ</button>}
                  </div>
                </details>
              </li>;
            })}
          </ul>
          <div className="catalog-price-table">
            <SortableTable label="Цены товаров" rows={visible} rowKey={cardKey} sticky
          columns={[
            { key: "product", title: "Товар", value: card => card.productName ?? card.cardName },
            { key: "sku", title: "Артикул", value: card => card.sellerSku },
            { key: "store", title: "Магазин", value: card => {
              const location = shopMap.get(card.storeId);
              return location ? platformName(location.marketplace) + " · " + location.name : null;
            } },
            { key: "seller", title: "Цена продавца", value: card => Number(card.sellerPrice) || null, numeric: true,
              render: card => <><CatalogSellerPrice card={card} /> {data.canEdit && <button className="btn btn-outline btn-sm" type="button" onClick={() => setPriceCard(card)}>Изменить цену</button>}
                {shopMap.get(card.storeId)?.marketplace === 'wildberries' && <button className="btn btn-outline btn-sm" type="button"
                  onClick={() => setWholesaleCard(card)}>Оптовые цены ВБ</button>}</> },
            { key: "promo", title: "Цена по акции", value: card => Number(card.promotionPrice) || null, numeric: true,
              render: card => card.promotion && Number(card.promotionPrice) > 0
                ? <Link href={'/promotion/actions/' + card.storeId + '/' + card.promotion.id + '?return=prices'} title={card.promotion.name}>{price(card.promotionPrice)} →</Link>
                : price(card.promotionPrice) },
            { key: "buyer", title: "Цена покупателя", value: card => card.buyerPrice, numeric: true,
              render: card => <CatalogBuyerPrice card={card} marketplace={shopMap.get(card.storeId)?.marketplace} /> },
            { key: "platformMin", title: "Минимум в кабинете", value: card => Number(card.marketplaceMinimum) || null, numeric: true,
              render: card => price(card.marketplaceMinimum) },
            { key: "ownMin", title: "Наш минимум", value: card => Number(card.minimumPrice) || null, numeric: true,
              render: card => <>{price(card.minimumPrice)} {data.canEdit && card.productId && <Link className="btn btn-outline btn-sm"
                href={'/products/minimum/' + card.storeId + '/' + encodeURIComponent(card.sellerSku)}>Настроить минимум</Link>}</> },
            { key: "history", title: "Последняя цена в истории", numeric: true,
              value: card => card.history?.reduce<number | null>((latest, point) =>
                Number(point.sellerPrice) > 0 ? Number(point.sellerPrice) : latest, null),
              render: card => <Link className="catalog-sparkline" href={'/products/prices/' + card.storeId + '/' + encodeURIComponent(card.sellerSku)} aria-label={'История цены ' + card.sellerSku}>
                <PriceChart card={card} compact />
              </Link> },
          ]} />
          </div>
        </>}
        {view === "prices" && !data.canSeeFinance && <p>Для просмотра цен нужен доступ к финансовым данным.</p>}
        {!visible.length && !standaloneProducts.length && <>
          {loadingExtras ? <p role="status">Загружаем данные каталога…</p>
            : needle || wbCard || ozonSku ? <div role="status">
              <p>По этому поиску карточек не найдено.</p>
              <button type="button" className="btn btn-card-action" onClick={() => setFilter('')}>Очистить поиск</button>
            </div>
              : <p>{shop ? "В этом магазине пока нет карточек." : "Карточки появятся после загрузки из магазинов."}</p>}
        </>}
      </section>
    </>)}
    {interactionError && !edit && <p role="alert">{interactionError}</p>}
    {priceCard && <PriceEditor card={priceCard} storeName={`${shopMap.get(priceCard.storeId)?.marketplace === "ozon" ? "Ozon" : "ВБ"} · ${shopMap.get(priceCard.storeId)?.name ?? ""}`}
      onClose={() => setPriceCard(undefined)} />}
    {bulkPriceStore && data && <BulkPrices shop={bulkPriceStore} cards={data.cards} onClose={() => setBulkPriceStore(undefined)} />}
    {wholesaleCard && <WholesaleEditor card={wholesaleCard} shop={shopMap.get(wholesaleCard.storeId)?.name ?? ''} onClose={() => setWholesaleCard(undefined)} />}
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
