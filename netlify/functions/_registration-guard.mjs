import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getStoreWithFallback } from './_account-utils.mjs';

// Serialize the read/decide/write sequence across function instances, including
// bracket generation. Each transition has a unique body so an old ETag cannot
// release a later holder. Never steal a lock on a timer: a suspended writer
// could still publish a bracket. An interrupted holder requires reconciliation.
export async function withRegistrationGuard(slug, work, options = {}) {
  const store = options.store || getStoreWithFallback('tournament-registration-guards', { consistency: 'strong' });
  const key = slug + '.json';
  const owner = randomUUID();
  const deadline = Date.now() + (options.waitMs ?? 3500);
  do {
    const prior = await store.getWithMetadata(key, { type: 'json' });
    if (!prior || (prior.data?.held === false && prior.etag)) {
      const claim = await store.set(key, JSON.stringify({ held: true, owner, since: new Date().toISOString() }),
        prior ? { onlyIfMatch: prior.etag } : { onlyIfNew: true });
      if (claim.modified === true) {
        if (!claim.etag) throw new Error('Registration guard did not return a version.');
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
            if (!released.modified) throw new Error('Registration guard release could not be confirmed.');
          }
        }
      }
    }
    if (Date.now() >= deadline) break;
    await delay(80 + Math.floor(Math.random() * 120));
  } while (Date.now() < deadline);
  throw Object.assign(new Error('Roster is being updated. Refresh and try again.'), { code: 'roster_busy' });
}

export async function guardResponse(slug, json, work) {
  try {
    return await withRegistrationGuard(slug, work);
  } catch (error) {
    if (error.code === 'roster_busy') return json(409, { code: error.code, error: error.message });
    throw error;
  }
}
