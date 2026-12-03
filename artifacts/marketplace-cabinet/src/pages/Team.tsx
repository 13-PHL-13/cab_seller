import SortableTable from "@/components/SortableTable";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { Building2, Copy, Plus, RefreshCw, Send, Trash2, UserPlus, Users } from "lucide-react";
import { acceptInvitation, createCompany, getInvitation, getWorkspace, inviteMember, removeMember, resendInvitation, revokeInvitation, switchCompany } from "@/lib/workspace-api";
import type { CompanyRole, Workspace, WorkspaceInvitation } from "@/lib/workspace-api";
import { getMarketplaceStores } from "@/lib/marketplace-api";

const ROLE_LABEL: Record<CompanyRole, string> = { owner: "Владелец", admin: "Администратор", lead: "Руководитель", employee: "Сотрудник" };
const SECTION_LABELS: Record<string, string> = { dashboard: "Дашборд", marketplaces: "Маркетплейсы", funnel: "Продвижение и акции", analytics: "Продажи", inbox: "Отзывы и чаты", inventory: "Запасы и поставки", finance: "Финансы", quality: "Качество и штрафы", events: "События магазинов", products: "Товары", tasks: "Поручения", settings: "Подключения API" };
const statusLabel = (item: WorkspaceInvitation) => item.acceptedAt ? "Принято" : item.revokedAt ? "Отозвано"
  : new Date(item.expiresAt).getTime() <= Date.now() ? "Истекло" : "Ожидает принятия";
const inviteDates = new Intl.DateTimeFormat("ru-RU", { timeZone: "Asia/Yekaterinburg", dateStyle: "short", timeStyle: "short" });

