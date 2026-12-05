import { formatMoscowDateTime } from "@/lib/format";

export default function ReportRefreshError({ report }: { report?: { error?: string; receivedAt?: number } }) {
  if (!report?.error) return null;
  if (report.receivedAt === undefined) return <p role="alert">{report.error}</p>;
  return <p className="card-sub" role="status">
    {report.error} Показан отчёт, полученный {formatMoscowDateTime(report.receivedAt)}. Сервис повторит обновление.
  </p>;
}
