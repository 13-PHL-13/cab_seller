import SortableTable from '@/components/SortableTable';
import { useEffect, useState, type FormEvent } from 'react';
import { workspaceRequest } from '@/lib/collaboration-api';

type Store = { id: number; storeName: string };
type Draft = { id: string; createdAt: string; updatedAt: string; skuQuantity: number | null; itemQuantity: number | null };
type Item = { sku: string; title: string; quantity: number | null; article: string; size: string };
type Report = { drafts?: Draft[]; items?: Item[]; more?: boolean };
type Change = { action: 'create' } | { action: 'delete'; id: string } |
  { action: 'add'; id: string; sku: string; quantity: number } | { action: 'remove'; id: string; sku: string };

const date = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '—' : parsed.toLocaleString('ru-RU');
};

export function WbSupplyDrafts({ stores, canEdit }: { stores: Store[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const store = stores.length === 1 ? String(stores[0]!.id) : selected;
  const [draft, setDraft] = useState('');
  const [sku, setSku] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [report, setReport] = useState<{ key: string; data?: Report; error?: string }>();
  const storePath = '/api/marketplace/inventory/wb-drafts?storeId=' + store;
  const path = draft ? storePath + '&draftId=' + encodeURIComponent(draft) : storePath;
  const key = path + ':' + revision;
  useEffect(() => {
    if (!open || !store) return;
    const abort = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const response = await fetch(path, { credentials: 'same-origin', signal: abort.signal });
        const data = await response.json();
        if (abort.signal.aborted) return;
        if (response.status === 429) {
          const wait = Date.parse(data.retryAt) - Date.now();
          setReport({ key, error: 'Ожидаем разрешённое время запроса к ВБ.' });
          if (Number.isFinite(wait)) timer = window.setTimeout(load, Math.max(1000, Math.min(60_000, wait)));
          return;
        }
        if (!response.ok) throw new Error(data.error || 'Не удалось загрузить черновики.');
        setReport({ key, data });
      } catch (error) {
        if (!abort.signal.aborted) setReport({ key, error: error instanceof Error ? error.message : 'Не удалось загрузить черновики.' });
      }
    }
    void load();
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [key, open, path, store]);

  async function change(data: Change) {
    if (busy || !store || !canEdit) return;
    setBusy(true);
    setStatus('');
    try {
      const result = await workspaceRequest<{ id?: string }>(storePath, { method: 'POST', body: JSON.stringify(data) });
      if (data.action === 'create' && result.id) setDraft(result.id);
      if (data.action === 'delete') setDraft('');
      if (data.action === 'add') setSku('');
      setStatus({ create: 'Черновик создан в ВБ.', delete: 'Черновик удалён из ВБ.',
        add: 'ВБ принял товар в черновик.', remove: 'ВБ принял запрос на удаление товара.' }[data.action]);
      setRevision(current => current + 1);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Не удалось получить результат от ВБ.');
      setRevision(current => current + 1);
    } finally { setBusy(false); }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    if (!draft || !sku.trim() || Number(quantity) < 1 || Number(quantity) > 999999) return;
    void change({ action: 'add', id: draft, sku: sku.trim(), quantity: Number(quantity) });
  }

  if (!stores.length) return null;
  const current = report?.key === key ? report : undefined;
  return <details className="section-data-action" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Черновики поставок ВБ</summary>
    {open && <>
      <label>Магазин ВБ<select value={store} disabled={busy} onChange={event => {
        setSelected(event.target.value); setDraft(''); setStatus('');
      }}>
        {stores.length > 1 && <option value="">Выберите магазин</option>}
        {stores.map(item => <option key={item.id} value={item.id}>{item.storeName}</option>)}
      </select></label>
      {store && <>
        {draft && <div className="toolbar">
          <button type="button" className="btn btn-outline" disabled={busy} onClick={() => { setDraft(''); setStatus(''); }}>К списку черновиков</button>
          {canEdit && <button type="button" className="btn btn-outline" disabled={busy} onClick={() => {
            if (window.confirm('Удалить этот черновик поставки из ВБ?')) void change({ action: 'delete', id: draft });
          }}>Удалить черновик</button>}
        </div>}
        {!current && <p role="status">Загружаем данные ВБ…</p>}
        {current?.error && <p role="status">{current.error}</p>}
        {status && <p role="status">{status}</p>}
        {current?.data?.drafts?.length === 0 && <p>Черновиков пока нет.</p>}
        {current?.data?.drafts?.map(item => <div className="section-data-action" key={item.id}>
          <p>Создан {date(item.createdAt)} · {item.skuQuantity ?? '—'} SKU · {item.itemQuantity ?? '—'} шт.</p>
          <button className="btn btn-card-action" type="button" disabled={busy}
            onClick={() => { setDraft(item.id); setStatus(''); }}>Открыть черновик</button>
        </div>)}
        {current?.data?.more && <p className="card-sub">Показаны 100 недавно обновлённых черновиков.</p>}
        {!draft && current?.data && canEdit && <button className="btn btn-card-action" type="button" disabled={busy}
          onClick={() => void change({ action: 'create' })}>Создать пустой черновик в ВБ</button>}
        {current?.data?.items?.length === 0 && <p>В черновике пока нет товаров.</p>}
        {!!current?.data?.items?.length && <SortableTable label="Товары в черновике ВБ" rows={current.data.items}
          rowKey={item => item.sku} columns={[
            { key: 'title', title: 'Товар', value: item => item.title || item.article },
            { key: 'article', title: 'Артикул', value: item => item.article },
            { key: 'size', title: 'Размер', value: item => item.size },
            { key: 'sku', title: 'SKU', value: item => item.sku },
            { key: 'quantity', title: 'Штук', value: item => item.quantity, numeric: true },
            ...(canEdit ? [{ key: 'action', title: 'Действие', value: () => null, sortable: false, render: (item: Item) =>
              <button type="button" className="btn btn-outline" disabled={busy} onClick={() => {
                if (window.confirm('Удалить SKU ' + item.sku + ' из черновика ВБ?')) void change({ action: 'remove', id: draft, sku: item.sku });
              }}>Удалить товар</button> }] : []),
          ]} />}
        {draft && current?.data && canEdit && <form className="section-data-action" onSubmit={add}>
          <div className="form-grid">
            <label>SKU товара (штрихкод ВБ)<input value={sku} onChange={event => setSku(event.target.value)} maxLength={150} required disabled={busy} /></label>
            <label>Количество, шт.<input type="number" value={quantity} onChange={event => setQuantity(event.target.value)}
              min={1} max={999999} step={1} required disabled={busy} /></label>
          </div>
          <button type="submit" className="btn btn-card-action" disabled={busy}>Добавить товар в черновик</button>
        </form>}
      </>}
    </>}
  </details>;
}
