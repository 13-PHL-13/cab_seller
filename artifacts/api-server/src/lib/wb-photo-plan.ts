import { createHash } from 'node:crypto';

export type Variant = 'a' | 'b';
export type Photo = Variant | 'original';

const day = 86_400_000;
const minute = 60_000;
export const PHOTO_TEST_DAYS = 28;
export const PHOTO_BYTES = 10 * 1024 * 1024;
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

const jpegFrames = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

export function photoSize(bytes: Buffer) {
  const type = photoType(bytes);
  if (type === 'image/png') {
    if (bytes.length < 45 || bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR'
      || bytes.toString('ascii', bytes.length - 8, bytes.length - 4) !== 'IEND') return null;
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (type === 'image/jpeg') {
    const endOfImage = bytes.lastIndexOf(Buffer.from([0xff, 0xd9]));
    if (endOfImage < 0) return null;
    let offset = 2;
    while (offset + 3 < bytes.length && bytes[offset] === 0xff) {
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === undefined || marker === 0xda || offset + 2 > bytes.length) return null;
      const segment = bytes.readUInt16BE(offset);
      if (segment < 2 || offset + segment > endOfImage) return null;
      if (jpegFrames.has(marker)) return segment < 8 ? null
        : { width: bytes.readUInt16BE(offset + 5), height: bytes.readUInt16BE(offset + 3) };
      offset += segment;
    }
    return null;
  }
  if (type !== 'image/webp' || bytes.length < 25 || bytes.readUInt32LE(4) + 8 > bytes.length) return null;
  const chunkLength = bytes.readUInt32LE(16);
  if (chunkLength + 20 > bytes.readUInt32LE(4) + 8) return null;
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X' && chunkLength >= 10) {
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  }
  if (chunk === 'VP8L' && chunkLength >= 5 && bytes[20] === 0x2f) {
    const dimensions = bytes.readUInt32LE(21);
    return { width: (dimensions & 0x3fff) + 1, height: ((dimensions >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && chunkLength >= 10 && bytes.readUIntLE(23, 3) === 0x2a019d) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

export function photoPlan(start: string, now: number) {
  const offset = Math.floor((now - midnight(start)) / day);
  return {
    target: offset < 0 ? null : offset >= PHOTO_TEST_DAYS ? 'original' as const : Math.floor(offset / 2) % 2 ? 'b' as const : 'a' as const,
    sample: offset > 1 && offset <= PHOTO_TEST_DAYS && offset % 2 === 0
      ? { date: photoTestDay(now - day), variant: Math.floor((offset - 1) / 2) % 2 ? 'b' as const : 'a' as const } : null,
  };
}

export function verifiedPhotoSample(start: string, now: number, variant: Photo | null, since: Date | null, checked: Date | null) {
  const { sample } = photoPlan(start, now);
  return sample && variant === sample.variant && since && checked &&
    since.getTime() <= midnight(sample.date) && now - checked.getTime() <= 3 * 60 * minute ? sample : null;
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

