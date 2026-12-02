import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { workspaceRequest } from '@/lib/collaboration-api';

type Notice = { id: string; title: string; body: string; date: string };
type Shop = { id: number; name: string; marketplace: string; error?: string; waiting?: boolean; notices?: Notice[];
  sync?: { updatedAt: string | null; stale: boolean; state: string } };
type Dataset = { storeId: number; storeName: string; marketplace: string; kind: string; state: string;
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
  'ozon-ad-phrases': 'Поисковые фразы рекламы Ozon',
  'supply-detail': 'Карточка поставки', documents: 'Документы товаров Ozon', 'ozon-seller-actions': 'Акции продавца Ozon', buyouts: 'Выкупы' };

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

function NoticeList({ path, label }: { path: string; label: string }) {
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
      {shop.notices?.map(notice => <details key={notice.id}>
        <summary>{notice.title} · {readDate(notice.date)}</summary>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{notice.body}</p>
      </details>)}
    </section>)}
  </section>;
}

export default function StoreEvents() {
  const tab = new URLSearchParams(useSearch()).get('tab') === 'orders' ? 'orders' : 'notices';
  return <>
    <div className="page-header"><h1>События магазинов</h1></div>
    <div className="tabs" aria-label="События магазинов">
      <Link className={'btn ' + (tab === 'notices' ? 'btn-primary' : 'btn-outline')} href="/events" aria-current={tab === 'notices' ? 'page' : undefined}>Важное от площадок</Link>
      <Link className={'btn ' + (tab === 'orders' ? 'btn-primary' : 'btn-outline')} href="/events?tab=orders" aria-current={tab === 'orders' ? 'page' : undefined}>Статусы заказов</Link>
    </div>
    {tab === 'orders' ? <NoticeList path="/api/marketplace/notices/orders" label="Последние статусы заказов"
    /> : <NoticeList path="/api/marketplace/notices" label="Важное от площадок" />}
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
      {!!result?.value?.datasets.length && <div style={{ overflowX: 'auto' }}>
        <table><thead><tr><th scope="col">Магазин</th><th scope="col">Данные</th><th scope="col">Состояние</th><th scope="col">Последняя загрузка</th><th scope="col">Следующая попытка</th></tr></thead>
          <tbody>{result.value.datasets.map((item, index) => <tr key={item.storeId + ':' + item.kind + ':' + index}>
            <td>{nameOf(item.marketplace)} · {item.storeName}</td><td>{datasetName[item.kind] ?? item.kind}</td>
            <td>{item.state === 'ready' && item.error ? 'Часть данных недоступна' : stage[item.state] ?? 'Состояние неизвестно'}
              {item.error && <small className="integration-detail">{item.error}</small>}
              {item.state !== 'ready' && item.hasSavedResult && <small className="integration-detail">Предыдущие данные сохранены</small>}</td><td>{readDate(item.sourceUpdatedAt)}</td>
            <td>{item.state === 'ready' || item.state === 'blocked' ? '—' : readDate(item.nextAttemptAt)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
    <NoticeList path="/api/marketplace/integrations/notices" label="Изменения API ВБ и Ozon" />
  </>;
}
