import SortableTable from '@/components/SortableTable';
import type { SortColumn } from '@/components/SortableTable';
import { useEffect, useState } from 'react';
import { Link, useSearch } from 'wouter';
import { useSavedReport } from '@/lib/use-saved-report';
import { formatMoscowDateTime, formatNumber } from '@/lib/format';
import ReportRefreshError from '@/components/ReportRefreshError';
import { useCollaboration } from '@/components/CollaborationProvider';
import { getMarketplaceStores, type MarketplaceStore } from '@/lib/marketplace-api';
import type { WorkspaceStore } from '@/lib/workspace-api';
import SourceTask, { taskSourceKey, useSourceTaskLinks, type EventReminder } from '@/components/SourceTask';
import './section-data.css';

import { datasetName, sourceName, integrationProblemLabel } from '@/lib/integration-labels';

type Notice = { id: string; title: string; body: string; date: string; orderNumber?: string; category?: string; action?: string };
const officialNewsHosts = new Set(['dev.ozon.ru', 'docs.ozon.ru', 'seller.ozon.ru', 'dev.wildberries.ru', 'seller.wildberries.ru']);
function officialNewsLink(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && officialNewsHosts.has(url.hostname) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
const cleanNotice = (value: string) => value.replace(/<\/?(?:p|div|br|li|ul|ol|strong|b|em|i)\b[^>]*>/gi, ' ')
  .replace(/^(?:#{1,6}\s+|>\s*)/gm, '').replace(/\*\*|__|`/g, '');
function NoticeText({ text }: { text: string }) {
  const parts = cleanNotice(text).split(/(\[[^\]\n]+\]\(https:\/\/[^\s)]+\)|https:\/\/[^\s<>"')]+)/gu);
  return <p className="store-notice-copy">{parts.map((part, index) => {
    const mark = /^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/.exec(part);
    const url = officialNewsLink(mark?.[2] ?? part.replace(/[.,;:!?]+$/, ''));
    return url ? <a key={index} href={url} target="_blank" rel="noreferrer">{mark?.[1] ?? 'Источник площадки'}</a>
      : mark?.[1] ?? part;
  })}</p>;
}
type Shop = { id: number; name: string; marketplace: string; error?: string; waiting?: boolean; notices?: Notice[];
  sync?: { updatedAt: string | null; stale: boolean; state: string } };
type Dataset = { storeId: number; storeName: string; marketplace: string; kind: string; source?: string | null; state: string;
  problem?: 'subscription' | 'credential' | 'permission' | 'rate-limit' | 'transport' | 'provider' | 'response-shape' | null;
  from?: string | null; to?: string | null; lastRequestedAt?: string;
  currentConfiguration?: boolean;
  sourceUpdatedAt: string | null; nextAttemptAt: string; hasSavedResult: boolean; hasPartialProgress?: boolean; error?: string | null;
  completedAt?: string | null; actionId?: string | number | null; sourceVersion?: string | number | null;
  resultCount?: number | null };
const readDate = (value?: string | null) => value
  ? /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split('-').reverse().join('.') : new Date(value).toLocaleString('ru-RU')
  : '—';
const nameOf = (platform: string) => platform === 'ozon' ? 'Ozon' : 'ВБ';
const stage: Record<string, string> = { ready: 'Загружено', running: 'Загружается', queued: 'В очереди', waiting: 'Ожидает повтора', blocked: 'Требуется проверка', paused: 'На паузе' };
const diagnose = (item: Dataset) => {
  const detail = item.error?.split('Данные загружаются в фоне.')[0].trim();
  if (item.marketplace === 'wildberries' && item.source === 'platform-stock' && detail?.includes('403')) {
    return 'ВБ отклонил отчёт по складам (HTTP 403). Для детализации нужен ключ «Аналитика»: персональный, сервисный или базовый с секретом. При доступной резервной сводке остатки показаны по товару целиком.';
  }
  if (item.marketplace === 'wildberries' && item.source === 'seller-stock' && detail?.includes('403')) {
    return 'ВБ отклонил детализацию остатков продавца. Для этого метода нужен персональный или сервисный ключ «Аналитика».';
  }
  return detail;
};
const apiDate = (value?: string | null) => value && !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ? formatMoscowDateTime(value) : readDate(value);
const sourceKey = (item: Dataset) => [item.storeId, item.kind, item.source ?? ''].join(':');
const datasetNameFor = (item: Dataset) => item.source && item.marketplace === 'wildberries' && ['reviews', 'questions'].includes(item.source)
  ? item.source === 'questions' ? 'Доступ к вопросам ВБ' : 'Доступ к отзывам ВБ'
  : (item.source && sourceName[item.source]) || datasetName[item.kind] || item.kind;
const isSubscription = (item: Dataset) => item.problem === 'subscription' ||
  (!item.problem && item.marketplace === 'ozon' && /ограничения подписки/i.test(item.error ?? ''));
const statusText = (item: Dataset) => item.state === 'paused' ? 'На паузе' : isSubscription(item) ? 'Ограничение тарифа'
  : item.problem === 'response-shape' ? integrationProblemLabel(item.problem)!
  : item.problem === 'credential' ? 'Площадка отклонила ключ'
  : item.problem === 'permission' ? 'Не хватает доступа к источнику'
  : item.problem === 'rate-limit' && item.state === 'waiting' ? 'Ждём разрешённый интервал'
  : item.problem === 'transport' && item.state === 'waiting' ? 'Площадка не отвечает'
  : item.state === 'ready' && item.error ? 'Часть данных недоступна'
  : item.state === 'ready' && item.resultCount === 0 ? 'Загружено · записей нет'
  : stage[item.state] ?? 'Состояние неизвестно';
const retryTime = (item: Dataset) => item.state === 'paused' || ['ready', 'blocked'].includes(item.state) && !isSubscription(item) ? null : item.nextAttemptAt;
function diagnosticLink(item: Dataset) {
  if (!item.error && !item.problem || item.state === 'ready' || item.currentConfiguration === false) return null;
  return <Link className="integration-detail" href={"/support?" + new URLSearchParams({
    section: "Состояние интеграций", source: item.source ?? item.kind, problem: item.problem ?? "provider", at: new Date().toISOString(),
  })}>Подготовить диагностику →</Link>;
}
const integrationAction = (item: Dataset) => {
  const error = item.error ?? '';
  if (!error && !item.problem) return null;
  if (isSubscription(item)) {
    return <small className="integration-detail">Проверка доступа выполняется автоматически. Данные из доступных источников остаются в отчётах.</small>;
  }
  if (item.problem === 'credential' || item.problem === 'permission' || !item.problem && /HTTP (401|403)/.test(error)) {
    return <Link className="integration-detail" href={'/settings?section=api#connection-store-' + item.storeId}>Проверить подключение этого магазина →</Link>;
  }
  if (item.state === 'waiting' && (item.problem === 'rate-limit' || !item.problem && /интервал|HTTP 429/i.test(error))) {
    return <small className="integration-detail">Сервис повторит загрузку после разрешённого интервала.</small>;
  }
  if (item.state === 'waiting' && (item.problem === 'transport' || !item.problem &&
    item.source === 'ozon-pvz-returns' && /тайм|DNS|сетев|TLS|TCP|истекло/i.test(error))) {
    return <small className="integration-detail">Проверка соединения и повтор выполняются автоматически.</small>;
  }
  return null;
};

function currentDatasets(datasets: Dataset[]) {
  const groups = new Map<string, Dataset>();
  for (const item of datasets) {
    const key = sourceKey(item);
    const existing = groups.get(key);
    const itemDate = item.to ?? item.from ?? '';
    const existingDate = existing?.to ?? existing?.from ?? '';
    const itemTime = Date.parse(item.lastRequestedAt ?? item.sourceUpdatedAt ?? '') || 0;
    const existingTime = Date.parse(existing?.lastRequestedAt ?? existing?.sourceUpdatedAt ?? '') || 0;
    if (!existing || itemDate > existingDate || (itemDate === existingDate && itemTime > existingTime)) groups.set(key, item);
  }
  return [...groups.values()];
}

const integrationColumns: SortColumn<Dataset>[] = [
  { key: 'shop', title: 'Магазин', value: item => nameOf(item.marketplace) + ' · ' + item.storeName },
  { key: 'data', title: 'Источник', value: datasetNameFor, render: item => <>
    {item.actionId != null ? <Link href={`/promotion/actions/${item.storeId}/${encodeURIComponent(String(item.actionId))}`}>
      {datasetNameFor(item)} · акция № {item.actionId}</Link> : datasetNameFor(item)}
    {item.sourceVersion != null && <small className="integration-detail">Версия источника {item.sourceVersion}</small>}
  </> },
  { key: 'period', title: 'Период запроса', value: item => item.to ?? item.from,
    render: item => item.from && item.to && item.from !== item.to ? readDate(item.from) + ' — ' + readDate(item.to) : readDate(item.to ?? item.from) },
  { key: 'state', title: 'Состояние', value: statusText, render: item => <>
    {statusText(item)}
    {diagnose(item) && <small className="integration-detail">{diagnose(item)}</small>}
    {item.state !== 'ready' && item.hasSavedResult && <small className="integration-detail">Предыдущие данные сохранены</small>}
    {item.hasPartialProgress && <small className="integration-detail">Есть частичный результат</small>}
    {item.currentConfiguration === false
      ? <small className="integration-detail">Предыдущие настройки подключения</small> : integrationAction(item)}
    {diagnosticLink(item)}
  </> },
  { key: 'loaded', title: 'Последняя сборка', value: item => item.completedAt, render: item => apiDate(item.completedAt) },
  { key: 'source-at', title: 'Данные источника на', value: item => item.sourceUpdatedAt, render: item => apiDate(item.sourceUpdatedAt) },
  { key: 'retry', title: 'Следующая попытка', value: retryTime, render: item => <>
    {apiDate(retryTime(item))}
    {isSubscription(item) && <small className="integration-detail">Повторная проверка доступа</small>}
  </> },
];

function useStoreReport<T>(path: string, shouldRetry?: (value: T) => boolean, storeId?: string) {
  const filter = storeId ?? localStorage.getItem('navigator-active-store-id');
  return useSavedReport<T>(path + (filter ? '?' + new URLSearchParams({ storeId: filter }) : ''), shouldRetry);
}

const pending = (result: { shops: Shop[] }) => result.shops.some(shop => shop.waiting || (shop.sync?.stale && shop.sync.state !== 'blocked'));

function NoticeList({ path, label, details, storeId, platform, resetFilters }: {
  path: string; label: string; details?: string; storeId?: string; platform?: string; resetFilters?: () => void;
}) {
  const result = useStoreReport<{ shops: Shop[] }>(path, pending, storeId);
  const visibleShops = result?.data?.shops.filter(shop => !platform || shop.marketplace === platform);
  const important = !details && path === '/api/marketplace/notices';
  const technical = path === '/api/marketplace/integrations/notices';
  const selectedNotice = new URLSearchParams(useSearch()).get('event');
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const itemKey = (shop: Shop, notice: Notice) => [shop.id, notice.category, notice.id].join(':');
  const [reminderRevision, setReminderRevision] = useState(0);
  const reminders = useSavedReport<{ reminders: EventReminder[] }>(important ? '/api/event-reminders' : '',
    undefined, reminderRevision);
  const taskLinks = useSourceTaskLinks(details ? [] : (visibleShops ?? []).flatMap(shop => (shop.notices ?? [])
    .filter(notice => (opened.has(itemKey(shop, notice)) || selectedNotice === notice.id) && (notice.action || important))
    .map(notice => taskSourceKey('events', shop.id, [path, notice.category, notice.id].join(':')))));
  return <section className="card" aria-label={label}>
    <h2>{label}</h2>
    {!result && <p role="status">Загружаем сообщения…</p>}
    <ReportRefreshError report={result} />
    {visibleShops?.length === 0 && (platform || storeId ? <div>
      <p>Для выбранной площадки или магазина сообщения пока недоступны.</p>
      {resetFilters && <button className="btn btn-outline" type="button" onClick={resetFilters}>Сбросить фильтры сообщений</button>}
    </div> : <p>Подключите магазин, чтобы увидеть сообщения.</p>)}
    {visibleShops?.map(shop => <section key={shop.id} className="section-data-action">
      <h3>{nameOf(shop.marketplace)} · {shop.name}</h3>
      {shop.error && <p role="status">{shop.error}</p>}
      {shop.sync?.updatedAt && <p className="card-sub">Последняя загрузка {readDate(shop.sync.updatedAt)}</p>}
      {shop.notices?.length === 0 && !shop.error && !shop.waiting && !shop.sync?.stale && <p>За этот период сообщений нет.</p>}
      {shop.notices?.length === 0 && !shop.error && (shop.waiting || shop.sync?.stale) &&
        <p role="status">{shop.sync?.state === 'blocked' ? 'Не удалось обновить список сообщений.' : 'Ждём обновление списка сообщений.'}</p>}
      {details ? <ul>{shop.notices?.slice(0, 3).map(notice => <li key={notice.id}>{notice.title} · {readDate(notice.date)}</li>)}</ul>
        : shop.notices?.map(notice => {
          const key = itemKey(shop, notice);
          const active = opened.has(key) || selectedNotice === notice.id;
          const effectiveDate = technical && /(?:вступает в силу|вступят в силу|начинает действовать)\s*(?:с\s*)?(\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})/i.exec(notice.body)?.[1];
          return <details key={key} open={selectedNotice === notice.id ? true : undefined} onToggle={event => {
            const open = event.currentTarget.open;
            setOpened(current => {
              if (current.has(key) === open) return current;
              const next = new Set(current);
              if (open) next.add(key); else next.delete(key);
              return next;
            });
          }}>
        <summary className="store-event-summary">
          <span>{cleanNotice(notice.title)}</span>
          <span className="store-event-meta">{technical && 'Опубликовано '}{readDate(notice.date)}
            {notice.action ? ' · Нужно действие' : technical ? '' : ' · Информация'}</span>
        </summary>
        {active && <>
        {notice.action && <p><strong>{notice.action}</strong></p>}
        {effectiveDate && <p className="card-sub">Вступает в силу {readDate(effectiveDate)}.</p>}
        {technical ? <>
          <NoticeText text={notice.body} />
          <details><summary>Исходный текст сообщения</summary><p className="store-notice-copy">{notice.body}</p></details>
        </> : <p className="store-notice-copy">{notice.body}</p>}
        {notice.orderNumber && <Link className="btn btn-card-action" href={'/sales/report/orders?' + new URLSearchParams({
          from: notice.date.slice(0, 10), to: notice.date.slice(0, 10), store: String(shop.id), platform: shop.marketplace, order: notice.orderNumber,
          ...(notice.category === 'return' ? { status: 'return' } : {}),
        })}>Открыть заказ →</Link>}
        {(notice.action || important) && <SourceTask links={taskLinks} reminders={reminders?.data?.reminders}
          onReminder={important && Number.isFinite(Date.parse(notice.date)) && reminders?.data
            ? () => setReminderRevision(value => value + 1) : undefined} context={{
          sectionId: 'events', section: notice.title, stores: nameOf(shop.marketplace) + ' · ' + shop.name,
          period: readDate(notice.date), storeIds: [String(shop.id)],
          sourceKey: taskSourceKey('events', shop.id, [path, notice.category, notice.id].join(':')),
          reference: '/events?' + new URLSearchParams({ tab: path.endsWith('/orders') ? 'orders' : 'notices',
            storeId: String(shop.id), platform: shop.marketplace, event: notice.id }),
        }} />}
        </>}
      </details>})}
    </section>)}
    {details && <Link className="btn btn-card-action" href={details}>Открыть «{label}» →</Link>}
  </section>;
}

const eventReports = [
  { tab: 'notices', path: '/api/marketplace/notices', label: 'Важное от площадок' },
  { tab: 'orders', path: '/api/marketplace/notices/orders', label: 'Статусы заказов' },
];

export default function StoreEvents() {
  const params = new URLSearchParams(useSearch());
  const tab = params.get('tab');
  const selected = eventReports.find(report => report.tab === tab);
  const [stores, setStores] = useState<MarketplaceStore[]>([]);
  const [platform, setPlatform] = useState(params.get('platform') ?? '');
  const [storeId, setStoreId] = useState(params.get('storeId') ?? localStorage.getItem('navigator-active-store-id') ?? '');
  useEffect(() => { void getMarketplaceStores().then(response => setStores(response.stores)).catch(() => undefined); }, []);
  return <>
    <div className="page-header"><h1>{selected?.label ?? 'События магазинов'}</h1></div>
    <div className="header-actions">
      <label>Площадка <select value={platform} onChange={event => { setPlatform(event.target.value); setStoreId(''); }}>
        <option value="">Все площадки</option><option value="ozon">Ozon</option><option value="wildberries">ВБ</option>
      </select></label>
      <label>Магазин <select value={storeId} onChange={event => setStoreId(event.target.value)}>
        <option value="">Все магазины</option>{stores.filter(store => !platform || store.marketplace === platform)
          .map(store => <option value={store.id} key={store.id}>{nameOf(store.marketplace)} · {store.storeName}</option>)}
      </select></label>
    </div>
    {(selected ? [selected] : eventReports).map(report => <NoticeList key={report.tab} path={report.path} label={report.label}
      storeId={storeId} platform={platform} resetFilters={() => { setPlatform(''); setStoreId(''); }} details={selected ? undefined : '/events?' + new URLSearchParams({
        tab: report.tab, platform, storeId,
      })} />)}
  </>;
}

const pendingDatasets = ({ datasets }: { datasets: Dataset[] }) =>
  datasets.some(item => item.currentConfiguration !== false && ['queued', 'running', 'waiting'].includes(item.state));

type SignalHistory = {
  marketplace: string;
  from: string;
  before: string;
  savedDaysBySource: Record<string, number>;
  daysWithKnownStock: number;
  daysWithKnownActiveCampaignProducts: number;
  wbSameDayProductMatches: number | null;
  wbSameDayZeroStockMatches: number | null;
};

function SignalHistoryCoverage({ stores, initialStore }: { stores: WorkspaceStore[]; initialStore?: string }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(initialStore ?? '');
  const storeId = stores.some(store => String(store.id) === selected) ? selected : '';
  const path = open && storeId ? '/api/marketplace/integrations/audit-signal-history?' + new URLSearchParams({ storeId }) : '';
  const report = useSavedReport<SignalHistory>(path);
  const history = report?.data;
  const stockSource = history?.marketplace === 'wildberries' ? 'wb-stock-summary' : 'platform-stock';
  const sources = ['orders', stockSource, 'promotion', 'action-products', 'supplies', 'supply-detail'];
  const end = history && new Date(Date.parse(history.before) - 86_400_000).toISOString().slice(0, 10);
  return <section className="card">
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary><strong>История источников для аудита</strong></summary>
      <p className="card-sub">Сколько дней сохранилось по магазину за последние 14 завершённых суток по Москве.</p>
      {stores.length === 0 ? <p>В этой компании нет доступных подключённых магазинов.</p> : <label>Магазин для проверки
        <select className="input" value={storeId} onChange={event => setSelected(event.target.value)}>
          <option value="">Выберите магазин</option>
          {stores.map(store => <option value={store.id} key={store.id}>{nameOf(store.marketplace)} · {store.storeName}</option>)}
        </select>
      </label>}
      {path && !report && <p role="status">Проверяем сохранённые данные…</p>}
      <ReportRefreshError report={report} />
      {history && <div role="status">
        <p>{readDate(history.from)} — {readDate(end)}</p>
        <ul>
          {sources.map(source => <li key={source}>{sourceName[source] ?? datasetName[source]} · {history.savedDaysBySource[source] ?? 0} из 14 дн.</li>)}
          <li>Остаток известен хотя бы для одного товара · {history.daysWithKnownStock} из 14 дн.</li>
          <li>Есть товары активных кампаний · {history.daysWithKnownActiveCampaignProducts} из 14 дн.</li>
        </ul>
        {history.wbSameDayProductMatches !== null && <p>Товары ВБ с остатком и активной кампанией за один день · {
          formatNumber(history.wbSameDayProductMatches)} совпадений, из них с нулевым остатком · {
          formatNumber(history.wbSameDayZeroStockMatches ?? 0)}.</p>}
        <p className="card-sub">Для оценки предупреждений нужны подтверждение складской схемы и фактический результат.</p>
      </div>}
    </details>
  </section>;
}

export function IntegrationStatus() {
  const params = new URLSearchParams(useSearch());
  const filter = params.get('storeId') ?? undefined;
  const requestedKind = params.get('kind');
  const requestedSource = params.get('source');
  const from = params.get('from'), to = params.get('to');
  const { workspace } = useCollaboration();
  const [revision, setRevision] = useState(0);
  const appliedStore = filter ?? localStorage.getItem('navigator-active-store-id');
  const result = useSavedReport<{ datasets: Dataset[]; worker?: { startedAt: string | null; lastSuccessfulPollAt: string | null } }>(
    '/api/marketplace/integrations/status' + (appliedStore ? '?' + new URLSearchParams({ storeId: appliedStore }) : ''),
    pendingDatasets, revision,
  );
  const full = result?.data?.datasets ?? [];
  const datasets = full.filter(item => (!requestedKind || item.kind === requestedKind) && (!requestedSource || item.source === requestedSource)
    && (!from || item.to == null || item.to >= from) && (!to || item.from == null || item.from <= to));
  const actions = new Map<number, { loaded: number; pending: number }>();
  for (const item of currentDatasets(datasets.filter(item => item.kind === 'action-products' && item.currentConfiguration !== false)
      .map(item => ({ ...item, source: String(item.actionId ?? '') })))) {
    const counts = actions.get(item.storeId) ?? { loaded: 0, pending: 0 };
    if (item.state === 'ready' && !item.error) counts.loaded++;
    else counts.pending++;
    actions.set(item.storeId, counts);
  }
  const current = currentDatasets(datasets.filter(item => item.currentConfiguration !== false));
  const overdueThreshold = Date.now() - 10 * 60_000;
  const delayed = current.filter(item => ['queued', 'waiting'].includes(item.state)
    && Date.parse(item.nextAttemptAt) < overdueThreshold && !isSubscription(item));
  const workers = result?.data?.worker;
  const pending = current.filter(item => ['queued', 'waiting', 'running'].includes(item.state));
  const urgent = current.filter(item => item.state === "blocked" || item.state === "waiting" || isSubscription(item))
    .sort((a, b) => Number(b.state === "blocked") - Number(a.state === "blocked")).slice(0, 5);
  return <>
    <div className="page-header"><h1>Состояние интеграций</h1></div>
    <section className="card">
      <h2>Текущее состояние источников</h2>
      <p className="card-sub">Время по Москве. Период относится к запросу, дата последней загрузки — к сохранённому результату.</p>
      {(requestedKind || requestedSource) && <p>
        <strong>{(requestedSource && sourceName[requestedSource]) || (requestedKind && datasetName[requestedKind]) || 'Выбранный источник'}</strong>{' · '}
        <Link href={'/settings/integrations' + (filter ? '?' + new URLSearchParams({storeId:filter}) : '')}>Все источники этого магазина</Link>
        {result?.data && !datasets.length && <small className="integration-detail">В текущей компании у этого источника нет записей за сутки или магазин недоступен.</small>}
      </p>}
      <button className="btn btn-outline btn-sm" type="button" onClick={() => setRevision(current => current + 1)}>Обновить диагностику</button>
      <p className="card-sub">Кнопка читает журнал. Повторы выполняет очередь с учётом лимитов площадок.</p>
      {!result && <p role="status">Получаем состояние загрузок…</p>}
      <ReportRefreshError report={result} />
      {workers?.startedAt && <details className="section-data-action">
        <summary>Работа фоновой очереди</summary>
        <p>Процесс запущен · {apiDate(workers.startedAt)}</p>
        <p>Последняя успешная проверка очереди · {apiDate(workers.lastSuccessfulPollAt)}</p>
        <p>Первыми обновляются заказы и остатки. В этом отборе ожидают обработки {pending.length} источников.</p>
        {pending.slice(0, 5).map(item => <p className="card-sub" key={sourceKey(item)}>
          {nameOf(item.marketplace)} · {item.storeName} · {datasetName[item.kind] ?? item.kind} · {statusText(item)}
        </p>)}
      </details>}
      {urgent.length > 0 && <section className="section-data-action">
        <h3>Источники, которые требуют внимания</h3>
        {urgent.map(item => {
          const saved = datasets.filter(row => sourceKey(row) === sourceKey(item) && row.hasSavedResult && row.sourceUpdatedAt)
            .sort((a, b) => (b.sourceUpdatedAt ?? "").localeCompare(a.sourceUpdatedAt ?? ""))[0];
          return <details key={sourceKey(item)}>
            <summary>{nameOf(item.marketplace)} · {item.storeName} · {(item.source && sourceName[item.source]) || datasetName[item.kind] || item.kind} · {statusText(item)}</summary>
            <p>{diagnose(item) ?? "Сведения об источнике доступны в журнале."}</p>
            <p>Последняя успешная выгрузка · {apiDate(saved?.sourceUpdatedAt)}
              {saved?.currentConfiguration === false && " · предыдущие настройки"}</p>
            <p>Следующая попытка · {apiDate(retryTime(item))}</p>
            {integrationAction(item)}
            {diagnosticLink(item)}
          </details>;
        })}
      </section>}
      {result?.data?.datasets.length === 0 && <p>За последние сутки загрузок не было.</p>}
      {[...actions].map(([id, counts]) => <p key={id} className="card-sub">
        Товары акций · {full.find(item => item.storeId === id)?.storeName} · Загружено {counts.loaded} · Требуют внимания {counts.pending}
      </p>)}
      {datasets.length > 0 && <>
        {delayed.length > 0 && <p role="status" className="card-sub">Запланированное время повтора прошло более 10 минут назад. Заданий в ожидании: {delayed.length}.</p>}
        {current.length ? <SortableTable label="Текущее состояние источников" rows={current} rowKey={sourceKey} columns={integrationColumns} />
          : <p>Для текущих настроек первая загрузка ещё не зарегистрирована.</p>}
        <details>
          <summary className="btn btn-card-action">
            <span className="card-details-closed">Открыть историю загрузок за последние сутки · {datasets.length}</span>
            <span className="card-details-open">Свернуть историю загрузок</span>
          </summary>
          <SortableTable label="Загрузки за последние сутки" rows={datasets}
            rowKey={item => sourceKey(item) + ':' + datasets.indexOf(item)} columns={integrationColumns} />
        </details>
      </>}
    </section>
    {(workspace?.role === 'owner' || workspace?.role === 'admin') &&
      <SignalHistoryCoverage key={workspace.activeCompanyId} stores={workspace.stores ?? []}
        initialStore={filter ?? localStorage.getItem('navigator-active-store-id') ?? undefined} />}
    <NoticeList path="/api/marketplace/integrations/notices" label="Изменения API ВБ и Ozon" />
  </>;
}
