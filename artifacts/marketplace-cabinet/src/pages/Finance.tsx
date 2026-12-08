import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import DashboardChart, { Change } from '@/components/DashboardChart';
import { FinanceWaterfall } from '@/components/FinanceWaterfall';
import { useCollaboration } from '@/components/CollaborationProvider';
import { downloadAttachment } from '@/lib/download-attachment';
import { workspaceRequest } from '@/lib/collaboration-api';
import { useSavedReport } from '@/lib/use-saved-report';
import ReportRefreshError from '@/components/ReportRefreshError';
import { createSellerExpense, type SellerExpense } from '@/lib/marketplace-api';
import { calendarDays, change, money } from '@/lib/dashboard-model';
import { formatExactMoney, formatMoscowDateTime } from '@/lib/format';
import { alignedFinanceResult, bankStatement, companyExpensePeriod, financeMarginComparison, financeMetric, financeWeeks, revenueContribution, shopExpenseComparison, sumAmounts, type AmountKey, type FinanceDay, type FinanceOverview, type Range } from '@/lib/finance-overview';
import { readLocalCsv } from '@/lib/local-csv';
import { useReportSpeed } from '@/lib/support-engagement';
import './finance.css';
import './dashboard-prototype.css';

const sections = [
  ['finance-overview', 'Обзор и прибыль'], ['finance-accruals', 'Начисления и удержания'],
  ['finance-balance', 'Баланс, выплаты и сверка'], ['finance-cost', 'Себестоимость и собственные расходы'],
  ['finance-unit', 'Юнит-экономика и минимальная цена'], ['finance-documents', 'Документы и отчёты'],
];
const metrics: Array<[AmountKey, string]> = [
  ['sales', 'Продажи'], ['returns', 'Возвраты'], ['revenue', 'Выручка после возвратов'], ['expenses', 'Расходы и корректировки площадок'], ['cost', 'Себестоимость'],
];
const financeDate = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Moscow' });
const dateLabel = (value: string) => {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? financeDate.format(date) : '—';
};
const windowLabel = (range: Range) => dateLabel(range.from) + ' — ' + dateLabel(range.to);
const shopName = (shop: { name: string; marketplace: string }) => (shop.marketplace === 'ozon' ? 'Ozon · ' : 'ВБ · ') + shop.name;
const signedMoney = (amount: number | null) => amount === null ? '—' : (amount > 0 ? '+' : '') + formatExactMoney(amount);
const percentage = new Intl.NumberFormat('ru-RU', { style: 'percent', maximumFractionDigits: 1 });
const contributionLabel = (amount: number, total: number | null) =>
  signedMoney(amount) + (total ? ' · ' + percentage.format(amount / total) : '');
const detailsUrl = (store: string) => store ? '?storeId=' + encodeURIComponent(store) : '';

type LedgerPage = {
  total: number; available: number; matches: number; pageSize: number; difference: number | null; complete: boolean;
  comparable?: boolean; snapshot?: FinanceDay['snapshot'];
  rows: NonNullable<FinanceDay['operations']>;
};

function FinanceOperations({ day, store, range, operation = '' }: { day: FinanceDay; store: number; range: Range; operation?: string }) {
  const [active, setActive] = useState(Boolean(operation));
  const [page, setPage] = useState(1);
  const [value, setValue] = useState(operation);
  const [search, setSearch] = useState(operation);
  const params = new URLSearchParams({storeId:String(store),date:day.date,from:range.from,to:range.to,page:String(page),search});
  if (day.snapshot) params.set('snapshot', day.snapshot.id);
  const report = useSavedReport<LedgerPage>(active ? '/api/marketplace/finance/operations?' + params : '');
  const response = Array.isArray(report?.data?.rows) ? report.data : undefined;
  const preview = day.operations ?? [];
  const total = response?.total ?? day.operationsTotal ?? preview.length;
  const local = preview.filter(line => [line.id, line.label, line.posting, line.code, line.category, ...line.details?.flatMap(item => [item.label, item.code]) ?? []]
    .some(text => text?.toLocaleLowerCase('ru-RU').includes(search.toLocaleLowerCase('ru-RU'))));
  const rows = response?.rows ?? local.slice((page - 1) * 50, page * 50);
  const available = response?.available ?? preview.length;
  const matches = response?.matches ?? local.length;
  const pageSize = response?.pageSize ?? 50;
  const allAmountsKnown = response?.complete ?? (available === total && preview.every(line => line.amount != null));
  const difference = response ? response.difference
    : allAmountsKnown && day.revenue != null && day.expenses != null
      ? sumAmounts([day.revenue, -day.expenses, ...preview.map(line => -line.amount!)]) : null;
  return <details className="section-data-action" open={active} onToggle={event => setActive(event.currentTarget.open)}>
    <summary>{!day.operations && !response ? 'Строки операций площадки · ожидают загрузки' : `Строки операций площадки · ${available} из ${total}`}</summary>
    {active && <>
      <p className="card-sub">Дата начисления {dateLabel(day.date)}. Дата выплаты указана в строке, если её передала площадка.</p>
      {day.snapshot && <p className="card-sub">Период отчёта сводки · {windowLabel(day.snapshot)}</p>}
      {response?.comparable === false && <p role="status">Операции взяты из другой выгрузки{response.snapshot ? ' за ' + windowLabel(response.snapshot) : ''}. Совпадение с итогом этой сводки не подтверждено.</p>}
      <form className="finance-ledger-search" onSubmit={event => { event.preventDefault(); setPage(1); setSearch(value.trim()); }}>
        <label>Номер операции, отправление или статья<input type="search" maxLength={120} value={value} onChange={event => setValue(event.target.value)} /></label>
        <button className="btn btn-outline" type="submit">Найти операции</button>
        {search && <button className="btn btn-outline" type="button" onClick={() => { setValue(''); setSearch(''); setPage(1); }}>Сбросить поиск</button>}
      </form>
      {!report && <p role="status">Проверяем сохранённые операции за день…</p>}
      {report?.error && <p role="status">{report.error}{preview.length > 0 ? ' Показаны доступные строки дневной сводки.' : ' Суммы по статьям доступны выше.'}</p>}
      {available < total && <p role="status">Сохранено {available} из {total} строк. Полный список появится после следующей успешной выгрузки.</p>}
      {!rows.length && <p role="status">{search ? 'Поиск не нашёл операций среди сохранённых строк.' : 'Сохранённых строк на этой странице пока нет.'}</p>}
      <dl className="finance-article-list">{rows.map((line, index) => <div key={String(line.id) + ':' + index}>
        <dt>{line.label}{line.id && ' · № ' + line.id}{line.posting && ' · отправление ' + line.posting}
          {line.payoutDate && <small> · Выплата {dateLabel(line.payoutDate)}</small>}
          {(line.category || line.code || line.details?.length) && <details className="finance-ledger-detail">
            <summary>Состав и код операции</summary>
            {(line.category || line.code) && <p className="card-sub">{[line.category, line.code && 'код ' + line.code].filter(Boolean).join(' · ')}</p>}
            {line.details?.map((item, itemIndex) => <div key={itemIndex}>
              {item.label}{item.code && ' · код ' + item.code} · {formatExactMoney(item.amount)}
            </div>)}
          </details>}</dt>
        <dd>{formatExactMoney(line.amount)}</dd>
      </div>)}</dl>
      <div className="section-data-action" aria-label="Страницы операций">
        <p role="status">{rows.length ? `Показаны ${(page - 1) * pageSize + 1}–${(page - 1) * pageSize + rows.length} из ${matches}`
          : allAmountsKnown && (response || day.operations) ? `Найдено ${matches}` : 'Строки за этот день ещё загружаются'}</p>
        {page > 1 && <button className="btn btn-outline btn-sm" type="button" onClick={() => setPage(page - 1)}>Предыдущая страница</button>}{' '}
        {(page * pageSize < matches || (!response && !search && page * pageSize < total && page * pageSize === available)) &&
          <button className="btn btn-outline btn-sm" type="button" onClick={() => setPage(page + 1)}>Следующая страница</button>}
      </div>
      {difference !== null && difference !== 0 && <p role="status">Разница, требующая сверки · {signedMoney(difference)}</p>}
      {(!allAmountsKnown || rows.some(line => !line.id)) && <p className="card-sub">У части строк отсутствует ключ или подтверждённая сумма. Связь с выплатой по таким строкам пока не установлена.</p>}
    </>}
  </details>;
}

