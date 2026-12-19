import { guardResponse } from './_registration-guard.mjs';
import { handleNetlifyWebRequest } from './_netlify-web-handler.mjs';
import { hiddenTournament, mayViewSlug } from './_tournament-access.mjs';

import { requireTournamentAdmin } from './_host-auth.mjs';
import {
  deleteTournamentSettings,
  loadTournamentSettings,
  normalizeTournamentSettings,
  saveTournamentSettings,
} from './_tournament-settings-utils.mjs';
import { cleanText } from './_account-utils.mjs';

const headers = {
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'no-store, max-age=0, must-revalidate',
  'Content-Type': 'application/json',
};

function json(statusCode, body) {
  return {
    statusCode,
    headers,
    body: JSON.stringify(body),
  };
}

export async function handleTournamentSettingsEvent(event) {
  if (event.httpMethod === 'OPTIONS') {
    return json(204, {});
  }

  const requestedSlug = cleanText(event.queryStringParameters?.slug);

  if (event.httpMethod === 'GET') {
    if (!requestedSlug) {
      return json(400, { error: 'Choose a tournament before loading schedule settings.' });
    }

    try {
      if (!await mayViewSlug(event, requestedSlug)) return hiddenTournament();
      return json(200, {
        ok: true,
        tournamentSlug: requestedSlug,
        settings: await loadTournamentSettings(requestedSlug),
      });
    } catch (error) {
      console.error('Tournament settings load failed', error);
      return json(500, { error: 'Tournament settings storage is not available yet.' });
    }
  }

  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Use GET to load settings or POST to save host schedule settings.' });
  }

  const adminCheck = await requireTournamentAdmin(event);

  if (adminCheck.error) {
    return json(adminCheck.error.statusCode, { error: adminCheck.error.message });
  }

  let payload;

  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Schedule settings payload must be valid JSON.' });
  }

  const tournamentSlug = cleanText(requestedSlug || payload.tournamentSlug);

  try {
    if ([tournamentSlug, payload.settings?.tournamentSlug, payload.tournamentSlug].some(value => cleanText(value).startsWith('venue-r2-'))) {
      return json(409, { error: 'Venue registration is controlled from the event desk.' });
    }
    if (payload.action === 'reset') {
      return await guardResponse(tournamentSlug, json, async commit => {
        await commit(() => deleteTournamentSettings(tournamentSlug));

        return json(200, { ok: true, hostAuth: adminCheck.method, tournamentSlug, settings: null });
      });
    }

    const settings = normalizeTournamentSettings(payload.settings || payload, tournamentSlug);

    if (settings.error) {
      return json(400, { error: settings.error });
    }

    return await guardResponse(settings.tournamentSlug, json, async commit => {
      const savedSettings = await commit(() => saveTournamentSettings(settings, adminCheck.account));

      return json(200, {
        ok: true,
        hostAuth: adminCheck.method,
        tournamentSlug: savedSettings.tournamentSlug,
        settings: savedSettings,
      });
    });
  } catch (error) {
    console.error('Tournament settings save failed', error);
    return json(500, { error: 'Tournament settings storage is not available yet.' });
  }
}

export default function netlifyHandler(request) {
  return handleNetlifyWebRequest(request, handleTournamentSettingsEvent);
}
