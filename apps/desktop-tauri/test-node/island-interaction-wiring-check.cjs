'use strict';
/* #336 T1b-b — wiring contract (S3-S5): index.html loads the T1a module
   BEFORE island.js, and island.js feeds the module the live facts/events and
   calls back ONLY through the existing desktop facade verbs. Source-level
   contract: no DOM execution, no native app, no gesture proof — isTrusted
   rejection stays pinned by the module's own public test
   (island-interaction-check.cjs), never claimed here.
   Run: node apps/desktop-tauri/test-node/island-interaction-wiring-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const frontend = path.join(__dirname, '..', 'frontend');
const read = file => fs.readFileSync(path.join(frontend, file), 'utf8');
// the stub below serves the REAL pure phase view (#439): the island's render
// loop delegates dataset.phase to O.viewPhase, so the fixture must too
const OV = require(path.join(frontend, 'overview-view.js'));
let passed = 0, failed = 0;
const test = (name, fn) => { try { fn(); passed += 1; } catch (error) { failed++; console.error('FAIL ' + name + ': ' + error.message); } };

test('#336 index.html loads island-interaction.js exactly once, defer, before island.js', () => {
  const html = read('index.html');
  const scripts = [...html.matchAll(/<script\s+defer\s+src="([^"]+)"/g)].map(m => m[1]);
  assert.equal(scripts.filter(f => f === 'island-interaction.js').length, 1, 'exactly one script tag');
  const at = scripts.indexOf('island-interaction.js');
  assert.ok(at >= 0, 'the module must be in the curated script list');
  assert.ok(at < scripts.indexOf('island.js'), 'defer keeps document order: the module must run first');
  assert.ok(html.indexOf('src="island-interaction.js"') < html.indexOf('src="island.js"'), 'document order');
});

test('#336 island.js creates exactly ONE controller with the six required callbacks and hosted timers', () => {
  const src = read('island.js');
  assert.equal((src.match(/createController\(/g) || []).length, 1, 'one owned scheduler, never two');
  assert.match(src, /AbitoIslandInteraction\s*\?\s*window\.AbitoIslandInteraction\.createController\(\{/, 'the controller comes from the loaded module');
  for (const cb of ['now:', 'schedule:', 'cancel:', 'open:', 'autoClose:', 'onCountdown:']) {
    assert.ok(new RegExp(`\\b${cb}`).test(src), `callback ${cb}`);
  }
  assert.match(src, /schedule: \(fn, ms\) => setTimeout\(fn, ms\)/, 'hosted relative timers only');
  assert.match(src, /cancel: id => clearTimeout\(id\)/, 'the owned timer is cancellable');
});

test('#336 the effects go through the facade verbs and the adapter never moves focus', () => {
  const src = read('island.js');
  assert.match(src, /window\.desktop \? window\.desktop\.expand\(\)/, 'hover open requests the existing expand');
  assert.match(src, /window\.desktop \? window\.desktop\.autoClose\(\)/, 'the close is the new atomic verb');
  assert.match(src, /Promise\.reject\(new Error\('host unavailable'\)\)/, 'a missing host fails honestly');
  // scope the no-focus rule to the #336 adapter block: the file's own
  // pre-existing focus handling (Escape/focusAfterPhase) is not ours to touch.
  const start = src.indexOf('the inactivity interaction feed');
  const end = src.indexOf('---- notices (M2)');
  assert.ok(start >= 0 && end > start, 'the adapter block must exist between the pointer section and notices');
  assert.doesNotMatch(src.slice(start, end), /\.focus\(|set_focus/, 'the adapter never moves focus');
});

test('#336 the feed: facts update on native state/phase/view/DOM changes, prefs feed the typed pair', () => {
  const src = read('island.js');
  assert.match(src, /function syncInteraction\(/, 'one sync entry point');
  assert.match(src, /interaction\.update\(interactionFacts\(\)\)/, 'facts reach the module');
  assert.match(src, /function interactionFacts\(/, 'facts are built in one place');
  // every blocker of the public contract is fed explicitly (fail closed on absence)
  for (const key of ['question:', 'approval:', 'request:', 'decision:', 'card:', 'dragging:', 'editing:', 'composing:', 'draft:', 'settings:']) {
    assert.ok(src.includes(key), `blocker fact ${key}`);
  }
  for (const key of ['state:', 'view:', 'settled:', 'nativeReady:']) assert.ok(src.includes(key), `host fact ${key}`);
  // native snapshot + phase/view + focus/draft + IME + prefs are the feed points
  assert.match(src, /syncInteraction\(\);/, 'sync is called from the feeds');
  assert.match(src, /attributeFilter: \['data-phase', 'data-view', 'data-settings', 'data-question', 'data-card'\]/, 'the capsule attributes are observed');
  assert.match(src, /compositionstart/, 'an IME session is a blocker');
  assert.match(src, /interaction\.enter\(/, 'pointer entry feeds the module');
  assert.match(src, /interaction\.leave\(/, 'pointer leave feeds the module');
  assert.match(src, /interaction\.engage\(/, 'a deliberate click/keyboard engagement feeds the module');
  assert.match(src, /setPreferences\(/, 'preferences reach the module');
  assert.match(src, /applyInteractionPrefs\(/, 'the typed pair goes through one guarded adapter');
  assert.match(src, /autoCloseSeconds/, 'the projection field is read');
  assert.match(src, /pagehide.*interaction\.stop\(\)|interaction\.stop\(\)/, 'teardown stops the scheduler');
});

test('#336 no innerHTML is reintroduced in island.js (#411) and the adapter owns no geometry', () => {
  const src = read('island.js');
  assert.doesNotMatch(src, /innerHTML/, 'icons stay DOM nodes, text stays textContent');
  assert.doesNotMatch(src, /requestAnimationFrame\(.*syncInteraction/, 'no frame loop feeds the scheduler');
  // The scheduler (island-interaction.js) never polls. The adapter has exactly ONE bounded re-read of the live :hover hit-test, only
  // while the controller believes the pointer is inside: a swallowed pointerleave sends no event, so nothing else would notice it.
  const polls = src.match(/setInterval\([^\n]*interaction[^\n]*/g) || [];
  assert.equal(polls.length, 1, 'one hover re-read, no other interaction polling');
  assert.match(polls[0], /interaction\.snapshot\(\)\.inside && !document\.hidden\) syncInteraction\(\)/, 'guarded by «inside» and a visible page');
  assert.match(polls[0], /, 1000\)/, 'once a second');
  assert.doesNotMatch(fs.readFileSync(path.join(frontend, 'island-interaction.js'), 'utf8'), /setInterval/, 'the module itself owns only the one hosted timer');
});

