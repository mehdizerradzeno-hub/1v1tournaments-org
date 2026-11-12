import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';


import {
  resolveAccountConnectMode,
  returnToGameWithoutAccountChange,
  runAccountHandoffOnce,
  signOutAccountConnectSession,
  shouldShowConnectedAccount,
  verifiedAccountReturnCopy,
} from '../src/lib/accountConnect.js';
import {
  EUCHRE_ACCOUNT_DESTINATION,
  EUCHRE_ACCOUNT_ENTRY_ROUTE,
  EUCHRE_SIGNED_OUT_ACCOUNT_ACTIONS,
  normalizeEuchreAccountMode,
  resolveEuchreAccountDestination,
  EUCHRE_ACCOUNT_STAGING_DESTINATION,
  prepareEuchreAccountReturn,
} from '../src/lib/euchreAccountConnect.js';

test('Euchre account entry exposes sign in, create, reset, manage, and safe invalid-mode fallback', () => {
  assert.equal(EUCHRE_ACCOUNT_ENTRY_ROUTE, '/connect/euchre');
  assert.deepEqual(EUCHRE_SIGNED_OUT_ACCOUNT_ACTIONS, [
    { id: 'signin', label: 'Sign In' },
    { id: 'create', label: 'Create Account' },
    { id: 'reset', label: 'Forgot / Reset Password' },
  ]);
  assert.equal(normalizeEuchreAccountMode('signin'), 'signin');
  assert.equal(normalizeEuchreAccountMode('create'), 'create');
  assert.equal(normalizeEuchreAccountMode('reset'), 'reset');
  assert.equal(normalizeEuchreAccountMode('manage'), 'manage');
  assert.equal(normalizeEuchreAccountMode('unknown'), 'signin');
});

test('a one-time recovery link overrides a stale signed-in Hub cookie', () => {
  assert.equal(resolveAccountConnectMode('reset', {
    hasAccount: true,
    hasRecoveryCredential: true,
    signedOutManageFallback: true,
  }), 'reset');
  assert.equal(resolveAccountConnectMode('reset', {
    hasAccount: true,
    hasRecoveryCredential: false,
    signedOutManageFallback: true,
  }), 'manage');
  assert.equal(shouldShowConnectedAccount({ canonicalAccountId: 'acct_old' }, 'reset'), false);
  assert.equal(shouldShowConnectedAccount({ canonicalAccountId: 'acct_old' }, 'manage'), true);
});

test('signed-in Euchre uses manage mode and signed-out manage safely returns to sign in', () => {
  assert.equal(resolveAccountConnectMode('signin', { hasAccount: true, signedOutManageFallback: true }), 'manage');
  assert.equal(resolveAccountConnectMode('manage', { hasAccount: false, signedOutManageFallback: true }), 'signin');
});

test('successful Euchre auth issues only the established one-time Euchre handoff', async () => {
  const requests = [];
  const launch = await prepareEuchreAccountReturn(async (url, init) => {
    requests.push({ url, init });
    return new Response(JSON.stringify({
      authorization: {
        authorizationCode: 'opaque-one-time-euchre-code',
        audience: 'euchre',
        protocolVersion: '2026-08-04',
        expiresAt: '2026-08-08T15:00:00.000Z',
      },
    }), { status: 200 });
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/.netlify/functions/shared-account');
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    action: 'issue-game-authorization',
    audience: 'euchre',
  });
  assert.equal(launch.authorized, true);
  assert.equal(new URL(launch.url).origin, 'https://1v1euchre.com');
  assert.equal(new URL(launch.url).searchParams.get('sharedAccountCode'), 'opaque-one-time-euchre-code');
});

test('Euchre return target is fixed and never falls back to Tournaments root or an arbitrary redirect', () => {
  assert.equal(EUCHRE_ACCOUNT_DESTINATION, 'https://1v1euchre.com/');
  assert.notEqual(EUCHRE_ACCOUNT_DESTINATION, 'https://onev1-euchre-preview.onrender.com/');
  assert.notEqual(EUCHRE_ACCOUNT_DESTINATION, 'https://1v1tournaments.org/');
  assert.equal(prepareEuchreAccountReturn.length, 0);
});

test('authorization handoff executes exactly once and releases the gate after failure', async () => {
  const gate = { current: false };
  let calls = 0;
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const operation = async () => {
    calls += 1;
    await pending;
    return 'ok';
  };
  const first = runAccountHandoffOnce(gate, operation);
  const second = await runAccountHandoffOnce(gate, operation);

  assert.equal(second.executed, false);
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await first, { executed: true, value: 'ok' });

  const retryGate = { current: false };
  await assert.rejects(() => runAccountHandoffOnce(retryGate, async () => {
    throw new Error('temporary failure');
  }), /temporary failure/);
  assert.equal(retryGate.current, false);
});

