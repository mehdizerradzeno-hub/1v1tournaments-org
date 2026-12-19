import { handleNetlifyWebRequest } from './_netlify-web-handler.mjs';
import { venueRequest } from './_tournament-roster.mjs';
import { hiddenTournament, mayViewSlug } from './_tournament-access.mjs';
import { createHash, randomUUID } from 'node:crypto';

import { getStore } from '@netlify/blobs';

import {
  accountCanonicalId,
  getAccountFromEvent,
  hasClaimedPlayerUsername,
  playerUsernameForAccount,
} from './_account-utils.mjs';
import {
  HOST_ACCOUNT_PLAYER_BLOCK_CODE,
  HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE,
  isHostAccount,
  isHostSignup,
} from './_host-auth.mjs';
import {
  isHostedTournamentDeleted,
  loadHostedTournament,
} from './_tournament-events-utils.mjs';
import { loadEuchrePilotPolicy } from './_euchre-pilot-utils.mjs';
import { loadTournamentSettings, normalizeRegistrationStatus } from './_tournament-settings-utils.mjs';
import { evaluateEuchrePilotSignupAccess } from '../../src/lib/euchrePilot.js';
import { isCancelledTournamentSlug } from '../../src/lib/tournamentCancellation.js';
import { siteData } from '../../src/lib/siteData.js';

const MAX_FIELD_LENGTH = 500;

const headers = {
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'private, no-store',
  'Content-Type': 'application/json',
};

function json(statusCode, body) {
  return {
    statusCode,
    headers,
    body: JSON.stringify(body),
  };
}

function cleanText(value) {
  return String(value || '').trim().slice(0, MAX_FIELD_LENGTH);
}

function cleanEmail(value) {
  return cleanText(value).toLowerCase();
}

function publicTournamentDate(tournamentSlug) {
  return siteData.tournaments.find((tournament) => tournament.slug === tournamentSlug)?.date || '';
}

async function getTournamentDate(tournamentSlug) {
  const settings = await loadTournamentSettings(tournamentSlug);
  const hostedTournament = await loadHostedTournament(tournamentSlug);

  return {
    settings,
    date: settings?.date || hostedTournament?.date || publicTournamentDate(tournamentSlug),
  };
}

