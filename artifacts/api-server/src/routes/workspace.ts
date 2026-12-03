import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import { Router, type IRouter } from "express";
import {
  db, companiesTable, companyInvitationsTable, companyMembershipsTable,
  sessionsTable, usersTable,
} from "@workspace/db";
import { createOpaqueToken, hashToken, normalizeEmail } from "../lib/auth";
import { sendCompanyInvitationEmail } from "../lib/mailer";
import { requireUser } from "../middlewares/requireUser";
import { requireSameOrigin } from "./auth";

const router: IRouter = Router();
router.use("/workspace", requireUser);
const SECTION_IDS = new Set(["dashboard", "marketplaces", "funnel", "analytics", "finance", "products", "tasks", "settings", "inbox", "inventory", "quality", "events"]);
const INVITATION_TTL = 7 * 24 * 60 * 60_000;
const invitationId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

function userId(req: import("express").Request): string { return req.userId!; }
function companyId(req: import("express").Request): string { return req.companyId!; }
function isAdmin(req: import("express").Request): boolean { return req.companyRole === "owner" || req.companyRole === "admin"; }

router.get("/workspace", async (req, res, next) => {
  try {
    const rows = await db.select({ company: companiesTable, role: companyMembershipsTable.role })
      .from(companyMembershipsTable).innerJoin(companiesTable, eq(companiesTable.id, companyMembershipsTable.companyId))
      .where(eq(companyMembershipsTable.userId, userId(req))).orderBy(companiesTable.createdAt);
    const members = await db.select({
      userId: companyMembershipsTable.userId, email: usersTable.email, role: companyMembershipsTable.role,
      sections: companyMembershipsTable.sections, storeAccess: companyMembershipsTable.storeAccess,
      canSeeFinance: companyMembershipsTable.canSeeFinance, canEditCogs: companyMembershipsTable.canEditCogs,
      canApprovePrices: companyMembershipsTable.canApprovePrices, canIssueTasks: companyMembershipsTable.canIssueTasks,
      tokenLimit: companyMembershipsTable.tokenLimit, createdAt: companyMembershipsTable.createdAt,
    }).from(companyMembershipsTable).innerJoin(usersTable, eq(usersTable.id, companyMembershipsTable.userId))
      .where(eq(companyMembershipsTable.companyId, companyId(req))).orderBy(desc(companyMembershipsTable.createdAt));
    const invitations = isAdmin(req) ? await db.select({
      id: companyInvitationsTable.id, email: companyInvitationsTable.email, role: companyInvitationsTable.role,
      sections: companyInvitationsTable.sections, storeAccess: companyInvitationsTable.storeAccess,
      expiresAt: companyInvitationsTable.expiresAt, createdAt: companyInvitationsTable.createdAt,
      acceptedAt: companyInvitationsTable.acceptedAt, revokedAt: companyInvitationsTable.revokedAt, emailSentAt: companyInvitationsTable.emailSentAt,
    }).from(companyInvitationsTable).where(and(
      eq(companyInvitationsTable.companyId, companyId(req)),
    )).orderBy(desc(companyInvitationsTable.createdAt)).limit(100) : [];
    res.json({
      companies: rows.map(({ company, role }) => ({ id: company.id, name: company.name, role })),
      activeCompanyId: companyId(req), currentUserId: userId(req), role: req.companyRole, members, invitations,
    });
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
    const permissions = req.body?.permissions && typeof req.body.permissions === "object" ? req.body.permissions as Record<string, unknown> : {};
    const requestedSections = Array.isArray(permissions.sections) ? permissions.sections.filter((v): v is string => typeof v === "string" && SECTION_IDS.has(v)) : ["dashboard", "marketplaces", "funnel", "analytics", "products"];
    const can = (key: string, ownerDefault = false) => req.companyRole === "owner" ? (typeof permissions[key] === "boolean" ? permissions[key] : ownerDefault) : Boolean(req.companyPermissions?.[key as keyof typeof req.companyPermissions] && permissions[key]);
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
      const [created] = await tx.insert(companyInvitationsTable).values({
      companyId: companyId(req), email, role, sections: requestedSections,
      storeAccess: Array.isArray(permissions.storeAccess) ? permissions.storeAccess.filter((v): v is string => typeof v === "string") : "all",
      canSeeFinance: can("canSeeFinance"), canEditCogs: can("canEditCogs"),
      canApprovePrices: can("canApprovePrices"), canIssueTasks: can("canIssueTasks"),
      tokenLimit: typeof permissions.tokenLimit === "number" && Number.isInteger(permissions.tokenLimit) && permissions.tokenLimit >= 0 ? permissions.tokenLimit : null,
      tokenHash: hashToken(token), expiresAt, createdBy: userId(req),
      }).returning({ id: companyInvitationsTable.id });
      return created;
    });
    if (invitation === "member") { res.status(409).json({ error: "Этот человек уже в команде. Его доступ можно посмотреть в списке участников." }); return; }
    if (!invitation) { res.status(409).json({ error: "Действующее приглашение уже есть. Его можно отправить повторно." }); return; }
    const link = `${(process.env.APP_ORIGIN ?? "").replace(/\/$/, "")}/invitations/accept?token=${encodeURIComponent(token)}`;
    let emailSent = false;
    try {
      await sendCompanyInvitationEmail(email, token, company?.name ?? "Навигатор продаж");
      emailSent = true;
      await db.update(companyInvitationsTable).set({ emailSentAt: new Date() }).where(and(eq(companyInvitationsTable.id, invitation.id), eq(companyInvitationsTable.tokenHash, hashToken(token))));
    }
    catch (error) {
      req.log.error({ err: error }, "Company invitation email delivery failed");
    }
    res.status(201).json({ id: invitation.id, email, role, expiresAt, link, emailSent });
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
  res.json({ companyName: invitation.companyName, email: invitation.invitation.email, role: invitation.invitation.role });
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
      const [newer] = await tx.select({ id: companyInvitationsTable.id }).from(companyInvitationsTable)
        .where(and(eq(companyInvitationsTable.companyId, companyId(req)), eq(companyInvitationsTable.email, original.email),
          sql`${companyInvitationsTable.id} <> ${id}`, isNull(companyInvitationsTable.acceptedAt),
          isNull(companyInvitationsTable.revokedAt), gt(companyInvitationsTable.expiresAt, new Date()))).limit(1);
      if (newer) return "pending" as const;
      const [updated] = await tx.update(companyInvitationsTable).set({ tokenHash: hashToken(token), expiresAt, emailSentAt: null })
        .where(scope).returning({ id: companyInvitationsTable.id, email: companyInvitationsTable.email });
      return updated;
    });
    if (invitation === "pending") { res.status(409).json({ error: "Для этого адреса уже есть более новое действующее приглашение." }); return; }
    if (!invitation) { res.status(404).json({ error: "Приглашение недоступно для повторной отправки." }); return; }
    const [company] = await db.select({ name: companiesTable.name }).from(companiesTable).where(eq(companiesTable.id, companyId(req)));
    const link = `${(process.env.APP_ORIGIN ?? "").replace(/\/$/, "")}/invitations/accept?token=${encodeURIComponent(token)}`;
    let emailSent = false;
    try {
      await sendCompanyInvitationEmail(invitation.email, token, company?.name ?? "Навигатор продаж");
      emailSent = true;
      await db.update(companyInvitationsTable).set({ emailSentAt: new Date() })
        .where(and(eq(companyInvitationsTable.id, invitation.id), eq(companyInvitationsTable.tokenHash, hashToken(token))));
    } catch (error) { req.log.error({ err: error }, "Company invitation email delivery failed"); }
    res.json({ ...invitation, link, emailSent });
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

router.delete("/workspace/members/:userId", async (req, res, next) => {
  try {
    if (!isAdmin(req)) { res.status(403).json({ error: "Недостаточно прав." }); return; }
    if (req.params.userId === userId(req)) { res.status(400).json({ error: "Нельзя удалить себя из активной компании." }); return; }
    const [target] = await db.select({ role: companyMembershipsTable.role }).from(companyMembershipsTable).where(and(
      eq(companyMembershipsTable.companyId, companyId(req)), eq(companyMembershipsTable.userId, req.params.userId),
    )).limit(1);
    if (!target || target.role === "owner" || (target.role === "admin" && req.companyRole !== "owner")) { res.status(404).json({ error: "Участник не найден или недостаточно прав." }); return; }
    await db.delete(companyMembershipsTable).where(and(eq(companyMembershipsTable.companyId, companyId(req)), eq(companyMembershipsTable.userId, req.params.userId)));
    res.sendStatus(204);
  } catch (error) { next(error); }
});

export default router;
