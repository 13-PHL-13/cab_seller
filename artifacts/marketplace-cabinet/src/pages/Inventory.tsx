import WindowClose from "@/components/WindowClose";
import SortableTable, { type SortColumn } from '@/components/SortableTable';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useCollaboration } from '@/components/CollaborationProvider';
import { workspaceRequest } from '@/lib/collaboration-api';
import { formatMoscowDateTime } from '@/lib/format';
import DataNotice from '@/components/DataNotice';
import ReportRefreshError from '@/components/ReportRefreshError';
import { useSavedReport } from '@/lib/use-saved-report';
import { WbSupplyDrafts } from './WbSupplyDrafts';
import { WbFbsSupplies } from './WbFbsSupplies';
import { OzonDirectDraft } from './OzonDirectDraft';

type Row = Record<string, string | number | null>;
type Shop = { id: number; name: string; marketplace: string; rows?: Row[]; more?: boolean; error?: string; waiting?: boolean; aggregate?: boolean; acceptance?: Record<string, number>; acceptanceWaiting?: boolean;
  sync?: { state: string; stale: boolean; updatedAt: string | null; nextAttemptAt?: string; issue?: string } };
type Result = { shops: Shop[]; from?: string; to?: string };
type Column = [string, string];
const sections = [
  ['inventory-overview', 'Обзор'], ['inventory-stock', 'Остатки'], ['inventory-supplies', 'Поставки'],
  ['inventory-warehouses', 'Склады и фулфилмент'], ['inventory-rates', 'Тарифы логистики'],
  ['inventory-placement', 'Стоимость размещения Ozon'], ['inventory-pickup-returns', 'Возвраты к получению'],
  ['inventory-removal', 'Вывоз и списания'],
];
const reports: Record<string, { title: string; columns: Column[] }> = {
  'platform-stock': { title: 'Склады площадок · Ozon FBO и ВБ FBW',
    columns: [['article', 'Артикул'], ['title', 'Товар'], ['size', 'ID размера'], ['warehouse', 'Склад'], ['region', 'Кластер или регион'],
      ['available', 'Доступно, шт.'], ['days', 'Дней запаса в кластере'], ['inTransit', 'В перемещении'], ['confirmedTransit', 'В поставках в пути'],
      ['pendingSupply', 'В заявках на поставку'], ['toBuyer', 'К покупателю'],
      ['fromBuyer', 'От покупателя'], ['forRemoval', 'К вывозу'], ['inactive', 'Снято с продажи']] },
  'seller-stock': { title: 'Склады продавца · FBS и rFBS',
    columns: [['article', 'Артикул'], ['size', 'ID размера'], ['warehouse', 'Склад'], ['available', 'Доступно, шт.'],
      ['reserved', 'В резерве, шт.'], ['present', 'Всего, шт.']] },
  supplies: { title: 'Поставки Ozon FBO и ВБ FBW',
    columns: [['id', 'Номер'], ['status', 'Статус'], ['date', 'Дата'], ['warehouse', 'Точка сдачи'],
      ['destination', 'Склад назначения'], ['deadline', 'Срок заполнения'], ['acceptedAt', 'Дата приёмки']] },
  warehouses: { title: 'Склады FBS и rFBS',
    columns: [['id', 'ID склада'], ['warehouse', 'Склад'], ['scheme', 'Схема'], ['status', 'Статус'], ['address', 'Адрес']] },
  'ozon-logistics': { title: 'Ozon Доставка для собственного сайта',
    columns: [['status', 'Подключение'], ['scheme', 'Доступные схемы']] },
  'ozon-pickup-planning': { title: 'Забор отправлений курьером Ozon FBS',
    columns: [['warehouse', 'Склад'], ['status', 'Вызов курьера'], ['ready', 'Отправления к отгрузке'], ['deadline', 'Срок планирования']] },
  'ozon-pickup-history': { title: 'История выездов курьера Ozon FBS',
    columns: [['warehouse', 'Склад'], ['date', 'Дата отгрузки'], ['status', 'Курьер'], ['updated', 'Обновлено']] },
  'wb-pickup': { title: 'Новые заказы ВБ на самовывоз',
    columns: [['id', 'Задание'], ['article', 'Артикул'], ['date', 'Создано'], ['deadline', 'Дата самовывоза'], ['warehouse', 'ID склада']] },
  'wb-dbs': { title: 'Новые заказы ВБ с доставкой продавца',
    columns: [['id', 'Задание'], ['article', 'Артикул'], ['date', 'Создано'], ['scheme', 'Тип доставки'], ['warehouse', 'ID склада']] },
  'wb-dbw': { title: 'Новые заказы с доставкой курьером ВБ',
    columns: [['id', 'Задание'], ['article', 'Артикул'], ['date', 'Создано'], ['warehouse', 'ID склада']] },
  box: { title: 'ВБ · Короба',
    columns: [['warehouse', 'Склад'], ['boxDeliveryBase', 'Доставка, базовый тариф'], ['boxDeliveryLiter', 'Доставка за литр'],
      ['boxStorageBase', 'Хранение, базовый тариф'], ['boxStorageLiter', 'Хранение за литр']] },
  pallet: { title: 'ВБ · Палеты',
    columns: [['warehouse', 'Склад'], ['palletDeliveryValueBase', 'Доставка, базовый тариф'],
      ['palletDeliveryValueLiter', 'Доставка за литр'], ['palletStorageValueExpr', 'Хранение']] },
  return: { title: 'ВБ · Возвраты продавцу',
    columns: [['warehouse', 'Склад'], ['deliveryDumpSupOfficeBase', 'В пункт выдачи, база'], ['deliveryDumpSupCourierBase', 'Курьером, база'],
      ['deliveryDumpSupReturnExpr', 'Невостребованный возврат']] },
  'removal-stock': { title: 'Ozon FBO · Со склада', columns: [['id', 'Номер'], ['article', 'Артикул'], ['title', 'Товар'],
    ['status', 'Статус'], ['quantity', 'Штук'], ['date', 'Дата'], ['warehouse', 'Склад'], ['destination', 'Место получения'], ['price', 'Цена доставки']] },
  'ozon-pvz-returns': { title: 'Ozon · В пункте выдачи', columns: [
    ['id', 'Возврат'], ['article', 'Артикул'], ['title', 'Товар'], ['quantity', 'Штук'], ['destination', 'Пункт выдачи'],
    ['date', 'Прибыл'], ['paidFrom', 'Платное хранение с'], ['deadline', 'Плановая утилизация'],
  ] },
  'wb-pvz-returns': { title: 'ВБ · Готовы к получению по отчёту', columns: [
    ['article', 'Артикул ВБ'], ['title', 'Категория и бренд'], ['destination', 'Пункт выдачи'],
    ['status', 'Статус ВБ'], ['date', 'Готов к получению'], ['deadline', 'Хранение до'],
  ] },
};
reports['removal-supply'] = { ...reports['removal-stock']!, title: 'Ozon FBO · С поставки' };
const formatField = (value: string | number | null | undefined) => {
  if (value === '' || value == null) return '—';
  return typeof value === 'number' ? new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 }).format(value) : value;
};

