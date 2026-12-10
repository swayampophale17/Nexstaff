import assert from 'node:assert/strict';
import { createSingleFlight, createDebounce } from '../../src/utils/refreshGuard.js';

let active = 0, maxActive = 0, calls = 0;
const run = createSingleFlight(async () => {
  active++; maxActive = Math.max(maxActive, active); calls++;
  await new Promise(r => setTimeout(r, 20));
  active--;
});
const p = run(); run(); run(); run();
await p;
await new Promise(r => setTimeout(r, 80));
assert.equal(maxActive, 1);
assert.equal(calls, 2);

let n = 0;
const d = createDebounce(() => n++, 30);
d(); d(); d();
await new Promise(r => setTimeout(r, 80));
assert.equal(n, 1);
d(); d.cancel();
await new Promise(r => setTimeout(r, 60));
assert.equal(n, 1);

// A caller arriving mid-run awaits the trailing run (fresh data after a save)
{
  let version = 0, seen = 0;
  const r2 = createSingleFlight(async () => { await new Promise(r => setTimeout(r, 20)); seen = version; });
  const first = r2();
  version = 1; // the save lands while a refresh is in flight
  await r2();
  assert.equal(seen, 1);
  await first;
}
