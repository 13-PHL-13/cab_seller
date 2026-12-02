import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { useCollaboration } from '@/components/CollaborationProvider';
import { workspaceRequest } from '@/lib/collaboration-api';
import { getMarketplaceStores, type MarketplaceStore } from '@/lib/marketplace-api';

const reports = [
  { id: 'rating', label: 'Рейтинги Ozon', platform: 'ozon' },
  { id: 'history', label: 'История рейтингов Ozon', platform: 'ozon', period: true },
  { id: 'index', label: 'Индекс ошибок FBS и rFBS', platform: 'ozon' },
  { id: 'postings', label: 'Отправления с ошибками', platform: 'ozon', period: true },
  { id: 'measurements', label: 'Замеры ВБ', platform: 'wildberries', period: true },
  { id: 'penalties', label: 'Надбавки за габариты ВБ', platform: 'wildberries', period: true },
  { id: 'blocked', label: 'Заблокированные товары ВБ', platform: 'wildberries' },
] as const;

type Row = {
  id: string; title: string; date?: string; detail?: string; value?: number;
  previous?: number; unit?: string; charge?: number; reversal?: number; currency?: string; photos?: string[]; sellerSku?: string;
  dimensions?: { length: number; width: number; height: number };
};
type Result = { from: string; to: string; shops: {
  id: number; name: string; rows?: Row[]; truncated?: boolean; error?: string; waiting?: boolean;
  sync?: { stale: boolean; updatedAt: string | null; state: string };
}[] };

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' });
}

function CorrectDimensions({ storeId, row }: { storeId: number; row: Row }) {
  const [preview, setPreview] = useState<{ fingerprint: string; fields: { before: string; after: string }[] }>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  async function apply(send: boolean) {
    if (busy || sent || (send && !preview?.fields.length)) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await workspaceRequest<{ fingerprint: string; fields: { before: string; after: string }[]; message?: string }>(
        '/api/marketplace/quality/dimensions?storeId=' + storeId, { method: 'POST', body: JSON.stringify({
          id: row.id, dimensions: row.dimensions, ...(send ? { fingerprint: preview!.fingerprint } : {}),
        }) });
      if (send) { setSent(true); setMessage(result.message || 'Запрос принят ВБ.'); }
      else setPreview(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Не удалось подтвердить габариты.');
      setPreview(undefined);
    } finally { setBusy(false); }
  }
  return <div className="section-data-action">
    {!preview && !sent && <button type="button" className="btn btn-card-action" disabled={busy} onClick={() => void apply(false)}>
      Сравнить габариты с карточкой ВБ
    </button>}
    {preview && !preview.fields.length && <p>Габариты в карточке совпадают с замером.</p>}
    {preview?.fields.map(field => <p key={field.before}>В карточке {field.before} → по замеру <strong>{field.after}</strong></p>)}
    {!!preview?.fields.length && !sent && <div className="toolbar">
      <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setPreview(undefined)}>Отмена</button>
      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void apply(true)}>Отправить габариты в ВБ</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </div>;
}

