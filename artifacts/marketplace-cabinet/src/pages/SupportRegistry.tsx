import SortableTable from "@/components/SortableTable";
import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { CalendarRange, ChevronLeft, ChevronRight, X } from 'lucide-react';
import DashboardChart, { Change } from '@/components/DashboardChart';
import { type SupportShare, type SupportView, supportRequest, formatSupportDate } from '../lib/support-api';
import { sectionNames } from '../lib/support-engagement';
import { SupportFeedbackRanking } from './SupportFeedback';
import { datasetName, sourceName, integrationProblemLabel } from '@/lib/integration-labels';
import './support.css';

type SupportUser = { id: string; email: string; status: string; createdAt: string; verifiedAt: string | null; lastLoginAt: string | null;
  lastActiveAt?: string | null; totalSeconds?: number | null };
type Registry = { totals: { total: number; registered: number; confirmed: number }; matching: number; users: SupportUser[]; pageSize: number };
type Activity = {
  online: number;
  startedOn: string | null;
  today: string;
  currentTotal: number;
  previousTotal: number;
  currentClosedTotal?: number;
  previousClosedTotal?: number;
  days: Array<{ date: string; active: number }>;
};
type ActiveScreenshot = Pick<SupportShare, 'id' | 'section' | 'createdAt' | 'expiresAt'> & { description: string; companyId: string };
type UserDiagnosis = {
  user: SupportUser;
  companies: Array<{ id: string; name: string; role: string }>;
  connections: Array<{ id: number; companyId: string; marketplace: string; storeName: string; lastSyncAt: string | null; dataset: string | null; providerStatus: string | null; nextAttemptAt: string | null }>;
  screenshots: ActiveScreenshot[];
  diagnostics?: { id: string; companyId: string; source: string; problem: string; observedAt: string; requestRef: string | null }[];
  errors: Array<{ companyId: string; section: string; requestRef: string; status: number; occurredAt: string }>;
  views: SupportView[];
};

const counts = new Intl.NumberFormat('ru-RU');
const roleNames: Record<string, string> = { owner: 'Владелец', admin: 'Администратор', lead: 'Руководитель', employee: 'Сотрудник' };

