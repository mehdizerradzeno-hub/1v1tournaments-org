import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { rosterStore, storageFailure, validVersion } from './_roster-storage.mjs';

// Serialize the read/decide/write sequence across function instances, including
// bracket generation. Each transition has a unique body so an old ETag cannot
// release a later holder. Never steal a lock on a timer: a suspended writer
// could still publish a bracket. An interrupted holder requires reconciliation.
export async function withRegistrationGuard(slug, work, options = {}) {
  const store = options.store || rosterStore('tournament-registration-guards');
  const key = slug + '.json';
  const owner = randomUUID();
  const deadline = Date.now() + (options.waitMs ?? 3500);
  for (let attempt = 0; attempt < 28; attempt++) {
    const prior = await store.getWithMetadata(key, { type: 'json' });
    if (prior && (!validVersion(prior.etag) || typeof prior.data?.held !== 'boolean')) throw storageFailure();
    if (!prior || prior.data?.held === false) {
      const claim = await store.set(key, JSON.stringify({ held: true, owner, since: new Date().toISOString() }),
        prior ? { onlyIfMatch: prior.etag } : { onlyIfNew: true });
      if (typeof claim?.modified !== 'boolean') throw storageFailure('roster_uncertain');
      if (claim.modified) {
        if (!validVersion(claim.etag)) throw storageFailure('roster_uncertain');
        const confirmed = await store.getWithMetadata(key, { type: 'json' })
          .catch(() => { throw storageFailure('roster_uncertain'); });
        if (confirmed?.etag !== claim.etag || confirmed.data?.owner !== owner || confirmed.data.held !== true) {
          throw storageFailure('roster_uncertain');
        }
        let uncertain = false;
        // If a write times out, its eventual outcome is unknown. Keep the
        // guard until reconciled instead of letting a second writer race it.
        const commit = async operation => {
          uncertain = true;
          const result = await operation();
          uncertain = false;
          return result;
        };
        try {
          return await work(commit);
        } finally {
          if (!uncertain) {
            const released = await store.set(key, JSON.stringify({ held: false, owner }), { onlyIfMatch: claim.etag });
            if (!released.modified || !validVersion(released.etag)) throw storageFailure('roster_uncertain');
          }
        }
      }
    }
    if (Date.now() >= deadline) break;
    await delay(80 + Math.floor(Math.random() * 120));
  }
  throw Object.assign(new Error('Roster is being updated. Refresh and try again.'), { code: 'roster_busy' });
}

export async function guardResponse(slug, json, work) {
  try {
    return await withRegistrationGuard(slug, work);
  } catch (error) {
    if (error.code === 'roster_busy') return json(409, { code: error.code, error: error.message });
    if (['roster_uncertain', 'roster_unavailable'].includes(error.code)) return json(503, { code: error.code, error: error.message });
    throw error;
  }
}
