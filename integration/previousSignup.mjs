// Reproduce the pre-cutover writer for the original withdrawal tests and for
// creating real historical records. CI has a shallow checkout. Undo only the
// standby delta in memory and require byte equality with the reviewed R8.2
// handler. No requests, flags, filesystem writes or changes to the live import.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const target = new URL('../netlify/functions/tournament-signup.mjs?historical-r82', import.meta.url);
const previous = readFileSync(target, 'utf8')
  .replace('const withdrawalsPaused = true;\n\n', '')
  .replace('  if (withdrawalsPaused) return false;\n', '');
// 866ffd4ec6840d015e624ff0c270834ac6b45468:netlify/functions/tournament-signup.mjs
assert.equal(createHash('sha256').update(previous).digest('hex'),
  '2f22804597716e9d7266b7cdacc08a1dca5a24e4b985330541206992be0849e2');

async function loadHistoricalWriter() {
  const hook = registerHooks({
    load(url, context, next) {
      if (url !== target.href) return next(url, context);
      return { format: 'module', shortCircuit: true, source: previous };
    },
  });
  try {
    return (await import(target.href)).handleTournamentSignupEvent;
  } finally {
    hook.deregister();
  }
}

export const previousSignup = await loadHistoricalWriter();