// ---- #336 L18: the engagement press through the facade spy ------------------
// Executes the REAL island.js + the REAL interaction module in a VM with a
// minimal host fixture; window.desktop and invoke are SPIES. isTrusted:true
// here is HANDLER SIMULATION ONLY — no native gesture, focus or geometry is
// proven (the module's own isTrusted rules stay pinned in
// island-interaction-check.cjs).
function engagementFixture(openOnHover, options) {
  const vm = require('node:vm');
  // island-free-drag S4: the desktop-character adapter is optional; the spies record a real pick-up/carry/end when it is present
  const pet = options && options.pet ? { picked: [], carried: [], ended: [] } : null;
  let hovering = false;
  const intervalsList = [];
  const moduleApi = require(path.join(frontend, 'island-interaction.js'));
  const invocations = [];
  const desktopCalls = [], dismissed = [], foldGens = [];
  let hostFoldGen = 0, foldCalls = 0, hostRefuses = false, staleReply = false, controller = null;
  const byId = new Map();
  const windowListeners = Object.create(null);
  const documentListeners = Object.create(null);
  const observers = [];
  const resolved = value => ({
    then(ok) { ok(value); return this; },
    catch() { return this; },
    finally(fn) { fn(); return this; },
  });
  // …and the host's refusal, delivered to the rejection branch only (the real invoke rejects; never a resolved value)
  const rejected = value => ({
    then(_ok, fail) { if (fail) fail(value); return this; },
    catch(fail) { fail(value); return this; },
    finally(fn) { fn(); return this; },
  });
  const timers = new Map(); let nextTimer = 0, clock = 0;
  const makeEl = () => {
    const listeners = Object.create(null), attrs = new Map();
    return {
      hidden: true, inert: false, disabled: false, value: '', textContent: '', tabIndex: 0,
      dataset: {}, matches() { return false; },
      style: { width: '', height: '', top: '', bottom: '', left: '', borderRadius: '',
        setProperty() {}, getPropertyValue() { return '1'; }, removeProperty() {} },
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute(k, v) { attrs.set(k, v); }, getAttribute(k) { return attrs.get(k) ?? null; }, removeAttribute() {}, appendChild() {},
      before(el) { byId.set(el.id, el); },
      replaceChildren() {},
      addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
      removeEventListener() {},
      fire(type, ev) { for (const fn of listeners[type] || []) fn(ev); },
      focus() {}, click() { this.fire('click',{isTrusted:false,preventDefault(){}}); },
      querySelectorAll() { return []; }, querySelector() { return null; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10 }; },
      closest() { return null; },
    };
  };
  byId.set('capsule', Object.assign(makeEl(), { matches: sel => (sel === ':hover' ? hovering : false) }));
  byId.set('island', Object.assign(makeEl(), { matches: sel => (sel === ':hover' ? hovering : false) }));
  const documentStub = {
    documentElement: makeEl(),
    body: makeEl(),
    activeElement: makeEl(), // not a text field, so editing stays false
    getElementById(id) { if (!byId.has(id)) byId.set(id, makeEl()); return byId.get(id); },
    querySelectorAll() { return []; }, querySelector() { return null; },
    createElement() { return makeEl(); }, importNode(n) { return n; },
    addEventListener(name, fn) { (documentListeners[name] ||= []).push(fn); },
    removeEventListener() {},
    dispatchEvent(ev) { for (const fn of documentListeners[ev.type] || []) fn(ev); return true; },
  };
  let snapshotState = { state: 'compact', notices: [], card: null, request: null,
    revision: 1, motionOverride: false, unavailable: false };
  const desktopHandlers = [];
  // R3-001/R4-002: a deferred host verb lets a test decide WHEN (and whether) expand/autoClose settles
  const deferred = { expand: null, autoClose: null }, deferredLog = { expand: [], autoClose: [] };
  const defer = kind => { const d = { ok: null, fail: null, then(ok, fail) { d.ok = ok; d.fail = fail; return d; }, catch() { return d; } }; deferred[kind] = d; return d; };
  const takeDeferred = kind => { const d = deferred[kind]; if (!d) return null; deferred[kind] = null; deferredLog[kind].push(d); return d; };
  const desktop = {
    onState(fn) { desktopHandlers.push(fn); return () => {}; },
    snapshot() { return resolved(snapshotState); },
    expand() { desktopCalls.push('expand'); return takeDeferred('expand') || resolved(snapshotState); },
    close() { desktopCalls.push('close'); return resolved(snapshotState); },
    // K3-11/R1-001: the real host compares the generation the fold carried with the current one and refuses a stale fold through
    // the existing denied path; a deferred call is settled by the test, which decides that outcome explicitly.
    autoClose(expectGen) {
      desktopCalls.push('autoClose'); foldGens.push(expectGen);
      const deferredCall = takeDeferred('autoClose');
      const stale = expectGen !== undefined && expectGen !== hostFoldGen;
      if (deferredCall) return deferredCall;
      return stale || hostRefuses ? rejected({ code: 'denied', message: 'Denied: La isla tiene una interacción pendiente.' }) : resolved(snapshotState);
    },
    // R3-002: a reply can arrive out of order (an older value than the page already holds)
    foldEngaged() { hostFoldGen += 1; foldCalls += 1; return resolved(staleReply ? 0 : hostFoldGen); },
    dismiss(id) { desktopCalls.push('dismiss'); dismissed.push(id); return resolved(snapshotState); },
    click() { return resolved(snapshotState); },
    allow() { return resolved(snapshotState); },
    deny() { return resolved(snapshotState); },
  };
  const sandbox = {
    console,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    performance: { now: () => clock },
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, {fn, ms, due:clock+ms}); return id; },
    clearTimeout(id) { timers.delete(id); }, setInterval(fn, ms) { intervalsList.push({ fn, ms }); return intervalsList.length; }, clearInterval() {},
    requestAnimationFrame() { return 1; },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    DOMParser: class { parseFromString() { return { documentElement: { nodeName: 'svg' } }; } },
    MutationObserver: class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} },
    AbitoNotify: require('../frontend/notify-view.js'),
    AbitoOverview: {
      viewPhase: OV.viewPhase,
      motionState: () => 'full', honorSystemMotion: () => false, choosePose: () => 'idle',
      hostPoseView: () => ({ tracker: { failing: false, since: 0 }, pose: null }),
      connectionView: () => ({ word: '', detail: '', tone: '', aria: '', icon: '' }),
      bridgeView: () => null, noticeView: () => null, hotkeyView: () => null,
      noticeBandView: OV.noticeBandView, finishedCardView: OV.finishedCardView,
      noticeListView: OV.noticeListView,
      cardConnection: () => null, engineRowView: () => null, expiryLabel: () => '', expiryAria: () => '',
      cardView: () => ({ kind: 'inert', tone: '', icon: null, word: '', aria: '' }),
      infoLabel: a => a, hoverScale: () => 1,
    },
    AbitoCharacter: { create: () => ({ chat() {}, dragStart() {}, dragMove() {}, dragEnd() {},
      hover() {}, busy() {}, activity() {}, question() {}, snapshot() {}, destroy() {}, motionChanged() {} }) },
    AbitoIcons: { svg: () => '', ring: () => '' },
    // the controller island.js builds, captured so a test can change the saved preference mid-countdown
    AbitoIslandInteraction: { ...moduleApi, createController: (...args) => (controller = moduleApi.createController(...args)) },
    __TAURI__: { core: { invoke(cmd, args) {
      invocations.push({ cmd, args });
      if (cmd === 'prefs_action') return resolved({ sound: false, avatarColors: {}, autoCloseSeconds: 15, openOnHover, ...(options && options.prefs) });
      if (cmd === 'hotkey_action') return resolved({ status: 'disabled' });
      if (cmd === 'question_action') return resolved({ available: false, pending: null });
      return resolved({});
    } } },
    desktop,
    document: documentStub,
  };
  if (pet) {
    sandbox.AbitoIslandDesktop = {
      canPickUp: () => (options.pet.canPickUp ? options.pet.canPickUp() : true),
      pickUp: (x, y) => pet.picked.push([x, y]),
      carry: (x, y) => pet.carried.push([x, y]),
      carryEnd: (x, y) => pet.ended.push([x, y]),
      flyOutOrHome() {},
      attach() {},
      snapshot() {},
      init: () => Promise.resolve(),
      ready: Promise.resolve(),
    };
  }
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  sandbox.addEventListener = (name, fn) => { (windowListeners[name] ||= []).push(fn); };
  sandbox.removeEventListener = () => {};
  sandbox.dispatchEvent = ev => { for (const fn of windowListeners[ev.type] || []) fn(ev); return true; };
  vm.runInNewContext(read('island.js'), sandbox, { filename: 'island.js' });
  const fire = (bag, type, ev) => { for (const fn of bag[type] || []) fn(ev); };
  const pointer = extra => Object.assign({ isTrusted: true, pointerType: 'mouse', buttons: 0,
    clientX: 5, clientY: 5, isPrimary: true, button: 0 }, extra);
  return {
    invocations, desktopCalls, dismissed, foldGens,
    foldCalls() { return foldCalls; }, hostFoldGen() { return hostFoldGen; },
    hostRefuses(on = true) { hostRefuses = on; },
    staleGenReplies(on = true) { staleReply = on; },
    setPrefs(p) { controller.setPreferences(p); },
    ok() { byId.get('notice-card-ok').fire('click',{isTrusted:true}); },
    view() { return byId.get('capsule').dataset.view; },
    noticeName() { return byId.get('notice-card-name').textContent; },
    permission() { return byId.get('permission'); },
    windowHover(on) { byId.get('capsule').matches = sel => sel === ':hover' && on; },
    pillHover(on) { byId.get('island').matches = sel => sel === ':hover' && on; },
    update(extra) { snapshotState={...snapshotState,...extra}; for(const fn of desktopHandlers) fn(snapshotState); },
    advance(ms) { const end=clock+ms; for(;;) { const next=[...timers].sort((a,b)=>a[1].due-b[1].due)[0]; if(!next||next[1].due>end) break; clock=next[1].due; timers.delete(next[0]); next[1].fn(); } clock=end; },
    pin() { const el = byId.get('island-pin'); assert.ok(el, 'accessible manual pin control exists'); el.fire('click', {isTrusted:true,type:'click',button:0}); return el.getAttribute('aria-pressed'); },
    // the boot render mutates the observed attributes: fire them once
    mutate() { for (const o of observers) o.cb([]); },
    capsule() { return byId.get('capsule'); },
    intervals() { return intervalsList; },
    tickIntervals() { for (const i of intervalsList) i.fn(); },
    seed(state) {
      snapshotState = { ...snapshotState, state };
      for (const fn of desktopHandlers) fn(snapshotState);
      // K3-15 T5a: the page derives `data-phase` from its OWN spring (island.js render), and this VM stubs requestAnimationFrame, so a
      // render publishes «compact» whatever the fake host says — the spring never lands here. The fake host therefore has the LAST word on
      // the phase, AFTER the page has reacted to the state change (a real spring settles on this same value; island-canvas-check measures
      // the landing in real Chromium). The published `data-view`/`data-rails` still come from the page's own render.
      for (const o of observers) o.cb([]);
      byId.get('capsule').dataset.phase = state === 'expanded' ? 'expanded' : 'compact';
    },
    enter() { hovering = true; byId.get('capsule').fire('pointerenter', pointer({ type: 'pointerenter' })); byId.get('island').fire('pointerenter', pointer({ type: 'pointerenter' })); },
    leave() { hovering = false; byId.get('capsule').fire('pointerleave', pointer({ type: 'pointerleave' })); byId.get('island').fire('pointerleave', pointer({ type: 'pointerleave' })); },
    press() { fire(windowListeners, 'pointerdown', pointer({ type: 'pointerdown', target: { closest: () => null } })); },
    // Koda: a press on the bare pill at a screen point, then pointer travel in screen px
    pressAt(screenX, screenY) { fire(windowListeners, 'pointerdown', pointer({ type: 'pointerdown', screenX, screenY, target: { closest: () => null } })); },
    moveTo(screenX, screenY, buttons = 1) { fire(windowListeners, 'pointermove', pointer({ type: 'pointermove', screenX, screenY, buttons })); },
    blur() { fire(windowListeners, 'blur', { type: 'blur' }); },
    cancel() { fire(windowListeners, 'pointercancel', pointer({ type: 'pointercancel' })); },
    moves() { return invocations.filter(i => /^island_move/.test(i.cmd)); },
    // a press on an element that matches the real selector list (e.g. a link): closest honours the selector
    pressOn(tag) { fire(windowListeners, 'pointerdown', pointer({ type: 'pointerdown', ctrlKey: true,
      target: { closest: sel => (String(sel).split(',').map(x => x.trim()).includes(tag) ? {} : null) } })); },
    // island-free-drag S3/S4: a press on the character itself (as a real hit-test on #clay reports it)
    pressCharacter(clientX, clientY, screenX, screenY) {
      const target = { closest: sel => (String(sel).split(',').map(x => x.trim()).includes('#clay') ? {} : null), setPointerCapture() {} };
      fire(windowListeners, 'pointerdown', pointer({ type: 'pointerdown', clientX, clientY, screenX, screenY, target })); },
    // T7: under the Koda skin #clay is hidden; the character a human sees and grabs is the .koda-sprite drawn beside it
    pressSprite(clientX, clientY, screenX, screenY) {
      const target = { classList: { contains: c => c === 'koda-sprite' }, closest: sel => (String(sel).split(',').map(x => x.trim()).includes('.koda-sprite') ? {} : null), setPointerCapture() {} };
      fire(windowListeners, 'pointerdown', pointer({ type: 'pointerdown', clientX, clientY, screenX, screenY, target })); },
    movePointer(clientX, clientY, screenX, screenY, buttons = 1) {
      fire(windowListeners, 'pointermove', pointer({ type: 'pointermove', clientX, clientY, screenX, screenY, buttons })); },
    pet() { return pet; },
    island() { return byId.get('island'); },
    shapes() { return invocations.filter(i => i.cmd === 'island_shape').map(i => i.args.payload); },
    // island-free-drag S3: the layout model publishes what the compact island should show (abito:compact-view)
    compactView(detail) { fire(documentListeners, 'abito:compact-view', { type: 'abito:compact-view', detail }); },
    release() { fire(windowListeners, 'pointerup', pointer({ type: 'pointerup' })); },
    click() { fire(documentListeners, 'click', pointer({ type: 'click' })); },
    // K3-11/R1-001: the REAL sequences on the card's OWN controls (the target itself, never an ancestor). The stubs are faithful to
    // the DOM: #question is an ANCESTOR of the control, so `closest('#question')` on the control returns the card.
    answer(kind = 'click') { // 'text' is keydown(letter) → input → keydown(Enter), 'wheel' the button gesture with a wheel inside
      const card = { closest: () => null };
      const control = { matches: sel => String(sel).includes('textarea') || String(sel).includes('button'), closest: sel => (sel === '#question' ? card : (String(sel).includes('button') || String(sel).includes('textarea') ? control : null)) };
      const steps = kind === 'text' ? [['keydown', 'a'], ['input'], ['keydown', 'Enter']] : kind === 'wheel' ? [['pointerdown'], ['wheel'], ['click']] : [['pointerdown'], ['click']];
      for (const [type, key] of steps) fire(documentListeners, type, pointer({ type, target: control, key }));
    },
    // K3-11/MOUSE-001: the REAL DOM shape of a mouse answer. notify.js draws every row and approval button with its label, its
    // number / box and its key as <span> CHILDREN inside the <button> (rowNode / renderApproval), so a human's real click lands on a
    // <span> INSIDE the button — never on the button itself. `part` says which node the pointer hit: 'label'/'kbd'/'box' (a nested
    // span, the live case) or 'button' (the target itself, what the older tests simulate).
    answerInCard(part = 'label', kind = 'click', outside = false) {
      const matches = (sel, name) => String(sel).split(',').map(x => x.trim()).includes(name);
      const card = { closest: () => null, matches: () => false }; // #question: an ancestor, never a control
      const inCard = sel => (sel === '#question' && !outside ? card : null);
      // the <button>: its `closest` walks up to the card, exactly like the DOM (the span's `closest` returns THIS, never itself)
      const control = { closest: inCard, matches: () => false };
      const nested = { closest: sel => (sel === '#question' ? inCard(sel) : (matches(sel, 'button') ? control : null)), matches: () => false };
      const button = { closest: sel => (sel === '#question' ? inCard(sel) : (matches(sel, 'button') ? button : null)), matches: sel => matches(sel, 'button') };
      const target = part === 'button' ? button : nested;
      const sequences = { click: [['pointerdown'], ['click']], text: [['keydown', 'a'], ['input'], ['keydown', 'Enter']], wheel: [['wheel']] };
      for (const [type, key] of sequences[kind] || sequences.click) fire(documentListeners, type, pointer({ type, target, key }));
    },
    // K3-11/TV-REG-001: a press on the form's background — inside #question, on NO control (the form is only an ancestor)
    pressBackground() { fire(documentListeners, 'pointerdown', { type: 'pointerdown', isTrusted: true, target: { closest: sel => (sel === '#question' || String(sel).includes('form') ? {} : null), matches: () => false } }); },
    // K3-11/R1-002: a trusted gesture inside the card that is NOT one of its answer controls (a wheel, a click on the text)
    gestureInCard(type, onControl = false) {
      const card = { closest: () => null };
      const control = { closest: sel => (sel === '#question' ? card : (String(sel).includes('button') ? control : null)) };
      fire(documentListeners, type, { type, isTrusted: true, target: {
        closest: sel => (sel === '#question' ? card : (onControl && String(sel).includes('button') ? control : null)),
        matches: sel => onControl && String(sel).startsWith('button') } });
    },
    defer(kind) { defer(kind); },
    settle(kind, ok = true, at = 0) { const d = deferredLog[kind][at]; assert.ok(d, `a deferred ${kind} #${at} was really requested`); d[ok ? 'ok' : 'fail'](); },
    // K3-11: the merged pending fact notify.js publishes for both lanes, and a typed character in the chat field
    asks(detail) { fire(documentListeners, 'abito:asks-pending', { type: 'abito:asks-pending', detail }); },
    question(detail) { fire(documentListeners, 'abito:question', { type: 'abito:question', detail }); },
    typing() { fire(documentListeners, 'input', { type: 'input', isTrusted: true }); },
    reveal(extra) { fire(documentListeners, 'abito:question', { type: 'abito:question', detail: { pending: true, show: true, reveal: true, ...extra } }); },
    // Execute the shipped global pointer handlers around an independently owned
    // control callback. This models DOM bubbling, not native/trusted input.
    activateControl(_name, button) {
      const el = makeEl(); let actions = 0;
      el.closest = selector => button && selector.split(',').map(s => s.trim()).includes('button') ? el : null;
      el.onclick = () => { actions++; };
      const event = pointer({ target: el, type: 'pointerdown', defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; } });
      fire(windowListeners, 'pointerdown', event);
      fire(windowListeners, 'pointerup', { ...event, type: 'pointerup' });
      if (!event.defaultPrevented) el.onclick();
      return actions;
    },
    dragReleases() { return invocations.filter(i => i.cmd === 'drag_release'); },
    // WebKit's live pill hit-test: the truth when a pointerleave was swallowed
    hover(on) { hovering = on; },
    // the focused element: { tag, type, hidden } as the live DOM would report it
    focus(spec) {
      const el = makeEl();
      el.type = spec.type; el.tagName = String(spec.tag).toUpperCase();
      el.matches = sel => String(sel).split(',').map(x => x.trim()).includes(spec.tag); // faithful: ANY <input> matches «input»
      el.hidden = !!spec.hidden; el.closest = () => (spec.hidden ? { hidden: true, inert: true } : null);
      el.getClientRects = () => (spec.hidden ? [] : [{}]); el.offsetParent = spec.hidden ? null : {};
      documentStub.activeElement = el;
    },
  };
}

