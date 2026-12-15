import type { Request, RequestHandler } from 'express';

export function aiPilotAvailable(_identity: Pick<Request, 'userId' | 'companyId'>): boolean {
  return false;
}

export const requireAiPilot: RequestHandler = (req, res, next) => {
  if (!aiPilotAvailable(req)) {
    res.status(403).json({ error: 'ИИ-помощник в разработке.' });
    return;
  }
  next();
};
