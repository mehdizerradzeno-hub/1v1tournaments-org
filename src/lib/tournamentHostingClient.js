import { prepareSharedAccountLaunch } from './sharedAccountLaunch.js';

const SIGNUP_ENDPOINT = '/.netlify/functions/tournament-signup';
const ACCOUNT_ENDPOINT = '/.netlify/functions/player-account';
const ROSTER_ENDPOINT = '/.netlify/functions/admin-roster';
const BRACKET_ENDPOINT = '/.netlify/functions/tournament-bracket';
const MATCH_ACCESS_ENDPOINT = '/.netlify/functions/tournament-match-access';
const PLAYER_STATUS_ENDPOINT = '/.netlify/functions/tournament-player-status';
const SETTINGS_ENDPOINT = '/.netlify/functions/tournament-settings';
const EVENTS_ENDPOINT = '/.netlify/functions/tournament-events';
const SERIES_ENDPOINT = '/.netlify/functions/tournament-series';
const EUCHRE_PILOT_ENDPOINT = '/.netlify/functions/tournament-pilot';
const DISCORD_ALERT_ENDPOINT = '/.netlify/functions/discord-alert';
const STREAM_COMMANDS_ENDPOINT = '/.netlify/functions/stream-commands';
const HEALTH_ENDPOINT = '/.netlify/functions/health';
const SPONSOR_INQUIRIES_ENDPOINT = '/.netlify/functions/sponsor-inquiries';
const SPONSOR_PROSPECTS_ENDPOINT = '/.netlify/functions/sponsor-prospects';
const SPONSOR_COLLATERAL_ENDPOINT = '/.netlify/functions/sponsor-collateral';
const SITE_ANALYTICS_ENDPOINT = '/.netlify/functions/site-analytics';
const GAME_RANKINGS_ENDPOINT = '/.netlify/functions/game-rankings';
const PLAYER_PROFILE_ENDPOINT = '/.netlify/functions/player-profile';
const PRODUCTION_API_ORIGIN = 'https://1v1tournaments.org';
const DEFAULT_REQUEST_TIMEOUT_MS = 8000;
const PASSWORD_RESET_REQUEST_TIMEOUT_MS = 45_000;

export function accountActionTimeoutMs(action) {
  return action === 'reset-password'
    ? PASSWORD_RESET_REQUEST_TIMEOUT_MS
    : DEFAULT_REQUEST_TIMEOUT_MS;
}

function isLocalStaticPreview() {
  const hostname = globalThis.location?.hostname;

  return hostname === '127.0.0.1' || hostname === 'localhost';
}

function readEndpoint(endpoint) {
  return isLocalStaticPreview() ? `${PRODUCTION_API_ORIGIN}${endpoint}` : endpoint;
}

function readCredentials(endpoint) {
  return endpoint.startsWith('http') ? 'omit' : 'include';
}

async function readJsonResponse(response) {
  const text = await response.text();

  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { error: 'The server returned an unreadable response.' };
  }
}

async function fetchWithTimeout(input, init = {}, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller
    ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
    : null;

  try {
    return await globalThis.fetch(input, {
      ...init,
      signal: controller?.signal || init.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('The tournament service took too long to respond.');
    }

    throw error;
  } finally {
    if (timeoutId) globalThis.clearTimeout(timeoutId);
  }
}

const fetch = fetchWithTimeout;

function adminHeaders(token, headers = {}) {
  const nextHeaders = { ...headers };

  if (token) {
    nextHeaders.Authorization = `Bearer ${token}`;
  }

  return nextHeaders;
}

export async function submitTournamentSignup(payload) {
  const response = await fetch(SIGNUP_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Signup could not be saved.');
  }

  return result;
}

export async function fetchPlayerAccount() {
  const response = await fetch(ACCOUNT_ENDPOINT, {
    credentials: 'include',
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player account could not be loaded.');
  }

  return result;
}

export async function fetchPublicGameRankBoards({ game } = {}) {
  const search = new URLSearchParams();
  if (game) search.set('game', game);
  const query = search.toString() ? `?${search.toString()}` : '';
  const endpoint = `${readEndpoint(GAME_RANKINGS_ENDPOINT)}${query}`;
  const response = await fetch(endpoint, { credentials: readCredentials(endpoint) });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.message || 'Game leaderboards could not be loaded.');
  }
  return result;
}

