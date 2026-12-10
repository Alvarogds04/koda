'use strict';
/* K3-15 T7 — S9 · S10 · S11 · S4 · S13: «Hoy» as the island's NEWS + RESULTS feed. Design:
   design/isla-consola/03-visual-hoy-y-preguntas.html, figuras «Hoy · noticias y resultados», «Hoy · errores» y «Hoy · vacío».
   S9 (human, 6-dic): «me gustaría más que la pantalla hoy sea de noticias y resultados», «¿cómo se muestra los errores?».
   FRONTEND ONLY AND TEST DATA ONLY (ODD L7/L9): while the page has no day the feed is drawn from the model's ONE closed
   test-data set (island-nusa.js HOY_DEMO) with the visible «Datos de prueba» pill; no credential, no traffic, no host or
   daemon verb and no server are needed to draw it. The real connection, the server response handling and the live proof
   stay with K3-14. Every legacy Hoy feature (the daemon's own day, the tablist, Aprobar / Rechazar on a pending proposal,
   the refusal words, the grown box, the empty day) is pinned by island-hoy-visual-check.cjs and hoy-view-check.cjs; this
   check pins what T7 adds.
   Real DOM, real layout, real Chromium (island-geometry-harness.cjs): fetch is stubbed to record and reject and every host
   verb is counted, so a page that called the network or invented a host call fails here.
   Run: node test-node/hoy-feed-check.cjs */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED hoy-feed-check: no playwright — NOT a pass'); process.exit(0); }

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('ok ' + name); }
  catch (err) { failures.push(name); console.error('FAIL ' + name + '\n     ' + String((err && err.message) || err).split('\n')[0]); }
}

/** The island with the two spies installed BEFORE its own scripts run (reload), so nothing can hide behind a wrapper. */
async function openIsland(scenario = {}) {
  const r = await H.open({ sessions: [], quick: true, ...scenario });
  await r.page.addInitScript(() => {
    window.__feedFetch = [];
    window.__feedCalls = [];
    window.fetch = (...args) => { window.__feedFetch.push(String(args[0])); return Promise.reject(new Error('fetch is not allowed on the Hoy feed')); };
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (core && !core.__feedSpy) {
      const original = core.invoke;
      core.__feedSpy = true;
      core.invoke = (cmd, args) => {
        const a = args && args.payload && args.payload.action;
        window.__feedCalls.push({ cmd: String(cmd), action: a ? String(a) : null });
        return original(cmd, args);
      };
    }
  });
  await r.page.reload();
  await r.page.waitForTimeout(700);
  await r.page.evaluate(() => window.__islandSetState('overview'));
  await r.page.waitForTimeout(1600);
  return r;
}

/** The real door: the header's Hoy disc, a trusted click, exactly as a human opens it. */
async function openHoy(page) {
  await page.waitForFunction(() => document.getElementById('capsule').dataset.phase === 'expanded', null, { timeout: 15000 });
  await page.waitForTimeout(200);
  await page.click('#open-hoy');
  await page.waitForTimeout(700);
}