// isla-cualquier-lado S2 (human: «solo el círculo con koda pero sin que esté oculto»): the folded island is Koda's disc and it
// NEVER hides at the screen edge any more, whatever the time spent folded, the sound setting or an old stored absence preference.
for (const [name, prefs] of [
  ['muted (was: hidden after 1 s)', { sound: false }],
  ['sound on, old 10 s default', { sound: true, absenceSeconds: 10 }],
  ['old 300 s maximum', { sound: true, absenceSeconds: 300 }],
]) test('S2 a folded island is never concealed at the edge: ' + name, () => {
  const f = engagementFixture(false, { prefs }); f.mutate(); f.seed('compact');
  for (let i = 0; i < 3; i++) { f.advance(301000); f.mutate(); }
  assert.equal(f.capsule().dataset.edgeHidden, undefined, 'data-edge-hidden is never written');
  assert.doesNotMatch(String(f.island().style.top), /^-/, 'the disc is never slid up out of the screen');
  for (const shape of f.shapes()) assert.ok(shape.h >= 32, 'the native island never shrinks into the edge: ' + JSON.stringify(shape));
});
test('S2 the island no longer wires an edge-hide timer', () => {
  assert.doesNotMatch(read('island.js'), /createEdgeController|setConcealed|__islandConceal|edgeHidden|absenceSeconds/, 'no edge-hide wiring is left');
  assert.doesNotMatch(read('island-interaction.js'), /createEdgeController|EDGE_ABSENCE/, 'the module no longer exports the edge-hide timer');
});

