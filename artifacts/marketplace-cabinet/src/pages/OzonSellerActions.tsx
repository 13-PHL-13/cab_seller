import SortableTable from '@/components/SortableTable';
import { useEffect, useState, type FormEvent } from 'react';
import { workspaceRequest } from '@/lib/collaboration-api';
import { downloadAttachment } from '@/lib/download-attachment';

type Action = { id: number; title: string; status: string; type: string; active: boolean | null;
  from: string; to: string; count: number | null; discount: number | null; discountType: string;
  budget?: number | null; spent?: number | null; minimumOrder?: number | null };
type Product = { id: number | null; article: string; title: string; currency: string; price?: number | null; actionPrice?: number | null; placementCost?: number };
type Report = { actions?: Action[]; products?: Product[]; total?: number | null; next?: number | null;
  canEdit?: boolean; waiting?: boolean; error?: string; sync?: { stale: boolean; state: string } };
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const mechanic: Record<string, string> = {
  DISCOUNT: 'Скидка', VOUCHER_DISCOUNT: 'Промокод', DISCOUNT_WITH_CONDITION: 'Скидка от суммы заказа',
  INSTALLMENT: 'Рассрочка', OZON_ACCOUNT_DISCOUNT: 'Скидка с картой Ozon', MULTI_LEVEL_DISCOUNT_ON_AMOUNT: 'Многоуровневая скидка',
  INDIVIDUAL_DISCOUNT_BY_PRODUCTS: 'Бонусы продавца',
};
const statusName: Record<string, string> = { ACTIVE: 'Активна', PAUSED: 'Приостановлена', ENDED: 'Завершена', PLANNED: 'Запланирована' };

function useSellerActions(path: string, refresh = 0) {
  const [state, setState] = useState<{ key: string; data?: Report; error?: string }>();
  const key = path + ':' + refresh;
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const data = await workspaceRequest<Report>(path, { signal: abort.signal });
        if (abort.signal.aborted) return;
        setState({ key, data });
        if (data.waiting || (data.sync?.stale && data.sync.state !== 'blocked')) timer = window.setTimeout(load, 10_000);
      } catch (error) {
        if (!abort.signal.aborted) setState({ key, error: error instanceof Error ? error.message : 'Не удалось загрузить данные Ozon.' });
      }
    }
    void load();
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [key, path]);
  return state?.key === key ? state : undefined;
}

function ProductList({ path, action }: { path: string; action: Action }) {
  const [candidates, setCandidates] = useState(false);
  const [cursors, setCursors] = useState([0]);
  const cursor = cursors[cursors.length - 1]!;
  const state = useSellerActions(path + '&' + new URLSearchParams({
    actionId: String(action.id), ...(candidates ? { candidates: '1' } : {}), ...(cursor ? { cursor: String(cursor) } : {}),
  }));
  const data = state?.data;
  function price(value: number | null | undefined, currency: string) {
    return value == null ? '—' : number.format(value) + (currency === 'RUB' ? ' ₽' : currency ? ' ' + currency : '');
  }
  return <div className="section-data-action">
    <div className="toolbar">
      <button type="button" className="btn btn-outline" aria-pressed={!candidates}
        onClick={() => { setCandidates(false); setCursors([0]); }}>Участвуют</button>
      <button type="button" className="btn btn-outline" aria-pressed={candidates}
        onClick={() => { setCandidates(true); setCursors([0]); }}>Доступны для добавления</button>
    </div>
    {!state && <p role="status">Загружаем товары акции…</p>}
    {(state?.error || data?.error) && <p role="status">{state?.error || data?.error}</p>}
    {data?.products?.length === 0 && <p>Товаров в этом списке нет.</p>}
    {!!data?.products?.length && <SortableTable label="Товары акции продавца Ozon" rows={data.products}
      rowKey={product => String(product.id ?? product.article) + ':' + data.products!.indexOf(product)}
      columns={[
        { key: 'title', title: 'Товар', value: product => product.title },
        { key: 'article', title: 'Артикул', value: product => product.article },
        ...(data.products.some(product => product.placementCost !== undefined) ? [{
          key: 'placementCost', title: 'Платное размещение', numeric: true, value: (product: Product) => product.placementCost,
          render: (product: Product) => price(product.placementCost, 'RUB'),
        }] : []),
        ...(data.products.some(product => product.price !== undefined) ? [
          { key: 'price', title: 'Базовая цена', value: (product: Product) => product.price, numeric: true,
            render: (product: Product) => price(product.price, product.currency) },
          { key: 'actionPrice', title: 'Цена по акции', value: (product: Product) => product.actionPrice, numeric: true,
            render: (product: Product) => price(product.actionPrice, product.currency) },
        ] : []),
      ]} />}
    <div className="toolbar">
      {cursors.length > 1 && <button type="button" className="btn btn-outline" onClick={() => setCursors(cursors.slice(0, -1))}>Предыдущие товары</button>}
      {data?.next && !cursors.includes(data.next) && <button type="button" className="btn btn-outline"
        onClick={() => setCursors([...cursors, data.next!])}>Следующие товары</button>}
    </div>
  </div>;
}