/** Everything this check reads, in one round trip and from the rendered page only. */
const snapshot = page => page.evaluate(() => {
  const box = el => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height }; };
  const shown = el => !!el && (() => { const s = getComputedStyle(el), b = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0 && b.width > 0 && b.height > 0; })();
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const cs = (el, p) => getComputedStyle(el, p || null);
  const face = el => { const a = cs(el, '::after'); const own = a.content === 'none' || a.content === 'normal' || /^rgba?\(0, 0, 0, 0\)$/.test(a.backgroundColor);
    const s = own ? cs(el) : a; return { bg: s.backgroundColor, radius: parseFloat(a.borderTopLeftRadius), h: own ? box(el).h : parseFloat(a.height), text: s.color }; };
  const row = li => ({
    tag: li.tagName, kind: li.dataset.kind, state: li.dataset.state, demo: li.dataset.demo === 'true', id: li.dataset.id,
    title: text(li.querySelector('.hoy-tt')), sub: text(li.querySelector('.hoy-sub')), cause: text(li.querySelector('.hoy-cause')),
    sentence: text(li.querySelector('.hoy-state')),
    metric: [...li.querySelectorAll('.hoy-metric > *')].map(text), aria: li.getAttribute('aria-label'), h: box(li).h, top: box(li).top,
    pair: [...li.querySelectorAll('.hoy-acts .hoy-btn')].map(b => ({ tag: b.tagName, type: b.type, text: text(b), name: b.getAttribute('aria-label'),
      ks: b.getAttribute('aria-keyshortcuts'), disabled: b.disabled, ...box(b), face: face(b) })),
    fix: [...li.querySelectorAll('.hoy-fix .hoy-fix-btn')].map(b => ({ tag: b.tagName, type: b.type, text: text(b), name: b.getAttribute('aria-label'),
      disabled: b.disabled, ariaDisabled: b.getAttribute('aria-disabled'), describedby: b.getAttribute('aria-describedby'), ...box(b) })),
    wrong: [...li.querySelectorAll('[role]')].map(el => el.getAttribute('role')),
  });
  const list = sel => { const ul = document.querySelector(sel); return ul ? { tag: ul.tagName, role: ul.getAttribute('role'), name: ul.getAttribute('aria-label'),
    top: box(ul).top, scrollTop: ul.scrollTop, // K3-15 T5a: a row's SLOT is its offset inside this list's own content, scroll discounted
    kids: [...ul.children].map(c => c.tagName), rows: [...ul.children].filter(c => c.classList.contains('hoy-row')).map(row) } : null; };
  const capsule = document.getElementById('capsule'), island = document.getElementById('island'), hoy = document.getElementById('hoy');
  const tabs = [...document.querySelectorAll('#hoy-tabs [role="tab"]')].map(t => ({ id: t.id, tab: t.dataset.tab, selected: t.getAttribute('aria-selected'),
    tabindex: t.getAttribute('tabindex'), name: t.getAttribute('aria-label'), text: text(t), badge: t.querySelector('.hoy-n') ? { text: text(t.querySelector('.hoy-n')), hidden: t.querySelector('.hoy-n').hidden } : null,
    controls: t.getAttribute('aria-controls'), ...box(t), reach: (() => { const r = box(t), top = document.elementFromPoint(r.left + r.w / 2, r.top + r.h / 2);
      return !!top && (top === t || t.contains(top)); })() }));
  const probe = prop => { const p = document.createElement('span'); p.style.cssText = `position:absolute;left:-99px;background:${prop}`; document.body.append(p); const v = cs(p).backgroundColor; p.remove(); return v; };
  const sec = document.getElementById('hoy-secondary');
  const note = document.getElementById('hoy-fix-note');
  return {
    shown: shown(hoy), island: box(island), capsule: { hoy: capsule.dataset.hoy || null, phase: capsule.dataset.phase || null, view: capsule.dataset.view || null },
    marker: (() => { const el = document.getElementById('hoy-demo'); return el ? { shown: shown(el), text: text(el), role: el.getAttribute('role'), tag: el.tagName } : null; })(),
    summary: text(document.getElementById('hoy-summary')), problem: (() => { const el = document.getElementById('hoy-problem'); return el && !el.hidden ? text(el) : null; })(),
    tabs, tablist: (() => { const el = document.getElementById('hoy-tabs'); return { role: el ? el.getAttribute('role') : null, name: el ? el.getAttribute('aria-label') : null }; })(),
    panel: (() => { const el = document.getElementById('hoy-panel'); return { role: el ? el.getAttribute('role') : null, labelledby: el ? el.getAttribute('aria-labelledby') : null }; })(),
    feed: list('#hoy-list'),
    secondary: sec ? { shown: shown(sec), title: text(document.getElementById('hoy-secondary-title')), labelledby: sec.getAttribute('aria-labelledby'),
      props: list('#hoy-props') } : null,
    empty: (() => { const el = document.getElementById('hoy-empty'); return el && !el.hidden ? text(el) : null; })(),
    note: note ? { shown: shown(note), text: text(note), id: note.id } : null,
    live: text(document.getElementById('hoy-live')),
    tokens: { go: probe('var(--go)'), red: probe('var(--red-11)') },
    calls: (window.__feedCalls || []).slice(), fetch: (window.__feedFetch || []).slice(),
  };
});

