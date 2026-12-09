import { db, marketplaceConnectionsTable, pool, type MarketplaceConnection } from '@workspace/db';
import { eq } from 'drizzle-orm';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from 'express';
import { decryptCredentials } from './marketplace-credentials';
import { reserveMarketplaceRequest, sharedDataset, sharedPlatformStock } from './marketplace-sync';
import { orderUnitsByDay, type OrderLine, type OrderSource } from './marketplace-orders';
import { platformStockAmounts } from './marketplace-inventory';
import { SyncDeferred } from './sync-context';
import { logger } from './logger';
import { performanceHeaders } from './marketplace-promotion';
import { ozonPhotoGallery, ozonPhotoImport, ozonPhotoStat, selectOzonPhotoCard } from './ozon-photo-contract';
import type { OzonStoreCredentials } from './ozon-performance';

import { ozonSourcePhoto, photoHash, photoPlan, photoRotation, timedPhotoSlot, photoStockCoverage, photoTestDay, photoType, PHOTO_BYTES, stockSupportedPhotoDays, summarizePhotoOrders, summarizePhotoSamples, verifiedPhotoSample,
  type Photo, type Variant, type FlatStat, type PhotoCoverage, type PhotoStockObservation } from './wb-photo-plan';

type PhotoRow = {
  id: string; connection_id: number; nm_id: string; sku: string; campaign_id: string | null;
  state: string; variant: Photo | null; target: Photo | null; start_day: string;
  verified_at: Date | null; stable_since: Date | null; attempt_at: Date | null; attempt_confirmed: boolean | null;
  stop_requested: boolean; requested_photo: Photo | null; before_hash: string | null; original_hash: string | null;
  gallery: string | null; original: Buffer | null; image_a: Buffer; image_b: Buffer;
  samples: Record<string, Variant>;
  hourly_coverage: PhotoCoverage;
  stock_observation: PhotoStockObservation | null;
  ozon_sku: string | null;
  ozon_stats: Record<string, FlatStat>;
  ozon_import_task: string | null;
  interval_minutes: number | null;
  rotation_at: Date | null;
  rotation_started_at: Date | null;
  duration_days: number;
};

const minute = 60_000;
const listUrl = 'https://content-api.wildberries.ru/content/v2/get/cards/list';
const uploadUrl = 'https://content-api.wildberries.ru/content/v3/media/file';
const statsUrl = 'https://advert-api.wildberries.ru/api/advert/v4/fullstats';

export class PhotoTestNeedsReview extends Error {}
export class PhotoSourceUnavailable extends Error {}

function photoSignature(id: string, photo: string, expires: number) {
  const secret = process.env.SESSION_SECRET;
  return secret && createHmac('sha256', secret).update(['ozon-photo', id, photo, expires].join(':')).digest('hex');
}

function ozonPhotoOrigin() {
  const origin = new URL(process.env.APP_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? 'http://localhost');
  if (origin.protocol !== 'https:' || !process.env.SESSION_SECRET) {
    throw new PhotoTestNeedsReview('Для загрузки фото Ozon нужен публичный HTTPS-адрес Навигатора.');
  }
  return origin.origin;
}

export function ozonPhotoDeliveryAvailable() {
  try { return Boolean(ozonPhotoOrigin()); } catch { return false; }
}

function photoDeliveryUrl(id: string, photo: Photo, type: string) {
  const suffix = type === 'image/jpeg' ? 'jpg' : 'png';
  const expires = Date.now() + 12 * 60 * minute;
  const url = new URL(`/api/ozon-photo-delivery/${id}/${photo}.${suffix}`, ozonPhotoOrigin());
  url.search = new URLSearchParams({ expires: String(expires), signature: photoSignature(id, photo, expires)! }).toString();
  return url.toString();
}

