import { useState } from "react";
import { useCollaboration } from "./CollaborationProvider";
import { useSavedReport } from "@/lib/use-saved-report";
import type { BlockContext } from "@/lib/dashboard-model";
import { formatMoscowDateTime } from "@/lib/format";
import { workspaceRequest } from "@/lib/collaboration-api";
import { ReminderFields } from "./TaskDialogs";

export type SourceTaskLink = { source: string; id: string | null; assignee: string | null;
  dueDate?: string | null; dueTime?: string | null; updatedAt?: string; status?: string };
export type EventReminder = { source:string; dueDate:string; context:BlockContext; remindAt?:string|null; due?:boolean };
export function taskSourceKey(section: "events" | "quality", store: number, id: string) {
  return section + ":" + store + ":" + encodeURIComponent(id).replace(/[!'()*~]/g, character =>
    "%" + character.charCodeAt(0).toString(16).toUpperCase());
}

export function useSourceTaskLinks(keys: string[]) {
  const { workspace, tasks } = useCollaboration();
  const role = workspace?.members.find(member => member.userId === workspace.currentUserId);
  const allowed = workspace?.role === "owner" || workspace?.role === "admin" || role?.sections.includes("tasks");
  const filtered = [...new Set(keys.filter(key => key.length <= 249))].slice(0, 50);
  const result = useSavedReport<{ links: SourceTaskLink[] }>(allowed && filtered.length
    ? "/api/tasks/source-links?" + new URLSearchParams({ keys: filtered.join("~") }) : "", undefined, tasks.length);
  return result?.data?.links ?? [];
}

const statuses: Record<string,string> = {
  open:"Открыто",in_progress:"В работе",review:"На проверке",revision:"На доработке",completed:"Выполнено",archived:"В архиве",
};

export default function SourceTask({ context, links, reminders, onReminder }: {
  context: BlockContext; links: SourceTaskLink[]; reminders?: EventReminder[]; onReminder?: () => void;
}) {
  const { tasks, openTask, createTask, canCreate } = useCollaboration();
  const owned = tasks.find(task => task.context?.sourceKey === context.sourceKey && !["completed", "archived"].includes(task.status));
  const linked = links.find(link => link.source === context.sourceKey);
  const id = owned?.id ?? linked?.id;
  const task = owned ?? linked;
  return <>
    {id ? <div className="section-data-action">
      <button type="button" className="btn btn-outline btn-sm" onClick={() => openTask(id)}>
        Открыть поручение{linked?.assignee ? " · " + linked.assignee : ""}
      </button>
      {task && <p className="card-sub">{statuses[task.status ?? ''] ?? 'Назначено'}
        {task.dueDate && ' · срок ' + task.dueDate.split('-').reverse().join('.') + (task.dueTime ? ' ' + task.dueTime : '')}
        {task.updatedAt && ' · последнее изменение ' + formatMoscowDateTime(task.updatedAt)}</p>}
    </div> : linked ? <p className="card-sub">Есть связанное поручение{linked.assignee && " · " + linked.assignee}.</p>
      : canCreate ? <button type="button" className="btn btn-outline btn-sm" onClick={() => createTask(context)}>Поручить</button> : null}
    {onReminder && context.sourceKey && <Reminder key={context.sourceKey} context={context}
      saved={reminders?.find(row=>row.source===context.sourceKey)} refresh={onReminder} />}
  </>;
}

function Reminder({context,saved,refresh}:{context:BlockContext;saved?:EventReminder;refresh:()=>void}) {
  const {refresh:refreshTasks}=useCollaboration();
  const [enabled,setEnabled] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [status,setStatus] = useState('');
  async function save(fields?:FormData) {
    if (busy) return;
    const remove=!fields;
    setBusy(true); setError(''); setStatus('');
    try {
      const query = remove ? '?' + new URLSearchParams({source:context.sourceKey!}) : '';
      await workspaceRequest('/api/event-reminders' + query,remove ? {method:'DELETE'}
        : {method:'PUT',body:JSON.stringify({context,dueDate:fields.get('reminderDate'),dueTime:fields.get('reminderTime')})});
      setEnabled(false);
      setStatus(remove ? 'Напоминание убрано.' : 'Напоминание установлено.');
      refresh();
      void refreshTasks().catch(()=>undefined);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Не удалось сохранить напоминание.'); }
    finally { setBusy(false); }
  }
  return <details className="section-data-action">
    <summary>{saved ? 'Напоминание · ' + (saved.remindAt ? formatMoscowDateTime(saved.remindAt) + ' МСК' : saved.dueDate.split('-').reverse().join('.')) : 'Напомнить мне'}</summary>
    <form className="task-reminder-form" onSubmit={event=>{event.preventDefault();void save(new FormData(event.currentTarget));}}>
      <ReminderFields enabled={enabled} onChange={setEnabled}/>
      <div className="header-actions">
        <button className="btn btn-outline btn-sm" type="submit" disabled={busy || !enabled}>Установить напоминание</button>
        {saved && <button className="btn btn-outline btn-sm" type="button" disabled={busy} onClick={()=>void save()}>Убрать напоминание</button>}
      </div>
    </form>
    {error && <p role="alert">{error}</p>}
    {status && <p role="status">{status}</p>}
  </details>;
}
