import { and, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  db, companiesTable, companyInvitationsTable, companyMembershipsTable,
  marketplaceConnectionsTable, pool, sessionsTable, usersTable,
} from "@workspace/db";
import { createOpaqueToken, hashToken, normalizeEmail } from "../lib/auth";
import { sendCompanyInvitationEmail } from "../lib/mailer";
import { requireUser } from "../middlewares/requireUser";
import { canApproveCompanyPrices, canEditCompanyCogs, canOpenCompanySection, canReadCompanyFinance } from "../middlewares/requireCompanyAccess";
import { requireSameOrigin } from "./auth";
import { aiPilotAvailable } from "../lib/ai-pilot";
import { accessRevision, accessSnapshot, accessValues, canChangeAccess, isAccessManager, type AccessRole } from "../lib/workspace-access";
import { markSellerNoticeRead, sellerNotifications } from "../lib/seller-notifications";
import { notificationTypes, type NotificationType } from "../lib/seller-notification-events";
import { updateWorkspaceActivity, workspaceActivity } from "../lib/workspace-activity";

const router: IRouter = Router();
router.use("/workspace", requireUser);

const INVITATION_TTL = 7 * 24 * 60 * 60_000;
const INVITATION_RETRY_DELAY = 60_000;
const invitationId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

async function deliverInvitation(req: import("express").Request, id: string, email: string, token: string, companyName: string) {
  const origin = (process.env.APP_ORIGIN ?? process.env.RENDER_EXTERNAL_URL ?? "").replace(/\/$/, "");
  const link = origin + "/invitations/accept?token=" + encodeURIComponent(token);
  let emailSent = false;
  try {
    await sendCompanyInvitationEmail(email, token, companyName);
    emailSent = true;
    await db.update(companyInvitationsTable).set({ emailSentAt: new Date() })
      .where(and(eq(companyInvitationsTable.id, id), eq(companyInvitationsTable.tokenHash, hashToken(token))));
  } catch (error) {
    req.log.error({ err: error }, "Company invitation email delivery failed");
  }
  return { link, emailSent };
}

function userId(req: import("express").Request): string { return req.userId!; }
function companyId(req: import("express").Request): string { return req.companyId!; }
function isAdmin(req: import("express").Request): boolean { return isAccessManager(req.companyRole); }

function companyStores(id: string) {
  return db.select({ id: marketplaceConnectionsTable.id, storeName: marketplaceConnectionsTable.storeName,
    marketplace: marketplaceConnectionsTable.marketplace }).from(marketplaceConnectionsTable)
    .where(eq(marketplaceConnectionsTable.companyId, id)).orderBy(marketplaceConnectionsTable.storeName, marketplaceConnectionsTable.id);
}

router.get("/workspace/activity", async (req, res, next) => {
  try {
    const { before, key } = req.query;
    if ((before !== undefined || key !== undefined) &&
      (typeof before !== "string" || !Number.isFinite(Date.parse(before)) || typeof key !== "string" || key.length > 100)) {
      res.sendStatus(400); return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await workspaceActivity(req.userId!,req.companyId,before as string|undefined,key as string|undefined));
  } catch (error) { next(error); }
});

router.post("/workspace/activity", requireSameOrigin, async (req, res, next) => {
  try {
    const { operation, key } = req.body ?? {};
    if (!["read","read-all","clear-read"].includes(operation) ||
      (operation === "read" && (typeof key !== "string" || key.length > 100))) {
      res.sendStatus(400); return;
    }
    await updateWorkspaceActivity(req.userId!,req.companyId,operation,operation === "read" ? key : undefined);
    res.sendStatus(204);
  } catch (error) { next(error); }
});

router.get("/workspace/seller-notifications", async (req, res, next) => {
  try {
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await sellerNotifications(companyId(req), userId(req)));
  } catch (error) { next(error); }
});

