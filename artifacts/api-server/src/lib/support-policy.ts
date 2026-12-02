export const SUPPORT_SCREENSHOT_BYTES = 2 * 1024 * 1024;
export const SUPPORT_SCREENSHOT_HOURS = 24;

export function isSupportId(value: unknown): value is string {
  return typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

export function isSupportOperator(userId: string | undefined, configuredIds: string | undefined): boolean {
  return isSupportId(userId) && (configuredIds ?? '').split(',').some(value => {
    const id = value.trim();
    return isSupportId(id) && id.toLowerCase() === userId.toLowerCase();
  });
}

export function readSupportScreenshot(value: unknown): Buffer | null {
  if (typeof value !== 'string' || value.length > Math.ceil(SUPPORT_SCREENSHOT_BYTES / 3) * 4 || !/^[a-z0-9+/]+={0,2}$/i.test(value)) return null;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length < 33 || bytes.length > SUPPORT_SCREENSHOT_BYTES || bytes.toString('base64') !== value) return null;
  if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return null;
  if (bytes.readUInt32BE(8) !== 13 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return width > 0 && height > 0 && width * height <= 16_000_000 ? bytes : null;
}
