'use strict';
/* K3-15 T6 — S8 «Finanzas», the main page of an Abitobot. Design: design/isla-consola/02-visual-isla-y-estados.html,
   figura «Finanzas · la página del Abitobot» (header with back + name + handle, this month's balance, a six-month chart,
   the last movements in euros, three quick actions and the composer with the mention already in it).
   FRONTEND ONLY AND TESTS DATA ONLY (L7/L9): a visible «Datos de prueba» marker, no credential, no traffic, no host or
   daemon verb and no server needed to draw it. The real connection, the server response handling and the live proof stay
   with K3-13; wiring a rail click to this page is T5, so this check opens the page through ITS OWN public entry point
   (window.AbitoFinanzasPage.open()/close()) and never through a rail.
   Real DOM, real layout, real Chromium (test-node/island-geometry-harness.cjs): fetch is stubbed to record and reject and
   every host verb is recorded with its stack, so a page that called the host or the network fails this check.
   Run: node test-node/finanzas-page-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED finanzas-page-check: no playwright — NOT a pass'); process.exit(0); }

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('ok ' + name); }
  catch (err) { failures.push(name); console.error('FAIL ' + name + '\n     ' + String((err && err.message) || err).split('\n')[0]); }
}

/** The island, settled, with the two spies installed BEFORE its own scripts run (reload): nothing about the page can hide
 *  a host verb or a fetch behind its own wrapper. The harness's fake host stays the real host for the REST of the island. */