export async function deliverOzonPhoto(req: Request, res: Response) {
  const id = String(req.params.id), file = String(req.params.file);
  const match = /^(a|b|original)\.(jpg|png)$/.exec(file);
  const expires = Number(req.query.expires);
  const supplied = typeof req.query.signature === 'string' ? req.query.signature : '';
  if (!match || !/^[a-f0-9-]{36}$/.test(id) || !Number.isSafeInteger(expires) || expires <= Date.now() || !/^[a-f0-9]{64}$/.test(supplied)) {
    res.sendStatus(404); return;
  }
  const expected = photoSignature(id, match[1]!, expires);
  if (!expected || !timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'))) { res.sendStatus(404); return; }
  const column = match[1] === 'original' ? 'original' : match[1] === 'a' ? 'image_a' : 'image_b';
  const { rows: [row] } = await pool.query<{ bytes: Buffer | null }>(
    'SELECT ' + column + ' AS bytes FROM wb_photo_tests WHERE id=$1 AND ozon_sku IS NOT NULL', [id]);
  const type = row?.bytes && photoType(row.bytes);
  if (type !== (match[2] === 'jpg' ? 'image/jpeg' : 'image/png')) { res.sendStatus(404); return; }
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.type(type).send(row.bytes);
}

async function ozonPhotoPost<T>(connection: MarketplaceConnection, path: string, body: object, performance = false, beforeSend?: () => Promise<void>) {
  const credentials = decryptCredentials<OzonStoreCredentials>(connection.credentialsCiphertext);
  const url = (performance ? 'https://api-performance.ozon.ru' : 'https://api-seller.ozon.ru') + path;
  const headers = performance ? await performanceHeaders(credentials) : { 'Client-Id': credentials.clientId ?? '', 'Api-Key': credentials.apiKey };
  const onLimit = await reserveMarketplaceRequest(connection, url);
  await beforeSend?.();
  const response = await fetch(url, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(25_000),
  });
  if (response.status === 429) throw new SyncDeferred(await onLimit(response.headers), 'provider');
  if (response.status === 408 || response.status >= 500) throw new Error('API Ozon временно недоступен.');
  if (!response.ok) throw new PhotoTestNeedsReview('Ozon отклонил запрос фото или статистики (HTTP ' + response.status + '). Проверьте права ключей и карточку.');
  return await response.json() as T;
}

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

async function downloadPhoto(link: string, ozon = false) {
  const url = new URL(link);
  const allowed = ozon ? /^(?:cdn\d*|ir(?:-\d+)?)\.ozone\.ru$/ : /^basket-\d+\.(?:wbbasket|wb)\.ru$/;
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !allowed.test(url.hostname)) {
    throw new PhotoTestNeedsReview('Площадка вернула неподдерживаемый адрес главного фото.');
  }
  if (!ozon) url.searchParams.set('navigator_check', String(Date.now()));
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12_000), cache: 'no-store',
    headers: ozon ? { Accept: 'image/png,image/jpeg,image/webp;q=0.5' } : undefined });
  if (!response.ok || !response.body) throw new Error('Главное фото с витрины пока недоступно.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > PHOTO_BYTES) throw new PhotoTestNeedsReview('Исходное фото больше 10 МБ.');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = Buffer.concat(chunks);
  if (!photoType(bytes)) throw new PhotoTestNeedsReview('Формат исходного фото не поддерживается.');
  return bytes;
}

type CurrentMedia = { bytes: Buffer; hash: string; gallery: string; photos?: string[]; color?: string };

