import { useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { bindOzonCertificate, getStoreCatalog, uploadOzonCertificate } from "@/lib/cogs-api";
import "./section-data.css";

type Certificate = { id: string; name: string; number: string; type: string; status: string; issued: string; expires: string; count: number | null; reason: string };
type Shop = {
  id: number; name: string; error?: string;
  certificates?: Certificate[] | null; certificateError?: string | null;
  brands?: { name: string; required: boolean | null }[] | null; brandError?: string | null;
};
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

function CertificateProducts({ storeId, document, close }: { storeId: number; document: string; close: () => void }) {
  const [products, setProducts] = useState<{ id: string; name: string; sku: string }[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void getStoreCatalog(controller.signal).then(result => {
      setProducts(result.cards.flatMap(card => {
        if (card.storeId !== storeId || card.archived) return [];
        try {
          const id = String(JSON.parse(card.marketplaceData).ozonSku ?? "");
          return /^[1-9]\d*$/.test(id) ? [{ id, name: card.productName ?? card.cardName, sku: card.sellerSku }] : [];
        } catch { return []; }
      }));
      setLoaded(true);
    }).catch(reason => { if (!controller.signal.aborted) { setStatus(reason instanceof Error ? reason.message : "Каталог недоступен."); setLoaded(true); } });
    return () => controller.abort();
  }, [storeId]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !selection.length) return;
    setBusy(true); setStatus("");
    try {
      await bindOzonCertificate(storeId, document, selection);
      setStatus("Ozon принял запрос на привязку.");
      setSelection([]);
    } catch (reason) { setStatus(reason instanceof Error ? reason.message : "Не удалось привязать товары."); }
    finally { setBusy(false); }
  }
  return <form className="certificate-form" onSubmit={submit}>
    <h3>Товары для документа № {document}</h3>
    {!loaded && <p role="status">Загружаем товары…</p>}
    {loaded && products.length === 0 && <p>Нет доступных товаров в каталоге этого магазина.</p>}
    {products.length > 0 && <label>Выберите товары <select className="input" multiple size={6} value={selection} onChange={event => setSelection([...event.target.selectedOptions].map(item => item.value))}>
      {products.map(item => <option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}
    </select></label>}
    <div className="header-actions"><button className="btn btn-primary" disabled={busy || !selection.length}>Привязать к документу</button>
      <button className="btn btn-outline" type="button" disabled={busy} onClick={close}>Закрыть</button></div>
    {status && <p role="status">{status}</p>}
  </form>;
}

export default function ProductDocuments({ brands = false }: { brands?: boolean }) {
  const [shops, setShops] = useState<Shop[] | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [binding, setBinding] = useState<{ storeId: number; id: string } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const load = () => void workspaceRequest<{ shops: Shop[]; canEdit: boolean }>("/api/cogs/documents")
      .then(result => { if (active) { setShops(result.shops); setCanEdit(result.canEdit); setError(""); } })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : "Не удалось загрузить документы."); });
    load();
    const timer = window.setInterval(load, 45_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  return <div className="section-data-page">
    <div className="page-header"><h1>Документы</h1><Link href="/products">← К каталогу</Link></div>
    <nav className="header-actions" aria-label="Документы товаров">
      <Link className={brands ? "btn btn-outline" : "btn btn-primary"} href="/products/documents">Сертификаты и декларации</Link>
      <Link className={brands ? "btn btn-primary" : "btn btn-outline"} href="/products/documents/brands">Права на бренд</Link>
    </nav>
    {error && <p role="alert">{error}</p>}
    {!shops && !error && <p role="status">Проверяем документы магазинов…</p>}
    {shops?.length === 0 && <p>Доступных магазинов Ozon нет.</p>}
    {shops?.map(shop => <section key={shop.id} className="card">
      <h2>Ozon · {shop.name}</h2>
      {!brands && canEdit && <CertificateForm storeId={shop.id} onReceipt={id => setBinding({ storeId: shop.id, id })} />}
      {(shop.error || (brands ? shop.brandError : shop.certificateError)) && <p role="status">{shop.error ?? (brands ? shop.brandError : shop.certificateError)}</p>}
      {brands && shop.brands && <div className="table-wrap"><table className="table">
        <thead><tr><th>Бренд</th><th>Документ в кабинете Ozon</th></tr></thead>
        <tbody>{shop.brands.map(brand => <tr key={brand.name}><td>{brand.name}</td><td>{brand.required === null ? "Нет данных" : brand.required ? "Требуется сертификат" : "Сертификат не требуется"}</td></tr>)}</tbody>
      </table>{!shop.brands.length && <p>Ozon вернул пустой список брендов.</p>}</div>}
      {!brands && shop.certificates && <div className="table-wrap"><table className="table">
        <thead><tr><th>Документ</th><th>Номер</th><th>Статус</th><th>Срок действия</th><th>Товары</th></tr></thead>
        <tbody>{shop.certificates.map(item => <tr key={item.id}><td>{item.name || types[item.type] || item.type}</td><td>{item.number}</td>
          <td>{item.status}{item.reason && <p className="card-sub">{item.reason}</p>}</td>
          <td>{item.issued.slice(0, 10)} {item.expires ? "— " + item.expires.slice(0, 10) : ""}</td><td>{item.count ?? "Нет данных"}
            {canEdit && <button className="btn btn-outline btn-sm" onClick={() => setBinding({ storeId: shop.id, id: item.id })}>Привязать товары</button>}</td>
        </tr>)}</tbody>
      </table>{!shop.certificates.length && <p>Ozon вернул пустой список документов.</p>}</div>}
      {!brands && canEdit && binding?.storeId === shop.id && <CertificateProducts key={binding.id} storeId={shop.id} document={binding.id} close={() => setBinding(null)} />}
      <a href="https://seller.ozon.ru/" target="_blank" rel="noopener noreferrer">Открыть кабинет Ozon ↗</a>
    </section>)}
  </div>;
}
