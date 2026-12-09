import { Router, type IRouter } from "express";
import {
  db,
  pool,
  cogsProductsTable,
  cogsProductMarketplacesTable,
  cogsCostHistoryTable,
  marketplaceConnectionsTable,
} from "@workspace/db";
import { eq } from "drizzle-orm";
import { savedFinanceWindows, savedOzonOrderSources, sharedDataset, sharedPlatformStock, sharedSalesOrders } from "../lib/marketplace-sync";
import { platformStockAmounts } from "../lib/marketplace-inventory";
import { completedFinanceWindows, moscowDate } from "../lib/dashboard-layout";
import { SyncDeferred, SyncRejected } from "../lib/sync-context";
import { minimumFinanceWindows } from "../lib/minimum-price-model";
import type { WildberriesFinanceResult } from "../lib/marketplace-finance";
import { ozonFinanceDashboardVersion, type OzonFinanceResult } from "../lib/marketplace-finance-ozon";
import { recordOzonPostingDates, unitFinanceWindows, unitOperationsByOrder, type UnitFinanceDay } from "../lib/unit-finance";
import { requireUser } from "../middlewares/requireUser";
import {
  requireCompanyFinance,
  requireCompanySection,
} from "../middlewares/requireCompanyAccess";
import {
  commercePermissions,
  commerceWriteAllowed,
  costCatalogCodes,
  validateCommerceState,
} from "../lib/commerce-policy";
import { commerceHistoryCursor, diffCommerceValues, ensureCommerceHistorySchema, listCommerceHistory, saveCommerceHistory } from "../lib/commerce-history";
const router: IRouter = Router();
router.use(
  "/commerce",
  requireUser,
  requireCompanySection("products"),
  requireCompanyFinance,
);
router.use("/commerce", (req, res, next) => {
  if (!commercePermissions(req.companyRole, req.companyPermissions).allStores) {
    res
      .status(403)
      .json({
        error:
          "Для общего расчёта товаров компании нужен доступ ко всем её магазинам.",
      });
    return;
  }
  next();
});