router.put("/workspace/seller-notifications/:storeId", requireSameOrigin, async (req, res, next) => {
  try {
    const storeId = Number(req.params.storeId);
    const kinds: unknown = req.body?.kinds;
    const email: unknown = req.body?.email;
    if (!Number.isSafeInteger(storeId) || storeId < 1 || storeId > 2147483647 || typeof email !== "boolean" ||
        !Array.isArray(kinds) || kinds.length > notificationTypes.length || !kinds.every(value => notificationTypes.includes(value as NotificationType))) {
      res.status(400).json({ error: "Проверьте магазин, события и канал уведомлений." }); return;
    }
    const record = await pool.query(`
      INSERT INTO seller_notification_rules(user_id,connection_id,kinds,email_since)
      SELECT $2,c.id,$4,CASE WHEN $5 THEN now() END
      FROM marketplace_connections c JOIN company_memberships m ON m.company_id=c.company_id AND m.user_id=$2
      WHERE c.company_id=$1 AND c.id=$3 AND c.marketplace IN ('ozon','wildberries')
        AND (m.store_access='"all"'::jsonb OR m.store_access ? c.id::text)
      ON CONFLICT(user_id,connection_id) DO UPDATE SET kinds=excluded.kinds,
        email_since=CASE WHEN $5 THEN COALESCE(seller_notification_rules.email_since,now()) ELSE NULL END
    `, [companyId(req), userId(req), storeId, [...new Set(kinds)], email]);
    if (!record.rowCount) { res.status(404).json({ error: "Магазин недоступен." }); return; }
    res.json(await sellerNotifications(companyId(req), userId(req)));
  } catch (error) { next(error); }
});

router.put("/workspace/seller-notifications/read/:eventId", requireSameOrigin, async (req, res, next) => {
  const id = String(req.params.eventId);
  if (!/^[1-9]\d{0,17}$/.test(id)) { res.status(400).json({ error: "Выберите уведомление." }); return; }
  try {
    if (!(await markSellerNoticeRead(companyId(req), userId(req), id))) {
      res.status(404).json({ error: "Уведомление недоступно." }); return;
    }
    res.json({ read: true });
  } catch (error) { next(error); }
});

router.get("/workspace/action-access", async (req, res, next) => {
  try {
    const { member: target, store: shop, action } = req.query;
    const id = typeof shop === "string" && /^[1-9]\d{0,9}$/.test(shop) ? Number(shop) : 0;
    if (typeof target !== "string" || !invitationId(target) || !id ||
        (action !== "dashboard" && action !== "finance" && action !== "price" && action !== "cost")) {
      res.status(400).json({ error: "Выберите сотрудника, магазин и действие." }); return;
    }
    if (!isAdmin(req) && target !== userId(req)) { res.sendStatus(403); return; }
    const company = companyId(req);
    const [[member], [store]] = await Promise.all([
      db.select().from(companyMembershipsTable).where(and(eq(companyMembershipsTable.companyId, company),
        eq(companyMembershipsTable.userId, target))).limit(1),
      db.select({ id: marketplaceConnectionsTable.id }).from(marketplaceConnectionsTable).where(and(
        eq(marketplaceConnectionsTable.companyId, company), eq(marketplaceConnectionsTable.id, id))).limit(1),
    ]);
    if (!member || !store) { res.status(404).json({ error: "Сотрудник или магазин недоступен." }); return; }
    const section = action === "price" || action === "cost" ? "products" : action;
    const storeAllowed = member.storeAccess === "all" || member.storeAccess.includes(String(id));
    const sectionAllowed = canOpenCompanySection(member, member.role, section);
    const featureAllowed = action === "price" ? canReadCompanyFinance(member, member.role) && canEditCompanyCogs(member, member.role) && canApproveCompanyPrices(member, member.role)
      : action === "finance" ? canReadCompanyFinance(member, member.role)
      : action === "cost" ? canEditCompanyCogs(member, member.role) : true;
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ allowed: storeAllowed && sectionAllowed && featureAllowed,
      reason: !storeAllowed ? "У сотрудника нет доступа к этому магазину." : !sectionAllowed ? "Роли закрыт этот раздел." :
        !featureAllowed ? "Для действия требуется отдельное разрешение." : "Действие разрешено ролью в этом магазине." });
  } catch (error) { next(error); }
});

