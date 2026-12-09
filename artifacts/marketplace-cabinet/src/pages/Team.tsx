import SortableTable from "@/components/SortableTable";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { Building2, Copy, Plus, RefreshCw, ShieldCheck, Trash2, UserPlus, Users } from "lucide-react";
import { acceptInvitation, askForAccess, changeMemberAccess, createCompany, declineAccessRequest, getAccessHistory, getAccessRequests, getInvitation, getWorkspace,
  inviteMember, removeMember, resendInvitation, revokeInvitation, switchCompany, type AccessChange, type AccessRequest, type Workspace, type WorkspaceInvitation,
  type WorkspaceInviteDetails, type WorkspaceMember } from "@/lib/workspace-api";
import { AccessChanges, AccessEditor, AccessOverview, accessSectionLabels, REQUEST_STATUS, ROLE_LABEL, storesLabel } from "@/components/TeamAccess";
import { useCurrentSubsection } from "@/components/sidebar-navigation";
import ActionAccessCheck from "@/components/ActionAccessCheck";
const statusLabel = (item: WorkspaceInvitation) => item.acceptedAt ? "Принято" : item.revokedAt ? "Отозвано"
  : new Date(item.expiresAt).getTime() <= Date.now() ? "Истекло" : "Ожидает принятия";
const inviteDates = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Yekaterinburg", dateStyle: "short", timeStyle: "short" });

const overviewLinks = [
  ["#team-preview-companies", "Мои компании", Building2],
  ["#team-preview-access", "Мой доступ", ShieldCheck],
  ["#team-preview-members", "Участники", Users],
  ["#team-preview-invitations", "Приглашения", UserPlus],
] as const;
const memberOverviewLinks = overviewLinks.slice(0, 3);

function AccessHistory({ userId, stores }: { userId: string; stores: NonNullable<Workspace["stores"]> }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<AccessChange[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setRows(undefined);
    setError("");
    void getAccessHistory(userId, controller.signal).then(result => {
      if (!controller.signal.aborted) setRows(result.changes);
    }).catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [open, userId]);
  return <details className="team-access-history" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>История изменений доступа</summary>
    {open && (error ? <p role="alert">{error}</p> : !rows ? <p role="status">Получаем историю…</p>
      : !rows.length ? <p className="card-sub">Зафиксированных изменений пока нет.</p>
        : rows.map(row => <div className="section-data-action" key={row.id}>
          <p className="card-sub">{ROLE_LABEL[row.actorRole]} · <time dateTime={row.changedAt}>{inviteDates.format(new Date(row.changedAt))}</time></p>
          <AccessChanges before={row.before} after={row.after} stores={stores} applied />
        </div>))}
  </details>;
}

function TeamOverview({ workspace, canManage, storeOptions, companyName, self, pendingCount }: {
  workspace: Workspace | null; canManage: boolean; storeOptions: NonNullable<Workspace["stores"]>;
  companyName: string; self?: WorkspaceMember; pendingCount: number;
}) {
  const root = useRef<HTMLDivElement>(null);
  const scrollArea = useRef<HTMLElement>(null);
  const items = canManage ? overviewLinks : memberOverviewLinks;
  useEffect(() => { scrollArea.current = root.current?.closest("main") ?? root.current; }, []);
  const current = useCurrentSubsection(items, "/team", "", scrollArea) ?? items[0][0];
  const pendingInvites = workspace?.invitations.filter(item => statusLabel(item) === "Ожидает принятия").length ?? 0;
  const summaries = [
    workspace && <>Активная компания «{companyName}» · всего {workspace.companies.length}</>,
    self && <>{ROLE_LABEL[self.role]} · {storesLabel(self.storeAccess, storeOptions)}</>,
    workspace && <>Участников {workspace.members.length}{pendingCount ? " · Новых запросов " + pendingCount : ""}</>,
    workspace && <>Ожидают принятия {pendingInvites}</>,
  ];
  const destinations = ["companies", "access", "members", "invitations"];
  return <div ref={root} className="team-overview">
    <nav className="team-overview-switcher" aria-label="Подразделы компании">
      {items.map(([href, title, Icon]) => <a key={href} href={href} aria-current={current === href ? "location" : undefined}>
        <Icon size={16} aria-hidden="true" />{title}
      </a>)}
    </nav>
    {items.map(([href, title, Icon], index) => <section className="card team-overview-card" id={href.slice(1)} key={href}>
      <h2><Icon size={19} aria-hidden="true" />{title}</h2>
      {summaries[index] && <p className="card-sub">{summaries[index]}</p>}
      <Link className="btn btn-card-action" href={"/team?section=" + destinations[index]}>Открыть «{title}» →</Link>
    </section>)}
  </div>;
}

