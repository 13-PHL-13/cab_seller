import SortableTable, { type SortColumn } from '@/components/SortableTable';
import DataNotice from '@/components/DataNotice';
import ReportRefreshError from '@/components/ReportRefreshError';
import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useCollaboration } from '@/components/CollaborationProvider';
import SourceTask, { taskSourceKey, useSourceTaskLinks } from '@/components/SourceTask';
import { workspaceRequest } from '@/lib/collaboration-api';
import { getMarketplaceStores, type MarketplaceStore } from '@/lib/marketplace-api';
import { useSavedReport } from '@/lib/use-saved-report';
import { sumAmounts } from '@/lib/finance-overview';

const reports = [
  { id: 'rating', label: 'Рейтинги Ozon', platform: 'ozon' },
  { id: 'history', label: 'История рейтингов Ozon', platform: 'ozon', period: true },
  { id: 'index', label: 'Индекс ошибок FBS и rFBS', platform: 'ozon' },
  { id: 'postings', label: 'Отправления с ошибками', platform: 'ozon', period: true },
  { id: 'measurements', label: 'Замеры ВБ', platform: 'wildberries', period: true },
  { id: 'penalties', label: 'Надбавки за габариты ВБ', platform: 'wildberries', period: true },
  { id: 'deductions', label: 'Подмены и неверные вложения ВБ', platform: 'wildberries', period: true },
  { id: 'antifraud', label: 'Самовыкупы ВБ', platform: 'wildberries', period: true },
  { id: 'labeling', label: 'Нарушения маркировки ВБ', platform: 'wildberries', period: true },
  { id: 'blocked', label: 'Заблокированные товары ВБ', platform: 'wildberries' },
] as const;

type Row = {
  id: string; title: string; date?: string; detail?: string; value?: number;
  previous?: number; unit?: string; charge?: number; reversal?: number; currency?: string; photos?: string[]; sellerSku?: string;
  productId?: string; rowId?: string; reason?: string; orderAmount?: number;
  accrual?: { date: string; id: string } | null;
  dimensions?: { length: number; width: number; height: number };
};
type Result = { from: string; to: string; shops: {
  id: number; name: string; rows?: Row[]; truncated?: boolean; error?: string; waiting?: boolean;
  sync?: { stale: boolean; updatedAt: string | null; state: string };
}[] };
const qualityWaiting = (report: Result) =>
  report.shops.some(shop => shop.waiting || (shop.sync?.stale && shop.sync.state !== 'blocked'));

function repeatedReasons(rows: Row[]) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const reason = row.reason?.trim() || row.detail?.trim() || row.title.trim();
    const key = JSON.stringify([reason, row.productId || row.id || row.sellerSku || "", row.currency ?? ""]);
    const group = groups.get(key) ?? [];
    if (row.rowId && group.some(item => item.rowId === row.rowId)) continue;
    group.push(row);
    groups.set(key, group);
  }
  return [...groups].filter(([, entries]) => entries.length > 1).sort((a, b) => b[1].length - a[1].length);
}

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

