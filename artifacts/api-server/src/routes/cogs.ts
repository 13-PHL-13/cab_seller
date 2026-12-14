import { SyncDeferred, SyncRejected } from '../lib/sync-context';
import { queueCatalogRefresh, reserveMarketplaceRequest, savedFinanceWindowSnapshots, sharedDataset, sharedPlatformStock } from '../lib/marketplace-sync';
import { loadOzonPublication, loadWbPublicationErrors, wbPublicationIssue } from '../lib/product-publication-status';

import { and, desc, eq, inArray, or } from "drizzle-orm";
import { Router, type IRouter, type Request, type RequestHandler, type Response } from "express";
import multer from "multer";
import { writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { db, pool, cogsCostHistoryTable, cogsProductsTable, marketplaceConnectionsTable } from "@workspace/db";
import { cogsProductMarketplacesTable } from "@workspace/db/schema";
import { getWildberriesFinanceReport, matchedFinanceAmounts } from "../lib/marketplace-finance";
import { coveredPricingDays, estimateNegativePayout, minimumFinanceWindows, pricingObservations, type PriceProjection } from "../lib/minimum-price-model";
import { getOzonFinanceReport, ozonFinanceDashboardVersion } from "../lib/marketplace-finance-ozon";
import { requireUser } from "../middlewares/requireUser";
import { requireSameOrigin } from "./auth";
import { commerceHistoryCursor, listCommerceHistory, saveCommerceHistory } from "../lib/commerce-history";
import { canApproveCompanyPrices, requireCompanySection, requireCogsEditor, requireCompanyFinance } from "../middlewares/requireCompanyAccess";
import { decryptCredentials } from "../lib/marketplace-credentials";
import { applyCatalogSnapshot } from "../lib/store-catalog";
import { decimalPrice, wbPriceSetup, refreshWbPriceReceipt, sendMarketplacePrice, type PriceReceipt } from "../lib/marketplace-price-edit";
import type { ImportedMarketplaceProduct as CachedMarketplaceProduct, loadOzonCatalogPrices, loadWbCatalogPrices } from "../lib/marketplace-catalog";
import type { MarketingData } from "../lib/marketplace-promotion";
import type { loadOzonProductDocuments } from "../lib/marketplace-documents";
import { loadOzonGeneratedReport, ozonReportWindow } from "../lib/ozon-generated-reports";
import { prepareCardChanges, prepareWbDocumentChange, sendCardChanges, sendWbDocumentChange } from "../lib/marketplace-card-update";
import { parseWholesaleTiers, sendWbWholesale, wholesalePayload, wholesalePrice } from '../lib/wb-wholesale';
import { completedFinanceWindows, dashboardWindow } from "../lib/dashboard-layout";
import {
  createMediaFilename,
  ensureProductMediaDirectory,
  getProductMediaPath,
  removeProductMediaDirectory,
} from "../lib/product-media";
import {
  uploadProductImages,
  uploadProductVideo,
  validateImageSignature,
  validateVideoSignature,
} from "../lib/product-media-upload";

const router: IRouter = Router();
router.use("/cogs", requireUser, requireCompanySection("products"), requireCogsEditor);
const receiveCertificate = multer({ storage: multer.memoryStorage(), limits: { files: 1, fileSize: 10 * 1024 * 1024, fields: 10, fieldSize: 2000 } }).single("file");

router.get("/cogs/label-codes", async (req, res, next) => {
  try {
    const allowed = req.companyPermissions?.storeAccess;
    const { rows } = await pool.query(`
      SELECT p.id AS "productId",p.seller_sku AS sku,p.product_name AS name,
        p.marketplace AS "productMarketplace",c.marketplace,c.barcode
      FROM cogs_products p LEFT JOIN product_label_codes c ON c.product_id=p.id
      WHERE p.company_id=$1 AND ($2::boolean OR EXISTS (
        SELECT 1 FROM marketplace_product_links l WHERE l.product_id=p.id AND l.connection_id=ANY($3::int[])
      )) ORDER BY p.product_name,c.barcode
    `, [companyId(req), !Array.isArray(allowed), Array.isArray(allowed) ? allowed : []]);
    res.setHeader("Cache-Control", "private, no-store").json({ rows });
  } catch (error) { next(error); }
});

router.post("/cogs/label-codes", requireSameOrigin, async (req, res, next) => {
  const codes: unknown = req.body?.codes;
  if (!Array.isArray(codes) || !codes.length || codes.length > 1000 ||
      codes.some((item) => !item || typeof item.productId !== "string" || !validProductId(item.productId) ||
        item.marketplace !== "wildberries" ||
        typeof item.barcode !== "string" || !/^[A-Za-z0-9 .\-+$%/]{1,48}$/.test(item.barcode) || !item.barcode.trim())) {
    res.status(400).json({ error: "Укажите товары и штрихкоды ВБ. За раз можно загрузить до 1000 строк." });
    return;
  }
  try {
    const allowed = req.companyPermissions?.storeAccess;
    const { rows: [result] } = await pool.query<{ forbidden: boolean; inserted: number }>(`
      WITH input AS (
        SELECT DISTINCT "productId"::uuid AS product_id,marketplace,trim(barcode) AS barcode
        FROM jsonb_to_recordset($2::jsonb) AS x("productId" text,marketplace text,barcode text)
      ), valid AS (
        SELECT i.* FROM input i JOIN cogs_products p ON p.id=i.product_id
        WHERE p.company_id=$1 AND p.marketplace IN ('both',i.marketplace)
        AND ($3::boolean OR EXISTS (
          SELECT 1 FROM marketplace_product_links l JOIN marketplace_connections c ON c.id=l.connection_id
          WHERE l.product_id=p.id AND l.connection_id=ANY($4::int[]) AND c.marketplace=i.marketplace
        ))
      ), inserted AS (
        INSERT INTO product_label_codes(product_id,marketplace,barcode)
        SELECT v.* FROM valid v WHERE (SELECT count(*) FROM valid)=(SELECT count(*) FROM input)
        ON CONFLICT DO NOTHING RETURNING product_id
      )
      SELECT (SELECT count(*) FROM valid)<>(SELECT count(*) FROM input) AS forbidden,
        (SELECT count(*)::int FROM inserted) AS inserted
    `, [companyId(req), JSON.stringify(codes), !Array.isArray(allowed), Array.isArray(allowed) ? allowed : []]);
    if (result?.forbidden) { res.status(403).json({ error: "Некоторые товары недоступны на выбранной площадке." }); return; }
    res.json({ inserted: result?.inserted ?? 0 });
  } catch (error) { next(error); }
});

router.post("/cogs/label-codes/generate", requireSameOrigin, async (req, res) => {
  const marketplace = req.body?.marketplace;
  const productId = req.body?.productId;
  if (marketplace !== "wildberries" || typeof productId !== "string" ||
      !validProductId(productId) || typeof req.query.storeId !== "string") {
    res.status(400).json({ error: "Выберите товар и магазин ВБ. Штрихкоды Ozon загружаются из каталога." }); return;
  }
  const connection = await findMarketplaceConnection(req, marketplace);
  if (!connection) { res.status(404).json({ error: "Магазин недоступен." }); return; }
  const allowed = req.companyPermissions?.storeAccess;
  const { rows: [product] } = await pool.query(`
    SELECT 1
    FROM cogs_products p LEFT JOIN marketplace_product_links l
      ON l.product_id=p.id AND l.connection_id=$2 AND l.item->>'archived' IS DISTINCT FROM 'true'
    WHERE p.id=$1 AND p.company_id=$3 AND p.marketplace IN ('both',$4)
      AND ($5::boolean OR l.product_id IS NOT NULL)
  `, [productId, connection.id, companyId(req), marketplace, !Array.isArray(allowed)]);
  if (!product) { res.status(404).json({ error: "Товар недоступен в выбранном магазине." }); return; }
  try {
    const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
    const result = await marketplaceJson("https://content-api.wildberries.ru/content/v2/barcodes", credentials, { count: 1 });
    const barcode = array(result["data"]).find((value): value is string => typeof value === "string" && Boolean(value.trim()));
    if (!barcode) throw Error("ВБ не вернул штрихкод.");
    res.json({ barcode });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Не удалось получить штрихкод." });
  }
});

type Marketplace = "ozon" | "wildberries" | "both";
type Product = typeof cogsProductsTable.$inferSelect;

type ProductInput = {
  marketplace: Marketplace;
  marketplaces: Array<"ozon" | "wildberries">;
  marketplaceSkus: Partial<Record<"ozon" | "wildberries", string>>;
  publicationDrafts: Record<string, unknown>;
  sellerSku: string;
  productName: string;
  unitCost: string;
  characteristics: string;
  unit: string;
  countryOfOrigin: string;
  brand: string;
  salePrice: string;
  description: string;
  images: string;
  videoUrl: string;
};

function validProductId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function ownerId(req: import("express").Request): string {
  if (!req.userId) throw new Error("Authenticated user is missing");
  return req.userId;
}

function companyId(req: import("express").Request): string {
  if (!req.companyId) throw new Error("Active company is missing");
  return req.companyId;
}

function readImages(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function validMediaUrl(value: string, productId?: string): boolean {
  if (/^https?:\/\//i.test(value)) return true;

  const match = /^\/api\/cogs\/([0-9a-f-]{36})\/media\/([0-9a-f-]{36}\.(?:jpg|jpeg|png|webp|mp4|webm))$/i.exec(value);

  return Boolean(
    match &&
    productId &&
    match[1].toLowerCase() === productId.toLowerCase(),
  );
}

function parseBody(body: unknown, productId?: string): ProductInput | null {
  if (!body || typeof body !== "object") return null;

  const value = body as Record<string, unknown>;
  const requestedMarketplaces = Array.isArray(value.marketplaces)
    ? [...new Set(value.marketplaces.filter((item): item is "ozon" | "wildberries" => item === "ozon" || item === "wildberries"))]
    : null;
  const legacyMarketplace = value.marketplace;
  const marketplaces = requestedMarketplaces ?? (legacyMarketplace === "both"
    ? ["ozon", "wildberries"]
    : legacyMarketplace === "ozon" || legacyMarketplace === "wildberries" ? [legacyMarketplace] : []);
  const marketplace = marketplaces.length === 2 ? "both" : marketplaces[0];
  const sellerSku = typeof value.sellerSku === "string" ? value.sellerSku.trim() : "";
  const productName = typeof value.productName === "string" ? value.productName.trim() : "";

  const asText = (key: string, max: number) =>
    typeof value[key] === "string"
      ? (value[key] as string).trim().slice(0, max)
      : "";

  const rawCost = value.unitCost;
  const unitCost = typeof rawCost === "number"
    ? String(rawCost)
    : typeof rawCost === "string"
      ? rawCost.trim()
      : "";

  const rawPrice = value.salePrice;
  const salePrice = typeof rawPrice === "number"
    ? String(rawPrice)
    : typeof rawPrice === "string"
      ? rawPrice.trim()
      : "0";

  const rawImages = value.images;
  const images = Array.isArray(rawImages) ? rawImages : [];

  if (marketplaces.length === 0) return null;
  if (!sellerSku || sellerSku.length > 120 || !productName || productName.length > 240) return null;

  if (
    !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(unitCost) ||
    !Number.isFinite(Number(unitCost)) ||
    Number(unitCost) < 0
  ) return null;

  if (
    !/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(salePrice) ||
    !Number.isFinite(Number(salePrice)) ||
    Number(salePrice) < 0
  ) return null;

  if (
    images.length > 5 ||
    images.some(
      (item) =>
        typeof item !== "string" ||
        item.length > 2048 ||
        !validMediaUrl(item, productId),
    )
  ) return null;

  const videoUrl = asText("videoUrl", 2048);
  if (videoUrl && !validMediaUrl(videoUrl, productId)) return null;

  return {
    marketplace: marketplace as Marketplace,
    marketplaces,
    marketplaceSkus: {
      ozon: typeof (value.marketplaceSkus as Record<string, unknown> | undefined)?.ozon === "string"
        ? String((value.marketplaceSkus as Record<string, unknown>).ozon).trim().slice(0, 120) : "",
      wildberries: typeof (value.marketplaceSkus as Record<string, unknown> | undefined)?.wildberries === "string"
        ? String((value.marketplaceSkus as Record<string, unknown>).wildberries).trim().slice(0, 120) : "",
    },
    publicationDrafts: record(value.publicationDrafts),
    sellerSku,
    productName,
    unitCost: Number(unitCost).toFixed(2),
    characteristics: asText("characteristics", 2000),
    unit: asText("unit", 40) || "шт.",
    countryOfOrigin: asText("countryOfOrigin", 120),
    brand: asText("brand", 160),
    salePrice: Number(salePrice).toFixed(2),
    description: asText("description", 10000),
    images: JSON.stringify(images),
    videoUrl,
  };
}

async function findOwnedProduct(
  productId: string,
  company: string,
): Promise<Product | null> {
  const [product] = await db.select().from(cogsProductsTable).where(
    and(
      eq(cogsProductsTable.id, productId),
      eq(cogsProductsTable.companyId, company),
    ),
  ).limit(1);

  return product ?? null;
}

const requireOwnedProductBeforeUpload: RequestHandler = (req, res, next) => {
  const productId = Array.isArray(req.params.id)
    ? req.params.id[0]
    : req.params.id;

  if (!validProductId(productId)) {
    res.status(400).json({ error: "Некорректный идентификатор товара." });
    return;
  }

  const userId = ownerId(req);

  void findOwnedProduct(productId, companyId(req))
    .then((product) => {
      if (!product) {
        res.status(404).json({ error: "Товар не найден." });
        return;
      }

      next();
    })
    .catch(next);
};

function multerHandler(upload: typeof uploadProductImages): RequestHandler {
  return (req, res, next) => {
    upload(req, res, (error) => {
      if (error) {
        const message = error instanceof Error
          ? error.message
          : "Ошибка загрузки файла.";

        res.status(400).json({ error: message });
        return;
      }

      next();
    });
  };
}

function imageExtension(mime: string): string {
  const extensions: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
  };

  return extensions[mime] ?? "";
}

function videoExtension(mime: string): string {
  const extensions: Record<string, string> = {
    "video/mp4": ".mp4",
    "video/webm": ".webm",
  };

  return extensions[mime] ?? "";
}

function mediaUrl(productId: string, filename: string): string {
  return `/api/cogs/${productId}/media/${filename}`;
}

type ImportedMarketplaceProduct = {
  catalogSku: string;
  marketplaceSku: string;
  externalProductId: string;
  productName: string;
  brand: string;
  description: string;
  images: string[];
  price: string;
  marketplaceData: string;
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function publicationDraft(input: unknown, marketplace: "ozon" | "wildberries") {
  const raw = record(input);
  const field = (value: unknown, max = 128) => typeof value === "string" ? value.trim().slice(0, max) : "";
  const pack = (value: unknown) => {
    const data = record(value);
    return { width: field(data.width), height: field(data.height), depth: field(data.depth), weight: field(data.weight) };
  };
  const attributes = array(raw.attributes).slice(0, 500).flatMap<Record<string, unknown>>(value => {
    const item = record(value);
    const id = Number(item.id);
    if (!Number.isSafeInteger(id) || id <= 0 || marketplace === "ozon" && id === 8229) return [];
    if (marketplace === "wildberries") {
      const clean = typeof item.value === "number" && Number.isFinite(item.value) ? item.value
        : (Array.isArray(item.value) ? item.value : [item.value]).slice(0, 100).map(value => field(value, 2048)).filter(Boolean);
      return typeof clean === "number" || clean.length ? [{ id, value: clean }] : [];
    }
    const values = array(item.values).slice(0, 100).flatMap(value => {
      const entry = record(value);
      const dictionaryId = Number(entry.dictionary_value_id);
      const label = field(entry.value, 4096);
      return Number.isSafeInteger(dictionaryId) && dictionaryId > 0 ? [{ dictionary_value_id: dictionaryId, value: label }]
        : label ? [{ dictionary_value_id: 0, value: label }] : [];
    });
    const complexId = Number(item.complex_id);
    return values.length ? [{ id, complex_id: Number.isSafeInteger(complexId) && complexId > 0 ? complexId : 0, values }] : [];
  });
  return {
    categoryId: field(raw.categoryId, 24), typeId: field(raw.typeId, 24), categoryLabel: field(raw.categoryLabel, 500), attributes,
    ...(marketplace === "ozon" ? {
      package: { ...pack(raw.package), vat: field(record(raw.package).vat) },
      barcode: field(raw.barcode, 64), oldPrice: field(raw.oldPrice, 32), colorImage: field(raw.colorImage, 2048),
    } : {
      dimensions: pack(raw.dimensions),
      sizes: array(raw.sizes).slice(0, 30).map(item => {
        const size = record(item);
        return { techSize: field(size.techSize, 48), wbSize: field(size.wbSize, 48), barcodes: field(size.barcodes, 1500) };
      }),
    }),
  };
}

function marketplaceDraftData(current: string | undefined, draft: unknown, marketplace: "ozon" | "wildberries") {
  if (draft === undefined) return current ?? "{}";
  let previous: Record<string, unknown> = {};
  try { previous = record(JSON.parse(current ?? "{}")); } catch { /* allow older imported links */ }
  return JSON.stringify({ ...previous, publicationDraft: publicationDraft(draft, marketplace) });
}

function publicMarketplaceData(raw: string) {
  try {
    const { priceSetup: _priceSetup, ...data } = record(JSON.parse(raw));
    return JSON.stringify(data);
  } catch { return "{}"; }
}

async function marketplaceJson(url: string, credentials: Record<string, string>, body?: unknown) {
  const response = await fetch(url, {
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

const ozonCategoryCache = new Map<string, { expiresAt: number; categories: Array<Record<string, unknown>> }>();
type MinPriceProduct = { storeId: string; sellerSku: string; externalProductId: string };
type MinPriceSource = {
  revenue: number | null; payout: number | null; payoutRate: number | null;
  projection: PriceProjection | null;
  soldProducts: MinPriceProduct[];
  coveredStoreDays: number; totalStoreDays: number; pending: boolean; error?: string;
} | null;

async function findMarketplaceConnection(req: import("express").Request, marketplace: "ozon" | "wildberries") {
  const value = typeof req.query.storeId === "string" ? Number(req.query.storeId) : null;
  const storeId = value && Number.isInteger(value) && value > 0 ? value : null;
  if (req.query.storeId !== undefined && (!storeId || storeId > 2147483647)) return undefined;
  const allowed = req.companyPermissions?.storeAccess;
  if (storeId && Array.isArray(allowed) && !allowed.includes(String(storeId))) return undefined;
  if (Array.isArray(allowed) && !allowed.length) return undefined;
  const [connection] = await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, companyId(req)),
    eq(marketplaceConnectionsTable.marketplace, marketplace),
    ...(storeId ? [eq(marketplaceConnectionsTable.id, storeId)] : []),
    ...(!storeId && Array.isArray(allowed) ? [inArray(marketplaceConnectionsTable.id, allowed.map(Number))] : []),
  )).limit(1);
  return connection;
}

function flattenOzonCategoryTree(value: unknown): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];
  const visit = (nodes: unknown[], path: string[]) => {
    for (const raw of nodes) {
      const node = record(raw);
      const name = String(node["category_name"] ?? "").trim();
      const nextPath = name ? [...path, name] : path;
      const categoryId = Number(node["description_category_id"]);
      const children = array(node["children"]);
      const types = children.filter((child) => {
        const item = record(child);
        return item["type_id"] !== undefined && !array(item["children"]).length;
      });
      for (const typeRaw of types) {
        const type = record(typeRaw);
        if (!node["disabled"] && !type["disabled"] && Number.isFinite(categoryId) && Number(type["type_id"]) > 0) {
          result.push({ categoryId, typeId: Number(type["type_id"]), categoryName: name, typeName: String(type["type_name"] ?? ""), path: [...nextPath, String(type["type_name"] ?? "")].filter(Boolean).join(" / ") });
        }
      }
      const childCategories = children.filter((child) => record(child)["type_id"] === undefined);
      if (childCategories.length) visit(childCategories, nextPath);
    }
  };
  visit(array(value), []);
  return result;
}

async function getMinPriceSource(req: import("express").Request, marketplace: "ozon" | "wildberries", from: string, to: string, targetStore?: number) {
  const rawStoreId = targetStore ?? (typeof req.query.storeId === "string" ? Number(req.query.storeId) : null);
  const storeId = rawStoreId && Number.isInteger(rawStoreId) && rawStoreId > 0 ? rawStoreId : null;
  if (req.query.storeId !== undefined && !storeId) throw new Error("Выбран некорректный магазин.");
  const allowed = req.companyPermissions?.storeAccess;
  if (storeId && Array.isArray(allowed) && !allowed.includes(String(storeId))) throw new Error("У вашей роли нет доступа к выбранному магазину.");
  if (Array.isArray(allowed) && !allowed.length) return null;
  const connections = await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, companyId(req)), eq(marketplaceConnectionsTable.marketplace, marketplace),
    ...(storeId ? [eq(marketplaceConnectionsTable.id, storeId)] : []),
    ...(!storeId && Array.isArray(allowed) ? [inArray(marketplaceConnectionsTable.id, allowed.map(Number))] : []),
  ));
  if (!connections.length) return null;
  const totals = { revenueCents: 0, payoutCents: 0 };
  const projectionTotals = { commission: 0, rest: 0, netUnits: 0, incomplete: false };
  const soldProducts = new Map<string, MinPriceProduct>();
  let coveredStoreDays = 0;
  let pending = false;
  const errors: string[] = [];
  const ranges = Date.parse(to) - Date.parse(from) >= 30 * 86_400_000 ? minimumFinanceWindows(from, to) : [{ from, to }];
  const latestPeriod = completedFinanceWindows().current;
  for (const connection of connections) {
    type FinanceReport = Awaited<ReturnType<typeof getOzonFinanceReport | typeof getWildberriesFinanceReport>>;
    type FinanceDay = NonNullable<Extract<FinanceReport, { marketplace: 'ozon' }>['dailyDashboard']>[number] |
      NonNullable<Extract<FinanceReport, { marketplace: 'wildberries' }>['dashboardDaily']>[number];
    const days = (report: FinanceReport): readonly FinanceDay[] => {
      if (report.currency && !["RUB", "RUR", "643", "₽"].includes(report.currency.toUpperCase())) return [];
      return (report.marketplace === "wildberries" ? report.dashboardDaily : report.dailyDashboard) ?? [];
    };
    const saved = await savedFinanceWindowSnapshots<FinanceReport>(connection, from, to);
    for (const range of ranges) {
      const span = 1 + (Date.parse(range.to) - Date.parse(range.from)) / 86_400_000;
      const currentSources = saved.filter(({ data, updatedAt }) => updatedAt &&
        (range.to < latestPeriod.from || Date.now() - Date.parse(updatedAt) < 12 * 3600_000) &&
        (data.marketplace === "ozon" ? data.dashboardVersion === ozonFinanceDashboardVersion : data.unitAccrualsVersion === 1));
      let matched = coveredPricingDays(currentSources.map(item => days(item.data)), range);
      if (matched.length < span) {
        let loaded: Awaited<ReturnType<typeof sharedDataset<FinanceReport>>> | undefined;
        try {
          loaded = await sharedDataset<FinanceReport>(connection, "finance",
            marketplace === "wildberries" ? { ...range, sourceVersion: 2 } : range);
          pending ||= ["queued", "running", "waiting"].includes(loaded.sync.state);
          if (loaded.currency && !["RUB", "RUR", "643", "₽"].includes(loaded.currency.toUpperCase())) {
            errors.push(connection.storeName + " · отчёт в другой валюте");
          }
        } catch (error) {
          if (error instanceof SyncDeferred) pending = true;
          else errors.push(connection.storeName + " · " + (error instanceof Error ? error.message : "отчёт недоступен"));
        }
        matched = coveredPricingDays([
          ...(!loaded?.sync.stale && loaded ? [days(loaded)] : []),
          matched,
          ...(loaded?.sync.stale ? [days(loaded)] : []),
          ...saved.map(item => days(item.data)),
        ], range);
      }
      const amounts = matchedFinanceAmounts(matched);
      for (const day of matched) {
        const items = "items" in day ? day.items : day.accruedSales?.items ?? [];
        for (const item of items) {
          if (item.quantity <= 0 || (!item.externalProductId && !item.sellerSku)) continue;
          const identity = { storeId: String(connection.id), sellerSku: item.sellerSku, externalProductId: item.externalProductId };
          soldProducts.set(JSON.stringify([identity.storeId, identity.externalProductId || identity.sellerSku]), identity);
        }
      }
      const projection = pricingObservations(matched);
      projectionTotals.commission += projection.commission;
      projectionTotals.rest += projection.rest;
      projectionTotals.netUnits += projection.netUnits;
      projectionTotals.incomplete ||= projection.incomplete;
      totals.revenueCents += amounts.revenueCents;
      totals.payoutCents += amounts.payoutCents;
      coveredStoreDays += amounts.coveredDays;
    }
  }
  const totalStoreDays = connections.length * (1 + (Date.parse(to) - Date.parse(from)) / 86_400_000);
  const revenue = coveredStoreDays ? totals.revenueCents / 100 : null;
  const payout = coveredStoreDays ? totals.payoutCents / 100 : null;
  const payoutRate = revenue !== null && payout !== null && revenue > 0 && payout > 0 && payout <= revenue ? payout / revenue : null;
  const projection = revenue !== null && payout !== null && payout <= 0 ? estimateNegativePayout(revenue, projectionTotals) : null;
  const error = payoutRate === null && !projection ? [
    coveredStoreDays ? revenue === null || revenue <= 0 ? "Выручка после возвратов должна быть больше нуля."
      : payout === null || payout <= 0 ? "Перечисление неположительное. Для оценки новой цены пока не хватает подтверждённых удержаний и количества продаж."
        : "Сумма к перечислению превышает выручку. Проверьте начисления и период."
      : pending ? "Финансовый отчёт загружается в фоне." : "Нет дат с подтверждёнными начислениями.",
    ...errors,
  ].join(" ") : undefined;
  return { revenue, payout, payoutRate, projection, coveredStoreDays, totalStoreDays, soldProducts: [...soldProducts.values()], pending, error };
}

