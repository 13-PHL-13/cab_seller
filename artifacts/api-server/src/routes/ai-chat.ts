import { and, desc, eq, sql } from 'drizzle-orm';
import { Router, type Request } from 'express';
import { aiConversationsTable, aiMessagesTable, companyMembershipsTable, db, marketplaceConnectionsTable } from '@workspace/db';
import { canReadAiAnalytics, conversationAccess, parseAiChatAccess } from '../lib/ai-chat-access.ts';
import { decryptCredentials } from '../lib/marketplace-credentials.ts';
import { requireCompanySection } from '../middlewares/requireCompanyAccess.ts';

export const AI_CONNECTION_ID = 'ai-assistant';
export type AiAssistantCredentials = { baseUrl: string; apiKey: string; model: string };
type AiMessage = { role: 'user' | 'assistant'; content: string };
type Conversation = typeof aiConversationsTable.$inferSelect;
type Complete = (config: AiAssistantCredentials, messages: AiMessage[], context: string) => Promise<string>;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const unavailable = 'Доступ к аналитике этого чата изменился. Можно открыть новый чат.';

const ownConversations = (req: Request) => and(
  eq(aiConversationsTable.companyId, req.companyId!),
  eq(aiConversationsTable.createdBy, req.userId!),
);
const conversationById = (req: Request, id: string) =>
  and(ownConversations(req), eq(aiConversationsTable.id, id));

function mayRead(req: Request, row: Pick<Conversation, 'context' | 'contextAccess'>) {
  return canReadAiAnalytics(req.companyPermissions, conversationAccess(row.contextAccess, row.context));
}

