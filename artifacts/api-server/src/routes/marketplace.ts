import { confirmedPhotoIntervals, countPhotoIntervalOrders, summarizePhotoIntervals, type PhotoConfirmation } from "../lib/photo-interval-orders";
import { SyncDeferred, SyncRejected, marketplaceSyncTime, mergeSyncStatuses, savedSyncProblem } from '../lib/sync-context';
import { auditSignalHistory, savedReplenishmentSignals } from '../lib/audit-signal-history';
import { ozonOrdersToday, sharedSalesOrders, sharedPlatformStock, sharedDataset, sharedPromotion, sharedSnapshot, sharedWbCampaignOrders, savedFinanceWindows, savedFinanceWindowSnapshots, savedWbCampaignBidRecommendations, savedMarketplaceActions, datasetStatuses, marketplaceWorkerStatus, reserveMarketplaceRequest, sellerDatasetRevision, queueSellerStockRefresh, queueSellerActionsRefresh, queueCampaignRefresh, queueActionProductsRefresh, queueWbClusterRefresh, type CampaignOrders, type SyncStatus } from '../lib/marketplace-sync';
import { getOzonFinanceReport, getOzonMarketplaceBuyoutCsv, ozonBuyoutReportUrl } from "../lib/marketplace-finance-ozon";
import { getWildberriesFinanceReport, type LedgerOperation } from "../lib/marketplace-finance";
import {
  ConnectOzonBody,
  ConnectOzonResponse,
  ConnectWildberriesBody,
  ConnectWildberriesResponse,
  DisconnectMarketplaceParams,
  GetMarketplaceDashboardQueryParams,
  GetMarketplaceDashboardResponse,
  ListMarketplaceConnectionsResponse,
} from "@workspace/api-zod";
import { db, pool, cogsCostHistoryTable, cogsProductsTable, marketplaceConnectionsTable, sellerExpensesTable } from "@workspace/db";
import { financeOverviewDays, financeSnapshot, type FinanceBalance } from '../lib/finance-overview';
import { routerBalance } from '../lib/ai-balance';
import { completedFinanceWindows, dashboardRevenueReport, dashboardWindow, dashboardStoreData, moscowDate } from '../lib/dashboard-layout';
import { applyWbOrderFeed, wbOrderFeedWindow, type loadWbOrderFeed, type OrderSource } from '../lib/marketplace-orders';
import { campaignEarlyMinutes, campaignOrderCoverage, campaignOrderHours, campaignOrderSources, campaignScheduleHours, latestCampaignStatus, ozonPlanningWindow, type CampaignEarlyMinutes } from '../lib/wb-campaign-planning';
import { campaignEarlyMinutesSql, campaignScheduleTable, canScheduleCampaign, disableCampaignSchedule, saveCampaignSchedule, withCampaignScheduleLock, type SchedulePlatform } from '../lib/campaign-schedule';
import { nextCampaignInterval } from '../lib/campaign-schedule-timing';
import { campaignActivity, isCampaignTimeCommand, latestCampaignStates, observeCampaignActivity, observedCampaignChanges, recordCampaignCommand } from '../lib/campaign-activity';
import { PHOTO_BYTES, PHOTO_ROTATION_MINUTES, photoCatalogCard, photoHash, photoSize, photoTestDay, photoTestDuration, photoType, photoUploadFormat, validWbPhotoId } from '../lib/wb-photo-plan';
import type { loadOzonPhotoCategories } from '../lib/marketplace-catalog';
import { loadPhotoTestPrimary, ozonPhotoDeliveryAvailable, PhotoSourceUnavailable, PhotoTestNeedsReview } from '../lib/wb-photo-tests';
import type { loadAttention } from '../lib/marketplace-attention';
import type { loadOzonInboxCounter } from '../lib/ozon-subscription';
import { ozonReviewEntriesVersion, confirmedOzonInboxReply, isOzonInboxCursor, isOzonInboxFeature, isOzonReviewStatus, prepareOzonInboxReply, type loadOzonInboxEntries } from '../lib/ozon-inbox';
import { canSendOzonReviewReplies, OzonReviewError, ozonReviewAccess, ozonReviewProducts, pendingOzonReviewReplies, readOzonReviewComments, readOzonReviewReplySettings,
  sendOzonReviewReply, writeOzonReviewReplySettings } from '../lib/ozon-review-replies';
import { isInboxTab, wbReply, type loadInbox, type loadChatEvents } from '../lib/marketplace-inbox';
import { readWbReviewReplySettings, writeWbReviewReplySettings } from '../lib/wb-review-replies';
import { inventorySources, platformStockAmounts, loadOzonPickupBarcode, ozonPickupBarcodeUrl, supplyDetailSources, wbDeliverySources, wbPickupReturnWindow, wbStockSummaryWindow, type InventorySource, type SupplyDetailSource, type loadInventory, type loadSupplyDetail } from '../lib/marketplace-inventory';
import { changeMarketplaceStock, validateStockChange } from '../lib/marketplace-stock-edit';
import { readWbFbsSupply, changeWbFbsSupply } from '../lib/wb-fbs-supply';
import { WbDraftError, changeWbSupplyDraft, checkWbDraftChange, listWbSupplyDrafts, validWbDraftId } from '../lib/wb-supply-drafts';
import { isQualitySource, qualitySources, wbQualityAccrual, type loadQuality } from '../lib/marketplace-quality';
import type { loadMarketplaceNotices } from '../lib/marketplace-notices';
import { documentId, documentExtension, getWbFinanceDocument, wbDocumentUrl, type loadWbFinanceDocuments } from '../lib/wb-finance-documents';
import { changeOzonSellerActionActivity, loadOzonVoucherLink, ozonVoucherUrl, saveOzonSellerAction, sellerActionCommand, type loadOzonSellerActions, type loadOzonSellerActionProducts } from '../lib/ozon-seller-actions';
import { matchOzonPaidOrders, type PaidOrder } from '../lib/ozon-paid-orders';
import { prepareCardChanges, sendCardChanges } from '../lib/marketplace-card-update';
import { actionProductBatch, actionProductCommand, actionProductCommands, actionProductListReady, campaignActions, campaignCommand, canSetWbClusterBid, isOzonClickCampaign, loadWbClusterSettings, wbClusterCommand, ozonBudgetMode, submitActionProductCommand, submitActionProductCommands, submitCampaignCommand, type Campaign, type CampaignDetailsData, type loadActionProducts, type loadOzonSearchTerms, type loadWbSearchTerms } from '../lib/marketplace-promotion';
import { checkOzonRealizationReport, downloadReport, loadOzonGeneratedReport, loadOzonFinanceDocument, loadOzonPlacementFile, ozonFinanceDocumentTypes, ozonPlacementReportParams, ozonReportWindow } from '../lib/ozon-generated-reports';
import { placementReportColumns } from '../lib/ozon-report-table';
import { createOzonDirectDraft, directSupplyRequest, directSupplyTarget, getOzonDirectDraft, getOzonDirectSupplyStatus,
  getOzonDirectTimeslots, requestOzonDirectSupply, getOzonSupplySlots, changeOzonSupplySlot, getOzonSupplySlotStatus } from '../lib/ozon-direct-supply';
import type { loadOzonAdvertisingPhrases } from '../lib/ozon-ad-phrases';
import type { MarketplaceConnection } from '@workspace/db';
import { cogsProductMarketplacesTable } from "@workspace/db/schema";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { requireSameOrigin } from './auth';
import { AI_CONNECTION_ID, createAiChatRouter, type AiAssistantCredentials } from './ai-chat';
import { requireAiPilot } from '../lib/ai-pilot';
import { requireUser } from "../middlewares/requireUser";
import { canReadCompanyFinance, requireCompanyFinance, requireCompanySection, requireMarketplaceAccess } from "../middlewares/requireCompanyAccess";
import {
  decryptCredentials,
  encryptCredentials,
} from "../lib/marketplace-credentials";
import {
  periodDates,
  verifyOzonCredentials,
  verifyWildberriesCredentials,
  type MarketplaceSnapshot,
} from "../lib/marketplace-data";

import { parsePerformanceCredentials, verifyPerformanceCredentials, performanceConfigured, type OzonStoreCredentials } from "../lib/ozon-performance";

type Marketplace = "ozon" | "wildberries";
type ConnectionCredentials =
  | OzonStoreCredentials
  | { apiKey: string }
  | { baseUrl: string; apiKey: string; model: string };

const router: IRouter = Router();
router.use("/marketplace", requireUser);
router.use("/marketplace/finance", requireCompanyFinance);
router.use("/marketplace/dashboard", requireCompanySection("dashboard"));
router.use("/marketplace/sales", requireCompanySection("analytics"));
router.use("/marketplace/promotion", requireCompanySection("funnel"));
router.use("/marketplace/wb-photo-tests", requireCompanySection("products"));
router.use("/marketplace/inbox", requireCompanySection("inbox"));
router.use("/marketplace/inventory", requireCompanySection("inventory"));
router.use("/marketplace/quality", requireCompanySection("quality"));
router.use("/marketplace/notices", requireCompanySection("events"));
router.use("/marketplace/integrations", requireCompanySection("settings"));
router.use("/marketplace/connections", requireMarketplaceAccess);
router.use("/marketplace/stores", (req, res, next) => {
  const sections = req.companyPermissions?.sections ?? [];
  if (req.method === "GET" && req.path === "/" && sections.some(section => ["analytics", "finance", "funnel", "products", "inbox", "inventory", "quality", "events", "settings"].includes(section))) return next();
  return requireMarketplaceAccess(req, res, next);
});
router.use(["/marketplace/ai-config", "/marketplace/ai-models", "/marketplace/ai-status", "/marketplace/ai-chat"], requireAiPilot);
router.use("/marketplace/ai-config", requireCompanySection("settings"));
router.use("/marketplace/ai-models", requireCompanySection("settings"));
router.use("/marketplace/ai-status", requireCompanySection("dashboard"));

function normalizeAiBaseUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length > 500) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    const host = url.hostname.toLowerCase();
    if (!host.includes(".") || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
    if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(":")) return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

async function fetchAiModels(baseUrl: string, apiKey: string): Promise<string[]> {
  const modelsUrl = baseUrl.endsWith("/models") ? baseUrl : `${baseUrl}/models`;
  const response = await fetch(modelsUrl, {
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) throw new Error("Провайдер отклонил API-ключ или доступ к списку моделей.");
    if (response.status === 404) throw new Error("Не найден endpoint моделей. Укажите Base URL совместимого API (обычно с /v1). ");
    throw new Error(`Провайдер вернул ошибку ${response.status} при загрузке моделей.`);
  }
  const payload: unknown = await response.json();
  const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const rows = Array.isArray(payload) ? payload : Array.isArray(record.data) ? record.data : Array.isArray(record.models) ? record.models : [];
  const ids = rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const item = row as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : "";
    return id.trim() ? [id.trim()] : [];
  });
  if (!ids.length) throw new Error("Провайдер вернул пустой список моделей или неизвестный формат ответа.");
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

async function requestAiCompletion(
  config: AiAssistantCredentials,
  messages: Array<{ role: "user" | "assistant"; content: string }>,
  context: string,
): Promise<string> {
  const baseUrl = config.baseUrl.endsWith("/") ? config.baseUrl.slice(0, -1) : config.baseUrl;
  const endpoint = `${baseUrl}/chat/completions`;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        model: config.model,
        messages: [
          { role: "system", content: `Ты ИИ-помощник продавца. Отвечай на русском, понятно и по делу. Используй только предоставленные данные; если нужных данных нет, скажи об этом. Не выдумывай показатели. Контекст кабинета: ${context}` },
          ...messages,
        ],
        temperature: 0.3,
      }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    const outer = error && typeof error === "object" ? error as { name?: unknown; cause?: unknown } : {};
    const cause = outer.cause && typeof outer.cause === "object" ? outer.cause as { code?: unknown } : {};
    if (outer.name === "TimeoutError" || outer.name === "AbortError") {
      throw new Error("ИИ-провайдер не ответил за 60 секунд. Повторите попытку или проверьте доступность провайдера.");
    }
    const code = typeof cause.code === "string" ? cause.code : "";
    const reason: Record<string, string> = {
      ENOTFOUND: "не найден домен провайдера (DNS)",
      EAI_AGAIN: "временно не удалось найти домен провайдера (DNS)",
      ECONNREFUSED: "провайдер отклонил сетевое соединение",
      ECONNRESET: "сетевое соединение было прервано провайдером или прокси",
      SELF_SIGNED_CERT_IN_CHAIN: "сертификат HTTPS не найден в доверенных центрах сертификации Windows",
      CERT_HAS_EXPIRED: "истёк срок сертификата HTTPS",
      UNABLE_TO_VERIFY_LEAF_SIGNATURE: "не удалось проверить сертификат HTTPS",
    };
    throw new Error(`Не удалось установить соединение с ИИ-провайдером${code && reason[code] ? `: ${reason[code]}` : ". Проверьте доступность сети и Base URL."}`);
  }
  const raw = await response.text();
  let payload: Record<string, unknown> = {};
  try { payload = JSON.parse(raw) as Record<string, unknown>; } catch { /* handled below */ }
  if (!response.ok) {
    const errorObject = payload.error && typeof payload.error === "object" ? payload.error as Record<string, unknown> : {};
    const detail = typeof errorObject.message === "string" ? errorObject.message : typeof payload.message === "string" ? payload.message : "";
    const safeDetail = detail.replace(/[\r\n\t]+/g, " ").slice(0, 240);
    throw new Error(`ИИ-провайдер вернул ошибку ${response.status}${safeDetail ? `: ${safeDetail}` : ". Проверьте ключ, доступ и выбранную модель."}`);
  }
  const choices = Array.isArray(payload.choices) ? payload.choices : [];
  const first = choices[0] && typeof choices[0] === "object" ? choices[0] as Record<string, unknown> : {};
  const message = first.message && typeof first.message === "object" ? first.message as Record<string, unknown> : {};
  const content = message.content;
  if (typeof content === "string" && content.trim()) return content.trim();
  if (Array.isArray(content)) {
    const textContent = content.flatMap((part) => part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string" ? [(part as Record<string, string>).text] : []).join("\n").trim();
    if (textContent) return textContent;
  }
  throw new Error("ИИ-провайдер вернул ответ в неподдерживаемом формате.");
}

router.get("/marketplace/ai-config", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const [row] = await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
    eq(marketplaceConnectionsTable.marketplace, AI_CONNECTION_ID),
  )).limit(1);
  if (!row) {
    res.json({ configured: false, baseUrl: "", model: "", apiKeyConfigured: false });
    return;
  }
  const credentials = decryptCredentials<AiAssistantCredentials>(row.credentialsCiphertext);
  res.json({ configured: true, baseUrl: credentials.baseUrl, model: credentials.model, apiKeyConfigured: Boolean(credentials.apiKey) });
});

router.post("/marketplace/ai-models", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const baseUrl = normalizeAiBaseUrl(req.body?.baseUrl);
  if (!baseUrl) {
    res.status(400).json({ error: "Укажите корректный Base URL по HTTPS, например https://api.openai.com/v1." });
    return;
  }
  let apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
  if (apiKey.length > 2000) {
    res.status(400).json({ error: "API-ключ слишком длинный." });
    return;
  }
  if (!apiKey) {
    const [row] = await db.select().from(marketplaceConnectionsTable).where(and(
      eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
      eq(marketplaceConnectionsTable.marketplace, AI_CONNECTION_ID),
    )).limit(1);
    if (row) apiKey = decryptCredentials<AiAssistantCredentials>(row.credentialsCiphertext).apiKey;
  }
  if (!apiKey) {
    res.status(400).json({ error: "Введите API-ключ, чтобы загрузить список моделей." });
    return;
  }
  try {
    res.json({ models: await fetchAiModels(baseUrl, apiKey) });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Не удалось получить список моделей." });
  }
});

router.put("/marketplace/ai-config", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const baseUrl = normalizeAiBaseUrl(req.body?.baseUrl);
  const model = typeof req.body?.model === "string" ? req.body.model.trim() : "";
  let apiKey = typeof req.body?.apiKey === "string" ? req.body.apiKey.trim() : "";
  if (!baseUrl || !model || model.length > 300 || apiKey.length > 2000) {
    res.status(400).json({ error: "Укажите Base URL, выберите модель и проверьте API-ключ." });
    return;
  }
  const [existing] = await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
    eq(marketplaceConnectionsTable.marketplace, AI_CONNECTION_ID),
  )).limit(1);
  if (!apiKey && existing) apiKey = decryptCredentials<AiAssistantCredentials>(existing.credentialsCiphertext).apiKey;
  if (!apiKey) {
    res.status(400).json({ error: "Введите API-ключ провайдера." });
    return;
  }
  const ciphertext = encryptCredentials({ baseUrl, apiKey, model });
  await db.insert(marketplaceConnectionsTable).values({
    ownerId,
    companyId: companyIdFromRequest(req),
    marketplace: AI_CONNECTION_ID,
    storeName: "ИИ-помощник",
    credentialsCiphertext: ciphertext,
    lastSyncAt: new Date(),
  }).onConflictDoUpdate({
    target: [marketplaceConnectionsTable.companyId, marketplaceConnectionsTable.marketplace, marketplaceConnectionsTable.storeName],
    set: { credentialsCiphertext: ciphertext, lastSyncAt: new Date(), updatedAt: new Date() },
  });
  res.json({ configured: true, baseUrl, model, apiKeyConfigured: true });
});

router.delete("/marketplace/ai-config", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  await db.delete(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
    eq(marketplaceConnectionsTable.marketplace, AI_CONNECTION_ID),
  ));
  res.status(204).end();
});

router.get('/marketplace/ai-status', async (req, res): Promise<void> => {
  const [row] = await db.select().from(marketplaceConnectionsTable).where(and(eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)), eq(marketplaceConnectionsTable.marketplace, AI_CONNECTION_ID))).limit(1);
  if (!row) { res.json({ configured: false, model: '', balance: null, currency: null, tokensRemaining: null, expiresAt: null }); return; }
  const config = decryptCredentials<AiAssistantCredentials>(row.credentialsCiphertext);
  let balance: number | null = null;
  const maySeeBalance = req.companyRole === 'owner' || req.companyRole === 'admin' || req.companyPermissions?.canSeeFinance;
  if (maySeeBalance && new URL(config.baseUrl).origin === 'https://routerai.ru') { try { balance = await routerBalance(config.apiKey); } catch { /* An unavailable balance is not zero. */ } }
  res.json({ configured: true, model: config.model, balance, currency: balance === null ? null : 'RUB', tokensRemaining: null, expiresAt: null, tokenLimit: req.companyPermissions?.tokenLimit ?? null });
});

router.use("/marketplace/ai-chat", createAiChatRouter(requestAiCompletion));

function userIdFromRequest(req: Express.Request): string {
  const userId = req.userId;
  if (!userId) throw new Error("Authenticated user is missing");
  return userId;
}

function companyIdFromRequest(req: Express.Request): string {
  if (!req.companyId) throw new Error("Active company is missing");
  return req.companyId;
}

function storeIdFromRequest(req: import("express").Request): number | null {
  const value = typeof req.query.storeId === "string" ? Number(req.query.storeId) : NaN;
  return Number.isInteger(value) && value > 0 ? value : null;
}

function allowedStoreIds(req: import("express").Request): string[] | "all" {
  const value = req.companyPermissions?.storeAccess;
  return value === "all" || !Array.isArray(value) ? "all" : value;
}

function connectionView(
  marketplace: Marketplace,
  row?: typeof marketplaceConnectionsTable.$inferSelect,
) {
  return {
    id: row?.id ?? null,
    marketplace,
    connected: Boolean(row),
    storeName: row?.storeName ?? null,
    lastSyncAt: row?.lastSyncAt?.toISOString() ?? null,
    statusMessage: row ? "Подключено" : null,
  };
}

async function findConnections(ownerId: string, marketplace: Marketplace, storeId?: number | null, allowed: string[] | "all" = "all") {
  if (storeId && Array.isArray(allowed) && !allowed.includes(String(storeId))) return undefined;
  if (!storeId && Array.isArray(allowed) && !allowed.length) return undefined;
  return db
    .select()
    .from(marketplaceConnectionsTable)
    .where(
      and(
        eq(marketplaceConnectionsTable.companyId, ownerId),
        eq(marketplaceConnectionsTable.marketplace, marketplace),
        ...(storeId ? [eq(marketplaceConnectionsTable.id, storeId)] : []),
        ...(!storeId && Array.isArray(allowed) ? [inArray(marketplaceConnectionsTable.id, allowed.map(Number))] : []),
      ),
    )
    .orderBy(asc(marketplaceConnectionsTable.id));
}

router.get('/marketplace/sync-status', requireCompanySection('dashboard'), async (req,res):Promise<void>=>{
  const visible = (await Promise.all((['ozon','wildberries'] as const).map(marketplace =>
    findConnections(companyIdFromRequest(req), marketplace, storeIdFromRequest(req), allowedStoreIds(req))
  ))).flatMap(connections=>connections??[]);
  res.setHeader('Cache-Control','private, no-store');
  res.json({datasets:await datasetStatuses(visible)});
});

router.get(['/marketplace/dashboard/order-events', '/marketplace/sales/order-events'], async (req, res): Promise<void> => {
  const asDay = (value: unknown) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
    const stamp = new Date(value);
    return Number.isFinite(stamp.valueOf()) && stamp.toISOString().slice(0, 10) === value ? value : '';
  };
  const from = asDay(req.query.from);
  const to = asDay(req.query.to);
  const storeId = storeIdFromRequest(req);
  const platform = req.query.marketplace ?? 'all';
  const allowed = allowedStoreIds(req);
  if (!from || !to || from > to || Date.parse(to) - Date.parse(from) > 90 * 86400_000 ||
      (req.query.storeId !== undefined && !storeId) || !['all', 'ozon', 'wildberries'].includes(String(platform))) {
    res.status(400).json({ error: 'Выберите даты и магазин для событий заказов.' }); return;
  }
  if (storeId && Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: 'У вашей роли нет доступа к этому магазину.' }); return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  const canReadPromotion = ['owner', 'admin'].includes(req.companyRole ?? '') || req.companyPermissions?.sections.includes('funnel');
  if (!canReadPromotion) { res.json({ events: [], state: 'restricted' }); return; }
  const stores = (await Promise.all((['ozon', 'wildberries'] as const).filter(value => platform === 'all' || value === platform)
    .map(value => findConnections(companyIdFromRequest(req), value, storeId, allowed)))).flatMap(value => value ?? []);
  const shops = new Map(stores.map(store => [store.id, store]));
  const saved = await Promise.allSettled(stores.map(store => savedMarketplaceActions(store, from, to)));
  const asSourceDay = (value: string) => asDay(value) || (Number.isFinite(Date.parse(value)) ? moscowDate(Date.parse(value)) : '');
  const sourceName = (id: number) => {
    const store = shops.get(id)!;
    return (store.marketplace === 'ozon' ? 'Ozon' : 'ВБ') + ' · ' + store.storeName;
  };
  const actions = saved.flatMap((entry, index) => {
    if (entry.status === 'rejected') return [];
    const id = stores[index]!.id;
    return entry.value.actions.flatMap(action => {
      const href = '/promotion/actions/' + id + '/' + encodeURIComponent(action.id);
      const base = { source: sourceName(id), href };
      return [{ date: asSourceDay(action.from), title: 'Начало акции «' + action.name + '»', ...base },
        { date: asSourceDay(action.to), title: 'Окончание акции «' + action.name + '»', ...base }];
    });
  });
  const statuses: Record<string, string> = { running: 'активна', paused: 'на паузе', ended: 'завершена' };
  const observations = await observedCampaignChanges(stores.map(store => store.id), from, to);
  const campaignEvents = observations.flatMap(item => statuses[item.value] ? [{
    date: item.date, title: 'Кампания №' + item.campaignId + ' · площадка подтвердила статус «' + statuses[item.value] + '»',
    source: sourceName(item.storeId), href: '/promotion/campaigns/' + item.storeId + '/' + encodeURIComponent(item.campaignId),
  }] : []);
  res.json({ events: [...actions, ...campaignEvents].filter(event => event.date >= from && event.date <= to),
    state: saved.some(entry => entry.status === 'rejected' || !entry.value.saved) ? 'partial' : 'available' });
});

router.get('/marketplace/sales', async (req, res): Promise<void> => {
  const from = typeof req.query.from === 'string' ? req.query.from : '';
  const to = typeof req.query.to === 'string' ? req.query.to : '';
  const start = Date.parse(from), end = Date.parse(to);
  const today = dashboardWindow('current').to;
  const validDate = (value: string, timestamp: number) => Number.isFinite(timestamp) &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(timestamp).toISOString().slice(0, 10) === value;
  const storeId = storeIdFromRequest(req);
  const platform = req.query.marketplace ?? 'all';
  if (!validDate(from, start) || !validDate(to, end) || end < start || end - start > 90 * 86400_000 || to > today ||
      (req.query.storeId !== undefined && !storeId) || !['all', 'ozon', 'wildberries'].includes(String(platform))) {
    res.status(400).json({ error: 'Выберите период до 13 недель и корректный магазин.' });
    return;
  }
  const allowed = allowedStoreIds(req);
  if (storeId && Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: 'У вашей роли нет доступа к этому магазину.' });
    return;
  }
  const finance = ['owner', 'admin'].includes(req.companyRole ?? '') || Boolean(req.companyPermissions?.canSeeFinance);
  const company = companyIdFromRequest(req);
  const [links, ...connectionGroups] = await Promise.all([
    db.select({
      id: cogsProductsTable.id, name: cogsProductsTable.productName, sku: cogsProductsTable.sellerSku,
      marketplace: cogsProductMarketplacesTable.marketplace, marketplaceSku: cogsProductMarketplacesTable.marketplaceSku,
    }).from(cogsProductMarketplacesTable)
      .innerJoin(cogsProductsTable, and(eq(cogsProductsTable.id, cogsProductMarketplacesTable.productId), eq(cogsProductsTable.companyId, company)))
      .where(eq(cogsProductMarketplacesTable.companyId, company)),
    ...(['ozon', 'wildberries'] as const).filter(target => platform === 'all' || platform === target)
      .map(target => findConnections(company, target, storeId, allowed)),
  ]);
  const linked = new Map(links.map(link => [link.marketplace + ':' + link.marketplaceSku, link]));
  const minimumWbDate = new Date(Date.parse(today) - 89 * 86400_000).toISOString().slice(0, 10);
  const connections = connectionGroups.flatMap(group => group ?? []);
  const { rows: catalogLinks } = await pool.query<{ storeId: number; marketplaceSku: string; externalId: string; id: string | null; name: string | null; sku: string | null }>(`
    SELECT l.connection_id AS "storeId",l.seller_sku AS "marketplaceSku",l.external_id AS "externalId",p.id,p.product_name AS name,p.seller_sku AS sku
    FROM marketplace_product_links l
    JOIN marketplace_connections c ON c.id=l.connection_id
    LEFT JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
    WHERE c.company_id=$1 AND c.id=ANY($2)
  `, [company, connections.map(connection => connection.id)]);
  const catalogByStore = new Map(catalogLinks.map(link => [link.storeId + ':' + link.marketplaceSku, link]));
  const feedWindow = wbOrderFeedWindow();
  const shops = await Promise.all(connections.map(async connection => {
    const store = { id: connection.id, name: connection.storeName, marketplace: connection.marketplace };
    try {
      const sourceFrom = connection.marketplace === 'wildberries' && from < minimumWbDate ? minimumWbDate : from;
      if (sourceFrom > to) return { ...store, error: 'Даты за пределами доступной истории заказов ВБ.', sources: [] };
      const [report, feed, live] = await Promise.allSettled([
        sharedSalesOrders(connection, sourceFrom, to),
        connection.marketplace === 'wildberries' && to >= feedWindow.from
          ? sharedDataset<Awaited<ReturnType<typeof loadWbOrderFeed>>>(connection, 'wb-order-feed', { ...feedWindow, sourceVersion: 2 })
          : Promise.resolve(null),
        connection.marketplace === 'ozon' && to === today ? ozonOrdersToday(connection) : Promise.resolve(null),
      ]);
      const liveSources = live.status === 'fulfilled' && live.value && !live.value.sync.stale ? live.value.sources.filter(source => !source.error) : [];
      const orderSources = report.status === 'fulfilled' ? [...report.value.sources] : [];
      for (const source of liveSources) {
        const index = orderSources.findIndex(item => item.source === source.source);
        if (index < 0) orderSources.push(source);
        else orderSources[index] = { ...orderSources[index]!, lines: [...orderSources[index]!.lines.filter(line => line.date !== today), ...source.lines] };
      }
      if (report.status === 'rejected' && !liveSources.length && (feed.status === 'rejected' || !feed.value)) throw report.reason;
      const sources = feed.status === 'fulfilled' && feed.value
        ? applyWbOrderFeed(orderSources, feed.value.statuses, new Map(catalogLinks.filter(link => link.storeId === connection.id)
            .map(link => [link.externalId, link.marketplaceSku])), from, to)
        : feed.status === 'rejected' ? [...orderSources, { source: 'Лента ВБ', lines: [], error: errorMessage(feed.reason) }] : orderSources;
      const saved = report.status === 'fulfilled' ? report.value : undefined;
      const orderRanges = saved?.sources.filter(source => source.source !== 'Возвраты Ozon') ?? [];
      const snapshotDay = saved?.sync.updatedAt ? dashboardWindow('current', new Date(saved.sync.updatedAt)).to : undefined;
      const confirmedTo = saved?.sync.complete && snapshotDay && orderRanges.length && orderRanges.every(source => !source.error)
        ? (snapshotDay < to ? snapshotDay : to) : undefined;
      return { ...store, sourceFrom,
        orderCoverage: confirmedTo && confirmedTo >= sourceFrom ? { from: sourceFrom, to: confirmedTo } : null,
        sync: saved?.sync,
        error: report.status === 'rejected' ? errorMessage(report.reason) : undefined, sources: sources.map(source => ({
        ...source,
        sync: source.source === 'Лента ВБ' && feed.status === 'fulfilled' && feed.value ? feed.value.sync
          : liveSources.some(item => item.source === source.source) && from === today && live.status === 'fulfilled' && live.value ? live.value.sync
            : report.status === 'fulfilled' ? report.value.sync : undefined,
        lines: source.lines.map(line => {
          const link = catalogByStore.get(connection.id + ':' + line.sku) ?? linked.get(connection.marketplace + ':' + line.sku);
          return {
            ...line, amount: finance ? line.amount : null, productId: link?.id ?? null,
            sellerSku: link?.sku ?? line.sku, name: link?.name ?? line.name,
          };
        }),
      })) };
    } catch (error) {
      return { ...store, sources: [], error: errorMessage(error) };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ from, to, finance, shops });
});

