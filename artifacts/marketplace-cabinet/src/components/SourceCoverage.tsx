import { Link } from "wouter";
import { formatMoscowDateTime } from "@/lib/format";

export type SourceStatus = {
  state: string;
  stale: boolean;
  updatedAt: string | null;
  nextAttemptAt?: string | null;
  issue?: string | null;
};

export default function SourceCoverage({ store, sync, problem, covered, total }: {
  store: number; sync?: SourceStatus; problem?: string; covered?: number; total?: number;
}) {
  const partial = covered !== undefined && total !== undefined && covered < total;
  if (!partial && !sync?.stale && !problem) return null;
  const blocked = sync?.state === "blocked" || /(?:403|нет доступа|недостаточно прав)/i.test(problem ?? "");
  const reason = problem || sync?.issue || (blocked ? "Источник требует проверки" :
    sync?.state === "waiting" ? "Ждём следующую попытку загрузки" :
    sync?.state === "running" || sync?.state === "queued" ? "Данные загружаются" : "Часть периода пока не подтверждена");
  return <div className="section-data-action" role="note">
    <p>{partial ? `Подтверждено ${covered} из ${total} дн. · ` : ""}{reason}</p>
    {sync?.updatedAt && <p className="card-sub">Последняя успешная загрузка · {formatMoscowDateTime(sync.updatedAt)} МСК</p>}
    {!blocked && sync?.nextAttemptAt && <p className="card-sub">Следующая попытка · {formatMoscowDateTime(sync.nextAttemptAt)} МСК</p>}
    <Link className="btn btn-outline btn-sm" href={blocked
      ? "/settings?section=api#connection-store-" + store
      : "/settings/integrations?storeId=" + store}>{blocked ? "Проверить подключение магазина" : "Состояние источников магазина"}</Link>
  </div>;
}
