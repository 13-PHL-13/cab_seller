import PreferenceChoice from "@/components/PreferenceChoice";
import WindowClose from "@/components/WindowClose";
import SortableTable from "@/components/SortableTable";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useLocation } from "wouter";
import UpdateMarketplaceCards from "./UpdateMarketplaceCards";
import ProductPlatformFields, { requiredAttribute } from "./ProductPlatformFields";
import { formatMoscowDateTime } from "@/lib/format";
import { ArrowLeft, Clock3, Download, ExternalLink, ImagePlus, PackagePlus, Pencil, Plus, Save, Search, Trash2, Video } from "lucide-react";
import {
  deleteCogsProduct,
  deleteProductMedia,
  getCogsHistory,
  importMarketplaceProducts,
  publishCogsProduct,
  listCogsProducts,
  saveCogsProduct,
  uploadProductImages,
  uploadProductVideo,
  uploadWildberriesProductMedia,
  getCogsMinPrices,
  getStoreCatalog,
  getCogsPublications,
  type StoreCatalog,
  type CogsMarketplace,
  type CogsProduct,
  type CogsHistoryEntry,
  type CogsMinPriceResult,
  type CogsPublicationReceipt,
  type MarketplaceAttribute,
  type ProductPlatform,
  type PublicationDraft,
} from "@/lib/cogs-api";