async function placementForStore(connection: MarketplaceConnection) {
  return sharedDataset<Awaited<ReturnType<typeof loadOzonGeneratedReport>>>(connection, 'placement', ozonPlacementReportParams());
}

router.get('/marketplace/dashboard/campaign-expenses', requireCompanyFinance, async (req, res) => {
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.status(400).json({ error: 'Выберите магазин.' }); return; }
  const [connection] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))
  ))).flatMap(group => group ?? []);
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  const current = completedFinanceWindows().current;
  const from = typeof req.query.from === 'string' ? req.query.from : current.from;
  const to = typeof req.query.to === 'string' ? req.query.to : current.to;
  const epoch = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
    && new Date(day).toISOString().slice(0, 10) === day ? Date.parse(day) : NaN;
  const distance = epoch(to) - epoch(from);
  if (!Number.isFinite(distance) || distance < 0 || distance >= 90 * 86_400_000 || to > current.to) {
    res.status(400).json({ error: 'Выберите до 90 завершённых дней для сравнения рекламы.' }); return;
  }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const report = await sharedPromotion(connection, from, to);
    const names = new Map(report.campaigns.map(campaign => [campaign.id, campaign.name]));
    const totals = new Map<string, number>();
    for (const day of report.days) {
      if (day.date < from || day.date > to || day.expense === null || !/^[1-9]\d{0,19}$/.test(day.id)) continue;
      totals.set(day.id, (totals.get(day.id) ?? 0) + Math.round(day.expense * 100));
    }
    const rows = [...totals].filter(([, amount]) => amount !== 0)
      .map(([id, amount]) => ({ id, name: names.get(id) || 'Кампания № ' + id, amount: amount / 100 }))
      .sort((a, b) => b.amount - a.amount);
    res.json({ from, to, rows, partial: report.sync.stale || report.errors.some(error => /^(Статистика|Кампании) —/.test(error)) });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 202 : 502).json({ status: errorMessage(error) });
  }
});

async function readActionReports(connection: MarketplaceConnection, actions: { id: string }[], participantsOnly = false) {
  type Report = Awaited<ReturnType<typeof loadActionProducts>> & { sync: SyncStatus };
  const reports: Array<{ value: Report | null; waiting: boolean }> = [];
  for (let start = 0; start < actions.length; start += 8) {
    const batch = await Promise.all(actions.slice(start, start + 8).map(action =>
      sharedDataset<Awaited<ReturnType<typeof loadActionProducts>>>(connection, 'action-products',
        { actionId: Number(action.id), ...(participantsOnly && { candidates: false }) })
        .then(value => ({ value, waiting: value.sync.stale && value.sync.state !== 'blocked' }),
          error => ({ value: null, waiting: error instanceof SyncDeferred }))));
    reports.push(...batch);
  }
  return reports;
}

async function placementCatalog(connection: MarketplaceConnection) {
  const { rows } = await pool.query<{ externalId: string; productId: string; sku: string; nmId: string; subjectId: string; descriptionCategoryId: string | null; sellerSku: string; name: string; image: string | null; archived: boolean }>(`
    SELECT l.external_id AS "externalId",(l.item->>'marketplaceData')::jsonb->>'productId' AS "productId",
      (l.item->>'marketplaceData')::jsonb->>'ozonSku' AS sku,
      (l.item->>'marketplaceData')::jsonb->>'nmId' AS "nmId",
      (l.item->>'marketplaceData')::jsonb->>'descriptionCategoryId' AS "descriptionCategoryId",
      (l.item->>'marketplaceData')::jsonb->>'subjectId' AS "subjectId", l.seller_sku AS "sellerSku",
      COALESCE((l.item->>'archived')::boolean,false) AS archived,
      l.item->'images'->>0 AS image,
      COALESCE(p.product_name,l.item->>'productName') AS name
    FROM marketplace_product_links l
    JOIN marketplace_connections c ON c.id=l.connection_id
    LEFT JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
    WHERE l.connection_id=$1 AND c.company_id=$2
  `, [connection.id, connection.companyId]);
  return rows;
}

router.get('/marketplace/promotion/unpromoted', requireCompanyFinance, async (req, res) => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.sendStatus(400); return; }
  const [store] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))))).flatMap(row => row ?? []);
  if (!store) { res.sendStatus(404); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  const ozon = store.marketplace === 'ozon', platform = ozon ? 'ozon' : 'wildberries';
  try {
    const { from, to } = dashboardWindow('current');
    const [promotion, stock, catalog, schedules, states] = await Promise.all([
      sharedPromotion(store, from, to), sharedPlatformStock(store), placementCatalog(store),
      pool.query<{ campaign_id: string }>(
        'SELECT campaign_id FROM ' + campaignScheduleTable(platform) + ' WHERE connection_id=$1 AND enabled', [store.id]),
      latestCampaignStates(store.id),
    ]);
    if (promotion.errors.some(error => /^Кампании(?:\s|$)/u.test(error)) && !promotion.campaigns.length) {
      res.status(202).json({ message: `${ozon ? 'Ozon' : 'ВБ'} ещё не передал список кампаний магазина.` }); return;
    }
    if (stock.more || !stock.sync.updatedAt) {
      res.status(202).json({ message: 'Площадка ещё не передала полный отчёт об остатках.' }); return;
    }
    const scheduled = new Set(schedules.rows.map(row => row.campaign_id));
    const campaigns = promotion.campaigns.map(campaign => ({ ...campaign,
      status: latestCampaignStatus(platform,campaign.status,campaign.observedAt,states.get(campaign.id)),
    })).filter(campaign => {
      if (ozon && (!isOzonClickCampaign(campaign) || !campaign.name.trim() ||
          /^(?:(?:кампания\s+)?\d+|REF_(?:VK|BLOGGER)(?:[\s_.\d-].*)?)$/iu.test(campaign.name.trim()))) return false;
      if (['-1','7','8','CAMPAIGN_STATE_FINISHED','CAMPAIGN_STATE_ARCHIVED'].includes(campaign.status)) return false;
      return ['9','CAMPAIGN_STATE_RUNNING'].includes(campaign.status) || scheduled.has(campaign.id);
    });
    const included = new Set<string>();
    let pending = false;
    let staleLists = stock.sync.stale || promotion.errors.some(error => /^Кампании(?:\s|$)/u.test(error));
    for (let offset = 0; offset < campaigns.length; offset += 6) {
      const results = await Promise.all(campaigns.slice(offset, offset + 6).map(async campaign => {
        if (!ozon) return campaign.items;
        const params = { campaignId: campaign.id, campaignMode: 'products', ...(campaign.strategy ? { strategy: campaign.strategy } : {}) };
        const [objects, details] = await Promise.allSettled([
          sharedDataset<CampaignDetailsData>(store, 'campaign-details', { campaignId: campaign.id, campaignMode: 'objects' }),
          sharedDataset<CampaignDetailsData>(store, 'campaign-details', params),
        ]);
        for (const report of [objects, details]) {
          if (report.status === 'fulfilled' && !report.value.sync.stale && report.value.items) return report.value.items;
        }
        for (const report of [objects, details]) {
          if (report.status === 'fulfilled' && report.value.sync.updatedAt && report.value.items) {
            staleLists = true;
            return report.value.items;
          }
        }
        return undefined;
      }));
      for (const products of results) {
        if (!products) pending = true;
        for (const product of products ?? []) included.add(product.id);
      }
    }
    const quantities = platformStockAmounts(stock, platform);
    const stocked = new Map(catalog.flatMap(card => {
      const id = ozon ? card.sku : card.nmId;
      const quantity = quantities.get('sku:' + id) ?? (ozon ? quantities.get('offer:' + card.sellerSku) : undefined);
      return card.archived || !validWbPhotoId(id) || quantity == null || quantity <= 0 ? [] :
        [[id, { id, name: card.name, sku: card.sellerSku, quantity, image:card.image }] as const];
    }));
    const products = [...stocked.values()].filter(card=>!included.has(card.id));
    res.json({ products, stockCount:stocked.size, includedStockCount:stocked.size-products.length, awaitingComposition:pending,
      provisional: pending || staleLists,
      ...(pending && { message: 'Часть составов кампаний ещё загружается. Участие отмеченных позиций пока проверяется.' }),
      ...(!pending && staleLists && { message: 'Показан список по последней полной выгрузке. Составы и остатки обновляются.' }),
      campaigns: campaigns.filter(campaign => campaignActions(platform, campaign).includes('add'))
      .map(({ id, name }) => ({ id, name })) });
  } catch (err) {
    res.status(err instanceof SyncDeferred ? 202 : 502).json({ message: errorMessage(err) });
  }
});

router.get('/marketplace/promotion/campaign-candidates', requireCompanyFinance, async (req, res) => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
  const storeId = storeIdFromRequest(req);
  const campaignId = req.query.campaignId;
  if (!storeId || typeof campaignId !== 'string' || !/^[1-9]\d{0,19}$/.test(campaignId)) {
    res.status(400).json({ error: 'Выберите магазин и кампанию.' }); return;
  }
  const [connection] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))
  ))).flatMap(value => value ?? []);
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  try {
    const { from, to } = dashboardWindow('current');
    const campaign = (await sharedPromotion(connection, from, to)).campaigns.find(item => item.id === campaignId);
    if (!campaign || !campaignActions(connection.marketplace as 'ozon' | 'wildberries', campaign).includes('add')) {
      res.status(400).json({ error: 'Для этой кампании добавление товаров недоступно.' }); return;
    }
    const [details, catalog] = await Promise.all([visibleCampaignDetails(connection, campaign, true), placementCatalog(connection)]);
    if (!details.items) { res.status(409).json({ error: details.detail ?? 'Дождитесь загрузки товаров кампании.' }); return; }
    const ozon = connection.marketplace === 'ozon';
    const paid = ozon ? await placementActionAmounts(connection).catch(() => new Map<string, number>()) : undefined;
    const present = new Set(details.items.map(item => item.id));
    const subjects = new Set(catalog.filter(item => present.has(item.nmId) && item.subjectId).map(item => item.subjectId));
    const candidates = new Map(catalog.flatMap(item => {
      const id = ozon ? item.sku : item.nmId;
      return id && !item.archived && /^[1-9]\d{0,19}$/.test(id) && !present.has(id) && (ozon || !subjects.size || subjects.has(item.subjectId))
        ? [[id, { id, title: item.name, sellerSku: item.sellerSku, placementCost: paid?.get(item.productId) }] as const] : [];
    }));
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ products: [...candidates.values()] });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 502).json({ error: errorMessage(error) });
  }
});

router.route('/marketplace/promotion/:planning/:campaignId')
  .all(async (req, res, next) => {
    try {
      const platform = req.params.planning === 'ozon-planning' ? 'ozon' : req.params.planning === 'wb-planning' ? 'wildberries' : null;
      if (!platform) { next('route'); return; }
      const storeId = storeIdFromRequest(req);
      const campaignId = String(req.params.campaignId);
      if (!storeId || !/^[1-9]\d{0,19}$/.test(campaignId)) { res.status(400).json({ error: 'Выберите магазин и кампанию.' }); return; }
      const [connection] = await findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req)) ?? [];
      if (!connection) { res.sendStatus(404); return; }
      const window = dashboardWindow('current');
      const campaign = (await sharedPromotion(connection, window.from, window.to)).campaigns.find(item => item.id === campaignId);
      if (!campaign) { res.status(404).json({ error: 'Кампания недоступна.' }); return; }
      res.locals.wbPlanning = { connection, campaign };
      res.setHeader('Cache-Control', 'private, no-store');
      next();
    } catch (error) {
      if (error instanceof SyncDeferred) { res.status(202).json({ detail: errorMessage(error), pending: true }); return; }
      next(error);
    }
  })
  .get(async (req, res, next) => {
    try {
      const { connection, campaign } = res.locals.wbPlanning as { connection: MarketplaceConnection; campaign: Campaign };
      const ozon = connection.marketplace === 'ozon';
      const planning = ozonPlanningWindow();
      const { from, to } = ozon ? planning : completedFinanceWindows().current;
      const platform = ozon ? 'ozon' : 'wildberries';
      const { rows: [saved] } = await pool.query<{ hours: number[]; updated_at: Date; enabled: boolean; early_minutes: CampaignEarlyMinutes;
        detail: string | null; last_checked_at: Date | null; next_at: Date; skip_from: Date | null; skip_until: Date | null }>(`
        SELECT hours,updated_at,enabled,${campaignEarlyMinutesSql(platform)} AS early_minutes,detail,last_checked_at,next_at,skip_from,skip_until
        FROM ${campaignScheduleTable(platform)} WHERE connection_id=$1 AND campaign_id=$2
      `, [connection.id, campaign.id]);
      const history = await campaignActivity(connection.id, campaign.id);
      const details = ozon ? await visibleCampaignDetails(connection, campaign, false) : null;
      const campaignItems = !ozon ? campaign.items : details?.itemKind === 'products' ? details.items : undefined;
      const sku = req.query.sku;
      const chosen = req.query.products;
      const ids = typeof chosen === 'string' ? [...new Set(chosen.split(','))] : undefined;
      const permittedItems = new Set(campaignItems?.map(item => item.id));
      if (sku !== undefined && (typeof sku !== 'string' || !permittedItems.has(sku)) ||
          chosen !== undefined && (!ids?.length || ids.length > 500 || ids.some(id => !permittedItems.has(id)))) {
        res.status(404).json({ error: 'Площадка пока не подтвердила, что этот товар входит в выбранную кампанию магазина.' }); return;
      }
      const items = new Set(sku !== undefined ? [sku as string] : ids ?? permittedItems);
      const products = campaignItems ? permittedItems.size : null;
      if (!ozon && req.query.analytics === '1') {
        const last = moscowDate();
        const first = new Date(Date.parse(last) - 6 * 86_400_000).toISOString().slice(0,10);
        const ids = [...items].filter(id => Number.isSafeInteger(Number(id)) && Number(id) > 0).sort();
        const jobs = Array.from({ length: Math.ceil(ids.length / 20) }, (_, index) =>
          sharedDataset<Awaited<ReturnType<typeof import('../lib/marketplace-data').loadWbCampaignFunnel>>>(connection, 'wb-campaign-funnel',
            { from:first, to:last, sku:ids.slice(index * 20, (index + 1) * 20).join(',') }));
        const results = await Promise.allSettled(jobs);
        const rows = results.flatMap(result => result.status === 'fulfilled' ? result.value.rows : []);
        const nextAttempts = results.flatMap(result => {
          if (result.status === 'rejected') return result.reason instanceof SyncDeferred ? [result.reason.retryAt] : [];
          return result.value.sync.stale ? [Date.parse(result.value.sync.nextAttemptAt)] : [];
        }).filter(at => Number.isFinite(at) && at > Date.now());
        res.json({ from:first, to:last, selected:ids.length, rows,
          waiting:results.some(result => result.status === 'rejected' && result.reason instanceof SyncDeferred ||
            result.status === 'fulfilled' && result.value.sync.stale),
          nextAttemptAt:nextAttempts.length ? new Date(Math.min(...nextAttempts)).toISOString() : undefined,
          errors:results.flatMap(result => result.status === 'rejected' && !(result.reason instanceof SyncDeferred) ? [errorMessage(result.reason)] : []) });
        return;
      }
      const base = { from, to, sku, schedule: saved?.hours ?? null, updatedAt: saved?.updated_at ?? null,
        editable: photoCanEdit(req), products, history,
        items: campaignItems?.map(item => ({ id:item.id, title:item.title ?? item.id })),
        enabled: saved?.enabled ?? false, earlyMinutes: saved?.early_minutes ?? 0, earlyStart: Boolean(saved?.early_minutes),
        skip: saved?.skip_from && saved.skip_until && saved.skip_until.getTime() > Date.now()
          ? { from: saved.skip_from.getTime(), until: saved.skip_until.getTime() } : null,
        scheduleDetail: saved?.detail, lastCheckedAt: saved?.last_checked_at, nextCheckAt: saved?.next_at, canEnable: canScheduleCampaign(platform, campaign) };
      if (!items.size) {
        res.json({ ...base, stale: details?.stale, pending: details?.pending, detail: details?.detail ??
          (products === 0 ? 'В выгрузке площадки нет товаров кампании.' : 'Состав кампании пока нельзя сопоставить с заказами.') });
        return;
      }
      const catalog = await placementCatalog(connection);
      const articles = new Set(catalog.filter(item => items.has(ozon ? item.sku : item.nmId) && item.sellerSku).map(item => item.sellerSku));
      try {
        const result = ozon ? await sharedDataset<CampaignOrders>(connection, 'orders', planning.query)
          : await sharedWbCampaignOrders(connection, from, to);
        const { available, ...availability } = campaignOrderSources(result.sources, platform, result.sync);
        if (!available.length) { res.json({ ...base, ...availability }); return; }
        const hourly = campaignOrderHours(available.flatMap(row => row.lines), items, articles, { from, to });
        const covered = !availability.detail && !hourly.missingHours
          ? result.savedWindow ?? (result.sync.stale ? undefined : { from, to }) : undefined;
        const empty = !availability.detail && !result.sync.stale && !hourly.missingHours && !hourly.hours.some(hour => hour > 0);
        res.json({ ...base, ...availability, ...hourly, coveredDays: campaignOrderCoverage(covered), stale: result.sync.stale, savedWindow: result.savedWindow,
          detail: availability.detail ?? (result.savedWindow ? result.sync.issue : undefined),
          ...(empty ? { detail: 'По подтверждённой выгрузке заказов товаров кампании за этот период нет.' } : {}) });
      } catch (error) {
        const pending = error instanceof SyncDeferred;
        const detail = errorMessage(error);
        res.json({ ...base, pending, detail: pending ? detail.split('Следующая попытка:')[0]?.trim() : detail,
          nextOrdersAttemptAt: pending ? new Date(error.retryAt).toISOString() : undefined });
      }
    } catch (error) { next(error); }
  })
  .put(requireSameOrigin, async (req, res, next) => {
    try {
      if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
      const hours = campaignScheduleHours(req.body?.hours);
      if (!hours) { res.status(400).json({ error: 'Выберите часы от понедельника до воскресенья.' }); return; }
      const { connection, campaign } = res.locals.wbPlanning as { connection: MarketplaceConnection; campaign: Campaign };
      const platform: SchedulePlatform = connection.marketplace === 'ozon' ? 'ozon' : 'wildberries';
      const table = campaignScheduleTable(platform);
      const enabled = req.body?.enabled as unknown;
      const minutes = req.body?.earlyMinutes as unknown;
      const legacyEarly = req.body?.earlyStart as unknown;
      const earlyMinutes = minutes === undefined
        ? typeof legacyEarly === 'boolean' ? legacyEarly ? 15 : 0 : undefined
        : campaignEarlyMinutes(minutes);
      if ((minutes !== undefined && earlyMinutes === undefined) || (legacyEarly !== undefined && typeof legacyEarly !== 'boolean')) {
        res.status(400).json({ error: 'Выберите запуск по расписанию или за 15, 30, 45 минут.' }); return;
      }
      if (enabled !== undefined && typeof enabled !== 'boolean') {
        res.status(400).json({ error: 'Проверьте настройку автоуправления.' }); return;
      }
      await withCampaignScheduleLock(platform, connection.id, campaign.id, async () => {
        const args = [connection.id, campaign.id];
        const { rows: [previous] } = await pool.query<{ enabled: boolean; early_minutes: CampaignEarlyMinutes }>(
          `SELECT enabled,${campaignEarlyMinutesSql(platform)} AS early_minutes FROM ${table} WHERE connection_id=$1 AND campaign_id=$2`, args);
        const nextEnabled = enabled ?? previous?.enabled ?? false;
        if (nextEnabled && (!hours.length || !canScheduleCampaign(platform, campaign))) {
          res.status(400).json({ error: 'Для автоуправления выберите часы и кампанию, которую можно переключать.' }); return;
        }
        const nextMinutes = earlyMinutes ?? previous?.early_minutes ?? 0;
        const saved = await saveCampaignSchedule(platform, connection.id, campaign.id, hours, nextEnabled, nextMinutes);
        res.json({ schedule: saved.hours, enabled: saved.enabled, earlyMinutes: saved.early_start_minutes,
          earlyStart: Boolean(saved.early_start_minutes), updatedAt: saved.updated_at, scheduleDetail: null, skip: null });
      });
    } catch (error) {
      if (error instanceof SyncDeferred) { res.status(409).json({ error: 'Идёт сверка кампании. Повторите сохранение через минуту.' }); return; }
      next(error);
    }
  })
  .patch(requireSameOrigin, async (req, res, next) => {
    try {
      if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
      const start = req.body?.skipFrom as unknown;
      if (start !== null && (typeof start !== 'number' || !Number.isSafeInteger(start))) {
        res.status(400).json({ error: 'Выберите ближайший будущий интервал.' }); return;
      }
      const { connection, campaign } = res.locals.wbPlanning as { connection: MarketplaceConnection; campaign: Campaign };
      const platform = connection.marketplace === 'ozon' ? 'ozon' : 'wildberries';
      const table = campaignScheduleTable(platform);
      await withCampaignScheduleLock(platform, connection.id, campaign.id, async () => {
        const ids = [connection.id, campaign.id];
        const { rows: [saved] } = await pool.query<{ hours: number[]; early_minutes: CampaignEarlyMinutes; enabled: boolean; skip_from: Date | null; skip_until: Date | null }>(
          `SELECT hours,${campaignEarlyMinutesSql(platform)} AS early_minutes,enabled,skip_from,skip_until FROM ${table}
          WHERE connection_id=$1 AND campaign_id=$2`, ids);
        const now = Date.now();
        const skip = start !== null && saved ? nextCampaignInterval(saved.hours, saved.early_minutes, now) : null;
        const inProgress = saved?.skip_from && saved.skip_until && saved.skip_from.getTime() <= now && saved.skip_until.getTime() > now;
        if (!saved?.enabled || !canScheduleCampaign(platform, campaign) || inProgress || (start !== null && skip?.from !== start)) {
          res.status(409).json({ error: 'Будущий интервал уже изменился. Обновите расписание перед повтором.' }); return;
        }
        await pool.query(`UPDATE ${table} SET skip_from=$3,skip_until=$4,next_at=now() WHERE connection_id=$1 AND campaign_id=$2`,
          [...ids, skip ? new Date(skip.from) : null, skip ? new Date(skip.until) : null]);
        res.json({ skip });
      });
    } catch (error) {
      if (error instanceof SyncDeferred) { res.status(409).json({ error: 'Идёт сверка кампании. Повторите через минуту.' }); return; }
      next(error);
    }
  });

const photoForm = multer({ limits: { files: 2, fileSize: PHOTO_BYTES, fields: 4, fieldSize: 256 } })
  .fields([{ name: 'a', maxCount: 1 }, { name: 'b', maxCount: 1 }]);
const photoTestFields = 'id,connection_id,nm_id,ozon_sku,sku,title,campaign_name,(campaign_id IS NULL) AS by_orders,state,variant,start_day,created_at,rotation_started_at,verified_at,detail,report,samples,hourly_coverage,interval_minutes,duration_days,rotation_at,' +
  "CASE WHEN ozon_sku IS NULL THEN 'wildberries' ELSE 'ozon' END AS marketplace,original IS NOT NULL AS has_original";
const photoTestId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const photoCanEdit = (req: Express.Request) => req.companyRole === 'owner' || req.companyRole === 'admin';
async function photoStores(req: import('express').Request, storeId: number | null) {
  const groups = await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))));
  return groups.flatMap(value => value ?? []);
}

async function photoStock(connection: MarketplaceConnection) {
  const ozon = connection.marketplace === 'ozon';
  const [stockResult, saleResult] = await Promise.allSettled([
    sharedPlatformStock(connection),
    ozon ? sharedPlatformStock(connection, true) : undefined,
  ]);
  if (!ozon && stockResult.status === 'rejected') throw stockResult.reason;
  const report = stockResult.status === 'fulfilled' ? stockResult.value : undefined;
  const sale = saleResult.status === 'fulfilled' ? saleResult.value : undefined;
  function sourceState(result: typeof saleResult) {
    if (result.status === 'rejected') {
      if (result.reason instanceof SyncDeferred) return { state: 'waiting' as const,
        nextAttemptAt: new Date(result.reason.retryAt).toISOString() };
      return { state: 'failed' as const, detail: errorMessage(result.reason) };
    }
    const data = result.value;
    if (!data) return undefined;
    return { state: data.more ? 'partial' as const : data.sync.stale ? 'stale' as const : 'ready' as const,
      updatedAt: data.sync.updatedAt ?? null, nextAttemptAt: data.sync.nextAttemptAt ?? null };
  }
  const inSale = sale && !sale.sync.stale && !sale.more && sale.sync.updatedAt
    ? platformStockAmounts(sale, connection.marketplace) : undefined;
  const amounts = report ? platformStockAmounts(report, connection.marketplace) : new Map<string, number | null>();
  for (const [key, quantity] of inSale ?? []) amounts.set(key, quantity);
  return { amounts, confirmed: Boolean(inSale || (report && !report.more && !report.sync.stale)),
    saleChecked: !ozon || Boolean(inSale), inSale,
    updatedAt: inSale ? sale?.sync.updatedAt ?? null : report?.sync.updatedAt ?? null, saleUpdatedAt: sale?.sync.updatedAt ?? null,
    stockSource: sourceState(stockResult), saleSource: sourceState(saleResult), aggregate: !ozon && report?.aggregate === true };
}

