import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useCollaboration } from '@/components/CollaborationProvider';
import { workspaceRequest, WorkspaceRequestError } from '@/lib/collaboration-api';
import { useSavedReport } from '@/lib/use-saved-report';
import ReportRefreshError from '@/components/ReportRefreshError';
import { ChevronDown, CircleHelp, ExternalLink, MessagesSquare, Star } from 'lucide-react';
import './inbox.css';

import WbReviewReplies, { WbReviewRepliesSummary } from './WbReviewReplies';

const tabs = { feedbacks: 'Отзывы ВБ', questions: 'Вопросы ВБ', chats: 'Чаты ВБ' } as const;
type Tab = keyof typeof tabs;
type OzonTab = 'reviews' | 'questions';
const tabIcons = { feedbacks: Star, questions: CircleHelp, chats: MessagesSquare };
type ProductContext = { productTitle?: string; image?: string | null };
type Entry = ProductContext & { id: string; title: string; article: string; text: string; pros: string; cons: string; date: string;
  rating: number | null; answer: string; editable: boolean; published?: boolean; page?: number };
type Chat = ProductContext & { id: string; article: string; order: string; preview: string; timestamp: number | null; canReply: boolean };
type Message = { id: string; sender: 'client' | 'seller'; text: string; timestamp: number | null };
type Shop = { id: number; name: string; items?: Entry[]; chats?: Chat[]; messages?: Message[];
  next?: number | null; unanswered?: number | null; answered?: number | null;
  coverage?: { checked: number; pages: number; hasMore: boolean; partial: boolean };
  error?: string; waiting?: boolean; sync?: { state: string; stale: boolean; updatedAt?: string | null } };

const url = (tab: Tab, store: string) =>
  '/inbox/' + tab + (store ? '?' + new URLSearchParams({ store }) : '');
const date = (value: number | string | null) => {
  const result = value ? new Date(value) : null;
  return result && Number.isFinite(result.getTime())
    ? result.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' }) : '';
};

type InboxReport = { shops: Shop[] };
const inboxUpdating = ({ shops }: InboxReport) =>
  shops.some(shop => shop.waiting || shop.coverage?.partial || (shop.sync?.stale && shop.sync.state !== 'blocked'));

function useInbox(key: string) {
  return useSavedReport<InboxReport>(key ? '/api/marketplace/inbox?' + key : '', inboxUpdating);
}

function Status({ shop }: { shop: Shop }) {
  return <>
    {shop.error || shop.sync?.stale ? <p className="card-sub" role="status">{shop.error ||
      (shop.sync?.state === 'blocked' ? 'Обновление недоступно. Показана последняя загрузка.' : 'Список обновляется.')}</p> : null}
    {shop.sync?.updatedAt && <p className="card-sub">Данные от {date(shop.sync.updatedAt)} МСК</p>}
  </>;
}

function Overview({ store }: { store: string }) {
  const feedbacks = useInbox(String(new URLSearchParams({ tab: 'feedbacks', ...(store ? { storeId: store } : {}) })));
  const questions = useInbox(String(new URLSearchParams({ tab: 'questions', ...(store ? { storeId: store } : {}) })));
  const chats = useInbox(String(new URLSearchParams({ tab: 'chats', ...(store ? { storeId: store } : {}) })));
  const sources = [
    { tab: 'feedbacks', label: 'Отзывы без ответа', result: feedbacks },
    { tab: 'questions', label: 'Вопросы без ответа', result: questions },
    { tab: 'chats', label: 'Доступные чаты', result: chats },
  ] as const;
  return <div className="inbox-overview">
    {sources.map(({ tab, label, result }) => {
      const Icon = tabIcons[tab];
      return <section className="card inbox-overview-card" key={tab}>
      <h2><Icon size={19} aria-hidden="true" />{label}</h2>
      {!result && <p role="status">Загружаем данные ВБ…</p>}
      <ReportRefreshError report={result} />
      {result?.data?.shops.length === 0 && <p className="card-sub">Доступных магазинов ВБ нет.</p>}
      {result?.data?.shops.map(shop => {
        const value = tab === 'chats' ? shop.chats?.length : shop.unanswered;
        return <div className="inbox-store-count" key={shop.id}>
          <Link href={url(tab, String(shop.id))}>
            <span>ВБ · {shop.name}</span><strong>{value ?? (shop.waiting ? 'Ждём ответ ВБ' : 'Счётчик не получен')}</strong>
          </Link>
          <Status shop={shop} />
        </div>;
      })}
      <Link className="btn btn-card-action" href={url(tab, store)}>Открыть {tab === 'feedbacks' ? 'отзывы' : tab === 'questions' ? 'вопросы' : 'чаты'} ВБ →</Link>
    </section>; })}
  </div>;
}