function offsetDay(day: string, offset: number) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function SupportActivity({ period, initialRange }: { period: number; initialRange?: ActivityRange }) {
  const [activity, setActivity] = useState<Activity | null>(null);
  const [error, setError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [details, setDetails] = useState(Boolean(initialRange));
  useEffect(() => {
    if (initialRange && !dialog.current?.open) dialog.current?.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void supportRequest<Activity>(`/users/activity?period=${period}`, { signal: controller.signal })
        .then(value => {
          if (!controller.signal.aborted) {
            setActivity(value);
            setError(false);
          }
        }).catch(() => {
          if (!controller.signal.aborted) setError(true);
        });
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [period]);

  const dates = activity ? Array.from({ length: period }, (_, i) => offsetDay(activity.today, i + 1 - period)) : [];
  const totalsByDay = new Map(activity?.days.map(day => [day.date, day.active]));
  const activeOn = (date: string) => activity?.startedOn && date >= activity.startedOn ? (totalsByDay.get(date) ?? 0) : null;
  const previous = dates.map(date => activeOn(offsetDay(date, -period)));
  const comparable = previous.every(value => value !== null);
  const comparableClosed = !!activity?.startedOn && activity.startedOn <= offsetDay(activity.today, -period * 2);
  return <section className="card support-card support-activity">
    <div className="support-activity-heading">
      <div><h2>Активность пользователей</h2><p className="support-muted">Уникальные аккаунты по дням. Время Екатеринбурга.</p></div>
      <div className="support-online"><strong>{activity && !error ? counts.format(activity.online) : '—'}</strong>
        <span>Видимая вкладка за 5 минут</span>
      </div>
    </div>
    {error && <p role="status" className="support-muted">Статистика временно недоступна.</p>}
    {!activity && !error && <p role="status" className="support-muted">Загружаем статистику…</p>}
    {activity && !activity.startedOn && <p className="support-muted">График появится после первого посещения кабинета.</p>}
    {activity?.startedOn && <>
      <p className="support-activity-total"><strong>{counts.format(activity.currentTotal)}</strong> активных аккаунтов за {period} дн., включая текущий неполный день.
        {comparable && activity.currentClosedTotal === undefined && <> <Change value={activity.currentTotal} previous={activity.previousTotal} /> к предыдущему периоду</>}
      </p>
      {comparableClosed && activity.currentClosedTotal !== undefined && activity.previousClosedTotal !== undefined &&
        <p className="support-muted">{counts.format(activity.currentClosedTotal)} за {period} завершённых дн.
          {activity.previousClosedTotal > 0 && <> · <Change value={activity.currentClosedTotal} previous={activity.previousClosedTotal} /> к предыдущим {period} дн.</>}
        </p>}
      <div className="prototype-dashboard"><DashboardChart title="Активность по дням" dates={dates} metricOnly bar
        series={[
          { key: 'activity', label: 'Активные аккаунты', color: '#227c70', values: dates.map(activeOn) },
          ...(previous.some(value => value !== null) ? [{ key: 'previous', label: 'Предыдущий период', color: '#92a49f', values: previous, previous: true }] : []),
        ]} /></div>
    </>}
    <button type="button" className="btn btn-card-action" onClick={() => { setDetails(true); dialog.current?.showModal(); }}>Открыть активность по пользователям →</button>
    <dialog ref={dialog} className="support-activity-dialog" aria-labelledby="support-activity-heading" onClose={() => setDetails(false)}>
      {details && <ActivityDetails period={String(period)} initialRange={initialRange} onClose={() => dialog.current?.close()} />}
    </dialog>
  </section>;
}

type Engagement = {
  from?: string; to?: string;
  today: string; startedOn: string | null; total: number; previous: number; users: number; activeDays: number;
  sections: Array<{ section: string; seconds: number; previous: number; users: number }>;
  days: Array<{ date: string; seconds: number }>;
};

const periodOptions = [{ value: '7', label: '7 дней' }, { value: '30', label: '30 дней' }, { value: '90', label: '90 дней' }];
function useSupportPeriod() {
  const [path, navigate] = useLocation();
  const query = new URLSearchParams(useSearch());
  const requested = query.get('period');
  return [periodOptions.find(item => item.value === requested)?.value ?? '30', (next: string) => {
    query.set('period', next);
    navigate(path + '?' + query, { replace: true });
  }] as const;
}
const hourFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
function duration(seconds: number) {
  if (seconds < 60) return counts.format(Math.round(seconds)) + ' с';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? counts.format(minutes) + ' мин' :
    counts.format(Math.floor(minutes / 60)) + ' ч' + (minutes % 60 ? ' ' + minutes % 60 + ' мин' : '');
}

type ActivityRange = { from: string; to: string };
const localToday = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Yekaterinburg' }).format(new Date());
function linkedActivityRange(search: string) {
  const query = new URLSearchParams(search);
  const from = query.get('activityFrom'), to = query.get('activityTo');
  return from && to && /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) ? { from, to } : undefined;
}
function ActivityDateFilter({ period, range, onApply }: {
  period: string; range?: ActivityRange; onApply: (range?: ActivityRange) => void;
}) {
  const [mode, setMode] = useState(range ? range.from === range.to ? 'day' : 'range' : '');
  const [from, setFrom] = useState(range?.from ?? localToday);
  const [to, setTo] = useState(range?.to ?? localToday);
  const [error, setError] = useState('');
  const today = localToday();
  return <form className="support-date-filter" onSubmit={event => {
    event.preventDefault();
    const end = mode === 'day' ? from : to;
    if (mode && (!from || !end || from > end || end > today || Date.parse(end) - Date.parse(from) >= 90 * 86_400_000)) {
      setError('Выберите период до 90 дней, не позднее сегодня.'); return;
    }
    setError('');
    onApply(mode ? { from, to: end } : undefined);
  }}>
    <fieldset className="support-period-options">
      <legend><CalendarRange size={16} aria-hidden="true" /> Период отчёта</legend>
      <div>
        {[['', 'Последние ' + period + ' дн.'], ['day', 'Один день'], ['range', 'Диапазон дат']].map(([key, label]) =>
          <label key={key}><input type="radio" name="activityPeriod" value={key} checked={mode === key}
            onChange={() => { setMode(key); setError(''); if (!key) onApply(undefined); }} />{label}</label>)}
      </div>
    </fieldset>
    <div className="support-date-fields" hidden={!mode}>
    {mode && <><label className="form-field">{mode === 'day' ? 'Дата' : 'С даты'}
      <input type="date" value={from} max={today} onChange={event => { setFrom(event.target.value); setError(''); }} required /></label>
      {mode === 'range' && <label className="form-field">По дату<input type="date" value={to} min={from} max={today}
        onChange={event => { setTo(event.target.value); setError(''); }} required /></label>}
      <button type="submit" className="btn btn-primary">Показать</button>
    </>}
    </div>
    {error && <p role="alert" className="support-date-error">{error}</p>}
  </form>;
}

function ActivityDetails({ period, initialRange, onClose }: { period: string; initialRange?: ActivityRange; onClose: () => void }) {
  type Row = { id: string; email: string; lastActiveAt: string; days: number; seconds: number; sections: string[] };
  const [range, setRange] = useState(initialRange);
  const [page, setPage] = useState(0);
  const [data, setData] = useState<(ActivityRange & { users: Row[]; pageSize: number; total: number })>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const control = new AbortController();
    setData(undefined); setError('');
    const params = new URLSearchParams({ period, page: String(page), ...range });
    void supportRequest<NonNullable<typeof data>>('/users/activity/details?' + params, { signal: control.signal })
      .then(value => { if (!control.signal.aborted) setData(value); })
      .catch(reason => { if (!control.signal.aborted) setError(reason instanceof Error ? reason.message : 'Не удалось получить активность.'); });
    return () => control.abort();
  }, [period, range, page, retry]);
  return <>
    <header className="support-dialog-heading">
      <h2 id="support-activity-heading">Активность по пользователям</h2>
      <button type="button" className="support-dialog-close window-close" aria-label="Закрыть активность" title="Закрыть" onClick={onClose}>
        <X size={21} aria-hidden="true" />
      </button>
    </header>
    <ActivityDateFilter period={period} range={range} onApply={next => { setRange(next); setPage(0); }} />
    {error ? <p role="alert">{error} <button type="button" className="btn btn-outline" onClick={() => setRetry(i => i + 1)}>Повторить</button></p>
      : !data ? <p role="status">Загружаем активность…</p> : <>
        <p className="support-muted">{data.from} — {data.to} · {counts.format(data.total)} активных аккаунтов · время Екатеринбурга</p>
        {data.users.length ? <SortableTable label="Активность в выбранные даты" rows={data.users} rowKey={row => row.id} columns={[
          { key:'user', title:'Пользователь', value:row => row.email, render:row => <Link href={'/support/users/' + row.id + '?' +
            new URLSearchParams({ period, activityFrom: data.from, activityTo: data.to })} onClick={onClose}>{row.email}</Link> },
          { key:'last', title:'Последняя активность', value:row => row.lastActiveAt, render:row => formatSupportDate(row.lastActiveAt) },
          { key:'days', title:'Дни с визитом', value:row => row.days, numeric:true },
          { key:'time', title:'Активное время', value:row => row.seconds, numeric:true, render:row => duration(row.seconds) },
          { key:'sections', title:'Посещённые разделы', value:row => row.sections.map(key => sectionNames[key] ?? key).join(' · ') || 'Время по разделам не зафиксировано' },
        ]} /> : <p>За выбранные даты посещений нет.</p>}
        {(page > 0 || data.total > data.pageSize) && <div className="support-pagination">
          <button type="button" className="btn btn-outline" disabled={!page} onClick={() => setPage(value => value - 1)}>Назад</button>
          <span>Страница {page + 1}</span>
          <button type="button" className="btn btn-outline" disabled={(page + 1) * data.pageSize >= data.total} onClick={() => setPage(value => value + 1)}>Дальше</button>
        </div>}
      </>}
  </>;
}

