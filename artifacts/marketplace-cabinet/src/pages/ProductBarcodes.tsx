import { useEffect, useState, type DragEvent, type FormEvent } from "react";
import { Link, useSearch } from "wouter";
import { workspaceRequest } from "@/lib/collaboration-api";
import { catalogBarcodes as cardCodes, getStoreCatalog, type ProductPlatform, type StoreCatalog } from "@/lib/cogs-api";
import { labelModules, type LabelFormat } from "@/lib/label-barcode";
import { readTabularFile } from "@/commerce/costs-file.js";
import { downloadCostTemplate } from "@/commerce/costs-controls.js";
import "./product-barcodes.css";

const endpoint = "/api/cogs/label-codes";
const headings = ["Артикул продавца", "Площадка", "Штрихкод"];

type SavedCode = { productId: string; sku: string; name: string; barcode: string | null;
  marketplace: ProductPlatform | null; productMarketplace: ProductPlatform | "both" };
type CodeEntry = { productId: string; marketplace: "wildberries"; barcode: string };
type LabelRow = { id: string; productId: string; barcode: string; sku: string;
  name: string; seller: string; color: string; size: string; quantity: number; extra: string };
type PrintSettings = { format: LabelFormat; paper: string; width: number; height: number; position: string; align: string; font: number };
const newRow = (): LabelRow => ({ id: crypto.randomUUID(), productId: "", barcode: "", sku: "",
  name: "", seller: "", color: "", size: "", quantity: 1, extra: "" });
const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);

function printLabels(rows: LabelRow[], settings: PrintSettings, repeat: boolean) {
  const side = settings.position === "left" || settings.position === "right";
  const reversed = settings.position === "right" || settings.position === "bottom";
  const { width, height, font } = settings;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 38 || width > (settings.paper === "a4" ? 200 : 210) || height < 20 || height > (settings.paper === "a4" ? 287 : 297))
    throw Error("Укажите размер от 38 × 20 мм. Для листа А4 с полями максимум 200 × 287 мм, для термоэтикетки — 210 × 297 мм.");
  if (rows.some(row => !row.seller.trim() || !Number.isInteger(row.quantity) || row.quantity < 1) ||
      rows.reduce((total, row) => total + row.quantity, 0) > 500) throw Error("Укажите продавца и целое количество. За раз можно подготовить до 500 этикеток.");
  const labels = rows.flatMap(row => {
    const bits = labelModules(row.barcode.trim(), settings.format);
    const length = (side ? height : width) - 6;
    if (length / bits.length < .19) throw Error("Код слишком длинный для этого размера этикетки. Увеличьте размер.");
    const bars = [...bits].flatMap((bit, index) => bit === "1" ? [
      side ? '<rect y="' + index + '" width="40" height="1"/>' : '<rect x="' + index + '" width="1" height="40"/>',
    ] : []).join("");
    const details = [row.seller, row.name, row.sku && "Артикул " + row.sku, [row.color, row.size].filter(Boolean).join(" · "), row.extra]
      .filter(Boolean).map(line => "<div>" + escape(line) + "</div>").join("");
    const barcode = '<div class="code"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      (side ? "40 " + bits.length : bits.length + " 40") +
      '" preserveAspectRatio="none" shape-rendering="crispEdges">' + bars + '</svg><div>' + escape(row.barcode.trim()) + "</div></div>";
    const label = '<article>' + (reversed ? "<section>" + details + "</section>" + barcode : barcode + "<section>" + details + "</section>") + "</article>";
    return Array.from({ length: repeat ? row.quantity : 1 }, () => label);
  });
  const popup = window.open("", "_blank");
  if (!popup) throw Error("Разрешите открытие новой вкладки для предпросмотра.");
  popup.opener = null;
  const page = settings.paper === "a4" ? "A4" : width + "mm " + height + "mm";
  popup.document.open();
  popup.document.write('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Этикетки товаров</title><style>' +
    '@page{size:' + page + ';margin:' + (settings.paper === "a4" ? "5mm" : "0") + '}*{box-sizing:border-box}' +
    'body{margin:0;font-family:Arial,sans-serif;color:#000;background:#fff}main{display:flex;flex-wrap:wrap}' +
    'article{width:' + width + 'mm;height:' + height + 'mm;break-inside:avoid;padding:3mm;display:flex;' +
    (side ? 'flex-direction:row;align-items:center;' : 'flex-direction:column;') +
    'gap:1mm;overflow:hidden;box-shadow:inset 0 0 0 1px #ddd;font-size:' + font + 'px;' +
    (settings.paper === "a4" ? "" : "break-after:page;") +
    '}section{overflow-wrap:anywhere;flex:1;min-width:0;text-align:' + (settings.align === "center" ? "center" : "left") + '}' +
    '.code{text-align:center;font-family:monospace;' +
    (side ? 'writing-mode:vertical-rl;display:flex;gap:1mm;align-items:center;' : '') +
    '}.code svg{display:block;width:' + (side ? '12mm' : '100%') + ';height:' + (side ? (height - 6) + 'mm' : '11mm') +
    '}@media print{button{display:none}article{box-shadow:none}}button{margin:8px}</style>' +
    '<button type="button" id="print">Печать или сохранить PDF</button><main>' + labels.join("") + '</main></html>');
  popup.document.close();
  popup.document.getElementById("print")?.addEventListener("click", () => popup.print());
}

