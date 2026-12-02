export async function downloadAttachment(response: Response, filename: string) {
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error || 'Не удалось скачать документ.');
  }
  const header = response.headers.get('Content-Disposition') ?? '';
  const encodedName = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  const name = encodedName ? decodeURIComponent(encodedName) : /filename="([^"]+)"/.exec(header)?.[1];
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = name || filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
