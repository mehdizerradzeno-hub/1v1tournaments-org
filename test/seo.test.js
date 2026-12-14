import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { robotsDirectiveForRoute } from '../src/lib/seo.js';

test('public SEO routes are indexable while operational and historical routes are not', () => {
  for (const path of ['/', '/about', '/sponsors', '/media-kit', '/hosting', '/leaderboard']) {
    assert.equal(robotsDirectiveForRoute(path), 'index, follow', path);
  }
  for (const path of ['/account', '/admin', '/admin/sponsors', '/check-in/test', '/overlay', '/next', '/tournaments/spades-summer-series']) {
    assert.equal(robotsDirectiveForRoute(path), 'noindex, follow', path);
  }
  assert.equal(robotsDirectiveForRoute('/results'), 'noindex, follow');
  assert.equal(robotsDirectiveForRoute('/results', { hasResults: true }), 'index, follow');
});

test('sitemap lists canonical public offerings but excludes empty and cancelled archives', async () => {
  const sitemap = await readFile(new URL('../public/sitemap.xml', import.meta.url), 'utf8');
  assert.match(sitemap, /<loc>https:\/\/1v1tournaments\.org\/<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/1v1tournaments\.org\/media-kit<\/loc>/);
  assert.match(sitemap, /<loc>https:\/\/1v1tournaments\.org\/leaderboard<\/loc>/);
  assert.doesNotMatch(sitemap, /\/results(?:<|\/)/);
  assert.doesNotMatch(sitemap, /spades-summer-series|\/admin|\/account|\/check-in/);
});
