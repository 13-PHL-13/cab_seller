import SortableTable from '@/components/SortableTable';
import { useState } from "react";
import { previewCardChanges, sendCardChanges, type StoreCatalog } from "@/lib/cogs-api";
import "./section-data.css";

type Target = { storeId: number; sellerSku: string; label: string; key: string };
type Preview = Awaited<ReturnType<typeof previewCardChanges>>;
type Result = { target: Target; preview?: Preview; message?: string; sent?: boolean };

export default function UpdateMarketplaceCards({ productId, catalog }: { productId: string; catalog: StoreCatalog }) {
  const [checked, setChecked] = useState<string[]>([]);
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState(false);
  const shops = new Map(catalog.shops.map(shop => [shop.id, shop]));
  const targets = catalog.cards.filter(card => card.productId === productId && !card.archived).flatMap(card => {
    const shop = shops.get(card.storeId);
    return shop ? [{ storeId: card.storeId, sellerSku: card.sellerSku,
      label: `${shop.marketplace === "ozon" ? "Ozon" : "ВБ"} · ${shop.name} · ${card.sellerSku}`, key: `${card.storeId}:${card.sellerSku}` }] : [];
  });
  if (!targets.length) return null;

  async function preview() {
    setBusy(true);
    try {
      const rows = await Promise.all(targets.filter(target => checked.includes(target.key)).map(async (target): Promise<Result> => {
        try { return { target, preview: await previewCardChanges(productId, target) }; }
        catch (error) { return { target, message: error instanceof Error ? error.message : "Предпросмотр недоступен." }; }
      }));
      setResults(rows);
    } finally { setBusy(false); }
  }
  async function send() {
    setBusy(true);
    try {
      for (const row of results) {
        if (row.sent || !row.preview?.fields.length) continue;
        let next: Result;
        try { next = { ...row, sent: true, message: (await sendCardChanges(productId, row.target, row.preview.fingerprint)).message }; }
        catch (error) { next = { ...row, preview: undefined, message: error instanceof Error ? error.message : "Проверьте статус в кабинете." }; }
        setResults(current => current.map(item => item.target.key === row.target.key ? next : item));
      }
    } finally { setBusy(false); }
  }

  return <details className="section-data-action">
    <summary>Обновить опубликованные карточки</summary>
    <p>Изменения берутся из сохранённого товара. ВБ принимает название, бренд и описание. Для Ozon доступно описание.</p>
    <fieldset disabled={busy}>
      <legend>Карточки для обновления</legend>
      {targets.map(target => <label className="catalog-store-card" key={target.key}>
        <input type="checkbox" checked={checked.includes(target.key)} onChange={event => {
          const selected = event.target.checked;
          setChecked(current => selected ? [...current, target.key] : current.filter(key => key !== target.key));
          setResults([]);
        }} />{target.label}
      </label>)}
    </fieldset>
    <div className="header-actions">
      <button type="button" className="btn btn-outline" disabled={busy || checked.length === 0} onClick={() => void preview()}>Предпросмотр изменений</button>
      {results.some(row => !row.sent && row.preview?.fields.length) &&
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>Отправить изменения</button>}
    </div>
    {busy && <p role="status">Обрабатываем карточки…</p>}
    {results.map(row => <div className="section-data-action" key={row.target.key}>
      <h3>{row.target.label}</h3>
      {row.message && <p role="status">{row.message}</p>}
      {row.preview?.fields.length === 0 && <p>В поддерживаемых полях изменений нет.</p>}
      {!!row.preview?.fields.length && <SortableTable label="Изменения карточки" rows={row.preview.fields}
        rowKey={item => item.field} columns={[
          { key: "field", title: "Поле", value: item => item.field },
          { key: "before", title: "Было", value: item => item.before, render: item => item.before || "Пусто" },
          { key: "after", title: "Станет", value: item => item.after },
        ]} />}
    </div>)}
  </details>;
}