router.get("/workspace", async (req, res, next) => {
  try {
    const rows = await db.select({ company: companiesTable, role: companyMembershipsTable.role })
      .from(companyMembershipsTable).innerJoin(companiesTable, eq(companiesTable.id, companyMembershipsTable.companyId))
      .where(eq(companyMembershipsTable.userId, userId(req))).orderBy(companiesTable.createdAt);
    const members = await db.select({
      id: companyMembershipsTable.id, userId: companyMembershipsTable.userId, email: usersTable.email, role: companyMembershipsTable.role,
      sections: companyMembershipsTable.sections, storeAccess: companyMembershipsTable.storeAccess,
      canSeeFinance: companyMembershipsTable.canSeeFinance, canEditCogs: companyMembershipsTable.canEditCogs,
      canApprovePrices: companyMembershipsTable.canApprovePrices, canIssueTasks: companyMembershipsTable.canIssueTasks,
      tokenLimit: companyMembershipsTable.tokenLimit, createdAt: companyMembershipsTable.createdAt,
    }).from(companyMembershipsTable).innerJoin(usersTable, eq(usersTable.id, companyMembershipsTable.userId))
      .where(eq(companyMembershipsTable.companyId, companyId(req))).orderBy(desc(companyMembershipsTable.createdAt));
    const invitations = isAdmin(req) ? await db.select({
      id: companyInvitationsTable.id, email: companyInvitationsTable.email, role: companyInvitationsTable.role,
      sections: companyInvitationsTable.sections, storeAccess: companyInvitationsTable.storeAccess,
      canSeeFinance: companyInvitationsTable.canSeeFinance, canEditCogs: companyInvitationsTable.canEditCogs,
      canApprovePrices: companyInvitationsTable.canApprovePrices, canIssueTasks: companyInvitationsTable.canIssueTasks,
      expiresAt: companyInvitationsTable.expiresAt, createdAt: companyInvitationsTable.createdAt,
      acceptedAt: companyInvitationsTable.acceptedAt, revokedAt: companyInvitationsTable.revokedAt, emailSentAt: companyInvitationsTable.emailSentAt,
    }).from(companyInvitationsTable).where(and(
      eq(companyInvitationsTable.companyId, companyId(req)),
    )).orderBy(desc(companyInvitationsTable.createdAt)).limit(100) : [];
    const actor = req.companyPermissions!;
    const stores = (await companyStores(companyId(req))).filter(store => actor.storeAccess === "all" || actor.storeAccess.includes(String(store.id)));
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      companies: rows.map(({ company, role }) => ({ id: company.id, name: company.name, role })),
      activeCompanyId: companyId(req), currentUserId: userId(req), role: req.companyRole, stores, invitations,
      aiPilot: await aiPilotAvailable(req),
      members: members.map(member => {
        const { id, ...view } = member;
        const canEditAccess = canChangeAccess(actor, member);
        return { ...view, canEditAccess, accessRevision: canEditAccess ? accessRevision({ id, ...view }) : undefined };
      }),
    });
  } catch (error) { next(error); }
});


router.get("/workspace/access-requests", async (req, res, next) => {
  try {
    const manager = isAdmin(req);
    const { rows } = await pool.query(
      `SELECT r.id, m.user_id AS "userId", u.email, r.reason, r.status, r.resolution,
          r.created_at AS "createdAt", r.resolved_at AS "resolvedAt"
       FROM company_access_requests r JOIN company_memberships m ON m.id=r.membership_id
       JOIN users u ON u.id=m.user_id
       WHERE m.company_id=$1 AND (m.user_id=$3 OR ($2 AND
         ($6 OR m.role IN ('lead','employee')) AND
         ($4::boolean OR (jsonb_typeof(m.store_access)='array' AND m.store_access <@ $5::jsonb))))
       ORDER BY (r.status='pending') DESC, r.created_at DESC LIMIT 100`,
      [companyId(req), manager, userId(req), req.companyPermissions!.storeAccess === "all", JSON.stringify(req.companyPermissions!.storeAccess), req.companyRole === "owner"],
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ requests: rows });
  } catch (error) { next(error); }
});

router.post("/workspace/access-requests", requireSameOrigin, async (req, res, next) => {
  try {
    if (req.body?.companyId !== companyId(req)) { res.status(409).json({ error: "Активная компания изменилась. Обновите страницу." }); return; }
    const reason = typeof req.body.reason === "string" ? req.body.reason.trim().replaceAll("\0", "") : "";
    if (reason.length < 5 || reason.length > 1000) {
      res.status(400).json({ error: "Опишите нужный доступ и зачем он нужен. От 5 до 1000 символов." }); return;
    }
    const { rows } = await pool.query(
      `INSERT INTO company_access_requests(membership_id, reason)
       SELECT id, $3 FROM company_memberships WHERE company_id=$1 AND user_id=$2 AND role IN ('admin','lead','employee')
       ON CONFLICT DO NOTHING RETURNING id`,
      [companyId(req), userId(req), reason],
    );
    if (!rows.length) { res.status(409).json({ error: "Запрос уже ожидает рассмотрения или ваша роль изменилась. Обновите страницу." }); return; }
    res.status(201).json({ id: rows[0].id });
  } catch (error) { next(error); }
});

