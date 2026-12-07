function configuredIds(value) {
  return String(value || '')
    .split(/[\s,]+/)
    .map(id => id.trim())
    .filter(Boolean);
}

export function classifyAcquisitionAccount({
  account,
  sessionPresent = false,
  environment = process.env,
} = {}) {
  const founders = configuredIds(
    environment.FIRST_PARTY_ANALYTICS_FOUNDER_ACCOUNT_IDS
  );

  if (!founders.length) return 'unresolved';

  const excluded = new Set([
    ...founders,
    ...configuredIds(
      environment.FIRST_PARTY_ANALYTICS_DEVELOPER_ACCOUNT_IDS
    ),
    ...configuredIds(
      environment.FIRST_PARTY_ANALYTICS_QA_ACCOUNT_IDS
    ),
  ]);

  if (!account) {
    return sessionPresent
      ? 'unresolved'
      : 'anonymous';
  }

  const id = String(account.id || '').trim();
  const canonical = String(
    account.canonicalAccountId || id
  ).trim();

  if (
    !id ||
    !canonical ||
    id.length > 256 ||
    canonical.length > 256
  ) {
    return 'unresolved';
  }

  if (excluded.has(id) || excluded.has(canonical)) {
    return 'internal';
  }

  return 'organic';
}

export function acquisitionInternalStatus(classification) {
  if (classification === 'internal') return true;

  if (
    classification === 'organic' ||
    classification === 'anonymous'
  ) return false;

  return null;
}
