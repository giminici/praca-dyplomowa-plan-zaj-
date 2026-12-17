import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('manifest PWA zawiera wymagane pola i istniejące ikony', () => {
  const manifest = JSON.parse(readFileSync(path.join(projectRoot, 'public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.ok(manifest.name);
  assert.ok(manifest.start_url);
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3);

  const sizes = new Set(manifest.icons.map((icon) => icon.sizes));
  assert.ok(sizes.has('192x192'));
  assert.ok(sizes.has('512x512'));

  for (const icon of manifest.icons) {
    const relativePath = icon.src.replace(/^\.\//, '');
    assert.equal(existsSync(path.join(projectRoot, 'public', relativePath)), true, `Brak ikony ${icon.src}`);
  }
});

test('service worker istnieje i obsługuje cache oraz żądania API', () => {
  const swSource = readFileSync(path.join(projectRoot, 'public/sw.js'), 'utf8');
  assert.match(swSource, /addEventListener\('install'/);
  assert.match(swSource, /addEventListener\('fetch'/);
  assert.match(swSource, /\/api\//);
  assert.match(swSource, /CACHE_VERSION/);
});
