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
  await r.page.evaluate(() => window.__islandSetView('chat', 504, 460));
  await r.page.waitForTimeout(900);
  return r;
}

const ensureMenu = async page => {
  if (!(await page.evaluate(() => !document.getElementById('composer-menu').hidden))) { await page.click('#chat-plus'); await page.waitForTimeout(120); }
};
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
    menu: menu ? { ...box(menu), hidden: menu.hidden, display: getComputedStyle(menu).display, role: menu.getAttribute('role'), radius: getComputedStyle(menu).borderRadius, z: getComputedStyle(menu).zIndex, bg: getComputedStyle(menu).backgroundColor, cascade: menu.classList.contains('pm-cascade') } : null,
    panel: (() => {
      const p = menu && menu.querySelector('.pm-sub');
      if (!p) return null;
      const note = p.querySelector('.pm-empty');
      return { ...box(p), id: p.id, role: p.getAttribute('role'), labelledby: p.getAttribute('aria-labelledby'), text: p.textContent.trim(), noteId: note ? note.id : null, radius: getComputedStyle(p).borderRadius, roles: [...p.children].map(x => x.getAttribute('role')), actions: [...p.querySelectorAll('button, [tabindex]')].length };
    })(),
    rows: rows.map(row => ({ id: row.dataset.menuId, text: row.textContent.trim(), role: row.getAttribute('role'), disabled: row.getAttribute('aria-disabled'), popup: row.getAttribute('aria-haspopup'), controls: row.getAttribute('aria-controls'), describedby: row.getAttribute('aria-describedby'), focused: row === document.activeElement })),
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

    await check('D2: «+» opens a LIST menu (role=menu) with Adjuntar archivo · Modelo › · Abitobot › above the card', async () => {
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
      // K3-15 T5c (S6, ODD L16): the bots row wears the human's own copy «Abitobot ›». From→to: the T4a label was
      // «Minikodas», the app's internal word; the human renamed what the menu offers and the chevron now lives IN the label
      // (one text node, so the visible copy is exactly «Abitobot ›»), so both submenu rows end in the board's «›».
      assert.deepEqual(s.rows.map(x => x.text), ['Adjuntar archivo', 'Modelo ›', 'Abitobot ›']);
      assert.deepEqual(s.rows.map(x => x.role), ['menuitem', 'menuitem', 'menuitem']);
      assert.equal(s.rows[0].disabled, null, 'attaching is available');
      // K3-15 T4a correction (native review R3-001): both rows are ENABLED — they open a panel that shows the missing
      // data. This REPLACES the previous «both rows are aria-disabled» pin on purpose; the cascade check below owns it.
      assert.equal(s.rows[1].disabled, null, 'Modelo opens its panel');
      assert.equal(s.rows[2].disabled, null, 'Abitobot opens its list');
      // REG-001: with no menuitems the popup is a group, so the trigger is a disclosure (expanded + controls), not a menu.
      assert.equal(s.rows[1].popup, null, 'the model panel has no items yet: a group popup is not aria-haspopup=menu');
      // K3-15 T5c: from→to — the bots row now HOLDS the model's list, so its popup really is a menu-like listbox and its
      // trigger announces it. The T4a pin «null» belonged to the data-less row that this unit filled.
      assert.equal(s.rows[2].popup, 'menu', 'the bots row announces the list it opens');
      assert.equal(s.rows[1].controls, 'pm-sub-model');
      assert.equal(s.rows[2].controls, 'pm-sub-bot');
      assert.equal(s.rows[0].focused, true, 'the first row takes the focus');
      const cols = await page.evaluate(() => getComputedStyle(document.getElementById('composer-menu')).flexDirection);
      assert.equal(cols, 'row', 'the submenu column sits beside the main one');
    });

    await check('D2: Down/End/Home move, Left/Escape close and focus returns to «+»', async () => {
      await page.keyboard.press('ArrowDown');
      let s = await state(page);
      assert.equal(s.rows[1].focused, true, 'Down moves to Modelo');
      await page.keyboard.press('End');
      s = await state(page);
      assert.equal(s.rows[2].focused, true, 'End goes to the last row');
      await page.keyboard.press('Home');
      s = await state(page);
      assert.equal(s.rows[0].focused, true, 'Home goes back to the first');
      // (the corregido: «Right» belongs to the cascade check below — here it would open the panel mid-way)
      await page.keyboard.press('ArrowDown');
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

    await check('D2: «Modelo» opens its CASCADE panel and says, in one line, that nothing is connected yet', async () => {
      const row = () => page.evaluate(() => (document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.menuId : null));
      const arrows = () => page.evaluate(() => [...document.querySelectorAll('#composer-menu [data-menu-id][data-menu-submenu]')].map(x => x.getAttribute('aria-expanded')));
      await ensureMenu(page);
      await page.click('[data-menu-id="model"]');
      await page.waitForTimeout(150);
      let s = await state(page);
      assert.equal(s.menu.hidden, false, 'opening a submenu never closes the menu');
      assert.equal(s.menu.cascade, true, 'the cascade layout');
      assert.ok(s.panel, 'the side panel is drawn next to the main column');
      assert.equal(s.panel.role, 'group', 'no menuitems, so no menu role');
      assert.equal(s.panel.id, 'pm-sub-model');
      assert.equal(s.panel.labelledby, 'pm-label-model', 'labelled by its own row');
      assert.equal(s.panel.text, 'Aún no hay modelos conectados', 'the empty state is the one visible line');
      assert.equal(s.panel.noteId, 'pm-note-model', 'the line has its own id, for the trigger to point at');
      assert.deepEqual(s.panel.roles, [null], 'one plain text line, nothing to choose');
      assert.equal(s.panel.actions, 0, 'not focusable as an action');
      assert.equal(s.rows[1].describedby, 'pm-note-model', 'the trigger keeps the focus and names the reason');
      assert.equal(s.panel.radius, '12px');
      assert.ok(s.panel.top <= s.menu.bottom && s.panel.bottom >= s.menu.top, 'beside the main column, not under it');
      assert.deepEqual(await arrows(), ['true', 'false'], 'aria-expanded reflects the open panel');
      assert.equal(await row(), 'model', 'the parent row keeps the focus');
      // the arrows belong to the open panel: they never fall back into the main column
      await page.keyboard.press('ArrowDown');
      assert.equal(await row(), 'model', 'Down stays with the open panel, it does not jump to the next row');
      await page.keyboard.press('ArrowUp');
      assert.equal(await row(), 'model', 'and neither does Up');
      // Left closes the panel only, back on its row; the main column takes the arrows again
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(100);
      s = await state(page);
      assert.equal(s.panel, null, 'Left closes the panel');
      assert.equal(s.menu.hidden, false, 'the menu stays open');
      assert.equal(await row(), 'model', 'focus returns to the parent row');
      assert.equal(s.rows[1].describedby, null, 'and the trigger stops describing a closed panel');
      await page.keyboard.press('ArrowDown');
      assert.equal(await row(), 'bot', 'Down moves again once no panel is open');
      // K3-15 T5c: the bots row no longer shows an empty line — it opens the model's list (the item shape is owned by the T5c
      // checks below). From→to: the T4a pin was the «Aún no hay Minikodas para mencionar» group.
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(200);
      s = await state(page);
      assert.equal(s.panel && s.panel.role, 'group');
      assert.equal(s.panel && s.panel.labelledby, 'pm-label-bot');
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#pm-sub-bot [role="option"]')].map(o => o.dataset.itemId)),
        await page.evaluate(() => window.AbitoBots.bots().map(b => String(b.id).split(':').pop())), 'the panel lists the model\'s bots');
      assert.equal(await page.evaluate(() => !!(document.querySelector('#pm-sub-bot .pm-find'))), true, 'and offers its filter');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      s = await state(page);
      assert.equal(s.panel, null, 'Escape closes the open panel FIRST');
      assert.equal(s.menu.hidden, false, 'never the menu at that step');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);
      s = await state(page);
      assert.equal(s.menu.hidden, true, 'the second Escape closes the menu');
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'chat-plus', 'and focus returns to «+»');
    });

    await check('D2: the pure builder gives a GROUP while there are no items and a MENU of menuitemradio rows once there are', async () => {
      const built = await page.evaluate(() => {
        const M = window.AbitoComposerMenu;
        const none = M.buildPanel(document, { id: 'model', label: 'Modelo', items: [], empty: 'x' });
        const some = M.buildPanel(document, { id: 'model', label: 'Modelo', items: [{ label: 'Uno', checked: true }, { label: 'Dos' }] });
        const picker = M.buildPanel(document, { id: 'bot', label: 'Abitobot', picker: true, items: [{ id: 'casa', label: 'Casa' }] });
        const roles = el => [...el.children].map(x => x.getAttribute('role'));
        return { noneRole: none.getAttribute('role'), noneRoles: roles(none), someRole: some.getAttribute('role'), someRoles: roles(some), checked: [...some.children].map(x => x.getAttribute('aria-checked')),
          pickerRole: picker.getAttribute('role'), pickerRoles: roles(picker), pickerOptions: [...picker.querySelectorAll('[role="option"]')].map(o => o.dataset.itemId), pickerFind: !!picker.querySelector('.pm-find') };
      });
      assert.equal(built.noneRole, 'group', 'an ARIA menu with no menuitems is not a menu');
      assert.deepEqual(built.noneRoles, [null]);
      assert.equal(built.someRole, 'menu', 'data turns the panel into a menu');
      assert.deepEqual(built.someRoles, ['menuitemradio', 'menuitemradio']);
      assert.deepEqual(built.checked, ['true', 'false'], 'the chosen one is checked');
      // K3-15 T5c: a picker row is a group with a listbox of options (a value to insert, not a radio to check), and it has no
      // field unless the page hands a filter over.
      assert.equal(built.pickerRole, 'group');
      assert.deepEqual(built.pickerRoles, ['listbox', null], 'the listbox and the line a miss shows: no field without a filter');
      assert.deepEqual(built.pickerOptions, ['casa']);
      assert.equal(built.pickerFind, false, 'no filter, no field');
    });

    await check('D2/R3-001: Right only steps INTO a submenu — on «Adjuntar archivo» it never fires the picker', async () => {
      await ensureMenu(page);
      // the page's picker is its own hidden file input: count the clicks it receives instead of intercepting a real
      // file chooser (a listener that ignores it leaves the chooser pending and makes the next one miss)
      await page.evaluate(() => {
        window.__origInputClick = HTMLInputElement.prototype.click;
        window.__picker = 0;
        HTMLInputElement.prototype.click = function () { if (this.type === 'file') window.__picker += 1; return window.__origInputClick.apply(this, arguments); };
      });
      await page.evaluate(() => document.querySelector('#composer-menu [data-menu-id="attach"]').focus());
      const before = await state(page);
      assert.equal(before.rows[0].focused, true, 'the attach row has the focus');
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => window.__picker), 0, 'Right on «Adjuntar archivo» must not open the picker');
      const after = await state(page);
      assert.equal(after.menu.hidden, false, 'and the menu stays open');
      assert.equal(after.rows[0].focused, true, 'with the focus where it was');
      assert.equal(after.panel, null, 'and no panel was opened');
      // Enter and Space still activate an ordinary row: the picker runs, the menu closes
      await page.keyboard.press('Enter');
      await page.waitForTimeout(250);
      assert.equal(await page.evaluate(() => window.__picker), 1, 'Enter on the attach row opens the picker');
      assert.equal((await state(page)).menu.hidden, true);
      await page.evaluate(() => { HTMLInputElement.prototype.click = window.__origInputClick; });
      while ((await chips(page)).length) { await page.click('#chat-attachments .composer-attachment-remove'); await page.waitForTimeout(150); }
    });

        await check('D2/R3-001: a `disabled` row keeps its contract — aria-disabled, the muted look and no action at all', async () => {
      const r = await page.evaluate(() => {
        const doc = document, M = window.AbitoComposerMenu;
        const rows = [
          { id: 'viva', label: 'Habilitada' },
          { id: 'apagada', label: 'Apagada', disabled: true },
          { id: 'panel', label: 'Apagada con panel', submenu: true, disabled: true, items: [] },
        ];
        const pure = M.build(doc, rows, null);
        const of = id => pure.querySelector('[data-menu-id="' + id + '"]');
        const host = doc.createElement('div');
        const button = doc.createElement('button');
        const menu = doc.createElement('div');
        host.append(button, menu);
        doc.body.append(host);
        const picks = [];
        const api = M.mount({ doc, button, menu, rows, glyph: null, onSelect: id => picks.push(id) });
        api.open();
        const row = id => menu.querySelector('[data-menu-id="' + id + '"]');
        const key = (node, k) => node.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        const out = {
          pureDisabled: of('apagada').getAttribute('aria-disabled'),
          pureClass: of('apagada').getAttribute('class'),
          pureLive: of('viva').getAttribute('aria-disabled'),
          mountedDisabled: row('apagada').getAttribute('aria-disabled'),
          mountedClass: row('apagada').getAttribute('class'),
          mountedLive: row('viva').getAttribute('aria-disabled'),
        };
        // a disabled ordinary row: click, Enter, Space and Right do nothing and the menu stays open
        row('apagada').focus();
        row('apagada').click();
        key(row('apagada'), 'Enter');
        key(row('apagada'), ' ');
        out.afterOrdinary = { picks: picks.slice(), open: menu.hidden === false, focused: doc.activeElement === row('apagada') };
        // a disabled submenu row: Right must not open its panel either
        row('panel').focus();
        key(row('panel'), 'ArrowRight');
        row('panel').click();
        out.afterSubmenu = { picks: picks.slice(), open: menu.hidden === false, focused: doc.activeElement === row('panel'), panel: !!menu.querySelector('.pm-sub'), expanded: row('panel').getAttribute('aria-expanded') };
        // and an enabled row still works: Enter picks it and the menu closes
        row('viva').focus();
        key(row('viva'), 'Enter');
        out.afterLive = { picks: picks.slice(), open: menu.hidden === false };
        api.close();
        host.remove();
        return out;
      });
      assert.equal(r.pureDisabled, 'true', 'build() marks a disabled row');
      assert.match(r.pureClass || '', /\bpm-set\b/, 'and gives it the muted look');
      assert.equal(r.pureLive, null);
      assert.equal(r.mountedDisabled, 'true');
      assert.match(r.mountedClass || '', /\bpm-set\b/);
      assert.equal(r.mountedLive, null, 'an enabled row is untouched');
      assert.deepEqual(r.afterOrdinary.picks, [], 'click/Enter/Space never reach onSelect');
      assert.equal(r.afterOrdinary.open, true, 'the menu stays open');
      assert.equal(r.afterOrdinary.focused, true, 'with the focus where it was');
      assert.deepEqual(r.afterSubmenu.picks, []);
      assert.equal(r.afterSubmenu.panel, false, 'Right never opens a disabled row\'s panel');
      assert.equal(r.afterSubmenu.expanded, 'false');
      assert.equal(r.afterSubmenu.open, true);
      assert.equal(r.afterSubmenu.focused, true);
      assert.deepEqual(r.afterLive.picks, ['viva'], 'an enabled row still picks');
      assert.equal(r.afterLive.open, false, 'and closes the menu');
    });

    await check('D2: a real click on «Adjuntar archivo» opens the page\'s own picker and the file becomes a chip', async () => {
      await ensureMenu(page);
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

    await check('S7/D1: with no attachments the strip leaves the LAYOUT (not just the «hidden» property) and the card does not move', async () => {
      await page.waitForTimeout(200);
      const r = await page.evaluate(() => {
        const strip = document.getElementById('chat-attachments');
        const card = document.getElementById('chat-composer');
        const hidden = strip.hidden;
        const display = getComputedStyle(strip).display;
        const box = strip.getBoundingClientRect();
        const rects = strip.getClientRects().length;
        const visible = strip.checkVisibility ? strip.checkVisibility() : null;
        const withStrip = card.getBoundingClientRect().top;
        const parent = strip.parentNode, next = strip.nextSibling;
        parent.removeChild(strip);
        const without = card.getBoundingClientRect().top;
        parent.insertBefore(strip, next);
        return { hidden, display, height: box.height, width: box.width, rects, visible, withStrip, without };
      });
      assert.equal(r.hidden, true);
      assert.equal(r.display, 'none', 'an explicit display:none, so [hidden] is honoured');
      assert.equal(r.height, 0);
      assert.equal(r.width, 0, 'it occupies no box at all');
      assert.equal(r.rects, 0);
      assert.equal(r.visible, false);
      assert.equal(r.withStrip, r.without, 'the composer sits exactly where it sits with no strip in the DOM');
    });

        await check('S7: an image attachment shows a real thumbnail (a data: URL the page draws), not a document tile', async () => {
      await ensureMenu(page);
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

    await check('S7/R1-001: a picture above the pixel cap is never decoded — the chip keeps its type tile', async () => {
      await page.evaluate(() => {
        window.__bmpCalls = 0;
        window.__origBmp = window.createImageBitmap;
        window.createImageBitmap = function () { window.__bmpCalls += 1; const args = Array.prototype.slice.call(arguments); return window.__origBmp.apply(window, args); };
      });
      const huge = Buffer.from(PNG);
      huge.writeUInt32BE(8000, 16); huge.writeUInt32BE(6000, 20); // its own header claims 48 MP
      await ensureMenu(page);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-menu-id="attach"]')]);
      await chooser.setFiles({ name: 'foto-enorme.png', mimeType: 'image/png', buffer: huge });
      await page.waitForTimeout(800);
      const list = await chips(page);
      assert.equal(list.length, 1, JSON.stringify(list));
      assert.equal(list[0].tile, 'PNG', 'the type tile stands in');
      assert.equal(list[0].thumb, null, 'and no thumbnail was drawn');
      assert.equal(await page.evaluate(() => window.__bmpCalls), 0, 'the 48 MP picture was never decoded (24 MP cap)');
      await page.click('#chat-attachments .composer-attachment-remove');
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.createImageBitmap = window.__origBmp; });
    });

    await check('S7/R1-001: the chip appears before its thumbnail is ready — the decode never delays the attachment', async () => {
      await page.evaluate(() => {
        const orig = window.createImageBitmap;
        window.createImageBitmap = function () {
          const args = Array.prototype.slice.call(arguments);
          return new Promise((resolve, reject) => { window.__releaseBmp = () => orig.apply(window, args).then(resolve, reject); });
        };
      });
      await ensureMenu(page);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-menu-id="attach"]')]);
      await chooser.setFiles({ name: 'espera.png', mimeType: 'image/png', buffer: PNG });
      await page.waitForTimeout(600);
      let list = await chips(page);
      assert.equal(list.length, 1, 'the chip is on screen while the preview is still pending');
      assert.equal(list[0].tile, 'PNG', 'with its type tile');
      assert.equal(list[0].thumb, null, 'and no thumbnail yet');
      await page.evaluate(() => { if (window.__releaseBmp) window.__releaseBmp(); });
      await page.waitForTimeout(700);
      list = await chips(page);
      assert.match(list[0].thumb || '', /^data:image\//, `the thumbnail swaps in when it is ready: ${list[0].thumb}`);
      await page.click('#chat-attachments .composer-attachment-remove');
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.createImageBitmap = window.__origBmp || window.createImageBitmap; });
    });

    await check('S7/R1-001: each format is read with its OWN endianness — GIF and both WebPs included (400x300 decodes, 8000x6000 never does)', async () => {
      // Fixtures built from the format specs here: only the declared size matters (the decode is stubbed below), so a
      // header is enough. GIF stores its logical screen size LE; WebP VP8 the 14-bit frame size LE, VP8L and VP8X a
      // packed value LE; PNG IHDR and JPEG SOFn are BE. A big-endian read of 400 is 36865 — that is the bug.
      const gif = (w, h) => { const b = Buffer.alloc(32); b.write('GIF89a', 0, 'latin1'); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8); return b; };
      const webp = (kind, body) => { const b = Buffer.alloc(20 + body.length); b.write('RIFF', 0, 'latin1'); b.writeUInt32LE(12 + body.length, 4); b.write('WEBP', 8, 'latin1'); b.write(kind, 12, 'latin1'); b.writeUInt32LE(body.length, 16); body.copy(b, 20); return b; };
      const vp8 = (w, h) => { const p = Buffer.alloc(12); p[3] = 0x9d; p[4] = 0x01; p[5] = 0x2a; p.writeUInt16LE(w & 0x3fff, 6); p.writeUInt16LE(h & 0x3fff, 8); return webp('VP8 ', p); };
      const vp8l = (w, h) => { const p = Buffer.alloc(9); p[0] = 0x2f; p.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 1); return webp('VP8L', p); };
      const vp8x = (w, h) => { const p = Buffer.alloc(10); p.writeUIntLE(w - 1, 4, 3); p.writeUIntLE(h - 1, 7, 3); return webp('VP8X', p); };
      const png = (w, h) => { const b = Buffer.from(PNG); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
      // JPEG: SOI, one APP0 segment of length 16 (its marker at 2, so it covers 2..19), then SOF0 at 20: length 17,
      // precision at 24, height at 25-26, width at 27-28, all BIG-endian
      const jpeg = (w, h) => { const b = Buffer.alloc(48); b[0] = 0xff; b[1] = 0xd8; b[2] = 0xff; b[3] = 0xe0; b.writeUInt16BE(16, 4); b.write('JFIF\0', 6, 'latin1'); b[20] = 0xff; b[21] = 0xc0; b.writeUInt16BE(17, 22); b[24] = 8; b.writeUInt16BE(h, 25); b.writeUInt16BE(w, 27); return b; };
      const mime = n => ({ png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' })[n.split('.').pop()];
      const small = [['gif-400.gif', gif(400, 300)], ['vp8-400.webp', vp8(400, 300)], ['vp8l-400.webp', vp8l(400, 300)], ['vp8x-400.webp', vp8x(400, 300)], ['png-400.png', png(400, 300)], ['jpg-400.jpg', jpeg(400, 300)]];
      const huge = [['gif-big.gif', gif(8000, 6000)], ['vp8-big.webp', vp8(8000, 6000)], ['vp8l-big.webp', vp8l(8000, 6000)], ['vp8x-big.webp', vp8x(8000, 6000)], ['png-big.png', png(8000, 6000)], ['jpg-big.jpg', jpeg(8000, 6000)]];
      await page.evaluate(() => {
        window.__bmpCalls = 0;
        window.__origBmp = window.createImageBitmap;
        window.createImageBitmap = function () {
          window.__bmpCalls += 1;
          const c = document.createElement('canvas'); c.width = 2; c.height = 2; // a drawable stand-in: the DRAW still runs
          return Promise.resolve(c);
        };
      });
      const attachOne = async ([name, buffer]) => {
        const before = await page.evaluate(() => window.__bmpCalls);
        await ensureMenu(page);
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-menu-id="attach"]')]);
        await chooser.setFiles({ name, mimeType: mime(name), buffer });
        await page.waitForTimeout(450);
        const list = await chips(page);
        const out = { name, calls: (await page.evaluate(() => window.__bmpCalls)) - before, thumb: list.length ? list[0].thumb : null, tile: list.length ? list[0].tile : null };
        while ((await chips(page)).length) { await page.click('#chat-attachments .composer-attachment-remove'); await page.waitForTimeout(150); }
        return out;
      };
      const decoded = [], skipped = [];
      for (const fixture of small) decoded.push(await attachOne(fixture));
      for (const fixture of huge) skipped.push(await attachOne(fixture));
      await page.evaluate(() => { window.createImageBitmap = window.__origBmp; });
      for (const r of decoded) {
        assert.equal(r.calls, 1, `${r.name}: 400x300 is under the cap, so it IS decoded`);
        assert.match(r.thumb || '', /^data:image\//, `${r.name}: and the thumbnail is drawn (got ${r.tile} tile instead)`);
      }
      for (const r of skipped) {
        assert.equal(r.calls, 0, `${r.name}: 8000x6000 is over the cap, so it is NEVER decoded`);
        assert.equal(r.thumb, null, `${r.name}: the type tile stands in`);
        assert.ok(r.tile, `${r.name}: and it is a tile, not an empty chip`);
      }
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

    // ══ K3-15 T5c ═ S6: «Abitobot ›» (human 9-dic verbatim: «que si le doy abito bot me ponga una lista los disponibles que tengo
    // instalados o puesto para que en el chat haga el @finanzas») and the mention itself. UI ONLY: the draft keeps the literal
    // «@finanzas», nothing new travels to the host. ═════════════════════════════════════════════════════════════════════════
    const pick = () => page.evaluate(() => {
      const card = document.getElementById('island').getBoundingClientRect();
      const rel = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left - card.left, t: b.top - card.top, r: b.right - card.left, b: b.bottom - card.top, w: b.width, h: b.height }; };
      const parts = el => ({
        id: el.dataset.itemId || null,
        label: (el.querySelector('.pm-l b') || {}).textContent || '',
        disc: (el.querySelector('.ab-disc') || {}).textContent || '',
        ring: el.querySelector('.ab-disc') ? el.querySelector('.ab-disc').getAttribute('data-ring') : null,
        badge: el.querySelector('.ab-badge') ? el.querySelector('.ab-badge').textContent : null,
        badgeHidden: el.querySelector('.ab-badge') ? el.querySelector('.ab-badge').hasAttribute('hidden') : null,
        shape: [...el.children].map(c => c.className).join('>'),
        selected: el.getAttribute('aria-selected'),
        role: el.getAttribute('role'),
        box: rel(el),
      });
      const menu = document.getElementById('composer-menu');
      const panel = menu && menu.querySelector('.pm-sub');
      const list = panel && panel.querySelector('.pm-items');
      const find = panel && panel.querySelector('.pm-find');
      const none = panel && panel.querySelector('.pm-empty');
      const box = document.getElementById('chat-mentions');
      return {
        card: { w: Math.round(card.width), h: Math.round(card.height), l: card.left, r: card.right, t: card.top, b: card.bottom },
        rails: document.getElementById('capsule').getAttribute('data-rails'),
        queueRail: rel(document.getElementById('queue-rail')),
        menu: menu ? { hidden: menu.hidden, box: rel(menu) } : null,
        panel: panel ? { box: rel(panel), role: panel.getAttribute('role'), labelledby: panel.getAttribute('aria-labelledby'), cls: panel.className,
          listRole: list ? list.getAttribute('role') : null, listBox: rel(list), rows: list ? [...list.querySelectorAll('[role="option"]')].map(parts) : [],
          find: find ? { box: rel(find), name: find.getAttribute('aria-label'), placeholder: find.getAttribute('placeholder'), value: find.value,
            active: find.getAttribute('aria-activedescendant'), expanded: find.getAttribute('aria-expanded'), role: find.getAttribute('role'), focused: find === document.activeElement } : null,
          none: none ? { hidden: none.hasAttribute('hidden'), text: none.textContent, box: rel(none) } : null } : null,
        picker: box ? { hidden: box.hidden, box: rel(box), role: (box.querySelector('#chat-mention-rows') || box).getAttribute('role'),
          name: (box.querySelector('#chat-mention-rows') || box).getAttribute('aria-label'),
          rows: [...box.querySelectorAll('[role="option"]')].map(parts), none: (() => { const n = box.querySelector('.pm-empty'); return n ? { hidden: n.hasAttribute('hidden'), text: n.textContent } : null; })() } : null,
        input: { value: document.getElementById('chat-input').value, caret: document.getElementById('chat-input').selectionStart, focused: document.activeElement === document.getElementById('chat-input') },
        active: document.activeElement ? (document.activeElement.id || document.activeElement.className || document.activeElement.tagName) : null,
        model: window.AbitoBots ? window.AbitoBots.bots().map(b => ({ id: b.id, name: window.AbitoBots.clean(b.name, 80), face: window.AbitoBots.avatarFor(b),
          ring: window.AbitoBots.ringFor(b), unread: window.AbitoBots.unreadFor(b) })) : [],
        slugs: window.AbitoBots ? window.AbitoBots.bots().map(b => String(b.id).split(':').pop()) : [],
        railLimit: window.AbitoIslandRails ? window.AbitoIslandRails.RAIL_VISIBLE : 0,
      };
    });
    const openBotPanel = async () => {
      await ensureMenu(page);
      await page.click('[data-menu-id="bot"]');
      await page.waitForTimeout(200);
    };
    const clearDraft = async () => { await page.evaluate(() => { const i = document.getElementById('chat-input'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); }); await page.waitForTimeout(120); };

    await check('S6: «Abitobot ›» lists EVERY bot of the ONE model — face, name and the badge that hides at 0 — in the 504x520 card', async () => {
      await page.evaluate(() => window.__emit('chat:state', { conversation_id: 'c-1', availability: { state: 'ready', message: '' }, active_turn: null, turns: [] }));
      await page.waitForTimeout(250);
      await openBotPanel();
      const s = await pick();
      assert.ok(s.panel, 'the row opens its panel');
      assert.equal(s.panel.role, 'group', 'a panel with a filter is a group, not a menu');
      assert.equal(s.panel.labelledby, 'pm-label-bot');
      assert.equal(s.panel.listRole, 'listbox', 'the bots are a list of options');
      assert.deepEqual(s.panel.rows.map(r => r.id), s.slugs, `every bot of the model, in its order: ${JSON.stringify(s.panel.rows.map(r => r.id))}`);
      assert.deepEqual(s.panel.rows.map(r => r.label), s.model.map(b => b.name), 'each row carries the model\'s cleaned name');
      assert.deepEqual(s.panel.rows.map(r => r.disc), s.model.map(b => b.face), 'and the model\'s own face');
      assert.deepEqual(s.panel.rows.map(r => r.ring), s.model.map(b => b.ring || null), 'with its ring, as the rail draws it');
      for (const [i, row] of s.panel.rows.entries()) {
        const unread = s.model[i].unread;
        assert.equal(row.role, 'option', 'a listbox row is an option');
        assert.equal(row.badgeHidden, unread === 0, `«${row.label}»: the badge is hidden exactly at 0 (${unread})`);
        assert.equal(row.badge, unread ? String(unread) : '', 'and it holds no «0»');
        assert.ok(row.disc && row.disc.length > 0, `«${row.label}» has its face`);
        assert.equal(row.shape, 'pm-face>pm-l', 'the SAME shape as a rail item: the face column first, then the label');
      }
      // more bots than the rail's own limit → the filter is offered; the label is the model's number, never a second one
      assert.ok(s.panel.rows.length > s.railLimit, `the fixture holds more bots than the rail keeps (${s.panel.rows.length} > ${s.railLimit})`);
      assert.ok(s.panel.find, 'so the panel offers a filter');
      assert.equal(s.panel.find.role, 'combobox');
      assert.equal(s.panel.find.name, 'Buscar Minikoda');
      assert.equal(s.panel.find.placeholder, 'Buscar');
      assert.equal(s.panel.find.focused, true, 'and it takes the focus when the panel opens');
      assert.match(s.panel.find.active || '', /^pm-opt-bot-0$/, 'the first row is the active option');
      assert.equal(s.panel.rows[0].selected, 'true', 'and says so');
      // the card is the canvas' own «+» state, and the whole panel lives inside it
      assert.deepEqual([s.card.w, s.card.h], [504, 520], `the «+» menu card (${s.card.w}x${s.card.h})`);
      assert.ok(s.panel.box.t >= 0 && s.panel.box.b <= s.card.h + 0.5 && s.panel.box.l >= 0 && s.panel.box.r <= s.card.w + 0.5,
        `the panel stays inside the card (${JSON.stringify(s.panel.box)})`);
      if (s.rails === 'on') assert.ok(s.panel.box.r <= s.queueRail.l + 0.5, 'and never over the queue rail');
      assert.ok(s.panel.box.b <= s.card.h, 'nor under the card');
    });

    await check('S6: the filter narrows with the ONE search (case and accents folded) and a miss says «Sin resultados»', async () => {
      await page.keyboard.type('nutri');
      await page.waitForTimeout(250);
      let s = await pick();
      assert.deepEqual(s.panel.rows.map(r => r.label), ['Nutrición'], `«nutri» folds the accent: ${JSON.stringify(s.panel.rows.map(r => r.label))}`);
      assert.equal(s.panel.none.hidden, true, 'no empty line while there are rows');
      await page.evaluate(() => { const f = document.querySelector('#composer-menu .pm-find'); f.value = 'zzz'; f.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForTimeout(250);
      s = await pick();
      assert.deepEqual(s.panel.rows, [], 'nothing matches');
      assert.equal(s.panel.none.hidden, false, 'the panel says so');
      assert.equal(s.panel.none.text, 'Sin resultados', 'with the page\'s own words');
      await page.evaluate(() => { const f = document.querySelector('#composer-menu .pm-find'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.waitForTimeout(250);
      assert.equal((await pick()).panel.rows.length, 5, 'clearing the field brings every bot back');
    });

    await check('S6: Enter inside the panel inserts @slug at the caret and closes the menu with the focus back in the composer', async () => {
      await clearDraft();
      await page.click('#chat-input');
      await page.keyboard.type('mostrame @fin');
      await page.waitForTimeout(250);
      await page.keyboard.press('Escape'); // the inline picker steps aside; the text is left exactly as typed
      await page.waitForTimeout(150);
      await openBotPanel();
      await page.keyboard.type('fin');
      await page.waitForTimeout(250);
      let s = await pick();
      assert.deepEqual(s.panel.rows.map(r => r.id), ['finanzas'], 'the filter has one row');
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(120);
      assert.match((await pick()).panel.find.active || '', /pm-opt-bot-0$/, 'Down keeps the only row active');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      s = await pick();
      assert.equal(s.menu.hidden, true, 'picking a bot closes the menu');
      assert.equal(s.input.value, 'mostrame @finanzas ', `the half-typed mention became the token (got «${s.input.value}»)`) ;
      assert.equal(s.input.caret, 'mostrame @finanzas '.length, 'the caret sits after the space it added');
      assert.equal(s.input.focused, true, 'and the focus is back in the composer');
      assert.equal(s.picker.hidden, true, 'no picker is left open behind it');
    });

    await check('S6: a list of four needs no filter — the arrows walk its rows and Enter still picks (a panel that is a menu)', async () => {
      const r = await page.evaluate(() => {
        const doc = document, M = window.AbitoComposerMenu;
        const host = doc.createElement('div'); const button = doc.createElement('button'); const menu = doc.createElement('div');
        host.append(button, menu); doc.body.append(host);
        const rows = [{ id: 'bot', label: 'Abitobot', submenu: true, picker: true,
          items: [{ id: 'finanzas', label: 'Finanzas' }, { id: 'casa', label: 'Casa' }] }];
        const picks = [];
        const api = M.mount({ doc, button, menu, rows, glyph: null, onPick: (row, id) => picks.push(`${row}:${id}`) });
        api.open();
        const trigger = menu.querySelector('[data-menu-id="bot"]');
        trigger.focus(); trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        const panel = menu.querySelector('.pm-sub');
        const list = panel && panel.querySelector('.pm-items');
        const out = { find: !!panel.querySelector('.pm-find'), listRole: list && list.getAttribute('role'), panelRole: panel && panel.getAttribute('role'),
          rows: list ? [...list.querySelectorAll('[role="option"]')].map(o => o.dataset.itemId) : [], focused: doc.activeElement && doc.activeElement.dataset.itemId };
        // the arrows move the FOCUS among the option rows when there is no field to type in
        const key = (node, k) => node.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        key(doc.activeElement, 'ArrowDown');
        out.afterDown = doc.activeElement && doc.activeElement.dataset.itemId;
        key(doc.activeElement, 'Enter');
        out.picks = picks.slice(); out.open = menu.hidden === false;
        api.close(); host.remove();
        return out;
      });
      assert.equal(r.find, false, 'two bots fit: no filter field');
      assert.equal(r.listRole, 'listbox');
      assert.equal(r.panelRole, 'group');
      assert.deepEqual(r.rows, ['finanzas', 'casa']);
      assert.equal(r.focused, 'finanzas', 'Right steps into the panel and lands on its first row');
      assert.equal(r.afterDown, 'casa', 'Down walks the rows');
      assert.deepEqual(r.picks, ['bot:casa'], 'Enter picks the focused row');
      assert.equal(r.open, false, 'and the menu closes');
    });

    await check('S6: typing @ opens the mention picker above the composer; it filters as you type and Tab accepts', async () => {
      await clearDraft();
      await page.click('#chat-input');
      await page.keyboard.type('dale @');
      await page.waitForTimeout(300);
      let s = await pick();
      assert.equal(s.picker.hidden, false, 'the picker opens on the trigger alone');
      assert.equal(s.picker.role, 'listbox');
      assert.deepEqual(s.picker.rows.map(r => r.id), s.slugs, 'the SAME list: every bot of the model');
      assert.deepEqual(s.picker.rows.map(r => r.shape), s.picker.rows.map(() => 'pm-face>pm-l'), 'and the same item shape as the panel');
      assert.equal(s.picker.rows[0].selected, 'true', 'the first row is active');
      assert.ok(s.picker.box.b <= (await page.evaluate(() => document.getElementById('chat-composer').getBoundingClientRect().top - document.getElementById('island').getBoundingClientRect().top)) + 1, 'anchored above the composer');
      await page.keyboard.type('no');
      await page.waitForTimeout(250);
      s = await pick();
      assert.deepEqual(s.picker.rows.map(r => r.id), ['noticias'], `the token filters the list (the ONE search: name or id): ${JSON.stringify(s.picker.rows.map(r => r.id))}`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
      s = await pick();
      assert.equal(s.picker.hidden, true, 'Escape closes the picker');
      assert.equal(s.input.value, 'dale @no', 'and leaves the text exactly as it was');
      assert.equal(s.input.focused, true, 'the composer keeps the focus (no keyboard jump)');
      await page.keyboard.type('ticias');
      await page.waitForTimeout(250);
      await page.keyboard.press('Tab');
      await page.waitForTimeout(300);
      s = await pick();
      assert.equal(s.input.value, 'dale @noticias ', `Tab accepts the mention (got «${s.input.value}»)`);
      assert.equal(s.input.caret, 'dale @noticias '.length, 'with the caret after the space');
      assert.equal(s.picker.hidden, true, 'and the picker closes');
    });

    await check('S6/UI only: the sent draft keeps the literal @noticias — the mention adds no field to the host call', async () => {
      await page.evaluate(() => { window.__allCalls = []; });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(500);
      const calls = await page.evaluate(() => (window.__allCalls || []).filter(c => c.cmd === 'chat_action' && c.payload && c.payload.action === 'submit').map(c => c.payload));
      assert.equal(calls.length, 1, 'the draft was sent');
      assert.equal(calls[0].text, 'dale @noticias ', `the mention travels as literal text (got «${calls[0].text}»)`);
      assert.deepEqual(Object.keys(calls[0]).sort(), ['action', 'client_request_id', 'text'], 'UI ONLY: no mention field, no new verb');
      assert.doesNotMatch(calls[0].text, /abito/i, 'and the token is the model\'s slug, never the old word');
      for (const slug of (await pick()).slugs) assert.doesNotMatch('@' + slug, /abito/i, `the token «@${slug}» carries no «Abito»`);
    });

    await check('S6: a real click on a picker row inserts the mention too (the draft never loses the caret to the list)', async () => {
      await clearDraft();
      await page.click('#chat-input');
      await page.keyboard.type('pasale a @');
      await page.waitForTimeout(300);
      const box = await page.evaluate(() => {
        const row = document.querySelector('#chat-mention-rows [data-item-id="casa"]');
        if (!row) return null;
        const b = row.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      });
      assert.ok(box, 'the row is on screen');
      await page.mouse.click(box.x, box.y);
      await page.waitForTimeout(300);
      const s = await pick();
      assert.equal(s.input.value, 'pasale a @casa ', `a click writes the same token (got «${s.input.value}»)`);
      assert.equal(s.picker.hidden, true, 'and closes the picker');
      assert.equal(s.input.focused, true, 'with the composer focused again');
      await clearDraft();
    });

    await check('S6/S15: the panel and the picker stay inside the card — never under its edge, never over the queue', async () => {
      await openBotPanel();
      const s = await pick();
      assert.equal(s.card.w, 504);
      for (const [what, box] of [['the panel', s.panel.box], ['the menu', s.menu.box]]) {
        assert.ok(box.l >= -0.5 && box.r <= s.card.w + 0.5, `${what} stays inside the 504 card (${box.l}..${box.r})`);
        assert.ok(box.t >= -0.5 && box.b <= s.card.h + 0.5, `${what} stays inside the ${s.card.h} card (${box.t}..${box.b})`);
        if (s.rails === 'on') assert.ok(box.r <= s.queueRail.l + 0.5, `${what} never reaches the queue rail`);
      }
      assert.ok(s.panel.listBox.h <= 240, `the list never grows the panel without bound (${s.panel.listBox.h})`);
      // the popover never spills past the card's own gutter, and it never reaches the queue's column (the canvas keeps 72 px
      // of the card for the queue; in the chat the rail is not drawn, so that second bound only speaks when it is)
      assert.ok(s.menu.box.r <= s.card.w - 16 + 0.5, `the menu stays inside the card's gutter (${s.menu.box.r} vs ${s.card.w - 16})`);
      if (s.rails === 'on') assert.ok(s.panel.box.r <= s.queueRail.l + 0.5, 'the panel never reaches the queue rail when it is drawn');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      await clearDraft();
    });

    // ══ Native review of 952ed44: the keys the search field and the picker own ═════════════════════════════════════════
    const submits = () => page.evaluate(() => (window.__allCalls || []).filter(c => c.cmd === 'chat_action' && c.payload && c.payload.action === 'submit').map(c => c.payload.text));
    // the field of the «Abitobot ›» panel, emptied through its own event (the panel repaints from the page's search)
    const emptyFind = () => page.evaluate(() => { const f = document.querySelector('#composer-menu .pm-find'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); });
    // a settled, ready engine: this check really SENDS a draft, and the page refuses to send while the last turn is in flight
    const readyEngine = async () => {
      await page.evaluate(() => window.__emit('chat:state', { conversation_id: 'c-1', availability: { state: 'ready', message: '' }, active_turn: null, turns: [] }));
      await page.waitForTimeout(250);
    };

    await check('R1-001: Enter in the bot search with NO result never submits the draft — the form is not implicitly sent', async () => {
      await clearDraft();
      await readyEngine();
      await page.click('#chat-input');
      await page.keyboard.type('un borrador válido');
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => document.getElementById('chat-send').disabled), false, 'the draft is sendable, so an implicit submit would really send it');
      await page.evaluate(() => { window.__allCalls = []; });
      await openBotPanel();
      await page.keyboard.type('zzz');
      await page.waitForTimeout(250);
      let s = await pick();
      assert.equal(s.panel.none.hidden, false, 'the filter matches nothing, so there is no option to take');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      assert.deepEqual(await submits(), [], 'Enter in the search field must not send the chat draft');
      s = await pick();
      assert.equal(s.menu.hidden, false, 'the menu stays open');
      assert.equal(s.input.value, 'un borrador válido', 'and the draft is untouched');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
      await clearDraft();
    });

    await check('R3-001: Space typed in the bot search lands IN the field (a two-word filter is typeable)', async () => {
      await openBotPanel();
      await page.keyboard.type('nutri cion');
      await page.waitForTimeout(250);
      const s = await pick();
      assert.equal(s.panel.find.value, 'nutri cion', 'the field keeps every character, the space included');
      await emptyFind();
      await page.waitForTimeout(150);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    });

    await check('R3-002/R4-001: with the picker out, Shift+Enter adds a line (no acceptance) and Enter still takes the bot', async () => {
      await clearDraft();
      await page.click('#chat-input');
      await page.keyboard.type('dale @');
      await page.waitForTimeout(250);
      let s = await pick();
      assert.equal(s.picker.hidden, false, 'the picker is out with every bot');
      assert.ok(s.picker.rows.length > 0, 'and it has rows to take');
      await page.evaluate(() => { window.__allCalls = []; });
      await page.keyboard.down('Shift');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Shift');
      await page.waitForTimeout(300);
      s = await pick();
      assert.equal(s.input.value, 'dale @\n', `Shift+Enter adds a line, it never accepts (got «${JSON.stringify(s.input.value)}»)`);
      assert.equal(s.picker.hidden, true, 'the token ended with the newline, so no picker is left behind');
      assert.deepEqual(await submits(), [], 'and nothing was sent');
      await clearDraft();
      await page.click('#chat-input');
      await page.keyboard.type('dale @fin');
      await page.waitForTimeout(250);
      s = await pick();
      assert.deepEqual(s.picker.rows.map(r => r.id), ['finanzas'], 'the token narrows the list');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      s = await pick();
      assert.equal(s.input.value, 'dale @finanzas ', `Enter still takes the active bot (got «${s.input.value}»)`);
      assert.equal(s.picker.hidden, true, 'and the picker closes');
      await clearDraft();
    });

    await check('R3-002/R4-001: with NO matching bot the picker never swallows Enter — the draft goes on the FIRST press', async () => {
      await clearDraft();
      await readyEngine();
      await page.click('#chat-input');
      await page.keyboard.type('hola @zzz');
      await page.waitForTimeout(250);
      let s = await pick();
      assert.equal(s.picker.hidden, false, 'the picker is out');
      assert.deepEqual(s.picker.rows, [], 'with nothing matching');
      await page.evaluate(() => { window.__allCalls = []; });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(600);
      s = await pick();
      assert.deepEqual(await submits(), ['hola @zzz'], 'the FIRST Enter sends the draft');
      assert.equal(s.picker.hidden, true, 'and no picker is left behind');
      await clearDraft();
    });

    await check('R4-001: only an UNMODIFIED Enter/Tab takes a mention — Ctrl/Alt/Meta+Enter and Shift+Tab never accept', async () => {
      // the draft cannot be sent (no ready engine), so the field keeps its text and a fall-through is observable
      await page.evaluate(() => window.__emit('chat:state', { conversation_id: 'c-1', availability: { state: 'unavailable', message: 'Sin motor.' }, active_turn: null, turns: [] }));
      await page.waitForTimeout(250);
      await page.evaluate(() => { window.__submits = 0; document.addEventListener('submit', () => { window.__submits += 1; }, true); });
      const openMention = async () => { await clearDraft(); await page.click('#chat-input'); await page.keyboard.type('dale @fin'); await page.waitForTimeout(250); };
      for (const mod of ['Control', 'Alt', 'Meta']) {
        await openMention();
        const before = await page.evaluate(() => window.__submits);
        await page.keyboard.press(mod + '+Enter');
        await page.waitForTimeout(300);
        const s = await pick();
        assert.equal(s.input.value, 'dale @fin', `${mod}+Enter never takes the suggestion (got «${s.input.value}»)`) ;
        assert.equal(await page.evaluate(() => window.__submits), before + 1, `${mod}+Enter is not swallowed: it falls through to the draft's own Enter`);
      }
      await openMention();
      await page.keyboard.press('Shift+Tab');
      await page.waitForTimeout(250);
      let s = await pick();
      assert.equal(s.input.value, 'dale @fin', 'Shift+Tab never takes the suggestion');
      assert.notEqual(await page.evaluate(() => document.activeElement && document.activeElement.id), 'chat-input', 'a modified Tab keeps its own job: the focus moves back');
      await openMention();
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      s = await pick();
      assert.equal(s.input.value, 'dale @finanzas ', `an unmodified Enter still takes the active bot (got «${s.input.value}»)`) ;
      await clearDraft();
    });
  } finally { await r.close(); }

  console.log(`\ncomposer-menu-check: ${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
})().catch(e => { console.error('FAIL composer-menu-check:', (e && e.stack) || e); process.exit(1); });
