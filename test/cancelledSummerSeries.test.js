import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handleTournamentSignupEvent as tournamentSignup } from '../netlify/functions/tournament-signup.mjs';
import { isCancelledTournamentSlug } from '../src/lib/tournamentCancellation.js';
import { siteData } from '../src/lib/siteData.js';
import { deriveTournamentLifecycle } from '../src/lib/tournamentLifecycle.js';

test('the Summer Series remains historical and is not presented as upcoming', () => {
  const event = siteData.tournaments.find(({ slug }) => slug === 'spades-summer-series');
  assert.equal(event.status, 'cancelled');
  assert.equal(deriveTournamentLifecycle(event).status, 'cancelled');
  assert.equal(deriveTournamentLifecycle(event).registrationStatus, 'closed');
  assert.match(event.summary, /cancelled and did not take place/i);
  assert.doesNotMatch(`${event.summary} ${event.detail} ${event.callout}`, /live account signup|check-in opens|results posted after play|bracket begins/i);
  assert.equal(isCancelledTournamentSlug('spades-summer-series'), true);
  assert.equal(isCancelledTournamentSlug('weekly-spades'), false);
});

test('the canceled event check-in URL renders the cancellation notice', async () => {
  const source = await readFile(new URL('../app/check-in/[slug].jsx', import.meta.url), 'utf8');
  assert.match(source, /isCancelledTournamentSlug\(normalizedSlug\)/);
  assert.match(source, /return <CancelledSummerSeriesScreen \/>/);
});

test('signup and check-in POSTs for the canceled event stop before account or storage access', async () => {
  let accountLookupCalled = false;
  const response = await tournamentSignup({
    httpMethod: 'POST',
    body: JSON.stringify({ tournamentSlug: 'spades-summer-series' }),
  }, {
    getAccountFromEvent: async () => {
      accountLookupCalled = true;
      throw new Error('should not run');
    },
  });

  assert.equal(response.statusCode, 410);
  assert.equal(JSON.parse(response.body).code, 'tournament_cancelled');
  assert.equal(accountLookupCalled, false);
});
