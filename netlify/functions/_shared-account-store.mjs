import { getStoreWithFallback } from './_account-utils.mjs';

// The installed Blobs SDK reports every non-412 conditional PUT response as
// modified:true, including storage failures. Validate the HTTP response before
// it reaches that branch. Keep this transport scoped to shared-account stores.
export function sharedAccountStore(name, options = {}) {
  const fetchImpl = options.fetch || globalThis.fetch;
  return getStoreWithFallback(name, {
    ...options,
    fetch: async (input, init) => {
      const response = await fetchImpl(input, init);
      const headers = new Headers(init?.headers);
      const conditional = headers.has('if-none-match') || headers.has('if-match');
      if (
        init?.method?.toUpperCase() === 'PUT'
        && conditional
        && response.status !== 200
        && response.status !== 412
      ) {
        throw new Error('Shared account storage write failed.');
      }
      return response;
    },
  });
}
