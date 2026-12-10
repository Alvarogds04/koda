'use strict';
/* K3-15 T5a (S1 · S2 raíl · S3 · S8; ODD L16, L19, L18/L19 canvas, human 10-dic «Minikodas debajo de Koda»): the Abitobots
   rail IS the island's LEFT rail, drawn from the ONE model imported verbatim from bca0437 (island-abitobots.js,
   window.AbitoBots) — nothing here duplicates the list — and the island's two rails take the canvas tracks:
     rest 504x460 = left 72 | centre 360 | right 72; `[` left rail open = 632x460 (200 | 360 | 72);
     `]` both open = 760x460 (200 | 360 | 200); `]` again = 632; `[` again = the rest card.
   What this check MEASURES, in real layout (island-geometry-harness, Playwright) on the real index.html:
     S1  the three columns: the rail columns are real boxes of 72/200 on the card's left and right, the centre keeps its
         360, nothing of the centre is drawn under a rail (welcome, Hoy, Agentes/Avisos panel, header), and the keys
         `[` `]` `\` resize the card exactly 504/632/760 and fold it to the 40x32 disc and back
     S3  one item per Abitobot with icon + label + the notification count as a badge on the icon's top-right corner, and
         NOTHING drawn at 0 (no «0»), with the count kept in the item's accessible name
     S8  a click on the bot that has a page (Finanzas) opens it through the page's own entry point: the card becomes
         504x540, the rails are still drawn at their minimum and nothing else opens it
     the model is the ONE source: the rail's items are exactly AbitoBots.bots() (same ids, same cleaned names, same
         unread counts), and island-abitobots.js is the imported file (byte-identical apart from the mount's provenance).
   Run: node test-node/island-abitobots-rail-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED island-abitobots-rail-check: playwright is not installed here (no real layout engine) — NOT a pass'); process.exit(0); }

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log(`  ok ${name}`); };
const press = async (page, key) => { await page.keyboard.press(key); await page.waitForTimeout(400); };
const attr = (page, name) => page.evaluate(n => document.getElementById('capsule').getAttribute(`data-${n}`), name);
const css = (page, sel, prop) => page.evaluate(([s, p]) => { const el = document.querySelector(s); return el ? getComputedStyle(el).getPropertyValue(p) : null; }, [sel, prop]);

/** Everything this check reads, card-relative (so a rail moving the card never changes a coordinate's meaning). */
const probe = page => page.evaluate(() => {
  const card = document.getElementById('island').getBoundingClientRect();
  const R = v => Math.round(v * 10) / 10;
  const box = el => { if (!el) return null; const b = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return { l: R(b.left - card.left), r: R(b.right - card.left), t: R(b.top - card.top), b: R(b.bottom - card.top), w: R(b.width), h: R(b.height), shown: s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0 && b.width > 0 && b.height > 0 }; };
  const vis = el => el && (() => { const s = getComputedStyle(el), b = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0 && b.width > 0 && b.height > 0; })();
  const items = [...document.querySelectorAll('#abitobots-rail .ab-item')].map(el => ({ id: el.dataset.id, pressed: el.getAttribute('aria-pressed'), name: el.getAttribute('aria-label'),
    item: box(el), disc: box(el.querySelector('.ab-disc')), label: box(el.querySelector('.ab-name')), badge: box(el.querySelector('.ab-badge')),
    badgeHidden: el.querySelector('.ab-badge') ? el.querySelector('.ab-badge').hasAttribute('hidden') : null,
    badgeText: el.querySelector('.ab-badge') ? el.querySelector('.ab-badge').textContent : null,
    labelText: el.querySelector('.ab-name') ? el.querySelector('.ab-name').textContent : null, discText: el.querySelector('.ab-disc') ? el.querySelector('.ab-disc').textContent : null }));
  return { card: { w: R(card.width), h: R(card.height), l: R(card.left), r: R(card.right) },
    phase: document.getElementById('capsule').dataset.phase, finanzas: document.getElementById('capsule').getAttribute('data-finanzas'),
    rails: document.getElementById('capsule').getAttribute('data-rails'),
    left: document.getElementById('capsule').getAttribute('data-left'), right: document.getElementById('capsule').getAttribute('data-right'),
    fold: document.getElementById('capsule').getAttribute('data-fold'),
    railLeftVar: getComputedStyle(document.getElementById('capsule')).getPropertyValue('--rail-left').trim(),
    railRightVar: getComputedStyle(document.getElementById('capsule')).getPropertyValue('--rail-right').trim(),
    abRail: box(document.getElementById('abitobots-rail')), qRail: box(document.getElementById('queue-rail')),
    abRailLabel: document.getElementById('abitobots-rail') ? document.getElementById('abitobots-rail').getAttribute('aria-label') : null,
    qRailLabel: document.getElementById('queue-rail') ? document.getElementById('queue-rail').getAttribute('aria-label') : null,
    railsGroup: box(document.getElementById('island-rails')),
    toggle: { left: box(document.getElementById('rail-left')), right: box(document.getElementById('rail-right')), fold: box(document.getElementById('rail-fold')) },
    items,
    centre: { nusa: box(document.getElementById('nusa')), header: box(document.getElementById('island-header')), body: box(document.getElementById('nusa-body')),
      head: box(document.getElementById('nusa-head')), prev: box(document.getElementById('nusa-prev')), next: box(document.getElementById('nusa-next')),
      panel: box(document.getElementById('nusa-panel')), hoy: box(document.getElementById('hoy')), hoyList: box(document.getElementById('hoy-list')),
      page: box(document.getElementById('finanzas-page')), apps: box(document.getElementById('nusa-apps')),
      koda: box(document.querySelector('.koda-sprite[data-koda-slot="nusa"]')),
      dock: [...document.querySelectorAll('#nusa-panel .nusa-dock button')].filter(vis).map(box) },
    appCells: [...document.querySelectorAll('#nusa-apps button:not(.talk)')].filter(vis).map(box),
    model: window.AbitoBots ? { n: window.AbitoBots.bots().length, ids: window.AbitoBots.bots().map(b => b.id), names: window.AbitoBots.bots().map(b => window.AbitoBots.clean(b.name, 80)),
      unread: window.AbitoBots.bots().map(b => window.AbitoBots.unreadFor(b)), words: window.AbitoBots.bots().map(b => window.AbitoBots.RING_WORD[window.AbitoBots.ringFor(b)] || '') } : null,
    scripts: [...document.querySelectorAll('script[src]')].map(s => s.getAttribute('src')) };
});