function Reply({ tab, shop, id, existing, answered, page, next, oldest = false }: {
  tab: Tab; shop: number; id: string; existing: string; answered: boolean; page: number; next?: () => void; oldest?: boolean;
}) {
  const { workspace } = useCollaboration();
  const draftKey = workspace ? ['navigator-inbox', workspace.activeCompanyId, workspace.currentUserId, shop, tab, id].join(':') : '';
  const [draft, setDraft] = useState<string>();
  const text = draft ?? (draftKey ? sessionStorage.getItem(draftKey) : null) ?? existing;
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'checking'>('idle');
  const [unconfirmedAt, setUnconfirmedAt] = useState(() => draftKey ? Number(sessionStorage.getItem(draftKey + ':attempt')) : 0);
  const [error, setError] = useState('');
  const maxLength = tab === 'chats' ? 1000 : 5000;
  function setAttempt(time: number) {
    setUnconfirmedAt(time);
    if (!draftKey) return;
    if (time) sessionStorage.setItem(draftKey + ':attempt', String(time));
    else sessionStorage.removeItem(draftKey + ':attempt');
  }
  function markSent() {
    if (draftKey) sessionStorage.removeItem(draftKey);
    setAttempt(0);
    setState('sent');
  }
  function changeText(value: string) {
    setDraft(value);
    if (draftKey) sessionStorage.setItem(draftKey, value);
  }
  async function send() {
    const attempted = Date.now();
    setState('sending');
    setAttempt(attempted);
    setError('');
    try {
      await workspaceRequest('/api/marketplace/inbox/reply?storeId=' + shop, {
        method: 'POST', body: JSON.stringify({ tab, id, message: text, answered, page, oldest }),
      });
      markSent();
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.status < 500 && error.status !== 408) setAttempt(0);
      setError(error instanceof Error ? error.message : 'ВБ не подтвердил отправку.');
      setState('idle');
      setConfirming(false);
    }
  }
  async function checkReply() {
    setState('checking');
    setError('');
    const query = new URLSearchParams({ tab, storeId: String(shop), ...(tab === 'chats' ? { chatId: id } : { answered: '1', page: String(page),
      ...(oldest ? { sort: 'oldest' } : {}) }) });
    try {
      const result = await workspaceRequest<{ shops: Shop[] }>('/api/marketplace/inbox?' + query);
      const snapshot = result.shops.find(item => item.id === shop);
      const confirmed = tab === 'chats'
        ? snapshot?.messages?.some(message => message.sender === 'seller' && message.text.trim() === text.trim()
          && (message.timestamp ?? 0) >= unconfirmedAt - 1_000)
        : snapshot?.items?.some(item => item.id === id && item.answer.trim() === text.trim());
      if (confirmed) { markSent(); return; }
      setError(snapshot?.error ?? 'По доступной истории подтверждения пока нет. Проверьте обращение в кабинете ВБ.');
    } catch {
      setError('Историю ВБ пока не удалось проверить. Черновик сохранён.');
    }
    setState('idle');
  }
  if (state === 'sent') return <>
    <p role="status">{tab === 'chats' ? 'Сообщение отправлено.' : 'ВБ принял ответ. Он появится после обработки площадкой.'}</p>
    {next && <button className="btn btn-card-action" type="button" onClick={next}>Следующее без ответа →</button>}
  </>;
  return <div className="inbox-list">
    <label className="form-field">
      <span>{tab === 'chats' ? 'Сообщение покупателю' : 'Ответ покупателю'}</span>
      <textarea rows={3} value={text} maxLength={maxLength} disabled={confirming || unconfirmedAt > 0}
        onChange={event => changeText(event.target.value)} />
    </label>
    {!text && !confirming && !unconfirmedAt && tab !== 'chats' && <label className="form-field">
      <span>Шаблон ответа</span>
      <select value="" onChange={event => changeText(event.target.value)}>
        <option value="">Выбрать шаблон</option>
        {tab === 'feedbacks' && <option value="Здравствуйте! Спасибо, что поделились отзывом.">Благодарность за отзыв</option>}
        <option value="Здравствуйте! Спасибо за обращение. ">Начало ответа покупателю</option>
      </select>
    </label>}
    {error && <p role="alert">{error}</p>}
    {unconfirmedAt > 0 && state !== 'sending' ? <div className="section-data-action">
      <p>ВБ ещё не подтвердил отправку. Черновик сохранён.</p>
      <div className="header-actions">
        <button className="btn btn-primary" type="button" disabled={state === 'checking'} onClick={() => void checkReply()}>
          {state === 'checking' ? 'Проверяем…' : 'Проверить отправку'}
        </button>
        <a className="btn btn-outline" href="https://seller.wildberries.ru/" target="_blank" rel="noreferrer">Открыть кабинет ВБ</a>
      </div>
      <details><summary>Ответа нет в кабинете ВБ</summary>
        <button className="btn btn-outline" type="button" disabled={state === 'checking'}
          onClick={() => { setAttempt(0); setError(''); }}>Подтверждаю, что проверил. Вернуться к черновику</button>
      </details>
    </div> : confirming ? <div className="header-actions">
      <button className="btn btn-primary" type="button" disabled={state === 'sending'} onClick={() => void send()}>
        {state === 'sending' ? 'Отправляем…' : 'Подтвердить отправку'}
      </button>
      <button className="btn btn-outline" type="button" disabled={state === 'sending'} onClick={() => setConfirming(false)}>Вернуться к тексту</button>
    </div> : <button className="btn btn-outline" type="button" onClick={() => setConfirming(true)}
      disabled={text.trim().length < (tab === 'chats' ? 1 : 2) || text.trim() === existing}>Отправить в ВБ</button>}
  </div>;
}

function ChatHistory({ shop, chat }: { shop: number; chat: Chat }) {
  const [cursor, setCursor] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const query = new URLSearchParams({ tab: 'chats', storeId: String(shop), chatId: chat.id, cursor: String(cursor) });
  const state = useInbox(String(query));
  const result = state?.data?.shops[0];
  const hiddenByError = state?.error && !state.data && !state.retrying;
  const history = hiddenByError ? [] : messages;
  const visible = [...new Map([...history, ...result?.messages ?? []].map(message => [message.id, message])).values()]
    .sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
  return <div className="section-data-action">
    {chat.order && <p className="card-sub">Заказ ВБ {chat.order}</p>}
    {!state && <p role="status">Загружаем сообщения…</p>}
    <ReportRefreshError report={state} />
    {result && <Status shop={result} />}
    {visible.map(message => <p key={message.id}>
      <strong>{message.sender === 'seller' ? 'Магазин' : 'Покупатель'}</strong> · {date(message.timestamp)}<br />{message.text}
    </p>)}
    {result?.messages && !visible.length && <p className="card-sub">В этой части истории сообщений нет.</p>}
    {result?.next && <button className="btn btn-outline" type="button" onClick={() => {
      setMessages(visible);
      setCursor(result.next!);
    }}>Загрузить ещё сообщения</button>}
    {chat.canReply && !hiddenByError && <Reply tab="chats" shop={shop} id={chat.id} existing="" answered={false} page={0} />}
  </div>;
}

