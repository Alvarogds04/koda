'use strict';
/* K3-15 T2 (S12, human verbatim: «verifica bien en koda que no quede ninguna funcionalidad que siempre se este usando el koda actual con
   sus gif y todo ello de manera eficiente»). ONE driver per window for every Koda sprite the app paints (the island's character, its
   compact disc and the question toast; the Ajustes sidebar Koda; the desktop window), so the three of them can never drift apart again:
   · a ~90 ms timer, never a 60 Hz requestAnimationFrame — the sheets play at 6-12 fps, so a 60 Hz loop repainted the same cell 5-10 times;
   · nothing at all while the document is hidden, and a real resume on `visibilitychange`;
   · under reduced motion a still frame on a ~500 ms timer: no animation (frame 0, so nothing is written), but the brain keeps running,
     because a pointer/keyboard poke or the composer focus is an input no attribute carries;
   · the placement is CACHED: paint() receives `{ fresh: true }` only when the layout may have changed (window resize, one of the island's
     data-* attributes, a ResizeObserver on the boxes the sprite sits in, or one slower refresh every ~0.9 s) and measures the DOM only then.
     A steady tick therefore costs no getComputedStyle and no getBoundingClientRect.
   The driver owns the clock only: the brain (koda-logic.js) and the sheets (koda-catalog.js) stay exactly as they are. */
(function () {
  if (window.KodaDriver) return;
  const doc = document;
  const INTERVAL_MS = 90;   // ~11 Hz: enough for a 12 fps sequence, and 5x cheaper than a 60 Hz rAF loop
  const STILL_INTERVAL_MS = 500; // reduced motion: no animation, but the brain still runs — pointer/keyboard pokes and the composer
                                 // focus are inputs no attribute carries, so a timer-less still frame would leave the sprite stale
  const PLACE_EVERY = 10;   // bounded slower cadence: at least one placement refresh every ~0.9 s, even with no event at all
  // Every state koda-skin.js reads through the DOM. Its OWN writes (data-koda-anim, data-koda, data-koda-slot, data-anim) are absent on
  // purpose: an observer that re-measured on its own paint would measure on every tick again.
  const ATTRS = ['data-phase', 'data-view', 'data-notice-view', 'data-severity', 'data-card', 'data-takeover', 'data-question', 'data-hoy',
    'data-compact-disc', 'data-tab', 'data-apps', 'data-tone', 'data-motion'];
  const query = () => (window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null);

  function create(opts) {
    const paint = typeof opts === 'function' ? opts : (opts && opts.paint);
    const watch = (opts && opts.watch) || [];
    if (typeof paint !== 'function') throw new TypeError('KodaDriver.create needs a paint() function');
    const mq = query();                                  // one MediaQueryList, not one per tick
    const reducedNow = () => (doc.documentElement && doc.documentElement.dataset.motion === 'reduce') || !!(mq && mq.matches);
    const stats = { ticks: 0, paints: 0, places: 0 };
    let timer = 0, timerMs = 0, ticks = 0, pending = true;

    function flush() {
      const fresh = pending || ticks % PLACE_EVERY === 0;
      pending = false;
      stats.paints += 1;
      if (fresh) { stats.places += 1; watchBoxes(); }
      try { paint({ fresh }); } catch (e) { if (!flush.warned) { flush.warned = true; console.warn('[koda-driver]', e && e.message); } }
    }
    function tick() {
      ticks += 1; stats.ticks += 1;
      flush();                                            // under reduced motion paint() shows frame 0: the same cell, so nothing is written
    }
    // One timer, two cadences: the animation needs ~11 Hz, a still frame only needs to re-evaluate the brain (it writes only on a change).
    function start() {
      if (document.hidden) return;
      const ms = reducedNow() ? STILL_INTERVAL_MS : INTERVAL_MS;
      if (timer && timerMs === ms) return;
      if (timer) clearInterval(timer);
      timerMs = ms; timer = setInterval(tick, ms);
    }
    function stop() { if (timer) { clearInterval(timer); timer = 0; } timerMs = 0; }
    // The loop is (re)started here too, so turning reduced motion off resumes the animation without a reload.
    function invalidate() {
      pending = true;
      if (document.hidden) return;                        // nothing runs hidden: becoming visible re-measures
      flush();                                            // one measure + paint on the event itself, never one per tick
      start();
    }

    const RO = typeof ResizeObserver === 'function' ? ResizeObserver : null;
    const observed = new Set();
    const ro = RO ? new RO(invalidate) : null;
    // The boxes Koda is placed against. A box that becomes display:none reports a 0x0 size, so this also covers the visibility flips
    // (the engine band appearing, the chat body folding) without watching `class` and re-measuring on every restyle.
    function watchBoxes() {
      if (!ro) return;
      for (const id of watch) {
        const el = doc.getElementById(id);
        if (el && !observed.has(el)) { observed.add(el); ro.observe(el); }
      }
    }

    const MO = typeof MutationObserver === 'function' ? MutationObserver : null;
    if (MO && doc.documentElement) new MO(invalidate).observe(doc.documentElement, { subtree: true, attributes: true, attributeFilter: ATTRS });
    if (doc.addEventListener) doc.addEventListener('visibilitychange', () => { if (document.hidden) stop(); else invalidate(); });
    if (window.addEventListener) window.addEventListener('resize', invalidate);
    if (mq && mq.addEventListener) mq.addEventListener('change', invalidate);

    flush();                                              // one synchronous frame: the sprite exists before the first tick
    start();
    return { invalidate, start, stop, stats, intervalMs: INTERVAL_MS };
  }

  window.KodaDriver = { create, INTERVAL_MS, PLACE_EVERY, ATTRS };
})();