function isEmailLike(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function getSignupStore() {
  const siteID = process.env.BLOBS_SITE_ID || process.env.NETLIFY_SITE_ID;
  const token = process.env.BLOBS_TOKEN || process.env.NETLIFY_AUTH_TOKEN;

  if (siteID && token) {
    return getStore({
      name: 'tournament-signups',
      siteID,
      token,
    });
  }

  return getStore('tournament-signups');
}

function getBracketStore() {
  const siteID = process.env.BLOBS_SITE_ID || process.env.NETLIFY_SITE_ID;
  const token = process.env.BLOBS_TOKEN || process.env.NETLIFY_AUTH_TOKEN;

  if (siteID && token) {
    return getStore({
      name: 'tournament-brackets',
      siteID,
      token,
    });
  }

  return getStore('tournament-brackets');
}

function emailKey(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

function signupKey(tournamentSlug, contactEmail) {
  return `${tournamentSlug}/${emailKey(contactEmail)}.json`;
}

export function publicSignup(signup, currentAccount = null) {
  return {
    id: signup.id,
    accountId: signup.accountId || '',
    canonicalAccountId: signup.canonicalAccountId || signup.accountCanonicalId || signup.accountId || '',
    tournamentSlug: signup.tournamentSlug,
    playerName: signup.playerName,
    playerHandle: signup.playerHandle,
    status: signup.status,
    createdAt: signup.createdAt,
    currentPlayer: Boolean(
      currentAccount?.id
        && (
          signup.accountId === currentAccount.id
          || signup.accountEmail === currentAccount.email
          || signup.contactEmail === currentAccount.email
        ),
    ),
  };
}

/**
 * Reattach a pre-username signup to its canonical account. The supplied
 * `playerHandle` is derived from the authenticated account immediately before
 * this call, never from a browser request. Refresh both visible identity
 * fields so a legacy temporary name cannot stay on an active roster.
 */
export function relinkSignupIdentity(existing, {
  account,
  contactEmail,
  now,
  playerHandle,
  tournamentSlug,
}) {
  return {
    ...existing,
    tournamentSlug,
    accountId: account.id,
    accountCanonicalId: accountCanonicalId(account),
    canonicalAccountId: accountCanonicalId(account),
    accountEmail: account.email,
    playerName: playerHandle,
    contactEmail,
    playerHandle,
    status: existing.status || 'registered',
    createdAt: existing.createdAt || now,
    updatedAt: now,
  };
}

async function loadTournamentSignups(store, tournamentSlug) {
  const { blobs } = await store.list({ prefix: `${tournamentSlug}/` });
  const signups = await Promise.all(blobs.map((blob) => store.get(blob.key, { type: 'json' })));

  return signups.filter(Boolean).sort((first, second) => {
    return String(first.createdAt || '').localeCompare(String(second.createdAt || ''));
  });
}

async function publicSignupSummary(store, tournamentSlug, currentAccount = null) {
  const signups = (await loadTournamentSignups(store, tournamentSlug)).filter(
    (signup) => !isHostSignup(signup),
  );
  const { settings } = await getTournamentDate(tournamentSlug);

  return {
    tournamentSlug,
    signupCount: signups.length,
    signups: signups.map((signup) => publicSignup(signup, currentAccount)),
    settings,
  };
}

async function loadTournamentBracket(tournamentSlug) {
  const store = getBracketStore();
  return store.get(`${tournamentSlug}.json`, { type: 'json' });
}

function registrationClosedMessage(status) {
  if (status === 'closed') {
    return 'Registration is closed for this tournament.';
  }

  if (status === 'coming-soon') {
    return 'Registration is not open for this tournament yet.';
  }

  return '';
}

function tournamentStartedMessage(dateValue) {
  const startDate = new Date(cleanText(dateValue));

  if (Number.isNaN(startDate.getTime())) {
    return '';
  }

  return startDate.getTime() <= Date.now()
    ? 'This event has already started. Registration is closed.'
    : '';
}

export async function handleTournamentSignupEvent(event, dependencies = {}) {
  const resolveAccount = dependencies.getAccountFromEvent || getAccountFromEvent;
  if (event.httpMethod === 'OPTIONS') {
    return json(204, {});
  }

  if (event.httpMethod === 'GET') {
    const tournamentSlug = cleanText(event.queryStringParameters?.slug);

    if (!tournamentSlug) {
      return json(400, { error: 'Choose a tournament before loading signups.' });
    }

    if (tournamentSlug.startsWith('venue-r2-')) return venueRequest(event, tournamentSlug, null, false);
    try {
      if (!await mayViewSlug(event, tournamentSlug)) return hiddenTournament();
      const store = getSignupStore();
      let account = null;

      try {
        account = await resolveAccount(event);
      } catch (accountError) {
        console.error('Account lookup failed during signup summary', accountError);
      }

      const summary = await publicSignupSummary(store, tournamentSlug, account);

      return json(200, {
        ok: true,
        ...summary,
      });
    } catch (error) {
      console.error('Tournament signup summary failed', error);
      return json(500, { error: 'Signup storage is not available yet.' });
    }
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Use GET to load signups or POST to submit a tournament signup.' });
  }

  let payload;

  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Signup payload must be valid JSON.' });
  }

  const tournamentSlug = cleanText(payload.tournamentSlug);

  if (isCancelledTournamentSlug(tournamentSlug)) {
    return json(410, {
      error: 'This event was cancelled and does not accept registration or check-in.',
      code: 'tournament_cancelled',
    });
  }

  if (tournamentSlug.startsWith('venue-r2-')) return venueRequest(event, tournamentSlug, payload, false);
  let account;

  try {
    account = await resolveAccount(event);
  } catch (accountError) {
    console.error('Account lookup failed during signup', accountError);
    return json(500, { error: 'Player account lookup is not available yet.' });
  }

  if (!account) {
    return json(401, { error: 'Create or sign in to a player account before signing up.' });
  }

  if (isHostAccount(account)) {
    return json(403, {
      error: HOST_ACCOUNT_PLAYER_BLOCK_MESSAGE,
      code: HOST_ACCOUNT_PLAYER_BLOCK_CODE,
    });
  }

  // New registrations must prove email possession. Existing true/missing
  // legacy flags preserve their admission semantics without claiming proof.
  if (account.emailVerified === false) {
    return json(403, { error: 'Verify this player account email before joining a tournament.' });
  }

  const contactEmail = cleanEmail(account.email);
  const playerHandle = playerUsernameForAccount(account);
  const playerName = playerHandle;
  const notes = cleanText(payload.notes);

  if (!tournamentSlug) {
    return json(400, { error: 'Choose a tournament before signing up.' });
  }

  if (!playerHandle || !hasClaimedPlayerUsername(account)) {
    return json(409, {
      error: 'Choose a unique username in your 1v1 account before joining a tournament.',
      code: 'username_required',
    });
  }

  if (!isEmailLike(contactEmail)) {
    return json(400, { error: 'Enter a valid contact email.' });
  }

  try {
    if (!await mayViewSlug(event, tournamentSlug, account)) return hiddenTournament();
    if (payload.action || payload.category) return json(400, { error: 'Choose a venue event for roster changes.' });
    if (await isHostedTournamentDeleted(tournamentSlug)) {
      return json(410, {
        error: 'This tournament has been deleted and no longer accepts registration.',
        code: 'tournament_deleted',
      });
    }

    const store = getSignupStore();
    const { settings, date: tournamentDate } = await getTournamentDate(tournamentSlug);
    const key = signupKey(tournamentSlug, account.id);
    const legacyEmailKey = signupKey(tournamentSlug, contactEmail);
    const existingByAccount = await store.get(key, { type: 'json' });
    const existingByLegacyEmail = existingByAccount
      ? null
      : await store.get(legacyEmailKey, { type: 'json' });
    const existing = existingByAccount || existingByLegacyEmail;
    const pilotPolicy = await loadEuchrePilotPolicy(tournamentSlug);
    const pilotAccess = evaluateEuchrePilotSignupAccess(
      pilotPolicy,
      accountCanonicalId(account),
      {
        existing: Boolean(existing),
        signupCount: (await loadTournamentSignups(store, tournamentSlug)).length,
      },
    );

    if (!pilotAccess.allowed) {
      return json(403, { error: pilotAccess.message, code: pilotAccess.code });
    }

    if (existing) {
      const now = new Date().toISOString();
      const linkedSignup = relinkSignupIdentity(existing, {
        account,
        contactEmail,
        now,
        playerHandle,
        tournamentSlug,
      });

      await store.setJSON(key, linkedSignup, {
        metadata: {
          tournamentSlug,
          status: linkedSignup.status,
          createdAt: linkedSignup.createdAt,
        },
      });

      if (existingByLegacyEmail && legacyEmailKey !== key) {
        await store.delete(legacyEmailKey).catch(() => {});
      }

      return json(200, {
        ok: true,
        signup: publicSignup(linkedSignup, account),
        summary: await publicSignupSummary(store, tournamentSlug, account),
      });
    }

    const registrationStatus = normalizeRegistrationStatus(settings?.registrationStatus);
    const blockedMessage = registrationClosedMessage(registrationStatus);

    if (blockedMessage) {
      return json(403, { error: blockedMessage, settings });
    }

    const startedMessage = tournamentStartedMessage(tournamentDate || payload.tournamentDate || payload.date);

    if (startedMessage) {
      return json(403, { error: startedMessage, settings });
    }

    const liveBracket = await loadTournamentBracket(tournamentSlug);

    if (liveBracket) {
      return json(403, {
        error: 'The bracket is already live. Ask the host to reset or clear this tournament before new players join.',
        settings,
      });
    }

    const signup = {
      id: randomUUID(),
      tournamentSlug,
      accountId: account.id,
      accountCanonicalId: accountCanonicalId(account),
      canonicalAccountId: accountCanonicalId(account),
      accountEmail: account.email,
      playerName,
      contactEmail,
      playerHandle,
      notes,
      status: 'registered',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await store.setJSON(key, signup, {
      onlyIfNew: true,
      metadata: {
        tournamentSlug,
        status: signup.status,
        createdAt: signup.createdAt,
      },
    });

    return json(201, {
      ok: true,
      signup: publicSignup(signup, account),
      summary: await publicSignupSummary(store, tournamentSlug, account),
    });
  } catch (error) {
    console.error('Tournament signup failed', error);
    return json(500, { error: 'Signup storage is not available yet.' });
  }
}

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handleTournamentSignupEvent);
}
