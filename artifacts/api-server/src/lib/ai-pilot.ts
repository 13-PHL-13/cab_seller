import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';

// SHA-256 of the verified immutable ID of the single AI test account.
const aiTesterFingerprint = 'a06556b6767d8fe3505a688d87f3766711c057534faaa5aebbf6490a30c38f8f';

export function aiPilotAvailable({ userId, companyId }: Pick<Request, 'userId' | 'companyId'>): boolean {
  return Boolean(userId && companyId &&
    createHash('sha256').update(userId.toLowerCase()).digest('hex') === aiTesterFingerprint);
}

export const requireAiPilot: RequestHandler = (req, res, next) => {
  if (!aiPilotAvailable(req)) {
    res.status(403).json({ error: 'ИИ-помощник в разработке.' });
    return;
  }
  next();
};
