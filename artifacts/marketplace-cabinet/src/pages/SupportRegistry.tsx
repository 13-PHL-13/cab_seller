import SortableTable from "@/components/SortableTable";
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import DashboardChart, { Change } from '@/components/DashboardChart';
import { type SupportShare, type SupportView, supportRequest, formatSupportDate } from '../lib/support-api';
import './support.css';

type SupportUser = { id: string; email: string; status: string; createdAt: string; verifiedAt: string | null; lastLoginAt: string | null };
type Registry = { totals: { total: number; registered: number; confirmed: number }; matching: number; users: SupportUser[]; pageSize: number };
type Activity = {
  online: number;
  startedOn: string | null;
  today: string;
  currentTotal: number;
  previousTotal: number;
  days: Array<{ date: string; active: number }>;
};
type ActiveScreenshot = Pick<SupportShare, 'id' | 'section' | 'createdAt' | 'expiresAt'> & { description: string; companyId: string };
type UserDiagnosis = {
  user: SupportUser;
  companies: Array<{ id: string; name: string; role: string }>;
  connections: Array<{ id: number; companyId: string; marketplace: string; storeName: string; lastSyncAt: string | null; dataset: string | null; providerStatus: string | null; nextAttemptAt: string | null }>;
  screenshots: ActiveScreenshot[];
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

function SupportActivity({ period }: { period: number }) {
  const [activity, setActivity] = useState<Activity | null>(null);
  const [error, setError] = useState(false);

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
  return <section className="card support-card support-activity">
    <div className="support-activity-heading">
      <div><h2>Активность пользователей</h2><p className="support-muted">Уникальные аккаунты по дням. Время Екатеринбурга.</p></div>
      <div className="support-online"><strong>{activity && !error ? counts.format(activity.online) : '—'}</strong>
        <span>Онлайн за 5 минут</span>
      </div>
    </div>
    {error && <p role="status" className="support-muted">Статистика временно недоступна.</p>}
    {!activity && !error && <p role="status" className="support-muted">Загружаем статистику…</p>}
    {activity && !activity.startedOn && <p className="support-muted">График появится после первого посещения кабинета.</p>}
    {activity?.startedOn && <>
      <p className="support-activity-total"><strong>{counts.format(activity.currentTotal)}</strong> активных аккаунтов за {period} дн.
        {comparable && <> <Change value={activity.currentTotal} previous={activity.previousTotal} /> к предыдущему периоду</>}
      </p>
      <div className="prototype-dashboard"><DashboardChart title="Активность по дням" dates={dates} metricOnly bar
        series={[
          { key: 'activity', label: 'Активные аккаунты', color: '#227c70', values: dates.map(activeOn) },
          ...(previous.some(value => value !== null) ? [{ key: 'previous', label: 'Предыдущий период', color: '#92a49f', values: previous, previous: true }] : []),
        ]} /></div>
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
  const [period, setPeriod] = useState('30');
  const [page, setPage] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError('');
    const params = new URLSearchParams({ search: query, period, page: String(page) });
    supportRequest<Registry>(`/users?${params}`, { signal: controller.signal }).then(setData)
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [query, page, period]);

  function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(0);
    setQuery(search.trim());
  }

  return <div className="support-page">
    <header className="support-heading"><h1>Пользователи</h1><Link href="/support" className="btn">К поддержке</Link></header>
    {error && <p role="alert" className="support-error">{error}</p>}
    <div className="support-stats">
      <section className="card support-card"><h2>Всего аккаунтов</h2><strong>{data ? counts.format(data.totals.total) : '—'}</strong></section>
      <section className="card support-card"><h2>Зарегистрировались за период</h2><strong>{data ? counts.format(data.totals.registered) : '—'}</strong></section>
      <section className="card support-card"><h2>Из них подтвердили почту</h2><strong>{data ? counts.format(data.totals.confirmed) : '—'}</strong></section>
    </div>
    <SupportActivity key={period} period={Number(period)} />
    <section className="card support-card">
      <div className="support-filters">
        <form onSubmit={find}><label>Поиск по email<input className="input" type="search" maxLength={254} value={search} onChange={event => setSearch(event.target.value)} /></label>
          <button className="btn">Найти</button>
          {query && <button className="btn" type="button" onClick={() => { setSearch(''); setQuery(''); setPage(0); }}>Сбросить</button>}
        </form>
        <label>Период сводки<select className="input" value={period} onChange={event => setPeriod(event.target.value)}>
          <option value="7">7 дней</option><option value="30">30 дней</option><option value="90">90 дней</option>
        </select></label>
      </div>
      {!data && !error && <p role="status" className="support-muted">Загружаем пользователей…</p>}
      {data && <>
        {data.users.length === 0 ? <p className="support-muted">Пользователи не найдены.</p> :
          <SortableTable label="Зарегистрированные пользователи" rows={data.users} rowKey={user => user.id}
            columns={[
              { key: 'user', title: 'Пользователь', value: user => user.email, render: user => <Link href={'/support/users/' + user.id}>{user.email}</Link> },
              { key: 'registered', title: 'Регистрация', value: user => user.createdAt, render: user => formatSupportDate(user.createdAt) },
              { key: 'verified', title: 'Почта', value: user => user.verifiedAt ? 'Подтверждена' : 'Ждёт подтверждения' },
              { key: 'lastLogin', title: 'Последний вход', value: user => user.lastLoginAt, render: user => formatSupportDate(user.lastLoginAt) },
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

export function SupportUserPage({ userId }: { userId: string }) {
  const [data, setData] = useState<UserDiagnosis | null>(null);
  const [image, setImage] = useState<{ blob: Blob; screenshot: ActiveScreenshot } | null>(null);
  const [visibleImage, setVisibleImage] = useState<string | null>(null);
  const [loadingImage, setLoadingImage] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    supportRequest<UserDiagnosis>(`/users/${userId}`, { signal: controller.signal }).then(setData)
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
    <header className="support-heading"><h1>{data?.user.email ?? 'Карточка пользователя'}</h1><Link href="/support/users" className="btn">К пользователям</Link></header>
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
            <ul className="support-history">{data.errors.map(entry => <li key={entry.companyId}>
              <span>{company(entry.companyId)} · {entry.section} · HTTP {entry.status}<small>Запрос {entry.requestRef || '—'}</small></span>
              <time dateTime={entry.occurredAt}>{formatSupportDate(entry.occurredAt)}</time>
            </li>)}</ul>}
        </section>
      </div>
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
