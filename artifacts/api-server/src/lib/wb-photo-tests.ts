import { db, marketplaceConnectionsTable, pool, type MarketplaceConnection } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { decryptCredentials } from './marketplace-credentials';
import { reserveMarketplaceRequest } from './marketplace-sync';
import { SyncDeferred } from './sync-context';
import { logger } from './logger';

import { photoHash, photoPlan, photoType, PHOTO_BYTES, summarizePhotoSamples, verifiedPhotoSample, type Photo, type Variant, type FlatStat } from './wb-photo-plan';

type PhotoRow = {
  id: string; connection_id: number; nm_id: string; sku: string; campaign_id: string;
  state: string; variant: Photo | null; target: Photo | null; start_day: string;
  verified_at: Date | null; stable_since: Date | null; attempt_at: Date | null; attempt_confirmed: boolean | null;
  stop_requested: boolean; requested_photo: Photo | null; before_hash: string | null; original_hash: string | null;
  gallery: string | null; original: Buffer | null; image_a: Buffer; image_b: Buffer;
  samples: Record<string, Variant>;
};

const minute = 60_000;
const listUrl = 'https://content-api.wildberries.ru/content/v2/get/cards/list';
const uploadUrl = 'https://content-api.wildberries.ru/content/v3/media/file';
const statsUrl = 'https://advert-api.wildberries.ru/api/advert/v4/fullstats';

class PhotoTestNeedsReview extends Error {}

async function provider(connection: MarketplaceConnection, url: string, init: RequestInit, beforeSend?: () => Promise<void>) {
  const onLimit = await reserveMarketplaceRequest(connection, url);
  const { apiKey } = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
  await beforeSend?.();
  const response = await fetch(url, {
    ...init, headers: { ...init.headers, Authorization: apiKey }, redirect: 'error', signal: AbortSignal.timeout(25_000),
  });
  if (response.status === 429) throw new SyncDeferred(await onLimit(response.headers));
  if (response.status >= 500) throw new Error('ВБ временно недоступен.');
  if (!response.ok) throw new PhotoTestNeedsReview('ВБ отклонил запрос (HTTP ' + response.status + '). Проверьте права ключа и карточку.');
  return response;
}

async function downloadWbPhoto(link: string) {
  const url = new URL(link);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !/^basket-\d+\.(?:wbbasket|wb)\.ru$/.test(url.hostname)) {
    throw new PhotoTestNeedsReview('ВБ вернул неподдерживаемый адрес главного фото.');
  }
  url.searchParams.set('navigator_check', String(Date.now()));
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(25_000), cache: 'no-store' });
  if (!response.ok || !response.body) throw new Error('Главное фото с витрины ВБ пока недоступно.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > PHOTO_BYTES) throw new PhotoTestNeedsReview('Исходное фото ВБ больше 10 МБ.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = Buffer.concat(chunks);
  if (!photoType(bytes)) throw new PhotoTestNeedsReview('Формат исходного фото ВБ не поддерживается.');
  return bytes;
}

async function currentMedia(connection: MarketplaceConnection, job: PhotoRow) {
  const response = await provider(connection, listUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { cursor: { limit: 100 }, filter: { textSearch: job.nm_id, withPhoto: -1 } } }),
  });
  type Card = { nmID?: number; vendorCode?: string; photos?: { big?: string; c246x328?: string }[]; video?: string };
  const payload = await response.json() as { cards?: Card[] };
  const card = payload.cards?.find(item => String(item.nmID) === job.nm_id && item.vendorCode === job.sku);
  const link = card?.photos?.[0]?.big;
  if (!link) throw new PhotoTestNeedsReview('ВБ не подтвердил карточку и её исходное фото.');
  const bytes = await downloadWbPhoto(link);
  return { bytes, hash: photoHash(bytes), gallery: photoHash(Buffer.from(JSON.stringify([card.video ?? '', card.photos?.slice(1)]))) };
}

