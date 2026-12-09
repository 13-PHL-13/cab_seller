import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Check, LockKeyhole, ShieldCheck, X } from "lucide-react";
import type { AccessRequest, CompanyRole, EditableRole, WorkspaceMember, WorkspacePermissions, WorkspaceStore } from "@/lib/workspace-api";
import "./team-access.css";

export const ROLE_LABEL: Record<CompanyRole, string> = {
  owner: "Владелец", admin: "Администратор", lead: "Руководитель", employee: "Сотрудник",
};

const roleDescription: Record<CompanyRole, string> = {
  owner: "Управляет компанией и назначает администраторов.",
  admin: "Открывает все разделы и управляет доступом сотрудников в пределах своих полномочий.",
  lead: "Работает с выбранными разделами и магазинами. Дополнительные действия задаются отдельно.",
  employee: "Работает с выбранными разделами и магазинами. Дополнительные действия задаются отдельно.",
};

const sections = [
  ["dashboard", "Дашборд", "Заказы, выкупы, показатели и предупреждения по выбранным магазинам."],
  ["analytics", "Продажи", "Списки заказов, графики по товарам, география и ABC/XYZ-анализ."],
  ["funnel", "Продвижение и акции", "Кампании, статистика рекламы, акции и поисковые запросы."],
  ["inbox", "Отзывы и чаты", "Отзывы, вопросы и переписка с покупателями."],
  ["products", "Товары и цены", "Каталог, цены, карточки товаров, штрихкоды и документы."],
  ["inventory", "Запасы и поставки", "Остатки, склады, поставки и возвраты."],
  ["finance", "Финансы", "Выручка, расходы, начисления и выплаты. Нужно право на финансовые данные."],
  ["quality", "Качество и штрафы", "Показатели качества, штрафы и удержания."],
  ["events", "События магазинов", "Важные сообщения от площадок и события заказов."],
  ["marketplaces", "Подключённые магазины", "Список доступных подключений площадок."],
  ["tasks", "Поручения", "Просмотр и выполнение своих поручений. Выдача настраивается отдельно."],
  ["settings", "Подключения API", "Состояние подключений. Управление ключами зависит от роли."],
] as const;

const sectionLabels = Object.fromEntries(sections.map(([key, label]) => [key, label]));
const sectionDescriptions = Object.fromEntries(sections.map(([key, , description]) => [key, description]));

const actions = [
  ["canSeeFinance", "Видеть финансовые данные", "Открывает денежные показатели в доступных разделах, включая выручку, расходы и выплаты."],
  ["canEditCogs", "Менять товары и себестоимость", "Разрешает редактировать карточки и себестоимость. Общий расчёт требует «Товары и цены», финансовые данные и все магазины."],
  ["canApprovePrices", "Утверждать и менять цены", "Открывает подтверждение цен в доступных инструментах. Для общих минимальных цен нужны «Товары и цены», финансовые данные и все магазины."],
  ["canIssueTasks", "Ставить поручения", "Позволяет назначать поручения коллегам, если открыт раздел «Поручения»."],
] as const;
type MemberAccess = WorkspacePermissions & { role: CompanyRole };
const fullRole = (role: CompanyRole) => role === "owner" || role === "admin";
const derivedSections = [["team", "Компания и команда"], ["chats", "Чаты с ИИ"]] as const;
type SectionKey = (typeof sections)[number][0] | (typeof derivedSections)[number][0];

