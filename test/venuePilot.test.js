import assert from 'node:assert/strict';
import test from 'node:test';
import { venueRequest } from '../netlify/functions/_tournament-roster.mjs';
import { tournamentOrigin } from '../src/lib/downloadLinks.js';
import { tournamentInviteUrl } from '../src/lib/tournamentInvite.js';
import { resolveTournamentAccountDestination, SPADES_HOSTING_DESTINATION, watchVenueSignOut } from '../src/lib/accountConnect.js';

test('pinned lab links stay local and refuse other hosts or ticket payloads', () => {
  const pin = 'https://ten20-r75-restore-0000000000.netlify.app';
  assert.equal(tournamentOrigin(pin, ''), null);
  assert.equal(tournamentOrigin('https://1v1tournaments.org', ''), 'https://1v1tournaments.org');
  assert.equal(tournamentOrigin('https://other.netlify.app', pin), null);
  assert.equal(tournamentOrigin(pin, pin + '.example.com'), null);
  const previous = process.env.EXPO_PUBLIC_TEN20_ORIGIN;
  try {
    process.env.EXPO_PUBLIC_TEN20_ORIGIN = pin;
    assert.equal(tournamentInviteUrl('join-12'), pin + '/check-in/join-12');
    assert.equal(tournamentInviteUrl('join-12?ticket=1'), null);
    assert.equal(resolveTournamentAccountDestination(SPADES_HOSTING_DESTINATION), '/');
  } finally {
    if (previous === undefined) delete process.env.EXPO_PUBLIC_TEN20_ORIGIN;
    else process.env.EXPO_PUBLIC_TEN20_ORIGIN = previous;
  }
});

test('a missed WebKit storage event clears the other tab once without server polling', () => {
  let key = null, tick, reloads = 0;
  const page = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { visibilityState: 'visible' }),
    localStorage: { getItem: () => key },
    location: { reload: () => { reloads++; } },
    setInterval: fn => { tick = fn; return 1; },
    clearInterval: id => { assert.equal(id, 1); tick = null; },
  });
  const stop = watchVenueSignOut(page);
  tick();
  page.document.visibilityState = 'hidden';
  key = 'signed-out';
  tick();
  assert.equal(reloads, 0);
  page.document.visibilityState = 'visible';
  tick();
  tick();
  assert.equal(reloads, 1);
  stop();
  assert.equal(tick, null);
});

test('final export keeps blank game names separate from Hub usernames and prior claims', async () => {
  const slug = 'venue-r2-pilot';
  const entries = ['Alice', 'Bob', 'Cara', 'Reserve'].map((player_name, index) => ({
    player_name, game_username: index === 2 ? 'prior_claim' : '',
    category: index === 3 ? 'backup' : 'participant', attendance: 'checked-in',
  }));
  const client = {
    release() {},
    async query(sql) {
      if (sql.startsWith('SELECT * FROM venue_entries')) return { rows: entries };
      if (sql.startsWith('SELECT * FROM venue_rosters')) return { rows: [{ phase: 'finalized' }] };
      return { rows: [] };
    },
  };
  const result = await venueRequest({ headers: {} }, slug,
    { action: 'export-csv', requestId: 'export-pilot' }, true, {
      pool: { connect: () => client }, authorize: () => ({ ok: true, method: 'token' }),
      event: () => ({ slug, venueRoster: true, gameSlug: 'spades', status: 'upcoming' }),
    });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body, [
    '"player_name","game_username"', '"Alice",""', '"Bob",""', '"Cara","prior_claim"', '',
  ].join('\r\n'));
});
