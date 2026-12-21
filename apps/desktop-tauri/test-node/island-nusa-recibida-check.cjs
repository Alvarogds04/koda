'use strict';
/* HU-075 «Recibida»: answering a question shows ONE clear confirmation in the Nusa notch (human, v0.3.0-preview.4:
   «cuando se la mando y manda recibido sale muy mal el UI UX»). Real layout (island-geometry-harness), dark and light, REAL mouse click.
   Pure parts live in island-nusa-takeover-check (takeoverTitle); this file measures what the human sees.
   Tolerances: centre x ±2px, centre y ±3px; exit pixels: max LUMINANCE diff <= 40 (the veil's own 0.4→0 opacity fade is still running, measured 28; a beige/white ghost panel is >100) over the former card's top band (the black notch is #000; the veil follows the island state), leaving out the Koda sprites the page measured (the sheet animates). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-nusa-recibida-check: no playwright — NOT a pass'); process.exit(0); }

const SNAP = () => {
  const b = e => { if (!e) return null; const x = e.getBoundingClientRect(); return { l: x.left, t: x.top, r: x.right, b: x.bottom, w: x.width, h: x.height }; };
  const vis = e => { if (!e) return false; for (let n = e; n && n !== document.body; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity < .05) return false; } const x = e.getBoundingClientRect(); return x.width > 0 && x.height > 0; };
  const $ = id => document.getElementById(id), c = $('capsule').dataset, q = $('question'), st = $('question-state'), note = $('question-state-note');
  const k = document.querySelector('.koda-sprite[data-koda-slot="nusa"]');
  return { q: c.question, oc: c.outcome, isl: b($('island')), qBox: b(q), qVis: vis(q), state: vis(st) ? { box: b(st), text: st.textContent.trim() } : null,
    note: vis(note) ? { box: b(note), text: note.textContent.trim() } : null, title: $('nusa-title').textContent, koda: k && vis(k) ? { box: b(k), anim: k.dataset.anim } : null,
    askerDot: vis(document.querySelector('#question-asker .dot')) };
};
const grab = async (page, file) => { const buf = await page.screenshot({ path: file, clip: { x: 0, y: 0, width: 752, height: 270 } }); return buf; };
async function sequence(theme, pre = {}) {
  const r = await H.open({ question: 'plain', sessions: [], theme, ...pre });
  try {
    await r.page.waitForTimeout(2600); // the island's own greeting beat (saludar) is over before the human answers
    const pendingH = await r.page.evaluate(() => Math.round(document.getElementById('island').getBoundingClientRect().height));
    const opt = await r.page.$('#question-options .q-option'); const bb = await opt.boundingBox();
    const t0 = Date.now(); await r.page.mouse.click(bb.x + bb.width / 2, bb.y + 10);
    // welcome-home: the click leaves the mouse where the option was, which is over a dock icon of the new Inicio; a hovered icon draws its label over
    // the state line. Take the pointer away at once so BOTH frames compared below (first after the exit, steady) are the Inicio at rest.
    await r.page.mouse.move(2, 2);
    const rows = []; const shots = {}; let exitShot = null, lastOutcomeShot = null, firstAfter = null;
    for (let i = 0; i < 46; i++) {
      await r.page.waitForTimeout(100);
      const s = await r.page.evaluate(SNAP); s.ms = Date.now() - t0; rows.push(s);
      if (s.q === 'outcome') {
        if (!shots.a && s.ms >= 280) shots.a = await grab(r.page, `/tmp/recibida-${theme}-300ms.png`);
        if (!shots.b && s.ms >= 1500) shots.b = await grab(r.page, `/tmp/recibida-${theme}-1500ms.png`);
        lastOutcomeShot = await r.page.screenshot({ clip: { x: 0, y: 0, width: 752, height: 270 } });
      } else if (rows.some(x => x.q === 'outcome') && !firstAfter) { firstAfter = await grab(r.page, `/tmp/recibida-${theme}-exit-first.png`); fs.writeFileSync(`/tmp/recibida-${theme}-last-outcome.png`, lastOutcomeShot); }
    }
    // Koda painted: the same box with and without the sprite must differ (sampled while the outcome shows)
    const steady = await r.page.screenshot({ clip: { x: 0, y: 0, width: 752, height: 270 } });
    // K3-15 T5a (measured 10-dic): the Inicio's Koda is not the only sprite on screen — the Abitobots rail lists the agent «Koda»,
    // whose disc says the same character — so the pixel comparison leaves out EVERY sprite box the page really draws, measured here
    // and never hardcoded (the canvas moved the Inicio Koda from x342..410 to x364..428, and a pinned box let its animated edge
    // (18px) count as a ghost).
    const sprites = await r.page.evaluate(() => [...document.querySelectorAll('.koda-sprite')]
      .map(e => { const b = e.getBoundingClientRect(), s = getComputedStyle(e); return { l: b.left, t: b.top, r: b.right, b: b.bottom, vis: s.visibility, op: s.opacity }; })
      .filter(x => x.r > x.l && x.b > x.t && x.vis !== 'hidden' && x.op !== '0')
      .map(x => ({ l: x.l, t: x.t, r: x.r, b: x.b })));
    return { rows, pendingH, firstAfter, steady, sprites, r: null };
  } finally { await r.close(); }
}
async function kodaPainted(theme) {
  const r = await H.open({ question: 'plain', sessions: [], theme });
  try {
    await r.page.waitForTimeout(2600);
    const opt = await r.page.$('#question-options .q-option'); const bb = await opt.boundingBox(); await r.page.mouse.click(bb.x + bb.width / 2, bb.y + 10);
    await r.page.waitForFunction(() => document.getElementById('capsule').dataset.question === 'outcome' && document.getElementById('capsule').dataset.outcome === 'answered', null, { timeout: 3000 });
    await r.page.waitForTimeout(300);
    const k = await r.page.evaluate(() => { const e = document.querySelector('.koda-sprite[data-koda-slot="nusa"]'); const x = e.getBoundingClientRect(); return { x: x.left, y: x.top, width: x.width, height: x.height }; });
    const a = await r.page.screenshot({ clip: k });
    await r.page.evaluate(() => { document.querySelector('.koda-sprite[data-koda-slot="nusa"]').style.visibility = 'hidden'; });
    const b = await r.page.screenshot({ clip: k });
    return Buffer.compare(a, b) !== 0;
  } finally { await r.close(); }
}

(async () => {
  const bad = [];
  for (const theme of ['dark', 'light']) {
    const { rows, pendingH, firstAfter, steady, sprites } = await sequence(theme);
    const oc = rows.filter(x => x.q === 'outcome' && x.oc === 'answered' && x.state);
    assert.ok(oc.length >= 10, `${theme}: the «Recibida» outcome must show for a while (${oc.length} samples)`);
    // (1) the card spans the notch
    for (const s of oc) if (s.qBox.w < s.isl.w - 24) { bad.push(`${theme}: card ${Math.round(s.qBox.w)}px wide in a ${s.isl.w}px notch @${s.ms}ms`); break; }
    // (2) text group centred right of Koda's column, vertically in the body
    for (const s of oc) {
      const g = [s.state.box, s.note && s.note.box].filter(Boolean);
      const l = Math.min(...g.map(x => x.l)), rr = Math.max(...g.map(x => x.r)), t = Math.min(...g.map(x => x.t)), bt = Math.max(...g.map(x => x.b));
      const cx = (l + rr) / 2, wantX = (s.isl.l + 112 + s.isl.r - 16) / 2, cy = (t + bt) / 2, wantY = (s.isl.t + 34 + s.isl.b) / 2;
      if (Math.abs(cx - wantX) > 2) { bad.push(`${theme}: text centre x ${cx.toFixed(1)} want ${wantX.toFixed(1)} ±2 @${s.ms}ms`); break; }
      if (Math.abs(cy - wantY) > 3) { bad.push(`${theme}: text centre y ${cy.toFixed(1)} want ${wantY.toFixed(1)} ±3 @${s.ms}ms`); break; }
    }
    // (3) Koda: inside the island and happy
    for (const s of oc) {
      if (!s.koda) { bad.push(`${theme}: no visible Koda in the outcome @${s.ms}ms`); break; }
      const k = s.koda.box, i = s.isl;
      if (k.l < i.l || k.t < i.t || k.r > i.r || k.b > i.b) { bad.push(`${theme}: Koda outside the island`); break; }
    }
    if (!oc.filter(s => s.ms >= 300).every(s => s.koda && s.koda.anim === 'feliz')) bad.push(`${theme}: Koda not 'feliz' once Recibida is under way (saw ${[...new Set(oc.map(s => s.koda && s.koda.anim))]})`);
    if (!(await kodaPainted(theme))) bad.push(`${theme}: Koda paints nothing during Recibida (covered)`);
    // (4) header and phrase
    for (const s of oc) { if (s.title !== 'Recibida') { bad.push(`${theme}: header «${s.title}» during Recibida`); break; } }
    if (!oc.some(s => s.note && s.note.text.includes('Pi sigue con tu respuesta'))) bad.push(`${theme}: no «Pi sigue con tu respuesta» phrase (${JSON.stringify(oc[oc.length - 1].note)})`);
    // (5) height: AVISOS-03 T13 (S9) + HU-075 — the pending card has its CONTENT's height (not the canvas), «Recibida» keeps that same
    // height, and once the outcome ends the island returns to the resting canvas card
    const ex = rows.findIndex((s, i) => i > 0 && s.q === '' && rows.slice(0, i).some(x => x.q === 'outcome'));
    assert.ok(ex > 0, `${theme}: the outcome must end by itself`);
    const hs = []; for (const s of rows.slice(0, ex)) { const h = Math.round(s.isl.h); if (hs[hs.length - 1] !== h) hs.push(h); }
    if (hs.length !== 1 || hs[0] !== pendingH) bad.push(`${theme}: island heights ${hs.join('→')} during the question (want ${pendingH} throughout)`);
    if (Math.round(rows[rows.length - 1].isl.h) !== 460) bad.push(`${theme}: island back to the resting canvas after the outcome (${rows[rows.length - 1].isl.h})`);
    // (6) exit: no ghost from the first sample after the outcome
    for (const s of rows.slice(ex)) { if (s.qVis) { bad.push(`${theme}: #question still visible after the outcome (@${s.ms}ms)`); break; } if (s.askerDot) { bad.push(`${theme}: loose dot after the outcome`); break; } }
    // pixels: the former card region equals the steady Inicio (Koda/clock animate, so compare the card region right of the gutter, below the header)
    const diff = await pixelDiff(firstAfter, steady, sprites);
    if (diff > 40) bad.push(`${theme}: first frame after exit differs from steady Inicio by ${diff.toFixed(0)} (max luminance) in the former card's top band`);
    console.log(`  ${theme}: pending ${pendingH}, heights ${hs.join('→')} → resting ${Math.round(rows[rows.length - 1].isl.h)}, ${oc.length} outcome samples, exit diff ${diff}`);
  }
  // (7) the other outcomes render the same centred word in the same full-width card
  for (const word of ['busy', 'expired', 'cancelled', 'disconnected', 'human_cancelled', 'rejected']) {
    const r = await H.open({ question: 'plain', sessions: [], theme: 'dark' });
    try {
      await r.page.waitForTimeout(1500);
      await r.page.evaluate(w => window.__emit('question:state', { available: true, pending: null, queued: [], queued_count: 0, deliveries: [], notice: w }), word);
      await r.page.waitForFunction(() => document.getElementById('capsule').dataset.question === 'outcome', null, { timeout: 3000 });
      await r.page.waitForTimeout(300);
      const s = await r.page.evaluate(SNAP);
      if (!s.state) { bad.push(`${word}: no outcome word shown`); continue; }
      if (s.qBox.w < s.isl.w - 24) bad.push(`${word}: card ${Math.round(s.qBox.w)}px wide`);
      const cx = (s.state.box.l + s.state.box.r) / 2, wantX = (s.isl.l + 112 + s.isl.r - 16) / 2;
      if (Math.abs(cx - wantX) > 2) bad.push(`${word}: word centre x ${cx.toFixed(1)} want ${wantX.toFixed(1)}`);
      if (s.note) bad.push(`${word}: phrase shown (only «Recibida» has one)`);
      if (s.title !== s.state.text) bad.push(`${word}: header «${s.title}» != word «${s.state.text}»`);
    } finally { await r.close(); }
  }
  assert.deepEqual(bad, [], `Recibida:\n${bad.join('\n')}`);
  console.log('island-nusa-recibida-check: ok');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });

// decode two PNG screenshots in a throwaway page canvas and return the max LUMINANCE diff over the former card's top band (x 20..600, y 36..76:
// past the header, above the veil gradient), leaving out the Koda sprite boxes the page measured
async function pixelDiff(a, b, sprites) {
  const { chromium } = H.findPlaywright();
  const br = await chromium.launch(); const p = await br.newPage();
  try {
    return await p.evaluate(async ([x, y, sp]) => {
      const load = u => new Promise(res => { const i = new Image(); i.onload = () => res(i); i.src = u; });
      const g = async u => { const i = await load(u); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const t = c.getContext('2d'); t.drawImage(i, 0, 0); return t.getImageData(20, 36, 580, 40).data; };
      const A = await g('data:image/png;base64,' + x), B = await g('data:image/png;base64,' + y); let m = 0;
      // welcome-home: Koda animates (its frame changes every ~166 ms and an idle beat swaps the whole sheet row) and there is now more
      // than one of it (the Inicio's and the rail's): compare everything EXCEPT the sprite boxes the page measured (+2px), so the check
      // still catches a ghost of the former card anywhere else.
      // K3-15 T5a (measured 10-dic): the difference is LUMINANCE, not each channel. The rail is drawn the very frame the take-over ends,
      // and Chromium renders its text first with greyscale antialiasing and then with LCD subpixel antialiasing: 38 px of the static «K»
      // of the rail moved by up to 82 per channel with the luminance within 23, which is a rasterisation artefact and never a ghost.
      // A ghost is a PANEL (another colour and another lightness: a beige card over the black notch is >100 luminance), so the 40 ceiling
      // keeps its power while the subpixel fringing cannot reach it.
      const lum = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
      for (let px = 0; px < A.length / 4; px++) {
        const cx = 20 + (px % 580), cy = 36 + Math.floor(px / 580);
        if (sp.some(k => cx >= k.l - 2 && cx <= k.r + 2 && cy >= k.t - 2 && cy <= k.b + 2)) continue;
        m = Math.max(m, Math.abs(lum(A, px * 4) - lum(B, px * 4)));
      }
      return m;
    }, [a.toString('base64'), b.toString('base64'), sprites]);
  } finally { await br.close(); }
}
