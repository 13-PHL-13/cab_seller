export function initUnitEconomics(root:HTMLElement,runtime:CommerceRuntime):()=>void;
import type { CommerceRuntime } from './runtime';
export function unitReportPeriod(today?: string): { from: string; to: string };
export function loadUnitLossCount(runtime: CommerceRuntime, scope: {
  from: string; to: string; storeIds: string[];
}, signal: AbortSignal): Promise<{ count: number; pending: boolean }>;
