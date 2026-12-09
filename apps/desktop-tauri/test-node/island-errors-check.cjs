'use strict';
/* K3-15 T8 — S10 (human, 6-dic: «aqui que sea mas claro cual es el error»). The island's ONE engine/connection/account
   error surface is the chat's note (welcome-home, 16-nov, moved it there on purpose: the island draws no engine band).
   S10 asks that note for three things and this check measures all three in real Chromium:
     1. WHAT failed — the row's own word, in plain words;
     2. WHY — the cause the engine/Ajustes already state for that same connection state (never invented here), or one
        honest clause when the island really does not know;
     3. «Reintentar» IN PLACE, a real focusable button that sends EXACTLY the closed verb the connection already has
        (`agent_action {action:'refresh'}`, settings-view `retryPayload`) — once, with an honest in-flight state, a failure
        that keeps the error visible with the new cause, and a success that clears it.
   A state with no existing retry verb (the account gap: nothing to refresh) shows what + cause and NO button.
   Real DOM, real layout, real trusted clicks (test-node/island-geometry-harness.cjs). The page's own host is wrapped
   BEFORE its scripts run (a module that captured `invoke` would miss a wrapper installed later), so the refresh verb, its
   delay and its answer are the check's, and every refresh lands in the harness's own call log as well.
   Run: node test-node/island-errors-check.cjs */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-errors-check: no playwright — NOT a pass'); process.exit(0); }

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('ok ' + name); }
  catch (err) { failures.push(name); console.error('FAIL ' + name + '\n     ' + String((err && err.message) || err).split('\n')[0]); }
}

/** The island with `engine` ('down' | 'account' | null) and its chat open; `plan.answer` is what the connection answers
 *  to the closed `refresh`, `plan.delay` holds that answer while the in-flight state is measured. `window.__forceConn`
 *  (read on every ask) pins what the ticker's next frame answers, so a test can hold the note on one honest state. */
async function openIsland(engine, plan = {}) {
  const r = await H.open({ engine, chat: true });
  await r.page.addInitScript(p => {
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (!core) return;
    const original = core.invoke;
    window.__refresh = 0;
    core.invoke = async (cmd, args) => {
      const action = args && args.payload && args.payload.action;
      // a ticker that never answers cannot stand in for the engine while an answer is measured (`plan.stall`)
      if (window.__stallTicker && cmd === 'agent_action' && (action === 'view' || action === 'sessions_list')) return new Promise(() => {});
      if (cmd === 'agent_action' && action === 'refresh') {
        window.__refresh += 1;
        // a host that cannot be reached (`reject`), answers an OLD failure (`answer` + `pin: false`) or answers slowly (`delay`,
        // past several identical frames); `window.__plan` lets a check change the answer between two clicks of one island
        const q = window.__plan || p;
        if (q.delay) await new Promise(res => setTimeout(res, q.delay));
        if (q.stall) window.__stallTicker = true;
        if (q.reject && window.__allowRefresh !== true) throw new Error('no ipc');
        if (q.answer) {
          if (q.pin !== false) window.__forceConn = q.answer.connection;
          // the fake host's notice channel follows the engine (the harness models that with `connections`): an engine that
          // really came back is not a page whose snapshot still reports zero connections
          if (q.pin !== false && q.answer.connection === 'connected') window.__emit('desktop:state', { state: 'expanded', notices: [], card: null, request: null, revision: 7, motionOverride: false, unavailable: false, connections: 1 });
          return structuredClone(q.answer);
        }
        return original(cmd, args);
      }
      const answer = await original(cmd, args);
      if (cmd === 'agent_action' && (action === 'view' || action === 'sessions_list') && window.__forceConn) {
        return Object.assign({}, answer, { connection: window.__forceConn });
      }
      return answer;
    };
  }, plan);
  await r.page.reload();
  await r.page.waitForTimeout(600);
  await r.page.evaluate(() => window.__islandSetState('overview'));
  await r.page.waitForTimeout(300);
  await r.page.evaluate(() => window.__islandSetView('chat', 720, 240));
  await r.page.waitForTimeout(1700);
  return r;
}

