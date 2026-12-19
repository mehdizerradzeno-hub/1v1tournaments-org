import assert from 'node:assert/strict';
import test from 'node:test';

import { accountKey } from '../netlify/functions/_account-utils.mjs';
import { handleTournamentMatchAccessEvent } from '../netlify/functions/tournament-match-access.mjs';

async function fixture(game = 'spades', seatIndex = 0) {
  const slug = 'test-' + game;
  const players = [0, 1].map(i => ({
    id: 'signup-' + i, seed: i + 1, accountId: 'local-' + i, canonicalAccountId: 'canonical-' + i,
    name: 'Old display name', handle: 'old_handle_' + i,
  }));
  const match = { id: slug + '-r1-m1', players, status: 'ready' };
  const bracket = { tournamentSlug: slug, gameSlug: game, rounds: [{ index: 1, matches: [match] }] };
  const player = players[seatIndex];
  const account = {
    id: player.accountId, canonicalAccountId: player.canonicalAccountId,
    email: 'account-' + seatIndex + '@example.invalid',
    playerHandle: 'QA_' + seatIndex, usernameClaimedAt: '2026-01-01T00:00:00Z',
  };
  const tickets = new Map();
  const dependencies = {
    getAccountFromEvent: async () => account,
    currentEvent: async () => ({ slug, visibility:'public' }),
    isHostedTournamentDeleted: async () => false,
    loadTournamentMatchRevocation: async () => null,
    loadBracket: async id => id === slug ? bracket : null,
    saveTicket: async (key, record) => tickets.set(key, record),
    loadTicket: async key => tickets.get(key),
    deleteTicket: async key => tickets.delete(key),
    accountStore: { get: async key => key === accountKey(account.email) ? account : null },
    euchreBaseUrl: 'https://www.1v1euchre.com/play',
  };
  const post = body => handleTournamentMatchAccessEvent({
    httpMethod: 'POST', body: JSON.stringify({ matchId: match.id, ...body }),
  }, dependencies);
  const issued = await post({ action: 'issue-ticket' });
  assert.equal(issued.statusCode, 201);
  const { ticket } = JSON.parse(issued.body);
  const verify = overrides => post({ action: 'verify-ticket', ticket, ...overrides });
  return { verify, record: tickets.get(ticket), player, account, match, slug, dependencies };
}

for (const seatIndex of [0, 1]) {
  test('Spades verifies a reusable username-only ticket for seat ' + seatIndex, async () => {
    const { verify, record, player, match, slug } = await fixture('spades', seatIndex);
    const original = structuredClone(record);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await verify({ username: 'forged_name' });
      assert.equal(response.statusCode, 200);
      assert.deepEqual(JSON.parse(response.body), {
        ok: true,
        protocolVersion: '2026-08-04',
        matchId: match.id,
        tournamentSlug: slug,
        seatIndex,
        player: {
          id: player.id,
          seed: player.seed,
          player: { contractVersion: '2026-10-13-username-1', username: 'qa_' + seatIndex },
        },
        expiresAt: record.expiresAt,
      });
    }
    assert.deepEqual(record, original);
  });
}

test('Spades refuses missing, unclaimed, invalid, and reserved guest usernames', async () => {
  const { verify, account, dependencies } = await fixture();
  for (const playerHandle of ['', 'ab', 'invalid name', 'Guest', 'GuestPlayer', 'guest_deadbeef']) {
    account.playerHandle = playerHandle;
    assert.equal((await verify()).statusCode, 403);
  }
  account.playerHandle = 'valid_name';
  account.usernameClaimedAt = '';
  assert.equal((await verify()).statusCode, 403);
  dependencies.accountStore.get = async () => null;
  assert.equal((await verify()).statusCode, 403);
});

test('Spades rejects an account replaced at the same email or a different canonical owner', async () => {
  const { verify, account, dependencies } = await fixture();
  for (const change of [{ id: 'replacement' }, { canonicalAccountId: 'other' }, { status: 'deleted' }]) {
    dependencies.accountStore.get = async () => ({ ...account, ...change });
    assert.equal((await verify()).statusCode, 403);
  }
});

test('Spades checks ticket binding and expiry before reading the username', async () => {
  const { verify, record, dependencies } = await fixture();
  let reads = 0;
  dependencies.accountStore.get = async () => { reads++; return null; };
  for (const request of [{ matchId: 'other-r1-m1' }, { seat: 'player-2' }, { canonicalAccountId: 'other' }]) {
    assert.equal((await verify(request)).statusCode, 403);
  }
  record.expiresAt = '2000-01-01T00:00:00Z';
  assert.equal((await verify()).statusCode, 401);
  assert.equal(reads, 0);
});

test('Euchre verification keeps its existing seat, identity, roster and return path', async () => {
  const { verify, account, player, dependencies } = await fixture('euchre', 1);
  dependencies.accountStore.get = async () => assert.fail('Unexpected Spades lookup');
  const response = await verify();
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.seat, 'south');
  assert.deepEqual(body.identity, { accountId: account.id, canonicalAccountId: account.canonicalAccountId });
  assert.deepEqual(body.player, player);
  assert.deepEqual(body.match.players[1], player);
  assert.equal(body.tournamentContext.returnPath, '/tournaments/test-euchre');
});

test('a revoked private-event grant denies an otherwise valid bound match ticket', async t => {
  const { dependencies, slug, account, verify } = await fixture();
  const previous = process.env.TOURNAMENT_PRIVATE_ACCESS_JSON;
  t.after(() => {
    if (previous === undefined) delete process.env.TOURNAMENT_PRIVATE_ACCESS_JSON;
    else process.env.TOURNAMENT_PRIVATE_ACCESS_JSON = previous;
  });
  dependencies.currentEvent = async () => ({ slug, visibility:'private' });
  process.env.TOURNAMENT_PRIVATE_ACCESS_JSON = JSON.stringify({[slug]:[account.canonicalAccountId]});
  assert.equal((await verify({})).statusCode,200);
  delete process.env.TOURNAMENT_PRIVATE_ACCESS_JSON;
  const blocked = await verify({});
  assert.equal(blocked.statusCode,404);
  assert.doesNotMatch(blocked.body,/username|accountId|player|matchId/);
});