function SupportActivation({ period, userId }: { period: string; userId?: string }) {
  type Activation = { registered: number; confirmed: number; connected: number; openedReport: number; medianSeconds: number | null;
    registeredAt: string | null; confirmedAt: string | null; connectedAt: string | null; openedAt: string | null;
    submissions?: { status: number; count: number }[];
    coverage?: { marketplace: string; state: string; role: string; firstStore: string | null; users: number; firstAt: string }[] };
  const [data, setData] = useState<Activation>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ period, ...(userId ? { user: userId } : {}) });
    void supportRequest<Activation>('/users/activation?' + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [period, userId]);
  const steps = data && [
    { title: 'Создали аккаунт', count: data.registered, at: data.registeredAt },
    { title: 'Подтвердили почту', count: data.confirmed, at: data.confirmedAt },
    { title: 'Подключили магазин', count: data.connected, at: data.connectedAt },
    { title: 'Открыли график с заказами', count: data.openedReport, at: data.openedAt },
  ];
  return <section className="card support-card">
    <h2>{userId ? 'Путь до первого отчёта' : 'Первые шаги пользователей'}</h2>
    <p className="support-muted">{userId
      ? 'Время сохранённых событий. Открытия графика учитываются с начала сбора статистики.'
      : `Аккаунты, созданные за ${period} дн. Процент от всех в этой группе. График учитывается, когда хотя бы за один день есть подтверждённое число заказов.`}</p>
    {failed && <p role="alert">Не удалось загрузить статистику первых шагов.</p>}
    {!data && !failed && <p role="status">Загружаем первые шаги…</p>}
    {data && <dl className="support-properties">{steps?.map(step => <Fragment key={step.title}>
      <dt>{step.title}</dt>
      <dd>{userId ? formatSupportDate(step.at) : <>{counts.format(step.count)}{data.registered > 0 && ' · ' +
        hourFormat.format(100 * step.count / data.registered) + '%'}</>}</dd>
    </Fragment>)}
      {!userId && <><dt>Медианное время до графика</dt>
        <dd>{data.medianSeconds === null ? 'Пока нет открытий' : duration(data.medianSeconds)}</dd></>}
    </dl>}
    {!!data?.coverage?.length && <details className="section-data-action">
      <summary>Покрытие первого отчёта</summary>
      <p className="support-muted">Каждое состояние учитывается для аккаунта один раз. Один аккаунт может пройти несколько состояний.</p>
      <SortableTable label="Покрытие первого отчёта" rows={data.coverage} rowKey={item => [item.marketplace, item.state, item.role, item.firstStore].join(':')}
        columns={[
          { key: 'platform', title: 'Площадка отчёта', value: item => item.marketplace === 'ozon' ? 'Ozon' : item.marketplace === 'wildberries' ? 'ВБ' : 'Обе' },
          { key: 'role', title: 'Роль', value: item => roleNames[item.role] ?? item.role },
          { key: 'firstStore', title: 'Первый магазин', value: item => item.firstStore === 'ozon' ? 'Ozon' : item.firstStore === 'wildberries' ? 'ВБ' : '—' },
          { key: 'state', title: 'Состояние', value: item => ({ waiting: 'Ждёт данных', partial: 'Частичные данные', empty: 'Подтверждённый ноль', complete: 'Полные данные' })[item.state] ?? item.state },
          userId ? { key: 'time', title: 'Когда впервые', value: item => item.firstAt, render: item => formatSupportDate(item.firstAt) }
            : { key: 'count', title: 'Аккаунтов', value: item => item.users, numeric: true },
        ]} />
    </details>}
    {!!data?.submissions?.length && <details className="section-data-action">
      <summary>Попытки отправки формы · {counts.format(data.submissions.reduce((sum, item) => sum + item.count, 0))}</summary>
      <p className="support-muted">Отправки формы за {period} дн. по Екатеринбургу. Один человек может отправить форму несколько раз.</p>
      <dl className="support-properties">{data.submissions.map(item => <Fragment key={item.status}>
        <dt>{item.status === 202 ? 'Форма принята' : item.status === 400 ? 'Проверьте поля' :
          item.status === 503 ? 'Письмо не отправлено' : 'Сбой' } · HTTP {item.status}</dt><dd>{counts.format(item.count)}</dd>
      </Fragment>)}</dl>
    </details>}
  </section>;
}