router.get("/workspace/members/:userId/access-history", async (req, res, next) => {
  try {
    const target = String(req.params.userId);
    if (!invitationId(target)) { res.sendStatus(404); return; }
    if (target !== userId(req) && !isAdmin(req)) { res.sendStatus(403); return; }
    res.set("Cache-Control", "private, no-store");
    const { rows } = await pool.query(`
      SELECT h.id::text,h.changed_at AS "changedAt",h.actor_role AS "actorRole",
        h.previous_access AS "before",h.applied_access AS "after"
      FROM company_access_changes h JOIN company_memberships m ON m.id=h.membership_id
      WHERE m.company_id=$1 AND m.user_id=$2
        AND (m.user_id=$3 OR $4::text='owner' OR h.actor_user_id=$3)
      ORDER BY h.changed_at DESC,h.id DESC LIMIT 30`, [companyId(req), target, userId(req), req.companyRole]);
    res.json({ changes: rows });
  } catch (error) { next(error); }
});

router.patch("/workspace/members/:userId/access", requireSameOrigin, async (req, res, next) => {
  try {
    if (!isAdmin(req)) { res.status(403).json({ error: "Изменять доступ могут владелец и администратор." }); return; }
    if (req.body?.companyId !== companyId(req)) { res.status(409).json({ error: "Активная компания изменилась. Обновите страницу." }); return; }
    const targetId = String(req.params.userId);
    const raw = req.body;
    const requestId = raw.requestId;
    const decline = raw.decision === "declined";
    if ((raw.decision !== undefined && !decline) || !invitationId(targetId) || (requestId !== undefined && (typeof requestId !== "string" || !invitationId(requestId))) ||
        (decline && !requestId) || (!decline && !["employee", "lead", "admin"].includes(raw.role)) ||
        (raw.resolution !== undefined && (typeof raw.resolution !== "string" || raw.resolution.length > 500))) {
      res.status(400).json({ error: "Проверьте выбранного участника, роль и параметры запроса." }); return;
    }
    const result = await db.transaction(async tx => {
      const locked = await tx.select().from(companyMembershipsTable)
        .where(and(eq(companyMembershipsTable.companyId, companyId(req)), inArray(companyMembershipsTable.userId, [userId(req), targetId])))
        .orderBy(companyMembershipsTable.userId).for("update");
      const actor = locked.find(member => member.userId === userId(req));
      const target = locked.find(member => member.userId === targetId);
      if (!actor || !target || !canChangeAccess(actor, target) || (!decline && raw.role === "admin" && actor.role !== "owner")) {
        return { status: 403, error: "У вас нет права менять доступ этого участника." };
      }
      if (!decline && raw.revision !== accessRevision(target)) {
        return { status: 409, error: "Доступ уже изменился. Откройте свежие настройки и повторите." };
      }
      const currentStores = await tx.select({ id: marketplaceConnectionsTable.id }).from(marketplaceConnectionsTable)
        .where(eq(marketplaceConnectionsTable.companyId, companyId(req)));
      const values = decline ? null : accessValues(raw.permissions, actor, currentStores.map(store => String(store.id)), target);
      if (!decline && !values) return { status: 400, error: "Проверьте магазины и дополнительные права, которые можете выдать." };
      if (requestId) {
        const decision = decline ? "declined" : "approved";
        const resolved = await tx.execute(sql`
          UPDATE company_access_requests SET status=${decision}, resolution=${raw.resolution?.trim() || null}, resolved_at=now()
          WHERE id=${requestId} AND membership_id=${target.id} AND status='pending' RETURNING id
        `);
        if (!resolved.rows.length) return { status: 409, error: "Запрос уже рассмотрен. Обновите список." };
      }
      if (values) {
        const role: AccessRole = raw.role;
        const previous = JSON.stringify(accessSnapshot(target));
        const applied = JSON.stringify(accessSnapshot({ id: target.id, ...values, role }));
        await tx.update(companyMembershipsTable).set({ ...values, role }).where(eq(companyMembershipsTable.id, target.id));
        if (previous !== applied) await tx.execute(sql`
          INSERT INTO company_access_changes(membership_id,actor_user_id,actor_role,previous_access,applied_access)
          VALUES(${target.id},${userId(req)},${actor.role},${previous}::jsonb,${applied}::jsonb)
        `);
      }
      return { status: 204 };
    });
    if (result.error) res.status(result.status).json({ error: result.error });
    else res.sendStatus(204);
  } catch (error) { next(error); }
});

