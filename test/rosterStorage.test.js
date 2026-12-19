import test from 'node:test';
import assert from 'node:assert/strict';
import { setEnvironmentContext } from '@netlify/blobs';
import { rosterStore } from '../netlify/functions/_roster-storage.mjs';
import { withRegistrationGuard } from '../netlify/functions/_registration-guard.mjs';

setEnvironmentContext({ siteID: 'lab', token: 'fixture', edgeURL: 'https://cached.invalid', uncachedEdgeURL: 'https://strong.invalid' });

for (const status of [200, 409, 412, 403, 429, 500, 503, 0]) {
  test('conditional PUT returns no false success or SDK replay for ' + status, async () => {
    let calls = 0;
    const s = rosterStore('lab', async (url, init) => {
      calls++;
      assert.equal(new URL(url).origin, 'https://strong.invalid');
      assert.equal(new Headers(init.headers).get('if-match'), 'previous');
      if (!status) throw Error('connection lost');
      return new Response(null, { status, headers: { etag: 'next' } });
    });
    const write = s.setJSON('key', {}, { onlyIfMatch: 'previous' });
    if (status === 200) assert.deepEqual(await write, { modified: true, etag: 'next' });
    else if ([409, 412].includes(status)) assert.deepEqual(await write, { modified: false });
    else if ([403, 429].includes(status)) await assert.rejects(write, { code: 'roster_unavailable' });
    else await assert.rejects(write, { code: 'roster_uncertain' });
    assert.equal(calls, 1);
  });
}

test('confirmed contention retries with a fresh version, then verifies the owner', async () => {
  let data = { held: false }, etag = 'old', tries = 0;
  const store = {
    async getWithMetadata() { return { data, etag }; },
    async set(key, text, condition) {
      assert.equal(condition.onlyIfMatch, etag);
      etag = 'v' + (++tries);
      if (tries === 1) return { modified: false };
      data = JSON.parse(text);
      return { modified: true, etag };
    },
  };
  await withRegistrationGuard('event', () => assert.ok(data.held), { store });
  assert.equal(data.held, false);
  assert.equal(tries, 3);
});

for (const issue of ['no version', 'different owner', 'different version', 'not held', 'release']) {
  test('guard fails closed on ' + issue, async () => {
    let stored, entered = 0;
    const store = {
      async getWithMetadata() { return stored; },
      async set(key, text) {
        const data = JSON.parse(text);
        if (issue === 'different owner') data.owner = 'unexpected';
        if (issue === 'not held') data.held = false;
        if (issue === 'release' && !data.held) return { modified: true };
        stored = { data, etag: issue === 'different version' ? 'changed' : 'claim' };
        return { modified: true, etag: issue === 'no version' ? '' : 'claim' };
      },
    };
    await assert.rejects(withRegistrationGuard('event', () => entered++, { store }), { code: 'roster_uncertain' });
    assert.equal(entered, issue === 'release' ? 1 : 0);
  });
}

test('missing or weak versions never turn an update into an unconditional PUT', async () => {
  let calls = 0;
  const s = rosterStore('lab', async () => { calls++; return new Response(null, { status: 200 }); });
  for (const onlyIfMatch of ['', undefined, '*', 'W/"stale"', '""']) {
    await assert.rejects(s.setJSON('key', {}, { onlyIfMatch }), { code: 'roster_unavailable' });
  }
  assert.equal(calls, 0);
  await assert.rejects(s.setJSON('key', {}, { onlyIfNew: true }), { code: 'roster_uncertain' });
  assert.equal(calls, 1);
});

test('a failed strong read cannot imply an empty roster', async () => {
  const s = rosterStore('lab', async () => new Response(null, { status: 403 }));
  await assert.rejects(s.getWithMetadata('key'), { code: 'roster_unavailable' });
});
