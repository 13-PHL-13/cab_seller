import type {BlockContext} from '@/lib/dashboard-model';
import { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';
import { getWorkspace,type Workspace } from '@/lib/workspace-api';
import { workspaceRequest as request,type Task } from '@/lib/collaboration-api';
import { visibleTaskContext } from "../../../api-server/src/lib/task-block";
import TaskDialogs from './TaskDialogs';
import './collaboration.css';
interface Collaboration {workspace:Workspace|null;tasks:Task[];loaded:boolean;loading:boolean;error:string;refresh:()=>Promise<void>;openTask:(id:string)=>void;createTask:(context?:BlockContext, opener?:HTMLElement)=>void;canCreate:boolean}
const Context=createContext<Collaboration|null>(null);
export function useCollaboration(){const value=useContext(Context);if(!value)throw new Error('Missing collaboration provider');return value;}
export default function CollaborationProvider({children}:{children:ReactNode}){
 const [workspace,setWorkspace]=useState<Workspace|null>(null),[tasks,setTasks]=useState<Task[]>([]),[error,setError]=useState(''),[active,setActive]=useState<string|null>(null),[creating,setCreating]=useState(false),[context,setContext]=useState<BlockContext|null>(null);
 const [loaded, setLoaded] = useState(false);
 const [loading, setLoading] = useState(true);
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
   workspaceScope.current = scope;
   setWorkspace(ws);
   const member = ws.members.find(m => m.userId === ws.currentUserId);
   const allowed = ws.role === 'owner' || ws.role === 'admin' || member?.sections.includes('tasks');
   if (!sameScope || !allowed) {
    setTasks([]);
    setLoaded(!allowed);
   } else {
    setTasks(existing => existing.map(task => task.context ? {...task, ...visibleTaskContext(member, task.context)} : task));
   }
   if (allowed) {
    const result = await request<{tasks: Task[]}>('/api/tasks');
    if (version !== requestVersion.current) return;
    setTasks(result.tasks);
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
 const canCreate=!!workspace&&(workspace.role==='owner'||workspace.role==='admin'||!!member?.canIssueTasks);
 const [taskOpener, setTaskOpener] = useState<HTMLElement>();
 return <Context.Provider value={{workspace,tasks,loaded,loading,error,refresh,openTask:id=>{setTaskOpener(undefined);setActive(id);},createTask:(source, opener)=>{setContext(source??null);setTaskOpener(opener);setCreating(true);},canCreate}}>{children}<TaskDialogs context={context} task={tasks.find(t=>t.id===active)} creating={creating} opener={taskOpener} close={()=>{setActive(null);setCreating(false);setTaskOpener(undefined);}} saved={async(id)=>{setCreating(false);setActive(id);await refresh().catch(() => undefined);}} /></Context.Provider>;
}
