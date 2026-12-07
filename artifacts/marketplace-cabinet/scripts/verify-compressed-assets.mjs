import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { brotliDecompressSync } from 'node:zlib';

const assets = new URL('../dist/public/assets/', import.meta.url);
const names = await readdir(assets);
const scripts = names.filter(name => /\.(?:js|css)$/.test(name));
let compressedCount = 0;
for (const name of scripts) {
  const original = await readFile(new URL(name, assets));
  if (name.endsWith('.js')) assert.doesNotMatch(original.toString('utf8'), /\b__VITE_PRELOAD__\b/, name);
  if (original.length < 4096) continue;
  assert.deepEqual(brotliDecompressSync(await readFile(new URL(name + '.br', assets))), original, name);
  compressedCount++;
}
assert.ok(compressedCount > 0, 'No compressed JavaScript or stylesheets found.');
console.log('Brotli variants match the final bytes of ' + compressedCount + ' assets.');