router.get("/workspace/invitation-inbox", async (req, res, next) => {
  try {
    const email = normalizeEmail(req.userEmail ?? "");
    const [received, notices] = await Promise.all([
      db.select({ id: companyInvitationsTable.id, companyName: companiesTable.name, role: companyInvitationsTable.role,
        expiresAt: companyInvitationsTable.expiresAt }).from(companyInvitationsTable)
        .innerJoin(companiesTable, eq(companiesTable.id, companyInvitationsTable.companyId))
        .where(and(eq(companyInvitationsTable.email, email), isNull(companyInvitationsTable.acceptedAt),
          isNull(companyInvitationsTable.revokedAt), gt(companyInvitationsTable.expiresAt, new Date())))
        .orderBy(desc(companyInvitationsTable.createdAt)).limit(50),
      db.select({ id: companyInvitationsTable.id, email: companyInvitationsTable.email, companyId: companyInvitationsTable.companyId,
        companyName: companiesTable.name, acceptedAt: companyInvitationsTable.acceptedAt, memberId: usersTable.id }).from(companyInvitationsTable)
        .innerJoin(companiesTable, eq(companiesTable.id, companyInvitationsTable.companyId))
        .leftJoin(usersTable, eq(usersTable.email, companyInvitationsTable.email))
        .where(and(eq(companyInvitationsTable.createdBy, userId(req)), isNotNull(companyInvitationsTable.acceptedAt),
          isNull(companyInvitationsTable.notifiedAt), sql`exists (select 1 from company_memberships m
            where m.company_id = ${companyInvitationsTable.companyId} and m.user_id = ${userId(req)} and m.role in ('owner','admin'))`))
        .orderBy(desc(companyInvitationsTable.acceptedAt)).limit(50),
    ]);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ received, notices });
  } catch (error) { next(error); }
});

router.post("/workspace/invitation-inbox/:id/seen", requireSameOrigin, async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!invitationId(id)) { res.sendStatus(404); return; }
    await db.update(companyInvitationsTable).set({ notifiedAt: new Date() })
      .where(and(eq(companyInvitationsTable.id, id), eq(companyInvitationsTable.createdBy, userId(req)),
        isNotNull(companyInvitationsTable.acceptedAt), isNull(companyInvitationsTable.notifiedAt)));
    res.sendStatus(204);
  } catch (error) { next(error); }
});

router.post("/workspace/companies", async (req, res, next) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.replace(/[\r\n\0]/g, " ").trim().slice(0, 120) : "";
    if (!name) { res.status(400).json({ error: "Укажите название компании." }); return; }
    const result = await db.transaction(async (tx) => {
      const [company] = await tx.insert(companiesTable).values({ name, ownerUserId: userId(req) }).returning();
      await tx.insert(companyMembershipsTable).values({ companyId: company.id, userId: userId(req), role: "owner" });
      if (req.sessionId) await tx.update(sessionsTable).set({ activeCompanyId: company.id }).where(eq(sessionsTable.id, req.sessionId));
      return company;
    });
    res.status(201).json({ company: { id: result.id, name: result.name, role: "owner" } });
  } catch (error) { next(error); }
});

router.post("/workspace/active", async (req, res, next) => {
  try {
    const target = typeof req.body?.companyId === "string" ? req.body.companyId : "";
    const [membership] = await db.select({ companyId: companyMembershipsTable.companyId })
      .from(companyMembershipsTable).where(and(eq(companyMembershipsTable.companyId, target), eq(companyMembershipsTable.userId, userId(req)))).limit(1);
    if (!membership || !req.sessionId) { res.status(404).json({ error: "Компания не найдена или у вас нет к ней доступа." }); return; }
    await db.update(sessionsTable).set({ activeCompanyId: membership.companyId }).where(eq(sessionsTable.id, req.sessionId));
    res.json({ activeCompanyId: membership.companyId });
  } catch (error) { next(error); }
});

