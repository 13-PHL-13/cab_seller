export type DashboardMetric =
  "views" | "carts" | "orders" | "bought" | "orderAmount" | "boughtAmount";
export type DashboardPoint = { date: string } & Record<
  DashboardMetric,
  number | null
>;
export interface DashboardStore {
  id: number;
  storeName: string;
  marketplace: "ozon" | "wildberries";
  data: {
    subscription?: {type:string;label:string;isPremium:boolean|null;advancedAnalytics:boolean|null;checkedAt:string|null};
    orderCohort?: { orders: number; bought: number };
    totals: Record<DashboardMetric, number | null>;
    daily: DashboardPoint[];
    reasons?: Partial<Record<DashboardMetric,string>>;
  };
}
export interface DashboardWindow {
  from: string;
  to: string;
  stores: DashboardStore[];
  partialErrors: string[];
  syncByStore?: Record<number, { state: string; stale: boolean; updatedAt: string | null; nextAttemptAt: string; issue?: string }>;
}

const moscowCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
});
export const moscowDate = (now: Date | number = Date.now()) => moscowCalendar.format(now);
export interface BlockContext {
  sectionId?: 'products' | 'dashboard' | 'analytics' | 'funnel' | 'inventory' | 'events' | 'quality' | 'inbox' | 'finance';
  section: string;
  stores: string;
  period: string;
  sourceKey?: string;
  storeIds: string[];
  reference?: string;
  sourceUpdatedAt?: string;
  partial?: boolean;
  image?: { dataUrl: string; width: number; height: number; at: string };
}
export function completeSum(
  values: Array<number | null | undefined>,
): number | null {
  return values.length &&
    values.every((v) => typeof v === "number" && Number.isFinite(v))
    ? values.reduce<number>((n, v) => n + (v ?? 0), 0)
    : null;
}
type StoreIdentity = {id:number;storeName:string;marketplace:string};

/** Remove unreported trailing days without hiding a gap inside the period. */
export function coveredChartDates(dates: string[], series: Array<Array<number | null | undefined>>) {
  const reporting = series.filter(values => values.some(value => typeof value === "number" && Number.isFinite(value)));
  if (!reporting.length) return dates;
  for (let index = dates.length - 1; index >= 0; index--) {
    if (reporting.every(values => typeof values[index] === "number" && Number.isFinite(values[index]))) {
      return dates.slice(0, index + 1);
    }
  }
  return dates;
}

export function dashboardDatePrefix(stores: StoreIdentity[], window: DashboardWindow, dates: string[], metrics: DashboardMetric[]) {
  return coveredChartDates(dates, stores.map(store => {
    const data = window.stores.find(item => item.id === store.id)?.data;
    const days = new Map(data?.daily.map(point => [point.date, point]));
    return dates.map(date => completeSum(metrics.map(metric => days.get(date)?.[metric])));
  }));
}

export function limitDashboardWindow(window: DashboardWindow, dates: string[]): DashboardWindow {
  const to = dates.at(-1);
  if (!to || to === window.to) return window;
  const selected = new Set(dates);
  return {
    ...window,
    to,
    stores: window.stores.map(store => {
      const daily = store.data.daily.filter(point => selected.has(point.date));
      const byDate = new Map(daily.map(point => [point.date, point]));
      const totals = { ...store.data.totals };
      for (const metric of Object.keys(totals) as DashboardMetric[]) {
        totals[metric] = completeSum(dates.map(date => byDate.get(date)?.[metric]));
      }
      return { ...store, data: { ...store.data, daily, totals, orderCohort: undefined } };
    }),
  };
}

