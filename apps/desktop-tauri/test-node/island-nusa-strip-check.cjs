'use strict';
/* HU-057 regression, re-measured by K3-15 T10b (S15): after the finished/notices lane closes, the 32px strip must sit UNDER the card body and
   inside the black card — not left hanging outside it (finishedH was never reset by the paths that clear the lane). The card IS the canvas now
   (504x460), so the strip rides above the pager row at 402..434 instead of the old 150 + 36 = 186 notch.
   Real layout via the geometry harness; 2 notices arrive while expanded (no sessions, so the finished card is allowed). */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-nusa-strip-check: no playwright — NOT a pass'); process.exit(0); }
(async () => {
  for (const theme of ['dark', 'light']) {
    const r = await H.open({ sessions: [], quick: true, theme });
    try {
      const notes = [1, 2].map(i => ({ id: `0b3a5c9e-8f27-4d11-9a0e-00000000009${i}`, kind: 'settled', severity: 'info', title: `Codex terminó ${i}`, agent: 'codex', projectName: 'abito', at: Date.now(), expiresAt: Date.now() + 600000 }));
      await r.page.evaluate(n => window.__emit('desktop:state', { state: 'expanded', notices: n, card: null, request: null, revision: 9, connections: 1 }), notes);
      const seen = [];
      for (const wait of [600, 2500, 3000]) {                       // ~0.6 s (lane open), ~3 s and ~6 s (lane closed, strip left)
        await r.page.waitForTimeout(wait);
        const m = await r.page.evaluate(() => { const b = id => { const e = document.getElementById(id); if (!e) return null; const x = e.getBoundingClientRect(); return { top: x.top, bottom: x.bottom, h: x.height, w: x.width }; };
          return { isl: b('island'), pill: b('notice-pill'), body: b('nusa-body'), strip: document.getElementById('capsule').dataset.noticeStrip, view: document.getElementById('capsule').dataset.noticeView || null }; });
        seen.push(m);
        if (m.strip === 'on' && m.pill && m.pill.h > 0 && !m.view) {
          assert.ok(m.pill.bottom <= m.isl.bottom + 1, `${theme}: the strip stays INSIDE the black card (pill bottom ${m.pill.bottom} vs card bottom ${m.isl.bottom})`);
          // K3-15 T10b: the strip starts where the card body ends (402 in the 504x460 canvas) and stops above the pager row
          assert.ok(Math.abs((m.pill.top - m.isl.top) - 402) <= 1, `${theme}: the strip sits just under the card body (top ${m.pill.top - m.isl.top}, canvas 402)`);
          assert.ok(m.pill.top >= m.body.bottom - 1, `${theme}: and never rides on the body (strip ${m.pill.top} vs body bottom ${m.body.bottom})`);
          assert.ok(m.pill.bottom <= m.isl.bottom - 20, `${theme}: the pager row keeps the last 20px of the card (strip bottom ${m.pill.bottom - m.isl.top})`);
          assert.equal(Math.round(m.isl.h), 460, `${theme}: island = the canvas card (460): no band grows it any more`);
          assert.equal(Math.round(m.isl.w), 504, `${theme}: and the canvas width (504)`);
        }
      }
      const last = seen[seen.length - 1];
      assert.ok(last.strip === 'on' && !last.view && last.pill.h > 0, `${theme}: the scenario really reached «lane closed, strip on»: ${JSON.stringify(last)}`);
    } finally { await r.close(); }
  }
  console.log('island-nusa-strip-check: ok');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