const overviewLoading = (data: FinanceOverview) => data.shops.some(shop => [shop.current, shop.previous]
  .some(period => period.waiting || period.sync?.stale && period.sync.state !== 'blocked'));

type Balance = {
  marketplace?: string; detail?: string; waiting?: boolean; current?: number | null; withdrawable?: number | null;
  sync?: { updatedAt?: string | null; stale?: boolean };
  statements?: Array<Range & { opening: number | null; closing: number | null; due: number | null; paid: number | null; payouts?: number[] }>;
};
const balanceLoading = (data: Balance) => Boolean(data.waiting);

function paymentFitsPeriod(item: { date: string; amount: number }, period: NonNullable<Balance['statements']>[number]) {
  if (item.date < period.from) return false;
  if (item.date <= period.to) return true;
  const latest = new Date(Date.parse(period.to) + 14 * 86_400_000).toISOString().slice(0, 10);
  return item.date <= latest && (item.amount === period.paid || Boolean(period.payouts?.includes(item.amount)));
}

function BalancePanel({ shops, store, range, accrualsHref }: {
  shops: Pick<FinanceOverview['shops'][number], 'id' | 'name' | 'marketplace'>[];
  store: string;
  range: Range | null;
  accrualsHref: (selected: string) => string;
}) {
  const [choice, setChoice] = useState(store || (shops.length === 1 ? String(shops[0].id) : ''));
  const [entries, setEntries] = useState<ReturnType<typeof bankStatement> | null>(null);
  const [statement, setStatement] = useState<ReturnType<typeof readLocalCsv>>();
  const [dateColumn, setDateColumn] = useState(-1);
  const [amountColumn, setAmountColumn] = useState(-1);
  const [confirmed, setConfirmed] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const statementRead = useRef(0);
  const result = useSavedReport<Balance>(choice ? '/api/marketplace/finance/balance' + detailsUrl(choice) : '', balanceLoading);

  function selectStore(next: string) {
    statementRead.current++;
    setChoice(next);
    setEntries(null);
    setStatement(undefined);
    setConfirmed({});
    setError('');
    setReading(false);
  }

  async function read(file: File | undefined) {
    if (!file) return;
    const currentRead = ++statementRead.current;
    setError('');
    setEntries(null);
    setStatement(undefined);
    setConfirmed({});
    setReading(true);
    try {
      if (file.size > 2_000_000) throw new Error('Чтобы загрузить выписку, уменьшите CSV до 2 МБ.');
      const text = await file.text();
      if (statementRead.current === currentRead) {
        const csv = readLocalCsv(text);
        setStatement(csv);
        const date = csv.headers.findIndex(header => /^(дата|date|дата операции)$/i.test(header));
        const amount = csv.headers.findIndex(header => /^(сумма|amount|поступление|кредит)$/i.test(header));
        setDateColumn(date);
        setAmountColumn(amount);
        if (date >= 0 && amount >= 0) setEntries(bankStatement(csv, { date, amount }));
      }
    } catch (error) {
      if (statementRead.current === currentRead) setError(error instanceof Error ? error.message : 'Не удалось прочитать выписку.');
    } finally {
      if (statementRead.current === currentRead) setReading(false);
    }
  }
  function previewStatement() {
    if (!statement) return;
    setError('');
    setConfirmed({});
    try { setEntries(bankStatement(statement, { date: dateColumn, amount: amountColumn })); }
    catch (reason) {
      setEntries(null);
      setError(reason instanceof Error ? reason.message : 'Не удалось прочитать выписку.');
    }
  }
  return <>
    <label className="form-field"><span>Магазин для сверки</span>
      <select value={choice} onChange={event => selectStore(event.target.value)}>
        <option value="">Выберите магазин</option>
        {shops.map(shop => <option key={shop.id} value={shop.id}>{shopName(shop)}</option>)}
      </select>
    </label>
    {choice && !result && <p role="status">Загружаем баланс…</p>}
    <ReportRefreshError report={result} />
    {result?.data?.detail && <p role="status">{result.data.detail}</p>}
    {result?.data?.marketplace === 'wildberries' && <>
      <dl className="finance-kpis">
        <div><dt>Текущий баланс</dt><dd>{formatExactMoney(result.data.current ?? null)}</dd></div>
        <div><dt>Доступно к выводу</dt><dd>{formatExactMoney(result.data.withdrawable ?? null)}</dd></div>
      </dl>
      {result.data.sync?.updatedAt && <p className="card-sub">Снимок баланса от {formatMoscowDateTime(result.data.sync.updatedAt)}
        {result.data.sync.stale && ' · ожидает обновления'}</p>}
      <Link className="btn btn-card-action" href={accrualsHref(choice)}>Открыть начисления по финансовым отчётам ВБ →</Link>
    </>}
    {result?.data?.statements?.length === 0 && <p className="card-sub">Ozon пока не вернул закрытые периоды выплат.</p>}
    {Boolean(result?.data?.statements?.length) && <>
      <p className="card-sub">{range && 'Даты финансового отчёта ' + windowLabel(range) + '. '}
        Ниже показаны закрытые периоды выплат Ozon.
        {result?.data?.sync?.updatedAt && ' Обновлено ' + formatMoscowDateTime(result.data.sync.updatedAt) + '.'}</p>
      <label className="form-field">
        <span>Выписка по этому магазину</span>
        <input type="file" accept=".csv,text/csv" onChange={event => { void read(event.target.files?.[0]); event.target.value = ''; }} />
      </label>
      <p className="card-sub">Выберите в CSV столбцы даты и суммы. Сопоставляйте только поступления выбранного магазина. Выписка обрабатывается в браузере.</p>
      {statement && <fieldset className="section-data-action">
        <legend>Столбцы банковской выписки</legend>
        <div className="form-grid">
          <label className="form-field">Дата<select value={dateColumn} onChange={event => { setDateColumn(Number(event.target.value)); setEntries(null); }}>
            <option value={-1}>Выберите столбец</option>
            {statement.headers.map((header, index) => <option key={index} value={index}>{header || "Столбец " + (index + 1)}</option>)}
          </select></label>
          <label className="form-field">Сумма<select value={amountColumn} onChange={event => { setAmountColumn(Number(event.target.value)); setEntries(null); }}>
            <option value={-1}>Выберите столбец</option>
            {statement.headers.map((header, index) => <option key={index} value={index}>{header || "Столбец " + (index + 1)}</option>)}
          </select></label>
        </div>
        <button className="btn btn-outline" type="button" onClick={previewStatement}
          disabled={dateColumn < 0 || amountColumn < 0 || dateColumn === amountColumn}>Посмотреть поступления</button>
        {entries && <p role="status">Поступлений к сверке · {entries.length}
          {entries[0] && ' · первая строка ' + dateLabel(entries[0].date) + ' · ' + formatExactMoney(entries[0].amount)}</p>}
      </fieldset>}
      {reading && <p role="status">Читаем выписку в браузере…</p>}
      {error && <p role="alert">{error}</p>}
      <div className="finance-rows">
        {result?.data?.statements?.map(row => {
          const period = row.from + ':' + row.to;
          const options = entries?.map((item, index) => ({
            ...item, index,
            candidate: item.amount === row.paid || Boolean(row.payouts?.includes(item.amount)),
            matchingPeriods: result?.data?.statements?.filter(statement => paymentFitsPeriod(item, statement)).length ?? 0,
          })).filter(item => confirmed[item.index] === period ||
            (!confirmed[item.index] && paymentFitsPeriod(item, row)))
            .sort((a, b) => Number(b.candidate) - Number(a.candidate) || a.date.localeCompare(b.date));
          const deposits = options?.filter(item => confirmed[item.index] === period);
          const bank = deposits && deposits.length ? sumAmounts(deposits.map(item => item.amount)) : null;
          const delta = bank !== null && row.paid !== null ? sumAmounts([bank, -row.paid]) : null;
          const status = row.paid === null ? 'Нет суммы выплаты' : delta === null ? 'Нужно сопоставить' : delta === 0 ? 'Совпало' : 'Расходится';
          return <details className="section-data-action" key={period}>
            <summary><strong>{windowLabel(row)}</strong> · {status}
              {range && (row.to < range.from || row.from > range.to) && ' · вне дат отчёта'}</summary>
            <dl className="finance-kpis">
              <div><dt>Баланс на начало</dt><dd>{formatExactMoney(row.opening)}</dd></div>
              <div><dt>Баланс на конец</dt><dd>{formatExactMoney(row.closing)}</dd></div>
              <div><dt>К выплате по отчёту</dt><dd>{formatExactMoney(row.due)}</dd></div>
              <div><dt>Выплачено Ozon</dt><dd>{formatExactMoney(row.paid)}</dd></div>
              <div><dt>По выписке</dt><dd>{formatExactMoney(bank)}</dd></div>
              <div><dt>Разница</dt><dd>{signedMoney(delta)}</dd></div>
            </dl>
            {Boolean(row.payouts?.length) && <p className="card-sub">
              Выплаты по отчёту · {row.payouts!.map(formatExactMoney).join(' + ')}
            </p>}
            {delta !== null && delta !== 0 && <p className="card-sub" role="note">Расхождение {formatExactMoney(Math.abs(delta))} за {windowLabel(row)}. Проверьте отмеченные операции.</p>}
            {options?.length === 0 && <p className="card-sub">В выписке нет подходящих поступлений для этого периода.</p>}
            {Boolean(options?.length) && <fieldset>
              <legend>Поступления из выписки</legend>
              {options?.map(item => <label className="form-field" key={item.index}>
                <span>Выписка · {dateLabel(item.date)} · {formatExactMoney(item.amount)}{item.candidate ? ' · совпадает сумма выплаты Ozon' : ' · дата внутри периода Ozon'}
                  {item.date > row.to && ' · поступило после периода'}
                  {item.matchingPeriods > 1 && ' · подходит к нескольким периодам. Отметьте только один.'}</span>
                <input type="checkbox" checked={confirmed[item.index] === period} onChange={event => {
                  const checked = event.target.checked;
                  setConfirmed(current => ({ ...current, [item.index]: checked ? period : '' }));
                }} />
              </label>)}
            </fieldset>}
          </details>;
        })}
      </div>
      {entries !== null && <Link className="btn btn-card-action" href={accrualsHref(choice)}>Открыть начисления для сверки →</Link>}
    </>}
  </>;
}

