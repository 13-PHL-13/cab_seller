import { useEffect, useRef } from 'react';
import { supportRequest } from './support-api';

export function trackSupportAction(event: 'photo-ready' | 'photo-queued' | 'schedule-saved' | 'price-previewed' | 'prices-submitted' | 'first-report') {
  void supportRequest('/events', { method: 'POST', keepalive: true, body: JSON.stringify({ event }) }).catch(() => undefined);
}

export function trackFirstReportCoverage(marketplace: string, state: 'waiting' | 'partial' | 'empty' | 'complete') {
  void supportRequest('/first-report-coverage', { method: 'POST', keepalive: true,
    body: JSON.stringify({ marketplace, state }) }).catch(() => undefined);
}

type OperationOutcome = 'sent' | 'partial' | 'failed';
type OperationError = 'file-format' | 'validation' | 'request';
type OperationPhase = 'opened' | 'preview' | 'submitted' | OperationOutcome;

type OperationKind = 'photo' | 'ad-schedule' | 'bulk-price' | 'connect-store' | 'cost-import';
type OperationAttempt = { operationId: string; attempt: number; visitId: string; submitted: boolean; observed: Set<OperationPhase> };
let cachedVisit: { id: string; seen: number } | undefined;
function operationVisit() {
  const now = Date.now();
  const recent = (visit: typeof cachedVisit) => visit && typeof visit.id === "string" && now - visit.seen >= 0 && now - visit.seen < 30 * 60_000;
  const key = "navigator-operation-visit";
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null") ?? undefined;
    if (recent(saved)) cachedVisit = saved;
  } catch { /* Browser storage may be unavailable. */ }
  const id = recent(cachedVisit) ? cachedVisit!.id : crypto.randomUUID();
  cachedVisit = { id, seen: now };
  try { localStorage.setItem(key, JSON.stringify(cachedVisit)); } catch { /* Keep a visit within this tab. */ }
  return id;
}

export function createSupportOperation(kind: OperationKind, retry: { current: OperationAttempt | undefined } = { current: undefined }) {
  function record(target: OperationAttempt, phase: OperationPhase, issue?: OperationError) {
    if (target.observed.has(phase)) return;
    target.observed.add(phase);
    const outcome = phase === "opened" || phase === "preview" || phase === "submitted" ? "started" : phase;
    void supportRequest('/operation', { method: 'POST', keepalive: true, body: JSON.stringify({
      operationId: target.operationId, attempt: target.attempt, visitId: target.visitId, kind, outcome, phase, issue,
    }) }).catch(() => undefined);
  }
  function targetFor(nextSubmission: boolean) {
    if (!globalThis.crypto?.randomUUID) return;
    const visitId = operationVisit();
    const previous = retry.current;
    if (previous?.visitId === visitId && previous.attempt < 100) {
      if (!previous.submitted) return previous;
      if (!nextSubmission) return previous;
      return retry.current = { ...previous, attempt: previous.attempt + 1, submitted: false, observed: new Set() };
    }
    return retry.current = { operationId: crypto.randomUUID(), attempt: 1, visitId, submitted: false, observed: new Set() };
  };
  const begin = () => {
    const target = targetFor(true);
    if (!target) return () => undefined;
    target.submitted = true;
    record(target, "submitted");
    return (outcome: OperationOutcome, issue?: OperationError) => {
      if (target.observed.has("sent") || target.observed.has("failed") || target.observed.has("partial")) return;
      if (outcome === "sent" && retry.current === target) retry.current = undefined;
      record(target, outcome, issue);
    };
  };
  begin.observe = (phase: "opened" | "preview") => {
    const target = targetFor(false);
    if (target) record(target, phase);
  };
  return begin;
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
