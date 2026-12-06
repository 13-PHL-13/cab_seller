import { money } from '@/lib/dashboard-model';
import '@/pages/finance.css';

export function FinanceWaterfall({ revenue, expenses, cost, own, profit, estimatedCost }: {
  revenue: number | null; expenses: number | null; cost: number | null; own?: number | null; profit: number | null; estimatedCost: boolean;
}) {
  const values = [['Выручка', revenue], ['Расходы площадок', expenses === null ? null : -expenses],
    [estimatedCost ? 'Доступная себестоимость · оценка' : 'Себестоимость', cost === null ? null : -cost], ...(own === undefined ? [] : [['Собственные расходы', own === null ? null : -own] as const]), ['Результат', profit]] as const;
  let running = 0;
  let confirmed = true;
  const bars = values.map(([label, value], index) => {
    const from = index === values.length - 1 ? 0 : running;
    confirmed = index === values.length - 1 ? value !== null : index < 2 ? confirmed && value !== null : confirmed;
    const to = value === null ? from : from + value;
    running = to;
    return { label, value, from, to, known: confirmed };
  });
  const limit = Math.max(1, ...bars.flatMap(bar => bar.known ? [Math.abs(bar.from), Math.abs(bar.to)] : []));
  return <figure className="finance-cascade" style={{ gridTemplateColumns: "repeat(" + values.length + ", minmax(0, 1fr))" }} aria-label="Как сформировался финансовый результат">
    {bars.map(bar => <div key={bar.label}>
      <strong>{money(bar.value)}</strong>
      <div className="finance-cascade-track" aria-hidden="true">
        {bar.known && bar.from !== bar.to && <span data-loss={bar.to < bar.from}
          style={{ bottom: 50 + 50 * Math.min(bar.from, bar.to) / limit + '%', height: 50 * Math.abs(bar.to - bar.from) / limit + '%' }} />}
      </div>
      <span>{bar.label}</span>
    </div>)}
  </figure>;
}
