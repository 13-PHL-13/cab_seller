import { and, eq, gt, isNull } from "drizzle-orm";
import { Router, type IRouter } from "express";
import { db, pool, companiesTable, companyInvitationsTable, companyMembershipsTable, emailVerificationTokensTable, passwordResetTokensTable, sessionsTable, usersTable } from "@workspace/db";
import { clearSessionCookie, createOpaqueToken, hashPassword, hashToken, normalizeEmail, readSessionCookie, sessionCookie, sessionExpiry, verifyPassword } from "../lib/auth";
import { sendPasswordResetEmail, sendVerificationEmail } from "../lib/mailer";
import { requireUser } from "../middlewares/requireUser";
import { recordSignupSubmission } from "../lib/support-store";

const router: IRouter = Router();
const profileLimits = { name: 120, email: 254, company: 160, inn: 20 };
type Profile = Record<keyof typeof profileLimits, string>;

router.get("/auth/seller-profile", requireUser, async (req, res) => {
  const { rows } = await pool.query<{ profile: Profile }>("SELECT profile FROM seller_profiles WHERE user_id=$1", [req.userId]);
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ profile: rows[0]?.profile ?? null });
});

router.put("/auth/seller-profile", requireUser, requireSameOrigin, async (req, res) => {
  const input = req.body?.profile as Partial<Profile> | undefined;
  const fields = Object.keys(profileLimits) as (keyof Profile)[];
  if (!input || fields.some(field => typeof input[field] !== "string" || input[field]!.trim().length > profileLimits[field])) {
    res.status(400).json({ error: "Проверьте длину полей профиля." }); return;
  }
  const profile = Object.fromEntries(fields.map(field => [field, input[field]!.trim()])) as Profile;
  if (profile.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) {
    res.status(400).json({ error: "Проверьте контактный адрес для отчётов." }); return;
  }
  if (profile.inn && !/^(?:\d{10}|\d{12})$/.test(profile.inn)) {
    res.status(400).json({ error: "Укажите ИНН из 10 или 12 цифр." }); return;
  }
  await pool.query(`INSERT INTO seller_profiles(user_id,profile) VALUES($1,$2)
    ON CONFLICT(user_id) DO UPDATE SET profile=EXCLUDED.profile,updated_at=now()`, [req.userId, profile]);
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ profile });
});
const attempts = new Map<string, { count: number; resetAt: number }>();
const dummyHash = "scrypt$v1$32768$8$1$MDEyMzQ1Njc4OWFiY2RlZg$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function rateLimit(req: import("express").Request, res: import("express").Response, next: import("express").NextFunction): void {
  const key = `${req.ip ?? "unknown"}:${req.path}`;
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 });
  else if (current.count >= 10) {
    res.status(429).json({ error: "Слишком много попыток. Повторите позже." });
    return;
  } else current.count += 1;
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.resetAt <= now) attempts.delete(k);
  next();
}

export function requireSameOrigin(req: import("express").Request, res: import("express").Response, next: import("express").NextFunction): void {
  const origin = req.get("origin");
  const expected = process.env.APP_ORIGIN;
  if (origin && expected && origin !== expected) {
    res.status(403).json({ error: "Недопустимый источник запроса." });
    return;
  }
  if (process.env.NODE_ENV === "production" && (!origin || !expected)) {
    res.status(403).json({ error: "Не удалось проверить источник запроса." });
    return;
  }
  next();
}

function validEmail(value: string): boolean {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

router.post("/auth/register", rateLimit, requireSameOrigin, async (req, res, next) => {
  res.once("finish", () => {
    void recordSignupSubmission(res.statusCode).catch(() => req.log?.warn("Could not record signup outcome"));
  });
  try {
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!validEmail(email) || password.length < 12 || password.length > 128) {
      res.status(400).json({ error: "Укажите корректный email и пароль длиной от 12 до 128 символов." });
      return;
    }
    const passwordHash = await hashPassword(password);
    const existing = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.email, email)).limit(1);
    if (existing.length) {
      res.status(202).json({ message: "Если адрес доступен для регистрации, письмо отправлено. Если у вас уже есть аккаунт, войдите или восстановите пароль." });
      return;
    }
    const token = createOpaqueToken();
    const user = await db.transaction(async (tx) => {
      const [createdUser] = await tx.insert(usersTable).values({ email, passwordHash, status: "active" }).returning({ id: usersTable.id });
      const [company] = await tx.insert(companiesTable).values({
        ownerUserId: createdUser.id,
        name: `${email.split("@")[0] || "Моя компания"}`,
      }).returning({ id: companiesTable.id });
      await tx.insert(companyMembershipsTable).values({ companyId: company.id, userId: createdUser.id, role: "owner" });
      await tx.insert(emailVerificationTokensTable).values({
        userId: createdUser.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 30 * 60_000),
      });
      return createdUser;
    });
    try {
      await sendVerificationEmail(email, token);
    } catch (mailError) {
      await db.delete(usersTable).where(eq(usersTable.id, user.id));
      req.log.error({ err: mailError }, "Verification email delivery failed");
      res.status(503).json({ error: "Не удалось отправить письмо. Проверьте настройки почты и попробуйте снова." });
      return;
    }
    res.status(202).json({ message: "Если адрес доступен для регистрации, письмо отправлено. Если у вас уже есть аккаунт, войдите или восстановите пароль." });
  } catch (error) {
    next(error);
  }
});

