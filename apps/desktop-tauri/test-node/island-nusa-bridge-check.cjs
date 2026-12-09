'use strict';
/* HU-063 RDD fix (canvas comment blwr8o57), two visible defects of the replica gallery, real layout (island-geometry-harness):
   (1) the DESKTOP bridge approval card (#permission, #allow/#deny/#card-fold/#card-wait) is not cut by the island bottom: K3-15 T10b
       (S15) the card IS the canvas body (504x460, from under the 42px header strip to the canvas' 10px bottom air), so the pair keeps a
       44px hit area and >= 8px between them INSIDE that body and the body is never cut by the island; every state is the canvas
       (pinned in island-nusa-shell-check.cjs).
   (2) no STRAY dot: the legacy #compact-flag never shows outside the pill (compact question, compact card, idle, hidden strip, toast); the
       pill's own dot (--pill-dot) carries the state (sun for question/card). Playwright; SKIPPED loudly when absent. */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-nusa-bridge-check: no playwright — NOT a pass'); process.exit(0); }
const CARD = () => ({ operation: 'bash: npm run build', reason: null, state: 'pending', expires_at: new Date(Date.now() + 600000).toISOString() });
// K3-15 T10b (S15): the ONE expanded size is the approved canvas (geometry::CANVAS_REST), no state grows its own card any more.
const CANVAS_W = 504, CANVAS_H = 460;
const snap = (state, card) => ({ state, notices: [], card, request: null, revision: Date.now(), motionOverride: false, unavailable: false, connections: 1 });
const bad = []; let ran = 0;

// every element inside #capsule (and its pseudo ::after/::before) that paints a yellow/sun/red fill, with its box
const strays = page => page.evaluate(() => {
  const cap = document.getElementById('capsule'), isl = document.getElementById('island').getBoundingClientRect();
  const toast = document.getElementById('question-toast')?.getBoundingClientRect() || document.querySelector('[id*="toast"]')?.getBoundingClientRect();
  const inside = (b, r) => r && b.left >= r.left - 1 && b.right <= r.right + 1 && b.top >= r.top - 1 && b.bottom <= r.bottom + 1;
  const warm = c => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return false; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).map(Number); return a > 0.05 && r > 150 && g < 235 && b < 140 && r - b > 90; };
  const out = [];
  for (const el of cap.querySelectorAll('*')) {
    const s = getComputedStyle(el), b = el.getBoundingClientRect();
    if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0 || b.width <= 0 || b.height <= 0) continue;
    const paints = warm(s.backgroundColor) || (el.id === 'compact-flag' && warm(s.color));
    if (!paints) continue;
    if (inside(b, isl) || inside(b, toast)) continue;
    out.push(`${el.id || el.className}[${[b.left, b.top, b.width, b.height].map(Math.round)}]`);
  }
  return out;
});
// island-free-drag S5: the loose flag is never DRAWN (it is a visually hidden name for AT: clipped to 1px and its glyph does not lay
// out), so «shown» means «paints something a human could see» — a clipped 1x1 box is not a stray dot.
const flagBox = page => page.evaluate(() => { const f = document.getElementById('compact-flag'), s = getComputedStyle(f), b = f.getBoundingClientRect();
  const clipped = (s.clipPath && s.clipPath !== 'none') || (s.clip && s.clip !== 'auto');
  return { shown: !clipped && s.display !== 'none' && s.visibility !== 'hidden' && b.width > 0 && b.height > 0, clipped, hidden: f.hidden, box: [b.left, b.top, b.width, b.height].map(Math.round) }; });

