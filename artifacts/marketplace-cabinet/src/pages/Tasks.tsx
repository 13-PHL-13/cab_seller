import SortableTable from '@/components/SortableTable';
import { Link, useSearch } from 'wouter';
import { ClipboardPen,ChevronDown } from 'lucide-react';
import { useCollaboration } from '@/components/CollaborationProvider';
import { finished,deadline,overdue,reminderDateTime,taskDeadlineOrder,taskStatusLabel,type Task } from '@/lib/collaboration-api';
export function TaskBadge({task}:{task:Task}){return <span className={`task-status task-status-${task.status}`}>{taskStatusLabel(task)}</span>;}
function RequestBadge({task}:{task:Task}){return task.kind==='request'?<span className="task-kind-badge">Запрос</span>:null;}
const byDeadline=(a:Task,b:Task)=>taskDeadlineOrder(a).localeCompare(taskDeadlineOrder(b));
function useGroups(archive=false){
  const {tasks,workspace}=useCollaboration(),user=workspace?.currentUserId;
  const shown=tasks.filter(t=>finished(t)===archive).sort(byDeadline);
  const isPersonal=(task:Task)=>task.createdBy===user&&task.assigneeUserId===user;
  const personal=shown.filter(isPersonal);
  return {personal,received:shown.filter(t=>t.assigneeUserId===user&&!isPersonal(t)),
    issued:shown.filter(t=>!isPersonal(t)&&(t.createdBy===user||t.delegators.includes(user??'')))};
}
function ReminderDate({task}:{task:Task}){
  return task.remindAt ? <time dateTime={task.remindAt}>{reminderDateTime.format(new Date(task.remindAt))} по Екатеринбургу</time> : <>—</>;
}
function TaskTile({task}:{task:Task}){
  const {openTask}=useCollaboration();
  return <div className="task-mini task-tile">
    <div className="task-title-with-kind"><RequestBadge task={task}/><button className="task-title-link" type="button" onClick={()=>openTask(task.id)}>{task.title}</button></div>
    <TaskBadge task={task}/>
    <dl className="task-tile-dates">
      <div><dt>Напоминание</dt><dd><ReminderDate task={task}/></dd></div>
      <div><dt>Срок выполнения</dt><dd className={overdue(task)?'task-overdue':undefined}>{task.dueDate ? deadline(task) : '—'}</dd></div>
    </dl>
    {task.remindAt&&!finished(task)&&<button type="button" className="btn btn-outline task-move-reminder" onClick={()=>openTask(task.id,true)}>Перенести напоминание</button>}
  </div>;
}
function TaskLoadStatus() {
  const { loaded, loading, error, refresh } = useCollaboration();
  return error ? <div className="task-error">
    <p role="alert">{error} {loaded && "Показан последний загруженный список."}</p>
    <button className="btn btn-outline btn-sm" type="button" onClick={() => void refresh().catch(() => undefined)}>Повторить</button>
  </div> : !loaded && loading ? <p className="task-empty" role="status">Загружаем поручения…</p> : null;
}

