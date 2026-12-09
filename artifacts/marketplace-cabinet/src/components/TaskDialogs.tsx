import { internalReportReference } from '@/lib/report-reference';
import { Link } from 'wouter';
import type {BlockContext} from '@/lib/dashboard-model';
import TaskSnapshot from './TaskSnapshot';
import { useEffect,useId,useRef,useState,type FormEvent,type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useCollaboration } from './CollaborationProvider';
import { workspaceRequest as request,deadline,reminderDateTime,taskStatuses,type Task } from '@/lib/collaboration-api';
import { mayReceiveBlock } from "../../../api-server/src/lib/task-block";
import { formatMoscowDateTime } from '@/lib/format';

function TaskContextPreview({ context }: { context: BlockContext }) {
 const recorded = context.sourceUpdatedAt ?? context.image?.at;
 return <section className="task-context-chart">
  <strong>{context.section}</strong>
  <p>{[context.stores, context.period].filter(Boolean).join(' · ')}</p>
  {recorded && <p>{context.sourceUpdatedAt ? 'Данные выгружены' : 'Снимок сформирован'} · {formatMoscowDateTime(recorded)}</p>}
  {context.partial && <p>Часть данных за выбранный период пока недоступна.</p>}
  {context.image && <TaskSnapshot image={context.image} title={context.section} />}
 </section>;
}
function Modal({children,close,creating,opener}:{children:ReactNode;close:()=>void;creating:boolean;opener?:HTMLElement}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{const focus=opener??document.activeElement as HTMLElement|null;const element=ref.current;const overflow=document.body.style.overflow;element?.showModal();document.body.style.overflow='hidden';return()=>{element?.close();document.body.style.overflow=overflow;requestAnimationFrame(()=>focus?.focus());};},[]);
 return createPortal(<dialog id={creating?'task-create-dialog':'task-dialog'} className="prototype-dialog" aria-labelledby="task-modal-title" ref={ref} onCancel={e=>{e.preventDefault();close();}}>{children}</dialog>,document.body);
}
export default function TaskDialogs({task,creating,close,saved,context,opener,reminder,moveReminder,eventReminder}:{context:BlockContext|null;task?:Task;creating:boolean;close:()=>void;saved:(id:string,open?:boolean)=>Promise<void>;opener?:HTMLElement;reminder:boolean;moveReminder:boolean;eventReminder?:BlockContext}){
 if(eventReminder){
  const reference=internalReportReference(eventReminder.reference);
  return <Modal key={eventReminder.sourceKey} creating={false} close={close} opener={opener}>
   <header className="task-dialog-head"><div><span className="task-id">Напоминание о задаче</span>
    <h2 id="task-modal-title">{eventReminder.section}</h2></div>
    <button type="button" className="task-close" aria-label="Закрыть напоминание" onClick={close}><X size={20}/></button>
   </header>
   <div className="task-conversation">
    <TaskContextPreview context={eventReminder}/>
    {reference && <Link className="btn btn-outline" href={reference} onClick={close}>Открыть событие →</Link>}
   </div>
  </Modal>;
 }
 if(!task&&!creating)return null;
 return <Modal key={creating?'create':task!.id} creating={creating} close={close} opener={opener}><TaskContents context={context} task={task} close={close} saved={saved} reminder={reminder} moveReminder={moveReminder}/></Modal>;
}
export function ReminderFields({enabled,required,onChange,moving}:{
 enabled:boolean; required?:boolean; onChange:(enabled:boolean)=>void; moving?:boolean;
}){
 return <fieldset className="task-reminder-fields">
  <legend>{moving ? 'Перенести на' : 'Напомнить'}</legend>
  {!moving && <label className="task-reminder-toggle"><input type="checkbox" checked={enabled} disabled={required} onChange={event=>onChange(event.target.checked)}/>
   {required ? 'Обязательно для задачи себе' : 'Установить напоминание'}</label>}
  <div className="task-form-row">
   <label>Дата напоминания<input type="date" name="reminderDate" disabled={!enabled} required={enabled}/></label>
   <label>Время напоминания<input type="time" name="reminderTime" step={60} disabled={!enabled} required={enabled}/></label>
  </div>
  <p className="task-help">Время Екатеринбурга (UTC+5). Напоминание откроется в кабинете.</p>
 </fieldset>;
}
function TaskContents({task,close,saved,context,reminder,moveReminder}:{context:BlockContext|null;task?:Task;close:()=>void;saved:(id:string,open?:boolean)=>Promise<void>;reminder:boolean;moveReminder:boolean}){
 const {workspace,refresh}=useCollaboration(),id=useId();
 const [comment,setComment]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),[delegating,setDelegating]=useState(false),[target,setTarget]=useState('');
 const current=workspace?.currentUserId;
 const [assignee,setAssignee]=useState('');
 const [remind,setRemind]=useState(false);
 const [moving,setMoving]=useState(moveReminder);
 const reminderForm=useRef<HTMLFormElement>(null);
 useEffect(()=>{if(moving){reminderForm.current?.scrollIntoView({block:'nearest'});reminderForm.current?.querySelector('input')?.focus({preventScroll:true});}},[moving]);
 const [reminderStatus,setReminderStatus]=useState('');
 const self=Boolean(assignee && assignee===current);
 const reminderEnabled=self||remind;
 const reportLink=internalReportReference(task?.context?.reference);
 const [withAnalytics, setWithAnalytics] = useState(Boolean(context));
 const source=task ? task.context : withAnalytics ? context : null;
 const people=workspace?.members.filter(m=>m.userId!==current&&(['owner','admin'].includes(m.role)||m.sections.includes('tasks'))&&
   (!source||mayReceiveBlock(m,{...source,storeIds:source.storeIds??[]})))??[];
 const canAssignOthers=workspace?.role==='owner'||workspace?.role==='admin'||!!workspace?.members.find(member=>member.userId===current)?.canIssueTasks;
 const mine=task?.assigneeUserId===current,working=mine&&!!task&&['open','in_progress','revision'].includes(task.status),review=task?.createdBy===current&&task?.status==='review';
 async function run(fn:()=>Promise<string>,open=true){setBusy(true);setError('');try{const taskId=await fn();await saved(taskId,open);setComment('');setDelegating(false);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function create(e:FormEvent<HTMLFormElement>){e.preventDefault();const f=new FormData(e.currentTarget);await run(async()=>{const result=await request<Task>('/api/tasks',{method:'POST',body:JSON.stringify({...Object.fromEntries(f),context:source})});return result.id;},!self);}
 async function saveReminder(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const fields=new FormData(event.currentTarget);
  setBusy(true);setError('');setReminderStatus('');
  try {
   await request(`/api/tasks/${task!.id}/reminder`,{method:'PUT',body:JSON.stringify(Object.fromEntries(fields))});
   setReminderStatus(moving ? 'Напоминание перенесено.' : 'Напоминание установлено.');
   setRemind(false);
   setMoving(false);
   void refresh().catch(()=>undefined);
  } catch(reason){setError((reason as Error).message);}
  finally{setBusy(false);}
 }
 async function action(action:string){await run(async()=>{await request(`/api/tasks/${task!.id}`,{method:'PATCH',body:JSON.stringify({action,body:comment,assigneeUserId:target})});return task!.id;});}
 async function send(e:FormEvent){e.preventDefault();await run(async()=>{await request(`/api/tasks/${task!.id}/messages`,{method:'POST',body:JSON.stringify({body:comment})});return task!.id;});}
 const tomorrow=new Date(Date.now()+86400000).toLocaleDateString('en-CA',{timeZone:'Asia/Yekaterinburg'});
 return <><header className="task-dialog-head"><div><span className="task-id">{reminder?'Напоминание о задаче':task?'Чат поручения':context?'Из аналитики':'Без привязки к аналитике'}</span><h2 id="task-modal-title">{task?.title??'Новое поручение'}</h2><p>{workspace?.companies.find(c=>c.id===workspace.activeCompanyId)?.name}</p></div><button className="task-close" onClick={close} aria-label="Закрыть поручение" disabled={busy}><X size={20}/></button></header>
 {!task?<form className="task-create-form" onSubmit={create} autoComplete="off">{context && <label><input type="checkbox" checked={withAnalytics} onChange={event => setWithAnalytics(event.target.checked)} /> Прикрепить аналитику</label>}{source && <TaskContextPreview context={source} />}<fieldset disabled={busy} className="task-required-fields"><p className="task-required-note">Поля с красной рамкой обязательны</p><label>Поручение <span className="task-required-mark" aria-hidden="true">*</span><input name="title" required maxLength={160} placeholder="Что нужно сделать?"/></label><div className="task-form-row"><label>Исполнитель <span className="task-required-mark" aria-hidden="true">*</span><select name="assigneeUserId" required value={assignee} onChange={event=>setAssignee(event.target.value)}><option value="" disabled>Выберите исполнителя</option>{current&&<option value={current}>Задача себе (напоминание)</option>}{canAssignOthers&&people.map(p=><option key={p.userId} value={p.userId}>{p.email}</option>)}</select></label><label>Дата выполнения <span className="task-required-mark" aria-hidden="true">*</span><input type="date" name="dueDate" defaultValue={tomorrow} aria-describedby="task-deadline-zone" required/></label></div><p className="task-help" id="task-deadline-zone">Срок по времени Екатеринбурга (UTC+5). Если время пропустить, поручение можно выполнить до конца выбранного дня.</p></fieldset><fieldset disabled={busy} className="task-optional-fields"><p className="task-fields-caption">Дополнительно <span>(не обязательно)</span></p><label>Описание и ожидаемый результат<textarea name="description" rows={2} maxLength={4000} placeholder="Что проверить и какой результат предоставить?"/></label><label className="task-time-field">Время выполнения<input type="time" name="dueTime" aria-describedby="task-deadline-zone"/></label></fieldset><ReminderFields enabled={reminderEnabled} required={self} onChange={setRemind}/>
 {reminderEnabled && !self && <p className="task-help">Напоминание получит выбранный исполнитель.</p>}
 {error&&<p className="task-error" role="alert">{error}</p>}
 <div className="task-compose-actions">
  {!self && <button className="task-primary" disabled={busy}>Направить поручение</button>}
  <button className={self ? 'task-primary' : 'task-secondary'} disabled={busy||!reminderEnabled}>Установить напоминание</button>
 </div></form>:<>
 <div className="task-dialog-tools"><span className={`task-status task-status-${task.status}`}>{taskStatuses[task.status]}</span>{working&&<button className="task-secondary" disabled={busy} onClick={()=>setDelegating(!delegating)}>Перепоручить</button>}{mine&&task.status==='open'&&<button className="task-secondary" disabled={busy} onClick={()=>void action('start')}>Взять в работу</button>}</div>
 {task.contextUnavailable&&<p className="task-help" role="status">Для вложенного отчёта нужны права на раздел и магазины. Запросите доступ у владельца компании.</p>}
 {delegating&&<form className="task-delegate" onSubmit={e=>{e.preventDefault();void action('delegate');}}><label>Новый исполнитель<select required value={target} onChange={e=>setTarget(e.target.value)}><option value="">Выберите исполнителя</option>{people.filter(p=>p.userId!==task.createdBy).map(p=><option value={p.userId} key={p.userId}>{p.email}</option>)}</select></label><button className="task-primary" disabled={busy||!target}>Перепоручить</button></form>}
 <div className="task-conversation" role="log" aria-label="Чат поручения">{task.context && <TaskContextPreview context={task.context} />}<article className="task-brief"><strong>Информация о поручении</strong><p>{task.description}</p><dl><div><dt>Постановщик</dt><dd>{task.creatorEmail??'Участник компании'}</dd></div><div><dt>Исполнитель</dt><dd>{task.assigneeEmail??'Не назначен'}</dd></div><div><dt>Напоминание</dt><dd>{task.remindAt ? reminderDateTime.format(new Date(task.remindAt)) + ' по Екатеринбургу' : '—'}</dd></div><div><dt>Срок выполнения</dt><dd>{deadline(task)}</dd></div>{task.context&&<><div><dt>Магазин</dt><dd>{task.context.stores}</dd></div><div><dt>Аналитика</dt><dd>{reportLink?<Link href={reportLink} onClick={close}>{task.context.section} · {task.context.period}</Link>:<>{task.context.section} · {task.context.period}</>}</dd></div></>}</dl></article>{task.messages.map(m=><article key={m.id} className={`task-message ${m.type==='status'?'task-system':m.authorUserId===current?'task-own':''}`}><div><strong>{m.authorEmail??'Участник'}</strong><time>{new Date(m.createdAt).toLocaleString('ru-RU',{timeZone:'Asia/Yekaterinburg'})}</time></div><p>{m.body}</p></article>)}</div>
 <form className="task-composer" onSubmit={send}><label htmlFor={id}>Комментарий</label><textarea id={id} value={comment} onChange={e=>setComment(e.target.value)} rows={3} maxLength={4000} placeholder="Напишите сообщение или результат выполнения…" disabled={busy}/>{error&&<p role="alert" className="task-error">{error}</p>}<div className="task-compose-actions"><button className="task-secondary" disabled={busy||!comment.trim()}>Направить комментарий</button>{working&&<button className="task-primary" type="button" disabled={busy||!comment.trim()} onClick={()=>void action('submit')}>Выполнить поручение и направить комментарий</button>}</div>{working&&<p className="task-help">После выполнения поручение поступит постановщику на проверку.</p>}{review&&<><div className="task-review-actions"><button className="task-primary" type="button" disabled={busy} onClick={()=>void action('accept')}>Принять результат</button><button className="task-secondary" type="button" disabled={busy||!comment.trim()} onClick={()=>void action('revise')}>Вернуть на доработку</button></div><p className="task-help">Для возврата на доработку напишите, что нужно исправить.</p></>}</form>
 {!['completed','archived'].includes(task.status) && <div className="task-reminder-form">
  {task.remindAt && !moving ? <button type="button" className="task-secondary" disabled={busy}
    onClick={()=>{setError('');setMoving(true);}}>Перенести напоминание</button> :
    <form ref={reminderForm} onSubmit={saveReminder}>
      <ReminderFields enabled={moving||remind} onChange={setRemind} moving={moving}/>
      <div className="task-compose-actions">
        {moving && <button type="button" className="task-secondary" disabled={busy} onClick={()=>{setMoving(false);setError('');}}>Отмена</button>}
        <button className="task-secondary" disabled={(!moving&&!remind)||busy}>{moving ? 'Сохранить время' : 'Установить напоминание'}</button>
      </div>
    </form>}
  {reminderStatus && <p className="task-help" role="status">{reminderStatus}</p>}
 </div>}
 </>}
 </>;
}
