import type { ReactNode } from "react";

export type DataState = "loading" | "empty" | "filtered" | "partial" | "disconnected" | "unavailable" | "error";

const description: Record<DataState, string> = {
  loading: "Загружаем отчёт…",
  empty: "За выбранный период записей нет.",
  filtered: "По выбранным фильтрам записей нет.",
  partial: "Часть сведений ещё недоступна.",
  disconnected: "Подключите магазин, чтобы получить данные.",
  unavailable: "Источник пока не подтвердил данные.",
  error: "Не удалось обновить данные.",
};

export default function DataNotice({ state, text, action }: { state: DataState; text?: string; action?: ReactNode }) {
  return <div className="section-data-notice">
    <p className="card-sub" role={state === "error" ? "alert" : state === "loading" || state === "partial" ? "status" : undefined}>
      {text ?? description[state]}
    </p>
    {action}
  </div>;
}