const activeTab = page => page.evaluate(() => { const a = document.activeElement; return a ? (a.id || a.tagName) : null; });

/** Text nodes and spoken attributes of Hoy only: the visible-name rule (the product is «Koda», never the old name). */
const spoken = page => page.evaluate(() => {
  const root = document.getElementById('hoy');
  if (!root) return { texts: [], attrs: [] };
  const texts = [], attrs = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { const t = String(n.nodeValue || '').trim(); if (t) texts.push(t); }
  for (const el of root.querySelectorAll('*')) for (const a of ['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'aria-roledescription', 'value']) {
    const v = el.getAttribute(a); if (v) attrs.push(`${a}=${v}`);
  }
  return { texts, attrs };
});

/** The 12px text floor on everything Hoy draws with text of its own (the pager badge is a badge, like the island's own). */
const floor = page => page.evaluate(() => {
  const root = document.getElementById('hoy');
  if (!root) return [];
  const bad = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    if (el.classList.contains('hoy-n')) continue;            // a counter badge, not a sentence
    const own = [...el.childNodes].some(n => n.nodeType === 3 && String(n.nodeValue || '').trim());
    if (!own || getComputedStyle(el).display === 'none') continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (!(size >= 12)) bad.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : '.' + el.className} ${size}px`);
  }
  return bad;
});

const kindCount = (rows, kind) => rows.filter(r => r.kind === kind).length;

(async () => {
  // ── 1 · the demo feed: no server, marked, and it IS news + results ──────────────────────────────────────────────────────
  {
    const r = await openIsland();                              // no `hoy` in the scenario: no day at all
    const page = r.page;
    try {
      await openHoy(page);
      let s = await snapshot(page);

      await check('S9/L7: with no day the Hoy feed is drawn from the closed test set, under a VISIBLE «Datos de prueba» pill', async () => {
        assert.equal(s.capsule.hoy, 'open', 'Hoy is open');
        assert.ok(s.shown, 'the Hoy panel is drawn');
        // K3-15 T10b (S15): Hoy rides the canvas — the card is 504x460 like every other state, no 300 growth any more
        assert.equal(Math.round(s.island.h), 460, 'and it rides the canvas card (460), not a 300 grow');
        assert.ok(s.marker, '#hoy-demo exists');
        assert.equal(s.marker.shown, true, 'the marker is VISIBLE, not a title or a tooltip');
        assert.equal(s.marker.text, 'Datos de prueba', 'the exact words');
        assert.equal(s.marker.role, 'note', 'and it is a note, so it is announced with what it marks');
        assert.equal(await page.evaluate(() => document.getElementById('hoy').contains(document.getElementById('hoy-demo'))), true, 'inside Hoy, above the data it marks');
        const rows = s.feed.rows;
        assert.ok(rows.length >= 3, `the feed is not blank with no server (${rows.length} rows)`);
        assert.ok(rows.every(x => x.demo), 'every row of the set says it is test data (data-demo)');
        assert.ok(rows.every(x => /^demo-/.test(x.id)), 'and carries the set\'s own id space');
      });

      await check('S9: Hoy opens on the feed (Resultados) — news + results — and the proposals that wait ride below it', async () => {
        assert.equal(s.tablist.role, 'tablist', 'the filter is a real tablist');
        assert.ok(s.tablist.name, `and it is named (${s.tablist.name})`);
        assert.equal(s.panel.role, 'tabpanel', 'over a real tabpanel');
        assert.equal(s.panel.labelledby, 'hoy-tab-resultados', 'named by the tab that shows it');
        assert.equal(s.tabs.find(t => t.selected === 'true').tab, 'resultados', 'the feed is the landing tab');
        assert.equal(s.tabs.filter(t => t.selected === 'true').length, 1, 'one tab selected');
        assert.equal(s.tabs.filter(t => t.tabindex === '0').length, 1, 'roving focus: one tab is reachable with Tab');
        for (const t of s.tabs) assert.ok(t.reach, `the tab «${t.text}» receives its own click`);
        assert.equal(s.feed.tag, 'UL', 'a native list');
        assert.equal(s.feed.role, null, 'no ARIA role fights the native one');
        assert.deepEqual([...new Set(s.feed.kids)], ['LI'], 'and every child is a real list item');
        assert.equal(s.feed.rows.length, 3, 'the three news + results of the set');
        assert.equal(kindCount(s.feed.rows, 'result'), 3);
        const titles = s.feed.rows.map(x => x.title);
        assert.deepEqual(titles, ['NVDA +4 % hoy', 'llegó el PDF de Marta', '14 pruebas pasaron'], `the headlines of the board: ${JSON.stringify(titles)}`);
        assert.ok(s.feed.rows.every(x => x.sub), 'each row says where it came from');
        assert.deepEqual(s.feed.rows[0].metric, ['184 $', '+4 %'], 'and the figures of the board, as text');
        assert.equal(s.feed.rows[0].pair.length, 0, 'a result never offers a decision');
        // the secondary section: the proposals that wait, under the feed
        assert.ok(s.secondary && s.secondary.shown, 'the proposals that wait are shown below the feed');
        assert.equal(s.secondary.labelledby, 'hoy-secondary-title');
        assert.equal(s.secondary.props.tag, 'UL', 'a native list too');
        assert.deepEqual([...new Set(s.secondary.props.kids)], ['LI'], 'with real list items');
        assert.equal(s.secondary.props.rows.length, 1, 'one proposal waits in the set');
        assert.match(s.secondary.title, /^Propuestas/, `its own section heading: ${s.secondary.title}`);
        assert.equal(s.secondary.props.rows[0].pair.length, 2, 'and it offers the pair');
      });

      await check('S4: the Aprobar / Rechazar pair is the island\'s own idiom — deny LEFT in --red-11, allow RIGHT in --go, compact, 44px hit', async () => {
        const [row] = s.secondary.props.rows;
        const [deny, allow] = row.pair;
        assert.ok(deny && allow, 'both controls are drawn');
        for (const b of [deny, allow]) {
          assert.equal(b.tag, 'BUTTON', 'a real <button>');
          assert.equal(b.type, 'button', 'never a submit');
          assert.ok(b.h >= 43.5, `the 44px hit area the island gives what is pressed (${b.h})`);
          assert.ok(b.face.h <= 40, `a compact face (${b.face.h})`);
          assert.ok(b.w >= b.face.h * 2, 'a row, never a square');
          assert.ok(b.face.radius >= 14 && b.face.radius <= 16, `the board's 14..16 radius (${b.face.radius})`);
          assert.equal(b.face.text, 'rgb(0, 0, 0)', 'dark ink on the role face');
        }
        assert.ok(deny.right <= allow.left + 0.5, `deny on the LEFT, allow on the RIGHT (${deny.left}..${deny.right} vs ${allow.left}..${allow.right})`);
        assert.equal(deny.face.bg, s.tokens.red, 'the deny face is --red-11, the app token');
        assert.equal(allow.face.bg, s.tokens.go, 'the allow face is --go');
        assert.match(deny.text, /Rechazar/, deny.text);
        assert.match(allow.text, /Aprobar/, allow.text);
        assert.ok(!deny.ks && !allow.ks, 'no key shortcut is claimed: the island\'s Y / N decide the permission card, never a Hoy row');
      });

      await check('S9/L7: a demo decision acts on the fixture IN PLACE, says it is test data, and sends nothing to the host', async () => {
        const before = s.calls.filter(c => /^hoy_(approve|reject)$/.test(c.action || '')).length;
        const was = s.secondary.props.rows[0], wasList = s.secondary.props;
        // K3-15 T5a (measured 10-dic): the section is 224 wide in the canvas, so its row (95 or 111 tall — the pair has its own 44px line
        // under the text) is TALLER than the 187 px list that scrolls it, and the click itself scrolls the list to reach the button
        // (scrollTop 0 → 23 measured): a PAGE coordinate cannot be the «slot» any more. The slot is the row's offset inside the list's own
        // content — where it sits once the scroll is discounted — and that is exactly what R1-001 pins: nothing slides under the button
        // that was just pressed.
        const slot = (l, r) => Math.round((r.top - l.top + l.scrollTop) * 10) / 10;
        await page.locator('#hoy-props .hoy-row .hoy-approve').click();
        await page.waitForTimeout(300);
        s = await snapshot(page);
        // R1-001: the row it decided keeps its SLOT in the section, with its own test word, so nothing slides under the button
        // that was just pressed; its home list is still its own tab.
        assert.equal(s.secondary.shown, true, 'the decided test row keeps its slot in the section');
        const kept = s.secondary.props.rows.find(r => r.state === 'approved');
        assert.ok(kept, 'with its decided state, in place');
        assert.equal(kept.pair.length, 0, 'and nothing more to press');
        assert.match(kept.sentence, /datos de prueba/, `and it still says it is test data (${kept.sentence})`);
        assert.equal(slot(s.secondary.props, kept), slot(wasList, was), `it did not move a pixel in its list (${slot(wasList, was)} → ${slot(s.secondary.props, kept)})`);
        assert.match(s.live, /datos de prueba/i, `the change is announced as test data (${s.live})`);
        assert.ok(!/se ejecutó/.test(s.live), 'nothing claims a real run');
        assert.equal(s.calls.filter(c => /^hoy_(approve|reject)$/.test(c.action || '')).length, before, 'no decision verb left the page (the demo decides nothing in the daemon)');
        assert.deepEqual(s.fetch, [], 'and no network call was made');
        // and the vote is remembered for the visit, without a host round trip, in the day's own list
        await page.click('#hoy-tab-propuestas');
        await page.waitForTimeout(200);
        const props = (await snapshot(page)).feed.rows;
        assert.equal(props.length, 1);
        assert.equal(props[0].state, 'approved', 'the Propuestas tab shows the same recorded test decision');
        assert.equal(props[0].pair.length, 0, 'and nothing more to press');
        assert.match(props[0].sentence, /datos de prueba/, `the decided row still says it is test data (${props[0].sentence})`);
      });
    } finally { await r.close(); }
  }

  // ── 2 · the Errores filter: what failed, the cause, and the two honest actions ──────────────────────────────────────────
  {
    const r = await openIsland();
    const page = r.page;
    try {
      await openHoy(page);
      await page.click('#hoy-tab-errores');
      await page.waitForTimeout(250);
      const s = await snapshot(page);

      await check('S9/S10: the Errores filter says WHAT FAILED and THE CAUSE on its own line, one <li> per error', async () => {
        assert.equal(s.tabs.find(t => t.selected === 'true').tab, 'errores', 'the filter selected Errores');
        assert.equal(s.panel.labelledby, 'hoy-tab-errores', 'the panel follows the selected filter');
        assert.deepEqual([...new Set(s.feed.kids)], ['LI'], 'real list items');
        assert.equal(s.feed.rows.length, 3, 'the three errors of the set');
        assert.equal(kindCount(s.feed.rows, 'error'), 3);
        for (const row of s.feed.rows) {
          assert.ok(row.title && row.cause, `«${row.title}» carries what failed and its cause`);
          assert.notEqual(row.title, row.cause, 'and they are two different sentences');
          assert.ok(row.aria.includes(row.cause), 'the cause is in the row\'s spoken name');
          assert.equal(row.pair.length, 0, 'an error is never approved');
        }
        const first = s.feed.rows[0];
        assert.match(first.title, /no pudo correr las pruebas/, first.title);
        assert.match(first.cause, /^Falta DATABASE_URL en el \.env del proyecto\.$/, first.cause);
      });

      await check('S9/S10: each error offers «Reintentar» and «Ver en la terminal», aria-disabled, with the exact honest note', async () => {
        for (const row of s.feed.rows) {
          assert.equal(row.fix.length, 2, `«${row.title}» offers exactly two actions`);
          const [retry, terminal] = row.fix;
          assert.equal(retry.text, 'Reintentar');
          assert.equal(terminal.text, 'Ver en la terminal');
          for (const b of [retry, terminal]) {
            assert.equal(b.tag, 'BUTTON');
            assert.equal(b.type, 'button', 'type=button: it never submits anything');
            assert.equal(b.ariaDisabled, 'true', 'aria-disabled, so it stays focusable and is still announced');
            assert.equal(b.disabled, false, 'and it is never a dead <button disabled> the keyboard cannot reach');
            assert.equal(b.describedby, 'hoy-fix-note', 'the honest reason is attached to the control');
            assert.ok(b.h >= 43.5, `44px hit area (${b.h})`);
            assert.ok(b.name || b.text, 'and it is named');
          }
        }
        assert.ok(s.note && s.note.shown, 'the note is visible, once, under the errors');
        assert.equal(s.note.text, 'Disponible cuando Hoy esté conectado', 'the exact words');
        assert.equal(s.note.id, 'hoy-fix-note');
      });

      await check('S9: the inert actions stay honest — a click sends no host verb and claims nothing', async () => {
        const before = (await snapshot(page)).calls.filter(c => /^hoy_(approve|reject|retry)$/.test(c.action || '')).length;
        // Playwright's actionability treats aria-disabled as not-enabled (which is the honest state); `force` still sends a
        // REAL, trusted mouse click at the control's own box, which is what this check needs to prove.
        await page.locator('#hoy-list .hoy-row .hoy-fix-btn').first().click({ force: true });
        await page.waitForTimeout(250);
        const after = await snapshot(page);
        assert.equal(after.calls.filter(c => /^hoy_(approve|reject|retry)$/.test(c.action || '')).length, before, 'no retry verb was invented');
        assert.deepEqual(after.fetch, [], 'and no traffic was made');
        assert.equal(after.feed.rows.length, 3, 'the row is still there, with its cause');
      });

      await check('S9/S11: the filter is a tablist with roving focus and ArrowLeft / ArrowRight / Home / End', async () => {
        await page.focus('#hoy-tab-errores');
        assert.equal(await activeTab(page), 'hoy-tab-errores');
        await page.keyboard.press('ArrowLeft');
        await page.waitForTimeout(150);
        let m = await snapshot(page);
        assert.equal(m.tabs.find(t => t.selected === 'true').tab, 'resultados', 'ArrowLeft moves the selection');
        assert.equal(await activeTab(page), 'hoy-tab-resultados', 'and the focus with it');
        await page.keyboard.press('Home');
        await page.waitForTimeout(150);
        m = await snapshot(page);
        assert.equal(m.tabs.find(t => t.selected === 'true').tab, 'propuestas', 'Home goes to the first filter');
        await page.keyboard.press('End');
        await page.waitForTimeout(150);
        m = await snapshot(page);
        assert.equal(m.tabs.find(t => t.selected === 'true').tab, 'errores', 'End goes to the last');
        assert.equal(m.tabs.filter(t => t.tabindex === '0').length, 1, 'one tab stop, always');
        assert.equal(m.tabs.find(t => t.tabindex === '0').tab, 'errores');
      });
    } finally { await r.close(); }
  }

  // ── 3 · the real day keeps Hoy: no marker, and every filter has its empty state ──────────────────────────────────────────
  {
    const A = '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6b';
    const at = hhmm => { const d = new Date(); const [h, m] = hhmm.split(':').map(Number); d.setHours(h, m, 0, 0); return d.toISOString(); };
    const r = await openIsland({ hoy: [{ id: A, minikoda: 'valmar', kind: 'result', status: 'approved', text: 'Ve margen en bonos CER.', createdAt: at('09:30') }] });
    const page = r.page;
    try {
      await openHoy(page);
      let s = await snapshot(page);

      await check('S9/L7: a REAL day is never mixed with the test set — no marker, the daemon\'s own rows', async () => {
        assert.ok(s.shown, 'Hoy is open');
        assert.equal(s.marker.shown, false, 'the marker is hidden: nothing on screen is test data');
        assert.equal(s.feed.rows.length, 1, 'exactly the daemon\'s own day');
        assert.equal(s.feed.rows[0].demo, false, 'and no row pretends to be test data');
        assert.equal(s.feed.rows[0].kind, 'result');
        assert.equal(s.secondary.shown, false, 'no proposal waits: no section');
      });

      await check('S9: each filter has its own empty state, in plain words', async () => {
        await page.click('#hoy-tab-errores');
        await page.waitForTimeout(200);
        s = await snapshot(page);
        assert.equal(s.feed.rows.length, 0);
        assert.equal(s.empty, 'Ningún aviso: todo salió bien.', s.empty);
        assert.equal(s.note.shown, false, 'and the retry note is not claimed where there is nothing to retry');
        await page.click('#hoy-tab-propuestas');
        await page.waitForTimeout(200);
        s = await snapshot(page);
        assert.equal(s.empty, 'Nada espera tu sí.', s.empty);
      });
    } finally { await r.close(); }
  }

  // ── 4 · naming, floor, and the closed colour set of the stylesheet that draws it ─────────────────────────────────────────
  {
    const r = await openIsland();
    const page = r.page;
    try {
      await openHoy(page);

      await check('S11/naming: Hoy speaks «Datos de prueba» and its own words — no old product name anywhere', async () => {
        const words = await spoken(page);
        const bad = [...words.texts, ...words.attrs].filter(t => /abito/i.test(t));
        assert.deepEqual(bad, [], 'visible name rule');
        assert.ok(words.texts.includes('Datos de prueba'), 'the marker is real text, not a picture');
        assert.deepEqual(await floor(page), [], 'no text below 12px');
      });

      await check('L7: the demo makes no traffic at all — the feed is drawn from the model, not from a request', async () => {
        const base = await snapshot(page);
        const verbs = list => new Set(list.calls.map(c => `${c.cmd}:${c.action || ''}`));
        const before = verbs(base);
        assert.deepEqual(base.fetch, [], 'not one fetch call');
        // the demo is the closed set, so using it must add NOTHING to what the page already asks the host: no new command,
        // no new action, no deciding verb. (The legacy Hoy read and the island's own ticker polls are not this story\'s.)
        await page.locator('#hoy-props .hoy-row .hoy-approve').click({ force: true });
        await page.waitForTimeout(200);
        await page.click('#hoy-tab-errores');
        await page.waitForTimeout(200);
        await page.locator('#hoy-list .hoy-row .hoy-fix-btn').first().click({ force: true });
        await page.waitForTimeout(200);
        const after = await snapshot(page);
        const fresh = [...verbs(after)].filter(v => !before.has(v));
        assert.deepEqual(fresh, [], `the demo interactions invented host calls: ${JSON.stringify(fresh)}`);
        assert.deepEqual(after.fetch, [], 'and still not one fetch call');
        for (const v of ['hoy_approve', 'hoy_reject', 'hoy_retry']) assert.ok(![...verbs(after)].some(x => x.endsWith(`:${v}`)), `the demo never decides in the daemon (${v})`);
      });
    } finally { await r.close(); }
  }

  console.log(`hoy-feed-check: ${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