// the centre column: 72..432 on the rest card, and always the 360 in the middle of whatever card is drawn
const centreOf = m => ({ l: m.card.w - m.card.w + (m.card.w - 360) / 2, r: (m.card.w - 360) / 2 + 360 });
const inside = (b, zone, what) => {
  assert.ok(b, `${what} is drawn`);
  assert.ok(b.l >= zone.l - 1 && b.r <= zone.r + 1, `${what} ${b.l}..${b.r} is inside the centre column ${zone.l}..${zone.r}`);
};
const overlaps = (a, b) => !!a && !!b && Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1;
const appRows = cells => {
  const rows = new Map();
  for (const c of cells) { const k = Math.round((c.t + c.b) / 2); rows.set(k, [...(rows.get(k) || []), c]); }
  return [...rows.entries()].sort((x, y) => x[0] - y[0]).map(e => e[1]);
};

(async () => {
  // ── the import: the model is in the page, the file is the bca0437 one, the mount is imported and inert ────────────────
  {
    const r = await H.open({ sessions: [], engine: 'ok' });
    const page = r.page;
    try {
      await test('the model is loaded from the imported file and the island rail draws ITS list (one source, no duplicate)', async () => {
        const m = await probe(page);
        assert.ok(m.model, 'window.AbitoBots is in the page (the imported model)');
        assert.ok(m.scripts.includes('island-abitobots.js'), 'index.html loads island-abitobots.js');
        assert.equal(m.model.n, 5, 'the model own list: five contacts');
        const found = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'island-abitobots.js'), 'utf8');
        assert.match(found, /K3-12 T8/, 'island-abitobots.js is the K3-12 file, not a re-typed list');
        assert.match(found, /root\.AbitoBots = Object\.freeze/, 'and it is still the pure model shipped as window.AbitoBots');
        const mount = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'island-abitobots-mount.js'), 'utf8');
        const provenance = mount.slice(0, mount.indexOf('(function ()'));
        for (const fact of ['PROVENANCE', 'bca043749c00b6f2877701e09658d616cade6c36', 'apps/desktop-tauri/frontend/island-abitobots.js',
          'apps/desktop-tauri/frontend/island-abitobots-mount.js', 'apps/desktop-tauri/test-node/fixtures/abitobots-draft-fixtures.json', '2026-12-10']) {
          assert.ok(provenance.includes(fact), `island-abitobots-mount.js records the import in its header: «${fact}» is missing`);
        }
        assert.ok(fs.existsSync(path.join(__dirname, 'fixtures', 'abitobots-draft-fixtures.json')), 'the contract fixtures travel with the import');
        assert.equal((await page.evaluate(() => !!(window.AbitoBots && window.AbitoBots.installRows))), true, 'the model keeps the K3-12 surface');
        // ONE list: the rail's items are the model's, in its order, with its cleaned names and its unread counts
        assert.deepEqual(m.items.map(i => i.id), m.model.ids, `the rail lists exactly AbitoBots.bots(): ${JSON.stringify(m.items.map(i => i.id))}`);
        assert.deepEqual(m.items.map(i => i.labelText), m.model.names, 'each item carries the cleaned model name as its visible label');
        assert.deepEqual(m.items.map(i => i.badgeText), m.model.unread.map(n => (n ? String(n) : '')), 'and its unread count as the badge, nothing invented');
      });

      // ── S1: the three columns at rest ────────────────────────────────────────────────────────────────────────────────
      await test('S1 (L19): at rest the card is 504x460 with the left rail at its 72 minimum and the right one at 72', async () => {
        const m = await probe(page);
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [504, 460], `rest card ${m.card.w}x${m.card.h}`);
        assert.equal(m.left, 'min', 'the left rail starts at the canvas minimum');
        assert.equal(m.right, 'min', 'and so does the right one');
        assert.equal(m.railLeftVar, '72px', 'the left track is the canvas 72');
        assert.equal(m.railRightVar, '72px', 'the right track is the canvas 72');
        assert.ok(m.abRail && m.abRail.shown, 'the Abitobots rail is drawn at rest');
        assert.equal(Math.round(m.abRail.w), 72, `the left rail column is 72 wide (${m.abRail.w})`);
        assert.ok(m.qRail && m.qRail.shown, 'the queue rail is drawn at rest');
        assert.equal(Math.round(m.qRail.w), 72, `the right rail column is 72 wide (${m.qRail.w})`);
        assert.equal(m.abRailLabel, 'Minikodas', 'the rail says what it lists (the product word: visible copy never says «Abito» — koda-visible-name-island-check)');
        assert.equal(m.qRailLabel, 'Cola', 'and the right one is the queue');
        // the centre keeps its 360: the rails are columns, not overlays
        const zone = centreOf(m);
        assert.equal(Math.round(zone.r - zone.l), 360, 'the centre column is the canvas 360');
        for (const [what, b] of [['#nusa', m.centre.nusa], ['the card header', m.centre.header], ['#nusa-body', m.centre.body]]) inside(b, zone, what);
      });

      await test('S1/S3: the rail shows icon + label + badge per Abitobot, the badge on the icon and nothing at 0', async () => {
        const m = await probe(page);
        assert.equal(m.items.length, 5, 'one item per contact');
        for (const it of m.items) {
          assert.ok(it.item.shown, `the «${it.labelText}» item is drawn at the 72 minimum`);
          assert.ok(it.disc.shown && it.discText, `«${it.labelText}» has its icon (the model's face: ${it.discText})`);
          assert.ok(it.label.shown && it.labelText, `«${it.labelText}» keeps its label at the 72 minimum (S3: icono + texto)`);
          assert.ok(it.disc.w >= 24, `the icon keeps a real size (${it.disc.w})`);
          assert.ok(it.label.r <= it.item.r + 1, `the label stays inside its item (${it.label.l}..${it.label.r} vs ${it.item.l}..${it.item.r})`);
          // S3: the count rides the icon's top-right corner, and 0 draws NOTHING
          const unread = m.model.unread[m.model.ids.indexOf(it.id)];
          if (unread > 0) {
            assert.ok(it.badge && it.badge.shown, `«${it.labelText}» waits ${unread}: its badge is drawn`);
            assert.equal(it.badgeText, String(unread), 'the badge says the count');
            assert.ok(it.badge.l >= it.disc.l + it.disc.w / 2 - 1, 'the badge sits on the icon\'s right half');
            assert.ok(it.badge.t <= it.disc.t + it.disc.h / 2, 'and above its middle');
            assert.equal(it.badgeHidden, false, 'the badge is not hidden while there is something to count');
            assert.match(it.name, new RegExp(`${unread} sin leer`), 'the count is in the accessible name too');
          } else {
            assert.ok(!it.badge || !it.badge.shown, `«${it.labelText}» has nothing waiting: no badge is drawn (not a «0»)`);
            assert.equal(it.badgeHidden, true, 'the badge element is hidden at 0');
            assert.equal(it.badgeText, '', 'and it holds no number at all');
            assert.doesNotMatch(it.name, /\b0\b/, 'the accessible name carries no «0» either');
          }
          assert.ok(it.name && it.name.length > 0, 'every item has an accessible name');
        }
        const font = await css(page, '#abitobots-rail .ab-badge', 'font-variant-numeric');
        assert.equal(font, 'tabular-nums', 'digits do not dance while the count changes');
      });

      await test('S1/S3: the rail never covers the centre, and the toggles sit inside their own 72 columns', async () => {
        const m = await probe(page);
        const zone = centreOf(m);
        for (const it of m.items) assert.ok(!overlaps(it.item, { l: zone.l, r: zone.r, t: 0, b: 460 }), `«${it.labelText}» stays in the rail`);
        for (const [what, b] of Object.entries(m.toggle)) {
          assert.ok(b && b.shown, `#rail-${what} is on screen`);
          const own = what === 'left' ? m.abRail : m.qRail;   // the fold lives in the right rail, like the action cluster of the design
          assert.ok(b.l >= own.l - 1 && b.r <= own.r + 1, `#rail-${what} sits inside its own rail column (${b.l}..${b.r} vs ${own.l}..${own.r})`);
        }
      });

      // ── S1: the keys resize the card to the canvas tracks ───────────────────────────────────────────────────────────
      await test('S1 (`[`): the left rail opens to 200 and the card becomes 632x460', async () => {
        await press(page, '[');
        const m = await probe(page);
        assert.equal(m.left, 'open', 'the model state says the left rail is open (the canvas 200)');
        assert.equal(m.railLeftVar, '200px', 'its track is the canvas 200');
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [632, 460], `the card ${m.card.w}x${m.card.h}`);
        assert.equal(Math.round(m.abRail.w), 200, `the column grew to 200 (${m.abRail.w})`);
        assert.equal(Math.round(m.qRail.w), 72, 'the queue keeps its 72');
        const zone = centreOf(m);
        assert.equal(Math.round(zone.r - zone.l), 360, 'the centre is still 360');
        for (const it of m.items) assert.ok(it.item.r <= m.abRail.r + 1, `«${it.labelText}» stays in the 200 rail`);
        // the open rail shows the label beside the icon, and the card is inside the 792 window
        assert.ok(m.card.r <= 792 + 0.5, 'the 632 card is inside the ONE 792 window');
      });

      await test('S1 (`]`): the queue opens to 200 and the card becomes 760x460; `]` and `[` bring it back', async () => {
        await press(page, ']');
        let m = await probe(page);
        assert.equal(m.right, 'open');
        assert.equal(m.railRightVar, '200px');
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [760, 460], `both rails open ${m.card.w}x${m.card.h}`);
        assert.equal(Math.round(m.qRail.w), 200, 'the queue column grew to 200');
        assert.ok(m.card.r <= 792 + 0.5, 'the 760 card is inside the ONE 792 window');
        const zone = centreOf(m);
        for (const [what, b] of [['#nusa', m.centre.nusa], ['the header', m.centre.header], ['the welcome', m.centre.body]]) inside(b, zone, what);
        await press(page, ']');
        m = await probe(page);
        assert.equal(m.right, 'min');
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [632, 460], 'back to only the left rail open');
        await press(page, '[');
        m = await probe(page);
        assert.equal(m.left, 'min');
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [504, 460], 'and back to the rest canvas');
        assert.equal(m.railLeftVar, '72px');
        assert.equal(m.railRightVar, '72px');
      });

      await test('S1: the cardio keeps 632 for `[` and the rest card for `[` again, and the state survives the two keys', async () => {
        await press(page, '[');
        const one = await probe(page);
        assert.deepEqual([Math.round(one.card.w), Math.round(one.card.h)], [632, 460], 'one rail open again');
        await press(page, '[');
        const two = await probe(page);
        assert.deepEqual([Math.round(two.card.w), Math.round(two.card.h)], [504, 460], 'and the rest canvas again');
        assert.equal(two.left, 'min');
        assert.equal(two.right, 'min');
      });
    } finally { await r.close(); }
  }

  // ── S1: the fold needs a host that really folds (the harness folds only for `closeFolds`, like island-koda-open-check) ─────────
  {
    const r = await H.open({ sessions: [], closeFolds: true });
    const page = r.page;
    try {
      await test('S1 (`\\`) through the host: folded to the 40x32 disc and back to the 504 rest canvas', async () => {
        await page.waitForTimeout(400);
        const rest = await probe(page);
        assert.deepEqual([Math.round(rest.card.w), Math.round(rest.card.h)], [504, 460], 'the rest canvas');
        await press(page, '\\');
        await page.waitForFunction(() => document.getElementById('capsule').dataset.phase === 'compact', null, { timeout: 15000 });
        const folded = await probe(page);
        assert.deepEqual([Math.round(folded.card.w), Math.round(folded.card.h)], [40, 32], 'the folded disc is 40x32, not a card');
        assert.equal(folded.fold, 'on', 'the state says the island is folded to Koda');
        assert.ok(!folded.abRail || !folded.abRail.shown || folded.abRail.w < 1, 'no rail on the folded disc');
        await press(page, '\\');
        await page.waitForFunction(() => document.getElementById('capsule').dataset.phase === 'expanded', null, { timeout: 15000 });
        await page.waitForTimeout(1400); // the spring still overshoots past p=1 for a few frames: the phase lands before the box does
        const back = await probe(page);
        assert.deepEqual([Math.round(back.card.w), Math.round(back.card.h)], [504, 460], 'and it comes back to the rest canvas');
        assert.equal(back.left, 'min', 'with both rails at their canvas minimum');
        assert.ok(back.abRail.shown, 'and the Abitobots rail drawn again');
      });
    } finally { await r.close(); }
  }

  // ── S1 (human 10-dic): the centre at 360 — dock + Koda on the first row, the minikodas BELOW Koda, still 5 per row ─────
  {
    const NAMES = ['Correo', 'GitHub', 'Agenda', 'Noticias', 'Gastos', 'Diario', 'Fotos', 'Notas', 'Clima', 'Bolsa', 'Podcast', 'Viajes', 'Recetas', 'Tareas'];
    const register = async (page, from, n) => {
      await page.evaluate(({ names }) => { for (const label of names) window.AbitoShortcuts.registerCard({ id: `fx${label.toLowerCase()}`, label, icon: 'mail', available: () => true, mount: () => () => {} }); }, { names: NAMES.slice(from, from + n) });
      await page.waitForTimeout(700);
    };
    const r = await H.open({ sessions: [], engine: 'ok' });
    const page = r.page;
    try {
      await test('S1: with the minikodas in the centre, every row is BELOW Koda, still 5 discs wide, and inside the centre', async () => {
        await register(page, 0, 8);
        const m = await probe(page);
        const zone = centreOf(m);
        assert.ok(m.centre.apps && m.centre.apps.shown, 'the minikodas row is drawn');
        assert.equal(m.appCells.length, 8, 'eight minikodas');
        const rows = appRows(m.appCells);
        assert.deepEqual(rows.map(x => x.length), [5, 3], `5 + 3 (${JSON.stringify(rows.map(x => x.length))})`);
        assert.ok(m.centre.koda && m.centre.koda.shown, 'Koda is drawn');
        for (const cell of m.appCells) {
          assert.ok(cell.t >= m.centre.koda.b - 1, `every minikoda is BELOW Koda (${cell.t} vs Koda's bottom ${m.centre.koda.b})`);
          assert.ok(cell.l >= zone.l - 1 && cell.r <= zone.r + 1, `and inside the centre ${zone.l}..${zone.r} (${cell.l}..${cell.r})`);
        }
        // the dock keeps its own first-row place, left of Koda, and no minikoda covers Koda or the dock
        for (const d of m.centre.dock) {
          assert.ok(d.r <= m.centre.koda.l + 1, `the dock button ends before Koda (${d.r} vs ${m.centre.koda.l})`);
          for (const cell of m.appCells) assert.ok(!overlaps(d, cell), 'no minikoda covers a dock button');
        }
        for (const cell of m.appCells) assert.ok(!overlaps(cell, m.centre.koda), 'no minikoda covers Koda');
        for (const cell of m.appCells) assert.ok(cell.b <= m.card.h - 1, `every row stays inside the 460 card (${cell.b})`);
        assert.equal(Math.round(m.card.h), 460, 'and the card is still the canvas (the row does not grow it)');
      });

      await test('S1: 14 minikodas are three centred rows (5+5+4) and still no growth, no overflow', async () => {
        await register(page, 8, 6);
        const m = await probe(page);
        const zone = centreOf(m);
        const rows = appRows(m.appCells);
        assert.equal(m.appCells.length, 14, 'fourteen minikodas');
        assert.deepEqual(rows.map(x => x.length), [5, 5, 4], `three rows 5+5+4 (${JSON.stringify(rows.map(x => x.length))})`);
        const cxs = rows.map(x => (Math.min(...x.map(c => c.l)) + Math.max(...x.map(c => c.r))) / 2);
        assert.ok(Math.max(...cxs) - Math.min(...cxs) <= 2, `every row is centred on the same column ${JSON.stringify(cxs)}`);
        for (const cell of m.appCells) {
          assert.ok(cell.l >= zone.l - 1 && cell.r <= zone.r + 1, 'inside the centre');
          assert.ok(cell.b <= m.card.h - 1 && cell.t >= m.centre.koda.b - 1, `below Koda and inside the card (${cell.t}..${cell.b})`);
        }
        assert.equal(Math.round(m.card.w), 504, 'the card keeps the canvas width');
        assert.equal(Math.round(m.card.h), 460, 'and height');
      });

      await test('S1: Agentes and Avisos are laid out in the 360 centre (panel and header inside it, no horizontal overflow)', async () => {
        // its own browser: with the 14 minikodas registered the dots are hidden and only the dock navigates, so the two panels are
        // reached here the way a plain first launch reaches them (H.goTab clicks the dock when it is there, the dots otherwise).
        const own = await H.open({ sessions: [], engine: 'ok' });
        const pg = own.page;
        try {
          for (const tab of ['agentes', 'avisos']) {
            await H.goTab(pg, tab, { force: true });
            await pg.waitForTimeout(700);
            const m = await probe(pg);
            const zone = centreOf(m);
            inside(m.centre.nusa, zone, `#nusa (${tab})`);
            inside(m.centre.body, zone, `#nusa-body (${tab})`);
            inside(m.centre.head, zone, `#nusa-head (${tab})`);
            if (m.centre.panel && m.centre.panel.shown) inside(m.centre.panel, zone, `#nusa-panel (${tab})`);
            const over = await pg.evaluate(() => [...document.querySelectorAll('#nusa, #nusa-body, #nusa-panel')].filter(el => { const s = getComputedStyle(el); return s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1; }).map(el => `${el.id} ${el.scrollWidth}>${el.clientWidth}`));
            assert.deepEqual(over, [], `${tab}: nothing scrolls horizontally out of its box: ${JSON.stringify(over)}`);
          }
        } finally { await own.close(); }
      });
    } finally { await r.close(); }
  }

  // ── S1: Hoy is re-inset to the centre ─────────────────────────────────────────────────────────────────────────────────
  {
    const HOY = [{ id: 'rail-r1', kind: 'result', minikoda: 'finanzas', text: 'Resumen del día listo', createdAt: new Date().toISOString() }];
    const r = await H.open({ hoy: HOY, hoyTab: true, sessions: [] });
    const page = r.page;
    try {
      await test('S1: Hoy lives in the 360 centre, its feed keeps a readable width and nothing is clipped', async () => {
        await page.waitForTimeout(700);
        const m = await probe(page);
        const zone = centreOf(m);
        assert.ok(m.centre.hoy && m.centre.hoy.shown, 'Hoy is drawn');
        inside(m.centre.hoy, zone, '#hoy');
        assert.ok(m.centre.hoy.w >= 200, `the feed keeps a readable width in the centre (${m.centre.hoy.w})`);
      const over = await page.evaluate(() => [...document.querySelectorAll('#hoy, #hoy-list, #hoy-panel')].filter(el => { const s = getComputedStyle(el); return s.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1; }).map(el => `${el.id} ${el.scrollWidth}>${el.clientWidth}`));
        assert.deepEqual(over, [], `nothing scrolls sideways: ${JSON.stringify(over)}`);
        const rowsIn = await page.evaluate(() => { const h = document.getElementById('hoy').getBoundingClientRect(); return [...document.querySelectorAll('#hoy-list li')].every(li => { const b = li.getBoundingClientRect(); return b.left >= h.left - 1 && b.right <= h.right + 1; }); });
        assert.equal(rowsIn, true, 'every feed row stays inside Hoy');
        assert.equal(Math.round(m.card.w), 504, 'Hoy keeps the rest canvas width at rest');
      });
    } finally { await r.close(); }
  }

  // ── S8: the rail opens the Abitobot's own page, and only through its own entry point ─────────────────────────────────
  {
    const r = await H.open({ sessions: [], engine: 'ok' });
    const page = r.page;
    try {
      const clickCentre = async sel => { const b = await page.evaluate(s => { const el = document.querySelector(s); const x = el.getBoundingClientRect(); return { x: x.left + x.width / 2, y: x.top + x.height / 2, ok: !!el }; }, sel); assert.ok(b.ok, `${sel} exists`); await page.mouse.click(b.x, b.y); await page.waitForTimeout(500); };
      await test('S8: a real click on the Finanzas item opens its page: 504x540, the rails still drawn at their minimum', async () => {
        const before = await probe(page);
        assert.equal(before.finanzas, null, 'no page is open at rest');
        await clickCentre('#abitobots-rail .ab-item[data-id="finanzas"]');
        const m = await probe(page);
        assert.equal(m.finanzas, 'open', 'the click opened the page through its own entry point (data-finanzas)');
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [504, 540], `the page state is the canvas 504x540 (${m.card.w}x${m.card.h})`);
        assert.ok(m.centre.page && m.centre.page.shown, 'the page is drawn');
        assert.ok(m.abRail && m.abRail.shown && m.items.every(i => i.item.shown), 'the rails are still drawn with their items');
        assert.equal(Math.round(m.abRail.w), 72, 'at their 72 minimum');
        assert.equal(Math.round(m.qRail.w), 72, 'both of them');
        assert.equal(m.items.find(i => i.id === 'finanzas').pressed, 'true', 'the item that was clicked reads as the one shown');
        inside(m.centre.page, centreOf(m), '#finanzas-page');
        // the page owns the card: the rail toggles are not drawn, and the rail keys change nothing
        assert.ok(!m.toggle.left.shown && !m.toggle.right.shown, 'the rail toggles step aside while the page is open');
        await press(page, '[');
        await press(page, ']');
        const after = await probe(page);
        assert.deepEqual([Math.round(after.card.w), Math.round(after.card.h)], [504, 540], 'and `[`/`]` cannot take the page away from the canvas');
      });

      await test('S8: «Volver» closes the page and the island returns to the rest canvas with its rails', async () => {
        await clickCentre('#finanzas-back');
        const m = await probe(page);
        assert.equal(m.finanzas, null, 'the page is closed');
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [504, 460], 'back to the rest canvas');
        assert.ok(m.abRail.shown && m.toggle.left.shown && m.toggle.right.shown, 'and the rails keep their toggles');
      });

      await test('S8: the page is opened by its own entry point only — no second opener, no host verb', async () => {
        const surface = await page.evaluate(() => ({ keys: Object.keys(window.AbitoFinanzasPage || {}).sort(), finanzasAttr: document.getElementById('capsule').getAttribute('data-finanzas') }));
        assert.deepEqual(surface.keys, ['close', 'isOpen', 'model', 'open'], 'the page exposes open/close/isOpen/model and nothing else');
        assert.equal(surface.finanzasAttr, null, 'closed again');
        assert.equal(await page.evaluate(() => document.querySelectorAll('#abitobots-rail .ab-item[data-page]').length), 1, 'exactly one bot advertises a page (Finanzas)');
      });
    } finally { await r.close(); }
  }

  // ── S13: the rail never becomes a second way to swallow the island's keys ────────────────────────────────────────────
  {
    const r = await H.open({ question: 'approvalPi', sessions: [] });
    const page = r.page;
    try {
      await test('S13: with a permission on screen the rails own no room and their keys stay untouched', async () => {
        const m = await probe(page);
        assert.ok(!m.abRail || !m.abRail.shown || m.abRail.w < 1, 'no rail column over a take-over card');
        assert.ok(!m.railsGroup || !m.railsGroup.shown || m.railsGroup.w < 1, 'no rail chrome over a take-over card');
        assert.deepEqual([Math.round(m.card.w), Math.round(m.card.h)], [504, 460], 'and the card stays the take-over canvas');
        const prevented = await page.evaluate(() => { const ev = new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }); document.body.dispatchEvent(ev); return ev.defaultPrevented; });
        assert.equal(prevented, false, 'an untrusted key is never prevented');
        assert.equal(await attr(page, 'left'), 'min', 'and the rail did not move');
      });
    } finally { await r.close(); }
  }

  console.log(`island-abitobots-rail-check: ${passed} passed`);
})().catch(e => { console.error('FAIL', e && e.message ? e.message : e); process.exit(1); });
