import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { buildTournamentAccountPath, prepareTournamentAccountReturn } from '../src/lib/accountConnect.js';
import { eventFromInvite } from '../src/lib/playerEntry.js';
import { drawInvitePng, qrArtwork, tournamentInviteUrl } from '../src/lib/tournamentInvite.js';

test('both game invites land on the same event before and after authentication', async () => {
  for (const slug of ['friday-spades', 'saturday-euchre', 'z'.repeat(80)]) {
    const url = tournamentInviteUrl(slug);
    assert.equal(url, 'https://1v1tournaments.org/check-in/' + slug);
    assert.equal(eventFromInvite(url), '/tournaments/' + slug);
    const signIn = new URL(buildTournamentAccountPath(new URL(url).pathname), url);
    const destination = await prepareTournamentAccountReturn(signIn.searchParams.get('returnTo'));
    assert.equal(new URL(destination.url, url).href, url);
  }
});

test('a QR cannot contain account data, ticket parameters, alternate origins or an ambiguous next-event link', () => {
  for (const invalid of [undefined, '', '../admin', 'abc?ticket=abc', 'abc#match', ' a', 'https://example.org', 'a/b', 'a'.repeat(81)]) {
    assert.equal(tournamentInviteUrl(invalid), null);
  }
  assert.equal(qrArtwork(null), null);
});

test('display and downloadable QR use the same black modules and four-module white border', () => {
  const art = qrArtwork(tournamentInviteUrl('weekly-spades'));
  const svg = decodeURIComponent(art.uri.slice(art.uri.indexOf(',') + 1));
  assert.match(svg, /^<svg /);
  assert.equal(art.runs.length, svg.match(/M\d+ \d+h\d+v1h-\d+z/g).length);
  const fills = [];
  const canvas = {
    getContext: () => ({ fillRect(...args) { fills.push([this.fillStyle, ...args]); } }),
    toDataURL: type => type,
  };
  assert.equal(drawInvitePng(art, canvas), 'image/png');
  assert.ok(canvas.width >= 1200 && canvas.width === canvas.height);
  const scale = canvas.width / art.size;
  assert.ok(Number.isInteger(scale));
  assert.deepEqual(fills.shift(), ['#fff', 0, 0, canvas.width, canvas.height]);
  assert.equal(art.runs.length, fills.length);
  art.runs.forEach(([x, y, n], i) => {
    assert.ok(x >= 4 && y >= 4 && x + n <= art.size - 4 && y < art.size - 4);
    assert.deepEqual(fills[i], ['#000', x * scale, y * scale, n * scale, scale]);
    assert.ok(svg.includes('M' + x + ' ' + y + 'h' + n + 'v1h-' + n + 'z'));
  });
});

test('Netlify serves the dynamic player page and the QR sources use an event-specific destination', async () => {
  const source = path => readFile(new URL('../' + path, import.meta.url),'utf8');
  assert.match(await source('netlify.toml'), /from = "\/check-in\/\*"\s+to = "\/check-in\/\[slug\]\.html"\s+status = 200/);
  assert.match(await source('app/check-in/[slug].jsx'), /<TournamentScreen[^>]*slug=\{normalizedSlug\}/);
  for (const name of ['OverlayScreen', 'StreamModeScreen', 'NextScreen']) {
    assert.match(await source('src/screens/' + name + '.jsx'), /const joinUrl = tournamentInviteUrl\((featuredSlug|tournament\?\.slug)\)/);
  }
});