for (const [name, card, blocked] of [
  ['expired', {state:'pending',reason:null,expires_at:'2000-01-01T00:00:00Z'}, false],
  ['pending', {state:'pending',reason:null,expires_at:'2099-01-01T00:00:00Z'}, true],
  ['inert', {state:'inert',reason:'closed',expires_at:'2099-01-01T00:00:00Z'}, false],
  ['invalid expiry', {state:'pending',reason:null,expires_at:'invalid'}, false],
]) test('compact card gate: ' + name, () => {
  const f=engagementFixture(false); f.update({card:{operation:'Read files',...card}}); f.seed('compact');
  assert.equal(f.permission().hidden, name === 'invalid expiry', 'expired/inert cards remain visible; invalid shape stays hidden');
  // isla-cualquier-lado S2: pending (blocked) or not, the folded island is never concealed at the edge
  f.advance(301000); assert.equal(f.capsule().dataset.edgeHidden, undefined, blocked ? 'pending card' : 'no pending card');
});

for (const [surface, button] of [
  ['header home tab', true], ['header chat tab', true], ['gear', true], ['mute', true],
  ['pill', false], ['pill choice', false], ['Spotify np-pill', false],
  ['usage stat card', false], ['GitHub row', false], ['GitHub control', true],
  ['notice band', false], ['notice open button', true], ['notice dismiss button', true], ['notice clear button', true],
  ['session row', false], ['session ticker', false],
]) test('expanded press preserves the ' + surface + ' action without toggling or collapsing', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  assert.equal(f.activateControl(surface, button), 1, 'the independently owned control action runs once');
  assert.equal(f.invocations.filter(i => /^drag_/.test(i.cmd)).length, 0, 'no island press/release IPC');
  assert.deepEqual(f.desktopCalls, [], 'no expand, close or auto-close');
});

test('a click on the collapsed bar expands on release without a release toggle', () => {
  const f = engagementFixture(false); f.mutate();
  f.press();
  assert.deepEqual(f.desktopCalls, [], 'a press alone may still become a move');
  f.release();
  assert.deepEqual(f.desktopCalls, ['expand']);
  assert.equal(f.dragReleases().length, 0);
  assert.deepEqual(f.moves(), [], 'a click never moves the island');
});

test('Koda: dragging the collapsed bar moves the island and does not expand it', () => {
  const f = engagementFixture(false); f.mutate();
  f.pressAt(900, 40); f.moveTo(903, 42);
  assert.deepEqual(f.moves(), [], 'under 6 px it is still a click');
  f.moveTo(950, 300); f.moveTo(20, 1000); f.release();
  assert.deepEqual(JSON.parse(JSON.stringify(f.moves().map(i => [i.cmd, i.args]))), [
    ['island_move_begin', { x: 900, y: 40 }],
    ['island_move', { x: 950, y: 300 }],
    ['island_move', { x: 20, y: 1000 }],
    ['island_move_end', {}],
  ]);
  assert.deepEqual(f.desktopCalls, [], 'a move never expands');
  assert.equal(f.invocations.filter(i => /^drag_/.test(i.cmd)).length, 0, 'the pill drag never reaches the character/click path');
});

test('Koda: the expanded island moves from its pill too; the window moving under the pointer (pointercancel/blur) never ends the move', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  f.pressAt(500, 100); f.moveTo(500, 400); f.cancel(); f.blur(); f.moveTo(520, 420);
  assert.deepEqual(f.moves().map(i => i.cmd), ['island_move_begin', 'island_move', 'island_move'], 'still moving after cancel/blur');
  f.release();
  assert.deepEqual(f.moves().map(i => i.cmd), ['island_move_begin', 'island_move', 'island_move', 'island_move_end']);
  assert.deepEqual(f.desktopCalls, [], 'no expand, close or auto-close');
  f.press(); f.cancel();
  assert.deepEqual(f.desktopCalls, [], 'a cancelled click on a compact or expanded pill does nothing');
});

test('Koda: a lost release ends the move on the next pointer move seen without the button, so the island never sticks to the mouse', () => {
  const f = engagementFixture(false); f.mutate();
  f.pressAt(900, 40); f.moveTo(950, 300); f.moveTo(960, 310, 0); f.moveTo(1200, 900, 0);
  assert.deepEqual(f.moves().map(i => i.cmd), ['island_move_begin', 'island_move', 'island_move_end']);
  assert.deepEqual(f.desktopCalls, [], 'a lost release never expands');
});

test('Koda: a control or a link inside the island never starts a move', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  f.pressOn('a'); f.moveTo(800, 800); f.release();
  assert.deepEqual(f.moves(), []);
});

test('#421 a Ctrl+click press on a link never starts a drag: no drag_press, no toggle, no collapse verb (facade spy)', () => {
  const f = engagementFixture(false);
  f.mutate();
  f.seed('expanded');
  f.pressOn('#settings a');
  f.release();
  assert.equal(f.invocations.filter(i => i.cmd === 'drag_press').length, 0, 'the link owns its click: no native drag press');
  assert.equal(f.dragReleases().length, 0, 'no release to toggle the island');
  assert.deepEqual(f.desktopCalls.filter(c => c !== 'expand'), [], 'no collapse verb after the click');
});

test('#421 expanded links and the bare capsule never start an island press', () => {
  const f = engagementFixture(false);
  f.mutate(); f.seed('expanded');
  f.pressOn('a'); f.release(); f.press(); f.release();
  assert.equal(f.invocations.filter(i => /^drag_/.test(i.cmd)).length, 0);
  assert.deepEqual(f.desktopCalls, []);
});

