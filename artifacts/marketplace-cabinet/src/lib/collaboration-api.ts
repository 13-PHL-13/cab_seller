import type { BlockContext } from './dashboard-model';
export type TaskStatus='open'|'in_progress'|'review'|'revision'|'completed'|'archived';
export type TaskKind='task'|'request';
export interface TaskMessage {id:string;authorUserId:string;authorEmail?:string;body:string;type:string;createdAt:string}
export interface Task {id:string;kind?:TaskKind;requestUnread?:boolean;title:string;description:string;createdBy:string;creatorEmail?:string;assigneeUserId:string|null;assigneeEmail?:string;delegators:string[];dueDate:string|null;dueTime:string|null;remindAt?:string;updatedAt?:string;status:TaskStatus;context:BlockContext|null;contextUnavailable?:boolean;messages:TaskMessage[]}
export interface Chat {id:string;title:string;archived:boolean;context:string;updatedAt:string;contextUnavailable?:boolean}
export interface ChatMessage {role:'user'|'assistant';content:string;createdAt?:string}
export interface AiStatus {configured:boolean;model:string;balance:number|null;currency:string|null;tokensRemaining:number|null;expiresAt:string|null;tokenLimit?:number|null}
export class WorkspaceRequestError extends Error {
  constructor(message: string, readonly status: number, readonly retryAt?: number) { super(message); }
}
export async function workspaceRequest<T>(path:string,init?:RequestInit):Promise<T>{
 const response=await fetch(path,{...init,credentials:'include',headers:{...(init?.body?{'Content-Type':'application/json'}:{}),...init?.headers}});
 const data = await response.json().catch(() => null);
 if (!response.ok) {
   const retryAfter = response.headers.get("Retry-After");
   const headerTime = retryAfter && /^\d+$/.test(retryAfter)
     ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter ?? "");
   const bodyTime = Date.parse(typeof data?.nextAttemptAt === "string" ? data.nextAttemptAt : "");
   const retryAt = Math.max(0, ...[headerTime, bodyTime].filter(Number.isFinite));
   throw new WorkspaceRequestError(
     typeof data?.error === "string" ? data.error : `Ошибка сервера (${response.status}).`, response.status, retryAt || undefined,
   );
 }
 return data as T;
}
export const taskStatuses:Record<TaskStatus,string>={open:'Назначено',in_progress:'В работе',review:'На проверке',revision:'На доработке',completed:'Выполнено',archived:'Выполнено'};
const requestStatuses:Record<TaskStatus,string>={...taskStatuses,open:'Ожидает ответа',review:'Ответ на проверке',completed:'Закрыт',archived:'Закрыт'};
export const taskStatusLabel=(task:Task)=>(task.kind==='request'?requestStatuses:taskStatuses)[task.status];
export const finished=(t:Task)=>t.status==='completed'||t.status==='archived';
export const taskDeadlineOrder=(t:Task)=>t.dueDate ? t.dueDate+'T'+(t.dueTime || '23:59:59') : '9999';
export const reminderDateTime=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Asia/Yekaterinburg'});
function taskDeadline(t: Pick<Task, 'dueDate' | 'dueTime'>) {
  return t.dueDate ? new Date(`${t.dueDate}T${t.dueTime || '23:59:59'}+05:00`) : null;
}

export function deadline(t: Task) {
  const instant = taskDeadline(t);
  if (!instant || !Number.isFinite(instant.valueOf())) return 'Не указан';
  const moscowTime = instant.toLocaleString('ru-RU', {
    timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  const date = t.dueDate?.split('-').reverse().join('.');
  return `${date}, ${t.dueTime ?? 'до конца дня'} по Екатеринбургу (${moscowTime} МСК)`;
}

export function overdue(t: Task) {
  const instant = taskDeadline(t);
  return !finished(t) && Boolean(instant && instant < new Date());
}
