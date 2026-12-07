import { moscowDate } from './dashboard-layout.ts';

export const notificationTypes = ['dailyReport', 'lowStock', 'newReviews', 'payouts', 'priceChanges', 'returns', 'integrationErrors'] as const;
export type NotificationType = typeof notificationTypes[number];
export type SellerSignal = { key: string; kind: NotificationType; section: string; title: string; href: string };
export const sellerNotificationEventSchema = `
  CREATE TABLE IF NOT EXISTS seller_notification_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
    source_key text NOT NULL, kind text NOT NULL, section text NOT NULL, title text NOT NULL, href text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(connection_id,source_key)
  );
  CREATE INDEX IF NOT EXISTS seller_notification_recent_idx ON seller_notification_events(connection_id,created_at DESC);
`;
type Row = Record<string, unknown>;
const record = (value: unknown): Row => value && typeof value === 'object' ? value as Row : {};
const rows = (value: unknown) => Array.isArray(value) ? value.map(record) : [];
const identifier = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 160) : '';
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

export function sellerSignals(store: number, kind: string, params: Row, data: unknown, previous: unknown, now = new Date()): SellerSignal[] {
  const current = record(data);
  const prior = record(previous);
  const notices: SellerSignal[] = [];
  const today = moscowDate(now);
  const day = moscowDate(now.valueOf() - 86_400_000);
  const add = (type: NotificationType, section: string, key: string, title: string, href: string) =>
    notices.push({ key: type + ':' + key, kind: type, section, title, href });
  const inventory = (section: string, article?: string) => '/inventory?' + new URLSearchParams({
    section, store: String(store), ...(article ? { article } : {}),
  });
  if (kind === 'snapshot' && current.daily instanceof Map) {
    const point = record(current.daily.get(day));
    if (number(point.orders) !== null && record(point.missing).orders !== true && !record(current.unavailable).orders) {
      const revenue = number(point.revenue);
      const sales = revenue !== null && record(point.missing).revenue !== true && !record(current.unavailable).revenue
        ? ' · выручка ' + revenue.toLocaleString('ru-RU', { style: 'currency', currency: 'RUB' }) : '';
      add('dailyReport', sales ? 'finance' : 'analytics', day,
        'Итог за ' + day + ' · заказано ' + point.orders + ' шт.' + sales,
        sales ? '/finance?store=' + store : '/sales/report/orders?' + new URLSearchParams({ from: day, to: day, store: String(store) }));
    }
  }
  if (kind === 'inventory' && current.more !== true && params.inventorySource === 'platform-stock') {
    const stock = new Map<string, { quantity: number; unknown: boolean }>();
    for (const row of rows(current.rows)) {
      const article = identifier(row.article);
      if (!article) continue;
      const item = stock.get(article) ?? { quantity: 0, unknown: false };
      const amount = number(row.available);
      stock.set(article, { quantity: item.quantity + (amount ?? 0), unknown: item.unknown || amount === null });
    }
    for (const [article, tally] of stock) if (!tally.unknown && tally.quantity >= 0 && tally.quantity < 10) {
      add('lowStock', 'inventory', today + ':' + article, 'Низкий остаток · ' + article + ' · ' + tally.quantity + ' шт.', inventory('stock'));
    }
  }
  if (kind === 'inventory' && current.more !== true && ['ozon-pvz-returns', 'wb-pvz-returns'].includes(String(params.inventorySource))) {
    for (const row of rows(current.rows)) {
      const id = identifier(row.id);
      if (id) add('returns', 'inventory', String(params.inventorySource) + ':' + id, 'Возврат №' + id + ' можно забрать',
        inventory('pickup-returns'));
    }
  }
  if (kind === 'attention') for (const group of rows(current.groups)) if (group.kind === 'returns' && !group.error) {
    for (const row of rows(group.items)) {
      const id = identifier(row.id);
      if (id) add('returns', 'dashboard', 'attention:' + id, 'Возврат №' + id + ' ждёт решения', '/dashboard/' + store + '#requires-attention');
    }
  }
  if (kind === 'wb-inbox' && !params.answered && (params.inboxTab === 'feedbacks' || params.inboxTab === 'questions')) {
    for (const row of rows(current.items)) {
      const id = identifier(row.id);
      if (id && typeof row.date === 'string' && row.date.slice(0, 10) >= day) add('newReviews', 'inbox',
        params.inboxTab + ':' + id, params.inboxTab === 'feedbacks' ? 'Новый отзыв покупателя' : 'Новый вопрос покупателя',
        '/inbox/' + params.inboxTab + '?store=' + store);
    }
  }
  if (kind === 'ozon-inbox-access') {
    const count = number(current.newCount) ?? number(current.unprocessedCount);
    const older = number(prior.newCount) ?? number(prior.unprocessedCount);
    const type = params.inboxTab === 'reviews' ? 'reviews' : 'questions';
    if (count !== null && older !== null && count > older) add('newReviews', 'inbox', today + ':' + type + ':' + count,
      type === 'reviews' ? 'Увеличилось число новых отзывов Ozon' : 'Увеличилось число вопросов Ozon',
      '/inbox/ozon-' + type + '?store=' + store);
  }
  if (kind === 'finance-balance') {
    const amount = number(current.withdrawable);
    if (amount !== null && number(prior.withdrawable) !== null && amount !== prior.withdrawable)
      add('payouts', 'finance', today + ':balance:' + amount, 'Изменилась сумма, доступная к выводу', '/finance?store=' + store);
    for (const item of rows(current.statements)) {
      const paid = number(item.paid);
      if (paid !== null && paid > 0 && item.to === day) add('payouts', 'finance', String(item.from) + ':' + day + ':' + paid,
        'Ozon подтвердил выплату за период по ' + day, '/finance?store=' + store);
    }
  }
  if (kind === 'catalog-prices' && !params.sourceVersion) {
    const lookup = new Map(rows(prior.rows).map(row => [identifier(row.sku), row.shown ?? row.price]));
    for (const row of rows(current.rows)) {
      const sku = identifier(row.sku), amount = row.shown ?? row.price, old = lookup.get(sku);
      if (sku && Number(amount) > 0 && Number(old) > 0 && Number(amount) !== Number(old))
        add('priceChanges', 'products', today + ':' + sku + ':' + amount, 'Изменилась цена продавца · ' + sku,
          '/products/prices?' + new URLSearchParams({ store: String(store), article: sku }));
    }
  }
  return notices;
}