export async function ensureCommerceSchema() {
  await ensureCommerceHistorySchema();
  await pool.query(`CREATE TABLE IF NOT EXISTS commerce_state (
 company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
 kind text NOT NULL, state jsonb NOT NULL, revision integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(company_id,kind))`);
  await pool.query(`CREATE TABLE IF NOT EXISTS product_label_codes (
    product_id uuid NOT NULL REFERENCES cogs_products(id) ON DELETE CASCADE,
    marketplace text NOT NULL CHECK (marketplace IN ('ozon','wildberries')),
    barcode text NOT NULL,
    PRIMARY KEY(product_id,marketplace,barcode)
  )`);
}
router.get("/commerce/history", async (req, res) => {
  const kind = req.query.kind === 'cost' || req.query.kind === 'minimum' ? req.query.kind : undefined;
  const sku = typeof req.query.sku === 'string' ? req.query.sku.trim().slice(0, 250) : undefined;
  res.set("Cache-Control", "private, no-store");
  res.json(await listCommerceHistory(req.companyId!, { kind, sku, before: commerceHistoryCursor(req.query.before) }));
});
router.get("/commerce/bootstrap", async (req, res, next) => {
  try {
    const companyId = req.companyId!;
    const [states, products, links, history, connections, storeLinks] = await Promise.all([
      pool.query(
        "SELECT kind,state,revision FROM commerce_state WHERE company_id=$1",
        [companyId],
      ),
      db
        .select()
        .from(cogsProductsTable)
        .where(eq(cogsProductsTable.companyId, companyId)),
      db
        .select()
        .from(cogsProductMarketplacesTable)
        .where(eq(cogsProductMarketplacesTable.companyId, companyId)),
      db
        .select()
        .from(cogsCostHistoryTable)
        .where(eq(cogsCostHistoryTable.companyId, companyId)),
      db
        .select({
          id: marketplaceConnectionsTable.id,
          name: marketplaceConnectionsTable.storeName,
          marketplace: marketplaceConnectionsTable.marketplace,
        })
        .from(marketplaceConnectionsTable)
        .where(eq(marketplaceConnectionsTable.companyId, companyId)),
      pool.query<{ productId: string | null; storeId: number; sellerSku: string; marketplace: string; externalProductId: string;
        name: string | null; marketplaceData: string | null; archived: boolean }>(`
        SELECT l.product_id AS "productId", l.connection_id AS "storeId", l.seller_sku AS "sellerSku", c.marketplace, l.external_id AS "externalProductId",
          l.item->>'productName' AS name, l.item->>'marketplaceData' AS "marketplaceData", l.item->>'archived' IS NOT DISTINCT FROM 'true' AS archived
        FROM marketplace_product_links l
        JOIN marketplace_connections c ON c.id=l.connection_id
        WHERE c.company_id=$1 AND c.marketplace IN ('ozon','wildberries')
      `, [companyId]),
    ]);
    const state = Object.fromEntries(
      states.rows.map((r) => [
        r.kind,
        { state: r.state, revision: r.revision },
      ]),
    );
    const records = [];
    for (const p of products) {
      if (Number(p.unitCost) === 0 && p.publicationStatus === "imported")
        continue;
      records.push({
        sku: p.sellerSku,
        cost: Number(p.unitCost),
        scope:
          p.marketplace === "both"
            ? "all"
            : p.marketplace === "wildberries"
              ? "wb"
              : "ozon",
        source: "Каталог товаров",
        at: p.updatedAt.toISOString(),
      });
    }
    const stores = connections
      .filter((s) => ["ozon", "wildberries"].includes(s.marketplace))
      .map((s) => ({
        id: String(s.id),
        name: s.name,
        platform: s.marketplace === "wildberries" ? "wb" : "ozon",
      }));
    const listings = [];
    const ozonSku = (metadata: string | null) => {
      if (!metadata) return "";
      try { return String(JSON.parse(metadata).ozonSku ?? ""); }
      catch { return ""; }
    };
    const storeCardsByProduct = new Map<string, typeof storeLinks.rows>();
    for (const card of storeLinks.rows) {
      if (!card.productId) continue;
      const cards = storeCardsByProduct.get(card.productId) ?? [];
      cards.push(card);
      storeCardsByProduct.set(card.productId, cards);
    }
    for (const p of products) {
      const identities = links.filter((l) => l.productId === p.id);
      const productCards = storeCardsByProduct.get(p.id) ?? [];
      const declaredMarkets = identities.length
        ? identities.map((l) => l.marketplace)
        : p.marketplace === "both"
          ? ["ozon", "wildberries"]
          : [p.marketplace];
      for (const market of new Set([...declaredMarkets, ...productCards.map(card => card.marketplace)])) {
        const identity = identities.find((l) => l.marketplace === market);
        const matchedCards = productCards.filter(card => card.marketplace === market);
        const candidates = stores.filter(s => s.platform === (market === "wildberries" ? "wb" : market));
        const targets = matchedCards.length ? matchedCards : candidates.length === 1
          ? [{ storeId: Number(candidates[0]!.id), sellerSku: identity?.marketplaceSku || p.sellerSku,
            externalProductId: String(identity?.externalProductId ?? ""), marketplaceData: null, archived: false }]
          : [];
        const targetCounts = new Map<number, number>();
        for (const target of targets) if (!target.archived) targetCounts.set(target.storeId, (targetCounts.get(target.storeId) ?? 0) + 1);
        const costHistory = history
          .filter(
            (h) =>
              h.productId === p.id &&
              !(Number(h.unitCost) === 0 && p.publicationStatus === "imported"),
          )
          .sort((a, b) => a.effectiveAt.getTime() - b.effectiveAt.getTime());
        const daily = new Map(
          costHistory.map((h) => [
            moscowDate(h.effectiveAt.getTime()),
            {
              from: moscowDate(h.effectiveAt.getTime()),
              cost: Number(h.unitCost),
            },
          ]),
        );
        for (const target of targets) {
          listings.push({
            id: target.archived ? "archive-" + target.sellerSku
              : (targetCounts.get(target.storeId) ?? 0) > 1 ? p.id + ":" + target.externalProductId : p.id,
            storeId: String(target.storeId),
            sku: target.sellerSku,
            externalProductId: market === "ozon" ? ozonSku(target.marketplaceData) : target.externalProductId,
            costSku: p.sellerSku,
            name: p.productName,
            costHistory: [...daily.values()],
            historicalOnly: target.archived,
            fbo: null,
            fbs: null,
          });
        }
      }
    }
    const unlinked = storeLinks.rows.filter(card => !card.productId).map(card => ({
      id: "marketplace-" + card.sellerSku, storeId: String(card.storeId), sku: card.sellerSku,
      externalProductId: card.marketplace === "ozon" ? ozonSku(card.marketplaceData) : card.externalProductId,
      name: card.name || card.sellerSku, unlinked: true, historicalOnly: true,
    }));
    const catalog = products.filter((product) => product.publicationStatus !== "archived").flatMap((product) => {
      const storeCards = storeCardsByProduct.get(product.id) ?? [];
      const tracked = new Set(storeCards.map(card => card.marketplace));
      const legacy = links.filter(link => link.productId === product.id && link.publicationStatus !== "archived" && !tracked.has(link.marketplace));
      const identities = [...storeCards.filter(card => !card.archived), ...legacy];
      const planned = product.marketplace === "both" ? ["wildberries", "ozon"] : [product.marketplace];
      const markets = identities.length ? identities.map(link => link.marketplace) : planned.filter(market => !tracked.has(market));
      if (!markets.length) return [];
      return [{
        sku: product.sellerSku,
        name: product.productName,
        markets: [...new Set(markets.map(market => market === "wildberries" ? "wb" : market))],
        wb: costCatalogCodes(identities, "wildberries"),
        ozon: costCatalogCodes(identities, "ozon"),
      }];
    });
    res.json({
      companyId,
      states: state,
      records,
      stores,
      listings,
      unlinked,
      catalog,
      updatedAt: new Date().toISOString(),
      permissions: commercePermissions(req.companyRole, req.companyPermissions),
      operationNotice: "Готовим операции по сохранённым отчётам площадок.",
      notice: "Карточки сопоставляются в пределах магазина.",
    });
  } catch (e) {
    next(e);
  }
});
router.get("/commerce/unit-operations", async (req, res, next) => {
  const fromQuery = req.query.from;
  const to = req.query.to;
  const basis = req.query.basis ?? "sales";
  if (basis !== "sales" && basis !== "orders") {
    res.status(400).json({ error: "Выберите расчёт по дате продажи или заказа." });
    return;
  }
  const valid = (value: unknown): value is string => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const stamp = Date.parse(value);
    return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === value;
  };
  if (!valid(fromQuery) || !valid(to) || fromQuery > to || Date.parse(to) - Date.parse(fromQuery) > 365 * 86_400_000) {
    res.status(400).json({ error: "Выберите корректный период не длиннее года." });
    return;
  }
  const from = fromQuery;
  const storeIds = req.query.stores;
  if (storeIds !== undefined && (typeof storeIds !== "string" || !/^\d+(,\d+)*$/.test(storeIds))) {
    res.status(400).json({error:"Проверьте выбор магазинов."});
    return;
  }
  try {
    const now = new Date();
    const closedThrough = completedFinanceWindows(now).current.to;
    const end = to < closedThrough ? to : closedThrough;
    const cutoff = basis === "orders" ? closedThrough : end;
    const stores = await db.select().from(marketplaceConnectionsTable).where(eq(marketplaceConnectionsTable.companyId, req.companyId!));
    const selected = storeIds === undefined ? null : new Set(storeIds.split(","));
    const allowed = req.companyPermissions?.storeAccess;
    const results = await Promise.all(stores.filter(store => (!selected || selected.has(String(store.id))) &&
      (!Array.isArray(allowed) || allowed.includes(String(store.id))) &&
      (store.marketplace === "wildberries" || store.marketplace === "ozon")).map(async store => {
      const stockSnapshot = sharedPlatformStock(store).catch(() => null);
      type FinanceReport = WildberriesFinanceResult | OzonFinanceResult;
      const days = new Map<string, UnitFinanceDay & { currentShape: boolean }>();
      let pending = false;
      let sourceError = Boolean(store.pausedAt);
      let nextAttempt: number | undefined;
      const details = new Set<string>();
      if (store.pausedAt) details.add("Загрузка магазина на паузе.");
      function scheduled(time: number) {
        pending = true;
        if (Number.isFinite(time)) nextAttempt = Math.min(nextAttempt ?? Infinity,time);
      }
      function sourceFailure(error: unknown) {
        if (error instanceof SyncDeferred) scheduled(error.retryAt);
        else {
          sourceError = true;
          details.add(error instanceof SyncRejected ? error.message : "Не удалось прочитать отчёт. Проверим его при следующем обновлении.");
        }
      }
      function ingest(report: FinanceReport) {
        if (report.currency && !["RUB", "RUR", "643", "₽"].includes(report.currency.toUpperCase())) return;
        const recorded = report.marketplace === "ozon" ? report.dailyDashboard : report.dashboardDaily;
        const currentShape = report.marketplace === "ozon" ? report.dashboardVersion === ozonFinanceDashboardVersion : report.unitAccrualsVersion === 1;
        for (const day of recorded ?? []) {
          const existing = days.get(day.date);
          if (day.date >= from && day.date <= cutoff && day.unitAccruals && (!existing || (currentShape && !existing.currentShape))) {
            const ledger = report.marketplace === "ozon" && "operations" in day
              ? new Map((day.operations as NonNullable<OzonFinanceResult["dailyDashboard"]>[number]["operations"] | undefined ?? [])
                .flatMap(item => item.id && item.posting ? [[item.id, item.posting] as const] : []))
              : undefined;
            const operations = day.unitAccruals.map(operation => {
              const postingNumber = operation.postingNumber ?? ledger?.get(operation.id);
              return postingNumber ? { ...operation, postingNumber } : operation;
            });
            days.set(day.date, { date: day.date, operations, totalExpenses: day.expenses, revenue: day.revenue, currentShape });
          }
        }
        if (report.marketplace === "wildberries" && report.unitAccrualsVersion === 1 && !report.incomplete && recorded) {
          const existing = new Set(recorded.map(day => day.date));
          const start = Date.parse(report.from > from ? report.from : from);
          const final = Date.parse(report.to < cutoff ? report.to : cutoff);
          for (let stamp = start; stamp <= final; stamp += 86_400_000) {
            const date = new Date(stamp).toISOString().slice(0, 10);
            if (!existing.has(date) && !days.has(date)) days.set(date, { date, operations: [], totalExpenses: 0, revenue: 0, currentShape });
          }
        }
      }
      if (from <= end) {
        try { (await savedFinanceWindows<FinanceReport>(store, from, cutoff, true)).forEach(ingest); }
        catch (error) { sourceFailure(error); }
      }
      const windows = from <= end ? unitFinanceWindows(from,cutoff,now) : [];
      if (!store.pausedAt) {
        const missingWindows = windows.filter(range => {
          const first = Date.parse(range.from > from ? range.from : from);
          const last = Date.parse(range.to < cutoff ? range.to : cutoff);
          for (let stamp = first; stamp <= last; stamp += 86_400_000)
            if (!days.get(new Date(stamp).toISOString().slice(0,10))?.currentShape) return true;
          return false;
        });
        await Promise.all(missingWindows.map(async range => {
          try {
            const report = await sharedDataset<FinanceReport>(store, "finance",
              store.marketplace === "wildberries" ? { ...range, sourceVersion: 2 } : range);
            if (["queued", "running", "waiting"].includes(report.sync.state)) scheduled(Date.parse(report.sync.nextAttemptAt));
            sourceError ||= report.sync.state === "blocked";
            if (report.sync.state === "blocked" && report.sync.issue) details.add(report.sync.issue);
            ingest(report);
          } catch (error) { sourceFailure(error); }
        }));
      }
      const postings = basis === "orders" && store.marketplace === "ozon"
        ? new Set([...days.values()].flatMap(day => day.operations.flatMap(operation =>
            operation.postingNumber && !operation.orderDate ? [operation.postingNumber] : [])))
        : new Set<string>();
      if (postings.size) {
        const postingDates = new Map<string, string | null>();
        try { recordOzonPostingDates(postingDates, await savedOzonOrderSources(store, from, end), postings); }
        catch (error) { sourceFailure(error); }
        if (!store.pausedAt && [...postings].some(posting => !postingDates.has(posting))) {
          await Promise.all(minimumFinanceWindows(from,end).map(async range => {
            try {
              const result = await sharedSalesOrders(store, range.from, range.to);
              if (["queued", "running", "waiting"].includes(result.sync.state)) scheduled(Date.parse(result.sync.nextAttemptAt));
              sourceError ||= result.sources.some(source => source.source !== "Возвраты Ozon" && Boolean(source.error));
              recordOzonPostingDates(postingDates, result.sources, postings);
            } catch (error) { sourceFailure(error); }
          }));
        }
        for (const day of days.values()) day.operations = day.operations.map(operation => {
          if (operation.orderDate || !operation.postingNumber) return operation;
          const orderDate = postingDates.get(operation.postingNumber);
          return orderDate ? { ...operation, orderDate } : operation;
        });
      }
      const storeId = String(store.id);
      const rows = Array.from(days.values(), ({ date, operations, totalExpenses, revenue }) => ({
        date, operations: operations.map(({ postingNumber, ...operation }) => operation), totalExpenses, revenue,
      })).sort((a, b) => a.date.localeCompare(b.date));
      const freshness = {storeId,pending,sourceError,
        detail:[...details].join(" "),nextAttemptAt:nextAttempt===undefined ? null : new Date(nextAttempt).toISOString()};
      const stock = await stockSnapshot;
      const currentStock = stock && !stock.more && !stock.sync.stale && stock.sync.updatedAt
        ? { updatedAt: stock.sync.updatedAt, zero: [...platformStockAmounts(stock, store.marketplace)]
          .flatMap(([key, quantity]) => quantity === 0 ? [key] : []) } : null;
      return basis === "orders" ? { ...freshness, currentStock, ...unitOperationsByOrder(rows, from, to) }
        : { ...freshness, currentStock, days: rows };
    }));
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ from, to, end, basis, stores: results });
  } catch (error) { next(error); }
});
router.put("/commerce/:kind", async (req, res, next) => {
  const kind = String(req.params.kind);
  let state: Record<string, any>;
  try {
    state = validateCommerceState(kind, req.body?.state);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
    return;
  }
  if (!Number.isSafeInteger(req.body.revision) || req.body.revision < 0) {
    res.status(400).json({ error: "Обновите расчёт перед сохранением." });
    return;
  }
  const permissions = commercePermissions(
      req.companyRole,
      req.companyPermissions,
    ),
    client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `${req.companyId}:${kind}`,
    ]);
    const old = (
      await client.query(
        "SELECT state,revision FROM commerce_state WHERE company_id=$1 AND kind=$2 FOR UPDATE",
        [req.companyId, kind],
      )
    ).rows[0];
    if ((old?.revision ?? 0) !== req.body.revision) {
      await client.query("ROLLBACK");
      res
        .status(409)
        .json({
          error:
            "Расчёт уже изменён в другом окне. Ваши изменения не записаны. Сохраните введённые значения и обновите страницу.",
        });
      return;
    }
    if (!commerceWriteAllowed(kind, old?.state ?? null, state, permissions)) {
      await client.query("ROLLBACK");
      res
        .status(403)
        .json({
          error: "Нет права изменять себестоимость или утверждать цены.",
        });
      return;
    }
    const result = await client.query(
      "INSERT INTO commerce_state(company_id,kind,state,revision) VALUES($1,$2,$3,1) ON CONFLICT(company_id,kind) DO UPDATE SET state=$3,revision=commerce_state.revision+1,updated_at=now() RETURNING revision",
      [req.companyId, kind, JSON.stringify(state)],
    );
    let historyChanges = 0;
    if (kind === "costs") {
      const previous = old?.state ?? { records: (await client.query(
        `SELECT seller_sku AS sku,unit_cost::float AS cost,
          CASE marketplace WHEN 'both' THEN 'all' WHEN 'wildberries' THEN 'wb' ELSE 'ozon' END AS scope,
          'Каталог товаров' AS source
         FROM cogs_products WHERE company_id=$1 AND NOT (unit_cost=0 AND publication_status='imported')`,
        [req.companyId],
      )).rows };
      const changes = diffCommerceValues(previous, state);
      await saveCommerceHistory(client, req.companyId!, req.userId!, changes);
      historyChanges = changes.length;
    }
    await client.query("COMMIT");
    res.json({ revision: result.rows[0].revision, historyChanges });
  } catch (e) {
    await client.query("ROLLBACK");
    next(e);
  } finally {
    client.release();
  }
});
export default router;
