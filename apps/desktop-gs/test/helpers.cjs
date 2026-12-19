'use strict';
// Test helpers: bounded polling, an injectable timer clock (real now, captured timers) and frame assertions.
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sortedKeys = value => Object.keys(value).sort();
const tick = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate, ms = 3000) {
  const start = Date.now();
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() - start > ms) throw new Error('timeout waiting for condition');
    await tick(5);
  }
}
// Timers are captured and fired by the test; clock.now() stays real so frame timestamps are fresh.
function fakeClock() {
  let seq = 0;
  const timers = new Map();
  const delays = [];
  const cleared = [];
  return {
    delays, cleared,
    clock: {
      now: () => Date.now(),
      setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { ms, fn }); delays.push(ms); return id; },
      clearTimer: id => { cleared.push(id); timers.delete(id); },
    },
    pending: () => [...timers.values()],
    pendingMs: () => [...timers.values()].map(timer => timer.ms),
    fire(ms) {
      for (const [id, timer] of [...timers]) {
        if (ms === undefined || timer.ms === ms) { timers.delete(id); timer.fn(); return true; }
      }
      return false;
    },
  };
}
module.exports = { UUID4, sortedKeys, tick, waitFor, fakeClock };
