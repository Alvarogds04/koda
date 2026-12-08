'use strict';
/* K3-15 T4a — S6/S7, design/isla-consola/04-visual-permisos-y-chat.html (D1 composer, D2 «+» menu, adjuntos):
   the composer as ONE rounded card (text line on top, «+» · model · mic · send on one 30px bar), the green
   «+» that opens a menu LIST (Adjuntar archivo · Modelo › · Abitobot ›) with its keyboard contract, and the
   attachment chips above the composer plus the card of a sent message.
   Real DOM, real layout, real Chromium (test-node/island-geometry-harness.cjs): a click is trusted, a file is
   a real File through the page's own picker, and nothing here reaches into the page's internals.
   «Modelo» and «Minikodas» (the bots) have NO data yet (no list of connected models and no per-turn model field in Rust;
   the installed bots are K3-12's rail data), so both rows open nothing and stay declared disabled.
   Run: node test-node/composer-menu-check.cjs */
const assert = require('node:assert/strict');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED composer-menu-check: no playwright — NOT a pass'); process.exit(0); }

// a 1x1 PNG: enough for the page's own downscale to draw a real thumbnail
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR42mP4z8DwHwohFABFzAf5jspQtgAAAABJRU5ErkJggg==', 'base64');

let passed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('ok ' + name); }
  catch (err) { failures.push(name); console.error('FAIL ' + name + '\n     ' + String((err && err.message) || err).split('\n')[0]); }
}

/** The chat, opened by the harness, plus the ONE fake host answer this check needs: the daemon's own id for the
 *  bytes the picker read (`chat_attach_data`). Installed as an init script BEFORE the page's scripts and reloaded,
 *  so the real chat.js calls it; nothing else in the page is touched. */
async function openChat() {
  const r = await H.open({ chat: true });
  await r.page.addInitScript(() => {
    const core = window.__TAURI__ && window.__TAURI__.core;
    if (!core || core.__attachFake) return;
    const original = core.invoke;
    core.__attachFake = true;
    core.invoke = (cmd, args) => {
      if (cmd !== 'chat_attach_data') return original(cmd, args);
      // the page writes one JSON header line, an LF, then the file bytes
      const at = args.indexOf(0x0a);
      const name = JSON.parse(new TextDecoder().decode(args.slice(0, at))).name;
      window.__attachSeq = (window.__attachSeq || 0) + 1;
      return Promise.resolve({ id: `a-${window.__attachSeq}`, name, size: args.length - at - 1, mime: name.endsWith('.png') ? 'image/png' : 'application/pdf' });
    };
  });
  await r.page.reload();
  await r.page.waitForTimeout(600);
  await r.page.evaluate(() => window.__islandSetState('overview'));
  await r.page.evaluate(() => window.__islandSetView('chat', 720, 240));
  await r.page.waitForTimeout(900);
  return r;
}

const state = page => page.evaluate(() => {
  const box = el => { const b = el.getBoundingClientRect(); return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, w: b.width, h: b.height }; };
  const card = document.getElementById('chat-composer');
  const input = document.getElementById('chat-input');
  const bar = document.getElementById('composer-bar');
  const plus = document.getElementById('chat-plus');
  const send = document.getElementById('chat-send');
  const menu = document.getElementById('composer-menu');
  const disc = el => { const s = getComputedStyle(el, '::after'); return { bg: s.backgroundColor, radius: s.borderRadius, w: s.width, h: s.height }; };
  const rows = menu ? [...menu.querySelectorAll('[data-menu-id]')] : [];
  return {
    card: { ...box(card), bg: getComputedStyle(card).backgroundColor, radius: getComputedStyle(card).borderRadius, ring: getComputedStyle(card).boxShadow },
    input: { ...box(input), font: getComputedStyle(input).fontSize, bg: getComputedStyle(input).backgroundColor },
    bar: { ...box(bar), gap: getComputedStyle(bar).gap },
    plus: { ...box(plus), disc: disc(plus), label: plus.getAttribute('aria-label'), expanded: plus.getAttribute('aria-expanded') },
    send: { ...box(send), disc: disc(send), disabled: send.disabled },
    mic: { disc: disc(document.getElementById('chat-mic')) },
    menu: menu ? { ...box(menu), hidden: menu.hidden, display: getComputedStyle(menu).display, role: menu.getAttribute('role'), radius: getComputedStyle(menu).borderRadius, z: getComputedStyle(menu).zIndex, bg: getComputedStyle(menu).backgroundColor } : null,
    rows: rows.map(row => ({ id: row.dataset.menuId, text: row.textContent.trim(), role: row.getAttribute('role'), disabled: row.getAttribute('aria-disabled'), popup: row.getAttribute('aria-haspopup'), focused: row === document.activeElement })),
    model: (() => { const m = document.getElementById('chat-model-line'); return { hidden: m.hidden, text: m.textContent.trim(), h: m.getBoundingClientRect().height, radius: getComputedStyle(m).borderRadius, bg: getComputedStyle(m).backgroundColor }; })(),
    chip: (() => { const s = document.getElementById('chat-attachments'); return { hidden: s.hidden, ...box(s), gap: getComputedStyle(s).gap }; })(),
  };
});

