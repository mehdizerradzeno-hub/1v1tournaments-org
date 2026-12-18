import test from 'node:test';
import assert from 'node:assert/strict';
import { entryState, eventFromInvite, searchSchedule } from '../src/lib/playerEntry.js';

const account = { id: 'player-1', playerHandle: 'guest1', emailVerified: true };
const signup = { id: 'signup' };
function state(status, overrides) {
  return entryState({ status, registration: { value: 'open' }, ...overrides });
}

test('invites open one Hub event and discard credentials, fragments and unrelated destinations', () => {
  for (const link of ['https://1v1tournaments.org/check-in/friday?ticket=demo', '/tournaments/friday#roster',
    '  1v1tournaments.org/tournaments/friday/ ', 'https://www.1v1tournaments.org/tournaments/friday']) {
    assert.equal(eventFromInvite(link), '/tournaments/friday');
  }
  for (const link of ['https://example.org/check-in/friday', '//example.org/tournaments/friday', '/tournaments/../admin',
    'javascript:alert(1)', '/admin', '/check-in/a%2fb', '/tournaments/', 'https://1v1tournaments.org.example.org/tournaments/friday']) {
    assert.equal(eventFromInvite(link), null);
  }
});

test('search matches multiple words across event, game and venue', () => {
  const events = [{ title: 'Friday Open', gameName: 'Spades', location: 'The Club' }, { title: 'Saturday', gameName: 'Euchre' }];
  assert.deepEqual(searchSchedule(events, '  spades  CLUB fri '), [events[0]]);
  assert.deepEqual(searchSchedule(events, 'Spades saturday'), []);
  assert.deepEqual(searchSchedule(events, ''), events);
});

test('signup respects account checks and requires an explicit join after sign in', () => {
  assert.equal(state({}), 'signin');
  assert.equal(state({ account: { ...account, hostApproved: true } }), 'host');
  assert.equal(state({ account: { ...account, usernameRequired: true } }), 'username');
  assert.equal(state({ account: { ...account, emailVerified: false } }), 'verify');
  assert.equal(state({ account }), 'join');
  assert.equal(state({ account }, { registration: { value: 'closed' } }), 'closed');
  assert.equal(state({ account }, { roster: [{ currentPlayer: true, accountId: 'player-1' }] }), 'joined');
  assert.equal(state({ account }, { roster: [{ currentPlayer: true, accountId: 'someone-else' }] }), 'join');
  assert.equal(state({ account }, { bracket: { status: 'active' } }), 'closed');
});

test('a signup receipt bridges delayed roster reads only for its owner and never grants match access', () => {
  const receipt = { owner: account.id, signup };
  assert.equal(state({ account }, { receipt }), 'joined');
  assert.equal(state({ account: { ...account, id: 'other' } }, { receipt }), 'join');
  assert.equal(state({}, { receipt }), 'signin');
  assert.equal(state({ account, nextStep: 'ready-match', currentMatch: { id: 'x' } }, { receipt }), 'joined');
  assert.equal(state({ account, signup, nextStep: 'wait-opponent' }, { bracket: {} }), 'opponent');
  assert.equal(state({ account, signup, nextStep: 'ready-match', currentMatch: { id: 'x' } }, { bracket: {} }), 'match');
});

test('final results and elimination take priority over registration', () => {
  assert.equal(state({ account, signup, nextStep: 'champion' }, { complete: true }), 'champion');
  assert.equal(state({ account, signup, nextStep: 'eliminated' }), 'eliminated');
  assert.equal(state({ account, signup, nextStep: 'eliminated' }, { complete: true }), 'complete');
  assert.equal(state({}, { complete: true }), 'complete');
});