function sectionAccess(access: MemberAccess): Record<SectionKey, { view: string; change?: string }> {
  const manager = fullRole(access.role);
  const finance = manager || access.canSeeFinance;
  const canEdit = manager || access.canEditCogs;
  const canApprove = manager || access.canApprovePrices;
  const shops = access.storeAccess === "all" || access.storeAccess.length > 0;
  return {
    dashboard: { view: shops ? "Заказы, выкупы, воронку и предупреждения" + (finance ? ". Финансовую сводку по магазинам." : ".") : "" },
    analytics: { view: shops ? sectionDescriptions.analytics : "" },
    funnel: {
      view: shops ? "Кампании, заказы из рекламы, акции и поисковые запросы" + (finance ? ". Расходы и бюджеты." : ".") : "",
      change: !shops ? "" : manager ? "Настраивать кампании, менять ставки, бюджеты и товары, управлять акциями."
        : finance && canApprove ? "Управлять товарами в доступных акциях Ozon." : "",
    },
    inbox: {
      view: shops ? "Отзывы, вопросы и чаты ВБ" + (manager ? ". Настройки автоответов." : ".") : "",
      change: shops ? "Отвечать покупателям ВБ" + (manager ? ". Настраивать автоответы на 5 звёзд." : ".") : "",
    },
    products: {
      view: "Каталог, карточки, цены, штрихкоды и документы" + (finance && access.storeAccess === "all" ? ". Общую себестоимость и минимальные цены." : "."),
      change: [
        canEdit && "Редактировать товары и себестоимость.",
        canEdit && finance && canApprove && shops && "Менять цены в магазинах.",
        finance && canApprove && access.storeAccess === "all" && "Утверждать общие минимальные цены.",
        manager && shops && "Запускать тесты главного фото.",
      ].filter(Boolean).join(" "),
    },
    inventory: { view: shops ? "Остатки, склады, поставки и возвраты" + (finance ? ". Стоимость размещения Ozon." : ".") : "",
      change: manager && shops ? "Менять остатки и создавать черновики поставок." : "" },
    finance: { view: "Выручку, расходы, начисления, выплаты и финансовые отчёты.",
      change: "Добавлять и удалять собственные расходы компании." },
    quality: { view: shops ? sectionDescriptions.quality : "", change: canEdit && shops ? "Уточнять размеры и вес упаковки ВБ." : "" },
    events: { view: shops ? sectionDescriptions.events : "" },
    settings: { view: "Профиль, уведомления и состояние подключений.",
      change: manager ? "Настраивать API, ИИ, профиль и уведомления." : "Настраивать профиль и уведомления." },
    team: { view: "Свои компании, участников и права доступа" + (manager ? ". Приглашения и запросы сотрудников." : "."),
      change: manager ? "Приглашать сотрудников и управлять их доступом в рамках своей роли." : "Переключать компании и запрашивать расширение доступа." },
    tasks: { view: manager ? "Поручения компании и свои задачи." : "Свои поручения и переписку по ним.",
      change: manager || access.canIssueTasks ? "Обновлять статус своих задач и назначать поручения коллегам." : "Обновлять статус своих задач и отвечать по ним." },
    chats: { view: "Свою переписку с ИИ и прикреплённую аналитику.", change: "Создавать, переименовывать и архивировать свои чаты." },
    marketplaces: { view: shops ? sectionDescriptions.marketplaces : "Сведения о площадках.", change: "Подключать магазины и управлять доступными подключениями." },
  };
}

const matrixSections = [
  ...sections.filter(([key]) => key !== "tasks" && key !== "marketplaces"),
  derivedSections[0],
  ...sections.filter(([key]) => key === "tasks"),
  derivedSections[1],
  ...sections.filter(([key]) => key === "marketplaces"),
];

function AccessMatrix({ access, onToggle }: { access: MemberAccess; onToggle?: (key: string, enabled: boolean) => void }) {
  const rights = sectionAccess(access);
  const visible = new Set<SectionKey>(visibleSections(access).map(([key]) => key));
  visible.add("team");
  if (visible.has("dashboard")) visible.add("chats");
  return <ul className="team-access-matrix" aria-label="Права по разделам">
    {matrixSections.map(([key, title]) => {
      const section = visible.has(key) ? rights[key] : undefined;
      const editable = onToggle && key !== "team" && key !== "chats" && !fullRole(access.role);
      return <li key={key}>
        {editable ? <label className="team-access-matrix-toggle">
          <input type="checkbox" checked={access.sections.includes(key)} onChange={event => onToggle(key, event.target.checked)} />
          <strong>{title}</strong>
        </label> : <strong className="team-access-matrix-title">{title}</strong>}
        <dl>
          <div><dt>Видит</dt><dd>{section?.view || "-"}</dd></div>
          <div><dt>Может менять</dt><dd>{section?.change || "-"}</dd></div>
        </dl>
        {editable && key === "finance" && access.sections.includes(key) && !access.canSeeFinance &&
          <p className="team-access-hint"><LockKeyhole size={15} aria-hidden="true" /> Включите право «Видеть финансовые данные».</p>}
      </li>;
    })}
  </ul>;
}