/** Everything the check reads from the note, in one round trip. */
const note = page => page.evaluate(() => {
  const el = document.getElementById('chat-engine-note');
  if (!el) return null;
  const text = n => (n ? n.textContent.replace(/\s+/g, ' ').trim() : null);
  const shown = n => !!n && getComputedStyle(n).display !== 'none' && getComputedStyle(n).visibility !== 'hidden' && n.getBoundingClientRect().width > 0;
  const box = n => { const b = n.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
  const label = document.getElementById('chat-engine-note-label'), cause = document.getElementById('chat-engine-note-cause');
  const retry = document.getElementById('chat-engine-note-retry'), link = document.getElementById('chat-engine-note-btn');
  return {
    shown: shown(el), hidden: el.hidden, role: el.getAttribute('role'), box: box(el),
    label: text(label),
    cause: cause ? { text: text(cause), shown: shown(cause), font: parseFloat(getComputedStyle(cause).fontSize) } : null,
    retry: retry ? { shown: shown(retry), text: text(retry), name: retry.getAttribute('aria-label'), tag: retry.tagName,
      h: box(retry).h, disabled: retry.disabled, ariaDisabled: retry.getAttribute('aria-disabled'), busy: retry.getAttribute('aria-busy'),
      font: parseFloat(getComputedStyle(retry).fontSize), focused: document.activeElement === retry } : null,
    link: link ? { shown: shown(link), text: text(link), name: link.getAttribute('aria-label'), h: box(link).h, focused: document.activeElement === link } : null,
    // the visible-name rule (Koda, never «Abito») over the note's text AND its spoken attributes
    spoken: [text(el), ...[...el.querySelectorAll('*')].flatMap(n => ['aria-label', 'title'].map(a => n.getAttribute(a))).filter(Boolean)],
    refresh: window.__refresh || 0,
    // the frames the page asked the host for so far: how many identical snapshots really landed in a measured flight
    frames: (window.__allCalls || []).filter(c => c.cmd === 'agent_action' && c.payload && c.payload.action === 'view').length,
    // the harness's OWN log: the page really called the closed refresh verb, however many times
    calls: (window.__allCalls || []).filter(c => c.cmd === 'agent_action' && c.payload && c.payload.action === 'refresh').length,
    chat: (() => { const c = document.getElementById('chat'); return c ? box(c) : null; })(),
  };
});

/** The retry's centre, read fresh (a button whose word changed is a different box). */
const retryAt = page => page.evaluate(() => {
  const b = document.getElementById('chat-engine-note-retry');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, onTop: !!top && (top === b || b.contains(top)), got: top ? (top.id || top.className || top.tagName) : null };
});

