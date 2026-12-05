const ENDPOINT_PATH =
  '/api/account/competitive-identity-claim';

export function euchreDeletionConfig(options = {}) {
  const environment = options.env || process.env;

  const endpoint = new URL(
    options.euchreDeletionSyncUrl ||
    environment.EUCHRE_ACCOUNT_DELETION_SYNC_URL ||
    ''
  );

  const secret = String(
    options.euchreIdentityControlSecret ||
    environment.EUCHRE_IDENTITY_CONTROL_SECRET ||
    ''
  ).trim();

  if (
    endpoint.protocol !== 'https:' ||
    endpoint.pathname !== ENDPOINT_PATH ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    secret.length < 32
  ) {
    throw new Error(
      'Euchre account deletion sync is not configured.'
    );
  }

  return {
    endpoint: endpoint.href,
    secret,
  };
}

function validateConfirmation(body) {
  if (
    body?.ok !== true ||
    body.action !== 'delete-account' ||
    typeof body.deletedAt !== 'string' ||
    !Number.isFinite(Date.parse(body.deletedAt)) ||
    !Number.isSafeInteger(body.sessionsRevoked) ||
    body.sessionsRevoked < 0
  ) {
    throw new Error(
      'Euchre account deletion was not confirmed.'
    );
  }

  return {
    ok: true,
    deletedAt: body.deletedAt,
    sessionsRevoked: body.sessionsRevoked,
  };
}

export async function syncEuchreAccountDeletion(
  { canonicalAccountId },
  options = {}
) {
  const id = String(canonicalAccountId || '').trim();

  if (!id || id.length > 128) {
    throw new Error('Invalid canonical deletion identity.');
  }

  if (typeof options.syncEuchreDeletion === 'function') {
    return validateConfirmation(
      await options.syncEuchreDeletion({
        canonicalAccountId: id,
      })
    );
  }

  const { endpoint, secret } =
    euchreDeletionConfig(options);

  let response;

  try {
    response = await (options.fetchImpl || fetch)(
      endpoint,
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${secret}`,
        },
        body: JSON.stringify({
          action: 'delete-account',
          hubCanonicalAccountId: id,
        }),
        signal: AbortSignal.timeout(8000),
      }
    );
  } catch {
    throw new Error(
      'Euchre account deletion service unavailable.'
    );
  }

  if (!response.ok) {
    throw new Error(
      'Euchre account deletion was not confirmed.'
    );
  }

  const body = await response.json().catch(() => null);

  return validateConfirmation(body);
}
