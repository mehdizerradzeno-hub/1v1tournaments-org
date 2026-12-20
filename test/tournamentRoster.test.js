import test from 'node:test';
import assert from 'node:assert/strict';
import { accountMayView } from '../netlify/functions/_tournament-access.mjs';
import { venueRequest } from '../netlify/functions/_tournament-roster.mjs';
import { handleTournamentSignupEvent as signup } from '../netlify/functions/tournament-signup.mjs';
import rosterWeb, { handleAdminRosterEvent as roster } from '../netlify/functions/admin-roster.mjs';
import { handleTournamentBracketEvent as bracket } from '../netlify/functions/tournament-bracket.mjs';
import { handleTournamentSettingsEvent as settings } from '../netlify/functions/tournament-settings.mjs';
import { randomUUID } from 'node:crypto';
import { emailVerificationEvidenceForAccount } from '../netlify/functions/_email-verification.mjs';
import { normalizeHostedTournament } from '../netlify/functions/_tournament-events-utils.mjs';

// Authorization and input checks must finish before acquiring a SQL connection.
function fixture(slug) {
  const event = normalizeHostedTournament({
    title: 'Test event', slug, date: '2099-01-01T12:00:00Z', gameSlug: 'spades',
    venueRoster: true, rosterCap: 32, backupCapacity: 8, registrationStatus: 'open',
  });
  const account = n => {
    const identity = { id: 'test-' + n, email: 'player' + n + '@example.invalid' };
    return {
      ...identity, playerHandle: 'Player_' + n, usernameClaimedAt: '2026-01-01',
      emailVerification: emailVerificationEvidenceForAccount(identity, '2026-01-01T00:00:00Z'),
      emailVerified: true, hostApproved: n === 0,
    };
  };
  async function run(n, action, fields, status) {
    const response = await venueRequest({ headers: {} }, slug, { action, requestId: randomUUID(), ...fields },
      false, { account: () => account(n), event: () => event, pool: { connect() { throw Error('Unexpected SQL'); } } });
    assert.equal(response.statusCode, status);
  }
  return { event, account, run };
}

const slug = 'venue-r2-test';
const post = action => ({ httpMethod: 'POST', headers: {}, queryStringParameters: { slug },
  body: JSON.stringify({ action, tournamentSlug: slug }) });

test('venue dispatch rejects anonymous signup and host requests before storage', async () => {
  assert.equal((await signup(post('register'))).statusCode, 401);
  assert.ok([401, 503].includes((await roster(post('teardown-tournament'))).statusCode));
});

test('legacy bracket and settings cannot change venue state even with operator access', async t => {
  const before = process.env.TOURNAMENT_ADMIN_TOKEN;
  t.after(() => { if (before === undefined) delete process.env.TOURNAMENT_ADMIN_TOKEN;
    else process.env.TOURNAMENT_ADMIN_TOKEN = before; });
  process.env.TOURNAMENT_ADMIN_TOKEN = randomUUID();
  for (const [fn, action] of [[bracket,'generate'], [settings,'reset']]) {
    assert.equal((await fn({ ...post(action), headers: { authorization: 'Bearer ' + process.env.TOURNAMENT_ADMIN_TOKEN } })).statusCode, 409);
  }
});

test('venue selection preserves configured limits and denies role or account substitution', async () => {
  const f = fixture(slug);
  assert.equal(f.event.venueRoster, true);
  assert.equal(f.event.backupCapacity, 8);
  await f.run(1, 'set-lock', { locked: true }, 403);
  await f.run(1, 'withdraw', { accountId: 'other' }, 400);
  await f.run(0, 'register', {}, 403);
  const reply = await venueRequest({}, slug, null, false, { account: () => null, event: () => ({ ...f.event, deleted: true }) });
  assert.equal(reply.statusCode, 404);
});

test('venue changes reject deleted identities and structured fields before SQL', async () => {
  const f = fixture(slug);
  const payload = { action:'register', category:'backup', requestId:'request-01' };
  for (const denied of [{ emailVerification:null },{ email:'new@example.invalid' },{ status:'deleted' },{ deletedAt:'2026-12-19' },{ emailVerified:false },{ hostApproved:true }]) {
    const response = await venueRequest({},slug,payload,false,{ account:() => ({ ...f.account(1), ...denied }) });
    assert.equal(response.statusCode,403);
  }
  await f.run(1,'register',{ category:'backup', gameUsername:['test'] },400);
  await f.run(1,'switch',{ category:'participant', signupId:'bad-id' },400);
});

test('native organizer endpoint denies anonymous venue changes with client-supplied context', async () => {
  const response = await rosterWeb(new Request('https://local.invalid/.netlify/functions/admin-roster?slug=' + slug, {
    method:'POST', headers:{ blobs:'synthetic', 'Content-Type':'application/json' }, body:post('finalize-roster').body,
  }));
  assert.ok([401,503].includes(response.status));
});

test('a stale player tab cannot read personalized rows or register under the next cookie', async () => {
  const f = fixture(slug);
  for (const payload of [null, { action:'register', requestId:'stale-tab-1', category:'participant' }]) {
    const reply = await venueRequest({headers:{ 'x-venue-account':f.account(1).id }},slug,payload,false,
      { account:() => f.account(2) });
    assert.equal(reply.statusCode,409);
    assert.match(reply.body,/Account changed/);
  }
});

