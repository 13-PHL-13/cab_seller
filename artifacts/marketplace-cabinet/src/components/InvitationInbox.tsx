import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { acceptInboxInvitation, acknowledgeInvitation, getInvitationInbox, getInboxInvitationAccess, switchCompany,
  type InvitationInbox, type WorkspaceInviteDetails } from "@/lib/workspace-api";
import { AccessOverview } from "@/components/TeamAccess";
import "./invitation-inbox.css";

type AcceptedInvitation = InvitationInbox["notices"][number];
const Inbox = createContext<{ inbox: InvitationInbox | null; loadError: string; reopen: (notice: AcceptedInvitation) => void }>({
  inbox: null, loadError: "", reopen: () => undefined,
});
const roles = { admin: "Администратор", lead: "Руководитель", employee: "Сотрудник" };

export function useInvitationCount() {
  return useContext(Inbox).inbox?.received.length ?? 0;
}
export const useReopenInvitation = () => useContext(Inbox).reopen;

export function InvitationProvider({ children }: { children: ReactNode }) {
  const [inbox, setInbox] = useState<InvitationInbox | null>(null);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [reopened, setReopened] = useState<AcceptedInvitation>();
  useEffect(() => {
    let request: AbortController | undefined;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      request?.abort();
      const current = new AbortController();
      request = current;
      void getInvitationInbox(current.signal).then(result => {
        if (!current.signal.aborted) { setInbox(result); setLoadError(""); }
      }).catch(() => { if (!current.signal.aborted) setLoadError("Не удалось проверить приглашения. Повторим автоматически."); });
    };
    refresh();
    const timer = window.setInterval(refresh, 25_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      request?.abort();
    };
  }, []);

  const notice = reopened ?? inbox?.notices.find(item => !dismissed.includes(item.id));
  async function closeNotice(open: boolean) {
    if (!notice || busy) return;
    setBusy(true);
    setError("");
    try {
      if (open) await switchCompany(notice.companyId);
      await acknowledgeInvitation(notice.id);
      setDismissed(previous => [...previous, notice.id]);
      setReopened(undefined);
      window.dispatchEvent(new Event("workspace-activity-changed"));
      if (open) window.location.assign("/team?section=members" + (notice.memberId ? "&member=" + encodeURIComponent(notice.memberId) : ""));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось обработать уведомление.");
    } finally { setBusy(false); }
  }
  return <Inbox.Provider value={{ inbox, loadError, reopen: item => { setError(""); setReopened(item); } }}>
    {children}
    {notice && <aside className="invitation-notice" aria-label="Приглашение принято">
      <div role="status"><strong>{notice.email} принял(а) приглашение</strong>
        <p>Доступ к выбранным магазинам и разделам компании «{notice.companyName}» открыт.</p></div>
      {error && <p role="alert">{error}</p>}
      <div className="header-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void closeNotice(true)}>{notice.memberId ? "Открыть участника" : "Открыть участников"}</button>
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => void closeNotice(false)}>Закрыть</button>
      </div>
    </aside>}
  </Inbox.Provider>;
}

export function InvitationLink() {
  const count = useInvitationCount();
  return <Link href="/invitations" className="btn">Приглашения{count > 0 ? " · " + count : ""}</Link>;
}

function InvitationAccess({ id }: { id: string }) {
  const [access, setAccess] = useState<WorkspaceInviteDetails>();
  const [error, setError] = useState("");
  return <details onToggle={event => {
    if (!event.currentTarget.open || access) return;
    setError("");
    void getInboxInvitationAccess(id).then(setAccess).catch(reason => setError(reason.message));
  }}>
    <summary>Какой доступ вы получите</summary>
    {access ? <AccessOverview access={access} stores={access.stores} /> :
      <p role={error ? "alert" : "status"}>{error || "Проверяем права из приглашения…"}</p>}
  </details>;
}

export function ReceivedInvitations({ compact = false }: { compact?: boolean }) {
  const { inbox, loadError } = useContext(Inbox);
  const [working, setWorking] = useState<string>();
  const [error, setError] = useState("");
  if (compact && !inbox?.received.length) return null;
  async function accept(id: string) {
    setWorking(id);
    setError("");
    try {
      await acceptInboxInvitation(id);
      localStorage.removeItem("navigator-active-store-id");
      window.location.assign("/team?section=access");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Не удалось принять приглашение.");
      setWorking(undefined);
    }
  }
  return <section className={compact ? "invitation-inbox invitation-inbox-compact" : "card invitation-inbox"} aria-label="Входящие приглашения">
    {compact ? <h3>Приглашения в компании</h3> : <h1>Приглашения в компании</h1>}
    {!inbox && !loadError && <p role="status">Проверяем входящие приглашения…</p>}
    {loadError && <p role="status">{loadError}</p>}
    {inbox?.received.length === 0 && <p>Новых приглашений пока нет.</p>}
    {error && <p role="alert">{error}</p>}
    {inbox?.received.map(item => <article className="invitation-inbox-item" key={item.id}>
      <strong>Вас приглашают в компанию «{item.companyName}»</strong>
      <p>{roles[item.role]} · До {new Date(item.expiresAt).toLocaleDateString("ru-RU")}</p>
      <InvitationAccess id={item.id} />
      <button type="button" className="btn btn-primary" disabled={!!working} onClick={() => void accept(item.id)}>
        {working === item.id ? "Открываем доступ…" : "Принять приглашение"}
      </button>
    </article>)}
  </section>;
}
