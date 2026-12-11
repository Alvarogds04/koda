'use strict';
/* K3-11 REAL-FLOW CHECK.

   The question this file answers is NOT "can the fold break?" but:
   "does the REAL chronology of the QP/1 lane — the order and number of snapshots the Rust host actually emits, in the order
   it actually emits them — produce «last ack answered, no autoClose, no fold»?"
   It is the regression proof of the H6 fix: notify.js must now request the confirmed-answer fold when the host's outcome
   BECOMES «answered», even though the pending flag already flipped to false on the earlier «sent» publication.

   It is a REPLAY, not a simulation of the failure: both frontend files are the shipped bytes (island.js + notify.js, in the
   index.html order), the host is a model of the Rust path quoted line by line below, and NOTHING internal is forced. It
   cannot be forced: island.js' fold state lives inside an IIFE closure; the only things this file can touch are the public
   inputs a real window has — `window.desktop.onState`/`snapshot` (the native snapshot), `question:state` pushes produced by
   the host model, `question_action` IPC replies, real pointer presses released on real DOM nodes, and the `abito:asks-pending`
   events that notify.js itself decides to publish. There is no `openedByAsk = ...` anywhere in this file, because there is no
   way to write one.

   NO INSTRUMENTATION IS ADDED TO THE SHIPPED FILES and no trace flag exists here: every assertion reads either the host model
   (the snapshots it emits and their order), the `abito:asks-pending` facts notify.js really dispatches (recorded by a plain
   document listener, the same one the island has), the host verbs the island really calls (`expand`/`autoClose` with the
   generation they carry, and WHEN), or the public `capsule.dataset` words. The island's internal fold state is read only
   through its visible consequences: the ask fold exists iff `autoClose` was called with a fold generation.

   The Rust evidence this model follows (source of truth):
   · transport.rs:601-612  human_reply → questions lock → human_with → question_changed() when it changed.
   · transport.rs:117-143  human_with: writes the answer to the producer, then `slot.commit_delivery(prepared)` — which
                           REMOVES the question from the queue (question.rs:656-662) so `active()` (question.rs:573) is now
                           the NEXT queued question or None — and then sets `self.notice = Some(QuestionOutcome::Sent)`.
                           So ONE locked section publishes "pending advanced/cleared AND notice = sent".
   · question.rs:585-595    admit() PUSHES onto the queue (a second question is queued, not refused); active() = queue.first().
   · transport.rs:1135-1145 Inbound::Resolved (the producer's `question_resolved {status:answered}`) removes the delivery and
                           sets `notice = Some(QuestionOutcome::Answered)` — a SECOND, later publication.
   · transport_view.rs:53-60 QuestionSnapshot = { pending, queued, queued_count, deliveries, ready_connections, notice,
                           native_transition }: `pending` is the head, `notice` is the outcome WORD.
   · questionhost.rs:99-130 question_action; :111 `Command::Answer => t.answer()` and returns `question_view(&state)` — the view as it
                           stands AFTER the mutation, i.e. `{pending: next|None, notice:'sent'}`.
   · questionhost.rs:39-53  invalidate() → emit("question:state", view) on the main thread (asynchronously).
   · main.rs:316-321        on_question_change → trayhost + questionhost::invalidate (the only publication trigger for QP/1).
   · apps/desktop-pi/questions.cjs:163-171 the producer, on `finish('answered')`, sends `question_resolved {status:answered}`
                           back over the socket — that round trip is the gap between 'sent' and 'answered'.

   What that means for the frontend, in one line: on the last answer the page's FIRST pending=false snapshot carries
   `notice:'sent'` («Enviada»), never `notice:'answered'`. notify-view.js:295 (`sent` → «Enviada») maps 'sent' to an outcome view («Enviada»), and
   notify.js:93-115 (publishPending) derives `foldAfterMs` from THAT render and then memoizes `mergedPending = false`, so the
   next snapshot — the one whose notice IS 'answered' — is never published again. The 3000 ms request never reaches the island.

   That order is NOT a hidden detail: notify.js:472 already writes that word on the capsule (`capsule.dataset.outcome`, 'sent'
   then 'answered'), so the sequence can be read from a running instance with a polling inspector, without a single click of ours.

   A note on what the GREEN proves about the answer gesture: with the pointer parked inside the island for the whole window
   (never leaving it), the fold only happens if no trusted engagement other than the card's own answer was seen (island.js
   drops the ask fold on any other engagement). So `autoClose` firing once IS the evidence that both clicks kept the answer
   gesture — the property the previous round fixed at the DOM level (MOUSE-001), now exercised through a real press→release.

   HONEST LIMIT: this is a Linux replay of the real ordering, not a real window. Nothing here was observed live yet.

   Run: node apps/desktop-tauri/test-node/k311-real-flow-check.cjs */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const frontend = path.join(__dirname, '..', 'frontend');
const read = file => fs.readFileSync(path.join(frontend, file), 'utf8');
const load = file => require(path.join(frontend, file));

let passed = 0, failed = 0;
const verdicts = [];
const test = (name, fn) => {
  try { fn(); passed += 1; } catch (error) { failed += 1; console.error('FAIL ' + name + ': ' + error.message); }
};
const verdict = (id, result, evidence) => { verdicts.push({ id, result, evidence }); };

