import { cleanEmail, cleanText, getAccountFromEvent } from './_account-utils.mjs';

function parseAllowlist(value) {
  return String(value || '')
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function getAdminToken() {
  return process.env.TOURNAMENT_ADMIN_TOKEN || '';
}

export function getBearerToken(event) {
  const header = event.headers.authorization || event.headers.Authorization || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export function getHostAllowlist() {
  return {
    accountIds: parseAllowlist(process.env.TOURNAMENT_HOST_ACCOUNT_IDS),
    emails: parseAllowlist(process.env.TOURNAMENT_HOST_ACCOUNT_EMAILS).map(cleanEmail),
  };
}

export function isHostAccount(account) {
  if (!account) {
    return false;
  }

  const allowlist = getHostAllowlist();
  const accountId = cleanText(account.id);
  const accountEmail = cleanEmail(account.email);

  return (
    (accountId && allowlist.accountIds.includes(accountId)) ||
    (accountEmail && allowlist.emails.includes(accountEmail))
  );
}

/**
 * A signup is persisted separately from the account record, so host checks
 * must also understand the stored signup shape.  This prevents an older host
 * signup from being treated as a playable seat after the account is approved.
 */
export function isHostSignup(signup) {
  if (!signup) return false;

  return isHostAccount({
    id: signup.accountId || signup.canonicalAccountId || signup.accountCanonicalId,
    email: signup.accountEmail || signup.contactEmail,
  });
}

export const HOST_ACCOUNT_PLAYER_BLOCK_CODE = 'host_account_cannot_play';
export const HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE =
  'Host accounts manage tournaments and cannot join them as players. Use a separate player account.';

export function hasHostAllowlist() {
  const allowlist = getHostAllowlist();
  return allowlist.accountIds.length > 0 || allowlist.emails.length > 0;
}

// Reserve host identities from play even while verification is pending.
// An allowlist match alone does not establish control of a new account.
export function canManageTournaments(account) {
  return isHostAccount(account) && account.emailVerified !== false;
}

export async function requireTournamentAdmin(event) {
  const adminToken = getAdminToken();
  const bearerToken = getBearerToken(event);

  if (adminToken && bearerToken === adminToken) {
    return { ok: true, method: 'token', account: null };
  }

  const account = await getAccountFromEvent(event);

  if (canManageTournaments(account)) {
    return { ok: true, method: 'account', account };
  }

  if (!adminToken && !hasHostAllowlist()) {
    return {
      error: {
        statusCode: 503,
        message: 'Tournament host access is not configured on Netlify.',
      },
    };
  }

  if (account) {
    return {
      error: {
        statusCode: 403,
        message: 'This signed-in player account is not approved for host controls.',
      },
    };
  }

  return {
    error: {
      statusCode: 401,
      message: 'Sign in with a host-approved account or enter the tournament admin token.',
    },
  };
}