function SupportEngagement({ period, userId, initialRange }: { period: string; userId?: string; initialRange?: ActivityRange }) {
  const [data, setData] = useState<Engagement>();
  const [error, setError] = useState(false);
  const [range, setRange] = useState(initialRange);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError(false);
    const params = new URLSearchParams({ period, ...(userId ? { user: userId } : {}), ...range });
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      void supportRequest<Engagement>('/users/engagement?' + params, { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) { setData(value); setError(false); } })
        .catch(() => { if (!controller.signal.aborted) setError(true); });
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [period, userId, range]);

  const first = data?.from ?? range?.from ?? (data ? offsetDay(data.today, 1 - Number(period)) : '');
  const last = data?.to ?? range?.to ?? data?.today ?? '';
  const length = first && last ? Math.round((Date.parse(last) - Date.parse(first)) / 86_400_000) + 1 : 0;
  const dates = data ? Array.from({ length }, (_, index) => offsetDay(first, index)) : [];
  const comparable = !!(data?.startedOn && dates.length && data.startedOn <= offsetDay(dates[0], -length));
  const byDate = new Map(data?.days.map(day => [day.date, day.seconds]));
  const secondsOn = (date: string) => data?.startedOn && date >= data.startedOn ? byDate.get(date) ?? 0 : null;
  const roundedSeconds = (date: string) => {
    const seconds = secondsOn(date);
    return seconds === null ? null : Math.round(seconds);
  };
  return <section className="card support-card support-activity">
    <h2>{userId ? 'Время пользователя в кабинете' : 'Время в кабинете по разделам'}</h2>
    <ActivityDateFilter period={period} range={range} onApply={setRange} />
    <p className="support-muted">Считаем время во вкладке в фокусе до минуты без действий. Одновременная работа в нескольких вкладках учитывается один раз. Время Екатеринбурга.</p>
    {error && <p role="status" className="support-muted">Не удалось обновить время в кабинете.</p>}
    {!data && !error && <p role="status">Загружаем время в кабинете…</p>}
    {data && (!data.startedOn || !data.total) && <p className="support-muted">За этот период время ещё не зафиксировано.</p>}
    {data?.startedOn && <p className="support-muted">Сбор с {formatSupportDate(data.startedOn + 'T12:00:00+05:00').split(',')[0]}.</p>}
    {data && data.total > 0 && <>
      <div className="support-engagement-totals">
        <p><small>Активное время · {length} дн.</small><strong>{duration(data.total)}</strong>
          {comparable && data.previous > 0 && <Change value={data.total} previous={data.previous} />}</p>
        {userId ? <p><small>Дни с активностью</small><strong>{counts.format(data.activeDays)}</strong></p> : <>
          <p><small>Аккаунты с учтённым временем</small><strong>{counts.format(data.users)}</strong></p>
          <p><small>В среднем на аккаунт</small><strong>{duration(data.total / data.users)}</strong></p>
        </>}
      </div>
      <div className="prototype-dashboard"><DashboardChart title="Активное время по дням, с" dates={dates} metricOnly bar
        series={[
          { key: 'seconds', label: 'Активное время, с', color: '#227c70', values: dates.map(roundedSeconds) },
          ...(comparable ? [{ key: 'previous', label: 'Предыдущий период, с', color: '#92a49f', previous: true,
            values: dates.map(date => roundedSeconds(offsetDay(date, -length))) }] : []),
        ]} /></div>
      <SortableTable label="Активное время по разделам" rows={data.sections.filter(row => row.seconds > 0 || (comparable && row.previous > 0))}
        rowKey={row => row.section} initialSort={{ key: userId ? 'time' : 'users', ascending: false }} columns={[
          { key: 'name', title: 'Раздел', value: row => sectionNames[row.section] ?? row.section },
          { key: 'time', title: 'Активное время', value: row => row.seconds, numeric: true, render: row => duration(row.seconds) },
          { key: 'share', title: 'Доля времени', value: row => row.seconds, numeric: true,
            render: row => hourFormat.format(row.seconds * 100 / data.total) + '%' },
          ...(!userId ? [{ key: 'users', title: 'Пользователи', value: (row: Engagement['sections'][number]) => row.users, numeric: true,
            render: (row: Engagement['sections'][number]) => counts.format(row.users) }] : []),
          ...(comparable ? [{ key: 'prior', title: 'Прошлый период и изменение', value: (row: Engagement['sections'][number]) => row.seconds - row.previous, numeric: true,
            render: (row: Engagement['sections'][number]) => <>{duration(row.previous)} {row.previous > 0 && <Change value={row.seconds} previous={row.previous} />}</> }] : []),
        ]} />
    </>}
  </section>;
}

export function SupportViews({ views }: { views: SupportView[] }) {
  if (views.length === 0) return <p className="support-muted">Снимки пока не открывали.</p>;
  return <ul className="support-history">
    {views.map((entry, index) => <li key={entry.screenshotId + entry.viewedAt + index}>
      <span>{entry.operatorEmail ?? `Поддержка #${entry.operatorRef}`}</span>
      <time dateTime={entry.viewedAt}>{formatSupportDate(entry.viewedAt)}</time>
    </li>)}
  </ul>;
}

export function SupportRegistry() {
  const [data, setData] = useState<Registry | null>(null);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [period, setPeriod] = useSupportPeriod();
  const searchParams = useSearch();
  const reopenActivity = new URLSearchParams(searchParams).get('activity') === '1' ? linkedActivityRange(searchParams) : undefined;
  const [page, setPage] = useState(0);
  const [today, setToday] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError('');
    const params = new URLSearchParams({ search: query, period, page: String(page), today: today ? '1' : '0' });
    supportRequest<Registry>(`/users?${params}`, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setData(value);
    })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [query, page, period, today]);

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(0);
    setQuery(search.trim());
  }

  return <div className="support-page">
    <header className="support-heading"><h1>Пользователи</h1><Link href="/support/users/health" className="btn">Здоровье сервиса</Link>
      <Link href="/support" className="btn">К поддержке</Link></header>
    <label className="support-engagement-period">Период сводки <select className="input" value={period} onChange={event => setPeriod(event.target.value)}>
      {periodOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select></label>
    {error && <p role="alert" className="support-error">{error}</p>}
    <div className="support-stats">
      <section className="card support-card"><h2>Всего аккаунтов</h2><strong>{data ? counts.format(data.totals.total) : '—'}</strong></section>
      <section className="card support-card"><h2>Зарегистрировались за период</h2><strong>{data ? counts.format(data.totals.registered) : '—'}</strong></section>
      <section className="card support-card"><h2>Из них подтвердили почту</h2><strong>{data ? counts.format(data.totals.confirmed) : '—'}</strong>
        {!!data?.totals.registered && <p className="support-muted">
          {hourFormat.format(100 * data.totals.confirmed / data.totals.registered)}% от зарегистрировавшихся за {period} дн.
        </p>}
      </section>
    </div>
    <SupportFeedbackRanking key={'feedback:' + period} period={period} />
    <SupportActivity key={'activity:' + period} period={Number(period)} initialRange={reopenActivity} />
    <SupportEngagement period={period} />
    <SupportActivation key={'activation:' + period} period={period} />
    <section className="card support-card">
      <div className="support-filters">
        <label><input type="checkbox" checked={today} onChange={event => {
          setToday(event.target.checked); setPage(0);
        }} /> Вошли сегодня</label>
        <form onSubmit={find}><label>Поиск по email<input className="input" type="search" maxLength={254} value={search} onChange={event => setSearch(event.target.value)} /></label>
          <button className="btn">Найти</button>
          {query && <button className="btn" type="button" onClick={() => { setSearch(''); setQuery(''); setPage(0); }}>Сбросить</button>}
        </form>
      </div>
      {!data && !error && <p role="status" className="support-muted">Загружаем пользователей…</p>}
      {data && <>
        {data.users.length === 0 ? <p className="support-muted">Пользователи не найдены.</p> :
          <SortableTable label="Зарегистрированные пользователи" rows={data.users} rowKey={user => user.id}
            columns={[
              { key: 'user', title: 'Пользователь', value: user => user.email, render: user => <Link href={'/support/users/' + user.id + '?period=' + period}>{user.email}</Link> },
              { key: 'registered', title: 'Регистрация', value: user => user.createdAt, render: user => formatSupportDate(user.createdAt) },
              { key: 'verified', title: 'Почта', value: user => user.verifiedAt ? 'Подтверждена' : 'Ждёт подтверждения' },
              { key: 'lastLogin', title: 'Последний вход', value: user => user.lastLoginAt, render: user => formatSupportDate(user.lastLoginAt) },
              { key: 'lastActive', title: 'Последняя активность на сайте', value: user => user.lastActiveAt ?? null, render: user => formatSupportDate(user.lastActiveAt ?? null) },
              { key: 'totalTime', title: 'Общая активность', value: user => user.totalSeconds ?? null, numeric: true,
                render: user => user.totalSeconds == null ? 'Пока не измерено' : duration(user.totalSeconds) },
            ]} />}
        {(page > 0 || data.matching > data.pageSize) && <div className="support-pagination">
          <button className="btn" aria-label="Предыдущая страница" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={18} /></button>
          <span>Страница {page + 1}</span>
          <button className="btn" aria-label="Следующая страница" disabled={(page + 1) * data.pageSize >= data.matching} onClick={() => setPage(page + 1)}><ChevronRight size={18} /></button>
        </div>}
      </>}
    </section>
  </div>;
}

