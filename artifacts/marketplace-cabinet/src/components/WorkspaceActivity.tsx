import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { workspaceRequest } from "@/lib/collaboration-api";
import { useCollaboration } from "./CollaborationProvider";
import { useReopenInvitation } from "./InvitationInbox";
import WindowClose from "./WindowClose";
import "./workspace-activity.css";

const labels = {
  task: "Новое поручение", request: "Новый запрос", "task-comment": "Комментарий к поручению",
  "request-comment": "Комментарий к запросу", invitation: "Приглашение принято",
  "task-reminder": "Напоминание о задаче", "request-reminder": "Напоминание о запросе",
};
type Activity = {
  key: string; kind: keyof typeof labels; target: string; title: string; detail: string | null;
  occurredAt: string; readAt: string | null; companyId: string | null; companyName: string | null; memberId: string | null;
};
type Inbox = { events: Activity[]; unread: number; more: boolean };
type Operation = "read" | "read-all" | "clear-read";
const endpoint = "/api/workspace/activity";
const formatDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function changeActivity(operation: Operation, key?: string) {
  return workspaceRequest(endpoint, { method: "POST", body: JSON.stringify({ operation, key }) });
}

export default function WorkspaceActivity() {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const version = useRef(0);
  const presented = useRef(new Set<string>());
  const [inbox, setInbox] = useState<Inbox>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [announced, setAnnounced] = useState<Activity>();
  const { workspace, dialogBusy, tasks, openActivity, refresh } = useCollaboration();
  const reopenInvitation = useReopenInvitation();
  const load = useCallback(async () => {
    const current = ++version.current;
    try {
      const result = await workspaceRequest<Inbox>(endpoint);
      if (current === version.current) { setInbox(result); setError(""); }
    } catch {
      if (current === version.current) setError("Не удалось обновить уведомления.");
    }
  }, []);
  useEffect(() => {
    if (!workspace?.currentUserId) return;
    const refreshVisible = () => { if (!document.hidden) void load(); };
    refreshVisible();
    const timer = window.setInterval(refreshVisible, 45_000);
    window.addEventListener("workspace-activity-changed", refreshVisible);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      ++version.current;
      clearInterval(timer);
      window.removeEventListener("workspace-activity-changed", refreshVisible);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [workspace?.currentUserId, workspace?.activeCompanyId, load]);

  useEffect(() => {
    if (announced || dialogBusy || expanded) return;
    const next = inbox?.events.find(item =>
      (item.kind === "task" || item.kind.endsWith("-comment")) && !item.readAt &&
      Date.now() - Date.parse(item.occurredAt) < 120_000 && !presented.current.has(item.key));
    if (next) { presented.current.add(next.key); setAnnounced(next); }
  }, [inbox, announced, dialogBusy, expanded]);

  function closePanel() {
    panel.current?.hidePopover();
    trigger.current?.focus();
  }

  async function update(operation: Operation) {
    setBusy(true);
    try {
      await changeActivity(operation);
      setAnnounced(undefined);
      await load();
    } catch { setError("Не удалось сохранить состояние уведомлений. Попробуйте ещё раз."); }
    finally { setBusy(false); }
  }

  async function open(item: Activity) {
    setBusy(true);
    try {
      if (item.kind === "invitation" && item.companyId && item.companyName) {
        closePanel();
        reopenInvitation({ id: item.target, email: item.title, companyId: item.companyId,
          companyName: item.companyName, acceptedAt: item.occurredAt, memberId: item.memberId });
      } else {
        if (!tasks.some(task => task.id === item.target) || item.kind.endsWith("-comment")) await refresh();
        closePanel();
        openActivity(item.target, item.kind.endsWith("-reminder") ? item.occurredAt : undefined, trigger.current ?? undefined);
      }
      setAnnounced(undefined);
      if (!item.readAt) await changeActivity("read", item.key);
      await load();
    } catch { setError("Не удалось открыть уведомление. Попробуйте ещё раз."); }
    finally { setBusy(false); }
  }

  async function fetchMore() {
    const last = inbox?.events.at(-1);
    if (!last) return;
    setBusy(true);
    try {
      const next = await workspaceRequest<Inbox>(endpoint+"?"+new URLSearchParams({ before:last.occurredAt,key:last.key }));
      setInbox(current => current ? { ...current, more:next.more, events:[...current.events,...next.events] } : next);
    } catch { setError("Не удалось загрузить более ранние уведомления."); }
    finally { setBusy(false); }
  }

  return <>
    <button type="button" ref={trigger} className="activity-bell" popoverTarget={id} aria-controls={id}
      aria-expanded={expanded} aria-label={inbox?.unread ? "Уведомления, новых "+inbox.unread : "Уведомления"} title="Уведомления">
      <Bell size={20} aria-hidden="true" />
      {!!inbox?.unread && <span className="activity-count" aria-hidden="true">{Math.min(inbox.unread,99)}{inbox.unread > 99 && "+"}</span>}
    </button>
    <section ref={panel} id={id} popover="auto" role="region" aria-labelledby={id+"-title"} className="activity-panel"
      onToggle={event => setExpanded(event.newState === "open")}>
      <header className="window-title"><h2 id={id+"-title"}>Уведомления</h2><WindowClose onClose={closePanel} /></header>
      <div className="activity-actions">
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || !inbox?.unread} onClick={() => void update("read-all")}>Отметить просмотренными</button>
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || !inbox?.events.some(item => item.readAt)} onClick={() => void update("clear-read")}>Очистить просмотренные</button>
      </div>
      {error && <p role="alert">{error} <button className="btn btn-sm" type="button" onClick={() => void load()}>Повторить</button></p>}
      {!error && !inbox && <p role="status">Загружаем уведомления…</p>}
      {inbox?.events.length === 0 && <p>Здесь появятся новые поручения, запросы и другие важные события.</p>}
      {!!inbox?.events.length && <ul className="activity-list">
        {inbox.events.map(item => <li key={item.key}>
          <button type="button" className="activity-item" data-unread={!item.readAt} disabled={busy} onClick={() => void open(item)}>
            <span>{labels[item.kind]}{!item.readAt && <span className="activity-unread">Новое</span>}</span>
            <strong>{item.title}</strong>
            {item.detail && <span className="activity-excerpt">{item.detail}</span>}
            <time dateTime={item.occurredAt}>{formatDate.format(new Date(item.occurredAt))}</time>
          </button>
        </li>)}
      </ul>}
      {inbox?.more && <button className="btn btn-outline" disabled={busy} type="button" onClick={() => void fetchMore()}>Показать более ранние</button>}
    </section>
    {announced && !dialogBusy && !expanded && <aside className="invitation-notice activity-toast" aria-label={labels[announced.kind]}>
      <div role="status"><strong>{labels[announced.kind]}</strong><p>{announced.title}</p></div>
      <div className="header-actions">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void open(announced)}>Открыть</button>
        <button type="button" className="btn btn-outline" onClick={() => setAnnounced(undefined)}>Закрыть</button>
      </div>
    </aside>}
  </>;
}