function QualityReport({ source, store, preview }: { source: typeof reports[number]; store: string; preview?: string }) {
  const report = useSavedReport<Result>('/api/marketplace/quality?' + new URLSearchParams({
    source: source.id, ...(store ? { storeId: store } : {}),
  }), qualityWaiting);
  const result = report?.data;
  const [limit, setLimit] = useState(30);
  const { workspace } = useCollaboration();
  const member = workspace?.members.find(item => item.userId === workspace.currentUserId);
  const elevated = workspace?.role === 'owner' || workspace?.role === 'admin';
  const canOpenProduct = elevated || member?.sections.includes('products');
  const canOpenOrders = elevated || member?.sections.includes('analytics');
  const canOpenAccruals = elevated || member?.canSeeFinance && member.sections.includes('finance');
  const displayMoney = (value: number, currency?: string) => number.format(value) + (currency === 'RUB' || currency === 'RUR' ? ' ₽' : currency ? ' ' + currency : '');
  const violations = ['postings', 'penalties', 'blocked', 'deductions', 'antifraud', 'labeling'].includes(source.id);
  const selectedRecord = new URLSearchParams(useSearch()).get('record');
  const keyOf = (shop: number, row: Row) => taskSourceKey('quality', shop, [source.id, row.id, row.date].join(':'));
  const taskLinks = useSourceTaskLinks(preview ? [] : (result?.shops ?? []).flatMap(shop =>
    (shop.rows ?? []).filter(row => row.id).slice(0, limit).map(row => keyOf(shop.id, row))));
  return <section className="card" aria-label={source.label}>
    <h2>{source.label}</h2>
    {source.id === 'index' && <p className="card-sub">Ozon рассчитывает индекс в процентах за 14 завершённых дней.
      {' '}<a href="https://docs.ozon.ru/global/rating/error-index-fbs-rfbs/" target="_blank" rel="noreferrer">Правила расчёта Ozon →</a></p>}
    {source.id === 'antifraud' && <p className="card-sub">Отчёт содержит неделю, в которую попала последняя дата запроса. В строках указаны её фактические границы.</p>}
    {source.platform === 'wildberries' && violations && source.id !== 'blocked' && <p className="card-sub">
      Строки объясняют удержания ВБ. В финансовом результате сумма учитывается по отчёту реализации.
    </p>}
    {result && 'period' in source && <p className="card-sub">{formatDate(result.from)} — {formatDate(result.to)}</p>}
    {!report && <DataNotice state="loading" />}
    <ReportRefreshError report={report} />
    {result?.shops.length === 0 && (store
      ? <DataNotice state="filtered" text="Для выбранного магазина этот отчёт недоступен." />
      : <DataNotice state="disconnected" text={'Подключите магазин ' + (source.platform === 'ozon' ? 'Ozon' : 'ВБ') + ', чтобы увидеть отчёт.'} />)}
    {result?.shops.map(shop => <div key={shop.id} className="section-data-action">
      <h3>{source.platform === 'ozon' ? 'Ozon' : 'ВБ'} · {shop.name}</h3>
      {shop.error && <p role="status">{shop.error}</p>}
      {shop.sync?.updatedAt && <p className="card-sub">Последняя загрузка {new Date(shop.sync.updatedAt)
        .toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК{shop.sync.stale && ' · Сохранённая выгрузка'}</p>}
      {violations && shop.rows && (shop.rows.length > 0 || !shop.error && !shop.waiting && !shop.sync?.stale && !shop.truncated && !report?.error) &&
        <p className="card-sub"><strong>Записей с нарушениями · {number.format(shop.rows.length)}</strong>
          {shop.truncated && ' на загруженной странице'}</p>}
      {!preview && (violations || source.id === 'measurements') && shop.rows && repeatedReasons(shop.rows).length > 0 && <details>
        <summary>Повторяющиеся записи по причинам и артикулам</summary>
        {shop.truncated && <p className="card-sub">Группы охватывают загруженную часть отчёта.</p>}
        {repeatedReasons(shop.rows).map(([key, rows]) => {
          const first = rows[0];
          const charges = rows.flatMap(item => item.charge == null ? [] : [item.charge]);
          const reversals = rows.flatMap(item => item.reversal == null ? [] : [item.reversal]);
          return <details key={key} className="section-data-action">
            <summary>{first.reason?.trim() || first.detail?.trim() || first.title} · {first.sellerSku || 'Артикул ВБ ' + (first.productId || first.id)} · {rows.length} записей</summary>
            {Boolean(charges.length || reversals.length) && <p>
              {charges.length > 0 && "Начислено " + displayMoney(sumAmounts(charges), first.currency)}
              {reversals.length > 0 && " · Сторно " + displayMoney(sumAmounts(reversals), first.currency)}
            </p>}
            <ul>{rows.map((row, index) => <li key={row.id + ':' + index}>
              {row.title}{row.date && ' · ' + formatDate(row.date)}
              {row.photos?.map((url, photo) => <div key={photo}><a href={url} target="_blank" rel="noreferrer">Фото замера {photo + 1}</a></div>)}
              {source.platform === 'wildberries' && canOpenProduct && (row.productId || row.sellerSku) && <Link className="btn btn-outline btn-sm"
                href={'/products/catalog?' + new URLSearchParams({ store: String(shop.id), ...(row.productId ? { wbCard: row.productId } : { article: row.sellerSku! }) })}>Открыть товар</Link>}
              {source.id === 'postings' && canOpenOrders && result && row.id && <Link className="btn btn-outline btn-sm"
                href={'/sales/report/orders?' + new URLSearchParams({ store: String(shop.id), platform: 'ozon', from: result.from, to: result.to, posting: row.id })}>Открыть отправление</Link>}
            </li>)}</ul>
          </details>;
        })}
      </details>}
      {shop.rows?.length === 0 && !shop.error && !report?.error && (
        shop.sync?.state === 'blocked' ? <DataNotice state="unavailable" text="Обновление отчёта остановлено. Проверьте подключение магазина." />
          : shop.waiting || shop.sync?.stale || shop.truncated ? <DataNotice state="partial"
            text={shop.sync?.updatedAt ? 'В сохранённой выгрузке записей не было.' : 'Ждём подтверждённую выгрузку.'} />
          : <DataNotice state="empty" text="В отчёте нет записей." />)}
      {!!shop.rows?.length && (preview ? <ul>{shop.rows.slice(0, 3).map((row, index) =>
        <li key={row.id + ':' + index}>{row.title}{row.value !== undefined && ' · ' + number.format(row.value) + (row.unit ? ' ' + row.unit : '')}</li>)}</ul>
        : <SortableTable label={source.label + ' · ' + shop.name} rows={selectedRecord
          ? [...shop.rows].sort((a, b) => Number(b.id === selectedRecord) - Number(a.id === selectedRecord)) : shop.rows} limit={limit} sticky
          rowKey={row => (row.rowId || row.id) + ':' + shop.rows!.indexOf(row)} columns={([
            { key: 'title', title: 'Показатель или запись', value: row => row.title },
            { key: 'date', title: 'Дата', value: row => row.date, render: row => row.date ? formatDate(row.date) : '—' },
            { key: 'value', title: 'Значение', value: row => row.value, numeric: true, render: row => row.value === undefined ? '—' : number.format(row.value) + (row.unit ? ' ' + row.unit :
              source.platform === 'ozon' && source.id !== 'postings' ? ' · исходное значение API, шкала не указана' : '') },
            { key: 'previous', title: 'Предыдущее значение', value: row => row.previous, numeric: true, render: row => row.previous === undefined ? '—' : number.format(row.previous) + (row.unit ? ' ' + row.unit : '') },
            { key: 'charge', title: 'Начислено', value: row => row.charge, numeric: true, render: row => row.charge === undefined ? '—' : displayMoney(row.charge, row.currency) },
            { key: 'order-amount', title: 'Сумма заказа', value: row => row.orderAmount, numeric: true, render: row => row.orderAmount === undefined ? '—' : displayMoney(row.orderAmount, row.currency) },
            { key: 'reversal', title: 'Сторно', value: row => row.reversal, numeric: true, render: row => row.reversal === undefined ? '—' : displayMoney(row.reversal, row.currency) },
            { key: 'sku', title: 'Артикул', value: row => row.sellerSku },
            { key: 'detail', title: 'Подробности', value: row => row.detail, render: row => <>{row.detail}
            {row.photos?.map((url, index) => <div key={url}><a href={url} target="_blank" rel="noreferrer">Фото замера {index + 1}</a></div>)}
            {canOpenAccruals && result && row.accrual && <Link className="btn btn-card-action"
              href={'/finance?' + new URLSearchParams({ section: 'accruals', platform: 'wildberries', store: String(shop.id),
                from: result.from, to: result.to, date: row.accrual.date, operation: row.accrual.id })}>Открыть начисление ВБ</Link>}
            {canOpenAccruals && ['deductions', 'antifraud', 'labeling'].includes(source.id) && !row.accrual &&
              <p className="card-sub">Связь с конкретной финансовой операцией пока не подтверждена.</p>}
            {source.platform === 'wildberries' && canOpenProduct &&
              (/^[1-9]\d*$/.test(row.id) || row.sellerSku) && <Link className="btn btn-card-action"
                href={'/products/catalog?' + new URLSearchParams({
                  store: String(shop.id), quality: source.id,
                  ...(/^[1-9]\d*$/.test(row.id) ? { wbCard: row.id } : { article: row.sellerSku! }),
                })}>Открыть товар</Link>}
            {source.id === 'postings' && canOpenOrders && row.id && result && <Link className="btn btn-card-action"
              href={'/sales/report/orders?' + new URLSearchParams({
                store: String(shop.id), platform: 'ozon', from: result.from, to: result.to, posting: row.id,
              })}>Открыть отправление</Link>}
            {row.dimensions && (elevated || member?.canEditCogs) && <CorrectDimensions
              key={row.id + ':' + JSON.stringify(row.dimensions)} storeId={shop.id} row={row} />}
            {(source.platform === 'wildberries' || violations) && <SourceTask links={taskLinks} context={{
              sectionId: 'quality', section: source.label + ' · ' + row.title,
              stores: (source.platform === 'wildberries' ? 'ВБ' : 'Ozon') + ' · ' + shop.name, period: row.date ? formatDate(row.date) : '',
              storeIds: [String(shop.id)], ...(row.id && { sourceKey: keyOf(shop.id, row) }),
              reference: '/quality?' + new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(window.location.search)),
                store: String(shop.id), ...(row.id ? { record: row.id } : {}) }),
            }} />}
            </> },
          ] satisfies SortColumn<Row>[]).filter(column => column.key === 'title' || column.key === 'detail' || shop.rows!.some(row => column.value(row) != null))}
        />)}
      {shop.truncated && <p className="card-sub">Площадка передала первую страницу. Полный отчёт доступен в кабинете продавца.</p>}
      {violations && shop.sync?.state === 'blocked' && <Link className="btn btn-card-action" href={'/settings/integrations?storeId=' + shop.id}>
        Проверить загрузку магазина →
      </Link>}
    </div>)}
    {preview && <Link className="btn btn-card-action" href={preview}>Открыть «{source.label}» →</Link>}
    {!preview && result?.shops.some(shop => (shop.rows?.length ?? 0) > limit)
      && <button type="button" className="btn btn-card-action" onClick={() => setLimit(current => current + 30)}>Показать ещё</button>}
  </section>;
}

