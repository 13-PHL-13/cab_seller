import { createHash } from 'node:crypto';

export const SUPPORT_SCREENSHOT_BYTES = 2 * 1024 * 1024;
export const SUPPORT_SCREENSHOT_HOURS = 24;
// SHA-256 of the verified initial operator's immutable account ID on Render.
const initialOperatorFingerprint = 'a06556b6767d8fe3505a688d87f3766711c057534faaa5aebbf6490a30c38f8f';

export function isSupportId(value: unknown): value is string {
  return typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value);
}

export function isSupportOperator(userId: string | undefined, configuredIds: string | undefined): boolean {
  if (!isSupportId(userId)) return false;
  const id = userId.toLowerCase();
  if (configuredIds === undefined) {
    return process.env.NODE_ENV === 'production'
      && createHash('sha256').update(id).digest('hex') === initialOperatorFingerprint;
  }
  return configuredIds.split(',').some(value => {
    const candidate = value.trim();
    return isSupportId(candidate) && candidate.toLowerCase() === id;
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