router.get("/cogs/min-prices", requireCompanyFinance, async (req, res): Promise<void> => {
  const defaults = completedFinanceWindows().current;
  const from = req.query.from ?? defaults.from;
  const to = req.query.to ?? defaults.to;
  const validDate = (value: unknown): value is string => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!validDate(from) || !validDate(to) || from > to || to > defaults.to ||
      Date.parse(to) - Date.parse(from) >= 93 * 86_400_000) {
    res.status(400).json({ error: "Выберите до 93 завершённых дней включительно." });
    return;
  }
  const targetMarginPercent = typeof req.query.targetMarginPercent === "string" ? Number(req.query.targetMarginPercent) : 0;
  if (!Number.isFinite(targetMarginPercent) || targetMarginPercent < 0 || targetMarginPercent > 60) {
    res.status(400).json({ error: "Целевая маржа должна быть от 0 до 60%." }); return;
  }
  const productId = typeof req.query.productId === "string" ? req.query.productId : undefined;
  if (req.query.productId !== undefined && (!productId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(productId))) {
    res.status(400).json({ error: "Выберите корректный товар." }); return;
  }
  try {
    const [products, links] = await Promise.all([
      db.select().from(cogsProductsTable).where(and(eq(cogsProductsTable.companyId, companyId(req)), productId ? eq(cogsProductsTable.id, productId) : undefined)).orderBy(desc(cogsProductsTable.productName)),
      db.select().from(cogsProductMarketplacesTable).where(and(eq(cogsProductMarketplacesTable.companyId, companyId(req)), productId ? eq(cogsProductMarketplacesTable.productId, productId) : undefined)),
    ]);
    if (productId && !products.length) { res.status(404).json({ error: "Товар недоступен." }); return; }
    const sources: Array<["ozon" | "wildberries", MinPriceSource]> = await Promise.all(((["ozon", "wildberries"] as const).map(async (marketplace) => {
      return [marketplace, await getMinPriceSource(req, marketplace, from, to)] as [typeof marketplace, MinPriceSource];
    })));
    const sourceByMarketplace = new Map(sources);
    const linkedByProduct = new Map<string, typeof links>();
    for (const link of links) linkedByProduct.set(link.productId, [...(linkedByProduct.get(link.productId) ?? []), link]);
    const targetMargin = targetMarginPercent / 100;
    const rows = products.map((product) => {
      const linked = linkedByProduct.get(product.id) ?? [];
      const marketplaces = (linked.length ? linked.map((item) => item.marketplace) : product.marketplace === "both" ? ["ozon", "wildberries"] : [product.marketplace])
        .filter((value): value is "ozon" | "wildberries" => value === "ozon" || value === "wildberries");
      return {
        productId: product.id, sellerSku: product.sellerSku, productName: product.productName,
        unitCost: Number(product.unitCost), salePrice: Number(product.salePrice),
        marketplaces: [...new Set(marketplaces)].map((marketplace) => {
          const source = sourceByMarketplace.get(marketplace);
          if (!source) return { marketplace, payoutRate: null, minimumPrice: null, error: "За выбранный период нет данных о реализации." };
          const retained = source.payoutRate ?? source.projection?.retainedRate ?? null;
          if (retained === null) return { marketplace, payoutRate: null, minimumPrice: null, error: source.error };
          if (Number(product.unitCost) <= 0) return { marketplace, payoutRate: source.payoutRate, minimumPrice: null, error: "Укажите себестоимость товара." };
          const effectiveRate = retained - targetMargin;
          const costs = Number(product.unitCost) + (source.projection?.expensesPerUnit ?? 0);
          return { marketplace, payoutRate: source.payoutRate, projection:source.projection,
            minimumPrice: effectiveRate > 0 ? Math.ceil(costs / effectiveRate * 100) / 100 : null,
            error: effectiveRate > 0 ? null : "Целевая маржа должна быть ниже расчётной доли после комиссии." };
        }),
      };
    });
    res.json({ from, to, targetMarginPercent, formula: "unitCost / (выплата / выручка за выбранный период − целевая маржа)", rows,
      sources: Object.fromEntries(sources) });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Не удалось рассчитать минимальные цены." });
  }
});

