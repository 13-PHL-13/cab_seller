import type {BlockContext} from '@/lib/dashboard-model';
import { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import { getWorkspace,type Workspace } from '@/lib/workspace-api';
import { workspaceRequest as request,type Task } from '@/lib/collaboration-api';
import { visibleTaskContext } from "../../../api-server/src/lib/task-block";
import TaskDialogs from './TaskDialogs';
import './collaboration.css';
interface Collaboration {workspace:Workspace|null;tasks:Task[];loaded:boolean;loading:boolean;error:string;refresh:()=>Promise<void>;openTask:(id:string,moveReminder?:boolean)=>void;openActivity:(id:string,remindAt?:string,opener?:HTMLElement)=>void;dialogBusy:boolean;createTask:(context?:BlockContext, opener?:HTMLElement)=>void;canCreate:boolean}
const Context=createContext<Collaboration|null>(null);
type Reminder = {taskId:string; remindAt:string; due:boolean};
type EventNotice = {source:string; remindAt:string; due:boolean; context:BlockContext};
export function useCollaboration(){const value=useContext(Context);if(!value)throw new Error('Missing collaboration provider');return value;}
export default function CollaborationProvider({children}:{children:ReactNode}){
 const [workspace,setWorkspace]=useState<Workspace|null>(null),[tasks,setTasks]=useState<Task[]>([]),[error,setError]=useState(''),[active,setActive]=useState<string|null>(null),[creating,setCreating]=useState(false),[context,setContext]=useState<BlockContext|null>(null);
 const [loaded, setLoaded] = useState(false);
 const [loading, setLoading] = useState(true);
 const [reminders, setReminders] = useState<Reminder[]>([]);
 const [openedReminder, setOpenedReminder] = useState<Reminder | null>(null);
 const [moveReminder, setMoveReminder] = useState(false);
 const [eventReminders, setEventReminders] = useState<EventNotice[]>([]);
 const [openedEvent, setOpenedEvent] = useState<EventNotice | null>(null);
 const dismissedReminders = useRef(new Set<string>());
 const dismissedRequests = useRef(new Set<string>());
 const workspaceScope = useRef('');
 const requestVersion = useRef(0);
 const refresh = useCallback(async () => {
  const version = ++requestVersion.current;
  setLoading(true);
  setError('');
  try {
   const ws = await getWorkspace();
   if (version !== requestVersion.current) return;
   const scope = ws.currentUserId + ':' + ws.activeCompanyId;
   const sameScope = workspaceScope.current === scope;
   const changedCompany = !sameScope && Boolean(workspaceScope.current);
   workspaceScope.current = scope;
   setWorkspace(ws);
   const member = ws.members.find(m => m.userId === ws.currentUserId);
   const allowed = ws.role === 'owner' || ws.role === 'admin' || member?.sections.includes('tasks');
   const canReadEvents = ws.role === 'owner' || ws.role === 'admin' || member?.sections.includes('events');
   if(!sameScope||!canReadEvents){setEventReminders([]);setOpenedEvent(null);}
   if(canReadEvents) void request<{reminders:EventNotice[]}>('/api/event-reminders').then(result=>{
    if(version===requestVersion.current)setEventReminders((result.reminders??[]).filter(item=>item.remindAt));
   }).catch(()=>undefined);
   if (!sameScope || !allowed) {
    setTasks([]);
    setReminders([]);
    setOpenedReminder(null);
    setLoaded(!allowed);
    if(changedCompany||!allowed){
     setActive(null);
     setCreating(false);
     dismissedRequests.current.clear();
    }
   } else {
    setTasks(existing => existing.map(task => task.context ? {...task, ...visibleTaskContext(member, task.context)} : task));
   }
   if (allowed) {
    const result = await request<{tasks: Task[]; reminders?: Reminder[]}>('/api/tasks');
    if (version !== requestVersion.current) return;
    setTasks(result.tasks);
    setReminders(result.reminders ?? []);
    setLoaded(true);
   }
  } catch (reason) {
   if (version === requestVersion.current) setError('Не удалось обновить поручения.');
   throw reason;
  } finally {
   if (version === requestVersion.current) setLoading(false);
  }
 }, []);
 useEffect(() => {
  function refreshVisible() {
   if (document.hidden) return;
   void refresh().catch(() => undefined);
  }
  refreshVisible();
  window.addEventListener('focus', refreshVisible);
  const timer = window.setInterval(refreshVisible, 45_000);
  return () => { ++requestVersion.current; window.removeEventListener('focus', refreshVisible); window.clearInterval(timer); };
 }, [refresh]);
 const member=workspace?.members.find(m=>m.userId===workspace.currentUserId);
 const canCreate=!!workspace&&(workspace.role==='owner'||workspace.role==='admin'||!!member?.sections.includes('tasks'));
 const requestKey=(task:Task)=>task.id+':'+(task.updatedAt??'');
 const [taskOpener, setTaskOpener] = useState<HTMLElement>();
 const [savedReminder, setSavedReminder] = useState(0);
 useEffect(()=>{
  if(!savedReminder)return;
  const timer=window.setTimeout(()=>setSavedReminder(0),5000);
  return ()=>window.clearTimeout(timer);
 },[savedReminder]);
 useEffect(()=>{
  if (active || creating || openedReminder || openedEvent) return;
  const pending = reminders.filter(item => !dismissedReminders.current.has(item.taskId + item.remindAt));
  const due = pending.find(item => item.due);
  if (due) {
   setTaskOpener(undefined);
   setOpenedReminder(due);
   return;
  }
  const personal = eventReminders.filter(item=>!dismissedReminders.current.has(item.source+item.remindAt));
  const event = personal.find(item=>item.due);
  if(event){setTaskOpener(undefined);setOpenedEvent(event);return;}
  const incoming = tasks.find(task=>task.kind==='request'&&task.requestUnread&&task.status==='open'&&
   task.assigneeUserId===workspace?.currentUserId&&!dismissedRequests.current.has(requestKey(task)));
  if(incoming){setTaskOpener(undefined);setMoveReminder(false);setActive(incoming.id);return;}
  if (!pending.length && !personal.length) return;
  const first = Math.min(...[...pending,...personal].map(item=>Date.parse(item.remindAt)));
  const delay = first - Date.now();
  if (delay < 0 || delay > 45_000) return;
  const timer = window.setTimeout(() => void refresh().catch(() => undefined), delay + 300);
  return () => window.clearTimeout(timer);
 }, [active,creating,openedReminder,openedEvent,reminders,eventReminders,tasks,workspace?.currentUserId,refresh]);
 function close() {
  if (openedReminder) {
   const {taskId,remindAt} = openedReminder;
   dismissedReminders.current.add(taskId + remindAt);
   void request(`/api/tasks/${taskId}/reminder/acknowledge`, {
    method:'POST', body:JSON.stringify({remindAt}),
   }).then(()=>window.dispatchEvent(new Event('workspace-activity-changed'))).catch(() => undefined);
  }
  if (openedEvent) {
   const {source,remindAt}=openedEvent;
   dismissedReminders.current.add(source+remindAt);
   void request('/api/event-reminders/acknowledge',{method:'POST',body:JSON.stringify({source,remindAt})}).catch(()=>undefined);
  }
  if(task?.kind==='request'&&task.requestUnread&&task.assigneeUserId===workspace?.currentUserId){
   const key=requestKey(task);
   dismissedRequests.current.add(key);
   void request('/api/tasks/'+task.id+'/request-seen',{method:'POST'})
    .then(()=>window.dispatchEvent(new Event('workspace-activity-changed'))).catch(()=>dismissedRequests.current.delete(key));
  }
  setOpenedReminder(null);
  setOpenedEvent(null);
  setActive(null);
  setCreating(false);
  setMoveReminder(false);
  setTaskOpener(undefined);
 }
 const task = tasks.find(t=>t.id===(openedReminder?.taskId ?? active));
 function openActivity(id:string,remindAt?:string,opener?:HTMLElement) {
  setMoveReminder(false);
  setTaskOpener(opener);
  if (remindAt) setOpenedReminder({ taskId:id,remindAt,due:true });
  else { setOpenedReminder(null); setActive(id); }
 }
 return <Context.Provider value={{workspace,tasks,loaded,loading,error,refresh,openActivity,dialogBusy:!!(active||creating||openedReminder||openedEvent),openTask:(id,move=false)=>{setMoveReminder(move);setTaskOpener(undefined);setActive(id);},createTask:(source, opener)=>{setContext(source??null);setTaskOpener(opener);setCreating(true);},canCreate}}>{children}<TaskDialogs context={context} task={task} creating={creating} opener={taskOpener} close={close}
  reminder={Boolean(openedReminder)} eventReminder={openedEvent?.context} moveReminder={moveReminder}
  saved={async(id,open=true)=>{setCreating(false);setActive(open ? id : null);if(!open){setTaskOpener(undefined);setSavedReminder(Date.now());}await refresh().catch(() => undefined);}} />
  {savedReminder>0 && <p className="task-reminder-confirmation" role="status">Задача себе сохранена. Напоминание установлено.</p>}
 </Context.Provider>;
}