test('private access needs a verified bound account grant for this exact event', t => {
  const f = fixture(slug);
  const { account } = f;
  const event = { ...f.event, visibility:' PRIVATE ' };
  const previous = process.env.TOURNAMENT_PRIVATE_ACCESS_JSON;
  t.after(() => {
    if (previous === undefined) delete process.env.TOURNAMENT_PRIVATE_ACCESS_JSON;
    else process.env.TOURNAMENT_PRIVATE_ACCESS_JSON = previous;
  });
  for (const config of ['','{','null','{}',JSON.stringify({[slug]:account(1).id})]) {
    process.env.TOURNAMENT_PRIVATE_ACCESS_JSON = config;
    assert.equal(accountMayView(event,account(1)),false);
  }
  process.env.TOURNAMENT_PRIVATE_ACCESS_JSON = JSON.stringify({[slug]:[account(1).id]});
  assert.equal(accountMayView(event,account(1)),true);
  assert.equal(accountMayView(event,null),false);
  assert.equal(accountMayView(event,account(2)),false);
  assert.equal(accountMayView(event,{...account(1),emailVerification:null}),false);
  assert.equal(accountMayView({...event,slug:'other'},account(1)),false);
  assert.equal(accountMayView({...event,visibility:'unlisted'},null),true);
  assert.equal(accountMayView({...event,visibility:'public'},null),true);
});

test('only organizers can inspect claimed game usernames and conflicting participants', async () => {
  const f = fixture(slug);
  const entries = ['Seat_1', 'SEAT_1', '', '', 'seat_1', 'other', 'OTHER'].map((game_username, i) => ({
    id: randomUUID(), game_username, player_name: 'Player_' + i, attendance: 'checked-in',
    category: i === 4 || i === 6 ? 'backup' : 'participant',
  }));
  const queries = [];
  const client = {
    release() {},
    async query(sql) {
      queries.push(sql);
      if (sql.startsWith('SELECT * FROM venue_entries')) return { rows: entries };
      if (sql.startsWith('SELECT * FROM venue_rosters')) return { rows: [{
        phase: 'check-in', participant_capacity: 32, backup_capacity: 8, revision: 1,
      }] };
      return { rows: [] };
    },
  };
  const request = (admin, payload = null) => venueRequest({ headers: {} }, slug, payload, admin, {
    pool: { connect: () => client }, event: () => f.event, account: () => f.account(1),
    authorize: () => ({ ok: true, account: f.account(0) }),
  });
  const player = await request(false);
  assert.equal(player.statusCode, 200);
  assert.doesNotMatch(player.body, /gameUsername|duplicateHandle|Seat_1/);
  const host = await request(true);
  assert.equal(host.statusCode, 200);
  const { signups } = JSON.parse(host.body).rosters[0];
  assert.equal(signups[0].gameUsername, 'Seat_1');
  assert.deepEqual(signups.map(row => row.duplicateHandle), [true, true, false, false, false, false, false]);
  const result = await request(true, { action: 'finalize-roster', requestId: randomUUID(), revision: 1 });
  assert.equal(result.statusCode, 409);
  assert.match(result.body, /duplicate participant game usernames/);
  assert.equal(queries.at(-1), 'ROLLBACK');
  assert.ok(!queries.some(sql => sql.startsWith('UPDATE') || sql.startsWith('INSERT INTO venue_actions')));
});

test('TEN20 participant and backup withdrawals still commit independently of the standard pause', async () => {
  const f = fixture(slug);
  for (const category of ['participant', 'backup']) {
    const owner = f.account(1);
    const signupId = randomUUID();
    const requestId = randomUUID();
    const seat = { id: signupId, account_id: owner.id, category, attendance: 'pending' };
    const actions = [];
    let departed = false;
    const client = {
      release() {},
      async query(sql, args) {
        if (sql.startsWith('SELECT * FROM venue_entries')) return { rows: departed ? [] : [seat] };
        if (sql.startsWith('UPDATE venue_entries SET departure=')) {
          assert.deepEqual(args, ['withdrawn', slug, signupId]);
          departed = true;
        }
        if (sql.startsWith('INSERT INTO venue_actions')) actions.push(args);
        if (sql === 'COMMIT') actions.push(sql);
        return { rows: [], rowCount: 0 };
      },
    };
    const reply = await venueRequest({ headers: { 'x-venue-account': owner.id } }, slug,
      { action: 'withdraw', signupId, requestId }, false,
      { account: () => owner, event: () => f.event, pool: { connect: () => client } });
    assert.equal(reply.statusCode, 200, reply.body);
    assert.equal(departed, true);
    assert.equal(actions.length, 2);
    assert.deepEqual(actions[0].slice(0, 5), [slug, 1, 'player:' + owner.id, requestId, 'withdraw']);
    assert.equal(actions[0][5].signupId, signupId);
    assert.equal(actions[1], 'COMMIT');
    const result = JSON.parse(reply.body);
    assert.deepEqual(result.signups, []);
    assert.equal(result.participant + result.backup, 0);
  }
});