router.get("/cogs/ozon/categories", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const connection = await findMarketplaceConnection(req, "ozon");
  if (!connection) { res.status(409).json({ error: "Сначала подключите Ozon в настройках." }); return; }
  const cached = ozonCategoryCache.get(companyId(req));
  if (cached && cached.expiresAt > Date.now()) { res.json({ categories: cached.categories }); return; }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const response = await marketplaceJson("https://api-seller.ozon.ru/v1/description-category/tree", credentials, { language: "RU" });
  const root = record(response["result"]);
  const categories = flattenOzonCategoryTree(array(response["result"] ?? root["children"]));
  ozonCategoryCache.set(companyId(req), { categories, expiresAt: Date.now() + 60 * 60 * 1000 });
  res.json({ categories });
});

router.get("/cogs/ozon/attributes", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const categoryId = Number(req.query.categoryId);
  const typeId = Number(req.query.typeId);
  if (!Number.isInteger(categoryId) || categoryId <= 0 || !Number.isInteger(typeId) || typeId <= 0) {
    res.status(400).json({ error: "Укажите корректные категорию и тип товара Ozon." }); return;
  }
  const connection = await findMarketplaceConnection(req, "ozon");
  if (!connection) { res.status(409).json({ error: "Сначала подключите Ozon в настройках." }); return; }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const response = await marketplaceJson("https://api-seller.ozon.ru/v1/description-category/attribute", credentials, {
    description_category_id: categoryId, type_id: typeId, language: "RU",
  });
  const result = response["result"];
  res.json({ attributes: Array.isArray(result) ? result : array(record(result)["attributes"]) });
});

router.get("/cogs/ozon/attribute-values", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const descriptionCategoryId = Number(req.query.categoryId);
  const typeId = Number(req.query.typeId);
  const attributeId = Number(req.query.attributeId);
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  if (![descriptionCategoryId, typeId, attributeId].every((value) => Number.isInteger(value) && value > 0) || search.length < 2) {
    res.status(400).json({ error: "Укажите категорию, тип, атрибут Ozon и не менее двух символов для поиска." }); return;
  }
  const connection = await findMarketplaceConnection(req, "ozon");
  if (!connection) { res.status(409).json({ error: "Сначала подключите Ozon в настройках." }); return; }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const response = await marketplaceJson("https://api-seller.ozon.ru/v1/description-category/attribute/values/search", credentials, {
    attribute_id: attributeId,
    description_category_id: descriptionCategoryId,
    type_id: typeId,
    value: search,
    limit: 100,
  });
  const result = response["result"];
  res.json({ values: Array.isArray(result) ? result : array(record(result)["values"]) });
});

router.get("/cogs/wildberries/subjects", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const connection = await findMarketplaceConnection(req, "wildberries");
  if (!connection) { res.status(409).json({ error: "Сначала подключите Wildberries в настройках." }); return; }
  const search = typeof req.query.search === "string" ? req.query.search.trim().slice(0, 100) : "";
  if (search.length < 2) { res.status(400).json({ error: "Введите не менее двух символов для поиска предмета." }); return; }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const query = new URLSearchParams({ name: search, top: "100", offset: "0" });
  const response = await marketplaceJson(`https://content-api.wildberries.ru/content/v2/object/all?${query}`, credentials);
  res.json({ subjects: array(response["data"] ?? response["result"]) });
});

router.get("/cogs/wildberries/subjects/:subjectId/characteristics", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const subjectId = Number(Array.isArray(req.params.subjectId) ? req.params.subjectId[0] : req.params.subjectId);
  if (!Number.isInteger(subjectId) || subjectId <= 0) { res.status(400).json({ error: "Некорректный ID предмета Wildberries." }); return; }
  const connection = await findMarketplaceConnection(req, "wildberries");
  if (!connection) { res.status(409).json({ error: "Сначала подключите Wildberries в настройках." }); return; }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const response = await marketplaceJson(`https://content-api.wildberries.ru/content/v2/object/charcs/${subjectId}`, credentials);
  res.json({ characteristics: array(response["data"] ?? response["result"]) });
});


router.get("/cogs/documents", async (req, res): Promise<void> => {
  const allowed = req.companyPermissions?.storeAccess;
  const storeId = typeof req.query.storeId === "string" ? Number(req.query.storeId) : null;
  if (req.query.storeId !== undefined && (!storeId || !Number.isInteger(storeId) || storeId < 1 || storeId > 2147483647)) {
    res.status(400).json({ error: "Выберите магазин." }); return;
  }
  const connections = Array.isArray(allowed) && !allowed.length ? [] : await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, companyId(req)),
    inArray(marketplaceConnectionsTable.marketplace, req.query.brands === "1" ? ["ozon"] : ["ozon", "wildberries"]),
    storeId ? eq(marketplaceConnectionsTable.id, storeId) : undefined,
    ...(Array.isArray(allowed) ? [inArray(marketplaceConnectionsTable.id, allowed.map(Number))] : []),
  ));
  const shops = await Promise.all(connections.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName, marketplace: connection.marketplace };
    try {
      if (connection.marketplace === "wildberries") {
        const catalog = await sharedDataset<CachedMarketplaceProduct[]>(connection, "catalog", {});
        const cards = catalog.filter(item => !item.archived && item.marketplaceSku && /^[1-9]\d*$/.test(item.externalProductId)).map(item => {
          const source = record(JSON.parse(item.marketplaceData));
          return { article: item.marketplaceSku, name: item.productName, documents: source.wbDocuments };
        });
        return { ...shop, cards, checkedAt: catalog.sync.updatedAt, stale: catalog.sync.stale };
      }
      return { ...shop, ...await sharedDataset<Awaited<ReturnType<typeof loadOzonProductDocuments>>>(connection, "documents", {}) };
    } catch (error) {
      return { ...shop, error: error instanceof SyncDeferred ? error.message : "Не удалось получить документы магазина. Проверьте доступ API." };
    }
  }));
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ shops, canEdit: ["owner", "admin"].includes(req.companyRole ?? "") || Boolean(req.companyPermissions?.canEditCogs) });
});

router.post("/cogs/documents/wb", requireSameOrigin, async (req, res): Promise<void> => {
  const connection = typeof req.query.storeId === "string" ? await findMarketplaceConnection(req, "wildberries") : undefined;
  if (!connection) { res.status(404).json({ error: "Магазин ВБ недоступен." }); return; }
  if (connection.pausedAt) { res.status(409).json({ error: "Подключение магазина на паузе." }); return; }
  const input = record(req.body);
  const article = typeof input.article === "string" ? input.article.trim() : "";
  const number = typeof input.number === "string" ? input.number.trim() : "";
  const index = input.index;
  const exempt = input.exempt === true;
  const fingerprint = input.fingerprint;
  if (!article || article.length > 160 || (!exempt && (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index > 100 || !number || number.length > 160)) ||
      (fingerprint !== undefined && (typeof fingerprint !== "string" || !/^[a-f\d]{64}$/.test(fingerprint)))) {
    res.status(400).json({ error: "Проверьте артикул и номер документа." }); return;
  }
  const { rows: [card] } = await pool.query<{ externalId: string }>(`
    SELECT external_id AS "externalId" FROM marketplace_product_links
    WHERE connection_id=$1 AND seller_sku=$2 AND NOT COALESCE((item->>'archived')::boolean, false)
  `, [connection.id, article]);
  if (!card || !/^[1-9]\d*$/.test(card.externalId)) { res.status(404).json({ error: "Карточка товара недоступна." }); return; }
  try {
    await reserveMarketplaceRequest(connection, "https://content-api.wildberries.ru/content/v2/get/cards/list");
    const keys = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
    const plan = await prepareWbDocumentChange(keys, article, card.externalId, exempt ? { exempt } : { index: index as number, number });
    if (fingerprint === undefined) {
      res.json({ fingerprint: plan.fingerprint, before: plan.before, after: plan.after }); return;
    }
    if (fingerprint !== plan.fingerprint) { res.status(409).json({ error: "Документы изменились. Постройте предпросмотр заново." }); return; }
    await reserveMarketplaceRequest(connection, "https://content-api.wildberries.ru/content/v2/cards/update");
    await sendWbDocumentChange(keys, plan);
    await queueCatalogRefresh(connection).catch(() => undefined);
    res.json({ submitted: true, message: "ВБ принял данные на проверку. Статус обновится после следующей загрузки каталога." });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 502).json({ error: error instanceof Error ? error.message : "Не удалось сверить документы ВБ." });
  }
});

router.post("/cogs/documents/ozon", (req, res, next) => {
  receiveCertificate(req, res, error => {
    if (error) { res.status(400).json({ error: "Выберите один файл документа размером до 10 МБ." }); return; }
    next();
  });
}, async (req, res): Promise<void> => {
  const connection = typeof req.query.storeId === "string" ? await findMarketplaceConnection(req, "ozon") : undefined;
  if (!connection) { res.status(404).json({ error: "Магазин Ozon недоступен." }); return; }
  const file = req.file;
  const pdf = file?.mimetype === "application/pdf" && file.buffer.toString("ascii", 0, 5) === "%PDF-";
  const image = file && ["image/jpeg", "image/png"].includes(file.mimetype) && validateImageSignature(file);
  if (!file || !pdf && !image) { res.status(400).json({ error: "Выберите PDF, PNG или JPEG размером до 10 МБ." }); return; }
  const body = record(req.body);
  const name = String(body.name ?? "").trim(), number = String(body.number ?? "").trim();
  const certificate_type = String(body.type ?? ""), accordance_type = String(body.accordance ?? "");
  const certificate_country = String(body.country ?? "").trim().toUpperCase();
  const issued = String(body.issued ?? ""), expires = String(body.expires ?? ""), registry = String(body.registry ?? "").trim();
  const date = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
  if (!name || !number || name.length > 100 || number.length > 100 || !/^[A-Z]{2}$/.test(certificate_country) ||
      !["CERTIFICATE_OF_CONFORMITY", "DECLARATION"].includes(certificate_type) ||
      !["EAEU", "NATIONAL"].includes(accordance_type) || !date(issued) || expires && (!date(expires) || expires < issued) ||
      registry && !/^https?:\/\//i.test(registry)) {
    res.status(400).json({ error: "Проверьте тип, номер, страну, даты и ссылку на реестр." }); return;
  }
  const [year, month, day] = expires.split("-").map(Number);
  const extension = pdf ? "pdf" : file.mimetype === "image/png" ? "png" : "jpg";
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  try {
    const response = await fetch("https://api-seller.ozon.ru/v2/product/certificate/create", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000),
      headers: { "Client-Id": credentials.clientId, "Api-Key": credentials.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ params: {
        name, number, certificate_type, accordance_type, certificate_country,
        issue_date: new Date(issued).toISOString(), expired_date: expires ? { date: { year, month, day } } : { infinite: true },
        ...(registry ? { link_to_registry: registry } : {}),
        files: [{ name: "certificate." + extension, file_content: file.buffer.toString("base64") }],
      } }),
    });
    if (!response.ok) { res.status(response.status === 429 ? 429 : 502).json({ error: `Ozon отклонил документ (HTTP ${response.status}).` }); return; }
    const result = record(await response.json());
    const fields = array(result.params).map(record).filter(field => field.state !== "VALID")
      .map(field => ({ field: String(field.name ?? "").slice(0, 140), error: String(field.error ?? "").slice(0, 240) }));
    if (result.status !== "COMPLETED" || !/^[1-9]\d*$/.test(String(result.certificate_id))) {
      res.status(422).json({ error: fields.length ? fields.map(field => `${field.field} — ${field.error || "проверьте значение"}`).join(". ") : "Ozon не завершил создание документа." }); return;
    }
    res.status(201).json({ id: String(result.certificate_id) });
  } catch {
    res.status(502).json({ error: "Ответ Ozon не получен. Перед повторной отправкой проверьте документы в кабинете." });
  }
});