export default function TeamPage() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [name, setName] = useState(""); const [email, setEmail] = useState("");
  const [role, setRole] = useState<Exclude<CompanyRole, "owner">>("employee");
  const [sections, setSections] = useState(["dashboard", "marketplaces", "funnel", "analytics", "products"]);
  const [storeOptions, setStoreOptions] = useState<Array<{ id: number; storeName: string; marketplace: string }>>([]);
  const [storeAccessAll, setStoreAccessAll] = useState(true); const [selectedStores, setSelectedStores] = useState<string[]>([]);
  const [finance, setFinance] = useState(false); const [editCogs, setEditCogs] = useState(false); const [prices, setPrices] = useState(false); const [tasks, setTasks] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [message, setMessage] = useState(""); const [inviteLink, setInviteLink] = useState("");
  const [invitation, setInvitation] = useState<{ companyName: string; email: string; role: string } | null>(null);
  const [location] = useLocation();
  const query = new URLSearchParams(useSearch());
  const invitationToken = query.get("token");
  const invitationPage = location === '/invitations/accept';
  const branch = query.get("section") ?? (window.location.hash === '#team-members' ? 'members'
    : window.location.hash === '#team-companies' ? 'companies' : '');

  async function refresh() { setError(""); try { setWorkspace(await getWorkspace()); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось загрузить компанию."); return; } try { setStoreOptions((await getMarketplaceStores()).stores); } catch { setStoreOptions([]); } }
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (branch !== "invitations") return;
    const timer = window.setInterval(() => void getWorkspace().then(setWorkspace).catch(() => undefined), 25_000);
    return () => window.clearInterval(timer);
  }, [branch]);
  useEffect(() => { if (invitationToken) void getInvitation(invitationToken).then(setInvitation).catch((err) => setError(err instanceof Error ? err.message : "Приглашение недействительно.")); }, [invitationToken]);

  async function create(event: FormEvent) { event.preventDefault(); setBusy(true); setError(""); try { await createCompany(name); window.location.reload(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось создать компанию."); } finally { setBusy(false); } }
  async function chooseCompany(id: string) { setBusy(true); setError(""); try { await switchCompany(id); window.location.reload(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось сменить компанию."); } finally { setBusy(false); } }
  async function sendInvite(event: FormEvent) { event.preventDefault(); setBusy(true); setError(""); setMessage(""); setInviteLink(""); try {
    const result = await inviteMember({ email, role, permissions: { sections, storeAccess: storeAccessAll ? "all" : selectedStores, canSeeFinance: finance, canEditCogs: editCogs, canApprovePrices: prices, canIssueTasks: tasks } });
    setInviteLink(result.link); setMessage(result.emailSent ? `Приглашение отправлено на ${result.email}.`
      : "Приглашение создано. Письмо не отправилось. Скопируйте ссылку или попробуйте отправить повторно."); setEmail(""); await refresh();
  } catch (err) { setError(err instanceof Error ? err.message : "Не удалось отправить приглашение."); } finally { setBusy(false); } }

  async function accept() { if (!invitationToken) return; setBusy(true); setError(""); try { await acceptInvitation(invitationToken); window.location.assign("/"); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось принять приглашение."); } finally { setBusy(false); } }
  async function resend(id: string) {
    setBusy(true); setError(""); setMessage(""); setInviteLink("");
    try {
      const result = await resendInvitation(id);
      setInviteLink(result.link);
      setMessage(result.emailSent ? "Приглашение отправлено повторно." : "Новая ссылка готова. Письмо не отправилось, скопируйте ссылку.");
      await refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Не удалось отправить приглашение повторно."); }
    finally { setBusy(false); }
  }
  async function copyLink() { if (!inviteLink) return; await navigator.clipboard.writeText(inviteLink); setMessage("Ссылка скопирована."); }
  async function revoke(id: string) { setBusy(true); setError(""); try { await revokeInvitation(id); await refresh(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось отозвать приглашение."); } finally { setBusy(false); } }
  async function remove(id: string) { if (!window.confirm("Удалить участника из компании?")) return; setBusy(true); setError(""); try { await removeMember(id); await refresh(); } catch (err) { setError(err instanceof Error ? err.message : "Не удалось удалить участника."); } finally { setBusy(false); } }

  const canManage = workspace?.role === "owner" || workspace?.role === "admin";
  const selectedMember = workspace?.members.find(member => member.userId === query.get("member"));
  const storesLabel = (access: "all" | string[]) => access === "all" ? "Все магазины" :
    access.map(id => storeOptions.find(store => String(store.id) === id)?.storeName ?? id).join(", ") || "Без доступа к магазинам";
  return <div className="page">
    <header className="page-header"><div><h1>Компания и команда</h1><p>Общие магазины, товары и отчёты с настраиваемыми правами доступа</p></div><button className="btn" onClick={() => void refresh()} disabled={busy}><RefreshCw size={16} /> Обновить</button></header>
    {error && <div className="alert alert-error" role="alert">{error}</div>}{message && <div className="alert alert-success" role="status">{message}</div>}
    {invitation && <section className="card" style={{ marginBottom: 20 }}><h2>Приглашение в компанию</h2><p>Компания «{invitation.companyName}» приглашает {invitation.email} с ролью «{ROLE_LABEL[invitation.role as CompanyRole] ?? invitation.role}».</p><button className="btn btn-primary" disabled={busy} onClick={() => void accept()}>Принять приглашение</button></section>}
    {!branch && !invitationPage && <>
      <section className="card"><h2>Мои компании</h2>
        {workspace && <p>Выбрана компания «{workspace.companies.find(company => company.id === workspace.activeCompanyId)?.name}»</p>}
        <Link className="btn btn-card-action" href="/team?section=companies">Подробнее →</Link>
      </section>
      <section className="card"><h2>Участники</h2>
        {workspace && <p>В компании {workspace.members.length} участников</p>}
        <Link className="btn btn-card-action" href="/team?section=members">Подробнее →</Link>
      </section>
      {canManage && <section className="card"><h2>Приглашения</h2>
        <p>Ожидают принятия · {workspace?.invitations.filter(item => statusLabel(item) === "Ожидает принятия").length ?? 0}</p>
        <Link className="btn btn-card-action" href="/team?section=invitations">Подробнее →</Link>
      </section>}
    </>}
    {branch === 'companies' && <section className="card" id="team-companies" style={{ marginBottom: 20 }}><h2><Building2 size={19} /> Мои компании</h2>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
        <select value={workspace?.activeCompanyId ?? ""} onChange={(e) => void chooseCompany(e.target.value)} disabled={!workspace || busy} aria-label="Активная компания">
          {workspace?.companies.map((company) => <option key={company.id} value={company.id}>{company.name} · {ROLE_LABEL[company.role]}</option>)}
        </select>
        <form onSubmit={create} style={{ display: "flex", gap: 8 }}><input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название новой компании" maxLength={120} required /><button className="btn" disabled={busy}><Plus size={16} /> Создать</button></form>
      </div>
    </section>}
    {branch === 'invitations' && canManage && <section className="card" style={{ marginBottom: 20 }}><h2><UserPlus size={19} /> Пригласить сотрудника</h2>
      <form onSubmit={sendInvite} style={{ display: "grid", gap: 14 }}>
        <div className="form-grid"><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="email@example.com" required /><select value={role} onChange={(e) => setRole(e.target.value as Exclude<CompanyRole, "owner">)}><option value="employee">Сотрудник</option><option value="lead">Руководитель</option>{workspace?.role === "owner" && <option value="admin">Администратор</option>}</select><button className="btn btn-primary" disabled={busy}><Send size={16} /> Отправить</button></div>
        <div><b>Доступ к разделам</b><div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 8 }}>{Object.entries(SECTION_LABELS).map(([id, label]) => <label key={id} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={sections.includes(id)} onChange={(e) => setSections((current) => e.target.checked ? [...current, id] : current.filter((item) => item !== id))} />{label}</label>)}</div></div>
        <div><b>Доступ к магазинам</b><div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 8 }}><label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={storeAccessAll} onChange={(e) => setStoreAccessAll(e.target.checked)} />Все магазины</label>{!storeAccessAll && storeOptions.map((store) => <label key={store.id} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={selectedStores.includes(String(store.id))} onChange={(e) => setSelectedStores((current) => e.target.checked ? [...current, String(store.id)] : current.filter((id) => id !== String(store.id)))} />{store.storeName} · {store.marketplace}</label>)}{!storeOptions.length && <small>Сначала подключите магазины в настройках API.</small>}</div></div>
        <div><b>Дополнительные права</b><div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: 8 }}>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={finance} onChange={(e) => setFinance(e.target.checked)} />Видеть финансы</label>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={editCogs} onChange={(e) => setEditCogs(e.target.checked)} />Изменять себестоимость</label>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={prices} onChange={(e) => setPrices(e.target.checked)} />Утверждать цены</label>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={tasks} onChange={(e) => setTasks(e.target.checked)} />Ставить задачи</label>
        </div></div>
      </form>
      {inviteLink && <div style={{ display: "flex", gap: 8, marginTop: 12 }}><input readOnly value={inviteLink} aria-label="Ссылка приглашения" /><button type="button" className="btn" onClick={() => void copyLink()}><Copy size={16} /> Скопировать ссылку</button></div>}
    </section>}
    {branch === 'members' && <section className="card" id="team-members" style={{ marginBottom: 20 }}><h2><Users size={19} /> Участники ({workspace?.members.length ?? 0})</h2>
      {selectedMember && <article className="invitation-inbox-item" aria-label="Доступ участника">
        <strong>{selectedMember.email} · {ROLE_LABEL[selectedMember.role]}</strong>
        <p>{storesLabel(selectedMember.storeAccess)}</p>
        <p>{selectedMember.sections.map(section => SECTION_LABELS[section] ?? section).join(", ") || "Доступ к разделам определяется ролью"}</p>
      </article>}
      {workspace && <SortableTable label="Участники" rows={workspace.members} rowKey={member => member.userId}
        columns={[
          { key: 'member', title: 'Участник', value: member => member.email,
            render: member => member.email + (member.userId === workspace.currentUserId ? " (вы)" : "") },
          { key: 'role', title: 'Роль', value: member => ROLE_LABEL[member.role] },
          { key: 'sections', title: 'Разделы', value: member => member.sections.map(section => SECTION_LABELS[section] ?? section).join(", ") },
          { key: 'permissions', title: 'Права', value: member => [member.canSeeFinance && "Финансы", member.canEditCogs && "Себестоимость", member.canApprovePrices && "Цены", member.canIssueTasks && "Задачи"].filter(Boolean).join(", ") },
          { key: 'action', title: 'Действие', sortable: false, value: () => null,
            render: member => canManage && member.role !== "owner" && member.userId !== workspace.currentUserId &&
              <button className="btn" title="Удалить участника" disabled={busy} onClick={() => void remove(member.userId)}><Trash2 size={15} /></button> },
        ]} />}
    </section>}
    {branch === 'invitations' && canManage && workspace && <section className="card"><h2>Отправленные приглашения</h2>
      {!workspace.invitations.length && <p>Приглашений пока нет.</p>}
      {!!workspace.invitations.length && <SortableTable label="Приглашения" rows={workspace.invitations} rowKey={item => item.id}
        columns={[
          { key: 'email', title: 'Адрес приглашения', value: item => item.email },
          { key: 'role', title: 'Роль', value: item => ROLE_LABEL[item.role] },
          { key: 'status', title: 'Статус', value: statusLabel },
          { key: 'accepted', title: 'Принято', value: item => item.acceptedAt, render: item => item.acceptedAt ? inviteDates.format(new Date(item.acceptedAt)) : "—" },
          { key: 'stores', title: 'Магазины', value: item => storesLabel(item.storeAccess ?? []) },
          { key: 'expires', title: 'Срок', value: item => item.expiresAt, render: item => inviteDates.format(new Date(item.expiresAt)) },
          { key: 'action', title: 'Действие', sortable: false, value: () => null,
            render: item => !item.acceptedAt && !item.revokedAt && <div className="header-actions">
              {(item.role !== "admin" || workspace.role === "owner") && <button className="btn btn-outline" disabled={busy} onClick={() => void resend(item.id)}>Отправить повторно</button>}
              <button className="btn btn-outline" disabled={busy} onClick={() => void revoke(item.id)}>Отозвать</button>
            </div> },
        ]} />}
    </section>}
  </div>;
}