async function sendPhoto(connection: MarketplaceConnection, job: PhotoRow, target: Photo, beforeSend: () => Promise<void>) {
  const bytes = target === 'original' ? job.original : target === 'a' ? job.image_a : job.image_b;
  const type = bytes && photoType(bytes);
  if (!bytes || !type) throw new PhotoTestNeedsReview('Файл для замены недоступен.');
  const form = new FormData();
  form.append('uploadfile', new Blob([new Uint8Array(bytes)], { type }), 'photo.' + (type === 'image/jpeg' ? 'jpg' : type.slice(6)));
  const response = await provider(connection, uploadUrl, {
    method: 'POST', headers: { 'X-Nm-Id': job.nm_id, 'X-Photo-Number': '1' }, body: form,
  }, beforeSend);
  const result = await response.json() as { error?: boolean };
  if (result.error === true) throw new PhotoTestNeedsReview('ВБ не принял фото. Проверьте размер и формат файла.');
  if (result.error !== false) throw new Error('ВБ не подтвердил приём фото.');
}

async function reportTest(connection: MarketplaceConnection, job: PhotoRow) {
  const dates = Object.keys(job.samples).sort();
  let stats: FlatStat[] = [];
  if (dates.length) {
    const query = new URLSearchParams({ advertIds: job.campaign_id, beginDate: dates[0]!, endDate: dates.at(-1)! });
    const response = await provider(connection, statsUrl + '?' + query, { method: 'GET' });
    if (response.status !== 204) {
      const reply = await response.json() as { rows?: FlatStat[] };
      if (!Array.isArray(reply.rows)) throw new Error('ВБ пока не вернул статистику.');
      stats = reply.rows;
    }
  }
  const report = summarizePhotoSamples(job.samples, stats, job.nm_id, job.campaign_id);
  await pool.query("UPDATE wb_photo_tests SET state='done',report=$2,detail=NULL WHERE id=$1", [job.id, JSON.stringify(report)]);
}