router.post("/cogs/documents/ozon/:certificateId/products", async (req, res): Promise<void> => {
  const connection = typeof req.query.storeId === "string" ? await findMarketplaceConnection(req, "ozon") : undefined;
  if (!connection) { res.status(404).json({ error: "Магазин Ozon недоступен." }); return; }
  const certificateId = Number(req.params.certificateId);
  const skus = [...new Set(array(req.body?.skus))];
  if (!Number.isSafeInteger(certificateId) || certificateId <= 0 || !skus.length || skus.length > 1000 ||
      !skus.every(sku => typeof sku === "string" && /^[1-9]\d{0,18}$/.test(sku))) {
    res.status(400).json({ error: "Выберите документ и товары Ozon из этого магазина." }); return;
  }
  const { rows } = await pool.query<{ sku: string }>(`
    SELECT (item->>'marketplaceData')::jsonb->>'ozonSku' AS sku FROM marketplace_product_links
    WHERE connection_id=$1 AND ((item->>'marketplaceData')::jsonb->>'ozonSku')=ANY($2::text[])
  `, [connection.id, skus]);
  if (new Set(rows.map(row => row.sku)).size !== skus.length) {
    res.status(400).json({ error: "Часть товаров отсутствует в каталоге выбранного магазина." }); return;
  }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  try {
    const response = await fetch("https://api-seller.ozon.ru/v1/product/certificate/bind", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(25_000),
      headers: { "Client-Id": credentials.clientId, "Api-Key": credentials.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ certificate_id: certificateId, skus }),
    });
    const result = record(await response.json().catch(() => null));
    if (!response.ok || result.result === false || array(result.errors).length) {
      res.status(response.status === 429 ? 429 : 502).json({ error: "Ozon не подтвердил привязку всех товаров." }); return;
    }
    res.json({ submitted: true });
  } catch {
    res.status(502).json({ error: "Ответ Ozon не получен. Проверьте привязку в кабинете перед повторной отправкой." });
  }
});

router.get("/cogs/store-catalog", async (req, res): Promise<void> => {
  const company = companyId(req);
  const allowed = req.companyPermissions?.storeAccess;
  const roles = ["owner", "admin"];
  const canEdit = roles.includes(req.companyRole ?? "") || Boolean(req.companyPermissions?.canEditCogs);
  const canSeeFinance = roles.includes(req.companyRole ?? "") || Boolean(req.companyPermissions?.canSeeFinance);
  const storeFilter = typeof req.query.storeId === "string" && /^\d+$/.test(req.query.storeId) ? Number(req.query.storeId) : undefined;
  if (req.query.storeId !== undefined && (!storeFilter || storeFilter > 2147483647)) {
    res.status(400).json({ error: "Выберите корректный магазин." });
    return;
  }
  const connections = Array.isArray(allowed) && !allowed.length ? [] : await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, company),
    inArray(marketplaceConnectionsTable.marketplace,
      req.query.marketplace === "wildberries" || req.query.marketplace === "ozon" ? [req.query.marketplace] : ["ozon", "wildberries"]),
    ...(Array.isArray(allowed) ? [inArray(marketplaceConnectionsTable.id, allowed.map(Number))] : []),
    ...(storeFilter !== undefined ? [eq(marketplaceConnectionsTable.id, storeFilter)] : []),
  ));
  const shops = await Promise.all(connections.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName, marketplace: connection.marketplace };
    try {
      const result = await sharedDataset<Awaited<ReturnType<typeof import("../lib/marketplace-catalog").loadProductsForImport>>>(connection, "catalog", {});
      if (result.sync.state === "ready" && result.sync.updatedAt) await applyCatalogSnapshot(connection, result, result.sync.updatedAt);
      return { ...shop, sync: result.sync };
    } catch (error) {
      return { ...shop, error: error instanceof SyncDeferred ? error.message : "Не удалось загрузить каталог. Проверьте доступ API." };
    }
  }));
  const ozonPrices = new Map<number, Map<string, Awaited<ReturnType<typeof loadOzonCatalogPrices>>[number]>>();
  const buyerPrices = new Map<number, { bySku: Map<string, number>; bySeller: Map<string, number>; updatedAt: string | null; stale: boolean }>();
  const wbPrices = new Map<number, { rows: Map<string, Awaited<ReturnType<typeof loadWbCatalogPrices>>[number]>; updatedAt: string | null }>();
  const buyerStatus: { storeId: number; detail: string }[] = [];
  const withBuyerPrices = canSeeFinance && req.query.prices === "1";
  const promotions = new Map<number, MarketingData["actions"]>();
  if (canSeeFinance && req.query.base !== "1") await Promise.all(connections.filter(connection => connection.marketplace === "ozon").map(async connection => {
    const [priceResult, promotionResult, buyerResult] = await Promise.allSettled([
      sharedDataset<{ rows: Awaited<ReturnType<typeof loadOzonCatalogPrices>> }>(connection, "catalog-prices", {}),
      sharedDataset<MarketingData>(connection, "promotion", dashboardWindow("current")),
      withBuyerPrices ? sharedDataset<Awaited<ReturnType<typeof loadOzonGeneratedReport>>>(connection, "buyer-price", ozonReportWindow()) : null,
    ]);
    if (priceResult.status === "fulfilled") ozonPrices.set(connection.id, new Map(priceResult.value.rows.map(row => [row.sku, row])));
    if (promotionResult.status === "fulfilled") promotions.set(connection.id, promotionResult.value.actions);
    if (buyerResult.status === "fulfilled" && buyerResult.value) {
      buyerPrices.set(connection.id, {
        bySku: new Map(buyerResult.value.rows.filter(row => row.sku).map(row => [row.sku, row.amount])),
        bySeller: new Map(buyerResult.value.rows.filter(row => row.sellerSku && !row.sku).map(row => [row.sellerSku, row.amount])),
        updatedAt: buyerResult.value.sync.updatedAt,
        stale: buyerResult.value.sync.stale,
      });
    } else if (buyerResult.status === "rejected") {
      buyerStatus.push({ storeId: connection.id, detail: buyerResult.reason instanceof SyncDeferred
        ? buyerResult.reason.message : "Цена на сайте недоступна в отчёте Ozon." });
    }
  }));
  if (withBuyerPrices) await Promise.all(connections.filter(connection => connection.marketplace === "wildberries").map(async connection => {
    try {
      const value = await sharedDataset<{ rows: Awaited<ReturnType<typeof loadWbCatalogPrices>> }>(connection, "catalog-prices", {});
      wbPrices.set(connection.id, { rows: new Map(value.rows.map(row => [row.externalId, row])), updatedAt: value.sync.updatedAt });
    } catch { /* The catalog remains available while the price source is loading. */ }
  }));
  const { rows: cards } = await pool.query(`
    SELECT l.connection_id AS "storeId",l.seller_sku AS "sellerSku",l.external_id AS "externalId",
      p.id AS "productId",p.product_name AS "productName",p.seller_sku AS "productSku",l.manual,
      l.item->>'productName' AS "cardName",l.item->'images'->>0 AS image,l.item->>'marketplaceData' AS "marketplaceData",
      (l.item->>'marketplaceData')::jsonb->>'ozonSku' AS "ozonSku",
      COALESCE((l.item->>'archived')::boolean,false) AS archived,
      l.updated_at AS "catalogUpdatedAt",l.visibility_changed_at AS "visibilityChangedAt",
      CASE WHEN $3 THEN l.item->>'price' END AS "sellerPrice",
      CASE WHEN $3 THEN m.minimum_price::text END AS "minimumPrice",
      CASE WHEN $3 THEN h.prices END AS history
    FROM marketplace_product_links l
    JOIN marketplace_connections c ON c.id=l.connection_id
    LEFT JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
    LEFT JOIN product_store_prices m ON m.product_id=p.id AND m.connection_id=c.id
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(x ORDER BY x."capturedAt") AS prices FROM (
        SELECT captured_at AS "capturedAt",seller_price::text AS "sellerPrice"
        FROM marketplace_price_history WHERE connection_id=c.id AND seller_sku=l.seller_sku
        ORDER BY captured_at DESC LIMIT 90
      ) x
    ) h ON $3
    WHERE c.company_id=$1 AND c.id=ANY($2::integer[]) ORDER BY l.seller_sku,c.id
  `, [company, connections.map(connection => connection.id), canSeeFinance]);
  const products = await db.select({ id: cogsProductsTable.id, name: cogsProductsTable.productName, sku: cogsProductsTable.sellerSku })
    .from(cogsProductsTable).where(eq(cogsProductsTable.companyId, company)).orderBy(cogsProductsTable.productName);
  const linkedIds = new Set(cards.map(card => card.productId));
  const stocks = new Map<number, { byArticle: Map<string, number>; partial: boolean; marketplace: string;
    pending: boolean }>();
  if (req.query.stock === "1") await Promise.all(connections.map(async connection => {
    type Stock = { rows: { article?: string; available?: number | null }[]; more?: boolean };
    const warehouseStock = connection.marketplace === "wildberries" ? sharedPlatformStock(connection)
      : sharedDataset<Stock>(connection, "inventory", { inventorySource: "platform-stock", sourceVersion: 4 });
    const reports = await Promise.allSettled([warehouseStock,
      sharedDataset<Stock>(connection, "inventory", { inventorySource: "seller-stock", sourceVersion: 2 })]);
    const byArticle = new Map<string, number>();
    for (const report of reports) {
      if (report.status !== "fulfilled") continue;
      for (const row of report.value.rows) {
        if (!row.article || typeof row.available !== "number" || !Number.isFinite(row.available)) continue;
        const article = String(row.article);
        byArticle.set(article, (byArticle.get(article) ?? 0) + row.available);
      }
    }
    const pending = reports.some(report => report.status === "rejected" ? report.reason instanceof SyncDeferred :
      ["queued", "running", "waiting"].includes(report.value.sync.state));
    stocks.set(connection.id, { byArticle, marketplace: connection.marketplace, pending, partial: reports.some(report =>
      report.status !== "fulfilled" || report.value.more || report.value.sync.stale ||
      report.value.rows.some(row => !row.article || typeof row.available !== "number" || !Number.isFinite(row.available))) });
  }));
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ shops: shops.map(shop => ({ ...shop, stockPending: stocks.get(shop.id)?.pending })), cards: cards.map(card => {
    // Pricing inputs are returned only by the finance-gated price endpoint.
    if (typeof card.marketplaceData === "string") card.marketplaceData = publicMarketplaceData(card.marketplaceData);
    const prices = ozonPrices.get(card.storeId)?.get(card.sellerSku);
    const buyer = buyerPrices.get(card.storeId);
    const wbReport = wbPrices.get(card.storeId);
    const wb = wbReport?.rows.get(card.externalId);
    const stock = stocks.get(card.storeId);
    const stockKey = stock?.marketplace === "ozon" ? card.sellerSku : card.externalId;
    const out = { ...card, buyerPrice: buyer?.bySku.get(card.ozonSku) ?? buyer?.bySeller.get(card.sellerSku) ?? null,
      buyerPriceAt: buyer?.updatedAt ?? null, buyerPriceStale: buyer?.stale ?? false,
      ...(wb?.setup.currency === "RUB" && wb.sizePrices?.length ? { wbSizePrices: wb.sizePrices, wbPriceAt: wbReport?.updatedAt } : {}),
      ...(stock ? { availableStock: stock.byArticle.get(stockKey) ?? (stock.partial || !stockKey ? null : 0), stockPartial: stock.partial } : {}) };
    if (!prices) return out;
    const normalize = (title: string) => title.trim().toLocaleLowerCase("ru");
    const compare = new Set(prices.activePromotions.map(normalize));
    const matches = (promotions.get(card.storeId) ?? []).filter(action => compare.has(normalize(action.name)));
    return { ...out, sellerPrice: prices.price, promotionPrice: prices.activePromotions.length ? prices.promotionPrice : null,
      marketplaceMinimum: prices.marketplaceMinimum, promotion: matches.length === 1 ? { id: matches[0].id, name: matches[0].name } : null };
  }), products: Array.isArray(allowed) ? products.filter(product => linkedIds.has(product.id)) : products, canEdit, canSeeFinance, buyerStatus });
});

router.patch("/cogs/store-catalog/:storeId/link", async (req, res): Promise<void> => {
  const storeId = Number(req.params.storeId);
  const sellerSku = typeof req.body?.sellerSku === "string" ? req.body.sellerSku.trim() : "";
  const productId = req.body?.productId;
  const allowed = req.companyPermissions?.storeAccess;
  if (!Number.isSafeInteger(storeId) || storeId <= 0 || storeId > 2147483647 || !sellerSku ||
      (productId !== null && (typeof productId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(productId)))) {
    res.status(400).json({ error: "Выберите карточку и товар." }); return;
  }
  if (Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return;
  }
  const result = await pool.query(`
    UPDATE marketplace_product_links l SET product_id=$4,manual=true FROM marketplace_connections c
    WHERE l.connection_id=c.id AND c.id=$1 AND c.company_id=$2 AND l.seller_sku=$3
      AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM cogs_products p WHERE p.id=$4 AND p.company_id=c.company_id))
      AND ($4::uuid IS NULL OR $5::integer[] IS NULL OR EXISTS (
        SELECT 1 FROM marketplace_product_links p WHERE p.product_id=$4 AND p.connection_id=ANY($5)
      ))
  `, [storeId, companyId(req), sellerSku, productId, Array.isArray(allowed) ? allowed.map(Number) : null]);
  if (!result.rowCount) { res.status(404).json({ error: "Карточка или товар недоступны." }); return; }
  res.status(204).end();
});

router.get("/cogs/store-catalog/:storeId/minimum/history", requireCompanyFinance, async (req, res): Promise<void> => {
  const storeId = Number(req.params.storeId);
  const sku = typeof req.query.sku === "string" ? req.query.sku.trim() : "";
  if (!Number.isSafeInteger(storeId) || storeId <= 0 || storeId > 2147483647 || !sku || sku.length > 250) {
    res.status(400).json({ error: "Укажите магазин и артикул." }); return;
  }
  const allowed = req.companyPermissions?.storeAccess;
  if (Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return;
  }
  res.set("Cache-Control", "private, no-store");
  res.json(await listCommerceHistory(companyId(req), { kind: 'minimum', storeId, sku, before: commerceHistoryCursor(req.query.before) }));
});

