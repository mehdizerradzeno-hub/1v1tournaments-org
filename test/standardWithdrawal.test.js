import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setEnvironmentContext } from '@netlify/blobs';
import { handleTournamentSignupEvent } from '../netlify/functions/tournament-signup.mjs';
import { handleTournamentBracketEvent } from '../netlify/functions/tournament-bracket.mjs';
import { handleTournamentPilotEvent } from '../netlify/functions/tournament-pilot.mjs';
import { handleTournamentSettingsEvent } from '../netlify/functions/tournament-settings.mjs';
import { loadTournamentSignups } from '../netlify/functions/tournament-player-status.mjs';
import { runTournamentReminders } from '../netlify/functions/tournament-reminders.mjs';
import { withRegistrationGuard } from '../netlify/functions/_registration-guard.mjs';
import { registrationStore } from '../netlify/functions/_standard-registration.mjs';

const accounts = Array.from({ length: 10 }, (_, i) => ({
  id: 'player-' + i, canonicalAccountId: 'acct_synthetic-' + i, email: 'player' + i + '@example.invalid',
  playerHandle: 'Player' + i, usernameClaimedAt: '2026-01-01', emailVerified: true,
}));

// Run the actual SDK and handlers. Each synthetic HTTP PUT is one atomic
// compare-and-set. Calls from different handlers can interleave between requests.
function fixture(t, gameSlug, cap = 2) {
  const previous = { ...process.env };
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    for (const k of Object.keys(process.env)) if (!(k in previous)) delete process.env[k];
    Object.assign(process.env, previous);
  });
  const slug = gameSlug + '-fixture';
  const endpoint = 'https://storage.invalid';
  const token = randomUUID();
  const mail = [];
  Object.assign(process.env, { TOURNAMENT_ADMIN_TOKEN: token, TOURNAMENT_REMINDERS_ENABLED: 'true',
    TOURNAMENT_EMAIL_FROM: 'test@example.invalid', RESEND_API_KEY: randomUUID() });
  setEnvironmentContext({ siteID: 'synthetic', token, edgeURL: endpoint, uncachedEdgeURL: endpoint });
  const event = { slug, gameSlug, rosterCap: cap, title: 'Club Night', date: new Date(Date.now() + 1800000).toISOString(),
    status: 'upcoming', registrationStatus: 'open', visibility: 'public', mode: 'single-elimination' };
  const data = new Map();
  const put = (key, row) => data.set(key, { body: JSON.stringify(row), etag: randomUUID() });
  const seed = () => put('tournament-events/' + slug + '.json', event);
  seed();
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.href === 'https://api.resend.com/emails') {
      mail.push((await req.json()).to[0]);
      return Response.json({ id: randomUUID() });
    }
    assert.equal(url.origin, endpoint);
    const path = decodeURIComponent(url.pathname.split('/site:')[1]);
    if (!path.includes('/')) {
      const prefix = url.searchParams.get('prefix') || '';
      return Response.json({ blobs: [...data.keys()].filter(k => k.startsWith(path + '/' + prefix))
        .map(k => ({ key: k.slice(path.length + 1) })) });
    }
    if (req.method === 'PUT') {
      const row = await req.json();
      const match = req.headers.get('if-match');
      if ((match && match !== data.get(path)?.etag) || (req.headers.get('if-none-match') && data.has(path))) {
        return new Response(null, { status: 412 });
      }
      put(path, row);
    }
    const value = data.get(path);
    return value ? new Response(value.body, { headers: { etag: value.etag } }) : new Response(null, { status: 404 });
  };
  const request = (payload, admin) => ({
    httpMethod: payload ? 'POST' : 'GET', headers: admin ? { authorization: 'Bearer ' + token } : {},
    queryStringParameters: { slug }, body: payload && JSON.stringify({ tournamentSlug: slug, ...payload }),
  });
  const call = async (account, payload) => {
    const res = await handleTournamentSignupEvent(request(payload), { getAccountFromEvent: async () => account });
    return { status: res.statusCode, ...JSON.parse(res.body) };
  };
  const join = (i, previousSignupId) => call(accounts[i], { previousSignupId });
  const leave = (i, signupId, extra) => call(accounts[i], { action: 'withdraw', signupId, ...extra });
  const generate = () => handleTournamentBracketEvent(request({ action: 'generate', allowEarly: true }, true));
  const roster = () => loadTournamentSignups(slug);
  const rows = () => [...data.entries()].filter(([k]) => k.startsWith('tournament-signups/')).map(([, v]) => JSON.parse(v.body));
  return { event, seed, mail, slug, call, join, leave, generate, roster, rows, request, data };
}

