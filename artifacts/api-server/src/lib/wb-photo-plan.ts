import { createHash } from 'node:crypto';
import sharp from 'sharp';

export type Variant = 'a' | 'b';
export type Photo = Variant | 'original';
export type PhotoStockObservation = {
  observedAt: number; snapshotAt: number; quantity: number; aggregate: boolean; variant: Variant;
};
export type PhotoCoverage = Record<string, { variant: Variant; stock: 'available' | 'empty' | 'unknown'; seconds: number; bounded?: true }>;

const day = 86_400_000;
const minute = 60_000;
export const PHOTO_TEST_DAYS = 28;
export const PHOTO_BYTES = 10 * 1024 * 1024;
export const PHOTO_ROTATION_MINUTES = [30, 60, 120, 1440] as const;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
export const photoTestDay = (time = Date.now()) => isoDay(time + 3 * 60 * minute);
export const validWbPhotoId = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value);

type PhotoCatalogItem = { externalId: string; productId: string; sku: string; nmId: string };

export function photoCatalogCard<T extends PhotoCatalogItem>(platform: string, items: T[], id: string) {
  const ozon = platform === 'ozon';
  const card = ozon
    ? items.find(item => item.externalId === id) ?? items.find(item => item.productId === id)
    : items.find(item => item.nmId === id);
  if (!card) return null;
  const productId = ozon ? card.productId : card.nmId;
  if (!validWbPhotoId(productId)) return null;
  const campaignItemId = ozon ? card.sku : productId;
  return { card, productId, campaignItemId: validWbPhotoId(campaignItemId) ? campaignItemId : null };
}
const midnight = (date: string) => Date.parse(date + 'T00:00:00+03:00');
export const photoHash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function photoType(bytes: Buffer) {
  if (bytes.length < 16) return null;
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export async function photoSize(bytes: Buffer) {
  if (bytes.length > PHOTO_BYTES || !photoType(bytes)) return null;
  try {
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 64_000_000 });
    const { autoOrient: size } = await image.metadata();
    // Read the pixel data while keeping the validation output small.
    await image.resize(16, 16, { fit: 'inside', fastShrinkOnLoad: false }).raw().toBuffer();
    return size.width && size.height ? size : null;
  } catch {
    return null;
  }
}

export function photoPlan(start: string, now: number) {
  const offset = Math.floor((now - midnight(start)) / day);
  return {
    target: offset < 0 ? null : offset >= PHOTO_TEST_DAYS ? 'original' as const : Math.floor(offset / 2) % 2 ? 'b' as const : 'a' as const,
    sample: offset > 1 && offset <= PHOTO_TEST_DAYS && offset % 2 === 0
      ? { date: photoTestDay(now - day), variant: Math.floor((offset - 1) / 2) % 2 ? 'b' as const : 'a' as const } : null,
  };
}

export function photoTestDuration(input: unknown) {
  if (input === undefined) return PHOTO_TEST_DAYS;
  if (typeof input !== 'string' || !/^(?:[1-9]|[12][0-9])$/.test(input)) return null;
  const days = Number(input);
  return days <= PHOTO_TEST_DAYS ? days : null;
}

export function timedPhotoSlot(start: Date, now: number, minutes: number, durationDays: number) {
  const startTime = start.getTime(), stop = startTime + durationDays * day;
  if (now >= stop) return { target: 'original' as const, next: new Date(stop) };
  const interval = minutes * minute;
  const slot = Math.max(0, Math.floor((now - startTime) / interval));
  return { target: slot % 2 ? 'b' as const : 'a' as const,
    next: new Date(Math.min(stop, startTime + (slot + 1) * interval)) };
}

export async function ozonSourcePhoto(bytes: Buffer) {
  if (photoType(bytes) !== 'image/webp') return bytes;
  const image = await sharp(bytes, { failOn: 'warning', limitInputPixels: 33_177_600 }).rotate().png().toBuffer();
  return image.length <= PHOTO_BYTES ? image : null;
}

export function photoUploadFormat(filename: string, mime: string, bytes: Buffer, original: boolean) {
  const type = photoType(bytes);
  if (!type || (mime && mime !== 'application/octet-stream' && mime !== type && !(type === 'image/jpeg' && mime === 'image/jpg')))
    return null;
  if (original && filename === 'Главное фото карточки') return type;
  const extensions = { 'image/jpeg': /.jpe?g$/i, 'image/png': /.png$/i, 'image/webp': /.webp$/i };
  return extensions[type].test(filename) ? type : null;
}

export function photoRotation(start: string, now: number, variant: Photo | null, rotationAt: Date | null) {
  if (now >= midnight(start) + PHOTO_TEST_DAYS * day) return 'original';
  if (!variant || variant === 'original') return 'a';
  if (rotationAt && now >= rotationAt.getTime()) return variant === 'a' ? 'b' : 'a';
  return variant;
}