const inventoryDate = (value?: string | null) => value ? formatMoscowDateTime(value) : '—';

type Replenishment = {
  article: string; title: string; region: string; available: number; transit: number; demand: number; quantity: number;
  sku: number; clusterId: number;
};

function replenishment(rows: Row[], days: number): Replenishment[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.article || !row.clusterId) continue;
    const key = row.article + ':' + row.clusterId;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(rows => {
    const first = rows[0]!;
    const demand = first.demand;
    if (typeof demand !== 'number' || demand <= 0) return [];
    if (new Set(rows.map(row => row.warehouseId || row.warehouse)).size !== rows.length || rows.some(row =>
      row.demand !== demand || typeof row.available !== 'number' || row.available < 0
      || typeof row.confirmedTransit !== 'number' || row.confirmedTransit < 0 || row.turnover === 'RESTRICTED_NO_SALES')) return [];
    const available = rows.reduce((sum, row) => sum + Number(row.available), 0);
    const transit = rows.reduce((sum, row) => sum + Number(row.confirmedTransit), 0);
    const quantity = Math.max(0, Math.ceil(demand * days) - available - transit);
    return [{ article: String(first.article), title: String(first.title || ''), region: String(first.region || first.clusterId),
      available, transit, demand, quantity,
      sku: rows.every(row => row.sku === first.sku) ? Number(first.sku) : 0, clusterId: Number(first.clusterId) }];
  }).sort((a, b) => b.quantity - a.quantity);
}

const inventoryPending = (data: Result) => data.shops.some(shop => shop.waiting || shop.acceptanceWaiting ||
  (shop.sync?.stale && shop.sync.state !== 'blocked'));

function useInventory(source: string, store: string, revision: number, enabled = true) {
  const key = String(new URLSearchParams({ source, ...(store ? { storeId: store } : {}) }));
  const path = ['wb-pickup', 'wb-dbs', 'wb-dbw'].includes(source) ? '/api/marketplace/sales/delivery' : '/api/marketplace/inventory';
  return useSavedReport<Result>(enabled ? path + '?' + key : '', inventoryPending, revision);
}

type PriorityItem = { article: string; title: string; region?: string; available: number; demand: number; incoming: number | null; shop: Shop };
type StockSignals = { matches: { article: string; name: string; href: string; updatedAt: string }[] };

function ReplenishmentPriority({ store, market }: { store: string; market?: string }) {
  const { workspace, canCreate, createTask } = useCollaboration();
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<number>();
  const ozon = useInventory('platform-stock', store, 0, open && market !== 'wildberries');
  const wb = useInventory('wb-stock-summary', store, 0, open && market !== 'ozon');
  const usable = (shop: Shop) => !shop.more && !shop.error && !shop.waiting && shop.sync?.stale !== true;
  const priorities: PriorityItem[] = (ozon?.data?.shops ?? []).filter(shop => shop.marketplace === 'ozon' && usable(shop))
    .flatMap(shop => replenishment(shop.rows ?? [], 14).map(item => ({
      shop, article: item.article, title: item.title, region: item.region, available: item.available, demand: item.demand, incoming: item.transit,
    })));
  for (const shop of (wb?.data?.shops ?? []).filter(usable)) {
    for (const row of shop.rows ?? []) if (row.article && typeof row.available === 'number' && row.available >= 0 &&
      typeof row.sold === 'number' && row.sold > 0) {
      priorities.push({ shop, article: String(row.article), title: String(row.title || ''), available: row.available,
        demand: row.sold / 28, incoming: shop.acceptance ? shop.acceptance[String(row.article)] ?? 0 : null });
    }
  }
  const first = priorities.sort((a, b) => a.available / a.demand - b.available / b.demand).slice(0, 10);
  const member = workspace?.members.find(item => item.userId === workspace.currentUserId);
  const canReadPromotion = workspace?.role === 'owner' || workspace?.role === 'admin' || member?.sections.includes('funnel');
  const matching = [...new Set(first.filter(item => item.shop.id === chosen).map(item => item.article))];
  const signals = useSavedReport<StockSignals>(open && chosen && matching.length && canReadPromotion
    ? '/api/marketplace/inventory/replenishment-signals?' + new URLSearchParams({ storeId: String(chosen), articles: matching.join('~') }) : '');
  return <details className="section-data-action" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Что пополнить первым</summary>
    {open && <>
      <p className="card-sub">До десяти позиций с наименьшим запасом. ВБ · все склады магазина и выкупы за 28 дней. Ozon · остаток и среднесуточный спрос в кластере. Поставки в пути показаны отдельно.</p>
      <ReportRefreshError report={ozon} /><ReportRefreshError report={wb} />
      {!first.length && <p role="status">Расчёт появится, когда площадка подтвердит доступный остаток и положительный спрос. При нулевом спросе срок запаса не рассчитывается.</p>}
      <ol>{first.map(item => {
        const slug = item.shop.id + ':' + item.article + ':' + (item.region ?? '');
        const name = (item.shop.marketplace === 'ozon' ? 'Ozon' : 'ВБ') + ' · ' + item.shop.name;
        const linked = signals?.data?.matches.filter(match => match.article === item.article) ?? [];
        return <li className="section-data-action" key={slug}>
          <strong>{item.title || item.article} · {formatField(item.available / item.demand)} дн. запаса</strong>
          <p>{name} · {item.article}{item.region && " · " + item.region} · доступно {item.available} шт.</p>
          <p className="card-sub">В пути и на приёмке · {item.incoming == null ? 'уточняется' : item.incoming + ' шт.'}
            {item.shop.sync?.updatedAt && ' · остаток от ' + inventoryDate(item.shop.sync.updatedAt)}</p>
          {canReadPromotion && chosen === item.shop.id ? <>
            <ReportRefreshError report={signals} />
            {linked.length > 0 ? <ul>{linked.map(match => <li key={match.href}><Link href={match.href + '?' + new URLSearchParams({
              return: 'stock', article: item.article, ...(item.region ? { region: item.region } : {}),
            })}>{match.name}</Link>
              {' · ' + inventoryDate(match.updatedAt)}</li>)}</ul>
              : <p className="card-sub">{signals?.data ? "В доступных выгрузках участие не подтверждено." : "Сверяем сохранённые кампании и акции…"}</p>}
          </> : canReadPromotion && <button type="button" className="btn btn-outline btn-sm" onClick={() => setChosen(item.shop.id)}>Проверить продвижение и акции</button>}
          {canCreate && <button type="button" className="btn btn-outline btn-sm" onClick={() => createTask({
            sectionId: 'inventory', section: 'Пополнение · ' + (item.title || item.article), stores: name, storeIds: [String(item.shop.id)],
            period: 'Средний спрос за 28 дней', reference: '/inventory?' + new URLSearchParams({
              section: 'supplies', store: String(item.shop.id), article: item.article, ...(item.region ? { region: item.region } : {}),
            }),
          })}>Поручить пополнение</button>}
        </li>;
      })}</ol>
    </>}
  </details>;
}

