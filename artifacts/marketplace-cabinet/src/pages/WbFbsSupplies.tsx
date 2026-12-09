import { useState, type FormEvent } from 'react';
import { workspaceRequest } from '@/lib/collaboration-api';

type Store = { id: number; storeName: string };
type List = { supplies: Array<{ id: string; name: string }>; orders: Array<{ id: number; article: string; warehouse: number | null }>; more: boolean };
type Action = 'create' | 'add';

export function WbFbsSupplies({ stores, canEdit }: { stores: Store[]; canEdit: boolean }) {
  const [storeChoice, setStore] = useState('');
  const store = storeChoice || (stores.length === 1 ? String(stores[0].id) : '');
  const [data, setData] = useState<List>();
  const [supply, setSupply] = useState('');
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<number[]>([]);
  const [assigned, setAssigned] = useState<number[]>();
  const [review, setReview] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const path = '/api/marketplace/inventory/wb-fbs-supplies?storeId=' + encodeURIComponent(store);
  async function refresh() {
    setBusy(true); setMessage(''); setReview(undefined);
    try { setData(await workspaceRequest<List>(path)); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  async function inspect() {
    setBusy(true);
    try {
      const result = await workspaceRequest<{ assigned: number[] }>(path + '&supply=' + encodeURIComponent(supply));
      setAssigned(result.assigned);
      setMessage('Состав поставки получен от ВБ.');
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>, action: Action) {
    event.preventDefault();
    if (!store || busy) return;
    if (review !== action) { setReview(action); return; }
    setBusy(true); setMessage('');
    try {
      const result = await workspaceRequest<{ supplyId: string }>(path, { method: 'POST', body: JSON.stringify({
        confirmed: true, action, ...(action === 'create' ? { name: name.trim() } : { supplyId: supply, orders: selected }),
      }) });
      setSupply(result.supplyId); setName(''); setSelected([]); setAssigned(undefined);
      setMessage(action === 'create' ? 'ВБ создал поставку ' + result.supplyId + '.' :
        'ВБ принял добавление заданий. Нажмите «Проверить состав поставки».');
      try { setData(await workspaceRequest<List>(path)); } catch { /* The command receipt remains valid while the list refreshes. */ }
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); setReview(undefined); }
  }
  if (!stores.length || !canEdit) return null;
  return <details className="section-data-action">
    <summary>Поставки ВБ со склада продавца · FBS</summary>
    <p className="card-sub">Для работы нужен токен ВБ категории «Маркетплейс» с доступом на запись. Добавление переносит задания в статус сборки.</p>
    <label>Магазин <select value={store} disabled={busy} onChange={event => {
      setStore(event.target.value); setData(undefined); setSupply(''); setAssigned(undefined); setSelected([]); setReview(undefined); setMessage('');
    }}>
      <option value="">Выберите магазин ВБ</option>{stores.map(item => <option value={item.id} key={item.id}>{item.storeName}</option>)}
    </select></label>
    <div className="header-actions"><button type="button" className="btn btn-outline" onClick={() => void refresh()} disabled={!store || busy}>Загрузить поставки и задания</button></div>
    {message && <p role="status">{message}</p>}
    {store && <form className="form-grid" onSubmit={event => void submit(event, 'create')}>
      <label>Название новой поставки <input required maxLength={128} value={name} onChange={event => { setName(event.target.value); setReview(undefined); }} /></label>
      {review === 'create' && <p>В ВБ будет создана пустая поставка «{name}».</p>}
      <button className="btn btn-primary" disabled={busy || !name.trim()}>{review === 'create' ? 'Подтвердить создание' : 'Создать поставку'}</button>
    </form>}
    {data && <form className="form-grid" onSubmit={event => void submit(event, 'add')}>
      <label>Открытая поставка <select value={supply} onChange={event => { setSupply(event.target.value); setAssigned(undefined); setReview(undefined); }}>
        <option value="">Выберите поставку</option>{supply && !data.supplies.some(item => item.id === supply) && <option value={supply}>{supply}</option>}
        {data.supplies.map(item => <option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
      </select></label>
      {data.more && <p className="card-sub">Показаны открытые поставки на первой странице ВБ.</p>}
      {supply && <button className="btn btn-outline" type="button" disabled={busy} onClick={() => void inspect()}>Проверить состав поставки</button>}
      {assigned && <p>В поставке {assigned.length} заданий{assigned.length ? " · " + assigned.join(", ") : ""}.</p>}
      <fieldset className="campaign-product-options"><legend>Новые задания · выбрано {selected.length}</legend>
        {!data.orders.length && <p>ВБ пока не передал новых заданий.</p>}
        {data.orders.map(item => <label key={item.id}><input type="checkbox" checked={selected.includes(item.id)}
          disabled={busy || (selected.length >= 100 && !selected.includes(item.id))}
          onChange={event => {
            setSelected(current => event.target.checked ? [...current,item.id] : current.filter(id => id !== item.id)); setReview(undefined);
          }} /> №{item.id}{item.article && " · " + item.article}{item.warehouse && " · склад " + item.warehouse}</label>)}
      </fieldset>
      {review === 'add' && <p>Добавим {selected.length} заданий в поставку {supply}. ВБ переведёт их в сборку.</p>}
      <button className="btn btn-primary" disabled={busy || !supply || !selected.length}>{review === 'add' ? 'Подтвердить добавление' : 'Добавить задания'}</button>
    </form>}
  </details>;
}