router.put("/cogs/store-catalog/:storeId/minimum", requireCompanyFinance, requireSameOrigin, async (req, res, next): Promise<void> => {
  const storeId = Number(req.params.storeId);
  const sellerSku = typeof req.body?.sellerSku === "string" ? req.body.sellerSku.trim() : "";
  const minimum = typeof req.body?.minimum === "string" ? req.body.minimum.replace(",", ".").trim() : "";
  const allowed = req.companyPermissions?.storeAccess;
  if (!Number.isSafeInteger(storeId) || storeId <= 0 || storeId > 2147483647 || !sellerSku ||
      (minimum && (!/^\d{1,12}(?:\.\d{1,2})?$/.test(minimum) || Number(minimum) <= 0))) {
    res.status(400).json({ error: "Укажите минимальную цену больше нуля или очистите поле." }); return;
  }
  if (Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return;
  }
  const { rows: [card] } = await pool.query(`
    SELECT p.id,c.marketplace,c.store_name AS "storeName"
    FROM marketplace_product_links l JOIN marketplace_connections c ON c.id=l.connection_id
    JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
    WHERE c.id=$1 AND c.company_id=$2 AND l.seller_sku=$3
  `, [storeId, companyId(req), sellerSku]);
  if (!card) { res.status(404).json({ error: "Сначала свяжите карточку с товаром." }); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`store-minimum:${storeId}:${card.id}`]);
    const { rows: [old] } = await client.query(
      "SELECT minimum_price::float AS amount FROM product_store_prices WHERE product_id=$1 AND connection_id=$2 FOR UPDATE",
      [card.id, storeId],
    );
    const amount = minimum ? Number(minimum) : null;
    if ((old?.amount ?? null) !== amount) {
      if (minimum) {
        await client.query(`
          INSERT INTO product_store_prices(product_id,connection_id,minimum_price) VALUES($1,$2,$3)
          ON CONFLICT(product_id,connection_id) DO UPDATE SET minimum_price=EXCLUDED.minimum_price
        `, [card.id, storeId, minimum]);
      } else {
        await client.query("DELETE FROM product_store_prices WHERE product_id=$1 AND connection_id=$2", [card.id, storeId]);
      }
      await saveCommerceHistory(client, companyId(req), req.userId!, [{
        kind: "minimum", sku: sellerSku, scope: card.marketplace === "wildberries" ? "wb" : "ozon",
        storeId, storeName: card.storeName, before: old ? { amount: old.amount, basis: "Минимум магазина" } : null,
        after: amount === null ? null : { amount, basis: "Минимум магазина" },
      }]);
    }
    await client.query("COMMIT");
    res.status(204).end();
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
});

router.get("/cogs/store-catalog/:storeId/price", requireCompanyFinance, handleStorePrice);
router.post("/cogs/store-catalog/:storeId/price", requireCompanyFinance, handleStorePrice);
router.get("/cogs/store-catalog/:storeId/wholesale", requireCompanyFinance, handleWbWholesale);
router.post("/cogs/store-catalog/:storeId/wholesale", requireCompanyFinance, handleWbWholesale);

async function handleWbWholesale(req: Request, res: Response): Promise<void> {
  const write = req.method === 'POST';
  const input = write ? req.body : req.query;
  const sellerSku = typeof input?.sellerSku === 'string' ? input.sellerSku.trim() : '';
  const storeId = Number(req.params.storeId);
  const canSend = canApproveCompanyPrices(req.companyPermissions, req.companyRole);
  if (write && !canSend) { res.status(403).json({ error: 'У вашей роли нет права утверждать цены.' }); return; }
  if (!Number.isInteger(storeId) || storeId <= 0 || storeId > 2147483647 || !sellerSku || sellerSku.length > 256) {
    res.status(400).json({ error: 'Выберите магазин и товар ВБ.' }); return;
  }
  const allowed = req.companyPermissions?.storeAccess;
  if (Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: 'Магазин недоступен.' }); return;
  }
  const [connection] = await db.select().from(marketplaceConnectionsTable).where(and(eq(marketplaceConnectionsTable.id, storeId),
    eq(marketplaceConnectionsTable.companyId, companyId(req)), eq(marketplaceConnectionsTable.marketplace, 'wildberries')));
  if (!connection) { res.status(404).json({ error: 'Магазин ВБ недоступен.' }); return; }
  const { rows: [card] } = await pool.query<{ externalId: string; minimum: string | null; cost: string | null }>(`
    SELECT l.external_id AS "externalId", m.minimum_price::text AS minimum, p.unit_cost::text AS cost
    FROM marketplace_product_links l
    LEFT JOIN product_store_prices m ON m.product_id=l.product_id AND m.connection_id=l.connection_id
    LEFT JOIN cogs_products p ON p.id=l.product_id AND p.company_id=$3
    WHERE l.connection_id=$1 AND l.seller_sku=$2 AND NOT COALESCE((l.item->>'archived')::boolean,false)
  `, [storeId, sellerSku, companyId(req)]);
  const nmId = Number(card?.externalId);
  if (!card || !Number.isSafeInteger(nmId) || nmId <= 0) { res.status(404).json({ error: 'Активная карточка ВБ недоступна.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await sharedDataset<{ rows: Awaited<ReturnType<typeof loadWbCatalogPrices>> }>(connection, 'catalog-prices', { sourceVersion: 2 });
    const row = result.rows.find(item => item.externalId === card.externalId && item.sku === sellerSku);
    const base = row?.discountedRange;
    const tiers = parseWholesaleTiers(row?.wholesale);
    const minimum = decimalPrice(card.minimum) ?? null;
    const cost = decimalPrice(card.cost) ?? null;
    const previous = JSON.stringify(tiers);
    const fingerprint = JSON.stringify([base, tiers, minimum]);
    if (!write) {
      const dates = completedFinanceWindows().current;
      const history = cost ? await getMinPriceSource(req, 'wildberries', dates.from, dates.to, storeId).catch(() => null) : null;
      const payoutRate = history?.payoutRate ?? null;
      res.json({ base, tiers, minimum, cost, payoutRate, dates, fingerprint, canSend: canSend && !result.sync.stale && !!base && !!tiers,
        detail: tiers === undefined ? 'ВБ не передал действующие оптовые уровни. Сверьте их в кабинете или укажите ключ с правами на цены и скидки.'
          : result.sync.stale ? 'Список цен обновляется. Дождитесь свежих данных перед отправкой.' : undefined });
      return;
    }
    const next = parseWholesaleTiers(input?.tiers, true);
    if (!next) { res.status(400).json({ error: 'Количество и процент должны увеличиваться с каждым уровнем.' }); return; }
    if (!tiers || !base || result.sync.stale || input?.fingerprint !== fingerprint) {
      res.status(409).json({ error: 'Уровни скидок или цена изменились. Откройте форму повторно.' }); return;
    }
    if (previous === JSON.stringify(next)) { res.status(409).json({ error: 'Измените уровни скидок перед отправкой.' }); return; }
    if (minimum && next.some(tier => wholesalePrice(base.min, tier.wholesaleDiscount) < minimum) && input?.allowBelowMinimum !== true) {
      res.status(409).json({ error: 'Один из уровней опускает цену ниже вашего минимума. Подтвердите это в форме.' }); return;
    }
    res.json(await sendWbWholesale(connection, nmId, wholesalePayload(tiers, next)));
  } catch (error) {
    if (error instanceof SyncDeferred) res.status(409).json({ error: error.message });
    else if (error instanceof SyncRejected && [401, 403].includes(error.status)) {
      res.status(403).json({ error: 'Для оптовых скидок нужен персональный или сервисный ключ ВБ с правами на цены и скидки.' });
    } else res.status(502).json({ error: 'Не удалось подтвердить оптовые скидки ВБ. Сверьте их в кабинете.' });
  }
}

async function handleStorePrice(req: Request, res: Response): Promise<void> {
  const write = req.method === "POST";
  const input = write ? req.body : req.query;
  const sellerSku = typeof input?.sellerSku === "string" ? input.sellerSku.trim() : "";
  const sizeId = typeof input?.sizeId === "string" ? input.sizeId : "";
  const storeId = Number(req.params.storeId);
  if (!Number.isSafeInteger(storeId) || storeId <= 0 || storeId > 2147483647 || !sellerSku || sellerSku.length > 256 || (sizeId && !/^[1-9]\d*$/.test(sizeId))) {
    res.status(400).json({ error: "Укажите магазин, артикул и размер товара." }); return;
  }
  const allowed = req.companyPermissions?.storeAccess;
  if (Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return;
  }
  const [connection] = await db.select().from(marketplaceConnectionsTable).where(and(eq(marketplaceConnectionsTable.id, storeId),
    eq(marketplaceConnectionsTable.companyId, companyId(req)), inArray(marketplaceConnectionsTable.marketplace, ["ozon", "wildberries"])));
  if (!connection) { res.status(404).json({ error: "Магазин недоступен." }); return; }
  const { rows: [card] } = await pool.query<{ externalId: string; minimum: string | null }>(`
    SELECT l.external_id AS "externalId", m.minimum_price::text AS minimum
    FROM marketplace_product_links l LEFT JOIN product_store_prices m ON m.product_id=l.product_id AND m.connection_id=l.connection_id
    WHERE l.connection_id=$1 AND l.seller_sku=$2 AND NOT COALESCE((l.item->>'archived')::boolean,false)
  `, [storeId, sellerSku]);
  if (!card) { res.status(404).json({ error: "Активная карточка недоступна." }); return; }
  res.setHeader("Cache-Control", "private, no-store");
  const wb = connection.marketplace === "wildberries";
  try {
    const wbSource = wb ? await sharedDataset<{ rows: Awaited<ReturnType<typeof loadWbCatalogPrices>> }>(connection, "catalog-prices", {}) : undefined;
    const wbMatches = wbSource?.rows.filter(item => item.externalId === card.externalId && item.sku === sellerSku) ?? [];
    const setup = wbMatches.length === 1 ? wbPriceSetup(wbMatches[0].setup) : undefined;
    const source = wb ? undefined : await sharedDataset<{ rows: Awaited<ReturnType<typeof loadOzonCatalogPrices>> }>(connection, "catalog-prices", {});
    const matches = source?.rows.filter(item => item.sku === sellerSku) ?? [];
    const listed = matches.length === 1 ? matches[0] : undefined;
    const size = setup?.sizes.find(item => item.id === sizeId);
    const reported = wb ? size?.price : decimalPrice(listed?.price);
    const receipt = !write && wb ? await refreshWbPriceReceipt(connection, sellerSku, sizeId, card.externalId)
      : (await pool.query<PriceReceipt>('SELECT status,task_id AS "taskId",requested_price::text AS "requestedPrice",message,submitted_at AS "submittedAt" FROM marketplace_price_changes WHERE connection_id=$1 AND seller_sku=$2 AND size_id=$3', [storeId, sellerSku, sizeId])).rows[0];
    const lastReport = Date.parse((wbSource ?? source)?.sync.updatedAt ?? "");
    const current = reported && receipt?.status === "applied" && receipt.submittedAt.getTime() > lastReport
      ? decimalPrice(receipt.requestedPrice) ?? reported : reported;
    const ourMinimum = decimalPrice(card.minimum);
    const marketplaceMinimum = decimalPrice(listed?.marketplaceMinimum);
    const oldPrice = decimalPrice(listed?.oldPrice);
    if (!write) {
      res.json({ marketplace: connection.marketplace, current, sizes: setup?.sizes, discount: setup?.discount,
        ourMinimum, marketplaceMinimum, oldPrice, receipt,
        ...(wb && !setup ? { detail: "ВБ не вернул пригодную для изменения цену по этому артикулу. Проверьте цену в кабинете ВБ." }
          : matches.length > 1 ? { detail: "Ozon вернул несколько цен для одного артикула. Уточните нужный вариант в кабинете Ozon." } : {}),
      }); return;
    }
    const requestId = input?.requestId;
    const price = decimalPrice(input?.price);
    if (typeof requestId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId) || !price || (wb && !Number.isInteger(price))) {
      res.status(400).json({ error: wb ? "Введите цену в целых рублях." : "Введите цену больше нуля, до двух знаков после запятой." }); return;
    }
    if (!current || (!wb && sizeId) || (wb && (!/^[1-9]\d*$/.test(card.externalId) || !Number.isSafeInteger(Number(card.externalId))))) {
      res.status(409).json({ error: "Дождитесь загрузки текущей цены и выберите нужный размер." }); return;
    }
    if (current !== decimalPrice(input?.expectedPrice) || (wb && setup?.discount !== input?.expectedDiscount) || price === current) {
      res.status(409).json({ error: "Сверьте текущую цену и скидку перед отправкой. Новая цена должна отличаться от текущей." }); return;
    }
    if (marketplaceMinimum && price < marketplaceMinimum || oldPrice && price >= oldPrice) {
      res.status(409).json({ error: "Новая цена должна быть не ниже минимума Ozon и ниже зачёркнутой цены, если она задана." }); return;
    }
    const afterDiscount = wb ? Math.round(price * (100 - setup!.discount)) / 100 : price;
    if (ourMinimum && afterDiscount < ourMinimum && input?.allowBelowMinimum !== true) {
      res.status(409).json({ error: "Цена ниже вашего минимума. Подтвердите это в форме." }); return;
    }
    const params = [storeId, sellerSku, sizeId, requestId];
    const claimed = await pool.query(`
      INSERT INTO marketplace_price_changes(connection_id,seller_sku,size_id,request_id,requested_price,status)
      VALUES($1,$2,$3,$4,$5,'sending')
      ON CONFLICT(connection_id,seller_sku,size_id) DO UPDATE
      SET request_id=$4,requested_price=$5,submitted_at=now(),next_check_at=now(),status='sending',task_id=NULL,message=NULL,history_confirmed=false
      WHERE marketplace_price_changes.request_id<>$4 AND (marketplace_price_changes.status IN ('applied','rejected','quarantined')
        OR ($6 AND (marketplace_price_changes.status='unknown' OR
          (marketplace_price_changes.status='sending' AND marketplace_price_changes.submitted_at<now()-interval '2 minutes'))))
    `, [...params, price, input?.verifiedInCabinet === true]);
    if (!claimed.rowCount) { res.status(409).json({ error: "Заявка уже отправлена. Проверьте её статус." }); return; }
    let result;
    try { result = await sendMarketplacePrice(connection, { sellerSku, externalId: card.externalId }, price, sizeId, { oldPrice, marketplaceMinimum }); }
    catch (error) {
      result = error instanceof SyncDeferred ? { status: "rejected", message: error.message }
        : { status: "unknown", message: "Результат не подтверждён. Сверьте цену в кабинете площадки." };
    }
    await pool.query(`
      UPDATE marketplace_price_changes SET status=$5,task_id=$6,message=$7,next_check_at=now()+interval '1 minute'
      WHERE connection_id=$1 AND seller_sku=$2 AND size_id=$3 AND request_id=$4
    `, [...params, result.status, result.taskId ?? null, result.message ?? null]);
    res.json({ ...result, requestedPrice: price.toFixed(2) });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 409 : 502).json({ error: error instanceof SyncDeferred ? error.message : "Не удалось проверить цену. Откройте форму повторно." });
  }
}