async function openIsland() {
  const r = await H.open({ sessions: [], quick: true });
  await r.page.addInitScript(() => {
    window.__finFetch = [];
    window.__finCalls = [];
    // the frontend never calls fetch at all: any call here is traffic this page must not make
    window.fetch = (...args) => {
      window.__finFetch.push({ url: String(args[0]), stack: String(new Error().stack) });
      return Promise.reject(new Error('fetch is not allowed on the Finanzas page'));
    };
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (core && !core.__finSpy) {
      const original = core.invoke;
      core.__finSpy = true;
      core.invoke = (cmd, args) => {
        window.__finCalls.push({ cmd: String(cmd), stack: String(new Error().stack) });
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

/** Everything the check reads, in one round trip: the page's own box and text, the island it grows, and the spies. */
const snapshot = page => page.evaluate(() => {
  const pageEl = document.getElementById('finanzas-page');
  const capsule = document.getElementById('capsule');
  const island = document.getElementById('island');
  const box = el => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height }; };
  const shown = el => !!el && (() => { const s = getComputedStyle(el), b = el.getBoundingClientRect();
    return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0 && b.width > 0 && b.height > 0; })();
  const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : null);
  const labelled = el => el ? (el.getAttribute('aria-label') || text(el)) : null;
  const out = {
    marker: (() => { const el = document.getElementById('finanzas-demo'); return el ? { shown: shown(el), text: text(el), tag: el.tagName, role: el.getAttribute('role') } : null; })(),
    balance: (() => { const el = document.getElementById('finanzas-balance');
      return el ? { shown: shown(el), label: text(document.getElementById('finanzas-balance-label')), value: text(document.getElementById('finanzas-balance-value')), note: text(document.getElementById('finanzas-balance-note')), h: box(el).h } : null; })(),
    chart: (() => { const el = document.getElementById('finanzas-chart');
      return el ? { shown: shown(el), role: el.getAttribute('role'), name: el.getAttribute('aria-label'), bars: [...el.querySelectorAll('i')].map(b => ({ h: getComputedStyle(b).height, bg: getComputedStyle(b).backgroundColor, current: b.hasAttribute('data-current') })), h: box(el).h } : null; })(),
    movements: (() => { const el = document.getElementById('finanzas-movements');
      return el ? { shown: shown(el), tag: el.tagName, role: el.getAttribute('role'), name: el.getAttribute('aria-label'),
        rows: [...el.children].map(li => ({ tag: li.tagName, name: text(li.querySelector('.fin-mov-name')), amount: text(li.querySelector('.fin-mov-amount')), dir: (li.querySelector('.fin-mov-amount') || li).getAttribute('data-dir'), colour: li.querySelector('.fin-mov-amount') ? getComputedStyle(li.querySelector('.fin-mov-amount')).color : null, h: li.getBoundingClientRect().height })) } : null; })(),
    quick: (() => { const el = document.getElementById('finanzas-quick');
      const note = document.getElementById('finanzas-quick-note');
      return el ? { shown: shown(el), role: el.getAttribute('role'), name: el.getAttribute('aria-label'),
        describedby: el.getAttribute('aria-describedby'),
        note: note ? { shown: shown(note), text: text(note), id: note.id } : null,
        buttons: [...el.querySelectorAll('button')].map(b => ({ id: b.id, text: text(b), name: labelled(b), h: b.getBoundingClientRect().height, after: getComputedStyle(b, '::after').bottom, disabled: b.disabled, ariaDisabled: b.getAttribute('aria-disabled'), colour: getComputedStyle(b).color, bg: getComputedStyle(b).backgroundColor, cursor: getComputedStyle(b).cursor })) } : null; })(),
    composer: (() => { const form = document.getElementById('finanzas-composer'), input = document.getElementById('finanzas-input'), send = document.getElementById('finanzas-send');
      if (!form || !input || !send) return null;
      const label = document.querySelector('label[for="finanzas-input"]');
      return { shown: shown(form), value: input.value, tag: input.tagName, label: label ? text(label) : null,
        send: { shown: shown(send), disabled: send.disabled, name: labelled(send), tag: send.tagName }, h: box(form).h }; })(),
    page: pageEl ? { shown: shown(pageEl), box: box(pageEl), display: getComputedStyle(pageEl).display, name: pageEl.getAttribute('aria-label'),
      labelledby: pageEl.getAttribute('aria-labelledby'), title: text(document.getElementById('finanzas-title')),
      handle: text(document.getElementById('finanzas-handle')),
      roles: [...pageEl.querySelectorAll('[role]')].map(e => e.getAttribute('role')),
      namelessButtons: [...pageEl.querySelectorAll('button')].filter(b => !(b.getAttribute('aria-label') || b.textContent.trim())).length } : null,
    open: capsule.dataset.finanzas === 'open',
    island: { ...box(island), attr: [...island.attributes].find(a => a.name === 'style') ? island.getAttribute('style') : '' },
    // R3-001: what the island itself says, and whether the notch content is hidden behind a page at all
    state: { phase: capsule.dataset.phase || null, view: capsule.dataset.view || null,
      nusa: (() => { const n = document.getElementById('nusa'); return n ? getComputedStyle(n).visibility : null; })(),
      hoy: (() => { const h = document.getElementById('hoy'); return h ? getComputedStyle(h).visibility : null; })() },
  };
  return out;
});

/** Text nodes and spoken attributes of the page only: the visible-name rule (bot is «Finanzas», never «Abito»). */
const spoken = page => page.evaluate(() => {
  const root = document.getElementById('finanzas-page');
  if (!root) return { texts: [], attrs: [] };
  const texts = [], attrs = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { const t = String(n.nodeValue || '').trim(); if (t) texts.push(t); }
  for (const el of root.querySelectorAll('*')) for (const a of ['aria-label', 'title', 'placeholder', 'alt', 'aria-description', 'aria-roledescription', 'value']) {
    const v = el.getAttribute(a); if (v) attrs.push(`${a}=${v}`);
  }
  return { texts, attrs };
});

/** The 12px floor: every element of the page that draws its own text. */
const floor = page => page.evaluate(() => {
  const root = document.getElementById('finanzas-page');
  if (!root) return [];
  const bad = [];
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const own = [...el.childNodes].some(n => n.nodeType === 3 && String(n.nodeValue || '').trim());
    if (!own || getComputedStyle(el).display === 'none') continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (!(size >= 12)) bad.push(`${el.tagName.toLowerCase()}${el.id ? '#' + el.id : '.' + el.className} ${size}px`);
  }
  return bad;
});

const activeId = page => page.evaluate(() => (document.activeElement && (document.activeElement.id || document.activeElement.tagName)) || null);

(async () => {
  const r = await openIsland();
  const page = r.page;
  try {
    let s = await snapshot(page);

    await check('S8: the page is not on screen until its own entry point opens it, and then it is the tallest canvas state (540)', async () => {
      assert.ok(s.page, '<section id="finanzas-page"> exists');
      assert.equal(s.page.shown, false, 'the page is closed by default');
      assert.equal(s.open, false, 'no data-finanzas on the capsule yet');
      assert.ok(await page.evaluate(() => typeof window.AbitoFinanzasPage === 'object' && window.AbitoFinanzasPage !== null), 'AbitoFinanzasPage is published');
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), true, 'open() reports that it opened');
      await page.waitForTimeout(400);
      s = await snapshot(page);
      assert.equal(s.open, true, 'one attribute is the whole state');
      assert.equal(s.page.shown, true, 'the page is painted');
      assert.equal(s.page.display, 'flex');
      // K3-15 T10b (S15): an Abitobot's own page is the canvas' tallest state — 504x540, not a 300px grow
      assert.equal(Math.round(s.island.h), 540, 'the page makes the island the tallest canvas state (540)');
      assert.equal(Math.round(s.island.w), 504, 'and keeps the canvas width');
      assert.equal(s.page.title, 'Finanzas', 'the page is named after the bot');
      assert.equal(s.page.handle, '@finanzas');
      assert.equal(s.page.labelledby, 'finanzas-title', 'the region is labelled by its title');
      assert.equal(await activeId(page), 'finanzas-back', 'opening moves the focus into the page');
    });

    await check('S8/L7: «Datos de prueba» is visible, and it is the page\'s own note — the demo never hides its data', async () => {
      assert.ok(s.marker, '#finanzas-demo exists');
      assert.equal(s.marker.shown, true, 'the marker is VISIBLE, not a title or a tooltip');
      assert.equal(s.marker.text, 'Datos de prueba', 'the exact words');
      assert.equal(await page.evaluate(() => {
        const head = document.getElementById('finanzas-head'), marker = document.getElementById('finanzas-demo');
        return !!head && !!marker && head.contains(marker);
      }), true, 'it sits in the page\'s own header, above the data it marks');
    });

    await check('S8: this month\'s balance carries the design\'s test values', async () => {
      assert.equal(s.balance.shown, true);
      assert.equal(s.balance.label, 'Este mes');
      assert.equal(s.balance.value, '€ 1.284,50');
      assert.match(s.balance.note, /−8,2 % contra octubre/, 'the delta of the board');
      assert.ok(s.balance.h > 0);
    });

    await check('S8/a11y: the six-month chart is a role="img" with a TEXT alternative that names every month and value', async () => {
      assert.equal(s.chart.shown, true);
      assert.equal(s.chart.role, 'img', 'one image with one name, not a pile of divs');
      assert.ok(s.chart.name && s.chart.name.length > 40, `the text alternative: ${s.chart.name}`);
      for (const part of ['últimos seis meses', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', '1.284,50'])
        assert.ok(s.chart.name.toLowerCase().includes(part.toLowerCase()), `the alternative says ${part}: ${s.chart.name}`);
      assert.equal(s.chart.bars.length, 6, 'six months');
      assert.equal(s.chart.bars.filter(b => b.current).length, 1, 'the month in course is marked once');
      assert.notEqual(s.chart.bars[0].bg, s.chart.bars.find(b => b.current).bg, 'the current bar is the --go one');
    });

    await check('S8: the last movements are three real rows with the board\'s names and amounts, income in --go', async () => {
      assert.equal(s.movements.shown, true);
      assert.equal(s.movements.tag, 'UL', 'a native list, not a role="list" hand-rolled over divs');
      assert.equal(s.movements.role, null, 'no ARIA role fights the native one');
      assert.equal(s.movements.name, 'Últimos movimientos', 'the list is named');
      assert.equal(s.movements.rows.length, 3);
      assert.deepEqual(s.movements.rows.map(x => [x.tag, x.name, x.amount]), [
        ['LI', 'Supermercado Día · 12 nov', '€ 42,30'],
        ['LI', 'Suscripción de música · 11 nov', '€ 4,20'],
        ['LI', 'Sueldo · 1 nov', '+ € 1.850,00'],
      ]);
      const salary = s.movements.rows[2];
      assert.equal(salary.dir, 'in');
      assert.equal(salary.colour, 'rgb(184, 255, 46)', '--go for money coming in');
      assert.notEqual(s.movements.rows[0].colour, salary.colour, 'a spend is not painted as income');
    });

    await check('S8/a11y: three quick actions are real 44px buttons with a spoken name, in a named group', async () => {
      assert.equal(s.quick.shown, true);
      assert.equal(s.quick.role, 'group');
      assert.equal(s.quick.name, 'Acciones rápidas');
      assert.deepEqual(s.quick.buttons.map(b => b.text), ['+ Gasto', 'Categorías', 'Exportar']);
      for (const b of s.quick.buttons) {
        assert.ok(b.h >= 44, `${b.text} hit target is 44px, got ${b.h}`);
        assert.equal(b.name, b.text, 'the visible words are the accessible name');
      }
    });

    await check('S8/a11y: every control of the page is the thing a click lands on (no overlay steals a hit target)', async () => {
      const hits = await page.evaluate(async () => {
        const out = [];
        for (const el of document.querySelectorAll('#finanzas-page button, #finanzas-page textarea')) {
          el.scrollIntoView({ block: 'nearest' });
          await new Promise(r => requestAnimationFrame(r));
          const b = el.getBoundingClientRect(), top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          out.push({ id: el.id, ok: !!top && (top === el || el.contains(top)), got: top ? (top.id || top.className || top.tagName) : null });
        }
        return out;
      });
      assert.deepEqual(hits.filter(h => !h.ok).map(h => h.id), [], `a click lands on the control: ${JSON.stringify(hits)}`);
      assert.ok(hits.some(h => h.id === 'finanzas-back'), 'the back button was tested');
      assert.equal(hits.filter(h => h.id.startsWith('finanzas-q')).length, 3, 'the three quick actions were tested');
    });

    await check('S8: the composer arrives with @finanzas already in it, and nothing can be sent from test data', async () => {
      assert.equal(s.composer.shown, true);
      assert.equal(s.composer.tag, 'TEXTAREA', 'a real field, keyboard reachable');
      assert.ok(s.composer.value.startsWith('@finanzas'), `prefilled with the mention: «${s.composer.value}»`);
      assert.equal(s.composer.label, 'Mensaje para Finanzas', 'the field is named');
      assert.equal(s.composer.send.tag, 'BUTTON');
      assert.equal(s.composer.send.disabled, true, 'no send while the page holds test data');
      assert.equal(s.composer.send.name, 'Enviar');
    });

    await check('S8/L7: the page makes NO host, daemon or network call — not to open, not to interact, not to close', async () => {
      const spies = await page.evaluate(() => ({ fetch: window.__finFetch, calls: window.__finCalls }));
      assert.deepEqual(spies.fetch, [], 'fetch was never called');
      const mine = spies.calls.filter(c => /finanzas-page\.js/.test(c.stack));
      assert.deepEqual(mine.map(c => c.cmd), [], `no host verb comes from the page: ${JSON.stringify(mine)}`);
      // and the source has no way to reach one: no bridge, no socket, no endpoint
      const src = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'finanzas-page.js'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(src, /__TAURI__|\binvoke\(|fetch\(|XMLHttpRequest|WebSocket|EventSource|\/api\/|https?:\/\//, 'no network or host surface in the page');
      assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, 'no markup sink: rows and bars are nodes');
    });

    await check('S8/a11y: Tab walks the page in order, and Escape closes it and gives the focus back', async () => {
      await page.evaluate(() => document.getElementById('open-settings').focus());
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.close()), true, 'close() reports that it closed');
      await page.waitForTimeout(300);
      let st = await snapshot(page);
      assert.equal(st.open, false);
      assert.equal(st.page.shown, false, 'the page is gone');
      assert.equal(await activeId(page), 'open-settings', 'the focus goes back where it came from');
      // open again from the keyboard-reachable entry, and walk the page
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), true);
      await page.waitForTimeout(300);
      assert.equal(await activeId(page), 'finanzas-back');
      const stops = [];
      for (let i = 0; i < 4; i += 1) { await page.keyboard.press('Tab'); stops.push(await activeId(page)); }
      assert.deepEqual(stops, ['finanzas-q1', 'finanzas-q2', 'finanzas-q3', 'finanzas-input'],
        'back → the three quick actions → the composer, the DOM order the human sees');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
      st = await snapshot(page);
      assert.equal(st.open, false, 'Escape closes the page');
      assert.equal(st.page.shown, false);
      // K3-15 T10b: closing gives back the canvas card (504x460), the one height every state shares now
      assert.equal(Math.round(st.island.h), 460, 'the island goes back to the canvas card');
      assert.equal(Math.round(st.island.w), 504, 'and to its canvas width');
      assert.equal(await activeId(page), 'open-settings', 'and the focus comes back');
    });

    await check('R3-001: leaving the expanded overview closes the page — folding the island leaves no stale page behind', async () => {
      await page.evaluate(() => document.getElementById('open-hoy').focus());
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), true);
      await page.waitForTimeout(200);
      // the host folds the island with its OWN verb (no page code involved): data-phase goes back to compact
      await page.evaluate(() => window.__islandSetState('compact'));
      await page.waitForTimeout(900);
      let st = await snapshot(page);
      assert.equal(st.state.phase, 'compact');
      assert.equal(st.open, false, 'the page does not outlive the box it was drawn in');
      assert.equal(st.page.shown, false);
      assert.notEqual(st.state.nusa, 'hidden', 'the island content is not hidden behind a closed page');
      assert.notEqual(Math.round(st.island.h), 300, 'and the island is not left grown');
      // back to the overview: the overview comes back, not the stale page
      await page.evaluate(() => window.__islandSetState('overview'));
      await page.waitForTimeout(1200);
      st = await snapshot(page);
      assert.deepEqual([st.state.phase, st.state.view], ['expanded', 'overview']);
      assert.equal(st.open, false, 'returning to the overview does not reopen it');
      assert.equal(st.page.shown, false, 'the overview is what the human sees');
      assert.notEqual(st.state.nusa, 'hidden', 'with its own content');
    });

    await check('R3-001: switching to the chat closes the page too, and coming back shows the overview', async () => {
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), true);
      await page.waitForTimeout(200);
      await page.evaluate(() => window.__islandSetView('chat', 720, 240));
      await page.waitForTimeout(900);
      let st = await snapshot(page);
      assert.equal(st.state.view, 'chat');
      assert.equal(st.open, false, 'another view is not the overview: the page closes');
      assert.equal(st.page.shown, false);
      assert.notEqual(st.state.nusa, 'hidden', 'and it hides nothing of the island');
      assert.notEqual(Math.round(st.island.h), 300);
      await page.evaluate(() => window.__islandSetView('overview', 720, 240));
      await page.waitForTimeout(900);
      st = await snapshot(page);
      assert.equal(st.state.view, 'overview');
      assert.equal(st.page.shown, false, 'the overview again, never the stale page');
    });

    await check('R3-001/CSS: a stale data-finanzas outside the overview hides nothing and draws nothing', async () => {
      const stale = () => page.evaluate(() => {
        document.getElementById('capsule').dataset.finanzas = 'open'; // forced by hand, as a crash or a hot reload would
        const pageEl = document.getElementById('finanzas-page'), nusa = document.getElementById('nusa'), hoy = document.getElementById('hoy');
        return { page: getComputedStyle(pageEl).display, nusa: getComputedStyle(nusa).visibility, hoy: getComputedStyle(hoy).visibility,
          island: document.getElementById('island').getBoundingClientRect().height };
      });
      // folded: nothing to draw, so the attribute hides nothing and grows nothing
      await page.evaluate(() => window.__islandSetState('compact'));
      await page.waitForTimeout(900);
      let s2 = await stale();
      assert.equal(s2.page, 'none', 'the folded island draws no page');
      assert.notEqual(s2.nusa, 'hidden', 'a stale attribute never hides the notch content');
      assert.notEqual(Math.round(s2.island), 300, 'a stale attribute never grows the island');
      // the chat view: the same rule, on the same condition as the page itself
      await page.evaluate(() => window.__islandSetState('overview'));
      await page.waitForTimeout(1200);
      await page.evaluate(() => window.__islandSetView('chat', 720, 240));
      await page.waitForTimeout(900);
      s2 = await stale();
      assert.equal(s2.page, 'none', 'the chat draws no page over itself');
      assert.notEqual(s2.nusa, 'hidden');
      assert.notEqual(Math.round(s2.island), 300);
      // back to a clean overview for the checks that follow
      await page.evaluate(() => { delete document.getElementById('capsule').dataset.finanzas; });
      await page.evaluate(() => window.__islandSetView('overview', 720, 240));
      await page.waitForTimeout(900);
    });

    await check('R2-002: open() says yes only where the page is really drawn — the stylesheet\'s own condition', async () => {
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), true, 'the expanded overview');
      await page.evaluate(() => window.AbitoFinanzasPage.close());
      await page.evaluate(() => window.__islandSetState('compact'));
      await page.waitForTimeout(900);
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), false, 'folded');
      assert.equal(await page.evaluate(() => document.getElementById('capsule').dataset.finanzas || null), null, 'and it left no flag behind');
      await page.evaluate(() => window.__islandSetState('overview'));
      await page.waitForTimeout(1200);
      await page.evaluate(() => window.__islandSetView('chat', 720, 240));
      await page.waitForTimeout(900);
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), false, 'the chat');
      // any other view the host may publish: the stylesheet draws the page in the overview ONLY, so open() has to agree
      await page.evaluate(() => { document.getElementById('capsule').dataset.view = 'settings'; });
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), false, 'a view that does not draw the page');
      await page.evaluate(() => window.__islandSetView('overview', 720, 240));
      await page.waitForTimeout(900);
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), true, 'the overview again');
      const st = await snapshot(page);
      assert.equal(st.page.shown, true, 'true means drawn');
    });

    await check('R2-001: the quick actions are honest placeholders — announced unavailable, inert, with the note that says why', async () => {
      s = await snapshot(page);
      assert.equal(s.quick.describedby, 'finanzas-quick-note', 'the group points at the note that explains them');
      assert.equal(s.quick.note.shown, true, 'the note is visible');
      assert.equal(s.quick.note.text, 'Disponible cuando Finanzas esté conectado', 'the only words added, exactly');
      for (const b of s.quick.buttons) {
        assert.equal(b.ariaDisabled, 'true', `${b.text} is announced as unavailable`);
        assert.equal(b.disabled, false, `${b.text} stays focusable (aria-disabled, never disabled)`);
        assert.equal(b.colour, 'rgba(255, 255, 255, 0.62)', `${b.text} wears the muted ink`);
        assert.equal(b.cursor, 'default', 'and never invites a click');
      }
      // nothing observable: a real click, Enter and Space change no state and call nobody
      // what a click on a placeholder could change: the page's own state and text, never the island's pointer-driven
      // attributes (a real click moves the mouse over the island, and the island's auto-close countdown reacts to that)
      const fingerprint = () => page.evaluate(() => ({
        finanzas: document.getElementById('capsule').dataset.finanzas || null,
        phase: document.getElementById('capsule').dataset.phase || null,
        view: document.getElementById('capsule').dataset.view || null,
        shown: getComputedStyle(document.getElementById('finanzas-page')).display,
        page: document.getElementById('finanzas-page').textContent,
        active: document.activeElement && document.activeElement.id,
        // only the page's own verbs count: the island's background ticker polls the host on its own schedule
        mine: window.__finCalls.filter(c => /finanzas-page\.js/.test(c.stack)).length, fetch: window.__finFetch.length,
      }));
      const before = await fingerprint();
      // a REAL trusted click at the control's own box, and the keyboard on the other two: Playwright's actionability wait
      // treats aria-disabled as actionable-false (that is the point of the attribute), so the click is forced here
      await page.click('#finanzas-q1', { force: true });
      await page.focus('#finanzas-q2');
      await page.keyboard.press('Enter');
      await page.focus('#finanzas-q3');
      await page.keyboard.press('Space');
      await page.waitForTimeout(300);
      const after = await fingerprint();
      assert.deepEqual({ ...after, active: undefined }, { ...before, active: undefined }, 'the page did not change');
      assert.equal(after.active, 'finanzas-q3', 'only the focus moved, where the human put it');
    });

    await check('S8 naming/A11y: the page speaks «Finanzas», never «Abito», and keeps a 12px text floor', async () => {
      assert.equal(await page.evaluate(() => window.AbitoFinanzasPage.open()), true);
      await page.waitForTimeout(300);
      const words = await spoken(page);
      const bad = [...words.texts, ...words.attrs].filter(t => /abito/i.test(t));
      assert.deepEqual(bad, [], 'visible name rule');
      assert.ok(words.texts.includes('Finanzas'), 'the bot is named Finanzas');
      assert.ok(words.texts.some(t => t === '@finanzas'), 'its handle is shown');
      s = await snapshot(page);
      assert.equal(s.page.namelessButtons, 0, 'every button of the page is named');
      for (const role of ['menu', 'menubar', 'listbox', 'tablist', 'grid', 'tree'])
        assert.ok(!s.page.roles.includes(role), `no hand-rolled ${role}: this page needs no composite widget`);
      assert.deepEqual(await floor(page), [], 'no text below 12px');
    });

    await check('S8/a11y: reduced motion is respected through the app\'s own switch (style.css keys it on html[data-motion])', async () => {
      const duration = () => page.evaluate(() => getComputedStyle(document.querySelector('#finanzas-quick button')).transitionDuration);
      assert.notEqual(await duration(), '0s', 'a transition exists to be switched off');
      // #304: the island's CSS never keys motion on the system media query (WebKit derives it from the OS); the switch is
      // html[data-motion], which the app publishes. chat-view-check pins the absence of the media query on the whole file.
      const css = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'style.css'), 'utf8');
      assert.doesNotMatch(css, /@media[^{]*prefers-reduced-motion/, 'no system media query in style.css');
      const head = css.indexOf('K3-15 T6 (S8)');
      assert.match(css.slice(head, css.indexOf('Visual correction V1 (TaskView', head)),
        /html\[data-motion="reduce"\] #capsule #finanzas-page \*[\s\S]{0,300}transition: none !important/, 'the page obeys the switch');
      // written and read in one round trip: no repaint in between can stand in for it
      const off = await page.evaluate(() => {
        document.documentElement.dataset.motion = 'reduce';
        return getComputedStyle(document.querySelector('#finanzas-quick button')).transitionDuration;
      });
      assert.equal(off, '0s', 'html[data-motion="reduce"]');
      const on = await page.evaluate(() => {
        delete document.documentElement.dataset.motion;
        return getComputedStyle(document.querySelector('#finanzas-quick button')).transitionDuration;
      });
      assert.notEqual(on, '0s', 'and it comes back');
    });

    await check('S8/style: the page\'s CSS uses tokens only — the island\'s own whites and the palette, no invented colour', async () => {
      const css = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'style.css'), 'utf8');
      const head = css.indexOf('K3-15 T6 (S8)');
      assert.ok(head > 0, 'the page\'s own delimited block is in style.css');
      const start = css.lastIndexOf('/*', head);
      const end = css.indexOf('Visual correction V1 (TaskView', start);
      assert.ok(end > start, 'the block is delimited: it ends where the V1 block begins (settings-view-check scopes everything after its own marker)');
      const block = css.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, ''); // comments are not rules
      assert.match(block, /#capsule\[data-finanzas="open"\]/, 'scoped to the capsule, like the rest of the island');
      // the closed set of the island's own picture: pure black/white and the translucent whites island-nusa.css already
      // uses for a surface that is black in BOTH themes. Anything else has to be a token.
      const allowed = new Set(['#000', '#fff', 'rgba(255,255,255,.04)', 'rgba(255,255,255,.06)', 'rgba(255,255,255,.08)',
        'rgba(255,255,255,.12)', 'rgba(255,255,255,.2)', 'rgba(255,255,255,.4)', 'rgba(255,255,255,.62)', 'rgba(255,255,255,.88)']);
      const colours = [...block.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g)].map(m => m[0].replace(/\s+/g, ''));
      for (const colour of colours) assert.ok(allowed.has(colour), `${colour} is neither one of the island's whites nor a token`);
      for (const token of ['var(--go)', 'var(--faint)', 'var(--fs-caption)', 'var(--fs-title)', 'var(--font)', 'var(--space-8)'])
        assert.ok(block.includes(token), `the block lives on the ramp: ${token}`);
      assert.doesNotMatch(block, /font-size:\s*\d/, 'no raw px font-size (the V1 block would fail too)');
      assert.doesNotMatch(block, /:root\b/, 'a new :root would move the palette the theme check pins');
      const lib = require('../packaging/lib.cjs');
      assert.ok(lib.FRONTEND_FILES.includes('finanzas-page.js'), 'the page ships');
    });
  } finally {
    await r.close();
  }
  console.log(`finanzas-page-check: ${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
})().catch(e => { console.error(e && e.stack || e); process.exit(1); });
