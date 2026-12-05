export type AiChatAccess = {
  storeIds: string[];
  sections: string[];
  allStores: boolean;
  finance: boolean;
};

const unrestricted: AiChatAccess = { storeIds: [], sections: [], allStores: false, finance: false };
const unknown: AiChatAccess = { ...unrestricted, allStores: true, finance: true };
const financeFields = new Set(['orderAmount', 'boughtAmount', 'revenue', 'expenses', 'cost', 'margin', 'profitability']);
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function parseAiChatAccess(context: string): AiChatAccess | null {
  if (context.length > 20_000) return null;
  let value: Record<string, unknown> | undefined;
  try { value = object(JSON.parse(context)); } catch { return null; }
  if (!value) return null;
  if (!Object.keys(value).length) return unrestricted;

  const reference = typeof value.reference === 'string' ? value.reference : '';
  const path = reference.split('?')[0];
  const block = new URLSearchParams(reference.split('?')[1]).get('block') ?? '';
  const sections: string[] = [];
  if (path === '/finance/unit' || path === '/unit') sections.push('finance');
  else if (value.sectionId === 'products' || /^\/(?:costs|products\/minimum)$/.test(path)) sections.push('products');
  if (value.sectionId === 'analytics' || path === '/sales' || path.startsWith('/sales/')) sections.push('analytics');
  if (value.sectionId === 'funnel' || path === '/promotion' || path.startsWith('/promotion/')) sections.push('funnel');
  let finance = value.finances != null || sections.some(section => section === 'products' || section === 'finance') ||
    /^finance-|^store-\d+-(?:revenue|expenses)$/.test(block);

  // Older dashboard snapshots have store IDs only inside their payload.
  const data = value.data;
  const storeRows = Array.isArray(data) ? data : object(data)?.stores;
  const ids = [
    ...(Array.isArray(value.storeIds) ? value.storeIds : []),
    ...(Array.isArray(storeRows) ? storeRows.map(row => object(row)?.id) : []),
  ];
  const storeIds = [...new Set(ids.flatMap(id => {
    const text = typeof id === 'string' || typeof id === 'number' ? String(id) : '';
    return /^[1-9]\d*$/.test(text) ? [text] : [];
  }))];

  const queue: unknown[] = [data];
  while (queue.length && !finance) {
    const entry = queue.pop();
    if (Array.isArray(entry)) queue.push(...entry);
    else for (const [key, child] of Object.entries(object(entry) ?? {})) {
      if (financeFields.has(key) && child != null) { finance = true; break; }
      if (child !== null && typeof child === 'object') queue.push(child);
    }
  }
  const emptyStoreReport = Array.isArray(storeRows) && storeRows.length === 0 && !finance;
  return { storeIds, sections, finance, allStores: !storeIds.length && !emptyStoreReport };
}

export function conversationAccess(saved: AiChatAccess | null, context: string): AiChatAccess {
  const current = parseAiChatAccess(context) ?? unknown;
  if (!saved) return current;
  return {
    storeIds: [...new Set([...saved.storeIds, ...current.storeIds])],
    sections: [...new Set([...saved.sections, ...current.sections])],
    allStores: saved.allStores || current.allStores,
    finance: saved.finance || current.finance,
  };
}

export function canReadAiAnalytics(member: {
  role: string;
  storeAccess: 'all' | string[];
  sections: string[];
  canSeeFinance: boolean;
} | undefined, access: AiChatAccess): boolean {
  if (!member) return false;
  if (member.role === 'owner' || member.role === 'admin') return true;
  const stores = member.storeAccess;
  return member.sections.includes('dashboard') && (!access.finance || member.canSeeFinance) &&
    access.sections.every(section => member.sections.includes(section)) &&
    (stores === 'all' || !access.allStores && access.storeIds.every(id => stores.includes(id)));
}