export function createAiChatRouter(complete: Complete) {
  const router = Router();
  router.use(requireCompanySection('dashboard'), (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/list', async (req, res) => {
    const rows = await db.select({
      id: aiConversationsTable.id, title: aiConversationsTable.title, archived: aiConversationsTable.archived,
      context: aiConversationsTable.context, contextAccess: aiConversationsTable.contextAccess, updatedAt: aiConversationsTable.updatedAt,
    }).from(aiConversationsTable).where(ownConversations(req)).orderBy(desc(aiConversationsTable.updatedAt));
    res.json({ chats: rows.map(({ contextAccess, ...chat }) =>
      mayRead(req, { ...chat, contextAccess }) ? chat
        : { ...chat, title: 'Чат с ограниченным доступом', context: '{}', contextUnavailable: true }) });
  });

  router.patch('/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!uuid.test(id)) { res.status(404).json({ error: 'Чат не найден.' }); return; }
    const update: Partial<typeof aiConversationsTable.$inferInsert> = { updatedAt: new Date() };
    if (typeof req.body?.title === 'string' && req.body.title.trim()) update.title = req.body.title.trim().slice(0, 120);
    if (typeof req.body?.archived === 'boolean') update.archived = req.body.archived;
    const [chat] = await db.update(aiConversationsTable).set(update).where(conversationById(req, id))
      .returning({ id: aiConversationsTable.id });
    res.status(chat ? 200 : 404).json(chat ?? { error: 'Чат не найден.' });
  });

  router.get('/', async (req, res) => {
    const requestedId = req.query.id;
    if (requestedId !== undefined && (typeof requestedId !== 'string' || !uuid.test(requestedId))) {
      res.status(404).json({ error: 'Чат не найден.' }); return;
    }
    const result = await db.transaction(async tx => {
      const [chat] = await tx.select().from(aiConversationsTable).where(and(
        ownConversations(req), typeof requestedId === 'string'
          ? eq(aiConversationsTable.id, requestedId) : eq(aiConversationsTable.archived, false),
      )).orderBy(desc(aiConversationsTable.updatedAt)).limit(1);
      if (!chat) return null;
      if (!mayRead(req, chat)) return 'denied';
      const messages = await tx.select().from(aiMessagesTable).where(eq(aiMessagesTable.conversationId, chat.id))
        .orderBy(aiMessagesTable.createdAt).limit(100);
      return { conversationId: chat.id, title: chat.title, context: chat.context, messages };
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
    if (result === 'denied' && requestedId) { res.status(403).json({ error: unavailable }); return; }
    res.json(typeof result === 'object' && result ? result : { conversationId: null, messages: [] });
  });

  router.post('/new', async (req, res) => {
    const context: unknown = req.body?.context ?? '{}';
    const scope = typeof context === 'string' ? parseAiChatAccess(context) : null;
    if (typeof context !== 'string' || !scope) {
      res.status(400).json({ error: 'Передан некорректный контекст чата.' }); return;
    }
    if (!canReadAiAnalytics(req.companyPermissions, scope)) { res.status(403).json({ error: unavailable }); return; }
    const [chat] = await db.insert(aiConversationsTable).values({
      companyId: req.companyId!, createdBy: req.userId!, context, contextAccess: scope,
      title: typeof req.body?.title === 'string' && req.body.title.trim() ? req.body.title.trim().slice(0, 120) : 'Новый диалог',
    }).returning({ id: aiConversationsTable.id });
    res.status(201).json({ conversationId: chat.id });
  });

  router.post('/', async (req, res) => {
    const { messages: input, context, conversationId: id } = req.body ?? {};
    const scope = typeof context === 'string' ? parseAiChatAccess(context) : null;
    if (typeof context !== 'string' || !scope || !Array.isArray(input)) {
      res.status(400).json({ error: 'Передан некорректный контекст чата.' }); return;
    }
    if (!canReadAiAnalytics(req.companyPermissions, scope)) { res.status(403).json({ error: unavailable }); return; }
    if (id !== undefined) {
      if (typeof id !== 'string' || !uuid.test(id)) { res.status(404).json({ error: 'Чат не найден.' }); return; }
      const [chat] = await db.select().from(aiConversationsTable).where(conversationById(req, id)).limit(1);
      if (!chat || chat.archived) { res.status(404).json({ error: 'Активный чат не найден.' }); return; }
      if (!mayRead(req, chat)) { res.status(403).json({ error: unavailable }); return; }
    }

    const messages: AiMessage[] = input.slice(-10).flatMap(item => {
      if (!item || typeof item !== 'object' || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string') return [];
      const content = item.content.trim().slice(0, 2000);
      return content ? [{ role: item.role, content }] : [];
    });
    const question = messages.at(-1);
    if (question?.role !== 'user') { res.status(400).json({ error: 'Введите вопрос для ИИ-помощника.' }); return; }

    const [row] = await db.select({ credentials: marketplaceConnectionsTable.credentialsCiphertext })
      .from(marketplaceConnectionsTable).where(and(
        eq(marketplaceConnectionsTable.companyId, req.companyId!),
        eq(marketplaceConnectionsTable.marketplace, AI_CONNECTION_ID),
      )).limit(1);
    if (!row) {
      res.status(409).json({ error: 'ИИ-помощник не подключён. Настройте провайдера в разделе «Подключения API → ИИ-помощник».' }); return;
    }
    const credentials = decryptCredentials<AiAssistantCredentials>(row.credentials);
    let answer: string;
    try { answer = await complete(credentials, messages, context); }
    catch (error) {
      req.log?.warn({ providerHost: new URL(credentials.baseUrl).host }, 'AI provider request failed');
      res.status(502).json({ error: error instanceof Error ? error.message : 'Не удалось получить ответ ИИ.' }); return;
    }

    const conversationId = await db.transaction(async tx => {
      const [currentMember] = await tx.select().from(companyMembershipsTable).where(and(
        eq(companyMembershipsTable.companyId, req.companyId!), eq(companyMembershipsTable.userId, req.userId!),
      )).limit(1);
      const title = question.content.slice(0, 120);
      let savedId: string;
      if (id) {
        const [chat] = await tx.select().from(aiConversationsTable).where(conversationById(req, id)).for('update');
        if (!chat || chat.archived) return null;
        const access = conversationAccess(conversationAccess(chat.contextAccess, chat.context), context);
        if (!canReadAiAnalytics(currentMember, access)) return null;
        await tx.update(aiConversationsTable).set({
          context, contextAccess: access,
          title: sql`CASE WHEN ${aiConversationsTable.title} = 'Новый диалог' THEN ${title} ELSE ${aiConversationsTable.title} END`,
          updatedAt: new Date(),
        }).where(conversationById(req, chat.id));
        savedId = chat.id;
      } else {
        if (!canReadAiAnalytics(currentMember, scope)) return null;
        const [chat] = await tx.insert(aiConversationsTable).values({
          companyId: req.companyId!, createdBy: req.userId!, title, context, contextAccess: scope,
        }).returning({ id: aiConversationsTable.id });
        savedId = chat.id;
      }
      await tx.insert(aiMessagesTable).values([
        { conversationId: savedId, role: 'user', content: question.content },
        { conversationId: savedId, role: 'assistant', content: answer },
      ]);
      return savedId;
    });
    if (!conversationId) { res.status(403).json({ error: unavailable }); return; }
    res.json({ answer, conversationId });
  });
  return router;
}
