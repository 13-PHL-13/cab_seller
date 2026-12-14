import { db, marketplaceConnectionsTable, pool, type MarketplaceConnection } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { decryptCredentials } from './marketplace-credentials';
import { replyForReview, type ReplyRule } from './marketplace-inbox';
import { ozonReviewAccessParams, reserveMarketplaceRequest, sharedDataset } from './marketplace-sync';
import { ozonInboxReplyId, ozonReviewEntriesVersion, loadOzonInboxEntries, ozonReviewCommentsUrl, parseOzonReviewComments,
  prepareOzonInboxReply, prepareOzonReviewComments } from './ozon-inbox';
import { loadOzonInboxCounter } from './ozon-subscription';
import { SyncDeferred, SyncRejected } from './sync-context';
import { logger } from './logger';

type Credentials = { clientId: string; apiKey: string };
type Settings = { enabledAt: Date | null; rules: ReplyRule[] };
type Entries = Awaited<ReturnType<typeof loadOzonInboxEntries>>;
type Review = Entries['items'][number];
const reviewLimit = 3000;

export class OzonReviewError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function ensureOzonReviewReplySchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ozon_review_reply_settings (
      company_id uuid PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
      enabled_at timestamptz, rules jsonb NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS ozon_review_reply_attempts (
      connection_id integer NOT NULL REFERENCES marketplace_connections(id) ON DELETE CASCADE,
      review_id text NOT NULL, status text NOT NULL, comment_id text, created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(connection_id,review_id)
    );
  `);
}

export async function readOzonReviewReplySettings(company: string): Promise<Settings> {
  const { rows: [saved] } = await pool.query<Settings>(`
    SELECT enabled_at AS "enabledAt",rules FROM ozon_review_reply_settings WHERE company_id=$1
  `, [company]);
  return saved ?? { enabledAt: null, rules: [] };
}

export async function writeOzonReviewReplySettings(company: string, stores: number[], raw: unknown) {
  const data = raw as { rules?: unknown; enabled?: unknown } | undefined;
  if (!data || typeof data.enabled !== 'boolean' || !Array.isArray(data.rules) || data.rules.length > 100) {
    throw new OzonReviewError(400, 'Проверьте настройки автоответов.');
  }
  const keys = new Set<string>();
  const rules: ReplyRule[] = [];
  for (const entry of data.rules) {
    const storeId = entry?.storeId;
    const article = typeof entry?.article === 'string' ? entry.article.trim() : '';
    const text = typeof entry?.text === 'string' ? entry.text.trim() : '';
    if ((storeId !== null && !stores.includes(storeId)) || article.length > 160 ||
        text.length < 2 || [...text.replaceAll('{имя}', 'Дорогой клиент')].length > reviewLimit) {
      throw new OzonReviewError(400, 'Выберите доступный магазин Ozon, артикул до 160 символов и ответ от 2 до 3000 символов.');
    }
    const key = String(storeId) + '/' + article.toLocaleLowerCase('ru-RU');
    if (keys.has(key)) throw new OzonReviewError(400, 'Правила для одного магазина и артикула повторяются.');
    keys.add(key);
    rules.push({ storeId, article, text });
  }
  if (data.enabled && (!rules.length || !stores.length)) {
    throw new OzonReviewError(409, 'Добавьте шаблон и подключите магазин с доступом к отзывам Ozon.');
  }
  const { rows: [saved] } = await pool.query<Settings>(`
    INSERT INTO ozon_review_reply_settings(company_id,enabled_at,rules)
    VALUES($1,CASE WHEN $2 THEN date_trunc('milliseconds',now()) END,$3)
    ON CONFLICT(company_id) DO UPDATE SET rules=EXCLUDED.rules,enabled_at=
      CASE WHEN $2 THEN COALESCE(ozon_review_reply_settings.enabled_at,EXCLUDED.enabled_at) END
    RETURNING enabled_at AS "enabledAt",rules
  `, [company, data.enabled, JSON.stringify(rules)]);
  return saved;
}

export function ozonReviewAccess(connection: MarketplaceConnection) {
  return sharedDataset<Awaited<ReturnType<typeof loadOzonInboxCounter>>>(
    connection, 'ozon-inbox-access', ozonReviewAccessParams,
  );
}

export async function canSendOzonReviewReplies(connection: MarketplaceConnection) {
  const page = await sharedDataset<Entries>(connection, 'ozon-inbox-entries',
    { inboxTab: 'reviews', inboxCursor: '', sourceVersion: ozonReviewEntriesVersion });
  return !page.sync.stale && page.canReply;
}

export async function pendingOzonReviewReplies(connection: MarketplaceConnection, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const { rows } = await pool.query<{ review_id: string }>(`
    SELECT review_id FROM ozon_review_reply_attempts
    WHERE connection_id=$1 AND review_id=ANY($2::text[]) AND status IN ('sent','checking','check')
  `, [connection.id, ids]);
  return new Set(rows.map(row => row.review_id));
}

export async function ozonReviewProducts(connection: MarketplaceConnection, items: readonly { sku: string }[]) {
  const ids = [...new Set(items.map(item => item.sku).filter(Boolean))];
  if (!ids.length) return new Map<string, { article: string; title: string; image: string | null }>();
  const { rows } = await pool.query<{ sku: string; article: string; title: string; image: string | null }>(`
    SELECT DISTINCT ON(external_id) external_id AS sku, seller_sku AS article, item->>'productName' AS title,
      item->'images'->>0 AS image FROM marketplace_product_links
    WHERE connection_id=$1 AND external_id=ANY($2::text[]) ORDER BY external_id, updated_at DESC
  `, [connection.id, ids]);
  return new Map(rows.map(row => [row.sku, row]));
}

export async function readOzonReviewComments(connection: MarketplaceConnection, credentials: Credentials, id: string) {
  const onLimit = await reserveMarketplaceRequest(connection, ozonReviewCommentsUrl);
  const response = await fetch(ozonReviewCommentsUrl, prepareOzonReviewComments(credentials, id));
  if (response.status === 429 || response.headers.get('Ratelimit-Remaining') === '0') await onLimit(response.headers);
  if (!response.ok) throw new OzonReviewError(response.status < 500 ? response.status : 502,
    'Не удалось проверить ответы на отзыв в Ozon (HTTP ' + response.status + ').');
  const comments = parseOzonReviewComments(await response.json());
  const published = comments.filter(comment => comment.seller && comment.published && !comment.rejected).map(comment => comment.id);
  const rejected = comments.filter(comment => comment.seller && comment.rejected).map(comment => comment.id);
  if (published.length || rejected.length) await pool.query(`
    UPDATE ozon_review_reply_attempts SET status=CASE WHEN comment_id=ANY($3::text[]) THEN 'published' ELSE 'rejected' END
    WHERE connection_id=$1 AND review_id=$2 AND status='sent' AND (comment_id=ANY($3::text[]) OR comment_id=ANY($4::text[]))
  `, [connection.id, id, published, rejected]);
  return comments;
}

export async function sendOzonReviewReply(connection: MarketplaceConnection, review: Review, message: string, settings?: Settings) {
  const credentials = decryptCredentials<Credentials>(connection.credentialsCiphertext);
  const command = prepareOzonInboxReply(credentials, 'reviews', review, message, true)!;
  const onLimit = await reserveMarketplaceRequest(connection, command.url);
  const claimed = await pool.query(`
    INSERT INTO ozon_review_reply_attempts(connection_id,review_id,status)
    SELECT $1,$2,'checking'
    WHERE $3::timestamptz IS NULL OR EXISTS (
      SELECT 1 FROM ozon_review_reply_settings WHERE company_id=$4 AND enabled_at=$3 AND rules=$5
    )
    ON CONFLICT(connection_id,review_id) DO UPDATE SET status='checking',comment_id=NULL,created_at=now()
    WHERE $3::timestamptz IS NULL AND ozon_review_reply_attempts.status='rejected'
  `, [connection.id, review.id, settings?.enabledAt ?? null, connection.companyId, JSON.stringify(settings?.rules ?? [])]);
  if (!claimed.rowCount) throw new OzonReviewError(409, 'Ответ уже отправлен или идёт проверка отправки. Проверьте комментарии к отзыву.');
  let status = 'check';
  let commentId: string | null = null;
  try {
    const response = await fetch(command.url, command.init);
    if (response.status === 429 || response.headers.get('Ratelimit-Remaining') === '0') await onLimit(response.headers);
    if (response.status === 429) {
      status = 'retry';
      throw new OzonReviewError(429, 'Ozon ограничил запросы. Повторите позже.');
    }
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 409) {
      status = settings ? 'rejected' : 'retry';
      throw new OzonReviewError(422, 'Ozon отклонил ответ (HTTP ' + response.status + '). Проверьте подписку и права ключа.');
    }
    const acknowledgement = response.ok ? await response.json().catch(() => null) : null;
    commentId = ozonInboxReplyId(acknowledgement, 'comment_id');
    if (!commentId) {
      throw new OzonReviewError(502, 'Ozon не подтвердил отправку. Проверьте комментарии, прежде чем отправлять ответ повторно.');
    }
    status = 'sent';
  } finally {
    if (status === 'retry') await pool.query(
      'DELETE FROM ozon_review_reply_attempts WHERE connection_id=$1 AND review_id=$2', [connection.id, review.id]);
    else await pool.query(
      'UPDATE ozon_review_reply_attempts SET status=$3,comment_id=$4 WHERE connection_id=$1 AND review_id=$2',
      [connection.id, review.id, status, commentId]);
  }
}

async function maybeReply(connection: MarketplaceConnection, pages: Map<number, { enabledAt: string; cursor: string }>) {
  const settings = await readOzonReviewReplySettings(connection.companyId);
  if (!settings.enabledAt || !settings.rules.some(rule => rule.storeId === null || rule.storeId === connection.id)) return;
  const enabledAt = settings.enabledAt.toISOString();
  const saved = pages.get(connection.id);
  const cursor = saved?.enabledAt === enabledAt ? saved.cursor : '';
  const page = await sharedDataset<Entries>(connection, 'ozon-inbox-entries',
    { inboxTab: 'reviews', inboxCursor: cursor, oldest: true, reviewFrom: enabledAt, sourceVersion: ozonReviewEntriesVersion });
  if (page.sync.stale || !page.canReply) return;
  const candidates = page.items.filter(item => item.rating === 5 && item.hasContent === true && item.comments === 0 &&
    (item.reviewStatus === 'NEW' || item.reviewStatus === 'VIEWED') && Date.parse(item.date) >= settings.enabledAt!.getTime());
  const { rows } = candidates.length ? await pool.query<{ review_id: string }>(
    'SELECT review_id FROM ozon_review_reply_attempts WHERE connection_id=$1 AND review_id=ANY($2::text[])',
    [connection.id, candidates.map(item => item.id)]) : { rows: [] };
  const sent = new Set(rows.map(row => row.review_id));
  const products = await ozonReviewProducts(connection, candidates);
  const credentials = decryptCredentials<Credentials>(connection.credentialsCiphertext);
  for (const review of candidates) {
    if (sent.has(review.id)) continue;
    const message = replyForReview(settings.rules, connection.id,
      { article: products.get(review.sku)?.article ?? '', rating: review.rating, answer: '' });
    if (!message || (await readOzonReviewComments(connection, credentials, review.id)).length > 0) continue;
    await sendOzonReviewReply(connection, review, message, settings);
    return;
  }
  pages.set(connection.id, { enabledAt, cursor: page.next ?? '' });
}

export function startOzonReviewReplies() {
  let running = false;
  const pages = new Map<number, { enabledAt: string; cursor: string }>();
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { rows } = await pool.query<{ id: number }>(`
        SELECT c.id FROM marketplace_connections c JOIN ozon_review_reply_settings s ON s.company_id=c.company_id
        WHERE c.marketplace='ozon' AND c.paused_at IS NULL AND s.enabled_at IS NOT NULL
      `);
      for (const id of pages.keys()) if (!rows.some(row => row.id === id)) pages.delete(id);
      for (const { id } of rows) {
        const [connection] = await db.select().from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.id, id));
        if (!connection || connection.pausedAt) continue;
        await maybeReply(connection, pages).catch(error => {
          if (!(error instanceof SyncDeferred) && !((error instanceof OzonReviewError || error instanceof SyncRejected) && [401, 402, 403, 409, 429].includes(error.status))) {
            logger.warn({ connectionId: id }, 'Ozon review reply requires a check');
          }
        });
      }
    } catch { logger.warn('Unable to match Ozon review reply rules'); }
    finally { running = false; }
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
