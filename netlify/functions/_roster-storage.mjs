import { getStore } from '@netlify/blobs';
import { getStoreWithFallback } from './_account-utils.mjs';

export function storageFailure(code = 'roster_unavailable') {
  return Object.assign(new Error('Roster storage could not be confirmed. Refresh before retrying.'), { code });
}

export function validVersion(etag) {
  return typeof etag === 'string' && Boolean(etag.trim()) && !['*', '""'].includes(etag.trim())
    && !/^W\//i.test(etag.trim());
}

// Blobs 10.7.13 only recognizes 412 as a rejected conditional PUT. Its SDK
// also retries transport failures, which could turn a lost acknowledgement
// into an apparent conflict. Capture the first mutation response before either
// behavior can obscure the outcome. Reads retain the SDK retry policy.
export function rosterStore(name, transport = globalThis.fetch) {
  const connect = fetch => getStoreWithFallback(name, {
    consistency: 'strong',
    getStore: options => getStore({ ...options, fetch }),
  });
  const reader = connect(transport);
  const read = method => async (...args) => {
    try {
      const result = await reader[method](...args);
      if (method === 'getWithMetadata' && result && !validVersion(result.etag)) throw storageFailure();
      return result;
    } catch {
      throw storageFailure();
    }
  };

  async function mutate(method, key, data, options = {}) {
    let status;
    let version;
    if ('onlyIfMatch' in options && !validVersion(options.onlyIfMatch)) throw storageFailure();
    const conditional = Boolean(options.onlyIfMatch || options.onlyIfNew);
    const deleting = method === 'delete';
    const writer = connect(async (url, init) => {
      if (!['put', 'delete'].includes(init.method.toLowerCase())) return transport(url, init);
      if (status !== undefined) return new Response(null, { status: 412 });
      try {
        const result = await transport(url, init);
        status = result.status;
        version = result.headers.get('etag');
        if (status === 200 || status === 201 || status === 204) return result;
      } catch {
        status = 0;
      }
      // Local signal only. The captured HTTP status below is authoritative.
      return new Response(null, { status: 412 });
    });
    try {
      if (deleting) await writer.delete(key);
      else await writer[method](key, data, options);
    } catch {
      if (!deleting || status !== 404) throw storageFailure('roster_uncertain');
    }
    if ([400, 401, 403, 429].includes(status)) throw storageFailure();
    if (conditional && [409, 412].includes(status)) return { modified: false };
    if (deleting && status === 404) return;
    if (![200, 201, 204].includes(status) || (!deleting && !validVersion(version))) {
      throw storageFailure('roster_uncertain');
    }
    return { modified: true, etag: version };
  }
  return {
    get: read('get'),
    getWithMetadata: read('getWithMetadata'),
    // With paginate:true the SDK returns an async iterator synchronously.
    list: reader.list.bind(reader),
    set: (...args) => mutate('set', ...args),
    setJSON: (...args) => mutate('setJSON', ...args),
    delete: key => mutate('delete', key),
  };
}
