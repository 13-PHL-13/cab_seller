export interface TaskBlockContext {
  sectionId?: 'products' | 'dashboard' | 'analytics' | 'funnel' | 'inventory' | 'events' | 'quality' | 'inbox' | 'finance';
  section: string;
  stores: string;
  period: string;
  storeIds: string[];
  reference?: string;
  sourceKey?: string;
  sourceUpdatedAt?: string;
  partial?: boolean;
  image?: { dataUrl: string; width: number; height: number; at: string };
}
export function parseTaskBlock(value: unknown): TaskBlockContext | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value))
    throw new Error("Некорректный контекст поручения.");
  const v = value as Record<string, unknown>;
  if (
    typeof v.section !== "string" ||
    typeof v.stores !== "string" ||
    typeof v.period !== "string" ||
    !Array.isArray(v.storeIds) ||
    v.storeIds.length > 100 ||
    !v.storeIds.every((id) => typeof id === "string" && /^\d+$/.test(id))
  )
    throw new Error("Некорректный контекст поручения.");
  const result: TaskBlockContext = {
    ...(['products','dashboard','analytics','funnel','inventory','events','quality','inbox','finance'].includes(String(v.sectionId))
      ? { sectionId: v.sectionId as TaskBlockContext['sectionId'] } : {}),
    section: v.section.slice(0, 200),
    stores: v.stores.slice(0, 300),
    period: v.period.slice(0, 100),
    storeIds: v.storeIds,
  };
  if (
    typeof v.reference === "string" &&
    /^(?:\/[?#]|\/(?:costs|unit|products\/minimum|finance(?:\/unit)?|sales(?:\/report\/orders)?|promotion\/funnel|dashboard\/\d+|inventory|events|quality|inbox\/(?:feedbacks|questions|chats|ozon-reviews))\?)/.test(v.reference) &&
    !/[\\\r\n]/.test(v.reference) &&
    v.reference.length < 1000
  )
    result.reference = v.reference;
  if (typeof v.sourceKey === 'string') {
    const [section, store] = v.sourceKey.split(':', 2);
    if ((section !== 'events' && section !== 'quality') || section !== result.sectionId || result.storeIds.length !== 1 ||
      store !== result.storeIds[0] || !validTaskSourceKey(v.sourceKey)) {
      throw new Error("Некорректная ссылка на событие магазина.");
    }
    result.sourceKey = v.sourceKey;
  }
  if (typeof v.sourceUpdatedAt === "string" && v.sourceUpdatedAt.length <= 32 && Number.isFinite(Date.parse(v.sourceUpdatedAt))) {
    result.sourceUpdatedAt = new Date(v.sourceUpdatedAt).toISOString();
  }
  if (typeof v.partial === "boolean") result.partial = v.partial;
  if (v.image) {
    if (result.sourceKey || result.sectionId === 'inventory') throw new Error("Для этого поручения используется ссылка на источник.");
    const image = v.image as Record<string, unknown>;
    if (
      typeof image.dataUrl !== "string" ||
      image.dataUrl.length > 2600000 ||
      !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(
        image.dataUrl,
      ) ||
      typeof image.width !== "number" ||
      typeof image.height !== "number" ||
      image.width <= 0 ||
      image.height <= 0 ||
      image.width > 10000 ||
      image.height > 20000 ||
      typeof image.at !== "string" ||
      !Number.isFinite(Date.parse(image.at))
    )
      throw new Error("Некорректный снимок блока.");
    result.image = {
      dataUrl: image.dataUrl,
      width: image.width,
      height: image.height,
      at: image.at,
    };
  }
  return result;
}
export const validTaskSourceKey = (key: string) => /^(?:events|quality):[1-9]\d{0,9}:[\w.%:-]{1,230}$/.test(key);
export function mayReceiveBlock(
  member: {
    role: string;
    canSeeFinance: boolean;
    sections: string[];
    storeAccess: "all" | string[];
  },
  context: TaskBlockContext,
): boolean {
  if (member.role === "owner" || member.role === "admin") return true;
  return (
    (context.sourceKey != null || context.sectionId === 'inventory' || member.canSeeFinance) &&
    member.sections.includes(context.sectionId ?? "dashboard") &&
    (member.storeAccess === "all" ||
      (context.storeIds.length > 0 && context.storeIds.every((id) => member.storeAccess.includes(id))))
  );
}

export function visibleTaskContext<T extends Omit<TaskBlockContext, "storeIds"> & { storeIds?: string[] }>(
  member: Parameters<typeof mayReceiveBlock>[0] | undefined,
  context: T | null,
) {
  const permitted = context && member && mayReceiveBlock(member, { ...context, storeIds: context.storeIds ?? [] });
  return { context: permitted ? context : null, contextUnavailable: Boolean(context && !permitted) };
}