export async function fetchPublicGameRankings({ game, leaderboard, season, limit = 25, cursor = '' } = {}) {
  const search = new URLSearchParams();
  if (game) search.set('game', game);
  if (leaderboard) search.set('leaderboard', leaderboard);
  if (season) search.set('season', season);
  if (limit) search.set('limit', String(limit));
  if (cursor) search.set('cursor', cursor);
  const endpoint = `${readEndpoint(GAME_RANKINGS_ENDPOINT)}?${search.toString()}`;
  const response = await fetch(endpoint, { credentials: readCredentials(endpoint) });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.message || 'Game leaderboard entries could not be loaded.');
  }
  return result;
}

export async function fetchPublicPlayerProfile(handle) {
  const normalized = String(handle || '').trim().replace(/^@/, '');
  if (!normalized) throw new Error('A player username is required.');
  const endpoint = `${readEndpoint(PLAYER_PROFILE_ENDPOINT)}?handle=${encodeURIComponent(normalized)}`;
  const response = await fetch(endpoint, { credentials: readCredentials(endpoint) });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.message || 'Player profile could not be loaded.');
  }
  return result;
}

export async function fetchSiteAnalytics({ days = 30, token = '' } = {}) {
  const safeDays = Math.max(1, Math.min(90, Math.round(Number(days) || 30)));
  const response = await fetch(`${SITE_ANALYTICS_ENDPOINT}?days=${safeDays}`, {
    credentials: 'include',
    headers: adminHeaders(token),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Site analytics could not be loaded.');
  }

  return result;
}

function notifyAnalyticsAccountChanged(account) {
  if (
    typeof globalThis.dispatchEvent !== 'function' ||
    typeof globalThis.CustomEvent !== 'function'
  ) return;

  globalThis.dispatchEvent(new CustomEvent(
    'one-v-one-tournaments-player-account-changed',
    { detail: { account } }
  ));
}

export async function createPlayerAccount(payload) {
  const response = await fetch(ACCOUNT_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...payload, action: 'create' }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player account could not be created.');
  }

  notifyAnalyticsAccountChanged(result.account || null);
  return result;
}

export function changePlayerUsername(username) {
  return postPlayerAccountAction('change-username', { username });
}

export async function loginPlayerAccount(payload) {
  const response = await fetch(ACCOUNT_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...payload, action: 'login' }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player account could not be opened.');
  }

  notifyAnalyticsAccountChanged(result.account || null);
  return result;
}

export async function logoutPlayerAccount() {
  const response = await fetch(ACCOUNT_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ action: 'logout' }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player account could not be signed out.');
  }

  if (result.ok && result.account === null) {
    try {
      globalThis.localStorage?.setItem('hub-event-logout', String(Date.now()));
    } catch { /* Storage can be unavailable in private browsing. */ }
  }
  notifyAnalyticsAccountChanged(null);
  return result;
}

export function deletePlayerAccount(confirmation = 'DELETE') {
  return postPlayerAccountAction('delete-account', {
    confirmation,
  });
}

export function setOptionalAnalyticsConsent(consent) {
  return postPlayerAccountAction('set-optional-analytics', { consent });
}

async function postPlayerAccountAction(action, payload = {}) {
  const response = await fetchWithTimeout(ACCOUNT_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...payload, action }),
  }, accountActionTimeoutMs(action));
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player account action could not be completed.');
  }

  return result;
}

export function requestPlayerPasswordReset(payload) {
  return postPlayerAccountAction('request-password-reset', payload);
}

export async function resetPlayerPassword(payload) {
  try {
    return await postPlayerAccountAction('reset-password', payload);
  } catch (error) {
    if (error?.message === 'The tournament service took too long to respond.') {
      throw new Error(
        'The password update may have completed. Try signing in with your new password before requesting another reset link.',
      );
    }

    throw error;
  }
}