function ExpenseForm({ range, onSave }: { range: Range; onSave: () => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SellerExpense | null>(null);
  const request = useRef<{ signature: string; key: string } | null>(null);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setError('');
    try {
      const input = {
        expenseDate: String(data.get('day')), category: String(data.get('category')), amount: String(data.get('amount')),
        description: String(data.get('description')),
      };
      const signature = JSON.stringify(input);
      if (request.current?.signature !== signature) request.current = { signature, key: crypto.randomUUID() };
      const expense = await createSellerExpense({ ...input, requestKey: request.current.key });
      request.current = null;
      setSaved(expense);
      form.reset();
      onSave();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось сохранить расход.');
    } finally { setBusy(false); }
  }
  return <details className="section-data-action">
    <summary>Добавить собственный расход</summary>
    <form className="finance-expense-form" onSubmit={event => void save(event)}>
      <label className="form-field">Дата расхода<input type="date" required name="day" defaultValue={range.to} aria-describedby="own-expense-date-note" /></label>
      <p className="card-sub" id="own-expense-date-note">Укажите день, к которому относится расход. Итог отчёта меняется за этот день.</p>
      <label className="form-field">Статья<input name="category" required maxLength={80} /></label>
      <label className="form-field">Сумма, ₽<input name="amount" required inputMode="decimal" /></label>
      <label className="form-field">Описание<input name="description" maxLength={300} /></label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить расход'}</button>
    </form>
    {saved && <div role="status" className="section-data-action">
      <p>Расход сохранён · {dateLabel(saved.expenseDate)} · {saved.category} · {formatExactMoney(Number(saved.amount))}.</p>
      {(saved.expenseDate < range.from || saved.expenseDate > range.to) && <p>Запись за пределами дат {windowLabel(range)}. Она появится в отчёте за {dateLabel(saved.expenseDate)}.</p>}
      <Link className="btn btn-card-action" href={'/finance?' + new URLSearchParams({ section: 'cost', platform: 'all',
        store: '', ...range, expense: saved.id }) + '#company-expense'}>Открыть запись →</Link>
    </div>}
  </details>;
}

type FinanceDocumentsReport = Range & { shops: { id: number; name: string; error?: string; waiting?: boolean; truncated?: boolean;
  documents?: { id: string; name: string; category: string; createdAt: string; extensions: string[] }[] }[] };
const documentsLoading = (data: FinanceDocumentsReport) => data.shops.some(shop => shop.waiting);

