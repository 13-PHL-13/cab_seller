import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeInboxPage, wbReply } from './marketplace-inbox.ts';
import { assertReplaySafe, syncPolicy } from './sync-context.ts';

test('questions preserve real zero and distinguish absent data from an empty list', () => {
  const empty = safeInboxPage('/api/v1/questions', { data: { countUnanswered: 0, questions: [] } });
  assert.equal(empty.unanswered, 0);
  assert.deepEqual(empty.items, []);
  const unknown = safeInboxPage('/api/v1/questions', { data: {} });
  assert.equal(unknown.unanswered, null);
  assert.equal(unknown.items, null);
});

test('WB reply payloads and pagination calls respect provider contracts', () => {
  const question = wbReply('questions', 'question-id', 'Ответ', false);
  assert.equal(question.method, 'PATCH');
  assert.deepEqual(JSON.parse(String(question.body)), { id: 'question-id', answer: { text: 'Ответ' }, state: 'wbRu' });
  assert.equal(wbReply('feedbacks', 'review-id', 'Ответ', true).method, 'PATCH');
  const feedback = 'https://feedbacks-api.wildberries.ru/api/v1/feedbacks';
  assert.equal(syncPolicy(feedback).group, syncPolicy(question.url).group);
  assert.doesNotThrow(() => assertReplaySafe(feedback + '?skip=30', 'GET'));
  assert.throws(() => assertReplaySafe(question.url, question.method));
});

test('empty WB event page terminates pagination', () => {
  const events = safeInboxPage('/api/v1/seller/events', { result: { totalEvents: 0, next: 42, events: [] } });
  assert.equal(events.next, null);
  assert.deepEqual(events.messages, []);
});
