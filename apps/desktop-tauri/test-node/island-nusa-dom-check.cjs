'use strict';
/* HU-057 T1+T2: static structure of the Nusa notch in index.html + its css/mount (no browser).
   Run: node test-node/island-nusa-dom-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = path.join(__dirname, '..', 'frontend');
const read = f => fs.readFileSync(path.join(F, f), 'utf8');
const html = read('index.html');
let passed = 0;
const test = (_n, fn) => { fn(); passed += 1; };
const nusa = (() => { const a = html.indexOf('<section id="nusa"'); const b = html.indexOf('</section>', a); return a < 0 ? '' : html.slice(a, b); })();

test('scripts and css load in order', () => {
  const i = s => html.indexOf(s);
  assert.ok(i('island-nusa.js') > 0 && i('island-nusa-mount.js') > i('island-nusa.js'), 'model before mount');
  assert.ok(i('island-nusa-mount.js') > i('island-layout.js'), 'mount after island-layout.js');
  assert.ok(/<script defer src="island-nusa-mount\.js">/.test(html));
  assert.ok(i('island-nusa.css') > i('koda-skin.css'), 'css after koda-skin.css');
});
test('#nusa lives inside #island with the required ids', () => {
  assert.ok(nusa, '<section id="nusa"> exists');
  assert.ok(html.indexOf('<section id="nusa"') > html.indexOf('<div id="island">'));
  for (const id of ['nusa-veil', 'nusa-title', 'nusa-ring', 'nusa-date', 'nusa-time', 'nusa-bars', 'nusa-prev', 'nusa-next', 'nusa-body', 'nusa-panel', 'nusa-right', 'nusa-dots'])
    assert.ok(nusa.includes(`id="${id}"`), id);
});
test('three tabs, tablist semantics, no Chat tab', () => {
  assert.ok(/id="nusa-dots"[^>]*role="tablist"/.test(nusa));
  const tabs = nusa.match(/role="tab"/g) || [];
  assert.equal(tabs.length, 3);
  for (const t of ['inicio', 'agentes', 'avisos']) assert.ok(nusa.includes(`data-tab="${t}"`), t);
  assert.ok(!/chat/i.test(nusa));
  assert.equal((nusa.match(/aria-selected="true"/g) || []).length, 1);
});
test('no minibot or blob inside #nusa', () => {
  assert.ok(!/minibot|blobs|overview-view/.test(nusa));
});
test('css: black floating card, r20 on all four corners, no ears, hairline + centred shadow, veil tokens, legacy hidden in the idle overview only', () => {
  // isla-cualquier-lado S1/S5 (artboard 02): the notch's `0 0 26px 26px`, its #nusa-ear and its `0 18px 40px` are gone. K3-15 T10b
  // (S15): the idle overview card IS the approved canvas, so its radius is the canvas' own 20, not the old notch's 26.
  const css = read('island-nusa.css'), plain = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(/#island \{ background: #000; border-radius: 20px; \}/.test(plain), 'the idle overview card is r20 all round');
  assert.ok(!/border-radius:\s*0 0 26px 26px/.test(plain), 'no square-topped notch radius left');
  assert.ok(!/nusa-ear/.test(plain) && !/nusa-ear/.test(read('island-nusa-mount.js').replace(/^\s*\/\/.*$/gm, '')), 'no concave ears');
  assert.ok(/box-shadow: 0 0 0 1px var\(--win-line\), 0 12px 40px rgba\(0,0,0,\.45\)/.test(plain), 'hairline + centred drop shadow');
  // isla-cualquier-lado S1/S5: the notch CARD never wears its retired downward shadow again. K3-15 T5b (measured 10-dic) added a floating
  // PANEL to this file — the rail's search list — and the app's one panel shadow is exactly that value (the «+» menu in style.css wears
  // `0 18px 40px`), so the ban is on the CARD, not on the number: every rule carrying it is named here, and the card's own rule keeps the
  // hairline + centred shadow asserted just above.
  const downward = [...plain.matchAll(/([^{}]+)\{[^}]*0 18px 40px[^}]*\}/g)].map(m => m[1].trim());
  assert.deepEqual(downward, ['#abitobots-rail .ab-search'], `only the floating panel wears a drop shadow, never the notch card (${JSON.stringify(downward)})`);
  assert.ok(/#000/.test(css));
  for (const t of ['--island-live', '--sun', '--go', '--red-11']) assert.ok(css.includes(t), t);
  const sel = ':not([data-card]):not([data-question="pending"]):not([data-question="expired"]):not([data-question="outcome"])';
  assert.ok(css.includes(`#capsule[data-phase="expanded"][data-view="overview"]${sel}`));
  for (const hidden of ['#overview-view', '#blobs', '#minibots', '#island-header']) assert.ok(css.includes(hidden), hidden);
});
test('mount: uses the model, 30 s clock, wheel and keys, not while typing', () => {
  const js = read('island-nusa-mount.js');
  for (const s of ['AbitoNusa', 'clockText', '30000', 'wheelStep', 'keyStep', 'arrows', 'veilState', 'typing']) assert.ok(js.includes(s), s);
});
test('island.js: card geometry is the canvas (504x460), r20 on all four corners, anchored on the edge Rust sends', () => {
  const js = read('island.js');
  // K3-15 T10b (S15): the design's measured canvas is the card's ONE size table (geometry::CANVAS_*); the overview IS that box.
  assert.ok(/const CANVAS = Object\.freeze\(\{ w: 504, h: 460, menuH: 520, pageH: 540, r: 20 \}\)/.test(js), 'the canvas table');
  assert.ok(/const OVERVIEW = \{ w: CANVAS\.w, h: CANVAS\.h, r: CANVAS\.r, gap: 0, clay: 64, clayX: 382, cy: 230 \}/.test(js));
  assert.ok(/const radius = lerp\(COMPACT\.r, OVERVIEW\.r, p\)/.test(js), 'every corner goes 16 -> 20 (no square top)');
  assert.ok(/put\(island, 'borderRadius', `\$\{radius\}px \$\{radius\}px \$\{radius\}px \$\{radius\}px`\)/.test(js));
  assert.ok(!/rTop/.test(js), 'no top radius of its own');
  assert.ok(/function setPhase\(phase, nextEdge\)/.test(js) && /let edge = 'top'/.test(js), 'the edge comes from Rust with the phase');
});

const bodies = (() => { try { return read('island-nusa-bodies.js'); } catch { return ''; } })();
const strip = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
test('T3/T4: bodies script loads between the model and the mount', () => {
  const i = s => html.indexOf(s);
  assert.ok(i('island-nusa-bodies.js') > i('island-nusa.js') && i('island-nusa-bodies.js') < i('island-nusa-mount.js'));
  assert.ok(/<script defer src="island-nusa-bodies\.js">/.test(html));
});
test('T3/T4: bodies build DOM with textContent only (no markup sink) and never invent a host verb', () => {
  assert.ok(bodies, 'island-nusa-bodies.js exists');
  assert.doesNotMatch(strip(bodies) + strip(read('island-nusa-mount.js')), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(bodies, /textContent/);
  const verbs = [...strip(bodies).matchAll(/call\(\s*'([a-z_]+)'/g)].map(m => m[1]).sort();
  // K2-13 T6b-1 «Hoy» reads and decides through the EXISTING agent_action (the same command Ajustes → Agentes already uses):
  // no new Tauri command, no new bridge and no capability is added by the notch. Nothing else may join this list.
  // welcome-home: the Inicio has no ask field any more, so chat_action (submit/view) and dictation_action (status/hands_free) left the notch;
  // «Hoy» is the only host reader/decider left here. The icon buttons click existing elements and add no verb.
  // AVISOS-03 T7: `focus_host` joins the list for the row of a Gentle Shell notice whose folder the island knows (the
  // same existing closed verb notify.js/island.js already call); no new command, bridge or capability is added.
  assert.deepEqual([...new Set(verbs)], ['agent_action', 'focus_host']);
});
test('T3: Inicio (welcome-home) — Koda alone, five icon buttons that click the real destinations, no ask field, no host verb', () => {
  const body = strip(bodies);
  for (const s of ['Koda · en reposo', 'nusa-dock', 'nusa-dock-btn', 'dataset.tip', 'isTrusted', 'focusView',
    'open-chat', 'nusa-tab-agentes', 'nusa-tab-avisos']) assert.ok(bodies.includes(s), s);
  // the header already has Hoy and Ajustes: the dock must not repeat them (human, 16-nov)
  for (const s of ["label: 'Hoy'", "label: 'Ajustes'", 'abito:nusa-open-hoy', 'abito:nusa-open-settings']) assert.ok(!bodies.includes(s), 'the dock no longer has ' + s);
  for (const label of ['Conversar con Koda', 'Agentes', 'Avisos']) assert.ok(bodies.includes(`label: '${label}'`), label);
  // the ask field and everything that fed it is gone (a request is made from Chat)
  for (const gone of ['Pedile algo a Koda', 'nusa-field', 'nusa-input', 'nusa-send', 'nusa-reply', 'sendCheck', 'requestId', 'getRandomValues', 'hands_free', 'DRAFT_MAX', 'placeholder'])
    assert.ok(!body.includes(gone), `the Inicio no longer has «${gone}»`);
  // each dock button reuses the real element with a click and never reimplements the destination
  assert.match(body, /to\.click\(\)/);
});
test('T4: Agentes rows (bar, name, chip, ticker) with no avatar, and Avisos one line + mark all through desktop.dismiss', () => {
  for (const s of ['agentRows', 'abito:sessions-view', 'noticeLines', 'Marcar todo como leído', 'desktop.click', 'onState']) assert.ok(bodies.includes(s), s);
  assert.ok(/window\.desktop/.test(bodies) && /\.dismiss\(id\)/.test(bodies) && bodies.includes('N.dismissAll'), 'mark-all goes through window.desktop.dismiss via dismissAll');
  assert.doesNotMatch(strip(bodies), /AbitoClay|minibot|blob/i);
  assert.ok(!/pausa|pause/i.test(strip(bodies)), 'no pause button: the host has no per-session pause verb');
});
test('S13: the mount paints the veil colour from the model onto #nusa, following abito:sessions-view', () => {
  const js = read('island-nusa-mount.js');
  for (const s of ['veilColor', 'focusView', 'abito:sessions-view', "setProperty('--veil'"]) assert.ok(js.includes(s), s);
});
test('T3/T4 css: type scale 13/12/11, dock and rows exist', () => {
  const css = read('island-nusa.css');
  for (const s of ['.nusa-dock', '.nusa-dock-btn', '.nusa-dock-btn::after', '.nusa-agent', '.nusa-notice', 'font-size: 13px', 'font-size: 12px', 'font-size: 11px']) assert.ok(css.includes(s), s);
  for (const gone of ['.nusa-field', '.nusa-input', '.nusa-send', '.nusa-reply']) assert.ok(!css.includes(gone), `${gone} left with the field`);
});
test('Ver todas: the opener event is dispatched only from a trusted click; the ticker listens and re-checks canFocus; no innerHTML', () => {
  const b = read('island-nusa-bodies.js'), t = read('sessions-ticker.js'), css = read('island-nusa.css');
  assert.match(b, /class="?nusa-link nusa-all|'nusa-link nusa-all'/, 'the link');
  const at = b.indexOf("abito:sessions-all-open");
  assert.ok(at > 0, 'event dispatched');
  assert.equal(b.split("abito:sessions-all-open").length - 1, 1, 'dispatched in exactly one place');
  assert.match(b.slice(Math.max(0, at - 520), at), /addEventListener\('click',[^]*isTrusted !== true\) return/, 'only inside a click handler gated on isTrusted');
  assert.match(t, /document\.addEventListener\('abito:sessions-all-open', \(\) => \{ if \(canFocus\(\)\) openOverlay\(\); \}\);/, 'ticker listener re-checks canFocus');
  assert.equal(t.split('abito:sessions-all-open').length - 1, 1);
  assert.doesNotMatch(b, /innerHTML|outerHTML|insertAdjacentHTML/);
  assert.match(b, /data-nusa-sessions|dataset\.nusaSessions/, 'state attribute set by our code');
  assert.match(css, /#capsule\[data-nusa-sessions="open"\][^{]*#overview-view[^{]*\{[^}]*visibility:\s*visible/, 'css carve-out');
});
test('S3 (04 avisos 3): the notice pills keep their painted size and gain a 24 px tall hit area through ::after', () => {
  const css = read('island-nusa.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const decls = sel => {
    const out = {};
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!m[1].replace(/\s+/g, ' ').trim().split(',').map(s => s.trim()).includes(sel)) continue;
      for (const d of m[2].split(';')) { const i = d.indexOf(':'); if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim(); }
    }
    return out;
  };
  for (const sel of ['.nusa-link', '.nusa-markall', '.nusa-all', '.sessions-all-back']) {
    assert.equal(decls(sel).position, 'relative', `${sel} positions its own hit area`);
    const after = decls(`${sel}::after`);
    assert.equal(after.content, '""', `${sel}::after is a real (transparent) box`);
    assert.equal(after['min-height'], '24px', `${sel}: the hit area is at least 24 px tall`);
    assert.notEqual(after['pointer-events'], 'none', `${sel}: and it takes the pointer`);
  }
  // the painted pill did not grow: only the transparent box around it did
  assert.equal(decls('.nusa-link')['font-size'], '11px');
  assert.equal(decls('.nusa-link').padding, '1px 6px');
  assert.equal(decls('.nusa-markall').padding, '2px 10px');
});
console.log(`island-nusa-dom-check: ${passed} passed`);