function photoAvailability(stock: Awaited<ReturnType<typeof photoStock>>, listing: { campaignItemId: string | null; card: { sellerSku: string } }, ozon: boolean) {
  const offer = 'offer:' + listing.card.sellerSku;
  const listed = stock.inSale?.has(offer);
  return {
    quantity: (ozon && listed ? stock.inSale : stock.amounts)?.get('sku:' + listing.campaignItemId)
      ?? (ozon ? (listed ? stock.inSale : stock.amounts)?.get(offer) : null) ?? null,
    confirmed: stock.confirmed,
    sale: !ozon || (listed ? true : stock.saleChecked ? false : null),
    updatedAt: stock.updatedAt,
  };
}

async function savedOzonPhotoCategories(store: MarketplaceConnection) {
  const result = await sharedDataset<Awaited<ReturnType<typeof loadOzonPhotoCategories>>>(store, 'ozon-photo-categories', {}).catch(() => undefined);
  return result?.categories;
}

router.get('/marketplace/wb-photo-tests', async (req, res) => {
  const nmId = req.query.nmId;
  const storeId = storeIdFromRequest(req);
  const availableStores = await photoStores(req, null);
  const stores = storeId ? availableStores.filter(store => store.id === storeId) : availableStores;
  if (storeId && !stores.length) { res.status(403).json({ error: 'У вашей роли нет доступа к этому магазину.' }); return; }
  if (req.query.picker === '1') {
    res.setHeader('Cache-Control', 'private, no-store');
    const shops = await Promise.all(stores.map(async connection => {
      const id = connection.id;
      if (connection.marketplace === 'ozon' && !ozonPhotoDeliveryAvailable())
        return { id, amounts: {}, confirmed: false, saleChecked: false, detail: 'Для теста Ozon нужен публичный HTTPS-адрес Навигатора.' };
      try {
        const [stock, categories] = await Promise.all([
          photoStock(connection), connection.marketplace === 'ozon' ? savedOzonPhotoCategories(connection) : undefined,
        ]);
        return { id, amounts: Object.fromEntries(stock.amounts), confirmed: stock.confirmed, saleChecked: stock.saleChecked,
          updatedAt: stock.updatedAt, saleUpdatedAt: stock.saleUpdatedAt, inSale: stock.inSale && Object.fromEntries(stock.inSale),
          stockSource: stock.stockSource, saleSource: stock.saleSource, aggregate: stock.aggregate, categories };
      } catch (error) { return { id, amounts: {}, confirmed: false, saleChecked: false, detail: errorMessage(error) }; }
    }));
    res.json({ shops }); return;
  }
  const [store] = stores;
  const ozon = store?.marketplace === 'ozon';
  let historyId = storeId && validWbPhotoId(nmId) ? nmId : null;
  let card: { name: string; sellerSku: string; storeName: string; quantity: number | null; confirmed: boolean; sale: boolean | null;
    updatedAt?: string | null; ozonApparel?: boolean } | null = null;
  let detail: string | undefined;
  if (storeId && store && validWbPhotoId(nmId)) {
    try {
      const listing = photoCatalogCard(store.marketplace, await placementCatalog(store), nmId);
      if (listing) historyId = listing.productId;
      if (listing && !listing.card.archived) {
        card = { name: listing.card.name, sellerSku: listing.card.sellerSku, storeName: store.storeName, quantity: null, confirmed: false, sale: null };
        if (ozon && !ozonPhotoDeliveryAvailable()) detail = 'Для теста фото Ozon нужен публичный HTTPS-адрес Навигатора.';
        else if (!listing.campaignItemId) detail = 'Тест будет доступен после загрузки SKU товара Ozon.';
        else {
          const category = listing.card.descriptionCategoryId;
          const [stock, categories] = await Promise.all([photoStock(store), ozon && category ? savedOzonPhotoCategories(store) : undefined]);
          Object.assign(card, photoAvailability(stock, listing, ozon), { ozonApparel: category ? categories?.[category] : undefined });
        }
      } else detail = listing?.card.archived ? 'Для нового теста сначала восстановите карточку из архива.' : 'Карточка появится после загрузки каталога.';
    } catch (error) { detail = errorMessage(error); }
  }
  const campaignHistoryAllowed = photoCanEdit(req) || Boolean(req.companyPermissions?.sections.includes('funnel'));
  const { rows } = await pool.query(`
    SELECT ${photoTestFields}, (
      SELECT COUNT(*)::int FROM marketplace_photo_activity p
      WHERE p.test_id=wb_photo_tests.id AND p.variant IN ('a','b')
        AND (p.sent_at IS NOT NULL OR p.id<>(SELECT min(oldest.id) FROM marketplace_photo_activity oldest WHERE oldest.test_id=p.test_id))
      ) AS "confirmedChanges",
      CASE WHEN $4 THEN (
        SELECT count(DISTINCT h.seller_price) > 1
        FROM marketplace_price_history h
        WHERE h.connection_id=wb_photo_tests.connection_id AND h.seller_sku=wb_photo_tests.sku
          AND h.captured_at>=wb_photo_tests.created_at AND h.captured_at<=COALESCE(wb_photo_tests.finished_at,now())
      ) ELSE NULL END AS "priceChanged", (
      SELECT COALESCE(jsonb_agg(to_jsonb(events) ORDER BY events.at DESC), '[]'::jsonb)
      FROM (
        SELECT 'photo' AS kind, p.variant AS value, p.verified_at AS at, p.sent_at AS "sentAt",
          NULL::text AS source, NULL::boolean AS accepted
        FROM (
          SELECT * FROM marketplace_photo_activity WHERE test_id=wb_photo_tests.id
          ORDER BY verified_at DESC,id DESC LIMIT (CASE WHEN $2::text IS NULL THEN 80 ELSE 1500 END)
        ) p
        UNION ALL
        SELECT 'photo-request',target,attempt_at,attempt_at,NULL,attempt_confirmed
        WHERE target IS NOT NULL AND attempt_at IS NOT NULL
        UNION ALL
        SELECT 'photo',variant,COALESCE(stable_since,verified_at),NULL,NULL,NULL
        WHERE variant IN ('a','b') AND verified_at IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM marketplace_photo_activity p WHERE p.test_id=wb_photo_tests.id AND p.variant=wb_photo_tests.variant
            AND (wb_photo_tests.rotation_started_at IS NULL OR p.verified_at>=wb_photo_tests.rotation_started_at-interval '1 second')
        )
        UNION ALL
        (
          SELECT a.kind,a.value,a.occurred_at,NULL,a.source,a.accepted
          FROM marketplace_campaign_activity a
          WHERE $3 AND a.connection_id=wb_photo_tests.connection_id AND a.campaign_id=wb_photo_tests.campaign_id
            AND a.occurred_at>=wb_photo_tests.created_at
            AND a.occurred_at<=COALESCE(wb_photo_tests.finished_at,
              CASE WHEN wb_photo_tests.state IN ('done','report') THEN wb_photo_tests.created_at ELSE now() END)
          ORDER BY a.occurred_at DESC,a.id DESC LIMIT 80
        )
      ) events
    ) AS history
    FROM wb_photo_tests
    WHERE connection_id=ANY($1::int[]) AND ($2::text IS NULL OR nm_id=$2)
    ORDER BY (state IN ('done','review')) ASC, created_at DESC LIMIT 100
  `, [stores.map(store => store.id), historyId, campaignHistoryAllowed,
    ['owner', 'admin'].includes(req.companyRole ?? '') || Boolean(req.companyPermissions?.canSeeFinance)]);
  res.setHeader('Cache-Control', 'private, no-store');
  const testShopIds = new Set(rows.map(row => row.connection_id));
  const testStock = new Map(await Promise.all(stores.filter(connection => testShopIds.has(connection.id))
    .map(async connection => {
      const report = await sharedPlatformStock(connection).catch(() => undefined);
      return [connection.id, report && {
        amounts: platformStockAmounts(report, connection.marketplace),
        stale: report.sync.stale,
        partial: report.more,
      }] as const;
    })));
  const tests = rows.map(({ ozon_sku, ...row }) => {
    const stock = testStock.get(row.connection_id);
    const quantity = stock?.amounts.get('sku:' + (ozon_sku ?? row.nm_id))
      ?? (ozon_sku ? stock?.amounts.get('offer:' + row.sku) : null);
    return { ...row, stock: {
      quantity: quantity ?? null, stale: Boolean(stock?.stale), partial: Boolean(stock?.partial),
    } };
  });
  res.json({ tests, stores: availableStores.map(({ id, storeName, marketplace }) => ({ id, name: storeName, marketplace })),
    card, detail, marketplace: storeId ? store?.marketplace : undefined, editable: photoCanEdit(req) });
});

router.get('/marketplace/wb-photo-tests/:id/interval-orders', async (req, res): Promise<void> => {
  const id = String(req.params.id), storeId = storeIdFromRequest(req);
  if (!photoTestId.test(id) || !storeId) { res.sendStatus(400); return; }
  const [connection] = await photoStores(req, storeId);
  if (!connection) { res.sendStatus(404); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  const { rows:[test] } = await pool.query<{
    nm_id: string; sku: string; ozon_sku: string | null; interval_minutes: number | null;
    boundary: Date | null;
  }>(`
    SELECT nm_id,sku,ozon_sku,interval_minutes,
      CASE WHEN target IS NOT NULL THEN attempt_at ELSE LEAST(verified_at, finished_at) END AS boundary
    FROM wb_photo_tests WHERE id=$1 AND connection_id=$2
  `, [id,storeId]);
  if (!test) { res.sendStatus(404); return; }
  const { rows } = await pool.query<PhotoConfirmation>(
    'SELECT variant,sent_at,verified_at FROM marketplace_photo_activity WHERE test_id=$1 ORDER BY verified_at,id', [id]);
  const intervals = confirmedPhotoIntervals(rows, test.interval_minutes ?? 1440, test.boundary);
  const summary = summarizePhotoIntervals(rows, intervals);
  const first = intervals[0], last = intervals.at(-1);
  if (!test.interval_minutes || !first || !last) { res.json({ counts:[], summary }); return; }
  const from = photoTestDay(first.from), to = photoTestDay(last.to);
  const data = await sharedSalesOrders(connection,from,to).catch(() => undefined);
  if (!data?.sync.updatedAt) { res.status(202).json({ pending:true, counts:[], summary }); return; }
  const ozon = connection.marketplace==='ozon';
  const counts = countPhotoIntervalOrders(intervals,data.sources,ozon?['Ozon FBO','Ozon FBS']:['ВБ'],
    line => ozon ? (line.ozonSku ? line.ozonSku===test.ozon_sku : line.sku===test.sku) : line.wbItemId===test.nm_id,
    Date.parse(data.sync.updatedAt));
  res.json({ counts, summary, updatedAt:data.sync.updatedAt, pending:data.sync.stale || counts.some(item=>item.units===null) });
});

router.get('/marketplace/wb-photo-tests/primary', async (req, res) => {
  if (!photoCanEdit(req)) { res.sendStatus(403); return; }
  const storeId = storeIdFromRequest(req);
  const nmId = req.query.nmId;
  if (!storeId || !validWbPhotoId(nmId)) { res.sendStatus(400); return; }
  const [store] = await photoStores(req, storeId);
  if (!store) { res.sendStatus(404); return; }
  try {
    const listing = photoCatalogCard(store.marketplace, await placementCatalog(store), nmId);
    if (!listing || listing.card.archived) { res.sendStatus(404); return; }
    const photo = await loadPhotoTestPrimary(store, listing.productId, listing.card.sellerSku);
    res.set('Cache-Control', 'private, no-store').set('X-Content-Type-Options', 'nosniff')
      .set('X-Photo-Hash', photo.hash).type(photoType(photo.bytes)!).send(photo.bytes);
  } catch (error) {
    if (error instanceof SyncDeferred) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((error.retryAt - Date.now()) / 1000))))
        .status(429).json({ error: 'Фото ожидает разрешённого запроса. Следующая проверка с ' + marketplaceSyncTime(error.retryAt) + '.' });
    } else if (error instanceof PhotoTestNeedsReview) {
      res.status(409).json({ error: error.message });
    } else {
      res.status(502).json({ error: error instanceof PhotoSourceUnavailable ? error.message : 'Главное фото пока недоступно.' });
    }
  }
});

router.post('/marketplace/wb-photo-tests', requireSameOrigin, async (req, res, next) => {
  if (!photoCanEdit(req)) { res.status(403).json({ error: 'Создать тест может владелец или администратор.' }); return; }
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.status(400).json({ error: 'Выберите магазин.' }); return; }
  const [store] = await photoStores(req, storeId);
  if (!store) { res.sendStatus(404); return; }
  const ozon = store.marketplace === 'ozon';
  if (ozon && !ozonPhotoDeliveryAvailable()) { res.status(409).json({ error: 'Для теста фото Ozon нужен публичный HTTPS-адрес Навигатора.' }); return; }
  const formats = ozon ? 'JPG или PNG' : 'JPG, PNG или WebP';
  photoForm(req, res, error => {
    if (error) { res.status(400).json({ error: 'Загрузите ровно два файла ' + formats + ' размером до 10 МБ каждый.' }); return; }
    void (async () => {
      const { nmId, originalHash } = req.body ?? {};
      const interval = req.body?.intervalMinutes === undefined ? 60 : Number(req.body.intervalMinutes);
      if (!PHOTO_ROTATION_MINUTES.some(minutes=>minutes===interval)) {
        res.status(400).json({ error: 'Выберите интервал смены фото.' }); return;
      }
      const duration = photoTestDuration(req.body?.durationDays);
      if (duration === null) { res.status(400).json({ error: 'Укажите длительность теста от 1 до 28 суток.' }); return; }
      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      const fileA = files?.a?.[0], fileB = files?.b?.[0];
      const a = fileA?.buffer, b = fileB?.buffer;
      if (!validWbPhotoId(nmId) || !fileA || !fileB || !a || !b ||
        !photoUploadFormat(fileA.originalname, fileA.mimetype, a, !!originalHash) ||
        !photoUploadFormat(fileB.originalname, fileB.mimetype, b, false) ||
        (originalHash !== undefined && (typeof originalHash !== 'string' || photoHash(a) !== originalHash)) ||
        (ozon && [photoType(a), photoType(b)].includes('image/webp')) || photoHash(a) === photoHash(b)) {
        res.status(400).json({ error: 'Выберите карточку и два разных фото ' + formats + '.' }); return;
      }
      const bounds: { variant: string; width: number; height: number }[] = [];
      for (const [variant, bytes] of [['А', a], ['Б', b]] as const) {
        const size = await photoSize(bytes);
        if (!size?.width || !size.height) {
          res.status(400).json({ error: 'Не удалось прочитать фото ' + variant + '. Загрузите его заново.' }); return;
        }
        if (!ozon && (size.width < 700 || size.height < 900)) {
          res.status(400).json({ error: 'Фото ' + variant + ' для ВБ должно быть не меньше 700 × 900 пикселей.' }); return;
        }
        bounds.push({ variant, width: size.width, height: size.height });
      }
      try {
        const listing = photoCatalogCard(store.marketplace, await placementCatalog(store), nmId);
        if (!listing || listing.card.archived) { res.status(409).json({ error: 'Карточка недоступна для теста. Проверьте её в каталоге.' }); return; }
        const { card, productId, campaignItemId } = listing;
        if (ozon) {
          const categories = card.descriptionCategoryId ? await savedOzonPhotoCategories(store) : undefined;
          const apparel = Boolean(card.descriptionCategoryId && categories?.[card.descriptionCategoryId]);
          for (const { variant, width, height } of bounds) {
            if (variant === 'А' && originalHash) continue;
            if (apparel ? width < 900 || height < 1200 : width < 200 || height < 200 || width > 4320 || height > 7680) {
              res.status(400).json({ error: 'Фото ' + variant + ' для карточки Ozon «' + card.name + '» должно иметь размер ' +
                (apparel ? 'от 900 × 1200 пикселей для одежды, обуви и аксессуаров.' : 'от 200 × 200 до 4320 × 7680 пикселей.') }); return;
            }
          }
        }
        if (!campaignItemId) { res.status(409).json({ error: 'Площадка пока не передала SKU товара.' }); return; }
        const stock = await photoStock(store);
        const { quantity, confirmed, sale } = photoAvailability(stock, listing, ozon);
        if (!confirmed || quantity === null || quantity <= 0) {
          res.status(409).json({ error: quantity === 0 && confirmed ? 'Товара нет на складах площадки.' : 'Дождитесь подтверждения остатка на складах площадки.' }); return;
        }
        if (!sale) {
          res.status(409).json({ error: sale === false ? 'Карточка Ozon сейчас вне продажи.' : 'Ozon ещё проверяет статус товара.' }); return;
        }
        const id = randomUUID();
        const result = await pool.query(`
          INSERT INTO wb_photo_tests(id,connection_id,nm_id,sku,title,campaign_id,campaign_name,start_day,image_a,image_b,ozon_sku,before_hash,interval_minutes,duration_days)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT DO NOTHING
        `, [id, store.id, productId, card.sellerSku, card.name, null, store.storeName, photoTestDay(), a, b, ozon ? campaignItemId : null, originalHash ?? null, interval, duration]);
        if (!result.rowCount) { res.status(409).json({ error: 'Для этой карточки уже есть незавершённый тест.' }); return; }
        res.status(201).json({ id });
      } catch (error) {
        if (!(error instanceof SyncDeferred)) throw error;
        res.status(409).json({ error: errorMessage(error) });
      }
    })().catch(next);
  });
});

router.get('/marketplace/wb-photo-tests/:id/image/:photo', async (req, res) => {
  const id = String(req.params.id), photo = String(req.params.photo);
  const column = photo === 'original' ? 'original' : photo === 'a' ? 'image_a' : photo === 'b' ? 'image_b' : null;
  if (!column || !photoTestId.test(id)) { res.sendStatus(404); return; }
  const stores = await photoStores(req, null);
  const { rows: [row] } = await pool.query<{ bytes: Buffer | null }>(
    'SELECT ' + column + ' AS bytes FROM wb_photo_tests WHERE id=$1 AND connection_id=ANY($2::int[])', [id, stores.map(store => store.id)]);
  const type = row?.bytes && photoType(row.bytes);
  if (!type) { res.sendStatus(404); return; }
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
  res.type(type).send(row.bytes);
});

router.patch('/marketplace/wb-photo-tests/:id', requireSameOrigin, async (req, res, next) => {
  if (!photoCanEdit(req)) { res.sendStatus(403); return; }
  const id = String(req.params.id);
  const action: unknown = req.body?.action;
  if (!photoTestId.test(id) || !['stop', 'restore', 'apply', 'close', 'settings', 'finish'].includes(String(action))) { res.sendStatus(400); return; }
  const stores = await photoStores(req, null);
  const allowed = stores.map(store => store.id);
  try {
    if (action === 'finish') {
      const variant: unknown = req.body?.variant;
      if (variant !== 'a' && variant !== 'b') { res.sendStatus(400); return; }
      const { rows:[test] } = await pool.query<{ state: string }>(`
        WITH candidate AS (
          SELECT id, target IS NULL AND variant=$3 AND verified_at IS NOT NULL AS already_main
          FROM wb_photo_tests
          WHERE id=$1 AND connection_id=ANY($2::int[]) AND state='running'
            AND original IS NOT NULL AND NOT stop_requested AND lease_until IS NULL
          FOR UPDATE
        ), updated AS (
          UPDATE wb_photo_tests AS test SET requested_photo=$3, rotation_at=NULL,next_at=now(),
            state=CASE WHEN candidate.already_main THEN 'done' ELSE 'applying' END,
            finished_at=CASE WHEN candidate.already_main THEN now() ELSE NULL END,
            detail=CASE WHEN candidate.already_main THEN 'Выбранное фото осталось главным в карточке.'
              ELSE 'Завершаем тест. Ожидаем подтверждения выбранного фото.' END
          FROM candidate WHERE test.id=candidate.id RETURNING test.state
        )
        SELECT state FROM updated
        UNION ALL
        SELECT state FROM wb_photo_tests
          WHERE NOT EXISTS (SELECT 1 FROM updated) AND id=$1 AND connection_id=ANY($2::int[])
            AND requested_photo=$3 AND state IN ('applying','done')
      `, [id, allowed, variant]);
      if (!test) { res.status(409).json({ error: 'Тест сейчас обновляется или уже завершён. Если он ещё идёт, повторите через несколько секунд.' }); return; }
      res.json({ ok:true, state:test.state }); return;
    }
    if (action === 'settings') {
      const interval = Number(req.body?.intervalMinutes);
      const rawDuration = req.body?.durationDays;
      const duration = photoTestDuration(typeof rawDuration === 'number' ? String(rawDuration) : rawDuration);
      if (rawDuration == null || duration === null || !PHOTO_ROTATION_MINUTES.some(minutes => minutes === interval)) {
        res.status(400).json({ error: 'Укажите интервал смены и длительность от 1 до 28 суток.' }); return;
      }
      const saved = await pool.query(`
        UPDATE wb_photo_tests SET interval_minutes=$3,duration_days=$4,
          next_at=CASE WHEN duration_days<>$4 THEN LEAST(next_at,now()) ELSE next_at END
        WHERE id=$1 AND connection_id=ANY($2::int[]) AND interval_minutes IS NOT NULL
          AND (state='queued' OR (state='running' AND interval_minutes=$3))
          AND NOT stop_requested AND (lease_until IS NULL OR lease_until<now())
      `, [id, allowed, interval, duration]);
      if (!saved.rowCount) { res.status(409).json({ error: 'Тест изменился или сейчас обновляется. Перезагрузите карточку и повторите.' }); return; }
      res.json({ ok: true }); return;
    }
    const result = action === 'stop' ? await pool.query(`
      UPDATE wb_photo_tests SET stop_requested=true,next_at=now()
      WHERE id=$1 AND connection_id=ANY($2::int[]) AND state IN ('queued','running','restoring')
    `, [id, allowed]) : action === 'close' ? await pool.query(`
      UPDATE wb_photo_tests SET state='done',detail='Тест закрыт вручную после проверки карточки.',target=NULL,finished_at=COALESCE(finished_at,now())
      WHERE id=$1 AND connection_id=ANY($2::int[]) AND state='review' AND lease_until IS NULL
    `, [id, allowed]) : await pool.query(`
      UPDATE wb_photo_tests SET state='applying',requested_photo=CASE WHEN $3='restore' THEN 'original' ELSE report->>'higher' END,next_at=now(),detail=NULL
      WHERE id=$1 AND connection_id=ANY($2::int[]) AND target IS NULL AND lease_until IS NULL
        AND ($3='restore' AND state IN ('review','done') AND original IS NOT NULL AND variant<>'original'
          OR $3='apply' AND state='done' AND variant='original' AND report->>'higher' IN ('a','b'))
    `, [id, allowed, action]);
    if (!result.rowCount) { res.status(409).json({ error: 'Действие недоступно в текущем состоянии теста.' }); return; }
    res.json({ ok: true });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') { res.status(409).json({ error: 'Сначала завершите другой тест этой карточки.' }); return; }
    next(error);
  }
});

router.get('/marketplace/promotion/campaign-bid', requireCompanyFinance, async (req, res) => {
  const storeId = storeIdFromRequest(req);
  const { campaignId, sku } = req.query;
  if (!storeId || typeof campaignId !== 'string' || typeof sku !== 'string' ||
      ![campaignId, sku].every(value => /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)))) {
    res.status(400).json({ error: 'Выберите товар кампании ВБ.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const { from, to } = dashboardWindow('current');
    const campaign = (await sharedPromotion(connection, from, to)).campaigns.find(item => item.id === campaignId);
    const product = campaign?.items?.find(item => item.id === sku);
    if (!product || (campaign?.payment ?? campaign?.type ?? '').toLowerCase() !== 'cpc') {
      res.status(404).json({ error: 'Товар в кампании с оплатой за клик не найден.' }); return;
    }
    const params = { campaignId, campaignMode: 'bid-recommendation', sku };
    const result = await sharedDataset<{ top: number | null; middle: number | null; base: number | null }>(connection, 'campaign-details', params);
    res.json({ ...result, current: product.settings.find(item => item.name === 'Поиск')?.value ?? null });
  } catch (error) {
    if (error instanceof SyncDeferred) {
      res.json({ pending: true, nextAttemptAt: new Date(error.retryAt).toISOString(), detail: errorMessage(error) });
      return;
    }
    res.status(502).json({ error: errorMessage(error) });
  }
});

async function placementActionAmounts(connection: MarketplaceConnection) {
  const [report, catalog] = await Promise.all([placementForStore(connection), placementCatalog(connection)]);
  const bySku = new Map(report.rows.filter(row => row.sku && row.amount > 0).map(row => [row.sku, row.amount]));
  const bySellerSku = new Map(report.rows.filter(row => !row.sku && row.sellerSku && row.amount > 0).map(row => [row.sellerSku, row.amount]));
  return new Map(catalog.filter(card => card.productId).flatMap(card => {
    const amount = bySku.get(card.sku) ?? bySellerSku.get(card.sellerSku);
    return amount !== undefined ? [[card.productId, amount] as const] : [];
  }));
}

router.get('/marketplace/dashboard/placement', requireCompanyFinance, async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.status(400).json({ error: 'Выберите магазин Ozon.' }); return; }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const [report, catalog, stock] = await Promise.all([placementForStore(connection), placementCatalog(connection),
      sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory', { inventorySource: 'platform-stock', sourceVersion: 5 }).catch(() => undefined)]);
    const bySku = new Map(catalog.map(row => [row.sku, row]));
    const perSku = new Map<string, { available: number | null; inTransit: number | null }>();
    for (const item of stock?.rows ?? []) {
      if (!item.sku) continue;
      const key = String(item.sku);
      const totals = perSku.get(key) ?? { available: null, inTransit: null };
      if (typeof item.available === 'number') totals.available = (totals.available ?? 0) + item.available;
      if (typeof item.confirmedTransit === 'number') totals.inTransit = (totals.inTransit ?? 0) + item.confirmedTransit;
      perSku.set(key, totals);
    }
    res.json({ ...report, store: { id: connection.id, name: connection.storeName },
      stockAt: stock?.sync.updatedAt, stockPartial: !stock || stock.sync.stale || Boolean(stock.more),
      rows: report.rows.map(row => ({ ...row, name: row.name || bySku.get(row.sku)?.name || '',
        sellerSku: row.sellerSku || bySku.get(row.sku)?.sellerSku || '', ...perSku.get(row.sku) })) });
  } catch (error) {
    if (error instanceof SyncDeferred) {
      res.status(202).json({ store: { id: connection.id, name: connection.storeName }, nextAttemptAt: new Date(error.retryAt).toISOString(), status: error.message }); return;
    }
    res.status(502).json({ error: errorMessage(error) });
  }
});

