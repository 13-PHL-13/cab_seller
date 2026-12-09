import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'wouter';
import { Check, Eye, EyeOff, Plus, ShieldCheck, X } from 'lucide-react';
import { connectMarketplace, deleteMarketplaceStore, formatApiError, getMarketplaceStores, setMarketplaceStorePaused, updateOzonPerformance, type MarketplaceStore } from '@/lib/marketplace-api';
import { formatMoscowDateTime } from '@/lib/format';
import ApiGuide from './ApiGuide';
import { useSavedReport } from '@/lib/use-saved-report';
import { latestDataset, ordersState, type StoreDataset } from '@/lib/integration-status';
import { useSupportOperation } from '@/lib/support-engagement';
import './api-connections.css';

type Platform = 'wb' | 'ozon';
type Draft = { storeName: string; clientId: string; apiKey: string; performanceId: string; clientSecret: string };
const empty: Draft = { storeName: '', clientId: '', apiKey: '', performanceId: '', clientSecret: '' };
type ConnectionProgress = { datasets: StoreDataset[] };

const hasPendingOrders = ({ datasets }: ConnectionProgress) => datasets.some(row =>
  row.currentConfiguration !== false && row.kind === 'orders' && ['queued', 'running', 'waiting'].includes(row.state));

function SecretField({ label, value, onChange, maxLength = 4000 }: { label: string; value: string; onChange: (value: string) => void; maxLength?: number }) {
  const id = useId(), [visible, setVisible] = useState(false);
  return <div className="field"><label htmlFor={id}>{label}</label><div className="connection-secret">
    <input id={id} className="input" type={visible ? 'text' : 'password'} value={value} onChange={e => onChange(e.target.value)} required maxLength={maxLength} autoComplete="new-password" spellCheck={false} />
    <button type="button" aria-label={`${visible ? 'Скрыть' : 'Показать'} ${label}`} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={17} /> : <Eye size={17} />}</button>
  </div></div>;
}

