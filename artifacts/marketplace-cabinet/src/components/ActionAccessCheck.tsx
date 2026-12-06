import { useState, type FormEvent } from "react";
import { Link } from "wouter";
import { workspaceRequest, WorkspaceRequestError } from "@/lib/collaboration-api";
import type { Workspace } from "@/lib/workspace-api";

export default function ActionAccessCheck({ workspace, selfOnly = false }: { workspace: Workspace; selfOnly?: boolean }) {
  const members = selfOnly ? workspace.members.filter(member => member.userId === workspace.currentUserId) : workspace.members;
  const [member, setMember] = useState(selfOnly ? workspace.currentUserId : "");
  const [store, setStore] = useState("");
  const [action, setAction] = useState("dashboard");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ allowed: boolean; reason: string }>();
  async function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !member || !store) return;
    setBusy(true); setResult(undefined);
    try { setResult(await workspaceRequest("/api/workspace/action-access?" + new URLSearchParams({ member, store, action }))); }
    catch (error) { setResult({ allowed: false, reason: error instanceof WorkspaceRequestError && error.status === 403
      ? "Права изменились. Откройте текущий доступ участника." : error instanceof Error ? error.message : "Проверка недоступна." }); }
    finally { setBusy(false); }
  }
  return <details className="section-data-action">
    <summary>Проверить доступ к действию</summary>
    <form onSubmit={check}>
      <div className="form-grid">
        {!selfOnly && <label className="form-field">Сотрудник<select aria-label="Сотрудник для проверки" required disabled={busy} value={member} onChange={event => {
          setMember(event.target.value); setResult(undefined);
        }}><option value="">Выберите сотрудника</option>{members.map(item => <option key={item.userId} value={item.userId}>{item.email}</option>)}</select></label>}
        <label className="form-field">Магазин<select aria-label="Магазин для проверки доступа" required disabled={busy} value={store} onChange={event => {
          setStore(event.target.value); setResult(undefined);
        }}><option value="">Выберите магазин</option>{workspace.stores?.map(item => <option key={item.id} value={item.id}>
          {item.marketplace === "ozon" ? "Ozon" : "ВБ"} · {item.storeName}</option>)}</select></label>
        <label className="form-field">Действие<select aria-label="Действие для проверки доступа" disabled={busy} value={action} onChange={event => {
          setAction(event.target.value); setResult(undefined);
        }}><option value="dashboard">Смотреть дашборд</option><option value="finance">Смотреть финансовый отчёт</option>
          <option value="price">Применять изменения цен</option><option value="cost">Менять себестоимость</option></select></label>
      </div>
      <button className="btn btn-primary" type="submit" disabled={busy || !member || !store}>{busy ? "Проверяем…" : "Проверить доступ"}</button>
      {result && <div role="status">
        <p>{result.reason}</p>
        {result.allowed ? <Link className="btn btn-outline" href={"/settings/integrations?storeId=" + store}>Проверить доступ ключа площадки</Link>
          : <Link className="btn btn-outline" href={selfOnly ? "/team?section=access#team-access" : "/team?section=members&member=" + encodeURIComponent(member)}>
            {selfOnly ? "К запросу на расширение доступа" : "Открыть права участника"}</Link>}
      </div>}
    </form>
  </details>;
}