router.post('/marketplace/inventory/placement-file', requireCompanyFinance, async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const mode = req.body?.mode;
  if (!storeId || !['columns', 'products', 'supplies'].includes(mode)) {
    res.status(400).json({ error: 'Выберите магазин и вид отчёта Ozon.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const window = ozonReportWindow();
    const file = await loadOzonPlacementFile(connection, mode === 'supplies', window);
    if (mode === 'columns') { res.json({ columns: placementReportColumns(file) }); return; }
    const extension = file.subarray(0, 2).toString() === 'PK' ? 'xlsx' : 'csv';
    const suffix = mode === 'supplies' ? 'by-supplies' : 'by-products';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.attachment('Ozon-placement-' + suffix + '-' + window.from + '-' + window.to + '.' + extension);
    res.type('application/octet-stream').send(file);
  } catch (error) {
    if (error instanceof SyncDeferred) {
      res.status(202).json({ retryAt: new Date(error.retryAt).toISOString(), message: error.message }); return;
    }
    res.status(error instanceof SyncRejected && error.status === 403 ? 403 : 502).json({ error: errorMessage(error) });
  }
});

router.get(['/marketplace/dashboard/attention', '/marketplace/sales/attention'], async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const platform = req.query.marketplace ?? 'all';
  if ((req.query.storeId !== undefined && !storeId) || !['all', 'ozon', 'wildberries'].includes(String(platform))) {
    res.status(400).json({ error: 'Выберите магазин или площадку.' }); return;
  }
  const allowed = allowedStoreIds(req);
  const type = (['ozon', 'wildberries'] as const).filter(market => platform === 'all' || platform === market);
  const connections = (await Promise.all(type.map(market =>
    findConnections(companyIdFromRequest(req), market, storeId, allowed)
  ))).flatMap(group => group ?? []);
  const withPlacement = req.path === '/marketplace/dashboard/attention' &&
    (['owner', 'admin'].includes(req.companyRole ?? '') || Boolean(req.companyPermissions?.canSeeFinance));
  const costsByShop = withPlacement && connections.length ? await pool.query<{
    store: number; sku: string; hasCost: boolean; price: number | null; minimum: number | null;
  }>(`
    WITH settings AS (
      SELECT state FROM commerce_state WHERE company_id=$1 AND kind='costs'
    )
    SELECT l.connection_id AS store,l.seller_sku AS sku,
      (COALESCE(p.unit_cost,0)>0 OR EXISTS (
        SELECT 1 FROM settings s,jsonb_array_elements(s.state->'records') record
        WHERE record->>'sku'=COALESCE(p.seller_sku,l.seller_sku)
        AND record->>'scope' IN ('all',CASE WHEN c.marketplace='wildberries' THEN 'wb' ELSE 'ozon' END)
      )) AS "hasCost",
      CASE WHEN (l.item->>'price') ~ '^[0-9]+([.][0-9]+)?$' THEN (l.item->>'price')::numeric END AS price,
      COALESCE((SELECT (approval->>'price')::numeric
        FROM settings s,jsonb_array_elements(s.state->'approvals') approval
        WHERE approval->>'sku'=COALESCE(p.seller_sku,l.seller_sku)
        AND approval->>'market'=CASE WHEN c.marketplace='wildberries' THEN 'wb' ELSE 'ozon' END
        AND COALESCE(NULLIF(approval->>'from',''),'0000')<=$3
        AND COALESCE(NULLIF(approval->>'to',''),'9999')>=$3
        ORDER BY (approval->>'source'='manual') DESC NULLS LAST LIMIT 1),m.minimum_price) AS minimum
    FROM marketplace_product_links l JOIN marketplace_connections c ON c.id=l.connection_id
    LEFT JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
    LEFT JOIN product_store_prices m ON m.product_id=p.id AND m.connection_id=c.id
    WHERE c.company_id=$1 AND l.connection_id=ANY($2) AND l.item->>'archived' IS DISTINCT FROM 'true'
  `, [companyIdFromRequest(req), connections.map(({ id }) => id), dashboardWindow('current').to])
    .then((result) => result.rows) : [];
  const shops = await Promise.all(connections.map(async connection => {
    const shop = { id: connection.id, marketplace: connection.marketplace, name: connection.storeName };
    const pickupParams = connection.marketplace === 'ozon' ? { inventorySource: 'ozon-pvz-returns' as const }
      : { inventorySource: 'wb-pvz-returns' as const, to: dashboardWindow('current').to };
    const [attention, placement, pickup] = await Promise.all([
      sharedDataset<Awaited<ReturnType<typeof loadAttention>>>(connection, 'attention', { sourceVersion: 2 })
        .then(result => result, error => ({ groups: [], error: errorMessage(error) })),
      withPlacement && connection.marketplace === 'ozon'
        ? placementForStore(connection).then(result => ({
          from: result.from, to: result.to,
          amount: result.rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100,
        }), error => ({ amount: null, detail: errorMessage(error) })) : null,
      req.path === '/marketplace/dashboard/attention'
        ? sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory', pickupParams)
          .then(result => ({ count: result.rows.length, partial: Boolean(result.more || result.sync?.stale) }),
            error => ({ count: null, detail: errorMessage(error) })) : null,
    ]);
    const cards = costsByShop.filter((card) => card.store === connection.id);
    return { ...shop, ...attention, placement, pickup,
      missingCosts: cards.filter((card) => !card.hasCost).length,
      belowMinimum: cards.filter((card) => Number(card.price) > 0 && Number(card.price) < Number(card.minimum)).length };
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ shops });
});

router.get('/marketplace/inventory/ozon-pickup-barcode', async (req, res): Promise<void> => {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Штрихкод доступен владельцу и администратору.' }); return;
  }
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.status(400).json({ error: 'Выберите магазин Ozon.' }); return; }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  try {
    const checkLimit = await reserveMarketplaceRequest(connection, ozonPickupBarcodeUrl);
    const image = await loadOzonPickupBarcode(decryptCredentials<OzonStoreCredentials>(connection.credentialsCiphertext), checkLimit);
    res.json({ image });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 502).json({ error: errorMessage(error) });
  }
});

async function wbStockInAcceptance(connection: MarketplaceConnection) {
  try {
    const supplies = await sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory',
      { inventorySource: 'supplies', sourceVersion: 2 });
    if (supplies.more || supplies.sync.stale) return { waiting: supplies.sync.state !== 'blocked' && supplies.sync.stale };
    const receiving = supplies.rows.filter(row => row.status === 'На приёмке' && row.preorder !== '1' && row.detailId);
    if (receiving.length > 12) return;
    const results = await Promise.all(receiving.map(row => sharedDataset<Awaited<ReturnType<typeof loadSupplyDetail>>>(
      connection, 'supply-detail', { supplyId: String(row.detailId), preorder: false, supplySource: 'items', sourceVersion: 2 })));
    if (results.some(result => result.sync.stale || result.more)) return { waiting: results.some(result => result.sync.stale && result.sync.state !== 'blocked') };
    const quantities = new Map<string, number>();
    for (const row of results.flatMap(result => result.rows)) {
      if (!row.nmId || typeof row.quantity !== 'number' || typeof row.accepted !== 'number') return;
      const id = String(row.nmId);
      quantities.set(id, (quantities.get(id) ?? 0) + Math.max(0, row.quantity - row.accepted));
    }
    return { quantities: Object.fromEntries(quantities) };
  } catch (error) { return { waiting: error instanceof SyncDeferred }; }
}

router.get(['/marketplace/inventory', '/marketplace/sales/delivery'], async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const source = req.query.source as InventorySource;
  if ((req.query.storeId !== undefined && !storeId) || !inventorySources.includes(source) ||
      (req.path === '/marketplace/sales/delivery' && !wbDeliverySources.some(item => item === source))) {
    res.status(400).json({ error: 'Выберите магазин и складской отчёт.' }); return;
  }
  const removal = source === 'removal-stock' || source === 'removal-supply';
  const wbReturns = source === 'wb-pvz-returns' ? wbPickupReturnWindow(dashboardWindow('current').to) : undefined;
  const tariff = source === 'box' || source === 'pallet' || source === 'return';
  const ozonOnly = removal || source.startsWith('ozon-');
  const canSeeFinance = ['owner', 'admin'].includes(req.companyRole ?? '') || req.companyPermissions?.canSeeFinance;
  if (tariff && !canSeeFinance) { res.status(403).json({ error: 'У вашей роли нет доступа к тарифам.' }); return; }
  const kinds: Marketplace[] = ozonOnly ? ['ozon'] : tariff || source.startsWith('wb-') ? ['wildberries'] : ['ozon', 'wildberries'];
  const stores = (await Promise.all(kinds.map(kind => findConnections(companyIdFromRequest(req), kind, storeId, allowedStoreIds(req))))).flatMap(group => group ?? []);
  const dates = source === 'wb-stock-summary' || source === 'wb-seller-stock-summary' ? wbStockSummaryWindow()
    : removal ? completedFinanceWindows().current : tariff || wbReturns ? { to: dashboardWindow('current').to } : {};
  const sourceVersion = source === 'platform-stock' ? { sourceVersion: 4 }
    : source === 'wb-stock-summary' || source === 'wb-seller-stock-summary' ? { sourceVersion: 2 }
    : source === 'wb-dbw' ? { sourceVersion: 3 }
    : ['seller-stock', 'supplies', ...wbDeliverySources].includes(source) ? { sourceVersion: 2 } : {};
  const shops = await Promise.all(stores.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName, marketplace: connection.marketplace };
    try {
      const version = connection.marketplace === 'ozon' && source === 'platform-stock' ? { sourceVersion: 5 }
        : connection.marketplace === 'ozon' && source === 'seller-stock' ? { sourceVersion: 3 } : sourceVersion;
      const result = source === 'platform-stock' && connection.marketplace === 'wildberries' ? await sharedPlatformStock(connection)
        : await sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory', { inventorySource: source, ...dates, ...version });
      if (!canSeeFinance && removal) result.rows = result.rows.map(({ price: _price, ...row }) => row);
      if (source === 'wb-stock-summary') {
        const incoming = await wbStockInAcceptance(connection);
        return { ...shop, ...result, acceptance: incoming?.quantities, acceptanceWaiting: incoming?.waiting };
      }
      return { ...shop, ...result };
    } catch (error) {
      if (source === 'seller-stock' && connection.marketplace === 'wildberries' && error instanceof SyncRejected && [401, 402, 403].includes(error.status)) {
        try {
          const summary = await sharedDataset<Awaited<ReturnType<typeof loadInventory>>>(connection, 'inventory',
            { inventorySource: 'wb-seller-stock-summary', ...wbStockSummaryWindow(), sourceVersion: 2 });
          return { ...shop, ...summary, aggregate: true };
        } catch (failure) {
          return { ...shop, error: 'Детализация складов продавца недоступна. ' + errorMessage(failure), waiting: failure instanceof SyncDeferred };
        }
      }
      return { ...shop, error: errorMessage(error), waiting: error instanceof SyncDeferred };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ shops, ...(wbReturns ?? dates) });
});

router.route('/marketplace/inventory/wb-fbs-supplies')
  .all(async (req, res, next) => {
    if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
    const storeId = storeIdFromRequest(req);
    if (!storeId) { res.sendStatus(400); return; }
    const [store] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
    if (!store) { res.sendStatus(404); return; }
    res.setHeader('Cache-Control', 'private, no-store');
    res.locals.wbFbsStore = store;
    next();
  })
  .get(async (req, res) => {
    const id = req.query.supply;
    if (id !== undefined && typeof id !== 'string') { res.sendStatus(400); return; }
    try { res.json(await readWbFbsSupply(res.locals.wbFbsStore, id)); }
    catch (error) {
      res.status(error instanceof SyncDeferred ? 429 : 409).json({ error: error instanceof SyncRejected && [401,402,403].includes(error.status) ?
        'ВБ не предоставил доступ. Проверьте токен категории «Маркетплейс» и условия доступа.' : 'ВБ не подтвердил данные поставок FBS.' });
    }
  })
  .post(requireSameOrigin, async (req, res) => {
    try { res.json(await changeWbFbsSupply(res.locals.wbFbsStore, req.body)); }
    catch (error) {
      res.status(error instanceof SyncDeferred ? 429 : error instanceof SyncRejected && error.status < 500 ? 409 : 502)
        .json({ error: 'ВБ не подтвердил изменение. Сверьте поставку и права токена «Маркетплейс» перед повтором.' });
    }
  });

router.get('/marketplace/inventory/ozon-supply-slots/:id', async (req, res) => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
  const id = Number(req.params.id), storeId = storeIdFromRequest(req);
  const operation = req.query.operation;
  if (!storeId || !Number.isSafeInteger(id) || id <= 0 ||
      (operation !== undefined && (typeof operation !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(operation)))) {
    res.sendStatus(400); return;
  }
  const [store] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!store) { res.sendStatus(404); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const reserve = (url: string) => reserveMarketplaceRequest(store, url);
    res.json(typeof operation === 'string' ? await getOzonSupplySlotStatus(store, operation, reserve) :
      await getOzonSupplySlots(store, id, reserve));
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 409).json({
      error: error instanceof SyncRejected && [401,403].includes(error.status) ?
        'Проверьте права Seller API на поставки Ozon.' : 'Ozon пока не предоставил интервалы или статус. Проверьте состояние заявки.',
    });
  }
});

router.post('/marketplace/inventory/ozon-supply-slots/:id', requireSameOrigin, async (req, res) => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
  const id = Number(req.params.id), storeId = storeIdFromRequest(req);
  const { from, to, confirmed } = req.body ?? {};
  if (!storeId || !Number.isSafeInteger(id) || id <= 0 || confirmed !== true ||
      typeof from !== 'string' || typeof to !== 'string' || from.length > 48 || to.length > 48) {
    res.sendStatus(400); return;
  }
  const [store] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!store) { res.sendStatus(404); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await changeOzonSupplySlot(store, id, from, to, url => reserveMarketplaceRequest(store, url));
    if (!result.operationId) {
      res.status(409).json({ error: 'Ozon не подтвердил изменение интервала. Сверьте заявку перед повтором.', reasons: result.reasons }); return;
    }
    res.json(result);
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : error instanceof SyncRejected && error.status < 500 ? 409 : 502)
      .json({ error: error instanceof SyncRejected && error.status === 409 ? 'Интервал уже недоступен. Обновите список.' :
        'Изменение не подтверждено. Проверьте интервал заявки перед повтором.' });
  }
});

router.post('/marketplace/inventory/ozon-direct-draft', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const isRead = req.body?.draftId !== undefined;
  const draftId = isRead ? Number(req.body.draftId) : 0;
  const payload = isRead ? null : directSupplyRequest(req.body);
  const action = req.body?.action ?? 'draft';
  const target = action === 'slots' || action === 'submit' ? directSupplyTarget(req.body) : null;
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Вы можете создавать черновики поставок с ролью владельца или администратора.' }); return;
  }
  if (!storeId || !['draft', 'slots', 'submit', 'status'].includes(action) ||
      (isRead ? !Number.isSafeInteger(draftId) || draftId <= 0 : !payload || action !== 'draft') ||
      ((action === 'slots' || action === 'submit') && !target) ||
      (action === 'submit' && ![req.body.start, req.body.end].every(value => typeof value === 'string' && value.length <= 40))) {
    res.status(400).json({ error: 'Проверьте магазин, товар, количество и кластер поставки.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const reserve = (url: string) => reserveMarketplaceRequest(connection, url);
    if (payload) res.json(await createOzonDirectDraft(connection, payload, reserve));
    else if (action === 'slots' && target) res.json(await getOzonDirectTimeslots(connection, target, reserve));
    else if (action === 'submit' && target) res.json(await requestOzonDirectSupply(connection, target, req.body.start, req.body.end, reserve));
    else if (action === 'status') res.json(await getOzonDirectSupplyStatus(connection, draftId, reserve));
    else res.json(await getOzonDirectDraft(connection, draftId, reserve));
  } catch (error) {
    const status = error instanceof SyncDeferred ? 429 : error instanceof SyncRejected && [403, 409].includes(error.status) ? error.status : 502;
    res.status(status).json({ error: status === 409 ? 'Интервал больше недоступен. Обновите список интервалов.'
      : status === 403
        ? 'У ключа Ozon нет доступа к черновикам поставок FBO.' : errorMessage(error) });
  }
});

router.get('/marketplace/inventory/wb-drafts', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const id = req.query.draftId;
  if (!storeId || (id !== undefined && !validWbDraftId(id))) {
    res.status(400).json({ error: 'Выберите магазин ВБ и черновик.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин ВБ недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try { res.json(await listWbSupplyDrafts(connection, typeof id === 'string' ? id : undefined)); }
  catch (error) { wbDraftError(res, error); }
});

router.post('/marketplace/inventory/wb-drafts', async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Менять черновики может владелец или администратор компании.' }); return;
  }
  const storeId = storeIdFromRequest(req);
  const change = checkWbDraftChange(req.body);
  if (!storeId || !change) { res.status(400).json({ error: 'Проверьте магазин, черновик, SKU и количество.' }); return; }
  const [connection] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин ВБ недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try { res.json(await changeWbSupplyDraft(connection, change)); }
  catch (error) { wbDraftError(res, error); }
});

function wbDraftError(res: import('express').Response, error: unknown) {
  if (error instanceof SyncDeferred) {
    res.status(429).json({ error: error.message, retryAt: new Date(error.retryAt).toISOString() });
  } else if (error instanceof SyncRejected && [401, 403].includes(error.status)) {
    res.status(403).json({ error: 'Для черновиков нужен персональный или сервисный ключ ВБ с правами на поставки.' });
  } else if (error instanceof SyncRejected && [400, 404, 422].includes(error.status)) {
    res.status(error.status).json({ error: error.status === 422 ? 'ВБ не принял SKU. Проверьте штрихкод в карточке товара.' : 'Проверьте, что черновик есть в кабинете ВБ.' });
  } else {
    res.status(502).json({ error: error instanceof WbDraftError ? error.message : 'Не удалось подтвердить состояние черновика ВБ.' });
  }
}

router.get('/marketplace/inventory/supply/:supplyId', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const supplyId = req.params.supplyId;
  const supplySource = req.query.source as SupplyDetailSource;
  const marketplace = req.query.marketplace;
  const preorder = req.query.preorder === '1';
  if (!storeId || !/^[1-9]\d{0,18}$/.test(supplyId) || !supplyDetailSources.includes(supplySource)
    || (marketplace !== 'ozon' && marketplace !== 'wildberries')
    || ((marketplace === 'ozon' || preorder) && (supplySource === 'packages' || supplySource === 'discrepancies'))) {
    res.status(400).json({ error: 'Выберите магазин, поставку и доступный отчёт.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), marketplace, storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  const shop = { id: connection.id, name: connection.storeName, marketplace };
  try {
    const result = await sharedDataset<Awaited<ReturnType<typeof loadSupplyDetail>>>(connection, 'supply-detail', { supplyId, preorder, supplySource, ...(marketplace === 'wildberries' && supplySource === 'items' ? { sourceVersion: 2 } : {}) });
    res.json({ shop, ...result });
  } catch (error) {
    const unavailable = supplySource === 'discrepancies' && error instanceof SyncRejected && [401, 402, 403].includes(error.status);
    res.json({ shop, error: unavailable ? 'Для отчёта о расхождениях ВБ нужен персональный или сервисный ключ с правами на поставки.' : errorMessage(error),
      waiting: error instanceof SyncDeferred });
  }
});

router.post('/marketplace/inventory/stock', async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Менять остатки может владелец или администратор компании.' }); return;
  }
  const storeId = storeIdFromRequest(req);
  const platform = req.body?.marketplace;
  const input = validateStockChange(req.body, platform);
  if (!storeId || (platform !== 'ozon' && platform !== 'wildberries') || !input) {
    res.status(400).json({ error: 'Проверьте магазин, склад, товар и новый остаток.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  try {
    const result = await changeMarketplaceStock(connection, input);
    if (result.status !== 'rejected') await queueSellerStockRefresh(connection).catch(() => undefined);
    res.json(result);
  }
  catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 502).json({
      error: error instanceof SyncDeferred ? error.message : 'Не удалось проверить остаток на площадке. Попробуйте позже.',
    });
  }
});

router.get(['/marketplace/notices', '/marketplace/integrations/notices'], async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (req.query.storeId !== undefined && !storeId) {
    res.status(400).json({ error: 'Выберите подключённый магазин.' }); return;
  }
  const technical = req.path === '/marketplace/integrations/notices';
  const stores = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))
  ))).flatMap(group => group ?? []);
  const { from } = completedFinanceWindows().current;
  const shops = await Promise.all(stores.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName, marketplace: connection.marketplace };
    try {
      const result = await sharedDataset<Awaited<ReturnType<typeof loadMarketplaceNotices>>>(connection, 'notices', { from });
      return { ...shop, sync: result.sync, notices: result.notices.filter(item => item.technical === technical) };
    } catch (error) {
      return { ...shop, error: errorMessage(error), waiting: error instanceof SyncDeferred };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ shops });
});

router.get('/marketplace/notices/orders', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (req.query.storeId !== undefined && !storeId) {
    res.status(400).json({ error: 'Выберите подключённый магазин.' }); return;
  }
  const { from, to } = dashboardWindow('current');
  const stores = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))
  ))).flatMap(group => group ?? []);
  const shops = await Promise.all(stores.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName, marketplace: connection.marketplace };
    try {
      const result = await sharedSalesOrders(connection, from, to);
      const errors = result.sources.flatMap(source => source.error ? [source.source + ' · ' + source.error] : []);
      let sources = result.sources;
      if (connection.marketplace === 'wildberries') {
        try {
          const feed = await sharedDataset<Awaited<ReturnType<typeof loadWbOrderFeed>>>(connection, 'wb-order-feed',
            { ...wbOrderFeedWindow(), sourceVersion: 2 });
          sources = applyWbOrderFeed(sources, feed.statuses, new Map(), from, to);
          if (feed.sync.issue) errors.push('Лента ВБ · ' + feed.sync.issue);
        } catch (error) { errors.push('Лента ВБ · ' + errorMessage(error)); }
      }
      const rows = sources.flatMap(source => source.lines)
        .sort((a, b) => b.date.localeCompare(a.date));
      const unique = new Map<string, typeof rows[number]>();
      for (const row of rows) {
        const key = row.source + ':' + row.orderNumber + ':' + row.category;
        if (!unique.has(key)) unique.set(key, row);
      }
      const sellerActions: Record<string, string> = {
        awaiting_packaging: 'Соберите отправление', awaiting_deliver: 'Подготовьте отправление к отгрузке',
      };
      const notices = [...unique.values()].slice(0, 100).map(row => ({
        id: row.id, date: row.date, title: row.orderNumber, orderNumber: row.orderNumber, category: row.category,
        body: [row.source, row.status, row.reason].filter(Boolean).join(' · '),
        ...(row.source === 'Ozon FBS' && Object.hasOwn(sellerActions, row.status) ? { action: sellerActions[row.status] } : {}),
      }));
      return { ...shop, sync: result.sync, notices, error: errors.join(' / ') };
    } catch (error) {
      return { ...shop, error: errorMessage(error), waiting: error instanceof SyncDeferred };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ shops });
});

router.get('/marketplace/integrations/status', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (req.query.storeId !== undefined && !storeId) {
    res.status(400).json({ error: 'Выберите подключённый магазин.' }); return;
  }
  const stores = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))
  ))).flatMap(group => group ?? []);
  const rows = await datasetStatuses(stores);
  const datasets = rows.flatMap(({ params, ...row }) => {
    const source = row.kind === 'inventory' ? params.inventorySource
      : row.kind === 'campaign-details' ? params.campaignMode ?? null : row.kind === 'ozon-inbox-access' ? params.inboxTab : null;
    const store = stores.find(item => item.id === row.storeId);
    return store ? [{ ...row, source, storeName: store.storeName, marketplace: store.marketplace,
      problem: row.problem ?? savedSyncProblem(row.error),
      from: params.from ?? null, to: params.to ?? null, actionId: params.actionId ?? null,
      sourceVersion: params.sourceVersion ?? null }] : [];
  });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ datasets, worker: marketplaceWorkerStatus() });
});

router.get(['/marketplace/inventory/replenishment-signals', '/marketplace/promotion/product-signals'], requireCompanySection('funnel'), async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const article = typeof req.query.article === 'string' ? req.query.article : undefined;
  const articles = article ? [article] : typeof req.query.articles === 'string' ? req.query.articles.split('~') : [];
  if (!storeId || !articles.length || articles.length > 10 || articles.some(article => !article || article.length > 100)) {
    res.status(400).json({ error: 'Выберите до десяти товаров одного магазина.' }); return;
  }
  const [connection] = (await Promise.all((['ozon','wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))))).flatMap(group => group ?? []);
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  const matches = await savedReplenishmentSignals(connection, articles, Boolean(article));
  if (!article) { res.json({ matches }); return; }
  const stock = await sharedPlatformStock(connection, connection.marketplace === 'ozon').catch(() => undefined);
  const amounts = stock ? platformStockAmounts(stock, connection.marketplace) : undefined;
  const key = (connection.marketplace === 'ozon' ? 'offer:' : 'sku:') + article;
  res.json({ matches, stock: amounts?.get(key) ?? null, checkedAt: stock?.sync.updatedAt ?? null,
    stockConfirmed: Boolean(stock && !stock.more && !stock.sync.stale && amounts?.has(key)),
    stockSource: connection.marketplace === 'ozon' ? 'Ozon · остаток товара в продаже'
      : stock?.aggregate ? 'ВБ · сводный складской отчёт' : 'ВБ · склады площадки' });
});

router.get('/marketplace/integrations/audit-signal-history', async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.status(400).json({ error: 'Выберите подключённый магазин.' }); return; }
  const company = companyIdFromRequest(req);
  const allowed = allowedStoreIds(req);
  const stores = await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(company, platform, storeId, allowed)));
  const connection = stores.flatMap(result => result ?? [])[0];
  if (!connection) { res.sendStatus(404); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json(await auditSignalHistory(connection));
});

router.post('/marketplace/quality/dimensions', async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '') && !req.companyPermissions?.canEditCogs) {
    res.status(403).json({ error: 'У вашей роли нет права менять карточки.' }); return;
  }
  const storeId = storeIdFromRequest(req);
  const { id, dimensions, fingerprint } = req.body ?? {};
  const { length, width, height } = dimensions ?? {};
  if (!storeId || typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id) ||
    ![length, width, height].every(value => Number.isSafeInteger(value) && value > 0) ||
    (fingerprint !== undefined && (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)))) {
    res.status(400).json({ error: 'Проверьте товар, магазин и габариты в сантиметрах.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин ВБ недоступен.' }); return; }
  const { rows: [link] } = await pool.query<{ sku: string }>(`
    SELECT seller_sku AS sku FROM marketplace_product_links
    WHERE connection_id=$1 AND external_id=$2 AND NOT COALESCE((item->>'archived')::boolean,false) LIMIT 1
  `, [storeId, id]);
  if (!link) { res.status(404).json({ error: 'Активная карточка ещё не загружена в каталог.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const keys = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
    if (fingerprint) await reserveMarketplaceRequest(connection, 'https://content-api.wildberries.ru/content/v2/cards/update');
    const plan = await prepareCardChanges('wildberries', keys, link.sku, id, { name: '', description: '', brand: '', dimensions: { length, width, height } });
    if (!fingerprint) { res.json({ fields: plan.fields, fingerprint: plan.fingerprint }); return; }
    if (plan.fingerprint !== fingerprint) { res.status(409).json({ error: 'Карточка изменилась. Сравните габариты ещё раз.' }); return; }
    res.json({ message: await sendCardChanges('wildberries', keys, link.sku, plan) });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 502).json({ error: error instanceof SyncDeferred ? error.message
      : 'ВБ не подтвердил операцию. Проверьте параметры и вес в карточке товара.' });
  }
});

router.get('/marketplace/quality', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const source = req.query.source;
  if ((req.query.storeId !== undefined && !storeId) || !isQualitySource(source)) {
    res.status(400).json({ error: 'Выберите магазин и отчёт о качестве.' }); return;
  }
  const dates = completedFinanceWindows().current;
  const canSeeFinance = ['owner', 'admin'].includes(req.companyRole ?? '') || req.companyPermissions?.canSeeFinance;
  const stores = await findConnections(companyIdFromRequest(req), qualitySources[source].marketplace, storeId, allowedStoreIds(req)) ?? [];
  const params = source === 'rating' || source === 'index' || source === 'blocked' ? { qualitySource: source } : { qualitySource: source, ...dates };
  const shops = await Promise.all(stores.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName };
    try {
      const dataset = await sharedDataset<Awaited<ReturnType<typeof loadQuality>>>(connection, 'quality', params);
      if (canSeeFinance && (source === 'deductions' || source === 'labeling') && dataset.rows.some(row => row.itemId)) {
        const reports = await savedFinanceWindows<Awaited<ReturnType<typeof getWildberriesFinanceReport>>>(connection, dates.from, dates.to);
        const days = reports.flatMap(report => report.dashboardDaily ?? []);
        return { ...shop, ...dataset, rows: dataset.rows.map(row => ({ ...row, accrual: wbQualityAccrual(source, row, days) })) };
      }
      const rows = canSeeFinance ? dataset.rows : dataset.rows.map(({ charge: _charge, reversal: _reversal, orderAmount: _amount, currency: _currency, ...row }) => row);
      return { ...shop, ...dataset, rows };
    } catch (error) {
      return { ...shop, error: errorMessage(error), waiting: error instanceof SyncDeferred };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ shops, ...dates });
});