export default function Quality() {
  const query = new URLSearchParams(useSearch());
  const [, navigate] = useLocation();
  const store = query.get('store') ?? localStorage.getItem('navigator-active-store-id') ?? '';
  const sourceParam = query.get('source');
  const reportUrl = (source: string | null, shop: string) => '/quality?' + new URLSearchParams({
    ...(source ? { source } : {}), store: shop,
  });
  const [stores, setStores] = useState<MarketplaceStore[]>([]);
  useEffect(() => { void getMarketplaceStores().then(result => setStores(result.stores)).catch(() => undefined); }, []);
  const activeStore = stores.find(item => String(item.id) === store);
  const options = reports.filter(report => !activeStore || report.platform === activeStore.marketplace);
  const source = options.find(report => report.id === sourceParam);
  const columns = source ? [source] : options;
  return <>
    <div className="page-header"><h1>Качество и штрафы</h1></div>
    <div className="card">
      <div className="form-grid">
        <label>Магазин<select value={store} onChange={event => navigate(reportUrl(sourceParam, event.target.value))}>
          <option value="">Все магазины</option>
          {stores.map(item => <option key={item.id} value={String(item.id)}>{item.marketplace === 'ozon' ? 'Ozon' : 'ВБ'} · {item.storeName}</option>)}
        </select></label>
      </div>
    </div>
    {columns.map(report => <QualityReport key={report.id + ':' + store} source={report} store={store}
      preview={source ? undefined : reportUrl(report.id, store)} />)}
  </>;
}