const visibleSections = (access: MemberAccess) =>
  sections.filter(([key]) => fullRole(access.role) || (access.sections.includes(key) && (key !== "finance" || access.canSeeFinance)));
const visibleActions = (access: MemberAccess) => actions.filter(([key]) => fullRole(access.role) || access[key]);
function optionsFromMember(member: WorkspacePermissions): WorkspacePermissions {
  const { sections, storeAccess, canSeeFinance, canEditCogs, canApprovePrices, canIssueTasks } = member;
  return { sections, storeAccess, canSeeFinance, canEditCogs, canApprovePrices, canIssueTasks };
}
export const storeLabel = (store: WorkspaceStore) => store.storeName + " · " +
  (store.marketplace === "wildberries" ? "ВБ" : store.marketplace === "ozon" ? "Ozon" : store.marketplace);
export function storesLabel(scope: WorkspacePermissions["storeAccess"], stores: WorkspaceStore[]) {
  if (scope === "all") return "Все магазины";
  if (!scope.length) return "Без доступа к магазинам";
  return scope.map(id => {
    const found = stores.find(store => String(store.id) === id);
    return found ? storeLabel(found) : "Магазин недоступен";
  }).join(", ");
}

export function AccessOverview({ access, stores, summaryOnly = false }: { access: MemberAccess; stores: WorkspaceStore[]; summaryOnly?: boolean }) {
  return <div className="team-access-overview">
    <div className="team-access-overview-head">
      <span className="team-access-role-icon"><ShieldCheck size={22} aria-hidden="true" /></span>
      <div><strong>{ROLE_LABEL[access.role]}</strong><p>{roleDescription[access.role]}</p></div>
    </div>
    <dl className="team-access-facts">
      <div><dt>Магазины</dt><dd>{storesLabel(access.storeAccess, stores)}</dd></div>
    </dl>
    {!summaryOnly && <AccessMatrix access={access} />}
  </div>;
}

export function AccessChanges({ before, after, stores, applied = false }: {
  before: MemberAccess; after: MemberAccess; stores: WorkspaceStore[]; applied?: boolean;
}) {
  const names = (access: MemberAccess) => [
    ...visibleSections(access).map(([, label]) => label), ...visibleActions(access).map(([, label]) => label),
  ];
  const previous = names(before), current = names(after);
  const added = current.filter(label => !previous.includes(label));
  const removed = previous.filter(label => !current.includes(label));
  const roleChanged = before.role !== after.role;
  const scopeChanged = before.storeAccess === "all" || after.storeAccess === "all" ? before.storeAccess !== after.storeAccess
    : before.storeAccess.length !== after.storeAccess.length || before.storeAccess.some(id => !after.storeAccess.includes(id));
  const delegationChanged = after.role === "admin" && actions.some(([key]) => before[key] !== after[key]);
  if (!added.length && !removed.length && !roleChanged && !scopeChanged && !delegationChanged) return <p className="card-sub">Доступ совпадает с текущим.</p>;
  return <dl className="team-access-facts team-access-diff">
    {roleChanged && <div><dt>Роль</dt><dd>{ROLE_LABEL[before.role]} → {ROLE_LABEL[after.role]}</dd></div>}
    {scopeChanged && <div><dt>Магазины</dt><dd>{storesLabel(before.storeAccess, stores)} → {storesLabel(after.storeAccess, stores)}</dd></div>}
    {added.length > 0 && <div><dt>{applied ? "Доступ открыт" : "Откроется доступ"}</dt><dd>{added.join(", ")}</dd></div>}
    {removed.length > 0 && <div><dt>{applied ? "Доступ закрыт" : "Закроется доступ"}</dt><dd>{removed.join(", ")}</dd></div>}
    {delegationChanged && <div><dt>Администратор сможет выдавать</dt><dd>{actions.filter(([key]) => after[key]).map(([,title]) => title).join(", ") || "Дополнительные действия недоступны для выдачи."}</dd></div>}
  </dl>;
}