router.post("/auth/invitation-preview", rateLimit, requireSameOrigin, async (req, res, next) => {
  try {
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    if (!token || token.length > 256) { res.sendStatus(404); return; }
    const [invitation] = await db.select({ companyName: companiesTable.name }).from(companyInvitationsTable)
      .innerJoin(companiesTable, eq(companyInvitationsTable.companyId, companiesTable.id))
      .where(and(eq(companyInvitationsTable.tokenHash, hashToken(token)), gt(companyInvitationsTable.expiresAt, new Date()),
        isNull(companyInvitationsTable.acceptedAt), isNull(companyInvitationsTable.revokedAt))).limit(1);
    if (!invitation) { res.sendStatus(404); return; }
    res.setHeader("Cache-Control", "private, no-store");
    res.json(invitation);
  } catch (error) { next(error); }
});

router.post("/auth/resend-verification", rateLimit, requireSameOrigin, async (req, res, next) => {
  try {
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!validEmail(email) || password.length < 12 || password.length > 128) {
      res.status(400).json({ error: "Укажите электронную почту и пароль от 12 до 128 символов." });
      return;
    }
    const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
    const matches = await verifyPassword(password, user?.passwordHash ?? dummyHash).catch(() => false);
    if (user && !user.emailVerifiedAt && matches && user.status === "active") {
      const token = createOpaqueToken();
      const tokenHash = hashToken(token);
      const sent = await db.transaction(async tx => {
        const [current] = await tx.select().from(usersTable).where(eq(usersTable.id, user.id)).for("update");
        if (current?.emailVerifiedAt || current?.status !== "active" || current.passwordHash !== user.passwordHash) return false;
        const [recent] = await tx.select({ id: emailVerificationTokensTable.id }).from(emailVerificationTokensTable)
          .where(and(eq(emailVerificationTokensTable.userId, user.id), gt(emailVerificationTokensTable.createdAt, new Date(Date.now() - 60_000)))).limit(1);
        if (recent) return false;
        await tx.insert(emailVerificationTokensTable).values({ userId: user.id, tokenHash, expiresAt: new Date(Date.now() + 30 * 60_000) });
        return true;
      });
      if (sent) {
        void sendVerificationEmail(email, token).catch(async () => {
          req.log.warn("Verification email resend failed");
          await db.delete(emailVerificationTokensTable).where(eq(emailVerificationTokensTable.tokenHash, tokenHash));
        }).catch(() => req.log.warn("Could not remove undelivered verification token"));
      }
    }
    res.status(202).json({ message: "Если данные верны и почта ещё не подтверждена, письмо придёт в течение нескольких минут. Проверьте папку «Спам»." });
  } catch (error) {
    next(error);
  }
});

router.post("/auth/verify-email", rateLimit, requireSameOrigin, async (req, res, next) => {
  try {
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    if (!token || token.length > 256) {
      res.status(400).json({ error: "Ссылка подтверждения недействительна или устарела." });
      return;
    }
    const [record] = await db.select().from(emailVerificationTokensTable).where(
      and(eq(emailVerificationTokensTable.tokenHash, hashToken(token)), gt(emailVerificationTokensTable.expiresAt, new Date()), isNull(emailVerificationTokensTable.usedAt)),
    ).limit(1);
    if (!record) {
      res.status(400).json({ error: "Ссылка подтверждения недействительна или устарела." });
      return;
    }
    await db.transaction(async (tx) => {
      const consumed = await tx.update(emailVerificationTokensTable)
        .set({ usedAt: new Date() })
        .where(and(eq(emailVerificationTokensTable.id, record.id), isNull(emailVerificationTokensTable.usedAt), gt(emailVerificationTokensTable.expiresAt, new Date())))
        .returning({ id: emailVerificationTokensTable.id });
      if (!consumed.length) throw new Error("Verification token was already consumed.");
      await tx.update(usersTable).set({ emailVerifiedAt: new Date() }).where(eq(usersTable.id, record.userId));
      await tx.update(emailVerificationTokensTable).set({ usedAt: new Date() }).where(eq(emailVerificationTokensTable.userId, record.userId));
    });
    res.json({ message: "Email подтверждён. Теперь можно войти." });
  } catch (error) {
    next(error);
  }
});