test('#336 hover-open engagement and later presses never collapse the expanded island', () => {
  const f = engagementFixture(true);
  f.mutate(); f.enter();
  assert.deepEqual(f.desktopCalls, ['expand']);
  f.seed('expanded');
  f.press(); f.release(); f.click();
  f.press(); f.release(); f.click();
  assert.equal(f.dragReleases().length, 0);
  assert.deepEqual(f.desktopCalls, ['expand'], 'the click feed retains non-press auto-close policy');
});

test('#336 with hover-open off a compact press requests expansion, not a native toggle', () => {
  const f = engagementFixture(false);
  f.mutate(); f.enter();
  assert.deepEqual(f.desktopCalls, []);
  f.press(); f.release(); f.click();
  assert.deepEqual(f.desktopCalls, ['expand']);
  assert.equal(f.dragReleases().length, 0);
});

test('A04a shipped pin button toggles and resets when native collapse settles', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  assert.equal(f.pin(), 'true'); assert.equal(f.pin(), 'false'); assert.equal(f.pin(), 'true');
  f.seed('compact'); f.seed('expanded'); assert.equal(f.pin(), 'true', 'collapse cleared the old pin');
});

// ---- #419: the approved countdown decoration surface -----------------------

test('#419 index.html carries exactly one aria-hidden hidden countdown element inside #island', () => {
  const html = read('index.html');
  assert.equal((html.match(/id="island-countdown"/g) || []).length, 1, 'exactly one countdown element');
  const el = html.match(/<div id="island-countdown"[^>]*><\/div>/);
  assert.ok(el, 'the element is an empty decoration div');
  assert.match(el[0], /aria-hidden="true"/, 'pure decoration: hidden from the tree');
  assert.match(el[0], / hidden/, 'starts hidden; only the view shows it');
  const island = html.indexOf('<div id="island">');
  const at = html.indexOf('id="island-countdown"');
  const header = html.indexOf('<header id="island-header"');
  assert.ok(island >= 0 && island < at && at < header, 'the bar lives inside #island, before the header');
  assert.doesNotMatch(el[0], /style=|onclick|on\w+=/, 'strict CSP: no inline style or handlers');
});

