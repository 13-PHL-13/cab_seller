import { providerFetch, SyncRejected } from './sync-context';

type Platform = 'ozon' | 'wildberries';
type RecordValue = Record<string, unknown>;
type Notice = { id: string; title: string; body: string; date: string; technical: boolean };
const ozon = 'https://api-seller.ozon.ru';
const wbNews = 'https://common-api.wildberries.ru/api/communications/v2/news';
const types = new Set(['SELLER_API_UPDATES', 'SELLER_API_NOTIFICATIONS', 'SELLER_NOTIFICATIONS_UPDATE_CONTENT']);
const record = (value: unknown) => value && typeof value === 'object' ? value as RecordValue : {};
const records = (values: unknown) => Array.isArray(values) ? values.map(record) : [];
const plain = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export function safeNoticePage(path: string, value: unknown) {
  const response = record(value);
  if (path === '/api/communications/v2/news') return {
    data: records(response.data).map(item => ({
      id: item.id, date: item.date, header: plain(item.header, 320), content: plain(item.content, 6000),
      types: records(item.types).map(type => ({ id: type.id })),
    })),
  };
  if (path === '/v3/chat/list') return {
    cursor: plain(response.cursor, 1000), has_next: response.has_next === true,
    chats: records(response.chats).flatMap(item => {
      const chat = record(item.chat);
      return types.has(String(chat.chat_type)) && typeof chat.chat_id === 'string'
        ? [{ chat: { chat_id: chat.chat_id, chat_type: chat.chat_type } }] : [];
    }),
  };
  return { messages: records(response.messages).map(item => ({
    message_id: item.message_id, created_at: item.created_at,
    data: Array.isArray(item.data) ? item.data.map(value => plain(value, 6000)).filter(Boolean).slice(0, 10) : [],
  })) };
}

export async function loadMarketplaceNotices(platform: Platform, keys: { apiKey: string; clientId?: string }, since: string) {
  const notices: Notice[] = [];
  if (platform === 'wildberries') {
    const response = await providerFetch(wbNews + '?' + new URLSearchParams({ from: since }), { headers: { Authorization: keys.apiKey } });
    if (!response.ok) throw new SyncRejected(response.status);
    const payload = record(await response.json());
    if (!Array.isArray(payload.data) && payload.data !== null) throw new Error('ВБ не вернул список сообщений.');
    for (const item of records(payload.data)) {
      const title = plain(item.header, 320);
      if (item.id == null || !title || typeof item.date !== 'string') continue;
      notices.push({ id: String(item.id), title, body: plain(item.content, 6000),
        date: item.date, technical: records(item.types).some(type => type.id === 8) });
    }
  } else {
    const headers = { 'Client-Id': keys.clientId ?? '', 'Api-Key': keys.apiKey, 'Content-Type': 'application/json' };
    async function request(path: string, body: object) {
      const response = await providerFetch(ozon + path, { method: 'POST', headers, body: JSON.stringify(body) });
      if (!response.ok) throw new SyncRejected(response.status);
      return record(await response.json());
    }
    let cursor = '';
    const chats = new Map<string, string>();
    for (let page = 0; page < 3; page++) {
      const result = await request('/v3/chat/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      for (const item of records(result.chats)) {
        const chat = record(item.chat);
        if (typeof chat.chat_id === 'string' && types.has(String(chat.chat_type))) chats.set(chat.chat_id, String(chat.chat_type));
      }
      if (result.has_next !== true || typeof result.cursor !== 'string' || !result.cursor || cursor === result.cursor) break;
      cursor = result.cursor;
    }
    for (const [id, type] of chats) {
      const result = await request('/v3/chat/history', { chat_id: id, limit: 25 });
      for (const message of records(result.messages)) {
        if (message.message_id == null || typeof message.created_at !== 'string' || message.created_at.slice(0, 10) < since) continue;
        const body = Array.isArray(message.data) ? plain(message.data.join('\n'), 6000) : '';
        if (!body) continue;
        notices.push({ id: id + ':' + message.message_id, title: body.split('\n').find(Boolean)?.slice(0, 220) || 'Сообщение Ozon',
          body, date: message.created_at, technical: type === 'SELLER_API_UPDATES' });
      }
    }
  }
  return { notices: notices.sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 200) };
}
