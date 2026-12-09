import type { Request, RequestHandler } from 'express';
import { db, marketplaceConnectionsTable } from '@workspace/db';
import { and, eq } from 'drizzle-orm';
import { isSupportOperator } from './support-policy';

export async function aiPilotAvailable(req: Request) {
  if (!req.userId || !req.companyId) return false;
  const configured = process.env.AI_PILOT_USER_IDS?.trim() || process.env.SUPPORT_OPERATOR_USER_IDS?.trim();
  if (configured) return isSupportOperator(req.userId, configured);
  if (req.companyRole !== 'owner') return false;
  const [connection] = await db.select({ id: marketplaceConnectionsTable.id }).from(marketplaceConnectionsTable).where(and(
    eq(marketplaceConnectionsTable.companyId, req.companyId), eq(marketplaceConnectionsTable.ownerId, req.userId),
    eq(marketplaceConnectionsTable.marketplace, 'ai-assistant'),
  )).limit(1);
  return Boolean(connection);
}

export const requireAiPilot: RequestHandler = async (req, res, next) => {
  try {
    if (!(await aiPilotAvailable(req))) {
      res.status(403).json({ error: 'ИИ-помощник в разработке.' });
      return;
    }
    next();
  } catch (error) { next(error); }
};
