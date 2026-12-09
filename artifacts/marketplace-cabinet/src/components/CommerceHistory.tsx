import { useEffect, useId, useState, type FormEvent } from 'react';
import { workspaceRequest } from '@/lib/collaboration-api';
import { formatSupportDate } from '@/lib/support-api';

type Value = { amount: number; basis?: string; from?: string | null; to?: string | null; markup?: number };
type HistoryEntry = { id: string; kind: 'cost' | 'minimum'; sku: string; scope: string; storeName?: string;
  before: Value | null; after: Value | null; createdAt: string; actor?: string };
type HistoryPage = { items: HistoryEntry[]; next: string | null };
const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });
const marketNames: Record<string, string> = { all: 'Общая', wb: 'ВБ', ozon: 'Ozon', avito: 'Авито' };
const dateLabel = (value?: string | null) => value ? value.split('-').reverse().join('.') : '—';

function PriceValue({ value }: { value: Value | null }) {
  return value ? <>{money.format(value.amount)}
    {(value.from || value.to) && <small> · {dateLabel(value.from)} — {dateLabel(value.to)}</small>}
    {value.markup !== undefined && <small> · прибыль {value.markup}%</small>}
  </> : <>—</>;
}

export default function CommerceHistory({ revision, store }: { revision: number; store?: { id: number; sku: string } }) {
  const heading = useId();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('');
  const [skuDraft, setSkuDraft] = useState('');
  const [sku, setSku] = useState('');
  const [cursor, setCursor] = useState<{ before: string; revision: number }>();
  const before = cursor?.revision === revision ? cursor.before : null;
  const [data, setData] = useState<HistoryPage>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(false);
  const storeId = store?.id, storeSku = store?.sku;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (kind) query.set('kind', kind);
    if (storeSku || sku) query.set('sku', storeSku || sku);
    if (before) query.set('before', before);
    const endpoint = storeId ? `/api/cogs/store-catalog/${storeId}/minimum/history` : '/api/commerce/history';
    setError('');
    setLoading(true);
    if (!before) setData(undefined);
    void workspaceRequest<HistoryPage>(endpoint + '?' + query, { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) setData(current => ({
          items: before ? [...new Map([...(current?.items ?? []), ...result.items].map(item => [item.id, item])).values()] : result.items,
          next: result.next,
        }));
      })
      .catch(failure => { if (!controller.signal.aborted) setError((failure as Error).message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, kind, sku, before, storeId, storeSku, revision, retry]);

  function filter(event: FormEvent) {
    event.preventDefault();
    setCursor(undefined);
    setSku(skuDraft.trim());
  }

  return <details className="card cost-history" aria-labelledby={heading} onToggle={event => {
    setOpen(event.currentTarget.open);
    if (!event.currentTarget.open) setCursor(undefined);
  }}>
    <summary id={heading}>{store ? 'История минимума этого магазина' : 'История изменений себестоимости и минимальных цен'}</summary>
    {open && <>
      <p className="card-sub">Здесь видны сохранённые изменения стоимости и внутренних минимумов, дата и автор.</p>
      {!store && <form className="cost-history-filters" onSubmit={filter}>
        <label>Вид записи<select className="input" aria-label="Вид записи" value={kind} onChange={event => { setCursor(undefined); setKind(event.target.value); }}>
          <option value="">Все изменения</option><option value="cost">Себестоимость</option><option value="minimum">Минимальная цена</option>
        </select></label>
        <label>Артикул продавца<input className="input" type="search" maxLength={250} value={skuDraft} onChange={event => setSkuDraft(event.target.value)} /></label>
        <button className="btn btn-outline" type="submit">Найти</button>
      </form>}
      {error && <p role="alert">{error} <button className="btn btn-outline" type="button" onClick={() => setRetry(value => value + 1)}>Повторить</button></p>}
      {!data && !error && <p role="status">Загружаем историю…</p>}
      {data && !data.items.length && <p className="card-sub">Сохранённых изменений по этим условиям пока нет.</p>}
      {!!data?.items.length && <div className="cost-table-wrap" tabIndex={0} role="region" aria-label="Таблица изменений">
        <table className="cost-table"><thead><tr><th scope="col">Когда и кто</th><th scope="col">Товар и область</th>
          <th scope="col">Было</th><th scope="col">Стало</th></tr></thead>
          <tbody>{data.items.map(entry => <tr key={entry.id}>
            <td>{formatSupportDate(entry.createdAt)}<br /><small>{entry.actor || 'Автор недоступен'}</small></td>
            <th scope="row">{entry.sku}<br /><small>{entry.kind === 'cost' ? 'Себестоимость' : 'Минимальная цена'}
              {' · '}{marketNames[entry.scope] ?? entry.scope}{entry.storeName ? ` · ${entry.storeName}` : ''}
              {(entry.after?.basis || entry.before?.basis) && <> · {entry.after?.basis || entry.before?.basis}</>}</small></th>
            <td><PriceValue value={entry.before} /></td><td><PriceValue value={entry.after} /></td>
          </tr>)}</tbody>
        </table>
      </div>}
      {data?.next && <button className="btn btn-outline" type="button" disabled={loading || !!error}
        onClick={() => setCursor({ before: data.next!, revision })}>Показать более ранние изменения</button>}
    </>}
  </details>;
}