export default function TeamPage() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [name, setName] = useState("");
  const [editor, setEditor] = useState<{ member?: WorkspaceMember; review?: AccessRequest; opener?: HTMLElement } | null>(null);
  const [requests, setRequests] = useState<AccessRequest[]>();
  const [requestError, setRequestError] = useState("");
  const [asking, setAsking] = useState(false);
  const [requestReason, setRequestReason] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [message, setMessage] = useState(""); const [inviteLink, setInviteLink] = useState("");
  const [invitation, setInvitation] = useState<WorkspaceInviteDetails | null>(null);
  const [location] = useLocation();
  const query = new URLSearchParams(useSearch());
  const invitationToken = query.get("token");
  const invitationPage = location === '/invitations/accept';
  const branch = query.get("section") ?? (window.location.hash === '#team-members' ? 'members'
    : window.location.hash === '#team-companies' ? 'companies' : '');

  async function refresh() {
    setError("");
    try { setWorkspace(await getWorkspace()); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось загрузить компанию."); }
  }
  async function refreshRequests() {
    try { setRequests((await getAccessRequests()).requests); setRequestError(""); }
    catch (reason) { setRequestError(reason instanceof Error ? reason.message : "Не удалось загрузить запросы."); }
  }
  const canManage = workspace?.role === "owner" || workspace?.role === "admin";
  const trackRequests = !invitationPage && (branch === "access" || (canManage && (!branch || branch === "members")));
  useEffect(() => {
    if (!trackRequests) return;
    let active = true;
    function load() {
      void getAccessRequests().then(result => {
        if (active) { setRequests(result.requests); setRequestError(""); }
      }).catch(reason => { if (active) setRequestError(reason.message); });
    }
    load();
    const timer = window.setInterval(() => {
      load();
      if (branch === "access") void getWorkspace().then(result => { if (active) setWorkspace(result); }).catch(() => undefined);
    }, 25_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [trackRequests, branch, workspace?.activeCompanyId]);
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (branch !== "invitations") return;
    const timer = window.setInterval(() => void getWorkspace().then(setWorkspace).catch(() => undefined), 25_000);
    return () => window.clearInterval(timer);
  }, [branch]);
  useEffect(() => { if (invitationToken) void getInvitation(invitationToken).then(setInvitation).catch((err) => setError(err instanceof Error ? err.message : "Приглашение недействительно.")); }, [invitationToken]);

  async function create(event: FormEvent) { event.preventDefault(); setBusy(true); setError(""); try { await createCompany(name); window.location.reload(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось создать компанию."); } finally { setBusy(false); } }
  async function chooseCompany(id: string) { setBusy(true); setError(""); try { await switchCompany(id); window.location.reload(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось сменить компанию."); } finally { setBusy(false); } }
  async function sendAccessRequest(event: FormEvent) {
    event.preventDefault();
    if (!workspace || busy) return;
    setBusy(true); setRequestError("");
    try {
      await askForAccess(workspace.activeCompanyId, requestReason.trim());
      setAsking(false); setRequestReason(""); setMessage("Запрос отправлен.");
      await refreshRequests();
    } catch (reason) { setRequestError(reason instanceof Error ? reason.message : "Не удалось отправить запрос."); }
    finally { setBusy(false); }
  }

  async function accept() { if (!invitationToken) return; setBusy(true); setError(""); try { await acceptInvitation(invitationToken); localStorage.removeItem("navigator-active-store-id"); window.location.assign("/team?section=access"); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось принять приглашение."); } finally { setBusy(false); } }
  async function resend(id: string) {
    setBusy(true); setError(""); setMessage(""); setInviteLink("");
    try {
      const result = await resendInvitation(id);
      setInviteLink(result.link);
      setMessage(result.emailSent ? "Почтовый сервис повторно принял приглашение." : "Новая ссылка готова. Можно скопировать её и передать сотруднику.");
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось отправить приглашение повторно."); }
    finally { setBusy(false); }
  }
  async function copyLink() { if (!inviteLink) return; await navigator.clipboard.writeText(inviteLink); setMessage("Ссылка скопирована."); }
  async function revoke(id: string) { setBusy(true); setError(""); try { await revokeInvitation(id); await refresh(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось отозвать приглашение."); } finally { setBusy(false); } }
  async function remove(id: string) { if (!window.confirm("Удалить участника из компании?")) return; setBusy(true); setError(""); try { await removeMember(id); await refresh(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось удалить участника."); } finally { setBusy(false); } }

  const selectedMember = workspace?.members.find(member => member.userId === query.get("member"));
  const self = workspace?.members.find(member => member.userId === workspace.currentUserId);
  const companyName = workspace?.companies.find(company => company.id === workspace.activeCompanyId)?.name ?? "Компания";
  const storeOptions = workspace?.stores ?? [];
  const ownRequests = (requests ?? []).filter(request => request.userId === workspace?.currentUserId);
  const teamRequests = (requests ?? []).filter(request => request.userId !== workspace?.currentUserId);
  const pending = teamRequests.filter(request => request.status === "pending");
  const ownPending = ownRequests.find(request => request.status === "pending");
  return <div className="page team-page">
    <header className="page-header"><div><h1>Компания и команда</h1><p>Общие магазины, товары и отчёты с настраиваемыми правами доступа</p></div>
      <div className="header-actions">
        {!branch && !invitationPage && canManage && <button type="button" className="btn btn-primary team-invite-action"
          onClick={event => setEditor({ opener: event.currentTarget })}><UserPlus size={17} aria-hidden="true" /> Пригласить сотрудника</button>}
        <button type="button" className="btn" disabled={busy} onClick={() => { void refresh(); if (trackRequests) void refreshRequests(); }}><RefreshCw size={16} /> Обновить</button>
      </div></header>
    {error && <div className="alert alert-error" role="alert">{error}</div>}{message && <div className="alert alert-success" role="status">{message}</div>}
    {inviteLink && branch !== "invitations" && <div className="header-actions team-invite-result">
      <button type="button" className="btn" onClick={() => void copyLink()}><Copy size={16} aria-hidden="true" /> Скопировать ссылку</button>
      <Link className="btn btn-outline" href="/team?section=invitations">К приглашениям</Link>
    </div>}
    {invitation && <section className="card" style={{ marginBottom: 20 }}><h2>Приглашение в компанию</h2><p>Компания «{invitation.companyName}» предоставит вам этот доступ после принятия.</p><AccessOverview access={invitation} stores={invitation.stores} /><button className="btn btn-primary" disabled={busy} onClick={() => void accept()}>Принять приглашение</button></section>}
    {!branch && !invitationPage && <TeamOverview workspace={workspace} canManage={canManage} storeOptions={storeOptions}
      companyName={companyName} self={self} pendingCount={pending.length} />}
    {branch === 'companies' && <section className="card" id="team-companies" style={{ marginBottom: 20 }}><h2><Building2 size={19} /> Мои компании</h2>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <select value={workspace?.activeCompanyId ?? ""} onChange={(e) => void chooseCompany(e.target.value)} disabled={!workspace || busy} aria-label="Активная компания">
          {workspace?.companies.map((company) => <option key={company.id} value={company.id}>{company.name} · {ROLE_LABEL[company.role]}</option>)}
        </select>
        <form onSubmit={create} style={{ display: "flex", gap: 8 }}><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название новой компании" maxLength={120} required /><button className="btn" disabled={busy}><Plus size={16} /> Создать</button></form>
      </div>
    </section>}

    {branch === "access" && self && <section className="card" id="team-access">
      <h2>Мой доступ</h2>
      <p className="card-sub">{companyName}</p>
      <AccessOverview access={self} stores={storeOptions} />
      {workspace && <ActionAccessCheck key={workspace.activeCompanyId} workspace={workspace} selfOnly />}
      <AccessHistory key={workspace?.activeCompanyId + ':' + self.userId} userId={self.userId} stores={storeOptions} />
      {canManage && <Link className="btn btn-card-action" href="/team?section=members">Управление доступом участников →</Link>}
      {self.role !== "owner" && <div className="team-access-history">
          <h3>Запросы на расширение доступа</h3>
          {requestError && <p role="alert">{requestError}</p>}
          {!requests && !requestError && <p role="status">Загружаем запросы…</p>}
          {requests && (ownPending ? <RequestCard request={ownPending} /> : <>
            <p className="card-sub">{self.role === "admin" ? "Ваш запрос увидит владелец компании." :
              "Ваш запрос увидят владелец и администраторы, которые могут менять ваш доступ."}</p>
            {asking ? <form onSubmit={sendAccessRequest}>
              <label className="team-access-email">Что нужно открыть и для какой работы
                <textarea value={requestReason} onChange={event => setRequestReason(event.target.value)} rows={4} required minLength={5} maxLength={1000}
                  placeholder="Например, финансовые данные магазина Ozon для еженедельного отчёта" disabled={busy} />
              </label>
              <div className="header-actions">
                <button type="submit" className="btn btn-primary" disabled={busy}>Отправить запрос</button>
                <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setAsking(false)}>Отмена</button>
              </div>
            </form> : <button type="button" className="btn btn-primary" onClick={() => setAsking(true)}>Запросить больше доступа</button>}
          </>)}
          <RequestHistory requests={ownRequests} />
        </div>}
    </section>}

    {branch === "members" && workspace && <section className="card" id="team-members">
      <div className="page-header"><div><h2><Users size={19} /> Участники ({workspace.members.length})</h2>
        <p className="card-sub">Роль, магазины и действия каждого сотрудника.</p></div>
        {canManage && <button className="btn btn-primary" type="button" onClick={event => setEditor({ opener: event.currentTarget })}><UserPlus size={17} /> Пригласить сотрудника</button>}
      </div>
      {canManage && <ActionAccessCheck key={workspace.activeCompanyId} workspace={workspace} />}
      {canManage && <div className="team-access-history" id="team-access-requests">
        <h3>Запросы доступа{pending.length ? " · " + pending.length : ""}</h3>
        {requestError && <p role="alert">{requestError}</p>}
        {!requests && !requestError && <p role="status">Загружаем запросы…</p>}
        {requests && !pending.length && <p className="card-sub">Новых запросов нет.</p>}
        <div className="team-access-list">{pending.map(request => {
          const member = workspace.members.find(person => person.userId === request.userId);
          return <RequestCard key={request.id} request={request} showName action={member?.canEditAccess
            ? () => setEditor({ member, review: request }) : undefined} />;
        })}</div>
        <RequestHistory requests={teamRequests} showName />
      </div>}
      {selectedMember && <section className="team-access-history" aria-label="Доступ участника">
        <h3>{selectedMember.email}</h3>
        <AccessOverview access={selectedMember} stores={storeOptions} />
        {canManage && <AccessHistory key={workspace.activeCompanyId + ':' + selectedMember.userId + ':' + selectedMember.accessRevision}
          userId={selectedMember.userId} stores={storeOptions} />}
        <div className="header-actions">
          {selectedMember.canEditAccess && <button className="btn btn-outline" type="button" onClick={event => setEditor({ member: selectedMember, opener: event.currentTarget })}>Изменить доступ</button>}
          <Link className="btn" href="/team?section=members">К списку участников</Link>
        </div>
      </section>}
      {!selectedMember && <div className="team-access-list team-access-history">
        {workspace.members.map(member => <article className="team-access-person" key={member.userId}>
          <h3>{member.email}{member.userId === workspace.currentUserId ? " · вы" : ""}</h3>
          <p><strong>{ROLE_LABEL[member.role]}</strong> · {storesLabel(member.storeAccess, storeOptions)}</p>
          <p className="card-sub">{member.role === "owner" || member.role === "admin" ? "Все разделы" : accessSectionLabels(member.sections) || "Нет рабочих разделов"}</p>
          <div className="header-actions">
            <Link className="btn btn-outline" href={member.userId === workspace.currentUserId ? "/team?section=access" :
              "/team?" + new URLSearchParams({ section: "members", member: member.userId })}>Посмотреть доступ</Link>
            {member.canEditAccess && <>
              <button className="btn btn-outline" type="button" onClick={event => setEditor({ member, opener: event.currentTarget })}>Изменить доступ</button>
              <button className="btn" type="button" disabled={busy} aria-label={"Удалить участника " + member.email}
                onClick={() => void remove(member.userId)}><Trash2 size={16} /></button>
            </>}
          </div>
        </article>)}
      </div>}
    </section>}
    {branch === 'invitations' && canManage && workspace && <section className="card"><div className="page-header"><h2>Отправленные приглашения</h2>
      <button type="button" className="btn btn-primary" onClick={event => setEditor({ opener: event.currentTarget })}><UserPlus size={17} /> Пригласить сотрудника</button></div>
      {inviteLink && <div className="header-actions"><input readOnly value={inviteLink} aria-label="Ссылка приглашения" />
        <button type="button" className="btn" onClick={() => void copyLink()}><Copy size={16} /> Скопировать ссылку</button></div>}
      {!workspace.invitations.length && <p>Приглашений пока нет.</p>}
      {!!workspace.invitations.length && <SortableTable label="Приглашения" rows={workspace.invitations} rowKey={item => item.id}
        columns={[
          { key: 'email', title: 'Адрес приглашения', value: item => item.email },
          { key: 'role', title: 'Роль', value: item => ROLE_LABEL[item.role] },
          { key: 'status', title: 'Статус', value: statusLabel },
          { key: 'mail', title: 'Почта', value: item => item.emailSentAt, render: item => item.emailSentAt
            ? <>Принято к отправке<br /><time dateTime={item.emailSentAt}>{inviteDates.format(new Date(item.emailSentAt))}</time></>
            : "Отправка не подтверждена" },
          { key: 'accepted', title: 'Принято', value: item => item.acceptedAt, render: item => item.acceptedAt ? inviteDates.format(new Date(item.acceptedAt)) : "—" },
          { key: 'stores', title: 'Магазины', value: item => storesLabel(item.storeAccess, storeOptions) },
          { key: 'expires', title: 'Срок', value: item => item.expiresAt, render: item => inviteDates.format(new Date(item.expiresAt)) },
          { key: 'action', title: 'Действие', sortable: false, value: () => null,
            render: item => !item.acceptedAt && !item.revokedAt && <div className="header-actions">
              {(item.role !== "admin" || workspace.role === "owner") && <button className="btn btn-outline" disabled={busy} onClick={() => void resend(item.id)}>Отправить повторно</button>}
              <button className="btn btn-outline" disabled={busy} onClick={() => void revoke(item.id)}>Отозвать</button>
            </div> },
        ]} />}
    </section>}
    {editor && self && workspace && <AccessEditor actor={self} stores={storeOptions} companyName={companyName}
      member={editor.member} review={editor.review} opener={editor.opener} onClose={() => setEditor(null)}
      onDecline={editor.review ? async resolution => {
        await declineAccessRequest(editor.review!.userId, workspace.activeCompanyId, editor.review!.id, resolution);
        setEditor(null); setMessage("Запрос отклонён."); await refreshRequests();
      } : undefined}
      onSave={async input => {
        if (editor.member) {
          await changeMemberAccess(editor.member.userId, { companyId: workspace.activeCompanyId, revision: editor.member.accessRevision!,
            role: input.role, permissions: input.permissions, requestId: editor.review?.id, resolution: input.resolution });
          setMessage(editor.review ? "Доступ сохранён. Запрос одобрен." : "Доступ участника обновлён.");
          setEditor(null);
          await Promise.all([refresh(), refreshRequests()]);
        } else {
          const result = await inviteMember({ companyId: workspace.activeCompanyId, email: input.email, role: input.role, permissions: input.permissions });
          setEditor(null); setInviteLink(result.link);
          setMessage(result.emailSent ? "Почтовый сервис принял приглашение к отправке." :
            "Приглашение создано. Можно скопировать ссылку или повторить отправку письма.");
          await refresh();
        }
      }} />}
  </div>;
}

function RequestCard({ request, showName, action }: { request: AccessRequest; showName?: boolean; action?: () => void }) {
  return <article className="team-access-request">
    {showName && <h3>{request.email}</h3>}
    <p className="team-access-state">{REQUEST_STATUS[request.status]} · {inviteDates.format(new Date(request.resolvedAt ?? request.createdAt))}</p>
    <p>{request.reason}</p>
    {request.resolution && <p><strong>Ответ</strong> {request.resolution}</p>}
    {action && <div className="header-actions"><button type="button" className="btn btn-card-action" onClick={action}>Рассмотреть запрос →</button></div>}
  </article>;
}

function RequestHistory({ requests, showName }: { requests: AccessRequest[]; showName?: boolean }) {
  const past = requests.filter(request => request.status !== "pending");
  return past.length > 0 && <details className="team-access-history"><summary>Рассмотренные запросы · {past.length}</summary>
    <div className="team-access-list">{past.map(request => <RequestCard key={request.id} request={request} showName={showName} />)}</div>
  </details>;
}
