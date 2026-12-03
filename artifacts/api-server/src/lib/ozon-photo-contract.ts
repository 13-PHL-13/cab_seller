import type { FlatStat } from './wb-photo-plan.ts';

type CardImages = { images?: string[]; primary_image?: string[]; color_image?: string[] };

export function ozonPhotoGallery(card: CardImages) {
  if (!Array.isArray(card.images) || !card.images.every(image => typeof image === 'string' && image.length > 0) ||
    (card.primary_image !== undefined && !Array.isArray(card.primary_image)) ||
    (card.color_image !== undefined && !Array.isArray(card.color_image)) ||
    (card.primary_image?.length ?? 0) > 1 || (card.color_image?.length ?? 0) > 1) return null;
  const primary = card.primary_image?.[0] || card.images[0];
  const color = card.color_image?.[0];
  if (typeof primary !== 'string' || (color !== undefined && typeof color !== 'string')) return null;
  const photos = card.images.filter(image => image !== primary);
  return { primary, photos, color };
}

export function ozonPhotoImport(offerId: string, primary: string, images: string[], color?: string) {
  return { items: [{ offer_id: offerId, primary_image: primary, images, ...(color ? { color_image: color } : {}) }] };
}

type StatsRow = { sku: string; campaignId: string; date: string; views: string; clicks: string };

export function ozonPhotoStat(rows: StatsRow[] | undefined, sku: string, campaignId: string, date: string): FlatStat | undefined {
  if (!Array.isArray(rows)) return;
  const matches = rows.filter(row => row && String(row.sku) === sku && String(row.campaignId) === campaignId && row.date === date);
  const row = matches[0];
  if (matches.length !== 1 || !row || !/^\d+$/.test(row.views) || !/^\d+$/.test(row.clicks)) return;
  const views = Number(row.views), clicks = Number(row.clicks);
  if (!Number.isSafeInteger(views) || !Number.isSafeInteger(clicks) || !views || clicks > views) return;
  return { nmId: sku, advertId: campaignId, date, views, clicks };
}
