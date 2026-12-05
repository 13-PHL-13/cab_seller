import { createContext,useContext,useEffect,useRef,useState,type ReactNode,type FormEvent } from 'react';
import { Link } from 'wouter';
import { createPortal } from 'react-dom';
import { Layers,Plus,Send,Sparkles,X } from 'lucide-react';
import { useCollaboration } from './CollaborationProvider';
import { TasksDock } from '@/pages/Tasks';
import { useInvitationCount } from './InvitationInbox';
import { workspaceRequest as request,type Chat,type ChatMessage,type AiStatus } from '@/lib/collaboration-api';
import { sendAiAssistantMessage } from '@/lib/marketplace-api';
interface AiContext {chats:Chat[];selected:string|null;messages:ChatMessage[];draft:string;setDraft:(s:string)=>void;select:(id:string)=>void;create:()=>Promise<void>;openBlock:(context:string)=>Promise<void>;send:()=>Promise<void>;rename:(title:string)=>Promise<void>;archive:()=>Promise<void>;busy:boolean;loading:boolean;error:string;status:AiStatus|null;analytics:string;setAnalytics:(s:string)=>void;attached:boolean;attach:(value:boolean)=>void;panelOpen:boolean;setPanelOpen:(value:boolean)=>void;allowed:boolean}
const Context=createContext<AiContext|null>(null);
export function useAiWorkspace(){const value=useContext(Context);if(!value)throw new Error('Missing AI provider');return value;}
export function AiProvider({children}:{children:ReactNode}){
 const {workspace}=useCollaboration();
 const [chats,setChats]=useState<Chat[]>([]),[selected,setSelected]=useState<string|null>(null),[messages,setMessages]=useState<ChatMessage[]>([]),[drafts,setDrafts]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState(''),[status,setStatus]=useState<AiStatus|null>(null),[analytics,setAnalytics]=useState('{}'),[attached,setAttached]=useState(false),[panelOpen,setPanelOpen]=useState(false);
 const member=workspace?.members.find(m=>m.userId===workspace.currentUserId),allowed=!!workspace&&(workspace.role==='owner'||workspace.role==='admin'||!!member?.sections.includes('dashboard'));
 const selectedRef=useRef(selected);selectedRef.current=selected;
 const draft=drafts[selected??'new']??'';
 async function refresh(){const result=await request<{chats:Chat[]}>('/api/marketplace/ai-chat/list');setChats(result.chats);return result.chats;}
 async function load(id:string|null){setLoading(true);setError('');try{const chat=await request<{conversationId:string|null;messages:ChatMessage[];context?:string}>('/api/marketplace/ai-chat'+(id?'?id='+encodeURIComponent(id):''));if(id===selectedRef.current){setMessages(chat.messages);setAttached(!!chat.context&&chat.context!=='{}');if(chat.conversationId!==id)setSelected(chat.conversationId);}}catch(e){setError((e as Error).message);}finally{setLoading(false);}}
 useEffect(()=>{if(!allowed)return;let current=true;void Promise.all([request<AiStatus>('/api/marketplace/ai-status'),request<{chats:Chat[]}>('/api/marketplace/ai-chat/list')]).then(([info,list])=>{if(!current)return;setStatus(info);setChats(list.chats);setSelected(list.chats.find(c=>!c.archived)?.id??null);}).catch(e=>{if(current)setError(e.message);});return()=>{current=false;};},[allowed,workspace?.activeCompanyId]);
 useEffect(()=>{if(allowed)void load(selected);},[selected,allowed]);
 async function create(context='{}'){if(busy)return;setError('');setBusy(true);try{const result=await request<{conversationId:string}>('/api/marketplace/ai-chat/new',{method:'POST',body:JSON.stringify({context,title:context==='{}'?'Новый диалог':JSON.parse(context).section??'Аналитика'})});await refresh();setSelected(result.conversationId);setMessages([]);setAttached(context!=='{}');}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function send(){if(busy||loading||!draft.trim()||chats.find(c=>c.id===selected)?.archived)return;const content=draft.trim();const previous=messages;setBusy(true);setError('');setMessages([...previous,{role:'user',content}]);try{const chat=chats.find(c=>c.id===selected);const context=attached?(chat?.context&&chat.context!=='{}'?chat.context:analytics):'{}';const result=await sendAiAssistantMessage([...previous,{role:'user' as const,content}].slice(-10),context,selected);setMessages([...previous,{role:'user',content},{role:'assistant',content:result.answer}]);setDrafts(d=>({...d,[selected??'new']:'',[result.conversationId]:''}));if(selected!==result.conversationId)setSelected(result.conversationId);await refresh();void request<AiStatus>('/api/marketplace/ai-status').then(setStatus).catch(()=>undefined);}catch(e){setMessages(previous);setError((e as Error).message);}finally{setBusy(false);}}
 async function modify(update:Record<string,unknown>){if(!selected||busy)return;setError('');try{await request('/api/marketplace/ai-chat/'+selected,{method:'PATCH',body:JSON.stringify(update)});await refresh();}catch(e){setError((e as Error).message);}}
 return <Context.Provider value={{chats,selected,messages,draft,setDraft:value=>setDrafts(d=>({...d,[selected??'new']:value})),select:id=>{if(!busy)setSelected(id);},create,openBlock:async(context)=>{await create(context);setPanelOpen(true);},send,rename:title=>modify({title}),archive:()=>modify({archived:!chats.find(c=>c.id===selected)?.archived}),busy,loading,error,status,analytics,setAnalytics,attached,attach:setAttached,panelOpen,setPanelOpen,allowed}}>{children}</Context.Provider>;
}
function analyticsSource(ai: AiContext): { section?: string; stores?: string; period?: string; reference?: string;
  at?: string; sourceUpdatedAt?: string; data?: unknown; finances?: unknown } {
  const saved = ai.chats.find(chat => chat.id === ai.selected)?.context;
  try { return JSON.parse(saved && saved !== '{}' ? saved : ai.analytics) ?? {}; }
  catch { return {}; }
}

function Messages(){const ai=useAiWorkspace();const source=analyticsSource(ai);const ref=useRef<HTMLDivElement>(null);useEffect(()=>{const el=ref.current;if(el)el.scrollTop=el.scrollHeight;},[ai.messages,ai.busy]);return <div className="chat-messages" ref={ref} role="log" aria-label="Переписка" aria-live="polite">{ai.attached&&<div className="ai-source-preview"><strong>Прикреплена аналитика</strong><p>{source.section??'Данные выбранного раздела'}</p><p>{[source.stores,source.period].filter(Boolean).join(' · ')}</p>{source.reference&&/^(?:\/\?block=|\/(?:costs|unit)\?)/.test(source.reference)&&<Link href={source.reference}>Открыть блок</Link>}</div>}{ai.loading?<p className="gpt-empty">Загружаем переписку…</p>:ai.messages.length?ai.messages.map((m,i)=><div className={`chat-bubble ${m.role}`} key={i}><span className="bubble-label">{m.role==='user'?'Вы':ai.status?.model||'ИИ-помощник'}</span>{m.content}</div>):<p className="gpt-empty">Обсудите идею, подготовьте текст или задайте любой вопрос.</p>}{ai.busy&&<p className="gpt-empty">Формирую ответ…</p>}{ai.error&&<p role="alert" className="task-error">{ai.error}</p>}</div>;}
function Composer({ full = false }: { full?: boolean }) {
  const ai = useAiWorkspace();
  const disabled = ai.busy || ai.loading || !!ai.chats.find(chat => chat.id === ai.selected)?.archived;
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
export function AiPanel({ mobileOpen, onClose }: { mobileOpen: boolean; onClose: () => void }) {
  const ai = useAiWorkspace();
  const invitations = useInvitationCount();
  return (
    <aside id="workspace-assistant" className={`prototype-ai ai-panel${mobileOpen ? ' open' : ''}`}
      role={mobileOpen ? 'dialog' : undefined} aria-modal={mobileOpen || undefined}
      aria-label={ai.allowed ? 'ИИ и поручения' : 'Поручения'}>
      <div className={`ai-header${ai.allowed ? '' : ' ai-header-tasks-only'}`}>
        <button type="button" className="mobile-panel-close" aria-label="Закрыть правую панель" onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
        {ai.allowed && <>
          <h2><Sparkles size={19} aria-hidden="true" />{ai.status?.model || 'ИИ-помощник'}</h2>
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
      {invitations > 0 && <Link className="btn btn-card-action" href="/invitations" onClick={onClose}>Приглашения в команду · {invitations}</Link>}
      <TasksDock />
    </aside>
  );
}
export default function ChatsPage(){const ai=useAiWorkspace(),[archive,setArchive]=useState(false),[search,setSearch]=useState(''),[rename,setRename]=useState(false),[title,setTitle]=useState('');const chat=ai.chats.find(c=>c.id===ai.selected);if(!ai.allowed)return <div className="page">У вашей роли нет доступа к ИИ.</div>;return <div className="page prototype-ai full-chats"><header className="task-page-heading"><div><h1>Чаты с ИИ</h1><p>{ai.status?.model||'ИИ-помощник'}</p></div><button className="task-primary" disabled={ai.busy} onClick={()=>void ai.create()}><Plus size={16}/>Новый чат</button></header><div className="gpt-workspace"><aside className="gpt-list"><input aria-label="Поиск чатов" placeholder="Найти чат…" value={search} onChange={e=>setSearch(e.target.value)}/><button className="task-secondary" aria-pressed={archive} onClick={()=>setArchive(!archive)}>{archive?'Активные чаты':'Архив чатов'}</button>{ai.chats.filter(c=>c.archived===archive&&c.title.toLocaleLowerCase('ru').includes(search.toLocaleLowerCase('ru'))).map(c=><button className={`gpt-chat-item ${c.id===ai.selected?'selected':''}`} key={c.id} disabled={ai.busy} onClick={()=>ai.select(c.id)}><strong>{c.title}</strong><span>{c.context==='{}'?'Обычный чат':'С аналитикой'}</span></button>)}</aside><section className="gpt-current"><header><h2>{chat?.title??'Новый чат'}</h2><div><button disabled={!chat||ai.busy} onClick={()=>{setTitle(chat?.title??'');setRename(true);}}>Переименовать</button><button disabled={!chat||ai.busy} onClick={()=>void ai.archive()}>{chat?.archived?'Вернуть из архива':'В архив'}</button><button disabled={ai.busy} onClick={()=>ai.attach(!ai.attached)}>{ai.attached?'Убрать аналитику':'Добавить аналитику'}</button></div></header><Messages/><Composer full/></section></div>{rename&&<RenameDialog title={title} setTitle={setTitle} save={()=>ai.rename(title).then(()=>setRename(false))} close={()=>setRename(false)}/>}</div>;}

function RenameDialog({title,setTitle,save,close}:{title:string;setTitle:(s:string)=>void;save:()=>Promise<void>;close:()=>void}){
 const ref=useRef<HTMLDialogElement>(null);useEffect(()=>{const previous=document.activeElement as HTMLElement|null;ref.current?.showModal();return()=>{ref.current?.close();previous?.focus();};},[]);
 return createPortal(<dialog ref={ref} className="gpt-dialog prototype-ai" aria-labelledby="gpt-rename-title" onCancel={e=>{e.preventDefault();close();}}><h2 id="gpt-rename-title">Название чата</h2><form onSubmit={e=>{e.preventDefault();void save();}}><label htmlFor="gpt-name">Название</label><input id="gpt-name" value={title} onChange={e=>setTitle(e.target.value)} required maxLength={120}/><footer><button className="task-secondary" type="button" onClick={close}>Отмена</button><button className="task-primary">Сохранить</button></footer></form></dialog>,document.body);
}