(async () => {
  // ── (1) expanded bridge card, both themes
  const sizes = {};
  for (const theme of ['dark', 'light']) {
    const r = await H.open({ bridgeCard: true, sessions: [], quick: true, theme });
    try {
      await r.page.evaluate(s => window.__emit('desktop:state', s), snap('expanded', CARD())); await r.page.waitForTimeout(1500); ran++;
      const t = `${theme}/bridge card`;
      const [isl] = await r.measure('#island'); const [card] = await r.measure('#permission');
      const [allow] = await r.measure('#allow'), [deny] = await r.measure('#deny'), [fold] = await r.measure('#card-fold'), [wait] = await r.measure('#card-wait');
      const state = await r.page.evaluate(() => document.getElementById('capsule').dataset.card);
      if (state !== 'pending') bad.push(`${t}: capsule data-card=${state}, expected pending`);
      sizes[theme] = Math.round(isl.h);
      for (const [n, e] of [['#allow', allow], ['#deny', deny], ['#card-fold', fold], ['#card-wait', wait]]) {
        if (!e.shown) { bad.push(`${t}: ${n} not shown`); continue; }
        if (e.bottom > isl.bottom - 8 + 0.5 || e.top < isl.top || e.left < isl.left || e.right > isl.right) bad.push(`${t}: ${n} not inside the island by 8px (${Math.round(e.bottom)} vs ${isl.bottom})`);
        // and the pair is inside the CARD, which is what a shorter card would have cut before (T10b: only the card body scrolls)
        if (e.bottom > card.bottom + 0.5 || e.top < card.top - 0.5 || e.left < card.left - 0.5 || e.right > card.right + 0.5) bad.push(`${t}: ${n} outside the card body (${Math.round(e.top)}..${Math.round(e.bottom)} vs ${Math.round(card.top)}..${Math.round(card.bottom)})`);
      }
      for (const [n, e] of [['#allow', allow], ['#deny', deny]]) if (e.h < 44 - 0.5) bad.push(`${t}: ${n} hit area ${e.h} < 44`);
      const gap = allow.left >= deny.right ? allow.left - deny.right : deny.left - allow.right;
      if (gap < 8) bad.push(`${t}: gap ${gap} < 8`);
      // K3-15 T10b (S15): the card no longer ADJUSTS the island («header + card + 16px air, capped at the 340 window»), so the old
      // «pair 12..24px above the island bottom» pin is gone with it. What it protected is now said on the card: the body ends inside the
      // island by the canvas' own 10px bottom air, and nothing of it is cut.
      const cardAir = isl.bottom - card.bottom;
      if (cardAir < 8 || cardAir > 12) bad.push(`${t}: card body ${cardAir.toFixed(1)}px above the island bottom, expected the canvas' 10px air`);
      // …and the pair keeps its place UNDER the command: its air above the card's bottom edge is MEASURED (151.5 px with this command in
      // the canvas' 408 px body) and pinned as a narrow range. A pair floating elsewhere in the card — the defect this section exists for —
      // leaves that range, which an «inside the card» assertion alone can never catch.
      const pairAir = card.bottom - Math.max(allow.bottom, deny.bottom);
      if (!(pairAir >= 148.5 && pairAir <= 154.5)) bad.push(`${t}: the pair rides ${pairAir.toFixed(1)}px above the card's bottom, expected the measured 151.5 (148.5..154.5)`);
      if (Math.round(isl.w) !== CANVAS_W || Math.round(isl.h) !== CANVAS_H) bad.push(`${t}: island ${Math.round(isl.w)}x${Math.round(isl.h)} != the canvas ${CANVAS_W}x${CANVAS_H}`);
      for (const h of await r.hit('#allow, #deny, #card-fold')) if (!h.ok) bad.push(`${t}: ${h.id} covered by ${h.got}`);
      await r.screenshot(`/tmp/bridge-fix-card-${theme}.png`);
    } finally { await r.close(); }
  }
  // other states are the SAME canvas: without the card the overview is 504x460, a question 504x460, a permission question 504x460
  // (K3-15 T10b: the old 150 / 255 / 243 per-state heights are gone; island-nusa-shell-check.cjs pins the same table)
  { const r = await H.open({ sessions: [], quick: true }); try { const [i] = await r.measure('#island'); ran++; if (Math.round(i.w) !== CANVAS_W || Math.round(i.h) !== CANVAS_H) bad.push(`overview island ${i.w}x${i.h} != ${CANVAS_W}x${CANVAS_H}`); } finally { await r.close(); } }
  { const r = await H.open({ question: 'approvalPi' }); try { const [i] = await r.measure('#island'); ran++; if (Math.round(i.w) !== CANVAS_W || Math.round(i.h) !== CANVAS_H) bad.push(`permission (question) island ${i.w}x${i.h} != ${CANVAS_W}x${CANVAS_H}`); } finally { await r.close(); } }
  { const r = await H.open({ question: 'plain' }); try { const [i] = await r.measure('#island'); ran++; if (Math.round(i.w) !== CANVAS_W || Math.round(i.h) !== CANVAS_H) bad.push(`question island ${i.w}x${i.h} != ${CANVAS_W}x${CANVAS_H}`); } finally { await r.close(); } }

  // ── (2) the stray yellow dot
  const compact = p => p.evaluate(() => window.__islandSetState('compact'));
  // R2-duplicate-scenario (T7), revisited for L21 (human «1»): a NEW question opens the folded island by itself, so the toast is no
  // longer what a compact question shows — the scenario now proves THAT (the island opens on a new question, and never a toast), while
  // still driving the warm state the stray-dot pass needs.
  const SCEN = [
    ['compact question, no toast (a new question opens the island)', { question: 'plain', sessions: [] }, async p => {
      // the HOST's state has to be compact too: revealAction reads it, and only then is a new question what opens the island
      await p.evaluate(s => window.__emit('desktop:state', s), snap('compact', null)); await p.waitForTimeout(800);
      await compact(p); await p.waitForTimeout(2300);
    }, true],
    ['compact bridge card', { bridgeCard: true, sessions: [], quick: true }, async p => { await p.evaluate(s => window.__emit('desktop:state', s), snap('expanded', CARD())); await p.waitForTimeout(800); await compact(p); await p.evaluate(s => window.__emit('desktop:state', s), snap('compact', CARD())); await p.waitForTimeout(1500); }, true],
    ['idle', { sessions: [], quick: true }, async p => { await compact(p); await p.waitForTimeout(1200); }, false],
  ];
  for (const theme of ['dark', 'light']) for (const [name, sc, drive, warmDot] of SCEN) {
    const r = await H.open({ ...sc, theme }); const t = `${theme}/${name}`;
    try {
      await drive(r.page); ran++;
      if (name.startsWith('compact question')) {
        // isla-cualquier-lado L21: on the folded disc the pending question is NOT a toast (compact + a new question opens the island).
        const toast = await r.page.evaluate(() => {
          const el = document.getElementById('question-toast'); if (!el) return null;
          const b = el.getBoundingClientRect(), s = getComputedStyle(el);
          return { shown: s.visibility !== 'hidden' && +s.opacity > 0 && b.width > 0 && b.height > 0, box: [b.left, b.top, b.width, b.height].map(Math.round) };
        });
        if (toast && toast.shown) bad.push(`${t}: a toast over the folded disc (${JSON.stringify(toast)})`);
      }
      const f = await flagBox(r.page); if (f.shown) bad.push(`${t}: #compact-flag visible at ${f.box}`);
      const s = await strays(r.page); if (s.length) bad.push(`${t}: stray warm element(s) outside island/toast: ${s.join(' ')}`);
      const dot = await r.page.evaluate(() => { const c = document.getElementById('capsule'); return { pill: c.style.getPropertyValue('--pill-dot'), fit: c.dataset.compactDisc, aft: getComputedStyle(document.getElementById('island'), '::after').content }; });
      if (warmDot && !/sun/i.test(dot.pill)) bad.push(`${t}: pill dot is '${dot.pill}', expected the sun colour`);
      if (!theme.startsWith('x') && dot.fit === 'true' && dot.aft === 'none') bad.push(`${t}: fitted pill lost its own dot`);
      await r.screenshot(`/tmp/bridge-fix-${name.replace(/[^a-z]+/g, '-')}-${theme}.png`);
      if (theme === 'dark') console.log(`  ${t}: pill-dot='${dot.pill}' fit=${dot.fit} flag=${JSON.stringify(f)}`);
      if (name.startsWith('compact question')) {
        // the decided rule (L21 = the 11-nov decision «Que se abra sola, como dice S5»): a NEW question opens the folded island, and the
        // toast never appears for it. The host's own expand verb is what proves the island took it.
        await r.page.evaluate(() => { window.__desktopCalls = []; });
        await r.page.evaluate(id => window.__emit('question:state', { available: true, queued: [], queued_count: 0, deliveries: [], notice: null,
          pending: { id, kind: 'question', agent: 'pi', agent_label: 'Pi', project_name: 'api', text: '¿Otra?', allow_free_text: false,
            options: [{ index: 0, label: 'Sí', description: '' }, { index: 1, label: 'No', description: '' }], expires_at: Date.now() + 600000, free_text_max: 2000 } }),
        '0b3a5c9e-8f27-4d11-9a0e-00000000a0a0');
        await r.page.waitForTimeout(1800);
        const opened = await r.page.evaluate(() => ({ phase: document.getElementById('capsule').dataset.phase,
          expand: (window.__desktopCalls || []).some(c => c && c.action === 'expand'), toast: !document.getElementById('question-toast').hidden }));
        if (!opened.expand || opened.phase !== 'expanded') bad.push(`${t}: a NEW question did not open the folded island (${JSON.stringify(opened)})`);
        if (opened.toast) bad.push(`${t}: a toast showed for a question the island opened (${JSON.stringify(opened)})`);
      }
    } finally { await r.close(); }
  }
  console.log(`island heights with the bridge card: ${JSON.stringify(sizes)}; scenarios run: ${ran}`);
  if (bad.length) { console.error('FAIL island-nusa-bridge-check:\n - ' + bad.join('\n - ')); process.exit(1); }
  console.log('ok island-nusa-bridge-check');
})().catch(e => { console.error(e); process.exit(1); });
