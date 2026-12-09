import PlatformChoice from "@/components/PlatformChoice";
import PreferenceChoice from "@/components/PreferenceChoice";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { getStoreCatalog, type StoreCatalog } from "@/lib/cogs-api";
import { trackSupportAction, useSupportOperation } from "@/lib/support-engagement";
import MarketplaceActivity, { PhotoWindows, type MarketplaceActivityEvent } from "./MarketplaceActivity";
import "./wb-tools.css";

type Metrics = { dates: string[]; views: number; clicks: number; ctr: number | null };
type OrderMetrics = { dates: string[]; units: number };
type IntervalMetrics = { units: number; hours: number };
type Test = {
  connection_id?: number;
  history?: MarketplaceActivityEvent[];
  hourly_coverage?: Record<string, { variant: "a" | "b"; stock: "available" | "empty" | "unknown"; seconds: number; bounded?: true }>;
  id: string; sku: string; title: string; campaign_name: string; by_orders?: boolean; state: string;
  marketplace?: "ozon" | "wildberries";
  variant: "a" | "b" | "original" | null; start_day: string; detail: string | null; has_original: boolean;
  priceChanged?: boolean | null;
  interval_minutes?: number | null;
  duration_days?: number;
  rotation_at?: string | null;
  rotation_started_at?: string | null;
  confirmedChanges?:number;
  stock?: { quantity: number | null; stale: boolean; partial: boolean };
  verified_at?: string | null;
  report: ({ a: Metrics; b: Metrics; higher: "a" | "b" | null; mode?: undefined } |
    { a: OrderMetrics; b: OrderMetrics; higher: "a" | "b" | null; mode: "orders" } |
    { a: IntervalMetrics; b: IntervalMetrics; higher: null; complete: boolean; mode: "interval-orders" }) | null; samples: Record<string, "a" | "b">;
};
type Screen = { tests: Test[]; stores?: { id:number; name:string; marketplace:string }[]; card: { name: string; sellerSku: string; storeName: string; quantity: number | null; confirmed: boolean; sale: boolean | null;
  updatedAt?: string | null; ozonApparel?: boolean } | null;
  marketplace?: "ozon" | "wildberries"; editable: boolean; detail?: string };
type Stock = { id: number; amounts: Record<string, number | null>; confirmed: boolean; saleChecked: boolean; aggregate?: boolean; inSale?: Record<string, number | null>;
  updatedAt?: string | null; saleUpdatedAt?: string | null; detail?: string; stockSource?: StockSource; saleSource?: StockSource; categories?: Record<string, boolean> };
type StockSource = { state: "waiting" | "failed" | "partial" | "stale" | "ready"; detail?: string;
  updatedAt?: string | null; nextAttemptAt?: string | null };
const sourceLabels: Record<StockSource["state"], string> = {
  waiting: "Ожидаем ответ площадки", failed: "Площадка не подтвердила данные", partial: "Получена часть списка",
  stale: "Выгрузка обновляется", ready: "Выгрузка подтверждена",
};
type Action = "stop" | "apply" | "restore" | "close";
type PhotoVariant = "a" | "b";
type Confirmation = { id: string } & ({ action: Action } | { action: "finish"; variant: PhotoVariant });
const variantLetter = { a: "А", b: "Б" } as const;
const path = "/api/marketplace/wb-photo-tests";
const intervalLabels: Record<number,string> = {30:"30 минут",60:"1 час",120:"2 часа",1440:"1 день"};

