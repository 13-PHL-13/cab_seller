import { createHash } from "node:crypto";

export const sections = ["dashboard", "analytics", "funnel", "inbox", "products", "inventory", "finance",
  "quality", "events", "marketplaces", "tasks", "settings"] as const;
export const actions = ["canSeeFinance", "canEditCogs", "canApprovePrices", "canIssueTasks"] as const;
export type AccessRole = "owner" | "admin" | "lead" | "employee";
export type Access = Record<typeof actions[number], boolean> & {
  sections: string[]; storeAccess: "all" | string[];
};
type Membership = Access & { id: string; role: AccessRole };

export const isAccessManager = (role?: string) => role === "owner" || role === "admin";
export function canChangeAccess(actor: Membership, target: Membership) {
  return actor.id !== target.id && isAccessManager(actor.role) && target.role !== "owner"
    && (target.role !== "admin" || actor.role === "owner") && coversStores(actor.storeAccess, target.storeAccess);
}

function coversStores(scope: Access["storeAccess"], requested: Access["storeAccess"]) {
  return scope === "all" || (requested !== "all" && requested.every(id => scope.includes(id)));
}

export function accessRevision(member: Membership): string {
  return createHash("sha256").update(JSON.stringify([
    member.id, member.role, member.sections, member.storeAccess, ...actions.map(action => member[action]),
  ])).digest("hex");
}

export function accessSnapshot(member: Membership): Access & { role: AccessRole } {
  return {
    role: member.role, sections: [...member.sections].sort(),
    storeAccess: member.storeAccess === 'all' ? 'all' : [...member.storeAccess].sort(),
    canSeeFinance: member.canSeeFinance === true, canEditCogs: member.canEditCogs === true,
    canApprovePrices: member.canApprovePrices === true, canIssueTasks: member.canIssueTasks === true,
  };
}

export function accessValues(
  raw: unknown, actor: Membership, companyStores: string[], current?: Access,
): Access | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, unknown>;
  const allowed = new Set<string>(sections);
  const requestedSections = input.sections;
  const stores = input.storeAccess;
  if (!Array.isArray(requestedSections) || requestedSections.length > sections.length ||
      requestedSections.some(section => typeof section !== "string" || !allowed.has(section)) ||
      (stores !== "all" && (!Array.isArray(stores) || stores.length > companyStores.length ||
      stores.some(id => typeof id !== "string" || !companyStores.includes(id)))) ||
      !coversStores(actor.storeAccess, stores as Access["storeAccess"]) ||
      actions.some(action => typeof input[action] !== "boolean" ||
        (input[action] && actor.role !== "owner" && !actor[action] && !current?.[action]))) return null;
  return {
    sections: [...new Set<string>(requestedSections)],
    storeAccess: stores === "all" ? stores : [...new Set<string>(stores as string[])],
    canSeeFinance: input.canSeeFinance as boolean,
    canEditCogs: input.canEditCogs as boolean,
    canApprovePrices: input.canApprovePrices as boolean,
    canIssueTasks: input.canIssueTasks as boolean,
  };
}
