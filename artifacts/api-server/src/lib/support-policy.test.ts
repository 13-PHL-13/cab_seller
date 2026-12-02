import test from 'node:test';
import assert from 'node:assert/strict';
import { isSupportOperator, readSupportScreenshot } from './support-policy.ts';

const operator = '12642c2e-e12c-48a6-bb85-6f523bda82f3';
const reporter = 'a005265c-3563-4628-aa9c-51e5107301ac';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRwcAAAAASUVORK5CYII=';

test('support operators are identified by exact authorized account IDs', () => {
  assert.equal(isSupportOperator(operator, ` ${operator.toUpperCase()}, ${reporter} `), true);
  assert.equal(isSupportOperator(reporter, operator), false);
  assert.equal(isSupportOperator(operator, undefined), false);
  assert.equal(isSupportOperator(operator, 'example@invalid.test'), false);
  assert.equal(isSupportOperator(undefined, operator), false);
});

test('support attachments are bounded PNG images', () => {
  assert.ok(readSupportScreenshot(png));
  assert.equal(readSupportScreenshot('data:image/png;base64,' + png), null);
  assert.equal(readSupportScreenshot(Buffer.from('<svg/>').toString('base64')), null);
  assert.equal(readSupportScreenshot(png.replace(/=$/, '')), null);
  const huge = Buffer.from(png, 'base64');
  huge.writeUInt32BE(20_000, 16);
  huge.writeUInt32BE(20_000, 20);
  assert.equal(readSupportScreenshot(huge.toString('base64')), null);
});
