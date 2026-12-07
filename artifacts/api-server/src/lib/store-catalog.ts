import { pool, type MarketplaceConnection } from '@workspace/db';
import type { ImportedMarketplaceProduct } from './marketplace-catalog';

export async function ensureStoreCatalogSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS marketplace_product_links (
      connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      seller_sku text NOT NULL,
      external_id text NOT NULL DEFAULT '',
      product_id uuid REFERENCES cogs_products(id) ON DELETE SET NULL,
      manual boolean NOT NULL DEFAULT false,
      item jsonb NOT NULL,
      visibility_changed_at timestamptz,
      updated_at timestamptz NOT NULL,
      PRIMARY KEY(connection_id,seller_sku)
    );
    ALTER TABLE marketplace_product_links ADD COLUMN IF NOT EXISTS visibility_changed_at timestamptz;
    CREATE INDEX IF NOT EXISTS marketplace_product_links_product ON marketplace_product_links(product_id);
    CREATE TABLE IF NOT EXISTS marketplace_catalog_progress (
      connection_id integer PRIMARY KEY REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      updated_at timestamptz NOT NULL
    );
    CREATE TABLE IF NOT EXISTS product_store_prices (
      product_id uuid NOT NULL REFERENCES cogs_products(id) ON DELETE CASCADE,
      connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      minimum_price numeric(14,2) NOT NULL CHECK (minimum_price > 0),
      PRIMARY KEY(product_id,connection_id)
    );
    CREATE TABLE IF NOT EXISTS marketplace_price_changes (
      connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      seller_sku text NOT NULL, size_id text NOT NULL DEFAULT '', request_id uuid NOT NULL,
      requested_price numeric(14,2) NOT NULL, task_id text, status text NOT NULL, message text,
      submitted_at timestamptz NOT NULL DEFAULT now(), next_check_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (connection_id,seller_sku,size_id)
    );
    ALTER TABLE marketplace_price_changes ADD COLUMN IF NOT EXISTS history_confirmed boolean NOT NULL DEFAULT false;
    CREATE TABLE IF NOT EXISTS marketplace_price_history (
      connection_id integer NOT NULL,
      seller_sku text NOT NULL,
      captured_at timestamptz NOT NULL,
      seller_price numeric(14,2) NOT NULL,
      PRIMARY KEY(connection_id,seller_sku,captured_at),
      FOREIGN KEY(connection_id,seller_sku) REFERENCES marketplace_product_links(connection_id,seller_sku) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS marketplace_product_submissions (
      product_id uuid NOT NULL REFERENCES cogs_products(id) ON DELETE CASCADE,
      connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      seller_sku text NOT NULL,
      task_id text NOT NULL,
      requested_price numeric(14,2) NOT NULL,
      submitted_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (product_id,connection_id)
    );
  `);
}

export async function applyCatalogSnapshot(connection: MarketplaceConnection, items: ImportedMarketplaceProduct[], updatedAt: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['catalog:' + connection.companyId]);
    const seen = await client.query('SELECT updated_at FROM marketplace_catalog_progress WHERE connection_id=$1', [connection.id]);
    if (seen.rows[0] && new Date(seen.rows[0].updated_at) >= new Date(updatedAt)) {
      await client.query('COMMIT');
      return;
    }
    const bySku = new Map<string, Set<string>>();
    const add = (sku: string, id: string) => {
      if (!sku) return;
      const key = sku.trim();
      const candidates = bySku.get(key) ?? new Set<string>();
      candidates.add(id);
      bySku.set(key, candidates);
    };
    const existing = await client.query(`
      SELECT seller_sku, id AS product_id FROM cogs_products WHERE company_id=$1
      UNION ALL
      SELECT marketplace_sku,product_id FROM cogs_product_marketplaces WHERE company_id=$1
      UNION ALL
      SELECT l.seller_sku,l.product_id FROM marketplace_product_links l
        JOIN marketplace_connections c ON c.id=l.connection_id WHERE c.company_id=$1 AND l.product_id IS NOT NULL AND NOT l.manual
    `, [connection.companyId]);
    for (const row of existing.rows) add(row.seller_sku, row.product_id);
    const local = await client.query('SELECT seller_sku,product_id,manual FROM marketplace_product_links WHERE connection_id=$1', [connection.id]);
    const known = new Map(local.rows.map(row => [row.seller_sku, row]));
    for (const item of items) {
      const sku = item.marketplaceSku.trim();
      if (!sku) continue;
      const previous = known.get(sku);
      const candidates = bySku.get(sku);
      let productId = previous?.product_id ?? (candidates?.size === 1 ? [...candidates][0] : null);
      if (!previous?.manual && !productId && !candidates?.size && sku.length <= 120) {
        const created = await client.query(`
          INSERT INTO cogs_products(owner_id,company_id,marketplace,seller_sku,product_name,unit_cost,sale_price,brand,description,images,publication_status)
          VALUES($1,$2,$3,$4,$5,0,$6,$7,$8,$9,'imported')
          ON CONFLICT(company_id,marketplace,seller_sku) DO NOTHING RETURNING id
        `, [connection.ownerId, connection.companyId, connection.marketplace, sku, item.productName.slice(0, 240), item.price, item.brand.slice(0, 160), item.description.slice(0, 10_000), JSON.stringify(item.images)]);
        productId = created.rows[0]?.id ?? null;
        if (productId) {
          await client.query('INSERT INTO cogs_cost_history(owner_id,company_id,product_id,unit_cost) VALUES($1,$2,$3,0)', [connection.ownerId, connection.companyId, productId]);
          add(sku, productId);
        }
      }
      await client.query(`
        INSERT INTO marketplace_product_links(connection_id,seller_sku,external_id,product_id,item,updated_at)
        VALUES($1,$2,$3,$4,$5,$6)
        ON CONFLICT(connection_id,seller_sku) DO UPDATE SET
          external_id=EXCLUDED.external_id,updated_at=EXCLUDED.updated_at,
          item=CASE WHEN marketplace_product_links.visibility_changed_at >= EXCLUDED.updated_at
            THEN jsonb_set(EXCLUDED.item,'{archived}',COALESCE(marketplace_product_links.item->'archived','false'::jsonb))
            ELSE EXCLUDED.item END,
          product_id=CASE WHEN marketplace_product_links.manual OR marketplace_product_links.product_id IS NOT NULL
            THEN marketplace_product_links.product_id ELSE EXCLUDED.product_id END
      `, [connection.id, sku, item.externalProductId, productId, item, updatedAt]);
      if (Number(item.price) > 0) await client.query(`
        INSERT INTO marketplace_price_history(connection_id,seller_sku,captured_at,seller_price)
        SELECT $1,$2,$3,$4::numeric WHERE $4::numeric IS DISTINCT FROM (
          SELECT seller_price FROM marketplace_price_history WHERE connection_id=$1 AND seller_sku=$2 ORDER BY captured_at DESC LIMIT 1
        ) ON CONFLICT DO NOTHING
      `, [connection.id, sku, updatedAt, item.price]);
    }
    await client.query(`INSERT INTO marketplace_catalog_progress(connection_id,updated_at) VALUES($1,$2)
      ON CONFLICT(connection_id) DO UPDATE SET updated_at=EXCLUDED.updated_at`, [connection.id, updatedAt]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