function PhotoDuration({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <label>Длительность теста, суток
    <input type="number" min={1} max={28} step={1} required value={value} onChange={event => onChange(event.target.value)} />
    <small>От 1 до 28 суток с первого подтверждённого показа.</small>
  </label>;
}

function PhotoInterval({value,onChange}:{value:number;onChange:(value:number)=>void}) {
  return <PreferenceChoice label="Интервал смены фото" value={value} onChange={onChange}
    choices={Object.entries(intervalLabels).map(([minutes, label]) => ({ value:Number(minutes), label:"Раз в " + label }))} />;
}
const hoursFromSamples = (test: Test, variant: "a" | "b") =>
  24 * Object.values(test.samples ?? {}).filter(value => value === variant).length;
const status: Record<string, string> = { queued: "Ожидает запуска", running: "Идёт тест", restoring: "Возвращаем исходное фото",
  report: "Собираем результаты", applying: "Меняем главное фото", review: "Требуется проверка", done: "Завершён" };
const actionLabels: Record<Action, string> = { stop: "Остановить и вернуть исходное фото", apply: "Применить фото с более высоким показателем",
  restore: "Вернуть исходное фото", close: "Завершить после ручной проверки" };
const label = { a: "Фото А", b: "Фото Б", original: "Исходное фото" };
const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const moscowTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Moscow" });

function PhotoTestPicker({ store }: { store:string }) {
  const [catalog, setCatalog] = useState<StoreCatalog>();
  const [eligibility, setEligibility] = useState<Stock[]>();
  const [query, setQuery] = useState("");
  const [marketplace, setMarketplace] = useState("");
  const [catalogError, setCatalogError] = useState("");
  const [stockError, setStockError] = useState("");
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const [stockAttempt, setStockAttempt] = useState(0);
  const [group, setGroup] = useState<string>();
  const [checkingShop, setCheckingShop] = useState<number>();
  const [retryMessage, setRetryMessage] = useState("");
  const retryRequest = useRef<AbortController>(undefined);
  const stockSequence = useRef(0);
  useEffect(() => () => retryRequest.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    void getStoreCatalog(controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setCatalog(data);
      setCatalogError("");
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setCatalogError(reason instanceof Error ? reason.message : "Не удалось открыть список товаров.");
    });
    return () => controller.abort();
  }, [catalogAttempt]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    function schedule() {
      timer = window.setTimeout(() => document.hidden ? schedule() : void refreshStock(), 30_000);
    }
    async function refreshStock() {
      if (retryRequest.current) { schedule(); return; }
      const sequence = ++stockSequence.current;
      try {
        const data = await workspaceRequest<{ shops: Stock[] }>(path + "?picker=1" + (store ? "&storeId=" + encodeURIComponent(store) : ""), { signal: controller.signal });
        if (!controller.signal.aborted && sequence === stockSequence.current) {
          setEligibility(data.shops);
          setStockError("");
        }
      } catch (reason) {
        if (!controller.signal.aborted && sequence === stockSequence.current)
          setStockError(reason instanceof Error ? reason.message : "Не удалось проверить остатки.");
      }
      if (!controller.signal.aborted) schedule();
    }
    void refreshStock();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [stockAttempt,store]);
  async function refreshShop(id: number) {
    if (retryRequest.current) return;
    const controller = new AbortController();
    retryRequest.current = controller;
    stockSequence.current++;
    setCheckingShop(id);
    setRetryMessage("");
    try {
      const value = await workspaceRequest<{ shops: Stock[] }>(path + "?picker=1&storeId=" + id, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const shop = value.shops.find(item => item.id === id);
      if (!shop) {
        setEligibility(current => current?.filter(item => item.id !== id));
        setRetryMessage("Магазин больше недоступен. Проверьте доступ.");
        return;
      }
      setEligibility(current => [...(current ?? []).filter(item => item.id !== id), shop]);
      setRetryMessage(shop.confirmed && shop.saleChecked ? "Выгрузки магазина подтверждены." : "Проверили состояние загрузки. Показываем доступный результат магазина.");
    } catch (reason) {
      if (!controller.signal.aborted) setRetryMessage(reason instanceof Error ? reason.message : "Не удалось проверить магазин.");
    } finally {
      retryRequest.current = undefined;
      if (!controller.signal.aborted) setCheckingShop(undefined);
    }
  }
  const needle = query.trim().toLocaleLowerCase("ru");
  const visibleShops = (catalog?.shops ?? []).filter(shop => (!store || String(shop.id)===store) && (!marketplace || shop.marketplace === marketplace));
  const cards = (catalog?.cards ?? []).filter(card => visibleShops.some(shop => shop.id === card.storeId) && (!store || String(card.storeId) === store) &&
    (!needle || [card.cardName, card.productName ?? "", card.sellerSku, card.externalId].some(word => word.toLocaleLowerCase("ru").includes(needle))));
  const evaluated = cards.map(card => {
    const shop = catalog?.shops.find(shop => shop.id === card.storeId);
    const stock = eligibility?.find(entry => entry.id === card.storeId);
    const ozon = shop?.marketplace === "ozon";
    let sku = card.externalId;
    let ozonApparel: boolean | undefined;
    if (ozon) {
      try {
        const product = JSON.parse(card.marketplaceData);
        sku = String(product.ozonSku ?? "");
        ozonApparel = stock?.categories?.[String(product.descriptionCategoryId ?? "")];
      } catch { sku = ""; }
    }
    const listed = ozon && Object.hasOwn(stock?.inSale ?? {}, "offer:" + card.sellerSku);
    const outsideSale = ozon && stock?.saleChecked && !listed;
    const awaitingSale = ozon && !listed && !outsideSale;
    const quantities = listed ? stock?.inSale : stock?.amounts;
    const units = quantities?.["sku:" + sku] ?? (ozon ? quantities?.["offer:" + card.sellerSku] : null) ?? null;
    const confirmed = Boolean(stock?.confirmed);
    const reason = card.archived ? "Карточка в архиве" : !/^[1-9]\d{0,15}$/.test(card.externalId) || !sku ? "Площадка пока не передала код товара" :
      confirmed && units === 0 ? "Товара нет на складе площадки" :
      outsideSale ? "Карточка Ozon вне продажи" :
      !confirmed || units === null ? stock?.detail ?? "Остаток пока не подтверждён" :
      awaitingSale ? stock?.saleSource?.detail ?? "Ждём статусы продажи из отчёта Ozon по товарам с остатком" : null;
    const canPreview = !card.archived && !!sku && /^[1-9]\d{0,15}$/.test(card.externalId);
    const checkedAt = stock?.updatedAt;
    const pending = !outsideSale && !!stock && ((awaitingSale && !stock.detail) || !confirmed || units === null) && !card.archived &&
      !!sku && /^[1-9]\d{0,15}$/.test(card.externalId) && !(confirmed && units === 0);
    const saleLabel = ozon ? 'Продажа Ozon · ' + (listed ? 'подтверждена' : outsideSale ? 'карточка вне продажи' : 'уточняется')
      + (stock?.saleUpdatedAt ? ' · ' + moscowTime.format(new Date(stock.saleUpdatedAt)) + ' МСК' : '') : undefined;
    return { card, reason, pending, canPreview, marketplace: shop?.marketplace, ozonApparel, stockLabel: (ozon ? "Ozon FBO" : "ВБ FBW") + " · " + (shop?.name ?? "Магазин") + " · " +
      (units === null ? "Остаток неизвестен" : number.format(units) + " шт." + (confirmed ? "" : " по последней выгрузке")) + (stock?.aggregate ? ' · резервная сводка ВБ' : '') +
      (checkedAt ? " · выгрузка " + moscowTime.format(new Date(checkedAt)) + " МСК" : ""), saleLabel, sku };
  });
  const products = evaluated.filter(item => item.reason === null);
  const pendingProducts = evaluated.filter(item => item.reason !== null && item.pending);
  const unavailable = evaluated.filter(item => item.reason !== null && !item.pending);
  const pendingShops = visibleShops.filter(item => pendingProducts.some(product => product.card.storeId === item.id));
  const groupProducts = group && !catalogError && !stockError ? products.filter(item => item.card.productId === group) : [];
  const ready = Boolean(catalog && eligibility && !catalogError && !stockError);
  return <section className="card">
    <h2>Выберите товар для теста</h2>
    <p className="card-sub">Выберите товар в продаже с подтверждённым остатком на складе площадки. Тест сравнивает, сколько штук заказали с каждым фото.</p>
    {group && groupProducts.length > 0 && <MultiStorePhotoSetup key={group} products={groupProducts} onClose={() => setGroup(undefined)} />}
    {catalogError ? <div className="section-data-action">
      <p role="alert">Каталог. {catalogError}</p>
      <button className="btn btn-outline" type="button" onClick={() => {
        setCatalogError("");
        setCatalogAttempt(value => value + 1);
      }}>Загрузить каталог повторно</button>
    </div> : !catalog && <p role="status">Загружаем каталог товаров…</p>}
    {stockError ? <div className="section-data-action">
      <p role="alert">Остатки. {stockError}</p>
      <button className="btn btn-outline" type="button" onClick={() => {
        setEligibility(undefined);
        setStockError("");
        setStockAttempt(value => value + 1);
      }}>Проверить остатки повторно</button>
    </div> : !eligibility && <p role="status">Проверяем остатки на складах площадок…</p>}
    {ready && <>
      <div className="header-actions">
        <label>Товар <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Название, артикул или SKU" /></label>
        {!store && <PlatformChoice all="" value={marketplace} onChange={setMarketplace} />}
      </div>
      {!products.length && <p>По этим фильтрам пока нет товаров, доступных для теста.</p>}
      <ul className="photo-picker-list">
        {products.map(({ card, stockLabel, saleLabel, sku }) => {
          const matches = card.productId && !store && !marketplace ? products.filter(item => item.card.productId === card.productId) : [];
          return <li key={card.storeId + ":" + card.externalId}>
            <div className="photo-picker-card">
              {card.image && /^https?:\/\//i.test(card.image) && <img src={card.image} alt="" width={48} height={60} loading="lazy"
                onError={event => { event.currentTarget.hidden = true; }} />}
              <div><strong>{card.productName ?? card.cardName}</strong>
                <small>{card.sellerSku} · код площадки {sku}</small><small>{stockLabel}</small>
                {saleLabel && <small>{saleLabel}</small>}</div>
            </div>
            <Link className="btn btn-outline" href={"/products/photo-tests?" +
              new URLSearchParams({ storeId: String(card.storeId), nmId: card.externalId, ...(store?{testStore:store}:{}) })}>Выбрать</Link>
            {card.productId && matches.length > 1 && matches[0].card === card && <button className="btn btn-outline" type="button"
              onClick={() => setGroup(card.productId!)}>Выбрать несколько магазинов</button>}
          </li>;
        })}
      </ul>
      {!!pendingShops.length && <section className="photo-stock-check">
        <h3>Товары с неподтверждёнными данными</h3>
        {pendingShops.map(shop => {
          const stock = eligibility?.find(item => item.id === shop.id);
          return <div key={shop.id}>
            <strong>{shop.marketplace === "ozon" ? "Ozon" : "ВБ"} · {shop.name}</strong>
            {([["Остатки", stock?.stockSource], ["Продажа", stock?.saleSource]] as const).map(([label, source]) =>
              source && <p className="card-sub" key={label}>{label} · {sourceLabels[source.state]}
                {source.detail && ` · ${source.detail}`}
                {source.updatedAt && ` · обновлено ${moscowTime.format(new Date(source.updatedAt))} МСК`}
                {source.nextAttemptAt && ` · повтор ${moscowTime.format(new Date(source.nextAttemptAt))} МСК`}</p>)}
            <button type="button" className="btn btn-outline" onClick={() => void refreshShop(shop.id)} disabled={checkingShop !== undefined}>
              {checkingShop === shop.id ? "Проверяем…" : "Проверить снова"}
            </button>
            <ul className="photo-picker-list">{pendingProducts.filter(item => item.card.storeId === shop.id).map(({ card, reason, stockLabel, saleLabel, sku, canPreview }) =>
              <li key={card.externalId}><div><strong>{card.productName ?? card.cardName} · {card.sellerSku}</strong>
                <small>Код площадки {sku} · {stockLabel}</small>{saleLabel && <small>{saleLabel}</small>}</div><span>{reason}</span>
                {canPreview && <Link className="btn btn-outline" href={"/products/photo-tests?" +
                  new URLSearchParams({ storeId: String(card.storeId), nmId: card.externalId, ...(store?{testStore:store}:{}) })}>Посмотреть главное фото</Link>}</li>)}</ul>
          </div>;
        })}
      </section>}
      {retryMessage && <p role="status" className="card-sub">{retryMessage}</p>}
      {!!unavailable.length && <details>
        <summary>Товары, которые пока не могут участвовать в A/B-тестах · {unavailable.length}</summary>
        <ul className="photo-picker-list">{unavailable.map(({ card, reason, stockLabel }) =>
          <li key={card.storeId + ":" + card.externalId}>
            <div><strong>{card.productName ?? card.cardName} · {card.sellerSku}</strong><small>{stockLabel}</small></div><span>{reason}</span>
          </li>)}</ul>
      </details>}
    </>}
  </section>;
}