function OzonFinanceDocuments({ stores, canCheck }: { stores: { id: number; storeName: string }[]; canCheck: boolean }) {
  const [selected, setSelected] = useState('');
  const store = stores.length === 1 ? String(stores[0]!.id) : selected;
  const today = new Date(Date.now() + 3 * 3600000).toISOString();
  const currentMonth = today.slice(0, 7);
  const [month, setMonth] = useState(() => new Date(Date.parse(currentMonth + '-01') - 86400000).toISOString().slice(0, 7));
  const [kind, setKind] = useState('mutual-settlement');
  const checking = kind === 'realization-check';
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<'requested' | 'preparing' | 'received' | 'checked' | 'failed'>();
  const attempt = useRef<AbortController>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => () => { attempt.current?.abort(); window.clearTimeout(timer.current); }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !month || !stores.some(item => String(item.id) === store)) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setStage('requested');
    setStatus('Запрашиваем отчёт Ozon…');
    async function load(retries: number) {
      try {
        const response = await fetch('/api/marketplace/finance/documents/ozon' + detailsUrl(store), {
          method: 'POST', credentials: 'same-origin', signal: controller.signal,
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ month, document: kind }),
        });
        if (response.status === 202) {
          const result = await response.json();
          if (controller.signal.aborted) return;
          setPending(true);
          setStage('preparing');
          setStatus(result.message || 'Ozon формирует отчёт.');
          const wait = Date.parse(result.retryAt) - Date.now();
          if (retries < 3 && Number.isFinite(wait) && wait <= 120_000) {
            timer.current = window.setTimeout(() => void load(retries + 1), Math.max(1_000, wait));
          } else setBusy(false);
          return;
        }
        let message = 'Отчёт загружен.';
        if (checking && response.ok) {
          const result = await response.json() as { format: string; fields: Record<string, boolean> };
          const names = { posting: 'номер отправления или заказа', product: 'идентификатор товара', quantity: 'количество',
            saleDate: 'дата продажи или доставки', returnDate: 'дата возврата', operation: 'тип операции' };
          const found = Object.entries(names).filter(([key]) => result.fields[key]).map(([, label]) => label);
          message = 'Доступ к выгрузке подтверждён. Формат ' + result.format +
            (found.length ? '. Найдены поля: ' + found.join(', ') + '.' : '. Заголовки требуют отдельной сверки.');
        } else {
          await downloadAttachment(response, 'Ozon-' + kind + '-' + month + (kind === 'marketplace-buyouts' ? '.csv' : '.xlsx'));
        }
        if (!controller.signal.aborted) {
          setPending(false);
          setStage(checking ? 'checked' : 'received');
          setStatus(message);
          setBusy(false);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setStage('failed');
          setStatus(error instanceof Error ? error.message : 'Не удалось получить отчёт.');
          setBusy(false);
        }
      }
    }
    void load(0);
  }
  if (!stores.length) return null;
  return <details className="section-data-action">
    <summary>Документы Ozon по месяцам</summary>
    <form className="finance-documents-form" onSubmit={submit}>
      <div className="form-grid">
        <label>Магазин Ozon<select value={store} required disabled={busy} onChange={event => { setSelected(event.target.value); setPending(false); setStatus(''); setStage(undefined); }}>
          {stores.length > 1 && <option value="">Выберите магазин</option>}
          {stores.map(item => <option key={item.id} value={item.id}>{item.storeName}</option>)}
        </select></label>
        <label>Месяц отчёта<input type="month" value={month} max={currentMonth} required disabled={busy}
          onChange={event => { setMonth(event.target.value); setPending(false); setStatus(''); setStage(undefined); }} /></label>
        <label><span id="ozon-finance-document-label">Документ</span><select aria-labelledby="ozon-finance-document-label" value={kind}
          disabled={busy} onChange={event => { setKind(event.target.value); setPending(false); setStatus(''); setStage(undefined); }}>
          <option value="mutual-settlement">Отчёт о взаиморасчётах</option>
          <option value="compensation">Отчёт о компенсациях</option>
          <option value="decompensation">Отчёт о декомпенсациях</option>
          <option value="legal-sales">Реестр продаж юридическим лицам</option>
          <option value="marketplace-buyouts">Товары, выкупленные площадкой Ozon (CSV)</option>
          {canCheck && <option value="realization-check">Позаказный отчёт о реализации — проверить доступ</option>}
        </select></label>
      </div>
      {stage && <p className="card-sub">
        {month} · Ozon Seller API · {({ requested: 'Запрос отправлен', preparing: 'Площадка формирует отчёт', received: 'Файл получен',
          checked: 'Получен и проверен формат', failed: 'Требуется проверка' })[stage]}
      </p>}
      {status && <p role="status">{status}</p>}
      <button type="submit" className="btn btn-card-action" disabled={busy || !store || !month}>
        {busy ? 'Ждём отчёт Ozon…' : checking ? 'Проверить выгрузку' : pending ? 'Проверить готовность и скачать' : 'Подготовить и скачать отчёт'}
      </button>
    </form>
  </details>;
}