test('#419 island.js wires the published countdown into the guarded view (two spots only)', () => {
  const src = read('island.js');
  assert.equal((src.match(/createCountdownView\(/g) || []).length, 1, 'the view is created exactly once');
  assert.match(src, /document\.getElementById\('island-countdown'\)/, 'the approved element is the only surface');
  // guarded creation: a missing module, export or element keeps everything a no-op
  const creation = src.match(/const countdownView = [\s\S]*?;/);
  assert.ok(creation, 'one guarded view creation');
  assert.match(creation[0], /window\.AbitoIslandInteraction\s*&&/, 'module present');
  assert.match(creation[0], /createCountdownView/, 'export present');
  assert.match(creation[0], /countdownEl/, 'element present');
  assert.match(src, /onCountdown: value => \{ if \(countdownView\) countdownView\.update\(value\); \}/,
    'the hook renders the published value and nothing else');
  assert.doesNotMatch(src, /innerHTML/, 'no innerHTML anywhere (#411 unchanged)');
});

test('#419 style.css rules: theme tokens, transform token, reduced motion, no system media query', () => {
  const css = read('style.css');
  assert.ok(/#island-countdown \{/.test(css), 'the bar has rules');
  assert.match(css, /transform: scaleX\(var\(--island-countdown-fraction/, 'the fraction drives the shrink');
  const reduce = css.match(/html\[data-motion="reduce"\] #island-countdown[^{]*\{[^}]*\}/);
  assert.ok(reduce && /transition:\s*none/.test(reduce[0]), 'Abito owns reduced motion: reduce removes the transition');
  const block = css.match(/#island-countdown \{[^}]*\}/)[0];
  assert.match(block, /position:\s*absolute/, 'no layout shift: the bar never reflows the island');
  assert.match(block, /pointer-events:\s*none/, 'decoration never intercepts input');
  assert.match(block, /var\(--faint\)/, 'track uses an existing theme token');
  assert.match(block, /height:\s*3px/, '#437 D11: the design draws a 3 px countdown bar at the bottom (was 2 px)');
  assert.ok(/#island-countdown::before \{[^}]*var\(--island-live\)/.test(css), 'fill uses an existing theme token');
  assert.doesNotMatch(css.slice(css.indexOf('#island-countdown')), /@media[^{]*prefers-reduced-motion/,
    'no system media query: island.js paints data-motion');
});

const finishedNotice=id=>({id,kind:'settled',title:'Pi terminó',agent:'pi',projectName:id,detail:'No confirma éxito',at:Date.now(),expiresAt:Date.now()+60000});
test('A04c shipped finished opens its lane, holds 5200ms, then folds without dismissing (a HIDDEN island it revealed itself)',()=>{
  const f=engagementFixture(false); f.mutate(); f.seed('hidden'); f.update({notices:[finishedNotice('fresh')]});
  assert.equal(f.view(),'notices'); assert.ok(f.desktopCalls.includes('expand'),'a hidden island is revealed through the host verb');
  f.seed('expanded'); f.advance(5199); assert.equal(f.desktopCalls.includes('autoClose'),false);
  f.advance(1); assert.equal(f.view(),'overview'); assert.equal(f.desktopCalls.filter(x=>x==='autoClose').length,1); assert.equal(f.desktopCalls.includes('dismiss'),false);
});
// HU-006 (human: «que salga en la isla compactada y que no me lo agrande»; S4/S6): a compact island never grows by itself, and an
// island the human opens afterwards is theirs: the finished timer never folds it.
test('A04c HU-006: a finished notice on a compact island does not expand it, and a human-opened island is never auto-folded',()=>{
  const f=engagementFixture(false); f.mutate(); f.seed('compact'); f.update({notices:[finishedNotice('fresh')]});
  assert.equal(f.desktopCalls.includes('expand'),false,'S4: no automatic expand while compact');
  f.seed('expanded'); f.advance(5200);
  assert.equal(f.desktopCalls.includes('autoClose'),false,'S6: the human opened it; it is not folded for them');
  assert.equal(f.desktopCalls.includes('dismiss'),false);
});
for(const [name,protect] of [['human engagement',f=>f.click()],['pending request',f=>f.update({request:{}})],['transport failure',f=>f.update({unavailable:true})]]) test('A04c '+name+' prevents the finished timer collapsing the island',()=>{
  const f=engagementFixture(false); f.mutate(); f.seed('hidden'); f.update({notices:[finishedNotice('fresh')]}); f.seed('expanded'); protect(f); f.advance(5200);
  assert.equal(f.view(),'overview'); assert.equal(f.desktopCalls.includes('autoClose'),false);
});
test('A04c the finished pane selects the new tail, not the oldest retained notice',()=>{
  const f=engagementFixture(false); f.mutate(); f.seed('compact'); const old=finishedNotice('old'); f.update({notices:[old]}); f.seed('expanded');
  f.update({notices:[old,finishedNotice('fresh')]}); assert.equal(f.noticeName(),'fresh');
  f.ok(); assert.deepEqual(f.dismissed,['fresh'],'OK dismisses the displayed exact notice, never the oldest row');
});
test('A04c a user-opened overview returns from finished without auto-fold',()=>{
  const f=engagementFixture(false); f.mutate(); f.seed('expanded'); f.update({notices:[finishedNotice('fresh')]}); f.advance(5200);
  assert.equal(f.view(),'overview'); assert.equal(f.desktopCalls.includes('autoClose'),false);
});
// ---- auto-minimize (human: «abito se minimice después de un tiempo y no lo hace») ----------------------------------------------
test('B0 control: a quiet expanded island folds after Ajustes -> auto_close_seconds (15 s)', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  f.advance(14999); assert.equal(f.desktopCalls.includes('autoClose'), false);
  f.advance(1); assert.equal(f.desktopCalls.filter(x => x === 'autoClose').length, 1);
});
test('B1 the pointer that left WITHOUT a pointerleave (input-shape change swallowed it) does not hold the island open', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  f.enter();                      // the pointer was over the island...
  f.hover(false);                 // ...and WebKit now reports it is NOT hovering (no pointerleave was delivered)
  f.mutate();                     // any DOM/phase change re-feeds the facts
  f.advance(15000);
  assert.equal(f.desktopCalls.filter(x => x === 'autoClose').length, 1, 'the live :hover hit-test wins over a missed leave');
});
test('B2 a pointer that really is still over the island keeps it open (no regression)', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  f.enter(); f.hover(true); f.mutate();
  f.advance(60000);
  assert.equal(f.desktopCalls.includes('autoClose'), false);
  f.leave(); f.hover(false); f.advance(15000);
  assert.equal(f.desktopCalls.filter(x => x === 'autoClose').length, 1, 'leaving restarts the full delay');
});
test('B3 a focused radio/checkbox of a structured question is not «editing text»; a text field still is', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  f.focus({ type: 'checkbox', tag: 'input' }); f.mutate(); f.advance(15000);
  assert.equal(f.desktopCalls.filter(x => x === 'autoClose').length, 1, 'a checkbox holds no text');
});
test('B4 a text field that is hidden or inert (a closed question card) no longer holds the island open', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  f.focus({ type: 'text', tag: 'textarea', hidden: true }); f.mutate(); f.advance(15000);
  assert.equal(f.desktopCalls.filter(x => x === 'autoClose').length, 1);
  const g = engagementFixture(false); g.mutate(); g.seed('expanded');
  g.focus({ type: 'text', tag: 'textarea' }); g.mutate(); g.advance(60000);
  assert.equal(g.desktopCalls.includes('autoClose'), false, 'a visible text field still protects what is being typed');
});
test('B5 the retired edge-hide delay is gone from the host too (isla-cualquier-lado S2)', () => {
  const prefs = fs.readFileSync(path.join(__dirname, '../src/prefs.rs'), 'utf8');
  assert.doesNotMatch(prefs, /ABSENCE_SECONDS|SetAbsenceSeconds|"set_absence_seconds"/, 'no stored edge-hide delay nor its command');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../src/settingshost.rs'), 'utf8'), /absenceSeconds/, 'the settings view no longer projects it');
  assert.doesNotMatch(read('island.js'), /notice: !!\(current\?\.notices/, 'status notices do not feed the interaction guard');
});

// ---- K3-11 «Koda se minimiza sola si no queda nada pendiente» ---------------------------------------------------------------
// notify.js publishes the merged pending fact of BOTH question lanes; the island decides the fold here: only an island the ask
// NOTICE opened, only after the 3000 ms «Recibida», never with «Nunca», and never once the human did anything else in the window.
// The fold is the same atomically guarded `autoClose` verb every other fold uses (the host still refuses while anything waits).
const revealOnFolded = f => { f.question({ show: true, reveal: true }); return f.desktopCalls.filter(c => c === 'expand').length; };
test('K3-11 (1/3): an island the ask notice opened folds back 3000 ms after nothing waits', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  assert.equal(revealOnFolded(f), 1, 'a new question on a folded island reveals it through the host verb');
  f.seed('expanded'); // the host's own snapshot lands expanded
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(2999);
  assert.equal(f.desktopCalls.includes('autoClose'), false, 'never instantly: «Recibida» stays on screen');
  f.advance(1);
  assert.equal(f.desktopCalls.filter(c => c === 'autoClose').length, 1, 'the same guarded fold every other path uses');
  assert.equal(f.desktopCalls.includes('close'), false, 'never a manual close');
});
test('K3-11 (3): an island the human had open when the question arrived is never folded', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  assert.equal(revealOnFolded(f), 0, 'an expanded island is only moved to the question view, never re-opened');
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(3000);
  assert.equal(f.desktopCalls.includes('autoClose'), false, 'it is the human\'s: answering does not fold it');
});
test('K3-11 (2): a question that arrives during those 3 s cancels the fold', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(1500);
  f.asks({ pending: true, foldAfterMs: null }); // something waits again: the batch is not settled
  f.advance(3000);
  assert.equal(f.desktopCalls.includes('autoClose'), false, 'the pending fact cancels the scheduled fold');
});
test('K3-11 (4): any engagement other than answering the card makes the island the human\'s', () => {
  for (const engage of ['click', 'typing']) {
    const f = engagementFixture(false); f.mutate(); f.seed('compact');
    revealOnFolded(f); f.seed('expanded');
    if (engage === 'click') f.click(); else f.typing(); // a click elsewhere / typing in the chat
    f.asks({ pending: false, foldAfterMs: 3000 });
    f.advance(3000);
    assert.equal(f.desktopCalls.includes('autoClose'), false, `${engage}: the human did something else in the window`);
  }
  const answered = engagementFixture(false); answered.mutate(); answered.seed('compact');
  revealOnFolded(answered); answered.seed('expanded');
  answered.answer(); // the answer gesture itself, inside #question, keeps the ask's own reveal
  answered.asks({ pending: false, foldAfterMs: 3000 });
  answered.advance(3000);
  assert.equal(answered.desktopCalls.filter(c => c === 'autoClose').length, 1, 'answering the card is never «engagement»');
});
test('K3-11 (5): «Nunca» (auto_close_seconds 0) means do not fold after answering either', () => {
  const f = engagementFixture(false, { prefs: { autoCloseSeconds: 0 } }); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(3000);
  assert.equal(f.desktopCalls.includes('autoClose'), false, 'the human asked Koda never to fold itself');
  f.advance(60000);
  assert.equal(f.desktopCalls.includes('autoClose'), false, 'and the inactivity fold is off too, as before');
});

test('K3-11 (R1-002): only the answer gesture is exempt — a wheel or a key on the card, even over its buttons', () => {
  for (const [gesture, onControl] of [['wheel', false], ['keydown', false], ['wheel', true]]) {
    const f = engagementFixture(false); f.mutate(); f.seed('compact');
    revealOnFolded(f); f.seed('expanded');
    f.gestureInCard(gesture, onControl); // scrolling/reading, even over «Aprobar»: the human touched the window
    f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
    assert.equal(f.desktopCalls.includes('autoClose'), false, `${gesture}${onControl ? ' over an answer button' : ''}: never the answer`);
  }
});
test('K3-11 (R3-001/R4-001): a refused fold is decided from the CURRENT host facts, whatever the callback order', () => {
  const hostCard = () => ({ operation: 'Escribir en notas', state: 'pending', reason: null, expires_at: new Date(Date.now() + 60000).toISOString() });
  for (const clearedFirst of [true, false]) {
    const f = engagementFixture(false); f.mutate(); f.seed('compact');
    revealOnFolded(f); f.seed('expanded'); f.defer('autoClose');
    f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
    const closes = () => f.desktopCalls.filter(c => c === 'autoClose').length;
    f.update({ card: hostCard() }); // the host holds an approval card…
    if (clearedFirst) f.update({ card: null }); // …cleared before the refusal arrives
    f.settle('autoClose', false); f.advance(3000); // the refusal, then the same 3000 ms
    assert.equal(closes(), clearedFirst ? 2 : 1, clearedFirst ? 'nothing waits: re-armed at once' : 'still waiting: no retry');
    if (!clearedFirst) { f.update({ card: null }); f.advance(3000); assert.equal(closes(), 2, 'the clearing snapshot re-arms it'); }
  }
});
test('K3-11 (REG-001): a late refusal never restores a fold a newer ask cancelled or re-owned', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.defer('autoClose');
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(3000); // close #1 is in flight…
  f.asks({ pending: true, foldAfterMs: null }); // …a newer ask cancels the fold…
  f.asks({ pending: false, foldAfterMs: 3000 }); // …and its own answer owns it now
  f.defer('autoClose');
  f.advance(3000); // close #2 is in flight
  const closes = () => f.desktopCalls.filter(c => c === 'autoClose').length;
  assert.equal(closes(), 2);
  f.settle('autoClose', false, 0); f.update({ card: null }); // the STALE refusal of close #1 lands late, then a snapshot
  f.advance(3000);
  assert.equal(closes(), 2, 'the stale refusal re-armed nothing');
});
test('K3-11 (REG-002): a late success never clears the marker of a newer reveal', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.defer('autoClose');
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(3000); // the close is in flight…
  f.seed('compact'); f.question({ show: true, reveal: true }); f.seed('expanded'); // …a newer ask reopens the island
  f.settle('autoClose', true); // the old close's success lands late
  f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000); // the new confirmed answer
  assert.equal(f.desktopCalls.filter(c => c === 'autoClose').length, 2, 'the newer reveal still folds');
});
test('K3-11 (R1-001/R3-001/R4-001): a REAL answer sequence arms the fold; a wheel inside it is engagement', () => {
  const armed = kind => {
    const f = engagementFixture(false); f.mutate(); f.seed('compact');
    revealOnFolded(f); f.seed('expanded');
    if (kind !== 'click') f.answer(kind); else f.answer();
    f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
    return f.desktopCalls.filter(c => c === 'autoClose').length;
  };
  assert.equal(armed('click'), 1, 'pointerdown → click on the button, then the confirmed answer: it folds');
  assert.equal(armed('text'), 1, 'typing in the answer field → Enter, then the confirmed answer: it folds');
  assert.equal(armed('wheel'), 0, 'a wheel over the same button in the middle of the gesture is not an answer');
});
test('K3-11 (R1-001): an engagement during the flight sends a stale generation and the host refuses the fold', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded'); f.defer('autoClose');
  f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000); // the timer fired: the fold is already on its way
  const sent = f.foldGens[0];
  f.gestureInCard('wheel'); // the human resumes while the request is in flight: the host generation moves
  assert.ok(f.hostFoldGen() > sent, 'the engagement bumped the host generation');
  f.settle('autoClose', false); // the host decides now and refuses the stale fold
  f.advance(3000);
  assert.equal(f.desktopCalls.filter(c => c === 'autoClose').length, 1, 'a stale fold is never retried');
});
test('K3-11 (R1-001): every event that takes the fold away calls fold_engaged once, and the fold carries that generation', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  const before = f.foldCalls();
  f.gestureInCard('wheel');
  assert.equal(f.foldCalls(), before + 1, 'one engagement, one bump');
  f.seed('compact');
  revealOnFolded(f); f.seed('expanded'); // a new ask re-opens the fold, so the next answer can fold
  f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
  assert.equal(f.foldGens.at(-1), f.hostFoldGen(), 'the fold names the generation the page holds');
  assert.equal(f.desktopCalls.filter(c => c === 'autoClose').length, 1, 'a current generation folds');
});
test('K3-11 (R4-001): three consecutive refusals with the same facts stop until a new fact arrives', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded'); f.hostRefuses(true);
  f.asks({ pending: false, foldAfterMs: 3000 });
  // only the ASK fold carries a generation; the 15 s inactivity fold in the same window carries none
  const attempts = () => f.foldGens.filter(gen => gen !== undefined).length;
  for (let attempt = 0; attempt < 3; attempt += 1) f.advance(3000); // every fold comes back refused
  assert.equal(attempts(), 3, 'three attempts, then the cap holds');
  f.advance(9000);
  assert.equal(attempts(), 3, 'the cap stops the loop by itself');
  f.asks({ pending: true, foldAfterMs: null }); // a cancel, then a new answer: a genuinely new fact
  f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
  assert.equal(attempts(), 4, 'a new fact is a new opportunity');
});
test('K3-11 (R1-002): changing the saved preference to «Nunca» during the countdown cancels the fold', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(1500); // the countdown is running…
  f.setPrefs({ autoCloseSeconds: 0, openOnHover: false }); // …«Nunca» is saved before it fires
  f.advance(3000);
  assert.equal(f.foldGens.length, 0, 'the timer re-reads the preference and never folds');
});
test('K3-11 (R3-002): an out-of-order older reply never lowers the generation the page holds', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.gestureInCard('wheel'); // generation 1, the newest the page has seen
  const held = f.hostFoldGen();
  f.staleGenReplies(); // every answer from here on carries an OLDER value than the page holds
  f.seed('compact'); revealOnFolded(f); f.seed('expanded'); // the new reveal re-opens the fold
  f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
  assert.equal(f.foldGens.at(-1), held, 'the page keeps the greatest generation it ever saw');
});
test('K3-11 (TV-REG-001): a press on the card background (a container, not a control) is engagement', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded'); f.pressBackground(); // the form the controls live in: inside #question, on no control
  f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
  assert.equal(f.desktopCalls.includes('autoClose'), false, 'the form is an ancestor, never the answer control');
});
test('K3-11 (R3-003/R4-002): an engagement during the reveal keeps the island the human\'s', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  f.defer('expand');
  f.question({ show: true, reveal: true }); // the ask is opening it...
  f.click();                                // ...and the human clicks something else meanwhile
  f.settle('expand');                       // the expand completes AFTER that engagement
  f.seed('expanded');
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(3000);
  assert.equal(f.desktopCalls.includes('autoClose'), false, '«the ask opened it» is never resurrected');
});
// ---- K3-11/MOUSE-001: the human's mouse answers, and the pointer never leaves the island ---------------------------------------
// The live failure (real GNOME/Wayland session, binary 34bc9d1): two synthetic QP/1 questions opened the compact island by
// notice; the human answered the first and then the LAST with the real mouse, with the pointer parked over the island, and the
// island stayed expanded for 46 s with `why=puntero-dentro`. These tests reproduce that exact sequence: the pointer enters and stays
// inside, the answers are REAL mouse clicks (a `<span>` drawn inside the row's `<button>`, never the button itself), and the merged
// pending fact arrives as notify.js publishes it.
const askFolds = f => f.foldGens.length; // only the ASK fold carries a generation (the 15 s inactivity fold carries none)
// one answer of the batch: the human's own pointerdown → click on a row of the card
const answerWithMouse = (f, part = 'label') => {
  const engaged = f.foldCalls();
  f.answerInCard(part);
  return f.foldCalls() - engaged; // 1 = the shipped handler treated the answer gesture as ENGAGEMENT (the fold was lost)
};
test('K3-11 (MOUSE-001): a real mouse click lands on the row\'s label span — the answer gesture must keep the ask fold', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  const bumps = answerWithMouse(f, 'label');
  assert.equal(bumps, 0, 'the click on the <span class="q-label"> inside the row\'s <button> is the answer, never engagement');
  const g = engagementFixture(false); g.mutate(); g.seed('compact');
  revealOnFolded(g); g.seed('expanded');
  assert.equal(answerWithMouse(g, 'button'), 0, 'the target itself (the older simulation) stays an answer too');
});
test('K3-11 (MOUSE-002): the full two-question batch folds 3000 ms after the last «Recibida» with the pointer parked inside', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  assert.equal(revealOnFolded(f), 1, 'the ask notice revealed a folded island');
  f.seed('expanded');
  f.enter(); f.hover(true); // a real mouse sits over the island and never leaves it
  f.asks({ pending: true, foldAfterMs: null }); // the first question waits
  assert.equal(answerWithMouse(f), 0, 'the first answer is the gesture, not engagement');
  f.advance(1000);
  f.mutate();
  assert.equal(answerWithMouse(f), 0, 'the LAST answer is the gesture too');
  f.asks({ pending: false, foldAfterMs: 3000 }); // «Recibida»: notify.js' confirmed-answer fact
  f.advance(2999);
  assert.equal(askFolds(f), 0, 'never instantly: «Recibida» stays on screen its 3000 ms');
  f.advance(1);
  assert.equal(askFolds(f), 1, 'the ask fold happens although the pointer is still inside');
  assert.equal(f.desktopCalls.includes('close'), false, 'never a manual close');
});
test('K3-11 (MOUSE-003): the stationary pointer neither holds the ask fold nor changes the inactivity fact', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.enter(); f.hover(true); f.mutate();
  assert.equal(f.capsule().dataset.autoClose, 'puntero-dentro', 'the INACTIVITY controller still says «puntero-dentro»: untouched');
  answerWithMouse(f);
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(3000);
  assert.equal(askFolds(f), 1, 'the ask fold does not depend on the inactivity controller\'s inside/hover state');
  assert.equal(f.capsule().dataset.autoClose, 'puntero-dentro', 'and never changes it: the 15 s countdown keeps its own rules');
});
test('K3-11 (MOUSE-004): another question (either lane) still waiting means no fold, hover or not', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.enter(); f.hover(true);
  answerWithMouse(f);
  f.asks({ pending: true, foldAfterMs: null }); // a second request is still waiting
  f.advance(3000);
  assert.equal(askFolds(f), 0, 'an earlier answer of a batch that still waits never folds');
  answerWithMouse(f);
  f.asks({ pending: false, foldAfterMs: 3000 });
  f.advance(3000);
  assert.equal(askFolds(f), 1, 'the LAST answer of the batch does, pointer inside the whole time');
});
test('K3-11 (MOUSE-005): pointer movement alone neither cancels the fold nor folds early', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  revealOnFolded(f); f.seed('expanded');
  f.enter(); f.hover(true);
  answerWithMouse(f);
  f.asks({ pending: false, foldAfterMs: 3000 });
  // a stationary pointer still emits pointermove blips on WebKitGTK; none of them is engagement
  const before = f.foldCalls();
  f.moveTo(10, 10, 0); f.moveTo(30, 12, 0); f.moveTo(30, 40, 0);
  f.tickIntervals(); f.mutate(); // the 1 s hover re-read and any DOM churn
  assert.equal(f.foldCalls(), before, 'hover movement is never engagement');
  f.advance(1500);
  f.leave(); f.enter(); f.mutate(); // the pointer leaves and comes back to the same island
  f.advance(1499);
  assert.equal(askFolds(f), 0, 'never early, with or without a leave/enter');
  f.advance(1);
  assert.equal(askFolds(f), 1, 'the fold keeps its own 3000 ms clock');
});
test('K3-11 (MOUSE-006): a wheel on the row, a press on the card background and a span outside the card still cancel it', () => {
  const gesture = run => {
    const f = engagementFixture(false); f.mutate(); f.seed('compact');
    revealOnFolded(f); f.seed('expanded');
    run(f);
    f.asks({ pending: false, foldAfterMs: 3000 }); f.advance(3000);
    return f.desktopCalls.includes('autoClose');
  };
  // PRESERVE (differential): the fix widens the gesture to what is DRAWN INSIDE an answer control — never past it
  assert.equal(gesture(f => f.answerInCard('label', 'wheel')), false, 'a wheel over the row\'s label is reading, not answering');
  assert.equal(gesture(f => f.pressBackground()), false, 'a press on the card background is the human\'s');
  assert.equal(gesture(f => f.answerInCard('label', 'click', true)), false, 'a span in a button OUTSIDE #question is engagement');
  assert.equal(gesture(f => f.answerInCard('label')), true, 'control: the same nested span inside the card is the answer');
});
// ---- live diagnosis: the controller's «why» is published on the capsule so the preview can be READ (human: «no se cumple») -------
test('C1 syncInteraction publishes capsule.dataset.autoClose = the controller\'s why, and the hover re-read, on every sync', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  assert.match(f.capsule().dataset.autoClose, /^armado:\d+s$/);
  f.enter(); f.mutate(); assert.equal(f.capsule().dataset.autoClose, 'puntero-dentro');
  f.leave(); f.hover(false); f.mutate(); assert.match(f.capsule().dataset.autoClose, /^armado:/);
  f.advance(16000);
  assert.ok(f.desktopCalls.includes('autoClose'));
});
test('C2 the 1 s hover re-read is armed (setInterval) and runs only while the controller believes the pointer is inside', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('expanded');
  assert.equal(f.intervals().length, 1, 'one interval');
  assert.equal(f.intervals()[0].ms, 1000);
  f.enter(); f.hover(false);
  f.tickIntervals();
  assert.match(f.capsule().dataset.autoClose, /^armado:/, 'the re-read cleared the stale «inside» without any other event');
});