function FilePreview({ file, title }: { file?: File; title: string }) {
  const [src, setSource] = useState("");
  useEffect(() => {
    if (!file) { setSource(""); return; }
    const url = URL.createObjectURL(file);
    setSource(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return src ? <img src={src} alt={title} /> : null;
}

type PhotoDimensions = { width: number; height: number };
type CheckedPhoto = { file: File; dimensions: PhotoDimensions };
function ozonPhotoSizeIssue({ width, height }: PhotoDimensions, apparel?: boolean) {
  if (apparel) return width < 900 || height < 1200 ? "нужен размер от 900 × 1200 пикселей для одежды, обуви и аксессуаров" : "";
  return width < 200 || height < 200 || width > 4320 || height > 7680 ? "допустим размер от 200 × 200 до 4320 × 7680 пикселей" : "";
}
function PhotoInput({ title, formats, file, onChoose, children, requireWbSize = false, ozon = false, ozonApparel }: {
  title: string; formats: string; file?: File; onChoose: (file: File | undefined, dimensions?: PhotoDimensions) => void;
  children?: ReactNode; requireWbSize?: boolean; ozon?: boolean; ozonApparel?: boolean;
}) {
  const id = useId();
  const revision = useRef(0);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  useEffect(() => () => { revision.current += 1; }, []);
  async function choose(candidate: File) {
    const attempt = ++revision.current;
    onChoose(undefined);
    setError("");
    setChecking(true);
    try {
      if (!formats.split(",").includes(candidate.type)) {
        throw new Error(formats.includes("image/webp") ? "Выберите JPG, PNG или WebP." : "Выберите JPG или PNG.");
      }
      if (!candidate.size || candidate.size > 10 * 1024 * 1024) {
        throw new Error("Выберите изображение размером до 10 МБ.");
      }
      const url = URL.createObjectURL(candidate);
      const image = new Image();
      try {
        image.src = url;
        await image.decode().catch(() => { throw new Error("Файл не открылся как изображение. Выберите другое фото."); });
        if (image.naturalWidth * image.naturalHeight > 64_000_000) {
          throw new Error("Уменьшите разрешение фото до 64 мегапикселей.");
        }
        if (requireWbSize && (image.naturalWidth < 700 || image.naturalHeight < 900)) {
          throw new Error("Для ВБ нужно фото размером от 700 × 900 пикселей.");
        }
        const issue = ozon ? ozonPhotoSizeIssue({ width: image.naturalWidth, height: image.naturalHeight }, ozonApparel) : "";
        if (issue) throw new Error("Для Ozon " + issue + ".");
      } finally { URL.revokeObjectURL(url); }
      if (attempt === revision.current) onChoose(candidate, { width: image.naturalWidth, height: image.naturalHeight });
    } catch (reason) {
      if (attempt === revision.current) setError(reason instanceof Error ? reason.message : "Проверьте выбранное фото.");
    } finally {
      if (attempt === revision.current) setChecking(false);
    }
  }
  return <div className="photo-test-variant">
    <label className={"photo-test-drop" + (file ? " has-photo" : "")} onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        const candidate = event.dataTransfer.files[0];
        if (candidate) void choose(candidate);
      }}>
      <strong>{title}</strong>
      <span className="photo-test-stage">{file
        ? <FilePreview file={file} title={"Предпросмотр " + title} />
        : <span>Перетащите фото сюда</span>}</span>
      <span className="photo-test-file-link">{file ? "Заменить фото файлом" : "Выбрать файл"}</span>
      <input aria-label={title} aria-describedby={error || checking ? id : undefined} aria-invalid={Boolean(error)}
        type="file" accept={formats}
        onChange={event => {
          if (event.currentTarget.files?.[0]) void choose(event.currentTarget.files[0]);
          event.currentTarget.value = "";
        }} />
    </label>
    {checking && <p id={id} role="status">Проверяем фото…</p>}
    {error && <p id={id} role="alert">{error}</p>}
    {children}
  </div>;
}

type LinkedPhotoCard = { card: StoreCatalog["cards"][number]; stockLabel: string; marketplace?: string; ozonApparel?: boolean };

function MultiStorePhotoSetup({ products, onClose }: { products: LinkedPhotoCard[]; onClose: () => void }) {
  const beginGroup = useSupportOperation("photo");
  const keyOf = ({ card }: LinkedPhotoCard) => card.storeId + ":" + card.externalId;
  const paramsOf = ({ card }: LinkedPhotoCard) => new URLSearchParams({ storeId: String(card.storeId), nmId: card.externalId });
  const [checked, setChecked] = useState<string[]>(() => products.map(keyOf));
  const [photoA, setPhotoA] = useState<CheckedPhoto>();
  const [photoB, setPhotoB] = useState<CheckedPhoto>();
  const [received, setReceived] = useState<Record<string, { file: File; hash: string }>>();
  const [outcomes, setOutcomes] = useState<Record<string, string>>({});
  const [allowed, setAllowed] = useState(false);
  const [interval,setIntervalMinutes]=useState(60);
  const [duration, setDuration] = useState("28");
  const [busy, setBusy] = useState(false);
  const selected = products.filter(item => checked.includes(keyOf(item)));
  const formats = "image/jpeg,image/png";
  const requireWbSize = selected.some(item => item.marketplace === "wildberries");
  const photoRestrictions = [photoA, photoB].flatMap((photo, index) => {
    if (!photo) return [];
    const { width, height } = photo.dimensions;
    const variant = index === 0 ? "Фото А" : "Фото Б";
    return selected.flatMap(item => {
      if (item.marketplace === "wildberries" && (width < 700 || height < 900)) {
        return [variant + " · " + item.stockLabel + " · требуется минимум 700 × 900 пикселей."];
      }
      const issue = item.marketplace === "ozon" ? ozonPhotoSizeIssue(photo.dimensions, item.ozonApparel) : "";
      if (issue) {
        return [variant + " · " + item.stockLabel + " · " + issue + "."];
      }
      return [];
    });
  });
  const ready = Boolean(photoB && selected.length && !photoRestrictions.length && selected.every(item => photoA || received?.[keyOf(item)]));
  useEffect(() => { beginGroup.observe("opened"); }, []);
  useEffect(() => { if (ready) beginGroup.observe("preview"); }, [ready]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all(products.map(async item => {
      try {
        const response = await fetch(path + "/primary?" + paramsOf(item), { signal: controller.signal, credentials: "same-origin" });
        const hash = response.headers.get("X-Photo-Hash");
        if (!response.ok || !hash) return [];
        const blob = await response.blob();
        return [[keyOf(item), { file: new File([blob], "Главное фото карточки", { type: blob.type }), hash }]] as const;
      } catch { return []; }
    })).then(entries => { if (!controller.signal.aborted) setReceived(Object.fromEntries(entries.flat())); });
    return () => controller.abort();
  }, [products.map(keyOf).join(",")]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!photoB || !ready || !allowed || busy || Object.keys(outcomes).length) return;
    const finish = beginGroup();
    let sent = 0;
    setBusy(true);
    try {
      for (const item of selected) {
        const primary = received?.[keyOf(item)];
        const file = photoA?.file ?? primary?.file;
        if (!file) continue;
        const body = new FormData();
        body.append("nmId", item.card.externalId);
        body.append("intervalMinutes", String(interval));
        body.append("durationDays", duration);
        body.append("a", file);
        body.append("b", photoB.file);
        if (!photoA && primary) body.append("originalHash", primary.hash);
        let message: string;
        try {
          const response = await fetch(path + "?" + paramsOf(item), { method: "POST", credentials: "same-origin", body });
          if (response.ok) sent++;
          const result = await response.json().catch(() => null);
          message = response.ok ? "Поставлен в очередь" : result?.error ?? "Не удалось подтвердить запуск";
        } catch { message = "Результат неизвестен. Проверьте список тестов перед повтором."; }
        setOutcomes(current => ({ ...current, [keyOf(item)]: message }));
      }
    } finally {
      finish(sent === selected.length ? "sent" : sent ? "partial" : "failed");
      setBusy(false);
    }
  }
  const sent = Object.keys(outcomes).length > 0;
  return <form className="card wb-photo-form" onSubmit={start}>
    <h3>Один товар в нескольких магазинах</h3>
    <p className="card-sub">Для каждой выбранной карточки создаётся отдельный тест. Результаты сравниваются внутри магазина.</p>
    <fieldset disabled={busy || sent}><legend>Карточки для теста</legend>
      {products.map(item => {
        const key = keyOf(item), primary = received?.[key];
        return <div className="section-data-action" key={key}>
          <label><input type="checkbox" checked={checked.includes(key)} onChange={event => {
            const checkedNow = event.currentTarget.checked;
            setChecked(current => checkedNow ? [...new Set([...current, key])] : current.filter(entry => entry !== key));
            setAllowed(false);
          }} /> {item.stockLabel}</label>
          {!photoA && primary && <FilePreview file={primary.file} title={"Фото А · " + item.stockLabel} />}
          {!photoA && !primary && <p className="card-sub">{received ? "Главное фото недоступно. Можно выбрать новое А." : "Загружаем главное фото…"}</p>}
          {outcomes[key] && <p role="status">{outcomes[key]}</p>}
        </div>;
      })}
    </fieldset>
    <fieldset disabled={busy || sent}><legend>Фотографии · {formats.includes("image/webp") ? "JPG, PNG или WebP" : "JPG или PNG"}
      {requireWbSize ? " · от 700 × 900 пикселей" : ""}</legend>
      <div className="wb-photo-grid">
        <PhotoInput title="Заменить фото А во всех тестах" formats={formats} file={photoA?.file}
          onChoose={(file, dimensions) => { setPhotoA(file && dimensions ? { file, dimensions } : undefined); setAllowed(false); }}>
          {!photoA ? <p className="card-sub">По умолчанию используется текущее фото каждого магазина.</p>
            : <button type="button" className="btn btn-outline" onClick={() => { setPhotoA(undefined); setAllowed(false); }}>Вернуть текущие фото</button>}
        </PhotoInput>
        <PhotoInput title="Фото Б для всех тестов" formats={formats} file={photoB?.file}
          onChoose={(file, dimensions) => { setPhotoB(file && dimensions ? { file, dimensions } : undefined); setAllowed(false); }} />
      </div>
      {photoRestrictions.length > 0 && <ul role="status">{photoRestrictions.map((message, index) => <li key={index}>{message}</li>)}</ul>}
      <PhotoInterval value={interval} onChange={setIntervalMinutes} />
          <PhotoDuration value={duration} onChange={setDuration} />
      <label className="wb-photo-check"><input type="checkbox" checked={allowed} onChange={event => setAllowed(event.target.checked)} />
        Разрешаю менять первое фото в выбранных карточках</label>
    </fieldset>
    <div className="header-actions">
      <button type="submit" className="btn btn-primary" disabled={!ready || !allowed || busy || sent}>Запустить отдельные тесты · {selected.length}</button>
      <button type="button" className="btn btn-outline" disabled={busy} onClick={onClose}>Закрыть</button>
    </div>
  </form>;
}