function ozonInboxFailure(error: unknown) {
  if (error instanceof SyncRejected) {
    if (error.reason === 'subscription' || error.status === 402) return { state: 'subscription' };
    return { state: error.status === 403 ? 'denied' : error.status === 401 ? 'key' : 'error', detail: errorMessage(error) };
  }
  return { state: error instanceof SyncDeferred ? 'waiting' : 'error', detail: errorMessage(error) };
}

router.get('/marketplace/inbox/ozon-access', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (req.query.storeId !== undefined && !storeId) { res.status(400).json({ error: 'Выберите магазин Ozon.' }); return; }
  const stores = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  const shops = await Promise.all(stores.map(async connection => {
    const check = async (inboxTab: 'reviews' | 'questions') => {
      try {
        const result = inboxTab === 'reviews' ? await ozonReviewAccess(connection)
          : await sharedDataset<Awaited<ReturnType<typeof loadOzonInboxCounter>>>(connection, 'ozon-inbox-access', { inboxTab });
        return { state: result.sync.stale ? 'stale' : 'available', count: result.count, newCount: result.newCount,
          unprocessedCount: result.unprocessedCount, checkedAt: result.sync.updatedAt, detail: result.sync.issue,
          waiting: result.sync.stale && result.sync.state !== 'blocked' };
      } catch (error) { return ozonInboxFailure(error); }
    };
    const [reviews, questions] = await Promise.all([check('reviews'), check('questions')]);
    return { id: connection.id, name: connection.storeName, reviews, questions };
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ shops });
});

type OzonInboxEntries = Awaited<ReturnType<typeof loadOzonInboxEntries>>;
function ozonReviewListOptions(req: import("express").Request) {
  const id = req.query.entry;
  return {
    sourceVersion: ozonReviewEntriesVersion,
    ...(isOzonInboxCursor(id) && id ? { reviewId: id } : {}),
    ...(isOzonReviewStatus(req.query.status) ? { reviewStatus: req.query.status } : {}),
    ...(req.query.sort === 'oldest' ? { oldest: true } : {}),
  };
}

router.route('/marketplace/inbox/ozon-review-rules')
  .get(async (req, res, next) => {
    if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
      res.json({ editable: false, enabledAt: null, rules: [] });
      return;
    }
    try {
      const companyId = companyIdFromRequest(req);
      const stores = await findConnections(companyId, 'ozon', null, allowedStoreIds(req)) ?? [];
      await Promise.allSettled(stores.map(canSendOzonReviewReplies));
      res.setHeader('Cache-Control', 'private, no-store').json({
        editable: true, ...await readOzonReviewReplySettings(companyId),
      });
    } catch (error) { next(error); }
  })
  .put(requireSameOrigin, async (req, res, next) => {
    if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
      res.status(403).json({ error: 'Автоответы настраивает владелец или администратор.' });
      return;
    }
    try {
      const companyId = companyIdFromRequest(req);
      const stores = await findConnections(companyId, 'ozon', null, allowedStoreIds(req)) ?? [];
      if (req.body?.enabled === true) {
        const states = await Promise.allSettled(stores.map(canSendOzonReviewReplies));
        if (!states.some(state => state.status === 'fulfilled' && state.value)) {
          res.status(409).json({ error: 'Ozon ещё не подтвердил право отвечать на отзывы. Проверьте доступ магазина и права ключа.' }); return;
        }
      }
      const saved = await writeOzonReviewReplySettings(companyId, stores.map(store => store.id), req.body);
      res.json({ editable: true, ...saved });
    } catch (error) {
      if (error instanceof OzonReviewError) res.status(error.status).json({ error: error.message });
      else next(error);
    }
  });

router.get('/marketplace/inbox/ozon-review-comments', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const id = req.query.entry;
  if (!storeId || !isOzonInboxCursor(id) || !id) {
    res.status(400).json({ error: 'Выберите отзыв и магазин Ozon.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const credentials = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
    res.json({ comments: await readOzonReviewComments(connection, credentials, id) });
  } catch (error) {
    const status = error instanceof SyncDeferred ? 429 : error instanceof OzonReviewError ? error.status : 502;
    res.status(status).json({ error: error instanceof SyncDeferred || error instanceof OzonReviewError
      ? error.message : 'Не удалось проверить комментарии к отзыву Ozon.' });
  }
});

router.route('/marketplace/inbox/ozon-entries')
  .get(async (req, res): Promise<void> => {
    const storeId = storeIdFromRequest(req);
    const tab = req.query.tab;
    const cursor = req.query.cursor ?? '';
    if (!storeId || !isOzonInboxFeature(tab) || !isOzonInboxCursor(cursor)) {
      res.status(400).json({ error: 'Выберите магазин Ozon и раздел обращений.' }); return;
    }
    const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
    if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const result = await sharedDataset<OzonInboxEntries>(connection, 'ozon-inbox-entries',
        { inboxTab: tab, inboxCursor: cursor, ...(tab === 'reviews' ? ozonReviewListOptions(req) : {}) });
      const [products, pending] = tab === 'reviews'
        ? await Promise.all([ozonReviewProducts(connection, result.items), pendingOzonReviewReplies(connection, result.items.map(item => item.id))])
        : [null, null];
      res.json({ ...result, items: products ? result.items.map(item => ({ ...item, product: products.get(item.sku) ?? null,
        awaitingReply: pending?.has(item.id) })) : result.items,
        state: result.sync.stale ? 'stale' : 'available', canReply: result.canReply && !result.sync.stale });
    } catch (error) { res.json(ozonInboxFailure(error)); }
  })
  .post(requireSameOrigin, async (req, res): Promise<void> => {
    const storeId = storeIdFromRequest(req);
    const tab = req.query.tab;
    const cursor = req.query.cursor ?? '';
    const id: unknown = req.body?.id;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!storeId || !isOzonInboxFeature(tab) || !isOzonInboxCursor(cursor) || !isOzonInboxCursor(id) || !id
      || [...message].length < 2 || [...message].length > 3000) {
      res.status(400).json({ error: 'Выберите обращение и введите от 2 до 3000 символов.' }); return;
    }
    const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
    if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
    try {
      const report = await sharedDataset<OzonInboxEntries>(connection, 'ozon-inbox-entries',
        { inboxTab: tab, inboxCursor: cursor, ...(tab === 'reviews' ? ozonReviewListOptions(req) : {}) });
      if (!report.canReply || report.sync.stale) {
        res.status(403).json({ error: 'Ozon ещё не подтвердил право отвечать через ключ этого магазина.' }); return;
      }
      const item = report.items.find(row => row.id === id);
      if (!item) { res.status(404).json({ error: 'Обращение недоступно в этом магазине.' }); return; }
      const credentials = decryptCredentials<{ clientId: string; apiKey: string }>(connection.credentialsCiphertext);
      if (tab === 'reviews') {
        if (item.hasContent !== true) {
          res.status(422).json({ error: 'Ozon разрешает ответы на отзывы с текстом, фото или видео.' }); return;
        }
        const comments = await readOzonReviewComments(connection, credentials, item.id);
        if (comments.length >= 100 || comments.some(comment => comment.seller && !comment.rejected)) {
          res.status(409).json({ error: 'Ответ магазина уже есть или Ozon вернул неполный список комментариев. Проверьте отзыв перед отправкой.' }); return;
        }
        await sendOzonReviewReply(connection, item, message);
        res.json({ accepted: true });
        return;
      }
      const reply = prepareOzonInboxReply(credentials, tab, item, message);
      if (!reply) { res.status(409).json({ error: 'Ozon не передал SKU этого вопроса. Ответьте в Ozon Seller.' }); return; }
      const extendWait = await reserveMarketplaceRequest(connection, reply.url);
      const response = await fetch(reply.url, reply.init);
      if (response.status === 429 || response.headers.get('Ratelimit-Remaining') === '0') await extendWait(response.headers);
      if (response.status === 429) {
        res.status(429).json({ error: 'Ozon ограничил запросы. Черновик ответа сохранён в форме.' }); return;
      }
      if (response.status >= 400 && response.status < 500) {
        res.status(422).json({ error: `Ozon отклонил ответ (HTTP ${response.status}). Проверьте права ключа и обращение в Ozon Seller.` }); return;
      }
      if (!response.ok || !confirmedOzonInboxReply(await response.json().catch(() => null), reply.result)) {
        res.status(502).json({ error: 'Ozon не подтвердил отправку. Проверьте обращение в Ozon Seller перед повтором.' }); return;
      }
      res.json({ accepted: true });
    } catch (error) {
      if (error instanceof SyncDeferred) { res.status(429).json({ error: errorMessage(error) }); return; }
      if (error instanceof OzonReviewError) { res.status(error.status).json({ error: error.message }); return; }
      res.status(502).json({ error: 'Ozon не подтвердил отправку. Проверьте обращение в Ozon Seller перед повтором.' });
    }
  });

router.get('/marketplace/inbox', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const tab = req.query.tab;
  const page = Number(req.query.page ?? 0);
  const cursor = Number(req.query.cursor ?? 0);
  if ((req.query.storeId !== undefined && !storeId) || !isInboxTab(tab)
    || !Number.isInteger(page) || page < 0 || page > 332
    || !Number.isSafeInteger(cursor) || cursor < 0) {
    res.status(400).json({ error: 'Проверьте магазин, вкладку и страницу обращений.' }); return;
  }
  const stores = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  const chatId = typeof req.query.chatId === 'string' ? req.query.chatId : '';
  const priority = tab !== 'chats' && req.query.queue === 'attention' && req.query.answered !== '1';
  const shops = await Promise.all(stores.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName };
    try {
      if (tab === 'chats' && chatId && storeId) {
        const saved = await sharedDataset<Awaited<ReturnType<typeof loadInbox>>>(connection, 'wb-inbox', { inboxTab: 'chats' });
        if (!saved.chats?.some(chat => chat.id === chatId)) return { ...shop, error: 'Чат недоступен в этом магазине.' };
        const { messages, next, sync } = await sharedDataset<Awaited<ReturnType<typeof loadChatEvents>>>(connection, 'wb-chat-events', { cursor });
        return { ...shop, messages: messages?.filter(message => message.chatId === chatId), next, sync };
      }
      const read = (number: number) => sharedDataset<Awaited<ReturnType<typeof loadInbox>>>(connection, 'wb-inbox',
        tab === 'chats' ? { inboxTab: tab } : { inboxTab: tab, answered: req.query.answered === '1', page: number,
          ...(req.query.sort === 'oldest' || priority ? { oldest: true } : {}) });
      const first = await read(page);
      const { chats, items: firstItems, ...result } = first;
      const items = firstItems?.map(item => ({ ...item, page }));
      let coverage = priority ? { checked: items?.length ?? 0, pages: 1, hasMore: (firstItems?.length ?? 0) >= 30, partial: first.sync.stale } : undefined;
      if (coverage?.hasMore && page < 332 && items) {
        try {
          const next = await read(page + 1);
          const seen = new Set(items.map(item => item.id));
          for (const item of next.items ?? []) {
            if (!seen.has(item.id)) { items.push({ ...item, page: page + 1 }); seen.add(item.id); }
          }
          coverage = { checked: items.length, pages: 2, hasMore: (next.items?.length ?? 0) >= 30, partial: coverage.partial || next.sync.stale };
        } catch {
          coverage.partial = true;
        }
      }
      const articles = [...new Set([...(items ?? []), ...(chats ?? [])].map(item => item.article).filter(Boolean))];
      const { rows: products } = articles.length
        ? await pool.query<{ sellerSku: string; externalId: string; title: string; image: string | null }>(`
            SELECT seller_sku AS "sellerSku", external_id AS "externalId", item->>'productName' AS title,
              item->'images'->>0 AS image FROM marketplace_product_links
            WHERE connection_id=$1 AND (seller_sku=ANY($2::text[]) OR external_id=ANY($2::text[]))
          `, [connection.id, articles]).catch(() => ({ rows: [] }))
        : { rows: [] };
      const bySku = new Map(products.map(product => [product.sellerSku, product]));
      const byId = new Map(products.map(product => [product.externalId, product]));
      const productFor = (article: string, byExternalId = false) => {
        const product = byExternalId ? byId.get(article) : bySku.get(article) ?? byId.get(article);
        return {
          productTitle: product?.title,
          image: /^https:\/\/basket-\d+\.(?:wbbasket|wb)\.ru\//.test(product?.image ?? '') ? product?.image : null,
        };
      };
      return { ...shop, ...result, coverage, items: items?.map(({ firstName: _firstName, ...item }) => ({ ...item, ...productFor(item.article) })),
        chats: chats?.map(({ sign, ...chat }) => ({ ...chat, ...productFor(chat.article, true), canReply: Boolean(sign) })) };
    } catch (error) {
      return { ...shop, error: errorMessage(error), waiting: error instanceof SyncDeferred };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ shops });
});

router.get('/marketplace/inbox/reply-rules', async (req, res, next) => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.json({ editable: false, enabledAt: null, rules: [] }); return; }
  try {
    res.setHeader('Cache-Control', 'private, no-store').json({
      editable: true, ...await readWbReviewReplySettings(companyIdFromRequest(req)),
    });
  } catch (error) { next(error); }
});

router.put('/marketplace/inbox/reply-rules', requireSameOrigin, async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Автоответы настраивает владелец или администратор.' }); return;
  }
  try {
    res.json({ editable: true, ...await writeWbReviewReplySettings(companyIdFromRequest(req), req.body) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Не удалось сохранить автоответы.' });
  }
});

router.post('/marketplace/inbox/reply', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const { tab, id, message } = req.body ?? {};
  const text = typeof message === 'string' ? message.trim() : '';
  if (!storeId || !isInboxTab(tab) || typeof id !== 'string' || !id || id.length > 150
    || text.length < (tab === 'chats' ? 1 : 2) || Array.from(text).length > (tab === 'chats' ? 1000 : 5000)) {
    res.status(400).json({ error: 'Проверьте обращение и текст ответа.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  try {
    const answered = req.body.answered === true;
    const page = Number(req.body.page ?? 0);
    if (!Number.isInteger(page) || page < 0 || page > 332) { res.status(400).json({ error: 'Страница обращений недоступна.' }); return; }
    const items = await sharedDataset<Awaited<ReturnType<typeof loadInbox>>>(connection, 'wb-inbox',
      tab === 'chats' ? { inboxTab: tab } : { inboxTab: tab, answered, page, ...(req.body.oldest === true ? { oldest: true } : {}) });
    const item = items.items?.find(item => item.id === id);
    const chat = items.chats?.find(chat => chat.id === id);
    if (!item && !chat) { res.status(404).json({ error: 'Обращение недоступно в этом магазине.' }); return; }
    if (item?.answer && !item.editable) { res.status(409).json({ error: 'ВБ не разрешает менять этот ответ.' }); return; }
    const sign = chat?.sign ? decryptCredentials<{ value: string }>(chat.sign).value : undefined;
    const { url, method, body } = wbReply(tab, id, text, Boolean(item?.answer), sign);
    const extendWait = await reserveMarketplaceRequest(connection, url);
    const { apiKey } = decryptCredentials<{ apiKey: string }>(connection.credentialsCiphertext);
    const response = await fetch(url, {
      method, body, headers: { Authorization: apiKey, ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {}) },
      signal: AbortSignal.timeout(20_000), redirect: 'error',
    });
    if (response.status === 429 || response.headers.get('X-Ratelimit-Remaining') === '0') await extendWait(response.headers);
    const result = response.status === 204 ? null
      : await response.json().catch(() => null) as { error?: boolean; errors?: unknown[] } | null;
    if (!response.ok || result?.error || result?.errors?.length || (response.status !== 204 && !result)) {
      res.status(response.status === 429 ? 429 : 502).json({ error: response.ok
        ? 'ВБ не подтвердил отправку. Проверьте обращение в кабинете площадки.'
        : `ВБ вернул HTTP ${response.status}. Проверьте права ключа и состояние обращения.` }); return;
    }
    res.json({ accepted: true });
  } catch (error) {
    if (error instanceof SyncDeferred) { res.status(429).json({ error: errorMessage(error) }); return; }
    res.status(502).json({ error: 'Не удалось подтвердить отправку. Проверьте обращение на ВБ перед повторной попыткой.' });
  }
});

async function visibleCampaignDetails(connection: MarketplaceConnection, campaign: Campaign, canSeeFinance: boolean, includeStock = false) {
  const isOzon = connection.marketplace === 'ozon';
  const products = isOzon && isOzonClickCampaign(campaign);
  let loaded: (CampaignDetailsData & { sync: SyncStatus }) | undefined;
  let detail: string | undefined;
  let pending = false;
  if (isOzon || (canSeeFinance && ['4', '9', '11'].includes(campaign.status))) {
    try {
      loaded = await sharedDataset<CampaignDetailsData>(connection, 'campaign-details', {
        campaignId: campaign.id,
        ...(isOzon ? { campaignMode: products ? 'products' : 'objects', ...(campaign.strategy ? { strategy: campaign.strategy } : {}) } : {}),
      });
    } catch (error) {
      detail = (isOzon ? 'Объекты кампании: ' : 'Остаток бюджета: ') + errorMessage(error);
      pending = error instanceof SyncDeferred;
    }
  }
  const items = isOzon ? loaded?.items : campaign.items;
  if (!isOzon && !items && !detail) {
    detail = 'Товары и ставки появятся после обновления списка кампаний ВБ.';
    pending = true;
  }
  const hasProducts = Boolean(items?.length && (!isOzon || products));
  const stockReport = async () => {
    if (!hasProducts || !includeStock) return {};
    try {
      const result = await sharedPlatformStock(connection);
      return { result };
    } catch (error) { return { issue: errorMessage(error), pending: error instanceof SyncDeferred }; }
  };
  const [catalog, stockReportInfo] = await Promise.all([
    hasProducts ? placementCatalog(connection).catch(() => []) : [], stockReport(),
  ]);
  const stock = stockReportInfo.result;
  const byId = new Map(catalog.map(item => [isOzon ? item.sku : item.nmId, item]));
  const skuToArticle = new Map((stock?.rows ?? []).flatMap(row => row.sku && row.article ? [[String(row.sku), String(row.article)] as const] : []));
  const totals = new Map<string, number>();
  const partialItems = new Set<string>();
  for (const row of stock?.rows ?? []) {
    const key = String(row.article ?? '');
    if (!key) continue;
    if (typeof row.available === 'number' && row.available >= 0) {
      totals.set(key, (totals.get(key) ?? 0) + row.available);
    } else partialItems.add(key);
  }
  const wbCpc = !isOzon && canSeeFinance && (campaign.payment ?? campaign.type).toLowerCase() === 'cpc';
  const [paid, billing, dailyLimit] = await Promise.all([
    isOzon && canSeeFinance && catalog.length
      ? placementActionAmounts(connection).catch(() => undefined) : undefined,
    !isOzon && canSeeFinance
      ? sharedDataset<CampaignDetailsData>(connection, 'campaign-details', { campaignMode: 'billing' }).catch(() => undefined)
      : undefined,
    wbCpc && ['4', '9', '11'].includes(campaign.status)
      ? sharedDataset<CampaignDetailsData>(connection, 'campaign-details', { campaignMode: 'daily-limit', campaignId: campaign.id }).catch(() => undefined)
      : undefined,
  ]);
  const recommendations = wbCpc
    ? await savedWbCampaignBidRecommendations(connection, campaign.id, items?.map(item => item.id) ?? [])
    : undefined;
  return {
    ...(items ? { items: items.map(item => {
      const listing = byId.get(item.id);
      const stockKey = isOzon ? skuToArticle.get(item.id) ?? listing?.sellerSku ?? '' : item.id;
      return { id: item.id, title: item.title || listing?.name, sellerSku: listing?.sellerSku,
        settings: canSeeFinance ? item.settings : [], bidRecommendation: recommendations?.get(item.id),
        placementCost: listing ? paid?.get(listing.productId) : undefined,
        ...(includeStock && hasProducts ? {
          availableStock: totals.get(stockKey) ?? (!isOzon && stock && !stock.more && !('aggregate' in stock && stock.aggregate) && !partialItems.has(stockKey) && listing ? 0 : null),
          stockIncomplete: Boolean(stock?.more) || partialItems.has(stockKey), stockStale: Boolean(stock?.sync.stale),
        } : {}) };
    }) } : {}),
    settings: canSeeFinance ? [...(loaded?.settings ?? []), ...(billing?.settings ?? []), ...(dailyLimit?.settings ?? [])] : [],
    detail, pending: pending || Boolean(stockReportInfo.pending), stockIssue: stockReportInfo.issue ?? stock?.sync.issue,
    stockUpdatedAt: stock?.sync.updatedAt, stale: loaded?.sync.stale || billing?.sync.stale || dailyLimit?.sync.stale,
    itemKind: isOzon && !products ? 'objects' : 'products',
  };
}

router.get('/marketplace/promotion/ozon-paid-orders', async (req,res): Promise<void> => {
  const storeId=storeIdFromRequest(req);
  if (!storeId) { res.sendStatus(400); return; }
  const [store]=await findConnections(companyIdFromRequest(req),'ozon',storeId,allowedStoreIds(req)) ?? [];
  if (!store) { res.sendStatus(404); return; }
  const { from,to }=dashboardWindow(req.query.period==='previous' ? 'previous' : 'current');
  res.setHeader('Cache-Control','private, no-store');
  try {
    const [report,orders]=await Promise.all([
      sharedDataset<{rows:PaidOrder[];issues?:string[]}>(store,'ozon-paid-orders',{from,to,sourceVersion:3}),
      sharedSalesOrders(store,from,to),
    ]);
    const usable=orders.sources.filter(source => source.source==='Ozon FBO'||source.source==='Ozon FBS');
    const complete=Boolean(report.sync.updatedAt && orders.sync.updatedAt && usable.length===2 && usable.every(source=>!source.error));
    if (!complete) { res.status(202).json({ detail:'Сверяем рекламный отчёт с отправлениями Ozon.', pending:true }); return; }
    res.json({ ...matchOzonPaidOrders(report.rows,usable), issues:report.issues, stale:report.sync.stale||orders.sync.stale });
  } catch(error) {
    const pending=error instanceof SyncDeferred;
    res.status(pending ? 202 : 200).json({ detail:errorMessage(error),pending });
  }
});

router.get('/marketplace/promotion', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (req.query.storeId !== undefined && !storeId) { res.status(400).json({ error: 'Выберите корректный магазин.' }); return; }
  const campaignId = req.query.campaignId;
  if (campaignId !== undefined && (!storeId || typeof campaignId !== 'string' || !/^[1-9]\d{0,19}$/.test(campaignId))) {
    res.status(400).json({ error: 'Выберите магазин и корректную кампанию.' }); return;
  }
  const allowed = allowedStoreIds(req);
  if (storeId && Array.isArray(allowed) && !allowed.includes(String(storeId))) {
    res.status(403).json({ error: 'У вашей роли нет доступа к этому магазину.' }); return;
  }
  const window = dashboardWindow(req.query.period === 'previous' ? 'previous' : 'current');
  const connections = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowed)
  ))).flatMap(group => group ?? []);
  const canSeeFinance = ['owner', 'admin'].includes(req.companyRole ?? '') || Boolean(req.companyPermissions?.canSeeFinance);
  const canManageCampaigns = ['owner', 'admin'].includes(req.companyRole ?? '');
  const placementOnly = Boolean(storeId && req.query.placement === '1' && canSeeFinance);
  const withPlacement = placementOnly || Boolean(storeId && req.query.placement === 'mark' && canSeeFinance);
  const shops = await Promise.all(connections.map(async connection => {
    const shop = { id: connection.id, marketplace: connection.marketplace, name: connection.storeName };
    const snapshotRequest = sharedSnapshot(connection, window.from, window.to).catch(() => undefined);
    const orderPoints = (snapshot: Awaited<typeof snapshotRequest>) => snapshot &&
      dashboardStoreData(snapshot, connection.marketplace as 'ozon' | 'wildberries').daily
        .map(({ date, orders }) => ({ date, orders }));
    try {
      const platform: SchedulePlatform = connection.marketplace === 'ozon' ? 'ozon' : 'wildberries';
      const [data, snapshot, schedules, observedStates] = await Promise.all([
        sharedPromotion(connection, window.from, window.to),
        snapshotRequest,
        storeId ? pool.query<{ campaign_id: string }>(
          `SELECT campaign_id FROM ${campaignScheduleTable(platform)} WHERE connection_id=$1 AND enabled`, [connection.id]) : undefined,
        storeId ? latestCampaignStates(connection.id) : undefined,
      ]);
      const scheduledIds = new Set(schedules?.rows.map(row => row.campaign_id));
      const visible = {
        ...shop, ...data,
        storeOrders: orderPoints(snapshot),
        orderComparisonSources: {
          attributed: { label: 'Заказы, отнесённые площадкой к рекламе', updatedAt: data.sync.updatedAt },
          base: { label: connection.marketplace === 'ozon' ? 'Заказанные единицы магазина · аналитика Ozon и отправления FBO/FBS'
            : 'Заказы магазина · воронка продаж ВБ', updatedAt: snapshot?.sync.updatedAt ?? null },
        },
        campaigns: await Promise.all(data.campaigns.map(async listed => {
          const status = latestCampaignStatus(platform, listed.status, listed.observedAt, observedStates?.get(listed.id));
          const campaign = { ...listed, status };
          const commands = canManageCampaigns ? campaignActions(platform, campaign) : undefined;
          const base = { id: campaign.id, name: campaign.name, type: campaign.type, status, settings: campaign.settings,
            strategy: campaign.strategy, payment: campaign.payment, searchPlacement: campaign.searchPlacement, scheduleEnabled: scheduledIds.has(campaign.id),
            commands: campaign.id === campaignId ? commands : commands?.filter(command => command === 'pause') };
          if (campaign.id !== campaignId) return base;
          return { ...base, settings: [...campaign.settings, ...(canSeeFinance ? campaign.financeSettings ?? [] : [])],
            ...(canManageCampaigns ? {
              placements: campaign.placements,
              budgetMode: platform === 'ozon' ? ozonBudgetMode(campaign) : undefined,
            } : {}),
            details: await visibleCampaignDetails(connection, campaign, canSeeFinance, true) };
        })),
        days: data.days.map(day => canSeeFinance ? day : { ...day, expense: null, orderAmount: null }),
      };
      if (!withPlacement || connection.marketplace !== 'ozon') return visible;
      let paid: Map<string, number>;
      try { paid = await placementActionAmounts(connection); }
      catch (error) { return { ...visible, actions: placementOnly ? [] : data.actions, placementNote: errorMessage(error) }; }
      if (!paid.size) return placementOnly
        ? { ...visible, actions: [], placementNote: 'По данным отчёта и каталога нет сопоставленных товаров с платным размещением.' }
        : visible;
      const active = data.actions.filter(action => Number.isSafeInteger(Number(action.id)) && Number(action.id) > 0 &&
        (action.eligible !== 0 || action.participating !== 0) && Date.parse(action.to) > Date.now());
      const results = await readActionReports(connection, active);
      const eligible = new Set(active.filter((_, index) => results[index]?.value?.products.some(product => !product.inAction && paid.has(product.id))).map(action => action.id));
      const participating = new Set(active.filter((_, index) => results[index]?.value?.products.some(product => product.inAction && paid.has(product.id))).map(action => action.id));
      const uncertain = results.filter(({ value }) => !value || value.sync.stale || value.errors.length).length;
      return {
        ...visible,
        actions: data.actions.filter(action => !placementOnly || eligible.has(action.id) || participating.has(action.id))
          .map(action => ({ ...action, placementEligible: eligible.has(action.id), placementParticipating: participating.has(action.id) })),
        placementNote: uncertain ? `Список подходящих товаров пока неполный для ${uncertain} акций.` : null,
      };
    } catch (error) {
      return { ...shop, storeOrders:orderPoints(await snapshotRequest), campaigns: [], days: [], actions: [], errors: [errorMessage(error)] };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ ...window, canSeeFinance, canManageCampaigns, shops });
});