async function currentMedia(connection: MarketplaceConnection, job: Pick<PhotoRow, 'nm_id' | 'sku' | 'original'>): Promise<CurrentMedia> {
  if (connection.marketplace === 'ozon') {
    const payload = await ozonPhotoPost<Parameters<typeof selectOzonPhotoCard>[0]>(
      connection, '/v3/product/info/list', { product_id: [job.nm_id] }).catch(error => {
        if (error instanceof SyncDeferred || error instanceof PhotoTestNeedsReview) throw error;
        throw new PhotoSourceUnavailable('Ozon Seller API пока не вернул данные карточки.');
      });
    const card = selectOzonPhotoCard(payload, job.nm_id, job.sku);
    const gallery = card && ozonPhotoGallery(card);
    if (!gallery) {
      throw new PhotoTestNeedsReview('Ozon не подтвердил карточку и состав её галереи.');
    }
    const { primary, photos, color } = gallery;
    const source = await downloadPhoto(primary, true).catch(error => {
      if (error instanceof PhotoTestNeedsReview) throw error;
      throw new PhotoSourceUnavailable('Сервер изображений Ozon пока не вернул главное фото.');
    });
    const bytes = await ozonSourcePhoto(source);
    if (!bytes) throw new PhotoTestNeedsReview('Исходное фото Ozon больше 10 МБ после подготовки резервной копии.');
    return { bytes, hash: photoHash(bytes), gallery: photoHash(Buffer.from(JSON.stringify([color ?? '', photos]))), photos, color };
  }
  const response = await provider(connection, listUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings: { cursor: { limit: 100 }, filter: { textSearch: job.nm_id, withPhoto: -1 } } }),
  });
  type Card = { nmID?: number; vendorCode?: string; photos?: { big?: string; c246x328?: string }[]; video?: string };
  const payload = await response.json() as { cards?: Card[] };
  const card = payload.cards?.find(item => String(item.nmID) === job.nm_id && item.vendorCode === job.sku);
  const link = card?.photos?.[0]?.big;
  if (!link) throw new PhotoTestNeedsReview('ВБ не подтвердил карточку и её исходное фото.');
  const bytes = await downloadPhoto(link);
  return { bytes, hash: photoHash(bytes), gallery: photoHash(Buffer.from(JSON.stringify([card.video ?? '', card.photos?.slice(1)]))) };
}

export async function loadPhotoTestPrimary(connection: MarketplaceConnection, productId: string, sellerSku: string) {
  return currentMedia(connection, { nm_id: productId, sku: sellerSku, original: null });
}

async function sendPhoto(connection: MarketplaceConnection, job: PhotoRow, target: Photo, current: CurrentMedia, beforeSend: () => Promise<void>): Promise<string | null> {
  const bytes = target === 'original' ? job.original : target === 'a' ? job.image_a : job.image_b;
  const type = bytes && photoType(bytes);
  if (!bytes || !type) throw new PhotoTestNeedsReview('Файл для замены недоступен.');
  if (connection.marketplace === 'ozon') {
    if (!current.photos || type === 'image/webp') throw new PhotoTestNeedsReview('Ozon принимает для теста фотографии JPG и PNG.');
    const primary = photoDeliveryUrl(job.id, target, type);
    const result = await ozonPhotoPost<{ task_id?: number }>(connection, '/v2/product/pictures/import',
      ozonPhotoImport(job.sku, primary, current.photos, current.color), false, beforeSend);
    if (!Number.isSafeInteger(result.task_id) || !result.task_id || result.task_id < 1) throw new Error('Ozon не вернул номер задачи импорта.');
    return String(result.task_id);
  }
  const form = new FormData();
  form.append('uploadfile', new Blob([new Uint8Array(bytes)], { type }), 'photo.' + (type === 'image/jpeg' ? 'jpg' : type.slice(6)));
  const response = await provider(connection, uploadUrl, {
    method: 'POST', headers: { 'X-Nm-Id': job.nm_id, 'X-Photo-Number': '1' }, body: form,
  }, beforeSend);
  const result = await response.json() as { error?: boolean };
  if (result.error === true) throw new PhotoTestNeedsReview('ВБ не принял фото. Проверьте размер и формат файла.');
  if (result.error !== false) throw new Error('ВБ не подтвердил приём фото.');
  return null;
}

async function ozonImportFinished(connection: MarketplaceConnection, job: PhotoRow) {
  if (!job.ozon_import_task) return false;
  const data = await ozonPhotoPost<{ result?: { items?: { offer_id: string; status: string; errors?: unknown[] }[] } }>(
    connection, '/v1/product/import/info', { task_id: Number(job.ozon_import_task) });
  const item = data.result?.items?.find(row => row.offer_id === job.sku);
  if (item?.status === 'failed' || item?.errors?.length) throw new PhotoTestNeedsReview('Ozon сообщил об ошибке загрузки фото. Проверьте карточку.');
  return item?.status === 'imported';
}