router.post("/auth/login", rateLimit, requireSameOrigin, async (req, res, next) => {
  try {
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
    const matches = await verifyPassword(password, user?.passwordHash ?? dummyHash).catch(() => false);
    if (!user || !matches || user.status !== "active") {
      res.status(401).json({ error: "Неверный email или пароль. Если вы только зарегистрировались, подтвердите адрес по ссылке из письма." });
      return;
    }
    if (!user.emailVerifiedAt) {
      res.status(401).json({ error: "Неверный email или пароль. Если вы только зарегистрировались, подтвердите адрес по ссылке из письма." });
      return;
    }
    const token = createOpaqueToken();
    const expiresAt = sessionExpiry();
    const [membership] = await db.select({ companyId: companyMembershipsTable.companyId }).from(companyMembershipsTable)
      .where(eq(companyMembershipsTable.userId, user.id)).orderBy(companyMembershipsTable.createdAt).limit(1);
    await db.insert(sessionsTable).values({ userId: user.id, activeCompanyId: membership?.companyId, tokenHash: hashToken(token), expiresAt });
    await db.update(usersTable).set({ lastLoginAt: new Date() }).where(eq(usersTable.id, user.id));
    res.setHeader("Set-Cookie", sessionCookie(token, Math.floor((expiresAt.getTime() - Date.now()) / 1000)));
    res.json({ user: { id: user.id, email: user.email } });
  } catch (error) {
    next(error);
  }
});


router.post("/auth/forgot-password", rateLimit, requireSameOrigin, async (req, res, next) => {
  try {
    const email = typeof req.body?.email === "string" ? normalizeEmail(req.body.email) : "";
    if (validEmail(email)) {
      const [user] = await db.select({ id: usersTable.id, email: usersTable.email })
        .from(usersTable).where(eq(usersTable.email, email)).limit(1);
      if (user && user.email) {
        await db.update(passwordResetTokensTable).set({ usedAt: new Date() }).where(and(eq(passwordResetTokensTable.userId, user.id), isNull(passwordResetTokensTable.usedAt)));
        const token = createOpaqueToken();
        await db.insert(passwordResetTokensTable).values({
          userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 30 * 60_000),
        });
        void sendPasswordResetEmail(user.email, token).catch((mailError) => {
          req.log.error({ err: mailError }, "Password reset email delivery failed");
        });
      }
    }
    res.json({ message: "Если аккаунт с таким адресом существует, мы отправили инструкцию по восстановлению пароля." });
  } catch (error) {
    next(error);
  }
});

router.post("/auth/reset-password", rateLimit, requireSameOrigin, async (req, res, next) => {
  try {
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!token || token.length > 256 || password.length < 12 || password.length > 128) {
      res.status(400).json({ error: "Ссылка недействительна или пароль не соответствует требованиям." });
      return;
    }
    const [record] = await db.select().from(passwordResetTokensTable).where(
      and(eq(passwordResetTokensTable.tokenHash, hashToken(token)), gt(passwordResetTokensTable.expiresAt, new Date()), isNull(passwordResetTokensTable.usedAt)),
    ).limit(1);
    if (!record) {
      res.status(400).json({ error: "Ссылка недействительна или устарела. Запросите восстановление повторно." });
      return;
    }
    const passwordHash = await hashPassword(password);
    await db.transaction(async (tx) => {
      const consumed = await tx.update(passwordResetTokensTable)
        .set({ usedAt: new Date() })
        .where(and(eq(passwordResetTokensTable.id, record.id), isNull(passwordResetTokensTable.usedAt), gt(passwordResetTokensTable.expiresAt, new Date())))
        .returning({ id: passwordResetTokensTable.id });
      if (!consumed.length) throw new Error("Password reset token was already consumed.");
      await tx.update(usersTable).set({ passwordHash, updatedAt: new Date() }).where(eq(usersTable.id, record.userId));
      await tx.update(passwordResetTokensTable).set({ usedAt: new Date() }).where(eq(passwordResetTokensTable.userId, record.userId));
      await tx.delete(sessionsTable).where(eq(sessionsTable.userId, record.userId));
    });
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.json({ message: "Пароль изменён. Теперь войдите с новым паролем." });
  } catch (error) {
    next(error);
  }
});

router.get("/auth/me", requireUser, (req, res) => {
  res.json({ user: { id: req.userId, email: req.userEmail } });
});

router.post("/auth/logout", requireSameOrigin, async (req, res, next) => {
  try {
    const token = readSessionCookie(req.headers.cookie);
    if (token) await db.delete(sessionsTable).where(eq(sessionsTable.tokenHash, hashToken(token)));
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.sendStatus(204);
  } catch (error) {
    next(error);
  }
});

router.post("/auth/logout-all", requireUser, requireSameOrigin, async (req, res, next) => {
  try {
    await db.delete(sessionsTable).where(eq(sessionsTable.userId, req.userId!));
    res.setHeader("Set-Cookie", clearSessionCookie());
    res.sendStatus(204);
  } catch (error) {
    next(error);
  }
});

export default router;
