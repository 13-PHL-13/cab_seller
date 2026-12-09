import { pool } from '@workspace/db';

type CostRow = { sku: string; scope: string; cost: number; source?: string };
type MinimumRow = { sku: string; market: string; price: number; source?: string; markup?: number; from?: string; to?: string };
type CostState = { records?: CostRow[]; approvals?: MinimumRow[] };
type HistoryValue = { amount: number; basis?: string; from?: string | null; to?: string | null; markup?: number };
type Kind = 'cost' | 'minimum';
type Change = {
  kind: Kind; sku: string; scope: string; storeId?: number; storeName?: string;
  before: HistoryValue | null; after: HistoryValue | null;
};

export async function ensureCommerceHistorySchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS commerce_value_history (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
      kind text NOT NULL CHECK (kind IN ('cost','minimum')),
      sku text NOT NULL, scope text NOT NULL, store_id int, store_name text,
      before_value jsonb, after_value jsonb, created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS commerce_value_history_company ON commerce_value_history(company_id,kind,id DESC);
    CREATE INDEX IF NOT EXISTS commerce_value_history_store ON commerce_value_history(company_id,store_id,sku,id DESC) WHERE store_id IS NOT NULL;
  `);
}

export function diffCommerceValues(previous: CostState, next: CostState): Change[] {
  const values = (state: CostState) => {
    const changes = new Map<string, Omit<Change, 'before' | 'after'> & { value: HistoryValue }>();
    for (const row of state.records ?? []) {
      const entry = { kind: 'cost' as const, sku: row.sku, scope: row.scope, value: { amount: row.cost, basis: row.source } };
      changes.set(JSON.stringify([entry.kind, entry.scope, entry.sku]), entry);
    }
    for (const row of state.approvals ?? []) {
      const manual = row.source === 'manual';
      const value = manual ? { amount: row.price, basis: 'Ручная цена', from: row.from || null, to: row.to || null }
        : { amount: row.price, basis: 'Расчёт по прибыли', markup: row.markup };
      const entry = { kind: 'minimum' as const, sku: row.sku, scope: row.market, value };
      changes.set(JSON.stringify([entry.kind, entry.scope, entry.sku, manual, value.from ?? null, value.to ?? null]), entry);
    }
    return changes;
  };
  const before = values(previous), after = values(next);
  const changes: Change[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const left = before.get(key), right = after.get(key);
    if (left && right && left.value.amount === right.value.amount && left.value.markup === right.value.markup) continue;
    const entry = right ?? left!;
    changes.push({ kind: entry.kind, sku: entry.sku, scope: entry.scope, before: left?.value ?? null, after: right?.value ?? null });
  }
  return changes;
}

export async function saveCommerceHistory(client: Pick<typeof pool, 'query'>, companyId: string, actorId: string, changes: Change[]) {
  if (!changes.length) return;
  await client.query(`
    INSERT INTO commerce_value_history(company_id,actor_id,kind,sku,scope,store_id,store_name,before_value,after_value)
    SELECT $1,$2,kind,sku,scope,"storeId","storeName",before,after
    FROM jsonb_to_recordset($3::jsonb) AS rows(kind text,sku text,scope text,"storeId" int,"storeName" text,before jsonb,after jsonb)
  `, [companyId, actorId, JSON.stringify(changes)]);
}

export function commerceHistoryCursor(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value) ? value : null;
}

export async function listCommerceHistory(companyId: string, filters: { kind?: Kind; storeId?: number; sku?: string; before?: string | null }) {
  const size = 30;
  const { rows } = await pool.query(`
    SELECT h.id::text AS id,h.kind,h.sku,h.scope,h.store_name AS "storeName",h.before_value AS before,h.after_value AS after,
      h.created_at AS "createdAt",split_part(u.email,'@',1) AS actor
    FROM commerce_value_history h LEFT JOIN users u ON u.id=h.actor_id
    WHERE h.company_id=$1 AND ($2::text IS NULL OR h.kind=$2) AND ($3::int IS NULL OR h.store_id=$3)
      AND ($4::text IS NULL OR lower(h.sku)=lower($4)) AND ($5::bigint IS NULL OR h.id<$5)
    ORDER BY h.id DESC LIMIT $6
  `, [companyId, filters.kind ?? null, filters.storeId ?? null, filters.sku || null, filters.before ?? null, size + 1]);
  return { items: rows.slice(0, size), next: rows.length > size ? rows[size - 1]?.id : null };
}
