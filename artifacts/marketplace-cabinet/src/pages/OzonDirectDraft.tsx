import WindowClose from "@/components/WindowClose";
import { useEffect, useRef, useState, type FormEvent } from 'react';

type Proposal = { article: string; title: string; region: string; clusterId: number; sku: number; quantity: number };
type Draft = { status: string; reasons: string[]; warehouses: { id: number; clusterId: number; name: string; address: string; state: string; restricted: boolean }[] };
type Slots = { timezone: string; reason: string; slots: { start: string; end: string }[] };
type Supply = { status: string; orderId: number | null; reasons: string[] };
const statuses: Record<string, string> = {
  SUCCESS: 'Черновик готов', IN_PROGRESS: 'Ozon проверяет состав', FAILED: 'Ozon не смог подготовить черновик',
};

export function OzonDirectDraft({ store, proposal, choices, onClose }: {
  store: { id: number; name: string }; proposal?: Proposal; choices: Proposal[]; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [cluster, setCluster] = useState(proposal ? String(proposal.clusterId) : '');
  const [picked, setPicked] = useState<Record<number, string>>(() => proposal ? { [proposal.sku]: String(proposal.quantity) } : {});
  const [query, setQuery] = useState('');
  const clusters = new Map(choices.map(item => [item.clusterId, item.region]));
  if (proposal) clusters.set(proposal.clusterId, proposal.region);
  const cards = new Map(choices.filter(item => String(item.clusterId) === cluster).map(item => [item.sku, item]));
  if (proposal && String(proposal.clusterId) === cluster && !cards.has(proposal.sku)) cards.set(proposal.sku, proposal);
  const visibleCards = [...cards.values()].filter(item => (item.article + ' ' + item.title).toLowerCase().includes(query.trim().toLowerCase()));
  const items = Object.entries(picked).map(([sku, quantity]) => ({ sku: Number(sku), quantity: Number(quantity) }));
  const [draftId, setDraftId] = useState<number>();
  const [draft, setDraft] = useState<Draft>();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [warehouseId, setWarehouseId] = useState('');
  const [slots, setSlots] = useState<Slots>();
  const [slotIndex, setSlotIndex] = useState('');
  const [sent, setSent] = useState(false);
  const [supply, setSupply] = useState<Supply>();
  const url = '/api/marketplace/inventory/ozon-direct-draft?storeId=' + store.id;
  async function request<T>(payload: object) {
    const response = await fetch(url, { method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const result = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(result?.error ?? 'Не удалось получить результат Ozon.'), { status: response.status });
    return result as T;
  }
  const warehouses = draft?.warehouses.filter(item => item.state === 'FULL_AVAILABLE' && !item.restricted) ?? [];
  const warehouse = warehouses.find(item => String(item.id) === warehouseId);
  const slot = slotIndex ? slots?.slots[Number(slotIndex)] : undefined;
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function load(id: number) {
    setDraft(await request<Draft>({ draftId: id }));
  }
  async function supplyAction(action: 'slots' | 'submit' | 'status') {
    if (busy || !draftId || (action !== 'status' && !warehouse) || (action === 'submit' && (!slot || sent))) return;
    const target = { draftId, warehouseId: warehouse?.id, clusterId: warehouse?.clusterId };
    if (action === 'submit' && !window.confirm('Отправить в Ozon заявку на поставку на склад «' + (warehouse?.name ?? '') +
      '» на ' + slot?.start + '?')) return;
    setBusy(true);
    setIssue('');
    try {
      if (action === 'slots') {
        setSlots(await request<Slots>({ ...target, action }));
        setSlotIndex('');
      } else if (action === 'status') {
        setSupply(await request<Supply>({ draftId, action }));
      } else {
        setSent(true);
        const result = await request<{ submitted: boolean; reasons: string[] }>({ ...target, action, ...slot });
        if (!result.submitted) setIssue(result.reasons.length ? result.reasons.join(' · ') : 'Ozon ещё не подтвердил заявку. Проверьте её статус.');
        setSupply(await request<Supply>({ draftId, action: 'status' }));
      }
    } catch (error) {
      setIssue(error instanceof Error ? error.message : 'Не удалось получить результат Ozon.');
      if (action === 'submit' && error instanceof Error && 'status' in error && [403, 409, 429].includes(Number(error.status))) {
        setSent(false);
        if (error.status === 409) { setSlots(undefined); setSlotIndex(''); }
      }
    } finally { setBusy(false); }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || (!draftId && (unconfirmed || !cluster || !items.length ||
          items.some(item => !Number.isSafeInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2147483647)))) return;
    setBusy(true);
    setIssue('');
    try {
      if (draftId) { await load(draftId); return; }
      const result = await request<{ draftId: number | null; message: string; reasons: string[] }>({
        items, clusterId: Number(cluster),
      });
      if (result.draftId) {
        setDraftId(result.draftId);
        await load(result.draftId);
      } else {
        setIssue([result.message, ...result.reasons].join(' · '));
        setUnconfirmed(true);
      }
    } catch (error) {
      setIssue(error instanceof Error ? error.message : 'Не удалось получить результат Ozon.');
      if (error instanceof TypeError && !draftId) setUnconfirmed(true);
    } finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="card" aria-labelledby="ozon-direct-draft-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <div className="window-title"><h2 id="ozon-direct-draft-title">Черновик прямой поставки Ozon FBO</h2><WindowClose onClose={onClose} disabled={busy}/></div>
      <p>Ozon · {store.name}</p>
      <label className="form-field">Кластер размещения <select value={cluster} required disabled={Boolean(draftId || unconfirmed || busy)}
        onChange={event => { setCluster(event.target.value); setPicked({}); setQuery(''); }}>
        <option value="">Выберите кластер</option>{[...clusters].map(([id,label]) => <option key={id} value={id}>{label}</option>)}
      </select></label>
      {cluster && <>
        <label className="form-field">Найти товар <input type="search" value={query}
          onChange={event => setQuery(event.target.value)} placeholder="Название или артикул" /></label>
        <p className="card-sub">Позиций в черновике · {items.length}</p>
        <ul className="ozon-draft-items">{[...visibleCards.filter(item => !draftId || item.sku in picked)].map(item => <li key={item.sku}>
          <label><input type="checkbox" checked={item.sku in picked}
            disabled={Boolean(draftId || unconfirmed || busy || items.length >= 100 && !(item.sku in picked))}
            onChange={event => setPicked(current => {
              const next = { ...current };
              if (event.target.checked) next[item.sku] = String(Math.max(1,item.quantity));
              else delete next[item.sku];
              return next;
            })} />{item.title || item.article} · {item.article} · SKU {item.sku}</label>
          {item.sku in picked && <label>Количество, шт. <input type="number" min="1" max="2147483647" step="1" required
            disabled={Boolean(draftId || unconfirmed || busy)} value={picked[item.sku]}
            onChange={event => setPicked(current => ({ ...current, [item.sku]: event.target.value }))} /></label>}
        </li>)}</ul>
      </>}
      {draftId && <p role="status">Черновик №{draftId} · {statuses[draft?.status ?? ''] ?? 'Состояние уточняется'}</p>}
      {issue && <p role="status">{issue}</p>}
      {draft?.reasons.length ? <p className="card-sub">{draft.reasons.join(' · ')}</p> : null}
      {draft?.warehouses.length ? <ul>{draft.warehouses.map(warehouse =>
        <li key={warehouse.id}>{warehouse.name || 'Склад ' + warehouse.id}{warehouse.address && ' · ' + warehouse.address}
          {warehouse.restricted && ' · Ozon указал ограничения по составу'}</li>)}</ul> : null}
      {draft?.status === 'SUCCESS' && !sent && <div className="section-data-action">
        {warehouses.length ? <>
          <label className="form-field">Склад поставки<select value={warehouseId} onChange={event => {
            setWarehouseId(event.target.value); setSlots(undefined); setSlotIndex('');
          }}>
            <option value="">Выберите склад</option>
            {warehouses.map(item => <option key={item.id} value={item.id}>{item.name || 'Склад ' + item.id}</option>)}
          </select></label>
          <button type="button" className="btn btn-outline" disabled={!warehouse || busy}
            onClick={() => void supplyAction('slots')}>Показать интервалы на 14 дней</button>
        </> : <p>Ozon пока не предложил склад, принимающий весь состав черновика.</p>}
        {slots && (slots.slots.length ? <>
          <label className="form-field">Интервал отгрузки{slots.timezone && ' · ' + slots.timezone}
            <select value={slotIndex} onChange={event => setSlotIndex(event.target.value)}>
              <option value="">Выберите интервал</option>
              {slots.slots.map((item, index) => <option key={item.start + item.end} value={index}>{item.start} — {item.end}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-card-action" disabled={!slot || busy} onClick={() => void supplyAction('submit')}>
            Подтвердить заявку на поставку
          </button>
        </> : <p>Ozon не передал доступные интервалы на следующие 14 дней.{slots.reason && slots.reason !== 'UNSPECIFIED' && ' · ' + slots.reason}</p>)}
      </div>}
      {sent && <div>
        <p role="status">{supply?.orderId ? 'Заявка Ozon №' + supply.orderId
          : supply?.status === 'FAILED' ? 'Ozon не создал заявку.' : 'Ожидаем подтверждение заявки Ozon.'}
          {supply?.reasons.length ? ' · ' + supply.reasons.join(' · ') : ''}</p>
        {!supply?.orderId && <button type="button" className="btn btn-outline" disabled={busy}
          onClick={() => void supplyAction('status')}>Проверить состояние заявки</button>}
      </div>}
      <div className="toolbar">
        <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Закрыть</button>
        <button className="btn btn-primary" disabled={busy || (!draftId && (unconfirmed || !cluster || !items.length ||
          items.some(item => !Number.isSafeInteger(item.quantity) || item.quantity <= 0 || item.quantity > 2147483647)))}>
          {busy ? 'Ждём ответ Ozon…' : draftId ? 'Проверить состояние черновика' : 'Создать черновик в Ozon'}
        </button>
      </div>
    </form>
  </dialog>;
}