function ConnectForm({ platform, store, existingNames, onSaved, onCancel, onPlatformChange }: { platform: Platform; store?: MarketplaceStore; existingNames: string[]; onSaved: () => Promise<void>; onCancel: () => void; onPlatformChange: (platform: Platform) => void }) {
  const [draft, setDraft] = useState<Draft>({ ...empty }), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const id = useId();
  const set = (key: keyof Draft) => (value: string) => setDraft(current => ({ ...current, [key]: value }));
  const beginConnect = useSupportOperation('connect-store');
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    const name = draft.storeName.trim();
    if (!store && (!name || existingNames.includes(name))) { setError(name ? 'Магазин с таким названием уже добавлен. Используйте другое название для нового магазина.' : 'Укажите название магазина.'); return; }
    setBusy(true);
    const finish = store ? undefined : beginConnect();
    try {
      const performance = { clientId: draft.performanceId.trim(), clientSecret: draft.clientSecret.trim() };
      if (store) await updateOzonPerformance(store.id, performance);
      else await connectMarketplace(platform === 'wb' ? 'wildberries' : 'ozon', platform === 'wb'
        ? { apiKey: draft.apiKey.trim(), storeName: name }
        : { clientId: draft.clientId.trim(), apiKey: draft.apiKey.trim(), storeName: name });
      finish?.('sent');
      setDraft({ ...empty }); await onSaved();
    } catch (err) { finish?.('failed'); setError(formatApiError(err)); } finally { setBusy(false); }
  }
  return <form className="connection-form" onSubmit={submit} aria-label={store ? `Performance API: ${store.storeName}` : `Новый магазин ${platform === 'wb' ? 'Wildberries' : 'Ozon'}`}>
    <fieldset disabled={busy}>
      <legend>{store ? `Performance API · ${store.storeName}` : 'Подключить новый магазин'}</legend>
      {!store && <><div className="store-connect-intro"><h3>Магазин {platform === 'wb' ? 'Wildberries' : 'Ozon'}</h3><p>У каждого магазина своё название и свои ключи. Можно добавить несколько магазинов одной площадки.</p></div><div className="field"><label htmlFor={`${id}-platform`}>Площадка</label><select id={`${id}-platform`} className="input" value={platform} onChange={e => onPlatformChange(e.target.value as Platform)}><option value="wb">Wildberries</option><option value="ozon">Ozon</option></select></div><div className="field"><label htmlFor={id}>Название магазина</label><input id={id} className="input" value={draft.storeName} onChange={e => set('storeName')(e.target.value)} required maxLength={120} placeholder="Например, Домашний текстиль" /></div></>}
      {!store && (platform === 'ozon' ? <section className="connection-key-block"><h4>1. Seller API <small>Обязательно</small></h4><p>Ключи магазина из раздела Seller API.</p><div className="connection-fields"><SecretField label="Client ID · Seller API" value={draft.clientId} onChange={set('clientId')} /><SecretField label="API Key · Seller API" value={draft.apiKey} onChange={set('apiKey')} /></div></section> : <SecretField label="API-токен" value={draft.apiKey} onChange={set('apiKey')} />)}
      {store && <section className="connection-key-block"><h4>Performance API</h4><p>Ключи для рекламы этого магазина. Заказы и остальные отчёты Seller API продолжают обновляться.</p><div className="connection-fields"><SecretField label="Client ID · Performance API" value={draft.performanceId} onChange={set('performanceId')} maxLength={2000} /><SecretField label="Client Secret · Performance API" value={draft.clientSecret} onChange={set('clientSecret')} /></div></section>}
      {!store && platform === 'ozon' && <p className="card-sub">После проверки Seller API начнётся загрузка заказов. Performance API можно добавить в карточке этого магазина.</p>}
      {!store && <p className="store-connect-article">Товары сопоставляются по артикулу поставщика.</p>}
      {error && <p role="alert" className="connection-error">{error}</p>}
      <div className="connection-buttons"><button className="btn btn-primary" disabled={busy}>{busy ? 'Проверяем доступ…' : store ? 'Проверить и сохранить Performance API' : 'Проверить и подключить магазин'}</button><button className="btn" type="button" onClick={onCancel}>Отмена</button></div>
    </fieldset>
  </form>;
}

function ConnectionDialog({ platform, store, existingNames, onSaved, onClose, onPlatformChange }: { platform: Platform; store?: MarketplaceStore; existingNames: string[]; onSaved: () => Promise<void>; onClose: () => void; onPlatformChange: (platform: Platform) => void }) {
  const dialog = useRef<HTMLDialogElement>(null), title = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const element = dialog.current;
    const overflow = document.body.style.overflow;
    element?.showModal(); document.body.style.overflow = 'hidden';
    return () => { element?.close(); document.body.style.overflow = overflow; previous?.focus(); };
  }, []);
  return createPortal(<dialog ref={dialog} className="api-connections store-connect-dialog" aria-labelledby={title} onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="store-connect-dialog-header"><h2 id={title}>{store ? 'Performance API магазина' : 'Добавить магазин'}</h2><button className="window-close" type="button" onClick={onClose} aria-label="Закрыть окно подключения"><X size={22} /></button></header>
    <div className="store-connect-layout">
      <div className="store-connect-form-pane"><ConnectForm key={store?.id ?? platform} platform={platform} store={store} existingNames={existingNames} onSaved={onSaved} onCancel={onClose} onPlatformChange={onPlatformChange} /></div>
      <aside className="store-connect-guide-pane"><ApiGuide key={platform} platform={platform} embedded /></aside>
    </div>
  </dialog>, document.body);
}