function QualityReport({ source, store }: { source: typeof reports[number]; store: string }) {
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(30);
  const { canCreate, createTask, workspace } = useCollaboration();
  const member = workspace?.members.find(item => item.userId === workspace.currentUserId);
  const elevated = workspace?.role === 'owner' || workspace?.role === 'admin';
  const canOpenProduct = elevated || member?.sections.includes('products');
  useEffect(() => {
    const abort = new AbortController();
    let retry: number | undefined;
    const params = new URLSearchParams({ source: source.id, ...(store ? { storeId: store } : {}) });
    async function load() {
      try {
        const response = await workspaceRequest<Result>('/api/marketplace/quality?' + params, { signal: abort.signal });
        if (abort.signal.aborted) return;
        setResult(response);
        setError('');
        if (response.shops.some(shop => shop.waiting || (shop.sync?.stale && shop.sync.state !== 'blocked'))) {
          retry = window.setTimeout(load, 30_000);
        }
      } catch (failure) {
        if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : 'Не удалось загрузить отчёт.');
      }
    }
    void load();
    return () => { abort.abort(); window.clearTimeout(retry); };
  }, [source, store]);

  const displayMoney = (value: number, currency?: string) => number.format(value) + (currency === 'RUB' || currency === 'RUR' ? ' ₽' : currency ? ' ' + currency : '');
  return <section className="card" aria-label={source.label}>
    <h2>{source.label}</h2>
    {result && 'period' in source && <p className="card-sub">{formatDate(result.from)} — {formatDate(result.to)}</p>}
    {!result && !error && <p role="status">Загружаем отчёт…</p>}
    {error && <p role="status">{error}</p>}
    {result?.shops.length === 0 && <p>Подключите магазин {source.platform === 'ozon' ? 'Ozon' : 'ВБ'}, чтобы увидеть отчёт.</p>}
    {result?.shops.map(shop => <div key={shop.id} className="section-data-action">
      <h3>{shop.name}</h3>
      {shop.error && <p role="status">{shop.error}</p>}
      {shop.sync?.stale && shop.sync.updatedAt && <p className="card-sub">Последняя загрузка {new Date(shop.sync.updatedAt).toLocaleString('ru-RU')}</p>}
      {shop.rows?.length === 0 && <p>В отчёте нет записей.</p>}
      {!!shop.rows?.length && <div style={{ overflowX: 'auto' }}><table>
        <thead><tr><th scope="col">Показатель или запись</th><th scope="col">Дата</th><th scope="col">Значение</th><th scope="col">Подробности</th></tr></thead>
        <tbody>{shop.rows.slice(0, limit).map((row, index) => <tr key={row.id + ':' + index}>
          <td>{row.title}</td><td>{row.date ? formatDate(row.date) : '—'}</td>
          <td>{row.value !== undefined ? number.format(row.value) + (row.unit ? ' ' + row.unit : '') : '—'}</td>
          <td>{row.detail}
            {row.previous !== undefined && <div>Предыдущее значение {number.format(row.previous)}{row.unit && ' ' + row.unit}</div>}
            {row.charge !== undefined && <div>Начислено {displayMoney(row.charge, row.currency)}</div>}
            {!!row.reversal && <div>Сторно {displayMoney(row.reversal, row.currency)}</div>}
            {row.photos?.map((url, index) => <div key={url}><a href={url} target="_blank" rel="noreferrer">Фото замера {index + 1}</a></div>)}
            {row.sellerSku && <div>Артикул {row.sellerSku}</div>}
            {row.sellerSku && canOpenProduct && <Link className="btn btn-card-action" href={'/products?' + new URLSearchParams({
              store: String(shop.id), article: row.sellerSku, return: 'quality',
            })}>Открыть товар</Link>}
            {row.dimensions && (elevated || member?.canEditCogs) && <CorrectDimensions
              key={row.id + ':' + JSON.stringify(row.dimensions)} storeId={shop.id} row={row} />}
            {source.platform === 'wildberries' && canCreate && <button type="button" className="btn btn-outline"
              onClick={() => createTask({ section: source.label, stores: 'ВБ · ' + shop.name, period: row.date ? formatDate(row.date) : '',
                storeIds: [String(shop.id)], reference: [row.title, row.sellerSku, row.detail].filter(Boolean).join(' · ') })}>Поручить</button>}
          </td>
        </tr>)}</tbody>
      </table></div>}
      {shop.truncated && <p className="card-sub">Площадка передала первую страницу. Полный отчёт доступен в кабинете продавца.</p>}
    </div>)}
    {result?.shops.some(shop => (shop.rows?.length ?? 0) > limit)
      && <button type="button" className="btn btn-card-action" onClick={() => setLimit(current => current + 30)}>Показать ещё</button>}
  </section>;
}

export default function Quality() {
  const query = new URLSearchParams(useSearch());
  const [store, setStore] = useState(() => query.get('store') ?? localStorage.getItem('navigator-active-store-id') ?? '');
  const [selected, setSelected] = useState(() => query.get('source') ?? undefined);
  const sourceParam = query.get('source');
  useEffect(() => { if (sourceParam) setSelected(sourceParam); }, [sourceParam]);
  const [stores, setStores] = useState<MarketplaceStore[]>([]);
  useEffect(() => { void getMarketplaceStores().then(result => setStores(result.stores)).catch(() => undefined); }, []);
  const activeStore = stores.find(item => String(item.id) === store);
  const options = reports.filter(report => !activeStore || report.platform === activeStore.marketplace);
  const source = options.find(report => report.id === selected) ?? options[0]!;
  return <>
    <div className="page-header"><h1>Качество и штрафы</h1></div>
    <div className="card">
      <div className="form-grid">
        <label>Магазин<select value={store} onChange={event => setStore(event.target.value)}>
          <option value="">Все магазины</option>
          {stores.map(item => <option key={item.id} value={String(item.id)}>{item.marketplace === 'ozon' ? 'Ozon' : 'ВБ'} · {item.storeName}</option>)}
        </select></label>
        <label>Отчёт<select value={source.id} onChange={event => setSelected(event.target.value)}>
          {options.map(report => <option key={report.id} value={report.id}>{report.label}</option>)}
        </select></label>
      </div>
    </div>
    <QualityReport key={source.id + ':' + store} source={source} store={store} />
  </>;
}
