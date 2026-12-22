'use strict';
/* AVISOS-03 T7 (S2 amended): the real Avisos row of the Isla Consola over the real page (island-geometry-harness).
   - «Abrir carpeta del proyecto» asks the closed `focus_host {target:'gentle-shell', origin:'notice', id}` (ONE payload wrap:
     the host's validated_request reads those three keys and refuses anything else);
   - a click survives a panel refresh (snapshot event / notice-list change) between pointerdown and pointerup;
   - a host refusal is shown next to the notice with the host's own public Spanish reason (never swallowed);
   - preserved: no folder button without a folder, untrusted clicks do nothing, «Ver» and «Descartar» still call the host.
   Run: node test-node/gentle-shell-folder-click-check.cjs */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED gentle-shell-folder-click-check: no playwright — NOT a pass'); process.exit(0); }
const ID = '3f2b8a40-1c2d-4e5f-8a6b-7c8d9e0f1a2b';
const OTHER = '4a1b2c3d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const FOLDER = 'button[aria-label="Abrir la carpeta del proyecto en Gentle Shell"]';
const gsNotice = (extra = {}) => ({ id: ID, kind: 'attention', agent: 'gentle-shell', title: 'Gentle Shell te necesita', detail: 'Espera tu respuesta',
  severity: 'warning', folderOpen: true, projectName: 'prueba-avisos', at: Date.now(), expiresAt: Date.now() + 600000, ...extra });
const flat = { target: 'gentle-shell', origin: 'notice', id: ID };
const focusCalls = page => page.evaluate(() => window.__focusCalls || []);
const refresh = (page, notices) => page.evaluate(rows => window.__TAURI__.core.invoke('desktop_action', { payload: { action: 'snapshot' } })
  .then(snap => window.__emit('desktop:state', { ...snap, notices: rows, revision: (snap.revision || 0) + 1 })), notices);
let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { failed++; console.error('FAIL ' + name + ': ' + e.message); } };

