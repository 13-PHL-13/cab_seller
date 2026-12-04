import SortableTable from '@/components/SortableTable';
import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { workspaceRequest } from '@/lib/collaboration-api';

type Notice = { id: string; title: string; body: string; date: string };
type Shop = { id: number; name: string; marketplace: string; error?: string; waiting?: boolean; notices?: Notice[];
  sync?: { updatedAt: string | null; stale: boolean; state: string } };
type Dataset = { storeId: number; storeName: string; marketplace: string; kind: string; source?: string | null; state: string;
  sourceUpdatedAt: string | null; nextAttemptAt: string; hasSavedResult: boolean; error?: string | null };
const readDate = (value?: string | null) => value
  ? /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('.') : new Date(value).toLocaleString('ru-RU')
  : '—';
const nameOf = (platform: string) => platform === 'ozon' ? 'Ozon' : 'ВБ';
const stage: Record<string, string> = { ready: 'Загружено', running: 'Загружается', queued: 'В очереди', waiting: 'Ожидает повтора', blocked: 'Требуется проверка' };
const datasetName: Record<string, string> = { snapshot: 'Дашборд', finance: 'Финансы', 'finance-balance': 'Балансы и выплаты',
  catalog: 'Каталог', orders: 'Заказы', promotion: 'Продвижение', 'catalog-prices': 'Цены', attention: 'Требует внимания',
  inventory: 'Запасы и поставки', quality: 'Качество и штрафы', notices: 'Новости и уведомления', 'wb-order-feed': 'Лента заказов ВБ',
  'wb-inbox': 'Отзывы и вопросы ВБ', 'wb-chat-events': 'Чаты ВБ', 'wb-funnel-day': 'Воронка ВБ за день', 'wb-funnel-week': 'Воронка ВБ за неделю',
  'search-terms': 'Поисковые запросы', 'campaign-details': 'Настройки кампании', 'action-products': 'Товары акции',
  placement: 'Стоимость размещения FBO', 'buyer-price': 'Цены на витрине Ozon', subscription: 'Тариф Ozon', 'wb-finance-documents': 'Финансовые документы ВБ',
  'ozon-ad-phrases': 'Поисковые фразы рекламы Ozon', 'wb-cluster-settings': 'Ставки и минус-фразы ВБ',
  'supply-detail': 'Карточка поставки', documents: 'Документы товаров Ozon', 'ozon-seller-actions': 'Акции продавца Ozon', buyouts: 'Выкупы' };

const sourceName: Record<string, string> = {
  'platform-stock': 'Остатки на складах площадки', 'seller-stock': 'Остатки на складах продавца',
  'wb-stock-summary': 'Остатки ВБ по товарам и выкупы', 'ozon-campaign-stock': 'Остатки Ozon FBO для кампаний',
  'ozon-pvz-returns': 'Возвраты Ozon к получению', 'wb-pvz-returns': 'Возвраты ВБ к получению',
  'wb-warehouse-remains': 'Резервный складской отчёт ВБ',
  'ozon-sellable-stock': 'Остатки товаров Ozon в продаже',
  supplies: 'Поставки', warehouses: 'Склады', 'removal-stock': 'Вывоз со склада Ozon', 'removal-supply': 'Вывоз с поставки Ozon',
  reviews: 'Доступ к отзывам Ozon', questions: 'Доступ к вопросам Ozon',
  billing: 'Рекламный баланс', 'daily-limit': 'Дневной лимит рекламы', products: 'Товары кампании', objects: 'Объекты кампании',
};
const diagnose = (item: Dataset) => {
  const detail = item.error?.split('Данные загружаются в фоне.')[0].trim();
  if (item.marketplace === 'wildberries' && item.source === 'platform-stock' && detail?.includes('403')) {
    return 'ВБ отклонил отчёт по складам (HTTP 403). Для детализации нужен ключ «Аналитика»: персональный, сервисный или базовый с секретом.';
  }
  return detail;
};

