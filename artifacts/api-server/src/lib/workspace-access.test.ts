import assert from "node:assert/strict";
import test from "node:test";
import { accessRevision, accessValues, canChangeAccess, type Access, type AccessRole } from "./workspace-access.ts";

const regular: Access = { sections: ["dashboard"], storeAccess: ["1"], canSeeFinance: false,
  canEditCogs: false, canApprovePrices: false, canIssueTasks: false };
const member = (id: string, role: AccessRole, access: Partial<Access> = {}) => ({ ...regular, ...access, id, role });

test("only authorised managers can edit someone else's access within their own store scope", () => {
  const admin = member("1", "admin");
  const owner = member("2", "owner", { storeAccess: "all" });
  assert.equal(canChangeAccess(admin, admin), false);
  assert.equal(canChangeAccess(admin, owner), false);
  assert.equal(canChangeAccess(admin, member("3", "admin")), false);
  assert.equal(canChangeAccess(admin, member("3", "lead", { storeAccess: "all" })), false);
  assert.equal(canChangeAccess(admin, member("3", "lead")), true);
  assert.equal(canChangeAccess(owner, admin), true);
  assert.equal(canChangeAccess(member("3", "employee"), admin), false);
});

test("updates may remove rights but never give unapproved rights or stores", () => {
  const admin = member("1", "admin");
  const owner = member("2", "owner", { storeAccess: "all" });
  const shops = ["1", "2"];
  assert.equal(accessValues({ ...regular, canApprovePrices: true }, admin, shops), null);
  assert.equal(accessValues({ ...regular, storeAccess: "all" }, admin, shops), null);
  assert.equal(accessValues({ ...regular, storeAccess: ["2"] }, admin, shops), null);
  assert.equal(accessValues({ ...regular, storeAccess: ["9"] }, owner, shops), null);
  assert.equal(accessValues({ ...regular, sections: ["admin"] }, owner, shops), null);
  assert.deepEqual(accessValues({ ...regular, sections: [], storeAccess: [] }, admin, shops),
    { ...regular, sections: [], storeAccess: [] });
  const previouslyAllowed = { ...regular, canSeeFinance: true };
  assert.equal(accessValues(previouslyAllowed, admin, shops, previouslyAllowed)?.canSeeFinance, true);
  assert.equal(accessValues(regular, admin, shops, previouslyAllowed)?.canSeeFinance, false);
});

test("any changed access or replacement membership invalidates an open editor", () => {
  const original = member("1", "employee");
  const key = accessRevision(original);
  assert.equal(accessRevision({ ...original }), key);
  assert.notEqual(accessRevision({ ...original, role: "lead" }), key);
  assert.notEqual(accessRevision({ ...original, canIssueTasks: true }), key);
  assert.notEqual(accessRevision({ ...original, storeAccess: ["2"] }), key);
  assert.notEqual(accessRevision({ ...original, id: "4" }), key);
});
