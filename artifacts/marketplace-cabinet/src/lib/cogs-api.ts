
export type CogsMarketplace = "ozon" | "wildberries" | "both";
export type ProductPlatform = Exclude<CogsMarketplace, "both">;
export type ProductPackage = { width: string; height: string; depth: string; weight: string; vat: string };
export type PublicationDraft = {
  categoryId?: string; typeId?: string; categoryLabel?: string;
  attributes: Array<{ id: number; value?: number | string[]; complex_id?: number; values?: Array<{ value?: string; dictionary_value_id?: number }> }>;
  package?: ProductPackage;
  barcode?: string; oldPrice?: string; colorImage?: string;
  dimensions?: Omit<ProductPackage, "vat">;
  sizes?: Array<{ techSize: string; wbSize: string; barcodes: string }>;
};

export interface CogsProduct {
  id: string;
  marketplace: CogsMarketplace;
  sellerSku: string;
  productName: string;
  unitCost: string;
  currency: string;
  createdAt: string;
  updatedAt: string;
  characteristics?: string;
  unit?: string;
  countryOfOrigin?: string;
  brand?: string;
  salePrice?: string;
  description?: string;
  images?: string | string[];
  videoUrl?: string;
  publicationStatus?: string;
  marketplaces?: Array<{
    id?: string;
    marketplace: "ozon" | "wildberries";
    marketplaceSku: string;
    externalProductId: string;
    publicationStatus: string;
    marketplaceData?: string;
    importedAt?: string | null;
    lastPublishedAt?: string | null;
  }>;
}

export interface CogsHistoryEntry {
  id: string;
  unitCost: string;
  effectiveAt: string;
}

export type CogsPublicationReceipt = {
  storeId: number; sellerSku: string; submittedAt: string;
  status?: "accepted" | "rejected" | "waiting" | "issue";
  detail?: string;
  issues?: { field: string; message: string }[];
};
export const getCogsPublications = (id: string, signal?: AbortSignal) =>
  request<{ submissions: CogsPublicationReceipt[] }>(`/api/cogs/${id}/publications`, { signal }, false);

export interface CogsMinPriceResult {
  from: string; to: string; targetMarginPercent: number; formula: string;
  sources: Record<"ozon" | "wildberries", { revenue: number | null; payout: number | null;
    coveredStoreDays: number; totalStoreDays: number; pending: boolean } | null>;
  rows: Array<{ productId: string; sellerSku: string; productName: string; unitCost: number; salePrice: number; marketplaces: Array<{ marketplace: "ozon" | "wildberries"; payoutRate: number | null; minimumPrice: number | null; error: string | null }> }>;
}

export interface OzonCategoryType {
  categoryId: number;
  typeId: number;
  categoryName: string;
  typeName: string;
  path: string;
}

export interface MarketplaceAttribute extends Record<string, unknown> {
  id?: number;
  charcID?: number;
  name?: string;
  is_required?: boolean;
  required?: boolean;
  dictionary_id?: number;
}

export interface OzonAttributeValue {
  id: number;
  value: string;
}

export interface WildberriesSubject extends Record<string, unknown> {
  subjectID: number;
  subjectName: string;
  parentName?: string;
}

export function getOzonCategoryTypes(storeId?: number): Promise<{ categories: OzonCategoryType[] }> {
  return request("/api/cogs/ozon/categories" + (storeId ? "?storeId=" + storeId : ""), undefined, !storeId);
}

export function getOzonCategoryAttributes(categoryId: number, typeId: number, storeId?: number): Promise<{ attributes: MarketplaceAttribute[] }> {
  const query = new URLSearchParams({ categoryId: String(categoryId), typeId: String(typeId) });
  if (storeId) query.set("storeId", String(storeId));
  return request(`/api/cogs/ozon/attributes?${query}`, undefined, !storeId);
}

export function searchOzonAttributeValues(categoryId: number, typeId: number, attributeId: number, search: string, storeId?: number): Promise<{ values: OzonAttributeValue[] }> {
  const query = new URLSearchParams({ categoryId: String(categoryId), typeId: String(typeId), attributeId: String(attributeId), search });
  if (storeId) query.set("storeId", String(storeId));
  return request(`/api/cogs/ozon/attribute-values?${query}`, undefined, !storeId);
}

export function searchWildberriesSubjects(search: string, storeId?: number): Promise<{ subjects: WildberriesSubject[] }> {
  const query = new URLSearchParams({ search });
  if (storeId) query.set("storeId", String(storeId));
  return request(`/api/cogs/wildberries/subjects?${query}`, undefined, !storeId);
}

export function getWildberriesSubjectCharacteristics(subjectId: number, storeId?: number): Promise<{ characteristics: MarketplaceAttribute[] }> {
  return request(`/api/cogs/wildberries/subjects/${subjectId}/characteristics` + (storeId ? "?storeId=" + storeId : ""), undefined, !storeId);
}