export function requestPlayerEmailVerification(payload) {
  return postPlayerAccountAction('request-email-verification', payload);
}

export function verifyPlayerEmail(payload) {
  return postPlayerAccountAction('verify-email', payload);
}

export async function fetchSignupSummary({ slug, card = false }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}${card ? '&view=card' : ''}` : '';
  const endpoint = `${readEndpoint(SIGNUP_ENDPOINT)}${query}`;
  const response = await fetch(endpoint, {
    credentials: readCredentials(endpoint),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Signup count could not be loaded.');
  }

  return result;
}

export async function fetchTournamentSettings({ slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${readEndpoint(SETTINGS_ENDPOINT)}${query}`, {
    cache: 'no-store',
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Tournament schedule settings could not be loaded.');
  }

  return result;
}

export async function fetchTournamentEvents({ slug, token, includePrivate = false } = {}) {
  const search = new URLSearchParams();

  if (slug) search.set('slug', slug);
  if (includePrivate) search.set('scope', 'admin');

  const query = search.toString() ? `?${search.toString()}` : '';
  const endpoint = `${readEndpoint(EVENTS_ENDPOINT)}${query}`;
  const response = await fetch(endpoint, {
    cache: 'no-store',
    credentials: readCredentials(endpoint),
    headers: adminHeaders(token),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Tournament events could not be loaded.');
  }

  return result;
}

async function postTournamentSeries({ token, ...payload }) {
  const response = await fetch(SERIES_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) throw new Error(result?.error || 'Tournament series operation failed.');
  return result;
}

export function previewTournamentSeries({ token, ...payload }) {
  return postTournamentSeries({ token, action: 'preview-create', ...payload });
}

export function createTournamentSeries({ token, ...payload }) {
  return postTournamentSeries({ token, action: 'create', ...payload });
}

export function previewTournamentSeriesChange({ token, ...payload }) {
  return postTournamentSeries({ token, action: 'preview-operation', ...payload });
}

export function applyTournamentSeriesChange({ token, ...payload }) {
  return postTournamentSeries({ token, action: 'apply-operation', ...payload });
}

export async function fetchEuchrePilot({ token, slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${EUCHRE_PILOT_ENDPOINT}${query}`, {
    credentials: 'include',
    headers: adminHeaders(token),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Invited Euchre pilot readiness could not be loaded.');
  }

  return result;
}

export async function configureEuchrePilot({ token, slug, capacity, invitedCanonicalAccountIds }) {
  const response = await fetch(EUCHRE_PILOT_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      action: 'configure',
      tournamentSlug: slug,
      capacity,
      invitedCanonicalAccountIds,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Invited Euchre pilot could not be configured.');
  }

  return result;
}

export async function setEuchrePilotCheckIn({ token, slug, canonicalAccountId, checkedIn }) {
  const response = await fetch(EUCHRE_PILOT_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      action: 'set-check-in',
      tournamentSlug: slug,
      canonicalAccountId,
      checkedIn,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player check-in could not be updated.');
  }

  return result;
}

export async function fetchTournamentEvent({ slug }) {
  const result = await fetchTournamentEvents({ slug });

  return {
    ...result,
    tournament: result.tournament || result.tournaments?.[0] || null,
  };
}

export async function saveTournamentEvent({ create = false, originalSlug, token, tournament }) {
  const response = await fetch(EVENTS_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: create ? 'create' : 'update',
      ...(create ? {} : { originalSlug: originalSlug || tournament?.slug }),
      tournament,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Tournament event could not be saved.');
  }

  return result;
}

export async function deleteTournamentEvent({ token, slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${EVENTS_ENDPOINT}${query}`, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'delete',
      tournamentSlug: slug,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Tournament event could not be deleted.');
  }

  return result;
}

export async function saveTournamentSettings({ token, slug, settings }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${SETTINGS_ENDPOINT}${query}`, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'save',
      tournamentSlug: slug,
      settings,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Tournament schedule settings could not be saved.');
  }

  return result;
}

export async function resetTournamentSettings({ token, slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${SETTINGS_ENDPOINT}${query}`, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'reset',
      tournamentSlug: slug,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Tournament schedule settings could not be reset.');
  }

  return result;
}