async function checkPhoto(connection: MarketplaceConnection, job: PhotoRow) {
  const now = Date.now();
  if (job.state === 'report') { await reportTest(connection, job); return; }
  if (!job.original && job.stop_requested) {
    await pool.query("UPDATE wb_photo_tests SET state='done',detail='Тест остановлен до замены фото.' WHERE id=$1", [job.id]);
    return;
  }
  const current = await currentMedia(connection, job);
  if (!job.original) {
    await pool.query(`
      UPDATE wb_photo_tests SET state='running',original=$2,original_hash=$3,before_hash=$3,gallery=$4,variant='original',next_at=now()
      WHERE id=$1
    `, [job.id, current.bytes, current.hash, current.gallery]);
    return;
  }
  if (current.gallery !== job.gallery) throw new PhotoTestNeedsReview('Галерея карточки изменилась. Проверьте её перед восстановлением фото.');
  if (job.target) {
    if (job.attempt_confirmed && current.hash !== job.before_hash) {
      const finished = job.state === 'applying', restored = job.target === 'original';
      await pool.query(`
        UPDATE wb_photo_tests SET state=$2,variant=target,target=NULL,attempt_at=NULL,attempt_confirmed=NULL,
          before_hash=$3,stable_since=now(),verified_at=now(),next_at=now()+$4*interval '1 minute',detail=$5 WHERE id=$1
      `, [job.id, finished ? 'done' : restored ? 'report' : 'running', current.hash, restored && !finished ? 24 * 60 : 20,
        finished ? job.target === 'original' ? 'Исходное фото возвращено.' : 'Выбранное фото опубликовано.' : null]);
      return;
    }
    if (job.attempt_at && now - job.attempt_at.getTime() <= 60 * minute) {
      await pool.query("UPDATE wb_photo_tests SET next_at=now()+interval '15 minutes' WHERE id=$1", [job.id]);
      return;
    }
    throw new PhotoTestNeedsReview('ВБ не подтвердил замену фото. Откройте карточку и сверьте её с резервной копией.');
  }
  if (current.hash !== job.before_hash) throw new PhotoTestNeedsReview('Главное фото изменилось вне теста. Проверьте карточку ВБ.');
  const plan = photoPlan(job.start_day, now);
  const target = job.requested_photo ?? (job.stop_requested ? 'original' : plan.target);
  const sample = verifiedPhotoSample(job.start_day, now, job.variant, job.stable_since, job.verified_at);
  if (sample) await pool.query('UPDATE wb_photo_tests SET samples=samples || $2::jsonb WHERE id=$1',
    [job.id, JSON.stringify({ [sample.date]: sample.variant })]);
  if (target === 'original' && (job.variant === 'original' || current.hash === job.original_hash)) {
    await pool.query("UPDATE wb_photo_tests SET state=$2,variant='original',next_at=now()+interval '1 day' WHERE id=$1",
      [job.id, job.state === 'applying' ? 'done' : 'report']);
    return;
  }
  if (target && target !== 'original' && photoHash(target === 'a' ? job.image_a : job.image_b) === current.hash) {
    await pool.query(`
      UPDATE wb_photo_tests SET state=$2,variant=$3,
        stable_since=CASE WHEN variant=$3 AND verified_at>now()-interval '3 hours' THEN stable_since ELSE now() END,
        verified_at=now(),next_at=now()+interval '1 hour',detail=NULL WHERE id=$1
    `, [job.id, job.state === 'applying' ? 'done' : 'running', target]);
    return;
  }
  if (!target || target === job.variant) {
    await pool.query(`
      UPDATE wb_photo_tests SET stable_since=CASE WHEN verified_at > now()-interval '3 hours' THEN stable_since ELSE now() END,
        verified_at=now(),next_at=now()+interval '1 hour',detail=NULL WHERE id=$1
    `, [job.id]);
    return;
  }
  try {
    await sendPhoto(connection, job, target, async () => {
      const result = await pool.query(`
        UPDATE wb_photo_tests SET target=$2,attempt_at=now(),attempt_confirmed=false,detail='Проверяем обновление на ВБ.'
        WHERE id=$1 AND target IS NULL AND (NOT stop_requested OR $2='original' OR state='applying')
      `, [job.id, target]);
      if (!result.rowCount) throw new SyncDeferred(Date.now() + minute);
    });
    await pool.query("UPDATE wb_photo_tests SET attempt_confirmed=true,next_at=now()+interval '15 minutes' WHERE id=$1", [job.id]);
  } catch (error) {
    // An explicit throttle response means the upload was rejected before processing.
    if (error instanceof SyncDeferred) await pool.query(
      'UPDATE wb_photo_tests SET target=NULL,attempt_at=NULL,attempt_confirmed=NULL WHERE id=$1', [job.id]);
    throw error;
  }
}

export function startWbPhotoTests() {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      const { rows } = await pool.query<PhotoRow>(`
        UPDATE wb_photo_tests SET lease_until=now()+interval '3 minutes'
        WHERE id IN (SELECT id FROM wb_photo_tests WHERE state IN ('queued','running','restoring','report','applying')
          AND next_at<=now() AND (lease_until IS NULL OR lease_until<now())
          ORDER BY next_at LIMIT 2 FOR UPDATE SKIP LOCKED)
        RETURNING *
      `);
      for (const job of rows) {
        try {
          const [connection] = await db.select().from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.id, job.connection_id));
          if (connection) await checkPhoto(connection, job);
        } catch (error) {
          const state = error instanceof PhotoTestNeedsReview ? job.state === 'report' ? 'done' : 'review' : job.state;
          const wait = error instanceof SyncDeferred ? new Date(error.retryAt) : new Date(Date.now() + (job.state === 'report' ? 120 : 10) * minute);
          const detail = error instanceof PhotoTestNeedsReview ? error.message : error instanceof SyncDeferred
            ? 'Ожидаем доступ к API ВБ.' : job.state === 'report' ? 'Статистика ВБ ещё загружается.' : 'Не удалось проверить фото ВБ. Повторим проверку.';
          await pool.query('UPDATE wb_photo_tests SET state=$2,next_at=$3,detail=$4 WHERE id=$1', [job.id, state, wait, detail]);
        } finally {
          await pool.query('UPDATE wb_photo_tests SET lease_until=NULL WHERE id=$1', [job.id]);
        }
      }
    } catch {
      logger.warn('WB photo tests worker failed');
    } finally {
      busy = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), minute);
  timer.unref();
  return () => clearInterval(timer);
}