(async () => {
  await check('engine down: the note says WHAT failed, WHY, and offers «Reintentar» in place', async () => {
    const r = await openIsland('down');
    try {
      const n = await note(r.page);
      assert.ok(n, 'the chat has the engine note');
      assert.equal(n.shown, true, 'the note is shown while the engine is down: ' + JSON.stringify(n));
      assert.equal(n.role, 'status', 'the note keeps its own role (no menu/list, no alert invented)');
      assert.match(n.label, /Sin motor/, 'WHAT failed, in the row\'s own word');
      assert.ok(n.cause && n.cause.shown, 'the cause line is drawn');
      assert.match(n.cause.text, /no encuentra el motor/i, 'the cause is the sentence Ajustes already owns: ' + n.cause.text);
      assert.ok(n.retry, 'the note has a retry control');
      assert.equal(n.retry.tag, 'BUTTON', 'a real, focusable button');
      assert.equal(n.retry.text, 'Reintentar');
      assert.equal(n.retry.shown, true);
      assert.ok(n.retry.name && n.retry.name.length > 3, 'the retry has an accessible name');
      assert.equal(n.retry.h >= 44, true, `the retry keeps the island's 44px target (${n.retry.h})`);
      assert.equal(n.retry.font >= 12 && n.cause.font >= 12, true, 'the 12px text floor');
      assert.equal(n.link.text, 'Revisar', 'the way into Ajustes stays next to it');
      assert.equal(n.spoken.filter(t => /abito/i.test(t)).length, 0, 'the note never names the old product: ' + JSON.stringify(n.spoken));
      assert.ok(n.box.l >= n.chat.l - 0.5 && n.box.r <= n.chat.r + 0.5, 'the note stays inside the chat column');
    } finally { await r.close(); }
  });

  await check('a real click sends the closed refresh ONCE, shows it is working, and cannot fire twice', async () => {
    const r = await openIsland('down', { delay: 700 });
    try {
      await r.page.waitForTimeout(500); // the movement guard has opened (nothing moved)
      const at = await retryAt(r.page);
      assert.ok(at && at.onTop, 'the retry is uncovered and clickable: ' + JSON.stringify(at));
      await r.page.mouse.click(at.x, at.y);
      await r.page.waitForTimeout(150);
      const flight = await note(r.page);
      assert.equal(flight.refresh, 1, 'the page sent the closed refresh exactly once: ' + flight.refresh);
      assert.equal(flight.retry.text, 'Reintentando…', 'the button says it is working');
      assert.equal(flight.retry.ariaDisabled, 'true', 'and is not offered again while it works');
      assert.equal(flight.retry.busy, 'true', 'an announced in-flight state');
      const again = await retryAt(r.page);
      await r.page.mouse.click(again.x, again.y); // the same click, while the first is still in flight
      await r.page.waitForTimeout(150);
      assert.equal((await note(r.page)).refresh, 1, 'a second click never double-fires the verb');
      await r.page.waitForTimeout(900); // the answer lands and comes back through the normal state update
      const after = await note(r.page);
      assert.equal(after.refresh, 1, 'still one verb for the whole flight');
      assert.equal(after.calls, 1, 'and the host received exactly one agent_action refresh: ' + after.calls);
      assert.equal(after.retry.text, 'Reintentar', 'the button returns to its word');
    } finally { await r.close(); }
  });

  await check('a refused retry keeps the error visible, with the NEW cause', async () => {
    const r = await openIsland('down', { answer: { connection: 'refused', accounts: [{ configured: true, local: false }] } });
    try {
      await r.page.waitForTimeout(500);
      const at = await retryAt(r.page);
      await r.page.mouse.click(at.x, at.y);
      await r.page.waitForFunction(() => (document.getElementById('chat-engine-note-label') || {}).textContent === 'Motor no responde', null, { timeout: 4000 })
        .catch(() => { throw new Error('the note kept the old word after the engine answered «refused»'); });
      const n = await note(r.page);
      assert.equal(n.shown, true, 'the error stays on screen');
      assert.equal(n.label, 'Motor no responde', 'WHAT failed, from the engine\'s own answer');
      assert.match(n.cause.text, /rechaz|no completó/i, 'the cause is the new one: ' + n.cause.text);
      assert.equal(n.retry.shown, true, 'and it can be retried again');
      assert.equal(n.retry.text, 'Reintentar');
      assert.equal(n.refresh, 1, 'the retry really happened once');
    } finally { await r.close(); }
  });

  await check('a retry that works clears the error', async () => {
    const r = await openIsland('down', { answer: { connection: 'connected', accounts: [{ configured: true, local: false }] } });
    try {
      await r.page.waitForTimeout(500);
      const at = await retryAt(r.page);
      await r.page.mouse.click(at.x, at.y);
      await r.page.waitForFunction(() => document.getElementById('chat-engine-note').hidden === true, null, { timeout: 4000 })
        .catch(() => { throw new Error('the note stayed on screen after the engine came back'); });
      const n = await note(r.page);
      assert.equal(n.shown, false, 'a healthy connection draws no error');
      assert.equal(n.refresh, 1, 'the retry that fixed it happened once');
    } finally { await r.close(); }
  });

  await check('a cause that changes under the keyboard does not steal the focus', async () => {
    const r = await openIsland('down');
    try {
      await r.page.waitForTimeout(400);
      await r.page.evaluate(() => document.getElementById('chat-engine-note-retry').focus());
      assert.equal((await note(r.page)).retry.focused, true, 'the retry takes the focus');
      await r.page.evaluate(() => document.dispatchEvent(new CustomEvent('abito:pi-state', { detail: { connection: 'lost', accounts: [{ configured: true, local: false }], sessions: 'ready' } })));
      await r.page.waitForTimeout(250);
      const n = await note(r.page);
      assert.equal(n.label, 'Motor caído', 'the note followed the new state: ' + n.label);
      assert.match(n.cause.text, /Se perdió la conexión/i, 'and says the new cause: ' + n.cause.text);
      assert.equal(n.retry.focused, true, 'the control that had the focus still has it (the note is repainted in place)');
    } finally { await r.close(); }
  });

  await check('a click that lands while the note just moved is swallowed, and honoured once it settles', async () => {
    const r = await openIsland('down');
    try {
      await r.page.waitForTimeout(500);
      // the note changes under the pointer: the island's own movement guard (island-nusa hoyGuardOpen) holds the click
      await r.page.evaluate(() => { window.__forceConn = 'lost'; document.dispatchEvent(new CustomEvent('abito:pi-state', { detail: { connection: 'lost', accounts: [{ configured: true, local: false }], sessions: 'ready' } })); });
      const moved = await retryAt(r.page);
      assert.ok(moved.onTop, 'the control is where it now is: ' + JSON.stringify(moved));
      await r.page.mouse.click(moved.x, moved.y);
      await r.page.waitForTimeout(150);
      assert.equal((await note(r.page)).calls, 0, 'a click inside the guard window reaches no host');
      await r.page.waitForTimeout(500); // still: the ticker also answers «lost», so the note does not move again
      const settled = await retryAt(r.page);
      await r.page.mouse.click(settled.x, settled.y);
      await r.page.waitForTimeout(200);
      assert.equal((await note(r.page)).calls, 1, 'once the note is still, the same click is honoured');
    } finally { await r.close(); }
  });

  await check('no account: what + cause are said, and no button claims a verb this state does not have', async () => {
    const r = await openIsland('account');
    try {
      const n = await note(r.page);
      assert.equal(n.shown, true, 'the note is shown: ' + JSON.stringify(n));
      assert.match(n.label, /Sin cuenta/, 'WHAT failed');
      assert.ok(n.cause && n.cause.shown && /cuenta configurada/i.test(n.cause.text), 'WHY, in one short clause: ' + (n.cause && n.cause.text));
      assert.equal(n.retry.shown, false, 'the account gap has no refresh verb, so no «Reintentar» is offered');
      assert.equal(n.link.text, 'Configurar', 'the way to fix it stays');
      assert.equal(n.link.h >= 44, true, 'and keeps the 44px target');
      assert.equal(n.spoken.filter(t => /abito/i.test(t)).length, 0, 'no old product name');
    } finally { await r.close(); }
  });

  await check('a healthy engine says nothing at all', async () => {
    const r = await openIsland(null);
    try {
      const n = await note(r.page);
      assert.ok(n, 'the note element stays in the page');
      assert.equal(n.shown, false, 'and is not drawn: ' + JSON.stringify(n));
    } finally { await r.close(); }
  });

  // ---- T8b (native review advisories) -------------------------------------------------------------------------------------
  // R4-001: the in-flight flag belongs to the REFRESH, not to the note, and every state the page accepts is versioned, so an
  // older answer can never overwrite a newer state and a state change can never re-arm the button mid-flight.
  await check('R4-001: a state landing mid-flight neither re-arms the button nor lets the older answer win', async () => {
    // the refresh holds an OLD failure for 900 ms; `pin: false` keeps the ticker on its own answer, so nothing here is the
    // page's bookkeeping standing in for the engine
    const r = await openIsland('down', { delay: 900, pin: false, answer: { connection: 'no_daemon', accounts: [] } });
    try {
      await r.page.waitForTimeout(500);
      const at = await retryAt(r.page);
      await r.page.mouse.click(at.x, at.y);
      await r.page.waitForTimeout(120);
      assert.equal((await note(r.page)).refresh, 1, 'one refresh on the wire');
      // the engine comes back (its own frame AND the notice channel the harness models with `connections`)…
      await r.page.evaluate(() => {
        document.dispatchEvent(new CustomEvent('abito:pi-state', { detail: { connection: 'connected', accounts: [{ configured: true, local: false }], sessions: 'ready' } }));
        window.__emit('desktop:state', { state: 'expanded', notices: [], card: null, request: null, revision: 9, motionOverride: false, unavailable: false, connections: 1 });
      });
      await r.page.waitForTimeout(90);
      assert.equal((await note(r.page)).shown, false, 'the healthy state clears the error while the answer is still in flight');
      // …and fails again before that answer lands
      await r.page.evaluate(() => { window.__forceConn = 'lost'; document.dispatchEvent(new CustomEvent('abito:pi-state', { detail: { connection: 'lost', accounts: [{ configured: true, local: false }], sessions: 'ready' } })); });
      await r.page.waitForTimeout(90);
      const back = await note(r.page);
      assert.equal(back.shown, true, 'the error is back');
      assert.equal(back.retry.ariaDisabled, 'true', 'the refresh already on the wire still owns the button');
      assert.equal(back.retry.text, 'Reintentando…', 'and the button says it is working');
      const again = await retryAt(r.page);
      await r.page.mouse.click(again.x, again.y);
      await r.page.waitForTimeout(150);
      assert.equal((await note(r.page)).refresh, 1, 'exactly one refresh for the whole flight');
      await r.page.waitForTimeout(1100); // the late answer of the FIRST refresh lands here
      const late = await note(r.page);
      assert.equal(late.refresh, 1, 'still one refresh');
      assert.equal(late.label, 'Motor caído', 'the newer state survives the superseded answer: ' + late.label);
      assert.match(late.cause.text, /Se perdió la conexión/i, 'and so does its cause: ' + late.cause.text);
    } finally { await r.close(); }
  });

  // R3-001: a failed retry's line is not erased by the periodic frame that reports the SAME unresolved failure.
  await check('R3-001: the failed line survives the same unresolved state and only a real change takes it away', async () => {
    const r = await openIsland('down', { reject: true });
    try {
      await r.page.waitForTimeout(500);
      const at = await retryAt(r.page);
      await r.page.mouse.click(at.x, at.y);
      await r.page.waitForFunction(() => /No se pudo reintentar/.test((document.getElementById('chat-engine-note-cause') || {}).textContent || ''), null, { timeout: 4000 })
        .catch(() => { throw new Error('a rejected retry did not state its failure'); });
      assert.equal((await note(r.page)).shown, true, 'the error is still on screen');
      await r.page.waitForTimeout(2600); // at least one periodic frame, reporting the SAME unresolved failure
      const kept = await note(r.page);
      assert.match(kept.cause.text, /No se pudo reintentar/, 'the periodic frame that says the same thing does not erase it: ' + kept.cause.text);
      // a state that really differs DOES take it away
      await r.page.evaluate(() => { window.__forceConn = 'lost'; document.dispatchEvent(new CustomEvent('abito:pi-state', { detail: { connection: 'lost', accounts: [{ configured: true, local: false }], sessions: 'ready' } })); });
      await r.page.waitForTimeout(250);
      const changed = await note(r.page);
      assert.equal(changed.label, 'Motor caído', 'the note followed the new state: ' + changed.label);
      assert.match(changed.cause.text, /Se perdió la conexión/i, 'and says the new cause: ' + changed.cause.text);
      assert.equal(/No se pudo reintentar/.test(changed.cause.text), false, 'a meaningful change clears the old failure line');
    } finally { await r.close(); }
  });

  await check('R3-001: a new retry clears the failed line and goes busy', async () => {
    const r = await openIsland('down', { reject: true, delay: 700 });
    try {
      await r.page.waitForTimeout(500);
      const at = await retryAt(r.page);
      await r.page.mouse.click(at.x, at.y);
      await r.page.waitForFunction(() => /No se pudo reintentar/.test((document.getElementById('chat-engine-note-cause') || {}).textContent || ''), null, { timeout: 4000 })
        .catch(() => { throw new Error('a rejected retry did not state its failure'); });
      await r.page.evaluate(() => { window.__allowRefresh = true; });
      await r.page.waitForTimeout(500); // the failure line changed the note: the island's own guard reopens
      const again = await retryAt(r.page);
      await r.page.mouse.click(again.x, again.y);
      await r.page.waitForTimeout(150);
      const busy = await note(r.page);
      assert.equal(busy.refresh, 2, 'the second click is a second, real retry: ' + busy.refresh);
      assert.equal(busy.retry.text, 'Reintentando…');
      assert.equal(busy.retry.ariaDisabled, 'true');
      assert.equal(/No se pudo reintentar/.test(busy.cause.text || ''), false, 'the older failure line is gone: ' + busy.cause.text);
      await r.page.waitForTimeout(900);
      assert.equal((await note(r.page)).retry.text, 'Reintentar', 'and the button comes back');
    } finally { await r.close(); }
  });

  // ---- T8b2: only a GENUINELY newer frame supersedes a refresh ----------------------------------------------------------
  // The ticker repeats the same snapshot every 2 s: a repeat is not news (it must not discard a slow answer), while a frame
  // that differs in what the note turns into WHY is a newer state.
  const causeOf = page => page.evaluate(() => (document.getElementById('chat-engine-note-cause') || {}).textContent || '');
  const clickRetry = async (page, settle = 500) => { await page.waitForTimeout(settle); const at = await retryAt(page); await page.mouse.click(at.x, at.y); };
  const until = (page, fn, why) => page.waitForFunction(fn, null, { timeout: 5000 }).catch(() => { throw new Error(why); });
  const frame = (page, extra) => page.evaluate(detail => document.dispatchEvent(new CustomEvent('abito:pi-state', { detail })), Object.assign({ connection: 'no_daemon', accounts: [{ configured: true, local: false }], sessions: 'ready' }, extra));

  await check('R4-002/R3-002: identical frames do not discard a slow answer (success and rejection)', async () => {
    for (const [what, plan, done] of [
      ['success', { answer: { connection: 'connected', accounts: [{ configured: true, local: false }] } }, () => document.getElementById('chat-engine-note').hidden === true],
      ['rejection', { reject: true }, () => /No se pudo reintentar/.test((document.getElementById('chat-engine-note-cause') || {}).textContent || '')],
    ]) {
      const r = await openIsland('down', Object.assign({ delay: 2600, stall: true }, plan));
      try {
        const before = (await note(r.page)).frames;
        await clickRetry(r.page);
        await r.page.waitForTimeout(2100); // identical frames land while the answer is still on the wire
        const flight = await note(r.page);
        assert.ok(flight.frames > before, `the premise: identical frames landed in flight (${flight.frames} vs ${before})`);
        await until(r.page, done, `the slow ${what} was discarded`);
        assert.equal((await note(r.page)).refresh, 1, 'one refresh, applied and not double-fired');
      } finally { await r.close(); }
    }
  });

  await check('R2-002: a frame that differs only in the error code or the countdown is a real change', async () => {
    // today's producer sends connection + accounts + sessions; a frame carrying the engine's error code or its countdown must
    // count, because those are exactly what the note turns into WHY
    const r = await openIsland('down', { reject: true, stall: true });
    try {
      await clickRetry(r.page);
      await until(r.page, () => /No se pudo reintentar/.test((document.getElementById('chat-engine-note-cause') || {}).textContent || ''), 'a rejected retry did not state its failure');
      await frame(r.page, { last_error: { code: 'bundled_runtime_invalid', n: 1 } }); // only the error code differs
      await r.page.waitForTimeout(250);
      assert.doesNotMatch(await causeOf(r.page), /No se pudo reintentar/, 'an error code alone clears the failed line');
      // …and a countdown-only frame supersedes an answer already on the wire
      await r.page.evaluate(() => { window.__plan = { answer: { connection: 'lost', accounts: [{ configured: true, local: false }] }, delay: 600, pin: false }; });
      await clickRetry(r.page, 450);
      await frame(r.page, { last_error: { code: 'bundled_runtime_invalid', n: 1 }, retry_in: 9 });
      await r.page.waitForTimeout(900);
      const late = await note(r.page);
      assert.equal(late.refresh, 2, 'the second click is a second, real refresh');
      assert.equal(late.label, 'Instalación dañada', 'the countdown-only frame superseded the older answer: ' + late.label);
    } finally { await r.close(); }
  });

  if (failures.length) { console.error(`island-errors-check: ${passed} ok, ${failures.length} failed`); process.exit(1); }
  console.log(`island-errors-check: ok (${passed} checks)`);
})().catch(e => { console.error('FAIL', e && e.message); process.exit(1); });
