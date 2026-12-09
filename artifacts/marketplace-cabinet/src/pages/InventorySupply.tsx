import SortableTable from '@/components/SortableTable';
import { useEffect, useState, type FormEvent } from 'react';
import { useCollaboration } from '@/components/CollaborationProvider';
import { Link, useSearch } from 'wouter';
import { workspaceRequest } from '@/lib/collaboration-api';
import './section-data.css';

type Source = 'summary' | 'items' | 'packages' | 'discrepancies';
type Row = Record<string, string | number | null>;
type Report = { shop: { name: string; marketplace: string }; rows?: Row[]; error?: string; more?: boolean; waiting?: boolean;
  sync?: { state: string; updatedAt: string | null; stale: boolean } };
const reports: Record<Source, { title: string; columns: [string, string][] }> = {
  summary: { title: 'Сведения', columns: [
    ['status', 'Статус'], ['date', 'Дата создания или плановой отгрузки'], ['acceptedAt', 'Фактическая отгрузка'],
    ['warehouse', 'Точка сдачи'], ['transit', 'Транзитный склад'], ['destination', 'Склад приёмки'],
    ['slot', 'Интервал поставки'], ['deadline', 'Срок заполнения'],
    ['quantity', 'Заявлено, шт.'], ['accepted', 'Принято, шт.'], ['available', 'Доступно к продаже, шт.'],
    ['corrected', 'Скорректировано, шт.'], ['difference', 'Расхождения, шт.'], ['rejection', 'Причина отказа'],
  ] },
  items: { title: 'Состав поставки', columns: [['article', 'Артикул'], ['title', 'Товар'], ['size', 'Размер'], ['barcode', 'Штрихкод'],
    ['warehouse', 'Склад приёмки'], ['quantity', 'Заявлено, шт.'], ['accepted', 'Принято, шт.'],
    ['inPackage', 'В упаковке, шт.'], ['available', 'Доступно к продаже, шт.']] },
  packages: { title: 'Грузоместа', columns: [['code', 'Код грузоместа'], ['quantity', 'Количество товаров, шт.']] },
  discrepancies: { title: 'Расхождения при приёмке', columns: [['code', 'Код грузоместа'], ['article', 'Заявленный SKU'],
    ['actualSku', 'Принятый SKU'], ['quantity', 'Заявлено, шт.'], ['accepted', 'Принято, шт.'],
    ['difference', 'Расхождение, шт.'], ['reason', 'Причина']] },
};

function isoDate(value: string | number | null | undefined): string | number | null | undefined {
  if (typeof value !== 'string') return value;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  if (value.includes(' — ')) return value.split(' — ').map(isoDate).join(' — ');
  const time = new Date(value);
  return Number.isNaN(time.getTime()) ? value : time.toLocaleString('ru-RU');
}
const reportSource = (platform: string, preorder: boolean): Source[] => platform === 'wildberries' && !preorder
  ? ['summary', 'items', 'packages', 'discrepancies'] : ['summary', 'items'];

type Timeslot = { from: string; to: string };
type Slots = { slots: Timeslot[]; timezone: string };

