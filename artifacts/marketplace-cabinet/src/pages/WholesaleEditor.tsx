import WindowClose from "@/components/WindowClose";
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { workspaceRequest } from '@/lib/collaboration-api';
import type { StoreCatalogCard } from '@/lib/cogs-api';

type Tier = { level: number; minQuantity: number; wholesaleDiscount: number };
type Quote = { base?: { min: number; max: number }; tiers?: Tier[]; minimum?: number | null; cost?: number | null;
  payoutRate: number | null; canSend: boolean; fingerprint: string; detail?: string };
const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' });
const price = (amount: number, discount: number) => Math.round(amount * (100 - discount)) / 100;
const range = (min: number, max: number) => min === max ? money.format(min) : money.format(min) + ' — ' + money.format(max);
const empty = () => [1, 2, 3].map(level => ({ level, minQuantity: '', wholesaleDiscount: '' }));

export default function WholesaleEditor({ card, shop, onClose }: { card: StoreCatalogCard; shop: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [quote, setQuote] = useState<Quote>();
  const [fields, setFields] = useState(empty);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [complete, setComplete] = useState(false);
  const [approved, setApproved] = useState(false);
  const path = '/api/cogs/store-catalog/' + card.storeId + '/wholesale';
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const abort = new AbortController();
    void workspaceRequest<Quote>(path + '?' + new URLSearchParams({ sellerSku: card.sellerSku }), { signal: abort.signal })
      .then(result => {
        if (abort.signal.aborted) return;
        setQuote(result);
        setFields(empty().map(field => {
          const current = result.tiers?.find(item => item.level === field.level);
          return current ? { ...field, minQuantity: String(current.minQuantity), wholesaleDiscount: String(current.wholesaleDiscount) } : field;
        }));
      })
      .catch(error => { if (!abort.signal.aborted) setStatus(error instanceof Error ? error.message : 'Не удалось получить цены.'); });
    return () => abort.abort();
  }, [path, card.sellerSku]);
  const updated = fields.filter(field => field.minQuantity || field.wholesaleDiscount).map(field => ({
    level: field.level, minQuantity: Number(field.minQuantity), wholesaleDiscount: Number(field.wholesaleDiscount),
  }));
  const valid = updated.every((tier, index, tiers) => Number.isInteger(tier.minQuantity) && tier.minQuantity >= 2 && tier.minQuantity <= 1800
    && Number.isInteger(tier.wholesaleDiscount) && tier.wholesaleDiscount >= 1 && tier.wholesaleDiscount <= 50 && tier.level === index + 1
    && (!index || (tier.minQuantity > tiers[index - 1]!.minQuantity && tier.wholesaleDiscount > tiers[index - 1]!.wholesaleDiscount)));
  const current = quote?.tiers;
  const changed = JSON.stringify(updated) !== JSON.stringify(current);
  const base = quote?.base;
  const below = Boolean(quote?.minimum && base && updated.some(tier => price(base.min, tier.wholesaleDiscount) < quote!.minimum!));
  const canSend = quote?.canSend && valid && changed && (!below || approved) && !busy && !complete;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSend) return;
    const removed = current?.find(tier => tier.level > updated.length);
    if (removed && !window.confirm('Удалить скидки ВБ начиная с уровня ' + removed.level + '?')) return;
    setBusy(true);
    setStatus('');
    try {
      const result = await workspaceRequest<{ status: string; message: string; taskId?: number }>(path, {
        method: 'POST', body: JSON.stringify({ sellerSku: card.sellerSku, tiers: updated, fingerprint: quote!.fingerprint, allowBelowMinimum: approved }),
      });
      setStatus(result.message + (result.taskId ? ' Заявка № ' + result.taskId + '.' : ''));
      setComplete(result.status !== 'rejected');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось получить ответ ВБ.'); }
    finally { setBusy(false); }
  }
  return <dialog ref={dialog} className="card catalog-price-dialog" aria-labelledby="wholesale-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={submit} className="catalog-price-form">
      <div className="window-title"><h2 id="wholesale-title">Оптовые скидки ВБ для бизнеса</h2><WindowClose onClose={onClose} disabled={busy}/></div>
      <p>{card.productName ?? card.cardName} · {card.sellerSku} · {shop}</p>
      {!quote && !status && <p role="status">Загружаем скидки и текущую цену…</p>}
      {quote?.detail && <p role="status">{quote.detail}</p>}
      {base && <p>Цена после скидки продавца · <strong>{range(base.min, base.max)}</strong></p>}
      {current && !current.length && <p>Действующих оптовых скидок нет.</p>}
      {!!current?.length && <p>Действующие уровни · {current.map(tier => 'от ' + tier.minQuantity + ' шт. — ' + tier.wholesaleDiscount + '%').join(', ')}</p>}
      {quote?.canSend && <>
        {fields.map(field => {
          const tier = updated.find(item => item.level === field.level);
          const discount = tier?.wholesaleDiscount ?? 0;
          const min = base && price(base.min, discount);
          const max = base && price(base.max, discount);
          const profit = quote.cost != null && quote.payoutRate != null && min != null && max != null;
          return <fieldset key={field.level}>
            <legend>Уровень {field.level}</legend>
            <div className="form-grid">
              <label>От, шт. <input type="number" min={2} max={1800} step={1} value={field.minQuantity} disabled={busy || complete}
                onChange={event => { setFields(fields.map(item => item.level === field.level ? { ...item, minQuantity: event.target.value } : item)); setApproved(false); }} /></label>
              <label>Скидка, % <input type="number" min={1} max={50} step={1} value={field.wholesaleDiscount} disabled={busy || complete}
                onChange={event => { setFields(fields.map(item => item.level === field.level ? { ...item, wholesaleDiscount: event.target.value } : item)); setApproved(false); }} /></label>
            </div>
            {tier && valid && min != null && max != null && <p>Цена за единицу · <strong>{range(min, max)}</strong>
              {profit && <> · Оценка прибыли за единицу {range(min * quote.payoutRate! - quote.cost!, max * quote.payoutRate! - quote.cost!)}</>}</p>}
          </fieldset>;
        })}
        {quote.cost != null && quote.payoutRate != null
          ? <p className="card-sub">Оценка прибыли использует себестоимость товара и долю выплат магазина за 30 завершённых дней.</p>
          : <p className="card-sub">Для оценки прибыли нужны себестоимость и данные о выплатах за 30 завершённых дней.</p>}
        {!valid && <p role="status">Заполняйте уровни по порядку. Количество и скидка должны увеличиваться.</p>}
        {below && <label><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} />
          Подтверждаю цену ниже нашего минимума {money.format(quote.minimum!)}.</label>}
      </>}
      {status && <p role="status">{status}</p>}
      <div className="toolbar">
        <button type="button" className="btn btn-outline" onClick={onClose} disabled={busy}>Закрыть</button>
        {quote?.canSend && <button type="submit" className="btn btn-primary" disabled={!canSend}>{busy ? 'Отправляем…' : 'Отправить скидки в ВБ'}</button>}
      </div>
    </form>
  </dialog>;
}