export function verifiedPhotoSample(start: string, now: number, variant: Photo | null, since: Date | null, checked: Date | null) {
  const { sample } = photoPlan(start, now);
  return sample && variant === sample.variant && since && checked &&
    since.getTime() <= midnight(sample.date) && now - checked.getTime() <= 3 * 60 * minute ? sample : null;
}

export function photoStockCoverage(variant: Variant, checkedAt: number, now: number,
  before: PhotoStockObservation | null, after: PhotoStockObservation | null): PhotoCoverage {
  const hour = 60 * minute;
  if (!Number.isFinite(checkedAt) || now <= checkedAt || now - checkedAt > 3 * hour) return {};
  const stock = before && after && before.variant === variant && after.variant === variant && before.observedAt >= checkedAt &&
    before.observedAt < after.observedAt && after.observedAt === now && before.snapshotAt < after.snapshotAt &&
    before.aggregate === after.aggregate && before.quantity === after.quantity
    ? after.quantity > 0 ? 'available' : 'empty' : 'unknown';
  const coverage: PhotoCoverage = {};
  for (let cursor = checkedAt; cursor < now;) {
    const end = Math.min(now, (Math.floor(cursor / hour) + 1) * hour);
    coverage[new Date(cursor).toISOString()] = { variant, stock, seconds:(end-cursor)/1000, bounded:true };
    cursor = end;
  }
  return coverage;
}

export function stockSupportedPhotoDays(samples: Record<string, Variant>, coverage: PhotoCoverage) {
  const covered = new Map<string, number>();
  for (const [at, point] of Object.entries(coverage)) {
    if (!point.bounded || point.stock !== 'available') continue;
    const date = photoTestDay(Date.parse(at));
    if (samples[date] === point.variant) covered.set(date, (covered.get(date) ?? 0) + point.seconds);
  }
  return Object.fromEntries(Object.entries(samples).filter(([date]) => (covered.get(date) ?? 0) >= day/1000 - 1));
}

export type FlatStat = { advertId?: number | string; nmId?: number | string; date?: string; views?: number; clicks?: number };
export function summarizePhotoOrders(samples: Record<string, Variant>, units: ReadonlyMap<string, number>, covered: boolean) {
  const report = { mode: 'orders' as const, a: { dates: [] as string[], units: 0 }, b: { dates: [] as string[], units: 0 },
    higher: null as Variant | null };
  const dates = Object.keys(samples).filter(date => covered || units.has(date)).sort();
  for (let weekday = 0; weekday < 7; weekday++) {
    const paired = dates.filter(date => new Date(date).getUTCDay() === weekday);
    const a = paired.filter(date => samples[date] === 'a');
    const b = paired.filter(date => samples[date] === 'b');
    for (const [variant, days] of [['a', a], ['b', b]] as const) {
      for (const date of days.slice(0, Math.min(a.length, b.length))) {
        report[variant].dates.push(date);
        report[variant].units += units.get(date) ?? 0;
      }
    }
  }
  if (covered && report.a.dates.length && report.a.units !== report.b.units) {
    report.higher = report.a.units > report.b.units ? 'a' : 'b';
  }
  return report;
}

export function summarizePhotoSamples(samples: Record<string, Variant>, stats: FlatStat[], nmId: string, advertId: string) {
  const byDate = new Map<string, { views: number; clicks: number }>();
  for (const item of stats) {
    if (String(item.advertId) !== advertId || String(item.nmId) !== nmId || !item.date || !samples[item.date] ||
      !Number.isSafeInteger(item.views) || !Number.isSafeInteger(item.clicks) || item.clicks! < 0 || item.views! < item.clicks!) continue;
    const previous = byDate.get(item.date) ?? { views: 0, clicks: 0 };
    byDate.set(item.date, { views: previous.views + item.views!, clicks: previous.clicks + item.clicks! });
  }
  const report = { a: { dates: [] as string[], views: 0, clicks: 0, ctr: null as number | null },
    b: { dates: [] as string[], views: 0, clicks: 0, ctr: null as number | null }, higher: null as Variant | null };
  for (let weekday = 0; weekday < 7; weekday++) {
    const dates = [...byDate.keys()].filter(date => new Date(date).getUTCDay() === weekday && byDate.get(date)!.views > 0).sort();
    const count = Math.min(dates.filter(date => samples[date] === 'a').length, dates.filter(date => samples[date] === 'b').length);
    for (const variant of ['a', 'b'] as const) {
      for (const date of dates.filter(date => samples[date] === variant).slice(0, count)) {
        const { views, clicks } = byDate.get(date)!;
        report[variant].dates.push(date);
        report[variant].views += views;
        report[variant].clicks += clicks;
      }
    }
  }
  for (const item of [report.a, report.b]) if (item.views) item.ctr = item.clicks / item.views * 100;
  if (report.a.ctr !== null && report.b.ctr !== null && report.a.ctr !== report.b.ctr) {
    report.higher = report.a.ctr > report.b.ctr ? 'a' : 'b';
  }
  return report;
}