async function recordOzonSample(connection: MarketplaceConnection, job: PhotoRow, date: string) {
  if (!job.campaign_id || job.ozon_stats[date]) return;
  const data = await ozonPhotoPost<{ rows?: { sku: string; campaignId: string; date: string; views: string; clicks: string }[] }>(
    connection, '/api/client/statistics/products/sku', { campaignIds: [job.campaign_id], dateFrom: date, dateTo: date }, true);
  const stat = ozonPhotoStat(data.rows, job.ozon_sku!, job.campaign_id, date);
  if (!stat) return;
  await pool.query('UPDATE wb_photo_tests SET ozon_stats=ozon_stats || $2::jsonb WHERE id=$1', [job.id, JSON.stringify({ [date]: stat })]);
}

async function reportTest(connection: MarketplaceConnection, job: PhotoRow) {
  const dates = Object.keys(job.samples).sort();
  if (job.interval_minutes) {
    const {rows}=await pool.query<{variant:Photo;sent_at:Date|null;verified_at:Date}>(`
      SELECT variant,sent_at,verified_at FROM marketplace_photo_activity
      WHERE test_id=$1 ORDER BY verified_at,id
    `,[job.id]);
    const intervals=rows.flatMap((row,index)=>{
      const next=rows[index+1]?.sent_at;
      if(!next||row.variant==='original')return [];
      const from=row.verified_at.getTime(),to=Math.min(next.getTime(),from+job.interval_minutes!*minute);
      return to>from ? [{variant:row.variant,from,to}] : [];
    });
    const metrics={a:{units:0,hours:0},b:{units:0,hours:0}};
    for(const interval of intervals)metrics[interval.variant].hours+=(interval.to-interval.from)/3_600_000;
    const first=intervals[0],last=intervals.at(-1);
    let complete=false;
    if(first&&last){
      const from=photoTestDay(first.from),to=photoTestDay(last.to);
      const readyAt=Date.parse(photoTestDay(last.to+86_400_000)+'T06:00:00+03:00');
      if(Date.now()<readyAt)throw new SyncDeferred(readyAt);
      const ozon=connection.marketplace==='ozon';
      const expected=ozon?['Ozon FBO','Ozon FBS']:['ВБ'];
      const recent=Date.now()<readyAt+3*86_400_000;
      const data=await sharedDataset<{sources:OrderSource[]}>(connection,'orders',
        {from,to:ozon?photoTestDay(last.to+86_400_000):to,...(ozon?{sourceVersion:4}:{})}).catch(error=>{
        if(recent)throw error;
        return undefined;
      });
      const sources=data?.sources.filter(source=>expected.includes(source.source)&&!source.error)??[];
      const fresh=Date.parse(data?.sync.updatedAt??'')>=readyAt;
      complete=fresh&&expected.every(name=>sources.some(source=>source.source===name));
      if(!complete&&recent)throw new SyncDeferred(Date.now()+30*minute);
      const match=(line:OrderLine)=>ozon? (line.ozonSku ? line.ozonSku===job.ozon_sku : line.sku===job.sku) : line.wbItemId===job.nm_id;
      const seen=new Set<string>();
      if(complete)for(const source of sources)for(const line of source.lines){
        const stamp=line.orderedAt;
        const key=source.source+':'+line.id;
        if(line.category!=='order'||line.date<from||line.date>to||seen.has(key)||!match(line))continue;
        if(!stamp||!stamp.includes('T')){complete=false;continue;}
        const at=Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(stamp)?stamp:stamp+'+03:00');
        if(!Number.isFinite(at)){complete=false;continue;}
        seen.add(key);
        const interval=intervals.find(item=>item.from<=at&&at<item.to);
        if(interval)metrics[interval.variant].units+=line.units;
      }
    }
    const report={mode:'interval-orders',complete,higher:null,...metrics};
    await pool.query("UPDATE wb_photo_tests SET state='done',report=$2,detail=NULL,finished_at=COALESCE(finished_at,now()) WHERE id=$1",
      [job.id,JSON.stringify(report)]);
    return;
  }
  if (!job.campaign_id) {
    const first = dates[0], last = dates.at(-1);
    const ozon = connection.marketplace === 'ozon';
    const nextDay = last ? new Date(Date.parse(last) + 86_400_000).toISOString().slice(0, 10) : '';
    const readyAt = nextDay ? Date.parse(nextDay + 'T06:00:00+03:00') : 0;
    if (Date.now() < readyAt) throw new SyncDeferred(readyAt);
    const data = first && last ? await sharedDataset<{ sources: OrderSource[] }>(connection, 'orders',
      { from: first, to: ozon ? nextDay : last, ...(ozon ? { sourceVersion: 4 } : {}) }).catch(error => {
        if (Date.now() < readyAt + 3 * 86_400_000) throw error;
        return undefined;
      }) : undefined;
    const stats = data && first && last ? orderUnitsByDay(data.sources, ozon ? 'ozon' : 'wildberries', first, last,
      line => ozon ? line.ozonSku === job.ozon_sku || line.sku === job.sku : line.wbItemId === job.nm_id, true) : undefined;
    const complete = Boolean(stats?.complete && data?.sync.updatedAt && Date.parse(data.sync.updatedAt) >= readyAt);
    if (!complete && readyAt && Date.now() < readyAt + 3 * 86_400_000) throw new SyncDeferred(Date.now() + 30 * minute);
    const comparable = stockSupportedPhotoDays(job.samples, job.hourly_coverage ?? {});
    const report = summarizePhotoOrders(comparable, new Map([...(stats?.totals ?? [])].map(([date, point]) => [date, point.units])), complete);
    await pool.query("UPDATE wb_photo_tests SET state='done',report=$2,detail=$3,finished_at=COALESCE(finished_at,now()) WHERE id=$1",
      [job.id, JSON.stringify(report), readyAt && !complete ? 'Заказы загрузились не полностью. Победитель не определён.'
        : !report.a.dates.length ? 'Не набралось пар дней с подтверждённым наличием на обеих границах наблюдений.' : null]);
    return;
  }
  let stats: FlatStat[] = [];
  if (job.ozon_sku) {
    const yesterday = photoTestDay(Date.now() - 86_400_000);
    if (job.samples[yesterday] && !job.ozon_stats[yesterday]) {
      const morning = Date.parse(photoTestDay() + 'T06:00:00+03:00');
      if (Date.now() < morning) throw new SyncDeferred(morning);
      await recordOzonSample(connection, job, yesterday).catch(error => {
        if (error instanceof PhotoTestNeedsReview) logger.warn('Ozon declined photo test statistics');
        else throw error;
      });
      const { rows: [saved] } = await pool.query<{ ozon_stats: Record<string, FlatStat> }>('SELECT ozon_stats FROM wb_photo_tests WHERE id=$1', [job.id]);
      if (!saved?.ozon_stats[yesterday] && Date.now() < morning + 15 * 60 * minute) throw new SyncDeferred(Date.now() + 60 * minute);
      stats = Object.values(saved?.ozon_stats ?? {});
    } else stats = Object.values(job.ozon_stats);
  } else if (dates.length) {
    const query = new URLSearchParams({ advertIds: job.campaign_id, beginDate: dates[0]!, endDate: dates.at(-1)! });
    const response = await provider(connection, statsUrl + '?' + query, { method: 'GET' });
    if (response.status !== 204) {
      const reply = await response.json() as { rows?: FlatStat[] };
      if (!Array.isArray(reply.rows)) throw new Error('ВБ пока не вернул статистику.');
      stats = reply.rows;
    }
  }
  const report = summarizePhotoSamples(job.samples, stats, job.ozon_sku ?? job.nm_id, job.campaign_id);
  await pool.query("UPDATE wb_photo_tests SET state='done',report=$2,detail=NULL,finished_at=COALESCE(finished_at,now()) WHERE id=$1", [job.id, JSON.stringify(report)]);
}

