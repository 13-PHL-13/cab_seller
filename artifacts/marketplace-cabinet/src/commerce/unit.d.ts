export function initUnitEconomics(root:HTMLElement,runtime:CommerceRuntime):()=>void;
import type { CommerceRuntime } from './runtime';
export function lossSkuCount(runtime: CommerceRuntime, snapshot: Record<string, unknown>, options: {
  from:string; to:string; storeIds:string[]; links?:Record<string,string>; settings?:Record<string,unknown>;
}):number;