function localDateTime(value?: string) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.valueOf())
    ? new Date(date.valueOf() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19) : '';
}

function ActionDateField({ name, label, value }: { name: string; label: string; value?: string }) {
  const [dateTime, setDateTime] = useState(localDateTime(value));
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const instant = new Date(dateTime);
  const moscow = Number.isFinite(instant.valueOf()) ? instant.toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }) : null;
  return <label className="form-field">{label} по местному времени
    <input name={name} type="datetime-local" step="1" defaultValue={localDateTime(value)} required
      onChange={event => setDateTime(event.target.value)} />
    <small className="card-sub">{zone}{moscow ? ` · ${moscow} МСК` : ''}</small>
  </label>;
}

function SellerActionEditor({ path, action, onSaved }: { path: string; action?: Action; onSaved: (id: number | null, message: string) => void }) {
  const [mechanicType, setMechanic] = useState(action?.type === 'DISCOUNT_WITH_CONDITION' ? 'discount-with-condition'
    : action?.type === 'VOUCHER_DISCOUNT' ? 'voucher' : 'discount');
  const [discountType, setDiscountType] = useState(action?.discountType === 'CURRENCY' ? 'CURRENCY' : 'PERCENT');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [dateFieldsVersion, setDateFieldsVersion] = useState(0);
  const conditional = mechanicType === 'discount-with-condition';
  const voucher = mechanicType === 'voucher';
  const hasDiscount = conditional || voucher;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const title = String(fields.get('title') ?? '').trim();
    const from = new Date(String(fields.get('from') ?? ''));
    const to = new Date(String(fields.get('to') ?? ''));
    if (!title || !Number.isFinite(from.valueOf()) || !Number.isFinite(to.valueOf()) || from >= to ||
        to.valueOf() <= Date.now() || (!action && from.valueOf() <= Date.now())) {
      setStatus('Укажите название и корректный срок акции. Новая акция должна начинаться в будущем.');
      return;
    }
    if (!window.confirm((action ? 'Сохранить изменения акции' : 'Создать акцию') + ' «' + title + '» в Ozon?')) return;
    setBusy(true);
    setStatus('');
    try {
      const result = await workspaceRequest<{ actionId: number | null; message: string }>(path, {
        method: 'POST',
        body: JSON.stringify({
          ...(action ? { actionId: action.id } : {}), mechanic: mechanicType, title, from: from.toISOString(), to: to.toISOString(),
          discount: fields.has('discount') ? Number(fields.get('discount')) : undefined,
          ...(hasDiscount ? { discountType } : {}),
          ...(conditional ? { minimumOrder: Number(fields.get('minimumOrder')) } : {}),
          ...(voucher ? { budget: Number(fields.get('budget')),
            ...(action ? {} : { voucherType: fields.get('voucherType'), codeCount: Number(fields.get('codeCount')), publicCode: fields.has('publicCode') }) } : {}),
        }),
      });
      setStatus(result.message);
      if (result.actionId && !action) {
        form.reset();
        setDateFieldsVersion(version => version + 1);
      }
      onSaved(result.actionId, result.message);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось сохранить акцию.'); }
    finally { setBusy(false); }
  }

  return <details className="section-data-action">
    <summary>{action ? 'Изменить условия акции' : 'Создать собственную акцию'}</summary>
    <form className="section-data-action" onSubmit={submit}>
      {!action && <label className="form-field">Механика
        <select value={mechanicType} onChange={event => setMechanic(event.target.value)}>
          <option value="discount">Скидка</option>
          <option value="discount-with-condition">Скидка от суммы заказа</option>
          <option value="voucher">Промокод</option>
        </select>
      </label>}
      <label className="form-field">Название<input name="title" defaultValue={action?.title} maxLength={256} required /></label>
      <div className="form-grid">
        <ActionDateField key={`from-${dateFieldsVersion}`} name="from" label="Начало" value={action?.from} />
        <ActionDateField key={`to-${dateFieldsVersion}`} name="to" label="Окончание" value={action?.to} />
        {hasDiscount && !action && <label className="form-field">Единица скидки
          <select value={discountType} onChange={event => setDiscountType(event.target.value === 'CURRENCY' ? 'CURRENCY' : 'PERCENT')}>
            <option value="PERCENT">Проценты</option><option value="CURRENCY">Рубли</option>
          </select>
        </label>}
        {(hasDiscount || !action) && <label className="form-field">{hasDiscount
          ? 'Размер скидки, ' + (discountType === 'CURRENCY' ? '₽' : '%') : 'Минимальная скидка на товар, %'}
          <input name="discount" type="number" min="0.01" max={discountType === 'PERCENT' ? (hasDiscount ? 99.99 : 100) : undefined}
            step="0.01" defaultValue={hasDiscount ? action?.discount ?? undefined : undefined} required />
        </label>}
        {conditional && <label className="form-field">Минимальная сумма заказа, ₽
          <input name="minimumOrder" type="number" min="0.01" step="0.01" defaultValue={action?.minimumOrder ?? undefined} required />
        </label>}
        {voucher && <label className="form-field">Бюджет промокодов, ₽
          <input name="budget" type="number" min="1" step="1" defaultValue={action?.budget ?? undefined}
            readOnly={Boolean(action?.active)} required />
          {action?.active && <small>Для изменения бюджета сначала отключите акцию.</small>}
        </label>}
        {voucher && !action && <>
          <label className="form-field">Использование
            <select name="voucherType">
              <option value="ONE">Общий код на один заказ</option>
              <option value="MULTIPLE">Общий код на несколько заказов</option>
              <option value="UNIQUE">Уникальный код на один заказ</option>
            </select>
          </label>
          <label className="form-field">Количество кодов<input name="codeCount" type="number" min="1" step="1" defaultValue={1} required /></label>
          <label><input name="publicCode" type="checkbox" /> Сделать промокоды общедоступными</label>
        </>}
      </div>
      <button className="btn btn-card-action" disabled={busy}>{busy ? 'Отправляем в Ozon…' : action ? 'Сохранить условия' : 'Создать акцию'}</button>
      {status && <p role="status">{status}</p>}
    </form>
  </details>;
}