async function checkPhoto(connection: MarketplaceConnection, job: PhotoRow) {
  const now = Date.now();
  const ozon = connection.marketplace === 'ozon';
  if (job.state === 'report') { await reportTest(connection, job); return; }
  if (!job.original && job.stop_requested) {
    await pool.query("UPDATE wb_photo_tests SET state='done',detail='Тест остановлен до замены фото.',finished_at=COALESCE(finished_at,now()) WHERE id=$1", [job.id]);
    return;
  }
  const current = await currentMedia(connection, job);
  if (!job.original) {
    if (job.before_hash && current.hash !== job.before_hash) {
      throw new PhotoTestNeedsReview('Главное фото изменилось после выбора варианта А. Карточка осталась без изменений.');
    }
    await pool.query(`
      UPDATE wb_photo_tests SET state='running',original=$2,original_hash=$3,before_hash=$3,gallery=$4,variant='original',next_at=now()
      WHERE id=$1
    `, [job.id, current.bytes, current.hash, current.gallery]);
    return;
  }
  if (current.gallery !== job.gallery) throw new PhotoTestNeedsReview('Галерея карточки изменилась. Проверьте её перед восстановлением фото.');
  if (job.target) {
    if (job.attempt_confirmed && current.hash !== job.before_hash && (!ozon || await ozonImportFinished(connection, job))) {
      const finished = job.state === 'applying', restored = job.target === 'original';
      const anchor = job.rotation_started_at ?? (job.variant === 'original' && job.interval_minutes ? new Date(now) : null);
      const slot = anchor && job.interval_minutes ? timedPhotoSlot(anchor, now, job.interval_minutes, job.duration_days) : null;
      await pool.query(`
        WITH pending AS (
          SELECT id,attempt_at FROM wb_photo_tests
          WHERE id=$1 AND target=$6 AND date_trunc('milliseconds',attempt_at)=$7::timestamptz AND attempt_confirmed
          FOR UPDATE
        ), confirmed AS (
          UPDATE wb_photo_tests AS test SET state=$2,variant=target,target=NULL,attempt_at=NULL,attempt_confirmed=NULL,ozon_import_task=NULL,
            before_hash=$3,stable_since=now(),verified_at=now(),stock_observation=NULL,
            rotation_started_at=COALESCE(rotation_started_at,$8::timestamptz),
            rotation_at=CASE WHEN $2='running' THEN COALESCE($9::timestamptz,now()+interval_minutes*interval '1 minute') END,
            next_at=CASE WHEN $2='running' THEN LEAST($9::timestamptz,now()+$4*interval '1 minute')
              ELSE now()+$4*interval '1 minute' END,detail=$5,
            finished_at=CASE WHEN $2 IN ('done','report') THEN COALESCE(finished_at,now()) ELSE finished_at END
          FROM pending WHERE test.id=pending.id
          RETURNING test.id,test.variant,test.verified_at,pending.attempt_at
        )
        INSERT INTO marketplace_photo_activity(test_id,variant,sent_at,verified_at)
        SELECT id,variant,attempt_at,verified_at FROM confirmed
      `, [job.id, finished ? 'done' : restored ? 'report' : 'running', current.hash,
        restored && !finished && !ozon ? 24 * 60 : slot && slot.target !== job.target ? 0 : Math.min(20, job.interval_minutes ?? 20),
        finished ? job.target === 'original' ? 'Исходное фото возвращено.' : 'Выбранное фото опубликовано.' : null,
        job.target, job.attempt_at, anchor, slot?.next ?? null]);
      return;
    }
    if (job.attempt_at && now - job.attempt_at.getTime() <= (ozon ? 180 : 60) * minute) {
      await pool.query("UPDATE wb_photo_tests SET next_at=now()+interval '15 minutes' WHERE id=$1", [job.id]);
      return;
    }
    throw new PhotoTestNeedsReview('Площадка не подтвердила замену фото. Откройте карточку и сверьте её с резервной копией.');
  }
  if (current.hash !== job.before_hash) throw new PhotoTestNeedsReview('Главное фото изменилось вне теста. Проверьте карточку.');
  const slot = job.interval_minutes && job.rotation_started_at ?
    timedPhotoSlot(job.rotation_started_at, now, job.interval_minutes, job.duration_days) : null;
  const planned = slot?.target ?? (job.interval_minutes ? photoRotation(job.start_day, now, job.variant, job.rotation_at) : photoPlan(job.start_day, now).target);
  const target = job.requested_photo ?? (job.stop_requested ? 'original' : planned);
  if (!job.campaign_id && !job.requested_photo && !job.stop_requested) {
    const stock = await sharedPlatformStock(connection, true).catch(() => undefined);
    const amounts = stock && platformStockAmounts(stock, connection.marketplace);
    const quantity = amounts?.get('sku:' + (job.ozon_sku ?? job.nm_id)) ?? amounts?.get('offer:' + job.sku);
    const confirmed = stock && !stock.more && !stock.sync.stale && quantity != null;
    if (!job.interval_minutes && (job.variant === 'a' || job.variant === 'b')) {
      const snapshotAt = Date.parse(stock?.sync.updatedAt ?? '');
      const observation: PhotoStockObservation | null = confirmed && stock && Number.isFinite(snapshotAt) && snapshotAt <= now
        ? { observedAt:now, snapshotAt, quantity:quantity!, aggregate:stock.aggregate, variant:job.variant } : null;
      const prior = job.stock_observation;
      const sameSnapshot = observation && prior?.snapshotAt === observation.snapshotAt && prior.variant === observation.variant;
      if (!sameSnapshot) {
        const priorCheck = prior?.observedAt ?? job.verified_at?.getTime() ?? now;
        const coverage = job.stable_since ? photoStockCoverage(job.variant, priorCheck, now, prior, observation) : {};
        await pool.query(
          'UPDATE wb_photo_tests SET hourly_coverage=hourly_coverage || $2::jsonb,stock_observation=$3 WHERE id=$1',
          [job.id, JSON.stringify(coverage), observation ? JSON.stringify(observation) : null]);
      }
    }
    if (target !== 'original' && (!confirmed || !quantity)) {
      await pool.query("UPDATE wb_photo_tests SET stable_since=NULL,next_at=now()+interval '30 minutes',detail=$2 WHERE id=$1",
        [job.id, quantity === 0 && !stock?.sync.stale ? 'Тест приостановлен: товар закончился на складах площадки.' : 'Ждём подтверждения остатка на складах площадки.']);
      return;
    }
  }
  const sample = job.interval_minutes ? null : verifiedPhotoSample(job.start_day, now, job.variant, job.stable_since, job.verified_at);
  if (sample) await pool.query('UPDATE wb_photo_tests SET samples=samples || $2::jsonb WHERE id=$1',
    [job.id, JSON.stringify({ [sample.date]: sample.variant })]);
  if (ozon && job.campaign_id) {
    const yesterday = photoTestDay(now - 86_400_000);
    if (job.samples[yesterday] && now >= Date.parse(photoTestDay(now) + 'T06:00:00+03:00')) {
      // A statistics delay must not prevent the next photo or restoration.
      await recordOzonSample(connection, job, yesterday).catch(() => undefined);
    }
  }
  if (target === 'original' && (job.variant === 'original' || current.hash === job.original_hash)) {
    await pool.query(`
      WITH prior AS (SELECT id,variant FROM wb_photo_tests WHERE id=$1 FOR UPDATE), restored AS (
        UPDATE wb_photo_tests test SET state=$2,variant='original',verified_at=now(),next_at=now()+interval '1 day',
          finished_at=COALESCE(finished_at,now()) FROM prior WHERE test.id=prior.id
        RETURNING test.id,test.verified_at,prior.variant
      )
      INSERT INTO marketplace_photo_activity(test_id,variant,verified_at)
      SELECT id,'original',verified_at FROM restored WHERE variant IS DISTINCT FROM 'original'
    `, [job.id, job.state === 'applying' ? 'done' : 'report']);
    return;
  }
  if (target && target !== 'original' && photoHash(target === 'a' ? job.image_a : job.image_b) === current.hash) {
    const anchor = job.rotation_started_at ?? (job.variant === 'original' && job.interval_minutes ? new Date(now) : null);
    const next = anchor && job.interval_minutes ? timedPhotoSlot(anchor, now, job.interval_minutes, job.duration_days).next : null;
    await pool.query(`
      WITH prior AS (
        SELECT id,variant FROM wb_photo_tests WHERE id=$1 FOR UPDATE
      ), verified AS (
        UPDATE wb_photo_tests AS test SET state=$2,variant=$3,
          stable_since=CASE WHEN prior.variant=$3 AND verified_at>now()-interval '3 hours' THEN COALESCE(stable_since,now()) ELSE now() END,
          verified_at=now(),rotation_started_at=COALESCE(rotation_started_at,$4::timestamptz),
          rotation_at=CASE WHEN $2='running' THEN COALESCE($5::timestamptz,
            CASE WHEN prior.variant=$3 THEN rotation_at END,now()+interval_minutes*interval '1 minute') END,
          next_at=LEAST(now()+interval '1 hour',COALESCE($5::timestamptz,
            CASE WHEN prior.variant=$3 THEN rotation_at END,now()+interval_minutes*interval '1 minute')),
          detail=NULL,finished_at=CASE WHEN $2='done' THEN COALESCE(finished_at,now()) ELSE finished_at END
        FROM prior WHERE test.id=prior.id RETURNING test.id,test.variant,test.verified_at,prior.variant AS previous_variant
      )
      INSERT INTO marketplace_photo_activity(test_id,variant,verified_at)
      SELECT id,variant,verified_at FROM verified WHERE variant IS DISTINCT FROM previous_variant
    `, [job.id, job.state === 'applying' ? 'done' : 'running', target, anchor, next]);
    return;
  }
  if (!target || target === job.variant) {
    await pool.query(`
      UPDATE wb_photo_tests SET stable_since=CASE WHEN verified_at > now()-interval '3 hours' THEN COALESCE(stable_since,now()) ELSE now() END,
        verified_at=now(),rotation_at=COALESCE($2::timestamptz,rotation_at),
        next_at=LEAST(now()+interval '1 hour',COALESCE($2::timestamptz,rotation_at)),detail=NULL WHERE id=$1
    `, [job.id, slot?.next ?? null]);
    return;
  }
  try {
    const task = await sendPhoto(connection, job, target, current, async () => {
      const result = await pool.query(`
        UPDATE wb_photo_tests SET target=$2,attempt_at=now(),attempt_confirmed=false,detail='Проверяем обновление на площадке.'
        WHERE id=$1 AND target IS NULL AND (NOT stop_requested OR $2='original' OR state='applying')
      `, [job.id, target]);
      if (!result.rowCount) throw new SyncDeferred(Date.now() + minute);
    });
    await pool.query("UPDATE wb_photo_tests SET attempt_confirmed=true,ozon_import_task=$2,next_at=now()+interval '15 minutes' WHERE id=$1", [job.id, task ?? null]);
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
          AND EXISTS (SELECT 1 FROM marketplace_connections c WHERE c.id=wb_photo_tests.connection_id AND c.paused_at IS NULL)
          ORDER BY next_at LIMIT 2 FOR UPDATE SKIP LOCKED)
        RETURNING *
      `);
      for (const job of rows) {
        try {
          const [connection] = await db.select().from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.id, job.connection_id));
          if (connection && !connection.pausedAt) await checkPhoto(connection, job);
        } catch (error) {
          const state = error instanceof PhotoTestNeedsReview ? job.state === 'report' ? 'done' : 'review' : job.state;
          const wait = error instanceof SyncDeferred ? new Date(error.retryAt) : new Date(Date.now() + (job.state === 'report' ? 120 : 10) * minute);
          const detail = error instanceof PhotoTestNeedsReview ? error.message : error instanceof SyncDeferred
            ? 'Ожидаем доступ к API площадки.' : job.state === 'report' ? 'Статистика ещё загружается.' : 'Не удалось проверить фото. Повторим проверку.';
          await pool.query(`UPDATE wb_photo_tests SET state=$2,next_at=$3,detail=$4,
            finished_at=CASE WHEN $2='done' THEN COALESCE(finished_at,now()) ELSE finished_at END WHERE id=$1`, [job.id, state, wait, detail]);
        } finally {
          await pool.query('UPDATE wb_photo_tests SET lease_until=NULL WHERE id=$1', [job.id]);
        }
      }
    } catch {
      logger.warn('Product photo tests worker failed');
    } finally {
      busy = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), 5_000);
  timer.unref();
  return () => clearInterval(timer);
}