function InboxList({ tab, store, storageKey }: { tab: Tab; store: string; storageKey: string }) {
  const { workspace, tasks, openTask, createTask, canCreate } = useCollaboration();
  const params = new URLSearchParams(useSearch());
  const savedEntry = params.get('entry');
  const [saved] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem(storageKey + ':view') ?? '{}') as
      { oldest?: boolean; mine?: boolean; review?: boolean; attention?: boolean; answered?: boolean; page?: number; scroll?: number }; }
    catch { return {}; }
  });
  const explicit = params.has('answered') || params.has('entry') || params.has('page') || params.has('sort');
  const [oldest, setOldest] = useState(() => explicit ? params.get('sort') === 'oldest' : !!saved.oldest);
  const [mine, setMine] = useState(!explicit && !!saved.mine);
  const [review, setReview] = useState(!explicit && !!saved.review);
  const [attention, setAttention] = useState(params.get('queue') === 'attention' || !explicit && !!saved.attention);
  const [targetHours, setTargetHours] = useState(() => {
    const hours = Number(sessionStorage.getItem(storageKey + ':target-hours') ?? 24);
    return [12,24,48,72].includes(hours) ? hours : 24;
  });
  const [answered, setAnswered] = useState(explicit ? params.get('answered') === '1' : !!saved.answered);
  const [page, setPage] = useState(Math.min(332, Math.max(0, Math.trunc(Number(explicit ? params.get('page') : saved.page) || 0))));
  const [activeChat, setActiveChat] = useState(savedEntry && store ? store + ':' + savedEntry : '');
  const entries = useRef(new Map<string, HTMLDetailsElement>());
  const query = new URLSearchParams({ tab, answered: answered ? '1' : '0', page: String(page),
    ...(attention ? { queue: 'attention' } : {}),
    ...(store ? { storeId: store } : {}), ...((oldest || attention) && tab !== 'chats' ? { sort: 'oldest' } : {}) });
  const state = useInbox(mine ? '' : String(query));
  const area = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  useEffect(() => {
    const scroller = area.current?.closest('main');
    const target = scroller && getComputedStyle(scroller).overflowY === 'auto' ? scroller : window;
    const remember = () => {
      const scroll = target === window ? window.scrollY : (target as HTMLElement).scrollTop;
      if (restored.current) sessionStorage.setItem(storageKey + ':view', JSON.stringify({ oldest, mine, review, attention, answered, page, scroll }));
    };
    if (!restored.current && (state?.data || mine)) {
      restored.current = true;
      if (!explicit && saved.scroll && !savedEntry) target.scrollTo({ top: saved.scroll });
    }
    remember();
    target.addEventListener('scroll', remember, { passive: true });
    return () => target.removeEventListener('scroll', remember);
  }, [storageKey, oldest, mine, review, attention, answered, page, state?.data, explicit, savedEntry, saved.scroll]);
  const due = (value: string | number | null) => {
    if (value == null || value === '') return null;
    const created = new Date(value).getTime();
    return Number.isFinite(created) ? created + targetHours * 3_600_000 : null;
  };
  const needsAttention = (item: { date: string | number | null; rating: number | null; answer?: string | null }) =>
    !item.answer && (item.rating != null && item.rating <= 3 || (due(item.date) ?? Infinity) <= Date.now());
  const assigned = tasks.filter(task => task.assigneeUserId === workspace?.currentUserId && !['completed','archived'].includes(task.status) &&
    task.context?.reference?.startsWith('/inbox/' + tab + '?') && (!store || task.context.storeIds.includes(store)));
  const assign = (shop: Shop, entry: string, when: string, sourcePage = page) => {
    const reference = '/inbox/' + tab + '?' + new URLSearchParams({
      store: String(shop.id), entry, page: String(sourcePage), answered: answered ? '1' : '0',
      ...(oldest || attention ? { sort: 'oldest' } : {}), ...(attention ? { queue: 'attention' } : {}),
    });
    createTask({ section: tabs[tab], stores: 'ВБ · ' + shop.name, storeIds: [String(shop.id)], period: when, reference });
  };
  useEffect(() => {
    if (!state?.data || !savedEntry || !store || tab === 'chats') return;
    const element = entries.current.get(store + ':' + savedEntry);
    if (!element) return;
    element.open = true;
    element.scrollIntoView({ block: 'nearest' });
  }, [savedEntry, tab, store, state?.data]);
  return <div ref={area}>
    <div className="header-actions" aria-label="Очередь обращений">
      <button className={'btn ' + (!mine && !answered && !attention ? 'btn-primary' : 'btn-outline')} type="button" aria-pressed={!mine && !answered && !attention}
        onClick={() => { setMine(false); setReview(false); setAttention(false); setAnswered(false); setPage(0); }}>{tab === 'chats' ? 'Все чаты' : 'Нужен ответ'}</button>
      {tab !== 'chats' && <button className={'btn ' + (attention ? 'btn-primary' : 'btn-outline')} type="button" aria-pressed={attention}
        onClick={() => { setMine(false); setReview(false); setAttention(true); setAnswered(false); setPage(0); }}>Требует внимания</button>}
      {tab !== 'chats' && <button className={'btn ' + (!mine && answered && !review ? 'btn-primary' : 'btn-outline')} type="button" aria-pressed={!mine && answered && !review}
        onClick={() => { setMine(false); setReview(false); setAttention(false); setAnswered(true); setPage(0); }}>Обработанные</button>}
      {tab !== 'chats' && <button className={'btn ' + (!mine && review ? 'btn-primary' : 'btn-outline')} type="button" aria-pressed={!mine && review}
        onClick={() => { setMine(false); setAttention(false); setAnswered(true); setReview(true); setPage(0); }}>Ожидает подтверждения публикации</button>}
      <button className={'btn ' + (mine ? 'btn-primary' : 'btn-outline')} type="button" aria-pressed={mine} onClick={() => { setReview(false); setAttention(false); setMine(true); }}>
        Назначено мне{assigned.length > 0 && ' · ' + assigned.length}
      </button>
      {!mine && !attention && tab !== 'chats' && <label>Порядок обращений{" "}
        <select className="select" value={oldest ? 'oldest' : 'newest'} onChange={event => { setOldest(event.target.value === 'oldest'); setPage(0); }}>
          <option value="newest">Как в выгрузке</option><option value="oldest">Дольше ждут ответа</option>
        </select>
      </label>}
    </div>
    {attention && tab !== 'chats' && <section className="section-data-action">
      <label>Внутренний срок ответа{' '}
        <select className="select" value={targetHours} onChange={event=>{
          const next=Number(event.target.value); setTargetHours(next);
          sessionStorage.setItem(storageKey+':target-hours',String(next));
        }}>{[12,24,48,72].map(hours=><option value={hours} key={hours}>{hours} ч.</option>)}</select>
      </label>
      <p className="card-sub">В выборке открытые обращения, у которых прошёл внутренний срок или оценка 3 и ниже. Срок считается от даты обращения и действует только в этой вкладке.</p>
    </section>}
    {mine && <section className="card"><h2>Назначенные мне обращения</h2>
      {!assigned.length && <p className="card-sub">Здесь появятся поручения по обращениям, назначенные вам.</p>}
      {assigned.map(task => <div className="section-data-action" key={task.id}>
        <strong>{task.title}</strong>
        <p className="card-sub">{task.context?.stores}{task.dueDate && ' · срок ' + task.dueDate}</p>
        <div className="header-actions">
          {task.context?.reference && <Link className="btn btn-outline" href={task.context.reference}>Открыть обращение →</Link>}
          <button type="button" className="btn btn-outline" onClick={() => openTask(task.id)}>Открыть поручение</button>
        </div>
      </div>)}
    </section>}
    {!mine && !state && <p role="status">Загружаем обращения ВБ…</p>}
    <ReportRefreshError report={state} />
    {state?.data?.shops.length === 0 && <p className="card-sub">Доступных магазинов ВБ нет.</p>}
    {state?.data?.shops.map(shop => <section className="card" key={shop.id}>
      <h2>ВБ · {shop.name}</h2>
      <Status shop={shop} />
      {attention && shop.coverage && <p className="card-sub">
        Проверено {shop.coverage.checked} обращений · страниц {shop.coverage.pages}.
        {shop.coverage.partial ? ' Выгрузка пока неполная.' : shop.coverage.hasMore ? ' Есть следующая страница.' : ' Проверены все записи после выбранной страницы.'}
        {' '}Срок — внутренний ориентир магазина.
      </p>}
      {!mine && !answered && tab !== 'chats' && shop.unanswered != null &&
        <p className="card-sub">Нужен ответ · {shop.unanswered} по магазину. На этой странице · {shop.items?.length ?? 0}.</p>}
      {review && shop.items && !shop.items.some(item => item.answer && !item.published) &&
        <p className="card-sub">На этой странице таких ответов нет.</p>}
      {attention && shop.items && !shop.items.some(needsAttention) &&
        <p className="card-sub">На этой странице нет открытых обращений по выбранным условиям.</p>}
      {(shop.items?.length === 0 || shop.chats?.length === 0) && !shop.waiting && <p className="card-sub">
        {state.error || shop.sync?.stale || shop.error ? 'В сохранённом списке на этой странице обращений нет.'
          : page > 0 ? 'На этой странице обращений нет.'
          : tab === 'chats' ? 'Переписок пока нет.' : answered ? 'Обработанных обращений пока нет.' : 'Нет обращений, которые ждут ответа.'}
      </p>}
      {shop.items?.filter(item => (!review || (item.answer && !item.published)) && (!attention || item.id === savedEntry || needsAttention(item))).map((item, index, items) => <details className="inbox-entry" key={item.id}
        ref={element => {
          const key = shop.id + ':' + item.id;
          if (element) entries.current.set(key, element); else entries.current.delete(key);
        }}>
        <summary>
          {item.image && <img className="inbox-product-thumbnail" src={item.image} width="44" height="44" alt="" loading="lazy" />}
          <span className="inbox-entry-summary">
            <strong>{item.title || item.productTitle || 'Товар ВБ'}</strong>
            <span className="inbox-entry-meta">{[item.article, item.rating !== null ? item.rating + ' из 5' : '', date(item.date)].filter(Boolean).join(' · ')}</span>
            {item.answer && !item.published && <small>Публикация ещё не подтверждена</small>}
            {attention && <small>{[(due(item.date) ?? Infinity) <= Date.now() && 'Внутренний срок прошёл',
              item.rating !== null && item.rating <= 3 && 'Оценка 3 или ниже'].filter(Boolean).join(' · ')}
              {due(item.date) && ' · Срок ' + date(due(item.date))}</small>}
            {(item.text || item.pros || item.cons) && <span className="inbox-preview">{item.text || item.pros || item.cons}</span>}
          </span>
          <ChevronDown size={18} aria-hidden="true" />
        </summary>
        <div className="inbox-entry-body">
        <p className="card-sub">ВБ · {shop.name}{item.article && ' · ' + item.article}</p>
        {item.text && <p>{item.text}</p>}
        {item.pros && <p>Достоинства · {item.pros}</p>}
        {item.cons && <p>Недостатки · {item.cons}</p>}
        {item.answer && <p>Ответ магазина · {item.answer}</p>}
        {item.answer && <p className="card-sub">{item.published ? 'Публикация подтверждена ВБ' : 'ВБ пока не подтвердил публикацию'}</p>}
        {canCreate && <button type="button" className="btn btn-outline" onClick={() => assign(shop, item.id, date(item.date), item.page)}>Поручить ответ</button>}
        {(!item.answer || item.editable) && <Reply tab={tab} shop={shop.id} id={item.id} existing={item.answer} answered={answered} page={item.page ?? page} oldest={oldest || attention}
          next={!answered && items.slice(index + 1).some(entry => !entry.answer) ? () => {
            const next = items.slice(index + 1).find(entry => !entry.answer);
            const current = entries.current.get(shop.id + ':' + item.id);
            const target = next ? entries.current.get(shop.id + ':' + next.id) : undefined;
            if (!target) return;
            if (current) current.open = false;
            target.open = true;
            target.querySelector('summary')?.focus();
            target.scrollIntoView({ block: 'start' });
          } : undefined} />}
        </div>
      </details>)}
      {shop.chats?.map(chat => {
        const key = shop.id + ':' + chat.id;
        return <div className="inbox-entry" key={chat.id}>
          <button className="inbox-chat-row" type="button" aria-expanded={activeChat === key}
            onClick={() => setActiveChat(current => current === key ? '' : key)}>
            {chat.image && <img className="inbox-product-thumbnail" src={chat.image} width="44" height="44" alt="" loading="lazy" />}
            <span className="inbox-entry-summary">
              <strong>{chat.productTitle || (chat.article ? 'Товар ' + chat.article : 'Чат с покупателем')}</strong>
              {chat.timestamp && <span className="inbox-entry-meta">{date(chat.timestamp)}</span>}
              {chat.preview && <span className="inbox-preview">{chat.preview}</span>}
            </span>
            <ChevronDown size={18} aria-hidden="true" />
          </button>
          {activeChat === key && <div className="inbox-entry-body">
            <p className="card-sub">ВБ · {shop.name}{chat.article && ' · ' + chat.article}</p>
            {canCreate && <button type="button" className="btn btn-outline" onClick={() => assign(shop, chat.id, date(chat.timestamp))}>Поручить ответ</button>}
            <ChatHistory key={key} shop={shop.id} chat={chat} />
          </div>}
        </div>;
      })}
    </section>)}
    {tab !== 'chats' && <div className="header-actions">
      {page > 0 && <button className="btn btn-outline" type="button" onClick={() => setPage(Math.max(0, page - (attention ? 2 : 1)))}>Предыдущая страница</button>}
      {page < 332 && state?.data?.shops.some(shop => shop.coverage ? shop.coverage.hasMore && !shop.coverage.partial : (shop.items?.length ?? 0) === 30)
        && <button className="btn btn-outline" type="button" onClick={() => setPage(Math.min(332, page + (attention ? 2 : 1)))}>Следующая страница</button>}
    </div>}
  </div>;
}

