import { encryptCredentials } from './marketplace-credentials.ts';
import { providerFetch } from './sync-context.ts';

const feedbackHost = 'https://feedbacks-api.wildberries.ru';
const chatHost = 'https://buyer-chat-api.wildberries.ru';
const pageSize = 30;
type Json = Record<string, unknown>;
const record = (value: unknown): Json => value && typeof value === 'object' ? value as Json : {};
const string = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const rows = (value: unknown) => Array.isArray(value) ? value.map(record) : null;
export type InboxTab = 'feedbacks' | 'questions' | 'chats';
export type ReplyRule = { storeId: number | null; article: string; text: string };
export const isInboxTab = (value: unknown): value is InboxTab => value === 'feedbacks' || value === 'questions' || value === 'chats';

export function safeInboxPage(path: string, payload: unknown) {
  const root = record(payload);
  if (root.error || (Array.isArray(root.errors) && root.errors.length)) throw new Error('ВБ вернул ошибку при загрузке обращений.');
  if (path === '/api/v1/seller/chats') {
    return { chats: rows(root.result)?.map(chat => {
      const card = record(chat.goodCard), last = record(chat.lastMessage);
      return { id: string(chat.chatID), article: string(card.nmID), order: string(card.rid),
        preview: string(last.text), timestamp: count(last.addTimestamp),
        sign: typeof chat.replySign === 'string' && chat.replySign ? encryptCredentials({ value: chat.replySign }) : null };
    }).filter(row => row.id) ?? null };
  }
  if (path === '/api/v1/seller/events') {
    const data = record(root.result);
    return { next: data.totalEvents === 0 ? null : count(data.next), messages: rows(data.events)?.map(event => {
      const message = record(event.message);
      return { id: string(event.eventID), chatId: string(event.chatID),
        sender: event.sender === 'seller' ? 'seller' : event.sender === 'client' ? 'client' : '',
        text: string(message.text), timestamp: count(event.addTimestamp) };
    }).filter(row => row.id && row.chatId && row.text && row.sender) ?? null };
  }
  const data = record(root.data);
  return { unanswered: count(data.countUnanswered), answered: count(data.countArchive),
    items: rows(path.endsWith('/questions') ? data.questions : data.feedbacks)?.map(item => {
      const product = record(item.productDetails), answer = record(item.answer);
      return { id: string(item.id), article: string(product.supplierArticle) || string(product.nmId),
        title: string(product.productName), text: string(item.text), pros: string(item.pros), cons: string(item.cons),
        rating: count(item.productValuation), date: string(item.createdDate), answer: string(answer.text),
        ...(answer.state === 'wbRu' || (path.endsWith('/questions') && item.state === 'wbRu') ? { published: true } : {}),
        ...(path.endsWith('/feedbacks') && {
          firstName: string(item.userName).trim().match(/^[\p{L}][\p{L}-]{0,39}(?=\s|$)/u)?.[0] ?? '',
        }),
        editable: answer.editable === true || answer.isEditable === true };
    }).filter(row => row.id) ?? null };
}

type InboxPage = {
  items?: NonNullable<Extract<ReturnType<typeof safeInboxPage>, { items?: unknown }>['items']>;
  chats?: NonNullable<Extract<ReturnType<typeof safeInboxPage>, { chats?: unknown }>['chats']>;
  messages?: NonNullable<Extract<ReturnType<typeof safeInboxPage>, { messages?: unknown }>['messages']>;
  next?: number | null;
  unanswered?: number | null;
  answered?: number | null;
};

export async function loadInbox(apiKey: string, tab: InboxTab, answered: boolean, page: number, oldest = false): Promise<InboxPage> {
  const url = tab === 'chats' ? chatHost + '/api/v1/seller/chats' :
    feedbackHost + '/api/v1/' + tab + '?' + new URLSearchParams({
      isAnswered: String(answered), take: String(pageSize), skip: String(page * pageSize), order: oldest ? 'dateAsc' : 'dateDesc',
    });
  const response = await providerFetch(url, { headers: { Authorization: apiKey } });
  const result = await response.json() as InboxPage;
  if (!(tab === 'chats' ? Array.isArray(result.chats) : Array.isArray(result.items))) {
    throw new Error('ВБ вернул неизвестный формат списка обращений.');
  }
  return result;
}

export async function loadChatEvents(apiKey: string, cursor: number): Promise<InboxPage> {
  const url = chatHost + '/api/v1/seller/events' + (cursor ? '?next=' + cursor : '');
  const response = await providerFetch(url, { headers: { Authorization: apiKey } });
  const result = await response.json() as InboxPage;
  if (!Array.isArray(result.messages)) throw new Error('ВБ вернул неизвестный формат истории чатов.');
  return { messages: result.messages, next: result.next && result.next > cursor ? result.next : null };
}

export function wbReply(tab: InboxTab, id: string, message: string, editing: boolean, sign?: string) {
  if (tab === 'chats') {
    if (!sign) throw new Error('ВБ пока не передал возможность ответить в этом чате.');
    const body = new FormData();
    body.set('replySign', sign);
    body.set('message', message);
    return { url: chatHost + '/api/v1/seller/message', method: 'POST', body };
  }
  return tab === 'questions'
    ? { url: feedbackHost + '/api/v1/questions', method: 'PATCH', body: JSON.stringify({ id, answer: { text: message }, state: 'wbRu' }) }
    : { url: feedbackHost + '/api/v1/feedbacks/answer', method: editing ? 'PATCH' : 'POST', body: JSON.stringify({ id, text: message }) };
}

export function replyForReview(rules: ReplyRule[], storeId: number, review: {
  article: string; rating: number | null; answer: string; firstName?: string;
}) {
  if (review.answer || review.rating !== 5) return null;
  const article = review.article.trim().toLocaleLowerCase("ru-RU");
  const priority = (rule: ReplyRule) => (rule.article ? 2 : 0) + (rule.storeId === null ? 0 : 1);
  const matching = rules.filter(rule => (rule.storeId === null || rule.storeId === storeId) &&
    (!rule.article || rule.article.toLocaleLowerCase("ru-RU") === article))
    .sort((a, b) => priority(b) - priority(a));
  return matching[0]?.text.replaceAll("{имя}", review.firstName || "Дорогой клиент") ?? null;
}