function StockEdit({ shop, row, close, refresh }: { shop: Shop; row: Row; close: () => void; refresh: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [amount, setAmount] = useState(String(row.available));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [submitted, setSubmitted] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const valid = /^\d{1,6}$/.test(amount) && Number(amount) <= 100000 && Number(amount) !== row.available;
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || busy || submitted) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await workspaceRequest<{ status: string; message: string }>('/api/marketplace/inventory/stock?storeId=' + shop.id, {
        method: 'POST',
        body: JSON.stringify({ marketplace: shop.marketplace, warehouseId: Number(row.warehouseId), article: String(row.article),
          sizeId: row.size ? Number(row.size) : undefined, quantity: Number(amount), expected: row.available, reserved: row.reserved }),
      });
      setMessage(result.message);
      if (result.status !== 'rejected') {
        setSubmitted(true);
        refresh();
      }
    } catch (error) {
      setMessage(error instanceof TypeError
        ? 'Связь прервалась. Сверьте остаток в кабинете площадки перед повтором.'
        : error instanceof Error ? error.message : 'Не удалось получить результат от площадки.');
      if (error instanceof TypeError) setSubmitted(true);
    } finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="card" onCancel={event => { event.preventDefault(); if (!busy) close(); }} aria-labelledby="stock-edit-title">
    <form onSubmit={submit}>
      <div className="window-title"><h2 id="stock-edit-title">Изменить доступный остаток</h2><WindowClose onClose={close} disabled={busy}/></div>
      <p>{shop.marketplace === 'ozon' ? 'Ozon' : 'ВБ'} · {shop.name} · {row.warehouse}</p>
      <p>Артикул {row.article}{row.size && ' · Размер ' + row.size}</p>
      <p>Доступно {row.available} шт.{row.reserved != null && ' · В резерве ' + row.reserved + ' шт.'}</p>
      <label>Новый остаток, шт.
        <input type="number" min={0} max={100000} step={1} value={amount} onChange={event => setAmount(event.target.value)} disabled={busy || submitted} required />
      </label>
      {message && <p role="status">{message}</p>}
      <div className="toolbar">
        <button type="button" className="btn btn-outline" disabled={busy} onClick={close}>Закрыть</button>
        {!submitted && <button type="submit" className="btn btn-primary" disabled={!valid || busy}>{busy ? 'Отправляем…' : 'Отправить на площадку'}</button>}
      </div>
    </form>
  </dialog>;
}

function PickupBarcode({ shop }: { shop: Shop }) {
  const [state, setState] = useState<{ loading?: boolean; image?: string; error?: string }>({});
  async function showBarcode() {
    setState({ loading: true });
    try {
      const { image } = await workspaceRequest<{ image: string }>('/api/marketplace/inventory/ozon-pickup-barcode?storeId=' + shop.id);
      setState({ image });
    } catch (error) {
      setState({ error: error instanceof Error ? error.message : 'Не удалось получить штрихкод.' });
    }
  }
  return <div className="section-data-action">
    <button type="button" className="btn btn-outline" disabled={state.loading} onClick={() => state.image ? setState({}) : void showBarcode()}>
      {state.loading ? 'Получаем штрихкод…' : state.image ? 'Скрыть штрихкод' : 'Показать штрихкод для получения'}
    </button>
    {state.error && <p role="status">{state.error}</p>}
    {state.image && <div><img style={{ maxWidth: '100%' }} src={'data:image/png;base64,' + state.image} alt={'Штрихкод для получения возвратов · ' + shop.name} /></div>}
  </div>;
}