export async function venueRosterRequest(slug, admin, payload, token, expectedPlayer) {
  const endpoint = admin ? ROSTER_ENDPOINT : SIGNUP_ENDPOINT;
  const response = await fetch(endpoint + '?slug=' + encodeURIComponent(slug), {
    credentials: 'include', cache: 'no-store', headers: adminHeaders(token, {
      'Content-Type': 'application/json',
      ...(expectedPlayer && !admin ? { 'X-Venue-Account': expectedPlayer } : {}),
    }),
    method: payload ? 'POST' : 'GET',
    body: payload ? JSON.stringify({ ...payload, tournamentSlug: slug, requestId: globalThis.crypto.randomUUID() }) : undefined,
  });
  if (response.ok && payload?.action === 'export-csv') return response.blob();
  const data = await readJsonResponse(response);
  if (!response.ok) throw Object.assign(new Error(data?.error || 'Roster unavailable.'), { status: response.status });
  return admin ? data.rosters[0] : data;
}

export async function fetchTournamentRoster({ token, slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${ROSTER_ENDPOINT}${query}`, {
    credentials: 'include',
    headers: adminHeaders(token),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Roster could not be loaded.');
  }

  return result;
}

export async function clearTournamentData({ token, slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${ROSTER_ENDPOINT}${query}`, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'teardown-tournament',
      tournamentSlug: slug,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Tournament test data could not be cleared.');
  }

  return result;
}

