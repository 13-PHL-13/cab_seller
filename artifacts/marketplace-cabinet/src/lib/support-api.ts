export type SupportShare = { id: string; section: string; createdAt: string; expiresAt: string; active: boolean };
export type SupportView = { screenshotId: string; viewedAt: string; operatorEmail?: string; operatorRef?: string };

export async function supportRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/support${path}`, {
    ...init, credentials: 'same-origin',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error ?? `Не удалось выполнить запрос (${response.status}).`);
  }
  if (response.status === 204) return undefined as T;
  return (response.headers.get('Content-Type')?.includes('image/png') ? await response.blob() : await response.json()) as T;
}

const dateTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
export function formatSupportDate(value: string | null): string {
  return value ? dateTime.format(new Date(value)) : '—';
}