function InventoryReport({ source, store, overview }: { source: string; store: string;
  overview?: 'stock' | 'supplies' }) {
  const [limit, setLimit] = useState(30);
  const [revision, setRevision] = useState(0);
  const [actionsOnly, setActionsOnly] = useState(false);
  const [deadlineOnly, setDeadlineOnly] = useState(false);
  const [editing, setEditing] = useState<{ shop: Shop; row: Row }>();
  const [pathname, navigate] = useLocation();
  const query = new URLSearchParams(useSearch());
  const supplies = source === 'supplies' && !overview;
  const supplyFilter = query.get('supplyView') ?? 'all';
  const sortKey = query.get('supplySort') ?? 'date';
  const descending = query.get('supplyAscending') !== '1';
  const visibleLimit = supplies ? Math.max(30, Number(query.get('supplyLimit')) || 30) : limit;
  const returnSupply = supplies ? query.get('returnSupply') : null;
  const returnLink = useRef<HTMLAnchorElement>(null);
  const changeSupplyQuery = (changed: Record<string, string>) => {
    for (const [key, value] of Object.entries(changed)) query.set(key, value);
    query.delete('returnSupply');
    navigate(pathname + '?' + query, { replace: true });
  };
  const result = useInventory(source, store, revision);
  useEffect(() => {
    if (!returnSupply || !returnLink.current) return;
    returnLink.current.focus({ preventScroll: true });
    returnLink.current.scrollIntoView({ block: 'center' });
  }, [returnSupply, result?.data]);
  const { workspace } = useCollaboration();
  const editable = source === 'seller-stock' && !result?.error && (workspace?.role === 'owner' || workspace?.role === 'admin');
  const { title, columns } = reports[source]!;
  const returns = source === 'ozon-pvz-returns' || source === 'wb-pvz-returns';
  const canFilterActions = !overview && (source === 'supplies' || returns);
  const needsAction = (row: Row) => returns || row.stage === 'action';
  const deadlineAt = (row: Row) => typeof row.deadline === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.deadline)
    ? Date.parse(row.deadline.length === 10 ? row.deadline + "T23:59:59+03:00"
      : /(?:Z|[+-]\d\d:?\d\d)$/.test(row.deadline) ? row.deadline : row.deadline + "+03:00") : NaN;
  const deadlineLabel = (row: Row) => {
    const timestamp = deadlineAt(row);
    if (!Number.isFinite(timestamp) || typeof row.deadline !== 'string') return 'Срок не подтверждён';
    const when = row.deadline.length === 10 ? row.deadline.split('-').reverse().join('.') : inventoryDate(new Date(timestamp).toISOString());
    return timestamp < Date.now() ? 'Срок прошёл · ' + when : 'До ' + when;
  };
  const nextAction = (row: Row) => {
    if (!needsAction(row)) return null;
    return returns ? 'Проверить получение' : 'Открыть поставку и проверить следующий шаг';
  };
  const displayedShops = result?.data?.shops.filter(shop => overview !== 'stock' || shop.marketplace === 'ozon');
  return <div className="section-data-action">
    <h3>{overview === 'stock' ? 'Что заканчивается по данным Ozon' : overview === 'supplies' ? 'Поставки к действию' : title}</h3>
    {canFilterActions && <label className="form-field">
      <span>Какие строки показать</span>
      <select value={supplies ? supplyFilter : deadlineOnly ? 'deadline' : actionsOnly ? 'action' : 'all'} onChange={event => {
        if (supplies) { changeSupplyQuery({ supplyView: event.target.value, supplyLimit: '30' }); return; }
        setActionsOnly(event.target.value === 'action'); setDeadlineOnly(event.target.value === 'deadline'); setLimit(30);
      }}>
        <option value="all">Все записи</option><option value="action">Требует действия</option><option value="deadline">До срока · ближайшие сначала</option>
      </select>
    </label>}
    {!result && <DataNotice state="loading" text={"Загружаем отчёт «" + title + "»…"} />}
    <ReportRefreshError report={result} />
    {result?.data?.from && <p className="card-sub">{result.data.from} — {result.data.to}</p>}
    {displayedShops?.length === 0 && <DataNotice state="unavailable" text="Для этого отчёта нет доступных магазинов в выбранном отборе." />}
    {displayedShops?.map(shop => {
      const supplyDates = supplies ? (shop.rows ?? []).flatMap(row => typeof row.date === 'string' && Number.isFinite(Date.parse(row.date)) ? [row.date] : [])
        .sort((first, second) => Date.parse(first) - Date.parse(second)) : [];
      const filtered = shop.rows?.filter(row => (overview !== 'supplies' && !(supplies ? supplyFilter === 'action' : actionsOnly) || needsAction(row))
        && (!(supplies ? supplyFilter === 'deadline' : deadlineOnly) || needsAction(row) && deadlineAt(row) >= Date.now())
        && (overview !== 'stock' || (typeof row.days === 'number' && row.days >= 0 && row.days <= 14 && Number(row.demand) > 0)));
      const rows = deadlineOnly ? filtered?.sort((a, b) => deadlineAt(a) - deadlineAt(b)) : filtered;
      const visibleColumns = columns.filter(([key]) => rows?.some(row => row[key] != null && row[key] !== ''));
      const showSupplyLink = source === 'supplies' && rows?.some(row => Boolean(row.detailId));
      return <div className="section-data-action" key={shop.id}>
        <h4>{shop.marketplace === 'ozon' ? 'Ozon' : 'ВБ'} · {shop.name}</h4>
        {shop.error && <p className="card-sub" role="status">{shop.error}</p>}
        {supplyDates.length > 0 && <p className="card-sub">Даты загруженных поставок · {inventoryDate(supplyDates[0])} — {inventoryDate(supplyDates.at(-1))}.</p>}
        {shop.aggregate && <p className="card-sub">{source === 'seller-stock'
          ? 'Сводный остаток по складам продавца. Разбивка по отдельным складам сейчас недоступна.'
          : 'Сводный остаток по всем складам ВБ. Детализация по складам сейчас недоступна.'}</p>}
        {!shop.sync?.stale && shop.sync?.updatedAt && <p className="card-sub">Последняя загрузка · {inventoryDate(shop.sync.updatedAt)}</p>}
        {shop.sync?.stale && <p className="card-sub" role="status">Последняя успешная выгрузка · {inventoryDate(shop.sync.updatedAt)}. {shop.sync.issue ?? (shop.sync.state === 'blocked' ? 'Обновление недоступно.' : 'Отчёт обновляется.')}</p>}
        {returns && shop.sync?.stale && shop.sync.state !== 'blocked' && shop.sync.nextAttemptAt &&
          <p className="card-sub">Следующая проверка · {inventoryDate(shop.sync.nextAttemptAt)}</p>}
        {rows?.length === 0 && !shop.error && (shop.more || shop.waiting || shop.sync?.stale ? <DataNotice state="partial"
          text={shop.more ? 'По доступной части отчёта совпадений нет. Итог уточнится после загрузки остальных записей.' :
            shop.rows?.length ? 'В сохранённой части отчёта нет записей по выбранному фильтру.' :
            shop.sync?.updatedAt ? 'Ждём подтверждения актуального результата. Последняя сохранённая выгрузка была пустой.' : 'Ждём первую подтверждённую выгрузку по этому магазину.'} />
          : <DataNotice state={actionsOnly || deadlineOnly || Boolean(overview) ? "filtered" : "empty"}
            text={deadlineOnly ? 'Нет строк с подтверждённым будущим сроком.' : returns && !actionsOnly && !shop.rows?.length ? 'По подтверждённой выгрузке возвратов к получению нет.' : undefined}
            action={(supplies ? supplyFilter !== 'all' : actionsOnly || deadlineOnly) && <button className="btn btn-outline" type="button" onClick={() => {
              if (supplies) changeSupplyQuery({ supplyView: 'all', supplyLimit: '30' });
              else { setActionsOnly(false); setDeadlineOnly(false); }
            }}>Показать все записи</button>} />)}
        {source === 'ozon-pvz-returns' && Boolean(rows?.length || shop.error || shop.sync?.stale) && (workspace?.role === 'owner' || workspace?.role === 'admin') &&
          <PickupBarcode shop={shop} />}
        {rows && rows.length > 0 && <SortableTable label={title + ' · ' + shop.name} rows={rows} sticky={!overview && visibleColumns.length > 5}
          rowKey={row => row.detailId ? String(row.detailId) : rows.indexOf(row)} limit={overview ? 5 : visibleLimit}
          order={supplies ? { key: sortKey, ascending: !descending } : undefined}
          onSort={supplies ? sort => changeSupplyQuery({ supplySort: sort.key, supplyAscending: sort.ascending ? '1' : '0' }) : undefined}
          initialSort={source === 'supplies' ? { key: 'date', ascending: false } : undefined}
          columns={[
            ...(canFilterActions || overview === 'supplies' ? [{ key: 'next-action', title: 'Что сделать', sortable: false,
              value: (row: Row) => nextAction(row), render: (row: Row) => needsAction(row) ? <>{nextAction(row)}
                {!visibleColumns.some(([key]) => key === 'deadline') && <small className="card-sub"> · {deadlineLabel(row)}</small>}</> : '—' }] : []),
            ...visibleColumns.map(([key, name]): SortColumn<Row> => ({
              key, title: name, numeric: rows.some(row => typeof row[key] === 'number'),
              value: row => source === 'supplies' && key === 'date'
                ? typeof row.date === 'string' && Number.isFinite(Date.parse(row.date)) ? Date.parse(row.date) : null
                : key === 'deadline' && canFilterActions
                ? (Number.isFinite(deadlineAt(row)) ? deadlineAt(row) : null) : row[key] as string | number | null,
              render: row => key === 'deadline' && canFilterActions ? deadlineLabel(row)
                : source === 'supplies' && ['date', 'deadline', 'acceptedAt'].includes(key) && typeof row[key] === 'string'
                  ? inventoryDate(String(row[key])) : formatField(row[key]),
            })),
            ...(showSupplyLink ? [{ key: 'open-supply', title: 'Поставка', sortable: false, value: () => null,
              render: (row: Row) => row.detailId && <Link className="btn btn-outline" ref={returnSupply === shop.id + ':' + row.detailId ? returnLink : undefined}
                href={'/inventory/supply/' + encodeURIComponent(row.detailId) + '?' + new URLSearchParams({
                store: String(shop.id), marketplace: shop.marketplace, number: String(row.id ?? row.detailId), ...(row.preorder ? { preorder: '1' } : {}),
                ...(supplies ? { back: String(new URLSearchParams({
                  ...Object.fromEntries(query), store, section: 'supplies', returnSupply: shop.id + ':' + row.detailId,
                })) } : {}),
              })}>Открыть поставку</Link> }] : []),
            ...(editable ? [{ key: 'edit-stock', title: 'Действие', sortable: false, value: () => null,
              render: (row: Row) => row.warehouseId && row.article && typeof row.available === 'number'
                && (shop.marketplace === 'ozon' ? typeof row.reserved === 'number' : Boolean(row.size))
                && <button type="button" className="btn btn-outline" onClick={() => setEditing({ shop, row })}>Изменить остаток</button> }] : []),
          ]} />}
        {shop.more && <p className="card-sub">В отчёте показана часть записей площадки.</p>}
        {!overview && rows && rows.length > visibleLimit && <button className="btn btn-outline" type="button" onClick={() => {
          if (supplies) changeSupplyQuery({ supplyLimit: String(visibleLimit + 30) });
          else setLimit(limit + 30);
        }}>Показать ещё 30</button>}
      </div>;
    })}
    {editing && <StockEdit {...editing} close={() => setEditing(undefined)} refresh={() => setRevision(current => current + 1)} />}
  </div>;
}

