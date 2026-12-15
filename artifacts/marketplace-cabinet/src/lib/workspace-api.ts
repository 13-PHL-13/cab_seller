export type CompanyRole = "owner" | "admin" | "lead" | "employee";
export type EditableRole = Exclude<CompanyRole, "owner">;
export type WorkspacePermissions = {
  sections: string[]; storeAccess: "all" | string[];
  canSeeFinance: boolean; canEditCogs: boolean; canApprovePrices: boolean; canIssueTasks: boolean;
};
export type WorkspaceStore = { id: number; storeName: string; marketplace: string };
export interface WorkspaceMember extends WorkspacePermissions {
  userId: string; email: string; role: CompanyRole; tokenLimit: number | null; createdAt: string;
  canEditAccess?: boolean; accessRevision?: string;
}
export interface WorkspaceInvitation extends WorkspacePermissions {
  id: string; email: string; role: EditableRole; expiresAt: string; createdAt: string;
  acceptedAt?: string | null; revokedAt?: string | null; emailSentAt?: string | null;
}
export interface WorkspaceInviteDetails extends WorkspacePermissions {
  companyName: string; email: string; role: EditableRole; stores: WorkspaceStore[];
}
export type AccessRequest = {
  id: string; userId: string; email: string; reason: string; status: "pending" | "approved" | "declined";
  resolution: string | null; createdAt: string; resolvedAt: string | null;
};
export type AccessChange = { id: string; changedAt: string; actorRole: CompanyRole;
  before: WorkspacePermissions & { role: CompanyRole }; after: WorkspacePermissions & { role: CompanyRole } };
export type InvitationInbox = {
  received: Array<{ id: string; companyName: string; role: Exclude<CompanyRole, "owner">; expiresAt: string }>;
  notices: Array<{ id: string; email: string; companyId: string; companyName: string; acceptedAt: string; memberId: string | null }>;
};
export interface Workspace {
  companies: Array<{ id: string; name: string; role: CompanyRole }>;
  activeCompanyId: string; currentUserId: string; role: CompanyRole; members: WorkspaceMember[]; invitations: WorkspaceInvitation[];
  stores?: WorkspaceStore[];
  aiPilot?: boolean;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: "include", headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers,
    } });
  } catch { throw new Error("Не удалось связаться с сервером."); }
  const payload = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload.error === "string" ? payload.error : `Ошибка сервера (${response.status}).`);
  return payload as T;
}

export async function getWorkspace(): Promise<Workspace> {
  const workspace = await request<Workspace>("/api/workspace");
  // Keep the provider hidden during rollouts even if an older API returns pilot access.
  return { ...workspace, aiPilot: false };
}
export const createCompany = (name: string) => request<{ company: Workspace["companies"][number] }>("/api/workspace/companies", { method: "POST", body: JSON.stringify({ name }) });
export const switchCompany = (companyId: string) => request<{ activeCompanyId: string }>("/api/workspace/active", { method: "POST", body: JSON.stringify({ companyId }) });
type InvitationDelivery = { id: string; email: string; link: string; emailSent: boolean };
export const inviteMember = (input: { companyId: string; email: string; role: EditableRole; permissions: WorkspacePermissions }) =>
  request<InvitationDelivery>("/api/workspace/invitations", { method: "POST", body: JSON.stringify(input) });
export const getAccessRequests = () => request<{ requests: AccessRequest[] }>("/api/workspace/access-requests");
export const getAccessHistory = (userId: string, signal?: AbortSignal) =>
  request<{ changes: AccessChange[] }>(`/api/workspace/members/${encodeURIComponent(userId)}/access-history`, { signal });
export const askForAccess = (companyId: string, reason: string) =>
  request<{ id: string }>("/api/workspace/access-requests", { method: "POST", body: JSON.stringify({ companyId, reason }) });
export const changeMemberAccess = (userId: string, input: { companyId: string; revision: string; role: EditableRole; permissions: WorkspacePermissions;
  requestId?: string; resolution?: string }) => request<void>(`/api/workspace/members/${encodeURIComponent(userId)}/access`, { method: "PATCH", body: JSON.stringify(input) });
export const declineAccessRequest = (userId: string, companyId: string, requestId: string, resolution?: string) =>
  request<void>(`/api/workspace/members/${encodeURIComponent(userId)}/access`, { method: "PATCH",
    body: JSON.stringify({ companyId, requestId, decision: "declined", resolution }) });
export const resendInvitation = (id: string) => request<InvitationDelivery>(`/api/workspace/invitations/${encodeURIComponent(id)}/resend`, { method: "POST" });
export const revokeInvitation = (id: string) => request<void>(`/api/workspace/invitations/${encodeURIComponent(id)}`, { method: "DELETE" });
export const removeMember = (id: string) => request<void>(`/api/workspace/members/${encodeURIComponent(id)}`, { method: "DELETE" });
export const getInvitation = (token: string) => request<WorkspaceInviteDetails>(`/api/workspace/invitations/${encodeURIComponent(token)}`);
export const acceptInvitation = (token: string) => request<{ accepted: boolean }>(`/api/workspace/invitations/${encodeURIComponent(token)}/accept`, { method: "POST" });
export const getInvitationInbox = (signal?: AbortSignal) => request<InvitationInbox>("/api/workspace/invitation-inbox", { signal });
export const getInboxInvitationAccess = (id: string) => request<WorkspaceInviteDetails>(
  `/api/workspace/invitation-inbox/${encodeURIComponent(id)}/access`);
export const acceptInboxInvitation = (id: string) => request<{ accepted: boolean }>(`/api/workspace/invitation-inbox/${encodeURIComponent(id)}/accept`, { method: "POST" });
export const acknowledgeInvitation = (id: string) => request<void>(`/api/workspace/invitation-inbox/${encodeURIComponent(id)}/seen`, { method: "POST" });