// ---- the DOM -------------------------------------------------------------------------------------------------------------------
const matchOne = (el, raw) => {
  const sel = String(raw).trim();
  if (!sel) return false;
  if (sel === ':hover') return el.__hover === true;
  const attr = /^\[([a-zA-Z-]+)(?:="?([^"\]]*)"?)?\]$/.exec(sel);
  if (attr) { const cur = el.attributes[attr[1]]; return cur !== undefined && (attr[2] === undefined || String(cur) === attr[2]); }
  if (sel[0] === '#') return el.id === sel.slice(1);
  if (sel[0] === '.') return String(el.className).split(/\s+/).includes(sel.slice(1));
  return String(el.tagName).toLowerCase() === sel.toLowerCase();
};
const matches = (el, selector) => String(selector).split(',').some(part => matchOne(el, part));

class El {
  constructor(tag, id) {
    this.tagName = String(tag).toUpperCase(); this.nodeName = this.tagName;
    this.id = id || ''; this.className = ''; this.attributes = {}; this.dataset = {};
    this.parentNode = null; this.children = []; this.listeners = {};
    this.isConnected = true; this.hidden = false; this.inert = false; this.disabled = false;
    this.value = ''; this.title = ''; this.maxLength = 0; this.tabIndex = 0; this.type = '';
    this.isContentEditable = false; this.offsetHeight = 0; this.scrollHeight = 0; this.clientHeight = 0;
    this.scrollWidth = 0; this.clientWidth = 0; this.offsetParent = {};
    this._text = '';
    this.style = { width: '', height: '', top: '', bottom: '', left: '', borderRadius: '',
      setProperty() {}, getPropertyValue() { return '1'; }, removeProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {}, contains: c => String(this.className).split(/\s+/).includes(c) };
  }
  // notify.js reads text of live regions and appends text; island.js writes plain text only
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this._text = value == null ? '' : String(value); this.children = []; }
  append(...kids) { for (const kid of kids) { kid.parentNode = this; kid.isConnected = this.isConnected; this.children.push(kid); } }
  appendChild(kid) { this.append(kid); return kid; }
  replaceChildren(...kids) { this.children = []; this.append(...kids); }
  insertBefore(kid) { this.append(kid); }
  before(kid) { if (this.parentNode) this.parentNode.append(kid); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(k => k !== this); this.parentNode = null; this.isConnected = false; }
  contains(node) { for (let p = node; p; p = p.parentNode) if (p === this) return true; return false; }
  matches(selector) { return matches(this, selector); }
  closest(selector) { for (let p = this; p; p = p.parentNode) if (matches(p, selector)) return p; return null; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return key in this.attributes ? this.attributes[key] : null; }
  removeAttribute(key) { delete this.attributes[key]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter(f => f !== fn); }
  fire(type, event) { for (const fn of [...(this.listeners[type] || [])]) fn(event); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  requestSubmit() {}
  click() { this.fire('click', event('click', this)); }
  getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10, bottom: 10, right: 10 }; }
  getClientRects() { return [{}]; }
  querySelectorAll(selector) {
    const all = []; const walk = el => { for (const kid of el.children) { all.push(kid); walk(kid); } };
    walk(this);
    if (String(selector) === 'button') return all.filter(el => el.tagName === 'BUTTON');
    if (String(selector) === '*') return all;
    return [];
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const event = (type, target, extra) => Object.assign({
  type, target, isTrusted: true, eventPhase: 1, button: 0, isPrimary: true, buttons: 0,
  clientX: 40, clientY: 60, screenX: 40, screenY: 60, preventDefault() {}, stopPropagation() {},
}, extra);

// ---- the fixture: the shipped island.js + notify.js, one host model of the Rust QP/1 path --------------------------------------
const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

function boot(options = {}) {
  const interaction = load('island-interaction.js');
  const OV = load('overview-view.js');
  const NV = load('notify-view.js');
  const byId = new Map();
  const docListeners = Object.create(null);
  const windowListeners = Object.create(null);
  const observers = [];
  const timers = new Map();
  let nextTimer = 0, clock = 0;
  const desktopCalls = [], foldGens = [], autoCloseResults = [];
  // WHAT THE PAGE REALLY DID, in order and with its instant: the host verbs island.js called, the facts notify.js published
  // (its one public output on this lane) and the host's own publications. Nothing here reaches into either closure.
  const calls = [], facts = [], hostViews = [], confirmed = [];
  let hostFoldGen = 0;
  let expandResolver = null, expandSettled = false;

  const flush = async (turns = 14) => { for (let i = 0; i < turns; i += 1) await null; };
  const after = (fn, ms) => { const id = ++nextTimer; timers.set(id, { fn, due: clock + (ms || 0) }); return id; };
  const el = (tag, id) => new El(tag, id);
  const questionEl = el('div', 'question');
  const optionsEl = el('div', 'question-options');
  questionEl.append(optionsEl);
  const islandEl = el('div', 'island');
  const capsuleEl = el('div', 'capsule');
  // index.html:113-114,300: #capsule > #island > #question, so a real click on a row bubbles through the island too
  islandEl.append(questionEl);
  capsuleEl.append(islandEl);
  Object.assign(capsuleEl.dataset, { phase: 'compact', view: 'overview' });
  byId.set('question', questionEl); byId.set('question-options', optionsEl);
  byId.set('capsule', capsuleEl); byId.set('island', islandEl);
  byId.set('clay', el('div', 'clay'));
  const TAGS = { 'question-text': 'textarea', 'question-send': 'button', 'question-skip': 'button', 'question-prev': 'button',
    'question-primary': 'button', 'question-freeform': 'form', 'chat-input': 'textarea', 'header-fold': 'button', 'island-btn': 'button' };
  // the card's own nodes, created up front and parented like index.html: notify.js inserts siblings beside them (paintState)
  for (const id of ['question-head', 'question-body', 'question-freeform', 'question-text', 'question-word', 'question-send',
    'question-skip', 'question-live', 'question-expiry', 'question-expiry-word', 'question-state', 'question-state-icon',
    'question-state-word', 'question-step', 'question-step-header', 'question-summary', 'question-nav', 'question-prev',
    'question-primary', 'question-queue', 'question-asker-name', 'question-approval', 'question-approval-title',
    'question-approval-cmd', 'question-approval-note', 'question-approval-actions', 'question-reason']) {
    byId.set(id, el(TAGS[id] || 'div', id));
  }
  byId.get('question-head').append(byId.get('question-state'));
  byId.get('question-head').append(byId.get('question-asker-name'));
  byId.get('question-approval').append(byId.get('question-approval-actions'));
  for (const [id, node] of byId) {
    if (id.startsWith('question-') && id !== 'question' && !node.parentNode) byId.get('question').append(node);
  }
  const doc = {
    documentElement: el('html'), body: el('body'), hidden: false, activeElement: null,
    getElementById(id) { if (!byId.has(id)) byId.set(id, el(TAGS[id] || 'div', id)); return byId.get(id); },
    querySelectorAll() { return []; }, querySelector() { return null; },
    createElement: tag => el(tag), importNode: node => node,
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    removeEventListener() {},
    dispatchEvent(ev) { for (const fn of docListeners[ev.type] || []) fn(ev); return true; },
  };
  doc.activeElement = doc.body;
  for (const node of byId.values()) node.ownerDocument = doc;
  const adopt = node => { node.ownerDocument = doc; for (const kid of node.children) adopt(kid); return node; };
  adopt(questionEl);

  // ---- the host model of src/transport.rs (the ONLY producer of question:state) ------------------------------------------
  const host = {
    queue: [], deliveries: [], notice: null, readyConnections: 1, nativeTransition: 'idle',
    listeners: [], resolveDelayMs: options.resolveDelayMs === undefined ? 40 : options.resolveDelayMs,
    question(id, text) {
      return { id, kind: 'question', text, options: [
        { index: 0, label: 'Sí', description: '' }, { index: 1, label: 'No', description: '' }],
        allow_free_text: false, expires_at: clock + 120000, agent: 'pi', agent_label: 'Pi' };
    },
    view() { // transport_view.rs:53-60
      return { available: true, native_transition: this.nativeTransition, pending: this.queue[0] || null,
        queued: this.queue.slice(1), queued_count: Math.max(0, this.queue.length - 1),
        deliveries: this.deliveries.map(d => ({ ...d })), notice: this.notice, ready_connections: this.readyConnections };
    },
    // questionhost.rs:39-53: emit("question:state", view) — off-thread, so never inside the mutation's own call stack
    emit() { const view = this.view(); hostViews.push({ at: clock, pending: !!this.queue[0], waiters: this.queue.length, notice: this.notice }); Promise.resolve().then(() => { for (const fn of this.listeners) fn({ payload: view }); }); },
    // question.rs:585-595 admit(): a second question is QUEUED behind the head, not refused
    arrive(id, text) { this.queue.push(this.question(id, text)); this.notice = null; this.emit(); },
    // transport.rs:117-143 human_with: commit_delivery removes the head, notice = Sent, one publication
    answer(id) {
      const head = this.queue[0];
      if (!head || head.id !== id) return Promise.reject({ code: 'not_live', message: 'La pregunta ya no está viva.' });
      this.queue.shift();
      calls.push({ at: clock, verb: 'answer', id });
      this.deliveries.push({ id, expires_at: head.expires_at, state: 'sent' });
      this.notice = 'sent';
      this.emit();
      // apps/desktop-pi/questions.cjs:167-171: the producer resolves the answer over the socket afterwards. The latency is per
      // ANSWER (a number, or a function of the id): two answers can be in flight at once with independent round trips.
      const latency = typeof this.resolveDelayMs === 'function' ? this.resolveDelayMs(id) : this.resolveDelayMs;
      if (latency >= 0) after(() => this.resolved(id), latency);
      return Promise.resolve(this.view()); // questionhost.rs: "never return a stale view" — the view AFTER the mutation
    },
    // transport.rs:1135-1145 Inbound::Resolved → deliveries.remove + notice = Answered + a SECOND publication
    resolved(id, status = 'answered') {
      const at = this.deliveries.findIndex(d => d.id === id);
      if (at < 0) return;
      this.deliveries.splice(at, 1);
      confirmed.push({ at: clock, id, deliveries: this.deliveries.length }); // the instant the host confirmed THIS answer
      this.notice = status === 'answered' ? 'answered' : 'human_cancelled';
      this.emit();
    },
  };
  // ---- the native snapshot lane (island.js` `current`) --------------------------------------------------------------------
  let snapshotState = { state: 'compact', notices: [], card: null, request: null, revision: 1, motionOverride: false, unavailable: false };
  const desktopHandlers = [];
  const pushNative = next => {
    snapshotState = { ...snapshotState, ...next };
    mutate();
    for (const fn of desktopHandlers) fn(snapshotState);
  };
  const mutate = () => { for (const observer of observers) observer.cb([]); };
  const desktop = {
    onState(fn) { desktopHandlers.push(fn); return () => {}; },
    snapshot: () => Promise.resolve(snapshotState),
    // the reveal's host verb: a real IPC + native spring, so it settles LATER (the test settles it on the timeline)
    expand() {
      desktopCalls.push('expand'); calls.push({ at: clock, verb: 'expand' });
      return { then(ok, fail) { expandResolver = { ok, fail }; return this; }, catch() { return this; } };
    },
    close() { desktopCalls.push('close'); calls.push({ at: clock, verb: 'close' }); return Promise.resolve(snapshotState); },
    autoClose(expectGen) {
      desktopCalls.push('autoClose'); foldGens.push(expectGen); calls.push({ at: clock, verb: 'autoClose', gen: expectGen });
      const stale = expectGen !== undefined && expectGen !== hostFoldGen;
      const protectedFact = host.queue.length > 0 || host.deliveries.length > 0;
      const refuse = stale || protectedFact; // src/main.rs:1673-1740 auto_close_verdict
      autoCloseResults.push(refuse ? 'refused' : 'ok');
      return refuse ? Promise.reject({ code: 'denied', message: 'La isla tiene una interacción pendiente.' })
        : Promise.resolve(snapshotState);
    },
    foldEngaged() { hostFoldGen += 1; return Promise.resolve(hostFoldGen); }, // main.rs:1747-1755: fetch_add
    dismiss: () => Promise.resolve(snapshotState), click: () => Promise.resolve(snapshotState),
    allow: () => Promise.resolve(snapshotState), deny: () => Promise.resolve(snapshotState),
  };
  const invoke = (name, args) => {
    const payload = (args && args.payload) || {};
    if (name === 'question_action') {
      if (payload.action === 'view') return Promise.resolve(host.view());
      if (payload.action === 'budget') return Promise.resolve({ allowed: true });
      if (payload.action === 'answer') return host.answer(payload.id);
      if (payload.action === 'decline') return Promise.reject({ code: 'not_live', message: '' });
      return Promise.resolve({});
    }
    if (name === 'chat_action') return Promise.resolve({});
    if (name === 'prefs_action') return Promise.resolve({ sound: false, avatarColors: {},
      autoCloseSeconds: options.autoCloseSeconds === undefined ? 15 : options.autoCloseSeconds, openOnHover: false });
    if (name === 'hotkey_action') return Promise.resolve({ status: 'disabled' });
    return Promise.resolve({});
  };
  const sandbox = {
    console, Promise,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    performance: { now: () => clock },
    Date: { now: () => clock, parse: value => Date.parse(value) },
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, due: clock + (ms || 0) }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, due: clock + (ms || 0), repeat: ms || 1000 }); return id; },
    clearInterval(id) { timers.delete(id); },
    requestAnimationFrame(fn) { const id = ++nextTimer; timers.set(id, { fn: () => fn(clock), due: clock + 16 }); return id; },
    getComputedStyle: () => ({ userSelect: 'auto', webkitUserSelect: 'auto', overflowY: 'visible', overflowX: 'visible', getPropertyValue: () => '' }),
    screen: { availWidth: 1920 },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    DOMParser: class { parseFromString() { return { documentElement: { nodeName: 'svg' } }; } },
    MutationObserver: class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} },
    AbitoNotify: NV,
    AbitoOverview: {
      // the REAL pure model (it owns springStep/viewPhase: the phase animation is island.js' own, driven by these)
      ...OV,
      motionState: () => 'full', honorSystemMotion: () => false, choosePose: () => 'idle',
      hostPoseView: () => ({ tracker: { failing: false, since: 0 }, pose: null }),
      connectionView: () => ({ word: '', detail: '', tone: '', aria: '', icon: '' }),
      bridgeView: () => null, noticeView: () => null, hotkeyView: () => null,
      noticeBandView: OV.noticeBandView, finishedCardView: OV.finishedCardView, noticeListView: OV.noticeListView,
      cardConnection: () => null, engineRowView: () => null, expiryLabel: () => '', expiryAria: () => '',
      cardView: () => ({ kind: 'inert', tone: '', icon: null, word: '', aria: '' }), infoLabel: a => a, hoverScale: () => 1,
    },
    AbitoIcons: { svg: () => '', ring: () => '' },
    AbitoCharacter: { create: () => ({ chat() {}, dragStart() {}, dragMove() {}, dragEnd() {}, hover() {}, busy() {}, activity() {}, question() {}, snapshot() {}, destroy() {}, motionChanged() {} }) },
    AbitoIslandInteraction: interaction,
    __TAURI__: { core: { invoke }, event: { listen(name, fn) { if (name === 'question:state') host.listeners.push(fn); return Promise.resolve(() => {}); } } },
    desktop, document: doc,
  };
  sandbox.window = sandbox; sandbox.self = sandbox; sandbox.top = sandbox;
  sandbox.addEventListener = (type, fn) => { (windowListeners[type] ||= []).push(fn); };
  sandbox.removeEventListener = () => {};
  sandbox.dispatchEvent = ev => { for (const fn of windowListeners[ev.type] || []) fn(ev); return true; };
  // index.html:72 then index.html:97 — island.js first, notify.js after (no flag, no hook: the shipped bytes)
  vm.runInNewContext(read('island.js'), sandbox, { filename: 'island.js' });
  vm.runInNewContext(read('notify.js'), sandbox, { filename: 'notify.js' });
  // notify.js' ONE public output on this lane, recorded after the island's own listener (a later listener never changes it):
  // what the page decides to tell the island, and when. `notice` is the host word the render was reading at that instant.
  doc.addEventListener('abito:asks-pending', ev => {
    const detail = (ev && ev.detail) || {};
    facts.push({ at: clock, pending: !!detail.pending,
      foldAfterMs: Number.isFinite(detail.foldAfterMs) ? detail.foldAfterMs : null, notice: host.notice });
  });

  const advance = async ms => {
    const end = clock + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.due <= end).sort((a, b) => a[1].due - b[1].due)[0];
      if (!due) break;
      const [id, timer] = due;
      clock = timer.due;
      if (timer.repeat) timers.set(id, { ...timer, due: clock + timer.repeat }); else timers.delete(id);
      timer.fn();
      await flush();
    }
    clock = end;
    await flush();
  };
  const deliver = (type, target, extra) => {
    const ev = event(type, target, extra);
    for (const fn of docListeners[type] || []) fn(ev);   // island.js` capture listeners on document
    return ev;
  };
  const page = {
    // ONE real press→release: the pointerdown path, then the click on the node the release resolves to.
    async press(target) {
      deliver('pointerenter', target); deliver('mouseover', target);
      deliver('pointerdown', target, { buttons: 1 });
      for (const fn of windowListeners.pointerdown || []) fn(event('pointerdown', target, { buttons: 1 }));
      deliver('mousedown', target, { buttons: 1 });
      deliver('focusin', target);
      await flush();
      return target;
    },
    async release(target) {
      deliver('pointerup', target); deliver('mouseup', target);
      deliver('click', target);
      // the target phase and then the bubble path, exactly like a real click on a <span> inside the row's <button>
      for (let node = target; node; node = node.parentNode) node.fire('click', event('click', target));
      await flush();
    },
    async click(target) { await this.press(target); await this.release(target); },
    // the rows notify.js drew for the head question: <button><span class="q-label">…</span></button>
    row(index = 0) {
      const button = optionsEl.children.find(node => node.tagName === 'BUTTON' && node.dataset.index === String(index));
      if (!button) return null;
      const label = button.children.find(node => String(node.className).includes('q-label')) || button;
      return { button, label };
    },
    // a CustomEvent as the page dispatches it: the payload rides on `detail`
    asks(detail) { const ev = event('abito:asks-pending', null, { detail }); for (const fn of docListeners['abito:asks-pending'] || []) fn(ev); },
    // the ask folds island.js really requested: an autoClose carrying a fold GENERATION (the 15 s inactivity fold carries none)
    askFolds() { return calls.filter(call => call.verb === 'autoClose' && Number.isFinite(call.gen)); },
    enter() { const ev = { type: 'pointerenter', isTrusted: true, pointerType: 'mouse', buttons: 0 };
      capsuleEl.__hover = true; islandEl.__hover = true; capsuleEl.fire('pointerenter', ev); islandEl.fire('pointerenter', ev); },
    // What the host does when the island expands: the native snapshot AND the eval-driven phase (island.js:410-433). The page
    // then animates compact → expanded exactly as on the desktop; the test only advances the clock.
    settleExpand() {
      if (expandSettled) return;
      expandSettled = true;
      pushNative({ state: 'expanded' });
      // main.rs:135/642/1199-1201: push_phase evals __islandSetState('overview'|'compact', edge) — 'overview' is the OPEN phase
      if (typeof sandbox.__islandSetState === 'function') sandbox.__islandSetState('overview', 'top');
      if (expandResolver && expandResolver.ok) expandResolver.ok(snapshotState);
    },
  };
  const marks = [];
  const mark = label => marks.push({ at: clock, label, phase: capsuleEl.dataset.phase || '', outcome: capsuleEl.dataset.outcome || '',
    question: capsuleEl.dataset.question || '' });
  return { sandbox, host, page, doc, capsuleEl, optionsEl, questionEl, desktopCalls, foldGens, autoCloseResults, marks, mark,
    calls, facts, hostViews, confirmed, advance, flush, mutate, pushNative, clock: () => clock, snapshot: () => snapshotState };
}