router.route('/marketplace/promotion/wb-clusters/:campaignId')
  .all(requireCompanyFinance, async (req, res, next) => {
    const storeId = storeIdFromRequest(req), campaignId = String(req.params.campaignId), sku = String(req.query.sku ?? '');
    if (!storeId || !/^[1-9]\d{0,15}$/.test(campaignId) || !/^[1-9]\d{0,15}$/.test(sku)) {
      res.status(400).json({ error: 'Выберите магазин, кампанию и товар ВБ.' }); return;
    }
    const [connection] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
    if (!connection) { res.sendStatus(404); return; }
    try {
      const { from, to } = dashboardWindow('current');
      const campaign = (await sharedPromotion(connection, from, to)).campaigns.find(item => item.id === campaignId);
      if (!campaign?.items?.some(item => item.id === sku)) { res.status(404).json({ error: 'Товар не найден в кампании.' }); return; }
      res.setHeader('Cache-Control', 'private, no-store');
      res.locals.wbClusters = { connection, campaign, sku };
      next();
    } catch (error) {
      res.status(error instanceof SyncDeferred ? 202 : 502).json({ detail: errorMessage(error) });
    }
  })
  .get(async (_req, res) => {
    const { connection, campaign, sku } = res.locals.wbClusters as { connection: MarketplaceConnection; campaign: Campaign; sku: string };
    try {
      const result = await sharedDataset<Awaited<ReturnType<typeof loadWbClusterSettings>>>(connection, 'wb-cluster-settings',
        { campaignId: campaign.id, sku });
      res.json({ ...result, canBid: canSetWbClusterBid(campaign) });
    } catch (error) {
      res.status(error instanceof SyncDeferred ? 202 : 502).json({ detail: errorMessage(error) });
    }
  })
  .put(requireSameOrigin, async (req, res) => {
    if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
    const { connection, campaign, sku } = res.locals.wbClusters as { connection: MarketplaceConnection; campaign: Campaign; sku: string };
    const body = req.body ?? {};
    const operation = body.confirmed === true ? wbClusterCommand(body, campaign, sku) : null;
    if (!operation) { res.status(400).json({ error: 'Проверьте параметры и подтвердите изменение.' }); return; }
    try {
      await withCampaignScheduleLock('wildberries', connection.id, campaign.id, async () => {
        const current = await sharedDataset<Awaited<ReturnType<typeof loadWbClusterSettings>>>(connection, 'wb-cluster-settings',
          { campaignId: campaign.id, sku });
        if (current.sync.stale || (body.command === 'minus' && (current.minus === null || JSON.stringify(current.minus) !== JSON.stringify(body.previous)))) {
          res.status(409).json({ error: 'Настройки изменились или обновляются. Откройте список заново перед изменением.' }); return;
        }
        const result = await submitCampaignCommand('wildberries', decryptCredentials(connection.credentialsCiphertext), operation,
          url => reserveMarketplaceRequest(connection, url));
        await queueWbClusterRefresh(connection, campaign.id, sku).catch(() => undefined);
        if (!result.accepted) { res.status(502).json({ error: 'ВБ не подтвердил изменение. Сверьте результат перед повтором.' }); return; }
        res.json({ accepted: true });
      });
    } catch (error) { res.status(error instanceof SyncDeferred ? 429 : 502).json({ error: errorMessage(error) }); }
  });

router.get('/marketplace/promotion/schedule-templates', requireCompanyFinance, async (req, res): Promise<void> => {
  if (!photoCanEdit(req)) { res.sendStatus(403); return; }
  const allowed = allowedStoreIds(req);
  const platforms = ['ozon', 'wildberries'] as const;
  const window = dashboardWindow('current');
  const stores = (await Promise.all(platforms.map(platform => findConnections(companyIdFromRequest(req), platform, null, allowed)))).flatMap(group => group ?? []);
  const items = (await Promise.all(platforms.map(async platform => {
    const sources = stores.filter(store => store.marketplace === platform);
    if (!sources.length) return [];
    const { rows } = await pool.query<{ storeId: number; id: string; hours: number[]; enabled: boolean; earlyMinutes: CampaignEarlyMinutes }>(`
      SELECT connection_id AS "storeId", campaign_id AS id,hours,enabled,${campaignEarlyMinutesSql(platform)} AS "earlyMinutes"
      FROM ${campaignScheduleTable(platform)} schedule
      WHERE connection_id=ANY($1::integer[]) AND cardinality(hours)>0 AND (
        schedule.enabled OR schedule.ever_enabled OR EXISTS (
          SELECT 1 FROM marketplace_campaign_activity activity WHERE activity.connection_id=schedule.connection_id
          AND activity.campaign_id=schedule.campaign_id AND activity.kind='campaign-command' AND activity.source='schedule' AND activity.accepted
        )
      ) ORDER BY enabled DESC,updated_at DESC`, [sources.map(store => store.id)]);
    const names = new Map(await Promise.all(sources.filter(store => rows.some(row => row.storeId === store.id)).map(async store =>
      [store.id, await sharedPromotion(store, window.from, window.to).then(result => result.campaigns, () => [])] as const)));
    return rows.flatMap(row => {
      const campaign = names.get(row.storeId)?.find(item => item.id === row.id);
      if (campaign && ['-1','7','8','CAMPAIGN_STATE_FINISHED','CAMPAIGN_STATE_ARCHIVED'].includes(campaign.status)) return [];
      return [{ ...row, name: campaign?.name || 'Кампания №' + row.id,
        shop: sources.find(store => store.id === row.storeId)!.storeName, marketplace: platform }];
    });
  }))).flat();
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ items });
});

router.post('/marketplace/promotion/campaign-command', requireCompanyFinance, async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Менять кампании могут владелец и администратор магазина.' }); return;
  }
  const id = storeIdFromRequest(req);
  const body: Record<string, unknown> = req.body && typeof req.body === 'object' ? req.body : {};
  if (!id || body.confirmed !== true || (body.command !== 'create' &&
      (typeof body.campaignId !== 'string' || !/^[1-9]\d{0,19}$/.test(body.campaignId)))) {
    res.status(400).json({ error: 'Выберите магазин и подтвердите действие с кампанией.' }); return;
  }
  const [store] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, id, allowedStoreIds(req))
  ))).flatMap(value => value ?? []);
  if (!store) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  const platform = store.marketplace as 'ozon' | 'wildberries';
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    let campaign: Campaign | undefined;
    if (body.command !== 'create') {
      const { from, to } = dashboardWindow('current');
      campaign = (await sharedPromotion(store, from, to)).campaigns.find(item => item.id === body.campaignId);
      if (!campaign) { res.status(409).json({ error: 'Кампания пока недоступна. Дождитесь загрузки списка кампаний.' }); return; }
      const observed = (await latestCampaignStates(store.id, campaign.id)).get(campaign.id);
      const status = latestCampaignStatus(platform, campaign.status, campaign.observedAt, observed);
      if (status !== campaign.status && observed) campaign = { ...campaign, status, observedAt: observed.at.toISOString() };
    }
    if (body.command === 'disable-schedule' && campaign) {
      if (['9', 'CAMPAIGN_STATE_RUNNING'].includes(campaign.status)) {
        res.status(409).json({ error: 'Кампания активна. Обновите состояние и отправьте запрос на паузу.' }); return;
      }
      await withCampaignScheduleLock(platform, store.id, campaign.id, () => disableCampaignSchedule(platform, store.id, campaign!.id));
      res.json({ accepted: true, message: 'Автоматические запуски отключены. Выбранные часы сохранены.' }); return;
    }
    const operation = campaignCommand(platform, body, campaign);
    if (!operation) { res.status(400).json({ error: 'Проверьте параметры. Это действие может быть недоступно для выбранной кампании.' }); return; }
    const submit = async () => {
      const timeCommand = campaign && isCampaignTimeCommand(body.command) ? body.command : null;
      if (timeCommand && campaign) await observeCampaignActivity(store.id, platform, [campaign])
        .catch(() => req.log.warn('Could not record campaign state before a manual command'));
      const result = await submitCampaignCommand(platform, decryptCredentials(store.credentialsCiphertext), operation, url => reserveMarketplaceRequest(store, url));
      if (timeCommand && campaign) await recordCampaignCommand(store.id, campaign.id, timeCommand, 'manual', result)
        .catch(() => req.log.warn('Could not record manual campaign command'));
      return result;
    };
    const result = campaign && isCampaignTimeCommand(body.command)
      ? await withCampaignScheduleLock(platform, store.id, campaign.id, async () => {
        await disableCampaignSchedule(platform, store.id, campaign.id);
        return submit();
      }) : await submit();
    await queueCampaignRefresh(store, isCampaignTimeCommand(body.command) ? 'status' : 'all').catch(() => undefined);
    const scheduleDetail = campaign && isCampaignTimeCommand(body.command) ? ' Автоматические запуски отключены, часы сохранены.' : '';
    res.json({ ...result, message: (result.accepted ? 'Площадка приняла запрос. Настройки обновятся после сверки.'
      : 'Площадка не подтвердила результат. Проверьте состояние кампании перед повторной отправкой.') + scheduleDetail });
  } catch (error) {
    if (error instanceof SyncRejected && [401, 403].includes(error.status)) {
      res.status(409).json({ error: 'Площадка отклонила доступ. Проверьте ключ и права на управление рекламой в подключениях API.' });
      return;
    }
    res.status(error instanceof SyncDeferred ? 429 : error instanceof SyncRejected ? 409 : 502).json({ error: errorMessage(error) });
  }
});

router.get('/marketplace/promotion/ozon-seller-actions', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const actionId = Number(req.query.actionId ?? 0);
  const cursor = Number(req.query.cursor ?? 0);
  const page = Number(req.query.offset ?? 0);
  if (!storeId || ![actionId, cursor, page].every(value => Number.isSafeInteger(value) && value >= 0) || page > 10_000) {
    res.status(400).json({ error: 'Выберите магазин Ozon и страницу акций.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  const elevated = ['owner', 'admin'].includes(req.companyRole ?? '');
  const finance = elevated || !!req.companyPermissions?.canSeeFinance;
  const canEdit = finance && (elevated || !!req.companyPermissions?.canApprovePrices);
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (actionId) {
      const result = await sharedDataset<Awaited<ReturnType<typeof loadOzonSellerActionProducts>>>(connection, 'ozon-seller-actions',
        { actionId, candidates: req.query.candidates === '1', cursor });
      const paid = finance && result.products.length ? await placementActionAmounts(connection).catch(() => undefined) : undefined;
      res.json({ ...result, products: finance
        ? result.products.map(item => ({ ...item, placementCost: item.id === null ? undefined : paid?.get(String(item.id)) }))
        : result.products.map(({ price: _price, actionPrice: _action, ...item }) => item) });
    } else {
      const result = await sharedDataset<Awaited<ReturnType<typeof loadOzonSellerActions>>>(connection, 'ozon-seller-actions', { page });
      res.json({ ...result, canEdit, actions: finance ? result.actions : result.actions.map(({ budget: _budget, spent: _spent, minimumOrder: _order, ...action }) => action) });
    }
  } catch (error) {
    res.json({ error: errorMessage(error), waiting: error instanceof SyncDeferred });
  }
});

router.post('/marketplace/promotion/ozon-seller-actions', requireCompanyFinance, async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const command = sellerActionCommand(req.body);
  if (!['owner', 'admin'].includes(req.companyRole ?? '') && !req.companyPermissions?.canApprovePrices) {
    res.status(403).json({ error: 'У вашей роли нет права создавать и редактировать акции.' }); return;
  }
  if (!storeId || !command) {
    res.status(400).json({ error: 'Проверьте название, сроки и размер скидки.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await saveOzonSellerAction(connection, command, url => reserveMarketplaceRequest(connection, url));
    await queueSellerActionsRefresh(connection).catch(() => undefined);
    res.json(result);
  } catch (error) {
    const message = error instanceof SyncRejected && error.status === 422
      ? 'Чтобы изменить бюджет промокодов, сначала отключите акцию.'
      : error instanceof SyncRejected && error.status === 409
      ? 'Проверьте, что акция ещё действует и её параметры совпадают со списком Ozon.'
      : error instanceof SyncRejected && error.status === 403
        ? 'Ключ Ozon не даёт права менять акции продавца.'
        : errorMessage(error);
    res.status(error instanceof SyncDeferred ? 429 : error instanceof SyncRejected && error.status === 403 ? 403 : 409).json({ error: message });
  }
});

router.get('/marketplace/promotion/ozon-seller-actions/voucher', requireCompanyFinance, async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const actionId = Number(req.query.actionId);
  if (!['owner', 'admin'].includes(req.companyRole ?? '') && !req.companyPermissions?.canApprovePrices) {
    res.status(403).json({ error: 'У вашей роли нет доступа к промокодам.' }); return;
  }
  if (!storeId || !Number.isSafeInteger(actionId) || actionId <= 0) {
    res.status(400).json({ error: 'Выберите магазин и акцию по промокоду.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const defer = await reserveMarketplaceRequest(connection, ozonVoucherUrl);
    const file = await downloadReport(await loadOzonVoucherLink(connection, actionId, defer));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.attachment('Ozon-promocodes-' + actionId + '.csv');
    res.type('application/octet-stream').send(file);
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : error instanceof SyncRejected && error.status === 403 ? 403 : 502)
      .json({ error: errorMessage(error) });
  }
});

router.post('/marketplace/promotion/ozon-seller-actions/activity', requireCompanyFinance, async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const { actionId, active } = req.body ?? {};
  const canEdit = ['owner', 'admin'].includes(req.companyRole ?? '') || !!req.companyPermissions?.canApprovePrices;
  if (!canEdit) { res.status(403).json({ error: 'У вашей роли нет права менять активность акции.' }); return; }
  if (!storeId || !Number.isSafeInteger(actionId) || actionId <= 0 || typeof active !== 'boolean') {
    res.status(400).json({ error: 'Выберите магазин Ozon, акцию и действие.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const result = await changeOzonSellerActionActivity(connection, actionId, active, url => reserveMarketplaceRequest(connection, url));
    await queueSellerActionsRefresh(connection).catch(() => undefined);
    res.json(result);
  } catch (error) {
    const message = error instanceof SyncDeferred ? error.message : error instanceof SyncRejected && error.status === 422
      ? 'В акцию ещё не добавлены товары.' : error instanceof SyncRejected && error.status === 409
        ? 'Проверьте, что акция существует и её срок ещё действует.' : 'Ozon не подтвердил изменение активности акции.';
    res.status(error instanceof SyncDeferred ? 429 : 409).json({ error: message });
  }
});

router.get('/marketplace/promotion/ad-phrases', async (req, res): Promise<void> => {
  const id = storeIdFromRequest(req);
  const campaignId = req.query.campaignId;
  if (!id || typeof campaignId !== 'string' || !/^[1-9]\d{0,19}$/.test(campaignId)) { res.status(400).json({ error: 'Выберите магазин и кампанию Ozon.' }); return; }
  const [store] = await findConnections(companyIdFromRequest(req), 'ozon', id, allowedStoreIds(req)) ?? [];
  if (!store) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  const window = dashboardWindow(req.query.period === 'previous' ? 'previous' : 'current');
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const report = await sharedPromotion(store, window.from, window.to);
    const campaign = report.campaigns.find(item => item.id === campaignId);
    if (report.sync.stale && !campaign) { res.json({ pending: true, detail: 'Проверяем список кампаний магазина.' }); return; }
    if (!campaign || campaign.payment !== 'CPC' || !campaign.searchPlacement) {
      res.status(400).json({ error: 'Отчёт доступен для CPC-кампаний Ozon с размещением в поиске.' }); return;
    }
    const to = [window.to, completedFinanceWindows().current.to].sort()[0];
    const result = await sharedDataset<Awaited<ReturnType<typeof loadOzonAdvertisingPhrases>>>(store, 'ozon-ad-phrases', { from: window.from, to, campaignId });
    res.json(result);
  } catch (error) {
    res.json({ detail: errorMessage(error), pending: error instanceof SyncDeferred });
  }
});

router.get('/marketplace/promotion/search-terms', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.status(400).json({ error: 'Выберите магазин.' }); return; }
  const allowed = allowedStoreIds(req);
  const company = companyIdFromRequest(req);
  const [connection] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(company, platform, storeId, allowed)
  ))).flatMap(rows => rows ?? []);
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }

  res.setHeader('Cache-Control', 'private, no-store');
  const isOzon = connection.marketplace === 'ozon';
  const today = dashboardWindow('current').to;
  const earliest = new Date(Date.parse(today) - 92 * 86400_000).toISOString().slice(0, 10);
  const lastCalculatedDay = new Date(Date.parse(today) - 2 * 86400_000).toISOString().slice(0, 10);
  const latest = isOzon ? lastCalculatedDay : today;
  const relative = dashboardWindow(req.query.period === 'previous' ? 'previous' : 'current');
  const from = req.query.from ?? relative.from;
  const to = req.query.to ?? (relative.to > latest ? latest : relative.to);
  const validDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (!validDate(from) || !validDate(to) || from < earliest || to > latest || from > to
    || Date.parse(to) - Date.parse(from) > 13 * 86400_000) {
    res.status(400).json({ error: 'Выберите доступный период до 14 дней.' }); return;
  }
  const products = isOzon ? (await placementCatalog(connection)).filter(row => /^[1-9]\d*$/.test(row.sku ?? ''))
    .map(({ sku, sellerSku, name }) => ({ sku, sellerSku, name }))
    .sort((a, b) => a.sellerSku.localeCompare(b.sellerSku, 'ru')) : [];
  const requestedSku = req.query.sku;
  const product = requestedSku === undefined ? products[0] : products.find(row => row.sku === requestedSku);
  if (isOzon && requestedSku !== undefined && !product) {
    res.status(404).json({ error: 'Товар недоступен в этом магазине.' }); return;
  }
  if (isOzon && !product) {
    res.json({ products, detail: 'Для отчёта нужен загруженный каталог Ozon с витринными SKU.' }); return;
  }
  try {
    const report = await sharedDataset<Awaited<ReturnType<typeof loadOzonSearchTerms>>>(connection, 'search-terms',
      { from, to, ...(product ? { sku: product.sku } : {}), sourceVersion: isOzon ? 3 : 2 });
    res.json({ ...report, products, sku: product?.sku });
  } catch (error) {
    const detail = error instanceof SyncRejected && [401, 403].includes(error.status)
      ? 'Площадка ограничила доступ к отчёту. Проверьте права API-ключа и доступность аналитики в кабинете.'
      : errorMessage(error);
    res.json({ products, sku: product?.sku, detail, ...(error instanceof SyncDeferred ? { pending: true } : {}) });
  }
});

router.get('/marketplace/promotion/seasonal-phrases', async (req, res, next) => {
  const storeId = storeIdFromRequest(req);
  const sku = req.query.sku;
  if (!storeId || typeof sku !== 'string' || !/^[1-9]\d{0,19}$/.test(sku)) {
    res.status(400).json({ error: 'Выберите товар и магазин.' }); return;
  }
  try {
    const [connection] = (await Promise.all((['wildberries', 'ozon'] as const)
      .map(platform => findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))))).flatMap(rows => rows ?? []);
    if (!connection) { res.sendStatus(404); return; }
    res.setHeader('Cache-Control', 'private, no-store');
    const window = dashboardWindow(req.query.period === 'previous' ? 'previous' : 'current');
    if (connection.marketplace === 'wildberries') {
      const report = await sharedDataset<Awaited<ReturnType<typeof loadWbSearchTerms>>>(connection, 'search-terms', { ...window, sourceVersion: 2 });
      res.json({ terms: report.productTerms?.[sku] ?? [], from: report.from, to: report.to, source: 'Поисковые кластеры рекламы ВБ',
        partial: report.partial || report.sync.stale, detail: report.productTerms ? undefined : 'Ждём выгрузку с разделением по товарам.' });
      return;
    }
    const marketing = await sharedPromotion(connection, window.from, window.to);
    const candidates = marketing.campaigns.filter(campaign => isOzonClickCampaign(campaign) && campaign.searchPlacement).slice(0, 12);
    for (const campaign of candidates) {
      const details = await visibleCampaignDetails(connection, campaign, false);
      if (details.stale || details.pending || details.itemKind !== 'products' || details.items?.length !== 1 || details.items[0]?.id !== sku) continue;
      const report = await sharedDataset<Awaited<ReturnType<typeof loadOzonAdvertisingPhrases>>>(connection, 'ozon-ad-phrases',
        { ...window, campaignId: campaign.id });
      res.json({ terms: report.terms, from: report.from, to: report.to, source: 'Рекламные фразы Ozon · ' + campaign.name,
        partial: report.sync.stale });
      return;
    }
    res.json({ terms: [], ...window, source: 'Рекламные фразы Ozon', detail: 'Нет подтверждённой поисковой кампании с одним выбранным товаром.' });
  } catch (error) {
    if (error instanceof SyncDeferred) { res.json({ terms: [], pending: true, detail: errorMessage(error) }); return; }
    if (error instanceof SyncRejected) { res.json({ terms: [], detail: errorMessage(error) }); return; }
    next(error);
  }
});

router.get('/marketplace/promotion/actions/:actionId', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const actionId = Number(req.params.actionId);
  if (!storeId || !Number.isSafeInteger(actionId) || actionId <= 0) {
    res.status(400).json({ error: 'Укажите магазин и акцию.' }); return;
  }
  const allowed = allowedStoreIds(req);
  const company = companyIdFromRequest(req);
  const [connection] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(company, platform, storeId, allowed)
  ))).flatMap(list => list ?? []);
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  const window = dashboardWindow(req.query.period === 'previous' ? 'previous' : 'current');
  const canSeeFinance = ['owner', 'admin'].includes(req.companyRole ?? '') || Boolean(req.companyPermissions?.canSeeFinance);
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const source = await sharedPromotion(connection, window.from, window.to);
    const action = source.actions.find(candidate => candidate.id === String(actionId));
    if (!action) { res.status(404).json({ error: 'Акция недоступна за этот период.' }); return; }
    if (connection.marketplace === 'wildberries' && action.type === 'auto') {
      res.json({ products: [], errors: [{ detail: 'Календарь ВБ не передаёт список товаров для автоакций.' }] }); return;
    }
    const result = await sharedDataset<Awaited<ReturnType<typeof loadActionProducts>>>(connection, 'action-products', { actionId });
    const { rows } = await pool.query<{ id: string; sku: string; name: string; minimum: string | null }>(`
      SELECT CASE WHEN c.marketplace='ozon' THEN (l.item->>'marketplaceData')::jsonb->>'productId' ELSE l.external_id END AS id,
        l.seller_sku AS sku, COALESCE(p.product_name,l.item->>'productName') AS name,
        CASE WHEN $3 THEN m.minimum_price::text END AS minimum
      FROM marketplace_product_links l
      JOIN marketplace_connections c ON c.id=l.connection_id
      LEFT JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
      LEFT JOIN product_store_prices m ON m.product_id=p.id AND m.connection_id=c.id
      WHERE c.id=$1 AND c.company_id=$2
    `, [connection.id, company, canSeeFinance]);
    const catalog = new Map(rows.map(row => [row.id, row]));
    const availableStock = await sharedPlatformStock(connection, connection.marketplace === 'ozon').catch(() => undefined);
    const amounts = availableStock ? platformStockAmounts(availableStock, connection.marketplace) : undefined;
    const stockFresh = Boolean(availableStock && !availableStock.more && !availableStock.sync.stale);
    const paid = connection.marketplace === 'ozon' && canSeeFinance
      ? await placementActionAmounts(connection).catch(() => new Map<string, number>()) : new Map<string, number>();
    const manages = ['owner', 'admin'].includes(req.companyRole ?? '') && actionProductListReady(result);
    const platform = connection.marketplace as 'ozon' | 'wildberries';
    const voucher = action.voucher || /промокод|voucher|promo.?code/i.test(action.type + ' ' + action.name);
    const today = dashboardWindow('current').to;
    const otherActions = source.actions.filter(candidate => candidate.id !== action.id && candidate.type !== 'auto' &&
      candidate.participating !== 0 && candidate.to.slice(0, 10) >= today);
    const otherReports = await readActionReports(connection, otherActions);
    const otherByProduct = new Map<string, Array<{ id: string; name: string }>>();
    otherActions.forEach((other, index) => {
      for (const product of otherReports[index]?.value?.products ?? []) {
        if (!product.inAction) continue;
        const existing = otherByProduct.get(product.id) ?? [];
        existing.push({ id: other.id, name: other.name });
        otherByProduct.set(product.id, existing);
      }
    });
    const otherActionsComplete = otherReports.every(({ value }) =>
      value && !value.sync.stale && !value.errors.some(error => error.inAction !== false));
    const otherActionsWaiting = otherReports.some(report => report.waiting);
    res.json({ ...result, voucher, otherActionsComplete, otherActionsWaiting,
      saleStockAt: availableStock?.sync.updatedAt, saleStockSource: platform === 'ozon' ? 'В продаже на Ozon'
        : availableStock?.aggregate ? 'Складская сводка ВБ' : 'Склады площадки ВБ', products: result.products.map(product => {
      const card = catalog.get(product.id);
      const saleStock = amounts?.get(platform === 'ozon' ? 'offer:' + (card?.sku ?? '') : 'sku:' + product.id) ?? null;
      return { ...product, price: canSeeFinance ? product.price : null, limit: canSeeFinance ? product.limit : null,
        currentPrice: canSeeFinance ? product.currentPrice : null,
        minElastic: canSeeFinance ? product.minElastic : null, maxElastic: canSeeFinance ? product.maxElastic : null,
        name: card?.name ?? null, sku: card?.sku ?? null, minimum: card?.minimum ?? null, placementAmount: paid.get(product.id) ?? null,
        otherActions: otherByProduct.get(product.id) ?? [], saleStock, saleStockConfirmed: stockFresh && saleStock !== null,
        commands: manages ? actionProductCommands(platform, action, product)
          .filter(command => command !== 'add' || !stockFresh || saleStock !== 0) : [] };
    }) });
  } catch (error) {
    if (error instanceof SyncDeferred) { res.status(202).json({ products: [], errors: [], nextAttemptAt: new Date(error.retryAt).toISOString() }); return; }
    res.status(502).json({ error: errorMessage(error) });
  }
});

router.get('/marketplace/promotion/action-opportunities', requireCompanyFinance, async (req, res) => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.sendStatus(400); return; }
  const [store] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))))).flatMap(value => value ?? []);
  if (!store) { res.sendStatus(404); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const { from, to } = dashboardWindow(req.query.period === 'previous' ? 'previous' : 'current');
    const source = await sharedPromotion(store, from, to);
    const platform = store.marketplace as 'ozon' | 'wildberries';
    const scheduled = source.actions.filter(action => action.to.slice(0, 10) >= to);
    const supported = scheduled.filter(action => platform !== 'wildberries' || action.type !== 'auto');
    if (source.errors.some(error => /^Акции(?:\s|$)/u.test(error)) && !source.actions.length) {
      res.status(202).json({ message: 'Ждём обновления списка акций магазина.' }); return;
    }
    const [reports, catalog, stock] = await Promise.all([
      readActionReports(store, supported), placementCatalog(store), sharedPlatformStock(store).catch(() => undefined),
    ]);
    const amounts = stock ? platformStockAmounts(stock, platform) : undefined;
    const missing = supported.filter((_, index) => {
      const value = reports[index]?.value;
      return !value?.sync.updatedAt || value.errors.some(error => error.inAction);
    });
    const supplemental = missing.length ? await readActionReports(store, missing, true) : [];
    const participants = new Map(supplemental.map((report,index) => [missing[index]!.id,report.value]));
    const pending = missing.some(action => !participants.get(action.id)?.sync.updatedAt);
    const participating = new Set([...reports.map(report=>report.value),...participants.values()].flatMap(report =>
      report?.products.filter(product => product.inAction).map(product => product.id) ?? []));
    const products = new Map(catalog.filter(card => !card.archived).flatMap(card => {
      const id = platform === 'ozon' ? card.productId : card.externalId;
      const quantity = amounts?.get('sku:' + (platform === 'ozon' ? card.sku : card.nmId))
        ?? amounts?.get('offer:' + card.sellerSku) ?? null;
      return id && !participating.has(id) ? [[id,{
        id, name:card.name, sku:card.sellerSku, image:card.image, quantity, actions:[] as string[],
      }] as const] : [];
    }));
    supported.forEach((action, index) => {
      if (action.voucher || /промокод|voucher|promo.?code/i.test(action.type + ' ' + action.name)) return;
      for (const product of reports[index]?.value?.products ?? []) {
        const entry = products.get(product.id);
        if (entry && actionProductCommands(platform, action, product).includes('add') && !entry.actions.includes(action.id)) entry.actions.push(action.id);
      }
    });
    res.json({ products: [...products.values()], provisional: pending,
      stockPending:!stock || stock.more || stock.sync.stale, stockUpdatedAt:stock?.sync.updatedAt,
      ...(pending && { message: 'Показаны товары вне полученных списков. Площадка ещё проверяет состав части акций.' }),
      actions: supported.map(({ id, name }) => ({ id, name })),
      excludedAuto: supported.length !== scheduled.length });
  } catch (err) {
    res.status(err instanceof SyncDeferred ? 202 : 502).json({ message: errorMessage(err) });
  }
});