router.post("/cogs/store-catalog/:storeId/visibility", async (req, res): Promise<void> => {
  const storeId = Number(req.params.storeId);
  const sellerSku = typeof req.body?.sellerSku === "string" ? req.body.sellerSku.trim() : "";
  const archive = req.body?.archive;
  const allowed = req.companyPermissions?.storeAccess;
  if (!Number.isSafeInteger(storeId) || storeId <= 0 || storeId > 2147483647 || !sellerSku || typeof archive !== "boolean") {
    res.status(400).json({ error: "Укажите карточку и действие." }); return;
  }
  if (Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return;
  }
  const { rows } = await pool.query<{ marketplace: string; ciphertext: string; externalId: string; productId: string; archived: boolean }>(`
    SELECT c.marketplace,c.credentials_ciphertext AS ciphertext,l.external_id AS "externalId",
      (l.item->>'marketplaceData')::jsonb->>'productId' AS "productId",COALESCE((l.item->>'archived')::boolean,false) AS archived
    FROM marketplace_product_links l JOIN marketplace_connections c ON c.id=l.connection_id
    WHERE c.id=$1 AND c.company_id=$2 AND l.seller_sku=$3
  `, [storeId, companyId(req), sellerSku]);
  const card = rows[0];
  if (!card) { res.status(404).json({ error: "Карточка недоступна." }); return; }
  if (card.archived === archive) { res.status(409).json({ error: "Карточка уже в выбранном состоянии." }); return; }
  const ozon = card.marketplace === "ozon";
  const id = Number(ozon ? card.productId : card.externalId);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(409).json({ error: "Площадка ещё не передала идентификатор карточки." }); return; }
  const credentials = decryptCredentials<Record<string, string>>(card.ciphertext);
  const url = ozon
    ? "https://api-seller.ozon.ru/v1/product/" + (archive ? "archive" : "unarchive")
    : "https://content-api.wildberries.ru/content/v2/cards/" + (archive ? "delete/trash" : "recover");
  try {
    const response = await fetch(url, {
      method: "POST", body: JSON.stringify(ozon ? { product_id: [id] } : { nmIDs: [id] }),
      headers: { "Content-Type": "application/json", ...(ozon ? { "Client-Id": credentials.clientId, "Api-Key": credentials.apiKey } : { Authorization: credentials.apiKey }) },
      signal: AbortSignal.timeout(20_000), redirect: "error",
    });
    const body = record(await response.json().catch(() => null));
    if (!response.ok || (ozon ? body.result !== true : body.error !== false && response.status !== 204)) {
      const status = response.status === 429 ? "Площадка ограничила запросы. Повторите позже." : "Площадка не подтвердила изменение карточки.";
      res.status(response.status === 429 ? 429 : 502).json({ error: status }); return;
    }
    await pool.query(`
      UPDATE marketplace_product_links l SET item=jsonb_set(item,'{archived}',to_jsonb($4::boolean)),visibility_changed_at=now()
      FROM marketplace_connections c WHERE l.connection_id=c.id AND c.id=$1 AND c.company_id=$2 AND l.seller_sku=$3 AND c.credentials_ciphertext=$5
    `, [storeId, companyId(req), sellerSku, archive, card.ciphertext]);
    res.status(204).end();
  } catch {
    res.status(502).json({ error: "Результат неизвестен. Сверьте статус карточки в кабинете площадки перед повторной отправкой." });
  }
});

router.post("/cogs/:id/update-card", async (req, res): Promise<void> => {
  const productId = String(req.params.id);
  const { storeId, sellerSku, fingerprint } = record(req.body);
  const allowed = req.companyPermissions?.storeAccess;
  if (!validProductId(productId) || typeof storeId !== "number" || !Number.isSafeInteger(storeId) || storeId <= 0 || storeId > 2147483647 ||
      typeof sellerSku !== "string" || !sellerSku || (fingerprint !== undefined && (typeof fingerprint !== "string" || !/^[a-f\d]{64}$/.test(fingerprint)))) {
    res.status(400).json({ error: "Выберите опубликованную карточку магазина." }); return;
  }
  if (Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return;
  }
  const { rows } = await pool.query<{ marketplace: "ozon" | "wildberries"; ciphertext: string; externalId: string; name: string; description: string; brand: string }>(`
    SELECT c.marketplace,c.credentials_ciphertext AS ciphertext,l.external_id AS "externalId",
      p.product_name AS name,p.description,p.brand
    FROM marketplace_product_links l JOIN marketplace_connections c ON c.id=l.connection_id
    JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
    WHERE c.id=$1 AND c.company_id=$2 AND l.seller_sku=$3 AND p.id=$4
      AND c.marketplace IN ('ozon','wildberries') AND COALESCE((l.item->>'archived')::boolean,false)=false
  `, [storeId, companyId(req), sellerSku, productId]);
  const target = rows[0];
  if (!target) { res.status(404).json({ error: "Опубликованная карточка этого магазина недоступна." }); return; }
  try {
    const keys = decryptCredentials<{ apiKey: string; clientId?: string }>(target.ciphertext);
    const plan = await prepareCardChanges(target.marketplace, keys, sellerSku, target.externalId, target);
    if (fingerprint === undefined) { res.json({ fields: plan.fields, fingerprint: plan.fingerprint }); return; }
    if (fingerprint !== plan.fingerprint) {
      res.status(409).json({ error: "Карточка изменилась после предпросмотра. Откройте предпросмотр снова." }); return;
    }
    const message = await sendCardChanges(target.marketplace, keys, sellerSku, plan);
    res.json({ submitted: true, message });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 502).json({ error: error instanceof Error
      ? error.message : "Не удалось проверить состояние карточки." });
  }
});

router.get("/cogs", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const rows = await db.select().from(cogsProductsTable)
    .where(eq(cogsProductsTable.companyId, companyId(req)))
    .orderBy(desc(cogsProductsTable.updatedAt));
  const links = await db.select().from(cogsProductMarketplacesTable)
    .where(eq(cogsProductMarketplacesTable.companyId, companyId(req)));
  const linksByProduct = new Map<string, typeof links>();
  for (const link of links) linksByProduct.set(link.productId, [...(linksByProduct.get(link.productId) ?? []), link]);
  res.json(rows.map((product) => {
    const savedLinks = linksByProduct.get(product.id)?.map(link => ({ ...link, marketplaceData: publicMarketplaceData(link.marketplaceData) }));
    const marketplaces = savedLinks?.length ? savedLinks : (product.marketplace === "both"
      ? [{ marketplace: "ozon", marketplaceSku: product.sellerSku, externalProductId: "", publicationStatus: product.publicationStatus }, { marketplace: "wildberries", marketplaceSku: product.sellerSku, externalProductId: "", publicationStatus: product.publicationStatus }]
      : [{ marketplace: product.marketplace, marketplaceSku: product.sellerSku, externalProductId: "", publicationStatus: product.publicationStatus }]);
    return { ...product, marketplaces };
  }));
});

router.post("/cogs/import/:marketplace", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const marketplace = Array.isArray(req.params.marketplace) ? req.params.marketplace[0] : req.params.marketplace;
  if (marketplace !== "ozon" && marketplace !== "wildberries") {
    res.status(400).json({ error: "Неизвестная торговая площадка." });
    return;
  }
  const connection = await findMarketplaceConnection(req, marketplace);
  if (!connection) {
    res.status(409).json({ error: "Сначала подключите площадку в настройках." });
    return;
  }

  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  let imported: ImportedMarketplaceProduct[];
  try {
    imported = await sharedDataset<ImportedMarketplaceProduct[]>(connection, "catalog", {});
  } catch (error) {
    req.log.warn({ marketplace, err: error }, "Marketplace catalog import request failed");
    if (error instanceof SyncDeferred) res.setHeader('Retry-After', String(Math.max(1,Math.ceil((error.retryAt-Date.now())/1000))));
    res.status(error instanceof SyncDeferred ? 503 : 502).json({
      error: error instanceof Error ? error.message : "Не удалось прочитать каталог площадки.", syncPending: error instanceof SyncDeferred,
    });
    return;
  }
  let created = 0;
  let existing = 0;
  for (const item of imported) {
    const matchConditions = [eq(cogsProductMarketplacesTable.marketplaceSku, item.marketplaceSku)];
    if (item.externalProductId) matchConditions.push(eq(cogsProductMarketplacesTable.externalProductId, item.externalProductId));
    const [linked] = await db.select({ id: cogsProductMarketplacesTable.id, productId: cogsProductMarketplacesTable.productId })
      .from(cogsProductMarketplacesTable).where(and(
        eq(cogsProductMarketplacesTable.companyId, companyId(req)),
        eq(cogsProductMarketplacesTable.marketplace, marketplace),
        or(...matchConditions),
      )).limit(1);
    if (linked) {
      await db.update(cogsProductMarketplacesTable).set({
        externalProductId: item.externalProductId,
        publicationStatus: "published",
        importedAt: new Date(),
        marketplaceData: publicMarketplaceData(item.marketplaceData),
        updatedAt: new Date(),
      }).where(eq(cogsProductMarketplacesTable.id, linked.id));
      existing += 1;
      continue;
    }

    const [sameSku] = await db.select({ id: cogsProductsTable.id })
      .from(cogsProductsTable).where(and(
        eq(cogsProductsTable.companyId, companyId(req)),
        eq(cogsProductsTable.sellerSku, item.catalogSku),
      )).limit(1);
    const product = await db.transaction(async (tx) => {
      let productId = sameSku?.id;
      if (!productId) {
        const [row] = await tx.insert(cogsProductsTable).values({
          ownerId: userId,
          companyId: companyId(req),
          marketplace,
          sellerSku: item.catalogSku,
          productName: item.productName.slice(0, 240),
          unitCost: "0.00",
          salePrice: item.price,
          brand: item.brand.slice(0, 160),
          description: item.description.slice(0, 10_000),
          images: JSON.stringify(item.images),
          publicationStatus: "imported",
        }).returning({ id: cogsProductsTable.id });
        productId = row.id;
        await tx.insert(cogsCostHistoryTable).values({ ownerId: userId, companyId: companyId(req), productId, unitCost: "0.00" });
      }
      await tx.insert(cogsProductMarketplacesTable).values({
        ownerId: userId,
        companyId: companyId(req),
        productId,
        marketplace,
        marketplaceSku: item.marketplaceSku,
        externalProductId: item.externalProductId,
        publicationStatus: "published",
        importedAt: new Date(),
        marketplaceData: publicMarketplaceData(item.marketplaceData),
      }).onConflictDoUpdate({
        target: [cogsProductMarketplacesTable.productId, cogsProductMarketplacesTable.marketplace],
        set: { marketplaceSku: item.marketplaceSku, externalProductId: item.externalProductId, publicationStatus: "published", importedAt: new Date(), marketplaceData: publicMarketplaceData(item.marketplaceData), updatedAt: new Date() },
      });
      return productId;
    });
    if (product) {
      if (sameSku) existing += 1;
      else created += 1;
    }
  }
  await db.update(marketplaceConnectionsTable).set({ lastSyncAt: new Date() })
    .where(eq(marketplaceConnectionsTable.id, connection.id));
  req.log.info({ marketplace, imported: created, existing }, "Catalog products imported");
  res.json({ imported: created, existing });
});