export async function fetchTournamentBracket({ slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${readEndpoint(BRACKET_ENDPOINT)}${query}`, {
    cache: 'no-store',
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Bracket could not be loaded.');
  }

  return result;
}

export async function fetchTournamentMatch({ slug, matchId }) {
  const params = new URLSearchParams();

  if (slug) {
    params.set('slug', slug);
  }

  if (matchId) {
    params.set('matchId', matchId);
  }

  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await fetch(`${readEndpoint(BRACKET_ENDPOINT)}${query}`, {
    cache: 'no-store',
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Match could not be loaded.');
  }

  return result;
}

export async function fetchTournamentPlayerStatus({ slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const endpoint = `${readEndpoint(PLAYER_STATUS_ENDPOINT)}${query}`;
  const response = await fetch(endpoint, {
    cache: 'no-store',
    credentials: readCredentials(endpoint),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player tournament status could not be loaded.');
  }

  return result;
}

export async function fetchMyReadyTournamentMatches({ gameSlug = 'euchre' } = {}) {
  const query = new URLSearchParams({ game: gameSlug, scope: 'ready-matches' });
  const endpoint = `${readEndpoint(PLAYER_STATUS_ENDPOINT)}?${query.toString()}`;
  const response = await fetch(endpoint, {
    credentials: readCredentials(endpoint),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Player tournament matches could not be loaded.');
  }

  return result;
}

export async function issueTournamentMatchTicket({ slug, matchId }) {
  const response = await fetch(MATCH_ACCESS_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      action: 'issue-ticket',
      tournamentSlug: slug,
      matchId,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Match access could not be opened.');
  }

  const accountLaunch = await prepareSharedAccountLaunch({
    audience: result.game,
    destinationUrl: result.roomUrl,
    requireAccount: true,
  });

  return {
    ...result,
    roomUrl: accountLaunch.url,
  };
}

export async function generateTournamentBracket({ token, slug, allowEarly = false }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${BRACKET_ENDPOINT}${query}`, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({ action: 'generate', allowEarly }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Bracket could not be generated.');
  }

  return result;
}

export async function resetTournamentBracket({ token, slug }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${BRACKET_ENDPOINT}${query}`, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({ action: 'reset' }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Bracket could not be reset.');
  }

  return result;
}

export async function reportTournamentMatchWinner({ token, slug, matchId, winnerId }) {
  const query = slug ? `?slug=${encodeURIComponent(slug)}` : '';
  const response = await fetch(`${BRACKET_ENDPOINT}${query}`, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({ action: 'report-winner', matchId, winnerId }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Winner could not be saved.');
  }

  return result;
}

export async function sendDiscordAlert({ token, message }) {
  const response = await fetch(DISCORD_ALERT_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      message,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Discord alert could not be sent.');
  }

  return result;
}

export async function fetchStreamCommands() {
  const response = await fetch(readEndpoint(STREAM_COMMANDS_ENDPOINT), {
    credentials: readCredentials(readEndpoint(STREAM_COMMANDS_ENDPOINT)),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Stream commands could not be loaded.');
  }

  return result;
}

export async function fetchRuntimeHealth() {
  const endpoint = readEndpoint(HEALTH_ENDPOINT);
  const response = await fetch(endpoint, {
    credentials: readCredentials(endpoint),
  });
  const result = await readJsonResponse(response);

  if (!response.ok && response.status !== 503) {
    throw new Error(result?.error || 'Runtime health could not be loaded.');
  }

  return result;
}

export async function saveStreamCommands({ token, commands }) {
  const response = await fetch(STREAM_COMMANDS_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({ commands }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Stream commands could not be saved.');
  }

  return result;
}

export async function resetStreamCommands({ token }) {
  const response = await fetch(STREAM_COMMANDS_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({ action: 'reset' }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Stream commands could not be reset.');
  }

  return result;
}

export async function submitSponsorInquiry(payload) {
  const response = await fetch(SPONSOR_INQUIRIES_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor inquiry could not be submitted.');
  }

  return result;
}

export async function fetchSponsorInquiries({ token } = {}) {
  const response = await fetch(SPONSOR_INQUIRIES_ENDPOINT, {
    credentials: 'include',
    headers: adminHeaders(token),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor inquiries could not be loaded.');
  }

  return result;
}

export async function updateSponsorInquiryStatus({ token, inquiryId, status }) {
  const response = await fetch(SPONSOR_INQUIRIES_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'update-status',
      inquiryId,
      status,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor inquiry could not be updated.');
  }

  return result;
}

export async function fetchSponsorProspects({ token } = {}) {
  const response = await fetch(SPONSOR_PROSPECTS_ENDPOINT, {
    credentials: 'include',
    headers: adminHeaders(token),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor prospects could not be loaded.');
  }

  return result;
}

export async function saveSponsorProspects({ token, prospects }) {
  const response = await fetch(SPONSOR_PROSPECTS_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'upsert-many',
      prospects,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor prospects could not be saved.');
  }

  return result;
}

export async function saveSponsorProspect({ token, prospect }) {
  const response = await fetch(SPONSOR_PROSPECTS_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'upsert-one',
      prospect,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor prospect could not be saved.');
  }

  return result;
}

export async function updateSponsorProspectStatus({ token, prospectId, status }) {
  const response = await fetch(SPONSOR_PROSPECTS_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'update-status',
      prospectId,
      status,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor prospect status could not be updated.');
  }

  return result;
}

export async function fetchSponsorCollateral({ token } = {}) {
  const response = await fetch(SPONSOR_COLLATERAL_ENDPOINT, {
    credentials: 'include',
    headers: adminHeaders(token),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor drafts and proposals could not be loaded.');
  }

  return result;
}

export async function saveSponsorCollateral({ token, type, record }) {
  const response = await fetch(SPONSOR_COLLATERAL_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'save-one',
      type,
      record,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor draft or proposal could not be saved.');
  }

  return result;
}

export async function archiveSponsorCollateral({ token, type, recordId }) {
  const response = await fetch(SPONSOR_COLLATERAL_ENDPOINT, {
    method: 'POST',
    credentials: 'include',
    headers: adminHeaders(token, {
      'Content-Type': 'application/json',
    }),
    body: JSON.stringify({
      action: 'archive',
      type,
      recordId,
    }),
  });
  const result = await readJsonResponse(response);

  if (!response.ok) {
    throw new Error(result?.error || 'Sponsor draft or proposal could not be archived.');
  }

  return result;
}
