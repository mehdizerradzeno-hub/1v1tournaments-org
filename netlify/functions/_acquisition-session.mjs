import {
  classifyAcquisitionAccount,
  acquisitionInternalStatus,
} from './_acquisition-classification.mjs';

export async function resolveAcquisitionSession({
  sessionPresent,
  resolveSession,
  resolvePersistedAccount,
  isDeleted,
  environment = process.env,
} = {}) {
  if (sessionPresent !== true &&
      sessionPresent !== false) {
    return null;
  }

  if (!sessionPresent) {
    return acquisitionInternalStatus(
      classifyAcquisitionAccount({
        account: null,
        sessionPresent: false,
        environment,
      })
    );
  }

  const session = await resolveSession();

  if (!session?.id || !session?.email) {
    return null;
  }

  const persisted = await resolvePersistedAccount(session);

  if (!persisted?.id || persisted.id !== session.id) {
    return null;
  }

  const sessionCanonical =
    session.canonicalAccountId || session.id;

  const persistedCanonical =
    persisted.canonicalAccountId || persisted.id;

  if (sessionCanonical !== persistedCanonical) {
    return null;
  }

  if (
    await isDeleted(persisted.id) ||
    (
      persistedCanonical !== persisted.id &&
      await isDeleted(persistedCanonical)
    )
  ) {
    return null;
  }

  return acquisitionInternalStatus(
    classifyAcquisitionAccount({
      account: persisted,
      sessionPresent: true,
      environment,
    })
  );
}

export function requestPrivacyRestricted(headers = {}) {
  const gpc = String(
    headers['sec-gpc'] || headers['Sec-GPC'] || ''
  ).trim();

  const dnt = String(
    headers.dnt || headers.DNT || ''
  ).trim().toLowerCase();

  return gpc === '1' ||
    dnt === '1' ||
    dnt === 'yes';
}