function useStoreReport<T>(path: string, shouldRetry?: (value: T) => boolean) {
  const [result, setResult] = useState<{ path: string; value?: T; error?: string }>();
  useEffect(() => {
    const abort = new AbortController();
    let timer: number | undefined;
    const filter = localStorage.getItem('navigator-active-store-id');
    async function load() {
      try {
        const value = await workspaceRequest<T>(path + (filter ? '?' + new URLSearchParams({ storeId: filter }) : ''), { signal: abort.signal });
        if (abort.signal.aborted) return;
        setResult({ path, value });
        if (shouldRetry?.(value)) timer = window.setTimeout(load, 30_000);
      } catch (error) {
        if (!abort.signal.aborted) setResult({ path, error: error instanceof Error ? error.message : 'Не удалось получить данные.' });
      }
    }
    void load();
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [path, shouldRetry]);
  return result?.path === path ? result : undefined;
}

const pending = (result: { shops: Shop[] }) => result.shops.some(shop => shop.waiting || (shop.sync?.stale && shop.sync.state !== 'blocked'));

function NoticeList({ path, label, details }: { path: string; label: string; details?: string }) {
  const result = useStoreReport<{ shops: Shop[] }>(path, pending);
  return <section className="card" aria-label={label}>
    <h2>{label}</h2>
    {!result && <p role="status">Загружаем сообщения…</p>}
    {result?.error && <p role="status">{result.error}</p>}
    {result?.value?.shops.length === 0 && <p>Подключите магазин, чтобы увидеть сообщения.</p>}
    {result?.value?.shops.map(shop => <section key={shop.id} className="section-data-action">
      <h3>{nameOf(shop.marketplace)} · {shop.name}</h3>
      {shop.error && <p role="status">{shop.error}</p>}
      {shop.sync?.updatedAt && <p className="card-sub">Последняя загрузка {readDate(shop.sync.updatedAt)}</p>}
      {shop.notices?.length === 0 && !shop.error && <p>За этот период сообщений нет.</p>}
      {details ? <ul>{shop.notices?.slice(0, 3).map(notice => <li key={notice.id}>{notice.title} · {readDate(notice.date)}</li>)}</ul>
        : shop.notices?.map(notice => <details key={notice.id}>
        <summary>{notice.title} · {readDate(notice.date)}</summary>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{notice.body}</p>
      </details>)}
    </section>)}
    {details && <Link className="btn btn-card-action" href={details}>Подробнее →</Link>}
  </section>;
}

const eventReports = [
  { tab: 'notices', path: '/api/marketplace/notices', label: 'Важное от площадок' },
  { tab: 'orders', path: '/api/marketplace/notices/orders', label: 'Статусы заказов' },
];

export default function StoreEvents() {
  const tab = new URLSearchParams(useSearch()).get('tab');
  const selected = eventReports.find(report => report.tab === tab);
  return <>
    <div className="page-header"><h1>{selected?.label ?? 'События магазинов'}</h1></div>
    {(selected ? [selected] : eventReports).map(report => <NoticeList key={report.tab} path={report.path} label={report.label}
      details={selected ? undefined : '/events?tab=' + report.tab} />)}
  </>;
}

const pendingDatasets = ({ datasets }: { datasets: Dataset[] }) => datasets.some(item => ['queued', 'running', 'waiting'].includes(item.state));

export function IntegrationStatus() {
  const result = useStoreReport<{ datasets: Dataset[] }>('/api/marketplace/integrations/status', pendingDatasets);
  return <>
    <div className="page-header"><h1>Состояние интеграций</h1></div>
    <section className="card">
      <h2>Загрузки за последние сутки</h2>
      {!result && <p role="status">Получаем состояние загрузок…</p>}
      {result?.error && <p role="status">{result.error}</p>}
      {result?.value?.datasets.length === 0 && <p>За последние сутки загрузок не было.</p>}
      {!!result?.value?.datasets.length && <SortableTable label="Загрузки за последние сутки" rows={result.value.datasets}
        rowKey={item => item.storeId + ':' + item.kind + ':' + result.value!.datasets.indexOf(item)}
        columns={[
          { key: 'shop', title: 'Магазин', value: item => nameOf(item.marketplace) + ' · ' + item.storeName },
          { key: 'data', title: 'Данные', value: item => (item.source && sourceName[item.source]) || datasetName[item.kind] || item.kind },
          { key: 'state', title: 'Состояние', value: item => stage[item.state],
            render: item => <>{item.state === 'ready' && item.error ? 'Часть данных недоступна' : stage[item.state] ?? 'Состояние неизвестно'}
              {diagnose(item) && <small className="integration-detail">{diagnose(item)}</small>}
              {item.state !== 'ready' && item.hasSavedResult && <small className="integration-detail">Предыдущие данные сохранены</small>}</> },
          { key: 'loaded', title: 'Последняя загрузка', value: item => item.sourceUpdatedAt, render: item => readDate(item.sourceUpdatedAt) },
          { key: 'retry', title: 'Следующая попытка', value: item => item.state === 'ready' || item.state === 'blocked' ? null : item.nextAttemptAt,
            render: item => item.state === 'ready' || item.state === 'blocked' ? '—' : readDate(item.nextAttemptAt) },
        ]} />}
    </section>
    <NoticeList path="/api/marketplace/integrations/notices" label="Изменения API ВБ и Ozon" />
  </>;
}