// ---- the real chronology, driven only through public inputs ------------------------------------------------------------
const advance2 = (fixture, ms) => fixture.advance(ms);

async function realFlow(options = {}) {
  const f = boot(options);
  await f.flush();
  // t=0: the island is COMPACT and the page knows nothing pending (notify.js` boot `view`) — unless the human opened it
  // themselves first, which is the (e) scenario: the island is ALREADY expanded before any ask exists, so nothing will reveal it.
  f.page.enter();
  if (options.manualOpen) {
    f.pushNative({ state: 'expanded' });
    if (typeof f.sandbox.__islandSetState === 'function') f.sandbox.__islandSetState('overview', 'top');
  } else {
    f.pushNative({ state: 'compact' });
    if (typeof f.sandbox.__islandSetState === 'function') f.sandbox.__islandSetState('compact', 'top');
  }
  await f.flush();
  // t=0: s1 is admitted (transport.rs:1102-1109) → question_changed → question:state {pending: s1}
  f.host.arrive(S1, '¿Sigo con el informe?');
  await f.flush();
  // t=2000: s2 is admitted BEHIND s1 (question.rs:585-595 admits by queueing) → {pending: s1, queued: [s2]}
  await f.advance(2000);
  f.host.arrive(S2, '¿Uso la rama release?');
  await f.flush();
  // t=3000: the ask notice` reveal settles: the host expands (compact → expanded). The parent` timeline, and honest:
  // `expand()` is an IPC + native spring, and the host publishes the native snapshot when it lands.
  await f.advance(1000);
  if (!options.manualOpen) f.page.settleExpand();
  await advance2(f, 600); // the native spring lands: `data-phase` becomes «expanded» (island.js:340-353)
  // t=9000: the FIRST answer, a real press→release on the row` label span.
  await f.advance(5400);
  const row1 = f.page.row(0);
  if (!row1) throw new Error('no row drawn for s1');
  await f.page.click(row1.label);
  // the host publishes {pending: s2, notice: 'sent'} immediately, then the producer` question_resolved (per-answer latency)
  await f.advance(options.afterFirst === undefined ? 300 : options.afterFirst);
  // t≈10700: the LAST answer on s2 (a race scenario answers it sooner: still past the card's own 500 ms head guard)
  await f.advance(options.beforeLast === undefined ? 1400 : options.beforeLast);
  const row2 = f.page.row(0);
  if (!row2) throw new Error('no row drawn for s2');
  await f.page.click(row2.label);
  f.mark('last-answer'); // what an inspector would read the instant the answer was submitted
  await f.advance(300);
  f.mark('last-answer+300');
  // 3 s of silence on the timeline (the fold would be due 3000 ms after the confirmation), then 3 s of slack
  await f.advance(6000);
  return f;
}

