import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  buildTournamentAccountPath,
  normalizeTournamentAccountMode,
  readPasswordRecoveryFragment,
  resolveTournamentAccountDestination,
  returningToCheckIn,
} from '../src/lib/accountConnect.js';

const homeSource = await readFile(new URL('../src/screens/HomeScreen.jsx', import.meta.url), 'utf8');
const nextSource = await readFile(new URL('../src/screens/NextScreen.jsx', import.meta.url), 'utf8');
const hubSource = await readFile(new URL('../src/components/hub-ui.jsx', import.meta.url), 'utf8');
const accountRouteSource = await readFile(new URL('../app/account.jsx', import.meta.url), 'utf8');
const accountScreenSource = await readFile(new URL('../src/screens/TournamentAccountScreen.jsx', import.meta.url), 'utf8');
const sharedAccountScreenSource = await readFile(new URL('../src/screens/SpadesAccountConnectScreen.jsx', import.meta.url), 'utf8');

test('Home always exposes the authoritative Shared Account control', () => {
  assert.match(homeSource, /accountHref="\/account"/);
  assert.match(hubSource, /fetchPlayerAccount/);
  assert.match(hubSource, /playerAccount/);
  assert.match(hubSource, /Sign in/i);
});

test('loading, empty, and live next-event states retain account access', () => {
  assert.equal(nextSource.match(/accountHref="\/account"/g)?.length, 3);
  assert.doesNotMatch(nextSource, /showHeader=\{false\}/);
  assert.match(nextSource, /No upcoming tournament is published yet/);
  assert.match(nextSource, /NextLobbyHero/);
});

test('Tournament Hub account route reuses the existing authoritative account flow', () => {
  assert.match(accountRouteSource, /TournamentAccountScreen/);
  assert.match(accountRouteSource, /returnTo/);
  assert.match(accountScreenSource, /GameAccountConnectScreen/);
  assert.match(accountScreenSource, /SHARED_ACCOUNT_ACTIONS/);
  assert.match(accountScreenSource, /resolveTournamentAccountDestination/);
  assert.match(accountScreenSource, /destination=\{destination\}/);
  assert.match(accountScreenSource, /returnAfterSignOut/);
  assert.match(accountScreenSource, /useHubShell/);
  assert.match(sharedAccountScreenSource, /title="Profile"/);
  assert.match(sharedAccountScreenSource, /showSignInWhileAccountLoads/);
  assert.match(sharedAccountScreenSource, /fetchPlayerAccount/);
  assert.match(sharedAccountScreenSource, /loginPlayerAccount/);
  assert.match(sharedAccountScreenSource, /logoutPlayerAccount/);
  assert.equal(normalizeTournamentAccountMode('reset'), 'reset');
  assert.deepEqual(
    readPasswordRecoveryFragment('#email=player%40example.com&token=opaque-token'),
    { email: 'player@example.com', token: 'opaque-token' },
  );
});

test('tournament account routes accept only the intended local check-in return path', () => {
  assert.equal(
    buildTournamentAccountPath('/check-in/meeple-s-brew-1v1-spades-pilot-20261017-1406b4cc75'),
    '/account?mode=signin&returnTo=%2Fcheck-in%2Fmeeple-s-brew-1v1-spades-pilot-20261017-1406b4cc75',
  );
  assert.equal(resolveTournamentAccountDestination('/check-in/weekly-spades'), '/check-in/weekly-spades');
  assert.equal(resolveTournamentAccountDestination('https://attacker.example'), '/');
  assert.equal(resolveTournamentAccountDestination('//attacker.example'), '/');
});

test('mobile header remains compact and account switching uses the configured action label', () => {
  assert.match(hubSource, /const hasHydratedViewport = isHydrated && width > 0;/);
  assert.match(hubSource, /showTinyHeader = hasHydratedViewport && width < 520/);
  // A default label and a mode-specific override are not separate buttons.
  assert.match(sharedAccountScreenSource, /switchAccountActionLabel = 'Sign Out'/);
  assert.match(sharedAccountScreenSource, /switchAccountActionLabel=\{initialMode === 'manage' \? 'Use another account' : 'Sign Out'\}/);
  const switchButtons = [...sharedAccountScreenSource.matchAll(/<ActionButton\b(?:(?!<ActionButton\b|<\/ActionButton>)[\s\S])*?<\/ActionButton>/g)]
    .filter(([button]) => /\bswitchAccountActionLabel\b/.test(button));
  assert.equal(switchButtons.length, 1);
  assert.match(switchButtons[0][0], /onPress\s*=\s*\{[^}]*signOut/i);
  assert.match(sharedAccountScreenSource, /logoutPlayerAccount/);
});

test('skip the founder header lookup only during a local signed-in event return', () => {
  const account = { emailVerified: true };
  const path = '/check-in/venue-r2-review';
  assert.equal(returningToCheckIn('/account', [path], account), true);
  assert.equal(returningToCheckIn('/account', path, null), false);
  assert.equal(returningToCheckIn('/account', path, { emailVerified: false }), false);
  assert.equal(returningToCheckIn('/tournaments', path, account), false);
  for (const target of [undefined, '/', '//example.invalid', path + '?redirect=1', 'https://1v1spades.com/hosting']) {
    assert.equal(returningToCheckIn('/account', target, account), false);
  }
});
