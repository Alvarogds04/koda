'use strict';
/* K2-13 T6b-1 «Hoy»: the REAL island, in the real frontend, in headless Chromium (design/k2-13-minikodas/
   02-hoy-todo-en-la-isla.html, the human's choice L38). What this check can see and the pure tests cannot: the notch really
   grows to 300 with the Hoy panel inside it, nothing overlaps Koda's column, Aprobar / Rechazar are really reachable with a
   click and really 24 high, an empty day really gives the room back, and the page really reports the grown box to the host
   (without that report the lower half of Hoy would take no clicks at all).
   Screenshots: $HOY_SHOT_DIR (default /tmp). Playwright is a dev tool of this machine: when it is absent the check SKIPS
   loudly, never green. Run: node test-node/island-hoy-visual-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-hoy-visual-check: no playwright — NOT a pass'); process.exit(0); }
const SHOTS = process.env.HOY_SHOT_DIR || '/tmp';
fs.mkdirSync(SHOTS, { recursive: true });

const A = '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6b';
const B = '11111111-2222-4333-8444-555555555555';
const C = '99999999-8888-4777-8666-555555555555';
const D = '12121212-3434-4565-8787-909090909090';
const E = 'abababab-cdcd-4efe-8a8a-b0b0b0b0b0b0';
const at = hhmm => { const d = new Date(); const [h, m] = hhmm.split(':').map(Number); d.setHours(h, m, 0, 0); return d.toISOString(); };

const DAY = [
  { id: A, minikoda: 'valmar', kind: 'proposal', status: 'pending', action: 'buy', target: '10 CEDEARs de YPF',
    text: 'el balance sale el jueves y el precio está 8 % abajo', createdAt: at('09:12') },
  { id: B, minikoda: 'valmar', kind: 'proposal', status: 'pending', action: 'sell', target: '40 acciones de Pampa Energía',
    text: 'publicó que tomó ganancia con la suba del martes', createdAt: at('08:40') },
  { id: C, minikoda: 'valmar', kind: 'proposal', status: 'approved', action: 'send', target: 'el resumen a Lucía',
    text: 'por Telegram, desde tu cuenta', createdAt: at('08:20'), decidedAt: at('09:46') },
  { id: D, minikoda: 'videos', kind: 'result', status: 'approved',
    text: 'Uno trajo los subtítulos de YouTube; el otro se transcribió en esta PC (Parakeet). Los cortos rinden más y hay tres anuncios nuevos.',
    createdAt: at('08:15'), provenance: 'local_transcription' },
  { id: E, minikoda: 'valmar', kind: 'error', status: 'approved',
    text: 'La corrida de «Valmar» falló (crash). 2 propuesta(s) de esa corrida quedaron pendientes en «Hoy».', createdAt: at('08:00') },
];

function measure(page) {
  return page.evaluate(() => {
    const box = el => { const b = el.getBoundingClientRect(); return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1), right: +b.right.toFixed(1), bottom: +b.bottom.toFixed(1) }; };
    const island = document.getElementById('island'), nusa = document.getElementById('nusa'), hoy = document.getElementById('hoy');
    const koda = document.querySelector('.koda-sprite[data-koda-slot="nusa"]');
    const reach = el => { if (!el) return null; const r = box(el); const top = document.elementFromPoint(r.x + r.w / 2, r.y + r.h / 2); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.w, h: r.h, ok: !!top && (top === el || el.contains(top)), got: top ? (top.id || top.className) : null }; };
    const rows = [...document.querySelectorAll('#hoy-list .hoy-row, #hoy-props .hoy-row')].map(el => {
      const buttons = [...el.querySelectorAll('.hoy-acts .hoy-btn')];
      return { id: el.dataset.id, kind: el.dataset.kind, state: el.dataset.state, demo: el.dataset.demo === 'true', where: el.parentElement.id, ...box(el), lines: el.querySelectorAll('.hoy-tt, .hoy-sub').length,
        // K3-15 T10b: a row BELOW the card's fold is reached by scrolling its own list — that has to be MEASURED, not assumed, so
        // the fold reach is filled in a second pass below, after every box above was read (a scroll would move the others).
        scrollable: (() => { const s = el.parentElement && getComputedStyle(el.parentElement); return !!s && (s.overflowY === 'auto' || s.overflowY === 'scroll'); })(),
        text: (el.textContent || '').trim().slice(0, 130), chip: el.querySelector('.hoy-chip') ? el.querySelector('.hoy-chip').textContent : '',
        cause: el.querySelector('.hoy-cause') ? el.querySelector('.hoy-cause').textContent : '',
        fix: [...el.querySelectorAll('.hoy-fix .hoy-fix-btn')].map(reach),
        approve: reach(buttons[1]), reject: reach(buttons[0]) };
    });
    // second pass: scroll each row into view and read where it really lands — inside the card AND inside the container that scrolled it
    const rowEls = [...document.querySelectorAll('#hoy-list .hoy-row, #hoy-props .hoy-row')];
    rowEls.forEach((el, i) => {
      const list = el.parentElement; el.scrollIntoView({ block: 'nearest' });
      const b = el.getBoundingClientRect(), lb = list.getBoundingClientRect(), ib = island.getBoundingClientRect();
      rows[i].fold = { t: +b.top.toFixed(1), b: +b.bottom.toFixed(1), lt: +lb.top.toFixed(1), lb: +lb.bottom.toFixed(1), it: +ib.top.toFixed(1), ib: +ib.bottom.toFixed(1) };
    });
    const tabs = [...document.querySelectorAll('#hoy-tabs [role="tab"]')].map(el => ({ text: (el.textContent || '').trim(), selected: el.getAttribute('aria-selected'), ...box(el), reach: reach(el) }));
    // the ONE visible control cluster of the header (the pin island.js adds lives outside it)
    const hdr = [...document.querySelectorAll('#island-header .header-actions .hdr-action')].map(el => ({ id: el.id, ...box(el) }));
    return {
      island: box(island), nusa: box(nusa), hoy: box(hoy), shown: getComputedStyle(hoy).display !== 'none',
      koda: koda ? box(koda) : null, rows, tabs, hdr,
      // K3-15 T7: the feed (`#hoy-list`) and the proposals that wait (`#hoy-props`), kept apart so each tab is read as it is
      feed: rows.filter(x => x.where === 'hoy-list'), props: rows.filter(x => x.where === 'hoy-props'),
      marker: (() => { const el = document.getElementById('hoy-demo'); return el && !el.hidden && el.offsetHeight > 0 ? el.textContent.trim() : null; })(),
      note: (() => { const el = document.getElementById('hoy-fix-note'); return el && !el.hidden && el.offsetHeight > 0 ? el.textContent.trim() : null; })(),
      shapes: (window.__shapes || []).slice(-6), title: document.getElementById('nusa-title').textContent,
      summary: document.getElementById('hoy-summary').textContent,
      empty: document.getElementById('hoy-empty').hidden ? null : document.getElementById('hoy-empty').textContent,
      problem: document.getElementById('hoy-problem').hidden ? null : document.getElementById('hoy-problem').textContent,
      calls: (window.__allCalls || []).filter(c => c.cmd === 'agent_action').map(c => c.payload && c.payload.action),
      focus: document.activeElement ? (document.activeElement.id || document.activeElement.className || document.activeElement.tagName) : null,
    };
  });
}

function verify(name, m, { grown = true } = {}) {
  // K3-15 T10b (S15): Hoy is ONE canvas state — 504x460 whether the day is full or empty. `grown` only names the case in the messages.
  const height = 460;
  assert.equal(m.title, 'Hoy', `${name}: the notch header says Hoy`);
  assert.ok(m.shown, `${name}: #hoy is visible`);
  assert.equal(Math.round(m.island.h), height, `${name}${grown ? ' (con día)' : ' (vacío)'}: #island is the canvas ${height} (was ${m.island.h})`);
  assert.equal(Math.round(m.nusa.h), height, `${name}: the notch is ${height}`);
  assert.ok(m.hoy.bottom <= m.island.bottom + 1, `${name}: the panel stays inside the island (${m.hoy.bottom} > ${m.island.bottom})`);
  assert.ok(m.hoy.x >= m.island.x && m.hoy.right <= m.island.right, `${name}: the panel is inside the island horizontally`);
  const last = m.shapes[m.shapes.length - 1];
  assert.ok(last, `${name}: the page reported its box to the host`);
  assert.equal(last.h, height, `${name}: the reported box is the grown one (${JSON.stringify(m.shapes)})`);
  for (const row of m.rows) {
    const who = `row «${row.text.slice(0, 30)}»`;
    if (row.bottom > m.island.bottom + 1) {
      // K3-15 T10b: a row below the card's fold must be REACHED by the list that scrolls it — not merely «in a container»: it has to sit
      // inside the container's own box and, once scrolled into view, inside the card. A row clipped by its list is not reachable at all.
      assert.ok(row.scrollable, `${name}: ${who} is inside the card (${row.bottom} > ${m.island.bottom}) or in a list that scrolls it`);
      assert.ok(row.fold, `${name}: ${who} was reached and measured`);
      assert.ok(row.fold.t >= row.fold.lt - 0.5 && row.fold.b <= row.fold.lb + 0.5,
        `${name}: ${who} is not clipped by the list that scrolls it (${JSON.stringify(row.fold)})`);
      assert.ok(row.fold.t >= row.fold.it - 0.5 && row.fold.b <= row.fold.ib + 0.5,
        `${name}: ${who} lands inside the card once its list is scrolled (${JSON.stringify(row.fold)})`);
    }
    if (m.koda) assert.ok(!(row.x < m.koda.right && row.right > m.koda.x), `${name}: row «${row.text.slice(0, 30)}» never covers Koda`);
    for (const [label, b] of [['Aprobar', row.approve], ['Rechazar', row.reject]]) {
      if (!b) continue;
      assert.ok(b.h >= 23, `${name}: ${label} is ${b.h} high (>= 24 target)`);
      assert.ok(b.ok, `${name}: ${label} receives the click (got ${b.got})`);
    }
  }
  for (const t of m.tabs) assert.ok(t.reach.ok, `${name}: tab «${t.text}» receives the click (got ${t.reach.got})`);
  // F1: the Hoy disc is a fourth header action, so it sits on the SAME line as Ajustes / Silenciar / Plegar. (island.js's
  // own `#island-pin` borrows the `hdr-action` class but keeps its old slot styling: it is not part of this cluster's four.)
  const disc = m.hdr.find(b => b.id === 'open-hoy');
  assert.ok(disc, `${name}: the Hoy disc is in the header's control cluster`);
  for (const id of ['open-settings', 'toggle-sound', 'header-fold']) {
    const other = m.hdr.find(b => b.id === id);
    assert.ok(other, `${name}: ${id} is next to it`);
    assert.ok(Math.abs(other.y - disc.y) <= 1, `${name}: the Hoy disc lines up with ${id} (y ${disc.y} vs ${other.y})`);
    assert.ok(Math.abs(other.h - disc.h) <= 1, `${name}: and is the same height as ${id} (${disc.h} vs ${other.h})`);
    assert.ok(Math.abs((other.y + other.h / 2) - (disc.y + disc.h / 2)) <= 1, `${name}: so their centres share a line (${id})`);
  }
}

(async () => {
  // 1 · a full day, both themes, the default tab, the rows and their buttons
  for (const theme of ['dark', 'light']) {
    const r = await H.open({ hoy: DAY, hoyTab: true, theme });
    if (!r) { console.log('SKIPPED island-hoy-visual-check: no playwright'); return; }
    try {
      const m = await measure(r.page);
      verify(`day/${theme}`, m);
      assert.equal(m.tabs.length, 3, 'three tabs');
      assert.equal(m.tabs.filter(t => t.selected === 'true').length, 1, 'one tab selected');
      assert.match(m.tabs.find(t => t.selected === 'true').text, /^Resultados/, 'K3-15 T7/S9: Hoy opens on the news + results feed (old: on Propuestas)');
      assert.match(m.summary, /2 esperan tu sí · 1 resultado/, `the header line counts what waits: ${m.summary}`);
      assert.equal(m.marker, null, 'a real day is never marked as test data');
      assert.equal(m.feed.length, 1, 'the feed lists the day\'s result');
      assert.equal(m.feed[0].kind, 'result');
      assert.equal(m.props.length, 2, 'and the two proposals that wait ride below it, in their own section');
      assert.equal(m.props[0].approve.ok && m.props[0].reject.ok, true, 'a pending proposal offers both buttons');
      assert.ok(m.props[0].approve.h >= 43.5 && m.props[0].reject.h >= 43.5, 'K3-15 T7/S4: the pair keeps the 44px hit ring');
      assert.ok(m.props[0].reject.x < m.props[0].approve.x, 'and Rechazar stays on the LEFT of Aprobar');
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, `hoy-feed-${theme}.png`) });

      // Propuestas: the tab keeps the day's history, decided row included
      await r.page.click('#hoy-tab-propuestas');
      await r.page.waitForTimeout(250);
      const props = await measure(r.page);
      verify(`propuestas/${theme}`, props);
      assert.equal(props.feed.length, 3, 'Propuestas lists the three proposals of the day, decided ones included');
      assert.deepEqual(props.feed.map(x => x.kind), ['proposal', 'proposal', 'proposal']);
      assert.equal(props.props.length, 0, 'the secondary section belongs to the feed, not to this tab');
      assert.equal(props.feed[2].approve, null, 'an answered row offers nothing to press');
      assert.equal(props.feed[2].state, 'approved', 'the decided row carries its closed state (what the CSS keys on)');
      assert.match(props.feed[2].text, /Aprobada · se ejecutó · \d\d:\d\d/, 'and says what was decided, in words');
      assert.ok(props.feed[0].lines >= 2, 'a proposal row is two lines (what + where it came from)');
      assert.ok(Math.round(props.feed[0].h) >= 32, `a proposal row is at least 32 high (${props.feed[0].h})`);
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, `hoy-propuestas-${theme}.png`) });
      await r.page.screenshot({ path: path.join(SHOTS, `hoy-window-${theme}.png`) });

      // Resultados: the summary in full, and the provenance chip only where the item carries it
      await r.page.click('#hoy-tab-resultados');
      await r.page.waitForTimeout(250);
      const res = await measure(r.page);
      verify(`results/${theme}`, res);
      assert.equal(res.tabs.find(t => t.selected === 'true').text.startsWith('Resultados'), true);
      assert.equal(res.feed.length, 1);
      assert.match(res.feed[0].text, /transcribió en esta PC/, 'the stored summary is read in the row');
      assert.equal(res.feed[0].chip, 'transcripto en esta PC', 'the provenance chip appears when the item carries it');
      assert.equal(res.feed[0].approve, null, 'a result NEVER offers an approval (only a proposal executes)');
      assert.ok(Math.round(res.feed[0].h) >= 44, `a result with its summary is at least 44 high (${res.feed[0].h})`);
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, `hoy-resultados-${theme}.png`) });

      // Errores: what failed, then its cause (K3-15 T7/S10), and no invented Retry on a real error
      await r.page.click('#hoy-tab-errores');
      await r.page.waitForTimeout(250);
      const err = await measure(r.page);
      verify(`errors/${theme}`, err);
      assert.equal(err.feed.length, 1);
      assert.match(err.feed[0].text, /quedaron pendientes/, 'the error says what was kept (S13)');
      assert.match(err.feed[0].cause, /^2 propuesta\(s\) de esa corrida quedaron pendientes/, 'S10: the cause has its own line, in its own field');
      assert.equal(err.feed[0].approve, null, 'an error is read, never approved');
      assert.equal(err.feed[0].fix.length, 0, 'and no Retry is invented for a real error: this story wires none');
      assert.equal(err.note, null, 'so the demo note is not claimed here either');
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, `hoy-errores-${theme}.png`) });
    } finally { await r.close(); }
  }

  // 1b · B3: the target of a `send` is drawn WHOLE. A recipient that only exists after character 90 must still be
  //      visible: no ellipsis, no clamp, wrapped inside the row, and named by the button.
  {
    const SEND = 'abababab-cdcd-4efe-8a8a-b0b0b0b0b0b0', recipient = 'Lucía Fernández';
    const head = 'el resumen de la corrida de Valmar, con las tres oportunidades a ';
    const target = head + 'x'.repeat(199 - head.length - recipient.length - 1) + ' ' + recipient;
    const r = await H.open({ hoyTab: true, hoy: [{ id: SEND, minikoda: 'valmar', kind: 'proposal', status: 'pending', action: 'send', target, text: 'por Telegram, desde tu cuenta', createdAt: at('09:12') }] });
    try {
      const m = await r.page.evaluate(name => {
        const box = el => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, right: b.right, bottom: b.bottom, w: b.width, h: b.height }; };
        const row = document.querySelector('#hoy-props .hoy-row'), tt = row.querySelector('.hoy-tt');
        // K3-15 T10b correction: the reach a folded list gives is a SCROLL, so the END of the title — where the recipient lives — is
        // scrolled into view first and every box below is read afterwards: «inside the card» is then a plain fact about one snapshot,
        // not an escape clause. (A row taller than the list it sits in can never be whole on screen; what must be readable is this text.)
        tt.scrollIntoView({ block: 'end' });
        const text = tt.textContent, idx = text.lastIndexOf(name);
        const range = document.createRange(); range.setStart(tt.firstChild, idx); range.setEnd(tt.firstChild, idx + name.length);
        const rb = range.getBoundingClientRect(), style = getComputedStyle(tt);
        return {
          title: text, row: box(row), text: box(tt), island: box(document.getElementById('island')), list: box(document.getElementById('hoy-props')),
          range: { x: rb.x, y: rb.y, right: rb.right, bottom: rb.bottom, w: rb.width, h: rb.height },
          overflowX: tt.scrollWidth - tt.clientWidth, overflowY: tt.scrollHeight - tt.clientHeight,
          clamp: style.webkitLineClamp, wrap: style.whiteSpace, ellipsis: style.textOverflow,
          aria: [...row.querySelectorAll('.hoy-acts .hoy-btn')].map(b => b.getAttribute('aria-label')),
          lines: Math.round(box(tt).h / 16),
        };
      }, recipient);
      assert.ok(m.title.includes(recipient), `the target is drawn whole, recipient included (${m.title.slice(-40)})`);
      assert.ok(m.overflowX <= 1, `the title does not overflow sideways (${m.overflowX})`);
      assert.ok(m.overflowY <= 1, `nor vertically, so nothing is clipped (${m.overflowY})`);
      assert.equal(m.clamp, 'none', 'the target is never line-clamped');
      assert.equal(m.wrap, 'normal', 'it wraps over as many lines as it needs');
      assert.ok(m.lines >= 2, `the row really grew (${m.lines} lines)`);
      assert.ok(m.range.w > 0 && m.range.y >= m.row.y - 0.5 && m.range.bottom <= m.row.bottom + 0.5, `the recipient is inside the row's own box (${JSON.stringify(m.range)} in ${JSON.stringify(m.row)})`);
      // …and the recipient itself is inside the card once its list is scrolled to it (K3-15 T10b)
      assert.ok(m.range.bottom <= m.island.bottom + 0.5 && m.range.y >= m.island.y - 0.5,
        `and the recipient is inside the card after scrolling it into view (range ${JSON.stringify(m.range)} in island ${JSON.stringify(m.island)})`);
      assert.ok(m.row.x >= m.island.x - 0.5 && m.row.right <= m.island.right + 0.5, `the row itself never leaves the card sideways (${JSON.stringify(m.row)})`);
      assert.ok(m.aria[0] && m.aria[0].includes(recipient), `the button's accessible name carries it (${m.aria && m.aria[0]})`);
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, 'hoy-destino-completo.png') });
    } finally { await r.close(); }
  }

  // 2 · Enter on a row never approves; the button does, and the word comes back from the daemon
  {
    const r = await H.open({ hoy: DAY, hoyTab: true });
    try {
      const before = await measure(r.page);
      await r.page.focus('#hoy-list .hoy-row');
      await r.page.keyboard.press('Enter');
      await r.page.waitForTimeout(300);
      const afterEnter = await measure(r.page);
      assert.equal(afterEnter.calls.filter(c => c === 'hoy_approve').length, 0, 'Enter on a row sends nothing: Aprobar is never the default');
      assert.equal(afterEnter.rows.length, before.rows.length);
      const approveId = (await r.page.evaluate(() => document.querySelector('#hoy-props .hoy-row').dataset.id));
      await r.page.click('#hoy-props .hoy-row .hoy-approve');
      await r.page.waitForTimeout(400);
      const after = await measure(r.page);
      // the ticker also polls `sessions_list` and the mount connects with `view`: only the Hoy verbs matter here, and exactly
      // ONE approval must have travelled — after one read
      assert.deepEqual(after.calls.filter(c => /^hoy_(list|approve|reject)$/.test(c)), ['hoy_list', 'hoy_approve'], 'exactly one approval travelled');
      // K3-15 T7/S9 + R1-001: the pair was on the feed's secondary section («what waits»). The row it decided KEEPS its slot
      // there — and its own word — until the day is drawn deliberately again (another tab, or closed): removing it would slide
      // its equal-height sibling under the very button that was just pressed. Its home list is still its own tab.
      assert.equal(after.props.length, 2, `the decided proposal keeps its slot in the section (${after.props.length})`);
      const decidedRow = after.props.find(x => x.id === approveId);
      assert.equal(decidedRow.state, 'approved', 'with the daemon\'s own word in place');
      assert.equal(decidedRow.approve, null, 'and nothing more to press');
      const sibling = after.props.find(x => x.id === B);
      assert.ok(sibling && sibling.approve && sibling.reject, 'the proposal that was not chosen keeps its pair');
      // K3-15 T10b correction, MEASURED: the section DOES re-sort a decided proposal — the daemon's next frame is pending-first, so the
      // decided row sinks to the section's last slot and the other rises. K3-15 T5a (measured 10-dic): in the canvas the section is 224
      // wide, so a target wraps to ONE or TWO lines (B3: it is never cut) and the rows are NOT equal height — the old «every row is 89»
      // assumption was the wide notch's (the two rows measure 95 and 111 here). What R1-001 needs is pinned exactly instead:
      //   (a) deciding a row changes NO row's height (the pair's 44px line is replaced by the settled word's own 44px line, never shrunk),
      //   (b) the section keeps its top, and
      //   (c) a row keeps its pixel unless the re-sort changed its SLOT — then it moves by the height of the rows it passed, at most one
      //       whole row of the section (the tallest, 111) plus the 2 px gap: 113 measured, where the old pin was 91.5 = 89 + 2.
      assert.deepEqual(after.props.map(p => p.id).sort(), before.props.map(p => p.id).sort(), 'the same two rows stay in the section');
      const beforeH = new Map(before.props.map(p => [p.id, p.h])), afterH = new Map(after.props.map(p => [p.id, p.h]));
      for (const [id, h] of beforeH) assert.ok(Math.abs(afterH.get(id) - h) <= 0.5, `row ${id} keeps its own height when decided (${h} → ${afterH.get(id)})`);
      assert.ok(Math.abs(after.props[0].y - before.props[0].y) <= 0.5, `the section keeps its top (${before.props[0].y} → ${after.props[0].y})`);
      const ONE_ROW = Math.round(Math.max(...beforeH.values(), ...afterH.values()) + 2); // the tallest row + the section's own gap
      before.props.forEach((was, i) => {
        const now = after.props.find(p => p.id === was.id);
        assert.ok(now, `row ${was.id} is still in the section`);
        const resorted = !!after.props[i] && after.props[i].id !== was.id;
        assert.ok(Math.round(Math.abs(now.y - was.y)) <= (resorted ? ONE_ROW : 0.5),
          `row ${was.id} ${resorted ? `moves at most the one row the re-sort swapped (${ONE_ROW})` : 'keeps its pixel in its slot'} (${was.y} → ${now.y})`);
      });
      assert.equal(await r.page.evaluate(id => window.__hoy.items.find(i => i.id === id).status, approveId), 'approved', 'the daemon-side store moved');
      assert.ok(after.focus && /hoy-row/.test(after.focus), `focus stays on the row that was decided (${after.focus})`);
      const live = await r.page.evaluate(() => document.getElementById('hoy-live').textContent);
      assert.match(live, /^Aprobada: Comprar/, `the decision is announced once (${live})`);
      await r.page.click('#hoy-tab-propuestas');
      await r.page.waitForTimeout(250);
      const hist = await measure(r.page);
      const row = hist.feed.find(x => x.text.includes('Comprar')) || hist.feed[0];
      assert.equal(row.state, 'approved', 'the row follows the daemon, not the click');
      assert.match(row.text, /Aprobada · se ejecutó/, 'and it says it ran');
      assert.equal(row.approve, null, 'the buttons leave once it is decided');
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, 'hoy-aprobada.png') });
      // Resolved items stay all day: the row is still there, in the day's own list, after the decision
      assert.equal(hist.feed.length, 3, 'a resolved proposal keeps its row in the day');
    } finally { await r.close(); }
  }

  // 2b · R1-001 (K3-15 T7): the feed's «Propuestas» section is a decision surface TOO. A fast daemon ack removes the
  //      decided proposal, and an equal-height sibling can slide under the very button that was just pressed: exactly ONE
  //      verb may travel, the guard must arm on ANY change of what a click would meet (a removal, a reorder), the neighbour
  //      must keep its exact place with its pair, and only a DELIBERATE later click may decide it.
  {
    const sent = () => r0.page.evaluate(() => (window.__allCalls || [])
      .filter(c => c.cmd === 'agent_action' && /^hoy_(approve|reject)$/.test(c.payload && c.payload.action))
      .map(c => c.payload.id));
    const r0 = await H.open({ hoy: DAY, hoyTab: true, hoyReplyDelay: 0 });
    try {
      const pair = await r0.page.evaluate(() => {
        const row = [...document.querySelectorAll('#hoy-props .hoy-row')][1];
        const b = row.querySelector('.hoy-acts .hoy-approve').getBoundingClientRect();
        return { id: row.dataset.id, x: b.x + b.width / 2, y: b.y + b.height / 2 };
      });
      assert.equal(pair.id, B, 'the bottom proposal of the section is the one pressed');
      const topBefore = (await measure(r0.page)).props.find(x => x.id === A);
      await r0.page.mouse.click(pair.x, pair.y);
      // the daemon has already answered (the harness acks at once) and the panel has been repainted
      await r0.page.waitForFunction(() => /^Aprobada/.test(document.getElementById('hoy-live').textContent || ''), null, { timeout: 5000 });
      // the SAME pixel, at once: without a guard this lands on whatever slid under it
      await r0.page.mouse.click(pair.x, pair.y);
      await r0.page.waitForTimeout(250);
      assert.deepEqual(await sent(), [B], `a click on a neighbour after the ack is swallowed, never sent (${JSON.stringify(await sent())})`);
      const after = await measure(r0.page);
      const a1 = after.props.find(x => x.id === A), b1 = after.props.find(x => x.id === B);
      assert.ok(a1 && b1, 'both proposals are still in the section: the decided one keeps its slot, no hole to slide into');
      assert.equal(b1.state, 'approved', 'the decided row shows the daemon\'s own word');
      assert.equal(b1.approve, null, 'and offers nothing more to press');
      assert.equal(a1.state, 'pending', 'the neighbour is untouched');
      assert.ok(a1.approve && a1.reject, 'and still shows its pair');
      assert.ok(Math.abs(a1.y - topBefore.y) <= 0.5, `the neighbour keeps its exact place (${topBefore.y} → ${a1.y})`);

      // a daemon REORDER of the pending proposals, then a click at the pixel that used to decide: nothing travels
      await r0.page.evaluate(() => {
        const h = window.__hoy;
        h.items = [...h.items].reverse();
        window.__emit('agent:state', { connection: 'connected', accounts: [], hoy: structuredClone(h), last_error: { code: null, n: 0 } });
      });
      await r0.page.waitForTimeout(40);
      await r0.page.mouse.click(a1.approve.x + a1.approve.w / 2, a1.approve.y + a1.approve.h / 2);
      await r0.page.waitForTimeout(250);
      assert.deepEqual(await sent(), [B], `a reorder arms the guard: the click at the previous pixel sends nothing (${JSON.stringify(await sent())})`);

      // …and a DELIBERATE click once the surface has been still decides the proposal it is aimed at
      await r0.page.waitForTimeout(500);
      const still = (await measure(r0.page)).props.find(x => x.id === A);
      assert.ok(still && still.approve, 'the remaining proposal is still there to decide');
      await r0.page.mouse.click(still.approve.x + still.approve.w / 2, still.approve.y + still.approve.h / 2);
      await r0.page.waitForTimeout(400);
      assert.deepEqual(await sent(), [B, A], 'a deliberate click after the window decides the row it is aimed at');
      assert.equal(await r0.page.evaluate(id => window.__hoy.items.find(i => i.id === id).status, A), 'approved', 'and it is the proposal under the cursor, by its own id');
      await r0.page.locator('#island').screenshot({ path: path.join(SHOTS, 'hoy-guardia-seccion.png') });
    } finally { await r0.close(); }
  }

  // 2c · TV-002: a DELIBERATE tab change is not a movement. The guard is rebased on it, so the first decision click after it
  //      is honoured — the daemon's day has not changed and nothing moved under the pointer.
  for (const via of ['errores', 'resultados']) {
    const r = await H.open({ hoy: DAY, hoyTab: true });
    try {
      await r.page.click('#hoy-tab-' + via);
      await r.page.waitForTimeout(80);
      await r.page.click('#hoy-tab-propuestas');
      await r.page.waitForTimeout(60);   // well inside HOY_CLICK_GUARD_MS: only a rebased guard lets the click through
      const target = await r.page.evaluate(() => {
        const row = [...document.querySelectorAll('#hoy-list .hoy-row')].find(el => el.dataset.kind === 'proposal' && el.dataset.state === 'pending');
        return row ? row.dataset.id : null;
      });
      assert.ok(target, `${via}→propuestas: a pending proposal is on screen`);
      await r.page.click(`#hoy-list .hoy-row[data-id="${target}"] .hoy-approve`);
      await r.page.waitForTimeout(300);
      const sent = await r.page.evaluate(() => (window.__allCalls || [])
        .filter(c => c.cmd === 'agent_action' && /^hoy_(approve|reject)$/.test(c.payload && c.payload.action)).map(c => c.payload.id));
      assert.deepEqual(sent, [target], `${via}→propuestas: the first click after a deliberate tab change is SENT, for the row clicked (${JSON.stringify(sent)})`);
    } finally { await r.close(); }
  }

  // 2d · TV-001/R3-002: the section is a BOUNDED, SHRINKING child of the fixed 300px panel. Two proposals fit whole (no
  //      scroll); four and eight scroll INSIDE their own box, no control escapes the island, the feed keeps a visible row and
  //      the two never overlap.
  {
    const day = n => [
      { id: 'cccccccc-0000-4000-8000-000000000001', minikoda: 'videos', kind: 'result', status: 'approved', createdAt: at('08:15'),
        text: 'Uno trajo los subtítulos de YouTube; el otro se transcribió en esta PC (Parakeet).' },
      ...Array.from({ length: n }, (_, i) => ({ id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, minikoda: 'valmar',
        kind: 'proposal', status: 'pending', action: 'buy', target: `compra ${i + 1}`, text: 'el precio bajó 12 % esta semana', createdAt: at('09:12') })),
    ];
    const layoutOf = page => page.evaluate(() => {
      const b = el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width, h: r.height }; };
      const props = document.getElementById('hoy-props'), list = document.getElementById('hoy-list'), island = document.getElementById('island');
      const pr = props.getBoundingClientRect(), lr = list.getBoundingClientRect();
      const pair = [...document.querySelectorAll('#hoy-props .hoy-acts .hoy-btn')].map(el => {
        const r = el.getBoundingClientRect(), cx = r.x + r.width / 2, cy = r.y + r.height / 2;
        const top = document.elementFromPoint(cx, cy);
        return { cx, cy, inside: cy >= pr.y && cy <= pr.bottom, reach: !!top && (top === el || el.contains(top)), ...b(el) };
      });
      const feedRows = [...document.querySelectorAll('#hoy-list .hoy-row')].filter(el => { const r = el.getBoundingClientRect(); return r.y >= lr.y - 0.5 && r.bottom <= lr.bottom + 0.5; }).length;
      return { island: b(island), list: b(list), props: b(props), sec: b(document.getElementById('hoy-secondary')),
        scroll: { sh: props.scrollHeight, ch: props.clientHeight }, pair, feedRows };
    });
    for (const n of [2, 4, 8]) {
      const r = await H.open({ hoy: day(n), hoyTab: true });
      try {
        const L = await layoutOf(r.page);
        assert.equal(L.pair.length / 2, n, `${n}: every proposal draws its pair`);
        assert.ok(L.props.y >= L.island.y - 0.5 && L.props.bottom <= L.island.bottom + 1, `${n}: the section stays inside the island (${L.props.y}..${L.props.bottom} in ${L.island.y}..${L.island.bottom})`);
        assert.ok(L.list.h >= 43, `${n}: the feed above keeps a visible row (${L.list.h})`);
        assert.ok(L.feedRows >= 1, `${n}: and really draws it (${L.feedRows} rows fully visible)`);
        assert.ok(L.list.bottom <= L.sec.y + 0.5, `${n}: the feed and the section never overlap (${L.list.bottom} > ${L.sec.y})`);
        // K3-15 T5a (measured 10-dic): in the canvas a proposal row is 95 (a one-line target) or 111 (two lines) — the pair keeps its 44px
        // hit line UNDER the text, B3 never cuts a target and the 224px row wraps — so the 187px section holds ONE whole proposal and the
        // rest scroll inside it: «2 fit with no scroll» was the 89px equal row of the wide notch (2x89 + 2 = 180 in 187), and it cannot hold
        // any more. What the canvas does guarantee, and the notch's pin was standing in for, is ONE whole proposal visible with its pair, so
        // every n scrolls and the FIRST proposal's pair is inside the section; what is visible must be reachable and what is not, must not be
        // (asserted for each control right below).
        assert.ok(L.scroll.sh > L.scroll.ch, `${n}: the proposals scroll inside their own box (${L.scroll.sh} in ${L.scroll.ch})`);
        assert.ok(L.pair.length >= 2 && L.pair[0].inside && L.pair[0].bottom <= L.props.bottom + 0.5 && L.pair[1].bottom <= L.props.bottom + 0.5,
          `${n}: and one whole proposal is visible with its pair (${JSON.stringify(L.pair.slice(0, 2).map(p => [p.y, p.bottom]))} in ${L.props.y}..${L.props.bottom})`);
        for (const b of L.pair) {
          if (!b.inside) { assert.ok(!b.reach, `${n}: a control scrolled out of the box is not reachable (${b.cy})`); continue; }
          assert.ok(b.reach, `${n}: a visible control receives the click`);
          assert.ok(b.y >= L.island.y - 0.5 && b.bottom <= L.island.bottom + 0.5, `${n}: and stays inside the island (${b.y}..${b.bottom})`);
        }
        await r.page.locator('#island').screenshot({ path: path.join(SHOTS, `hoy-seccion-${n}.png`) });
      } finally { await r.close(); }
    }
  }

  // 3 · a refused approval shows the daemon's own closed reason, and claims nothing. The refusal is NOT in the command's
  //     reply (that one is the state at write time): it only exists in the `agent:state` the daemon pushes afterwards.
  {
    const r = await H.open({ hoy: DAY, hoyTab: true, hoyRefuse: 'not_pending' });
    try {
      await r.page.click('#hoy-props .hoy-row .hoy-approve');
      await r.page.waitForTimeout(700);
      const m = await measure(r.page);
      verify('refusal', m);
      assert.ok(m.problem, 'a refusal is shown, never swallowed');
      assert.match(m.problem, /ya no espera tu respuesta/, `read from the closed code: ${m.problem}`);
      const stillPending = m.rows.find(x => x.kind === 'proposal' && x.approve);
      assert.equal(stillPending.state, 'pending', 'and the row stays pending: nothing was approved');
      assert.ok(!/Aprobada/.test(stillPending.text), 'nothing claims a success');
      const live = await r.page.evaluate(() => document.getElementById('hoy-live').textContent);
      assert.ok(!/^Aprobada/.test(live || ''), 'a refusal never announces a success');
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, 'hoy-rechazo-del-daemon.png') });
    } finally { await r.close(); }
  }

  // 3b · B1: the daemon's answer lands BETWEEN the two clicks of a double-click, so the row under the cursor changes.
  //      Exactly ONE proposal may be decided, and it must be the one that was under the cursor at the first click.
  for (const delay of [0, 15, 200]) {
    const r = await H.open({ hoy: DAY, hoyTab: true, hoyReplyDelay: delay, hoyWait: 900 });
    try {
      const id = await r.page.evaluate(() => document.querySelector('#hoy-props .hoy-row').dataset.id);
      const box = await r.page.locator('#hoy-props .hoy-row .hoy-approve').first().boundingBox();
      await r.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 2, delay: 40 });
      await r.page.waitForTimeout(700);
      const sent = await r.page.evaluate(() => (window.__allCalls || [])
        .filter(c => c.cmd === 'agent_action' && /^hoy_(approve|reject)$/.test(c.payload && c.payload.action))
        .map(c => c.payload.id));
      assert.deepEqual(sent, [id], `delay ${delay}: exactly ONE decision travelled, and only for the clicked proposal (${JSON.stringify(sent)})`);
      const items = await r.page.evaluate(() => window.__hoy.items.filter(i => i.kind === 'proposal').map(i => ({ id: i.id, status: i.status })));
      assert.deepEqual(items.filter(i => i.status === 'pending').map(i => i.id), [B], `delay ${delay}: the other proposal is still waiting, untouched (${JSON.stringify(items)})`);
      const m = await measure(r.page);
      assert.equal(m.problem, null, `delay ${delay}: no false refusal (${m.problem})`);
      const live = await r.page.evaluate(() => document.getElementById('hoy-live').textContent);
      assert.match(live, /^Aprobada: /, `delay ${delay}: the approval is announced once the daemon shows it (${live})`);
      assert.equal(m.props.length, 2, `delay ${delay}: the decided proposal keeps its slot, so nothing slides under the pointer (${m.props.length})`);
      assert.equal(m.props.find(x => x.id === id).approve, null, `delay ${delay}: the decided row offers nothing more to press`);
      assert.ok(m.props[0].approve && m.props[0].reject, `delay ${delay}: the untouched proposal is still there to decide`);
      verify(`dblclick/${delay}`, m);
    } finally { await r.close(); }
  }

  // 3c · F5: a refused or unavailable READ says so, instead of leaving a stale day on screen
  for (const [label, opts, want] of [
    ['unavailable', { hoyDown: true }, /no está disponible ahora/],
    ['refused', { hoyListRefuse: 'unavailable' }, /no está disponible ahora/],
  ]) {
    const r = await H.open({ hoy: DAY, hoyTab: true, ...opts });
    try {
      const m = await measure(r.page);
      assert.ok(m.problem, `${label}: a read that did not work is said, never swallowed`);
      assert.match(m.problem, want, `${label}: ${m.problem}`);
      assert.ok(!/^Aprobada/.test(m.live || ''), `${label}: and nothing claims a decision`);
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, `hoy-lectura-${label}.png`) });
    } finally { await r.close(); }
  }

  // 3d · the daemon never answers: every decision waits, silenced, and only the deadline says the outcome is UNKNOWN
  {
    const r = await H.open({ hoy: DAY, hoyTab: true, hoySilent: true, hoyWait: 900 });
    try {
      await r.page.click('#hoy-props .hoy-row .hoy-approve');
      await r.page.waitForTimeout(700);
      const waiting = await r.page.evaluate(() => ({
        disabled: [...document.querySelectorAll('#hoy-props .hoy-acts .hoy-btn, #hoy-list .hoy-acts .hoy-btn')].map(b => b.disabled),
        live: document.getElementById('hoy-live').textContent,
        problem: document.getElementById('hoy-problem').hidden ? null : document.getElementById('hoy-problem').textContent,
      }));
      assert.ok(waiting.disabled.length >= 2 && waiting.disabled.every(Boolean), `every Aprobar / Rechazar is disabled while one decision is in flight (${JSON.stringify(waiting.disabled)})`);
      assert.ok(!/^(Aprobada|Rechazada)/.test(waiting.live || ''), 'nothing is announced while the daemon has not answered');
      assert.equal(waiting.problem, null, 'and nothing is called a failure either');
      await r.page.waitForTimeout(2900);
      const m = await measure(r.page);
      assert.match(m.problem || '', /No sabemos si el daemon/, `the deadline says the truth (${m.problem})`);
      assert.ok(!/^(Aprobada|Rechazada)/.test(m.live || ''), 'never a success it cannot prove');
      const lists = m.calls.filter(c => c === 'hoy_list').length;
      assert.ok(lists >= 2, `the day is asked again after the deadline (${lists} hoy_list)`);
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, 'hoy-sin-respuesta.png') });
    } finally { await r.close(); }
  }

  // 4 · an empty day: the notch gives the room back and says why (artboard F5)
  {
    const r = await H.open({ hoy: [], hoyTab: true });
    try {
      await r.page.waitForTimeout(400);
      const m = await measure(r.page);
      verify('empty', m, { grown: false });
      assert.equal(Math.round(m.island.h), 460, 'K3-15 T10b: an empty day is the same canvas card (460), not a 150 notch');
      assert.ok(m.empty, 'and it says that nothing waits');
      assert.match(m.empty, /Todavía no hay resultados|Nada espera tu sí/, m.empty);
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, 'hoy-vacio.png') });
    } finally { await r.close(); }
  }

  // 5 · the pager still works from Hoy: leaving closes it and the island goes back to the flat notch
  {
    const r = await H.open({ hoy: DAY, hoyTab: true });
    try {
      verify('before-leaving', await measure(r.page));
      // the notch hides the legacy .tabs row (HU-057): the real way out is the pager dot, which stays under Hoy
      await r.page.click('#nusa-tab-inicio');
      await r.page.waitForTimeout(600);
      const m = await measure(r.page);
      assert.equal(m.shown, false, 'Hoy closes when the pager leaves for Inicio');
      assert.equal(Math.round(m.island.h), 460, 'K3-15 T10b: the card is the canvas again (460) — one height for every state');
      const pressed = await r.page.getAttribute('#open-hoy', 'aria-pressed');
      assert.equal(pressed, 'false', 'and its tab says so');
    } finally { await r.close(); }
  }

  // 6 · F6: a system that asks for reduced motion still gets a working day (the switch itself is `motionReduced`, tested
  //     pure in hoy-view-check: the page must never pick its own animation policy from a missing preference)
  {
    const r = await H.open({ hoy: DAY, hoyTab: true });
    try {
      await r.page.emulateMedia({ reducedMotion: 'reduce' });
      await r.page.click('#open-hoy');                 // close
      await r.page.waitForTimeout(400);
      await r.page.click('#open-hoy');                 // open again, now under the OS preference
      await r.page.waitForTimeout(700);
      const m = await measure(r.page);
      verify('reduced-motion', m);
      // island.js mirrors the OS preference into html[data-motion], so the assertion here is the WORKING day; the
      // switch itself (app flag OR OS preference) is `motionReduced`, covered pure in hoy-view-check
      assert.match(await r.page.evaluate(() => document.documentElement.dataset.motion || ''), /^(reduce|full|)$/);
      await r.page.locator('#island').screenshot({ path: path.join(SHOTS, 'hoy-movimiento-reducido.png') });
    } finally { await r.close(); }
  }

  console.log(`island-hoy-visual-check: ok (screenshots in ${SHOTS})`);
})().catch(e => { console.error(e); process.exit(1); });