(async () => {
  await test('T7: the folder button asks focus_host with the closed flat payload {target, origin, id}', async () => {
    const r = await H.open({ noticeRows: [gsNotice()], quick: true });
    try {
      await H.goTab(r.page, 'avisos'); await r.page.waitForTimeout(300);
      assert.equal(await r.page.locator(FOLDER).count(), 1, 'the Gentle Shell notice offers opening its folder');
      await r.page.click(FOLDER); await r.page.waitForTimeout(200);
      assert.deepEqual(await focusCalls(r.page), [flat], 'one payload wrap (the host reads target/origin/id at the top level)');
    } finally { await r.close(); }
  });

  await test('T7: a click survives a panel refresh between pointerdown and pointerup', async () => {
    const r = await H.open({ noticeRows: [gsNotice()], quick: true });
    try {
      await H.goTab(r.page, 'avisos'); await r.page.waitForTimeout(300);
      const box = await r.page.locator(FOLDER).boundingBox();
      await r.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await r.page.mouse.down();
      await refresh(r.page, [gsNotice()]); // same notices: a snapshot update
      await r.page.mouse.up(); await r.page.waitForTimeout(200);
      assert.deepEqual(await focusCalls(r.page), [flat], 'the snapshot refresh did not eat the click');
      // and a refresh that really re-renders the row (the notice's own text changes) updates it in place:
      // the same row and button keep receiving the click
      await r.page.evaluate(() => { window.__focusCalls = []; });
      const box2 = await r.page.locator(FOLDER).boundingBox();
      await r.page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
      await r.page.mouse.down();
      await refresh(r.page, [gsNotice({ title: 'Pi terminó su turno' })]);
      await r.page.mouse.up(); await r.page.waitForTimeout(200);
      assert.deepEqual(await focusCalls(r.page), [flat], 'the row refresh did not eat the click');
      assert.equal(await r.page.locator('#nusa-panel .nusa-notice-text').first().textContent(), 'Pi terminó', 'the refresh did update the text in place');
    } finally { await r.close(); }
  });

  await test('T7: a host refusal is shown next to the notice with the host public reason', async () => {
    const reason = 'No sé en qué carpeta del proyecto está esta sesión de Gentle Shell.';
    const r = await H.open({ noticeRows: [gsNotice()], quick: true, focusRefuse: reason });
    try {
      await H.goTab(r.page, 'avisos'); await r.page.waitForTimeout(300);
      await r.page.click(FOLDER);
      await r.page.waitForFunction(t => [...document.querySelectorAll('#nusa-panel .nusa-problem')].some(e => e.textContent === t && e.getBoundingClientRect().height > 0), reason, { timeout: 3000 });
      assert.deepEqual(await focusCalls(r.page), [flat], 'the refused call carried the closed payload');
      assert.equal(await r.page.locator(FOLDER).count(), 1, 'the notice and its button are still there after the refusal');
    } finally { await r.close(); }
  });

  await test('T7: a refusal that arrives after switching tab does not repaint the active view; it shows on the next Avisos render', async () => {
    const reason = 'La carpeta del proyecto de Gentle Shell ya no existe.';
    const r = await H.open({ noticeRows: [gsNotice()], quick: true, focusRefuse: reason, focusRefuseDelay: 400 });
    try {
      await H.goTab(r.page, 'avisos'); await r.page.waitForTimeout(300);
      await r.page.click(FOLDER);
      await r.page.click('#nusa-tab-inicio'); await r.page.waitForTimeout(30); // another tab before the host answers
      assert.equal(await r.page.locator('#nusa-panel .nusa-home').count(), 1, 'Inicio is the active view');
      await r.page.waitForTimeout(700); // the refusal settled while Inicio was active
      assert.equal(await r.page.locator('#nusa-panel .nusa-home').count(), 1, 'the late refusal did not repaint the active tab');
      assert.equal(await r.page.locator('#nusa-panel .nusa-notices, #nusa-panel .nusa-problem').count(), 0, 'no Avisos panel or refusal painted over Inicio');
      await H.goTab(r.page, 'avisos'); await r.page.waitForTimeout(200);
      assert.equal(await r.page.locator('#nusa-panel .nusa-folder-problem').first().textContent(), reason, 'the kept refusal shows next to its notice on the next Avisos render');
      assert.equal(await r.page.locator(FOLDER).count(), 1, 'its notice is still there');
    } finally { await r.close(); }
  });

  await test('T7 preserve: no folder button without a folder, untrusted click ignored, «Ver» and «Descartar» still call the host', async () => {
    const r = await H.open({ noticeRows: [gsNotice({ folderOpen: false }), { ...gsNotice({ id: OTHER, kind: 'finished', agent: 'pi', title: 'Pi terminó su turno', folderOpen: false }) }], quick: true });
    try {
      await H.goTab(r.page, 'avisos'); await r.page.waitForTimeout(300);
      assert.equal(await r.page.locator(FOLDER).count(), 0, 'a notice without a known folder offers no folder button');
      // untrusted clicks never act: synthetic click on «Ver» and on «Descartar» must not reach the host
      await r.page.evaluate(() => { [...document.querySelectorAll('#nusa-panel .nusa-link')].forEach(b => b.click()); });
      await r.page.waitForTimeout(150);
      assert.deepEqual(await r.page.evaluate(() => window.__focusCalls || []), [], 'no focus_host from a script click');
      const acts = () => r.page.evaluate(() => (window.__desktopCalls || []).filter(c => c.action !== 'snapshot'));
      assert.deepEqual(await acts(), [], 'no host call from a script click');
      // trusted «Ver» on the finished notice still asks the host to open it
      await r.page.click('#nusa-panel button.nusa-ver');
      await r.page.waitForTimeout(200);
      const seen = await acts();
      assert.ok(seen.some(c => c.action === 'click' && c.id === OTHER && c.kind === 'finished'), `«Ver» calls desktop_action click: ${JSON.stringify(seen)}`);
      // trusted «Descartar» still dismisses exactly that notice
      await r.page.click('#nusa-panel .nusa-notice:first-child .nusa-dismiss');
      await r.page.waitForTimeout(250);
      const after = await acts();
      assert.ok(after.some(c => c.action === 'dismiss' && c.id === ID), `«Descartar» dismisses that id: ${JSON.stringify(after)}`);
    } finally { await r.close(); }
  });
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