// ---- island-free-drag S3/S4: compact Koda is ONLY the disc — it opens on a click, moves on a drag, and never pulls the pet ----
// isTrusted:true is HANDLER SIMULATION ONLY (the module's own rules stay in island-interaction-check.cjs); what is proven here is
// WHICH branch of the shipped handlers runs for a press on the character / on the disc.
test('S3: a press on the compact disc opens it on a click and moves it on a drag, through the host verbs only', () => {
  const click = engagementFixture(false); click.mutate(); click.seed('compact');
  click.pressAt(960, 16); click.release();
  assert.deepEqual(click.desktopCalls, ['expand'], 'a click opens the island');
  assert.deepEqual(click.moves(), [], 'a click never moves it');
  assert.equal(click.invocations.filter(i => /^drag_/.test(i.cmd)).length, 0, 'the compact press no longer reaches the native click path');
  const drag = engagementFixture(false); drag.mutate(); drag.seed('compact');
  drag.pressAt(960, 16); drag.moveTo(1000, 200); drag.release();
  assert.deepEqual(drag.moves().map(i => i.cmd), ['island_move_begin', 'island_move', 'island_move_end']);
  assert.deepEqual(drag.desktopCalls, [], 'a drag never opens it');
});

test('S3: a (legacy) wide compact view can never widen the disc, and the «Responder» pill is gone', () => {
  const f = engagementFixture(false); f.mutate(); f.seed('compact');
  f.compactView({ width: 560, activity: '¿Qué editor preferís?', reply: true, badge: 'question' });
  assert.equal(f.island().style.width, '40px', 'the disc is the whole compact island');
  assert.equal(f.island().style.height, '32px');
  const shape = f.shapes().at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(shape)), { w: 40, h: 32, settled: true }, 'the native input shape is the disc box');
  assert.doesNotMatch(read('index.html'), /id="compact-reply"/, 'no «Responder» control exists on the disc');
});