// the chip's parts, read as the DOM the human sees
const chips = page => page.evaluate(() => [...document.querySelectorAll('#chat-attachments .chip-att')].map(chip => ({
  name: (chip.querySelector('.composer-attachment-name') || {}).textContent || '',
  size: (chip.querySelector('.chip-att-size') || {}).textContent || '',
  tile: (chip.querySelector('.att-ic b') || {}).textContent || null,
  tileBox: chip.querySelector('.att-ic') ? chip.querySelector('.att-ic').getBoundingClientRect().width : 0,
  thumb: (chip.querySelector('.thumb img') || {}).getAttribute ? (chip.querySelector('.thumb img') || {}).getAttribute('src') : null,
  remove: (chip.querySelector('.composer-attachment-remove') || {}).getAttribute ? chip.querySelector('.composer-attachment-remove').getAttribute('aria-label') : null,
  top: chip.getBoundingClientRect().top,
})));

(async () => {
  const r = await openChat();
  try {
    const page = r.page;

    await check('D1: the composer is ONE 18px card with a 1px inset ring; the text line sits on top of a 30px bar', async () => {
      const s = await state(page);
      assert.equal(s.card.bg, 'rgba(255, 255, 255, 0.07)', 'the card surface');
      assert.equal(s.card.radius, '18px');
      assert.match(s.card.ring, /inset/, 'the ring is drawn inside the card');
      assert.ok(s.bar.top >= s.input.bottom - 1, `the bar is under the text line (bar ${s.bar.top}, input ${s.input.bottom})`);
      assert.ok(s.bar.h <= 32, `the bar keeps the 30px row, got ${s.bar.h}`);
      assert.equal(s.bar.gap, '6px');
      assert.equal(s.input.bg, 'rgba(0, 0, 0, 0)', 'the card is the field, not a nested box');
      assert.ok(Number.parseFloat(s.input.font) <= 13, `the draft is 12.5px, got ${s.input.font}`);
    });

    await check('D1: «+» and send are green (--go) 30px discs in the 44px hit rings; an empty draft dims send to --faint', async () => {
      const s = await state(page);
      assert.equal(s.plus.disc.bg, 'rgb(184, 255, 46)', '--go');
      assert.equal(s.plus.disc.radius, '50%');
      assert.equal(s.plus.disc.w, '30px', 'the «+» disc is 30px');
      assert.equal(s.send.disc.bg, 'rgb(111, 109, 102)', '--faint while nothing can be sent');
      assert.equal(s.send.disabled, true);
      assert.equal(s.send.disc.radius, '50%');
      assert.equal(s.mic.disc.bg, 'rgba(0, 0, 0, 0)', 'the mic is the green glyph alone');
      assert.ok(s.plus.label && s.plus.label.length > 8, 'the «+» is named');
    });

    await check('D2: «+» opens a LIST menu (role=menu) with Adjuntar archivo · Modelo › · Minikodas › above the card', async () => {
      await page.click('#chat-plus');
      await page.waitForTimeout(150);
      const s = await state(page);
      assert.equal(s.menu.hidden, false);
      assert.equal(s.menu.display, 'flex');
      assert.equal(s.menu.role, 'menu');
      assert.equal(s.menu.radius, '14px');
      assert.equal(s.menu.z, '20');
      assert.ok(s.menu.bottom <= s.card.top + 1, `the popover sits above the card (menu ${s.menu.bottom}, card ${s.card.top})`);
      assert.equal(s.plus.expanded, 'true');
      assert.deepEqual(s.rows.map(x => x.text), ['Adjuntar archivo', 'Modelo', 'Minikodas']);
      assert.deepEqual(s.rows.map(x => x.role), ['menuitem', 'menuitem', 'menuitem']);
      assert.equal(s.rows[0].disabled, null, 'attaching is available');
      assert.equal(s.rows[1].disabled, 'true', 'no list of connected models yet');
      assert.equal(s.rows[2].disabled, 'true', 'no installed Minikodas yet (K3-12 rail data)');
      assert.equal(s.rows[1].popup, 'menu');
      assert.equal(s.rows[2].popup, 'menu');
      assert.equal(s.rows[0].focused, true, 'the first row takes the focus');
      const cols = await page.evaluate(() => getComputedStyle(document.getElementById('composer-menu')).flexDirection);
      assert.equal(cols, 'row', 'the submenu column sits beside the main one');
    });

    await check('D2: Down/End/Home move, Right on a data-less row opens nothing, Left/Escape close and focus returns to «+»', async () => {
      await page.keyboard.press('ArrowDown');
      let s = await state(page);
      assert.equal(s.rows[1].focused, true, 'Down moves to Modelo');
      await page.keyboard.press('End');
      s = await state(page);
      assert.equal(s.rows[2].focused, true, 'End goes to the last row');
      await page.keyboard.press('Home');
      s = await state(page);
      assert.equal(s.rows[0].focused, true, 'Home goes back to the first');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(100);
      s = await state(page);
      assert.equal(s.menu.hidden, false, 'Right on a row with no data opens nothing and leaves the menu open');
      assert.equal(s.rows[1].disabled, 'true');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      s = await state(page);
      assert.equal(s.menu.hidden, true, 'Escape closes the menu');
      assert.equal(s.plus.expanded, 'false');
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'chat-plus', 'focus returns to «+»');
      // Left closes too
      await page.click('#chat-plus');
      await page.waitForTimeout(100);
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(100);
      assert.equal((await state(page)).menu.hidden, true, 'Left closes the menu');
      // Tab closes and moves on
      await page.click('#chat-plus');
      await page.waitForTimeout(100);
      await page.keyboard.press('Tab');
      await page.waitForTimeout(100);
      assert.equal((await state(page)).menu.hidden, true, 'Tab closes the menu');
      // a click outside closes it
      await page.click('#chat-plus');
      await page.waitForTimeout(100);
      await page.mouse.click(60, 60);
      await page.waitForTimeout(150);
      assert.equal((await state(page)).menu.hidden, true, 'a click outside closes the menu');
    });

    await check('D2: a real click on «Adjuntar archivo» opens the page\'s own picker and the file becomes a chip', async () => {
      await page.click('#chat-plus');
      await page.waitForTimeout(120);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-menu-id="attach"]')]);
      await page.waitForTimeout(150);
      assert.equal((await state(page)).menu.hidden, true, 'picking a file closes the menu');
      await chooser.setFiles({ name: 'factura-noviembre.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 informe') });
      await page.waitForTimeout(400);
      const list = await chips(page);
      assert.equal(list.length, 1, JSON.stringify(list));
      assert.equal(list[0].name, 'factura-noviembre.pdf');
      assert.equal(list[0].tile, 'PDF', 'the tile names the extension');
      assert.equal(list[0].tileBox, 24, 'the chip tile is 24px wide');
      assert.equal(list[0].size, '16 B', 'the size is shown, tabular');
      assert.equal(list[0].remove, 'Quitar factura-noviembre.pdf');
      const s = await state(page);
      assert.ok(list[0].top < s.card.top, 'the chips sit above the composer');
      assert.equal(s.chip.hidden, false);
      // removing it clears the chip and asks the daemon to delete its unsent file
      await page.click('#chat-attachments .composer-attachment-remove');
      await page.waitForTimeout(300);
      assert.deepEqual(await chips(page), []);
      const discards = await page.evaluate(() => (window.__allCalls || []).filter(c => c.cmd === 'chat_action' && c.payload && c.payload.action === 'discard').length);
      assert.equal(discards, 1, 'the discarded file is named to the daemon');
    });

    await check('S7: an image attachment shows a real thumbnail (a data: URL the page draws), not a document tile', async () => {
      await page.click('#chat-plus');
      await page.waitForTimeout(120);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-menu-id="attach"]')]);
      await chooser.setFiles({ name: 'ticket.png', mimeType: 'image/png', buffer: PNG });
      await page.waitForTimeout(600);
      const list = await chips(page);
      assert.equal(list.length, 1, JSON.stringify(list));
      assert.equal(list[0].tile, null, 'no document tile for an image');
      assert.match(list[0].thumb || '', /^data:image\//, `the chip draws the image: ${list[0].thumb}`);
      const box = await page.evaluate(() => { const t = document.querySelector('#chat-attachments .thumb'); const b = t ? t.getBoundingClientRect() : null; return b ? { w: b.width, h: b.height } : null; });
      assert.deepEqual(box, { w: 40, h: 30 }, 'a 40x30 thumbnail');
      await page.click('#chat-attachments .composer-attachment-remove');
      await page.waitForTimeout(200);
    });

    await check('S7/D1: the sent bubble carries the attachment card and the model chip shows the engine\'s model', async () => {
      await page.evaluate(() => window.__emit('chat:state', {
        conversation_id: 'c-1', availability: { state: 'ready', message: 'El motor de Koda está listo.' }, active_turn: null,
        engine_model: { id: 'claude-sonnet-4-5', name: 'Sonnet 4.5' },
        turns: [{ turn_id: 't-1', seq: 1, state: 'completed', user_text: 'mirá esto', reply: 'listo',
          attachments: [{ name: 'factura-noviembre.pdf', size: 2048, mime: 'application/pdf' }] }],
      }));
      await page.waitForTimeout(400);
      const card = await page.evaluate(() => {
        const li = document.querySelector('#chat-log li.attachments');
        if (!li) return null;
        const block = li.querySelector('.message-attachments');
        const row = li.querySelector('.message-attachment');
        const b = block.getBoundingClientRect();
        return {
          pad: getComputedStyle(block).padding, radius: getComputedStyle(block).borderRadius,
          w: b.width, tile: (row.querySelector('.att-ic b') || {}).textContent || null,
          name: (row.querySelector('.message-attachment-name') || {}).textContent || '',
          size: (row.querySelector('.message-attachment-size') || {}).textContent || '',
          inView: b.bottom <= document.getElementById('chat-composer').getBoundingClientRect().top + 1,
        };
      });
      assert.ok(card, 'the message drew its attachment card');
      assert.equal(card.pad, '6px', 'the card sits in a padded block');
      assert.equal(card.radius, '16px');
      assert.equal(card.tile, 'PDF');
      assert.equal(card.name, 'factura-noviembre.pdf');
      assert.equal(card.size, '2,0 kB');
      const s = await state(page);
      assert.equal(s.model.hidden, false, 'the model chip is shown once the engine says which model answers');
      assert.equal(s.model.text, 'Sonnet 4.5');
      assert.equal(s.model.h, 24, 'the chip is 24px high');
      assert.equal(s.model.radius, '12px');
      assert.equal(s.model.bg, 'rgba(255, 255, 255, 0.09)');
    });
  } finally { await r.close(); }

  console.log(`\ncomposer-menu-check: ${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch(e => { console.error('FAIL composer-menu-check:', (e && e.stack) || e); process.exit(1); });
