import type { FlatStat } from './wb-photo-plan.ts';

type CardImages = { images?: string[]; primary_image?: string[] | string; color_image?: string[] | string };
type OzonPhotoCard = CardImages & { id?: string | number; product_id?: string | number; offer_id?: string };
export function selectOzonPhotoCard(data: { items?: OzonPhotoCard[]; result?: { items?: OzonPhotoCard[] } }, productId: string, offer: string) {
  const rows = data.items ?? data.result?.items;
  return Array.isArray(rows) ? rows.find(item => item && String(item.id ?? item.product_id) === productId && item.offer_id === offer) : undefined;
}
const imageField = (value: string[] | string | undefined) => typeof value === 'string' ? value ? [value] : [] : value ?? [];

export function ozonPhotoGallery(card: CardImages) {
  const primaryField = imageField(card.primary_image), colorField = imageField(card.color_image);
  if (!Array.isArray(card.images) || !card.images.every(image => typeof image === 'string' && image.length > 0) ||
    !Array.isArray(primaryField) || !Array.isArray(colorField) || primaryField.length > 1 || colorField.length > 1) return null;
  const primary = primaryField[0] || card.images[0];
  const color = colorField[0];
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