test('S4: dragging the CHARACTER of the compact disc moves the island; the pet never leaves while compact', () => {
  const f = engagementFixture(false, { pet: true }); f.mutate(); f.seed('compact');
  f.pressCharacter(20, 16, 960, 16);
  f.movePointer(120, 220, 1060, 220);
  f.release();
  assert.deepEqual(f.pet().picked, [], 'S4: compact never pulls the desktop character out');
  assert.deepEqual(f.moves().map(i => i.cmd), ['island_move_begin', 'island_move', 'island_move_end'], 'the disc is a handle');
  assert.deepEqual(f.desktopCalls, [], 'a move never expands');
  assert.equal(f.invocations.filter(i => /^drag_/.test(i.cmd)).length, 0, 'nor does it reach the native click path');
});

test('S4: on the OPEN island, dragging the character pulls the pet out and never moves the island', () => {
  const f = engagementFixture(false, { pet: true }); f.mutate(); f.seed('expanded');
  f.pressCharacter(60, 80, 800, 80);
  f.movePointer(200, 160, 940, 160);
  assert.deepEqual(f.pet().picked, [[60, 80]], 'the pet leaves only from the open island');
  assert.deepEqual(f.moves(), [], 'a pet pull-out never moves the island');
  f.movePointer(240, 200, 980, 200);
  assert.deepEqual(f.pet().carried, [[240, 200]], 'it follows the pointer');
  f.release();
  assert.equal(f.pet().ended.length, 1, 'and the release ends the carry');
  assert.deepEqual(f.desktopCalls, [], 'no expand/close while carrying the pet');
});

test('S4: with no pet available (already out / feature off) the character of the open island is a handle again', () => {
  const f = engagementFixture(false, { pet: { canPickUp: () => false } }); f.mutate(); f.seed('expanded');
  f.pressCharacter(60, 80, 800, 80); f.movePointer(200, 160, 940, 160); f.release();
  assert.deepEqual(f.pet().picked, []);
  assert.deepEqual(f.moves().map(i => i.cmd), ['island_move_begin', 'island_move', 'island_move_end']);
});

test('T7: on the OPEN island the visible Koda sprite is the character: dragging it pulls the pet out', () => {
  const f = engagementFixture(false, { pet: true }); f.mutate(); f.seed('expanded');
  f.pressSprite(60, 80, 800, 80); f.movePointer(200, 160, 940, 160);
  assert.deepEqual(f.pet().picked, [[60, 80]], 'grabbing the sprite of the open island pulls the pet out');
  assert.deepEqual(f.moves(), [], 'and never moves the island');
  f.release();
});

test('T7: on the compact disc the sprite is still the disc: dragging it moves the island, never the pet', () => {
  const f = engagementFixture(false, { pet: true }); f.mutate();
  f.pressSprite(20, 16, 960, 16); f.movePointer(20, 16, 1000, 300); f.release();
  assert.deepEqual(f.pet().picked, []);
  assert.deepEqual(f.moves().map(i => i.cmd), ['island_move_begin', 'island_move', 'island_move_end']);
});

test('T7: a focus blip (blur/pointercancel) while carrying the pet never drops it; the button release does, and a lost release ends it on the next move', () => {
  const f = engagementFixture(false, { pet: true }); f.mutate(); f.seed('expanded');
  f.pressSprite(60, 80, 800, 80); f.movePointer(200, 160, 940, 160);
  f.cancel(); f.blur();
  assert.equal(f.pet().ended.length, 0, 'the character window mapping under the pointer must not end the carry');
  f.movePointer(400, 300, 1140, 300);
  assert.deepEqual(f.pet().carried.slice(-1), [[400, 300]], 'it keeps following the pointer');
  f.release();
  assert.equal(f.pet().ended.length, 1, 'the real release ends it');
  const g = engagementFixture(false, { pet: true }); g.mutate(); g.seed('expanded');
  g.pressSprite(60, 80, 800, 80); g.movePointer(200, 160, 940, 160); g.movePointer(220, 180, 960, 180, 0);
  assert.equal(g.pet().ended.length, 1, 'a move without the button ends a carry whose release was lost');
});

console.log(`island-interaction-wiring-check: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