const ozonEntries = {
  reviews: { title: 'Отзывы Ozon', label: 'Открыть отзывы в Ozon Seller', href: 'https://seller.ozon.ru/app/reviews',
    read: 'Читать отзывы и отвечать на них можно в Ozon Seller. Ozon открывает API для работы с отзывами с Premium Pro или «Управлением отзывами».' },
  questions: { title: 'Вопросы Ozon', label: 'Открыть вопросы в Ozon Seller', href: 'https://seller.ozon.ru/app/reviews/questions',
    read: 'Читать вопросы и отвечать на них можно в Ozon Seller. Для API вопросов Ozon указывает подписку Premium Plus.' },
} as const;

function OzonSellerLink({ href, label }: { href: string; label: string }) {
  return <a className="btn btn-card-action" href={href} target="_blank" rel="noreferrer">
    {label} <ExternalLink size={16} aria-hidden="true" />
  </a>;
}

type OzonAccess = { state: string; count?: number; newCount?: number; unprocessedCount?: number;
  checkedAt?: string | null; detail?: string; waiting?: boolean };
type OzonInboxShop = { id: number; name: string; reviews: OzonAccess; questions: OzonAccess };
type OzonInboxReport = { shops: OzonInboxShop[] };
type OzonEntry = { id: string; sku: string; text: string; date: string; rating: number | null;
  reviewStatus?: 'NEW' | 'VIEWED' | 'PROCESSED'; comments?: number; hasContent?: boolean; awaitingReply?: boolean;
  product?: { article: string; title?: string; image?: string | null } | null };