export default function WbPhotoTests() {
  const search = useSearch();
  const query = new URLSearchParams(search);
  return <PhotoTestsScreen key={[query.get("storeId"),query.get("nmId"),query.get("testStore")].join(":")} search={search} />;
}

function PhotoTestsScreen({ search }: { search: string }) {
  const [,navigate]=useLocation();
  const beginPhotoTest = useSupportOperation("photo");
  const query = new URLSearchParams(search);
  const nmId = query.get("nmId"), storeId = query.get("storeId");
  const cardMode = Boolean(nmId && storeId);
  const scopedStore=query.get("testStore") ?? "";
  const url = path + (cardMode ? "?" + query.toString() : scopedStore ? "?storeId=" + encodeURIComponent(scopedStore) : "");
  const listPath="/products/photo-tests";
  const listHref=listPath+(scopedStore?"?"+new URLSearchParams({testStore:scopedStore}):"");
  const [data, setData] = useState<Screen>();
  const [a, setA] = useState<CheckedPhoto>();
  const [b, setB] = useState<CheckedPhoto>();
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [confirm, setConfirm] = useState<Confirmation>();
  const finishDialog = useRef<HTMLDialogElement>(null);
  const finishTitle = useId();
  const finish = confirm?.action === "finish" ? confirm : undefined;
  useEffect(() => {
    const dialog = finishDialog.current;
    if (finish && dialog && !dialog.open) dialog.showModal();
  }, [finish]);
  const [settings,setSettings]=useState<{id:string;interval:number;duration:string}>();
  const [ready, setReady] = useState(false);
  const [interval,setIntervalMinutes]=useState(60);
  const [duration, setDuration] = useState("28");
  const [primary, setPrimary] = useState<{ file: File; hash: string }>();
  const [primaryState, setPrimaryState] = useState<"loading" | "failed">();
  const [primaryIssue, setPrimaryIssue] = useState("");
  const [primaryRetry, setPrimaryRetry] = useState(0);
  const selectedA = a?.file ?? primary?.file;
  const [matchesPrimary, setMatchesPrimary] = useState<boolean>();
  useEffect(() => {
    setMatchesPrimary(undefined);
    if (!a || !primary) return;
    if (a.file.size !== primary.file.size) { setMatchesPrimary(false); return; }
    let current = true;
    void Promise.all([a.file.arrayBuffer(), primary.file.arrayBuffer()]).then(([next, original]) => {
      const bytes = new Uint8Array(original);
      if (current) setMatchesPrimary(new Uint8Array(next).every((byte, index) => byte === bytes[index]));
    }).catch(() => {});
    return () => { current = false; };
  }, [a, primary]);
  const ozon = data?.marketplace === "ozon";
  const ozonApparel = data?.card?.ozonApparel;
  const issues = ozon ? [a, b].flatMap((photo, index) => {
    const issue = photo ? ozonPhotoSizeIssue(photo.dimensions, ozonApparel) : "";
    return issue ? [`Фото ${index === 0 ? "А" : "Б"} · Ozon · ${issue}.`] : [];
  }) : [];
  const permitted = Boolean(cardMode && !loadError && data?.editable && data.card?.sale && data.card.confirmed && (data.card.quantity ?? 0) > 0 &&
    !(data.tests.some(test => !["done", "report"].includes(test.state))));
  useEffect(() => { if (permitted) beginPhotoTest.observe("opened"); }, [permitted]);
  useEffect(() => { if (ready) beginPhotoTest.observe("preview"); }, [ready]);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const result = await workspaceRequest<Screen>(url, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setData(result);
        setLoadError("");
      } catch (reason) {
        if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : "Не удалось проверить карточку.");
      } finally { loading = false; }
    };
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [url, loadAttempt]);

  const canPreview = Boolean(cardMode && data?.editable && data?.card && !loadError);
  const retryOzonPreview = data?.marketplace === "ozon";
  useEffect(() => {
    if (!canPreview || !nmId || !storeId) return;
    const controller = new AbortController();
    const url = path + "/primary?" + new URLSearchParams({ storeId, nmId });
    let retryTimer: number | undefined;
    setPrimaryState("loading");
    setPrimaryIssue("");
    async function loadPrimary(retry: boolean) {
      try {
        const response = await fetch(url, { credentials: "same-origin", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!response.ok) {
          const seconds = Number(response.headers.get("Retry-After"));
          const wait = response.status === 429 && seconds > 0 ? seconds * 1000
            : [502, 503, 504].includes(response.status) ? 1200 : 0;
          if (retry && wait > 0 && wait <= 15_000) {
            retryTimer = window.setTimeout(() => void loadPrimary(false), wait);
            return;
          }
          const detail = await response.json().catch(() => null);
          if (typeof detail?.error === "string") throw new Error(detail.error);
          throw new Error("Главное фото пока недоступно.");
        }
        const hash = response.headers.get("X-Photo-Hash");
        if (!hash) throw new Error("Не удалось подтвердить главное фото карточки.");
        const image = await response.blob();
        if (controller.signal.aborted) return;
        setPrimary({ file: new File([image], "Главное фото карточки", { type: image.type }), hash });
        setPrimaryState(undefined);
        setReady(false);
      } catch (error) {
        if (!controller.signal.aborted) {
          setPrimaryIssue(error instanceof Error && !(error instanceof TypeError) ? error.message : "Главное фото пока недоступно.");
          setPrimaryState("failed");
        }
      }
    }
    void loadPrimary(retryOzonPreview);
    return () => {
      controller.abort();
      window.clearTimeout(retryTimer);
    };
  }, [canPreview, nmId, storeId, primaryRetry, retryOzonPreview]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedA || !b || !nmId || !ready || !permitted || issues.length) return;
    const finish = beginPhotoTest();
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const form = new FormData();
      form.append("a", selectedA);
      form.append("b", b.file);
      form.append("nmId", nmId);
      form.append("intervalMinutes", String(interval));
      form.append("durationDays", duration);
      if (!a && primary) form.append("originalHash", primary.hash);
      const response = await fetch(url, { method: "POST", credentials: "include", body: form });
      const reply = await response.json().catch(() => null);
      if (!response.ok) throw new Error(reply?.error ?? "Не удалось поставить тест в очередь.");
      finish("sent");
      trackSupportAction("photo-queued");
      setData(await workspaceRequest<Screen>(url));
      setFeedback("Тест поставлен в очередь. Перед заменой сохраним исходное фото.");
      setReady(false);
      setA(undefined);
      setB(undefined);
    } catch (reason) {
      finish("failed", "request");
      setError(reason instanceof Error ? reason.message : "Не удалось создать тест.");
    } finally { setBusy(false); }
  }

  async function act() {
    if (!confirm) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const body = confirm.action === "finish"
        ? { action: confirm.action, variant: confirm.variant } : { action: confirm.action };
      const response = await workspaceRequest<{ state?: "done" | "applying" }>(path + "/" + confirm.id,
        { method: "PATCH", body: JSON.stringify(body) });
      if (confirm.action === "finish" && response.state) {
        const state = response.state;
        const detail = state === "done"
          ? "Тест завершён. Фото " + variantLetter[confirm.variant] + " главное в карточке."
          : "Ожидаем подтверждения выбранного фото от площадки.";
        finishDialog.current?.close();
        setData(previous => previous && ({
          ...previous, tests: previous.tests.map(test => test.id === confirm.id
            ? { ...test, state, variant: state === "done" ? confirm.variant : test.variant, detail } : test),
        }));
        setConfirm(undefined);
        setLoadAttempt(value => value + 1);
      } else {
        setConfirm(undefined);
        setData(await workspaceRequest<Screen>(url));
        setFeedback(confirm.action === "close" ? "Тест закрыт." : "Действие поставлено в очередь.");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось изменить тест.");
    } finally { setBusy(false); }
  }

  async function saveSettings(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || busy) return;
    setBusy(true);setError("");setFeedback("");
    try {
      await workspaceRequest(path + "/" + settings.id, {method:"PATCH",body:JSON.stringify({
        action:"settings",intervalMinutes:settings.interval,durationDays:settings.duration,
      })});
      setSettings(undefined);
      setData(await workspaceRequest<Screen>(url));
      setFeedback("Настройки теста сохранены.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось сохранить настройки.");
    } finally { setBusy(false); }
  }

  const tests = data?.tests ?? [];
  const active = tests.some(test => !["done", "report"].includes(test.state));
  const platform = ozon ? "Ozon" : "ВБ";
  const formats = ozon ? "image/jpeg,image/png" : "image/jpeg,image/png,image/webp";
  return <div className="section-data-page">
    <header className="page-header"><h1>{cardMode ? "Сравнить два фото" : "A/B-тест главного фото"}</h1>
      <Link className="btn btn-outline" href={cardMode ? listHref : "/products/catalog"}>{cardMode ? "К списку тестов" : "К каталогу"}</Link>
    </header>
    {!cardMode && <div className="photo-test-scope">
      <label>Магазин для A/B-тестов <select value={scopedStore} onChange={event=>navigate(listPath+(event.target.value
        ? "?"+new URLSearchParams({testStore:event.target.value}) : ""))}>
        <option value="">Все магазины</option>
        {scopedStore&&!data?.stores?.some(store=>String(store.id)===scopedStore)&&<option value={scopedStore}>Выбранный магазин</option>}
        {data?.stores?.map(store=><option key={store.id} value={store.id}>{store.marketplace==="ozon"?"Ozon":"ВБ"} · {store.name}</option>)}
      </select></label>
    </div>}
    {!data && !loadError && <p role="status">Загружаем тесты…</p>}
    {loadError && <div className="section-data-action">
      <p role="alert">{loadError}</p>
      <button className="btn btn-outline" type="button" onClick={() => setLoadAttempt(value => value + 1)}>Повторить загрузку тестов</button>
    </div>}
    {data?.detail && <p role="status">{data.detail}</p>}
    {cardMode && data?.card && <section className="card">
      <h2>{data.card.name} · {data.card.sellerSku}</h2>
      <p>{platform} · {data.card.storeName} · {data.card.quantity === null ? "Остаток неизвестен" : number.format(data.card.quantity) + " шт. на складах площадки"}{!data.card.confirmed && data.card.quantity !== null && " по последней выгрузке"}</p>
      {data.card.updatedAt && <p className="card-sub">Данные об остатке получены · {moscowTime.format(new Date(data.card.updatedAt))} МСК</p>}
      <p className="card-sub">Интервал отсчитывается после подтверждения фото площадкой. В журнале показано московское время.</p>
      {!permitted && canPreview && <div className="photo-current-preview">
        {primary && <FilePreview file={primary.file} title="Главное фото карточки" />}
        {primaryState === "loading" && <p role="status">Загружаем главное фото карточки…</p>}
        {primaryState === "failed" && <p>{primaryIssue} <button type="button" className="btn btn-outline"
          onClick={() => setPrimaryRetry(value => value + 1)}>Проверить ещё раз</button></p>}
      </div>}
      {active ? <p>У этой карточки уже идёт тест.</p>
        : data.editable && (data.card.sale && data.card.confirmed && (data.card.quantity ?? 0) > 0 ? <form className="wb-photo-form" onSubmit={submit}>
          <div className="wb-photo-grid">
            <PhotoInput title="Фото А" formats={formats} file={selectedA} requireWbSize={!ozon} ozon={ozon}
              ozonApparel={ozonApparel} onChoose={(file, dimensions) => { setA(file && dimensions ? { file, dimensions } : undefined); setReady(false); }}>
              {!a && primaryState === "loading" && <p className="card-sub" role="status">Загружаем главное фото карточки…</p>}
              {!a && primaryState === "failed" && <div>
                <p className="card-sub">{primaryIssue} Можно выбрать новое фото А.</p>
                <button className="btn btn-outline btn-sm" type="button" onClick={() => setPrimaryRetry(value => value + 1)}>Проверить ещё раз</button>
              </div>}
              {!a && primary && <p className="card-sub">Текущее главное фото этой карточки</p>}
              {a && matchesPrimary === false && <p className="card-sub" role="status">Для варианта А выбрано другое фото. Сейчас на карточке стоит прежнее.</p>}
              {a && primary && <button className="btn btn-outline btn-sm" type="button" onClick={() => { setA(undefined); setReady(false); }}>
                Вернуть текущее фото в вариант А
              </button>}
            </PhotoInput>
            <PhotoInput title="Фото Б" formats={formats} file={b?.file} requireWbSize={!ozon} ozon={ozon}
              ozonApparel={ozonApparel} onChoose={(file, dimensions) => { setB(file && dimensions ? { file, dimensions } : undefined); setReady(false); }} />
          </div>
          {issues.length > 0 && <ul role="status">{issues.map(issue => <li key={issue}>{issue}</li>)}</ul>}
          <p className="card-sub">{ozon ? ("JPG или PNG, до 10 МБ на файл. " + (ozonApparel === true
            ? "От 900 × 1200 пикселей для одежды, обуви и аксессуаров." : ozonApparel === false
              ? "От 200 × 200 до 4320 × 7680 пикселей." : "Проверяем общие требования Ozon. Если категория уточнится, проверим файлы повторно."))
            : "JPG, PNG или WebP, от 700 × 900 пикселей, до 10 МБ на файл."} По завершении теста вернём исходное фото.</p>
          <PhotoInterval value={interval} onChange={setIntervalMinutes} />
          <PhotoDuration value={duration} onChange={setDuration} />
          <label className="wb-photo-check"><input type="checkbox" checked={ready} onChange={event => {
            setReady(event.target.checked);
            if (event.target.checked && selectedA && b) trackSupportAction("photo-ready");
          }} />
            Разрешаю менять первое фото этой карточки {platform} во время теста</label>
          <button className="btn btn-primary" type="submit" disabled={busy || !ready || !selectedA || !b || issues.length > 0}>Запустить тест</button>
        </form> : <p>{!data.card.confirmed || data.card.quantity === null ? "Ждём подтверждения остатка на складе площадки."
          : data.card.quantity === 0 ? "Товара нет на складе площадки." : data.card.sale === false ? "Карточка Ozon вне продажи."
          : "Проверяем, есть ли товар в продаже."}</p>)}
    </section>}
    {feedback && <p role="status">{feedback}</p>}
    {error && !finish && <p role="alert">{error}</p>}
    {data && !cardMode && <div className="section-data-chart-head"><h2>Тесты и результаты</h2>
      {data.editable && <a href="#photo-test-picker">Выбрать товар для теста ↓</a>}
    </div>}
    {data && !tests.length && !cardMode && <p>В выбранных магазинах пока нет тестов.</p>}
    {tests.map(test => {
      const quantity = test.stock?.quantity;
      const stock = quantity == null || quantity === 0 && (test.stock?.partial || test.stock?.stale)
        ? "остаток пока не подтверждён" : quantity === 0 ? "нет в наличии · 0 шт."
        : "доступно · " + number.format(quantity) + " шт." +
          (test.stock?.stale ? " по последней выгрузке" : test.stock?.partial ? " по доступным складам" : "");
      return <details className="card wb-photo-test" data-running={test.state==="running"} key={test.id}>
      <summary className="photo-test-summary">
        <span className="photo-test-summary-copy">
          <strong>{test.title} · {test.sku}</strong>
          {test.state==="running" && <small>
            {test.rotation_started_at ? "Запущен " + moscowTime.format(new Date(test.rotation_started_at)) + " МСК" : test.variant === "a" || test.variant === "b" ? "Первый показ · " + test.start_day : "Готовим первый показ"}
            {" · "}{test.interval_minutes ? "смена раз в " + intervalLabels[test.interval_minutes] : "смена по дням"}
            {" · "}смен подтверждено: {test.confirmedChanges ?? 0}
          </small>}
          <small className="photo-test-stock">{test.marketplace === "ozon" ? "Склады Ozon · FBO" : "Склады ВБ · FBW"} · {stock}</small>
        </span>
        <span className="photo-test-status">{status[test.state] ?? test.state}</span>
      </summary>
      <p>{test.marketplace === "ozon" ? "Ozon" : "ВБ"} · {data?.stores?.find(store=>store.id===test.connection_id)?.name ?? test.campaign_name} · Старт {test.start_day}</p>
      <p className="card-sub">Метрика теста · {test.by_orders || test.interval_minutes || test.report?.mode === "orders" ? "Заказанные штуки" : "CTR рекламы"}</p>
      <p className="card-sub">{test.interval_minutes ? "Сопоставляем время заказов с подтверждёнными интервалами показа фото." : "В расчёт входят только полные дни с подтверждённым фото."}
        {test.history?.some(event => event.kind === "campaign-state" && event.at.slice(0, 10) >= test.start_day)
          && " Во время теста менялось состояние рекламы. Учитывайте это при сравнении."}</p>
      {test.priceChanged && <p className="card-sub">Во время теста в журнале зафиксированы разные цены продавца. Результат зависит и от условий продажи.</p>}
      {test.variant && <p>Последнее подтверждённое фото · {label[test.variant]}</p>}
      {test.interval_minutes && <p>Интервал смены · {intervalLabels[test.interval_minutes]} · Длительность {test.duration_days ?? 28} суток</p>}
      {test.detail && <p role="status">{test.detail}</p>}
      <div className="wb-photo-grid">{(["a", "b"] as const).map(variant => <figure key={variant}>
        <div className="photo-test-variant">
          <img src={path + "/" + test.id + "/image/" + variant} alt={label[variant]} loading="lazy" />
          {data?.editable && test.state === "running" && test.has_original &&
            <button className="btn btn-outline photo-keep-button" type="button" disabled={busy} onClick={() => {
              setError("");
              setFeedback("");
              setConfirm({ id: test.id, action: "finish", variant });
            }}>Оставить фото {variantLetter[variant]} главным в карточке</button>}
        </div>
        <figcaption>{label[variant]}</figcaption>
        {!test.interval_minutes && <p className="card-sub">Подтверждено для сравнения · {number.format(hoursFromSamples(test, variant))} ч.</p>}
        {test.report?.mode === "interval-orders" && <dl>
          <dt>Учтённое время</dt><dd>{number.format(test.report[variant].hours)} ч.</dd>
          <dt>Заказано, шт.</dt><dd>{test.report.complete && test.report[variant].hours>0 ? number.format(test.report[variant].units) : "—"}</dd>
        </dl>}
        {test.report && test.report.mode !== "interval-orders" && <dl>
          <dt>Сопоставимых дней</dt><dd>{test.report[variant].dates.length}</dd>
          {test.report.mode === "orders" ? <><dt>Заказано, шт.</dt><dd>{number.format(test.report[variant].units)}</dd></> : <>
            <dt>Показы</dt><dd>{number.format(test.report[variant].views)}</dd>
            <dt>Клики</dt><dd>{number.format(test.report[variant].clicks)}</dd>
            <dt>CTR</dt><dd>{test.report[variant].ctr === null ? "—" : number.format(test.report[variant].ctr) + "%"}</dd>
          </>}
        </dl>}
        {test.report && test.report.mode !== "interval-orders" && !!test.report[variant].dates.length && <details>
          <summary>Даты в расчёте</summary>
          <ul>{test.report[variant].dates.map(date => <li key={date}>{date.split("-").reverse().join(".")}</li>)}</ul>
        </details>}
      </figure>)}</div>
      {test.history && <PhotoWindows events={test.history} testId={test.id} storeId={test.connection_id} timed={Boolean(test.interval_minutes)}
        verifiedAt={test.verified_at} nextChange={test.state==="running" ? test.rotation_at : null} />}
      {test.history && <MarketplaceActivity events={test.history} photoTest />}
      {!test.interval_minutes && <details className="section-data-action">
        <summary>Покрытие по часам и остаткам</summary>
        <p className="card-sub">Остаток учитывается, когда два свежих снимка на границах интервала совпадают. Часы с изменившимся, устаревшим или неизвестным остатком исключаем из сравнения.</p>
        {(["a", "b"] as const).map(variant => {
          const intervals = Object.entries(test.hourly_coverage ?? {}).filter(([, point]) => point.variant === variant);
          const inspectedHours = (records: typeof intervals) => records.reduce((sum, [, point]) => sum + point.seconds, 0) / 3600;
          const bounded = intervals.filter(([, point]) => point.bounded);
          const stocked = bounded.filter(([, point]) => point.stock === "available");
          const confirmedDays = test.report?.mode === "orders" ? test.report[variant].dates : [];
          const comparableHours = confirmedDays.length * 24;
          const matched = inspectedHours(stocked.filter(([at]) => confirmedDays.includes(new Date(Date.parse(at) + 3 * 3_600_000).toISOString().slice(0, 10))));
          return <div key={variant}>
            <strong>{label[variant]}</strong>
            <p>Фото подтверждено · {intervals.length ? number.format(inspectedHours(intervals)) + " ч." : "пока нет записей"}
              {" · "}С остатком {number.format(inspectedHours(stocked))} ч. · Без остатка {number.format(inspectedHours(bounded.filter(([, point]) => point.stock === "empty")))} ч.
              {" · "}Остаток неизвестен {number.format(inspectedHours(bounded.filter(([, point]) => point.stock === "unknown")))} ч.</p>
            {bounded.length < intervals.length && <p className="card-sub">Прежняя оценка по одному снимку · {number.format(inspectedHours(intervals.filter(([, point]) => !point.bounded)))} ч.</p>}
            {test.report?.mode === "orders" && comparableHours > 0 && matched >= comparableHours - 1 / 3600 &&
              <p>Заказы за полностью покрытые часы · {number.format(test.report[variant].units / comparableHours)} шт./ч.</p>}
            {intervals.length > 0 && <details><summary>Интервалы проверки</summary>
              <ul>{intervals.sort(([a], [b]) => b.localeCompare(a)).slice(0, 30).map(([at, point]) => <li key={at}>
                {new Date(at).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК · {!point.bounded ? "прежняя оценка по одному снимку" : point.stock === "available" ? "товар в наличии" :
                  point.stock === "empty" ? "нулевой остаток" : "остаток не подтверждён"}</li>)}</ul>
            </details>}
          </div>;
        })}
        {test.by_orders && <p className="card-sub">Метрика показов для этого теста отсутствует. Сравниваем заказы по полным сопоставимым дням.</p>}
      </details>}
      {!test.report && <p className="card-sub">{test.interval_minutes ? "Сводка заказов появится после завершения теста и загрузки заказов." :
        "Результат пока недоступен · подтверждённых полных дней " + Object.keys(test.samples ?? {}).length + "."}</p>}
      {test.report?.mode === "interval-orders" && <p className="card-sub">{test.report.complete
        ? "Заказы по подтверждённым интервалам. На результат влияют время суток, остатки и условия продажи."
        : "Для сравнения пока недостаточно интервалов или заказов с точным временем."}</p>}
      {test.report && test.report.mode !== "interval-orders" && <p>{test.report.mode === "orders" ? test.report.higher ? "Заказано больше за сопоставимые дни · " + label[test.report.higher]
        : !test.report.a.dates.length ? "Пока недостаточно сопоставимых дней." : test.report.a.units === test.report.b.units ? "Количество заказанных штук совпало." : "Для вывода не хватает подтверждённых заказов."
        : test.report.higher ? "Выше CTR за сопоставимые дни · " + label[test.report.higher]
        : test.report.a.ctr === null ? "Пока недостаточно сопоставимых показов." : "CTR вариантов совпал."}</p>}
      {test.report && test.report.mode !== "interval-orders" && !!test.report.a.dates.length && test.report.a.dates.length < 7 && <p className="card-sub">
        Сопоставили {test.report.a.dates.length} из 7 пар дней недели. Пока результат предварительный.
      </p>}
      <div className="header-actions">
        {test.has_original && <a className="btn btn-outline" href={path + "/" + test.id + "/image/original"} download>Скачать исходное фото</a>}
        {data?.editable && test.interval_minutes && ["queued","running"].includes(test.state) &&
          <button type="button" className="btn btn-outline" disabled={busy} onClick={()=>{
            setError("");setConfirm(undefined);setSettings({id:test.id,interval:test.interval_minutes!,duration:String(test.duration_days??28)});
          }}>Изменить настройки</button>}
        {data?.editable && (["queued", "running", "restoring"].includes(test.state) ? ["stop"]
          : test.state === "review" ? ["close"] : test.state === "done" && test.variant === "original" && test.report?.higher ? ["apply"]
          : test.state === "done" && test.variant && test.variant !== "original" && test.has_original ? ["restore"] : []).map(value =>
          <button key={value} className="btn btn-outline" type="button" disabled={busy} onClick={() => setConfirm({ id: test.id, action: value as Action })}>
            {actionLabels[value as Action]}
          </button>)}
      </div>
      {settings?.id===test.id && <form className="wb-photo-confirm" onSubmit={saveSettings}>
        <fieldset disabled={busy}>
          <legend>Настройки теста</legend>
          {test.state==="queued" && <PhotoInterval value={settings.interval} onChange={interval=>setSettings({...settings,interval})}/>}
          <PhotoDuration value={settings.duration} onChange={duration=>setSettings({...settings,duration})}/>
        </fieldset>
        {test.state==="running" && <p className="card-sub">Интервал смены закреплён с первого показа. Для текущего теста можно изменить длительность.</p>}
        {error && <p role="alert">{error}</p>}
        <div className="header-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>Сохранить настройки</button>
          <button type="button" className="btn btn-outline" disabled={busy} onClick={()=>{setSettings(undefined);setError("");}}>Отмена</button>
        </div>
      </form>}
      {confirm?.id === test.id && confirm.action !== "finish" && <div className="wb-photo-confirm" role="group" aria-label="Подтверждение действия">
        <strong>{actionLabels[confirm.action]}?</strong>
        {confirm.action === "apply" && test.report && test.report.mode !== "interval-orders" && <p>
          Сопоставлено {Math.min(test.report.a.dates.length, test.report.b.dates.length)} из 7 пар дней.
          {Math.min(test.report.a.dates.length, test.report.b.dates.length) < 7 && " Результат предварительный. Можно подождать и собрать больше наблюдений в следующем тесте."}
        </p>}
        {confirm.action === "close" && <p>Если нужно, загрузите исходное фото в кабинет продавца перед завершением теста.</p>}
        <div className="header-actions">
          <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void act()}>Подтвердить</button>
          <button className="btn btn-outline" type="button" disabled={busy} onClick={() => setConfirm(undefined)}>Отмена</button>
        </div>
      </div>}
    </details>;
    })}
    {finish && <dialog ref={finishDialog} className="card photo-finish-dialog" aria-labelledby={finishTitle}
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => { setConfirm(undefined); setError(""); }}>
      <h2 id={finishTitle}>Завершить тест и оставить фото {variantLetter[finish.variant]} главным в карточке?</h2>
      {error && <p role="alert">{error}</p>}
      <div className="header-actions">
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => finishDialog.current?.close()}>Нет</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void act()}>{busy ? "Завершаем…" : "Да"}</button>
      </div>
    </dialog>}
    {!cardMode && data?.editable && <div id="photo-test-picker"><PhotoTestPicker key={scopedStore} store={scopedStore}/></div>}
  </div>;
}