test('Euchre sign out clears account state and supports a different next account', async () => {
  let logoutCalls = 0;
  const signedOut = await signOutAccountConnectSession(async () => {
    logoutCalls += 1;
    return { ok: true, account: null };
  });

  assert.equal(logoutCalls, 1);
  assert.deepEqual(signedOut, { account: null, mode: 'signin' });
  assert.equal(resolveAccountConnectMode('signin', {
    hasAccount: Boolean({ canonicalAccountId: 'acct_account_b' }),
    signedOutManageFallback: true,
  }), 'manage');
});

test('Return to Euchre is navigation-only and account copy stays game-specific', () => {
  let destination = '';
  returnToGameWithoutAccountChange(EUCHRE_ACCOUNT_DESTINATION, {
    assign(value) {
      destination = value;
    },
  });

  assert.equal(destination, EUCHRE_ACCOUNT_DESTINATION);
  assert.equal(verifiedAccountReturnCopy('Euchre'), 'Your 1v1 account is ready to return to Euchre.');
});

test('sign out rejects a response that did not clear the authoritative account', async () => {
  await assert.rejects(
    () => signOutAccountConnectSession(async () => ({ ok: true, account: { canonicalAccountId: 'acct_still_signed_in' } })),
    /could not be signed out/i,
  );
});


test('Euchre reset route preserves fragment credentials and connector return context', () => {
  const routeSource = readFileSync(new URL('../app/connect/euchre.jsx', import.meta.url), 'utf8');
  const screenSource = readFileSync(new URL('../src/screens/EuchreAccountConnectScreen.jsx', import.meta.url), 'utf8');

  assert.match(routeSource, /readPasswordRecoveryFragment/);
  assert.match(routeSource, /initialEmail=\{recovery\.email\}/);
  assert.match(routeSource, /initialRecoveryToken=\{recovery\.token\}/);
  const genericScreenSource = readFileSync(new URL('../src/screens/SpadesAccountConnectScreen.jsx', import.meta.url), 'utf8');

  assert.match(screenSource, /passwordRecoveryPath=\{EUCHRE_ACCOUNT_ENTRY_ROUTE\}/);
  assert.match(screenSource, /requireAccountSelection/);
  assert.match(screenSource, /switchAccountActionLabel="Use another account"/);
  assert.match(genericScreenSource, /setAccount\(null\)/);
  assert.match(genericScreenSource, /account\.playerHandle/);
  assert.match(genericScreenSource, /shouldShowConnectedAccount\(account, mode\)/);
});


test('Euchre staging redirect accepts only its approved HTTPS origin', () => {
  const staging = EUCHRE_ACCOUNT_STAGING_DESTINATION;

  assert.equal(
    resolveEuchreAccountDestination(staging + 'play?test=1'),
    staging,
  );

  for (const untrusted of [
    'https://evil.example/',
    'javascript:alert(1)',
    'http://onev1-euchre-organizer-staging.onrender.com/',
    'https://onev1-euchre-organizer-staging.onrender.com.evil.example/',
    'https://user:password@onev1-euchre-organizer-staging.onrender.com/',
    'https://onev1-euchre-organizer-staging.onrender.com:444/',
  ]) {
    assert.equal(
      resolveEuchreAccountDestination(untrusted),
      EUCHRE_ACCOUNT_DESTINATION,
    );
  }

  assert.equal(
    resolveEuchreAccountDestination(null),
    EUCHRE_ACCOUNT_DESTINATION,
  );
});

test('Approved staging login receives the Euchre one-time code', async () => {
  const launch = await prepareEuchreAccountReturn(
    async () => new Response(JSON.stringify({
      authorization: {
        authorizationCode: 'fixture-staging-code',
        audience: 'euchre',
        protocolVersion: '2026-08-04',
        expiresAt: '2026-11-11T15:00:00.000Z',
      },
    }), { status: 200 }),
    EUCHRE_ACCOUNT_STAGING_DESTINATION,
  );

  const url = new URL(launch.url);

  assert.equal(url.origin, new URL(EUCHRE_ACCOUNT_STAGING_DESTINATION).origin);
  assert.equal(url.pathname, '/');
  assert.equal(url.searchParams.get('sharedAccountCode'), 'fixture-staging-code');
});
