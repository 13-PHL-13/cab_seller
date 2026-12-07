import { providerFetch } from './sync-context.ts';
import { wbCardDocuments } from './marketplace-card-update.ts';
export type ImportedMarketplaceProduct = {
  catalogSku: string;
  marketplaceSku: string;
  externalProductId: string;
  productName: string;
  brand: string;
  description: string;
  images: string[];
  price: string;
  archived?: boolean;
  marketplaceData: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function marketplaceJson(url: string, credentials: Record<string, string>, body?: unknown) {
  const response = await providerFetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(credentials.clientId
        ? { "Client-Id": credentials.clientId, "Api-Key": credentials.apiKey }
        : { Authorization: credentials.apiKey }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const details = (await response.text()).replace(/\s+/g, " ").slice(0, 250);
    const message = response.status === 401 || response.status === 403
      ? "Площадка отклонила API-ключ или его права."
      : `Площадка вернула ошибку ${response.status}${details ? `: ${details}` : ""}`;
    throw new Error(message);
  }
  const payload: unknown = await response.json();
  const result = record(payload);
  if (result["error"] || array(result["errors"]).length) throw new Error("Площадка отклонила запрос. Проверьте права API-ключа.");
  return result;
}

export async function loadOzonCatalogPrices(credentials: Record<string, string>) {
  const prices: { sku: string; price: string; oldPrice?: string; promotionPrice?: string; marketplaceMinimum?: string; activePromotions: string[] }[] = [];
  const positive = (value: unknown) => {
    const amount = typeof value === 'number' || typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
    return Number.isFinite(amount) && amount > 0 && amount < 1e12 ? amount.toFixed(2) : undefined;
  };
  let cursor = "";
  const timestamp = Date.now();
  for (let page = 0; page < 100; page++) {
    const response = await marketplaceJson("https://api-seller.ozon.ru/v5/product/info/prices", credentials, { cursor, filter: { visibility: "ALL" }, limit: 1000 });
    if (!Array.isArray(response.items)) throw new Error("Ozon: отсутствует список цен.");
    const items = array(response.items).map(record);
    for (const item of items) {
      const data = record(item.price);
      const sku = typeof item.offer_id === "string" ? item.offer_id.trim() : "";
      const price = positive(data.price);
      if (!sku || !price || data.currency_code && data.currency_code !== "RUB") continue;
      const activePromotions = array(record(item.marketing_actions).actions).map(record)
        .filter(action => Date.parse(String(action.date_from)) <= timestamp && Date.parse(String(action.date_to)) >= timestamp && typeof action.title === "string")
        .map(action => String(action.title));
      prices.push({ sku, price, oldPrice: positive(data.old_price), activePromotions, marketplaceMinimum: positive(data.min_price), promotionPrice: positive(data.marketing_seller_price) });
    }
    const next = String(response.cursor ?? "");
    if (!next || !items.length) return prices;
    if (next === cursor) break;
    cursor = next;
  }
  throw new Error("Ozon: не удалось загрузить все страницы цен.");
}

export async function loadWbCatalogPrices(credentials: Record<string, string>, includeWholesale = false) {
  const prices = [];
  const positivePrice = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  for (let offset = 0; ; offset += 1_000) {
    const response = await marketplaceJson(
      `https://discounts-prices-api.wildberries.ru/api/v2/list/goods/filter?limit=1000&offset=${offset}`,
      credentials,
    );
    const list = record(response.data).listGoods;
    if (!Array.isArray(list)) throw new Error("ВБ: отсутствует список цен.");
    for (const good of list.map(record)) {
      const sizes = array(good.sizes).map(record);
      const discounted = sizes.map(size => Number(size.discountedPrice ?? size.price))
        .filter(price => Number.isFinite(price) && price > 0);
      if (!discounted.length) continue;
      prices.push({
        externalId: String(good.nmID ?? ""),
        sku: String(good.vendorCode ?? "").trim(),
        shown: Math.min(...discounted).toFixed(2),
        sizePrices: sizes.map(size => ({
          id: String(size.sizeID ?? ""), label: String(size.techSizeName ?? size.sizeID ?? "Без размера"),
          price: positivePrice(size.price), discounted: positivePrice(size.discountedPrice),
          club: positivePrice(size.clubDiscountedPrice),
        })),
        ...(includeWholesale ? {
          wholesale: Array.isArray(good.wholesaleDiscountThreshold) ? good.wholesaleDiscountThreshold.map(record) : undefined,
          discountedRange: { min: Math.min(...discounted), max: Math.max(...discounted) },
        } : {}),
        setup: {
          currency: good.currencyIsoCode4217, discount: good.discount, bySize: good.editableSizePrice === true,
          sizes: sizes.map(size => ({ id: size.sizeID, label: size.techSizeName, price: size.price })),
        },
      });
    }
    if (list.length < 1_000) return prices;
  }
}

export function ozonCatalogImages(item: Record<string, unknown>): string[] {
  const primary = Array.isArray(item.primary_image) ? item.primary_image : [item.primary_image];
  const urls = [...primary, ...array(item.images)]
    .filter((image): image is string => typeof image === "string" && /^https?:\/\//i.test(image));
  return [...new Set(urls)].slice(0, 5);
}

export async function loadOzonPhotoCategories(credentials: Record<string, string>) {
  const response = await marketplaceJson("https://api-seller.ozon.ru/v1/description-category/tree", credentials, { language: "RU" });
  if (!Array.isArray(response.result)) throw new Error("Ozon не передал список категорий.");
  const categories: Record<string, boolean> = {};
  function visit(nodes: unknown[], apparel = false) {
    for (const raw of nodes) {
      const node = record(raw);
      const id = String(node.description_category_id ?? "");
      const name = String(node.category_name ?? "").toLocaleLowerCase("ru-RU").trim();
      const family = apparel || /^(?:одежда|обувь)(?:\s*,\s*обувь)?(?:\s+и\s+аксессуары)?$/.test(name);
      if (/^[1-9]\d+$/.test(id)) categories[id] = family;
      visit(array(node.children), family);
    }
  }
  visit(response.result);
  return { categories };
}

export async function loadProductsForImport(marketplace: "ozon" | "wildberries", credentials: Record<string, string>): Promise<ImportedMarketplaceProduct[]> {
  const result: ImportedMarketplaceProduct[] = [];
  if (marketplace === "ozon") {
    let lastId = "";
    for (let page = 0; ; page += 1) {
      const listing = await marketplaceJson("https://api-seller.ozon.ru/v3/product/list", credentials, {
        filter: { visibility: "ALL" }, last_id: lastId, limit: 100,
      });
      const listingResult = record(listing["result"]);
      if (!Array.isArray(listingResult["items"])) throw new Error("Ozon: отсутствует список товаров.");
      const items = array(listingResult["items"]).map(record);
      const ids = items.map((item) => Number(item["product_id"])).filter(Number.isFinite);
      if (!ids.length) break;
      const info = await marketplaceJson("https://api-seller.ozon.ru/v3/product/info/list", credentials, { product_id: ids });
      // Ozon's v3 product/info/list returns `items` at the top level.
      // Accept the nested form too for API gateways that wrap the response.
      const infoItems = array(info["items"] ?? record(info["result"])["items"]);
      for (const item of infoItems.map(record)) {
        const sku = String(item["offer_id"] ?? "").trim();
        if (!sku) continue;
        const catalogSku = String(array(item["barcodes"])[0] ?? sku).trim().slice(0, 120) || sku;
        const images = ozonCatalogImages(item);
        const price = String(record(item["price"])["price"] ?? item["price"] ?? "0").replace(/[^\d.]/g, "");
        result.push({ catalogSku, marketplaceSku: sku, externalProductId: String(item["sku"] ?? item["id"] ?? item["product_id"] ?? ""), productName: String(item["name"] ?? sku), brand: String(item["brand"] ?? ""), description: String(item["description"] ?? ""), images, price: /^\d{1,12}(?:\.\d{1,2})?$/.test(price) && (!item["currency_code"] || item["currency_code"] === "RUB") ? Number(price).toFixed(2) : "0.00", archived: item["is_archived"] === true || item["is_autoarchived"] === true, marketplaceData: JSON.stringify({ offerId: sku, ozonSku: item["sku"] ?? "", productId: item["id"] ?? item["product_id"] ?? "", descriptionCategoryId: item["description_category_id"], barcode: catalogSku !== sku ? catalogSku : "", barcodes: array(item["barcodes"]).filter((value) => typeof value === "string" && value.trim()), attributes: item["attributes"] ?? [] }) });
      }
      const nextId = String(listingResult["last_id"] ?? "");
      if (nextId && nextId === lastId) throw new Error("Ozon: повторный курсор каталога.");
      lastId = nextId;
      if (items.length >= 100 && !lastId) throw new Error("Ozon: отсутствует курсор продолжения каталога.");
      if (!lastId || items.length < 100) break;
    }
    return result;
  }

  for (const archived of [false, true]) {
  let cursor: Record<string, unknown> = { limit: 100 };
  const cursorDate = archived ? "trashedAt" : "updatedAt";
  for (let page = 0; ; page += 1) {
    const response = await marketplaceJson(archived ? "https://content-api.wildberries.ru/content/v2/get/cards/trash" : "https://content-api.wildberries.ru/content/v2/get/cards/list", credentials, {
      settings: { cursor, filter: { withPhoto: -1 } },
    });
    if (!Array.isArray(response["cards"])) throw new Error("ВБ: отсутствует список карточек.");
    const cards = array(response["cards"]).map(record);
    for (const card of cards) {
      const sku = String(card["vendorCode"] ?? "").trim();
      if (!sku) continue;
      const firstSize = record(array(card["sizes"])[0]);
      const catalogSku = String(array(firstSize["skus"])[0] ?? sku).trim().slice(0, 120) || sku;
      const photos = array(card["photos"]).map(record).map((photo) => photo["big"] ?? photo["c246x328"])
        .filter((image): image is string => typeof image === "string" && /^https?:\/\//i.test(image)).slice(0, 5);
      const barcodeSizes = array(card["sizes"]).map(record).map(size => ({
        size: String(size["techSize"] ?? ""),
        codes: array(size["skus"]).filter((value) => typeof value === "string" && value.trim()),
      }));
      result.push({ catalogSku, marketplaceSku: sku, externalProductId: String(card["nmID"] ?? ""), productName: String(card["title"] ?? sku), brand: String(card["brand"] ?? ""), description: String(card["description"] ?? ""), images: photos, price: "0.00", archived, marketplaceData: JSON.stringify({ nmId: card["nmID"] ?? "", subjectId: card["subjectID"] ?? "", barcode: catalogSku !== sku ? catalogSku : "", barcodes: barcodeSizes.flatMap(size => size.codes), barcodeSizes, characteristics: card["characteristics"] ?? [],
        wbDocuments: wbCardDocuments(card.documents, true) ?? null }) });
    }
    const nextCursor = record(response["cursor"]);
    if (cards.length >= 100 && cursor[cursorDate] === nextCursor[cursorDate] && cursor.nmID === nextCursor.nmID) throw new Error("ВБ: повторный курсор каталога.");
    cursor = { limit: 100, [cursorDate]: nextCursor[cursorDate], nmID: nextCursor["nmID"] };
    if (cards.length >= 100 && (!nextCursor[cursorDate] || !nextCursor["nmID"])) throw new Error("ВБ: отсутствует курсор продолжения каталога.");
    if (cards.length < 100) break;
  }
  }
  const pricesBySku = new Map((await loadWbCatalogPrices(credentials)).map(quote => [quote.sku, quote]));
  for (const item of result) {
    const quote = pricesBySku.get(item.marketplaceSku);
    if (!quote) continue;
    item.price = quote.shown;
    item.marketplaceData = JSON.stringify({ ...record(JSON.parse(item.marketplaceData)), priceSetup: quote.setup });
  }
  return result;
}