router.post("/cogs/:id/publish/:marketplace", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const marketplace = Array.isArray(req.params.marketplace) ? req.params.marketplace[0] : req.params.marketplace;
  if (!validProductId(productId) || (marketplace !== "ozon" && marketplace !== "wildberries")) {
    res.status(400).json({ error: "Некорректный товар или площадка." });
    return;
  }
  const product = await findOwnedProduct(productId, companyId(req));
  if (!product) { res.status(404).json({ error: "Товар не найден." }); return; }

  const body = record(req.body);
  const explicitShop = typeof req.query.storeId === "string" && body.storePrice !== undefined;
  const storePrice = explicitShop ? String(body.storePrice ?? "").replace(",", ".").trim() : product.salePrice;
  if (explicitShop && (!/^\d{1,12}(?:\.\d{1,2})?$/.test(storePrice) || Number(storePrice) <= 0 ||
      (marketplace === "wildberries" && !Number.isSafeInteger(Number(storePrice))))) {
    res.status(400).json({ error: marketplace === "wildberries" ? "Укажите цену для этого магазина ВБ в целых рублях." : "Укажите цену для этого магазина Ozon больше нуля." }); return;
  }
  const categoryId = String(body["categoryId"] ?? "").trim();
  const typeId = String(body["typeId"] ?? "").trim();
  let attributes: unknown;
  try { attributes = typeof body["attributes"] === "string" ? JSON.parse(body["attributes"]) : body["attributes"]; }
  catch { res.status(400).json({ error: "Атрибуты должны быть корректным JSON-массивом." }); return; }
  if (!categoryId || (marketplace === "ozon" && !typeId) || !Array.isArray(attributes)) {
    res.status(400).json({ error: marketplace === "ozon"
      ? "Для Ozon укажите ID категории, ID типа и JSON-массив обязательных атрибутов."
      : "Для Wildberries укажите ID предмета и JSON-массив обязательных характеристик." });
    return;
  }
  if (!/^\d+$/.test(categoryId) || (typeId && !/^\d+$/.test(typeId))) {
    res.status(400).json({ error: "ID категории, типа или предмета должен быть числом." });
    return;
  }
  const packageFields = record(body.package);
  const width = Number(packageFields.width), height = Number(packageFields.height), depth = Number(packageFields.depth), weight = Number(packageFields.weight);
  const vat = String(packageFields.vat ?? "");
  const validOzonPackage = [width, height, depth, weight].every(value => Number.isInteger(value) && value > 0 && value <= 1000000)
    && ["0", "0.05", "0.07", "0.1", "0.2", "0.22"].includes(vat);
  if (marketplace === "ozon" && (explicitShop || body.package !== undefined) && !validOzonPackage) {
    res.status(400).json({ error: "Укажите габариты упаковки, вес и ставку НДС для Ozon." }); return;
  }
  const images = readImages(product.images);
  if (!images.length) {
    res.status(400).json({ error: "Добавьте хотя бы одну фотографию по общедоступной HTTPS-ссылке перед публикацией." });
    return;
  }
  if (images.some((url) => !/^https:\/\//i.test(url))) {
    res.status(400).json({ error: "Для публикации площадка должна получить общедоступные HTTPS-ссылки на фотографии." });
    return;
  }
  const connection = await findMarketplaceConnection(req, marketplace);
  if (!connection) { res.status(409).json({ error: "Сначала подключите площадку в настройках." }); return; }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const [link] = await db.select().from(cogsProductMarketplacesTable).where(and(
    eq(cogsProductMarketplacesTable.companyId, companyId(req)),
    eq(cogsProductMarketplacesTable.productId, productId),
    eq(cogsProductMarketplacesTable.marketplace, marketplace),
  )).limit(1);
  const marketplaceSku = link?.marketplaceSku || product.sellerSku;
  if (explicitShop) {
    const { rows: duplicate } = await pool.query(`
      SELECT 1 FROM marketplace_product_links WHERE connection_id=$1 AND (product_id=$2 OR seller_sku=$3)
      UNION ALL SELECT 1 FROM marketplace_product_submissions WHERE connection_id=$1 AND product_id=$2
    `, [connection.id, productId, marketplaceSku]);
    if (duplicate.length) { res.status(409).json({ error: "Карточка уже есть в магазине или отправлена на обработку." }); return; }
  }
  const draft = publicationDraft({ ...body, attributes }, marketplace);
  const configuration = { categoryId, ...(typeId ? { typeId } : {}), attributes: draft.attributes };

  let publicationUrl: string;
  let publicationPayload: object;
  if ("barcode" in draft) {
    const ozonImportAttributes = draft.attributes.filter(item => !item.complex_id);
    const complex = new Map<number, Record<string, unknown>[]>();
    for (const item of draft.attributes) {
      const id = Number(item.complex_id);
      if (!id) continue;
      complex.set(id, [...complex.get(id) ?? [], item]);
    }
    if (draft.oldPrice && (!decimalPrice(draft.oldPrice) || Number(draft.oldPrice.replace(",", ".")) <= Number(storePrice))) {
      res.status(400).json({ error: "Зачёркнутая цена Ozon должна быть выше предельной." }); return;
    }
    if (draft.colorImage && !/^https:\/\/\S+$/i.test(draft.colorImage)) {
      res.status(400).json({ error: "Укажите общедоступную HTTPS-ссылку на изображение цвета Ozon." }); return;
    }
    publicationUrl = "https://api-seller.ozon.ru/v3/product/import";
    publicationPayload = {
      items: [{
        offer_id: marketplaceSku,
        name: product.productName,
        description_category_id: Number(categoryId),
        type_id: Number(typeId),
        price: storePrice,
        currency_code: product.currency,
        ...(validOzonPackage ? { width, height, depth, weight, weight_unit: "g", dimension_unit: "mm", vat } : {}),
        images,
        attributes: ozonImportAttributes,
        ...(complex.size ? { complex_attributes: [...complex.values()].map(attributes => ({ attributes })) } : {}),
        ...(draft.barcode ? { barcode: draft.barcode } : {}),
        ...(draft.oldPrice ? { old_price: draft.oldPrice.replace(",", ".") } : {}),
        ...(draft.colorImage ? { color_image: draft.colorImage } : {}),
      }],
    };
  } else {
    const subjectID = Number(categoryId);
    if (!Number.isInteger(subjectID) || subjectID <= 0) {
      res.status(400).json({ error: "ID предмета Wildberries должен быть положительным числом." });
      return;
    }
    const dimensions = draft.dimensions;
    const length = Number(dimensions?.depth), height = Number(dimensions?.height), width = Number(dimensions?.width);
    const weightBrutto = Number(dimensions?.weight.replace(",", "."));
    const hasDimensions = dimensions && Object.values(dimensions).some(Boolean);
    if (hasDimensions && (![length, height, width].every(value => Number.isSafeInteger(value) && value > 0)
      || !/^\d+(?:[.,]\d{1,3})?$/.test(dimensions.weight) || weightBrutto <= 0)) {
      res.status(400).json({ error: "Укажите габариты упаковки ВБ целыми сантиметрами, вес в килограммах до трёх знаков." }); return;
    }
    const sizes = (draft.sizes ?? []).filter(size => size.techSize || size.wbSize || size.barcodes);
    if (sizes.some(size => !size.techSize)) { res.status(400).json({ error: "Укажите размер для каждой строки ВБ." }); return; }
    if (new Set(sizes.map(size => size.techSize.toLocaleLowerCase("ru"))).size !== sizes.length) {
      res.status(400).json({ error: "Размеры ВБ должны различаться." }); return;
    }
    const barcodes = sizes.flatMap(size => size.barcodes.split(/[\s,;]+/).filter(Boolean));
    if (new Set(barcodes).size !== barcodes.length) { res.status(400).json({ error: "Баркоды ВБ должны различаться у разных размеров." }); return; }
    publicationUrl = "https://content-api.wildberries.ru/content/v2/cards/upload";
    publicationPayload = [{
      subjectID,
      variants: [{
        vendorCode: marketplaceSku,
        title: product.productName,
        description: product.description,
        brand: product.brand,
        characteristics: draft.attributes,
        ...(hasDimensions ? { dimensions: { length, width, height, weightBrutto } } : {}),
        sizes: sizes.length ? sizes.map(size => ({
          techSize: size.techSize, ...(size.wbSize ? { wbSize: size.wbSize } : {}),
          ...(size.barcodes ? { skus: size.barcodes.split(/[\s,;]+/).filter(Boolean) } : {}),
          ...(explicitShop ? { price: Number(storePrice) } : {}),
        })) : [{ techSize: "0", ...(explicitShop ? { price: Number(storePrice) } : {}) }],
      }],
    }];
  }

  if (explicitShop) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked", [`publish:${connection.id}:${marketplaceSku}`]);
      if (!rows[0]?.locked) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Карточка уже отправляется в этот магазин." }); return;
      }
      const duplicate = await client.query(`
        SELECT 1 FROM marketplace_product_submissions WHERE connection_id=$1 AND (product_id=$2 OR seller_sku=$3)
      `, [connection.id, productId, marketplaceSku]);
      if (duplicate.rowCount) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "Карточка уже отправлена в этот магазин." }); return;
      }
      const response = await marketplaceJson(publicationUrl, credentials, publicationPayload);
      const provider = record(response.result);
      const taskId = String(provider.task_id ?? provider.taskId ?? "");
      if (marketplace === "ozon" && !/^[1-9]\d*$/.test(taskId)) {
        await client.query("ROLLBACK");
        res.status(502).json({ error: "Ozon не вернул номер задания. Проверьте карточку в кабинете перед повторной отправкой." }); return;
      }
      await client.query(`
        INSERT INTO marketplace_product_submissions(product_id,connection_id,seller_sku,task_id,requested_price)
        VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(product_id,connection_id) DO UPDATE SET seller_sku=EXCLUDED.seller_sku,task_id=EXCLUDED.task_id,
          requested_price=EXCLUDED.requested_price,submitted_at=now()
      `, [productId, connection.id, marketplaceSku, taskId, storePrice]);
      await client.query("COMMIT");
      void sharedDataset(connection, 'product-publication', marketplace === 'ozon' ? { taskId } : {}).catch(() => undefined);
      res.json({ marketplace, externalProductId: taskId, publicationStatus: "submitted" });
    } catch (error) {
      await client.query("ROLLBACK");
      const knownRejection = error instanceof Error && /^Площадка (вернула ошибку|отклонила)/.test(error.message);
      res.status(502).json({ error: knownRejection ? error.message : "Результат неизвестен. Проверьте карточку в кабинете перед повторной отправкой." });
    } finally {
      client.release();
    }
    return;
  }
  const response = await marketplaceJson(publicationUrl, credentials, publicationPayload);
  const resultRecord = record(response["result"]);
  const externalProductId = String(resultRecord["task_id"] ?? resultRecord["taskId"] ?? link?.externalProductId ?? "");
  let existingData: Record<string, unknown> = {};
  try { existingData = link ? record(JSON.parse(link.marketplaceData || "{}")) : {}; } catch { /* replace malformed legacy metadata */ }
  const savedData = JSON.stringify({ ...existingData, ...configuration });
  await db.insert(cogsProductMarketplacesTable).values({
    ownerId: userId, companyId: companyId(req), productId, marketplace, marketplaceSku, externalProductId,
    publicationStatus: "submitted", lastPublishedAt: new Date(), marketplaceData: savedData,
  }).onConflictDoUpdate({
    target: [cogsProductMarketplacesTable.productId, cogsProductMarketplacesTable.marketplace],
    set: { marketplaceSku, externalProductId, publicationStatus: "submitted", lastPublishedAt: new Date(), marketplaceData: savedData, updatedAt: new Date() },
  });
  res.json({ marketplace, externalProductId, publicationStatus: "submitted" });
});

router.post("/cogs/:id/publish/wildberries/media", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!validProductId(productId)) { res.status(400).json({ error: "Некорректный товар." }); return; }
  const product = await findOwnedProduct(productId, companyId(req));
  if (!product) { res.status(404).json({ error: "Товар не найден." }); return; }
  const connection = await findMarketplaceConnection(req, "wildberries");
  if (!connection) { res.status(409).json({ error: "Сначала подключите Wildberries в настройках." }); return; }
  const [link] = await db.select().from(cogsProductMarketplacesTable).where(and(
    eq(cogsProductMarketplacesTable.companyId, companyId(req)),
    eq(cogsProductMarketplacesTable.productId, productId),
    eq(cogsProductMarketplacesTable.marketplace, "wildberries"),
  )).limit(1);
  if (!link?.marketplaceSku) { res.status(409).json({ error: "Сначала отправьте карточку товара на Wildberries." }); return; }
  const images = readImages(product.images);
  if (!images.length || images.some((url) => !/^https:\/\//i.test(url))) {
    res.status(400).json({ error: "Wildberries принимает прямые общедоступные HTTPS-ссылки на фотографии. Добавьте их в карточку товара." }); return;
  }
  const credentials = decryptCredentials<Record<string, string>>(connection.credentialsCiphertext);
  const response = await marketplaceJson("https://content-api.wildberries.ru/content/v2/get/cards/list", credentials, {
    settings: { sort: { ascending: false }, cursor: { limit: 100 }, filter: { textSearch: link.marketplaceSku, withPhoto: -1 } },
  });
  const listings = array(response["cards"] ?? record(response["data"])["cards"]);
  const card = listings.map(record).find((item) => String(item["vendorCode"] ?? "") === link.marketplaceSku);
  const nmId = Number(card?.["nmID"]);
  if (!Number.isInteger(nmId) || nmId <= 0) {
    res.status(409).json({ error: "Карточка ещё обрабатывается Wildberries и пока не появилась в списке. Повторите загрузку фото позже." }); return;
  }
  await marketplaceJson("https://content-api.wildberries.ru/content/v3/media/save", credentials, { nmId, data: images });
  let existingData: Record<string, unknown> = {};
  try { existingData = record(JSON.parse(link.marketplaceData || "{}")); } catch { /* replace malformed legacy metadata */ }
  await db.update(cogsProductMarketplacesTable).set({
    externalProductId: String(nmId),
    marketplaceData: JSON.stringify({ ...existingData, mediaUploadedAt: new Date().toISOString() }),
    updatedAt: new Date(),
  }).where(and(eq(cogsProductMarketplacesTable.productId, productId), eq(cogsProductMarketplacesTable.marketplace, "wildberries")));
  res.json({ nmId, photosUploaded: images.length, publicationStatus: link.publicationStatus });
});

router.get("/cogs/:id/publications", async (req, res): Promise<void> => {
  const productId = req.params.id;
  const company = companyId(req);
  if (!validProductId(productId) || !await findOwnedProduct(productId, company)) {
    res.status(404).json({ error: "Товар не найден." }); return;
  }
  const allowed = req.companyPermissions?.storeAccess;
  const { rows } = await pool.query<{ storeId: number; sellerSku: string; submittedAt: Date; taskId: string }>(`
    SELECT s.connection_id AS "storeId", s.seller_sku AS "sellerSku", s.submitted_at AS "submittedAt", s.task_id AS "taskId"
    FROM marketplace_product_submissions s
    JOIN marketplace_connections c ON c.id=s.connection_id
    WHERE s.product_id=$1 AND c.company_id=$2
      AND ($3::integer[] IS NULL OR c.id=ANY($3::integer[]))
  `, [productId, company, Array.isArray(allowed) ? allowed.map(Number) : null]);
  const connections = rows.length ? await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, company), inArray(marketplaceConnectionsTable.id, rows.map(row => row.storeId)),
  )) : [];
  const submissions = await Promise.all(rows.map(async ({ taskId, ...entry }) => {
    const connection = connections.find(item => item.id === entry.storeId);
    if (!connection) return entry;
    try {
      if (connection.marketplace === 'ozon' && /^[1-9]\d*$/.test(taskId)) {
        const report = await sharedDataset<Awaited<ReturnType<typeof loadOzonPublication>>>(connection, 'product-publication', { taskId });
        const item = report.items.find(row => row.sellerSku === entry.sellerSku);
        return item ? { ...entry, status: item.status, issues: item.issues } : entry;
      }
      if (connection.marketplace === 'wildberries') {
        const report = await sharedDataset<Awaited<ReturnType<typeof loadWbPublicationErrors>>>(connection, 'product-publication', {});
        const issue = wbPublicationIssue(report.items, entry.sellerSku, entry.submittedAt);
        if (issue) return { ...entry, status: 'issue', issues: issue.issues };
        if (report.partial) return { ...entry, detail: 'ВБ передал не все ошибки публикации. Проверяем карточку по каталогу.' };
      }
      return entry;
    } catch (error) {
      return { ...entry, detail: error instanceof SyncDeferred || error instanceof SyncRejected
        ? error.message : 'Статус карточки пока недоступен.' };
    }
  }));
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ submissions });
});

