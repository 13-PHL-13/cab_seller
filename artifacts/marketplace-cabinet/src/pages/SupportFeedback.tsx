import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'wouter';
import { formatSupportDate, supportRequest } from '../lib/support-api';
import { sectionNames } from '../lib/support-engagement';

const sections: Record<string, string> = { ...sectionNames, other: 'Другое' };
const categories = {
  data: 'Данные и расчёты',
  speed: 'Скорость и загрузка',
  operation: 'Сохранение и действия',
  navigation: 'Интерфейс и навигация',
  access: 'Вход и права доступа',
  other: 'Другое',
};
const kinds = { issue: 'Проблема', idea: 'Предложение' };
type Kind = keyof typeof kinds;
type Category = keyof typeof categories;
type Entry = { id: string; kind: Kind; section: string; category: Category; message: string; createdAt: string; userId?: string; companyId?: string };
type Group = Pick<Entry, 'kind' | 'section' | 'category'> & { count: number; users: number; lastAt: string };

function FeedbackEntries({ entries }: { entries: Entry[] }) {
  return <ul className="support-feedback-entries">{entries.map(entry => <li key={entry.id}>
    <p><strong>{sections[entry.section] ?? 'Другое'} · {categories[entry.category]}</strong></p>
    <p className="support-muted">{kinds[entry.kind]} · {formatSupportDate(entry.createdAt)} · № {entry.id.slice(0, 8)}
      {entry.userId && <> · <Link href={'/support/users/' + entry.userId}>Пользователь</Link></>}</p>
    <p className="support-feedback-message">{entry.message}</p>
  </li>)}</ul>;
}

