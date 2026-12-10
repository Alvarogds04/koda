'use strict';
/* K3-15 T1 (S1 · S3 · S11 · S13) + T5a (human 10-dic): the island's two rails and the fold to Koda, driven through the PUBLIC UI — real keys
   and real clicks in a real Chromium on the real index.html + css + scripts — and never through internal storage: the
   state is read from #capsule's data-* attributes and from the controls' a11y attributes, so every assertion here is
   something a person or a screen reader would notice on the screen.
   S1  the canvas' three columns (Abitobots 72|200 · centro 360 · cola 72|200) with two minimizable rails; keys `[` (left) `]` (right) `\` (fold to Koda).
       L19: the REST card is 504x460 with BOTH rails at their 72 minimum, so `min` is the state a fresh island is in and `open` is 200.
   S3  the counter rides the icon's top-right corner and nothing is drawn at 0, while the accessible name keeps the
       number (the 24px discs keep the recorded decision: count in the accessible name, no badge on the disc)
   S11 no decorative copy: the new controls are icon + accessible name only
   S13 nothing lost: the island's own keys still win (question/approval), and a key is never swallowed while typing,
       while untrusted or outside the idle expanded overview.
   Run: node test-node/island-rails-check.cjs */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-rails-check: playwright is not installed here (no real layout engine) — NOT a pass'); process.exit(0); }

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`  ok ${name}`); };
const attr = (page, name) => page.evaluate(n => document.getElementById('capsule').getAttribute(`data-${n}`), name);
const css = (page, sel, prop) => page.evaluate(([s, p]) => { const el = document.querySelector(s); return el ? getComputedStyle(el).getPropertyValue(p) : null; }, [sel, prop]);
const box = async (r, sel) => (await r.measure(sel))[0] || null;
const press = async (page, key) => { await page.keyboard.press(key); await page.waitForTimeout(320); };
const realClick = async (r, sel) => { const b = await box(r, sel); assert.ok(b && b.shown, `${sel} is on screen`); await r.page.mouse.click(b.left + b.w / 2, b.top + b.h / 2); await r.page.waitForTimeout(320); };
// a TRUSTED key must never be swallowed while a card, the chat or a take-over owns the island: the last document listener
// (registered after every island script) records whether the key's default survived, and the host's own log says what was called.
const watchKeys = page => page.evaluate(() => {
  window.__lastKey = null;
  document.addEventListener('keydown', e => { window.__lastKey = { key: e.key, prevented: e.defaultPrevented }; });
});
const foldNotOurs = async (page, why) => {
  await watchKeys(page);
  await page.keyboard.press('\\');
  await page.waitForTimeout(350);
  const k = await page.evaluate(() => window.__lastKey);
  const calls = await page.evaluate(() => (window.__desktopCalls || []).map(c => c && c.action));
  assert.equal(k && k.prevented, false, `${why}: the fold key is left to the screen that owns it (no preventDefault)`);
  assert.ok(!calls.includes('close'), `${why}: the host close verb is never called`);
  assert.equal(await attr(page, 'fold'), 'off', `${why}: the island stays expanded`);
};