// ==========================================================================================================================
// RED — the live failure, replayed from the real ordering: the island never folds after the LAST confirmed answer
// ==========================================================================================================================
let flow = null;
const flows = [];
async function main() {
  // TWO producer latencies: 40 ms (a socket round trip) and 0 (resolved in the same tick). If the outcome is the same in
  // both, the failure is the ORDER of the host's two publications, never a race between them.
  for (const delay of [40, 0]) flows.push(await realFlow({ resolveDelayMs: delay }));
  flow = flows[0];
  const folds = flows.map(f => f.page.askFolds());
  const autoCloseCalls = flow.desktopCalls.filter(call => call === 'autoClose');
  const lastCleared = flow.facts.filter(fact => !fact.pending);
  // the host's own publications, in order: «wait» = something is still queued, «clear» = nothing waits
  const timeline = flow.hostViews.map(v => `${v.pending ? 'wait' : 'clear'}:${v.notice || '-'}`);

  test('CHRONOLOGY: two QP/1 questions were queued and both were answered through the real path', () => {
    assert.equal(flow.host.queue.length, 0, 'both questions left the queue: the LAST answer was committed by the host');
    assert.equal(flow.host.deliveries.length, 0, 'the producer resolved the last delivery (question_resolved answered)');
    const answered = flow.calls.filter(call => call.verb === 'answer').map(call => call.id);
    assert.deepEqual(answered, [S1, S2], 'the two real press→releases answered the head the card drew, in order');
    assert.deepEqual(timeline.slice(-2), ['clear:sent', 'clear:answered'],
      'the LAST answer leaves the host publishing {pending:false, notice:sent} and only LATER {pending:false, notice:answered}: '
      + 'transport.rs:137 commit_delivery + :142 notice=Sent in one locked section, transport.rs:1138-1140 Answered after the round trip');
  });
  test('CHRONOLOGY: the island was opened BY the ask notice, and the pointer never left it', () => {
    assert.equal(flow.desktopCalls[0], 'expand', 'the ask reveal asked the host to expand (no human gesture opened it)');
    assert.equal(flow.capsuleEl.dataset.phase, 'expanded', 'the island is expanded at the end, like the live window');
    assert.equal(flow.capsuleEl.dataset.autoClose, 'puntero-dentro', 'the pointer sat inside for the whole window (the 15 s inactivity fold is held by it)');
  });
  test('EVIDENCE (H6): the FIRST pending=false publication carries NO fold request — the render that cleared the head read «sent»', () => {
    assert.ok(lastCleared.length >= 1, 'notify.js did publish the cleared fact');
    assert.equal(lastCleared[0].foldAfterMs, null, 'a cancellation, not a confirmed answer: notify.js derives foldAfterMs from THIS render only');
    assert.equal(lastCleared[0].notice, 'sent', 'and the host word the render was reading was «sent» («Enviada»), transport.rs:142');
  });
  test('EVIDENCE (H6, read-only live signal): capsule.dataset.outcome already goes «sent» → «answered»', () => {
    const words = flow.marks.filter(m => m.label.startsWith('last-answer')).map(m => m.outcome);
    assert.equal(words[0], 'sent', 'at the instant of the last answer the capsule publishes the outcome word «Enviada» (notify.js:472)');
    assert.equal(words[1], 'answered', '40 ms later it publishes «Recibida» — the SAME order the host publishes, out of the box');
    assert.match(read('notify.js'), /if \(\(capsule\.dataset\.outcome \|\| ''\) !== word\)/, 'that word is written by the shipped render, so an inspector can poll it');
  });
  test('EVIDENCE (H4 / f): the ask fold never touches the inactivity controller\'s own fact', () => {
    assert.equal(flow.capsuleEl.dataset.autoClose, 'puntero-dentro', 'the parked pointer holds the 15 s inactivity fold, unchanged by this path');
    assert.equal(autoCloseCalls.length, flow.page.askFolds().length + 0,
      'the only autoClose the island asked for is the ask fold: the 15 s inactivity fold never ran in this window');
  });

  // ---- the behaviour the story promises, replayed from the real ordering ----------------------------------------------
  test('RED/GREEN (K3-11 real flow): after the LAST confirmed answer the island folds 3000 ms later, ONCE', () => {
    const observed = flows.map(f => {
      const found = f.page.askFolds();
      const confirmed = f.hostViews.filter(v => v.notice === 'answered').pop();
      return { folds: found.length, at: found.length ? found[0].at : null, gen: found.length ? found[0].gen : null,
        confirmedAt: confirmed ? confirmed.at : null, accepted: f.autoCloseResults };
    });
    assert.deepEqual(observed.map(o => o.folds), [1, 1],
      'expected ONE ask fold (an autoClose carrying a fold generation) per flow, 3000 ms after «Recibida», for BOTH producer '
      + 'latencies (40 ms and 0 ms); observed ' + JSON.stringify(observed) + ' — the last answer was committed and confirmed by the '
      + 'host, the island stayed expanded with the pointer inside, and no ask fold was requested at all');
    for (const [at, o] of observed.entries()) {
      assert.equal(o.at - o.confirmedAt, 3000, `flow ${at}: the fold is requested 3000 ms after the host confirmed the answer`);
      assert.equal(Number.isFinite(o.gen), true, `flow ${at}: the fold carries the generation the page holds (a stale one is refused)`);
      assert.deepEqual(o.accepted, ['ok'], `flow ${at}: the host accepted the fold — nothing waited any more (auto_close_verdict)`);
    }
  });

  // ---- R1-001/R3-001 (review of the H6 fix): two answers in flight at once -----------------------------------------
  // An «answered» notice names NO answer (src/transport_view.rs:12-16, the `notice` field :52 is a bare word), while the
  // snapshot does carry what is still in flight (`deliveries`, :50): human_with pushes one (transport.rs:139-144) and
  // Inbound::Resolved removes exactly one (transport.rs:1135-1145). So A and B can both be answered before A's round trip
  // completes, and the CONFIRMATIONS can arrive in either order. Only the LAST confirmation may own the fold.
  const raceOf = async delays => realFlow({ resolveDelayMs: id => (id === S1 ? delays[0] : delays[1]), afterFirst: 600, beforeLast: 0 });
  const races = [await raceOf([1500, 2000]), await raceOf([2600, 1500])];
  test('(R1-001) two answers in flight: ONE fold, 3000 ms after the LAST confirmation, never from an earlier one', () => {
    const observed = races.map(f => {
      const folds = f.page.askFolds();
      return { confirmed: f.confirmed.map(c => ({ id: c.id.slice(0, 8), at: c.at, left: c.deliveries })),
        folds: folds.map(call => call.at), requests: f.facts.filter(fact => fact.foldAfterMs !== null).map(fact => fact.at) };
    });
    for (const [i, o] of observed.entries()) {
      assert.equal(o.confirmed.length, 2, `race ${i}: both answers were confirmed by the host`);
      assert.deepEqual(o.confirmed.map(c => c.left), [1, 0], `race ${i}: the FIRST confirmation still had the other answer in flight`);
      assert.equal(o.folds.length, 1, `race ${i}: exactly one ask fold — observed ${JSON.stringify(o)}`);
      assert.equal(o.folds[0] - o.confirmed[1].at, 3000,
        `race ${i}: 3000 ms after the LAST confirmation (never earlier, never twice) — observed ${JSON.stringify(o)}`);
    }
    assert.equal(observed[0].confirmed[1].id, S2.slice(0, 8), 'race 0: A confirmed first, B (the last) owns the fold');
    assert.equal(observed[1].confirmed[1].id, S1.slice(0, 8), 'race 1: B confirmed first, A (the last) owns the fold');
  });

  // ---- the two PRESERVE-only scenarios of the same chronology: the fact now really arrives, and nothing may fold ---------
  const never = await realFlow({ resolveDelayMs: 40, autoCloseSeconds: 0 });
  test('(d) «Nunca» (auto_close_seconds = 0): the confirmed fact arrives and the island still never folds', () => {
    assert.ok(never.facts.some(fact => fact.foldAfterMs === 3000), 'notify.js does publish the confirmed request (it is not its decision)');
    assert.equal(never.page.askFolds().length, 0, 'the island drops it: the human said «Nunca»');
    assert.equal(never.desktopCalls.includes('autoClose'), false, 'not even an attempt: nothing is armed, so the verb is never called');
    assert.equal(never.capsuleEl.dataset.phase, 'expanded', 'the island simply stays open');
  });
  const manual = await realFlow({ resolveDelayMs: 40, manualOpen: true });
  test('(e) an island the HUMAN opened (no ask revealed it) is never folded by the confirmed fact', () => {
    assert.ok(manual.facts.some(fact => fact.foldAfterMs === 3000), 'the confirmed request really reached the island');
    assert.equal(manual.page.askFolds().length, 0, 'the human opened it: it is theirs, answering does not fold it');
    assert.equal(manual.capsuleEl.dataset.phase, 'expanded', 'and it is still open at the end');
  });

  // ---- counterfactual control: NOT the real flow, NOT a fix — it only proves the island side is healthy --------------
  // COUNTERFACTUAL CONTROL (not the real flow, not a fix): the same island, the same host, one injected confirmed fact.
  const control = await realFlow({ resolveDelayMs: 40 });
  control.page.asks({ pending: false, foldAfterMs: 3000 });
  await control.advance(3200);
  const controlFolds = control.page.askFolds();
  if (controlFolds.length === 1) { passed += 1; console.log('PASS CONTROL (counterfactual, NOT the real flow): the same island folds '
    + 'when the confirmed fact reaches it → the island side is healthy and notify.js\' publication is the only missing piece'); }
  else { failed += 1; console.error(`FAIL CONTROL (counterfactual): the island folds when the confirmed fact reaches it (observed ${controlFolds.length})`); }

  // ---- per-hypothesis verdicts -----------------------------------------------------------------------------------------
  verdict('H6 publishPending spends the request on pending=false with outcome «sent»', 'REAL-FLOW REPRODUCED (RED)',
    'transport.rs:137 commit_delivery + :142 notice=Sent in ONE locked section, vs transport.rs:1135-1145/:1139 Answered later → '
    + 'notify.js:93-115 published foldAfterMs=null at the first pending=false and memoised mergedPending=false, so the later '
    + '«answered» render was never published. Observed: host timeline ' + JSON.stringify(timeline) + '; the published facts were '
    + JSON.stringify(flow.facts.map(f => ({ pending: f.pending, foldAfterMs: f.foldAfterMs, notice: f.notice }))) + '.');
  verdict('H1 a rebuild between press and release in the live cadence', 'ORDER NOT REACHABLE FROM THE REAL FLOW',
    'The answer is submitted from the `click` listener (notify.js rowNode → activateRow → choose → inFlight/render), never from '
    + 'pointerdown, so the local re-render cannot land inside the press window; the host publishes only on admission, answer '
    + 'commit, question_resolved, cancel and expiry (main.rs:316-321 → questionhost.rs:39-53; transport.rs:1057-1157), and in this '
    + 'chronology none of them falls between press and release. It stays a real hazard for a press that coincides with an '
    + 'unrelated push, but it is not this failure. This file does not assert it (the trace that proved it is gone) — the GREEN is '
    + 'the weaker evidence: the fold survives, so no engagement intervened.');
  verdict('H3b a null fact after a confirmed one', 'ORDER NOT REACHABLE FROM THE REAL FLOW',
    'publishPending dispatches a cancellation only when the merged boolean CHANGES, so after the last answer (false) the only way '
    + 'to get another cancellation is a THIRD question. The cleared publications observed here: '
    + JSON.stringify(lastCleared.map(f => f.foldAfterMs)) + ' («sent» then the confirmed request).');
  verdict('H4 the host refuses the fold', 'ORDER NOT REACHABLE FROM THE REAL FLOW',
    'It needs an armed fold. The last answer left no queue and no delivery behind (host.answer + question_resolved ran before the '
    + '3000 ms were up), and the fold this file observes is ACCEPTED by the host model, never refused.');
  verdict('H5 an epoch bump during the reveal flight', 'ORDER NOT REACHABLE FROM THE REAL FLOW',
    'notify.js `apply()` publishes the merged fact in render() and dispatches the reveal AFTERWARDS, so the batch\'s asks-pending '
    + 'lands BEFORE expand() starts; s2\'s admission does not change `pending`, so no second fact is published during the flight. '
    + 'The fact list above shows exactly one publication while the reveal was in flight: the batch arriving.');

  console.log('\n--- hypotheses (real QP/1 chronology) ---');
  for (const v of verdicts) console.log(`${v.result.padEnd(38)} ${v.id}\n${' '.repeat(40)}${v.evidence}`);
  console.log('\n--- the last answer, as the page really saw it (host publication → published fact → host verb) ---');
  for (const fact of flow.facts.slice(-3)) console.log('fact  ' + JSON.stringify(fact));
  for (const call of flow.calls.filter(item => item.at >= (flow.marks[0] ? flow.marks[0].at : 0))) console.log('call  ' + JSON.stringify(call));
  console.log(`\nk311-real-flow-check: ${passed} passed, ${failed} failed (${folds.map(f => f.length).join(',')} ask folds observed)`);
  process.exitCode = failed ? 1 : 0;
}

main().catch(error => { console.error('FATAL ' + (error && error.stack || error)); process.exitCode = 1; });