type OzonEntriesReport = { state: string; detail?: string; canReply?: boolean; next?: string | null; incomplete?: boolean;
  sync?: { state: string; updatedAt?: string | null };
  items?: OzonEntry[] };
const ozonEntriesUpdating = (result: OzonEntriesReport) => result.state === 'waiting'
  || result.state === 'stale' && result.sync?.state !== 'blocked' && result.sync?.state !== 'paused';

function OzonReply({ source, id, draftKey, onAccepted }: {
  source: string; id: string; draftKey?: string; onAccepted?: () => void;
}) {
  const [message, setMessage] = useState(() => (draftKey && sessionStorage.getItem(draftKey)) || '');
  const [status, setStatus] = useState<'ready' | 'sending' | 'sent' | 'check'>('ready');
  const [issue, setIssue] = useState('');
  if (status === 'sent') return <p role="status">Ozon принял ответ.</p>;
  return <form className="ozon-inbox-reply" onSubmit={async event => {
    event.preventDefault();
    if (status !== 'ready') return;
    setIssue('');
    setStatus('sending');
    try {
      const result = await workspaceRequest<{ accepted?: boolean }>(source, { method: 'POST', body: JSON.stringify({ id, message }) });
      if (!result?.accepted) throw new Error('Ответ не подтверждён.');
      if (draftKey) sessionStorage.removeItem(draftKey);
      setStatus('sent');
      onAccepted?.();
    } catch (error) {
      setIssue(error instanceof WorkspaceRequestError ? error.message : 'Связь прервалась. Проверьте ответ в Ozon Seller.');
      setStatus(error instanceof WorkspaceRequestError && error.status < 500 ? 'ready' : 'check');
    }
  }}>
    <label className="form-field">Ответ покупателю
      <textarea value={message} rows={3} maxLength={3000} disabled={status === 'sending'} onChange={event => {
        setMessage(event.target.value);
        if (draftKey) sessionStorage.setItem(draftKey, event.target.value);
      }} />
    </label>
    {issue && <p role="alert">{issue}</p>}
    <button className="btn btn-secondary" disabled={status !== 'ready' || [...message.trim()].length < 2}>
      {status === 'sending' ? 'Отправляем…' : 'Отправить ответ в Ozon'}
    </button>
    {status === 'check' && <button type="button" className="btn" onClick={() => setStatus('ready')}>Проверил в Ozon Seller, вернуться к ответу</button>}
  </form>;
}

function OzonEntries({ store, feature }: { store: string; feature: OzonTab }) {
  const [show, setShow] = useState(false);
  const [pages, setPages] = useState(['']);
  const cursor = pages.at(-1) ?? '';
  const source = show ? '/api/marketplace/inbox/ozon-entries?' + new URLSearchParams({ storeId: store, tab: feature, cursor }) : '';
  const report = useSavedReport<OzonEntriesReport>(source, ozonEntriesUpdating);
  const data = report?.data;
  if (!store) return <p className="card-sub">Выберите магазин Ozon, чтобы проверить доступ к текстам и ответам.</p>;
  return <div className="ozon-inbox-entries">
    <button type="button" className="btn btn-card-action" aria-expanded={show} onClick={() => setShow(!show)}>
      {show ? 'Скрыть тексты' : 'Проверить доступ к текстам'}
    </button>
    {show && <>
      <ReportRefreshError report={report} />
      {(!data && !report?.error || data?.state === 'waiting') && <p role="status">Запрос списка в очереди Ozon.</p>}
      {data?.state === 'stale' && <p role="status">Сохранённый список · {date(data.sync?.updatedAt ?? null)} МСК. Доступ к ответам проверяется.</p>}
      {data?.state === 'subscription' && <p role="status">Для получения текстов через API Ozon требуется {feature === 'reviews' ? 'Premium Pro или «Управление отзывами»' : 'Premium Plus'}.</p>}
      {data?.state === 'denied' && <p role="status">Ozon отклонил доступ к текстам. Проверьте подписку и права ключа этого магазина.</p>}
      {data?.state === 'key' && <p role="status">Ozon не принял ключ этого магазина.</p>}
      {data?.detail && <p className="card-sub">{data.detail}</p>}
      {data?.items && <>
        {data.items.length === 0 && <p role="status">Ozon подтвердил, что список пуст.</p>}
        {data.items.length > 0 && data.state === 'available' && !data.canReply && <p className="card-sub">Тексты доступны. Ozon не подтвердил право отвечать через ключ этого магазина.</p>}
        <ul className="ozon-entry-list">{data.items.map(item => <li key={item.id}>
          <p className="card-sub">{item.sku ? 'SKU ' + item.sku + ' · ' : ''}{date(item.date)}{item.rating !== null ? ' · Оценка ' + item.rating + ' из 5' : ''}</p>
          <p>{item.text || 'Обращение без текста'}</p>
          {data.canReply && (feature === 'reviews' ? item.hasContent : item.sku) && <details>
            <summary>Ответить</summary><OzonReply source={source} id={item.id} />
          </details>}
        </li>)}</ul>
        {data.incomplete && <p className="card-sub">Ozon сообщил о продолжении списка. Следующая страница пока недоступна.</p>}
      </>}
      {(data?.next || pages.length > 1) && <div className="header-actions">
        {pages.length > 1 && <button type="button" className="btn" onClick={() => setPages(value => value.slice(0, -1))}>Предыдущая страница</button>}
        {data?.next && <button type="button" className="btn" onClick={() => setPages(value => [...value, data.next!])}>Следующая страница</button>}
      </div>}
    </>}
  </div>;
}
const ozonInboxUpdating = ({ shops }: OzonInboxReport) => shops.some(({ reviews, questions }) =>
  [reviews, questions].some(item => item.state === 'waiting' || (item.state === 'stale' && item.waiting !== false)));