type ProductForm = {
  marketplaces: Array<"ozon" | "wildberries">; marketplaceSkus: Partial<Record<"ozon" | "wildberries", string>>; sellerSku: string; productName: string; characteristics: string;
  unit: string; countryOfOrigin: string; brand: string; salePrice: string; unitCost: string;
  description: string; images: string[]; videoUrl: string;
  publicationDrafts: Partial<Record<ProductPlatform, PublicationDraft>>;
};
type Prepared = {
  productId: string;
  store: StoreCatalog["shops"][number];
  input: Parameters<typeof publishCogsProduct>[2];
  result?: { sent: boolean; message: string };
};
const emptyDraft: PublicationDraft = { attributes: [] };
const publicationLabels: Record<string, string> = {
  draft: "Черновик", submitted: "Отправлено на проверку", published: "В каталоге", imported: "Загружено с площадки",
};
const empty: ProductForm = {
  marketplaces: ["ozon", "wildberries"], marketplaceSkus: {}, sellerSku: "", productName: "", characteristics: "", unit: "шт.",
  countryOfOrigin: "", brand: "", salePrice: "0", unitCost: "0", description: "",
  images: ["", "", "", "", ""], videoUrl: "", publicationDrafts: {},
};
const money = (value: string | number) => new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB" }).format(Number(value || 0));
function readImages(value?: string | string[]): string[] {
  if (Array.isArray(value)) return value.slice(0, 5);
  try { const parsed = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed.slice(0, 5).map(String) : []; }
  catch { return []; }
}
function toForm(product: CogsProduct): ProductForm {
  return {
    marketplaces: product.marketplaces?.map((item) => item.marketplace) ?? (product.marketplace === "both" ? ["ozon", "wildberries"] : [product.marketplace]), marketplaceSkus: Object.fromEntries((product.marketplaces ?? []).map(item => [item.marketplace, item.marketplaceSku])), sellerSku: product.sellerSku, productName: product.productName,
    characteristics: product.characteristics ?? "", unit: product.unit ?? "шт.",
    countryOfOrigin: product.countryOfOrigin ?? "", brand: product.brand ?? "",
    salePrice: product.salePrice ?? "0", unitCost: product.unitCost,
    description: product.description ?? "", images: [...readImages(product.images), "", "", "", "", ""].slice(0, 5),
    videoUrl: product.videoUrl ?? "",
    publicationDrafts: Object.fromEntries((product.marketplaces ?? []).map(link => [link.marketplace, savedDraft(link.marketplaceData)])),
  };
}
function savedDraft(raw?: string): PublicationDraft {
  try {
    const value = JSON.parse(raw ?? "{}").publicationDraft;
    if (value && Array.isArray(value.attributes)) return value as PublicationDraft;
  } catch { /* Legacy products can be edited without a platform draft. */ }
  return emptyDraft;
}
export default function ProductsPage({ productId, newProduct }: { productId?: string; newProduct?: boolean } = {}) {
  const [, navigate] = useLocation();
  const [products, setProducts] = useState<CogsProduct[]>([]);
  const [selected, setSelected] = useState<CogsProduct | null>(null);
  const [form, setForm] = useState<ProductForm>(empty);
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(Boolean(newProduct));
  const [creationStep, setCreationStep] = useState(0);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  useEffect(() => {
    if (!creating || !focusStep.current || !stepHeading.current) return;
    focusStep.current = false;
    stepHeading.current.focus({ preventScroll: true });
    stepHeading.current.scrollIntoView({ block: "start" });
  }, [creating, creationStep]);
  const [schemaStores, setSchemaStores] = useState<Partial<Record<ProductPlatform, number>>>({});
  const [filter, setFilter] = useState<"all" | CogsMarketplace>("all");
  const [search, setSearch] = useState("");
  const [history, setHistory] = useState<CogsHistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [imagePreviews, setImagePreviews] = useState<string[]>([]);
  const [importing, setImporting] = useState<"ozon" | "wildberries" | null>(null);
  const [publishing, setPublishing] = useState<"ozon" | "wildberries" | null>(null);
  const [publishTarget, setPublishTarget] = useState<{ product: CogsProduct; marketplace: "ozon" | "wildberries"; storeId?: number } | null>(null);
  const [targetPrice, setTargetPrice] = useState("");
  const [targetDraft, setTargetDraft] = useState<PublicationDraft>(emptyDraft);
  const [publishSchema, setPublishSchema] = useState<MarketplaceAttribute[] | null>(null);
  const [storeCatalog, setStoreCatalog] = useState<StoreCatalog | null>(null);
  const [prepared, setPrepared] = useState<Prepared[]>([]);
  const [receiptState, setReceiptState] = useState<{ productId: string; rows?: CogsPublicationReceipt[]; error?: string }>();
  const [receiptAttempt, setReceiptAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [publishBusy, setPublishBusy] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [targetPriceError, setTargetPriceError] = useState("");
  const [minPriceReport, setMinPriceReport] = useState<CogsMinPriceResult | null>(null);
  const [minPriceMargin, setMinPriceMargin] = useState("0");
  const [minPriceBusy, setMinPriceBusy] = useState(false);
  const selectedId = selected?.id;
  const receipts = receiptState?.productId === selectedId ? receiptState : undefined;
  const preparedForProduct = prepared.filter(item => item.productId === selectedId);
  const isUnsent = (item: Prepared) => !item.result?.sent &&
    !receipts?.rows?.some(row => row.storeId === item.store.id) &&
    !storeCatalog?.cards.some(card => card.storeId === item.store.id && card.productId === item.productId);

  useEffect(() => {
    if (!selectedId || !storeCatalog?.canEdit) return;
    const controller = new AbortController();
    void getCogsPublications(selectedId, controller.signal).then(result => {
      if (!controller.signal.aborted) setReceiptState({ productId: selectedId, rows: result.submissions });
    }).catch(reason => {
      if (!controller.signal.aborted) setReceiptState(current => ({
        productId: selectedId,
        rows: current?.productId === selectedId ? current.rows : undefined,
        error: reason instanceof Error ? reason.message : "Не удалось получить статусы публикации.",
      }));
    });
    return () => controller.abort();
  }, [selectedId, storeCatalog?.canEdit, receiptAttempt]);

  useEffect(() => {
    const urls = imageFiles.map((file) => URL.createObjectURL(file));
    setImagePreviews(urls);

    return () => {
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [imageFiles]);
  function handleImageFilesChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";

    if (!files.length) return;

    const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
    const invalidFile = files.find(
      (file) => !allowedTypes.includes(file.type) || file.size > 10 * 1024 * 1024,
    );

    if (invalidFile) {
      setError("Выберите JPG, PNG или WebP размером не более 10 МБ каждый.");
      return;
    }

    const existingCount = form.images.filter((url) => url.trim()).length;
    const remaining = 5 - existingCount - imageFiles.length;

    if (files.length > remaining) {
      setError(`Можно добавить ещё ${Math.max(0, remaining)} фотографий. Максимум — 5.`);
      return;
    }

    setError("");
    setImageFiles((current) => [...current, ...files]);
  }
  function handleVideoFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";

    if (!file) return;

    const allowedTypes = ["video/mp4", "video/webm"];

    if (!allowedTypes.includes(file.type) || file.size > 100 * 1024 * 1024) {
      setError("Выберите видео MP4 или WebM размером не более 100 МБ.");
      return;
    }

    setError("");
    setVideoFile(file);
  }
  async function refresh() {
    setLoading(true);
    try { const rows = await listCogsProducts(); setProducts(rows); setError(""); return rows; }
    catch (e) { setError(e instanceof Error ? e.message : "Не удалось загрузить каталог."); return []; }
    finally { setLoading(false); }
  }
  useEffect(() => {
    let active = true;
    void refresh().then(rows => {
      if (active && productId) setSelected(rows.find(row => row.id === productId) ?? null);
    });
    return () => { active = false; };
  }, [productId]);
  useEffect(() => {
    if (!productId && !newProduct) return;
    const controller = new AbortController();
    void getStoreCatalog(controller.signal, false, false, true).then(catalog => {
      if (!controller.signal.aborted) setStoreCatalog(catalog);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [productId, newProduct, receiptAttempt]);
  const visible = useMemo(() => products.filter(p => {
    const linked = p.marketplaces?.map((item) => item.marketplace) ?? (p.marketplace === "both" ? ["ozon", "wildberries"] : [p.marketplace]);
    const matchesFilter = filter === "all" || (filter === "both" ? linked.length === 2 : linked.includes(filter));
    const q = search.trim().toLowerCase();
    return matchesFilter && (!q || [p.productName, p.sellerSku, p.brand ?? ""].some(v => v.toLowerCase().includes(q)));
  }), [products, filter, search]);
    function startNew() {
    setSelected(null);
    setEditing(null);
    setCreating(true);
    setCreationStep(0);
    setSchemaStores({});
    setForm(empty);
    setImageFiles([]);
    setVideoFile(null);
    setHistoryOpen(false);
    setError("");
  }

  function startEdit(product: CogsProduct, phrase?: string) {
    setSelected(product);
    setEditing(product.id);
    setCreating(false);
    const draft = toForm(product);
    if (phrase) draft.description = [draft.description.trimEnd(), phrase].filter(Boolean).join("\n\n");
    setForm(draft);
    setImageFiles([]);
    setVideoFile(null);
    setHistoryOpen(false);
    setError("");
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!form.marketplaces.length) { setError("Выберите хотя бы одну площадку для товара."); return; }
    if (creating && creationStep < 2) {
      if (creationStep === 1 && (!form.productName.trim() || !form.sellerSku.trim())) {
        setError("Введите наименование и артикул товара."); return;
      }
      setError("");
      focusStep.current = true;
      setCreationStep(current => current + 1);
      return;
    }
    setSaving(true); setError("");
    try {
      const payload = {
        marketplace: (form.marketplaces.length === 2 ? "both" : form.marketplaces[0]) as CogsMarketplace, marketplaces: form.marketplaces, marketplaceSkus: form.marketplaceSkus,
        sellerSku: form.sellerSku, productName: form.productName,
        unitCost: form.unitCost, characteristics: form.characteristics, unit: form.unit,
        countryOfOrigin: form.countryOfOrigin, brand: form.brand, salePrice: form.salePrice,
        description: form.description, images: form.images.filter(v => v.trim()), videoUrl: form.videoUrl, publicationDrafts: form.publicationDrafts,
      };
      let saved = await saveCogsProduct(payload, editing ?? undefined);

      setSelected(saved);
      setEditing(saved.id);
      setForm(toForm(saved));

      if (imageFiles.length > 0) {
        saved = await uploadProductImages(saved.id, imageFiles);
        setImageFiles([]);
        setSelected(saved);
        setForm(toForm(saved));
      }

      if (videoFile) {
        saved = await uploadProductVideo(saved.id, videoFile);
        setVideoFile(null);
        setSelected(saved);
        setForm(toForm(saved));
      }

      const refreshed = await refresh();
      saved = refreshed.find((product) => product.id === saved.id) ?? saved;
      setSelected(saved);
      setEditing(null);
      setCreating(false);
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось сохранить товар."); }
    finally { setSaving(false); }
  }
  async function removeImage(index: number) {
    const url = form.images[index];
    const productId = editing ?? selected?.id;

    if (!url) return;

    const filename = productId
      ? url.match(new RegExp(`^/api/cogs/${productId}/media/([^/?#]+)$`))?.[1]
      : undefined;

    try {
      if (filename && productId) {
        const updated = await deleteProductMedia(productId, "image", filename);

        setSelected((current) =>
          current?.id === updated.id ? updated : current,
        );
        setProducts((current) =>
          current.map((product) =>
            product.id === updated.id ? updated : product,
          ),
        );
      }

      setForm((current) => ({
        ...current,
        images: current.images.map((value, i) => i === index ? "" : value),
      }));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось удалить фотографию.");
    }
  }
  async function removeVideo() {
    const url = form.videoUrl;
    const productId = editing ?? selected?.id;

    if (!url) return;

    const filename = productId
      ? url.match(new RegExp(`^/api/cogs/${productId}/media/([^/?#]+)$`))?.[1]
      : undefined;

    try {
      if (filename && productId) {
        const updated = await deleteProductMedia(productId, "video", filename);

        setSelected((current) =>
          current?.id === updated.id ? updated : current,
        );
        setProducts((current) =>
          current.map((product) =>
            product.id === updated.id ? updated : product,
          ),
        );
      }

      setForm((current) => ({ ...current, videoUrl: "" }));
      setVideoFile(null);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось удалить видео.");
    }
  }
  async function showHistory(product: CogsProduct) {
    try { setHistory(await getCogsHistory(product.id)); setSelected(product); setHistoryOpen(true); setEditing(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Не удалось загрузить историю."); }
  }
  async function remove(product: CogsProduct) {
    if (!window.confirm(`Удалить «${product.productName}» и историю себестоимости?`)) return;
    try { await deleteCogsProduct(product.id); setSelected(null); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : "Не удалось удалить товар."); }
  }
  async function importProducts(marketplace: "ozon" | "wildberries") {
    setImporting(marketplace); setError("");
    try {
      const result = await importMarketplaceProducts(marketplace);
      await refresh();
      window.alert(`Импорт завершён. Добавлено новых товаров: ${result.imported}. Сопоставлено с существующими карточками: ${result.existing}; связи и данные площадки обновлены.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось импортировать товары."); }
    finally { setImporting(null); }
  }
  async function calculateMinPrices() {
    const margin = Number(minPriceMargin);
    if (!Number.isFinite(margin) || margin < 0 || margin > 60) { setError("Целевая маржа должна быть от 0 до 60%."); return; }
    setMinPriceBusy(true); setError("");
    try { setMinPriceReport(await getCogsMinPrices(margin)); }
    catch (e) { setError(e instanceof Error ? e.message : "Не удалось получить финансовую основу цены."); }
    finally { setMinPriceBusy(false); }
  }
  function publishProduct(product: CogsProduct, marketplace: ProductPlatform, storeId?: number) {
    const prior = prepared.find(item => item.productId === product.id && item.store.id === storeId);
    const link = product.marketplaces?.find(item => item.marketplace === marketplace);
    setTargetDraft(prior?.input ?? savedDraft(link?.marketplaceData));
    setTargetPrice(prior?.input.storePrice ?? "");
    setPublishSchema(null);
    setPublishError("");
    setTargetPriceError("");
    setPublishTarget({ product, marketplace, storeId });
  }

  async function submitPublishProduct() {
    if (!publishTarget || !publishSchema) return;
    setPublishError("");
    setTargetPriceError("");
    const { product, marketplace, storeId } = publishTarget;
    const { categoryId, typeId } = targetDraft;
    if (!categoryId || marketplace === "ozon" && !typeId) {
      setPublishError("Выберите предмет либо категорию и тип товара."); return;
    }
    const missing = publishSchema.filter(requiredAttribute).filter(field => {
      const entry = targetDraft.attributes.find(item => item.id === Number(field.charcID ?? field.id));
      return marketplace === "ozon" ? !entry?.values?.some(value => value.dictionary_value_id || value.value?.trim())
        : typeof entry?.value !== "number" && !entry?.value?.length;
    });
    if (missing.length) {
      setPublishError("Заполните обязательные характеристики · " + missing.map(field => field.name || field.id || field.charcID).join(", ") + "."); return;
    }
    const input = { ...targetDraft, categoryId };
    if (storeId) {
      const store = storeCatalog?.shops.find(item => item.id === storeId);
      const storePrice = targetPrice.trim().replace(",", ".");
      if (!store || !/^\d{1,12}(?:\.\d{1,2})?$/.test(storePrice) || Number(storePrice) <= 0 ||
          marketplace === "wildberries" && !Number.isInteger(Number(storePrice))) {
        setTargetPriceError(marketplace === "wildberries" ? "Укажите цену больше нуля в целых рублях." : "Укажите цену больше нуля, до двух знаков после запятой.");
        return;
      }
      if (marketplace === "ozon") {
        const pack = input.package;
        if (!pack?.vat || ![pack.width, pack.height, pack.depth, pack.weight].every(value => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 1000000)) {
          setPublishError("Укажите габариты упаковки, вес и ставку НДС."); return;
        }
        if (input.oldPrice && !(Number(input.oldPrice.replace(",", ".")) > Number(storePrice))) {
          setPublishError("Зачёркнутая цена должна быть выше предельной цены магазина."); return;
        }
      }
      setPrepared(current => [
        ...current.filter(item => item.productId !== product.id || item.store.id !== storeId),
        { productId: product.id, store, input: { ...input, storePrice } },
      ]);
      setPublishTarget(null);
      return;
    }
    setPublishing(marketplace); setPublishBusy(true); setPublishError("");
    try {
      await publishCogsProduct(product.id, marketplace, input);
      const updated = (await refresh()).find(item => item.id === product.id);
      if (updated) setSelected(updated);
      setPublishTarget(null);
      window.alert("Карточка отправлена на площадку. Проверьте статус обработки в кабинете продавца.");
    } catch (e) { setPublishError(e instanceof Error ? e.message : "Не удалось отправить карточку."); }
    finally { setPublishing(null); setPublishBusy(false); }
  }
  async function submitToStores(product: CogsProduct) {
    if (sending) return;
    setSending(true);
    try {
      // Send once per selected shop. A response from one shop must not undo another.
      for (const target of preparedForProduct.filter(isUnsent)) {
        let result: NonNullable<Prepared["result"]>;
        try {
          await publishCogsProduct(product.id, target.store.marketplace, target.input, target.store.id);
          result = { sent: true, message: "Отправлено. Площадка проверяет карточку." };
        } catch (error) {
          result = { sent: false, message: error instanceof Error ? error.message : "Ответ не получен. Проверьте статус в магазине." };
        }
        setPrepared(current => current.map(item => item.productId === product.id && item.store.id === target.store.id ? { ...item, result } : item));
      }
    } finally { setSending(false); setReceiptAttempt(value => value + 1); }
  }

  async function uploadWildberriesMedia(product: CogsProduct) {
    setPublishing("wildberries"); setError("");
    try {
      const result = await uploadWildberriesProductMedia(product.id);
      await refresh();
      const updated = (await listCogsProducts()).find((item) => item.id === product.id);
      if (updated) setSelected(updated);
      window.alert(`Фотографии переданы Wildberries: ${result.photosUploaded}. Проверка карточки выполняется на площадке.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Не удалось передать фотографии в Wildberries."); }
    finally { setPublishing(null); }
  }
  const set = (key: keyof ProductForm, value: string) => setForm(current => ({ ...current, [key]: value }));
  const field = (label: string, key: keyof ProductForm, placeholder = "", type = "text", maxLength?: number) => (
    <label className="field">{label}{maxLength && " *"}<input className="input" type={type} value={String(form[key])}
      placeholder={placeholder} required={maxLength !== undefined} maxLength={maxLength} pattern={maxLength ? ".*\\S.*" : undefined}
      onChange={e => set(key, e.target.value)} /></label>
  );
  return <>
    <div className="page-header">
      <div><h1>Товары</h1><div className="subtitle">Единый каталог товаров, себестоимости и размещения на маркетплейсах</div></div>
    </div>
    {error && !creating && <div className="info-banner" role="alert">{error}</div>}
    {creating || selected || editing ? (
      <div className="card">
        <div className="card-head">
          <div><button className="btn btn-outline btn-sm" onClick={() => { if (productId || newProduct) navigate("/products/catalog"); else { setSelected(null); setEditing(null); setCreating(false); setHistoryOpen(false); } }}><ArrowLeft size={14}/> К каталогу</button><h2 className="card-title" style={{marginTop:12}}>{editing ? "Редактирование карточки" : selected ? selected.productName : "Новый товар"}</h2></div>
          {selected && !editing && <div style={{display:"flex",gap:8,flexWrap:"wrap"}}><button className="btn btn-outline btn-sm" onClick={() => void showHistory(selected)}><Clock3 size={14}/> История себестоимости</button><button className="btn btn-outline btn-sm" onClick={() => startEdit(selected)}><Pencil size={14}/> Изменить</button><button className="btn btn-danger btn-sm" onClick={() => void remove(selected)}><Trash2 size={14}/> Удалить</button></div>}
        </div>
        {historyOpen && <div style={{padding:12,background:"var(--bg)",borderRadius:10,marginBottom:16}}><strong>История себестоимости</strong>{history.map(item => <div key={item.id} style={{display:"flex",justifyContent:"space-between",padding:"7px 0"}}><span>{new Date(item.effectiveAt).toLocaleString("ru-RU")}</span><b>{money(item.unitCost)}</b></div>)}{!history.length && <p>История пока пуста.</p>}</div>}
        {selected && !editing && storeCatalog?.canEdit && (() => {
          try {
            const key = "seasonal-phrase:" + selected.id;
            const draft = JSON.parse(sessionStorage.getItem(key) ?? "null") as { storeId: number; sellerSku: string; phrase: string } | null;
            if (!draft || typeof draft.phrase !== "string" || !draft.phrase.trim() || draft.phrase.length > 400 ||
              !storeCatalog.cards.some(card => card.productId === selected.id && card.storeId === draft.storeId && card.sellerSku === draft.sellerSku && !card.archived)) return null;
            const shop = storeCatalog.shops.find(shop => shop.id === draft.storeId);
            return <div className="section-data-action">
              <p>Фраза для черновика · {shop?.name} · {draft.sellerSku}</p>
              <p>{draft.phrase}</p>
              <button className="btn btn-outline" type="button" onClick={() => {
                sessionStorage.removeItem(key); startEdit(selected, draft.phrase);
              }}>Добавить фразу в черновик описания</button>
            </div>;
          } catch { return null; }
        })()}
        {selected && !editing && <Link className="btn btn-card-action" href={"/products/barcodes?productId=" + encodeURIComponent(selected.id)}>Подготовить этикетку или получить штрихкод →</Link>}
        {editing || !selected ? <form onSubmit={submit} style={{display:"grid",gap:16}}>
          {creating && <h3 ref={stepHeading} tabIndex={-1} style={{ scrollMarginTop: "5rem" }}>
            Шаг {creationStep + 1} из 3 · {["Площадки и категории", "Данные товара", "Проверка"][creationStep]}
          </h3>}
          {creating && creationStep > 0 && error && <p className="info-banner" role="alert" id="creation-error">{error}</p>}
          <section hidden={creating && creationStep !== 1}><h3>Основная информация</h3><div className="grid-2-even">
            {field("Наименование товара", "productName", "Например, коврик для ванной", "text", 240)}
            {field("Артикул продавца / SKU", "sellerSku", "Ваш внутренний артикул", "text", 120)}
            {field("Характеристика", "characteristics", "Размер, цвет, материал")}
            {field("Единица измерения", "unit", "шт.")}
            {field("Страна производства", "countryOfOrigin", "Россия")}
            {field("Бренд", "brand", "Название бренда")}
          </div></section>
          <section hidden={creating && creationStep !== 1}><h3>Цены</h3><div className="grid-2-even">
            {field("Цена для внутренних расчётов, ₽", "salePrice", "0.00", "number")}
            {field("Себестоимость за единицу, ₽", "unitCost", "0.00", "number")}
          </div><p className="card-sub">Цену продажи задайте для каждого магазина при подготовке публикации.</p></section>

          <section className="product-platform-fields" hidden={creating && creationStep !== 0}><h3>Площадки для публикации</h3>
            {creating && creationStep === 0 && error && <p className="info-banner" role="alert" id="creation-error">{error}</p>}
            <div className="header-actions">{([["wildberries", "ВБ"], ["ozon", "Ozon"]] as const).map(([platform, name]) =>
              <label key={platform}><input type="checkbox" checked={form.marketplaces.includes(platform)}
                aria-describedby={creating && creationStep === 0 && error ? "creation-error" : undefined}
                onChange={event => setForm(current => ({
                ...current, marketplaces: event.target.checked ? [...current.marketplaces, platform] : current.marketplaces.filter(item => item !== platform),
              }))} /> {name}</label>)}</div>
            {form.marketplaces.filter(platform => !selected?.marketplaces?.some(link => link.marketplace === platform && link.publicationStatus === "published"))
              .sort((a, b) => b.localeCompare(a)).map(platform => {
              const name = platform === "ozon" ? "Ozon" : "ВБ";
              const shops = storeCatalog?.shops.filter(shop => shop.marketplace === platform) ?? [];
              const selectedShop = schemaStores[platform] ?? shops[0]?.id;
              return <section className="product-platform-block" key={platform} aria-label={"Уникальные данные для " + name}>
                <h3>Уникальные данные для {name}</h3>
                {creating && shops.length > 0 && <label className="field">
                  Магазин {name} для категории и характеристик
                  <select className="select" value={selectedShop ?? ""} onChange={event => {
                    setSchemaStores(current => ({ ...current, [platform]: Number(event.target.value) }));
                  }}>{shops.map(shop => <option value={shop.id} key={shop.id}>{shop.name}</option>)}</select>
                </label>}
                <label className="field">Артикул продавца {name}<input className="input" maxLength={platform === "ozon" ? 50 : 72}
                  placeholder={form.sellerSku || "По умолчанию используется общий артикул"}
                  value={form.marketplaceSkus[platform] ?? ""} onChange={event => setForm(current => ({
                    ...current, marketplaceSkus: { ...current.marketplaceSkus, [platform]: event.target.value },
                  }))} /></label>
                <ProductPlatformFields key={selectedShop} platform={platform} storeId={selectedShop}
                  draft={form.publicationDrafts[platform] ?? emptyDraft} onChange={draft => setForm(current => ({
                    ...current, publicationDrafts: { ...current.publicationDrafts, [platform]: draft },
                  }))} />
              </section>;
            })}
          </section>

          <section hidden={creating && creationStep !== 1}>
            <h3>
              <ImagePlus size={16} style={{ verticalAlign: "middle" }} /> Фотографии товара (до 5)
            </h3>

            <div className="field">
              <label>Загрузить фотографии с компьютера</label>
              <input
                className="input"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                disabled={form.images.filter((url) => url.trim()).length + imageFiles.length >= 5}
                onChange={handleImageFilesChange}
              />
              <p className="card-sub">
                JPG, PNG или WebP. Максимум 10 МБ на фотографию.
              </p>
            </div>

            {imagePreviews.length > 0 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                {imagePreviews.map((url, index) => (
                  <div key={`${url}-${index}`} style={{ position: "relative" }}>
                    <img
                      src={url}
                      alt={`Новая фотография ${index + 1}`}
                      style={{ width: 100, height: 100, objectFit: "cover", borderRadius: 8 }}
                    />
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setImageFiles((current) => current.filter((_, i) => i !== index))}
                    >
                      Убрать
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid-2-even">
              {form.images.map((url, index) => (
                <div className="field" key={index}>
                  <label>Ссылка на изображение {index + 1}</label>
                  <input
                    className="input"
                    type="url"
                    placeholder="https://..."
                    value={url}
                    onChange={(e) =>
                      setForm((current) => ({
                        ...current,
                        images: current.images.map((value, i) =>
                          i === index ? e.target.value : value
                        ),
                      }))
                    }
                  />
                  {url.trim() && (
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      onClick={() => void removeImage(index)}
                    >
                      Удалить фотографию
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>


          <section hidden={creating && creationStep !== 1}>
            <h3>
              <Video size={16} style={{ verticalAlign: "middle" }} /> Видеообзор
            </h3>

            <div className="field">
              <label>Загрузить видео с компьютера</label>
              <input
                className="input"
                type="file"
                accept="video/mp4,video/webm"
                onChange={handleVideoFileChange}
              />
              <p className="card-sub">
                Форматы MP4 и WebM. Максимальный размер — 100 МБ.
              </p>
            </div>

            {videoFile && (
              <div className="field">
                <p>Выбранный файл: {videoFile.name}</p>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => setVideoFile(null)}
                >
                  Убрать выбранное видео
                </button>
              </div>
            )}

            {form.videoUrl && (
              <div className="field">
                <label>Текущее видео</label>
                <video
                  src={form.videoUrl}
                  controls
                  style={{ width: "100%", maxWidth: 480, borderRadius: 8 }}
                />
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  onClick={() => void removeVideo()}
                >
                  Удалить видео
                </button>
              </div>
            )}
          </section>

          <section hidden={creating && creationStep !== 1}><h3>Описание</h3><div className="field"><label>Полное описание товара</label><textarea className="input" rows={5} value={form.description} onChange={e => set("description",e.target.value)} placeholder="Описание, преимущества, комплектация..."/></div></section>
          {creating && creationStep === 2 && <section>
            <h3>Проверьте карточку перед сохранением</h3>
            <p><strong>{form.productName}</strong> · {form.sellerSku}</p>
            <ul>{form.marketplaces.map(platform => {
              const shops = storeCatalog?.shops.filter(shop => shop.marketplace === platform) ?? [];
              const shop = shops.find(shop => shop.id === schemaStores[platform]) ?? shops[0];
              const category = form.publicationDrafts[platform];
              return <li key={platform}>{platform === "ozon" ? "Ozon" : "ВБ"}{shop && " · " + shop.name} · {
                category?.categoryLabel || "Категорию нужно выбрать перед отправкой"}</li>;
            })}</ul>
            <p>Карточка сохранится в каталоге. Публикация на площадках подтверждается отдельно.</p>
          </section>}
          <div className="header-actions">
            {creating && creationStep > 0 && <button className="btn btn-outline" type="button" disabled={saving} onClick={() => {
              setError(""); focusStep.current = true; setCreationStep(current => current - 1);
            }}>Назад</button>}
            <button className="btn btn-primary" type="submit" disabled={saving} formNoValidate={creating && creationStep === 0}>
              <Save size={15}/>{saving ? "Сохраняем…" : creating && creationStep < 2 ? "Далее" : "Сохранить товар"}
            </button>
            <button className="btn btn-outline" type="button" onClick={() => {
              if (newProduct) navigate("/products/catalog"); else { setSelected(null); setEditing(null); setCreating(false); }
            }}>Отмена</button>
          </div>
        </form> : (
          <div style={{display:"grid",gridTemplateColumns:"minmax(0,1fr) minmax(0,2fr)",gap:24}}>
            <div>{readImages(selected.images).length ? <div style={{display:"grid",gridTemplateColumns:"repeat(2,minmax(0,1fr))",gap:8}}>{readImages(selected.images).map((url,i)=><img key={i} src={url} alt={selected.productName} style={{width:"100%",aspectRatio:"1",objectFit:"cover",borderRadius:10}}/> )}</div> : <div className="empty-state"><ImagePlus size={30}/><p>Фотографии пока не добавлены</p></div>}{selected.videoUrl && <a className="link" href={selected.videoUrl} target="_blank" rel="noreferrer"><Video size={14}/> Открыть видеообзор <ExternalLink size={12}/></a>}</div>
            <div><h2>{selected.productName}</h2><p>{selected.characteristics}</p><div className="grid-2-even"><div><span className="card-sub">Артикул</span><b>{selected.sellerSku}</b></div><div><span className="card-sub">Бренд</span><b>{selected.brand || "—"}</b></div><div><span className="card-sub">Страна</span><b>{selected.countryOfOrigin || "—"}</b></div><div><span className="card-sub">Единица</span><b>{selected.unit || "шт."}</b></div><div><span className="card-sub">Цена продажи</span><b>{money(selected.salePrice ?? 0)}</b></div><div><span className="card-sub">Себестоимость</span><b>{money(selected.unitCost)}</b></div></div><h3>Описание</h3><p style={{whiteSpace:"pre-wrap"}}>{selected.description || "Описание не заполнено."}</p><h3>Площадки</h3>{(selected.marketplaces ?? []).map(link => <div key={link.marketplace} style={{display:"flex",alignItems:"center",gap:8,marginBottom:8,flexWrap:"wrap"}}><span className="badge badge-blue">{link.marketplace === "ozon" ? "Ozon" : "Wildberries"}{!productId && " · " + (publicationLabels[link.publicationStatus] ?? "Статус уточняется")}</span>{!productId && !newProduct && <button className="btn btn-outline btn-sm" disabled={Boolean(publishing) || ["submitted", "published"].includes(link.publicationStatus)} onClick={() => void publishProduct(selected, link.marketplace)}>{publishing === link.marketplace ? "Отправляем…" : link.publicationStatus === "published" ? "Уже в кабинете" : link.publicationStatus === "submitted" ? "Отправлено" : "Отправить карточку"}</button>}{link.marketplace === "wildberries" && link.publicationStatus === "submitted" && <button className="btn btn-outline btn-sm" disabled={Boolean(publishing)} onClick={() => void uploadWildberriesMedia(selected)}>Передать фото WB</button>}</div>)}{!selected.marketplaces?.length && <span className="badge badge-blue">{selected.marketplace === "both" ? "Ozon + WB" : selected.marketplace === "ozon" ? "Ozon" : "Wildberries"}</span>}<p className="card-sub">Выберите магазин и укажите его цену при подготовке карточки. Для отправки фото площадке нужны прямые общедоступные HTTPS-ссылки.</p></div>
          </div>
        )}
      </div>
    ) : <>
      <div className="card" style={{marginBottom:14}}>
        <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"center"}}>
          <div style={{position:"relative",flex:"1 1 240px"}}><Search size={15} style={{position:"absolute",left:12,top:12,color:"var(--muted)"}}/><input className="input" style={{paddingLeft:36}} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Поиск по названию, артикулу или бренду"/></div>
          <PreferenceChoice<typeof filter> label="Товары" value={filter} onChange={setFilter}
            choices={[{value:"all",label:"Все товары"},{value:"both",label:"Общие товары"},
              {value:"ozon",label:"Ozon"},{value:"wildberries",label:"Wildberries"}]} />
          <span className="badge badge-gray">{visible.length} товаров</span>
        </div>
      </div>
      <div className="card" style={{marginBottom:14}}>
        <div className="card-head" style={{gap:12,flexWrap:"wrap"}}><div><h2 className="card-title">Минимальные цены</h2><p className="card-sub">Финансовая основа — последние 30 завершённых дней, включая вчера, и себестоимость из каталога.</p></div><div style={{display:"flex",gap:8,alignItems:"end",marginLeft:"auto",flexWrap:"wrap"}}><label className="field" style={{margin:0}}>Целевая маржа, %<input className="input" type="number" min="0" max="60" step="1" value={minPriceMargin} onChange={(e) => setMinPriceMargin(e.target.value)} style={{width:130}} /></label><button className="btn btn-outline" onClick={() => void calculateMinPrices()} disabled={minPriceBusy}>{minPriceBusy ? "Считаем…" : minPriceReport ? "Пересчитать" : "Рассчитать"}</button></div></div>
        {!minPriceReport ? <p className="card-sub">Расчёт появится после загрузки отчётов. Для нулевой маржи показываем ориентир безубыточности.</p> : <>
          <p className="card-sub">Период: {new Date(`${minPriceReport.from}T00:00:00`).toLocaleDateString("ru-RU")}–{new Date(`${minPriceReport.to}T00:00:00`).toLocaleDateString("ru-RU")}. Расчёт: себестоимость ÷ (выплата / выручка − целевая маржа). Коэффициент выплаты за этот период используется для расчётного ориентира.</p>
          <SortableTable label="Расчёт минимальных цен"
            rows={minPriceReport.rows.flatMap(product => product.marketplaces.map(item => ({ product, item })))}
            rowKey={({ product, item }) => product.productId + ':' + item.marketplace}
            columns={[
              { key: 'name', title: 'Товар', value: ({ product }) => product.productName },
              { key: 'sku', title: 'Артикул', value: ({ product }) => product.sellerSku },
              { key: 'cost', title: 'Себестоимость', value: ({ product }) => Number(product.unitCost), numeric: true,
                render: ({ product }) => money(product.unitCost) },
              { key: 'market', title: 'Площадка', value: ({ item }) => item.marketplace === "ozon" ? "Ozon" : "ВБ" },
              { key: 'rate', title: 'Выплата / выручка', value: ({ item }) => item.payoutRate, numeric: true,
                render: ({ item }) => item.payoutRate === null ? "—" : (item.payoutRate * 100).toFixed(1) + '%' },
              { key: 'minimum', title: 'Минимальная цена', value: ({ item }) => item.minimumPrice, numeric: true,
                render: ({ item }) => item.minimumPrice === null ? item.error ?? "Нет данных" : <b>{money(item.minimumPrice)}</b> },
              { key: 'price', title: 'Текущая цена', value: ({ product }) => Number(product.salePrice), numeric: true,
                render: ({ product }) => money(product.salePrice) },
            ]} />
        </>}
      </div>
      <div className="card"><div className="card-head" style={{gap:12,flexWrap:"wrap"}}><h2 className="card-title">Каталог товаров</h2><div style={{display:"flex",gap:8,flexWrap:"wrap",marginLeft:"auto"}}><button className="btn btn-outline btn-sm" onClick={() => void importProducts("ozon")} disabled={Boolean(importing)}><Download size={15}/>{importing === "ozon" ? "Импортируем…" : "Импорт Ozon"}</button><button className="btn btn-outline btn-sm" onClick={() => void importProducts("wildberries")} disabled={Boolean(importing)}><Download size={15}/>{importing === "wildberries" ? "Импортируем…" : "Импорт Wildberries"}</button><button className="btn btn-primary btn-sm" onClick={startNew}><Plus size={16}/> Добавить товар</button></div></div>
        {loading ? <div className="empty-state">Загружаем каталог…</div> : !visible.length ? <div className="empty-state"><PackagePlus size={32}/><p>Товаров пока нет. Добавьте первую карточку.</p><button className="btn btn-primary" onClick={startNew}>Добавить товар</button></div> :
        <SortableTable label="Каталог товаров" rows={visible} rowKey={product => product.id}
          columns={[
            { key: 'name', title: 'Товар', value: product => product.productName,
              render: product => <button className="link" type="button" onClick={() => { setSelected(product); setHistoryOpen(false); }}>{product.productName}</button> },
            { key: 'sku', title: 'Артикул', value: product => product.sellerSku },
            { key: 'markets', title: 'Площадки', value: product => (product.marketplaces ?? []).map(item => item.marketplace === "ozon" ? "Ozon" : "ВБ").join(" + ")
              || (product.marketplace === "both" ? "Ozon + ВБ" : product.marketplace === "ozon" ? "Ozon" : "ВБ") },
            { key: 'price', title: 'Цена', value: product => product.salePrice == null ? null : Number(product.salePrice), numeric: true,
              render: product => money(product.salePrice ?? 0) },
            { key: 'cost', title: 'Себестоимость', value: product => Number(product.unitCost), numeric: true,
              render: product => <b>{money(product.unitCost)}</b> },
            { key: 'status', title: 'Статус', value: product => product.marketplaces?.some(item => item.publicationStatus === "submitted")
              ? "Отправлен" : product.marketplaces?.some(item => item.publicationStatus === "published") ? "В каталоге" : "Черновик" },
            { key: 'actions', title: 'Действия', value: () => null, sortable: false,
              render: product => <button className="btn btn-outline btn-sm" title="Редактировать" onClick={() => startEdit(product)}><Pencil size={14}/></button> },
          ]} />}
      </div>
    </>}
    {selected && !editing && storeCatalog?.canEdit && <section className="card section-data-page">
      <h2>Карточки по магазинам</h2>
      <UpdateMarketplaceCards key={selected.id} productId={selected.id} catalog={storeCatalog} />
      {!receipts && <p role="status">Проверяем статус публикации по магазинам…</p>}
      {receipts?.error && <div>
        <p role="alert">{receipts.error}</p>
        <button type="button" className="btn btn-outline" onClick={() => setReceiptAttempt(value => value + 1)}>Повторить проверку публикации</button>
      </div>}
      {!!receipts?.rows?.length && !receipts.error && <button type="button" className="btn btn-outline"
        disabled={sending} onClick={() => setReceiptAttempt(value => value + 1)}>Обновить статусы публикации</button>}
      {storeCatalog.shops.map(item => {
        const current = preparedForProduct.find(target => target.store.id === item.id);
        const receipt = receipts?.rows?.find(target => target.storeId === item.id);
        const connected = storeCatalog.cards.some(card => card.storeId === item.id &&
          (card.productId === selected.id || receipt && card.sellerSku === receipt.sellerSku));
        return <div key={item.id} className="catalog-store-card">
          <strong>{item.marketplace === "ozon" ? "Ozon" : "ВБ"} · {item.name}</strong>
          {connected ? <span>Карточка в каталоге площадки</span>
            : receipt ? <>
              <span>Отправлено {formatMoscowDateTime(receipt.submittedAt)}</span>
              <span role="status">{receipt.status === "rejected" ? "Ozon отклонил карточку. Исправьте указанные поля в кабинете продавца."
                : receipt.status === "issue" ? "ВБ передал ошибку по этому артикулу. Проверьте карточку в кабинете продавца."
                  : receipt.status === "accepted" ? "Ozon подтвердил импорт. Ждём появления в каталоге."
                    : "Ждём подтверждения площадки."}</span>
              {!!receipt.issues?.length && <ul>{receipt.issues.map((issue, index) =>
                <li key={index}>{issue.field && <strong>{issue.field} · </strong>}{issue.message}</li>)}</ul>}
              {receipt.detail && <span className="card-sub">{receipt.detail}</span>}
            </>
            : current?.result?.sent ? <span role="status">{current.result.message}</span> : <>
            <button type="button" className="btn btn-outline" disabled={sending || !receipts?.rows || !!receipts.error} onClick={() => void publishProduct(selected, item.marketplace, item.id)}>
              {current ? "Изменить перед отправкой" : "Подготовить карточку"}
            </button>
            {current && <><span>{money(current.input.storePrice ?? "")}</span><button className="btn btn-outline btn-sm" type="button" disabled={sending}
              onClick={() => setPrepared(choices => choices.filter(target => target.productId !== selected.id || target.store.id !== item.id))}>Исключить</button></>}
            {current?.result && <span role="alert">{current.result.message}</span>}
          </>}
        </div>;
      })}
      {preparedForProduct.some(isUnsent) &&
        <button type="button" className="btn btn-primary" disabled={sending || !receipts?.rows || !!receipts.error} onClick={() => void submitToStores(selected)}>
        {sending ? "Отправляем…" : preparedForProduct.some(item => item.result) ? "Повторить для магазинов с ошибкой" : "Отправить в выбранные магазины"}
      </button>}
    </section>}
    {publishTarget && <div className="publish-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget && !publishBusy) setPublishTarget(null); }}>
      <section className="publish-dialog" role="dialog" aria-modal="true" aria-labelledby="publish-dialog-title">
        <header><div><h2 id="publish-dialog-title">Публикация на {publishTarget.marketplace === "ozon" ? "Ozon" : "Wildberries"}</h2><p>{publishTarget.product.productName}</p></div><WindowClose disabled={publishBusy} onClose={() => setPublishTarget(null)}/></header>
        {publishTarget.storeId && <label className="field">
          Цена продажи, ₽ * · {storeCatalog?.shops.find(item => item.id === publishTarget.storeId)?.name}
          <input className="input" inputMode="decimal" value={targetPrice} aria-required="true"
            aria-invalid={Boolean(targetPriceError)} aria-describedby={targetPriceError ? 'publish-price-error' : 'publish-price-hint'}
            onChange={event => { setTargetPrice(event.target.value); setTargetPriceError(""); }} />
          {targetPriceError ? <small id="publish-price-error" role="alert">{targetPriceError}</small>
            : <small id="publish-price-hint">{publishTarget.marketplace === 'ozon' ? 'Можно указать копейки.' : 'Укажите цену в целых рублях.'}</small>}
        </label>}
        <ProductPlatformFields key={publishTarget.marketplace + ":" + (publishTarget.storeId ?? "")}
          platform={publishTarget.marketplace} storeId={publishTarget.storeId} draft={targetDraft} onChange={setTargetDraft} onSchema={setPublishSchema} />
        <p className="card-sub">Публикация отправляет карточку на площадку. Фотографии должны быть общедоступны по HTTPS. Сам факт отправки не означает, что карточка прошла проверку площадки.</p>
        {publishError && <div className="info-banner" role="alert" style={{ color: "#9b2c2c", background: "#fff5f5", borderColor: "#f2caca" }}>{publishError}</div>}
        <footer><button className="btn btn-outline" disabled={publishBusy} onClick={() => setPublishTarget(null)}>Отмена</button><button className="btn btn-primary" disabled={publishBusy || !targetDraft.categoryId || publishSchema === null} onClick={() => void submitPublishProduct()}>{publishBusy ? "Подождите…" : publishTarget.storeId ? "Сохранить для отправки" : "Отправить карточку"}</button></footer>
      </section>
    </div>}
  </>;
}