for (const game of ['spades', 'euchre']) {
  test(game + ' | owner only, checked-in departure, retry, rejoin and audit', async t => {
    const f = fixture(t, game);
    const joined = await f.join(0);
    assert.equal(joined.status, 201);
    const id = joined.signup.id;
    assert.equal(joined.summary.canWithdraw, true);
    assert.equal((await f.leave(1, id)).status, 409);
    assert.equal((await f.leave(0, id, { accountId: accounts[1].id })).status, 400);
    assert.equal((await f.call(null, { action: 'withdraw', signupId: id })).status, 401);
    assert.equal((await f.call({ ...accounts[0], id: 'imposter' }, { action: 'withdraw', signupId: id })).status, 409);
    const store = registrationStore();
    const key = (await store.list()).blobs[0].key;
    await store.setJSON(key, { ...f.rows()[0], status: 'checked-in' });
    const replies = await Promise.all([f.leave(0, id), f.leave(0, id)]);
    assert.deepEqual(replies.map(r => r.status), [200, 200]);
    assert.deepEqual(await f.roster(), []);
    assert.equal(f.rows()[0].withdrawals.length, 1);
    assert.equal(f.rows()[0].withdrawals[0].priorStatus, 'checked-in');
    assert.equal((await f.join(0)).status, 409);
    const summary = await f.call(accounts[0]);
    assert.equal(summary.previousSignupId, id);
    assert.equal(summary.signupCount, 0);
    assert.ok(!JSON.stringify(await f.call(accounts[1])).includes(id));
    const rejoined = await f.join(0, id);
    assert.equal(rejoined.status, 201);
    assert.notEqual(rejoined.signup.id, id);
    assert.equal((await f.leave(0, id)).status, 409);
    assert.equal((await f.roster()).length, 1);
    assert.equal(f.rows()[0].withdrawals.length, 1);
  });

  test(game + ' | competing for a full seat and stale registration vs withdrawal', async t => {
    const f = fixture(t, game);
    const first = await f.join(0);
    const results = await Promise.all([1, 2, 3, 4, 5].map(i => f.join(i)));
    assert.equal(results.filter(r => r.status === 201).length, 1);
    assert.equal(results.filter(r => r.code === 'tournament_full').length, 4);
    const [, leave] = await Promise.all([f.join(0), f.leave(0, first.signup.id)]);
    assert.equal(leave.status, 200);
    assert.equal((await f.roster()).length, 1);
    const duplicate = await Promise.all([f.join(6), f.join(6)]);
    assert.equal(duplicate[0].signup.id, duplicate[1].signup.id);
    assert.equal(new Set((await f.roster()).map(r => r.accountId)).size, 2);
    assert.equal((await f.call(accounts[6])).full, true);
  });

  test(game + ' | bracket race, committed roster and ended event', async t => {
    const f = fixture(t, game, 4);
    const { signup } = await f.join(0);
    await f.join(1);
    await f.join(2);
    const [generated, left] = await Promise.all([f.generate(), f.leave(0, signup.id)]);
    assert.equal(generated.statusCode, 201);
    const bracket = JSON.parse(generated.body).bracket;
    const seats = (await f.roster()).map(p => p.id);
    assert.ok([200, 403].includes(left.status));
    assert.equal(seats.includes(signup.id), left.status !== 200);
    assert.deepEqual(bracket.participants.map(p => p.id).sort(), seats.sort());
    assert.equal((await f.leave(1, f.rows().find(r => r.accountId === accounts[1].id).id)).status, 403);
    assert.equal((await f.join(4)).status, 403);
  });

  test(game + ' | scheduled, host, league, completed and private restrictions', async t => {
    const f = fixture(t, game);
    const id = (await f.join(0)).signup.id;
    const change = registrationStatus => handleTournamentSettingsEvent(f.request({ registrationStatus, date: f.event.date }, true));
    assert.equal((await change('closed')).statusCode, 200);
    assert.equal((await f.leave(0, id)).status, 403);
    await change('open');
    f.event.competitionMeta = { competitionMode: 'league' };
    f.seed();
    assert.equal((await f.leave(0, id)).status, 409);
    delete f.event.competitionMeta;
    for (const status of ['complete','live','archived','cancelled']) {
      f.event.status = status;
      f.seed();
      assert.equal((await f.leave(0, id)).status, 403);
    }
    f.event.status = 'upcoming';
    f.event.visibility = 'private';
    f.seed();
    assert.equal((await f.leave(0, id)).status, 404);
    f.event.visibility = 'public';
    f.event.date = '2020-01-01T00:00:00Z';
    f.seed();
    await change('open');
    assert.equal((await f.leave(0, id, {})).status, 403);
    assert.equal((await f.roster()).length, 1);
  });

  test(game + ' | withdrawn seat is excluded from reminders and seeding', async t => {
    const f = fixture(t, game, 4);
    const id = (await f.join(0)).signup.id;
    await f.join(1);
    await f.join(2);
    await f.leave(0, id);
    const report = await runTournamentReminders();
    assert.equal(report.sent, 2);
    assert.deepEqual(f.mail.sort(), [accounts[1].email, accounts[2].email]);
    assert.equal((await runTournamentReminders()).sent, 0);
    const generated = await f.generate();
    assert.equal(generated.statusCode, 201);
    assert.ok(!generated.body.includes(id));
  });
}