(async () => {
  // ── S1: the two rails and the fold control are real, named buttons inside the island ─────────────────────────────────
  {
    const r = await H.open({});
    const page = r.page;
    try {
      await test('S1: the left rail, the right rail and the fold are buttons inside the island, each with its accessible name', async () => {
        const island = await box(r, '#island');
        for (const [sel, label] of [['#rail-left', 'Ampliar Minikodas'], ['#rail-right', 'Ampliar la cola'], ['#rail-fold', 'Minimizar todo a Koda']]) {
          const b = await box(r, sel);
          assert.ok(b && b.shown, `${sel} is on screen`);
          // the rails carry their counter in the accessible name (S3), so the design's words are the name's beginning
          assert.match(await page.getAttribute(sel, 'aria-label'), new RegExp(`^${label}( · \\d+ (activa|activas|espera|esperan))?$`), `${sel} says «${label}»`);
          // L19: a fresh island is the canvas' rest card, i.e. both rails already at their 72 minimum (the fold is not folded)
          assert.equal(await page.getAttribute(sel, 'aria-expanded'), sel === '#rail-fold' ? 'true' : 'false', `${sel} starts at its state`);
          assert.ok(b.left >= island.left && b.right <= island.right && b.top >= island.top && b.bottom <= island.bottom, `${sel} sits inside the island`);
          // S11: no decorative copy — the only text a rail control can hold is the counter itself
          const copy = await page.evaluate(id => [...document.getElementById(id).childNodes].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(''), sel.slice(1));
          assert.equal(copy, '', `${sel} carries no decorative copy (S11)`);
        }
        assert.equal(await page.getAttribute('#rail-left', 'aria-controls'), 'abitobots-rail', 'the left rail names the column it folds');
        assert.equal(await page.getAttribute('#rail-right', 'aria-controls'), 'queue-rail', 'the right rail names the queue column it folds');
      });

      await test('S1: the rails never cover another control (arrows, clock, pager)', async () => {
        const over = (a, b) => !!a && !!b && Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
        const rails = [await box(r, '#rail-left'), await box(r, '#rail-right'), await box(r, '#rail-fold')].filter(b => b && b.shown);
        const others = [];
        for (const sel of ['#nusa-next', '#nusa-prev', '#nusa-head', '#nusa-tab-inicio', '#nusa-tab-agentes', '#nusa-tab-avisos']) { const b = await box(r, sel); if (b && b.shown && b.w >= 4) others.push({ sel, ...b }); }
        for (const rail of rails) for (const o of others) assert.ok(!over(rail, o), `${o.sel} is covered by ${rail.id}`);
      });

      // ── S1: the keys ────────────────────────────────────────────────────────────────────────────────────────────────
      await test('S1: `[` opens the left rail to the canvas\' 200 and back: the state lives on the island root, the control says so', async () => {
        assert.equal(await attr(page, 'left'), 'min', 'the left rail starts at its minimum');
        await press(page, '[');
        assert.equal(await attr(page, 'left'), 'open', '`[` opened the left rail');
        assert.equal(await page.getAttribute('#rail-left', 'aria-expanded'), 'true');
        assert.match(await page.getAttribute('#rail-left', 'aria-label'), /^Minimizar Minikodas( · \d+ activas?)?$/, 'the toggle now offers to minimize');
      });
      await test('S1: the left rail column really is the canvas track — 72 at rest, 200 open, and the card grows with it', async () => {
        assert.equal(await css(page, '#capsule', '--rail-left'), '200px', 'the open track is the canvas\' own 200');
        assert.equal(Math.round((await box(r, '#island')).w), 632, '504 + the 128 the left rail opened');
        assert.notEqual(await css(page, '#abitobots-list', 'display'), 'none', 'the bots are still listed at 200');
        await press(page, '[');
        assert.equal(await attr(page, 'left'), 'min', '`[` closes it again');
        assert.match(await page.getAttribute('#rail-left', 'aria-label'), /^Ampliar Minikodas( · \d+ activas?)?$/);
        assert.equal(await page.getAttribute('#rail-left', 'aria-expanded'), 'false');
        assert.equal(await css(page, '#capsule', '--rail-left'), '72px', 'the track is the canvas\' 72 minimum');
        assert.equal(Math.round((await box(r, '#island')).w), 504, 'and the card is the rest canvas again');
        assert.notEqual(await css(page, '#abitobots-list', 'display'), 'none', 'the bots stay listed at the minimum too (S3: icon + label)');
      });
      await test('S1: `]` opens the right rail (the queue column) to 200 and back', async () => {
        assert.equal(await attr(page, 'right'), 'min');
        await press(page, ']');
        assert.equal(await attr(page, 'right'), 'open', '`]` opened the right rail');
        assert.equal(await page.getAttribute('#rail-right', 'aria-expanded'), 'true');
        assert.equal(await page.getAttribute('#rail-right', 'aria-label'), 'Minimizar la cola');
        assert.equal(await css(page, '#capsule', '--rail-right'), '200px', 'the queue track is the canvas\' 200');
        assert.equal(Math.round((await box(r, '#island')).w), 632, 'one rail open is 632');
        await press(page, ']');
        assert.equal(await attr(page, 'right'), 'min', '`]` closes it again');
        assert.equal(await page.getAttribute('#rail-right', 'aria-label'), 'Ampliar la cola');
        assert.equal(await css(page, '#capsule', '--rail-right'), '72px');
        assert.equal(Math.round((await box(r, '#island')).w), 504, 'and the rest canvas again');
      });
      await test('S1: the two buttons do exactly what the two keys do (a real click, not a script)', async () => {
        await realClick(r, '#rail-left');
        assert.equal(await attr(page, 'left'), 'open');
        assert.equal(await page.getAttribute('#rail-left', 'aria-expanded'), 'true');
        await realClick(r, '#rail-right');
        assert.equal(await attr(page, 'right'), 'open');
        assert.equal(Math.round((await box(r, '#island')).w), 760, 'both rails open is the canvas\' 760');
        await realClick(r, '#rail-left');
        await realClick(r, '#rail-right');
        assert.equal(await attr(page, 'left'), 'min');
        assert.equal(await attr(page, 'right'), 'min');
        assert.equal(Math.round((await box(r, '#island')).w), 504);
      });

      // ── S3: the counter rides the icon's top-right corner, hidden at 0 ─────────────────────────────────────────────
      await test('S3: a badge is drawn only when there is something to count, and the accessible name keeps the number', async () => {
        // the harness runs one session: the status column counts «1 activa», nothing waits yet
        const active = await box(r, '#rail-left-badge');
        assert.ok(active && active.shown, 'the left rail shows its pending counter');
        assert.equal((await page.textContent('#rail-left-badge')).trim(), '1', 'the badge says how many');
        assert.match(await page.getAttribute('#rail-left', 'aria-label'), /1 activa/, 'the count is in the accessible name too');
        const b = await box(r, '#rail-left-badge'), icon = await box(r, '#rail-left .ico');
        assert.ok(b.left >= icon.left + icon.w / 2, 'the badge sits on the icon\'s top-right corner');
        assert.ok(b.top <= icon.top + icon.h / 2, 'above the icon\'s middle');
        assert.equal(await page.getAttribute('#rail-left-badge', 'aria-hidden'), 'true', 'the badge is a picture of the count, not a second reading');
        // nothing waits: the right rail must draw NOTHING at 0 (hidden, not a «0»)
        const none = await box(r, '#rail-right-badge');
        assert.ok(!none || !none.shown, 'nothing waiting: no badge is drawn');
        assert.equal(await page.getAttribute('#rail-right-badge', 'hidden'), '', 'the badge is hidden at 0');
        assert.equal(await page.getAttribute('#rail-right', 'aria-label'), 'Ampliar la cola', 'and the name carries no «0»');
        const font = await css(page, '#rail-right-badge', 'font-variant-numeric');
        assert.equal(font, 'tabular-nums', 'digits do not dance while the count changes');
      });

      // ── S13: a key is never swallowed outside its own state ────────────────────────────────────────────────────────
      await test('S13: an untrusted key changes nothing and is not swallowed', async () => {
        const prevented = await page.evaluate(() => {
          const ev = new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true });
          document.body.dispatchEvent(ev);
          return ev.defaultPrevented;
        });
        assert.equal(prevented, false, 'a script\'s key is never prevented');
        assert.equal(await attr(page, 'left'), 'min', 'and changes no rail');
      });
    } finally { await r.close(); }
  }

  // ── S13: the fold to Koda, and back ────────────────────────────────────────────────────────────────────────────────
  {
    const r = await H.open({ closeFolds: true });
    const page = r.page;
    try {
      await test('S1/S13: `\\` folds the island to Koda through the host\'s own verb, and `\\` brings it back', async () => {
        assert.equal(await attr(page, 'fold'), 'off', 'the island starts unfolded');
        await press(page, '\\');
        await page.waitForFunction(() => document.getElementById('capsule').dataset.phase === 'compact', null, { timeout: 15000 });
        assert.equal(await attr(page, 'fold'), 'on', 'the state says the island is folded to Koda');
        assert.equal(await page.getAttribute('#rail-fold', 'aria-expanded'), 'false');
        const folds = await page.evaluate(() => (window.__desktopCalls || []).map(c => c && c.action));
        assert.ok(folds.includes('close'), 'the fold is the host\'s own close, not a page invention');
        const rails = await box(r, '#island-rails');
        assert.ok(!rails || !rails.shown, 'the rails own no room on the folded disc');
        await press(page, '\\');
        await page.waitForFunction(() => document.getElementById('capsule').dataset.phase === 'expanded', null, { timeout: 15000 });
        assert.equal(await attr(page, 'fold'), 'off', 'the island is back');
        assert.equal(await page.getAttribute('#rail-fold', 'aria-expanded'), 'true');
        const calls = await page.evaluate(() => (window.__desktopCalls || []).map(c => c && c.action));
        assert.ok(calls.includes('expand'), 'and it comes back through the host\'s own expand');
      });
      await test('S1: the fold button does the same as the key, and the state survives it', async () => {
        assert.equal(await page.getAttribute('#rail-fold', 'aria-label'), 'Minimizar todo a Koda');
        await realClick(r, '#rail-fold');
        await page.waitForFunction(() => document.getElementById('capsule').dataset.phase === 'compact', null, { timeout: 15000 });
        assert.equal(await attr(page, 'fold'), 'on');
        assert.equal(await page.getAttribute('#rail-fold', 'aria-label'), 'Desplegar la isla desde Koda', 'the same control offers to bring it back');
      });
    } finally { await r.close(); }
  }

  // ── S13: typing, and the island's own keys still win ──────────────────────────────────────────────────────────────
  {
    const r = await H.open({ question: 'approvalPi' });
    const page = r.page;
    try {
      await test('S13: with a permission on screen the rails are gone and their keys are not swallowed', async () => {
        const rails = await box(r, '#island-rails');
        assert.ok(!rails || !rails.shown, 'no rail strip over a take-over card');
        const prevented = await page.evaluate(() => {
          const ev = new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true });
          document.body.dispatchEvent(ev);
          return ev.defaultPrevented;
        });
        assert.equal(prevented, false, 'the rail key is left to the card');
        assert.equal(await attr(page, 'left'), 'min', 'and no rail moves');
      });
      await test('S13: `\\` over a permission card is NOT ours either (no close, no preventDefault)', async () => {
        await foldNotOurs(page, 'permission');
      });
      await test('S13: Y still approves exactly as before (the question keys keep precedence)', async () => {
        await page.keyboard.press('y');
        await page.waitForTimeout(600);
        assert.equal(await page.evaluate(() => window.__answered === true), true, 'the approval reached the host');
      });
    } finally { await r.close(); }
  }
  {
    const r = await H.open({ chat: true });
    const page = r.page;
    try {
      await test('S13: a key typed into the chat field is a character, never a rail command', async () => {
        await page.click('#chat-input');
        await press(page, '[');
        await press(page, ']');
        await press(page, '\\');
        assert.equal(await page.inputValue('#chat-input'), '[]\\', 'the three keys landed in the field');
        assert.equal(await attr(page, 'left'), 'min', 'no rail moved');
        assert.equal(await attr(page, 'right'), 'min', 'no rail moved');
        assert.equal(await attr(page, 'fold'), 'off', 'nothing folded');
      });
      await test('S13: `\\` in the chat view (not typing) is NOT ours: the chat does not lose its fold key to the rails', async () => {
        await page.evaluate(() => document.activeElement && document.activeElement.blur());
        await page.mouse.click(10, 330); // a point outside the island: no text field has the focus any more
        await foldNotOurs(page, 'chat view');
      });
    } finally { await r.close(); }
  }

  // ── S13: `\` is a rail key only where the rails own the island ───────────────────────────────────────────────────
  {
    const r = await H.open({ question: 'plain' });
    const page = r.page;
    try {
      await test('S13: `\\` over a question is NOT ours (no close, no preventDefault)', async () => {
        assert.equal(await attr(page, 'question'), 'pending', 'a question waits');
        await foldNotOurs(page, 'question');
      });
    } finally { await r.close(); }
  }
  {
    const r = await H.open({ finishedCard: 'pi' });
    const page = r.page;
    try {
      await test('S13: `\\` over a take-over («Terminó») is NOT ours (no close, no preventDefault)', async () => {
        assert.equal(await attr(page, 'takeover'), 'finished', 'a take-over owns the island');
        await foldNotOurs(page, 'take-over');
      });
    } finally { await r.close(); }
  }

  // ── S3: the pager counters (Hoy) are badges too, and 0 draws nothing ──────────────────────────────────────────────
  {
    const today = new Date().toISOString();
    const r = await H.open({ hoyTab: true, hoy: [{ id: 'r1', kind: 'result', text: 'Resumen del día listo', createdAt: today, minikoda: 'finanzas' }], hoyWait: 900 });
    const page = r.page;
    try {
      await test('S3: a Hoy pager counter is a badge, and the tab at 0 draws nothing while its name keeps the 0', async () => {
        assert.equal(await attr(page, 'hoy'), 'open', 'Hoy is open');
        const one = await box(r, '#hoy-tab-resultados .hoy-n');
        assert.ok(one && one.shown, 'the tab with one result shows its badge');
        assert.equal((await page.textContent('#hoy-tab-resultados .hoy-n')).trim(), '1');
        assert.match(await page.getAttribute('#hoy-tab-resultados', 'aria-label'), /1 resultado/, 'the name carries the count');
        const zero = await box(r, '#hoy-tab-propuestas .hoy-n');
        assert.ok(!zero || !zero.shown, 'the tab with nothing in it draws no «0» badge');
        assert.equal(await page.getAttribute('#hoy-tab-propuestas', 'aria-label'), 'Propuestas, 0 esperan tu sí', 'and its name still says 0');
        const font = await css(page, '#hoy-tab-resultados .hoy-n', 'font-variant-numeric');
        assert.equal(font, 'tabular-nums');
      });
    } finally { await r.close(); }
  }

  console.log(`island-rails-check: ${passed} passed`);
})().catch(e => { console.error('FAIL', e && e.message ? e.message : e); process.exit(1); });
