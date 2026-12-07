import SortableTable from '@/components/SortableTable';
import DataNotice from '@/components/DataNotice';
import { useEffect, useState, type FormEvent } from "react";
import { Link, useSearch } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { bindOzonCertificate, getStoreCatalog, uploadOzonCertificate } from "@/lib/cogs-api";
import "./section-data.css";

type Certificate = { id: string; name: string; number: string; type: string; status: string; issued: string; expires: string; count: number | null; reason: string };
type WbVerdict = { status?: number; verified?: boolean; isFullyChecked?: boolean; reason?: string };
type WbDocument = { type?: number; number?: string; tradeName?: string; verdict?: WbVerdict };
type WbDocuments = { items?: WbDocument[]; excludeDocuments?: boolean; overallVerdict?: WbVerdict };
type WbCard = { article: string; name: string; documents?: WbDocuments | null };
type WbDocumentPreview = { fingerprint: string; before?: WbDocuments; after?: WbDocuments };
type Shop = {
  id: number; name: string; marketplace?: string; error?: string; cards?: WbCard[]; checkedAt?: string; stale?: boolean;
  certificates?: Certificate[] | null; certificateError?: string | null;
  brands?: { name: string; required: boolean | null }[] | null; brandError?: string | null;
};

const documentVerdict = (value?: WbVerdict) => value?.reason || (value?.verified === true || value?.status === 1
  ? "Проверка пройдена" : value?.verified === false || value?.status === 2 ? "ВБ сообщил о замечаниях" : "Результат ещё не получен");

function WbDocumentEditor({ article, oldNumber, index, storeId, onSaved }: {
  article: string; oldNumber?: string; index?: number; storeId: number; onSaved: () => void;
}) {
  const [number, setNumber] = useState(oldNumber ?? "");
  const [acknowledged, setAcknowledged] = useState(false);
  const [preview, setPreview] = useState<WbDocumentPreview>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const exempt = index === undefined;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (exempt && !acknowledged)) return;
    setStatus(""); setBusy(true);
    const uri = "/api/cogs/documents/wb?" + new URLSearchParams({ storeId: String(storeId) });
    const change = { article, ...(exempt ? { exempt: true } : { index, number }) };
    try {
      if (preview) {
        const result = await workspaceRequest<{ message: string }>(uri, { method: "POST",
          body: JSON.stringify({ ...change, fingerprint: preview.fingerprint }) });
        setStatus(result.message); setPreview(undefined); setAcknowledged(false); onSaved();
      } else {
        setPreview(await workspaceRequest<WbDocumentPreview>(uri, { method: "POST", body: JSON.stringify(change) }));
      }
    } catch (error) { setStatus(error instanceof Error ? error.message : "Проверьте данные документа."); }
    finally { setBusy(false); }
  }
  return <details className="section-data-action"><summary>{exempt ? "Подтвердить отсутствие обязательных документов" : "Изменить номер документа"}</summary>
    <form className="form-grid" onSubmit={submit}>
      {exempt ? <label><input type="checkbox" required checked={acknowledged} disabled={busy} onChange={event => {
        setAcknowledged(event.target.checked); setPreview(undefined);
      }} /> Подтверждаю, что для этой карточки документы не требуются</label> :
        <label>Номер документа<input required maxLength={160} value={number} disabled={busy} onChange={event => {
          setNumber(event.target.value); setPreview(undefined);
        }} /></label>}
      {preview && <div className="section-data-action">
        <strong>Перед отправкой в ВБ</strong><p>{exempt ? "Передадим подтверждение для артикула " + article
          : (preview.before?.items?.[index]?.number || "Номер отсутствует") + " → " + (preview.after?.items?.[index]?.number ?? number)}</p>
        <button type="button" className="btn btn-outline" onClick={() => setPreview(undefined)} disabled={busy}>Отменить предпросмотр</button>
      </div>}
      <button className="btn btn-primary" disabled={busy || (!exempt && !number.trim()) || (exempt && !acknowledged)}>
        {busy ? "Ждём ответ ВБ…" : preview ? "Отправить в ВБ" : "Проверить изменения"}
      </button>
      {status && <p role="status">{status}</p>}
    </form>
  </details>;
}