type ReplenishmentEstimate = {
  quantity: number; horizon: number; buffer: number; available: number; incoming: number | null; sourceAt?: string | null; daily: number;
  arrival?: string;
};
type ReplenishmentDraftItem = { key: string; shop: string; title: string; estimate: ReplenishmentEstimate; selectedAt: string; manual?: string };

function useReplenishmentDraft(area: 'wb' | 'ozon', store: string) {
  const { workspace } = useCollaboration();
  const scope = workspace ? ['replenishment-draft',workspace.activeCompanyId,workspace.currentUserId,area,store].join(':') : '';
  const [record, setRecord] = useState<{scope:string;items:ReplenishmentDraftItem[];savedAt?:string}>({scope:'',items:[]});
  useEffect(() => {
    if (!scope) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(scope) ?? 'null');
      setRecord({scope,items:Array.isArray(saved?.items) ? saved.items : [],savedAt:saved?.savedAt});
    } catch { setRecord({scope,items:[]}); }
  },[scope]);
  const items = record.scope === scope ? record.items : [];
  const change = (update:(current:ReplenishmentDraftItem[])=>ReplenishmentDraftItem[]) => {
    setRecord(current => ({scope,items:update(current.scope === scope ? current.items : [])}));
  };
  const chosenShop = items[0]?.key.split(':')[0];
  return {
    items, savedAt:record.scope === scope ? record.savedAt : undefined,
    allowed(key:string) { return !chosenShop || key.split(':')[0] === chosenShop; },
    pick(item: Omit<ReplenishmentDraftItem, 'selectedAt'>, checked: boolean) {
      if (checked && chosenShop && item.key.split(':')[0] !== chosenShop) return;
      change(current => checked ? [...current.filter(entry => entry.key !== item.key), { ...item, selectedAt: new Date().toISOString() }]
        : current.filter(entry => entry.key !== item.key));
    },
    update(key: string, estimate: ReplenishmentEstimate) {
      change(current => current.map(item => item.key === key ? { ...item, estimate, selectedAt: new Date().toISOString() } : item));
    },
    adjust(key:string, manual:string) { change(current=>current.map(item=>item.key===key?{...item,manual}:item)); },
    finish() {
      const savedAt = new Date().toISOString();
      if (scope) {
        try { sessionStorage.setItem(scope,JSON.stringify({items,savedAt})); } catch { return false; }
      } else return false;
      setRecord({scope,items,savedAt});
      return true;
    },
    remove(key: string) { change(current => current.filter(entry => entry.key !== key)); },
  };
}

function ReplenishmentDraft({ draft, estimates }: { draft: ReturnType<typeof useReplenishmentDraft>; estimates: Map<string, ReplenishmentEstimate> }) {
  const [writeError, setWriteError] = useState(false);
  if (draft.items.length === 0) return null;
  const valid = draft.items.every(item => item.manual === undefined || item.manual === '' ||
    /^\d+$/.test(item.manual) && Number(item.manual) <= 1_000_000);
  const units = draft.items.reduce((sum,item)=>sum+Number(item.manual || item.estimate.quantity),0);
  return <section className="card">
    <h4>Список к пополнению · {draft.items.length} поз.</h4>
    <p className="card-sub">Одна поставка — один магазин. Список сохраняется в этой вкладке. Подтверждённый приход показан отдельно, срок указан при его наличии.</p>
    <ul>{draft.items.map(item => {
      const now = estimates.get(item.key);
      const was = item.estimate;
      const changed = now && (now.quantity !== was.quantity || now.horizon !== was.horizon || now.buffer !== was.buffer
        || now.available !== was.available || now.incoming !== was.incoming);
      return <li key={item.key} className="section-data-action">
        <span>{item.shop} · {item.title} · <strong>{formatField(was.quantity)} шт.</strong></span>
        <p className="card-sub">Горизонт {was.horizon} дн. · запас {was.buffer} дн. · выбрано {inventoryDate(item.selectedAt)}
          {was.sourceAt && ' · данные от ' + inventoryDate(was.sourceAt)}</p>
        <p className="card-sub">Доступно {formatField(was.available)} шт. · спрос {formatField(was.daily)} шт./день
          {was.daily > 0 && ' · запаса на ' + formatField(was.available / was.daily) + ' дн.'}</p>
        <p className="card-sub">{was.incoming == null ? 'Приход не подтверждён' : 'Подтверждённый приход · ' + formatField(was.incoming) + ' шт.'}
          {Boolean(was.incoming) && ' · ' + (was.arrival ? 'плановая дата ' + inventoryDate(was.arrival) : 'срок не передан')}</p>
        <label>Количество к поставке · {item.title}
          <input type="number" min={0} max={1000000} step={1} value={item.manual ?? String(was.quantity)}
            onChange={event=>draft.adjust(item.key,event.target.value)} />
        </label>
        {changed && <p role="status">Было {formatField(was.quantity)} шт. → рассчитано сейчас {formatField(now.quantity)} шт.</p>}
        {!now && <p role="status">Пересчёт пока недоступен. В черновике сохранено выбранное количество.</p>}
        <div className="header-actions">
          {changed && <button className="btn btn-outline btn-sm" type="button" onClick={() => draft.update(item.key, now)}>Применить пересчёт</button>}
          <button className="btn btn-outline btn-sm" type="button" onClick={() => draft.remove(item.key)}>Убрать</button>
        </div>
      </li>;
    })}</ul>
    <button className="btn btn-primary" type="button" disabled={!valid} onClick={() => setWriteError(!draft.finish())}>Сохранить список поставки</button>
    {draft.savedAt && <p role="status">Черновик сохранён · {draft.items.length} поз. · {formatField(units)} шт.</p>}
    {writeError && <p role="alert">Браузер не сохранил черновик. Список остаётся открытым в этой вкладке.</p>}
  </section>;
}

