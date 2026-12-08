import { money } from '@/lib/dashboard-model';
import '@/pages/finance.css';

export function FinanceWaterfall({ revenue, expenses, cost, own, profit, estimatedCost }: {
  revenue: number | null; expenses: number | null; cost: number | null; own?: number | null; profit: number | null; estimatedCost: boolean;
}) {
  const values = [['Выручка', revenue], ['Расходы площадок', expenses === null ? null : -expenses],
    [estimatedCost ? 'Затраты на товар · оценка' : 'Затраты на товар', cost === null ? null : -cost],
    ...(own === undefined ? [] : [['Собственные расходы', own === null ? null : -own] as const]), ['Результат', profit]] as const;
  let running = 0;
  let adjacent = true;
  const bars = values.map(([label, value], index) => {
    const total = index === 0 || index === values.length - 1;
    const from = total ? 0 : running;
    const known = value !== null && (total || adjacent);
    const to = value === null ? from : from + value;
    running = to;
    if (value === null) adjacent = false;
    return { label, value, from, to, known, total };
  });
  const all = bars.flatMap(bar => bar.known ? [bar.from, bar.to] : []);
  const low = Math.min(0, ...all), high = Math.max(0, ...all);
  const margin = Math.max(1, (high - low) * .08);
  const position = (value: number) => (value - low + margin) / (high - low + margin * 2) * 100;
  return <figure className="finance-waterfall" aria-label="Как сформировался финансовый результат">
    <figcaption>От выручки к результату · ₽</figcaption>
    <div className="finance-cascade" style={{ gridTemplateColumns: "repeat(" + bars.length + ", minmax(0, 1fr))" }}>
    {bars.map((bar, index) => <div className="finance-cascade-step" key={bar.label}>
      <span>{bar.label}</span>
      <strong data-result={index === bars.length - 1} data-negative={bar.value !== null && bar.value < 0}>
        {bar.value === null ? 'Нет суммы' : (index > 0 && !bar.total && bar.value > 0 ? '+' : '') + money(bar.value)}
      </strong>
      <div className="finance-cascade-track" aria-hidden="true">
        {[high, low].filter(value => value !== 0).map(value =>
          <i key={value} className="finance-cascade-guide" style={{ bottom: position(value) + '%' }} />)}
        <i className="finance-cascade-zero" style={{ bottom: position(0) + '%' }} />
        {index === 0 && <span className="finance-cascade-axis-label" style={{ bottom: position(0) + '%' }}>0</span>}
        {bar.known && <span className="finance-cascade-bar" data-kind={
          index === 0 ? 'revenue' : bar.total ? bar.to < 0 ? 'loss' : 'result' : bar.to < bar.from ? 'expense' : 'credit'}
          style={{ bottom: position(Math.min(bar.from, bar.to)) + '%', height: Math.max(1, Math.abs(position(bar.to) - position(bar.from))) + '%' }} />}
        {bar.known && bars[index + 1]?.known &&
          (index < bars.length - 2 || Math.abs(bar.to - bars[index + 1].to) < 0.01) &&
          <i className="finance-cascade-connector" style={{ bottom: position(bar.to) + '%' }} />}
      </div>
    </div>)}
    </div>
    {!adjacent && <small className="card-sub">Для пропущенной суммы столбец не строится. Итог показан в пределах подтверждённого расчёта.</small>}
  </figure>;
}
