import { useEffect, useState } from "react";
import { workspaceRequest, WorkspaceRequestError } from "./collaboration-api";

type Report<T> = {
  path: string;
  data?: T;
  receivedAt?: number;
  error?: string;
  retrying?: boolean;
};

export function useSavedReport<T>(path: string, shouldRefresh?: (data: T) => boolean, revision = 0) {
  const [report, setReport] = useState<Report<T>>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer: number | undefined;
    async function load() {
      try {
        const data = await workspaceRequest<T>(path, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setReport({ path, data, receivedAt: Date.now() });
        if (shouldRefresh?.(data)) timer = window.setTimeout(load, 30_000);
      } catch (error) {
        if (controller.signal.aborted) return;
        const temporary = !(error instanceof WorkspaceRequestError) || error.status === 408 || error.status === 429 || error.status >= 500;
        const retryAt = error instanceof WorkspaceRequestError ? error.retryAt : undefined;
        const message = error instanceof Error ? error.message : "Не удалось получить отчёт.";
        setReport(previous => temporary && previous?.path === path && previous.data !== undefined
          ? { ...previous, error: message, retrying: true }
          : { path, error: message, retrying: temporary });
        if (temporary) {
          const delay = Math.min(2_147_483_647, Math.max(30_000, (retryAt ?? 0) - Date.now()));
          timer = window.setTimeout(load, delay);
        }
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [path, shouldRefresh, revision]);
  return report?.path === path ? report : undefined;
}