export function SupportFeedbackForm({ query }: { query: URLSearchParams }) {
  const [kind, setKind] = useState<Kind>(query.get('kind') === 'idea' ? 'idea' : 'issue');
  const initial = query.get('topic') ?? '';
  const [section, setSection] = useState(Object.hasOwn(sections, initial) ? initial : 'other');
  const [category, setCategory] = useState('');
  const [message, setMessage] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [notice, setNotice] = useState('');
  const sent = useRef<{ payload: string; id: string } | null>(null);
  const currentSubmission = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    void supportRequest<{ items: Entry[] }>('/feedback', { signal: controller.signal })
      .then(result => setEntries(existing => [...new Map([...existing, ...result.items].map(item => [item.id, item])).values()]))
      .catch(failure => { if (!controller.signal.aborted) setHistoryError((failure as Error).message); });
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (currentSubmission.current) return;
    setNotice('');
    if (message.trim().length < 3) { setError('Опишите ситуацию хотя бы тремя символами.'); return; }
    setError('');
    const input = { kind, section, category, message: message.trim() };
    const payload = JSON.stringify(input);
    if (sent.current?.payload !== payload) sent.current = { payload, id: crypto.randomUUID() };
    currentSubmission.current = true;
    setBusy(true);
    try {
      const entry = await supportRequest<Entry>('/feedback', {
        method: 'POST', body: JSON.stringify({ ...input, id: sent.current.id }),
      });
      setEntries(items => [entry, ...items.filter(item => item.id !== entry.id)].slice(0, 10));
      setMessage('');
      sent.current = null;
      setNotice(`${kind === 'idea' ? 'Предложение' : 'Обращение'} № ${entry.id.slice(0, 8)} принято.`);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      currentSubmission.current = false;
      setBusy(false);
    }
  }

  return <section className="card support-card" aria-labelledby="feedback-title">
    <h2 id="feedback-title">Написать команде сервиса</h2>
    <p className="support-muted">Сообщите о проблеме или предложите улучшение. Для вопроса со снимком используйте отдельную форму ниже.</p>
    <form className="support-form" onSubmit={submit}>
      <fieldset disabled={busy} className="support-feedback-fields">
        <legend>Обращение</legend>
        <div className="support-feedback-selects">
          <label>Тип<select className="input" aria-label="Тип" value={kind} onChange={event => setKind(event.target.value as Kind)}>
            {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Раздел<select className="input" aria-label="Раздел" value={section} onChange={event => setSection(event.target.value)}>
            {Object.entries(sections).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>Тема<select className="input" aria-label="Тема" required value={category} onChange={event => setCategory(event.target.value)}>
            <option value="">Выберите тему</option>
            {Object.entries(categories).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
        </div>
        <label>{kind === 'issue' ? 'Что произошло и какого результата вы ожидали?' : 'Что изменить и как это поможет?'}
          <textarea className="input" required minLength={3} maxLength={1500} rows={3}
            aria-describedby="feedback-text-hint" value={message} onChange={event => setMessage(event.target.value)} />
        </label>
        <p className="support-muted" id="feedback-text-hint">До 1500 символов. Скройте API-ключи, пароли и данные покупателей.</p>
        <button type="submit" className="btn btn-primary">{busy ? 'Отправляем…' : kind === 'issue' ? 'Отправить обращение' : 'Отправить предложение'}</button>
      </fieldset>
      {error && <p className="support-error" role="alert">{error}</p>}
      {notice && <p className="support-notice" role="status">{notice}</p>}
    </form>
    <details className="section-data-action">
      <summary>Мои обращения {entries.length > 0 && `· ${entries.length}`}</summary>
      {historyError ? <p className="support-error">{historyError}</p> : entries.length ? <FeedbackEntries entries={entries} />
        : <p className="support-muted">Здесь появятся последние отправленные сообщения.</p>}
    </details>
  </section>;
}

export function SupportFeedbackRanking({ period }: { period: string }) {
  const [groups, setGroups] = useState<Group[]>();
  const [selected, setSelected] = useState<Group | null>(null);
  const [entries, setEntries] = useState<{ items: Entry[]; more: boolean }>();
  const [page, setPage] = useState(1);
  const [error, setError] = useState('');
  const [detailError, setDetailError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void supportRequest<{ groups: Group[] }>('/users/feedback?' + new URLSearchParams({ period }), { signal: controller.signal })
      .then(result => setGroups(result.groups))
      .catch(failure => { if (!controller.signal.aborted) setError((failure as Error).message); });
    return () => controller.abort();
  }, [period]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ period, kind: selected.kind, section: selected.section, category: selected.category, page: String(page) });
    void supportRequest<{ items: Entry[]; more: boolean }>('/users/feedback?' + query, { signal: controller.signal })
      .then(setEntries)
      .catch(failure => { if (!controller.signal.aborted) setDetailError((failure as Error).message); });
    return () => controller.abort();
  }, [period, selected, page]);
  const changePage = (next: number) => { setEntries(undefined); setDetailError(''); setPage(next); };
  return <section className="card support-card" aria-labelledby="feedback-ranking-title">
    <h2 id="feedback-ranking-title">Обратная связь</h2>
    <p className="support-muted">Группы по разделу и теме, от самых частых. Число авторов показывает, сколько пользователей написали о каждой группе.</p>
    {error ? <p className="support-error" role="alert">{error}</p> : !groups ? <p role="status">Загружаем обращения…</p> : !groups.length
      ? <p className="support-muted">За выбранный период обращений нет.</p>
      : <ol className="support-feedback-entries">{groups.map(group => <li key={group.kind + group.section + group.category}>
          <button type="button" className="btn btn-outline" aria-expanded={selected === group} onClick={() => {
            changePage(1);
            setSelected(last => last === group ? null : group);
          }}>{sections[group.section] ?? 'Другое'} · {categories[group.category]}</button>
          <p className="support-muted">{kinds[group.kind]} · Обращений {group.count} · Авторов {group.users} · Последнее {formatSupportDate(group.lastAt)}</p>
          {selected === group && <div>
            {detailError ? <p className="support-error" role="alert">{detailError}</p> : !entries ? <p role="status">Загружаем сообщения…</p> : <>
              <FeedbackEntries entries={entries.items} />
              {(page > 1 || entries.more) && <div className="header-actions"><button type="button" className="btn" disabled={page === 1}
                onClick={() => changePage(page - 1)}>Назад</button><span>Страница {page}</span><button type="button" className="btn" disabled={!entries.more}
                onClick={() => changePage(page + 1)}>Далее</button></div>}
            </>}
          </div>}
        </li>)}</ol>}
  </section>;
}