function WbReplenishment({ store, article }: { store: string; article?: string }) {
  const result = useInventory('wb-stock-summary', store, 0);
  const draft = useReplenishmentDraft('wb',store);
  const [horizon, setHorizon] = useState('14');
  const [buffer, setBuffer] = useState('7');
  const days = Number(horizon) + Number(buffer);
  const valid = /^\d+$/.test(horizon) && /^\d+$/.test(buffer) && Number(horizon) >= 1 && Number(horizon) <= 90 && Number(buffer) <= 30;
  const estimates = new Map<string, ReplenishmentEstimate>();

  return <div className="section-data-action">
    <h3>Планирование пополнения ВБ FBW</h3>
    <div className="header-actions">
      <label>Горизонт пополнения, дней<input type="number" min={1} max={90} value={horizon} onChange={event => setHorizon(event.target.value)} /></label>
      <label>Страховой запас, дней<input type="number" min={0} max={30} value={buffer} onChange={event => setBuffer(event.target.value)} /></label>
    </div>
    <p className="card-sub">Расчёт по выкупам за 28 полных дней и доступному остатку на складах ВБ.</p>
    {!result && <p role="status">Загружаем остатки и выкупы ВБ…</p>}
    <ReportRefreshError report={result} />
    {result?.data?.shops.length === 0 && <p>Выберите магазин ВБ.</p>}
    {result?.data?.shops.map(shop => {
      const rows = (shop.rows ?? []).flatMap(row => {
        if (!valid || (article && String(row.article) !== article) || typeof row.available !== 'number' || row.available < 0
          || typeof row.sold !== 'number' || row.sold <= 0) return [];
        const daily = row.sold / 28;
        const acceptance = shop.acceptance ? shop.acceptance[String(row.article)] ?? 0 : null;
        const need = Math.max(0, Math.ceil(row.sold * days / 28) - row.available - (acceptance ?? 0));
        const entry = { article: String(row.article ?? ''), title: String(row.title ?? ''), available: row.available, daily, acceptance, need };
        estimates.set(shop.id + ':' + entry.article, { quantity: need, horizon: Number(horizon), buffer: Number(buffer),
          available: row.available, incoming: acceptance, sourceAt: shop.sync?.updatedAt, daily });
        return need ? [entry] : [];
      }).sort((a, b) => a.available / a.daily - b.available / b.daily || b.need - a.need);
      return <section key={shop.id} className="section-data-action">
        <h4>ВБ · {shop.name}</h4>
        {shop.error && <p role="status">{shop.error}</p>}
        {shop.sync?.stale && <p className="card-sub">По последней выгрузке · {inventoryDate(shop.sync.updatedAt)}</p>}
        {shop.more && <p className="card-sub">Показана часть товарных остатков.</p>}
        {shop.rows && <p className="card-sub">{shop.acceptance ? 'Учтено ещё не принятое количество в поставках на приёмке.'
          : 'Расчёт без учёта поставок. Полный состав поставок на приёмке пока недоступен.'}</p>}
        {!!rows.length && <SortableTable label={'Пополнение ВБ · ' + shop.name} rows={rows} rowKey={row => String(row.article)} columns={[
          { key: 'article', title: 'Артикул ВБ', value: row => row.article },
          { key: 'title', title: 'Товар', value: row => row.title },
          { key: 'available', title: 'Доступно, шт.', numeric: true, value: row => row.available },
          { key: 'acceptance', title: 'На приёмке, шт.', numeric: true, value: row => row.acceptance },
          { key: 'daily', title: 'Выкупов в день', numeric: true, value: row => row.daily, render: row => formatField(row.daily) },
          { key: 'days', title: 'Запаса, дн.', numeric: true, value: row => row.available / row.daily, render: row => formatField(row.available / row.daily) },
          { key: 'need', title: 'Пополнить, шт.', numeric: true, value: row => row.need },
          { key: 'pick', title: 'В список', sortable: false, value: () => null, render: row => {
            const key = shop.id + ':' + row.article;
            const item = { key, shop: 'ВБ · ' + shop.name, title: row.title || row.article, estimate: estimates.get(key)! };
            return <input type="checkbox" aria-label={'Добавить в список · ' + (row.title || row.article)}
              disabled={!draft.allowed(item.key)}
              checked={draft.items.some(entry => entry.key === item.key)} onChange={event => draft.pick(item, event.target.checked)} />;
          } },
        ]} />}
        {shop.rows && !rows.length && <p>{valid ? 'По доступным данным потребность в пополнении не выявлена.' : 'Проверьте количество дней.'}</p>}
      </section>;
    })}
    <ReplenishmentDraft draft={draft} estimates={estimates} />
  </div>;
}

