import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response } from 'express';
import { requireAiPilot } from './ai-pilot.ts';

test('legacy lists and company roles cannot grant AI access', () => {
  const userId = 'f5bcbac4-fb97-454d-8b78-36a063232d1c';
  const oldPilotIds = process.env.AI_PILOT_USER_IDS;
  const oldSupportIds = process.env.SUPPORT_OPERATOR_USER_IDS;
  process.env.AI_PILOT_USER_IDS = userId;
  process.env.SUPPORT_OPERATOR_USER_IDS = userId;
  try {
    for (const companyRole of ['owner', 'admin', 'lead', 'employee']) {
      const messages: unknown[] = [];
      const response = {
        status(code: number) { messages.push(code); return this; },
        json(body: unknown) { messages.push(body); },
      } as Response;
      const request = { userId, companyId: 'test-company', companyRole } as Request;
      requireAiPilot(request, response, () => assert.fail('Unexpected AI access'));
      assert.deepEqual(messages, [403, { error: 'ИИ-помощник в разработке.' }], companyRole);
    }
  } finally {
    if (oldPilotIds === undefined) delete process.env.AI_PILOT_USER_IDS;
    else process.env.AI_PILOT_USER_IDS = oldPilotIds;
    if (oldSupportIds === undefined) delete process.env.SUPPORT_OPERATOR_USER_IDS;
    else process.env.SUPPORT_OPERATOR_USER_IDS = oldSupportIds;
  }
});