function OzonCounterAccess({ shops, feature }: { shops?: OzonInboxShop[]; feature: OzonTab }) {
  if (!shops) return <p className="card-sub" role="status">Проверяем доступ магазина Ozon…</p>;
  if (!shops.length) return <p className="card-sub">Для выбранных магазинов проверка Ozon недоступна.</p>;
  const states: Record<string, string> = {
    available: feature === 'reviews' ? 'Доступ к отзывам через API подтверждён' : 'API подтвердил доступ к счётчику', stale: 'Счётчик по последней проверке',
    waiting: 'Ожидаем проверку счётчика через API', subscription: 'Ozon требует подписку для этой проверки',
    denied: 'Ozon отклонил доступ. Проверьте права ключа и подписку',
    key: 'Ozon не принял ключ. Проверьте подключение', error: 'Не удалось подтвердить доступ',
  };
  return <ul>{shops.map(shop => {
    const result = shop[feature];
    return <li key={shop.id}><strong>{shop.name}</strong> · {states[result.state] ?? states.error}
      {typeof result.count === 'number' && <> · всего {result.count}</>}
      {typeof result.newCount === 'number' && <> · новых {result.newCount}</>}
      {typeof result.unprocessedCount === 'number' && <> · необработанных {result.unprocessedCount}</>}
      {result.checkedAt && <> · проверено {date(result.checkedAt)} МСК</>}
      {result.state === 'stale' && result.waiting && <> · обновление в очереди</>}
      {result.detail && <p className="card-sub">{result.detail}</p>}
    </li>;
  })}</ul>;
}

const reviewQueues = {
  open: 'Нужен ответ', attention: 'Требует внимания', processed: 'Обработанные', ratings: 'Только оценки',
  moderation: 'Ожидает подтверждения публикации', mine: 'Назначено мне',
};
type ReviewQueue = keyof typeof reviewQueues;
type ReviewComment = { id: string; text: string; date: string; seller: boolean; rejected: boolean; published: boolean; reason: string };

function OzonReviewConversation({ entry, shop, source, draftKey, canReply }: {
  entry: OzonEntry; shop: number; source: string; draftKey: string; canReply: boolean;
}) {
  const [comments, setComments] = useState<ReviewComment[]>();
  const [issue, setIssue] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ storeId: String(shop), entry: entry.id });
    setIssue('');
    void workspaceRequest<{ comments: ReviewComment[] }>('/api/marketplace/inbox/ozon-review-comments?' + query,
      { signal: controller.signal }).then(result => {
        if (!controller.signal.aborted) setComments(result.comments);
      }).catch(error => {
        if (!controller.signal.aborted) setIssue(error.message);
      });
    return () => controller.abort();
  }, [shop, entry.id, attempt]);
  return <>
    {issue && <p role="status">{issue}</p>}
    {!comments && !issue && <p role="status">Получаем комментарии Ozon…</p>}
    {comments?.map(comment => <div className="inbox-saved-answer" key={comment.id}>
      <strong>{comment.seller ? 'Ответ магазина' : 'Комментарий покупателя'}</strong>
      <p className="card-sub">{[date(comment.date), comment.rejected ? 'Отклонён' :
        comment.published ? 'Опубликован' : 'На проверке Ozon'].filter(Boolean).join(' · ')}</p>
      <p>{comment.text}</p>
      {comment.reason && <p className="card-sub">{comment.reason}</p>}
    </div>)}
    {accepted && <p role="status">Ozon принял ответ. Статус публикации появится в комментариях.</p>}
    {(issue || accepted || entry.awaitingReply || comments?.some(comment => comment.seller && !comment.published && !comment.rejected)) &&
      <button type="button" className="btn btn-outline" onClick={() => setAttempt(value => value + 1)}>Проверить комментарии</button>}
    {canReply && comments && !issue && !accepted && !entry.awaitingReply &&
      comments.length < 100 && !comments.some(comment => comment.seller && !comment.rejected) &&
      <OzonReply source={source} id={entry.id} draftKey={draftKey} onAccepted={() => {
        setAccepted(true);
        setAttempt(value => value + 1);
      }} />}
  </>;
}