function FboReplenishment({ store, region, article }: { store: string; region?: string; article?: string }) {
  const result = useInventory('platform-stock', store, 0);
  const draft = useReplenishmentDraft('ozon',store);
  const { workspace } = useCollaboration();
  const canDraft = workspace?.role === 'owner' || workspace?.role === 'admin';
  const [draftProposal, setDraftProposal] = useState<{ shop: Shop; row?: Replenishment; choices: Replenishment[] }>();
  const [horizon, setHorizon] = useState('14');
  const [buffer, setBuffer] = useState('7');
  const [limit, setLimit] = useState(30);
  const days = Number(horizon) + Number(buffer);
  const valid = /^\d+$/.test(horizon) && /^\d+$/.test(buffer) && Number(horizon) >= 1 && Number(horizon) <= 90 && Number(buffer) <= 30;
  const shops = result?.data?.shops.filter(shop => shop.marketplace === 'ozon');
  const estimates = new Map<string, ReplenishmentEstimate>();
  const match = (value: string | number | null | undefined, target?: string) =>
    !target || String(value ?? '').trim().toLocaleLowerCase('ru-RU') === target.trim().toLocaleLowerCase('ru-RU');
  return <div className="section-data-action">
    <h3>Планирование пополнения Ozon FBO</h3>
    {(region || article) && <p className="card-sub">{[region, article].filter(Boolean).join(' · ')}</p>}
    <div className="form-grid">
      <label>Горизонт пополнения, дней<input type="number" min={1} max={90} step={1} value={horizon} onChange={event => setHorizon(event.target.value)} /></label>
      <label>Страховой запас, дней<input type="number" min={0} max={30} step={1} value={buffer} onChange={event => setBuffer(event.target.value)} /></label>
    </div>
    <p className="card-sub">Потребность за выбранные дни считаем по среднесуточным продажам Ozon в кластере за 28 дней. Вычитаем доступный остаток и поставки в пути.</p>
    {!valid && <p role="status">Укажите горизонт от 1 до 90 дней и страховой запас от 0 до 30 дней.</p>}
    {!result && <p role="status">Загружаем остатки и продажи Ozon…</p>}
    <ReportRefreshError report={result} />
    {shops?.length === 0 && <p>Для расчёта выберите подключённый магазин Ozon.</p>}
    {valid && shops?.map(shop => {
      const available = shop.rows?.filter(row => match(row.region, region) && match(row.article, article));
      const calculations = available ? replenishment(available, days) : [];
      const choices = (shop.rows ?? []).flatMap(row => {
        const sku = Number(row.sku), clusterId = Number(row.clusterId);
        if (!Number.isSafeInteger(sku) || sku <= 0 || !Number.isSafeInteger(clusterId) || clusterId <= 0 || !row.region) return [];
        return [{ article: String(row.article ?? sku), title: String(row.title ?? ''), region: String(row.region),
          sku, clusterId, demand: 0, transit: 0, available: 0, quantity: 1 }];
      });
      for (const row of calculations) estimates.set(shop.id + ':' + row.article + ':' + row.clusterId, {
        quantity: row.quantity, horizon: Number(horizon), buffer: Number(buffer), available: row.available,
        incoming: row.transit, sourceAt: shop.sync?.updatedAt, daily: row.demand,
      });
      const suggestions = calculations.filter(row => row.quantity > 0)
        .sort((a, b) => a.available / a.demand - b.available / b.demand || b.quantity - a.quantity);
      return <div className="section-data-action" key={shop.id}>
        <h4>Ozon · {shop.name}</h4>
        {canDraft && choices.length > 0 && <button type="button" className="btn btn-primary"
          onClick={() => setDraftProposal({ shop, choices })}>Новая прямая поставка Ozon</button>}
        {shop.error && <p role="status">{shop.error}</p>}
        {shop.sync?.stale && <p className="card-sub">Расчёт по последней доступной выгрузке.</p>}
        {available && !suggestions.length && <p>Для этого отбора нет рекомендаций. Они появляются при нехватке запаса и наличии данных о продажах, остатке и поставках в пути.</p>}
        {!!suggestions.length && <SortableTable label={'Пополнение · ' + shop.name} rows={suggestions} limit={limit}
          rowKey={row => row.article + ':' + row.region} columns={[
            { key: 'article', title: 'Товар', value: row => row.article, render: row => <>{row.article}{row.title && <div className="card-sub">{row.title}</div>}</> },
            { key: 'region', title: 'Кластер', value: row => row.region },
            { key: 'demand', title: 'Продаж в день', value: row => row.demand, numeric: true, render: row => formatField(row.demand) },
            { key: 'available', title: 'Доступно, шт.', value: row => row.available, numeric: true, render: row => formatField(row.available) },
            { key: 'days', title: 'Запаса, дн.', value: row => row.available / row.demand, numeric: true,
              render: row => formatField(row.available / row.demand) },
            { key: 'transit', title: 'В пути, шт.', value: row => row.transit, numeric: true, render: row => formatField(row.transit) },
            { key: 'quantity', title: 'Пополнить, шт.', value: row => row.quantity, numeric: true, render: row => <strong>{formatField(row.quantity)}</strong> },
            { key: 'pick', title: 'В список', sortable: false, value: () => null, render: row => {
              const key = shop.id + ':' + row.article + ':' + row.clusterId;
              const item = { key, shop: 'Ozon · ' + shop.name + ' · ' + row.region,
                title: row.title || row.article, estimate: estimates.get(key)! };
              return <input type="checkbox" aria-label={'Добавить в список · ' + (row.title || row.article) + ' · ' + row.region}
                disabled={!draft.allowed(item.key)}
                checked={draft.items.some(entry => entry.key === item.key)} onChange={event => draft.pick(item, event.target.checked)} />;
            } },
            ...(canDraft ? [{ key: 'draft', title: 'Поставка', sortable: false, value: () => null, render: (row: Replenishment) =>
              row.sku > 0 && Number.isSafeInteger(row.sku) && row.clusterId > 0 && Number.isSafeInteger(row.clusterId) &&
              <button type="button" className="btn btn-outline" onClick={() => setDraftProposal({ shop, row, choices })}>Подготовить черновик</button> }] : []),
          ]} />}
        {shop.more && <p className="card-sub">Расчёт охватывает товары из доступной части выгрузки.</p>}
        {suggestions.length > limit && <button className="btn btn-card-action" type="button" onClick={() => setLimit(current => current + 30)}>Показать ещё</button>}
      </div>;
    })}
    <ReplenishmentDraft draft={draft} estimates={estimates} />
    {draftProposal && <OzonDirectDraft store={draftProposal.shop} proposal={draftProposal.row} choices={draftProposal.choices} onClose={() => setDraftProposal(undefined)} />}
  </div>;
}

function ExpandReport({ source, store }: { source: string; store: string }) {
  const query = new URLSearchParams(useSearch());
  const [open, setOpen] = useState(source === 'supplies' && query.has('returnSupply') || query.get('report') === source);
  return <details className="section-data-action" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{reports[source]!.title}</summary>
    {open && <InventoryReport key={store} source={source} store={store} />}
  </details>;
}

export function SellerDeliveryReports({ store }: { store: string }) {
  return <>
    <p className="card-sub">ВБ · новые задания на сборку. В каждом списке указано время последней загрузки по Москве.</p>
    <ExpandReport source="wb-pickup" store={store} />
    <ExpandReport source="wb-dbs" store={store} />
    <ExpandReport source="wb-dbw" store={store} />
  </>;
}

