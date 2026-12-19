// Only carry an invalidation signal between tabs. Each tab fetches its own
// authenticated registration state. Share a single channel across schedule cards.
const topic = 'hub-roster-change';
const listeners = new Set();
let channel;

function dispatch(slug) {
  for (const listener of listeners) listener(slug);
}

function receive(event) {
  if (event.key === topic && event.newValue) dispatch(event.newValue);
}

export function watchRegistration(slug, refresh) {
  if (!listeners.size) {
    try {
      channel = new BroadcastChannel(topic);
      channel.onmessage = event => dispatch(event.data);
    } catch {
      globalThis.addEventListener?.('storage', receive);
    }
  }
  const listener = changed => { if (changed === slug) refresh(); };
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      channel?.close();
      channel = undefined;
      globalThis.removeEventListener?.('storage', receive);
    }
  };
}

// Called by a subscribed tournament view after a successful mutation.
export function signalRegistration(slug) {
  try {
    if (channel) return channel.postMessage(slug);
    globalThis.localStorage?.setItem(topic, slug);
    globalThis.localStorage?.removeItem(topic);
  } catch { /* Page restoration and schedule updates also reconcile the roster. */ }
}