router.post('/marketplace/promotion/actions/:actionId/batch-add', requireSameOrigin, requireCompanyFinance, async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) { res.sendStatus(403); return; }
  const storeId = storeIdFromRequest(req), actionId = Number(req.params.actionId);
  const batch: unknown = req.body?.items;
  if (!storeId || !Number.isSafeInteger(actionId) || actionId <= 0 || req.body?.confirmed !== true ||
      !Array.isArray(batch) || batch.length < 1 || batch.length > 20) { res.sendStatus(400); return; }
  const entries: { productId: string; price?: string; stock?: string }[] = [];
  for (const value of batch) {
    if (!value || typeof value.productId !== 'string' || !/^[1-9]\d{0,15}$/.test(value.productId) ||
        (value.price != null && typeof value.price !== 'string')) { res.sendStatus(400); return; }
    entries.push({ productId: value.productId, price: value.price });
  }
  const company = companyIdFromRequest(req);
  const [store] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(company, platform, storeId, allowedStoreIds(req))))).flatMap(value => value ?? []);
  if (!store) { res.sendStatus(404); return; }
  const platform = store.marketplace as 'ozon' | 'wildberries';
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const { from, to } = dashboardWindow('current');
    const source = await sharedPromotion(store, from, to);
    const action = source.actions.find(item => item.id === String(actionId));
    if (!action || action.voucher || /промокод|voucher|promo.?code/i.test(action.type + ' ' + action.name)) {
      res.status(409).json({ error: 'Для этой акции используйте индивидуальное добавление.' }); return;
    }
    const result = await sharedDataset<Awaited<ReturnType<typeof loadActionProducts>>>(store, 'action-products', { actionId });
    if (!actionProductListReady(result)) { res.status(409).json({ error: 'Дождитесь полной загрузки товаров акции.' }); return; }
    const unavailable = new Set(result.products.filter(product => product.quarantined || product.stock === 0 ||
      product.stock != null && product.minStock != null && product.stock < product.minStock).map(product => product.id));
    if (entries.some(item => unavailable.has(item.productId))) {
      res.status(409).json({ error: 'Изменились остатки или доступность товаров. Проверьте готовность перед отправкой.',
        products: entries.filter(item => unavailable.has(item.productId)).map(item => item.productId) });
      return;
    }
    const { rows } = await pool.query<{ id: string; minimum: string }>(`
      SELECT CASE WHEN c.marketplace='ozon' THEN (l.item->>'marketplaceData')::jsonb->>'productId' ELSE l.external_id END AS id,
        m.minimum_price::text AS minimum
      FROM marketplace_product_links l
      JOIN marketplace_connections c ON c.id=l.connection_id
      JOIN product_store_prices m ON m.product_id=l.product_id AND m.connection_id=c.id
      WHERE c.id=$1 AND c.company_id=$2 AND m.minimum_price IS NOT NULL`, [storeId, company]);
    const thresholds = new Map(rows.map(row => [row.id, Number(row.minimum)]));
    const under = entries.filter(item => {
      const threshold = thresholds.get(item.productId);
      if (threshold == null || threshold <= 0) return false;
      const amount = platform === 'ozon' ? Number(item.price?.replace(',', '.'))
        : result.products.find(row => row.id === item.productId)?.limit;
      return amount == null || !Number.isFinite(amount) || amount < threshold;
    });
    if (under.length) { res.status(409).json({ error: 'Изменились допустимые цены. Проверьте минимум товаров.', products: under.map(item => item.productId) }); return; }
    const operation = actionProductBatch(platform, action, result.products, entries);
    if (!operation) { res.status(409).json({ error: 'Проверьте пороги цен и доступность выбранных товаров.' }); return; }
    const receipts = await submitActionProductCommands(platform, decryptCredentials(store.credentialsCiphertext), operation, 'add',
      entries.map(item => item.productId), url => reserveMarketplaceRequest(store, url));
    if (receipts.some(item => item.accepted || !item.rejected)) await queueActionProductsRefresh(store, actionId).catch(() => undefined);
    res.json({ receipts });
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : error instanceof SyncRejected ? 409 : 502).json({ error: errorMessage(error) });
  }
});

router.post('/marketplace/promotion/actions/:actionId/command', requireCompanyFinance, async (req, res): Promise<void> => {
  if (!['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Менять участие в акциях могут владелец и администратор магазина.' }); return;
  }
  const storeId = storeIdFromRequest(req);
  const actionId = Number(req.params.actionId);
  const body: Record<string, unknown> = req.body && typeof req.body === 'object' ? req.body : {};
  if (!storeId || !Number.isSafeInteger(actionId) || actionId <= 0 || body.confirmed !== true || typeof body.productId !== 'string') {
    res.status(400).json({ error: 'Выберите товар и подтвердите действие.' }); return;
  }
  const [store] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))
  ))).flatMap(value => value ?? []);
  if (!store) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    const window = dashboardWindow('current');
    const source = await sharedPromotion(store, window.from, window.to);
    const action = source.actions.find(candidate => candidate.id === String(actionId));
    if (!action) { res.status(404).json({ error: 'Площадка не передала эту акцию.' }); return; }
    const result = await sharedDataset<Awaited<ReturnType<typeof loadActionProducts>>>(store, 'action-products', { actionId });
    const product = result.products.find(candidate => candidate.id === body.productId);
    if (!product || !actionProductListReady(result)) { res.status(409).json({ error: 'Для изменения нужна полная выгрузка товаров акции.' }); return; }
    const platform = store.marketplace as 'ozon' | 'wildberries';
    if (body.command === 'add' && (product.quarantined || product.stock === 0 ||
        (product.stock != null && product.minStock != null && product.stock < product.minStock))) {
      res.status(409).json({ error: 'Площадка указала ограничение по остатку или карантин. Сверьте готовность товара.' }); return;
    }
    const operation = actionProductCommand(platform, action, product, body);
    if (!operation) { res.status(400).json({ error: 'Проверьте цену, количество и доступность действия для этой акции.' }); return; }
    const receipt = await submitActionProductCommand(platform, decryptCredentials(store.credentialsCiphertext), operation,
      String(body.command), product.id, url => reserveMarketplaceRequest(store, url));
    if (receipt.accepted || !receipt.rejected) await queueActionProductsRefresh(store, actionId).catch(() => undefined);
    res.json({ ...receipt, message: receipt.accepted ? receipt.uploadId
      ? 'ВБ принял задачу № ' + receipt.uploadId + '. Участие обновится после обработки.'
      : 'Ozon подтвердил изменение. Список товаров обновляется.'
      : receipt.rejected || 'Площадка не подтвердила результат. Проверьте участие товара перед повторной отправкой.' });
  } catch (error) {
    const access = error instanceof SyncRejected && [401, 403].includes(error.status);
    res.status(error instanceof SyncDeferred ? 429 : error instanceof SyncRejected ? 409 : 502)
      .json({ error: access ? 'Проверьте ключ API и права на управление акциями.' : errorMessage(error) });
  }
});

async function saveConnection(
  ownerId: string,
  companyId: string,
  marketplace: Marketplace,
  storeName: string,
  credentials: ConnectionCredentials,
  createOnly = false,
) {
  const encrypted = encryptCredentials(credentials);
  const insert = db
    .insert(marketplaceConnectionsTable)
    .values({
      ownerId,
      companyId,
      marketplace,
      storeName,
      credentialsCiphertext: encrypted,
      lastSyncAt: new Date(),
    });
  const [row] = await (createOnly ? insert.onConflictDoNothing() : insert.onConflictDoUpdate({
      target: [
        marketplaceConnectionsTable.companyId,
        marketplaceConnectionsTable.marketplace,
        marketplaceConnectionsTable.storeName,
      ],
      set: {
        storeName,
        credentialsCiphertext: encrypted,
        lastSyncAt: new Date(),
        updatedAt: new Date(),
      },
    }))
    .returning();
  return row;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "Не удалось получить данные площадки.";
}

function zeroSnapshot(): MarketplaceSnapshot {
  return {
    daily: new Map(),
    funnel: { orders: 0, units: 0, views: 0, cartAdds: 0 },
  };
}

function percent(numerator: number, denominator: number): number {
  return denominator > 0
    ? Math.round((numerator / denominator) * 1000) / 10
    : 0;
}

function datesInRange(from: string, to: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

router.get("/marketplace/connections", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const selected = storeIdFromRequest(req);
  const allowed = allowedStoreIds(req);
  if (selected && Array.isArray(allowed) && !allowed.includes(String(selected))) { res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return; }
  const rows = await db
    .select()
    .from(marketplaceConnectionsTable)
    .where(and(eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
      ...(selected ? [eq(marketplaceConnectionsTable.id, selected)] : []),
      ...(!selected && Array.isArray(allowed) ? [inArray(marketplaceConnectionsTable.id, allowed.map(Number))] : []),
    )).orderBy(asc(marketplaceConnectionsTable.id));
  const byMarketplace = new Map<string, typeof rows[number]>();
  for (const row of rows) if (!byMarketplace.has(row.marketplace)) byMarketplace.set(row.marketplace, row);
  const response = ListMarketplaceConnectionsResponse.parse([
    connectionView("ozon", byMarketplace.get("ozon")),
    connectionView("wildberries", byMarketplace.get("wildberries")),
  ]);
  res.json(response);
});

router.get("/marketplace/stores", async (req, res): Promise<void> => {
  const rows = await db.select({ id: marketplaceConnectionsTable.id, marketplace: marketplaceConnectionsTable.marketplace, storeName: marketplaceConnectionsTable.storeName, lastSyncAt: marketplaceConnectionsTable.lastSyncAt, credentialsCiphertext: marketplaceConnectionsTable.credentialsCiphertext, pausedAt: marketplaceConnectionsTable.pausedAt })
    .from(marketplaceConnectionsTable).where(and(
      eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
      inArray(marketplaceConnectionsTable.marketplace, ["ozon", "wildberries"]),
    )).orderBy(marketplaceConnectionsTable.marketplace, marketplaceConnectionsTable.storeName);
  const allowed = allowedStoreIds(req);
  res.json({ stores: rows.filter((row) => allowed === "all" || allowed.includes(String(row.id))).map((row) => ({ id: row.id, marketplace: row.marketplace, storeName: row.storeName, lastSyncAt: row.lastSyncAt?.toISOString() ?? null, pausedAt: row.pausedAt?.toISOString() ?? null,
    performanceConnected: row.marketplace === "ozon" && performanceConfigured(decryptCredentials<OzonStoreCredentials>(row.credentialsCiphertext)) })) });
});

router.put("/marketplace/stores/:id/ozon-performance", requireSameOrigin, async (req, res): Promise<void> => {
  const id = Number(req.params.id), allowed = allowedStoreIds(req);
  if (!Number.isSafeInteger(id) || id <= 0) { res.status(400).json({ error: "Некорректный магазин." }); return; }
  if (Array.isArray(allowed) && !allowed.includes(String(id))) { res.status(404).json({ error: "Магазин не найден." }); return; }
  const performance = parsePerformanceCredentials(req.body);
  if (!performance) { res.status(400).json({ error: "Укажите Client ID и Client Secret от Performance API." }); return; }
  const [row] = await db.select().from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.id, id), eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
    eq(marketplaceConnectionsTable.marketplace, "ozon"),
  )).limit(1);
  if (!row) { res.status(404).json({ error: "Магазин не найден." }); return; }
  try { await verifyPerformanceCredentials(performance); }
  catch (error) { res.status(400).json({ error: errorMessage(error) }); return; }
  // Lock and reread: concurrent Seller API updates must not be overwritten.
  const saved = await db.transaction(async (tx) => {
    const [current] = await tx.select().from(marketplaceConnectionsTable).where(and(
      eq(marketplaceConnectionsTable.id, id), eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
      eq(marketplaceConnectionsTable.marketplace, "ozon"),
    )).for("update").limit(1);
    if (!current) return false;
    const credentials = decryptCredentials<OzonStoreCredentials>(current.credentialsCiphertext);
    await tx.update(marketplaceConnectionsTable).set({
      credentialsCiphertext: encryptCredentials({ ...credentials, performance }), updatedAt: new Date(),
      sellerRevision: sellerDatasetRevision(current),
    }).where(and(eq(marketplaceConnectionsTable.id, id), eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req))));
    return true;
  });
  if (!saved) { res.status(404).json({ error: "Магазин не найден." }); return; }
  res.json({ connected: true });
});

router.put("/marketplace/stores/:id/pause", requireSameOrigin, async (req, res): Promise<void> => {
  const id = Number(req.params.id), allowed = allowedStoreIds(req);
  const paused = req.body?.paused;
  if (!Number.isSafeInteger(id) || id <= 0 || typeof paused !== "boolean") {
    res.status(400).json({ error: "Выберите магазин и действие." }); return;
  }
  if (Array.isArray(allowed) && !allowed.includes(String(id))) { res.sendStatus(404); return; }
  const condition = and(eq(marketplaceConnectionsTable.id, id),
    eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)), inArray(marketplaceConnectionsTable.marketplace, ["ozon", "wildberries"]));
  const [store] = await db.select().from(marketplaceConnectionsTable).where(condition).limit(1);
  if (!store) { res.sendStatus(404); return; }
  if (!paused && store.pausedAt) {
    try {
      if (store.marketplace === "ozon") await verifyOzonCredentials(decryptCredentials<OzonStoreCredentials>(store.credentialsCiphertext));
      else await verifyWildberriesCredentials(decryptCredentials<{ apiKey: string }>(store.credentialsCiphertext));
    } catch {
      res.status(409).json({ error: "Площадка не подтвердила доступ. Проверьте ключ магазина и повторите возобновление." }); return;
    }
  }
  const [changed] = await db.update(marketplaceConnectionsTable).set({ pausedAt: paused ? store.pausedAt ?? new Date() : null })
    .where(and(condition, eq(marketplaceConnectionsTable.credentialsCiphertext, store.credentialsCiphertext))).returning({ pausedAt: marketplaceConnectionsTable.pausedAt });
  if (!changed) { res.status(409).json({ error: "Подключение изменилось. Обновите список магазинов." }); return; }
  res.json(changed);
});

router.delete("/marketplace/stores/:id", async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "Некорректный магазин." }); return; }
  const allowed = allowedStoreIds(req);
  if (Array.isArray(allowed) && !allowed.includes(String(id))) { res.status(404).json({ error: "Магазин не найден." }); return; }
  const [removed] = await db.delete(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.id, id), eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
    inArray(marketplaceConnectionsTable.marketplace, ["ozon", "wildberries"]),
  )).returning({ id: marketplaceConnectionsTable.id });
  if (!removed) { res.status(404).json({ error: "Магазин не найден." }); return; }
  res.sendStatus(204);
});

router.post("/marketplace/connections/ozon", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const parsed = ConnectOzonBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Укажите Client ID и API Key от Seller API Ozon." });
    return;
  }
  const performance = parsePerformanceCredentials(parsed.data.performance);
  if (parsed.data.performance && !performance) {
    res.status(400).json({ error: "Проверьте Client ID и Client Secret от Performance API." }); return;
  }
  try {
    await verifyOzonCredentials(parsed.data);
  } catch (error) {
    req.log.warn({ marketplace: "ozon" }, "Marketplace credential verification failed");
    res.status(400).json({
      error: "Не удалось проверить Seller API Ozon. Проверьте Client ID и API Key магазина.",
    });
    return;
  }
  if (performance) {
    try { await verifyPerformanceCredentials(performance); }
    catch (error) { res.status(400).json({ error: errorMessage(error) }); return; }
    parsed.data.performance = performance;
  }

  const storeName = typeof req.body?.storeName === "string" ? req.body.storeName.trim().slice(0, 120) : "";
  const row = await saveConnection(
    ownerId,
    companyIdFromRequest(req),
    "ozon",
    storeName || "Магазин Ozon",
    parsed.data,
    true,
  );
  if (!row) { res.status(409).json({ error: "Магазин с таким названием уже добавлен. Performance API можно добавить в его карточке." }); return; }
  req.log.info({ marketplace: "ozon" }, "Marketplace connected");
  res.json(ConnectOzonResponse.parse(connectionView("ozon", row)));
});

router.post(
  "/marketplace/connections/wildberries",
  async (req, res): Promise<void> => {
    const ownerId = userIdFromRequest(req);
    const parsed = ConnectWildberriesBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Укажите API-ключ Wildberries." });
      return;
    }

    try {
      await verifyWildberriesCredentials(parsed.data);
    } catch (error) {
      req.log.warn(
        { marketplace: "wildberries" },
        "Marketplace credential verification failed",
      );
      res.status(400).json({ error: errorMessage(error) });
      return;
    }

    const storeName = typeof req.body?.storeName === "string" ? req.body.storeName.trim().slice(0, 120) : "";
    const row = await saveConnection(
      ownerId,
      companyIdFromRequest(req),
      "wildberries",
      storeName || "Магазин Wildberries",
      parsed.data,
    );
    req.log.info({ marketplace: "wildberries" }, "Marketplace connected");
    res.json(
      ConnectWildberriesResponse.parse(
        connectionView("wildberries", row),
      ),
    );
  },
);

router.delete(
  "/marketplace/connections/:marketplace",
  async (req, res): Promise<void> => {
    const ownerId = userIdFromRequest(req);
    const parsed = DisconnectMarketplaceParams.safeParse(req.params);
    if (!parsed.success) {
      res.status(400).json({ error: "Неизвестная торговая площадка." });
      return;
    }
    await db
      .delete(marketplaceConnectionsTable)
      .where(
        and(
          eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
          eq(marketplaceConnectionsTable.marketplace, parsed.data.marketplace),
        ),
      );
    res.sendStatus(204);
  },
);

router.get(["/marketplace/dashboard", "/marketplace/sales/dashboard", "/marketplace/promotion/dashboard"], async (req, res): Promise<void> => {
  const query = GetMarketplaceDashboardQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "Выберите корректный период и площадку." });
    return;
  }

  const ownerId = userIdFromRequest(req);
  const { period, marketplace } = query.data;
  const canSeeFinance = canReadCompanyFinance(req.companyPermissions, req.companyRole);
  const detailLayout = req.query.layout === 'prototype' || req.query.layout === 'platform';
  const previous = req.query.view === 'previous';
  let { from, to } = req.query.layout === 'prototype' ? dashboardWindow(previous ? 'previous' : 'current') : periodDates(period);
  const start = req.query.from;
  const end = req.query.to;
  if (start !== undefined || end !== undefined) {
    const day = 86_400_000;
    const valid = (value: unknown): value is string => typeof value === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
      new Date(Date.parse(value)).toISOString().slice(0, 10) === value;
    if (!valid(start) || !valid(end) || start > end || end > dashboardWindow('current').to || Date.parse(end) - Date.parse(start) >= 31 * day) {
      res.status(400).json({ error: "Выберите корректные даты отчёта." });
      return;
    }
    const span = Date.parse(end) - Date.parse(start) + day;
    from = previous ? new Date(Date.parse(start) - span).toISOString().slice(0, 10) : start;
    to = previous ? new Date(Date.parse(start) - day).toISOString().slice(0, 10) : end;
  }
  if (req.query.layout === 'platform' && previous && start === undefined) {
    const day = 86_400_000;
    const span = Date.parse(to) - Date.parse(from) + day;
    to = new Date(Date.parse(from) - day).toISOString().slice(0, 10);
    from = new Date(Date.parse(from) - span).toISOString().slice(0, 10);
  }
  const requestedStoreId = storeIdFromRequest(req);
  if (req.query.storeId !== undefined && !requestedStoreId) { res.status(400).json({ error: "Выбран некорректный магазин." }); return; }
  const allowedStores = allowedStoreIds(req);
  if (requestedStoreId && Array.isArray(allowedStores) && !allowedStores.includes(String(requestedStoreId))) { res.status(403).json({ error: "У вашей роли нет доступа к этому магазину." }); return; }
  const connectedRows = await db
    .select()
    .from(marketplaceConnectionsTable)
    .where(and(eq(marketplaceConnectionsTable.companyId, companyIdFromRequest(req)),
      ...(requestedStoreId ? [eq(marketplaceConnectionsTable.id, requestedStoreId)] : []),
      ...(!requestedStoreId && Array.isArray(allowedStores) ? [inArray(marketplaceConnectionsTable.id, allowedStores.map(Number))] : []),
    )).orderBy(asc(marketplaceConnectionsTable.id));
  const rows = new Map<Marketplace, Array<typeof connectedRows[number]>>();
  for (const row of connectedRows) {
    if (row.marketplace === "ozon" || row.marketplace === "wildberries") rows.set(row.marketplace, [...(rows.get(row.marketplace) ?? []), row]);
  }
  const snapshots = new Map<Marketplace, MarketplaceSnapshot>();
  const partialErrors: string[] = [];
  const storeDetails: Array<{id:number;storeName:string;marketplace:Marketplace;data:ReturnType<typeof dashboardStoreData>}> = [];
  const syncByStore: Record<number, SyncStatus> = {};

  const targets: Marketplace[] =
    marketplace === "all"
      ? ["ozon", "wildberries"]
      : [marketplace];

  await Promise.all(
    targets.map(async (target) => {
      const connections = rows.get(target) ?? [];
      if (!connections.length) return;
      const combined = zeroSnapshot();
      for (const connection of connections) {
        try {
          // Ozon validates against its server day, which may lag the company calendar.
          const requestTo = target === 'ozon' && detailLayout
            ? [to, new Date().toISOString().slice(0, 10)].sort()[0] : to;
          const snapshot = await sharedSnapshot(connection, from, to);
          syncByStore[connection.id] = snapshot.sync;
          if (snapshot.sync.stale) {
            const asOf = snapshot.sync.updatedAt ? marketplaceSyncTime(snapshot.sync.updatedAt) : 'частичной загрузки';
            const update = snapshot.sync.state==='blocked' ? 'Обновление остановлено. Проверьте ответ площадки и права ключа.' : `Следующая проверка — ${marketplaceSyncTime(snapshot.sync.nextAttemptAt)}.`;
            partialErrors.push(`${target === "ozon" ? "Ozon" : "ВБ"} · ${connection.storeName}: показаны данные ${asOf}. ${update}`);
          }
          const detail = dashboardStoreData(snapshot,target,canSeeFinance);
          for(const warning of Object.values(snapshot.unavailable??{}))if(warning)partialErrors.push(`${target === "ozon" ? "Ozon" : "ВБ"} · ${connection.storeName}: ${warning}`);
          if (snapshot.operationalOrdersDays?.length) {
            const dates = snapshot.operationalOrdersDays.map(date => date.slice(5).split('-').reverse().join('.')).join(', ');
            partialErrors.push(`Ozon · ${connection.storeName}: учтены отправления FBO/FBS за ${dates}.`);
          }
          if (requestTo !== to && !snapshot.operationalOrdersDays?.includes(to)) {
            for (const key of Object.keys(detail.totals) as Array<keyof typeof detail.totals>) detail.totals[key] = null;
          }
          storeDetails.push({id:connection.id,storeName:connection.storeName,marketplace:target,data:detail});
          for (const [date, point] of snapshot.daily) {
            const previous = combined.daily.get(date) ?? { ...point, date, revenue: 0, orders: 0, units: 0, views: 0, cartAdds: 0 };
            combined.daily.set(date, {
              date, revenue: previous.revenue + point.revenue, orders: previous.orders + point.orders,
              units: previous.units + point.units, views: previous.views + point.views, cartAdds: previous.cartAdds + point.cartAdds,
            });
          }
          combined.funnel.views += snapshot.funnel.views; combined.funnel.cartAdds += snapshot.funnel.cartAdds;
          combined.funnel.orders += snapshot.funnel.orders; combined.funnel.units += snapshot.funnel.units;

        } catch (error) {
          if (error instanceof SyncDeferred) {
            syncByStore[connection.id] = {
              state: 'waiting', stale: true, updatedAt: null, nextAttemptAt: new Date(error.retryAt).toISOString(),
            };
          }
          partialErrors.push(`${target === "ozon" ? "Ozon" : "ВБ"} · ${connection.storeName}: ${errorMessage(error)}`);
        }
      }
      snapshots.set(target, combined);
    }),
  );

  if (detailLayout) {
    res.json({from,to,stores:storeDetails,partialErrors,syncByStore}); return;
  }
  const funnels = targets
    .map((target) => {
      const snapshot = snapshots.get(target);
      if (!snapshot) return null;
      const { views, cartAdds, orders, units } = snapshot.funnel;
      return {
        marketplace: target,
        views,
        cartAdds,
        orders,
        purchases: units,
        viewToCartPercent: percent(cartAdds, views),
        cartToOrderPercent: percent(orders, cartAdds),
        orderToPurchasePercent: percent(units, orders),
      };
    })
    .filter((funnel) => funnel !== null);

  const orders = funnels.reduce((sum, funnel) => sum + (funnel.marketplace === "wildberries" ? funnel.orders : 0), 0);
  const units = funnels.reduce((sum, funnel) => sum + (funnel.marketplace === "wildberries" ? funnel.purchases : 0), 0);
  if (snapshots.has("ozon")) {
    partialErrors.push(
      "Ozon: в воронке показаны заказанные единицы (ordered_units), а не число заказов. Данные о выкупах этим методом не предоставляются.",
    );
  }
  res.json(
    GetMarketplaceDashboardResponse.parse({
      period,
      marketplace,
      ...dashboardRevenueReport(datesInRange(from, to), snapshots, marketplace, orders, canSeeFinance),
      orders,
      units,
      funnels,
      partialErrors,
    }),
  );
});