router.get("/cogs/:id/history", async (req, res): Promise<void> => {
  const userId = ownerId(req);
  const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (!validProductId(productId)) {
    res.status(400).json({ error: "Некорректный идентификатор товара." });
    return;
  }

  const product = await findOwnedProduct(productId, companyId(req));

  if (!product) {
    res.status(404).json({ error: "Товар не найден." });
    return;
  }

  const rows = await db.select().from(cogsCostHistoryTable)
    .where(and(
      eq(cogsCostHistoryTable.productId, productId),
      eq(cogsCostHistoryTable.companyId, companyId(req)),
    ))
    .orderBy(desc(cogsCostHistoryTable.effectiveAt));

  res.json(rows);
});

router.post("/cogs", async (req, res): Promise<void> => {
  const parsed = parseBody(req.body);

  if (!parsed) {
    res.status(400).json({ error: "Проверьте площадку, артикул, название и себестоимость." });
    return;
  }

  const userId = ownerId(req);
  const { marketplaces, marketplaceSkus, publicationDrafts, ...productValues } = parsed;

  const [existing] = await db.select({ id: cogsProductsTable.id })
    .from(cogsProductsTable)
    .where(and(
      eq(cogsProductsTable.companyId, companyId(req)),
      eq(cogsProductsTable.marketplace, parsed.marketplace),
      eq(cogsProductsTable.sellerSku, parsed.sellerSku),
    ))
    .limit(1);

  if (existing) {
    res.status(409).json({ error: "Такой артикул для выбранной площадки уже есть." });
    return;
  }

  const [created] = await db.transaction(async (tx) => {
    const [product] = await tx.insert(cogsProductsTable)
      .values({ ownerId: userId, companyId: companyId(req), ...productValues })
      .returning();

    await tx.insert(cogsCostHistoryTable).values({
      ownerId: userId,
      companyId: companyId(req),
      productId: product.id,
      unitCost: parsed.unitCost,
    });

    await tx.insert(cogsProductMarketplacesTable).values(marketplaces.map((marketplace) => ({
      ownerId: userId,
      companyId: companyId(req),
      productId: product.id,
      marketplace,
      marketplaceSku: marketplaceSkus[marketplace] || parsed.sellerSku,
      marketplaceData: marketplaceDraftData(undefined, publicationDrafts[marketplace], marketplace),
    }))).onConflictDoNothing();

    return [{ ...product, marketplaces: marketplaces.map((marketplace) => ({
      marketplace,
      marketplaceSku: marketplaceSkus[marketplace] || parsed.sellerSku,
      marketplaceData: marketplaceDraftData(undefined, publicationDrafts[marketplace], marketplace),
      externalProductId: "",
      publicationStatus: "draft",
    })) }];
  });

  res.status(201).json(created);
});

router.put("/cogs/:id", async (req, res): Promise<void> => {
  const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (!validProductId(productId)) {
    res.status(400).json({ error: "Некорректный идентификатор товара." });
    return;
  }

  const parsed = parseBody(req.body, productId);

  if (!parsed) {
    res.status(400).json({ error: "Проверьте данные товара и адреса медиафайлов." });
    return;
  }

  const userId = ownerId(req);
  const { marketplaces, marketplaceSkus, publicationDrafts, ...productValues } = parsed;
  const existing = await findOwnedProduct(productId, companyId(req));

  if (!existing) {
    res.status(404).json({ error: "Товар не найден." });
    return;
  }

  const [conflict] = await db.select({ id: cogsProductsTable.id })
    .from(cogsProductsTable)
    .where(and(
      eq(cogsProductsTable.companyId, companyId(req)),
      eq(cogsProductsTable.marketplace, parsed.marketplace),
      eq(cogsProductsTable.sellerSku, parsed.sellerSku),
    ))
    .limit(1);

  if (conflict && conflict.id !== existing.id) {
    res.status(409).json({ error: "Такой артикул для выбранной площадки уже есть." });
    return;
  }

  const [updated] = await db.transaction(async (tx) => {
    const [product] = await tx.update(cogsProductsTable)
      .set({ ...productValues, updatedAt: new Date() })
      .where(and(
        eq(cogsProductsTable.id, existing.id),
        eq(cogsProductsTable.companyId, companyId(req)),
      ))
      .returning();

    if (existing.unitCost !== parsed.unitCost) {
      await tx.insert(cogsCostHistoryTable).values({
        ownerId: userId,
        companyId: companyId(req),
        productId: existing.id,
        unitCost: parsed.unitCost,
      });
    }

    const currentLinks = await tx.select().from(cogsProductMarketplacesTable)
      .where(eq(cogsProductMarketplacesTable.productId, existing.id));
    for (const link of currentLinks) {
      if (link.publicationStatus === "draft" && !marketplaces.includes(link.marketplace as "ozon" | "wildberries")) {
        await tx.delete(cogsProductMarketplacesTable).where(eq(cogsProductMarketplacesTable.id, link.id));
      }
    }
    for (const marketplace of marketplaces) {
      const marketplaceSku = marketplaceSkus[marketplace] || parsed.sellerSku;
      const existingLink = currentLinks.find(link => link.marketplace === marketplace);
      const marketplaceData = marketplaceDraftData(existingLink?.marketplaceData, publicationDrafts[marketplace], marketplace);
      await tx.insert(cogsProductMarketplacesTable).values({
        ownerId: userId, companyId: companyId(req), productId: existing.id, marketplace, marketplaceSku, marketplaceData,
      }).onConflictDoUpdate({
        target: [cogsProductMarketplacesTable.productId, cogsProductMarketplacesTable.marketplace],
        set: { marketplaceSku, marketplaceData, updatedAt: new Date() },
      });
    }

    const links = await tx.select().from(cogsProductMarketplacesTable)
      .where(eq(cogsProductMarketplacesTable.productId, existing.id));
    return [{ ...product, marketplaces: links }];
  });

  res.json(updated);
});

// Загрузка фотографий. Файлы сначала проверяются в памяти.
router.post(
  "/cogs/:id/media/images",
  requireOwnedProductBeforeUpload,
  multerHandler(uploadProductImages),
  async (req, res): Promise<void> => {
    const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!validProductId(productId)) {
      res.status(400).json({ error: "Некорректный идентификатор товара." });
      return;
    }

    const userId = ownerId(req);
    const product = await findOwnedProduct(productId, companyId(req));

    if (!product) {
      res.status(404).json({ error: "Товар не найден." });
      return;
    }

    const files = (req.files ?? []) as Express.Multer.File[];
    if (!files.length) {
      res.status(400).json({ error: "Выберите хотя бы одну фотографию." });
      return;
    }

    if (files.some((file) => !validateImageSignature(file))) {
      res.status(400).json({ error: "Содержимое одного из файлов не соответствует формату изображения." });
      return;
    }

    const currentImages = readImages(product.images);

    if (currentImages.length + files.length > 5) {
      res.status(400).json({ error: "У товара может быть не более пяти фотографий." });
      return;
    }

    const directory = await ensureProductMediaDirectory(userId, productId);
    const savedPaths: string[] = [];

    try {
      for (const file of files) {
        const filename = createMediaFilename(imageExtension(file.mimetype));
        const destination = path.join(directory, filename);

        await writeFile(destination, file.buffer, { flag: "wx" });
        savedPaths.push(mediaUrl(productId, filename));
      }

      const updatedImages = [...currentImages, ...savedPaths];

      const [updated] = await db.update(cogsProductsTable)
        .set({
          images: JSON.stringify(updatedImages),
          updatedAt: new Date(),
        })
        .where(and(
          eq(cogsProductsTable.id, productId),
          eq(cogsProductsTable.companyId, companyId(req)),
        ))
        .returning();

      res.json(updated);
    } catch (error) {
      for (const url of savedPaths) {
        const filename = url.split("/").pop();
        if (filename) {
          await unlink(getProductMediaPath(userId, productId, filename)).catch(() => {});
        }
      }

      throw error;
    }
  },
);

// Загрузка видео. Новое видео заменяет старое.
router.post(
  "/cogs/:id/media/video",
  requireOwnedProductBeforeUpload,
  multerHandler(uploadProductVideo),
  async (req, res): Promise<void> => {
    const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    if (!validProductId(productId)) {
      res.status(400).json({ error: "Некорректный идентификатор товара." });
      return;
    }

    const userId = ownerId(req);
    const product = await findOwnedProduct(productId, companyId(req));

    if (!product) {
      res.status(404).json({ error: "Товар не найден." });
      return;
    }

    const file = req.file;

    if (!file) {
      res.status(400).json({ error: "Выберите видеофайл." });
      return;
    }

    if (!validateVideoSignature(file)) {
      res.status(400).json({ error: "Содержимое файла не соответствует формату видео." });
      return;
    }

    const directory = await ensureProductMediaDirectory(userId, productId);
    const filename = createMediaFilename(videoExtension(file.mimetype));
    const destination = path.join(directory, filename);

    await writeFile(destination, file.buffer, { flag: "wx" });

    try {
      const [updated] = await db.update(cogsProductsTable)
        .set({
          videoUrl: mediaUrl(productId, filename),
          updatedAt: new Date(),
        })
        .where(and(
          eq(cogsProductsTable.id, productId),
          eq(cogsProductsTable.companyId, companyId(req)),
        ))
        .returning();

      if (product.videoUrl.startsWith(`/api/cogs/${productId}/media/`)) {
        const oldFilename = product.videoUrl.split("/").pop();

        if (oldFilename) {
          await unlink(getProductMediaPath(userId, productId, oldFilename)).catch(() => {});
        }
      }

      res.json(updated);
    } catch (error) {
      await unlink(destination).catch(() => {});
      throw error;
    }
  },
);

// Защищённая выдача файла.
router.get("/cogs/:id/media/:filename", async (req, res, next): Promise<void> => {
  const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const filename = req.params.filename;

  if (!validProductId(productId)) {
    res.status(400).json({ error: "Некорректный идентификатор товара." });
    return;
  }

  const userId = ownerId(req);
  const product = await findOwnedProduct(productId, companyId(req));

  if (!product) {
    res.status(404).json({ error: "Товар не найден." });
    return;
  }

  const expectedUrl = mediaUrl(productId, filename);
  const belongsToProduct =
    readImages(product.images).includes(expectedUrl) ||
    product.videoUrl === expectedUrl;

  if (!belongsToProduct) {
    res.status(404).json({ error: "Файл не найден." });
    return;
  }

  let filePath: string;

  try {
    filePath = getProductMediaPath(userId, productId, filename);
  } catch {
    res.status(400).json({ error: "Некорректное имя файла." });
    return;
  }

  res.sendFile(filePath, (error) => {
    if (error) next(error);
  });
});

// Удаление одной фотографии или видео.
router.delete("/cogs/:id/media", async (req, res): Promise<void> => {
  const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (!validProductId(productId)) {
    res.status(400).json({ error: "Некорректный идентификатор товара." });
    return;
  }

  const userId = ownerId(req);
  const product = await findOwnedProduct(productId, companyId(req));

  if (!product) {
    res.status(404).json({ error: "Товар не найден." });
    return;
  }

  const body = req.body as { type?: unknown; filename?: unknown } | undefined;
  const type = body?.type;
  const filename = body?.filename;

  if (
    (type !== "image" && type !== "video") ||
    typeof filename !== "string"
  ) {
    res.status(400).json({ error: "Некорректные параметры удаления." });
    return;
  }

  const expectedUrl = mediaUrl(productId, filename);
  const images = readImages(product.images);
  let updatedImages = images;
  let updatedVideo = product.videoUrl;

  if (type === "image" && images.includes(expectedUrl)) {
    updatedImages = images.filter((url) => url !== expectedUrl);
  } else if (type === "video" && product.videoUrl === expectedUrl) {
    updatedVideo = "";
  } else {
    res.status(404).json({ error: "Медиафайл не найден." });
    return;
  }

  const [updated] = await db.update(cogsProductsTable)
    .set({
      images: JSON.stringify(updatedImages),
      videoUrl: updatedVideo,
      updatedAt: new Date(),
    })
    .where(and(
      eq(cogsProductsTable.id, productId),
      eq(cogsProductsTable.companyId, companyId(req)),
    ))
    .returning();

  await unlink(getProductMediaPath(userId, productId, filename)).catch(() => {});

  res.json(updated);
});

router.delete("/cogs/:id", async (req, res): Promise<void> => {
  const productId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

  if (!validProductId(productId)) {
    res.status(400).json({ error: "Некорректный идентификатор товара." });
    return;
  }

  const userId = ownerId(req);

  const deleted = await db.delete(cogsProductsTable)
    .where(and(
      eq(cogsProductsTable.id, productId),
      eq(cogsProductsTable.companyId, companyId(req)),
    ))
    .returning({ id: cogsProductsTable.id });

  if (!deleted.length) {
    res.status(404).json({ error: "Товар не найден." });
    return;
  }

  await removeProductMediaDirectory(userId, productId).catch(() => {});

  res.sendStatus(204);
});

export default router;
