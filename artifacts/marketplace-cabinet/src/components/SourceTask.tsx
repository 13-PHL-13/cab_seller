import { useCollaboration } from "./CollaborationProvider";
import { useSavedReport } from "@/lib/use-saved-report";
import type { BlockContext } from "@/lib/dashboard-model";

export type SourceTaskLink = { source: string; id: string | null; assignee: string | null };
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

export default function SourceTask({ context, links }: { context: BlockContext; links: SourceTaskLink[] }) {
  const { tasks, openTask, createTask, canCreate } = useCollaboration();
  const owned = tasks.find(task => task.context?.sourceKey === context.sourceKey && !["completed", "archived"].includes(task.status));
  const linked = links.find(link => link.source === context.sourceKey);
  const id = owned?.id ?? linked?.id;
  if (id) return <button type="button" className="btn btn-outline btn-sm" onClick={() => openTask(id)}>
    Открыть поручение{linked?.assignee ? " · " + linked.assignee : ""}
  </button>;
  if (linked) return <p className="card-sub">Поручение уже в работе{linked.assignee && " · " + linked.assignee}.</p>;
  return canCreate ? <button type="button" className="btn btn-outline btn-sm" onClick={() => createTask(context)}>Поручить</button> : null;
}