export function dailyMetricSum(stores:StoreIdentity[],window:DashboardWindow|undefined,date:string,key:DashboardMetric,partial=false){
  const values=stores.map(store=>window?.stores.find(item=>item.id===store.id)?.data.daily.find(point=>point.date===date)?.[key]);
  return completeSum(partial?values.filter(value=>typeof value==='number'&&Number.isFinite(value)):values);
}
export function sameDailyMetricCohort(stores:StoreIdentity[],current:DashboardWindow|undefined,previous:DashboardWindow|undefined,date:string,previousDate:string,key:DashboardMetric){
  const ids=(window:DashboardWindow|undefined,day:string)=>stores.filter(store=>{
    const value=window?.stores.find(item=>item.id===store.id)?.data.daily.find(point=>point.date===day)?.[key];
    return typeof value==='number'&&Number.isFinite(value);
  }).map(store=>store.id).sort((a,b)=>a-b).join(',');
  const currentIds=ids(current,date);return currentIds!==''&&currentIds===ids(previous,previousDate);
}
/** One coherent set of stores supplies every line of a combined chart. */
export function chartCoverage<T extends StoreIdentity>(stores:T[],window:DashboardWindow|undefined,metrics:DashboardMetric[]) {
  const dates=window?calendarDays(window.from,window.to):[];
  const included=stores.filter(store=>{
    const data=window?.stores.find(item=>item.id===store.id)?.data;
    return !!data&&dates.length>0&&metrics.every(key=>typeof data.totals[key]==='number'&&Number.isFinite(data.totals[key])&&dates.every(date=>{
      const value=data.daily.find(point=>point.date===date)?.[key];return typeof value==='number'&&Number.isFinite(value);
    }));
  });
  return {included,excluded:stores.filter(store=>!included.some(item=>item.id===store.id))};
}
/** A missing source is excluded explicitly; an unknown value never becomes zero. */
export function metricCoverage(stores: StoreIdentity[], window: DashboardWindow | undefined, key: DashboardMetric, daily=false) {
  const included=stores.filter(store=>{
    const data=window?.stores.find(s=>s.id===store.id)?.data;
    return daily ? data?.daily.some(p=>typeof p[key]==='number' && Number.isFinite(p[key])) : typeof data?.totals[key]==='number' && Number.isFinite(data.totals[key]);
  });
  return {included,excluded:stores.filter(s=>!included.some(i=>i.id===s.id))};
}
export function metricSum(stores: StoreIdentity[], window: DashboardWindow | undefined, key: DashboardMetric) {
  return completeSum(metricCoverage(stores,window,key).included.map(s=>window?.stores.find(i=>i.id===s.id)?.data.totals[key]));
}

export function platformPeriodMetric(stores: StoreIdentity[], window: DashboardWindow | undefined, key: DashboardMetric, allowPartial: boolean) {
  if (!allowPartial || !window || !['views', 'carts', 'orders', 'orderAmount'].includes(key)) {
    return { value: metricSum(stores, window, key), partial: false };
  }
  let partial = false;
  const values: number[] = [];
  for (const store of stores) {
    const data = window.stores.find(item => item.id === store.id)?.data;
    const total = data?.totals[key];
    if (typeof total === 'number' && Number.isFinite(total)) {
      values.push(total);
      continue;
    }
    partial = true;
    if (store.marketplace !== 'wildberries' && key !== 'orders' && key !== 'orderAmount') continue;
    const days = data?.daily.filter(day => day.date >= window.from && day.date <= window.to)
      .map(day => day[key]).filter((value): value is number =>
      typeof value === 'number' && Number.isFinite(value)) ?? [];
    if (days.length) values.push(days.reduce((sum, value) => sum + value, 0));
  }
  return { value: completeSum(values), partial: partial && values.length > 0 };
}

export function marketplaceCardMetric(stores: StoreIdentity[], window: DashboardWindow | undefined, key: 'orders' | 'orderAmount' | 'bought') {
  const dates = window ? calendarDays(window.from, window.to) : [];
  const covered = new Set<string>();
  const values: number[] = [];
  const reasons = new Set<string>();
  let partial = false;
  for (const store of stores) {
    const source = window?.stores.find(row => row.id === store.id)?.data;
    const days = source?.daily.filter(day => dates.includes(day.date) && day[key] != null) ?? [];
    if (source?.totals[key] != null) {
      values.push(source.totals[key]);
      for (const date of days.length ? days.map(day => day.date) : dates) covered.add(date);
      if (days.length > 0 && days.length < dates.length) partial = true;
    } else {
      partial = true;
      if (days.length) {
        values.push(...days.map(day => day[key]!));
        days.forEach(day => covered.add(day.date));
      }
      if (source?.reasons?.[key]) reasons.add(source.reasons[key]);
    }
  }
  return { value: completeSum(values), days: covered.size, expectedDays: dates.length, partial, reasons: [...reasons] };
}
export function sameMetricCohort(stores: StoreIdentity[], current: DashboardWindow | undefined, previous: DashboardWindow | undefined, key: DashboardMetric, daily=false) {
  const ids=(window:DashboardWindow|undefined)=>metricCoverage(stores,window,key,daily).included.map(s=>s.id).sort((a,b)=>a-b).join(',');
  return !!current && !!previous && ids(current)!=='' && ids(current)===ids(previous);
}
export function change(
  value: number | null,
  previous: number | null,
): number | null {
  return value === null || previous === null || previous === 0
    ? null
    : ((value - previous) / Math.abs(previous)) * 100;
}
export function calendarDays(from: string, to: string) {
  const result: string[] = [];
  for (
    let t = Date.parse(from + "T00:00:00Z");
    t <= Date.parse(to + "T00:00:00Z");
    t += 86400000
  )
    result.push(new Date(t).toISOString().slice(0, 10));
  return result;
}
export const money = (n: number | null) =>
  n === null
    ? "Нет данных"
    : n.toLocaleString("ru-RU", { maximumFractionDigits: 0 }) + " ₽";
export const quantity = (n: number | null) =>
  n === null
    ? "Нет данных"
    : n.toLocaleString("ru-RU", { maximumFractionDigits: 0 });
