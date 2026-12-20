import { rosterStore, storageFailure } from './_roster-storage.mjs';
import { withRegistrationGuard } from './_registration-guard.mjs';
import { activeRegistration, registrationStore } from './_standard-registration.mjs';
import { isEmailLike } from './_account-utils.mjs';
import { emailProviderConfigured, sendPlayerEmail } from './_player-email.mjs';
import {
  buildReminderMessage,
  reminderDeliveryKey,
  reminderIdempotencyKey,
  remindersEnabled,
  reminderWindowStatus,
} from './_scheduled-ops-utils.mjs';
import { listHostedTournaments } from './_tournament-events-utils.mjs';

const MAX_PER_RUN = Math.min(100, Math.max(1, Number(process.env.TOURNAMENT_REMINDER_BATCH_SIZE) || 50));

async function loadSignups(tournamentSlug) {
  const store = registrationStore();
  const { blobs } = await store.list({ prefix: `${tournamentSlug}/` });
  const records = await Promise.all(blobs.map((blob) => store.get(blob.key, { type: 'json' })));
  return records.map((signup, i) => ({ signup, signupKey: blobs[i].key }))
    .filter(({ signup }) => activeRegistration(signup) && isEmailLike(signup.contactEmail));
}

export async function runTournamentReminders(now = new Date()) {
  if (!remindersEnabled()) {
    return { enabled: false, configured: emailProviderConfigured(), dueEvents: 0, sent: 0, failed: 0 };
  }

  if (!emailProviderConfigured()) {
    throw new Error('Tournament reminders are enabled, but the email provider is not configured.');
  }

  const tournaments = await listHostedTournaments({
    store: rosterStore('tournament-events'),
    seriesStore: rosterStore('tournament-series'),
    bracketStore: rosterStore('tournament-brackets'),
  });
  const dueTournaments = tournaments.filter((tournament) => reminderWindowStatus(tournament, now).due);
  const deliveries = [];

  for (const tournament of dueTournaments) {
    const signups = await loadSignups(tournament.slug);
    for (const item of signups) {
      deliveries.push({ tournament, ...item });
    }
  }

  const markerStore = rosterStore('tournament-reminders');
  let sent = 0;
  let failed = 0;
  let alreadySent = 0;

  for (const { tournament, signup, signupKey } of deliveries.slice(0, MAX_PER_RUN)) {
    const key = reminderDeliveryKey(tournament, signup);
    const existing = await markerStore.get(key, { type: 'json' });

    if (existing?.sentAt) {
      alreadySent += 1;
      continue;
    }

    try {
      // A delivery plan can be stale by the time this seat reaches the front.
      // Serialize the last eligibility check through provider acceptance.
      await withRegistrationGuard(tournament.slug, async () => {
        const current = await registrationStore().get(signupKey, { type: 'json' });
        if (!activeRegistration(current) || current.id !== signup.id || current.contactEmail !== signup.contactEmail) return;
        // One reminder per account and start time, including after a rejoin.
        // A pending receipt survives an interrupted or ambiguous provider call.
        // It needs reconciliation, never an automatic second submission.
        const receipt = await markerStore.get(key, { type: 'json' });
        if (receipt?.sentAt) { alreadySent++; return; }
        if (receipt) throw new Error('Check pending reminder before retrying.');
        const message = buildReminderMessage(tournament, current);
        const intent = await markerStore.setJSON(key, {
          tournamentSlug: tournament.slug, signupId: current.id, pendingAt: new Date().toISOString(),
        }, { onlyIfNew: true });
        if (!intent.modified || !intent.etag) throw storageFailure('roster_uncertain');
        const delivery = await sendPlayerEmail({
          to: signup.contactEmail,
          ...message,
          idempotencyKey: reminderIdempotencyKey(tournament, signup),
        });
        const sentAt = new Date().toISOString();
        const saved = await markerStore.setJSON(key, {
          tournamentSlug: tournament.slug,
          signupId: signup.id,
          providerId: delivery.id || '',
          sentAt,
        }, {
          onlyIfMatch: intent.etag, metadata: { tournamentSlug: tournament.slug, sentAt },
        });
        if (!saved.modified || !saved.etag) throw storageFailure('roster_uncertain');
        sent += 1;
      });
    } catch (error) {
      failed += 1;
      console.error('Tournament reminder delivery failed', {
        tournamentSlug: tournament.slug,
        message: error instanceof Error ? error.message : 'Unknown email provider error',
      });
    }
  }

  return {
    enabled: true,
    configured: true,
    dueEvents: dueTournaments.length,
    queued: deliveries.length,
    processed: Math.min(deliveries.length, MAX_PER_RUN),
    alreadySent,
    sent,
    failed,
  };
}

export default async function tournamentReminders() {
  try {
    const result = await runTournamentReminders();
    return Response.json({ ok: true, ...result });
  } catch (error) {
    console.error('Tournament reminder run failed', error);
    return Response.json({ ok: false, error: error.message }, { status: 500 });
  }
}

export const config = {
  schedule: '*/5 * * * *',
};
