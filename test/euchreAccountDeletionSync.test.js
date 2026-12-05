import assert from 'node:assert/strict';
import test from 'node:test';

import {
  euchreDeletionConfig,
  syncEuchreAccountDeletion,
} from '../netlify/functions/_euchre-account-deletion.mjs';

const environment = {
  EUCHRE_ACCOUNT_DELETION_SYNC_URL:
    'https://euchre.example.invalid/api/account/competitive-identity-claim',

  EUCHRE_IDENTITY_CONTROL_SECRET:
    'synthetic-identity-control-test-secret-123',
};

const input = {
  canonicalAccountId: 'fixture-account',
};

const confirmation = {
  ok: true,
  action: 'delete-account',
  deletedAt: '2026-12-04T12:00:00Z',
  sessionsRevoked: 2,
  link: {
    privateIdentity: 'must-not-be-returned',
  },
};

test('missing configuration fails closed', () => {
  assert.throws(() => euchreDeletionConfig({
    env: {},
  }));
});

test('insecure or incorrect endpoints are rejected', () => {
  for (const url of [
    'http://euchre.example.invalid/api/account/competitive-identity-claim',
    'https://euchre.example.invalid/unexpected',
    'https://euchre.example.invalid/api/account/competitive-identity-claim?token=x',
  ]) {
    assert.throws(() => euchreDeletionConfig({
      env: {
        ...environment,
        EUCHRE_ACCOUNT_DELETION_SYNC_URL: url,
      },
    }));
  }
});

test('short identity-control secret is rejected', () => {
  assert.throws(() => euchreDeletionConfig({
    env: {
      ...environment,
      EUCHRE_IDENTITY_CONTROL_SECRET: 'short',
    },
  }));
});

test('existing identity-control authorization is preserved', async () => {
  const result = await syncEuchreAccountDeletion(input, {
    env: environment,

    async fetchImpl(url, request) {
      assert.equal(
        url,
        environment.EUCHRE_ACCOUNT_DELETION_SYNC_URL
      );

      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');

      assert.equal(
        request.headers.Authorization,
        `Bearer ${environment.EUCHRE_IDENTITY_CONTROL_SECRET}`
      );

      assert.deepEqual(JSON.parse(request.body), {
        action: 'delete-account',
        hubCanonicalAccountId: 'fixture-account',
      });

      assert.ok(request.signal);

      return {
        ok: true,
        json: async () => confirmation,
      };
    },
  });

  assert.deepEqual(result, {
    ok: true,
    deletedAt: confirmation.deletedAt,
    sessionsRevoked: 2,
  });
});

test('unconfirmed deletion responses are rejected', async () => {
  for (const body of [
    {},
    { ...confirmation, ok: false },
    { ...confirmation, action: 'inspect' },
    { ...confirmation, deletedAt: 'invalid' },
    { ...confirmation, sessionsRevoked: -1 },
  ]) {
    await assert.rejects(
      syncEuchreAccountDeletion(input, {
        env: environment,
        fetchImpl: async () => ({
          ok: true,
          json: async () => body,
        }),
      }),
      /not confirmed/
    );
  }
});

test('HTTP failure does not confirm deletion', async () => {
  await assert.rejects(
    syncEuchreAccountDeletion(input, {
      env: environment,
      fetchImpl: async () => ({
        ok: false,
        status: 503,
      }),
    }),
    /not confirmed/
  );
});

test('invalid JSON cannot confirm deletion', async () => {
  await assert.rejects(
    syncEuchreAccountDeletion(input, {
      env: environment,
      fetchImpl: async () => ({
        ok: true,
        json: async () => {
          throw new Error('Malformed response');
        },
      }),
    }),
    /not confirmed/
  );
});

test('network failures are sanitized', async () => {
  await assert.rejects(
    syncEuchreAccountDeletion(input, {
      env: environment,
      fetchImpl: async () => {
        throw new Error('private credential or URL');
      },
    }),
    /^Error: Euchre account deletion service unavailable\.$/
  );
});

test('invalid canonical identity never reaches network', async () => {
  await assert.rejects(
    syncEuchreAccountDeletion({
      canonicalAccountId: '',
    }, {
      env: environment,
      fetchImpl: async () => {
        assert.fail('Unexpected network request');
      },
    }),
    /Invalid canonical deletion identity/
  );
});
