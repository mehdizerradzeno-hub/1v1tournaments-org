
function canonicalId(account) {
  return String(
    account?.canonicalAccountId || account?.id || ''
  ).trim();
}

export function founderReportingEnabled(
  environment = process.env
) {
  return environment.FIRST_PARTY_ANALYTICS_REPORTING_ENABLED === '1';
}

export async function authorizeFounderAnalytics({
  resolveSession,
  resolvePersistedAccount,
  isDeleted,
  environment = process.env,
}) {
  const allowed = new Set(
    String(environment.FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS || '')
      .split(/[\s,]+/)
      .map(id => id.trim())
      .filter(Boolean)
  );

  if (!allowed.size) {
    return { authorized: false, statusCode: 503 };
  }

  const session = await resolveSession();

  if (!session) {
    return { authorized: false, statusCode: 401 };
  }

  const id = canonicalId(session);

  if (!id || !allowed.has(id)) {
    return { authorized: false, statusCode: 403 };
  }

  const persisted = await resolvePersistedAccount(session);

  if (
    !persisted ||
    canonicalId(persisted) !== id ||
    !persisted.id ||
    persisted.id !== session.id ||
    persisted.emailVerified !== true
  ) {
    return { authorized: false, statusCode: 403 };
  }

  if (
    await isDeleted(persisted.id) ||
    (
      id !== persisted.id &&
      await isDeleted(id)
    )
  ) {
    return { authorized: false, statusCode: 403 };
  }

  return { authorized: true, statusCode: 200 };
}