async function request<T>(path: string, init?: RequestInit, useActiveStore = true): Promise<T> {
  const selectedStoreId = localStorage.getItem("navigator-active-store-id") ?? "";
  if (selectedStoreId && useActiveStore) {
    const [pathname, search = ""] = path.split("?", 2);
    const query = new URLSearchParams(search);
    query.set("storeId", selectedStoreId);
    path = `${pathname}?${query.toString()}`;
  }
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;

  const response = await fetch(path, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body && !isFormData ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  const payload: unknown = response.status === 204
    ? null
    : await response.json().catch(() => null);

  if (!response.ok) {
    const message = payload && typeof payload === "object" && "error" in payload
      ? String((payload as { error: unknown }).error)
      : `Ошибка сервера (${response.status}).`;
    throw new Error(message);
  }

  return payload as T;
}

export function listCogsProducts(): Promise<CogsProduct[]> {
  return request("/api/cogs");
}

export interface StoreCatalogCard {
  storeId: number;
  sellerSku: string;
  externalId: string;
  productId: string | null;
  productName: string | null;
  cardName: string;
  productSku: string | null;
  manual: boolean;
  archived: boolean;
  catalogUpdatedAt?: string | null;
  visibilityChangedAt?: string | null;
  availableStock?: number | null;
  stockPartial?: boolean;
  image: string | null;
  marketplaceData: string;
  sellerPrice: string | null;
  buyerPrice?: number | null;
  buyerPriceAt?: string | null;
  buyerPriceStale?: boolean;
  wbSizePrices?: { id: string; label: string; price: number | null; discounted: number | null; club: number | null }[];
  wbPriceAt?: string | null;
  promotionPrice?: string | null;
  promotion?: { id: string; name: string } | null;
  marketplaceMinimum?: string;
  minimumPrice: string | null;
  history: { capturedAt: string; sellerPrice: string }[] | null;
}

export interface StoreCatalog {
  shops: { id: number; name: string; marketplace: "ozon" | "wildberries"; error?: string; stockPending?: boolean;
    sync?: { updatedAt: string | null; stale: boolean } }[];
  cards: StoreCatalogCard[];
  products: { id: string; name: string; sku: string }[];
  canEdit: boolean;
  canSeeFinance: boolean;
  buyerStatus?: { storeId: number; detail: string }[];
}

export function getStoreCatalog(signal?: AbortSignal, withBuyerPrices = false, withStock = false, baseOnly = false, marketplace?: "wildberries" | "ozon", storeId?: number): Promise<StoreCatalog> {
  const filters = new URLSearchParams({
    ...(withBuyerPrices ? { prices: "1" } : {}),
    ...(withStock ? { stock: "1" } : {}),
    ...(baseOnly ? { base: "1" } : {}),
    ...(marketplace ? { marketplace } : {}),
    ...(storeId !== undefined ? { storeId: String(storeId) } : {}),
  });
  return request("/api/cogs/store-catalog" + (filters.size ? "?" + filters : ""), { signal }, false);
}

type CardTarget = { storeId: number; sellerSku: string };
export function previewCardChanges(productId: string, target: CardTarget) {
  return request<{ fields: { field: string; before: string; after: string }[]; fingerprint: string }>(
    `/api/cogs/${productId}/update-card`, { method: "POST", body: JSON.stringify(target) }, false
  );
}

export function sendCardChanges(productId: string, target: CardTarget, fingerprint: string) {
  return request<{ submitted: boolean; message: string }>(
    `/api/cogs/${productId}/update-card`, { method: "POST", body: JSON.stringify({ ...target, fingerprint }) }, false
  );
}

export function setStoreCatalogLink(storeId: number, sellerSku: string, productId: string | null): Promise<void> {
  return request(`/api/cogs/store-catalog/${storeId}/link`, {
    method: "PATCH", body: JSON.stringify({ sellerSku, productId }),
  }, false);
}

export function setStoreMinimum(storeId: number, sellerSku: string, minimum: string): Promise<void> {
  return request(`/api/cogs/store-catalog/${storeId}/minimum`, {
    method: "PUT", body: JSON.stringify({ sellerSku, minimum }),
  }, false);
}

export type PriceChangeReceipt = {
  status: "sending" | "pending" | "applied" | "rejected" | "quarantined" | "unknown"; taskId?: string;
  requestedPrice: string; message?: string; nextCheckAt?: string;
};
export type StorePriceQuote = {
  marketplace: "ozon" | "wildberries"; current?: number;
  sizes?: { id: string; label: string; price: number }[];
  discount?: number; ourMinimum?: number; marketplaceMinimum?: number; oldPrice?: number;
  receipt?: PriceChangeReceipt; detail?: string;
};
export function getStorePriceQuote(storeId: number, sellerSku: string, sizeId: string, signal?: AbortSignal) {
  return request<StorePriceQuote>(`/api/cogs/store-catalog/${storeId}/price?` + new URLSearchParams({ sellerSku, sizeId }), { signal }, false);
}
export function setMarketplacePrice(storeId: number, body: {
  sellerSku: string; sizeId: string; price: string; expectedPrice: number; expectedDiscount?: number; requestId: string;
  allowBelowMinimum: boolean; verifiedInCabinet: boolean;
}) {
  return request<PriceChangeReceipt>(`/api/cogs/store-catalog/${storeId}/price`, { method: "POST", body: JSON.stringify(body) }, false);
}

export function setStoreCatalogVisibility(storeId: number, sellerSku: string, archive: boolean): Promise<void> {
  return request(`/api/cogs/store-catalog/${storeId}/visibility`, {
    method: "POST", body: JSON.stringify({ sellerSku, archive }),
  }, false);
}

export function uploadOzonCertificate(storeId: number, input: FormData): Promise<{ id: string }> {
  return request(`/api/cogs/documents/ozon?storeId=${storeId}`, { method: "POST", body: input }, false);
}

export function bindOzonCertificate(storeId: number, certificateId: string, skus: string[]): Promise<{ submitted: boolean }> {
  return request(`/api/cogs/documents/ozon/${encodeURIComponent(certificateId)}/products?storeId=${storeId}`, {
    method: "POST", body: JSON.stringify({ skus }),
  }, false);
}

export function getCogsMinPrices(targetMarginPercent: number, selection?: { storeId: number; productId: string; from?: string; to?: string }): Promise<CogsMinPriceResult> {
  const query = new URLSearchParams({ targetMarginPercent: String(targetMarginPercent) });
  if (selection) {
    query.set("storeId", String(selection.storeId));
    query.set("productId", selection.productId);
    if (selection.from && selection.to) {
      query.set("from", selection.from);
      query.set("to", selection.to);
    }
  }
  return request(`/api/cogs/min-prices?${query}`, undefined, !selection);
}

export function importMarketplaceProducts(marketplace: "ozon" | "wildberries"): Promise<{ imported: number; existing: number }> {
  return request(`/api/cogs/import/${marketplace}`, { method: "POST" });
}

export function publishCogsProduct(
  id: string,
  marketplace: "ozon" | "wildberries",
  input: PublicationDraft & { categoryId: string; storePrice?: string },
  storeId?: number,
): Promise<{ marketplace: string; externalProductId: string; publicationStatus: string }> {
  return request(`/api/cogs/${id}/publish/${marketplace}` + (storeId ? "?storeId=" + storeId : ""), { method: "POST", body: JSON.stringify(input) }, !storeId);
}

export function uploadWildberriesProductMedia(id: string): Promise<{ nmId: number; photosUploaded: number; publicationStatus: string }> {
  return request(`/api/cogs/${id}/publish/wildberries/media`, { method: "POST" });
}

export function saveCogsProduct(
  input: Omit<CogsProduct, "id" | "currency" | "createdAt" | "updatedAt" | "marketplaces"> & {
    marketplaces?: Array<"ozon" | "wildberries">;
    publicationDrafts?: Partial<Record<ProductPlatform, PublicationDraft>>;
  },
  id?: string,
): Promise<CogsProduct> {
  return request(id ? `/api/cogs/${id}` : "/api/cogs", {
    method: id ? "PUT" : "POST",
    body: JSON.stringify(input),
  });
}

export function deleteCogsProduct(id: string): Promise<void> {
  return request(`/api/cogs/${id}`, { method: "DELETE" });
}

export function getCogsHistory(id: string): Promise<CogsHistoryEntry[]> {
  return request(`/api/cogs/${id}/history`);
}

export function uploadProductImages(id: string, files: File[]): Promise<CogsProduct> {
  const formData = new FormData();
  files.forEach((file) => formData.append("images", file));

  return request(`/api/cogs/${id}/media/images`, {
    method: "POST",
    body: formData,
  });
}

export function catalogBarcodes(raw: string): string[] {
  try {
    const data = JSON.parse(raw);
    const codes: unknown[] = Array.isArray(data.barcodes) ? data.barcodes : [data.barcode];
    return [...new Set(codes.flatMap(code => typeof code === "string" && code.trim() ? [code.trim()] : []))];
  } catch { return []; }
}

export function uploadProductVideo(id: string, file: File): Promise<CogsProduct> {
  const formData = new FormData();
  formData.append("video", file);

  return request(`/api/cogs/${id}/media/video`, {
    method: "POST",
    body: formData,
  });
}

export function deleteProductMedia(
  id: string,
  type: "image" | "video",
  filename: string,
): Promise<CogsProduct> {
  return request(`/api/cogs/${id}/media`, {
    method: "DELETE",
    body: JSON.stringify({ type, filename }),
  });
}
