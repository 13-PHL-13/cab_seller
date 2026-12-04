import { useEffect, useState } from 'react';
import SortableTable from '@/components/SortableTable';
import { workspaceRequest } from '@/lib/collaboration-api';

type Product = { id: string; title?: string; sellerSku?: string };
type ClusterReport = { bids?: { phrase: string; amount: number; currency: string }[] | null; minus?: string[] | null;
  bidsStatus?: number | null; minusStatus?: number | null; canBid?: boolean; detail?: string; sync?: { stale: boolean; state: string } };

export default function WbClusterSettings({ storeId, campaignId, products, editable }: {
  storeId: number; campaignId: string; products: Product[]; editable: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState('');
  const productId = products.some(product => product.id === selection) ? selection : products[0]?.id ?? '';
  const path = '/api/marketplace/promotion/wb-clusters/' + encodeURIComponent(campaignId) + '?' +
    new URLSearchParams({ storeId: String(storeId), sku: productId });
  return <details onToggle={event => setOpen(event.currentTarget.open)} className="section-data-action">
    <summary>Поисковые кластеры, ставки и минус-фразы ВБ</summary>
    {open && productId && <>
      <label>Товар кампании<select value={productId} onChange={event => setSelection(event.target.value)}>
        {products.map(product => <option value={product.id} key={product.id}>{product.title || product.sellerSku || product.id}</option>)}
      </select></label>
      <ClusterProduct key={path} path={path} editable={editable} />
    </>}
  </details>;
}

function ClusterProduct({ path, editable }: { path: string; editable: boolean }) {
  const [report, setReport] = useState<ClusterReport>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [editing, setEditing] = useState<'bid' | 'minus'>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const result = await workspaceRequest<ClusterReport>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setReport(result);
        if ((!result.sync && result.detail) || (result.sync?.stale && result.sync.state !== 'blocked')) timer = window.setTimeout(load, 30_000);
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'Не удалось получить настройки ВБ.');
      }
    };
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path, revision]);

  async function save(form: HTMLFormElement) {
    if (!editing || !report?.sync || report.sync.stale) return;
    const fields = new FormData(form);
    const input = editing === 'minus'
      ? { phrases: String(fields.get('phrases') ?? '').split(/\r?\n/).map(value => value.trim()).filter(Boolean), previous: report.minus }
      : { phrase: fields.get('phrase'), amount: fields.get('amount') };
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      const result = await workspaceRequest<{ accepted?: boolean; detail?: string }>(path, {
        method: 'PUT', body: JSON.stringify({ command: editing, confirmed: fields.has('confirmed'), ...input }),
      });
      if (!result.accepted) throw new Error(result.detail ?? 'ВБ не подтвердил изменение.');
      setEditing(undefined);
      setReport(undefined);
      setRevision(value => value + 1);
      setFeedback('ВБ принял изменение. Обновляем данные.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Не удалось сохранить настройки ВБ.');
      setRevision(value => value + 1);
    } finally { setBusy(false); }
  }

  const canEdit = editable && report?.sync && !report.sync.stale;
  return <div className="section-data-action">
    {!report && !error && <p role="status">Загружаем настройки ВБ…</p>}
    {report?.detail && <p role="status">{report.detail}</p>}
    {report?.sync?.stale && <p className="card-sub">Показаны настройки по последней выгрузке.</p>}
    <h4>Ставки по кластерам</h4>
    {report?.bidsStatus && <p>ВБ отклонил запрос ставок (HTTP {report.bidsStatus}).</p>}
    {report?.bids?.length === 0 && <p>Настроенных ставок по кластерам нет.</p>}
    {!!report?.bids?.length && <SortableTable label="Ставки по поисковым кластерам" rows={report.bids} rowKey={row => row.phrase} columns={[
      { key: 'phrase', title: 'Кластер', value: row => row.phrase },
      { key: 'amount', title: 'Ставка', numeric: true, value: row => row.amount, render: row => row.amount.toLocaleString('ru-RU') + ' ' + row.currency },
    ]} />}
    {canEdit && report.canBid && report.bids && <button type="button" className="btn btn-outline" onClick={() => setEditing('bid')}>Изменить ставку кластера</button>}
    <h4>Минус-фразы</h4>
    {report?.minusStatus && <p>ВБ отклонил запрос минус-фраз (HTTP {report.minusStatus}).</p>}
    {report?.minus?.length === 0 && <p>Исключённых фраз нет.</p>}
    {!!report?.minus?.length && <ul>{report.minus.map(phrase => <li key={phrase}>{phrase}</li>)}</ul>}
    {canEdit && report.minus && <button type="button" className="btn btn-outline" onClick={() => setEditing('minus')}>Изменить минус-фразы</button>}
    {editing && <form key={editing} className="section-data-action" onSubmit={event => { event.preventDefault(); void save(event.currentTarget); }}>
      {editing === 'minus' ? <label>Полный список исключений, по одному в строке
        <textarea name="phrases" rows={5} defaultValue={report?.minus?.join('\n')} />
      </label> : <>
        <label>Название кластера<input name="phrase" required maxLength={200} /></label>
        <label>Новая ставка в валюте магазина<input name="amount" type="number" required min="0.01" step="0.01" /></label>
      </>}
      <label><input type="checkbox" name="confirmed" required /> {editing === 'minus'
        ? 'Заменить список в ВБ. Пустой список удалит все исключения для этого товара.'
        : 'Отправить новую ставку кластера в ВБ.'}</label>
      <div className="header-actions">
        <button type="submit" className="btn btn-primary" disabled={busy || !canEdit}>Отправить в ВБ</button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setEditing(undefined)}>Отмена</button>
      </div>
    </form>}
    {error && <p role="alert">{error}</p>}
    {feedback && <p role="status">{feedback}</p>}
  </div>;
}
