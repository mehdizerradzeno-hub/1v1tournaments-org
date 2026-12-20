import { createHash } from 'node:crypto';
import { accountCanonicalId } from './_account-utils.mjs';
import { withRegistrationGuard } from './_registration-guard.mjs';
import { rosterStore, storageFailure } from './_roster-storage.mjs';

// Account deletion must also fence a first registration not yet visible in
// the event list. Mutations take event then account. Retirement releases the
// account barrier BEFORE taking any event locks, so there is no lock cycle.
function barrier(account, work, stores) {
  const id = accountCanonicalId(account);
  if (!id) throw storageFailure();
  const key = createHash('sha256').update(id).digest('hex');
  const guards = stores?.['registration-account-guards'] || rosterStore('registration-account-guards');
  const retired = stores?.['registration-retirements'] || rosterStore('registration-retirements');
  return withRegistrationGuard(key, async commit => {
    const record = await retired.getWithMetadata(key, { type: 'json' });
    return work(record, commit, retired, key);
  }, { store: guards });
}

export function withActiveRegistrationAccount(account, denied, save) {
  return barrier(account, (record, commit) => record ? denied() : save(commit));
}

export function retireRegistrationAccount(account, proposed, stores) {
  return barrier(account, async (record, commit, retired, key) => {
    if (record) return record.data.pending || proposed;
    return commit(async () => {
      const saved = await retired.setJSON(key, { pending: proposed }, { onlyIfNew: true });
      if (!saved.modified || !saved.etag) throw storageFailure('roster_uncertain');
      return proposed;
    });
  }, stores);
}

export function finishRegistrationRetirement(account, stores) {
  return barrier(account, async (record, commit, retired, key) => {
    if (!record?.data.pending) return;
    // Keep the stale-request fence but discard the link to anonymous history.
    await commit(async () => {
      const saved = await retired.setJSON(key, { retired: true }, { onlyIfMatch: record.etag });
      if (!saved.modified || !saved.etag) throw storageFailure('roster_uncertain');
    });
  }, stores);
}
