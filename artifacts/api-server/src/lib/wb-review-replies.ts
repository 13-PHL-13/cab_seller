import { db, marketplaceConnectionsTable, pool, type MarketplaceConnection } from "@workspace/db";
import { eq } from "drizzle-orm";
import { decryptCredentials } from "./marketplace-credentials";
import { replyForReview, wbReply, type ReplyRule, type loadInbox } from "./marketplace-inbox";
import { reserveMarketplaceRequest, sharedDataset } from "./marketplace-sync";
import { SyncDeferred } from "./sync-context";
import { logger } from "./logger";

type Settings = { enabledAt: Date | null; rules: ReplyRule[] };

export async function ensureWbReviewReplySchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wb_review_reply_settings (
      company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      enabled_at timestamptz, rules jsonb NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS wb_review_reply_attempts (
      connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      review_id text NOT NULL, status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(connection_id,review_id)
    );
  `);
}

export async function readWbReviewReplySettings(company: string): Promise<Settings> {
  const { rows: [settings] } = await pool.query<Settings>(
    'SELECT enabled_at AS "enabledAt",rules FROM wb_review_reply_settings WHERE company_id=$1', [company],
  );
  return settings ?? { enabledAt: null, rules: [] };
}

export async function writeWbReviewReplySettings(company: string, raw: unknown) {
  const data = raw as { rules?: unknown; enabled?: unknown } | undefined;
  if (!data || typeof data.enabled !== "boolean" || !Array.isArray(data.rules) || data.rules.length > 100)
    throw Error("Проверьте настройки автоответов.");
  const rules: ReplyRule[] = [];
  const keys = new Set<string>();
  const shops = await db.select({ id: marketplaceConnectionsTable.id, marketplace: marketplaceConnectionsTable.marketplace })
    .from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.companyId, company));
  for (const entry of data.rules) {
    const storeId = entry?.storeId, article = typeof entry?.article === "string" ? entry.article.trim() : "";
    const text = typeof entry?.text === "string" ? entry.text.trim() : "";
    if (storeId !== null && !shops.some(shop => shop.id === storeId && shop.marketplace === "wildberries") ||
        article.length > 160 || text.length < 2 || text.length > 4000)
      throw Error("Укажите доступный магазин, артикул до 160 символов и текст от 2 до 4000 символов.");
    const key = String(storeId) + "/" + article.toLocaleLowerCase("ru-RU");
    if (keys.has(key)) throw Error("Правила для одного магазина и артикула повторяются.");
    keys.add(key);
    rules.push({ storeId, article, text });
  }
  if (data.enabled && !rules.length) throw Error("Добавьте хотя бы один шаблон.");
  const { rows: [saved] } = await pool.query<Settings>(`
    INSERT INTO wb_review_reply_settings(company_id,enabled_at,rules)
    VALUES($1,CASE WHEN $2 THEN now() END,$3)
    ON CONFLICT(company_id) DO UPDATE SET rules=EXCLUDED.rules,enabled_at=
      CASE WHEN $2 THEN COALESCE(wb_review_reply_settings.enabled_at,now()) END
    RETURNING enabled_at AS "enabledAt",rules
  `, [company, data.enabled, JSON.stringify(rules)]);
  return saved;
}

async function maybeReply(connection: MarketplaceConnection) {
  const settings = await readWbReviewReplySettings(connection.companyId);
  if (!settings.enabledAt) return;
  const page = await sharedDataset<Awaited<ReturnType<typeof loadInbox>>>(connection, "wb-inbox", { inboxTab: "feedbacks", answered: false, page: 0 });
  const candidates = (page.items ?? []).flatMap(review => {
    if (!(Date.parse(review.date) >= settings.enabledAt!.getTime())) return [];
    const text = replyForReview(settings.rules, connection.id, review);
    return text ? [{ id: review.id, text }] : [];
  });
  if (!candidates.length) return;
  const { rows } = await pool.query<{ review_id: string }>(
    "SELECT review_id FROM wb_review_reply_attempts WHERE connection_id=$1 AND review_id=ANY($2::text[])", [connection.id, candidates.map(review => review.id)],
  );
  const attempted = new Set(rows.map(row => row.review_id));
  const review = candidates.filter(item => !attempted.has(item.id)).at(-1);
  if (!review) return;
  const command = wbReply("feedbacks", review.id, review.text, false);
  const onLimit = await reserveMarketplaceRequest(connection, command.url);
  const claimed = await pool.query(`
    INSERT INTO wb_review_reply_attempts(connection_id,review_id,status)
    SELECT $1,$2,'checking' FROM wb_review_reply_settings
    WHERE company_id=$3 AND enabled_at=$4 AND rules=$5
    ON CONFLICT DO NOTHING
  `, [connection.id, review.id, connection.companyId, settings.enabledAt, JSON.stringify(settings.rules)]);
  if (!claimed.rowCount) return;
  let status = "check";
  try {
    const { apiKey } = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
    const response = await fetch(command.url, { method: command.method, body: command.body,
      headers: { Authorization: apiKey, "Content-Type": "application/json" }, redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (response.status === 429 || response.headers.get('X-Ratelimit-Remaining') === '0') await onLimit(response.headers);
    if (response.status === 429) {
      await pool.query("DELETE FROM wb_review_reply_attempts WHERE connection_id=$1 AND review_id=$2", [connection.id, review.id]);
      return;
    }
    status = response.status === 204 ? "sent" : response.status >= 400 && response.status < 500 ? "rejected" : "check";
  } finally {
    await pool.query("UPDATE wb_review_reply_attempts SET status=$3 WHERE connection_id=$1 AND review_id=$2", [connection.id, review.id, status]);
  }
}

export function startWbReviewReplies() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { rows } = await pool.query<{ id: number }>(`
        SELECT c.id FROM marketplace_connections c JOIN wb_review_reply_settings s ON s.company_id=c.company_id
        WHERE c.marketplace='wildberries' AND c.paused_at IS NULL AND s.enabled_at IS NOT NULL
      `);
      for (const { id } of rows) {
        const [connection] = await db.select().from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.id, id));
        if (connection && !connection.pausedAt) await maybeReply(connection).catch(error => {
          if (!(error instanceof SyncDeferred)) logger.warn({ connectionId: id }, "WB review reply requires a check");
        });
      }
    } catch { logger.warn("Unable to match WB review reply rules"); }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