router.post("/workspace/invitations", requireSameOrigin, async (req, res, next) => {
  try {
    if (!isAdmin(req)) { res.status(403).json({ error: "Приглашать сотрудников могут владелец и администратор компании." }); return; }
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    const role = req.body?.role === "lead" || req.body?.role === "admin" ? req.body.role : "employee";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || (role === "admin" && req.companyRole !== "owner")) {
      res.status(400).json({ error: "Проверьте email и роль. Назначать администраторов может только владелец." }); return;
    }
    const [existingUser] = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.email, email)).limit(1);
    if (existingUser) {
      const [existingMembership] = await db.select({ id: companyMembershipsTable.id }).from(companyMembershipsTable)
        .where(and(eq(companyMembershipsTable.companyId, companyId(req)), eq(companyMembershipsTable.userId, existingUser.id))).limit(1);
      if (existingMembership) { res.status(409).json({ error: "Этот пользователь уже состоит в компании." }); return; }
    }
    if (req.body?.companyId !== undefined && req.body.companyId !== companyId(req)) {
      res.status(409).json({ error: "Активная компания изменилась. Обновите страницу." }); return;
    }
    const permissions = req.body?.permissions;
    const token = createOpaqueToken();
    const expiresAt = new Date(Date.now() + INVITATION_TTL);
    const [company] = await db.select().from(companiesTable).where(eq(companiesTable.id, companyId(req))).limit(1);
    const invitation = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${companyId(req) + ':' + email}))`);
      const [member] = await tx.select({ id: companyMembershipsTable.id }).from(companyMembershipsTable)
        .innerJoin(usersTable, eq(usersTable.id, companyMembershipsTable.userId))
        .where(and(eq(companyMembershipsTable.companyId, companyId(req)), eq(usersTable.email, email))).limit(1);
      if (member) return "member" as const;
      const [pending] = await tx.select({ id: companyInvitationsTable.id }).from(companyInvitationsTable)
        .where(and(eq(companyInvitationsTable.companyId, companyId(req)), eq(companyInvitationsTable.email, email),
          isNull(companyInvitationsTable.acceptedAt), isNull(companyInvitationsTable.revokedAt), gt(companyInvitationsTable.expiresAt, new Date()))).limit(1);
      if (pending) return null;
      const [actor] = await tx.select().from(companyMembershipsTable).where(and(eq(companyMembershipsTable.companyId, companyId(req)),
        eq(companyMembershipsTable.userId, userId(req)))).for("update");
      if (!actor || !isAccessManager(actor.role) || (role === "admin" && actor.role !== "owner")) return "forbidden" as const;
      const stores = await tx.select({ id: marketplaceConnectionsTable.id }).from(marketplaceConnectionsTable)
        .where(eq(marketplaceConnectionsTable.companyId, companyId(req)));
      const values = accessValues(permissions, actor, stores.map(store => String(store.id)));
      if (!values) return "invalid_access" as const;
      const [created] = await tx.insert(companyInvitationsTable).values({
      companyId: companyId(req), email, role, ...values,
      tokenLimit: typeof permissions.tokenLimit === "number" && Number.isInteger(permissions.tokenLimit) && permissions.tokenLimit >= 0 ? permissions.tokenLimit : null,
      tokenHash: hashToken(token), expiresAt, emailAttemptAt: new Date(), createdBy: userId(req),
      }).returning({ id: companyInvitationsTable.id });
      return created;
    });
    if (invitation === "forbidden") { res.status(403).json({ error: "У вас нет права выдать этот доступ." }); return; }
    if (invitation === "invalid_access") { res.status(400).json({ error: "Проверьте магазины и дополнительные права, которые можете выдать." }); return; }
    if (invitation === "member") { res.status(409).json({ error: "Этот человек уже в команде. Его доступ можно посмотреть в списке участников." }); return; }
    if (!invitation) { res.status(409).json({ error: "Действующее приглашение уже есть. Его можно отправить повторно." }); return; }
    const delivery = await deliverInvitation(req, invitation.id, email, token, company?.name ?? "Навигатор продаж");
    res.status(201).json({ id: invitation.id, email, role, expiresAt, ...delivery });
  } catch (error) { next(error); }
});

router.get("/workspace/invitations/:token", async (req, res) => {
  const token = req.params.token;
  if (token.length > 256) { res.status(404).json({ error: "Приглашение недействительно или истекло." }); return; }
  const [invitation] = await db.select({ invitation: companyInvitationsTable, companyName: companiesTable.name })
    .from(companyInvitationsTable).innerJoin(companiesTable, eq(companiesTable.id, companyInvitationsTable.companyId))
    .where(and(eq(companyInvitationsTable.tokenHash, hashToken(token)), gt(companyInvitationsTable.expiresAt, new Date()), isNull(companyInvitationsTable.acceptedAt), isNull(companyInvitationsTable.revokedAt))).limit(1);
  if (!invitation || normalizeEmail(invitation.invitation.email) !== normalizeEmail(req.userEmail ?? "")) {
    res.status(404).json({ error: "Приглашение недействительно, истекло или отправлено на другой email." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.json(await invitationAccess(invitation));
});

async function invitationAccess({ invitation, companyName }: {
  invitation: typeof companyInvitationsTable.$inferSelect; companyName: string;
}) {
  const { companyId, email, role, sections, storeAccess, canSeeFinance, canEditCogs, canApprovePrices, canIssueTasks } = invitation;
  const stores = storeAccess === "all" ? [] : (await companyStores(companyId)).filter(store => storeAccess.includes(String(store.id)));
  return { companyName, email, role, sections, storeAccess, stores, canSeeFinance, canEditCogs, canApprovePrices, canIssueTasks };
}

router.get("/workspace/invitation-inbox/:id/access", async (req, res, next) => {
  try {
    const id = String(req.params.id);
    if (!invitationId(id)) { res.sendStatus(404); return; }
    const [invitation] = await db.select({ invitation: companyInvitationsTable, companyName: companiesTable.name })
      .from(companyInvitationsTable).innerJoin(companiesTable, eq(companiesTable.id, companyInvitationsTable.companyId))
      .where(and(eq(companyInvitationsTable.id, id), eq(companyInvitationsTable.email, normalizeEmail(req.userEmail ?? "")),
        gt(companyInvitationsTable.expiresAt, new Date()), isNull(companyInvitationsTable.acceptedAt), isNull(companyInvitationsTable.revokedAt)));
    if (!invitation) { res.status(404).json({ error: "Приглашение больше недоступно." }); return; }
    res.setHeader("Cache-Control", "private, no-store");
    res.json(await invitationAccess(invitation));
  } catch (error) { next(error); }
});

async function acceptWorkspaceInvitation(req: import("express").Request, res: import("express").Response,
  next: import("express").NextFunction, byId: boolean) {
  try {
    const key = byId ? String(req.params.id) : String(req.params.token);
    const email = normalizeEmail(req.userEmail ?? "");
    if (key.length > 256 || !email || (byId && !invitationId(key))) { res.status(404).json({ error: "Приглашение недействительно." }); return; }
    await db.transaction(async (tx) => {
      const [verified] = await tx.select({ id: usersTable.id }).from(usersTable)
        .where(and(eq(usersTable.id, userId(req)), eq(usersTable.email, email), isNotNull(usersTable.emailVerifiedAt))).limit(1);
      if (!verified) throw new Error("INVITATION_INVALID");
      const [invitation] = await tx.select().from(companyInvitationsTable).where(and(
        byId ? eq(companyInvitationsTable.id, key) : eq(companyInvitationsTable.tokenHash, hashToken(key)),
        eq(companyInvitationsTable.email, email), isNull(companyInvitationsTable.revokedAt),
      )).for("update").limit(1);
      if (!invitation || (!invitation.acceptedAt && invitation.expiresAt <= new Date())) throw new Error("INVITATION_INVALID");
      if (!invitation.acceptedAt) {
        await tx.insert(companyMembershipsTable).values({
        companyId: invitation.companyId, userId: userId(req), role: invitation.role,
        sections: invitation.sections, storeAccess: invitation.storeAccess,
        canSeeFinance: invitation.canSeeFinance, canEditCogs: invitation.canEditCogs,
        canApprovePrices: invitation.canApprovePrices, canIssueTasks: invitation.canIssueTasks,
        tokenLimit: invitation.tokenLimit,
        }).onConflictDoNothing();
        await tx.update(companyInvitationsTable).set({ acceptedAt: new Date() }).where(eq(companyInvitationsTable.id, invitation.id));
      }
      const [membership] = await tx.select({ id: companyMembershipsTable.id }).from(companyMembershipsTable)
        .where(and(eq(companyMembershipsTable.companyId, invitation.companyId), eq(companyMembershipsTable.userId, userId(req)))).limit(1);
      if (!membership) throw new Error("INVITATION_INVALID");
      if (req.sessionId) await tx.update(sessionsTable).set({ activeCompanyId: invitation.companyId }).where(eq(sessionsTable.id, req.sessionId));
    });
    res.json({ accepted: true });
  } catch (error) {
    if (error instanceof Error && error.message === "INVITATION_INVALID") { res.status(404).json({ error: "Приглашение недействительно, истекло или отправлено на другой email." }); return; }
    next(error);
  }
}
router.post("/workspace/invitations/:token/accept", requireSameOrigin, (req, res, next) => acceptWorkspaceInvitation(req, res, next, false));
router.post("/workspace/invitation-inbox/:id/accept", requireSameOrigin, (req, res, next) => acceptWorkspaceInvitation(req, res, next, true));

router.post("/workspace/invitations/:id/resend", requireSameOrigin, async (req, res, next) => {
  try {
    if (!isAdmin(req)) { res.sendStatus(403); return; }
    const id = String(req.params.id);
    if (!invitationId(id)) { res.sendStatus(404); return; }
    const token = createOpaqueToken();
    const expiresAt = new Date(Date.now() + INVITATION_TTL);
    const scope = and(eq(companyInvitationsTable.id, id), eq(companyInvitationsTable.companyId, companyId(req)),
      isNull(companyInvitationsTable.revokedAt), isNull(companyInvitationsTable.acceptedAt),
      req.companyRole === "owner" ? undefined : sql`${companyInvitationsTable.role} <> 'admin'`);
    const invitation = await db.transaction(async tx => {
      const [original] = await tx.select({ email: companyInvitationsTable.email }).from(companyInvitationsTable).where(scope);
      if (!original) return null;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${companyId(req) + ':' + original.email}))`);
      const [current] = await tx.select({ attempted: companyInvitationsTable.emailAttemptAt, sent: companyInvitationsTable.emailSentAt })
        .from(companyInvitationsTable).where(scope).for("update");
      if (!current) return null;
      const startedAt = new Date();
      const previousAttempt = Math.max(current.attempted?.getTime() ?? 0, current.sent?.getTime() ?? 0);
      if (previousAttempt > startedAt.getTime() - INVITATION_RETRY_DELAY) return "recent" as const;
      const [newer] = await tx.select({ id: companyInvitationsTable.id }).from(companyInvitationsTable)
        .where(and(eq(companyInvitationsTable.companyId, companyId(req)), eq(companyInvitationsTable.email, original.email),
          sql`${companyInvitationsTable.id} <> ${id}`, isNull(companyInvitationsTable.acceptedAt),
          isNull(companyInvitationsTable.revokedAt), gt(companyInvitationsTable.expiresAt, new Date()))).limit(1);
      if (newer) return "pending" as const;
      const [updated] = await tx.update(companyInvitationsTable).set({ tokenHash: hashToken(token), expiresAt, emailSentAt: null, emailAttemptAt: startedAt })
        .where(scope).returning({ id: companyInvitationsTable.id, email: companyInvitationsTable.email });
      return updated;
    });
    if (invitation === "pending") { res.status(409).json({ error: "Для этого адреса уже есть более новое действующее приглашение." }); return; }
    if (invitation === "recent") {
      res.status(409).json({ error: "Приглашение уже передаётся или недавно передано почте. Повторите через минуту, если письмо не появилось." }); return;
    }
    if (!invitation) { res.status(404).json({ error: "Приглашение недоступно для повторной отправки." }); return; }
    const [company] = await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId(req)));
    const delivery = await deliverInvitation(req, invitation.id, invitation.email, token, company?.name ?? "Навигатор продаж");
    res.json({ ...invitation, ...delivery });
  } catch (error) { next(error); }
});