export function TasksDock() {
  const { createTask, canCreate, loaded, workspace } = useCollaboration();
  const groups = useGroups();
  const member = workspace?.members.find(m => m.userId === workspace.currentUserId);
  if (workspace && workspace.role !== 'owner' && workspace.role !== 'admin' && !member?.sections.includes('tasks')) return null;
  return <section className="tasks-dock" aria-label="Поручения">
    <div className="tasks-dock-head"><h2>Поручения</h2><Link href="/tasks" className="tasks-dock-all">Все поручения →</Link></div>
    <div className="tasks-compact"><TaskLoadStatus />
      {loaded && ([['personal', 'Мои напоминания'], ['received', 'Мне поручили'], ['issued', 'Я поручил']] as const).map(([key, title]) =>
        <details className="task-dock-group" open key={key}>
          <summary><span>{title} <span className="task-count">{groups[key].length}</span></span><ChevronDown size={18} /></summary>
          <div className="task-dock-list">{groups[key].length ? groups[key].map(task =>
            <TaskTile key={task.id} task={task}/>) : <p className="task-empty">{key==='personal' ? 'Активных напоминаний нет' : 'Активных поручений нет'}</p>}</div>
        </details>)}
      <Link className="task-archive-link" href="/tasks?view=archive">Показать архив</Link>
    </div>
    {canCreate && <footer className="tasks-dock-footer"><button className="task-from-analytics" onClick={() => createTask()}><ClipboardPen size={16} />Поручить</button></footer>}
  </section>;
}
export default function TasksPage() {
  const params = new URLSearchParams(useSearch());
  const view = params.get('view');
  const scope = params.get('scope') ?? 'all';
  const active = useGroups();
  const archive = useGroups(true);
  const { workspace, loaded, openTask, canCreate, createTask } = useCollaboration();
  const sections = [
    { id: 'active', label: 'Активные', groups: active },
    { id: 'archive', label: 'Архив', groups: archive },
  ];
  const current = sections.find(item => item.id === view);
  const personal = current ? current.groups.personal.filter(task=>scope!=='overdue'||overdue(task)) : [...active.personal,...archive.personal].sort(byDeadline);
  return <div className="page prototype-tasks">
    <header className="task-page-heading">
      <h1>{current ? 'Поручения · ' + current.label : 'Поручения'}</h1>
      <span>{workspace?.companies.find(company => company.id === workspace.activeCompanyId)?.name}</span>
      {canCreate && <button type="button" className="btn btn-primary" onClick={() => createTask()}>Новое поручение</button>}
    </header>
    <TaskLoadStatus />
    {loaded && <section className="card task-table-section" id="my-reminders">
      <div className="task-table-heading"><h2>Мои напоминания <span className="task-count">{personal.length}</span></h2></div>
      {personal.length ? <div className="task-dock-list">{personal.map(task=>
        <TaskTile key={task.id} task={task}/>)}</div> : <p className="task-empty">Задач себе в этом списке пока нет.</p>}
    </section>}
    <nav className="task-list-navigation" aria-label="Фильтры активных поручений">
      <span>Показать поручения</span>
      <div>
      <Link href="/tasks" className={'btn '+(!current?'btn-primary':'btn-outline')} aria-current={!current?'page':undefined}>Все</Link>
      {([['received', 'Мне'], ['issued', 'Выданные'], ['overdue', 'Просроченные']] as const).map(([id, label]) =>
        <Link key={id} href={'/tasks?view=active&scope=' + id}
          className={'btn ' + (view === 'active' && scope === id ? 'btn-primary' : 'btn-outline')}
          aria-current={view === 'active' && scope === id ? 'page' : undefined}>{label}</Link>)}
      </div>
    </nav>
    {loaded && !current && sections.map(section => {
      const tasks = [...new Map([...section.groups.received, ...section.groups.issued].map(task => [task.id, task])).values()].sort(byDeadline);
      return <section className="card" key={section.id}>
        <h2>{section.label} <span className="task-count">{tasks.length}</span></h2>
        {tasks.length ? <div className="task-dock-list">{tasks.slice(0, 3).map(task => <TaskTile key={task.id} task={task}/>)}</div>
          : <p className="task-empty">{section.id === 'active' && canCreate ? 'Поручений пока нет. Создайте поручение здесь или прямо из отчёта.' : 'Поручений пока нет'}</p>}
        <Link className="btn btn-card-action" href={'/tasks?view=' + section.id}>Открыть «{section.label}» →</Link>
      </section>;
    })}
    {loaded && current && (['received', 'issued'] as const).filter(key => view !== 'active' || scope === 'all' || scope === 'overdue' || scope === key).map(key => {
      const rows = scope === 'overdue' ? current.groups[key].filter(overdue) : current.groups[key];
      const title = key === 'received' ? 'Мне поручили' : 'Я поручил';
      return <section className="task-table-section" key={key}>
        <div className="task-table-heading"><h2>{title} <span className="task-count">{rows.length}</span></h2></div>
        {rows.length ? <SortableTable label={title} rows={rows} rowKey={task => task.id} initialSort={{ key: 'deadline', ascending: true }}
          columns={[
            { key: 'task', title: 'Тема', value: task => task.title, render: task => <>
              <div className="task-title-with-kind"><RequestBadge task={task}/><button className="task-title-link" type="button" onClick={() => openTask(task.id)}>{task.title}</button></div>
              <small>{task.contextUnavailable ? 'Доступ к отчёту ограничен' : task.context?.section ?? (task.kind==='request'?'':'Свободное поручение')}</small></> },
            { key: 'person', title: key === 'received' ? 'Отправитель' : 'Получатель',
              value: task => (key === 'received' ? task.creatorEmail : task.assigneeEmail) ?? 'Участник' },
            { key: 'store', title: 'Магазин', value: task => task.context?.stores },
            { key: 'period', title: 'Период отчёта', value: task => task.context?.period },
            { key: 'deadline', title: 'Срок выполнения', value: taskDeadlineOrder,
              render: task => <span className={overdue(task) ? 'task-overdue' : undefined}>{task.dueDate ? deadline(task) : '—'}{overdue(task) && <small>Просрочено</small>}</span> },
            { key: 'reminder', title: 'Напоминание', value: task => task.remindAt ?? '9999', render: task => <>
              <ReminderDate task={task}/>
              {task.remindAt&&!finished(task)&&<button type="button" className="task-title-link task-table-move" onClick={()=>openTask(task.id,true)}>
                Перенести напоминание
              </button>}
            </> },
            { key: 'status', title: 'Статус', value: taskStatusLabel, render: task => <TaskBadge task={task} /> },
            { key: 'next', title: 'Действие', value: () => null, sortable: false, render: task => <button className="btn btn-outline"
              type="button" onClick={() => openTask(task.id)}>
              {finished(task) ? 'Посмотреть' : task.status === 'review' && key === 'issued' ? (task.kind==='request'?'Проверить ответ':'Проверить работу')
                : task.status === 'revision' && key === 'received' ? 'Открыть доработку' : task.kind==='request'?'Открыть запрос':'Открыть поручение'}
            </button> },
          ]} /> : <p className="task-empty">Поручений пока нет</p>}
      </section>;
    })}
  </div>;
}
