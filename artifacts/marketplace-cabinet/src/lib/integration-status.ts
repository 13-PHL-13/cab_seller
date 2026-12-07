export type StoreDataset = {
  storeId: number; kind: string; state: string; hasSavedResult: boolean;
  currentConfiguration?: boolean; sourceUpdatedAt?: string | null; lastRequestedAt?: string;
  from?: string | null; to?: string | null; problem?: string | null;
};

export function latestDataset(items: StoreDataset[]) {
  return items.slice().sort((a, b) =>
    (b.to ?? b.from ?? "").localeCompare(a.to ?? a.from ?? "")
    || (b.lastRequestedAt ?? b.sourceUpdatedAt ?? "").localeCompare(a.lastRequestedAt ?? a.sourceUpdatedAt ?? ""))[0];
}

export function ordersState(dataset?: StoreDataset) {
  if (!dataset) return "В журнале за сутки нет записи о заказах";
  if (dataset.state === "paused") return "Загрузка заказов на паузе";
  if (dataset.state === "blocked") return "Загрузка заказов требует проверки";
  if (dataset.state === "waiting") return "Загрузка заказов ожидает повтора";
  if (dataset.state === "ready" && dataset.hasSavedResult) return "Заказы загружены";
  return "Загрузка заказов выполняется";
}