function OzonReviewWorklist({ shop, search, storageKey }: {
  shop: OzonInboxShop; search: URLSearchParams; storageKey: string;
}) {
  const { workspace, tasks, openTask, createTask, canCreate } = useCollaboration();
  const linked = search.get('entry');
  const contextPrefix = '/inbox/ozon-reviews?';
  const queueKey = storageKey + ':ozon:' + shop.id;
  const hours = [12, 24, 48, 72];
  const [queue, setQueue] = useState<ReviewQueue>(() => {
    if (linked) return 'open';
    const saved = search.get('queue') ?? sessionStorage.getItem(queueKey + ':queue');
    return saved && Object.hasOwn(reviewQueues, saved) ? saved as ReviewQueue : 'open';
  });
  const [oldest, setOldest] = useState(search.get('sort') === 'oldest' ||
    (!linked && sessionStorage.getItem(queueKey + ':sort') === 'oldest'));
  const [sla, setSla] = useState(() => {
    const saved = Number(sessionStorage.getItem(queueKey + ':sla'));
    return hours.includes(saved) ? saved : 24;
  });
  const [pages, setPages] = useState(['']);
  const [focusEntry, setFocusEntry] = useState(linked);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(linked ? [linked] : []));
  const cursor = pages.at(-1) ?? '';
  const query = new URLSearchParams({ storeId: String(shop.id), tab: 'reviews', cursor,
    status: queue === 'processed' ? 'PROCESSED' : 'ALL', sort: oldest ? 'oldest' : 'newest' });
  if (focusEntry) query.set('entry', focusEntry);
  const source = '/api/marketplace/inbox/ozon-entries?' + query;
  const report = useSavedReport<OzonEntriesReport>(queue === 'mine' ? '' : source, ozonEntriesUpdating);
  const data = report?.data;
  const visible = data?.items?.filter(entry => {
    if (entry.id === focusEntry || queue === 'processed') return true;
    if (queue === 'moderation') return entry.awaitingReply;
    if (queue === 'ratings') return entry.hasContent === false;
    if (entry.hasContent === false) return false;
    if (entry.reviewStatus === 'PROCESSED' || entry.awaitingReply) return false;
    return queue === 'open' || (entry.rating !== null && entry.rating <= 3) ||
      Date.parse(entry.date) + sla * 3_600_000 <= Date.now();
  });
  const assigned = tasks.filter(task => task.assigneeUserId === workspace?.currentUserId && !['completed', 'archived'].includes(task.status)
    && task.context?.reference?.startsWith(contextPrefix) && task.context.storeIds.includes(String(shop.id)));
  return <section className="card">
    <h2>Отзывы по магазину {shop.name}</h2>
    <div className="header-actions" aria-label={'Очередь отзывов ' + shop.name}>
      {(Object.keys(reviewQueues) as ReviewQueue[]).map(key => <button type="button" key={key}
        className={'btn ' + (queue === key ? 'btn-primary' : 'btn-outline')} aria-pressed={queue === key}
        onClick={() => {
          setQueue(key);
          setFocusEntry(null);
          setPages(['']);
          sessionStorage.setItem(queueKey + ':queue', key);
        }}>
        {reviewQueues[key]}{key === 'mine' && assigned.length > 0 ? ' · ' + assigned.length : ''}
      </button>)}
    </div>
    {queue === 'mine' ? <>
      {!assigned.length && <p>Активных поручений по отзывам этого магазина нет.</p>}
      {assigned.map(task => <div className="section-data-action" key={task.id}>
        <strong>{task.title}</strong>
        <div className="header-actions">
          <Link href={task.context!.reference!} className="btn btn-outline">Открыть отзыв →</Link>
          <button type="button" className="btn btn-outline" onClick={() => openTask(task.id)}>Открыть поручение</button>
        </div>
      </div>)}
    </> : <>
      {focusEntry ? <button type="button" className="btn btn-outline" onClick={() => setFocusEntry(null)}>Показать весь список</button>
        : <div className="header-actions">
        <label className="form-field">Порядок отзывов
          <select value={oldest ? 'oldest' : 'newest'} onChange={event => {
            setOldest(event.target.value === 'oldest');
            setPages(['']);
            sessionStorage.setItem(queueKey + ':sort', event.target.value);
          }}>
            <option value="newest">Сначала новые</option><option value="oldest">Сначала старые</option>
          </select>
        </label>
        {queue === 'attention' && <label className="form-field">Без ответа дольше
          <select value={sla} onChange={event => {
            setSla(Number(event.target.value));
            sessionStorage.setItem(queueKey + ':sla', event.target.value);
          }}>{hours.map(value => <option key={value} value={value}>{value} ч</option>)}</select>
        </label>}
      </div>}
      <ReportRefreshError report={report} />
      {(!data && !report?.error || data?.state === 'waiting') && <p role="status">Получаем отзывы Ozon…</p>}
      {data?.state === 'stale' && <p role="status">Последняя загрузка {date(data.sync?.updatedAt ?? null)} МСК. Доступ к ответам проверяется.</p>}
      {data?.detail && <p role="status">{data.detail}</p>}
      {queue === 'ratings' && <p className="card-sub">Оценки без текста, фото и видео. Ozon не принимает ответы на такие оценки через API.</p>}
      {data?.state === 'subscription' && <p role="status">Ozon запрашивает «Управление отзывами» или Premium Pro.</p>}
      {data?.state === 'denied' && <p role="status">Ozon отклонил доступ. Проверьте подписку и права ключа.</p>}
      {data?.state === 'available' && <p className="card-sub">{data.canReply
        ? 'Ozon подтвердил право этого магазина отвечать на отзывы.'
        : 'Ключ магазина позволяет читать отзывы. Право отвечать Ozon пока не подтвердил.'}</p>}
      {visible?.length === 0 && <p>{data?.next || cursor ? 'На этой странице нет отзывов для выбранной очереди.' : 'В этой очереди нет отзывов.'}</p>}
      {focusEntry && data?.items && !data.items.some(entry => entry.id === focusEntry) &&
        <p className="card-sub">Ozon не вернул отзыв из поручения. Проверьте его в кабинете продавца.</p>}
      {visible?.map(entry => <details key={entry.id} className="inbox-entry" open={expanded.has(entry.id)}
        onToggle={event => {
          const open = event.currentTarget.open;
          setExpanded(current => {
            if (open === current.has(entry.id)) return current;
            const next = new Set(current);
            if (open) next.add(entry.id); else next.delete(entry.id);
            return next;
          });
        }}>
        <summary>
          {entry.product?.image && <img className="inbox-product-thumbnail" src={entry.product.image} width="44" height="44" alt="" loading="lazy" />}
          <span className="inbox-entry-summary">
            <strong>{entry.product?.title || (entry.sku ? 'Товар Ozon · SKU ' + entry.sku : 'Отзыв покупателя')}</strong>
            <span className="inbox-entry-meta">{[
              entry.product?.article, entry.rating !== null ? entry.rating + ' из 5' : '', date(entry.date),
              entry.awaitingReply ? 'Ожидает подтверждения' : entry.reviewStatus === 'PROCESSED' ? 'Обработан' : '',
            ].filter(Boolean).join(' · ')}</span>
          </span>
          <ChevronDown size={16} aria-hidden="true" />
        </summary>
        {expanded.has(entry.id) && <div className="inbox-entry-body">
          <p>{entry.text || (entry.hasContent ? 'Отзыв с фото или видео' : 'Оценка без текста, фото и видео')}</p>
          {entry.hasContent === false
            ? <p className="card-sub">Ozon не принимает ответы на такие оценки через API.</p>
            : <OzonReviewConversation key={entry.id} entry={entry} shop={shop.id} source={source}
              draftKey={queueKey + ':draft:' + entry.id} canReply={data?.canReply === true} />}
          {canCreate && <button type="button" className="btn btn-outline" onClick={() => {
            const reference = contextPrefix + new URLSearchParams({
              store: String(shop.id), entry: entry.id, queue, sort: oldest ? 'oldest' : 'newest',
            });
            createTask({ section: 'Отзывы Ozon', sectionId: 'inbox', stores: 'Ozon · ' + shop.name, storeIds: [String(shop.id)],
              period: date(entry.date), reference });
          }}>Поручить</button>}
        </div>}
      </details>)}
      {data?.incomplete && <p className="card-sub">Следующая страница пока недоступна в Ozon.</p>}
      {(data?.next || pages.length > 1) && <div className="header-actions">
        {pages.length > 1 && <button type="button" className="btn" onClick={() => setPages(value => value.slice(0, -1))}>Предыдущая страница</button>}
        {data?.next && <button type="button" className="btn" onClick={() => {
          const next = data.next;
          if (next) setPages(value => [...value, next]);
        }}>Следующая страница</button>}
      </div>}
    </>}
  </section>;
}