router.delete("/workspace/invitations/:id", async (req, res, next) => {
  try {
    if (!isAdmin(req)) { res.status(403).json({ error: "Недостаточно прав." }); return; }
    const [revoked] = await db.update(companyInvitationsTable).set({ revokedAt: new Date() }).where(and(
      eq(companyInvitationsTable.id, req.params.id), eq(companyInvitationsTable.companyId, companyId(req)),
      isNull(companyInvitationsTable.acceptedAt), isNull(companyInvitationsTable.revokedAt),
    )).returning({ id: companyInvitationsTable.id });
    if (!revoked) { res.status(404).json({ error: "Приглашение не найдено." }); return; }
    res.sendStatus(204);
  } catch (error) { next(error); }
});

router.delete("/workspace/members/:userId", requireSameOrigin, async (req, res, next) => {
  try {
    if (!isAdmin(req)) { res.status(403).json({ error: "Недостаточно прав." }); return; }
    const targetId = String(req.params.userId);
    if (targetId === userId(req)) { res.status(400).json({ error: "Нельзя удалить себя из активной компании." }); return; }
    if (!invitationId(targetId)) { res.sendStatus(404); return; }
    const removed = await db.transaction(async tx => {
      const people = await tx.select().from(companyMembershipsTable)
        .where(and(eq(companyMembershipsTable.companyId, companyId(req)), inArray(companyMembershipsTable.userId, [userId(req), targetId])))
        .orderBy(companyMembershipsTable.userId).for("update");
      const actor = people.find(person => person.userId === userId(req));
      const target = people.find(person => person.userId === targetId);
      if (!actor || !target || !canChangeAccess(actor, target)) return false;
      await tx.delete(companyMembershipsTable).where(eq(companyMembershipsTable.id, target.id));
      return true;
    });
    if (!removed) { res.status(403).json({ error: "У вас нет права удалить этого участника." }); return; }
    res.sendStatus(204);
  } catch (error) { next(error); }
});

export default router;