export default function ApiConnections({ openPlatform }: { openPlatform?: Platform } = {}) {
  const [stores, setStores] = useState<MarketplaceStore[]>([]), [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [adding, setAdding] = useState<Platform | null>(openPlatform ?? null), [editing, setEditing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [pausing, setPausing] = useState<number | null>(null);
  const [progressRevision, setProgressRevision] = useState(0);
  const progress = useSavedReport<ConnectionProgress>(stores.length ? '/api/marketplace/integrations/status' : '', hasPendingOrders, progressRevision);
  async function refresh() { const result = await getMarketplaceStores(); setStores(result.stores); window.dispatchEvent(new Event('marketplace-stores-updated')); }
  useEffect(() => { let current = true; void getMarketplaceStores().then(result => { if (current) setStores(result.stores); }).catch(err => { if (current) setError(formatApiError(err)); }).finally(() => { if (current) setLoading(false); }); return () => { current = false; }; }, []);
  useEffect(() => {
    if (loading || !/^#connection-store-\d+$/.test(window.location.hash)) return;
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView({ block: 'center' });
  }, [loading]);
  async function saved() {
    setAdding(null); setEditing(null);
    setMessage('Доступ проверен, ключи сохранены. Первые заказы и отчёты появятся по мере загрузки.');
    setProgressRevision(current => current + 1);
    try { await refresh(); }
    catch (error) { setError('Не удалось обновить список магазинов. ' + formatApiError(error)); }
  }
  async function remove(id: number) {
    setBusy(true); setError('');
    try { await deleteMarketplaceStore(id); await refresh(); setDeleting(null); setMessage('Магазин отключён.'); }
    catch (err) { setError(formatApiError(err)); } finally { setBusy(false); }
  }
  const editingStore = stores.find(store => store.id === editing);
  async function changePause(store: MarketplaceStore, paused: boolean) {
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await setMarketplaceStorePaused(store.id, paused);
      setStores(rows => rows.map(row => row.id === store.id ? { ...row, pausedAt: result.pausedAt } : row));
      await refresh();
      setProgressRevision(value => value + 1);
      setPausing(null);
      setMessage(paused ? 'Загрузка на паузе. История доступна.' : 'Доступ проверен. Загрузка продолжится с сохранённого места.');
    } catch (failure) { setError(formatApiError(failure)); }
    finally { setBusy(false); }
  }
  const dialogPlatform = adding ?? (editingStore ? 'ozon' : null);
  return <div className="api-connections">
    <div className="info-banner"><ShieldCheck size={20} /><div><strong>Несколько магазинов — одна компания</strong><p>Добавляйте каждый магазин отдельно со своими ключами. Уже добавленные магазины перечислены ниже — повторно подключать их не нужно.</p></div></div>
    {error && <p className="connection-error" role="alert">{error}</p>}{message && <p className="connection-success" role="status">{message}</p>}
    <p className="card-sub">После подключения проверьте первую выгрузку заказов в состоянии интеграций. Как только она появится, откройте дашборд магазина.</p>
    {loading ? <p role="status">Загружаем магазины…</p> : (['wb', 'ozon'] as const).map(platform => {
      const own = stores.filter(store => store.marketplace === (platform === 'wb' ? 'wildberries' : 'ozon'));
      return <section className="conn-card connection-platform" key={platform} aria-label={platform === 'wb' ? 'Wildberries' : 'Ozon'}>
        <header className="connection-heading"><div className="conn-title"><span className={`connection-logo ${platform}`}>{platform === 'wb' ? 'WB' : 'Ozon'}</span><div><h2>{platform === 'wb' ? 'Wildberries' : 'Ozon'}</h2><p>{platform === 'wb' ? 'Один API-токен на магазин' : 'Seller API и Performance API для одного магазина'}</p></div></div><button className="btn btn-primary" onClick={() => { setAdding(platform); setEditing(null); setMessage(''); }}><Plus size={16} />{own.length ? 'Добавить ещё магазин' : 'Добавить магазин'}</button></header>
        {own.length > 0 && <div className="connection-stores"><h3>Уже добавленные магазины <span>{own.length}</span></h3>{own.map(store => {
          const orders = latestDataset((progress?.data?.datasets ?? []).filter(row => row.storeId === store.id
            && row.kind === 'orders' && row.currentConfiguration !== false));
          return <article id={'connection-store-' + store.id} className="connection-store" key={store.id}>
          <div className="connection-store-heading"><div><strong>{store.storeName}</strong><p>Повторно добавлять не нужно</p></div><span className={store.pausedAt ? "badge badge-gray" : "badge badge-green"}><Check size={14} /> {store.pausedAt ? 'На паузе' : 'Подключён'}</span></div>
          {platform === 'ozon' && <dl>
            <dt>Seller API</dt><dd>{store.pausedAt ? 'На паузе' : 'Доступ проверен · заказы, товары, остатки и финансы'}</dd>
            <dt>Performance API</dt><dd>{store.performanceConnected ? 'Ключ сохранён · рекламные кампании' : 'Ожидает отдельный ключ · реклама'}</dd>
          </dl>}
          <div className="connection-buttons">{platform === 'ozon' && <button className="btn btn-outline" onClick={() => { setEditing(store.id); setAdding(null); }}>{store.performanceConnected ? 'Обновить Performance API' : 'Добавить Performance API'}</button>}
            {store.pausedAt ? <button className="btn btn-primary" disabled={busy} onClick={() => void changePause(store, false)}>Возобновить загрузку</button>
              : <button className="btn btn-outline" disabled={busy} onClick={() => { setPausing(store.id); setDeleting(null); }}>Поставить загрузку на паузу</button>}
            <button className="link connection-disconnect" onClick={() => { setDeleting(store.id); setPausing(null); }}>Отключить магазин</button></div>
          {pausing === store.id && <div role="alert" className="connection-confirm"><p>Новые загрузки для «{store.storeName}» остановятся. Отчёты и точки продолжения сохранятся.
            До возобновления сервис приостановит расписание рекламы, смену фото и автоответы этого магазина. Текущее состояние на площадке сохранится.</p>
            <button className="btn btn-primary" disabled={busy} onClick={() => void changePause(store, true)}>Подтвердить паузу</button> <button className="btn" disabled={busy} onClick={() => setPausing(null)}>Отмена</button></div>}
          {deleting === store.id && <div role="alert" className="connection-confirm"><p>При отключении «{store.storeName}» удалится связь с загруженными отчётами этого магазина. Для временной остановки доступна пауза.</p><button className="btn btn-danger" disabled={busy} onClick={() => void remove(store.id)}>Да, отключить</button> <button className="btn" disabled={busy} onClick={() => setDeleting(null)}>Отмена</button></div>}
          <p className="card-sub">{store.pausedAt ? 'Последние данные · ' + (store.lastSyncAt ? formatMoscowDateTime(store.lastSyncAt) : 'первая загрузка ещё не завершена')
            : 'Первый отчёт · ' + (progress?.error ? 'Состояние загрузок временно недоступно' : progress ? ordersState(orders) : 'Проверяем загрузку')}</p>
          <Link className="btn btn-outline" href={'/settings/integrations?storeId=' + store.id}>Состояние загрузок →</Link>
          <Link className="btn btn-card-action" href={'/dashboard/' + store.id}>Открыть дашборд магазина →</Link>
        </article>;
        })}</div>}
        <ApiGuide platform={platform} />
      </section>;
    })}
    <p className="connection-privacy"><ShieldCheck size={16} /> Ключи проверяются и хранятся на сервере в зашифрованном виде. Они не сохраняются в настройках браузера и не возвращаются в список магазинов.</p>
    {dialogPlatform && <ConnectionDialog platform={dialogPlatform} store={editingStore} existingNames={stores.filter(store => store.marketplace === (dialogPlatform === 'wb' ? 'wildberries' : 'ozon')).map(store => store.storeName)} onSaved={saved} onClose={() => { setAdding(null); setEditing(null); }} onPlatformChange={setAdding} />}
  </div>;
}