export default function ProductBarcodes() {
  const search = useSearch();
  const [data, setData] = useState<StoreCatalog>();
  const [saved, setSaved] = useState<SavedCode[]>([]);
  const [rows, setRows] = useState<LabelRow[]>(() => [newRow()]);
  const [store, setStore] = useState("");
  const [commonSeller, setCommonSeller] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [imported, setImported] = useState<CodeEntry[]>([]);
  const [settings, setSettings] = useState<PrintSettings>({
    format: "CODE128", paper: "a4", width: 58, height: 40, position: "top", align: "left", font: 11,
  });
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([getStoreCatalog(controller.signal, false, false, false, "wildberries"), workspaceRequest<{ rows: SavedCode[] }>(endpoint, { signal: controller.signal })])
      .then(([catalog, response]) => {
        if (controller.signal.aborted) return;
        setData(catalog); setSaved(response.rows);
        const params = new URLSearchParams(search);
        const selected = params.get("productId");
        const card = catalog.cards.find(item => !item.archived && String(item.storeId) === params.get("store") &&
          item.sellerSku === params.get("sku") && catalog.shops.some(shop => shop.id === item.storeId && shop.marketplace === "wildberries"));
        if (card) {
          setStore(String(card.storeId));
          setRows([{ ...newRow(), productId: card.productId ?? "", name: card.productName ?? card.cardName,
            sku: card.sellerSku, barcode: cardCodes(card.marketplaceData)[0] ?? "" }]);
        } else if (selected) {
          const product = response.rows.find(item => item.productId === selected && item.productMarketplace !== "ozon");
          const code = response.rows.find(item => item.productId === selected && item.marketplace === "wildberries");
          if (product) setRows([{ ...newRow(), productId: selected, name: product.name, sku: product.sku, barcode: code?.barcode ?? "" }]);
        }
      }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [search]);
  const products = [...new Map(saved.filter(row => row.productMarketplace !== "ozon").map(row => [row.productId, row])).values()];
  const update = (id: string, fields: Partial<LabelRow>) => setRows(current => current.map(row => row.id === id ? { ...row, ...fields } : row));
  const rowsForPrint = rows.map(row => ({ ...row, seller: commonSeller ? rows[0].seller : row.seller }));
  const selectProduct = (row: LabelRow, id: string) => {
    const product = products.find(item => item.productId === id);
    if (!product) { update(row.id, { productId: "", sku: "", name: "", barcode: "" }); return; }
    const card = data?.cards.find(item => !item.archived && item.productId === id &&
      data.shops.some(shop => shop.id === item.storeId && shop.marketplace === "wildberries" && (!store || String(shop.id) === store)));
    const barcode = saved.find(item => item.productId === id && item.marketplace === "wildberries")?.barcode ??
      (card ? cardCodes(card.marketplaceData)[0] : "") ?? "";
    update(row.id, { productId: id, sku: product.sku, name: product.name, barcode });
  };
  function showPrint(repeat: boolean) {
    try { setError(""); printLabels(rowsForPrint, settings, repeat); } catch (reason) { setError((reason as Error).message); }
  }
  async function persist(codes: CodeEntry[]) {
    if (!codes.length) { setError("Выберите товар и заполните штрихкод."); return; }
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await workspaceRequest<{ inserted: number }>(endpoint, { method: "POST", body: JSON.stringify({ codes }) });
      setSaved((await workspaceRequest<{ rows: SavedCode[] }>(endpoint)).rows);
      setImported([]);
      setMessage(result.inserted ? "Штрихкоды сохранены в карточках. Добавлено: " + result.inserted + "." : "Эти штрихкоды уже сохранены.");
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function generate(row: LabelRow) {
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await workspaceRequest<{ barcode: string }>(endpoint + "/generate?storeId=" + encodeURIComponent(store),
        { method: "POST", body: JSON.stringify({ marketplace: "wildberries", productId: row.productId }) });
      update(row.id, { barcode: result.barcode });
      setMessage("Штрихкод ВБ получен. Его можно сохранить в карточке.");
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  async function previewImport(file?: File) {
    if (!file || !data?.canEdit || busy) return;
    setImported([]); setError(""); setMessage(""); setBusy(true);
    try {
      const [header, ...entries] = await readTabularFile(file) as string[][];
      if (!header || !headings.every((value, index) => header[index]?.trim().toLowerCase() === value.toLowerCase())) throw Error("Нужны столбцы «Артикул продавца», «Площадка» и «Штрихкод».");
      const codes: CodeEntry[] = [];
      for (const [index, row] of entries.entries()) {
        if (!row[2]?.trim()) continue;
        const marketplace = /^(вб|wildberries|wb)$/i.test(row[1]?.trim() ?? "") ? "wildberries" : null;
        const matches = products.filter(item => item.sku === row[0]?.trim() && (item.productMarketplace === "both" || item.productMarketplace === marketplace));
        const barcode = row[2].trim();
        if (!marketplace || matches.length !== 1 || !/^[A-Za-z0-9 .\-+$%/]{1,48}$/.test(barcode))
          throw Error("Строка " + (index + 2) + ". Проверьте артикул и штрихкод ВБ.");
        codes.push({ marketplace, productId: matches[0].productId, barcode });
      }
      if (!codes.length || codes.length > 1000) throw Error("Заполните от 1 до 1000 штрихкодов.");
      setImported(codes);
    } catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  function drop(event: DragEvent) {
    event.preventDefault(); setDragging(false); void previewImport(event.dataTransfer.files[0]);
  }
  const saveRows = (event: FormEvent) => {
    event.preventDefault();
    void persist(rows.filter(row => row.productId && row.barcode.trim()).map(({ productId, barcode }) => ({ productId, marketplace: "wildberries", barcode: barcode.trim() })));
  };
  return <div className="section-data-page">
    <header className="page-header"><h1>Штрихкоды товаров</h1><Link className="btn btn-outline" href="/products/catalog">К каталогу</Link></header>
    {error && <p role="alert" className="info-banner">{error}</p>}
    {message && <p role="status" className="info-banner">{message}</p>}
    <section className="card label-tools">
      <h2>Товары для печати</h2>
      <p className="card-sub">Для готового кода заполните поле «Штрихкод». Для нового выберите магазин и товар, затем нажмите «Сгенерировать штрихкод ВБ» и сохраните его в карточке.</p>
      <p className="card-sub">После этого укажите продавца и откройте предпросмотр. Для проверки без магазина нажмите «Заполнить пример».</p>
      <div className="header-actions">
        <label>Магазин ВБ для генерации <select value={store} onChange={event => setStore(event.target.value)}>
          <option value="">Выберите магазин</option>{data?.shops.filter(shop => shop.marketplace === "wildberries").map(shop => <option key={shop.id} value={shop.id}>{shop.name}</option>)}
        </select></label>
        <label><input type="checkbox" checked={commonSeller} onChange={event => setCommonSeller(event.target.checked)} /> Один продавец для всех этикеток</label>
        <button className="btn btn-outline" type="button" onClick={() => setRows([{ ...newRow(), barcode: "4601234567893", sku: "DEMO-07", name: "Органайзер для проводов", seller: "Учебный магазин" }])}>Заполнить пример</button>
        <button className="btn btn-outline" type="button" onClick={() => setRows([newRow()])}>Очистить</button>
      </div>
      <form onSubmit={saveRows}>
        {rows.map((row, index) => <fieldset key={row.id} className="label-entry"><legend>Товар {index + 1}</legend>
          <label>Карточка из каталога <select value={row.productId} onChange={event => selectProduct(row, event.target.value)}>
            <option value="">Заполнить вручную</option>{products.map(product => <option key={product.productId} value={product.productId}>{product.name} · {product.sku}</option>)}
          </select></label>
          <label>Штрихкод <input value={row.barcode} maxLength={48}
            onChange={event => update(row.id, { barcode: event.target.value })} /></label>
          <label>Артикул <input value={row.sku} maxLength={120} onChange={event => update(row.id, { sku: event.target.value })} /></label>
          <label>Наименование товара <input value={row.name} maxLength={160} onChange={event => update(row.id, { name: event.target.value })} /></label>
          {(!commonSeller || index === 0) && <label>Продавец <input value={row.seller} maxLength={80} onChange={event => update(row.id, { seller: event.target.value })} /></label>}
          <label>Цвет <input value={row.color} maxLength={40} onChange={event => update(row.id, { color: event.target.value })} /></label>
          <label>Размер <input value={row.size} maxLength={24} onChange={event => update(row.id, { size: event.target.value })} /></label>
          <label>Количество <input type="number" min={1} max={500} value={row.quantity || ""} onChange={event => update(row.id, { quantity: Number(event.target.value) })} /></label>
          <label>Дополнительный текст <input value={row.extra} maxLength={100} onChange={event => update(row.id, { extra: event.target.value })} /></label>
          <div className="header-actions">
            {data?.canEdit && row.productId && <button className="btn btn-outline" type="button" disabled={busy || !store}
              onClick={() => void generate(row)}>Сгенерировать штрихкод ВБ</button>}
            {rows.length > 1 && <button className="btn btn-outline" type="button" onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>Удалить строку</button>}
          </div>
        </fieldset>)}
        <div className="header-actions">
          <button className="btn btn-outline" type="button" disabled={rows.length >= 100} onClick={() => setRows(current => [...current, newRow()])}>Добавить товар</button>
          {data?.canEdit && <button className="btn btn-primary" type="submit" disabled={busy || !rows.some(row => row.productId && row.barcode)}>Сохранить штрихкоды в карточках</button>}
        </div>
      </form>
    </section>
    <section className="card label-tools">
      <h2>Настройки печати</h2>
      <div className="label-entry">
        <label>Формат <select value={settings.format} onChange={event => setSettings({ ...settings, format: event.target.value as LabelFormat })}><option value="CODE128">CODE 128</option><option value="EAN13">EAN-13</option><option value="CODE39">CODE 39</option></select></label>
        <label>Бумага <select value={settings.paper} onChange={event => setSettings({ ...settings, paper: event.target.value })}><option value="a4">А4</option><option value="thermal">Термоэтикетка</option></select></label>
        <label>Ширина, мм <input type="number" min={38} max={settings.paper === "a4" ? 200 : 210} step="0.1" value={settings.width || ""} onChange={event => setSettings({ ...settings, width: Number(event.target.value) })} /></label>
        <label>Высота, мм <input type="number" min={20} max={settings.paper === "a4" ? 287 : 297} step="0.1" value={settings.height || ""} onChange={event => setSettings({ ...settings, height: Number(event.target.value) })} /></label>
        <label>Размер шрифта <select value={settings.font} onChange={event => setSettings({ ...settings, font: Number(event.target.value) })}>{[6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16].map(size => <option key={size}>{size}</option>)}</select></label>
        <label>Текст <select value={settings.align} onChange={event => setSettings({ ...settings, align: event.target.value })}><option value="left">Слева</option><option value="center">По центру</option></select></label>
        <label>Штрихкод <select value={settings.position} onChange={event => setSettings({ ...settings, position: event.target.value })}><option value="top">Сверху</option><option value="bottom">Снизу</option><option value="left">Слева</option><option value="right">Справа</option></select></label>
      </div>
      <div className="header-actions"><button className="btn btn-outline" type="button" onClick={() => showPrint(false)}>Предпросмотр</button>
        <button className="btn btn-primary" type="button" onClick={() => showPrint(true)}>Получить этикетки</button></div>
    </section>
    <section className="card label-tools">
      <h2>Штрихкоды для фулфилмента</h2>
      <div className="header-actions">
        {data?.canEdit && <button className="btn btn-outline" type="button" onClick={() => downloadCostTemplate([
          headings, ...products.map(product => [product.sku, "ВБ", ""]),
        ], "Шаблон штрихкодов.xlsx")}>Скачать шаблон загрузки</button>}
      </div>
      {data?.canEdit && <label className={"label-file" + (dragging ? " is-dragging" : "")}
        onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}>
        Перетащите файл со штрихкодами ВБ или выберите XLSX или CSV
        <input type="file" accept=".xlsx,.csv" disabled={busy} onChange={event => { void previewImport(event.target.files?.[0]); event.target.value = ""; }} />
      </label>}
      {!!imported.length && <div className="header-actions"><span>Строк готовы к сохранению: {imported.length}</span>
        <button className="btn btn-primary" type="button" disabled={busy} onClick={() => void persist(imported)}>Сохранить штрихкоды из файла</button>
        <button className="btn btn-outline" type="button" onClick={() => setImported([])}>Отменить</button></div>}
    </section>
  </div>;
}
