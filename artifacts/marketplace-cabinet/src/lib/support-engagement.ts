import { useEffect, useRef } from 'react';
import { supportRequest } from './support-api';

export function trackSupportAction(event: 'photo-ready' | 'photo-queued' | 'schedule-saved' | 'price-previewed' | 'prices-submitted' | 'first-report') {
  void supportRequest('/events', { method: 'POST', keepalive: true, body: JSON.stringify({ event }) }).catch(() => undefined);
}

type OperationOutcome = 'sent' | 'partial' | 'failed';

type OperationKind = 'photo' | 'ad-schedule' | 'bulk-price' | 'connect-store' | 'cost-import';
type OperationAttempt = { operationId: string; attempt: number };
export function createSupportOperation(kind: OperationKind, retry: { current: OperationAttempt | undefined } = { current: undefined }) {
  return () => {
    if (!globalThis.crypto?.randomUUID) return () => undefined;
    const previous = retry.current;
    const target = previous && previous.attempt < 100
      ? { ...previous, attempt: previous.attempt + 1 }
      : { operationId: crypto.randomUUID(), attempt: 1 };
    retry.current = target;
    const record = (outcome: 'started' | OperationOutcome) => {
      void supportRequest('/operation', { method: 'POST', keepalive: true,
        body: JSON.stringify({ ...target, kind, outcome }) }).catch(() => undefined);
    };
    let finished = false;
    record('started');
    return (outcome: OperationOutcome) => {
      if (finished) return;
      finished = true;
      if (outcome === 'sent' && retry.current === target) retry.current = undefined;
      record(outcome);
    };
  };
}

export function useSupportOperation(kind: OperationKind) {
  const retry = useRef<OperationAttempt | undefined>(undefined);
  return createSupportOperation(kind, retry);
}

export const sectionNames: Record<string, string> = {
  dashboard: 'Дашборд', sales: 'Продажи', 'abc-xyz': 'ABC/XYZ-анализ',
  promotion: 'Продвижение и акции', campaigns: 'Рекламные кампании', actions: 'Акции', search: 'Поисковые запросы',
  inbox: 'Отзывы и чаты', 'wb-auto-replies': 'Автоответы ВБ', products: 'Товары', catalog: 'Каталог',
  prices: 'Цены', minimum: 'Себестоимость и минимальные цены', barcodes: 'Штрихкоды',
  'photo-tests': 'Тест главного фото', inventory: 'Запасы и поставки', finance: 'Финансы', unit: 'Юнит-экономика',
  quality: 'Качество и штрафы', events: 'События магазинов', settings: 'Подключения API', team: 'Компания и команда',
  tasks: 'Поручения', support: 'Поддержка', chats: 'Чаты с ИИ', marketplaces: 'Маркетплейсы', invitations: 'Приглашения',
};

const subsections: Record<string, readonly string[]> = {
  sales: ['abc-xyz'], promotion: ['campaigns', 'actions', 'search'], inbox: ['wb-auto-replies'],
  products: ['catalog', 'prices', 'minimum', 'barcodes', 'photo-tests'], finance: ['unit'],
};

export function sectionForEngagement(path: string) {
  const [, root, detail] = path.split(/[/?#]/);
  if (!root) return 'dashboard';
  if (root === 'marketplace') return 'marketplaces';
  if (subsections[root]?.includes(detail)) return detail;
  return Object.hasOwn(sectionNames, root) ? root : null;
}

export function useReportSpeed(section: 'dashboard' | 'sales' | 'finance', key: string, available: boolean, current: boolean) {
  const measurement = useRef<{ key: string; visibleSince?: number; visibleMs: number; saved: boolean; current: boolean } | undefined>(undefined);
  useEffect(() => {
    if (measurement.current?.key !== key) {
      measurement.current = { key, visibleMs: 0, saved: false, current: false };
    }
    const target = measurement.current;
    function measure() {
      const now = performance.now();
      if (document.hidden) {
        if (target.visibleSince !== undefined) target.visibleMs += now - target.visibleSince;
        target.visibleSince = undefined;
        return;
      }
      target.visibleSince ??= now;
      const stage = current ? 'current' : 'saved';
      if (!available || target[stage]) return;
      const milliseconds = Math.max(1, Math.round(target.visibleMs + now - target.visibleSince));
      if (milliseconds > 86_400_000) return;
      target[stage] = true;
      void supportRequest('/page-speed', { method: 'POST', keepalive: true,
        body: JSON.stringify({ section, stage, milliseconds }) }).catch(() => undefined);
    }
    measure();
    document.addEventListener('visibilitychange', measure);
    return () => document.removeEventListener('visibilitychange', measure);
  }, [section, key, available, current]);
}

const idleAfter = 60;
const clock = () => Math.floor((performance.timeOrigin + performance.now()) / 1000);
const isForeground = () => document.visibilityState === 'visible' && document.hasFocus();

export function useSupportEngagement(path: string) {
  const section = sectionForEngagement(path);
  useEffect(() => {
    if (!section) return;
    let lastAction = clock();
    let start: number | null = isForeground() ? lastAction : null;
    const flush = () => {
      if (start === null) return;
      const end = Math.min(clock(), lastAction + idleAfter);
      if (end <= start) return;
      const from = Math.max(start, end - 30);
      start = end;
      void supportRequest('/engagement', { method: 'POST', keepalive: true,
        body: JSON.stringify({ section, from, to: end }) }).catch(() => undefined);
    };
    const pause = () => { flush(); start = null; };
    const interact = () => {
      if (!isForeground()) return;
      const now = clock();
      if (now >= lastAction + idleAfter) pause();
      lastAction = now;
      start ??= now;
    };
    const onVisibility = () => { if (isForeground()) interact(); else pause(); };
    const tick = () => {
      if (!isForeground() || clock() >= lastAction + idleAfter) pause();
      else flush();
    };
    const actions = ['pointerdown', 'keydown', 'scroll'] as const;
    for (const event of actions) document.addEventListener(event, interact, { passive: true, capture: true });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', interact);
    window.addEventListener('blur', pause);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', interact);
    const timer = window.setInterval(tick, 20_000);
    return () => {
      pause();
      window.clearInterval(timer);
      for (const event of actions) document.removeEventListener(event, interact, true);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', interact);
      window.removeEventListener('blur', pause);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', interact);
    };
  }, [section]);
}
