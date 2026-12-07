'use strict';
/* K3-15 T2 (S12, human verbatim: «verifica bien en koda que no quede ninguna funcionalidad que siempre se este usando el koda actual
   con sus gif y todo ello de manera eficiente»). Every Koda sprite in the app (island + disc + toast, the Ajustes sidebar, the desktop
   window) runs on ONE shared driver per window, and this check measures the driver through the pages that use it:
   · a ~80-100 ms timer, never a 60 Hz requestAnimationFrame;
   · nothing at all while the document is hidden, and a real resume on `visibilitychange`;
   · `backgroundPosition` written only when (row, frame, cell) changes — never the same value twice in a row, and far fewer writes
     than ticks on a held animation;
   · zero `getComputedStyle` / `getBoundingClientRect` per steady tick (the placement is cached and the prototypes are spied on);
   · reduced motion → a still frame;
   · the brain is untouched: every animation the island can decide still reaches the sheet through the driver, on its own row.
   The island window is measured twice: in a fake-DOM/fake-timer page (deterministic, real koda-catalog/koda-logic/koda-driver/koda-skin)
   and in real Chromium through the existing island-geometry harness. Nothing here touches the files S12 keeps read-only. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, 'frontend', f), 'utf8');
const has = f => fs.existsSync(path.join(root, 'frontend', f));
const code = f => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, ''); // prose in a comment is not a behaviour
const C = require('../frontend/koda-catalog.js');
let passed = 0;
const test = (_name, fn) => { fn(); passed += 1; };

// ---------------------------------------------------------------- source contract
test('one shared driver: every Koda window loads koda-driver.js before the script that paints it', () => {
  assert.ok(has('koda-driver.js'), 'frontend/koda-driver.js exists');
  const drv = code('koda-driver.js');
  assert.match(drv, /window\.KodaDriver/, 'it publishes window.KodaDriver');
  assert.doesNotMatch(drv, /requestAnimationFrame/, 'the driver never runs a 60 Hz frame loop');
  assert.match(drv, /document\.hidden/, 'it knows when the document is hidden');
  assert.match(drv, /visibilitychange/, 'and resumes on visibilitychange');
  assert.match(drv, /prefers-reduced-motion/, 'it honours reduced motion');
  assert.match(drv, /ResizeObserver/, 'layout events (ResizeObserver) invalidate the cached placement');
  assert.match(drv, /MutationObserver/, 'state changes (data-*) invalidate the cached placement');
  const interval = /INTERVAL_MS = (\d+)/.exec(drv);
  assert.ok(interval, 'the tick interval is a named constant');
  const ms = Number(interval[1]);
  assert.ok(ms >= 80 && ms <= 100, `a ~80-100 ms timer, got ${ms}`);
  assert.ok(Number(ms) >= 80 && Number(ms) <= 100);
  for (const html of ['index.html', 'desktop-character.html']) {
    const text = read(html);
    assert.ok(text.includes('koda-driver.js'), `${html} loads the shared driver as a classic tag`);
  }
  assert.ok(read('index.html').indexOf('koda-driver.js') < read('index.html').indexOf('koda-skin.js'), 'index.html: driver before koda-skin.js');
  assert.ok(read('index.html').indexOf('koda-logic.js') < read('index.html').indexOf('koda-driver.js'), 'index.html: the brain is loaded first');
  // The Ajustes window keeps its closed set of TWO <script> tags (settings-hub-check pins the count, and settings-app.js documents why):
  // the driver rides in the same module import list as the catalog and the brain, evaluated before the mount that paints Koda there.
  const entry = read('settings-app.js');
  assert.ok(entry.includes("import './koda-driver.js';"), 'settings-app.js imports the shared driver');
  assert.ok(entry.indexOf("import './koda-logic.js';") < entry.indexOf("import './koda-driver.js';"), 'after the brain it serves');
  assert.ok(entry.indexOf("import './koda-driver.js';") < entry.indexOf("import './settings-nusa-mount.js';"), 'and before the mount that paints the Ajustes Koda');
  assert.doesNotMatch(read('settings.html'), /koda-driver\.js/, 'settings.html never gains a third script tag');
  assert.ok(read('desktop-character.html').indexOf('koda-driver.js') < read('desktop-character.html').indexOf('desktop-character.js'), 'desktop-character.html: driver before the character');
  assert.ok(require('../packaging/lib.cjs').FRONTEND_FILES.includes('koda-driver.js'), 'packaging ships koda-driver.js');
});
test('the three drivers run on the shared driver and keep no 60 Hz loop of their own', () => {
  for (const f of ['koda-skin.js', 'settings-nusa-mount.js', 'desktop-character.js']) {
    const src = code(f);
    assert.match(src, /KodaDriver\.create\(/, `${f} creates the shared driver`);
    assert.doesNotMatch(src, /requestAnimationFrame\(/, `${f} never schedules its own animation frame`);
  }
});
test('the read-only brain and sheets are untouched (42 animations, the file-URL sheets)', () => {
  assert.equal(Object.keys(C.CATALOG).length, 42, 'koda-catalog.js still has the 42 rows');
  assert.equal(new Set(Object.values(C.CATALOG).map(a => a.row)).size, 42, 'one distinct sheet row per animation');
  assert.deepEqual([C.SHEETS[32].file, C.SHEETS[32].w, C.SHEETS[32].h], ['koda/koda-chibi-32.png', 256, 1344]);
  assert.deepEqual([C.SHEETS[24].file, C.SHEETS[24].w, C.SHEETS[24].h], ['koda/koda-chibi-24.png', 96, 168]);
  const brain = read('koda-logic.js');
  assert.match(brain, /YAWN_MS = 30000/, 'yawn stays at 30 s');
  assert.match(brain, /SLEEP_MS = 45000/, 'sleep stays at 45 s');
  assert.match(brain, /POSE_TO_ANIM/, 'the pose map stays in the brain');
  assert.match(brain, /REACTION_TO_ANIM/, 'the reaction map stays in the brain');
  assert.match(brain, /EXTRAS/, 'the rest beats stay');
  assert.match(brain, /MISCHIEF/, 'the mischief stays');
  assert.match(brain, /amasar/, 'the click kneads');
  assert.match(brain, /ronronear/, 'the hover purrs');
  assert.doesNotMatch(code('koda-skin.js'), /data:image\/png;base64/, 'the artboard data-URI mock is never ported');
});

// ---------------------------------------------------------------- a fake page: fake clock, fake timers, fake layout
function page(opts = {}) {
  let clock = 1000;
  const counters = { gcs: 0, rect: 0 };
  const writes = [];
  const intervals = [];
  const frames = [];
  const listeners = {};
  const observers = [];
  const created = [];
  let dirty = null;

  const makeStyle = () => {
    const t = { setProperty(k, v) { t[k] = String(v); }, getPropertyValue(k) { return t[k] === undefined ? '' : t[k]; }, removeProperty(k) { delete t[k]; } };
    return new Proxy(t, { get: (o, k) => (k in o ? o[k] : ''), set: (o, k, v) => { if (k === 'backgroundPosition') writes.push(String(v)); o[k] = String(v); return true; } });
  };
  const makeEl = (tag, id) => {
    const el = {
      tagName: String(tag).toUpperCase(), id: id || '', className: '', hidden: false, parentNode: null, children: [],
      attrs: {}, textContent: '', rect: { left: 0, top: 0, width: 0, height: 0 }, display: 'block', paddingLeft: '0px',
      style: makeStyle(),
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
      hasAttribute(k) { return k in this.attrs; }, removeAttribute(k) { delete this.attrs[k]; },
      appendChild(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.push(c); return c; },
      append(...nodes) { for (const n of nodes) this.appendChild(n); },
      prepend(c) { if (c.parentNode) c.remove(); c.parentNode = this; this.children.unshift(c); return c; },
      after(c) { const p = this.parentNode; if (!p) return c; const i = p.children.indexOf(this); p.children.splice(i + 1, 0, c); c.parentNode = p; return c; },
      remove() { const p = this.parentNode; if (p) { const i = p.children.indexOf(this); if (i >= 0) p.children.splice(i, 1); } this.parentNode = null; },
      addEventListener() {}, removeEventListener() {}, classList: { contains: () => false, add() {}, remove() {} },
      getBoundingClientRect() {
        counters.rect += 1; const r = this.rect;
        return { left: r.left, top: r.top, right: r.left + r.width, bottom: r.top + r.height, width: r.width, height: r.height };
      },
      querySelector: () => null, querySelectorAll: () => [],
    };
    el.dataset = new Proxy({}, {
      get: (t, k) => (k in t ? t[k] : undefined),
      set: (t, k, v) => { const s = String(v); if (t[k] !== s) { t[k] = s; dirty = { el, key: 'data-' + k.replace(/[A-Z]/g, m => '-' + m.toLowerCase()) }; } return true; },
      deleteProperty: (t, k) => { delete t[k]; dirty = { el, key: 'data-' + k }; return true; },
    });
    return el;
  };

  const els = {};
  const doc = {
    documentElement: makeEl('html'),
    body: makeEl('body'),
    hidden: !!opts.hidden,
    activeElement: null,
    getElementById: id => els[id] || null,
    querySelector: sel => (opts.query ? opts.query(sel) : null),
    querySelectorAll: () => [],
    createElement: tag => { const e = makeEl(tag); created.push(e); return e; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
  };
  for (const id of (opts.ids || [])) els[id] = makeEl('div', id);

  const ctx = {
    console,
    performance: { now: () => clock },
    requestAnimationFrame: fn => { frames.push(fn); return frames.length; },
    cancelAnimationFrame: () => {},
    setInterval: (cb, ms) => { const t = { cb, ms, next: clock + ms, live: true }; intervals.push(t); return t; },
    clearInterval: t => { if (t) t.live = false; },
    setTimeout: (cb, ms) => { const t = { cb, ms, next: clock + ms, live: true, once: true }; intervals.push(t); return t; },
    clearTimeout: t => { if (t) t.live = false; },
    matchMedia: () => ({ matches: !!opts.reduced, addEventListener() {}, addListener() {} }),
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe(_target, options) { observers.push({ kind: 'mutation', cb: this.cb, filter: (options && options.attributeFilter) || null }); }
      disconnect() {} takeRecords() { return []; }
    },
    ResizeObserver: class {
      constructor(cb) { this.cb = cb; }
      observe(target) { observers.push({ kind: 'resize', cb: this.cb, target }); }
      unobserve() {} disconnect() {}
    },
    Image: class { constructor() { this.complete = false; this.naturalWidth = 0; } set src(v) { this._src = v; } get src() { return this._src; } },
    AbitoClay: { create: () => makeEl('div'), reducedNow: () => !!opts.reduced },
    getComputedStyle: el => { counters.gcs += 1; return { display: (el && el.display) || 'block', visibility: 'visible', paddingLeft: (el && el.paddingLeft) || '0px' }; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener() {},
    document: doc,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);

  const advance = ms => {
    const end = clock + ms;
    while (clock < end) {
      clock += Math.min(16, end - clock);
      if (dirty) {
        const at = dirty; dirty = null;
        for (const o of observers) if (o.kind === 'mutation' && (!o.filter || o.filter.includes(at.key))) o.cb([], o);
      }
      for (const f of frames.splice(0)) f(clock);
      for (const t of intervals) if (t.live && clock >= t.next) { t.next = t.next + t.ms; if (t.once) t.live = false; t.cb(); }
    }
  };
  const setHidden = hidden => { doc.hidden = hidden; for (const fn of listeners.visibilitychange || []) fn({ type: 'visibilitychange' }); };
  const dispatch = (type, event) => { for (const fn of listeners[type] || []) fn(event || {}); };
  const load = f => vm.runInContext(read(f), ctx, { filename: f });
  const run = src => vm.runInContext(src, ctx);
  // a real ResizeObserver fires when a box appears or disappears: the page emulates that on demand
  const relayout = () => { for (const fn of listeners.resize || []) fn({ type: 'resize' }); for (const o of observers) if (o.kind === 'resize') o.cb([], o); };
  return { ctx, doc, els, created, counters, writes, intervals, advance, setHidden, dispatch, load, run, relayout, clock: () => clock };
}

// The island window: the real koda-catalog / koda-logic / koda-driver / koda-skin over a fake layout.
function islandPage(opts = {}) {
  const p = page({ ids: ['capsule', 'island', 'clay', 'nusa', 'nusa-right', 'nusa-body', 'chat-body', 'engine-band', 'compact-flag', 'notice-title', 'chat-input', 'notice-card'], ...opts });
  const { els, doc } = p;
  els.island.appendChild(els.clay); // #clay lives inside #island: the skin inserts the sprite after it
  els.island.appendChild(els.nusa); els.island.appendChild(els['nusa-right']);
  els.island.rect = { left: 0, top: 0, width: 300, height: 150 };
  els.clay.rect = { left: 118, top: 43, width: 64, height: 64 };
  els.nusa.display = 'none'; // settled compact/expanded without the Nusa notch: the free island branch
  els['engine-band'].display = 'none';
  els['compact-flag'].display = 'none';
  els['chat-body'].rect = { left: 60, top: 20, width: 240, height: 110 };
  els.capsule.dataset.phase = 'compact';
  for (const f of ['koda-catalog.js', 'koda-logic.js']) p.load(f);
  // deterministic dice (koda-skin hands Math.random to the brain): the ambient variety is exercised, not left to chance
  p.run("Math.random = (() => { const v = [0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.9]; let i = 0; return () => v[(i++) % v.length]; })()");
  if (has('koda-driver.js')) p.load('koda-driver.js'); // RED: on the old code the driver does not exist and the skin falls back to rAF
  p.load('koda-skin.js');
  const svg = { id: 'clay', classList: { contains: () => false } };
  const inst = p.ctx.AbitoClay.create(svg, {}); // the skin wraps create(): this is the tracked clay instance the brain reads
  const sprite = doc.body.children.find(c => c.className === 'koda-sprite') || els.island.children.find(c => c.className === 'koda-sprite');
  if (sprite) sprite.rect = { left: 0, top: 0, width: 64, height: 64 };
  return { ...p, inst, sprite };
}
const anim = p => p.doc.documentElement.dataset.kodaAnim || null;

// ---------------------------------------------------------------- RED/GREEN: cadence, hidden, writes, layout reads
test('the island driver ticks on a ~90 ms timer: at most 12 sheet writes per second, never the 60 of a 60 Hz loop', () => {
  const p = islandPage();
  p.advance(1000); // let it settle into the awake rest
  const before = p.writes.length, beforeTicks = (p.intervals.find(t => t.ms >= 80 && t.ms <= 100) || {}).live === undefined ? 0 : null;
  p.advance(1000);
  const perSecond = p.writes.length - before;
  assert.ok(perSecond > 0, `Koda is still painting (writes: ${perSecond})`);
  assert.ok(perSecond <= 12, `at most ~12 writes a second, got ${perSecond} (a 60 Hz loop writes ~60)`);
  assert.equal(beforeTicks, null, 'no timer is involved here: the write count is the budget');
});
test('the driver runs nothing while document.hidden and resumes on visibilitychange', () => {
  const p = islandPage();
  p.advance(600);
  p.setHidden(true);
  p.advance(300);
  const hiddenFrom = p.writes.length;
  p.advance(2000);
  assert.equal(p.writes.length, hiddenFrom, `nothing is painted while hidden (${p.writes.length - hiddenFrom} writes)`);
  const last = p.sprite.style.backgroundPosition;
  p.setHidden(false);
  p.advance(2000);
  const back = p.writes.slice(hiddenFrom);
  assert.ok(back.length > 0, 'painting resumes when the page is visible again');
  assert.ok(back.some(v => v !== last), `and it moves on from the frozen frame (${last}): ${back.slice(0, 6).join(' | ')}`);
});
test('backgroundPosition is written only when the cell changes, never the same value twice in a row', () => {
  const p = islandPage();
  p.advance(1000);
  const from = p.writes.length;
  p.advance(3000);
  const chunk = p.writes.slice(from), series = [p.writes[from - 1], ...chunk];
  assert.ok(chunk.length > 0, 'it painted');
  assert.ok(chunk.length <= 36, `at most 12 a second: ${chunk.length} writes in 3 s`);
  // a frame may come back (the sequence cycles), so the rule is «never the same value twice in a row», not «never twice»
  const repeated = series.filter((v, i) => i && v === series[i - 1]);
  assert.deepEqual(repeated, [], `no value is written twice in a row: ${series.slice(0, 10).join(' | ')}`);
});
test('a steady tick costs no getComputedStyle and no getBoundingClientRect (the placement is cached)', () => {
  const p = islandPage();
  p.advance(1500); // settle: the first placement, the first frames
  const stats = p.ctx.__kodaDriver.stats, places = stats.places;
  while (stats.places === places) p.advance(16); // start right after a fresh placement: the next one is 10 ticks away
  const g0 = p.counters.gcs, r0 = p.counters.rect;
  p.advance(600); // six ticks, all inside the slower placement cadence
  assert.equal(p.counters.gcs - g0, 0, `no getComputedStyle in a steady 600 ms (${p.counters.gcs - g0})`);
  assert.equal(p.counters.rect - r0, 0, `no getBoundingClientRect in a steady 600 ms (${p.counters.rect - r0})`);
  // ... and it is a bounded cadence, never a per-tick measurement
  p.advance(3000);
  const perTick = (p.counters.gcs - g0) + (p.counters.rect - r0);
  assert.ok(perTick <= 24, `a placement refresh at most every ~0.9 s: ${perTick} layout reads in 3.6 s`);
});
test('a data-* the placement reads re-measures once; the animation attribute itself never does', () => {
  const p = islandPage();
  p.advance(1200);
  const before = p.counters.gcs + p.counters.rect;
  p.doc.documentElement.dataset.kodaAnim = 'parpadear'; // the skin's own per-tick write must not invalidate anything
  p.advance(90);
  assert.equal(p.counters.gcs + p.counters.rect, before, 'data-koda-anim does not re-measure');
  p.els.nusa.display = 'block'; // now #nusa is on screen: the notch branch owns Koda
  p.els.nusa.dataset.tab = 'inicio';
  p.advance(90);
  assert.ok(p.doc.getElementById('nusa-right').children.length === 1, 'the placement followed the event: Koda moved into #nusa-right');
  assert.equal(p.sprite.dataset.kodaSlot, 'nusa');
});
test('reduced motion shows a still cell on a SLOW bounded cadence (every brain input is eventually re-evaluated)', () => {
  const p = islandPage();
  p.advance(600);
  p.doc.documentElement.dataset.motion = 'reduce';
  p.advance(300); // the change itself is an event: it re-measures, paints once and swaps to the slow timer
  const stats = p.ctx.__kodaDriver.stats, t0 = stats.ticks, from = p.writes.length;
  p.advance(3000);
  const perSecond = (stats.ticks - t0) / 3;
  assert.ok(perSecond > 0, 'the brain keeps being re-evaluated (not every input is an observed event)');
  assert.ok(perSecond <= 3, `a slow bounded cadence, at most ~3 ticks a second: ${perSecond}`);
  assert.ok(p.writes.length - from <= 1, `a still cell: ${p.writes.length - from} writes in 3 s of reduced motion`);
  assert.match(p.sprite.style.backgroundPosition, /^-?\d+px -?\d+px$/, 'Koda is still drawn');
  const t1 = stats.ticks, w1 = p.writes.length;
  p.setHidden(true);
  p.advance(2000);
  assert.deepEqual({ ticks: stats.ticks - t1, writes: p.writes.length - w1 }, { ticks: 0, writes: 0 }, 'and it is silent while hidden');
  p.setHidden(false);
  p.advance(1200);
  assert.ok(stats.ticks > t1, 'the slow cadence resumes on visibilitychange');
});
test('reduced motion: the composer focus and a bare poke reach the brain with no other event', () => {
  const p = islandPage();
  const cap = p.els.capsule;
  cap.dataset.phase = 'expanded'; cap.dataset.view = 'chat';
  p.doc.documentElement.dataset.motion = 'reduce';
  p.advance(2000); // opening the island plays «saludar» (1400 ms) even with reduced motion: let it end
  assert.equal(anim(p), 'respirar', 'awake and still, with nothing focused');
  // focus is neither an attribute nor an event the driver watches: only the slow cadence can see it
  p.doc.activeElement = p.els['chat-input'];
  p.advance(1200);
  assert.equal(anim(p), 'escucha', 'the composer focus reaches the brain');
  p.doc.activeElement = null;
  p.advance(1200);
  assert.equal(anim(p), 'respirar');
  // a key press and a pointer press only call brain.poke(): an asleep Koda has to wake on the slow cadence
  cap.dataset.view = 'overview'; cap.dataset.phase = 'compact';
  p.advance(50000); // 45 s of calm: it falls asleep (a still cell, the brain's decision)
  assert.equal(anim(p), 'dormir', 'asleep');
  p.dispatch('keydown', {});
  const keys = new Set(); for (let i = 0; i < 14; i += 1) { p.advance(90); keys.add(anim(p)); }
  assert.ok(keys.has('aparecer'), `a key press wakes it: ${[...keys].join()}`);
  p.advance(50000);
  assert.equal(anim(p), 'dormir', 'asleep again');
  p.dispatch('pointerdown', {});
  const clicks = new Set(); for (let i = 0; i < 14; i += 1) { p.advance(90); clicks.add(anim(p)); }
  assert.ok(clicks.has('aparecer'), `a pointer press wakes it: ${[...clicks].join()}`);
});
test('the brain still reaches the sheet through the driver, on its own row (island animations preserved)', () => {
  const p = islandPage();
  const seen = new Map();
  const note = () => {
    const id = anim(p);
    if (!id || !C.CATALOG[id]) return;
    const px = parseFloat(p.sprite.style.width) || 0;
    const pos = p.sprite.style.backgroundPosition || '';
    seen.set(id, pos);
    const y = Number((/\s(-?\d+)px$/.exec(pos) || [])[1]);
    assert.equal(y, -C.CATALOG[id].row * px, `${id}: painted on its own row (${pos} at ${px} px)`);
  };
  const step = n => { for (let i = 0; i < n; i += 1) { p.advance(90); note(); } };
  const cap = p.els.capsule;
  const setCapsule = o => { for (const k of Object.keys(o)) cap.dataset[k] = o[k]; };
  const pose = v => { p.inst.state = v; };
  const sessions = o => p.dispatch('abito:sessions-view', { detail: o });
  const row = state => ({ view: { state: 'ready', rows: [{ id: 'a', state: 'running', tools: { total: 5, steps: [{ state }] } }] }, focusId: 'a' });

  step(2);                                                                        // respirar
  for (let k = 0; k < 4; k += 1) { step(250); p.dispatch('keydown', {}); step(60); } // awake rest and play, kept awake by a key press between stretches
  step(530);                                                                      // bostezar, somnoliento, ovillo, dormir (30 / 41 / 45 s)
  p.dispatch('keydown', {}); step(16);                                            // a key press wakes it: aparecer (a click would knead instead)
  p.dispatch('pointermove', { clientX: 30, clientY: 30 }); step(16);              // ronronear
  p.dispatch('pointerdown', { clientX: 30, clientY: 30 }); step(30);              // amasar (2 s) then ronronear
  p.dispatch('pointerleave', {}); step(10);
  sessions(row('running')); step(10);                                      // trabaja
  sessions(row('done')); step(26);                                         // saltar at N of N, then trabaja
  step(1400);                                                                     // a long turn (over 2 minutes)
  sessions({ view: { state: 'ready', rows: [{ id: 'a', state: 'sleeping' }] }, focusId: 'a' }); step(40); // muy-feliz
  pose('think'); step(40);                                                        // piensa
  pose('listen'); step(40);                                                       // escucha
  pose('reject'); step(40);                                                       // triste
  pose('ratelimit'); step(40);                                                    // aburrido
  pose('dizzy'); step(40);                                                        // confundido
  pose('question'); step(20);                                                     // espera
  pose('approval'); step(20);                                                     // espera
  pose('finished'); step(20);                                                     // termino
  pose('idle'); step(4);
  for (const reaction of ['greeting', 'love', 'surprised', 'proud', 'wink', 'happy', 'annoyed']) { p.inst.reaction = reaction; step(40); }
  p.inst.reaction = null; step(6);
  setCapsule({ phase: 'expanded' }); step(40);                                    // correr → saludar
  setCapsule({ view: 'agentes' }); step(24);                                      // caminar
  setCapsule({ view: 'overview', noticeView: 'notices' }); step(30);              // curioso → termino
  setCapsule({ noticeView: null });
  p.els['notice-card'].dataset.severity = 'error'; step(20);                      // error
  p.els['notice-card'].dataset.severity = 'info'; step(20);                       // feliz on recovery
  p.els['engine-band'].display = 'block'; p.relayout(); step(40);                 // asustado → error
  p.els['engine-band'].display = 'none'; p.relayout(); step(40);                  // feliz again
  p.doc.activeElement = p.els['chat-input']; setCapsule({ view: 'chat' }); step(24); // escucha (composer focused)
  p.doc.activeElement = null; setCapsule({ phase: 'compact', view: 'overview' }); step(40); // desaparecer → aparecer

  const reached = [...seen.keys()].sort();
  const required = ['respirar', 'parpadear', 'tic-oreja', 'cola', 'estirarse', 'lamerse', 'sentarse', 'jugueton', 'perseguir-cola', 'bostezar',
    'somnoliento', 'ovillo', 'dormir', 'aparecer', 'ronronear', 'amasar', 'trabaja', 'espera', 'piensa', 'escucha', 'termino', 'error',
    'asustado', 'curioso', 'correr', 'saludar', 'caminar', 'saltar', 'muy-feliz', 'desaparecer', 'feliz', 'triste', 'aburrido', 'confundido',
    'carinoso', 'sorprendido', 'orgulloso', 'timido', 'enojado'];
  const missing = required.filter(id => !seen.has(id));
  assert.deepEqual(missing, [], `animations lost through the driver: ${missing.join(', ')} (reached ${reached.length}: ${reached.join(', ')})`);
  // the two rows the island can never decide: the island never hides itself (island-edge-check pins `hidden: false`), so
  // asomarse/esconderse stay a pure-brain case, and «reposo» is the Abito pose the toast badge paints (question-toast-check).
  assert.deepEqual(Object.keys(C.CATALOG).filter(id => !seen.has(id)).sort(), ['asomarse', 'esconderse', 'reposo'], 'exactly the three rows the island contract excludes');
});

// ---------------------------------------------------------------- the Ajustes sidebar driver
test('the Ajustes sidebar runs on the same driver: ~12 writes a second, still frame with reduced motion, silence when hidden', () => {
  const p = page({ ids: [] });
  for (const f of ['koda-catalog.js', 'koda-logic.js']) p.load(f);
  if (has('koda-driver.js')) p.load('koda-driver.js');
  p.load('settings-nusa.js');
  p.load('settings-nusa-mount.js');
  const sprite = p.created.find(e => e.className === 'nusa-sprite');
  assert.ok(sprite, 'the mount builds its sprite');
  p.advance(1000);
  const from = p.writes.length;
  p.advance(1000);
  const perSecond = p.writes.length - from;
  assert.ok(perSecond > 0 && perSecond <= 12, `at most ~12 writes a second, got ${perSecond}`);
  const series = [p.writes[from - 1], ...p.writes.slice(from)];
  assert.deepEqual(series.filter((v, i) => i && v === series[i - 1]), [], 'no value is written twice in a row: the cell, not the tick, decides the write');
  p.setHidden(true);
  p.advance(200);
  const hidden = p.writes.length;
  p.advance(1500);
  assert.equal(p.writes.length, hidden, 'nothing painted while hidden');
  p.setHidden(false);
  p.doc.documentElement.dataset.motion = 'reduce';
  p.advance(200);
  const still = p.writes.length;
  p.advance(2000);
  assert.ok(p.writes.length - still <= 1, `a still frame with reduced motion: ${p.writes.length - still} writes`);
});
test('reduced motion: the sidebar Koda still expires a non-looping mood back to breathing (R3-002)', () => {
  const hub = { side: null, on: null };
  const p = page({ query: sel => (sel === '#hub .hub-side' ? hub.side : sel === '#hub .hub-side .hub-item.on' ? hub.on : null) });
  hub.side = p.doc.createElement('div'); hub.side.className = 'hub-side';
  hub.on = p.doc.createElement('div'); hub.on.dataset.page = 'general';
  for (const f of ['koda-catalog.js', 'koda-logic.js']) p.load(f);
  if (has('koda-driver.js')) p.load('koda-driver.js');
  // a one-shot mood («saltar» never loops): the real model only voices looping moods today, and this expiry must still work
  p.run("window.AbitoSettingsNusa = { pageVoice: () => ({ phrase: 'x', mood: 'saltar' }), spriteLayout: () => ({ cell: 32, k: 3, px: 96 }), agentVeil: () => '#4d9fff' };");
  p.doc.documentElement.dataset.motion = 'reduce';
  p.load('settings-nusa-mount.js');
  const sprite = p.created.find(e => e.className === 'nusa-sprite');
  assert.ok(sprite, 'the mount builds its sprite');
  const row = id => `-${C.CATALOG[id].row * 96}px`;
  p.advance(300);
  assert.ok(sprite.style.backgroundPosition.endsWith(row('saltar')), `the page mood is painted: ${sprite.style.backgroundPosition}`);
  p.advance(2500); // «saltar» is over after 1.2 s: it must go back to breathing with no other event
  assert.ok(sprite.style.backgroundPosition.endsWith(row('respirar')), `the one-shot mood expired on its own: ${sprite.style.backgroundPosition}`);
});

console.log(`koda-driver-check (fake page): ${passed} passed`);

// ---------------------------------------------------------------- real Chromium, through the existing harness
const H = require('./island-geometry-harness.cjs');
if (!H.findPlaywright()) { console.log('SKIPPED koda-driver-check (real page): no playwright — NOT a pass'); process.exit(0); }
const SETUP = () => {
  // one driver per window, and the sprite's style object is the hand-rail: every write to it is counted
  const spr = document.querySelector('.koda-sprite[data-koda-slot="nusa"]') || document.querySelector('.koda-sprite');
  const real = spr.style, writes = [];
  const proxy = new Proxy(real, {
    get: (t, k) => { const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; },
    set: (t, k, v) => { if (k === 'backgroundPosition') writes.push(String(v)); t[k] = v; return true; },
  });
  Object.defineProperty(spr, 'style', { configurable: true, get: () => proxy, set: v => { real.cssText = v; } });
  const reads = { gcs: 0, rect: 0 };
  const og = window.getComputedStyle, ob = Element.prototype.getBoundingClientRect;
  // only the Koda drivers are measured: island.js has its own layout loop and is not this story's subject
  window.getComputedStyle = function (node, ps) { if (/koda-(skin|driver)\.js/.test((new Error()).stack || '')) reads.gcs += 1; return og.call(window, node, ps); };
  Element.prototype.getBoundingClientRect = function () { if (/koda-(skin|driver)\.js/.test((new Error()).stack || '')) reads.rect += 1; return ob.call(this); };
  window.__spy = { writes, reads, off: () => { window.getComputedStyle = og; Element.prototype.getBoundingClientRect = ob; delete spr.style; } };
};
(async () => {
  const r = await H.open({ sessions: [] });
  try {
    await r.page.waitForTimeout(1500);
    await r.page.evaluate(SETUP);
    const budget = await r.page.evaluate(() => new Promise(res => {
      const s = window.__kodaDriver && window.__kodaDriver.stats;
      const ticks0 = s ? s.ticks : -1;
      setTimeout(() => res({ ticks: s ? s.ticks - ticks0 : -1, writes: window.__spy.writes.length, reads: { ...window.__spy.reads }, anim: window.__koda && window.__koda.current,
        attr: document.documentElement.dataset.kodaAnim, pos: document.querySelector('.koda-sprite').style.backgroundPosition }), 2000);
    }));
    assert.ok(budget.ticks >= 0, 'the island window runs the shared driver (window.__kodaDriver)');
    assert.ok(budget.ticks <= 24, `at most 12 ticks a second: ${budget.ticks} in 2 s`);
    assert.ok(budget.ticks >= 8, `and it is alive: ${budget.ticks} ticks in 2 s`);
    assert.ok(budget.writes > 0 && budget.writes < budget.ticks, `far fewer writes than ticks on a held animation: ${budget.writes} writes / ${budget.ticks} ticks`);
    const dupes = await r.page.evaluate(() => window.__spy.writes.filter((v, i, a) => i && v === a[i - 1]).length);
    assert.equal(dupes, 0, 'no cell is written twice in a row');
    assert.ok(budget.reads.gcs + budget.reads.rect <= 12, `layout is not measured per tick: ${JSON.stringify(budget.reads)} in 2 s`);
    assert.ok(budget.anim && /^-?\d+px -?\d+px$/.test(budget.pos), 'Koda is still painted from the sheet');
    assert.equal(budget.attr, budget.anim, 'html[data-koda-anim] still mirrors window.__koda.current');
    // a steady window: never a layout read per tick
    // measured right after a fresh placement, so the driver's own ~0.9 s cadence cannot land inside the window. The live page keeps
    // emitting events (the sessions ticker), and an event DOES re-measure on purpose: what must be gone is a read per tick.
    const steady = await r.page.evaluate(() => new Promise(res => {
      const s = window.__kodaDriver.stats, p0 = s.places;
      const wait = () => {
        if (s.places === p0) { setTimeout(wait, 20); return; }
        const a = { ...window.__spy.reads }, w = window.__spy.writes.length, t = s.ticks;
        setTimeout(() => res({ gcs: window.__spy.reads.gcs - a.gcs, rect: window.__spy.reads.rect - a.rect, writes: window.__spy.writes.length - w, ticks: s.ticks - t }), 2000);
      };
      wait();
    }));
    assert.ok(steady.ticks >= 8, `the window is a real one: ${steady.ticks} ticks in 2 s`);
    assert.ok(steady.gcs + steady.rect <= 6, `a few layout reads at most, on events only: ${JSON.stringify(steady)}`);
    assert.ok((steady.gcs + steady.rect) * 4 <= steady.ticks, `never a read per tick: ${steady.gcs + steady.rect} reads / ${steady.ticks} ticks`);
    assert.ok(steady.writes > 0, `and the sheet keeps moving: ${steady.writes} writes`);
    // hidden: nothing runs, and it comes back
    const hidden = await r.page.evaluate(() => new Promise(res => {
      let flag = true;
      Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => flag });
      const s = window.__kodaDriver.stats, t0 = s.ticks, w0 = window.__spy.writes.length;
      document.dispatchEvent(new Event('visibilitychange'));
      setTimeout(() => {
        const quiet = { ticks: s.ticks - t0, writes: window.__spy.writes.length - w0 };
        flag = false; document.dispatchEvent(new Event('visibilitychange'));
        const t1 = s.ticks;
        setTimeout(() => res({ quiet, resumed: s.ticks - t1 }), 900);
      }, 900);
    }));
    assert.deepEqual(hidden.quiet, { ticks: 0, writes: 0 }, `paused while hidden: ${JSON.stringify(hidden.quiet)}`);
    assert.ok(hidden.resumed > 0, `resumed on visibilitychange: ${hidden.resumed} ticks`);
    // reduced motion: a still frame
    const still = await r.page.evaluate(() => new Promise(res => {
      document.documentElement.dataset.motion = 'reduce';
      setTimeout(() => {
        const s = window.__kodaDriver.stats, t0 = s.ticks, w0 = window.__spy.writes.length;
        const pos = document.querySelector('.koda-sprite').style.backgroundPosition;
        setTimeout(() => {
          document.documentElement.dataset.motion = 'full';
          res({ ticks: s.ticks - t0, writes: window.__spy.writes.length - w0, pos });
        }, 1200);
      }, 400);
    }));
    assert.ok(still.ticks > 0 && still.ticks <= 4, `a slow bounded cadence under reduced motion, not zero and not 60: ${still.ticks} ticks in 1.2 s`);
    assert.ok(still.writes <= 1, `one still cell: ${still.writes} writes`);
    assert.match(still.pos, /^-?\d+px -?\d+px$/, 'Koda is drawn on the still frame');
    const ids = await r.page.evaluate(() => ({ current: window.__koda.current, slots: [...document.querySelectorAll('.koda-sprite:not([hidden])')].map(e => e.dataset.kodaSlot) }));
    assert.ok(ids.current, 'window.__koda.current still names the animation');
    assert.ok(ids.slots.includes('nusa'), 'the nusa slot identity is preserved: ' + ids.slots.join());
    await r.page.evaluate(() => { if (window.__spy) window.__spy.off(); });
  } finally { await r.close(); }
  console.log('koda-driver-check: the real island page runs on one efficient driver');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