function WbFinanceDocuments({ store }: { store: string }) {
  const [open, setOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [status, setStatus] = useState('');
  const report = useSavedReport<FinanceDocumentsReport>(open ? '/api/marketplace/finance/documents' + detailsUrl(store) : '', documentsLoading);
  async function download(storeId: number, id: string, extension: string) {
    if (downloading) return;
    setDownloading(true);
    setStatus('');
    try {
      const query = new URLSearchParams({ storeId: String(storeId), id, extension });
      const response = await fetch('/api/marketplace/finance/documents/download?' + query, { credentials: 'same-origin' });
      await downloadAttachment(response, id + '.' + extension);
      setStatus('Документ загружен.');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Не удалось скачать документ.'); }
    finally { setDownloading(false); }
  }
  return <details className="section-data-action" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Документы ВБ за последние 30 дней</summary>
    {open && <>
      {!report && <p role="status">Загружаем список документов…</p>}
      <ReportRefreshError report={report} />
      {report?.data && <p className="card-sub">{windowLabel(report.data)}</p>}
      {report?.data?.shops.length === 0 && <p>Нет подключённых магазинов ВБ для этого отбора.</p>}
      {report?.data?.shops.map(shop => <section key={shop.id}>
        <h3>ВБ · {shop.name}</h3>
        {shop.error && <p role="status">{shop.error}</p>}
        {shop.documents?.length === 0 && <p>За этот период документов нет.</p>}
        {shop.documents?.map(item => <div className="section-data-action" key={item.id}>
          <div><strong>{item.category || item.name || item.id}</strong>{item.createdAt && ' · ' + dateLabel(item.createdAt.slice(0, 10))}</div>
          {item.category && item.name && <div className="card-sub">{item.name}</div>}
          {item.extensions.map(extension => <button type="button" className="btn btn-card-action" key={extension} disabled={downloading}
            onClick={() => void download(shop.id, item.id, extension)}>Скачать {extension.toUpperCase()}</button>)}
        </div>)}
        {shop.truncated && <p className="card-sub">Показаны последние 50 документов магазина.</p>}
      </section>)}
      {status && <p role="status">{status}</p>}
    </>}
  </details>;
}

export default function Finance() {
  const { workspace } = useCollaboration();
  const [, navigate] = useLocation();
  const query = new URLSearchParams(useSearch());
  const store = query.get('store') ?? localStorage.getItem('navigator-active-store-id') ?? '';
  const from = query.get('from');
  const to = query.get('to');
  const section = sections.find(([id]) => id === 'finance-' + query.get('section'))?.[0];
  const operationDate = query.get('date');
  const operationId = query.get('operation') ?? '';
  const expenseId = query.get('expense');
  const expenseDay = query.get('expenseDay') ?? '';
  const openedExpense = useSavedReport<SellerExpense>(section === 'finance-cost' && expenseId
    ? '/api/marketplace/finance/expenses/' + encodeURIComponent(expenseId) : '');
  const dailyExpenses = useSavedReport<{ expenses: SellerExpense[]; total: number }>(section === 'finance-cost' && /^\d{4}-\d{2}-\d{2}$/.test(expenseDay)
    ? '/api/marketplace/finance/expenses?' + new URLSearchParams({ from: expenseDay, to: expenseDay }) : '');
  const details = (id: string, selected = store, selectedPlatform = platform) => {
    const filters = new URLSearchParams(query);
    filters.set('platform', selectedPlatform);
    filters.set('store', selected);
    filters.set('section', id.slice(8));
    filters.delete('date');
    filters.delete('operation');
    filters.delete('expenseDay');
    if (data && ['finance-accruals', 'finance-balance'].includes(id)) {
      filters.set('from', data.current.from);
      filters.set('to', data.current.to);
    }
    return '/finance?' + filters;
  };
  const platform = query.get('platform') ?? 'all';
  const [refresh, setRefresh] = useState(0);
  const [stores, setStores] = useState<Array<{ id: number; marketplace: string; storeName: string }>>([]);
  const [storesState, setStoresState] = useState<{ loaded: boolean; error?: string }>({ loaded: false });
  useEffect(() => {
    const controller = new AbortController();
    void workspaceRequest<{ stores: typeof stores }>('/api/marketplace/stores', { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setStores(result.stores);
        setStoresState({ loaded: true });
      }).catch(reason => {
        if (!controller.signal.aborted) setStoresState({ loaded: true, error: reason instanceof Error ? reason.message : 'Не удалось получить магазины.' });
      });
    return () => controller.abort();
  }, []);
  const needsOverview = !section || section === 'finance-overview' || section === 'finance-accruals' || section === 'finance-cost';
  const overviewPath = (marketplace: string, storeId: string) => '/api/marketplace/finance/overview?' +
    new URLSearchParams({ marketplace, ...(storeId ? { storeId } : {}), ...(from && to ? { from, to } : {}) });
  const report = useSavedReport<FinanceOverview>(needsOverview ? overviewPath(platform, store) : '', overviewLoading, refresh);
  const [localScope, setLocalScope] = useState<{ parent: string; platform: string; store: string }>();
  const parentScope = platform + ':' + store;
  const overviewScope = localScope?.parent === parentScope ? localScope : { parent: parentScope, platform, store };
  const differentOverview = overviewScope.platform !== platform || overviewScope.store !== store;
  const localReport = useSavedReport<FinanceOverview>(differentOverview && (!section || section === 'finance-overview')
    ? overviewPath(overviewScope.platform, overviewScope.store) : '', overviewLoading, refresh);
  const overviewReport = differentOverview ? localReport : report;
  const balanceShops = stores.filter(item => (platform === 'all' || item.marketplace === platform) && (!store || String(item.id) === store))
    .map(item => ({ id: item.id, name: item.storeName, marketplace: item.marketplace }));
  const data = report?.data;
  useReportSpeed('finance', [platform, store, section].join(':'),
    data?.shops.some(shop => shop.current.days.some(day => day.revenue !== null || day.expenses !== null)) ?? false,
    Boolean(data && !report?.error && !overviewLoading(data)));
  const expenses = data ? financeMetric(data, 'expenses') : null;
  const companyExpenses = companyExpensePeriod(data, "current");
  const lastCompanyExpenses = companyExpensePeriod(data, "previous");
  const own = companyExpenses?.total ?? null;
  const result = data ? alignedFinanceResult(data, own) : null;
  const estimatedCost = result?.cost == null && result?.knownCost != null;
  function changeFilter(key: 'platform' | 'store', value: string) {
    query.set(key, value);
    query.delete('date');
    query.delete('operation');
    if (key === 'platform') query.delete('store');
    navigate('/finance?' + query);
  }
  function renderOverview(data: FinanceOverview) {
    const revenue = financeMetric(data, 'revenue');
    const ownExpenses = companyExpensePeriod(data, 'current')?.total ?? null;
    const result = alignedFinanceResult(data, ownExpenses);
    const storeResult = alignedFinanceResult(data);
    const profitChange = financeMarginComparison(data, data.includeOwn);
    const contribution = revenueContribution(data);
    const profit = result.margin;
    const expenseGap = result.revenue != null && result.expenses != null ? sumAmounts([result.expenses, -result.revenue]) : null;
    const margin = result.profitability;
    const estimated = profit !== null && (!result.complete || result.cost === null || data.includeOwn && result.ownIncluded === null);
    const estimatedCost = result.cost == null && result.knownCost != null;
    const weeks = financeWeeks(data);
    const chartRevenue = weeks.some(week => week.revenue !== null) ? sumAmounts(weeks.flatMap(week => week.revenue === null ? [] : [week.revenue])) : null;
    const chartPrevious = chartRevenue !== null && weeks.every(week => week.revenue === null || week.previous !== null)
      ? sumAmounts(weeks.flatMap(week => week.previous === null ? [] : [week.previous])) : null;
    const chartChange = change(chartRevenue, chartPrevious);
    const days = revenue.currentDates;
    const readiness = data.shops.map(shop => ({
      shop, result: alignedFinanceResult({ ...data, shops: [shop] }),
      hasMissingSource: Boolean(shop.current.waiting || shop.current.sync?.stale || shop.current.detail),
    }));
    const overviewDetails = (id: string, selected = overviewScope.store) => details(id, selected, overviewScope.platform);
    return <>
        {expenseGap !== null && expenseGap > 0 && <p className="finance-cost-warning" role="note">
          <strong>Расходы площадок выше выручки на {money(expenseGap)}.</strong>
          {' '}До учёта себестоимости и собственных расходов · {result?.days} дн. с сопоставимыми начислениями.
        </p>}
        <dl className="finance-kpis">
          <div><dt>{estimated ? "Предварительный результат" : data.includeOwn ? "Прибыль до налогов" : "Маржа магазинов"}</dt>
            <dd>{profit === null ? 'Пока не рассчитана' : money(profit)}</dd>
            {profitChange?.margin != null && <dd className="card-sub">{signedMoney(profitChange.margin)} к предыдущему периоду</dd>}</div>
          <div><dt>Выручка после возвратов</dt><dd>{money(revenue?.current ?? null)}</dd></div>
          <div><dt>Рентабельность</dt><dd>{margin === null ? '—' : new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(margin) + '%'}</dd>
            {profitChange?.points != null && <dd className="card-sub">{profitChange.points > 0 && '+'}
              {new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(profitChange.points)} п. п.</dd>}</div>
        </dl>
        <p className="card-sub">Предыдущий период {windowLabel(data.previous)}.
          {profitChange?.reason && <> {profitChange.reason}{' '}<Link href={overviewDetails('finance-cost')}>Проверить покрытие данных →</Link></>}
          {!profitChange?.reason && profitChange?.points === null && ' Для сравнения рентабельности нужна положительная выручка в обоих периодах.'}
        </p>
        {result && result.margin !== null && <>
          <p className="card-sub">Начисления за {result.days} из {result.totalDays} дн. · Себестоимость подтверждена за {result.confirmedCostDays} из {result.totalDays} дн.</p>
          <p className="card-sub">Маржа магазинов до собственных расходов {formatExactMoney(storeResult?.margin ?? null)}.
            {result.ownIncluded !== null && <> Собственные расходы компании {formatExactMoney(result.ownIncluded)}.</>}
          </p>
        </>}
        {contribution && contribution.shops.length > 0 && <details className="section-data-action">
          <summary>Вклад магазинов в изменение выручки · {signedMoney(contribution.total)}</summary>
          <p className="card-sub">{windowLabel(data.current)} к {windowLabel(data.previous)}. Суммы сверяются по сопоставимым дням до копейки.
            {!contribution.complete && ' Итог рассчитан по магазинам с доступным сравнением.'}</p>
          {Boolean(contribution.total) && <p className="card-sub">Процент показывает долю в общем изменении выручки. Отрицательная доля означает, что магазин частично компенсировал общее изменение.</p>}
          <dl className="finance-article-list">{(['ozon', 'wildberries'] as const).flatMap(marketplace => {
            const rows = contribution.shops.filter(row => row.shop.marketplace === marketplace);
            if (!rows.length) return [];
            const amounts = rows.flatMap(row => row.amount === null ? [] : [row.amount]);
            return [<div key={marketplace}><dt>{marketplace === 'ozon' ? 'Ozon' : 'ВБ'}</dt>
              <dd>{amounts.length ? contributionLabel(sumAmounts(amounts), contribution.total) : 'Сравнение недоступно'}</dd></div>,
              ...rows.map(({ shop, amount, days, sales, returns }) => <div key={shop.id}>
                <dt><Link href={overviewDetails('finance-accruals', String(shop.id))}>{shopName(shop)} · Продажи и возвраты →</Link></dt>
                <dd>{amount === null ? 'Сравнение недоступно' : <>{contributionLabel(amount, contribution.total)} · {days} дн.
                  <small> · Продажи {signedMoney(sales)} · Возвраты {signedMoney(returns)}</small></>}</dd>
              </div>)];
          })}</dl>
        </details>}
        {days.length > 0 && <p className="card-sub">Даты с выручкой · {dateLabel(days[0])} — {dateLabel(days.at(-1)!)} · {days.length} из {calendarDays(data.current.from, data.current.to).length} дн.</p>}
        {revenue?.current !== null && !revenue?.completeCurrent && <p className="card-sub">Выручка показана по имеющимся начислениям.</p>}
        {profit !== null && result?.cost === null && <p className="finance-cost-warning">
          <Link href={overviewDetails('finance-cost')}>
            {result.knownCost === null ? "Без учёта себестоимости товаров" : result.missingCosts
              ? "Оценка · себестоимость загружена не для всех товаров" : "Оценка по доступной себестоимости"}
          </Link>
        </p>}
        {profit !== null && !result?.complete && <p className="card-sub">Результат рассчитан по датам и магазинам, где есть и выручка, и расходы площадок.</p>}
        {profit !== null && result?.ownIncluded === null && <p className="card-sub">{data.includeOwn
          ? 'Собственные расходы компании будут учтены после загрузки начислений.' : 'Собственные расходы учитываются в отчёте по всей компании.'}</p>}
        {profit === null && <p className="card-sub">Для расчёта прибыли нужны подтверждённые начисления, себестоимость на дату продажи и собственные расходы по выбранному охвату.</p>}
        {!!readiness?.length && <section className="finance-rows">
          <h3>Готовность расчёта по магазинам</h3>
          {readiness.map(({ shop, result: storeResult, hasMissingSource }) => {
            const calendar = calendarDays(data.current.from, data.current.to);
            const covered = new Set(shop.current.days.filter(day => day.revenue != null && day.expenses != null).map(day => day.date));
            const missing = calendar.filter(day => !covered.has(day));
            const missingSkus = [...new Set(shop.current.days.flatMap(day => day.missingCost.map(item => item.sku)).filter(Boolean))];
            const scope = new URLSearchParams({ store: String(shop.id), tab: "upload" });
            return <div className="section-data-action" key={shop.id}>
              <strong>{shopName(shop)}</strong>
              <p className="card-sub">Сопоставимые начисления · {storeResult.days} из {calendar.length} дн.</p>
              {shop.current.sync?.updatedAt && <p className="card-sub">
                Последняя выгрузка · {new Date(shop.current.sync.updatedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК
              </p>}
              {shop.current.detail && <p className="card-sub">{shop.current.detail}</p>}
              {!!missing.length && <details>
                <summary>Даты без полной выгрузки · {missing.length}</summary>
                <p className="card-sub">{missing.map(dateLabel).join(' · ')}</p>
              </details>}
              {!!missingSkus.length && <details>
                <summary>Артикулы без себестоимости · {missingSkus.length}</summary>
                <p className="card-sub">{missingSkus.join(' · ')}</p>
              </details>}
              {!storeResult.complete || hasMissingSource ? <Link className="btn btn-card-action" href={overviewDetails('finance-accruals', String(shop.id))}>
                Проверить начисления магазина →
              </Link> : null}
              {storeResult.missingCosts > 0 ? <Link className="btn btn-card-action" href={"/products/minimum?" + scope}>
                Заполнить себестоимость · {storeResult.missingCosts} артикулов →
              </Link> : storeResult.cost === null && storeResult.days > 0 ? <p className="card-sub">Себестоимость за период ещё не подтверждена.</p> : null}
              {storeResult.complete && storeResult.cost !== null && !hasMissingSource && <p className="card-sub">Начисления и себестоимость за период учтены.</p>}
            </div>;
          })}
        </section>}
        {data.shops.filter(shop => shop.marketplace === 'ozon').flatMap(shop => {
          const { costEstimate, totalDays } = shopExpenseComparison(data, shop);
          return costEstimate ? [<p className="card-sub" key={shop.id}>
            Ozon · {shop.name} · оценка маржи по дате начисления {money(costEstimate.margin)}, учтено {costEstimate.days} из {totalDays} дн.
          </p>] : [];
        })}
        {!data.shops.length && <p className="card-sub">Доступных магазинов нет.</p>}
        <div className="finance-rows">
          {metrics.map(([key, label]) => {
            const metric = financeMetric(data, key);
            return <dl key={key}>
              <div><dt>Статья</dt><dd><strong>{key === 'cost' && estimatedCost ? 'Доступная себестоимость · оценка' : label}</strong></dd></div>
              <div><dt>{windowLabel(data.current)}</dt><dd>{money(key === 'cost' ? result?.knownCost ?? null : metric.current)}</dd></div>
              <div><dt>{windowLabel(data.previous)}</dt><dd>{money(metric.previous)}</dd></div>
              <div><dt>{metric.comparison === null ? 'Изменение' : 'Изменение за ' + metric.matchedDays + ' сопоставимых дн.'}</dt>
                <dd>{signedMoney(metric.comparison)} {metric.comparison !== null && <Change value={metric.comparisonCurrent}
                  previous={metric.comparisonPrevious} inverse={key === "expenses" || key === "cost" || key === "returns"} />}</dd></div>
            </dl>;
          })}
        </div>
        {section && <>
        <h3>{estimated ? "Из чего сложился результат" : "Из чего сложилась прибыль"}</h3>
        <p className="card-sub"><strong>{profit === null ? 'Прибыль пока не рассчитана' : money(profit)}</strong>
          {' · ' + windowLabel(data.current)}
          {days.length > 0 && ' · выручка за ' + days.length + ' из ' + calendarDays(data.current.from, data.current.to).length + ' дн.'}
        </p>
        <FinanceWaterfall revenue={result?.revenue ?? null} expenses={result?.expenses ?? null} cost={result?.knownCost ?? null}
          own={result?.ownIncluded ?? null} profit={profit} estimatedCost={estimatedCost} />
        <h3>Динамика выручки по неделям</h3>
        {chartRevenue !== null && <p className="card-sub">
          <strong>{money(chartRevenue)}</strong> · {windowLabel(data.current)} · {weeks.reduce((sum, week) => sum + week.count, 0)} сопоставимых по магазинам дн.
          {chartPrevious !== null && ' · ' + signedMoney(sumAmounts([chartRevenue, -chartPrevious])) + ' к предыдущему периоду'}
          {chartChange !== null && <> · <Change value={chartRevenue} previous={chartPrevious} /></>}
        </p>}
        <div className="prototype-dashboard"><DashboardChart title="Динамика выручки по неделям" dates={weeks.map(week => week.from)}
          bar unit="money" metricOnly series={[
            { key: 'current', label: 'Выручка', color: '#2f7a6a', values: weeks.map(week => week.revenue) },
            { key: 'previous', label: 'Предыдущий период', color: '#9baaa6', values: weeks.map(week => week.previous), previous: true },
          ]} /></div>
        </>}
        <Link className="btn btn-card-action" href={overviewDetails(section ? 'finance-accruals' : 'finance-overview')}>{section ? 'Открыть расшифровку →' : 'Подробнее →'}</Link>
    </>;
  }
  const platformChoices = <><option value="all">Все площадки</option><option value="ozon">Ozon</option><option value="wildberries">ВБ</option></>;
  const storeChoices = (marketplace: string, selected: string) => <><option value="">Все магазины</option>
    {selected && !stores.some(item => String(item.id) === selected) && <option value={selected}>Выбранный магазин</option>}
    {stores.filter(item => marketplace === 'all' || item.marketplace === marketplace).map(item =>
      <option key={item.id} value={item.id}>{shopName({ ...item, name: item.storeName })}</option>)}
  </>;
  return <div className="finance-page">
    <header className="page-header">
      <div><h1>Финансы</h1>{data && <p className="card-sub">{from && to ? 'Период сверки' : 'Последние 30 завершённых дней'} · {windowLabel(data.current)}</p>}</div>
      <div className="header-actions">
        <label className="form-field">Площадка<select value={platform} onChange={event => changeFilter('platform', event.target.value)}>{platformChoices}</select></label>
        <label className="form-field">Магазин<select value={store} onChange={event => changeFilter('store', event.target.value)}>{storeChoices(platform, store)}</select></label>
      </div>
    </header>
    {needsOverview && !report && <p role="status">Загружаем финансовые данные…</p>}
    <ReportRefreshError report={report} />
    {(!section || section === 'finance-overview') && <section className="card" id="finance-overview">
      <h2>Обзор и прибыль</h2>
      <div className="header-actions" role="group" aria-label="Фильтры обзора прибыли">
        <label className="form-field">Площадка в обзоре<select value={overviewScope.platform} onChange={event =>
          setLocalScope({ parent: parentScope, platform: event.target.value, store: '' })}>{platformChoices}</select></label>
        <label className="form-field">Магазин в обзоре<select value={overviewScope.store} onChange={event =>
          setLocalScope({ ...overviewScope, store: event.target.value })}>{storeChoices(overviewScope.platform, overviewScope.store)}</select></label>
      </div>
      {differentOverview && <ReportRefreshError report={overviewReport} />}
      {differentOverview && !overviewReport && <p role="status">Загружаем прибыль по выбранному магазину.</p>}
      {overviewReport?.data && renderOverview(overviewReport.data)}
    </section>}
    {!section && sections.slice(1).map(([id, title]) => <section className="card" key={id}>
      <h2>{title}</h2>
      <p className="card-sub">{{
        'finance-accruals': expenses?.current == null ? 'Расшифровка по магазинам и датам' : 'Расходы и корректировки площадок · ' + money(expenses.current),
        'finance-balance': 'Выплаты площадок и сверка с банковской выпиской',
        'finance-cost': result?.knownCost == null ? 'Проверка себестоимости и собственных расходов' :
          (estimatedCost ? 'Доступная себестоимость · оценка · ' : 'Себестоимость · ') + money(result.knownCost),
        'finance-unit': 'Маржа товаров и минимальная цена',
        'finance-documents': 'Отчёты и документы ВБ и Ozon',
      }[id]}</p>
      <Link className="btn btn-card-action" href={details(id)}>Открыть «{title}» →</Link>
    </section>)}
    {section === 'finance-accruals' && <section className="card" id="finance-accruals">
      <h2>Начисления и удержания</h2>
      {data?.shops.map(shop => <div className="section-data-action" key={shop.id}>
        <h3>{shopName(shop)}</h3>
        <p className="card-sub">Источник · финансовый отчёт площадки · {windowLabel(data.current)}</p>
        {shop.current.sync?.updatedAt && <p className="card-sub">Получено {new Date(shop.current.sync.updatedAt)
          .toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК</p>}
        {[shop.current, shop.previous].map((period, index) => period.detail
          ? <p className="card-sub" key={index} role="status">{windowLabel(index === 0 ? data.current : data.previous)} · {period.detail}</p> : null)}
        {shop.current.days.length > 0 && <>
          <p className="card-sub">{shop.current.days.length} дн. с данными{shop.current.sync?.stale && ' · Идёт обновление'}</p>
          <Link className="btn btn-outline btn-sm" href={details('finance-balance', String(shop.id))}>
            Сверить выплаты магазина →
          </Link>
          <p className="card-sub">Начисления относятся к датам операций. Выплата и поступление в банк учитываются отдельно. Связь с выплатой проверяется по данным площадки.</p>
          {shop.current.days.filter(day => day.revenue != null || day.expenses != null || day.articles.length || day.unclassified?.length || day.operations?.length).slice().reverse().map(day => <details
            key={day.date + ':' + operationId} open={operationDate === day.date || undefined}>
            <summary>{dateLabel(day.date)} · Начислено {formatExactMoney(day.revenue == null || day.expenses == null ? null : sumAmounts([day.revenue, -day.expenses]))}</summary>
            <p className="card-sub">Продажи {money(day.sales)} · Возвраты {money(day.returns ? -day.returns : day.returns)} · Выручка после возвратов {money(day.revenue)} · Расходы площадки {money(day.expenses)}</p>
            {day.expenses !== null && day.expenses < 0 && <p className="card-sub">Отрицательные расходы увеличивают начисление за счёт корректировок.</p>}
            <p className="card-sub">Себестоимость {money(day.cost ?? day.estimatedCost ?? null)}{day.cost == null && day.estimatedCost != null && " · оценка"}. <Link href={details('finance-cost')}>Собственные расходы · вся компания</Link></p>
            <FinanceOperations key={shop.id + ':' + data.current.from + ':' + day.date + ':' + operationId} day={day}
              store={shop.id} range={data.current} operation={operationDate === day.date ? operationId : undefined} />
            {day.expenses !== null && (day.articles.length > 0 || day.unclassified?.length) && <p className="card-sub">
              Статьи ниже входят в расходы площадки. Сумма расшифровки {formatExactMoney(sumAmounts([...day.articles, ...day.unclassified ?? []].map(row => row.amount)))}.
              {Math.abs(day.expenses - sumAmounts([...day.articles, ...day.unclassified ?? []].map(row => row.amount))) > 0.009 &&
                ' Часть расходов пока не разнесена по статьям.'}
            </p>}
            {day.articles.map(article => article.details?.length
              ? <details className="section-data-action" key={article.key}>
                  <summary>{article.title} · {money(article.amount)}</summary>
                  <dl className="finance-article-list">{article.details.map(line => <div key={line.label}>
                    <dt>{line.label}</dt><dd>{money(line.amount)}</dd>
                  </div>)}</dl>
                </details>
              : <dl className="finance-article-list" key={article.key}><div><dt>{article.title}</dt><dd>{money(article.amount)}</dd></div></dl>)}
            {!!day.unclassified?.length && <details className="section-data-action">
              <summary>Начисления, которые требуют сверки · {money(sumAmounts(day.unclassified.map(line => line.amount)))}</summary>
              <dl className="finance-article-list">{day.unclassified.map(line => <div key={line.label}>
                <dt>{line.label}</dt><dd>{money(line.amount)}</dd>
              </div>)}</dl>
            </details>}
          </details>)}
        </>}
      </div>)}
    </section>}
    {section === 'finance-balance' && <section className="card" id="finance-balance">
      <h2>Баланс, выплаты и сверка</h2>
      {!storesState.loaded && <p role="status">Загружаем список магазинов для сверки.</p>}
      {storesState.error && <p role="alert">{storesState.error}</p>}
      {storesState.loaded && !storesState.error && !balanceShops.length && <p>Для этого отбора нет доступных магазинов.</p>}
      {balanceShops.length > 0 && <BalancePanel key={balanceShops.map(shop => shop.id).join(',') + ':' + store} shops={balanceShops} store={store}
        range={data?.current ?? (from && to ? { from, to } : null)}
        accrualsHref={selected => details('finance-accruals', selected)} />}
    </section>}
    {section === 'finance-cost' && <section className="card" id="finance-cost">
      <h2>Себестоимость и собственные расходы</h2>
      {data && <>
        <p>{estimatedCost ? 'Доступная себестоимость · оценка' : 'Себестоимость'} за {windowLabel(data.current)} · <strong>{money(result?.knownCost ?? null)}</strong></p>
        {result && <p className="card-sub">Себестоимость подтверждена за {result.confirmedCostDays} из {result.totalDays} дн.</p>}
        {data.shops.filter(shop => shop.marketplace === 'ozon' && shop.current.days.some(day => day.cost === null)).map(shop =>
          <p className="card-sub" key={shop.id}>{shopName(shop)} · Для расчёта себестоимости нужны количества из отчёта о реализации.</p>)}
        {data.shops.flatMap(shop => shop.current.days.flatMap(day => day.missingCost.map((item, index) =>
          <p key={shop.id + ':' + day.date + ':' + index}>{shopName(shop)} · {item.sku} · {dateLabel(item.date)} · {Math.abs(item.quantity)} шт. без стоимости</p>)))}
        <Link className="btn btn-card-action" href="/products/minimum">Открыть себестоимость и минимальные цены →</Link>
        {companyExpenses ? <div id="company-expenses">
          <h3>Собственные расходы компании · {money(own)}</h3>
          <p className="card-sub">{windowLabel(data.current)} · прошлый период {windowLabel(data.previous)} · {money(lastCompanyExpenses?.total ?? null)}</p>
          {companyExpenses.rows.length ? companyExpenses.rows.map((expense, index) =>
            <p key={index}>{dateLabel(expense.date)} · {expense.category} · {money(Number(expense.amount))}
              {expense.description && ` · ${expense.description}`}</p>) : <p className="card-sub">За этот период нет записей о собственных расходах.</p>}
          {expenseId && <div id="company-expense" className="section-data-action" role="status">
            {openedExpense?.data ? <p>Запись расхода · {dateLabel(openedExpense.data.expenseDate)} · {openedExpense.data.category} · {formatExactMoney(Number(openedExpense.data.amount))}
              {openedExpense.data.description && ' · ' + openedExpense.data.description}</p>
              : <p>{openedExpense?.error || 'Загружаем запись расхода…'}</p>}
            {openedExpense?.data && (openedExpense.data.expenseDate < data.current.from || openedExpense.data.expenseDate > data.current.to) &&
              <Link className="btn btn-card-action" href={'/finance?' + new URLSearchParams({ section: 'cost', platform: 'all', store: '',
                expenseDay: openedExpense.data.expenseDate }) + '#company-expense-day'}>Открыть расходы за этот день →</Link>}
          </div>}
          {expenseDay && <section id="company-expense-day" className="section-data-action">
            <h4>Собственные расходы за {dateLabel(expenseDay)}</h4>
            <p className="card-sub">Начисления площадок в сводке доступны за завершённые дни.</p>
            <ReportRefreshError report={dailyExpenses} />
            {!dailyExpenses && <p role="status">Загружаем расходы этого дня…</p>}
            {dailyExpenses?.data && <>
              <p>Всего · {formatExactMoney(dailyExpenses.data.total)}</p>
              {dailyExpenses.data.expenses.map(expense => <p key={expense.id}>{expense.category} · {formatExactMoney(Number(expense.amount))}</p>)}
            </>}
          </section>}
          <ExpenseForm range={data.current} onSave={() => setRefresh(value => value + 1)} />
        </div> : <p className="card-sub">Собственные расходы ведутся по компании целиком. В отдельных магазинах эта сумма не распределена.</p>}
      </>}
    </section>}
    {section === 'finance-unit' && <section className="card" id="finance-unit">
      <h2>Юнит-экономика и минимальная цена</h2>
      <Link className="btn btn-card-action" href={"/finance/unit" + (query.size ? "?" + query : "")}>Открыть юнит-экономику →</Link>
      <Link className="btn btn-card-action" href="/products/minimum">Рассчитать минимальную цену →</Link>
    </section>}
    {section === 'finance-documents' && <section className="card" id="finance-documents">
      <h2>Документы и отчёты</h2>
      {platform !== 'ozon' && <WbFinanceDocuments store={store} />}
      {platform !== 'wildberries' && <OzonFinanceDocuments key={store} canCheck={workspace?.role === 'owner' || workspace?.role === 'admin'}
        stores={stores.filter(item => item.marketplace === 'ozon' && (!store || String(item.id) === store))} />}
      <a className="btn btn-card-action" href="https://seller.ozon.ru/">Открыть финансовые документы в Ozon →</a>
      <a className="btn btn-card-action" href="https://seller.wildberries.ru/">Открыть финансовые документы в ВБ →</a>
    </section>}
  </div>;
}