test('Interrupted guard cannot be stolen by another request', async t => {
  const f = fixture(t, 'spades');
  await withRegistrationGuard(f.slug, async () => {
    await assert.rejects(withRegistrationGuard(f.slug, () => assert.fail('overlap'), { waitMs: 0 }), { code: 'roster_busy' });
  });
  assert.equal((await f.join(0)).status, 201);
});

test('Invited Euchre check-in applies only to the active signup generation', async t => {
  const f = fixture(t, 'euchre', 4);
  const pilot = async payload => {
    const res = await handleTournamentPilotEvent(f.request(payload, true));
    assert.equal(res.statusCode, 200, res.body);
    return JSON.parse(res.body).readiness;
  };
  await pilot({ action: 'configure', capacity: 4, invitedCanonicalAccountIds: accounts.slice(0, 4).map(a => a.canonicalAccountId) });
  const id = (await f.join(0)).signup.id;
  const check = () => pilot({ action: 'set-check-in', canonicalAccountId: accounts[0].canonicalAccountId, checkedIn: true });
  assert.equal((await check()).checkedInPlayers.length, 1);
  assert.equal((await f.leave(0, id)).status, 200);
  assert.equal((await pilot()).checkedInPlayers.length, 0);
  await f.join(0, id);
  assert.equal((await pilot()).checkedInPlayers.length, 0);
  assert.equal((await check()).checkedInPlayers.length, 1);
});

test('Uncertain writes keep the guard closed, read failures release it', async t => {
  const f = fixture(t, 'spades');
  await assert.rejects(withRegistrationGuard(f.slug, async () => { throw new Error('read failed'); }), /read failed/);
  await assert.rejects(withRegistrationGuard(f.slug, async commit => {
    await commit(async () => { throw new Error('acknowledgement lost'); });
  }), /acknowledgement lost/);
  await assert.rejects(withRegistrationGuard(f.slug, () => assert.fail('unsafe re-entry'), { waitMs: 0 }), { code: 'roster_busy' });
  const another = await withRegistrationGuard('other-event', async () => 'open');
  assert.equal(another, 'open');
});

test('Homepage cards report only counts and authenticated ownership', async t => {
  const f = fixture(t, 'euchre');
  const card = async account => JSON.parse((await handleTournamentSignupEvent({
    httpMethod: 'GET', headers: {}, queryStringParameters: { slug: f.slug, view: 'card' },
  }, { getAccountFromEvent: async () => account })).body);
  const first = (await f.join(0)).signup;
  assert.deepEqual(await card(accounts[0]), { ok: true, registered: true, signupCount: 1 });
  assert.deepEqual(await card(null), { ok: true, registered: false, signupCount: 1 });
  assert.deepEqual(await card(accounts[1]), { ok: true, registered: false, signupCount: 1 });
  await f.leave(0, first.id);
  assert.deepEqual(await card(accounts[0]), { ok: true, registered: false, signupCount: 0 });
});

test('Delayed reminder plan rechecks the original signup under the guard', async t => {
  const f = fixture(t, 'euchre');
  const { signup } = await f.join(0);
  const fetchFixture = globalThis.fetch;
  let injected = false;
  globalThis.fetch = async (input, init) => {
    if (!injected && String(input).includes('site:tournament-reminders/')) {
      injected = true;
      assert.equal((await f.leave(0, signup.id)).status, 200);
    }
    return fetchFixture(input, init);
  };
  const result = await runTournamentReminders();
  assert.ok(injected);
  assert.equal(result.queued, 1);
  assert.equal(result.sent, 0);
  assert.deepEqual(f.mail, []);
});

test('Conflicting account evidence cannot become a registration through an email match', async t => {
  const f = fixture(t, 'spades');
  const { signup } = await f.join(0);
  const store = registrationStore();
  const key = (await store.list()).blobs[0].key;
  await store.setJSON(key, { ...f.rows()[0], canonicalAccountId: accounts[1].canonicalAccountId });
  assert.equal((await f.leave(0, signup.id)).status, 409);
  assert.equal((await f.join(0)).status, 409);
  assert.equal((await f.call(accounts[0])).canWithdraw, false);
  assert.equal((await f.roster()).length, 1);
});

test('Host lock and withdrawal have a consistent ordering', async t => {
  const f = fixture(t, 'spades');
  const { signup } = await f.join(0);
  const [lock, withdrawal] = await Promise.all([
    handleTournamentSettingsEvent(f.request({ registrationStatus: 'closed', date: f.event.date }, true)),
    f.leave(0, signup.id),
  ]);
  assert.equal(lock.statusCode, 200);
  assert.ok([200, 403].includes(withdrawal.status));
  const summary = await f.call(accounts[0]);
  assert.equal(summary.canWithdraw, false);
  assert.equal(summary.signupCount, withdrawal.status === 200 ? 0 : 1);
  assert.equal((await f.join(1)).status, 403);
});