router.get("/marketplace/finance/wildberries", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const from = typeof req.query.from === "string" ? req.query.from : "";
  const to = typeof req.query.to === "string" ? req.query.to : "";
  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };

  if (!validDate(from) || !validDate(to) || from > to) {
    res.status(400).json({ error: "Укажите корректные даты начала и окончания отчёта." });
    return;
  }

  const days = Math.floor(
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`))
      / 86_400_000,
  ) + 1;
  if (days > 31) {
    res.status(400).json({ error: "Для первого этапа финансовый отчёт можно запросить максимум за 31 день." });
    return;
  }

  const connections = await findConnections(companyIdFromRequest(req), "wildberries", storeIdFromRequest(req), allowedStoreIds(req));
  if (!connections?.length) {
    res.status(404).json({ error: "Сначала подключите Wildberries в настройках API." });
    return;
  }

  try {
    const reports = await Promise.all(connections.map(connection => sharedDataset<Awaited<ReturnType<typeof getWildberriesFinanceReport>>>(connection, "finance", { from, to, sourceVersion: 2 })));
    const totalKeys = Object.keys(reports[0]!.totals) as Array<keyof typeof reports[number]["totals"]>;
    const report = {
      ...reports[0]!, sync: mergeSyncStatuses(reports.map(item=>item.sync)), rowsCount: reports.reduce((sum, item) => sum + item.rowsCount, 0),
      incomplete: reports.some((item) => item.incomplete), soldItems: reports.flatMap((item) => item.soldItems),
      totals: Object.fromEntries(totalKeys.map((key) => [key, reports.reduce((sum, item) => sum + item.totals[key], 0)])) as typeof reports[number]["totals"],
    };
    const [catalogProducts, marketplaceProducts] = await Promise.all([
      db.select({ id: cogsProductsTable.id, sellerSku: cogsProductsTable.sellerSku, marketplace: cogsProductsTable.marketplace, unitCost: cogsProductsTable.unitCost })
        .from(cogsProductsTable).where(eq(cogsProductsTable.companyId, companyIdFromRequest(req))),
      db.select({ productId: cogsProductMarketplacesTable.productId, marketplaceSku: cogsProductMarketplacesTable.marketplaceSku, externalProductId: cogsProductMarketplacesTable.externalProductId })
        .from(cogsProductMarketplacesTable).where(and(
          eq(cogsProductMarketplacesTable.companyId, companyIdFromRequest(req)),
          eq(cogsProductMarketplacesTable.marketplace, "wildberries"),
        )),
    ]);
    const productsById = new Map(catalogProducts.map((product) => [product.id, product]));
    const productBySellerSku = new Map<string, typeof catalogProducts[number]>();
    const productByExternalId = new Map<string, typeof catalogProducts[number]>();
    for (const link of marketplaceProducts) {
      const product = productsById.get(link.productId);
      if (!product) continue;
      if (link.marketplaceSku) productBySellerSku.set(link.marketplaceSku.trim().toLocaleLowerCase("ru-RU"), product);
      if (link.externalProductId) productByExternalId.set(link.externalProductId.trim(), product);
    }
    for (const product of catalogProducts) {
      if (product.marketplace === "both" || product.marketplace === "wildberries") {
        const key = product.sellerSku.trim().toLocaleLowerCase("ru-RU");
        if (key && !productBySellerSku.has(key)) productBySellerSku.set(key, product);
      }
    }
    let matchedUnits = 0;
    let unmatchedUnits = 0;
    let costOfGoods = 0;
    for (const soldItem of report.soldItems) {
      const product = productBySellerSku.get(soldItem.sellerSku.trim().toLocaleLowerCase("ru-RU"))
        ?? productByExternalId.get(soldItem.externalProductId);
      if (!product) { unmatchedUnits += soldItem.quantity; continue; }
      matchedUnits += soldItem.quantity;
      costOfGoods += Number(product.unitCost) * soldItem.quantity;
    }
    report.catalogCost = {
      matchedUnits,
      unmatchedUnits,
      costOfGoods: Math.round(costOfGoods * 100) / 100,
    };
    req.log.info({ marketplace: "wildberries", rows: report.rowsCount }, "Finance report loaded");
    res.json(report);
  } catch (error) {
    req.log.warn({ marketplace: "wildberries" }, "Finance report request failed");
    if (error instanceof SyncDeferred) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((error.retryAt-Date.now())/1000))));
      res.status(503).json({ error: error.message, syncPending: true, nextAttemptAt: new Date(error.retryAt).toISOString() });
    } else res.status(502).json({ error: errorMessage(error) });
  }
});


router.get("/marketplace/finance/ozon", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const from = typeof req.query.from === "string" ? req.query.from : "";
  const to = typeof req.query.to === "string" ? req.query.to : "";
  const validDate = (value: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };

  if (!validDate(from) || !validDate(to) || from > to) {
    res.status(400).json({ error: "Укажите корректные даты начала и окончания отчёта." });
    return;
  }

  const days = Math.floor(
    (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`))
      / 86_400_000,
  ) + 1;
  if (days > 31) {
    res.status(400).json({ error: "Выберите финансовый период Ozon не более 31 дня." });
    return;
  }

  const connections = await findConnections(companyIdFromRequest(req), "ozon", storeIdFromRequest(req), allowedStoreIds(req));
  if (!connections?.length) {
    res.status(404).json({ error: "Сначала подключите Ozon в настройках API." });
    return;
  }

  try {
    const reports = await Promise.all(connections.map(connection => sharedDataset<Awaited<ReturnType<typeof getOzonFinanceReport>>>(connection, "finance", { from, to })));
    const totalKeys = Object.keys(reports[0]!.totals) as Array<keyof typeof reports[number]["totals"]>;
    const report: typeof reports[number] & { catalogCost: { matchedUnits: number; unmatchedUnits: number; costOfGoods: number } } = {
      ...reports[0]!, sync: mergeSyncStatuses(reports.map(item=>item.sync)), soldItems: reports.flatMap((item) => item.soldItems), productSalesError: reports.find((item) => item.productSalesError)?.productSalesError ?? null, productSalesMetric: reports.some((item) => item.productSalesMetric === "ordered_units") ? "ordered_units" : null, totals: Object.fromEntries(totalKeys.map((key) => [key, reports.reduce((sum, item) => sum + item.totals[key], 0)])) as typeof reports[number]["totals"],
      dashboard:Object.fromEntries((['revenue','expenses','commission','logistics','other'] as const).map(key=>[key,reports.every(item=>typeof item.dashboard?.[key]==='number')?reports.reduce((sum,item)=>sum+item.dashboard![key]!,0):null])) as NonNullable<typeof reports[number]['dashboard']>,
      dailyDashboard:reports.length===1?reports[0].dailyDashboard:undefined,
      expenseBreakdown: reports.length === 1 ? reports[0].expenseBreakdown : undefined,
      catalogCost: { matchedUnits: 0, unmatchedUnits: 0, costOfGoods: 0 },
    };
    const [catalogProducts, marketplaceProducts] = await Promise.all([
      db.select({ id: cogsProductsTable.id, sellerSku: cogsProductsTable.sellerSku, marketplace: cogsProductsTable.marketplace, unitCost: cogsProductsTable.unitCost }).from(cogsProductsTable).where(eq(cogsProductsTable.companyId, companyIdFromRequest(req))),
      db.select({ productId: cogsProductMarketplacesTable.productId, marketplaceSku: cogsProductMarketplacesTable.marketplaceSku, externalProductId: cogsProductMarketplacesTable.externalProductId }).from(cogsProductMarketplacesTable).where(and(eq(cogsProductMarketplacesTable.companyId, companyIdFromRequest(req)), eq(cogsProductMarketplacesTable.marketplace, "ozon"))),
    ]);
    const productsById = new Map(catalogProducts.map((product) => [product.id, product]));
    const bySellerSku = new Map<string, typeof catalogProducts[number]>();
    const byExternalId = new Map<string, typeof catalogProducts[number]>();
    for (const link of marketplaceProducts) {
      const product = productsById.get(link.productId);
      if (!product) continue;
      if (link.marketplaceSku) bySellerSku.set(link.marketplaceSku.trim().toLocaleLowerCase("ru-RU"), product);
      if (link.externalProductId) byExternalId.set(link.externalProductId.trim(), product);
    }
    for (const product of catalogProducts) if (product.marketplace === "both" || product.marketplace === "ozon") {
      const sku = product.sellerSku.trim().toLocaleLowerCase("ru-RU");
      if (sku && !bySellerSku.has(sku)) bySellerSku.set(sku, product);
    }
    let matchedUnits = 0; let unmatchedUnits = 0; let costOfGoods = 0;
    for (const item of report.soldItems) {
      const product = bySellerSku.get(item.sellerSku.trim().toLocaleLowerCase("ru-RU")) ?? byExternalId.get(item.externalProductId);
      if (!product) unmatchedUnits += item.quantity;
      else { matchedUnits += item.quantity; costOfGoods += Number(product.unitCost) * item.quantity; }
    }
    report.catalogCost = { matchedUnits, unmatchedUnits, costOfGoods: Math.round(costOfGoods * 100) / 100 };
    req.log.info({ marketplace: "ozon", accruals: report.totals.accrualsCount }, "Finance report loaded");
    res.json(report);
  } catch (error) {
    req.log.warn({ marketplace: "ozon" }, "Finance report request failed");
    if (error instanceof SyncDeferred) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((error.retryAt-Date.now())/1000))));
      res.status(503).json({ error: error.message, syncPending: true, nextAttemptAt: new Date(error.retryAt).toISOString() });
    } else res.status(502).json({ error: errorMessage(error) });
  }
});

router.post('/marketplace/finance/documents/ozon', requireCompanySection('finance'), requireSameOrigin, async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const month = req.body?.month;
  const document = [...ozonFinanceDocumentTypes, 'marketplace-buyouts' as const, 'realization-check' as const].find(type => type === req.body?.document);
  const today = dashboardWindow('current').to;
  if (!storeId || !document || typeof month !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7)) {
    res.status(400).json({ error: 'Выберите магазин Ozon, документ и отчётный месяц.' }); return;
  }
  if (document === 'realization-check' && !['owner', 'admin'].includes(req.companyRole ?? '')) {
    res.status(403).json({ error: 'Проверка отчёта доступна владельцу и администратору.' }); return;
  }
  if (document === 'realization-check' && (month >= today.slice(0, 7) || month < '2023-09')) {
    res.status(400).json({ error: 'Выберите завершённый месяц, начиная с сентября 2023 года.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'ozon', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин Ozon недоступен.' }); return; }
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (document === 'realization-check') {
      res.json(await checkOzonRealizationReport(connection, month));
      return;
    }
    if (document === 'marketplace-buyouts') {
      if (month < '2025-01') { res.status(400).json({ error: 'Отчёт о товарах, выкупленных Ozon, доступен с января 2025 года.' }); return; }
      const credentials = decryptCredentials<{ apiKey: string; clientId: string }>(connection.credentialsCiphertext);
      const onLimit = await reserveMarketplaceRequest(connection, ozonBuyoutReportUrl);
      const csv = await getOzonMarketplaceBuyoutCsv(credentials, month, today, onLimit);
      res.attachment('Ozon-товары-выкупленные-площадкой-' + month + '.csv');
      res.type('text/csv; charset=utf-8').send(csv);
      return;
    }
    const file = await loadOzonFinanceDocument(connection, document, month);
    const name = { 'mutual-settlement': 'взаиморасчёты', compensation: 'компенсации',
      decompensation: 'декомпенсации', 'legal-sales': 'продажи-юрлицам' }[document];
    res.attachment('Ozon-' + name + '-' + month + '.xlsx');
    res.type('application/octet-stream').send(file);
  } catch (error) {
    if (error instanceof SyncDeferred) {
      res.status(202).json({ retryAt: new Date(error.retryAt).toISOString(), message: error.message });
      return;
    }
    res.status(error instanceof SyncRejected && [401, 403].includes(error.status) ? 403 : 502).json({
      error: document === 'realization-check' && error instanceof Error && error.message.startsWith('Ozon')
        ? error.message
        : error instanceof SyncRejected && [401, 403].includes(error.status)
          ? 'Ключ магазина Ozon не даёт доступа к этому отчёту.'
          : 'Ozon не вернул отчёт. Проверьте выбранный месяц в кабинете продавца.',
    });
  }
});

router.get('/marketplace/finance/documents', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (req.query.storeId !== undefined && !storeId) { res.status(400).json({ error: 'Выберите магазин.' }); return; }
  const stores = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  const dates = completedFinanceWindows().current;
  const shops = await Promise.all(stores.map(async connection => {
    const shop = { id: connection.id, name: connection.storeName };
    try {
      return { ...shop, ...await sharedDataset<Awaited<ReturnType<typeof loadWbFinanceDocuments>>>(connection, 'wb-finance-documents', dates) };
    } catch (error) {
      return { ...shop, error: errorMessage(error), waiting: error instanceof SyncDeferred };
    }
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ ...dates, shops });
});

router.get('/marketplace/finance/documents/download', async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  const { id, extension } = req.query;
  if (!storeId || !documentId(id) || !documentExtension(extension)) {
    res.status(400).json({ error: 'Выберите магазин и документ.' }); return;
  }
  const [connection] = await findConnections(companyIdFromRequest(req), 'wildberries', storeId, allowedStoreIds(req)) ?? [];
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  try {
    const url = wbDocumentUrl(id, extension);
    const onLimit = await reserveMarketplaceRequest(connection, url);
    const result = await getWbFinanceDocument(connection, url, onLimit);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.attachment(result.fileName || id + '.' + extension);
    res.type('application/octet-stream').send(result.file);
  } catch (error) {
    res.status(error instanceof SyncDeferred ? 429 : 502).json({ error: error instanceof SyncDeferred || error instanceof SyncRejected
      ? error.message : 'Не удалось скачать документ. Откройте его в кабинете ВБ.' });
  }
});

router.get('/marketplace/finance/overview', async (req, res): Promise<void> => {
  const platform = req.query.marketplace ?? 'all';
  const storeId = storeIdFromRequest(req);
  if ((req.query.storeId !== undefined && !storeId) || !['all', 'ozon', 'wildberries'].includes(String(platform))) {
    res.status(400).json({ error: 'Проверьте площадку и магазин.' }); return;
  }
  const company = companyIdFromRequest(req);
  const modes: Marketplace[] = platform === 'ozon' || platform === 'wildberries' ? [platform] : ['ozon', 'wildberries'];
  const connections = (await Promise.all(modes.map(mode => findConnections(company, mode, storeId, allowedStoreIds(req))))).flatMap(group => group ?? []);
  let periods = completedFinanceWindows();
  if (req.query.from !== undefined || req.query.to !== undefined) {
    const start = req.query.from, end = req.query.to;
    const day = 86_400_000;
    const valid = (date: unknown): date is string => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      Number.isFinite(Date.parse(date)) && new Date(Date.parse(date)).toISOString().slice(0, 10) === date;
    if (!valid(start) || !valid(end) || start > end || end > periods.current.to || Date.parse(end) - Date.parse(start) >= 31 * day) {
      res.status(400).json({ error: 'Выберите до 31 завершённого дня для сверки начислений.' }); return;
    }
    const span = Date.parse(end) - Date.parse(start) + day;
    periods = { current: { from: start, to: end }, previous: {
      from: new Date(Date.parse(start) - span).toISOString().slice(0, 10),
      to: new Date(Date.parse(start) - day).toISOString().slice(0, 10),
    } };
  }
  const includeOwn = platform === 'all' && !storeId && allowedStoreIds(req) === 'all';
  type FinanceProductLink = { store: number | null; id: string; sku: string; externalId: string; costSku: string };
  const wbStoreIds = connections.filter(item => item.marketplace === 'wildberries').map(item => item.id);
  const productLinks: Promise<FinanceProductLink[]> = connections.length ? pool.query<FinanceProductLink>(`
      SELECT l.connection_id AS store,p.id,l.seller_sku AS sku,p.seller_sku AS "costSku",
        CASE WHEN c.marketplace='ozon' THEN COALESCE((l.item->>'marketplaceData')::jsonb->>'ozonSku','')
          ELSE l.external_id END AS "externalId"
      FROM marketplace_product_links l JOIN marketplace_connections c ON c.id=l.connection_id
      JOIN cogs_products p ON p.id=l.product_id AND p.company_id=c.company_id
      WHERE c.company_id=$1 AND l.connection_id=ANY($2)
      UNION ALL
      SELECT NULL,p.id,COALESCE(NULLIF(m.marketplace_sku,''),p.seller_sku),p.seller_sku,COALESCE(m.external_product_id,'')
      FROM cogs_products p LEFT JOIN cogs_product_marketplaces m
        ON m.product_id=p.id AND m.company_id=p.company_id AND m.marketplace='wildberries'
      WHERE p.company_id=$1 AND $3 AND (m.product_id IS NOT NULL OR p.marketplace IN ('wildberries','both'))
    `, [company, connections.map(item => item.id), wbStoreIds.length > 0]).then(result => result.rows) : Promise.resolve([]);
  const [history, links, expenses, costs] = await Promise.all([
    connections.length ? db.select({
      productId: cogsCostHistoryTable.productId, effectiveAt: cogsCostHistoryTable.effectiveAt, unitCost: cogsCostHistoryTable.unitCost,
    }).from(cogsCostHistoryTable).where(eq(cogsCostHistoryTable.companyId, company)) : [],
    productLinks,
    includeOwn ? db.select({ date: sellerExpensesTable.expenseDate, category: sellerExpensesTable.category,
      amount: sellerExpensesTable.amount, description: sellerExpensesTable.description })
      .from(sellerExpensesTable).where(and(eq(sellerExpensesTable.companyId, company),
        gte(sellerExpensesTable.expenseDate, periods.previous.from), lte(sellerExpensesTable.expenseDate, periods.current.to))) : [],
    connections.length ? pool.query<{ records: Array<{ sku: string; scope: string; cost: number }> }>(
      "SELECT state->'records' AS records FROM commerce_state WHERE company_id=$1 AND kind='costs'", [company],
    ).then((result) => result.rows[0]?.records ?? []) : [],
  ]);
  type Source = Awaited<ReturnType<typeof getWildberriesFinanceReport | typeof getOzonFinanceReport>>;
  const shops = await Promise.all(connections.map(async connection => {
    const store = { id: connection.id, name: connection.storeName, marketplace: connection.marketplace };
    const ownLinks = links.filter(item => item.store === connection.id || (item.store === null && connection.marketplace === 'wildberries'));
    const scope = connection.marketplace === 'wildberries' ? 'wb' : 'ozon';
    const reference = new Map<string, number>();
    for (const area of ['all', scope]) for (const item of costs) {
      if (item.scope === area && Number.isFinite(item.cost))
        reference.set(item.sku.trim().toLocaleLowerCase('ru-RU'), item.cost);
    }
    const load = async (range: { from: string; to: string }) => {
      const stored = connection.marketplace === 'wildberries'
        ? await savedFinanceWindowSnapshots<Source>(connection, range.from, range.to) : undefined;
      const covering = stored?.find(({ data, updatedAt }) => data.marketplace === 'wildberries' && !data.incomplete &&
        data.from <= range.from && data.to >= range.to && Boolean(updatedAt) && data.dashboardDaily?.length &&
        data.dashboardDaily.every(day => Array.isArray(day.operations)));
      if (covering) {
        const days = financeOverviewDays(covering.data, ownLinks, history, reference).filter(day => day.date >= range.from && day.date <= range.to);
        return { days, detail: days.length ? undefined : 'За выбранные дни в сохранённом финансовом отчёте нет начислений.',
          sync: { state: 'ready', stale: false, updatedAt: covering.updatedAt } };
      }
      const params = connection.marketplace === 'wildberries' ? { ...range, sourceVersion: 2 } : range;
      const result = await sharedDataset<Source>(connection, 'finance', params)
        .then(data => ({ data, error: undefined }), error => ({ data: undefined, error }));
      const current = result.data ? financeOverviewDays(result.data, ownLinks, history, reference) : [];
      const detail = result.error ? errorMessage(result.error) : undefined;
      if (result.data && !result.data.sync.stale) {
        return { days: current, sync: result.data.sync,
          detail: current.length ? undefined : 'Площадка не вернула подтверждённые суммы по дням за этот период.' };
      }
      const dates = new Map(current.map(day => [day.date, day]));
      const saved = stored?.map(item => item.data) ?? await savedFinanceWindows<Source>(connection, range.from, range.to);
      for (const report of saved) for (const day of financeOverviewDays(report, ownLinks, history, reference)) {
        if (day.date >= range.from && day.date <= range.to && !dates.has(day.date)) dates.set(day.date, day);
      }
      const days = [...dates.values()].sort((a, b) => a.date.localeCompare(b.date));
      return { days, sync: result.data?.sync, waiting: result.error instanceof SyncDeferred,
        detail: days.length && !current.length ? [detail, 'Показаны сохранённые данные за доступные дни.'].filter(Boolean).join(' ') : detail };
    };
    const [current, previous] = await Promise.all([load(periods.current), load(periods.previous)]);
    return { ...store, current, previous };
  }));
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ ...periods, shops, expenses, includeOwn });
});

router.get('/marketplace/finance/operations', requireCompanySection('finance'), async (req, res): Promise<void> => {
  const id = storeIdFromRequest(req);
  const date = req.query.date;
  const query = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 120).toLocaleLowerCase('ru-RU') : '';
  const page = Number(req.query.page ?? 1);
  if (!id || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(page) || page < 1 || page > 200_000) {
    res.status(400).json({ error: 'Проверьте день, магазин и страницу операций.' }); return;
  }
  const [connection] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, id, allowedStoreIds(req))))).flatMap(group => group ?? []);
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  type Source = Awaited<ReturnType<typeof getWildberriesFinanceReport | typeof getOzonFinanceReport>>;
  const reports = await savedFinanceWindows<Source>(connection, date, date);
  const exact = reports.filter(report => report.from === req.query.from && report.to === req.query.to);
  const candidates = [...exact, ...reports.filter(report => !exact.includes(report))].flatMap(report => {
    const daily = report.marketplace === 'ozon' ? report.dailyDashboard : report.dashboardDaily;
    const day = daily?.find(day => day.date === date && day.operations);
    return day ? [{ day, snapshot: financeSnapshot(report, day) }] : [];
  });
  const requested = typeof req.query.snapshot === 'string' ? req.query.snapshot : undefined;
  const selected = candidates.find(item => item.snapshot.id === requested) ?? candidates[0];
  const day = selected?.day;
  if (!day?.operations) {
    res.status(404).json({ error: 'Операции за этот день пока не сохранены.' }); return;
  }
  const operations: readonly LedgerOperation[] = day.operations;
  const total = day.operationsTotal ?? operations.length;
  const matched = operations.filter(line => !query || [line.id, line.label, line.posting, line.code, line.category,
    ...line.details?.flatMap(item => [item.label, item.code]) ?? []]
    .some(value => value?.toLocaleLowerCase('ru-RU').includes(query)));
  const pageSize = 50;
  const confirmed = total === operations.length && operations.every(line => line.amount != null);
  const ledgerCents = confirmed ? operations.reduce((sum, line) => sum + Math.round(line.amount! * 100), 0) : null;
  const comparable = !requested || selected?.snapshot.id === requested;
  const difference = comparable && ledgerCents !== null && day.revenue != null && day.expenses != null
    ? (Math.round(day.revenue * 100) - Math.round(day.expenses * 100) - ledgerCents) / 100 : null;
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ date, total, available: operations.length, matches: matched.length, page, pageSize, difference, complete: confirmed,
    comparable, snapshot: selected?.snapshot,
    rows: matched.slice((page - 1) * pageSize, page * pageSize) });
});

router.get('/marketplace/finance/balance', requireCompanySection('finance'), async (req, res): Promise<void> => {
  const storeId = storeIdFromRequest(req);
  if (!storeId) { res.status(400).json({ error: 'Выберите магазин для проверки выплат.' }); return; }
  const [connection] = (await Promise.all((['ozon', 'wildberries'] as const).map(platform =>
    findConnections(companyIdFromRequest(req), platform, storeId, allowedStoreIds(req))))).flatMap(group => group ?? []);
  if (!connection) { res.status(404).json({ error: 'Магазин недоступен.' }); return; }
  const now = new Date(completedFinanceWindows().current.to + 'T00:00:00Z');
  const year = now.getUTCFullYear(), month = now.getUTCMonth();
  const ends = [new Date(Date.UTC(year, month, 0)), new Date(Date.UTC(year, month, 15)), new Date(Date.UTC(year, month + 1, 0))];
  const end = ends.filter(date => date <= now).at(-1)!;
  const from = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
  const to = end.toISOString().slice(0, 10);
  try {
    const result = await sharedDataset<FinanceBalance>(connection, 'finance-balance', connection.marketplace === 'ozon' ? { from, to } : {});
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ ...result, marketplace: connection.marketplace });
  } catch (error) {
    if (error instanceof SyncDeferred) { res.status(202).json({ detail: errorMessage(error), waiting: true }); return; }
    res.status(502).json({ error: errorMessage(error) });
  }
});

const isExpenseId = (value: unknown): value is string => typeof value === "string" &&
  /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value);

router.get("/marketplace/finance/expenses", async (req, res): Promise<void> => {
  const from = typeof req.query.from === "string" ? req.query.from : "";
  const to = typeof req.query.to === "string" ? req.query.to : "";
  const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`));
  if (!validDate(from) || !validDate(to) || from > to) { res.status(400).json({ error: "Укажите корректный период расходов." }); return; }
  const expenses = await db.select().from(sellerExpensesTable).where(and(
    eq(sellerExpensesTable.companyId, companyIdFromRequest(req)),
    gte(sellerExpensesTable.expenseDate, from),
    lte(sellerExpensesTable.expenseDate, to),
  )).orderBy(desc(sellerExpensesTable.expenseDate), desc(sellerExpensesTable.createdAt));
  const total = expenses.reduce((sum, item) => sum + Number(item.amount), 0);
  res.json({ expenses, total: Math.round(total * 100) / 100, from, to });
});

router.get("/marketplace/finance/expenses/:id", async (req, res): Promise<void> => {
  const id = req.params.id;
  if (!isExpenseId(id)) { res.status(400).json({ error: "Неверный номер расхода." }); return; }
  const [expense] = await db.select().from(sellerExpensesTable).where(and(
    eq(sellerExpensesTable.companyId, companyIdFromRequest(req)), eq(sellerExpensesTable.id, id),
  ));
  if (!expense) { res.status(404).json({ error: "Запись расхода не найдена." }); return; }
  res.json(expense);
});

router.post("/marketplace/finance/expenses", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const body = req.body && typeof req.body === "object" ? req.body as Record<string, unknown> : {};
  const expenseDate = typeof body.expenseDate === "string" ? body.expenseDate.trim() : "";
  const category = typeof body.category === "string" ? body.category.trim().slice(0, 80) : "";
  const description = typeof body.description === "string" ? body.description.trim().slice(0, 300) : "";
  const amount = typeof body.amount === "number" ? String(body.amount) : typeof body.amount === "string" ? body.amount.trim().replace(",", ".") : "";
  const requestKey = body.requestKey;
  if (requestKey !== undefined && !isExpenseId(requestKey)) {
    res.status(400).json({ error: "Обновите форму расхода и повторите отправку." }); return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate) || Number.isNaN(Date.parse(`${expenseDate}T00:00:00.000Z`))) {
    res.status(400).json({ error: "Укажите корректную дату расхода." }); return;
  }
  if (!category) { res.status(400).json({ error: "Укажите категорию расхода." }); return; }
  if (!/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
    res.status(400).json({ error: "Сумма расхода должна быть больше нуля." }); return;
  }
  const companyId = companyIdFromRequest(req);
  const [expense] = await db.insert(sellerExpensesTable).values({
    ownerId, companyId, expenseDate, category, description, amount, requestKey,
  }).onConflictDoNothing({ target: [sellerExpensesTable.companyId, sellerExpensesTable.ownerId, sellerExpensesTable.requestKey] }).returning();
  if (expense) { res.status(201).json(expense); return; }
  const [saved] = await db.select().from(sellerExpensesTable).where(and(
    eq(sellerExpensesTable.companyId, companyId), eq(sellerExpensesTable.ownerId, ownerId), eq(sellerExpensesTable.requestKey, requestKey!),
  ));
  if (!saved || saved.expenseDate !== expenseDate || saved.category !== category || saved.description !== description || Number(saved.amount) !== Number(amount)) {
    res.status(409).json({ error: "Данные уже отправлялись. Проверьте сохранённую запись перед повтором." }); return;
  }
  res.json(saved);
});

router.delete("/marketplace/finance/expenses/:id", async (req, res): Promise<void> => {
  const ownerId = userIdFromRequest(req);
  const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    res.status(400).json({ error: "Некорректный расход." }); return;
  }
  const deleted = await db.delete(sellerExpensesTable).where(and(
    eq(sellerExpensesTable.companyId, companyIdFromRequest(req)), eq(sellerExpensesTable.id, id),
  )).returning({ id: sellerExpensesTable.id });
  if (!deleted.length) { res.status(404).json({ error: "Расход не найден." }); return; }
  res.status(204).end();
});

export default router;