type AccessEditorProps = {
  actor: WorkspaceMember; stores: WorkspaceStore[]; companyName: string;
  member?: WorkspaceMember; review?: AccessRequest; onClose: () => void;
  opener?: HTMLElement;
  onSave: (input: { email: string; role: EditableRole; permissions: WorkspacePermissions; resolution: string }) => Promise<void>;
  onDecline?: (resolution: string) => Promise<void>;
};

export function AccessEditor({ actor, stores, companyName, member, review, opener, onClose, onSave, onDecline }: AccessEditorProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headline = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const errorBox = useRef<HTMLParagraphElement>(null);
  const [email, setEmail] = useState(member?.email ?? "");
  const [role, setRole] = useState<EditableRole>(member?.role === "admin" || member?.role === "lead" ? member.role : "employee");
  const [permissions, setPermissions] = useState<WorkspacePermissions>(() => member ? optionsFromMember(member) : {
    sections: ["dashboard", "marketplaces", "funnel", "analytics", "products"],
    storeAccess: actor.storeAccess === "all" ? "all" : [],
    canSeeFinance: false, canEditCogs: false, canApprovePrices: false, canIssueTasks: false,
  });
  const [selectedStores, setSelectedStores] = useState<string[]>(member && member.storeAccess !== "all" ? member.storeAccess : []);
  const [stage, setStage] = useState<"edit" | "confirm" | "decline">("edit");
  const [resolution, setResolution] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [emailError, setEmailError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    const previousFocus = opener ?? document.activeElement;
    element.showModal();
    return () => {
      if (element.open) element.close();
      if (previousFocus instanceof HTMLElement) requestAnimationFrame(() => previousFocus.focus());
    };
  }, []);
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    headline.current?.focus();
  }, [stage]);
  useEffect(() => { if (error) errorBox.current?.focus(); }, [error]);
  const draft = { ...permissions, role };
  const editableRoles: EditableRole[] = actor.role === "owner" ? ["employee", "lead", "admin"] : ["employee", "lead"];
  const missingStores = permissions.storeAccess !== "all" && permissions.storeAccess.some(id => !stores.some(store => String(store.id) === id));
  function chooseStore(id: string, checked: boolean) {
    const next = checked ? [...selectedStores, id] : selectedStores.filter(value => value !== id);
    setSelectedStores(next);
    setPermissions(value => ({ ...value, storeAccess: next }));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");
    if (stage === "edit") { setStage("confirm"); return; }
    setBusy(true);
    try {
      if (stage === "decline") await onDecline?.(resolution.trim());
      else await onSave({ email: email.trim(), role, permissions, resolution: resolution.trim() });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось сохранить. Попробуйте ещё раз."); }
    finally { setBusy(false); }
  }
  const title = stage === "confirm" ? "Проверьте доступ" : stage === "decline" ? "Отклонить запрос"
    : member ? "Изменить доступ" : "Пригласить сотрудника";
  const sectionEditor = <fieldset className="team-access-section-editor"><legend>Права по разделам</legend>
    {role !== "admin" && <p className="card-sub">Отметьте нужные разделы. Права просмотра и изменения обновятся сразу.</p>}
    <AccessMatrix access={draft} onToggle={(key, checked) =>
      setPermissions(value => ({ ...value, sections: checked ? [...value.sections, key] : value.sections.filter(section => section !== key) }))} />
  </fieldset>;
  return <dialog className={"team-access-dialog" + (!member ? " team-invite-dialog" : "")} ref={dialog} aria-labelledby="access-dialog-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form className="team-access-form" onSubmit={submit}>
      <header>
        <div><p className="card-sub">{companyName}{member ? " · " + member.email : stage === "edit" ? " · Шаг 1 из 2" : " · Шаг 2 из 2"}</p>
          <h2 id="access-dialog-title" ref={headline} tabIndex={-1}>{title}</h2></div>
        <button type="button" className="btn team-access-close window-close" disabled={busy} onClick={onClose} aria-label="Закрыть окно доступа"><X size={20} /></button>
      </header>
      <div className="team-access-dialog-body" ref={body}>
        {review && <blockquote className="team-access-request-note"><strong>Запрос сотрудника</strong><p>{review.reason}</p></blockquote>}
        {stage === "edit" ? <div className="team-access-config">
          <div className="team-access-controls">
            {!member && <div>
              <label className="team-access-email">Электронная почта · обязательно<input className="input" type="email" maxLength={254}
                autoComplete="email" value={email} onChange={event => { setEmail(event.target.value); setEmailError(""); }} required
                aria-invalid={!!emailError} aria-describedby={emailError ? "access-email-error" : undefined}
                onInvalid={event => setEmailError(event.currentTarget.validity.valueMissing
                  ? "Введите адрес для приглашения." : "Проверьте адрес. Например, name@example.ru.")} /></label>
              {emailError && <p className="alert alert-error" role="alert" id="access-email-error">{emailError}</p>}
            </div>}
            <fieldset><legend>Роль</legend><div className="team-access-role-options">
              {editableRoles.map(option => <label className="team-access-choice" key={option}>
                <input type="radio" name="access-role" value={option} checked={role === option} onChange={() => setRole(option)} />
                <span><strong>{ROLE_LABEL[option]}</strong><small>{roleDescription[option]}</small></span>
              </label>)}
            </div></fieldset>
            <fieldset><legend>Магазины</legend>
              {actor.storeAccess === "all" && <label className="team-access-choice"><input type="checkbox" checked={permissions.storeAccess === "all"}
                onChange={event => setPermissions(value => ({ ...value, storeAccess: event.target.checked ? "all" : selectedStores }))} />
                <span><strong>Все магазины</strong><small>Включая магазины, которые подключат позже.</small></span>
              </label>}
              {permissions.storeAccess !== "all" && <div className="team-access-stores">
                {stores.map(store => <label className="team-access-choice" key={store.id}>
                  <input type="checkbox" checked={selectedStores.includes(String(store.id))} onChange={event => chooseStore(String(store.id), event.target.checked)} />
                  <span>{storeLabel(store)}</span>
                </label>)}
                {!stores.length && <p className="card-sub">В доступной вам области пока нет подключённых магазинов.</p>}
                {missingStores && <button type="button" className="btn btn-outline" onClick={() => {
                  const next = selectedStores.filter(id => stores.some(store => String(store.id) === id));
                  setSelectedStores(next); setPermissions(value => ({ ...value, storeAccess: next }));
                }}>Убрать недоступные магазины</button>}
              </div>}
            </fieldset>
            <fieldset><legend>{role === "admin" ? "Какие права администратор сможет выдавать" : "Что сотрудник сможет делать"}</legend>
              <div className="team-access-section-options">
                {actions.map(([key, label, description]) => {
                  const allowed = actor.role === "owner" || actor[key] || member?.[key];
                  return <label className="team-access-choice" key={key}>
                    <input type="checkbox" checked={permissions[key]} disabled={!allowed} onChange={event =>
                      setPermissions(value => ({ ...value, [key]: event.target.checked }))} />
                    <span><strong>{label}</strong><small>{description}</small>{!allowed && <small>Это право может выдать владелец или уполномоченный администратор.</small>}</span>
                  </label>;
                })}
              </div>
            </fieldset>
          </div>
          {member ? <aside className="team-access-preview"><h3>Что получит сотрудник</h3>
            <AccessOverview access={draft} stores={stores} summaryOnly />
          </aside> : <details className="team-access-preview"><summary>Что получит сотрудник</summary>
            <AccessOverview access={draft} stores={stores} summaryOnly />
          </details>}
          {member ? sectionEditor : <details className="team-access-section-toggle">
            <summary>Настроить права по разделам</summary>{sectionEditor}
          </details>}
        </div> : <>
          {stage === "confirm" && <>
            {!member && <p>Приглашение для <strong>{email}</strong></p>}
            {member && <AccessChanges before={member} after={draft} stores={stores} />}
            <section className="team-access-history" aria-label="Доступ после сохранения">
              <h3>Проверка перед сохранением</h3>
              <ul>
                {stores.map(store => {
                  const allowed = draft.storeAccess === "all" || draft.storeAccess.includes(String(store.id));
                  const visible = visibleSections(draft).map(([key]) => key);
                  const permissions = sectionAccess({ ...draft, storeAccess: allowed ? [String(store.id)] : [] });
                  return <li key={store.id}><strong>{storeLabel(store)}</strong>
                    <p>Финансы · {allowed && visible.includes("finance") && (fullRole(role) || draft.canSeeFinance) ? "Видит" : "—"}</p>
                    <p>Товары · {allowed && visible.includes("products") ? "Видит карточки" : "—"}
                      {allowed && visible.includes("products") && permissions.products.change ? " · " + permissions.products.change : ""}</p>
                  </li>;
                })}
              </ul>
              <p>Назначение поручений · {visibleSections(draft).some(([key]) => key === "tasks") && (fullRole(role) || draft.canIssueTasks) ? "Доступно" : "—"}</p>
            </section>
            {member ? <AccessOverview access={draft} stores={stores} /> : <>
              <AccessOverview access={draft} stores={stores} summaryOnly />
              <details className="team-access-section-toggle">
                <summary>Все права по разделам</summary><AccessMatrix access={draft} />
              </details>
            </>}
          </>}
          {stage === "decline" && <p>Сотрудник увидит статус запроса и ваш ответ. Текущий доступ сохранится.</p>}
          {review && <label className="team-access-email">Ответ сотруднику · необязательно<textarea rows={3} maxLength={500}
            value={resolution} onChange={event => setResolution(event.target.value)} disabled={busy} /></label>}
        </>}
        {error && <p className="alert alert-error" role="alert" tabIndex={-1} ref={errorBox}>{error}</p>}
      </div>
      <footer>
        {stage === "edit" ? <button type="button" className="btn btn-outline" onClick={onClose}>Отмена</button>
          : <button type="button" className="btn btn-outline" disabled={busy} onClick={() => { setStage("edit"); setError(""); }}><ArrowLeft size={16} /> Назад</button>}
        {stage === "edit" && onDecline && <button type="button" className="btn btn-outline" onClick={() => setStage("decline")}>Отклонить запрос</button>}
        <button type="submit" className="btn btn-primary" disabled={busy || (stage === "edit" && missingStores)}>
          {busy ? (member ? "Сохраняем…" : "Отправляем…") : stage === "edit" ? "Проверить доступ" : stage === "decline" ? "Подтвердить отказ"
            : member ? (review ? "Сохранить доступ и одобрить" : "Сохранить доступ") : "Отправить приглашение"}
          {stage === "confirm" && <Check size={16} aria-hidden="true" />}
        </button>
      </footer>
    </form>
  </dialog>;
}

export const REQUEST_STATUS: Record<AccessRequest["status"], string> = {
  pending: "Ожидает рассмотрения", approved: "Одобрен", declined: "Отклонён",
};

export function accessSectionLabels(ids: string[]) {
  return ids.map(id => sectionLabels[id] ?? id).join(", ");
}


