'use strict';
/* AVISOS-03 T13 (S9; human 21-dic: «que los avisos como sale en la foto sea del tamaño del cuadro rojo si es que no van a ocupar
   mas tamaño en koda»). The expanded question/permission card has the height of its CONTENT: no ~45 % empty strip below the
   buttons, clamped between the body floor (148 + 52 = 200) and the canvas (460, or the room the work area leaves). A content that
   needs more grows up to the canvas and scrolls; a shorter one relaxes back; the reported island shape (input region and
   placement) follows the drawn card. Measured in real layout (island-geometry-harness, Playwright).
   Run: node test-node/island-content-height-check.cjs */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-content-height-check: no playwright — NOT a pass'); process.exit(0); }

const CANVAS_H = 460, MIN_ISLAND_H = 200, SHORT_MAX = Math.round(CANVAS_H * 0.75), MAX_GAP = 30;
const id = n => `0b3a5c9e-8f27-4d11-9a0e-${String(n).padStart(12, '0')}`;
const approval = (n, command) => ({ id: id(n), kind: 'question', agent: 'claude-code', agent_label: 'Claude Code', project_name: 'api',
  text: `Claude Code asks permission: Bash: ${command}`, options: [{ index: 0, label: 'Allow once', description: '' }, { index: 1, label: 'Deny', description: '' }],
  allow_free_text: false, expires_at: Date.now() + 600000, free_text_max: 2000 });
const emitQuestion = (page, pending) => page.evaluate(p => window.__emit('question:state', {
  available: true, notice: null, queued: [], queued_count: 0, deliveries: [], pending: p }), pending);
const measure = page => page.evaluate(() => {
  const isl = document.getElementById('island').getBoundingClientRect();
  const q = document.getElementById('question'), qb = q.getBoundingClientRect();
  const ink = [...q.querySelectorAll('*')].filter(el => {
    const b = el.getBoundingClientRect(), s = getComputedStyle(el);
    return b.width > 2 && b.height > 2 && s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0 && !el.closest('[hidden], .sr-only');
  }).map(el => el.getBoundingClientRect().bottom);
  const shapes = (window.__shapes || []).filter(s => s.settled);
  const inkBottom = Math.max(qb.top, ...ink);
  return { islandH: Math.round(isl.height), islandW: Math.round(isl.width), qTop: Math.round(qb.top), qBottom: Math.round(qb.bottom),
    inkBottom: Math.round(inkBottom), gap: Math.round(isl.bottom - inkBottom),
    scrolls: q.scrollHeight > q.clientHeight + 1, shapeH: shapes.length ? shapes[shapes.length - 1].h : null };
});
const checkFit = (name, m, max) => {
  assert.ok(m.islandH >= MIN_ISLAND_H && m.islandH <= max, `${name}: island ${m.islandH} within [${MIN_ISLAND_H}, ${max}]`);
  assert.ok(m.gap >= 4 && m.gap <= MAX_GAP, `${name}: the content ends ${m.gap}px above the island's bottom (no empty strip)`);
  assert.ok(m.qBottom <= m.islandH, `${name}: #question ${m.qBottom} stays inside the island ${m.islandH}`);
};

(async () => {
  // 1. a short Claude Code permission (the human's screenshot): the card fits its content, far shorter than the old fixed 460
  const r = await H.open({ question: 'approval', quick: true });
  try {
    const short = await measure(r.page);
    checkFit('permission', short, SHORT_MAX);
    assert.ok(short.islandH < CANVAS_H, `permission: ${short.islandH} is shorter than the canvas ${CANVAS_H}`);
    assert.ok(short.shapeH !== null && Math.abs(short.shapeH - short.islandH) <= 1, `permission: the reported shape (${short.shapeH}) follows the drawn card (${short.islandH})`);
    // 2. a long command needs more: the card grows up to the canvas and scrolls inside it
    const longCmd = Array.from({ length: 30 }, (_, i) => `echo line-${i} &&`).join('\n') + ' true';
    await emitQuestion(r.page, approval(2, longCmd));
    await r.page.waitForTimeout(700);
    const long = await measure(r.page);
    assert.equal(long.islandH, CANVAS_H, `long command: grows to the canvas (got ${long.islandH})`);
    assert.ok(long.scrolls, 'long command: the card scrolls inside the canvas');
    // 3. the content shrinks again: so does the card
    await emitQuestion(r.page, approval(3, 'touch /tmp/avisos03-t13-proof'));
    await r.page.waitForTimeout(700);
    const again = await measure(r.page);
    checkFit('permission after the long one', again, SHORT_MAX);
    assert.ok(again.islandH < CANVAS_H, 'the card relaxes back to the new content');
    // 4. a short work area keeps the card inside it
    await r.page.setViewportSize({ width: 792, height: 268 });
    await r.page.waitForTimeout(700);
    const clamped = await measure(r.page);
    assert.ok(clamped.islandH <= 240, `short work area: the card is clamped to ${clamped.islandH} <= 240`);
  } finally { await r.close(); }

  // 5. a ceiling that changes (the work area grows or shrinks) refits the card even when the content is unchanged: a long question
  //    fitted to a small ceiling grows into the room that appears, and shrinks back when it goes away
  const g = await H.open({ question: 'approval', quick: true, screenH: 300 });
  try {
    const longCmd = Array.from({ length: 30 }, (_, i) => `echo line-${i} &&`).join('\n') + ' true';
    await emitQuestion(g.page, approval(4, longCmd));
    await g.page.waitForTimeout(700);
    const small = await measure(g.page);
    assert.equal(small.islandH, 272, `small work area: card fits the ceiling (got ${small.islandH})`);
    await g.page.evaluate(() => {
      Object.defineProperty(window.screen, 'availHeight', { configurable: true, get: () => 460 });
      window.dispatchEvent(new Event('resize'));
    });
    await g.page.waitForTimeout(700);
    const raised = await measure(g.page);
    assert.equal(raised.islandH, 432, `raised work area: the card grows into the new ceiling (got ${raised.islandH})`);
    assert.ok(raised.islandH > small.islandH, 'raising the ceiling grows the card without any content change');
    await g.page.evaluate(() => {
      Object.defineProperty(window.screen, 'availHeight', { configurable: true, get: () => 300 });
      window.dispatchEvent(new Event('resize'));
    });
    await g.page.waitForTimeout(700);
    const lowered = await measure(g.page);
    assert.equal(lowered.islandH, small.islandH, `lowered work area: the card shrinks back to the ceiling (got ${lowered.islandH})`);
  } finally { await g.close(); }

  // 6. a plain question also fits (no empty strip below Omitir)
  const p = await H.open({ question: 'plain', quick: true });
  try {
    const m = await measure(p.page);
    checkFit('plain question', m, CANVAS_H);
    assert.ok(m.islandH < CANVAS_H, `plain: ${m.islandH} fits its content instead of drawing the canvas`);
  } finally { await p.close(); }

  // 6. the widest question (options + «Otra») grows as far as the canvas allows, never past it
  const q = await H.open({ question: 'multi', quick: true });
  try {
    const m = await measure(q.page);
    checkFit('multi question', m, CANVAS_H);
  } finally { await q.close(); }

  console.log('island-content-height-check: ok');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