function WildberriesDocuments({ shop, article, canEdit, reload }: { shop: Shop; article: string; canEdit: boolean; reload: () => void }) {
  const cards = (shop.cards ?? []).filter(card => !article || card.article === article);
  return <>
    {shop.error && <p role="status">{shop.error}</p>}
    {shop.checkedAt && <p className="card-sub">Проверено {new Date(shop.checkedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК
      {shop.stale && " · каталог обновляется"}</p>}
    {cards.map(card => <details className="section-data-action" key={card.article} open={article ? true : undefined}>
      <summary>{card.name} · {card.article}</summary>
      <p>{card.documents?.excludeDocuments ? "В карточке подтверждено отсутствие требований к документам." : documentVerdict(card.documents?.overallVerdict)}</p>
      {card.documents?.items?.map((document, index) => <div className="section-data-action" key={index}>
        <strong>{document.tradeName || "Документ ВБ"} · {document.number || "номер не передан"}</strong>
        <p className="card-sub">{documentVerdict(document.verdict)}</p>
        {canEdit && <WbDocumentEditor article={card.article} storeId={shop.id} index={index} oldNumber={document.number} onSaved={reload} />}
      </div>)}
      {canEdit && card.documents !== undefined && !card.documents?.items?.length && !card.documents?.excludeDocuments &&
        <WbDocumentEditor article={card.article} storeId={shop.id} onSaved={reload} />}
    </details>)}
    {shop.cards && !cards.length && <p>В сохранённом каталоге нет карточек для этого отбора.</p>}
  </>;
}
const types: Record<string, string> = {
  declaration: "Декларация соответствия", DECLARATION: "Декларация соответствия",
  certificate_of_conformity: "Сертификат соответствия", CERTIFICATE_OF_CONFORMITY: "Сертификат соответствия",
};

function CertificateForm({ storeId, onReceipt }: { storeId: number; onReceipt: (id: string) => void }) {
  const [inFlight, setInFlight] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight) return;
    setInFlight(true); setError("");
    try {
      const result = await uploadOzonCertificate(storeId, new FormData(event.currentTarget));
      setCreated(result.id); onReceipt(result.id);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось загрузить документ."); }
    finally { setInFlight(false); }
  }
  return <details className="section-data-action">
    <summary>Загрузить документ в Ozon</summary>
    {created ? <p role="status">Документ № {created} создан в Ozon. Статус проверки появится после обновления списка.</p> : <form className="certificate-form" onSubmit={submit}>
      <label>Тип документа <select name="type" className="input" required defaultValue="">
        <option value="">Выберите тип</option><option value="CERTIFICATE_OF_CONFORMITY">Сертификат соответствия</option><option value="DECLARATION">Декларация соответствия</option>
      </select></label>
      <label>Тип требований <select name="accordance" className="input" required defaultValue="">
        <option value="">Выберите тип</option><option value="EAEU">ЕАЭС</option><option value="NATIONAL">Национальные требования</option>
      </select></label>
      <label>Название <input name="name" className="input" required maxLength={100} /></label>
      <label>Номер <input name="number" className="input" required maxLength={100} /></label>
      <label>Код страны выдачи <input name="country" className="input" required maxLength={2} placeholder="RU" pattern="[A-Za-z]{2}" /></label>
      <label>Дата выдачи <input name="issued" className="input" type="date" required /></label>
      <label>Действует до <input name="expires" className="input" type="date" /><small>Для бессрочного документа оставьте поле пустым.</small></label>
      <label>Ссылка на реестр <input name="registry" className="input" type="url" /></label>
      <label>Файл до 10 МБ <input name="file" type="file" accept=".pdf,.png,.jpg,.jpeg" required /></label>
      <button className="btn btn-primary" type="submit" disabled={inFlight}>{inFlight ? "Отправляем…" : "Отправить в Ozon"}</button>
      {error && <p role="alert">{error}</p>}
    </form>}
  </details>;
}

type CertificateCatalog = {
  products: { id: string; name: string; sku: string }[];
  notice?: { state: "error" | "partial"; text: string };
};

function CertificateProducts({ storeId, document, article, close }: { storeId: number; document: string; article: string; close: () => void }) {
  const [catalog, setCatalog] = useState<CertificateCatalog>();
  const [selection, setSelection] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const products = catalog?.products ?? [];
  const selected = selection === undefined ? products.filter(item => item.sku === article).map(item => item.id)
    : selection.filter(id => products.some(item => item.id === id));

  useEffect(() => {
    const controller = new AbortController();
    void getStoreCatalog(controller.signal, false, false, true).then(result => {
      if (controller.signal.aborted) return;
      const shop = result.shops.find(item => item.id === storeId);
      const available = shop ? result.cards.flatMap(card => {
        if (card.storeId !== storeId || card.archived) return [];
        try {
          const id = String(JSON.parse(card.marketplaceData).ozonSku ?? "");
          return /^[1-9]\d*$/.test(id) ? [{ id, name: card.productName ?? card.cardName, sku: card.sellerSku }] : [];
        } catch { return []; }
      }) : [];
      const error = shop?.error || (!shop ? "Каталог этого магазина недоступен." : "");
      setCatalog({ products: available, notice: error
        ? { state: available.length ? "partial" : "error", text: error }
        : shop?.sync?.stale ? { state: "partial", text: "Каталог магазина ещё обновляется." } : undefined });
    }).catch(reason => {
      if (!controller.signal.aborted) setCatalog(previous => ({
        products: previous?.products ?? [],
        notice: { state: previous?.products.length ? "partial" : "error",
          text: reason instanceof Error ? reason.message : "Не удалось загрузить каталог." },
      }));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [storeId, loadAttempt]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loading || !selected.length) return;
    setBusy(true); setStatus("");
    try {
      await bindOzonCertificate(storeId, document, selected);
      setStatus("Ozon принял запрос на привязку.");
      setSelection([]);
    } catch (reason) { setStatus(reason instanceof Error ? reason.message : "Не удалось привязать товары."); }
    finally { setBusy(false); }
  }
  return <form className="certificate-form" onSubmit={submit}>
    <h3>Товары для документа № {document}</h3>
    {loading ? <DataNotice state="loading" text="Загружаем товары…" /> : catalog?.notice
      ? <DataNotice state={catalog.notice.state} text={catalog.notice.text} action={
        <button className="btn btn-outline" type="button" onClick={() => {
          setLoading(true);
          setLoadAttempt(attempt => attempt + 1);
        }}>Повторить загрузку товаров</button>
      } />
      : products.length === 0 && <DataNotice state="empty" text="Нет доступных товаров в каталоге этого магазина." action={
        <Link className="btn btn-outline" href={"/products/catalog?" + new URLSearchParams({ store: String(storeId) })}>Открыть каталог магазина</Link>
      } />}
    {products.length > 0 && <label>Выберите товары <select className="input" multiple size={6} value={selected} disabled={loading}
      onChange={event => setSelection([...event.target.selectedOptions].map(item => item.value))}>
      {products.map(item => <option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}
    </select></label>}
    <div className="header-actions"><button className="btn btn-primary" disabled={busy || loading || !selected.length}>Привязать к документу</button>
      <button className="btn btn-outline" type="button" disabled={busy} onClick={close}>Закрыть</button></div>
    {status && <p role="status">{status}</p>}
  </form>;
}

export default function ProductDocuments({ brands = false }: { brands?: boolean }) {
  const query = new URLSearchParams(useSearch());
  const store = query.get("store") ?? localStorage.getItem("navigator-active-store-id") ?? "";
  const article = query.get("article") ?? "";
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [binding, setBinding] = useState<{ storeId: number; id: string } | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    const filters = new URLSearchParams({ ...(store ? { storeId: store } : {}), ...(brands ? { brands: "1" } : {}) });
    const load = () => void workspaceRequest<{ shops: Shop[]; canEdit: boolean }>("/api/cogs/documents" + (filters.size ? "?" + filters : ""))
      .then(result => { if (active) { setShops(result.shops); setCanEdit(result.canEdit); setError(""); } })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Не удалось загрузить документы."); });
    load();
    const timer = window.setInterval(load, 45_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [store, brands, revision]);
  const visible = shops?.filter(shop => !store || String(shop.id) === store);
  return <div className="section-data-page">
    <div className="page-header"><h1>{brands ? "Права на бренд" : "Документы"}</h1><Link href="/products/catalog">← К каталогу</Link></div>
    {error && <p role="alert">{error}</p>}
    {!shops && !error && <p role="status">Проверяем документы магазинов…</p>}
    {visible?.length === 0 && <p>{store ? 'Документы выбранного магазина недоступны.' : 'Доступных магазинов нет.'}</p>}
    {visible?.map(shop => <section key={shop.id} className="card">
      <h2>{shop.marketplace === "wildberries" ? "ВБ" : "Ozon"} · {shop.name}</h2>
      {shop.marketplace === "wildberries" ? <WildberriesDocuments shop={shop} article={article} canEdit={canEdit}
        reload={() => setRevision(value => value + 1)} /> : <>
      {article && <p className="card-sub">Переход из карточки · {article}. Показаны документы магазина.</p>}
      {!brands && canEdit && <CertificateForm storeId={shop.id} onReceipt={id => setBinding({ storeId: shop.id, id })} />}
      {(shop.error || (brands ? shop.brandError : shop.certificateError)) && <p role="status">{shop.error ?? (brands ? shop.brandError : shop.certificateError)}</p>}
      {brands && shop.brands && (shop.brands.length ? <SortableTable label="Права на бренд" rows={shop.brands} rowKey={brand => brand.name}
        columns={[
          { key: "brand", title: "Бренд", value: brand => brand.name },
          { key: "required", title: "Документ в кабинете Ozon", value: brand => brand.required === null ? "Нет данных" : brand.required ? "Требуется сертификат" : "Сертификат не требуется" },
        ]} /> : <p>Ozon вернул пустой список брендов.</p>)}
      {!brands && shop.certificates && (shop.certificates.length ? <SortableTable label="Документы на товары" rows={shop.certificates} rowKey={item => item.id}
        columns={[
          { key: "name", title: "Документ", value: item => item.name || types[item.type] || item.type },
          { key: "number", title: "Номер", value: item => item.number },
          { key: "status", title: "Статус", value: item => item.status, render: item => <>{item.status}{item.reason && <p className="card-sub">{item.reason}</p>}</> },
          { key: "issued", title: "Выдан", value: item => item.issued.slice(0, 10) },
          { key: "expires", title: "Действует до", value: item => item.expires?.slice(0, 10) },
          { key: "count", title: "Товары", value: item => item.count, numeric: true,
            render: item => <>{item.count ?? "Нет данных"}
              {canEdit && <button className="btn btn-outline btn-sm" onClick={() => setBinding({ storeId: shop.id, id: item.id })}>Привязать товары</button>}</> },
        ]} /> : <p>Ozon вернул пустой список документов.</p>)}
      {!brands && canEdit && binding?.storeId === shop.id && <CertificateProducts key={binding.id + ":" + article} storeId={shop.id} document={binding.id}
        article={article} close={() => setBinding(null)} />}
      <a href="https://seller.ozon.ru/" target="_blank" rel="noopener noreferrer">Открыть кабинет Ozon ↗</a></>}
    </section>)}
  </div>;
}