export function OzonSellerActions({ storeId }: { storeId: number }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const path = '/api/marketplace/promotion/ozon-seller-actions?storeId=' + storeId;
  const state = useSellerActions(open ? path + '&offset=' + offset : '', revision);
  const data = state?.data;
  const actions = data?.actions?.slice().sort((a, b) => Number(b.status === 'ACTIVE') - Number(a.status === 'ACTIVE'));
  function saved(id: number | null, message: string) {
    setStatus(message);
    if (id) {
      setOffset(0);
      setSelected(id);
    }
    setRevision(current => current + 1);
  }
  async function getVouchers(id: number) {
    if (busy) return;
    setBusy(true);
    setStatus('');
    try {
      await downloadAttachment(await fetch(path.replace('?', '/voucher?') + '&actionId=' + id, { credentials: 'same-origin' }),
        'Ozon-promocodes.csv');
      setStatus('Файл промокодов загружен.');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Не удалось скачать промокоды.');
    } finally { setBusy(false); }
  }
  async function toggle(action: Action) {
    if (busy || action.active == null || !data?.canEdit) return;
    const active = !action.active;
    if (!window.confirm((active ? 'Включить' : 'Отключить') + ' акцию «' + action.title + '» в Ozon?')) return;
    setBusy(true);
    setStatus('');
    try {
      const result = await workspaceRequest<{ message: string }>(path.replace('?', '/activity?'), {
        method: 'POST', body: JSON.stringify({ actionId: action.id, active }),
      });
      setStatus(result.message);
      setRevision(current => current + 1);
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось изменить активность.'); }
    finally { setBusy(false); }
  }
  return <details className="section-data-action" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Собственные акции Ozon</summary>
    {open && <>
      {!state && <p role="status">Загружаем собственные акции…</p>}
      {(state?.error || data?.error) && <p role="status">{state?.error || data?.error}</p>}
      {data?.sync?.stale && <p className="card-sub">Показан последний загруженный список акций.</p>}
      {status && <p role="status">{status}</p>}
      {data?.canEdit && <SellerActionEditor path={path} onSaved={saved} />}
      {actions?.length === 0 && <p>Собственных акций пока нет.</p>}
      {actions?.map(action => <div className="section-data-action" key={action.id}>
        <h3>{action.title || 'Акция ' + action.id}</h3>
        <p>{[statusName[action.status], mechanic[action.type], action.from && action.to ? action.from.slice(0, 10) + ' — ' + action.to.slice(0, 10) : ''].filter(Boolean).join(' · ')}</p>
        <p className="card-sub">{[
          action.count != null && 'Товаров ' + number.format(action.count),
          action.discount != null && 'Скидка ' + number.format(action.discount) + (action.discountType === 'PERCENT' ? '%' : ''),
          action.minimumOrder != null && 'От суммы заказа ' + number.format(action.minimumOrder),
          action.budget != null && 'Бюджет ' + number.format(action.budget),
          action.spent != null && 'Потрачено ' + number.format(action.spent),
        ].filter(Boolean).join(' · ')}</p>
        {selected === action.id && <ProductList key={action.id} path={path} action={action} />}
        {data?.canEdit && !data.sync?.stale && action.status !== 'ENDED' &&
          (action.type === 'DISCOUNT' || (['DISCOUNT_WITH_CONDITION', 'VOUCHER_DISCOUNT'].includes(action.type) && ['PERCENT', 'CURRENCY'].includes(action.discountType))) &&
          <SellerActionEditor key={String(action.id) + action.from + action.to + action.title + action.discount + action.minimumOrder + action.budget}
            action={action} path={path} onSaved={saved} />}
        {data?.canEdit && action.type === 'VOUCHER_DISCOUNT' && <button type="button" className="btn btn-card-action" disabled={busy}
          onClick={() => void getVouchers(action.id)}>Скачать промокоды CSV</button>}
        {data?.canEdit && action.active != null && action.status !== 'ENDED' && <button type="button" className="btn btn-outline" disabled={busy || data?.sync?.stale}
          onClick={() => void toggle(action)}>{action.active ? 'Отключить акцию' : 'Включить акцию'}</button>}
        <button type="button" className="btn btn-card-action" aria-expanded={selected === action.id}
          onClick={() => setSelected(selected === action.id ? undefined : action.id)}>
          {selected === action.id ? 'Свернуть товары' : 'Открыть товары акции'}
        </button>
      </div>)}
      <div className="toolbar">
        {offset > 0 && <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setOffset(offset - 100)}>Предыдущие акции</button>}
        {data?.total != null && data.total > offset + 100 && <button type="button" className="btn btn-outline" disabled={busy || offset >= 10000}
          onClick={() => setOffset(offset + 100)}>Следующие акции</button>}
      </div>
    </>}
  </details>;
}