function OzonSupplyReschedule({ store, id, onChanged }: { store: string; id: string; onChanged: () => void }) {
  const key = 'ozon-supply-slot:' + store + ':' + id;
  const [operation, setOperation] = useState(() => sessionStorage.getItem(key) ?? '');
  const [slots, setSlots] = useState<Slots>();
  const [selection, setSelection] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [review, setReview] = useState(false);
  const path = '/api/marketplace/inventory/ozon-supply-slots/' + encodeURIComponent(id) + '?storeId=' + encodeURIComponent(store);
  const slot = selection ? slots?.slots[Number(selection)] : undefined;
  function show(date: string) {
    try { return new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short', timeZone: slots?.timezone || 'Europe/Moscow' }).format(new Date(date)); }
    catch { return date; }
  }

  async function load() {
    setBusy(true); setMessage(''); setReview(false); setSelection('');
    try { setSlots(await workspaceRequest<Slots>(path)); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }

  async function check() {
    setBusy(true);
    try {
      const info = await workspaceRequest<{ status: string; reasons: string[] }>(path + '&operation=' + encodeURIComponent(operation));
      if (info.status === 'STATUS_SUCCESS') { setMessage('Ozon подтвердил новый интервал.'); onChanged(); }
      else setMessage(info.status === 'STATUS_ERROR' ? 'Ozon отклонил изменение. Откройте доступные интервалы.' : 'Ozon ещё проверяет заявку.');
      if (['STATUS_SUCCESS','STATUS_ERROR'].includes(info.status)) {
        sessionStorage.removeItem(key); setOperation(''); setSlots(undefined);
      }
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!slot || busy || operation) return;
    if (!review) { setReview(true); return; }
    setBusy(true); setMessage('');
    try {
      const result = await workspaceRequest<{ operationId: string }>(path, {
        method: 'POST', body: JSON.stringify({ ...slot, confirmed: true }),
      });
      setOperation(result.operationId);
      sessionStorage.setItem(key, result.operationId);
      setMessage('Запрос отправлен. Проверьте подтверждение Ozon.');
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); setReview(false); }
  }

  return <section className="card">
    <h2>Изменить время поставки</h2>
    <p className="card-sub">Выберите свободный интервал на складе. Новое время вступит в силу после подтверждения Ozon.</p>
    {message && <p role="status">{message}</p>}
    {operation ? <button className="btn btn-outline" disabled={busy} type="button" onClick={() => void check()}>Проверить изменение</button> : <>
      <button className="btn btn-outline" disabled={busy} type="button" onClick={() => void load()}>Показать доступные интервалы</button>
      {slots?.slots.length === 0 && <p>Ozon не предложил свободное время для этой заявки.</p>}
      {!!slots?.slots.length && <form className="form-grid" onSubmit={submit}>
        <label>Интервал на складе · {slots.timezone || 'МСК'} <select value={selection} required
          onChange={event => { setSelection(event.target.value); setReview(false); }}>
          <option value="">Выберите дату и время</option>
          {slots.slots.map((item, index) => <option key={index} value={index}>{show(item.from)} — {show(item.to)}</option>)}
        </select></label>
        {review && slot && <p>Отправим в Ozon интервал {show(slot.from)} — {show(slot.to)}.</p>}
        <button className="btn btn-primary" disabled={!slot || busy}>{review ? 'Подтвердить перенос' : 'Проверить выбор'}</button>
      </form>}
    </>}
  </section>;
}

export default function InventorySupply({ id }: { id: string }) {
  const query = new URLSearchParams(useSearch());
  const store = query.get('store') ?? '';
  const platform = query.get('marketplace') ?? '';
  const preorder = query.get('preorder') === '1';
  const back = new URLSearchParams(query.get('back') ?? new URLSearchParams({ store, section: 'supplies' }).toString());
  const { workspace } = useCollaboration();
  const [revision, setRevision] = useState(0);
  const [source, setSource] = useState<Source>('summary');
  const [limit, setLimit] = useState(30);
  const [state, setState] = useState<{ path: string; data?: Report; error?: string }>();
  const path = '/api/marketplace/inventory/supply/' + encodeURIComponent(id) + '?' + new URLSearchParams({
    storeId: store, marketplace: platform, source, ...(preorder ? { preorder: '1' } : {}),
  });
  useEffect(() => {
    const abort = new AbortController();
    let retry: number | undefined;
    async function load() {
      try {
        const data = await workspaceRequest<Report>(path, { signal: abort.signal });
        if (abort.signal.aborted) return;
        setState({ path, data });
        if (data.waiting || (data.sync?.stale && data.sync.state !== 'blocked')) retry = window.setTimeout(load, 30_000);
      } catch (error) {
        if (!abort.signal.aborted) setState({ path, error: error instanceof Error ? error.message : 'Не удалось загрузить поставку.' });
      }
    }
    void load();
    return () => { abort.abort(); window.clearTimeout(retry); };
  }, [path, revision]);

  const current = state?.path === path ? state : undefined;
  const data = current?.data;
  const rows = data?.rows;
  const displayId = source === 'summary' && rows?.[0]?.id ? rows[0].id : query.get('number') ?? id;
  const columns = reports[source].columns.filter(([key]) => rows?.some(row => row[key] != null && row[key] !== ''));
  return <div className="section-data-page inventory-supply-page">
    <div className="page-header"><div>
      <Link className="btn btn-outline" href={'/inventory?' + back}>К списку поставок</Link>
      <h1>{preorder ? 'Заявка на поставку' : 'Поставка'} {displayId}</h1>
      {data?.shop && <p className="subtitle">{platform === 'ozon' ? 'Ozon FBO' : 'ВБ FBW'} · {data.shop.name}</p>}
    </div></div>
    <div className="tabs" aria-label="Данные поставки">
      {reportSource(platform, preorder).map(key => <button type="button" key={key} className={key === source ? 'active' : ''}
        aria-pressed={key === source} onClick={() => { setSource(key); setLimit(30); }}>{reports[key].title}</button>)}
    </div>
    <section className="card">
      <h2>{reports[source].title}</h2>
      {!current && <p role="status">Загружаем сведения с площадки…</p>}
      {(current?.error || data?.error) && <p role="status">{current?.error || data?.error}</p>}
      {data?.sync?.updatedAt && <p className="card-sub">
        Последняя загрузка {isoDate(data.sync.updatedAt)}{data.sync.stale && (data.sync.state === 'blocked' ? ' · Обновление недоступно' : ' · Обновляем')}
      </p>}
      {rows?.length === 0 && <p>Площадка пока не передала записи.</p>}
      {source === 'summary' && !!rows?.length && <dl className="form-grid">
        {columns.map(([key, label]) => <div key={key}><dt className="card-sub">{label}</dt><dd>{isoDate(rows[0]?.[key])}</dd></div>)}
      </dl>}
      {source !== 'summary' && !!rows?.length && <SortableTable<Row> key={source} label={reports[source].title}
        rows={rows} rowKey={row => rows.indexOf(row)} limit={limit} columns={columns.map(([key, title]) => ({
          key, title, value: row => row[key], numeric: rows.some(row => typeof row[key] === 'number'),
          render: row => isoDate(row[key]) ?? '—',
        }))} />}
      {!!rows && rows.length > limit && <button type="button" className="btn btn-card-action" onClick={() => setLimit(current => current + 30)}>Показать ещё</button>}
      {data?.more && <p className="card-sub">Показана доступная часть состава поставки.</p>}
    </section>
    {source === 'summary' && platform === 'ozon' && !!rows?.length && ['owner','admin'].includes(workspace?.role ?? '') &&
      <OzonSupplyReschedule key={store + ':' + id} id={id} store={store} onChanged={() => setRevision(value => value + 1)} />}
  </div>;
}