export default function Inbox({ tab, ozon, replies }: { tab?: Tab; ozon?: OzonTab; replies?: boolean }) {
  const [, navigate] = useLocation();
  const search = new URLSearchParams(useSearch());
  const { workspace, error: workspaceError } = useCollaboration();
  const storageKey = ['navigator-inbox-list', workspace?.activeCompanyId, workspace?.currentUserId, ozon ?? tab ?? 'overview'].join(':');
  const store = search.get('store') ?? (workspace ? sessionStorage.getItem(storageKey + ':store') : null) ?? '';
  const [available, setAvailable] = useState<{ id: number; storeName: string; marketplace: string }[]>([]);
  const globalStore = localStorage.getItem('navigator-active-store-id');
  const ozonStore = ozon ? search.get('auto') === '1' ? '' : store : globalStore;
  const filter = ozonStore ? '?' + new URLSearchParams({ storeId: ozonStore }) : '';
  const ozonReport = useSavedReport<OzonInboxReport>(replies || tab ? '' : '/api/marketplace/inbox/ozon-access' + filter, ozonInboxUpdating);
  const ozonShops = ozonReport?.data?.shops;
  const paidShops = ozonShops?.filter(shop => shop.reviews.state === 'available' ||
    shop.reviews.state === 'stale' && !shop.reviews.detail) ?? [];
  const ozonAuto = ozon === 'reviews' && search.get('auto') === '1';
  const explicitStore = search.get('store');
  useEffect(() => {
    if (workspace && explicitStore !== null) sessionStorage.setItem(storageKey + ':store', explicitStore);
  }, [workspace, storageKey, explicitStore]);
  useEffect(() => {
    const controller = new AbortController();
    void workspaceRequest<{ stores: { id: number; storeName: string; marketplace: string }[] }>('/api/marketplace/stores', { signal: controller.signal })
      .then(result => setAvailable(result.stores.filter(item => item.marketplace === (ozon ? 'ozon' : 'wildberries'))))
      .catch(() => undefined);
    return () => controller.abort();
  }, [ozon, workspace?.activeCompanyId]);
  return <div className="inbox-page">
    <div className="page-header">
      <h1>{replies ? 'Автоответы ВБ на 5 звёзд' : ozonAuto ? 'Автоответы Ozon на 5 звёзд' : ozon ? ozonEntries[ozon].title : tab ? tabs[tab] : 'Отзывы и чаты'}</h1>
      {!replies && !ozonAuto && <label className="form-field"><span>{ozon ? 'Магазин Ozon' : 'Магазин ВБ'}</span>
        <select value={store} onChange={event => {
          const id = event.target.value;
          if (workspace) sessionStorage.setItem(storageKey + ':store', id);
          navigate(ozon ? '/inbox/ozon-' + ozon + '?' + new URLSearchParams({ store: id })
            : tab ? url(tab, id) : '/inbox?' + new URLSearchParams({ store: id }));
        }}>
          <option value="">{ozon ? 'Все магазины Ozon' : 'Все магазины ВБ'}</option>
          {store && !available.some(shop => String(shop.id) === store) && <option value={store}>Выбранный магазин {ozon ? 'Ozon' : 'ВБ'}</option>}
          {available.map(shop => <option key={shop.id} value={String(shop.id)}>{shop.storeName}</option>)}
        </select>
      </label>}
    </div>
    {tab === 'feedbacks' && <WbReviewRepliesSummary key={storageKey} />}
    {replies ? <WbReviewReplies stores={available} /> : ozon ? <>
      <section className="card">
      <h2>{ozon === 'reviews' && paidShops.length ? 'Доступ к отзывам по магазинам' : 'Доступ к счётчику по магазинам'}</h2>
      <ReportRefreshError report={ozonReport} />
      {(!ozonReport?.error || ozonShops) && <OzonCounterAccess shops={ozonShops} feature={ozon} />}
      {!ozonAuto && (ozon !== 'reviews' || !paidShops.length || paidShops.length < (ozonShops?.length ?? 0)) && <>
        <p>{ozonEntries[ozon].read}</p>
        {!paidShops.length || ozon !== 'reviews'
          ? <OzonEntries key={[storageKey, store].join(':')} store={store} feature={ozon} />
          : <p className="card-sub">Чтобы проверить доступ магазина отдельно, выберите его в списке сверху.</p>}
      </>}
      {ozonAuto ? <Link className="btn btn-card-action" href="/inbox/ozon-reviews?store=">К отзывам Ozon</Link>
        : <OzonSellerLink {...ozonEntries[ozon]} />}
      </section>
      {ozon === 'reviews' && paidShops.length > 0 && (ozonAuto
        ? <WbReviewReplies key={storageKey} platform="ozon" stores={available} eligibleStores={new Set(paidShops.map(shop => shop.id))} />
        : <>
          <WbReviewRepliesSummary key={storageKey} platform="ozon" />
          {paidShops.map(shop => <OzonReviewWorklist key={[storageKey, shop.id, search.toString()].join(':')}
            shop={shop} search={search} storageKey={storageKey} />)}
        </>)}
    </> : tab ? workspace
      ? <InboxList key={[storageKey, store, search.toString()].join(':')} tab={tab} store={store} storageKey={storageKey + ':' + store} />
      : <p role="status">{workspaceError || 'Получаем настройки рабочего списка…'}</p> : <>
      <section><h2>ВБ</h2><Overview store={store} />
        <WbReviewRepliesSummary key={storageKey} />
      </section>
      <section><h2>Ozon</h2>
        <ReportRefreshError report={ozonReport} />
        {(Object.keys(ozonEntries) as OzonTab[]).map(key => <article className="card" key={key}>
          <h3>{ozonEntries[key].title}</h3>
          {(!ozonReport?.error || ozonShops) && <OzonCounterAccess shops={ozonShops} feature={key} />}
          <p>{key === 'reviews' && paidShops.length
            ? 'Читайте отзывы, отвечайте и назначайте поручения в магазинах с подтверждённым доступом.'
            : ozonEntries[key].read}</p>
          <Link className="btn btn-card-action" href={'/inbox/ozon-' + key}>Подробнее →</Link>
          <OzonSellerLink {...ozonEntries[key]} />
        </article>)}
        <article className="card">
          <h3>Чаты Ozon</h3>
          <p>Читайте сообщения покупателей и отвечайте в кабинете продавца.</p>
          <OzonSellerLink href="https://seller.ozon.ru/app/messenger/" label="Открыть чаты в Ozon Seller" />
        </article>
      </section>
    </>}
  </div>;
}