export default function Inventory() {
  const [, navigate] = useLocation();
  const query = new URLSearchParams(useSearch());
  const store = query.get('store') ?? localStorage.getItem('navigator-active-store-id') ?? '';
  const region = query.get('region') ?? '';
  const article = query.get('article') ?? '';
  const section = query.get('section') ?? (region || article ? 'supplies' : window.location.hash.slice(11));
  const selectedSection = sections.find(([id]) => id === 'inventory-' + section)?.[0];
  const [stores, setStores] = useState<{ id: number; storeName: string; marketplace: string }[]>([]);
  const selectedMarket = stores.find(item => String(item.id) === store)?.marketplace;
  const { workspace } = useCollaboration();
  const me = workspace?.members.find(member => member.userId === workspace.currentUserId);
  const finance = me?.canSeeFinance || workspace?.role === 'owner' || workspace?.role === 'admin';
  useEffect(() => {
    const controller = new AbortController();
    void workspaceRequest<{ stores: typeof stores }>('/api/marketplace/stores', { signal: controller.signal })
      .then(data => setStores(data.stores)).catch(() => undefined);
    return () => controller.abort();
  }, []);
  return <div className="sales-details inventory-page">
    <div className="page-header">
      <h1>Запасы и поставки</h1>
      <label className="form-field"><span>Магазин</span>
        <select value={store} onChange={event => {
          const filters = new URLSearchParams(query);
          if (section) filters.set('section', section);
          filters.set('store', event.target.value);
          for (const key of ['returnSupply', 'region', 'article']) filters.delete(key);
          navigate('/inventory?' + filters);
        }}>
          <option value="">Все магазины</option>
          {store && !stores.some(item => String(item.id) === store) && <option value={store}>Выбранный магазин</option>}
          {stores.map(item => <option key={item.id} value={item.id}>{item.marketplace === 'ozon' ? 'Ozon' : 'ВБ'} · {item.storeName}</option>)}
        </select>
      </label>
    </div>
    {(!selectedSection || selectedSection === "inventory-overview") && <section className="card" id="inventory-overview">
      <h2>Обзор</h2>
      <InventoryReport source="platform-stock" store={store} overview="stock" />
      <InventoryReport source="supplies" store={store} overview="supplies" />
    </section>}
    {!selectedSection && sections.slice(1).map(([id, title]) => <section className="card" key={id}>
      <h2>{title}</h2>
      <p className="card-sub">{{
        'inventory-stock': 'Остатки площадок и складов продавца',
        'inventory-supplies': 'Поставки к действию и расчёт пополнения',
        'inventory-warehouses': 'Склады, маршруты и вывоз с вашего склада',
        'inventory-rates': 'Тарифы логистики площадок',
        'inventory-placement': 'Фактические начисления за размещение товаров Ozon FBO',
        'inventory-pickup-returns': 'Товары, которые можно забрать в пункте выдачи',
        'inventory-removal': 'Заявки и товары к вывозу',
      }[id]}</p>
      <Link className="btn btn-card-action" href={'/inventory?' + new URLSearchParams({ section: id.slice(10), store })}>Открыть «{title}» →</Link>
    </section>)}
    {selectedSection === "inventory-stock" && <section className="card" id="inventory-stock">
      <h2>Остатки</h2>
      <ExpandReport source="platform-stock" store={store} />
      <ExpandReport source="seller-stock" store={store} />
    </section>}
    {selectedSection === "inventory-supplies" && <section className="card" id="inventory-supplies">
      <h2>Поставки</h2>
      <ReplenishmentPriority key={store} store={store} market={selectedMarket} />
      {selectedMarket !== 'wildberries' && <FboReplenishment store={store} region={region} article={article} />}
      {selectedMarket !== 'ozon' && <WbReplenishment store={store} article={article} />}
      <ExpandReport source="supplies" store={store} />
      <WbSupplyDrafts key={store} stores={stores.filter(item => item.marketplace === 'wildberries' && (!store || String(item.id) === store))}
        canEdit={workspace?.role === 'owner' || workspace?.role === 'admin'} />
      <WbFbsSupplies key={'fbs:' + store}
        stores={stores.filter(item => item.marketplace === 'wildberries' && (!store || String(item.id) === store))}
        canEdit={workspace?.role === 'owner' || workspace?.role === 'admin'} />
      {selectedMarket !== 'ozon' && <a className="btn btn-card-action" href="https://seller.wildberries.ru/">Открыть кабинет ВБ для бронирования</a>}
    </section>}
    {selectedSection === "inventory-warehouses" && <section className="card" id="inventory-warehouses">
      <h2>Склады и фулфилмент</h2>
      <ExpandReport source="warehouses" store={store} />
      {stores.some(item => item.marketplace === 'ozon' && (!store || String(item.id) === store)) && <>
        <ExpandReport source="ozon-logistics" store={store} />
        <ExpandReport source="ozon-pickup-planning" store={store} />
        <ExpandReport source="ozon-pickup-history" store={store} />
      </>}
    </section>}
    {selectedSection === "inventory-rates" && <section className="card" id="inventory-rates">
      <h2>Тарифы логистики</h2>
      {finance ? <>
        {['box', 'pallet', 'return'].map(source => <ExpandReport source={source} store={store} key={source} />)}
      </> : <p className="card-sub">Тарифы доступны пользователям с правом просмотра финансов.</p>}
    </section>}
    {selectedSection === "inventory-placement" && <section className="card" id="inventory-placement">
      <h2>Стоимость размещения Ozon</h2>
      {finance ? <>
        {stores.filter(item => item.marketplace === 'ozon' && (!store || String(item.id) === store)).map(item =>
          <Link className="btn btn-card-action" key={item.id} href={'/inventory/ozon-placement/' + item.id + '?return=inventory'}>
            Стоимость размещения Ozon FBO · {item.storeName}
          </Link>)}
        {!stores.some(item => item.marketplace === 'ozon' && (!store || String(item.id) === store)) && <p>Выберите подключённый магазин Ozon.</p>}
      </> : <p className="card-sub">Для просмотра начислений нужен доступ к финансам.</p>}
    </section>}
    {selectedSection === "inventory-removal" && <section className="card" id="inventory-removal">
      <h2>Вывоз и списания</h2>
      <ExpandReport source="removal-stock" store={store} />
      <ExpandReport source="removal-supply" store={store} />
      <div className="header-actions">
        <a className="btn btn-outline" href="https://seller.ozon.ru/">Открыть кабинет Ozon</a>
        <a className="btn btn-outline" href="https://seller.wildberries.ru/">Открыть кабинет ВБ</a>
      </div>
    </section>}
    {selectedSection === "inventory-pickup-returns" && <section className="card" id="inventory-pickup-returns">
      <h2>Возвраты к получению</h2>
      {(!store || stores.some(item => String(item.id) === store && item.marketplace === 'ozon')) &&
        <InventoryReport key={'ozon' + store} source="ozon-pvz-returns" store={store} />}
      {(!store || stores.some(item => String(item.id) === store && item.marketplace === 'wildberries')) && <>
        <InventoryReport key={'wb' + store} source="wb-pvz-returns" store={store} />
        <p className="card-sub">QR-код для выдачи находится в разделе «Заказы» на сайте или в приложении Wildberries для покупателей.</p>
        <a className="btn btn-card-action" href="https://seller.wildberries.ru/instructions/ru/ru/material/item-returns-to-seller-from-wb-warehouse">Как открыть QR-код ВБ →</a>
      </>}
    </section>}
  </div>;
}