const visitEventNames: Record<string, string> = {
  'photo-ready': 'Подготовил фото для теста',
  'photo-queued': 'Поставил тест фото в очередь',
  'schedule-saved': 'Сохранил расписание',
  'price-previewed': 'Проверил изменения цен',
  'prices-submitted': 'Отправил цены на площадку',
  'first-report': 'Открыл график с заказами',
};

function SupportVisits({ userId, period }: { userId: string; period: string }) {
  type Visit = { startedAt: string; lastAt: string; seconds: number; sections: string[]; events: { kind: string; at: string }[] };
  const [visits, setVisits] = useState<Visit[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    supportRequest<{ visits: Visit[] }>(`/users/${userId}/visits?period=${period}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setVisits(value.visits); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [userId, period]);
  return <section className="card support-card">
    <h2>История визитов</h2>
    <p className="support-muted">Начало и последняя активность по данным посещений. После 30 минут перерыва начинается новый визит.</p>
    {failed ? <p role="alert">Не удалось загрузить визиты.</p> : !visits ? <p role="status">Загружаем визиты…</p>
      : !visits.length ? <p className="support-muted">За выбранный период визитов нет.</p>
        : visits.map(visit => <details key={visit.startedAt} className="section-data-action">
          <summary>{formatSupportDate(visit.startedAt)} — {formatSupportDate(visit.lastAt)} · {duration(visit.seconds)} активности</summary>
          <p>{visit.sections.map(section => sectionNames[section] ?? section).join(' · ')}</p>
          {visit.events.length > 0 && <ul className="support-history">{visit.events.map(event =>
            <li key={event.kind + event.at}><span>{visitEventNames[event.kind] ?? event.kind}</span>
              <time dateTime={event.at}>{formatSupportDate(event.at)}</time></li>)}</ul>}
        </details>)}
  </section>;
}

const operationNames: Record<string, string> = {
  photo: 'Запуск теста фото', 'ad-schedule': 'Сохранение расписания', 'bulk-price': 'Изменение цен',
  'connect-store': 'Подключение магазина', 'cost-import': 'Сохранение импорта себестоимости',
};

type OperationVisit = { userId: string; visitId: string; startedAt: string; lastAt: string;
  steps: { attempt: number; phase: string; issue: string | null; operationId: string; offset: number }[] };
const operationPhases: Record<string, string> = {
  opened: "Открыл действие", preview: "Посмотрел предпросмотр", submitted: "Начал отправку",
  sent: "Принято сервисом", partial: "Принято частично", failed: "Подтверждена ошибка",
};
const operationIssues: Record<string, string> = {
  "file-format": "Файл не удалось прочитать", validation: "Есть ошибки в данных", request: "Не удалось завершить запрос",
};

function OperationVisits({ kind, onClose }: { kind: string; onClose: () => void }) {
  const [visits, setVisits] = useState<OperationVisit[]>();
  const [error, setError] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    heading.current?.focus();
    void supportRequest<{ visits: OperationVisit[] }>("/users/health/operation-visits?" + new URLSearchParams({ kind }),
      { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) { setVisits(result.visits); setError(""); }
    }).catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [kind, retry]);
  return <section className="section-data-action" aria-labelledby="operation-visit-heading">
    <h3 id="operation-visit-heading" tabIndex={-1} ref={heading}>{operationNames[kind] ?? kind} · затронутые визиты</h3>
    <p className="support-muted">За последние 7 дней. До 50 визитов и 40 шагов в каждом. Время считается от первого записанного шага действия.</p>
    {!visits && !error && <p role="status">Загружаем историю визитов…</p>}
    {error && <p role="alert">{error}{" "}<button type="button" className="btn btn-outline" onClick={() => { setError(""); setRetry(x => x + 1); }}>Повторить</button></p>}
    {visits?.length === 0 && <p>Для этих операций пока нет истории по шагам. Ранее учитывались только итоги попыток.</p>}
    {visits?.map(visit => <details key={visit.userId + ":" + visit.visitId}>
      <summary>{formatSupportDate(visit.startedAt)} — {formatSupportDate(visit.lastAt)} · {visit.steps.length} шагов</summary>
      <ol className="support-history">{visit.steps.map(step => <li key={step.operationId + ":" + step.attempt + ":" + step.phase}>
        <span>{operationPhases[step.phase] ?? step.phase} · попытка {step.attempt}{step.issue && " · " + operationIssues[step.issue]}</span>
        <time>+{duration(step.offset)}</time>
      </li>)}</ol>
      <Link href={"/support/users/" + visit.userId}>Открыть карточку пользователя →</Link>
    </details>)}
    <button type="button" className="btn btn-outline" onClick={onClose}>Закрыть список визитов</button>
  </section>;
}

export function SupportHealth() {
  type Source = { storeId: number; storeName: string; marketplace: string; kind: string; issues: number; saved: number;
    lastResult: string | null; nextAttempt: string | null; completed: number | null; incomplete: number | null;
    savedFrom?: string | null; savedTo?: string | null; source?: string | null; problem?: string | null; resultCount?: number | null };
  type Health = { checkedAt: string; queue: { queued: number; running: number; waiting: number; blocked: number;
    due: number; oldestDue: string | null }; sources: Source[];
    operations?: { kind: string; started: number; sent: number; partial: number; failed: number; retried: number; unfinished: number;
      accountsStarted?: number; accountsCompleted?: number; accountsWithIssues?: number }[];
    weeks?: { kind: string; period: "current" | "previous"; started: number; completed: number; repeated: number;
      previewed?: number; submitted?: number; firstSuccess?: number; retryAccounts?: number; retrySuccess?: number;
      firstIssue: string | null; affectedAccounts: number | null; from: string; until: string }[];
    speed: { section: string; samples: number; slow: number; averageMs: number; buckets?: number[] }[] };
  const [data, setData] = useState<Health>();
  const [error, setError] = useState('');
  const [operation, setOperation] = useState("");
  const visitTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => {
      if (document.hidden) return;
      void supportRequest<Health>('/users/health', { signal: controller.signal })
        .then(result => { if (!controller.signal.aborted) { setData(result); setError(''); } })
        .catch(reason => { if (!controller.signal.aborted) setError(reason.message); });
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);
  return <div className="support-page">
    <header className="support-heading"><h1>Здоровье сервиса</h1><Link href="/support/users" className="btn">К пользователям</Link></header>
    {error && <p role="alert" className="support-error">{error}</p>}
    {!data && !error && <p role="status">Проверяем очередь…</p>}
    {data && <>
      <section className="card support-card">
        <h2>Очередь загрузок</h2>
        <dl className="support-properties">
          <dt>В очереди</dt><dd>{data.queue.queued}</dd>
          <dt>В работе</dt><dd>{data.queue.running}</dd>
          <dt>Ожидают повтора</dt><dd>{data.queue.waiting}</dd>
          <dt>Требуют проверки</dt><dd>{data.queue.blocked}</dd>
          <dt>Уже пора выполнить</dt><dd>{data.queue.due}</dd>
          <dt>Дольше всего в ожидании</dt>
          <dd>{data.queue.oldestDue ? duration(Math.max(0, (Date.parse(data.checkedAt) - Date.parse(data.queue.oldestDue)) / 1000)) : 'Без задержек'}</dd>
        </dl>
        <p className="support-muted">Проверено {formatSupportDate(data.checkedAt)}</p>
      </section>
      <section className="card support-card">
        <h2>Источники по магазинам</h2>
        <p className="support-muted">Доля завершённых загрузок за 7 дней по Москве. Паузы из-за лимитов и ограничений подписки в расчёт не входят.</p>
        <SortableTable label="Источники данных магазинов" rows={data.sources} rowKey={source => source.storeId + ':' + source.kind}
          columns={[
            { key: 'shop', title: 'Магазин', value: source => (source.marketplace === 'ozon' ? 'Ozon' : 'ВБ') + ' · ' + source.storeName },
            { key: 'kind', title: 'Источник', value: source => (source.source && sourceName[source.source]) ||
              datasetName[source.kind] || sectionNames[source.kind] || 'Другой источник',
              render: source => <Link href={'/settings/integrations?' + new URLSearchParams({
                storeId:String(source.storeId),kind:source.kind,...(source.source ? {source:source.source} : {}),
              })}>{(source.source && sourceName[source.source]) || datasetName[source.kind] || sectionNames[source.kind] || 'Другой источник'}</Link> },
            { key: 'state', title: 'Состояние', value: source => integrationProblemLabel(source.problem) ??
              (source.resultCount === 0 ? 'Загружено · записей нет' : source.lastResult ? 'Есть сохранённые данные' : 'Успешной выгрузки пока нет') },
            { key: 'issues', title: 'С проблемой', value: source => source.issues, numeric: true },
            { key: 'saved', title: 'С выгрузкой', value: source => source.saved, numeric: true },
            { key: 'completed', title: 'Успешно за 7 дней', value: source => source.completed === null ? null : source.completed / (source.completed + (source.incomplete ?? 0)),
              numeric: true, render: source => {
                const total = (source.completed ?? 0) + (source.incomplete ?? 0);
                return total ? `${Math.round(100 * (source.completed ?? 0) / total)}% · ${source.completed} из ${total}` : 'Пока нет попыток';
              } },
            { key: 'updated', title: 'Последняя успешная выгрузка', value: source => source.lastResult, render: source =>
              <>{formatSupportDate(source.lastResult)}
                {source.savedFrom && source.savedTo && <small className="integration-detail">Охват · {source.savedFrom} — {source.savedTo}</small>}</> },
            { key: 'next', title: 'Следующий повтор', value: source => source.nextAttempt, render: source => formatSupportDate(source.nextAttempt) },
          ]} />
        <Link className="btn btn-card-action" href="/settings/integrations">Открыть журнал текущей компании →</Link>
      </section>
      <section className="card support-card">
        <h2>Действия пользователей</h2>
        <details className="section-data-action">
          <summary>Завершение и повторы за две недели</summary>
          <p className="support-muted">Два периода по семь завершённых дней, МСК. Один аккаунт считается один раз. Повтор — несколько самостоятельных операций, включая использование в разных компаниях.</p>
          {["photo", "ad-schedule", "cost-import"].map(kind => <section className="section-data-action" key={kind}>
            <h3>{operationNames[kind]}</h3>
            {data.weeks?.filter(row => row.kind === kind).map(row => <div key={row.period}>
              <strong>{row.period === "current" ? "Последние 7 дней" : "Предыдущие 7 дней"}</strong>
              <p className="support-muted">{formatSupportDate(row.from)} — {formatSupportDate(new Date(Date.parse(row.until) - 1).toISOString())}</p>
              {row.started > 0 ? <p>Открыли {row.started} · Предпросмотр {row.previewed ?? "—"} · Отправили {row.submitted ?? "—"} ·
                Принято сервисом {row.completed} ({Math.round(100 * row.completed / row.started)}%) · Использовали повторно {row.repeated}</p> : <p>За этот период попыток нет.</p>}
              {row.started >= 5 && (row.retryAccounts ?? 0) >= 5 && <p>Принято с первой попытки · {row.firstSuccess ?? "—"} из {row.started}.
                Принято с повторной · {row.retrySuccess ?? "—"} из {row.retryAccounts}.</p>}
              {row.started > 0 && kind !== "cost-import" && <p className="support-muted">Подтверждение площадки проверяется в журнале кампании или теста.</p>}
              {row.firstIssue && <p>Частый первый шаг с ошибкой · {operationPhases[row.firstIssue] ?? row.firstIssue} · {row.affectedAccounts} аккаунтов.</p>}
            </div>)}
            {data.weeks?.some(row => row.kind === kind && row.period === "current" && row.affectedAccounts) &&
              <button type="button" className="btn btn-outline" onClick={event => {
                visitTrigger.current = event.currentTarget;
                setOperation(kind);
              }}>Посмотреть затронутые визиты</button>}
          </section>)}
        </details>
        <p className="support-muted">За последние 7 дней. Незавершённые — операции, по которым за 15 минут не было результата. В таблице учитывается состояние после последней попытки.</p>
        {!!data.operations?.some(row => row.started > 0) && <div className="section-data-action">
          <h3>Где чаще прерываются операции</h3>
          <ol>{data.operations.filter(row => row.started > 0 && row.unfinished + row.failed + row.partial > 0)
            .sort((a, b) => b.unfinished + b.failed + b.partial - a.unfinished - a.failed - a.partial).slice(0, 3).map(row =>
              <li key={row.kind}><strong>{operationNames[row.kind] ?? row.kind}</strong>
                {' · '}{row.unfinished} без результата, {row.failed} с ошибкой, {row.partial} частично из {row.started} начатых.
                {" "}<button className="btn btn-outline" type="button" onClick={event => {
                  visitTrigger.current = event.currentTarget;
                  setOperation(row.kind);
                }}>Посмотреть визиты<span className="sr-only"> · {operationNames[row.kind] ?? row.kind}</span></button></li>)}</ol>
        </div>}
        {operation && <OperationVisits key={operation} kind={operation} onClose={() => {
          setOperation(""); visitTrigger.current?.focus();
        }} />}
        {data.operations?.length ? <SortableTable label="Результаты действий пользователей" rows={data.operations} rowKey={row => row.kind} columns={[
          { key: 'kind', title: 'Действие', value: row => operationNames[row.kind] ?? row.kind },
          { key: 'started', title: 'Начато', numeric: true, value: row => row.started },
          { key: 'sent', title: 'Принято сервисом', numeric: true, value: row => row.sent },
          { key: 'partial', title: 'Принято частично', numeric: true, value: row => row.partial },
          { key: 'failed', title: 'С ошибкой', numeric: true, value: row => row.failed },
          { key: 'retried', title: 'Повторяли', numeric: true, value: row => row.retried },
          { key: 'unfinished', title: 'Незавершено', numeric: true, value: row => row.unfinished },
          { key: 'completionRate', title: 'Доля принятых', numeric: true, value: row => row.started > 0 ? row.sent / row.started : null,
            render: row => row.started > 0 ? hourFormat.format(100 * row.sent / row.started) + '% · ' + row.sent + ' из ' + row.started : '—' },
          { key: 'accounts', title: 'Аккаунты', numeric: true, value: row => row.accountsStarted,
            render: row => row.accountsStarted == null ? '—' : row.accountsStarted < 5 ? 'Меньше пяти аккаунтов'
              : row.accountsStarted + ' начали · ' + row.accountsCompleted + ' завершили · ' + row.accountsWithIssues + ' столкнулись со сбоем или прервали' },
        ]} /> : <p className="support-muted">За выбранный период попыток пока нет.</p>}
      </section>
      <section className="card support-card">
        <h2>Скорость открытия разделов</h2>
        <p className="support-muted">За 7 дней. Время до открытия раздела, сохранённых и актуальных данных. Для данных учитывается время, пока вкладка видима. Распределение включает замеры с момента обновления.</p>
        {data.speed?.length ? <SortableTable label="Скорость открытия разделов" rows={data.speed} rowKey={row => row.section} columns={[
          { key: 'section', title: 'Раздел', value: row => {
            const part = row.section.split(':').at(-1) ?? row.section;
            return sectionNames[part] ?? part;
          } },
          { key: 'stage', title: 'Что открыли', value: row => row.section.startsWith('saved:') ? 'Сохранённые данные'
            : row.section.startsWith('current:') ? 'Актуальные данные' : 'Интерфейс' },
          { key: 'count', title: 'Замеров', numeric: true, value: row => row.samples },
          { key: 'average', title: 'В среднем', numeric: true, value: row => row.averageMs,
            render: row => counts.format(row.averageMs) + ' мс' },
          { key: 'slow', title: 'Дольше 2 секунд', numeric: true, value: row => row.slow / row.samples,
            render: row => hourFormat.format(100 * row.slow / row.samples) + '% · ' + row.slow + ' из ' + row.samples },
          { key: 'distribution', title: 'Распределение', sortable: false, value: () => null, render: row => {
            const total = row.buckets?.reduce((sum, count) => sum + count, 0) ?? 0;
            return total ? <>
              <small>{counts.format(total)} из {counts.format(row.samples)} замеров имеют распределение по интервалам</small>
              <ul>{['До 2 с', '2–10 с', '10–30 с', '30–120 с', 'Дольше 2 мин'].map((label, index) => {
                const count = row.buckets?.[index] ?? 0;
                return <li key={label}>{label} · {hourFormat.format(100 * count / total)}% · {counts.format(count)}</li>;
              })}</ul>
            </> : <span>Новые замеры ещё собираются</span>;
          } },
        ]} /> : <p className="support-muted">Замеры появятся после открытия разделов пользователями.</p>}
      </section>
    </>}
  </div>;
}

export function SupportUserPage({ userId }: { userId: string }) {
  const [data, setData] = useState<UserDiagnosis | null>(null);
  const [period, setPeriod] = useSupportPeriod();
  const activityRange = linkedActivityRange(useSearch());
  const registry = new URLSearchParams({ period, ...(activityRange ? { activity:'1', activityFrom:activityRange.from, activityTo:activityRange.to } : {}) });
  const [image, setImage] = useState<{ blob: Blob; screenshot: ActiveScreenshot } | null>(null);
  const [visibleImage, setVisibleImage] = useState<string | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    supportRequest<UserDiagnosis>(`/users/${userId}`, { signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setData(value);
    })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [userId]);

  useEffect(() => {
    if (!image) { setVisibleImage(null); return; }
    const url = URL.createObjectURL(image.blob);
    setVisibleImage(url);
    const remaining = new Date(image.screenshot.expiresAt).getTime() - Date.now();
    const expiry = window.setTimeout(() => setImage(null), Math.max(0, remaining));
    return () => { URL.revokeObjectURL(url); window.clearTimeout(expiry); };
  }, [image]);

  async function view(screenshot: ActiveScreenshot) {
    setLoadingImage(true); setError('');
    try {
      const blob = await supportRequest<Blob>(`/users/${userId}/screenshots/${screenshot.id}/views`, { method: 'POST' });
      setImage({ blob, screenshot });
      setData(await supportRequest<UserDiagnosis>(`/users/${userId}`));
    } catch (failure) { setError((failure as Error).message); }
    finally { setLoadingImage(false); }
  }

  const company = (id: string) => data?.companies.find(item => item.id === id)?.name ?? 'Компания';
  return <div className="support-page">
    <header className="support-heading"><h1>{data?.user.email ?? 'Карточка пользователя'}</h1><Link href={'/support/users?' + registry} className="btn btn-outline">{activityRange ? 'К активности пользователей' : 'К пользователям'}</Link></header>
    {error && <p className="support-error" role="alert">{error}</p>}
    {!data && !error && <p role="status" className="support-muted">Загружаем карточку…</p>}
    {data && <>
      <div className="support-columns">
        <section className="card support-card">
          <h2>Аккаунт</h2>
          <dl className="support-properties">
            <dt>Регистрация</dt><dd>{formatSupportDate(data.user.createdAt)}</dd>
            <dt>Подтверждение почты</dt><dd>{formatSupportDate(data.user.verifiedAt)}</dd>
            <dt>Последний вход</dt><dd>{formatSupportDate(data.user.lastLoginAt)}</dd>
            <dt>Состояние</dt><dd>{data.user.status === 'active' ? 'Активен' : 'Ограничен'}</dd>
          </dl>
          <h3>Компании и роли</h3>
          {data.companies.length === 0 ? <p className="support-muted">Участий в компаниях нет.</p> :
            <ul className="support-history">{data.companies.map(item => <li key={item.id}><span>{item.name}</span><span>{roleNames[item.role] ?? item.role}</span></li>)}</ul>}
        </section>
        <section className="card support-card">
          <h2>Последние ошибки сервиса</h2>
          {data.errors.length === 0 ? <p className="support-muted">Серверных ошибок за 30 дней нет в журнале.</p> :
            <ul className="support-history">{data.errors.map((entry, index) => <li key={entry.companyId + ':' + entry.occurredAt + ':' + index}>
              <span>{company(entry.companyId)} · {sectionNames[entry.section] ?? entry.section} · HTTP {entry.status}<small>Запрос {entry.requestRef || '—'}</small></span>
              <time dateTime={entry.occurredAt}>{formatSupportDate(entry.occurredAt)}</time>
            </li>)}</ul>}
        </section>
      </div>
      <label className="support-engagement-period">Период активности <select className="input" value={period} onChange={event => setPeriod(event.target.value)}>
        {periodOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>
      <SupportEngagement key={userId} period={period} userId={userId} initialRange={activityRange} />
      <SupportVisits key={'visits:' + userId + ':' + period} userId={userId} period={period} />
      <SupportActivation key={'activation:' + userId + ':' + period} period={period} userId={userId} />
      <section className="card support-card"><h2>Подключения магазинов</h2>
        {data.connections.length === 0 ? <p className="support-muted">Доступных магазинов нет.</p> :
          <SortableTable label="Подключения магазинов" rows={data.connections} rowKey={item => item.id}
            columns={[
              { key: 'shop', title: 'Магазин', value: item => item.storeName,
                render: item => <>{item.marketplace === 'wildberries' ? 'ВБ' : 'Ozon'} · {item.storeName}</> },
              { key: 'company', title: 'Компания', value: item => company(item.companyId) },
              { key: 'loaded', title: 'Последняя загрузка', value: item => item.lastSyncAt, render: item => formatSupportDate(item.lastSyncAt) },
              { key: 'error', title: 'Ошибка площадки', value: item => item.providerStatus ? Number(item.providerStatus) : null, numeric: true,
                render: item => item.providerStatus ? 'HTTP ' + item.providerStatus + ' · ' + item.dataset : '—' },
              { key: 'retry', title: 'Повтор', value: item => item.nextAttemptAt, render: item => formatSupportDate(item.nextAttemptAt) },
            ]} />}
      </section>
      <section className="card support-card"><h2>Снимки с разрешением на просмотр</h2>
        {Boolean(data.diagnostics?.length) && <details><summary>Диагностика, отправленная пользователем</summary>
          <ul className="support-history">{data.diagnostics?.map(report => <li key={report.id}>
            {report.source} · {report.problem} · {formatSupportDate(report.observedAt)}
            <small>Обращение {report.id}{report.requestRef ? ' · запрос ' + report.requestRef : ''}</small>
          </li>)}</ul>
        </details>}
        {data.screenshots.length === 0 ? <p className="support-muted">Пользователь пока не предоставил доступ к снимку.</p> :
          <ul className="support-history">{data.screenshots.map(screenshot => <li key={screenshot.id}>
            <div><strong>{screenshot.section}</strong><small>{company(screenshot.companyId)} · до {formatSupportDate(screenshot.expiresAt)}</small><p>{screenshot.description}</p></div>
            <button className="btn" disabled={loadingImage} onClick={() => void view(screenshot)}>Открыть снимок</button>
          </li>)}</ul>}
        {image && visibleImage && <div className="support-open-image">
          <header><strong>{image.screenshot.section}</strong><button className="btn" onClick={() => setImage(null)}>Закрыть снимок</button></header>
          <img className="support-preview" src={visibleImage} alt={`Снимок раздела «${image.screenshot.section}»`} />
        </div>}
        <h3>История просмотров</h3><SupportViews views={data.views} />
      </section>
    </>}
  </div>;
}
