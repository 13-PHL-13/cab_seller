import WindowClose from "@/components/WindowClose";
import { createContext,useContext,useEffect,useRef,useState,type ReactNode,type FormEvent } from 'react';
import { Link } from 'wouter';
import { chatReportReference } from '@/lib/report-reference';
import { createPortal } from 'react-dom';
import { Layers,Plus,Send,Sparkles,X } from 'lucide-react';
import { useCollaboration } from './CollaborationProvider';
import { TasksDock } from '@/pages/Tasks';
import { useInvitationCount } from './InvitationInbox';
import { workspaceRequest as request, WorkspaceRequestError, type Chat,type ChatMessage,type AiStatus } from '@/lib/collaboration-api';
import { sendAiAssistantMessage } from '@/lib/marketplace-api';
interface AiContext {chats:Chat[];selected:string|null;messages:ChatMessage[];draft:string;setDraft:(s:string)=>void;select:(id:string)=>void;create:()=>Promise<void>;openBlock:(context:string)=>Promise<void>;send:()=>Promise<void>;rename:(title:string)=>Promise<void>;archive:()=>Promise<void>;busy:boolean;loading:boolean;error:string;status:AiStatus|null;analytics:string;setAnalytics:(s:string)=>void;attached:boolean;attach:(value:boolean)=>void;panelOpen:boolean;setPanelOpen:(value:boolean)=>void;allowed:boolean;contextUnavailable:boolean}
const Context=createContext<AiContext|null>(null);
export function useAiWorkspace(){const value=useContext(Context);if(!value)throw new Error('Missing AI provider');return value;}
export function AiProvider({children}:{children:ReactNode}){
 const {workspace}=useCollaboration();
 const [chats,setChats]=useState<Chat[]>([]),[selected,setSelected]=useState<string|null>(null),[messages,setMessages]=useState<ChatMessage[]>([]),[drafts,setDrafts]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState<AiStatus|null>(null),[analytics,setAnalytics]=useState('{}'),[attached,setAttached]=useState(false),[panelOpen,setPanelOpen]=useState(false);
 const member=workspace?.members.find(m=>m.userId===workspace.currentUserId),allowed=workspace?.aiPilot===true&&(workspace.role==='owner'||workspace.role==='admin'||!!member?.sections.includes('dashboard'));
 const [deniedChat,setDeniedChat]=useState<string|null>(null);
 const selectedChat=chats.find(chat=>chat.id===selected);
 const contextUnavailable=Boolean(selected && (deniedChat===selected || selectedChat?.contextUnavailable));
 const accessRevision=JSON.stringify([member?.storeAccess, member?.sections, member?.canSeeFinance, workspace?.role]);
 const draft=drafts[selected??'new']??'';
 async function refresh(){const result=await request<{chats:Chat[]}>('/api/marketplace/ai-chat/list');setChats(result.chats);return result.chats;}
 useEffect(()=>{
   if(!allowed)return;
   const controller=new AbortController();
   void Promise.all([
     request<AiStatus>('/api/marketplace/ai-status',{signal:controller.signal}),
     request<{chats:Chat[]}>('/api/marketplace/ai-chat/list',{signal:controller.signal}),
   ]).then(([info,list])=>{
     if(controller.signal.aborted)return;
     setStatus(info);
     setChats(list.chats);
     setSelected(list.chats.find(chat=>!chat.archived && !chat.contextUnavailable)?.id??null);
   }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
   return()=>controller.abort();
 },[allowed,workspace?.activeCompanyId]);
 useEffect(()=>{
   if(!allowed)return;
   const controller=new AbortController();
   setLoading(true);
   setAttached(false);
   setError('');
   const path='/api/marketplace/ai-chat'+(selected?'?id='+encodeURIComponent(selected):'');
   void request<{conversationId:string|null;title?:string;messages:ChatMessage[];context?:string}>(path,{signal:controller.signal})
     .then(chat=>{
       if(controller.signal.aborted)return;
       setDeniedChat(null);
       setMessages(chat.messages);
       setAttached(!!chat.context && chat.context!=='{}');
       setChats(list=>list.map(item=>item.id===chat.conversationId
         ? {...item,title:chat.title??item.title,context:chat.context??'{}',contextUnavailable:false} : item));
       if(chat.conversationId!==selected)setSelected(chat.conversationId);
     }).catch(error=>{
       if(controller.signal.aborted)return;
       setMessages([]);
       if(error instanceof WorkspaceRequestError && error.status===403)setDeniedChat(selected);
       setError(error instanceof Error?error.message:'Не удалось открыть переписку.');
     }).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
   return()=>controller.abort();
 },[selected,allowed,workspace?.activeCompanyId,accessRevision]);
 async function create(context='{}'){if(!allowed||busy)return;setError('');setBusy(true);try{const result=await request<{conversationId:string}>('/api/marketplace/ai-chat/new',{method:'POST',body:JSON.stringify({context,title:context==='{}'?'Новый диалог':JSON.parse(context).section??'Аналитика'})});await refresh();setSelected(result.conversationId);setMessages([]);setAttached(context!=='{}');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function send(){
   if(!allowed||busy||loading||contextUnavailable||!draft.trim()||selectedChat?.archived)return;
   const content=draft.trim(), previous=messages;
   const question:ChatMessage={role:'user',content};
   setBusy(true);setError('');setMessages([...previous,question]);
   try{
     const context=attached?(selectedChat?.context&&selectedChat.context!=='{}'?selectedChat.context:analytics):'{}';
     const result=await sendAiAssistantMessage([...previous,question].slice(-10),context,selected);
     setMessages([...previous,question,{role:'assistant',content:result.answer}]);
     setDrafts(current=>({...current,[selected??'new']:'',[result.conversationId]:''}));
     if(selected!==result.conversationId)setSelected(result.conversationId);
     await refresh();
     void request<AiStatus>('/api/marketplace/ai-status').then(setStatus).catch(()=>undefined);
   }catch(error){
     if(error instanceof WorkspaceRequestError && error.status===403){
       setMessages([]);setAttached(false);
       const list=await refresh().catch(()=>null);
       if(!list || list.find(chat=>chat.id===selected)?.contextUnavailable)setDeniedChat(selected);
       else setMessages(previous);
     }else setMessages(previous);
     setError(error instanceof Error?error.message:'Не удалось получить ответ ИИ.');
   }finally{setBusy(false);}
 }
 async function modify(update:Record<string,unknown>){if(!allowed||!selected||busy)return;setError('');try{await request('/api/marketplace/ai-chat/'+selected,{method:'PATCH',body:JSON.stringify(update)});await refresh();}catch(e){setError((e as Error).message);}}
 return <Context.Provider value={{chats,selected,messages:contextUnavailable?[]:messages,draft,setDraft:value=>setDrafts(d=>({...d,[selected??'new']:value})),select:id=>{if(!busy&&selected!==id){setLoading(true);setAttached(false);setMessages([]);setSelected(id);}},create,openBlock:async(context)=>{await create(context);setPanelOpen(true);},send,rename:title=>modify({title}),archive:()=>modify({archived:!selectedChat?.archived}),busy,loading,error,status,analytics,setAnalytics,attached:attached&&!contextUnavailable,attach:value=>{if(!contextUnavailable)setAttached(value);},panelOpen,setPanelOpen,allowed,contextUnavailable}}>{children}</Context.Provider>;
}
function analyticsSource(ai: AiContext): { section?: string; stores?: string; period?: string; reference?: string;
  at?: string; sourceUpdatedAt?: string; partial?: boolean; data?: unknown; finances?: unknown;
  coverage?: Array<{ excluded?: unknown[] }> } {
  const saved = ai.chats.find(chat => chat.id === ai.selected)?.context;
  try { return JSON.parse(saved && saved !== '{}' ? saved : ai.analytics) ?? {}; }
  catch { return {}; }
}

function Messages(){const ai=useAiWorkspace();const source=analyticsSource(ai);const {href:reference,periodUnknown}=chatReportReference(source.reference,source.period);const ref=useRef<HTMLDivElement>(null);useEffect(()=>{const el=ref.current;if(el)el.scrollTop=el.scrollHeight;},[ai.messages,ai.busy]);return <div className="chat-messages" ref={ref} role="log" aria-label="Переписка" aria-live="polite">{ai.attached&&<div className="ai-source-preview"><strong>Прикреплена аналитика</strong><p>{source.section??'Данные выбранного раздела'}</p><p>{[source.stores,source.period].filter(Boolean).join(' · ')}</p>{periodUnknown && <p>Точные даты исходного отчёта не сохранились. Сведения снимка доступны в переписке.</p>}{reference && <Link href={reference}>{periodUnknown ? 'Открыть текущие данные блока' : 'Открыть блок'}</Link>}</div>}{ai.loading?<p className="gpt-empty">Загружаем переписку…</p>:ai.messages.length?ai.messages.map((m,i)=><div className={`chat-bubble ${m.role}`} key={i}><span className="bubble-label">{m.role==='user'?'Вы':ai.status?.model||'ИИ-помощник'}</span>{m.content}</div>):<p className="gpt-empty">Обсудите идею, подготовьте текст или задайте любой вопрос.</p>}{ai.busy&&<p className="gpt-empty">Формирую ответ…</p>}{ai.error&&<p role="alert" className="task-error">{ai.error}</p>}</div>;}
function Composer({ full = false }: { full?: boolean }) {
  const ai = useAiWorkspace();
  const disabled = ai.busy || ai.loading || ai.contextUnavailable || !!ai.chats.find(chat => chat.id === ai.selected)?.archived;
  const source = analyticsSource(ai);
  const id = full ? 'gpt-input' : 'chat-input';
  const attachmentTime = Date.parse(source.sourceUpdatedAt ?? source.at ?? '');
  return <>
    {ai.attached ? <details className="chat-context">
      <summary><Layers size={13} aria-hidden="true" /> Прикреплённые данные · {source.section ?? 'Аналитика'}</summary>
      <ul>
        {source.stores && <li>Магазины · {source.stores}</li>}
        {source.period && <li>Период · {source.period}</li>}
        {source.data != null && <li>Показатели выбранного блока</li>}
        {source.finances != null && <li>Финансовая сводка</li>}
        {(source.partial === true || Array.isArray(source.coverage) && source.coverage.some(item => item?.excluded?.length)) &&
          <li>Часть данных за выбранный период пока недоступна</li>}
        {Number.isFinite(attachmentTime) && <li>{source.sourceUpdatedAt ? 'Данные выгружены' : 'Снимок сформирован'} {' '}
          {new Date(attachmentTime).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} МСК</li>}
      </ul>
    </details> : <div className="chat-context">Обычный чат · без данных магазинов</div>}
    <form className="chat-form" onSubmit={(event: FormEvent) => { event.preventDefault(); void ai.send(); }}>
      {ai.attached && <button className="ai-context-cancel" type="button" onClick={() => ai.attach(false)}>Убрать аналитику</button>}
      <label htmlFor={id}>Ваш вопрос</label>
      <div className="chat-input-wrap">
        <textarea id={id} rows={3} maxLength={2000} placeholder="Напишите сообщение…" value={ai.draft}
          disabled={disabled} onChange={event => ai.setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault(); void ai.send();
            }
          }} />
        <button className="send-button" aria-label={ai.error ? 'Повторить отправку' : 'Отправить вопрос'} disabled={disabled || !ai.draft.trim()}>
          <Send size={17} />
        </button>
      </div>
      {ai.error && ai.draft.trim() && <span className="chat-disclaimer">Текст сохранён. Можно повторить отправку.</span>}
      <span className="chat-disclaimer">{ai.status?.configured ? 'Ответы ИИ могут содержать ошибки' :
        'Подключите ИИ в разделе «Подключения API → ИИ-помощник»'}</span>
    </form>
  </>;
}
function AiAvailability() {
  return <section className="card ai-availability">
    <strong>В разработке</strong>
    <p>Готовим ИИ-помощника для работы с данными магазина и повседневными задачами.</p>
  </section>;
}

export function AiPanel({ mobileOpen, onClose }: { mobileOpen: boolean; onClose: () => void }) {
  const ai = useAiWorkspace();
  const invitations = useInvitationCount();
  return (
    <aside id="workspace-assistant" className={`prototype-ai ai-panel${mobileOpen ? ' open' : ''}`}
      role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen || undefined}
      aria-label="ИИ и поручения">
      <div className={`ai-header${ai.allowed ? '' : ' ai-header-tasks-only'}`}>
        <button type="button" className="mobile-panel-close window-close" aria-label="Закрыть правую панель" onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
        <h2><Sparkles size={19} aria-hidden="true" />{ai.status?.model || 'ИИ-помощник'}</h2>
        {ai.allowed && <>
          <div className="ai-actions">
            <button className="icon-button" aria-label="Новый чат" disabled={ai.busy} onClick={() => void ai.create()}>
              <Plus size={16} aria-hidden="true" />
            </button>
          </div>
        </>}
      </div>
      {ai.allowed && <>
        <div className="ai-token-balance">
          <div><span>Осталось</span><strong>{ai.status?.balance != null ? ai.status.balance.toLocaleString('ru-RU', { style: 'currency', currency: 'RUB' }) : 'Нет данных'}</strong></div>
          <div><span>Действуют до</span><time>{ai.status?.expiresAt ? new Date(ai.status.expiresAt).toLocaleDateString('ru-RU') : 'Не указано'}</time></div>
          <small>{ai.status?.balance != null ? 'Баланс RouterAI · рубли' : 'Баланс провайдера пока недоступен'} · Токены: {ai.status?.tokensRemaining ?? 'Нет данных'}{ai.status?.tokenLimit != null ? ` · Ваш лимит: ${ai.status.tokenLimit.toLocaleString('ru-RU')}` : ''}</small>
        </div>
        <div className="compact-chat-tools">
          <select aria-label="Текущий чат" value={ai.selected ?? ''} disabled={ai.busy} onChange={event => ai.select(event.target.value)}>
            <option value="" disabled>Новый чат</option>
            {ai.chats.filter(chat => !chat.archived || chat.id === ai.selected).map(chat => (
              <option value={chat.id} key={chat.id}>{chat.title}{chat.archived ? ' · архив' : ''}</option>
            ))}
          </select>
          <Link href="/chats">Открыть полностью</Link>
        </div>
        <Messages />
        <Composer />
      </>}
      {!ai.allowed && <AiAvailability />}
      {invitations > 0 && <Link className="btn btn-card-action" href="/invitations" onClick={onClose}>Приглашения в команду · {invitations}</Link>}
      <TasksDock />
    </aside>
  );
}
export default function ChatsPage(){const ai=useAiWorkspace(),[archive,setArchive]=useState(false),[search,setSearch]=useState(''),[rename,setRename]=useState(false),[title,setTitle]=useState('');const chat=ai.chats.find(c=>c.id===ai.selected);const filter=search.trim().toLocaleLowerCase('ru');const visible=ai.chats.filter(c=>c.archived===archive&&c.title.toLocaleLowerCase('ru').includes(filter));if (!ai.allowed) return <div className="page prototype-ai"><h1>Чаты с ИИ</h1><AiAvailability /></div>;return <div className="page prototype-ai full-chats"><header className="task-page-heading"><div><h1>Чаты с ИИ</h1><p>{ai.status?.model||'ИИ-помощник'}</p></div><button className="task-primary" disabled={ai.busy} onClick={()=>void ai.create()}><Plus size={16}/>Новый чат</button></header><div className="gpt-workspace"><aside className="gpt-list"><input aria-label="Поиск чатов" placeholder="Найти чат…" value={search} onChange={e=>setSearch(e.target.value)}/><button className="task-secondary" aria-pressed={archive} onClick={()=>setArchive(!archive)}>{archive?'Активные чаты':'Архив чатов'}</button>{!visible.length && <div role="status"><p>{filter ? 'Чаты не найдены.' : archive ? 'В архиве пока нет чатов.' : 'Пока нет активных чатов.'}</p>{filter && <button type="button" className="task-secondary" onClick={()=>setSearch('')}>Сбросить поиск</button>}</div>}{visible.map(c=><button className={`gpt-chat-item ${c.id===ai.selected?'selected':''}`} key={c.id} disabled={ai.busy} onClick={()=>ai.select(c.id)}><strong>{c.title}</strong><span>{c.context==='{}'?'Обычный чат':'С аналитикой'}</span></button>)}</aside><section className="gpt-current"><header><h2>{chat?.title??'Новый чат'}</h2><div><button disabled={!chat||ai.busy} onClick={()=>{setTitle(chat?.title??'');setRename(true);}}>Переименовать</button><button disabled={!chat||ai.busy} onClick={()=>void ai.archive()}>{chat?.archived?'Вернуть из архива':'В архив'}</button><button disabled={ai.busy} onClick={()=>ai.attach(!ai.attached)}>{ai.attached?'Убрать аналитику':'Добавить аналитику'}</button></div></header><Messages/><Composer full/></section></div>{rename&&<RenameDialog title={title} setTitle={setTitle} save={()=>ai.rename(title).then(()=>setRename(false))} close={()=>setRename(false)}/>}</div>;}

function RenameDialog({title,setTitle,save,close}:{title:string;setTitle:(s:string)=>void;save:()=>Promise<void>;close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);useEffect(()=>{const previous=document.activeElement as HTMLElement|null;ref.current?.showModal();return()=>{ref.current?.close();previous?.focus();};},[]);
 return createPortal(<dialog ref={ref} className="gpt-dialog prototype-ai" aria-labelledby="gpt-rename-title" onCancel={e=>{e.preventDefault();close();}}><div className="window-title"><h2 id="gpt-rename-title">Название чата</h2><WindowClose onClose={close}/></div><form onSubmit={e=>{e.preventDefault();void save();}}><label htmlFor="gpt-name">Название</label><input id="gpt-name" value={title} onChange={e=>setTitle(e.target.value)} required maxLength={120}/><footer><button className="task-secondary" type="button" onClick={close}>Отмена</button><button className="task-primary">Сохранить</button></footer></form></dialog>,document.body);
}
