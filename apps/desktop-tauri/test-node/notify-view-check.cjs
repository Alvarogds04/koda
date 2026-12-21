'use strict';
/* N6 — pure checks for frontend/notify-view.js (notifications with 1..N reply
   options; Pi questions QP/1 are one case). No DOM, no network, no audio.
   Contracts: docs/pi-question-roundtrip.md §2.4-§2.7, docs/desktop-visual-language.md
   §1.1/§2.2/§3, docs/desktop-sound-catalog.md §2-§3.
   Run: node apps/desktop-tauri/test-node/notify-view-check.cjs (also by cargo test). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const frontend = path.join(__dirname, '..', 'frontend');
const N = require(path.join(frontend, 'notify-view.js'));
let passed = 0;
const pendingTests = [];
const test = (name, fn) => { const r = fn(); if (r && typeof r.then === 'function') pendingTests.push(r.then(() => { passed += 1; })); else passed += 1; };

const ID = '3f2b8a40-1c2d-4e5f-8a6b-7c8d9e0f1a2b';
const pending = (extra = {}) => ({ id: ID, kind: 'question', text: '¿Qué rama uso?', allow_free_text: false, expires_at: 2000000,
  options: [{ index: 0, label: 'main', description: '' }, { index: 1, label: 'develop', description: 'rama de integración' }], ...extra });
const snap = (p = null, extra = {}) => ({ available: true, pending: p, deliveries: [], ready_connections: 1, notice: null, native_transition: 'idle', ...extra });

// ---- model ---------------------------------------------------------------
test('model: a notification has 1..N reply options with 1-based keys; agent-agnostic with Pi as the only producer today', () => {
  const n = N.fromPending(pending());
  assert.equal(n.id, ID); assert.equal(n.kind, 'question'); assert.equal(n.agent, 'pi');
  assert.deepEqual(n.options.map(o => [o.index, o.key, o.label]), [[0, '1', 'main'], [1, '2', 'develop']]);
  assert.equal(n.options[1].description, 'rama de integración');
  assert.equal(n.allowFreeText, false); assert.equal(n.expiresAt, 2000000);
  // the generic model accepts 1 option (an acknowledgement) up to the wire cap, without inventing a producer
  assert.equal(N.fromPending(pending({ options: [{ index: 0, label: 'Entendido', description: '' }] })).options.length, 1);
  assert.equal(N.MAX_OPTIONS, 4);
  assert.equal(N.fromPending(pending({ options: Array.from({ length: 6 }, (_, i) => ({ index: i, label: `o${i}`, description: '' })) })).options.length, 4, 'never more than the QP/1 cap');
  assert.equal(N.fromPending(null), null);
  assert.equal(N.fromPending({}), null);
  assert.equal(N.fromPending(pending({ id: 'not-a-uuid' })), null, 'a malformed id never renders');
  const text = N.fromPending(pending({ options: [], allow_free_text: true }));
  assert.equal(text.options.length, 0); assert.equal(text.allowFreeText, true);
  assert.equal(N.fromPending(pending({ options: [], allow_free_text: false })), null, 'neither options nor free text is no notification');
});

test('approval kind: exactly two options, never free text (a Pi-session answer, NOT an Abito proposal approval)', () => {
  const ok = N.fromPending(pending({ kind: 'approval', options: [{ index: 0, label: 'Sí', description: '' }, { index: 1, label: 'No', description: '' }] }));
  assert.equal(ok.kind, 'approval'); assert.equal(ok.approvesProposal, false);
  assert.equal(N.fromPending(pending({ kind: 'approval', options: [{ index: 0, label: 'Sí', description: '' }] })), null);
  assert.equal(N.fromPending(pending({ kind: 'approval', allow_free_text: true, options: [{ index: 0, label: 'Sí', description: '' }, { index: 1, label: 'No', description: '' }] })), null);
});

// ---- keyboard ---------------------------------------------------------------
test('keyboard 1..N: a bare digit picks that option; modifiers, IME, repeats, typing and non-trusted events never do', () => {
  const n = N.fromPending(pending());
  const key = (k, extra = {}) => ({ key: k, isTrusted: true, ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, isComposing: false, repeat: false, ...extra });
  assert.equal(N.optionForKey(n, key('1'), { typing: false }), 0);
  assert.equal(N.optionForKey(n, key('2'), { typing: false }), 1);
  assert.equal(N.optionForKey(n, key('3'), { typing: false }), -1, 'beyond N');
  assert.equal(N.optionForKey(n, key('0'), { typing: false }), -1);
  assert.equal(N.optionForKey(n, key('a'), { typing: false }), -1);
  assert.equal(N.optionForKey(n, key('1'), { typing: true }), -1, 'digits belong to the text field while typing');
  for (const mod of ['ctrlKey', 'altKey', 'metaKey']) assert.equal(N.optionForKey(n, key('1', { [mod]: true }), { typing: false }), -1, mod);
  assert.equal(N.optionForKey(n, key('1', { isTrusted: false }), { typing: false }), -1, 'synthetic events never answer');
  assert.equal(N.optionForKey(n, key('1', { isComposing: true }), { typing: false }), -1);
  assert.equal(N.optionForKey(n, key('1', { repeat: true }), { typing: false }), -1);
  assert.equal(N.optionForKey(null, key('1'), { typing: false }), -1);
  // Enter never submits an option on its own (nothing is preselected)
  assert.equal(N.optionForKey(n, key('Enter'), { typing: false }), -1);
});

test('S4 (abito-avisos-ux): «Agente · proyecto» shows the Koda project as «Koda», never «sb-second-brain»', () => {
  assert.equal(N.projectLabel('sb-second-brain'), 'Koda'); // Koda 0.1 T2
  assert.equal(N.projectLabel('SB-Second-Brain'), 'Koda');
  assert.equal(N.projectLabel('scratch'), 'scratch');
  assert.equal(N.askerLine({ agent: 'codex', projectName: 'sb-second-brain' }), 'Codex · Koda');
});
test('trusted gate: only event.isTrusted === true reaches the host', () => {
  assert.equal(N.trusted({ isTrusted: true }), true);
  for (const bad of [{ isTrusted: false }, {}, null, undefined, { isTrusted: 'true' }, { isTrusted: 1 }]) assert.equal(N.trusted(bad), false);
});

// ---- expiry -------------------------------------------------------------------
test('expiry: short relative word, «Vencida» at/after the deadline, honest on junk', () => {
  const T = 1000000;
  assert.equal(N.expiryWord(T + 4 * 60000, T), '4 min');
  assert.equal(N.expiryWord(T + 30000, T), '<1 min');
  assert.equal(N.expiryWord(T + 90 * 60000, T), '2 h');
  assert.equal(N.expiryWord(T, T), 'Vencida');
  assert.equal(N.expiryWord(T - 1, T), 'Vencida');
  assert.equal(N.expiryWord('x', T), '');
  assert.equal(N.expired(T, T), true); assert.equal(N.expired(T + 1, T), false);
  assert.equal(N.fraction(T + 150000, T, 300000), 0.5);
  assert.equal(N.fraction(T + 600000, T, 300000), 1); assert.equal(N.fraction(T - 5, T, 300000), 0);
});

// ---- outcomes -----------------------------------------------------------------
test('outcomes: every host outcome has icon+word; «Enviada» is NEUTRAL (live plane, never go/check); only a producer ack is lime', () => {
  const all = ['busy', 'expired', 'disconnected', 'cancelled', 'sent', 'answered', 'human_cancelled', 'rejected', 'ack_lost', 'outcome_unknown'];
  for (const o of all) { const v = N.outcomeView(o); assert.ok(v && v.word && v.icon && v.tone && v.aria, o); }
  const sent = N.outcomeView('sent');
  assert.deepEqual([sent.word, sent.icon, sent.tone], ['Enviada', 'plane', 'live']);
  assert.notEqual(sent.tone, 'go'); assert.notEqual(sent.icon, 'check');
  for (const o of ['ack_lost', 'outcome_unknown']) { const v = N.outcomeView(o); assert.equal(v.word, 'Sin confirmar'); assert.equal(v.tone, 'red'); assert.equal(v.icon, 'triangle'); assert.equal(v.persistent, true); }
  assert.equal(N.outcomeView('rejected').persistent, true);
  assert.equal(N.outcomeView('answered').tone, 'go');
  assert.equal(N.outcomeView('answered').word, 'Recibida');
  for (const o of all.filter(x => x !== 'answered')) assert.notEqual(N.outcomeView(o).tone, 'go', `${o} must not look like success`);
  assert.equal(N.outcomeView('expired').word, 'Vencida');
  assert.equal(N.outcomeView('disconnected').word, 'Sin conexión', 'F4: Claude/Codex questions disconnect too: never «Sin Pi»');
  for (const o of all) assert.doesNotMatch(`${N.outcomeView(o).word} ${N.outcomeView(o).aria}`, /\bPi\b/, `F4: ${o} names no agent it cannot know`);
  assert.equal(N.outcomeView('human_cancelled').word, 'Omitida');
  assert.equal(N.outcomeView('nope'), null); assert.equal(N.outcomeView(null), null);
});

// ---- sound cues (pure; no audio exists) ------------------------------------------
test('sound cues follow the catalog: question on a NEW pending question, expired once; «Enviada»/«Sin confirmar» NEVER sound', () => {
  const none = snap(null);
  assert.equal(N.soundFor(none, snap(pending())), 'snd.question', 'K2-07 L10: a question plays its own cue');
  assert.equal(N.soundFor(snap(pending()), snap(pending())), null, 'same question: no repeat');
  assert.equal(N.soundFor(snap(pending({ id: ID })), snap(pending({ id: '4a2b8a40-1c2d-4e5f-8a6b-7c8d9e0f1a2c' }))), 'snd.question', 'a different question is new');
  assert.equal(N.soundFor(null, snap(pending())), null, 'nothing sounds at start-up (no previous snapshot)');
  assert.equal(N.soundFor(snap(pending()), snap(null, { notice: 'expired' })), 'snd.expired');
  assert.equal(N.soundFor(snap(null, { notice: 'expired' }), snap(null, { notice: 'expired' })), null, 'a persisting condition sounds once');
  for (const silent of ['sent', 'ack_lost', 'outcome_unknown', 'answered', 'human_cancelled', 'rejected', 'busy', 'disconnected', 'cancelled']) {
    assert.equal(N.soundFor(snap(pending()), snap(null, { notice: silent, deliveries: [{ id: ID, expires_at: 1, state: 'sent' }] })), null, `${silent} is silent`);
  }
  assert.equal(N.soundFor(snap(null, { notice: 'sent' }), snap(null, { notice: 'ack_lost' })), null);
  // the cue is only an id: playing it is a separate switch, ON by default and the human can turn it off
  assert.equal(N.SOUND_ENABLED_DEFAULT, true);
});

test('K2-07 S1/L10: a permission plays snd.approval — Pi\'s kind=approval, and a question the island SHOWS as a permission', () => {
  const none = snap(null);
  const approval = pending({ kind: 'approval', text: '¿Me das permiso para ejecutar: git push?',
    options: [{ index: 0, label: 'Aprobar', description: '' }, { index: 1, label: 'Rechazar', description: '' }] });
  assert.equal(N.soundFor(none, snap(approval)), 'snd.approval', 'kind=approval is a permission');
  assert.equal(N.soundFor(none, snap(approval), () => false), 'snd.approval', 'kind=approval never needs the look');
  // a harness permission arrives as kind=question; the island decides it is a permission (approval look) and so does its cue
  const harness = pending({ text: 'Codex pide permiso para Bash: cargo test',
    options: [{ index: 0, label: 'Aprobar una vez', description: '' }, { index: 1, label: 'Rechazar', description: '' }] });
  const seen = [];
  assert.equal(N.soundFor(none, snap(harness), n => { seen.push(n.id); return n.kind === 'question'; }), 'snd.approval');
  assert.deepEqual(seen, [ID], 'the classifier gets the validated notification');
  assert.equal(N.soundFor(none, snap(harness), () => false), 'snd.question', 'not shown as a permission: a question');
  assert.equal(N.soundFor(none, snap(harness)), 'snd.question', 'no classifier: a question');
  assert.equal(N.soundFor(none, snap(harness), () => { throw new Error('layout'); }), 'snd.question', 'a throwing classifier never breaks the cue');
  assert.equal(N.soundFor(snap(harness), snap(harness), () => true), null, 'the same permission never repeats');
  assert.equal(N.soundFor(null, snap(approval)), null, 'nothing sounds at start-up');
  assert.equal(N.soundFor(snap(approval), snap(null, { notice: 'expired' })), 'snd.expired');
});

test('rate limit: at most one cue per 250 ms and the same cue once per 2 s; bursts are dropped, not queued', () => {
  const rl = N.createCueLimiter();
  assert.equal(rl.allow('snd.attention', 1000), true);
  assert.equal(rl.allow('snd.expired', 1100), false, '<250ms');
  assert.equal(rl.allow('snd.expired', 1300), true);
  assert.equal(rl.allow('snd.attention', 2500), false, 'same cue <2s');
  assert.equal(rl.allow('snd.attention', 3400), true);
  assert.equal(rl.allow(null, 9999), false);
});

// ---- view phases ------------------------------------------------------------------
test('phase: pending → sending (in flight) → sent (host delivery) → final outcome; nothing infers success', () => {
  assert.equal(N.phase(snap(pending()), { inFlight: false, now: 1 }).kind, 'pending');
  assert.equal(N.phase(snap(pending()), { inFlight: true, now: 1 }).kind, 'sending');
  const afterSend = snap(null, { deliveries: [{ id: ID, expires_at: 5, state: 'sent' }], notice: 'sent' });
  assert.equal(N.phase(afterSend, {}).kind, 'outcome'); assert.equal(N.phase(afterSend, {}).outcome.word, 'Enviada');
  assert.equal(N.phase(snap(null, { notice: 'answered' }), {}).outcome.word, 'Recibida');
  assert.equal(N.phase(snap(null), {}).kind, 'none');
  assert.equal(N.phase(null, {}).kind, 'none');
  assert.equal(N.phase({ available: false }, {}).kind, 'none');
  // pending always beats a stale notice
  assert.equal(N.phase(snap(pending(), { notice: 'ack_lost' }), { now: 1 }).kind, 'pending');
  // a local-clock expiry is shown as «Vencida» and the controls are dead
  const expired = N.phase(snap(pending({ expires_at: 1000 })), { now: 2000 });
  assert.equal(expired.kind, 'expired'); assert.equal(expired.controlsEnabled, false);
  assert.equal(N.phase(snap(pending()), { inFlight: true, now: 1 }).controlsEnabled, false, 'controls lock while a send is in flight');
  assert.equal(N.phase(snap(pending()), { now: 1 }).controlsEnabled, true);
  // the native barrier (a window transition in flight) disables answering without hiding the question
  assert.equal(N.phase(snap(pending(), { native_transition: 'native_transition_busy' }), { now: 1 }).controlsEnabled, false);
  assert.equal(N.phase(snap(pending(), { native_transition: 'native_transition_degraded' }), { now: 1 }).controlsEnabled, false);
});

// ---- free text ----------------------------------------------------------------------
test('free text: UTF-8 byte count, host budget is authoritative, empty/whitespace never sends, the word is one of the contract words', () => {
  assert.equal(N.utf8Bytes('abc'), 3); assert.equal(N.utf8Bytes('ñ'), 2); assert.equal(N.utf8Bytes('🙂'), 4);
  assert.equal(N.textWord({ allowed: true }, 'hola'), '');
  assert.equal(N.textWord({ allowed: false, reason: 'frame_too_large' }, 'x'), 'Muy largo');
  assert.equal(N.textWord({ allowed: false, reason: 'invalid_answer' }, 'x'), 'No válido');
  assert.equal(N.canSendText({ allowed: true }, 'hola'), true);
  assert.equal(N.canSendText({ allowed: true }, '   '), false);
  assert.equal(N.canSendText({ allowed: true }, ''), false);
  assert.equal(N.canSendText({ allowed: false, reason: 'frame_too_large' }, 'x'), false);
  assert.equal(N.canSendText(null, 'hola'), false, 'no budget answer yet: the host must say yes first');
});

// ---- markup / wiring contract -----------------------------------------------------------
test('markup: icon-only controls are named, «Omitir» keeps its WORD, options keep their LABEL (decisions are never icon-only)', () => {
  const html = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8');
  assert.match(html, /<script defer src="notify-view\.js"><\/script>/);
  assert.match(html, /<script defer src="notify\.js"><\/script>/);
  assert.match(html, /id="question"[^>]*aria-label="Pi pregunta"/);
  assert.match(html, /id="question-skip"[^>]*>[\s\S]*?<span class="btn-word">Omitir<\/span>/);
  assert.match(html, /id="question-send"[^>]*aria-label="[^"]{3,}"/);
  assert.match(html, /id="question-text"[^>]*maxlength="/);
  assert.match(html, /placeholder="Escribí…"/);
});
test('wiring: only trusted events call question_action; no timer, rule or model output ever answers', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /N\.trusted\(event\)/);
  assert.match(src, /question_action/);
  // every answering call sits behind the trusted gate: no `answer` action outside a handler that checks it
  const calls = [...src.matchAll(/action:\s*'(answer|text|decline)'/g)];
  assert.ok(calls.length >= 3);
  assert.doesNotMatch(src, /setTimeout\([^)]*(answer|decline|send)/);
  assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie/, 'question text is never persisted');
  assert.doesNotMatch(src, /innerHTML\s*=\s*[^;]*(q\.|pending|text|label|description)/, 'plain text only');
  assert.doesNotMatch(src, /new Audio|AudioContext|\.play\(/, 'silence: no audio exists yet');
});

test('R6 shrinks like with a card while a notification is on screen (never covers the options)', () => {
  const island = fs.readFileSync(path.join(frontend, 'island.js'), 'utf8');
  // K3-15 T10b (S15): the question card IS the canvas, so a take-over and a question share ONE small-character anchor (no per-state height)
  assert.match(island, /questionShown \|\| cardShown \? OVERVIEW_CARD : OVERVIEW/, 'both a card and a question use the small character, centred on the canvas');
  assert.match(island, /'abito:question'/);
  const notify = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(notify, /show: !!capsule\.dataset\.question/);
});

test('layout: head row carries expiry + text + Omitir; Omitir exists only while something is pending', () => {
  const html = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8');
  const head = /<div id="question-head">([\s\S]*?)<\/div>/.exec(html)[1];
  assert.ok(head.indexOf('question-expiry') < head.indexOf('question-body') && head.indexOf('question-body') < head.indexOf('question-skip'));
  assert.match(fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8'), /skipEl\.hidden = !n;/);
});

test('snd.expired: a SECOND expiry fires even when the old «expired» notice is retained; an unrelated update never re-fires', () => {
  assert.equal(N.soundFor(snap(pending(), { notice: 'expired' }), snap(null, { notice: 'expired' })), 'snd.expired');
  assert.equal(N.soundFor(snap(null, { notice: 'expired' }), snap(null, { notice: 'expired' })), null);
});

test('onScreen: expanded questions are answerable in every view, with no covering card', () => {
  assert.equal(N.onScreen({ phase: 'expanded', view: 'overview', card: undefined }), true);
  assert.equal(N.onScreen({ phase: 'expanded', view: 'chat' }), true);
  for (const d of [{ phase: 'compact', view: 'overview' }, { phase: 'expanding', view: 'overview' },
    { phase: 'expanded', view: 'overview', card: 'pending' }, {}, null]) assert.equal(N.onScreen(d), false, JSON.stringify(d));
});

// ---- BEHAVIOUR: run the real notify.js against a tiny fake DOM --------------------------------
test('hiddenExpired (K2-08 S6): announced only when the «expired» notice is fresh, or the hidden request\'s own deadline passed', () => {
  const P = (n, exp = 2000000) => pending({ id: `3f2b8a40-1c2d-4e5f-8a6b-7c8d9e0f1a${String(n).padStart(2, '0')}`, expires_at: exp });
  const S = (queued, notice) => snap(P(1), { queued, queued_count: queued.length, notice });
  // fresh: the notice turned into «expired» on this transition
  assert.deepEqual(N.hiddenExpired(S([P(2), P(3)], null), S([P(3)], 'expired'), 1000).map(q => q.id), [P(2).id]);
  // stale: «expired» was already there, and the request left before its deadline (a disconnect): no announcement
  assert.deepEqual(N.hiddenExpired(S([P(3)], 'expired'), S([], 'expired'), 1000), []);
  // stale notice, but the request's own deadline passed: it really expired
  assert.deepEqual(N.hiddenExpired(S([P(3, 900)], 'expired'), S([], 'expired'), 1000).map(q => q.id), [P(3).id]);
  // stale notice and the host did not list who left: never guessed
  assert.deepEqual(N.hiddenExpired({ ...S([], 'expired'), queued_count: 2 }, { ...S([], 'expired'), queued_count: 1 }, 1000), []);
  // a fresh notice with an unlisted queue still counts
  assert.deepEqual(N.hiddenExpired({ ...S([], null), queued_count: 2 }, { ...S([], 'expired'), queued_count: 1 }, 1000), [null]);
});

// ---- BEHAVIOUR: run the real notify.js against a tiny fake DOM --------------------------------
// `opts.question` selects the QP/1 view the boot `question_action {view}` answers with (default: one live Pi question); the
// island-agent lane is fed by `push('chat:state', …)` (AC-08 K-B2).
function harness(dataset, opts = {}) {
  const vm = require('node:vm');
  const calls = [];
  const commands = [];
  const listeners = {};
  const events = {};      // event.listen registry (chat-ask-check.cjs style): event name -> handler
  let respond = () => null; // (command, payload) -> promise | null (null: the default answer)
  const node = (id) => {
    const n = { id, dataset: {}, style: {}, offsetHeight: 148, scrollHeight: 20, hidden: false, inert: true, disabled: false, value: '', textContent: '', title: '', children: [],
      listeners: {}, classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, hasAttribute() { return false; }, append(...k) { this.children.push(...k); }, appendChild(k) { this.children.push(k); },
      addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); },
      querySelectorAll() { return []; }, requestSubmit() {}, blur() {}, focus() {}, innerHTML: '' };
    Object.defineProperty(n, 'textContent', { get() { return this._t || ''; }, set(v) { this._t = v; if (v === '') this.children = []; } });
    return n;
  };
  const ids = ['question', 'capsule', 'question-body', 'question-options', 'question-freeform', 'question-text', 'question-word', 'question-send',
    'question-skip', 'question-live', 'question-expiry', 'question-state', 'question-expiry-word', 'question-state-icon', 'question-state-word',
    'question-step', 'question-step-header', 'question-summary', 'question-nav', 'question-prev', 'question-primary', 'question-queue', 'question-reason',
    'question-approval', 'question-approval-title', 'question-approval-cmd', 'question-approval-note', 'question-approval-actions'];
  const nodes = Object.fromEntries(ids.map(id => [id, node(id)]));
  Object.assign(nodes.capsule.dataset, dataset);
  for (const n of Object.values(nodes)) n.parentNode = { insertBefore() {} }; // the outcome note is inserted beside #question-state
  const focusedList = { tagName: 'OL' }; // the focus sits on the card's own options list (inside #question)
  nodes.question.contains = e => e === focusedList;
  const doc = { getElementById: id => nodes[id] || null, createElement: tag => node(tag), addEventListener(t, f) { (listeners[t] = listeners[t] || []).push(f); },
    dispatchEvent() {}, activeElement: focusedList };
  const invoke = (_name, args) => {
    calls.push(args.payload); commands.push(_name);
    const custom = respond(_name, args.payload);
    if (custom) return custom;
    return Promise.resolve(args.payload.action === 'view' ? view : {});
  };
  const win = { AbitoNotify: N, AbitoIcons: { svg: () => '' }, __TAURI__: { core: { invoke },
    event: { listen: async (name, fn) => { events[name] = fn; } } } };
  const view = opts.question !== undefined ? opts.question : snap(pending({ expires_at: Date.now() + 120000 }));
  // K2-08 S4: a head is guarded for a moment when it first becomes visible; the monotonic clock lets the check step past that guard
  const mono = { t: 0 };
  const ctx = vm.createContext({ window: win, self: win, document: doc, setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: f => f(),
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    CustomEvent: class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } }, Date, performance: { now: () => mono.t } });
  vm.runInContext(fs.readFileSync(path.join(frontend, 'island-layout.js'), 'utf8'), ctx, { filename: 'island-layout.js' });
  vm.runInContext(fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8'), ctx);
  // a click as the browser delivers it: a disabled control never fires
  const click = (at, extra = {}) => {
    if (!at || at.disabled === true) return null;
    for (const f of (at.listeners && at.listeners.click) || []) f({ isTrusted: true, preventDefault() {}, stopPropagation() {}, target: at, ...extra });
    return at;
  };
  return { calls, commands, nodes, events, pastGuard: () => { mono.t += 1000 },
    chatCalls: () => calls.filter((_, i) => commands[i] === 'chat_action'),
    push: (name, payload) => { const f = events[name]; return f ? f({ payload }) : null; },
    respond: f => { respond = f; },
    click,
    fire: (at, type, extra = {}) => { for (const f of (at.listeners && at.listeners[type]) || []) f({ type, isTrusted: true, preventDefault() {}, stopPropagation() {}, target: at, ...extra }); },
    key: (k, extra) => { for (const f of listeners.keydown || []) f({ key: k, isTrusted: true, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, repeat: false, preventDefault() {}, stopPropagation() {}, ...extra }); } };
}
const settle = () => new Promise(r => setImmediate(r));

test('BEHAVIOUR: a real digit answers ONLY while the notification is on screen (chat open / compact / card covering / mid-transition → never)', async () => {
  const cases = [
    [{ phase: 'expanded', view: 'overview' }, true],
    [{ phase: 'expanded', view: 'chat' }, true],
    [{ phase: 'compact', view: 'overview' }, false],
    [{ phase: 'expanding', view: 'overview' }, false],
    [{ phase: 'expanded', view: 'overview', card: 'pending' }, false],
  ];
  const results = [];
  for (const [dataset, expected] of cases) {
    const h = harness(dataset);
    await settle(); await settle();
    h.nodes.question.inert = !expected ? h.nodes.question.inert : h.nodes.question.inert; // the guard must NOT rely on inert alone
    h.nodes.question.inert = false; // worst case: inert says «live»
    h.pastGuard();
    h.key('1');
    await settle();
    const answered = h.calls.some(c => c.action === 'answer');
    results.push([JSON.stringify(dataset), answered]);
    assert.equal(answered, expected, `${JSON.stringify(dataset)} -> answered=${answered}`);
  }
  // typing / modifiers / untrusted never answer even when visible
  for (const extra of [{ isTrusted: false }, { ctrlKey: true }, { repeat: true }]) {
    const h = harness({ phase: 'expanded', view: 'overview' }); await settle(); await settle(); h.nodes.question.inert = false; h.pastGuard();
    h.key('1', extra); await settle();
    assert.equal(h.calls.some(c => c.action === 'answer'), false, JSON.stringify(extra));
  }
});

test('BEHAVIOUR: the visible-only rule is checked on EVERY answering path (source)', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  for (const fn of ['function choose', 'function decline', 'function submitText']) {
    const body = src.slice(src.indexOf(fn), src.indexOf(fn) + 400);
    assert.match(body, /onScreen\(\)/, fn);
  }
  assert.match(src, /root\.inert \|\| !onScreen\(\)/);
});

// ---- P1: who is asking ---------------------------------------------------
test('agent: no field = Pi; a valid slug names the asker; a bad one never reaches the screen', () => {
  assert.equal(N.fromPending(pending()).agent, 'pi');
  assert.equal(N.askedBy(N.fromPending(pending())), 'Pi pregunta');
  const cc = N.fromPending(pending({ agent: 'claude-code', agent_label: 'Claude Code' }));
  assert.equal(cc.agent, 'claude-code');
  assert.equal(N.askedBy(cc), 'Claude Code pregunta');
  assert.equal(N.askedBy(N.fromPending(pending({ agent: 'codex', agent_label: 'Codex' }))), 'Codex pregunta');
  // the label is never trusted blindly: derived from the slug when missing or off
  assert.equal(N.askedBy(N.fromPending(pending({ agent: 'opencode' }))), 'OpenCode pregunta');
  assert.equal(N.askedBy(N.fromPending(pending({ agent: 'gemini-cli' }))), 'Gemini Cli pregunta');
  for (const bad of ['Claude Code', '', '<b>x</b>', 'a'.repeat(33), 7, null, {}, '../x', 'x\ny']) {
    const n = N.fromPending(pending({ agent: bad, agent_label: '<img src=x>' }));
    assert.equal(n.agent, 'pi', `a bad agent falls back to the safe default: ${JSON.stringify(bad)}`);
    assert.equal(N.askedBy(n), 'Pi pregunta');
  }
  // a hostile label next to a good slug is ignored (the label comes from the slug)
  assert.equal(N.askedBy(N.fromPending(pending({ agent: 'codex', agent_label: '<script>x</script>' }))), 'Codex pregunta');
});

test('agent: the screen reader and title use the asker, written with textContent only', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /N\.askedBy\(n\)|askedBy\(n\)/, 'the live-region announcement names the asker');
  assert.doesNotMatch(src, /say\(`Pi pregunta/, 'no hardcoded Pi in the announcement');
  // innerHTML is only for our own static icons: never for the asker or the question text
  assert.doesNotMatch(src, /innerHTML[^\n]*(askedBy|agent|\.text\b)/);
});

// ---- T2: outcome EDGES for the Sileo toast (S3-S5): events at transitions only, never the retained notice ---------------------------
test('T2 outcomeEvent: a pending question that is gone with expired/cancelled/disconnected is ONE event carrying the asker', () => {
  for (const o of ['expired', 'cancelled', 'disconnected']) {
    assert.deepEqual(N.outcomeEvent(snap(pending({ agent: 'claude-code' })), snap(null, { notice: o })), { outcome: o, agent: 'claude-code' }, o);
    assert.equal(N.outcomeEvent(snap(null, { notice: o }), snap(null, { notice: o })), null, `${o}: a retained notice is not a second event`);
    assert.equal(N.outcomeEvent(snap(null), snap(null, { notice: o })), null, `${o}: nothing was pending before: no event`);
  }
});
test('T2 outcomeEvent: busy fires on the change to busy only; sent/answered/human_cancelled/rejected/ack_lost are never events', () => {
  assert.deepEqual(N.outcomeEvent(snap(pending()), snap(pending(), { notice: 'busy' })), { outcome: 'busy', agent: 'pi' });
  assert.equal(N.outcomeEvent(snap(pending(), { notice: 'busy' }), snap(pending(), { notice: 'busy' })), null, 'unrelated snapshot while busy is retained');
  for (const o of ['sent', 'answered', 'human_cancelled', 'rejected', 'ack_lost', 'outcome_unknown']) {
    assert.equal(N.outcomeEvent(snap(pending()), snap(null, { notice: o })), null, o);
  }
  assert.equal(N.outcomeEvent(snap(pending()), snap(pending())), null, 'a plain pending snapshot');
  assert.equal(N.outcomeEvent(snap(pending()), snap(pending(), { notice: 'expired' })), null, 'still pending: it did not expire');
  assert.equal(N.outcomeEvent(null, snap(null, { notice: 'expired' })), null, 'no history at start-up');
  assert.equal(N.outcomeEvent(snap(pending()), null), null);
});
test('T2 shared code pinned: soundFor and phase keep their question/expiry semantics', () => {
  assert.equal(N.soundFor(snap(pending()), snap(null, { notice: 'expired' })), 'snd.expired');
  assert.equal(N.soundFor(snap(pending()), snap(null, { notice: 'cancelled' })), null);
  assert.equal(N.phase(snap(null, { notice: 'busy' }), { now: 1 }).outcome.word, 'Ocupada');
  assert.equal(N.phase(snap(pending()), { now: 1 }).kind, 'pending');
});

// The async behaviour checks are gathered here and awaited ONCE at the end of this file (the last checks below are async too).

// ---- S3: «Agente · proyecto» and «1 de N» ---------------------------------
test('S3 askerLine: agent and project name, the project only when it is a well-formed name', () => {
  assert.equal(N.askerLine(N.fromPending(pending({ agent: 'codex', project_name: 'proyecto-beta' }))), 'Codex · proyecto-beta');
  assert.equal(N.askerLine(N.fromPending(pending({ agent: 'claude-code', project_name: 'workspace' }))), 'Claude Code · workspace');
  assert.equal(N.askerLine(N.fromPending(pending({ agent: 'codex' }))), 'Codex', 'no project name: just the agent');
  for (const bad of ['', ' x', 'x ', 'a/b', '<img src=x>', 'x'.repeat(65), 7, null, {}, 'x\ny']) {
    assert.equal(N.askerLine(N.fromPending(pending({ agent: 'codex', project_name: bad }))), 'Codex', `bad project: ${JSON.stringify(bad)}`);
  }
});
test('S3 queueLabel: «1 de N» only while others wait behind the shown question', () => {
  const snap = (queued_count, extra = {}) => ({ pending: pending(), queued_count, ...extra });
  assert.equal(N.queueLabel(snap(0)), '');
  assert.equal(N.queueLabel(snap(1)), '1 de 2');
  assert.equal(N.queueLabel(snap(7)), '1 de 8');
  for (const bad of [undefined, null, -1, 1.5, '3', NaN, 99]) assert.equal(N.queueLabel(snap(bad)), '', JSON.stringify(bad));
  assert.equal(N.queueLabel(null), '');
  assert.equal(N.queueLabel({ pending: null, queued_count: 3 }), '', 'nothing shown, nothing to count');
});
test('S3 wiring: the island paints the asker line and the queue label with textContent', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /askerName\.textContent = N\.askerLine\(n\)/);
  assert.match(src, /queueEl\.textContent = N\.queueLabel\(snapshot\)/);
  assert.match(fs.readFileSync(path.join(frontend, 'index.html'), 'utf8'), /id="question-queue"/);
});

// ---- «Enviada» race: a delivered answer must end as «Recibida» ----------------------------------------------------
// Pi acks in <1 ms, so the pushed `question:state` (notice «answered») can land BEFORE the invoke of the send resolves with the
// view computed right after the write (notice «sent»). Applying that older reply used to roll the island back to «Enviada».
test('race: a reply to a send is applied only when no pushed state arrived while it was in flight', () => {
  assert.equal(N.replyIsCurrent(3, 3), true, 'nothing pushed meanwhile: the reply is the newest state');
  assert.equal(N.replyIsCurrent(3, 4), false, 'a push arrived while the invoke was in flight: the reply is older');
  assert.equal(N.replyIsCurrent(0, 0), true);
  for (const bad of [undefined, null, NaN, '3']) assert.equal(N.replyIsCurrent(bad, 3), false, String(bad));
});
test('race: a terminal outcome never regresses to «sent» (answered/human_cancelled/rejected/ack_lost/outcome_unknown stay)', () => {
  for (const terminal of ['answered', 'human_cancelled', 'rejected', 'ack_lost', 'outcome_unknown', 'cancelled', 'expired', 'disconnected']) {
    assert.equal(N.regressesToSent({ pending: null, notice: terminal }, { pending: null, notice: 'sent' }), true, terminal);
  }
  assert.equal(N.regressesToSent({ pending: null, notice: 'sent' }, { pending: null, notice: 'sent' }), false);
  assert.equal(N.regressesToSent({ pending: null, notice: null }, { pending: null, notice: 'sent' }), false);
  assert.equal(N.regressesToSent({ pending: null, notice: 'answered' }, { pending: null, notice: 'answered' }), false);
  assert.equal(N.regressesToSent(null, { pending: null, notice: 'sent' }), false);
  // a NEW question in between is a different send: never blocked
  assert.equal(N.regressesToSent({ pending: { id: 'x' }, notice: null }, { pending: null, notice: 'sent' }), false);
  assert.equal(N.regressesToSent({ pending: null, notice: 'answered' }, { pending: { id: 'y' }, notice: null }), false);
});
test('race wiring: notify.js counts pushed states, ignores stale replies and never lets apply() regress a terminal outcome', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /let pushSeq = 0;/);
  assert.match(src, /listen\('question:state', event => \{ pushSeq \+= 1; questionSnap = event && event\.payload; refresh\(\); \}\)/);
  assert.match(src, /N\.replyIsCurrent\(sent, pushSeq\)/);
  assert.match(src, /N\.regressesToSent\(snapshot, next\)/);
  for (const fn of ['choose', 'decline', 'submitText']) {
    const body = src.slice(src.indexOf(`function ${fn}(`));
    assert.match(body.slice(0, 900), /const sent = pushSeq;/, fn);
  }
});

// ---- the question card: as tall as its content, up to the canvas (AVISOS-03 T13/S9, human 21-dic: «que los avisos … sea del tamaño del cuadro rojo»)
test('questionLayout: the card fits its content (T13/S9), clamped to the body floor and the canvas, and a longer question scrolls inside it', () => {
  const L = N.questionLayout;
  // AVISOS-03 T13 (S9): the island's height is the card's CONTENT; the canvas (460) is the ceiling, not the size every question draws.
  assert.deepEqual(L(60), { cardH: 148, islandH: 200, scroll: false }, 'a short question: the body floor, not the canvas');
  assert.deepEqual(L(200), { cardH: 200, islandH: 252, scroll: false }, 'content shorter than the canvas: the card is exactly its content');
  assert.deepEqual(L(400), { cardH: 400, islandH: 452, scroll: false }, 'content just under the ceiling fits without scrolling');
  assert.deepEqual(L(408), { cardH: 408, islandH: 460, scroll: false }, 'content that fills the canvas body is the canvas');
  assert.deepEqual(L(460), { cardH: 408, islandH: 460, scroll: true }, 'one line more than the body: it scrolls inside the card');
  assert.deepEqual(L(900), { cardH: 408, islandH: 460, scroll: true }, 'a very long question: the canvas, scrolling');
  assert.deepEqual(L(300, 240), { cardH: 188, islandH: 240, scroll: true }, 'a short work area (240) shortens the card and the question scrolls');
  assert.equal(N.QUESTION_MAX_ISLAND_H, 460, 'the tallest the question card ever is');
  assert.ok(L(180).islandH <= Math.round(460 * 0.7), 'a short permission is at least 30 % shorter than the old fixed canvas');
  for (const bad of [NaN, -5, undefined, null, Infinity, '200']) assert.deepEqual(L(bad), { cardH: 408, islandH: 460, scroll: false }, String(bad) + ': unmeasured content falls back to the canvas');
});
test('textareaHeight: the free-text field grows with its text up to a cap, then scrolls', () => {
  const H = N.textareaHeight;
  assert.deepEqual(H(20), { height: 44, scroll: false }, 'one line: the 44px field');
  assert.deepEqual(H(90), { height: 90, scroll: false });
  assert.deepEqual(H(120), { height: 120, scroll: false });
  assert.deepEqual(H(400), { height: 120, scroll: true });
  for (const bad of [NaN, -1, undefined, null]) assert.deepEqual(H(bad), { height: 44, scroll: false }, String(bad));
});
test('wiring: notify.js measures the real content and publishes its layout; the island sizes the question card with it (T13/S9); the CSS never clips', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /N\.questionLayout\(/);
  assert.match(src, /N\.textareaHeight\(/);
  assert.match(src, /CustomEvent\('abito:question-size'/);
  // T13 (S9): measure the content with the absolute box UNSTRETCHED (without lifting `bottom`, top:42/bottom:10 stretch it to the card)
  assert.match(src, /root\.style\.bottom = 'auto'/, 'the measurement lifts the absolute bottom so offsetHeight is the content');
  assert.match(src, /const content = root\.offsetHeight;/, 'offsetHeight is read as the content after lifting it');
  assert.match(src, /capsule\.dataset\.cardMax/, 'the ceiling is the card the work area allows, not the height just drawn (no shrink loop)');
  const isl = fs.readFileSync(path.join(frontend, 'island.js'), 'utf8');
  assert.match(isl, /addEventListener\('abito:question-size'/);
  assert.match(isl, /let questionH = 0/, 'the measured question height is remembered');
  assert.match(isl, /event\.detail[^\n]*islandH/, 'the handler reads the measured island height');
  assert.match(isl, /Math\.min\(CANVAS\.h,/, 'the question height is clamped to the canvas');
  assert.match(isl, /questionH > 0 \? questionH : CANVAS\.h/, 'the expanded card uses the measured height, else the canvas');
  assert.match(isl, /capsule\.dataset\.cardMax = /, 'the island publishes the card ceiling the work area allows');
  assert.match(isl, /const CANVAS = Object\.freeze\(\{ w: 504, h: 460/, 'the card is the canvas table');
  const css = fs.readFileSync(path.join(frontend, 'style.css'), 'utf8') + fs.readFileSync(path.join(frontend, 'vendor/coucou/island/island.css'), 'utf8');
  assert.match(css, /#question-body \{[^}]*max-height: none/);
  assert.match(css, /\.q-label \{[^}]*white-space: normal/);
  assert.match(css, /#question-text \{[^}]*overflow-y: hidden/);
});

// ---- the island is told EVERY time the card appears or disappears (a stale «question shown» kept it tall with the badge) ----------------
test('render announces every change of data-question (outcome timer and local expiry included), once per change', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /function announceShown\(\)/);
  assert.match(src, /if \(show === shownSent\) return;/, 'no event storm: one per change');
  assert.match(src, /capsule\.dataset\.question = [^\n]*\n[\s\S]{0,700}announceShown\(\);/, 'announced right where data-question is written');
  assert.match(src, /reveal: false/, 'a state change is never a reveal event');
});

// ---- the card is the canvas; the host's granted height only ever shortens it (K3-15 T10b) --------------------------------
test('questionLayout never exceeds the canvas, and a shorter grant shortens the card (never below the body floor)', () => {
  assert.deepEqual(N.questionLayout(900, 600), { cardH: 408, islandH: 460, scroll: true }, 'a tall grant does not grow the card: the canvas is the ceiling');
  assert.deepEqual(N.questionLayout(400, 600), { cardH: 400, islandH: 452, scroll: false }, 'the canvas holds it: no scroll, and no empty strip below');
  assert.deepEqual(N.questionLayout(900), { cardH: 408, islandH: 460, scroll: true }, 'no cap given: the canvas');
  assert.deepEqual(N.questionLayout(900, 100), { cardH: 148, islandH: 200, scroll: true }, 'a nonsense cap never goes below the body floor (148)');
  for (const bad of [NaN, undefined, null, 'x', -1]) assert.equal(N.questionLayout(900, bad).islandH, 460, String(bad));
});
test('windowHeightFor: the native window needs the island plus a margin; a closed question gives the fixed window back', () => {
  assert.equal(N.windowHeightFor(460), 580, 'the canvas fits the fixed 792x580 window as it is');
  assert.equal(N.windowHeightFor(600), 608);
  assert.equal(N.windowHeightFor(0), 580, 'closed: the fixed window (Rust clamps up to it anyway)');
  for (const bad of [NaN, undefined, -3, Infinity]) assert.equal(N.windowHeightFor(bad), 580, String(bad));
});

// ---- structured questions: multiSelect, questionnaire, free_text_max (contract fix/seguridad-app 5a57a4d) -----------------------
const opt = (i, label, description = '') => ({ index: i, label, description });
const pend = (over = {}) => ({ id: '0b3a5c9e-8f27-4d11-9a0e-1c2d3e4f5a6b', kind: 'question', text: 'Configurar el proyecto', agent: 'claude-code', agent_label: 'Claude Code',
  options: [], allow_free_text: false, expires_at: Date.now() + 120000, free_text_max: 4000, ...over });
const multiP = (over = {}) => pend({ text: '¿Qué extras?', multi_select: true, options: [opt(0, 'ESLint'), opt(1, 'Tailwind'), opt(2, 'Vitest')], ...over });
const formP = (over = {}) => pend({ form: [
  { header: 'Framework', text: '¿Cuál framework?', options: [opt(0, 'React'), opt(1, 'Vue')], multi_select: false, allow_free_text: false },
  { header: 'Extras', text: '¿Qué extras?', options: [opt(0, 'ESLint'), opt(1, 'Tailwind'), opt(2, 'Vitest')], multi_select: true, allow_free_text: true },
  { header: 'Nombre', text: '¿Cómo se llama?', options: [opt(0, 'app'), opt(1, 'web')], multi_select: false, allow_free_text: true },
], ...over });

test('structured fromPending: multi_select and free_text_max are read, a nonsense max falls back to 2000', () => {
  const m = N.fromPending(multiP());
  assert.deepEqual([m.multiSelect, m.freeTextMax, m.form], [true, 4000, null]);
  assert.equal(N.fromPending(multiP({ free_text_max: undefined })).freeTextMax, 2000);
  for (const bad of [0, -1, 5000, '4000', 1.5, null, NaN]) assert.equal(N.fromPending(multiP({ free_text_max: bad })).freeTextMax, 2000, String(bad));
  assert.equal(N.fromPending(multiP({ multi_select: undefined })).multiSelect, false);
  assert.equal(N.fromPending(multiP({ multi_select: 'true' })).multiSelect, false, 'only a real true');
  assert.equal(N.fromPending(multiP({ kind: 'approval' })), null, 'an approval is never multi-select');
});
test('structured fromPending: a questionnaire has 1..4 items of 2..4 options, empty top-level options, header <= 32', () => {
  const f = N.fromPending(formP());
  assert.equal(f.form.length, 3);
  assert.deepEqual(f.options, []);
  assert.deepEqual(f.form[1], { header: 'Extras', text: '¿Qué extras?', multiSelect: true, allowFreeText: true,
    options: [{ index: 0, key: '1', label: 'ESLint', description: '' }, { index: 1, key: '2', label: 'Tailwind', description: '' }, { index: 2, key: '3', label: 'Vitest', description: '' }] });
  const item = formP().form[0];
  assert.equal(N.fromPending(formP({ form: [] })), null, 'empty form');
  assert.equal(N.fromPending(formP({ form: [item, item, item, item, item] })), null, 'more than 4');
  assert.equal(N.fromPending(formP({ form: [{ ...item, options: [opt(0, 'solo')] }] })), null, 'needs 2..4 options');
  assert.equal(N.fromPending(formP({ form: [{ ...item, header: 'x'.repeat(33) }] })), null, 'header > 32');
  assert.equal(N.fromPending(formP({ form: [{ ...item, text: '' }] })), null, 'empty question text');
  assert.equal(N.fromPending(formP({ options: [opt(0, 'a'), opt(1, 'b')] })), null, 'top-level options must be empty with a form');
  assert.equal(N.fromPending(formP({ kind: 'approval' })), null);
  assert.equal(N.fromPending(formP({ form: 'x' })), null);
  assert.equal(N.fromPending(formP({ form: [{ ...item, options: [opt(0, ''), opt(1, 'b')] }] })), null, 'empty label');
});

const itemMulti = { multiSelect: true, allowFreeText: true, options: [{ index: 0, label: 'a' }, { index: 1, label: 'b' }, { index: 2, label: 'c' }] };
const itemSingle = { multiSelect: false, allowFreeText: true, options: [{ index: 0, label: 'a' }, { index: 1, label: 'b' }] };
const D = (picked = [], text = '', other = false) => ({ picked, text, other });
test('drafts: multi toggles a sorted set; single replaces (and un-picks); «Otra cosa» and single picks exclude each other', () => {
  assert.deepEqual(N.newDraft(), D());
  let d = N.newDraft();
  d = N.toggleOption(itemMulti, d, 2); d = N.toggleOption(itemMulti, d, 0);
  assert.deepEqual(d.picked, [0, 2]);
  d = N.toggleOption(itemMulti, d, 2);
  assert.deepEqual(d.picked, [0]);
  assert.deepEqual(N.toggleOption(itemMulti, N.newDraft(), 9).picked, [], 'an index the question does not have is ignored');
  let s = N.toggleOption(itemSingle, N.newDraft(), 1); s = N.toggleOption(itemSingle, s, 0);
  assert.deepEqual(s.picked, [0], 'single select replaces');
  assert.deepEqual(N.toggleOption(itemSingle, s, 0).picked, [], 'clicking the pick again clears it');
  const typed = N.setDraftText(itemSingle, s, 'otra cosa');
  assert.deepEqual(typed, D([], 'otra cosa', true), 'typing a free answer opens «Otra cosa» and clears the single pick');
  assert.deepEqual(N.toggleOption(itemSingle, typed, 1), D([1]), 'picking an option closes «Otra cosa» and drops the typed answer');
  const keep = N.setDraftText(itemMulti, N.toggleOption(itemMulti, N.newDraft(), 1), 'nota');
  assert.deepEqual(keep, D([1], 'nota', true), 'multi keeps picks AND text');
  assert.deepEqual(N.toggleOption(itemMulti, keep, 0), D([0, 1], 'nota', true), 'toggling an option keeps «Otra cosa» open');
  assert.deepEqual(N.toggleOption(itemMulti, N.newDraft(), 1), D([1]), 'immutable: the old draft is untouched');
});
test('«Otra cosa…»: opening reveals the field, closing (Esc / un-ticking) discards what was typed; single select drops its pick when opened', () => {
  const open = N.toggleOther(itemSingle, D([1]));
  assert.deepEqual(open, D([], '', true), 'single: «Otra cosa» replaces the pick');
  assert.deepEqual(N.toggleOther(itemMulti, D([1], 'x', true)), D([1]), 'closing clears the text but keeps the multi picks');
  assert.deepEqual(N.toggleOther(itemMulti, D([1])), D([1], '', true), 'multi: opening keeps the picks');
  assert.deepEqual(N.toggleOther({ ...itemSingle, allowFreeText: false }, D()), D(), 'a question without free text has no «Otra cosa»');
  assert.deepEqual(N.setDraftText({ ...itemSingle, allowFreeText: false }, D(), 'x'), D(), 'and refuses text');
});
test('optionRows: a vertical numbered list, label with its description, and «N. Otra» LAST only when free text is allowed', () => {
  const item = { multiSelect: false, allowFreeText: true, options: [{ index: 0, key: '1', label: 'Café', description: 'con leche' }, { index: 1, key: '2', label: 'Té', description: '' }] };
  const v = N.optionRows(item, D([1]));
  assert.deepEqual(v.rows.map(r => [r.kind, r.number, r.label, r.description, r.checked]), [
    ['option', 1, 'Café', 'con leche', false], ['option', 2, 'Té', '', true], ['other', 3, 'Otra', '', false]]);
  assert.equal(v.showText, false);
  assert.equal(N.optionRows(item, D([], 'hola', true)).showText, true, 'selecting «Otra cosa» reveals the growing textarea');
  assert.equal(N.optionRows(item, D([], 'hola', true)).rows[2].checked, true);
  const none = N.optionRows({ ...item, allowFreeText: false }, D());
  assert.deepEqual(none.rows.map(r => r.kind), ['option', 'option'], 'no «Otra cosa» without free text');
  assert.equal(none.showText, false);
  const multi = N.optionRows({ ...item, multiSelect: true }, D([0]));
  assert.ok(multi.rows.every(r => r.control === 'checkbox'), 'multi-select rows carry a checkbox at the left');
  assert.ok(v.rows.every(r => r.control === 'row'), 'single-select rows are plain rows');
  assert.equal(N.optionRows({ ...item, allowFreeText: false, options: [] }, D()).rows.length, 0);
});
test('textFits: characters (not bytes) up to the granted max, no control characters, blank is not an answer', () => {
  assert.equal(N.textFits('hola', 2000), true);
  assert.equal(N.textFits('🙂'.repeat(2000), 2000), true, '2000 characters even if 8000 bytes');
  assert.equal(N.textFits('a'.repeat(2001), 2000), false);
  assert.equal(N.textFits('a'.repeat(4000), 4000), true);
  assert.equal(N.textFits('a\u0000b', 2000), false);
  assert.equal(N.textFits('línea\nsegunda\tcon tab', 2000), true, 'newline and tab are fine');
  assert.equal(N.textFits('   ', 2000), false);
  assert.equal(N.textFits('', 2000), false);
  assert.equal(N.textFits(5, 2000), false);
});
test('draftAnswered / itemPayload: the exact shapes the closed IPC takes; text counts only while «Otra cosa» is open', () => {
  assert.equal(N.draftAnswered(itemMulti, N.newDraft(), 2000), false);
  assert.deepEqual(N.itemPayload(itemMulti, D([2, 0]), 2000), { indexes: [0, 2] });
  assert.deepEqual(N.itemPayload(itemMulti, D([1], 'nota', true), 2000), { indexes: [1], text: 'nota' });
  assert.deepEqual(N.itemPayload(itemMulti, D([], 'solo texto', true), 2000), { indexes: [], text: 'solo texto' });
  assert.equal(N.itemPayload(itemMulti, D([], 'huérfano', false), 2000), null, 'text while «Otra cosa» is closed is not an answer');
  assert.equal(N.itemPayload(itemMulti, D([], '  ', true), 2000), null);
  assert.deepEqual(N.itemPayload(itemSingle, D([1]), 2000), { index: 1 });
  assert.deepEqual(N.itemPayload(itemSingle, D([], 'otra', true), 2000), { text: 'otra' });
  assert.equal(N.itemPayload({ ...itemSingle, allowFreeText: false }, D([], 'otra', true), 2000), null, 'text where the question does not take text');
  assert.equal(N.itemPayload({ ...itemMulti, allowFreeText: false }, D([1], 'nota', true), 2000), null);
  assert.equal(N.itemPayload(itemMulti, D([1], 'a'.repeat(2001), true), 2000), null, 'over free_text_max');
});
test('multi-select: «Hecho» needs >= 1 option or text; the payload is answer_many {id, indexes, text?}', () => {
  const n = N.fromPending(multiP({ allow_free_text: true }));
  assert.deepEqual(N.multiView(n, N.newDraft()), { label: 'Hecho', canDone: false, reason: 'Marcá al menos una' });
  assert.equal(N.multiView(n, D([1])).canDone, true);
  assert.equal(N.multiView(n, D([0, 2])).label, 'Hecho (2)', 'S7: the primary counts the marked options');
  assert.equal(N.multiView(n, D([1])).reason, '');
  assert.equal(N.multiView(n, D([], 'algo', true)).canDone, true);
  assert.equal(N.multiView(n, D([], '  ', true)).canDone, false);
  assert.deepEqual(N.manyPayload(n, D([2, 1])), { action: 'answer_many', id: n.id, indexes: [1, 2] });
  assert.deepEqual(N.manyPayload(n, D([1], 'nota', true)), { action: 'answer_many', id: n.id, indexes: [1], text: 'nota' });
  assert.equal(N.manyPayload(n, N.newDraft()), null);
  const noText = N.fromPending(multiP());
  assert.equal(N.manyPayload(noText, D([1], 'nota', true)), null, 'a question without free text refuses text');
  assert.equal(N.manyPayload(N.fromPending(formP()), D([0])), null, 'not for a form');
});
test('plain single question: the rows come from the question itself; a row answers at once, «Otra» only opens the field', () => {
  const n = N.fromPending(pend({ options: [opt(0, 'Café'), opt(1, 'Té')], allow_free_text: true }));
  const v = N.optionRows(N.singleItem(n), D());
  assert.deepEqual(v.rows.map(r => r.label), ['Café', 'Té', 'Otra']);
  const closed = N.fromPending(pend({ options: [opt(0, 'Café'), opt(1, 'Té')] }));
  assert.deepEqual(N.optionRows(N.singleItem(closed), D()).rows.map(r => r.label), ['Café', 'Té']);
  assert.deepEqual(N.singleItem(n), { header: '', text: n.text, options: n.options, multiSelect: false, allowFreeText: true });
});

test('questionnaire: one question per step, «i de N», Siguiente gated by the current answer, summary, Enviar', () => {
  const n = N.fromPending(formP());
  let st = N.formStart(n);
  let v = N.formView(n, st);
  assert.deepEqual([v.mode, v.step, v.total, v.label, v.header, v.text], ['step', 0, 3, '1 de 3', 'Framework', '¿Cuál framework?']);
  assert.deepEqual([v.canPrev, v.canNext, v.primary], [false, false, { kind: 'next', label: 'Siguiente', enabled: false }]);
  assert.deepEqual(N.formReduce(n, st, { type: 'next' }), st, 'cannot advance an unanswered step');
  st = N.formReduce(n, st, { type: 'toggle', index: 1 });
  v = N.formView(n, st);
  assert.equal(v.primary.enabled, true);
  st = N.formReduce(n, st, { type: 'next' });
  v = N.formView(n, st);
  assert.deepEqual([v.step, v.label, v.header, v.canPrev], [1, '2 de 3', 'Extras', true]);
  st = N.formReduce(n, st, { type: 'toggle', index: 0 }); st = N.formReduce(n, st, { type: 'toggle', index: 2 });
  st = N.formReduce(n, st, { type: 'other' });
  st = N.formReduce(n, st, { type: 'text', text: 'y prettier' });
  // each step keeps its draft: go back and forth
  st = N.formReduce(n, st, { type: 'prev' });
  assert.deepEqual(N.formView(n, st).draft, D([1]), 'step 1 kept its pick');
  st = N.formReduce(n, st, { type: 'next' });
  assert.deepEqual(N.formView(n, st).draft, D([0, 2], 'y prettier', true), 'step 2 kept its draft');
  st = N.formReduce(n, st, { type: 'next' });
  st = N.formReduce(n, st, { type: 'other' });
  st = N.formReduce(n, st, { type: 'text', text: 'mi-app' });
  v = N.formView(n, st);
  assert.deepEqual([v.step, v.primary.label], [2, 'Siguiente'], 'the last question still says Siguiente: the summary comes next');
  st = N.formReduce(n, st, { type: 'next' });
  v = N.formView(n, st);
  assert.deepEqual([v.mode, v.label, v.primary, v.canPrev], ['review', 'Resumen', { kind: 'send', label: 'Enviar', enabled: true }, true]);
  assert.deepEqual(v.summary, [
    { header: 'Framework', text: '¿Cuál framework?', answer: 'Vue' },
    { header: 'Extras', text: '¿Qué extras?', answer: 'ESLint, Vitest · «y prettier»' },
    { header: 'Nombre', text: '¿Cómo se llama?', answer: '«mi-app»' },
  ]);
  assert.deepEqual(N.formPayload(n, st), { action: 'answer_form', id: n.id, answers: [{ index: 1 }, { indexes: [0, 2], text: 'y prettier' }, { text: 'mi-app' }] });
});
test('questionnaire: Esc / back steps back (summary -> last step -> ... -> first, where it does nothing); nothing is sent until Enviar', () => {
  const n = N.fromPending(formP());
  let st = N.formStart(n);
  assert.deepEqual(N.formReduce(n, st, { type: 'back' }), st, 'at the first step Esc leaves the state alone');
  st = N.formReduce(n, st, { type: 'toggle', index: 0 }); st = N.formReduce(n, st, { type: 'next' });
  st = N.formReduce(n, st, { type: 'toggle', index: 1 }); st = N.formReduce(n, st, { type: 'next' });
  st = N.formReduce(n, st, { type: 'toggle', index: 0 }); st = N.formReduce(n, st, { type: 'next' });
  assert.equal(N.formView(n, st).mode, 'review');
  st = N.formReduce(n, st, { type: 'back' });
  assert.deepEqual([N.formView(n, st).mode, N.formView(n, st).step], ['step', 2]);
  st = N.formReduce(n, st, { type: 'back' });
  assert.equal(N.formView(n, st).step, 1);
  assert.equal(N.formReduce(n, st, { type: 'next' }) !== st, true);
  assert.equal(N.formPayload(n, N.formStart(n)), null, 'an unfinished questionnaire has no payload (all-or-nothing)');
  const partial = N.formReduce(n, N.formReduce(n, N.formStart(n), { type: 'toggle', index: 0 }), { type: 'next' });
  assert.equal(N.formPayload(n, partial), null);
});
test('questionnaire: events that do not apply are ignored; the state is immutable; one-item forms work', () => {
  const n = N.fromPending(formP());
  const st = N.formStart(n);
  const frozen = JSON.stringify(st);
  N.formReduce(n, st, { type: 'toggle', index: 0 });
  assert.equal(JSON.stringify(st), frozen);
  assert.deepEqual(N.formReduce(n, st, { type: 'bogus' }), st);
  assert.deepEqual(N.formReduce(n, st, null), st);
  assert.deepEqual(N.formReduce(n, st, { type: 'prev' }), st);
  const one = N.fromPending(formP({ form: [formP().form[0]] }));
  let o = N.formReduce(one, N.formStart(one), { type: 'toggle', index: 0 });
  o = N.formReduce(one, o, { type: 'next' });
  assert.deepEqual(N.formPayload(one, o), { action: 'answer_form', id: one.id, answers: [{ index: 0 }] });
  assert.equal(N.formView(n, { ...st, review: true }).mode, 'review', 'a review state renders as the summary');
});

test('keyboard: digits pick (the LAST digit is «Otra cosa…»), arrows move, Enter goes next/sends, Esc goes back; never while composing, repeating or synthetic', () => {
  const key = (k, extra = {}) => ({ key: k, isTrusted: true, ctrlKey: false, altKey: false, metaKey: false, isComposing: false, repeat: false, shiftKey: false, ...extra });
  const ctx = (over = {}) => ({ typing: false, optionCount: 3, hasOther: true, review: false, canPrev: true, otherOpen: false, primary: { kind: 'next', enabled: true }, ...over });
  assert.deepEqual(N.keyIntent(key('2'), ctx()), { type: 'toggle', index: 1 });
  assert.deepEqual(N.keyIntent(key('4'), ctx()), { type: 'other' }, 'the digit after the options is «Otra cosa…»');
  assert.equal(N.keyIntent(key('4'), ctx({ hasOther: false })), null, 'no «Otra cosa…» row: no such digit');
  assert.equal(N.keyIntent(key('5'), ctx()), null, 'beyond the rows');
  assert.equal(N.keyIntent(key('2'), ctx({ typing: true })), null, 'digits are text while typing');
  assert.equal(N.keyIntent(key('2'), ctx({ review: true })), null, 'no options on the summary');
  assert.deepEqual(N.keyIntent(key('ArrowDown'), ctx()), { type: 'move', delta: 1 });
  assert.deepEqual(N.keyIntent(key('ArrowUp'), ctx()), { type: 'move', delta: -1 });
  assert.equal(N.keyIntent(key('ArrowDown'), ctx({ typing: true })), null, 'arrows move the caret while typing');
  assert.deepEqual(N.keyIntent(key('Enter'), ctx()), { type: 'next' });
  assert.deepEqual(N.keyIntent(key('Enter'), ctx({ review: true, primary: { kind: 'send', enabled: true } })), { type: 'send' });
  assert.deepEqual(N.keyIntent(key('Enter'), ctx({ primary: { kind: 'done', enabled: true } })), { type: 'done' });
  assert.equal(N.keyIntent(key('Enter'), ctx({ primary: { kind: 'next', enabled: false } })), null, 'a disabled primary does nothing');
  assert.equal(N.keyIntent(key('Enter', { shiftKey: true }), ctx({ typing: true })), null, 'Shift+Enter is a newline');
  assert.deepEqual(N.keyIntent(key('Enter'), ctx({ typing: true })), { type: 'next' }, 'Enter in the textarea advances');
  assert.deepEqual(N.keyIntent(key('Escape'), ctx({ typing: true, otherOpen: true })), { type: 'other' }, 'Esc in the field closes «Otra cosa…» first');
  assert.deepEqual(N.keyIntent(key('Escape'), ctx()), { type: 'back' });
  assert.equal(N.keyIntent(key('Escape'), ctx({ canPrev: false })), null, 'nothing to go back to');
  assert.equal(N.keyIntent(key('Enter', { isTrusted: false }), ctx()), null);
  assert.equal(N.keyIntent(key('Enter', { isComposing: true }), ctx()), null);
  assert.equal(N.keyIntent(key('Enter', { repeat: true }), ctx()), null);
  assert.equal(N.keyIntent(key('Enter', { ctrlKey: true }), ctx()), null);
  assert.equal(N.keyIntent(key(' '), ctx()), null, 'Space belongs to the focused row/checkbox');
});

test('structured wiring: the closed IPC verbs, the card controls, the textarea max and the toast count', () => {
  const html = fs.readFileSync(path.join(frontend, 'index.html'), 'utf8');
  for (const id of ['question-step', 'question-step-header', 'question-summary', 'question-nav', 'question-prev', 'question-primary']) assert.match(html, new RegExp(`id="${id}"`), id);
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /N\.manyPayload\(/); assert.match(src, /N\.formPayload\(/);
  assert.match(src, /N\.formReduce\(/); assert.match(src, /N\.keyIntent\(/);
  assert.match(src, /textEl\.maxLength = /);
  assert.match(src, /N\.optionRows\(/); assert.match(src, /role', 'checkbox'|role = 'checkbox'/);
  assert.match(src, /q-other/); assert.match(src, /ArrowDown|'move'/);
  assert.match(src, /N\.replyIsCurrent\(sent, pushSeq\)/, 'the structured sends use the same stale-reply guard');
  assert.doesNotMatch(src, /innerHTML[^\n]*(label|description|header|\.text)/, 'plain text only');
  const css = fs.readFileSync(path.join(frontend, 'style.css'), 'utf8') + fs.readFileSync(path.join(frontend, 'vendor/coucou/island/island.css'), 'utf8');
  assert.match(css, /#question-nav \{/); assert.match(css, /\.q-box/); assert.match(css, /#question-nav button:focus-visible/);
  assert.match(css, /#question-options \{[^}]*flex-direction: column/, 'the options are a vertical list');
  assert.match(css, /\.q-option \{[^}]*width: 100%/, 'each row is full width');
  assert.doesNotMatch(css, /#question-options \{[^}]*flex-wrap: wrap/, 'no horizontal chips');
  const toast = require(path.join(frontend, 'question-toast.js'));
  const v = toast.toastView({ available: true, pending: formP(), queued_count: 0 }, { now: Date.now() });
  assert.equal(v.title, 'Claude Code pregunta (3 preguntas)');
  assert.equal(toast.toastView({ available: true, pending: multiP(), queued_count: 0 }, { now: Date.now() }).title, 'Claude Code pregunta');
  assert.equal(toast.toastView({ available: true, pending: formP({ form: [formP().form[0]] }), queued_count: 0 }, { now: Date.now() }).title, 'Claude Code pregunta (1 pregunta)');
});

// ---- after a question closes the island returns to its overview height and the window to its fixed 580 (human: «más grande de lo que debería») ----
test('sizeSync: every way a question can end gives the height back; a shown question asks for exactly its layout', () => {
  const S = N.sizeSync;
  // open question: the island is the canvas, and the canvas already fits the fixed 792x580 window (K3-15 T10b)
  assert.deepEqual(S({ question: 'pending', islandH: 460 }), { islandH: 460, windowH: 580 }, 'the canvas card keeps the fixed window');
  assert.deepEqual(S({ question: 'pending', islandH: 600 }), { islandH: 600, windowH: 608 }, 'a taller card asks the window for island + 8');
  assert.deepEqual(S({ question: 'expired', islandH: 460 }), { islandH: 460, windowH: 580 }, 'an expired card is still on screen');
  // every close path: answered, declined, cancelled, terminal won, expired -> the question flag leaves 'pending'
  for (const question of ['', 'outcome', undefined, null]) {
    assert.deepEqual(S({ question, islandH: 460 }), { islandH: 0, windowH: 580 }, String(question));
  }
  assert.deepEqual(S({ question: 'pending', islandH: 0 }), { islandH: 0, windowH: 580 }, 'no measured layout yet: nothing to grow');
  for (const bad of [NaN, -3, undefined]) assert.deepEqual(S({ question: 'pending', islandH: bad }), { islandH: 0, windowH: 580 }, String(bad));
});
test('shrink contract: islandH 0 always reaches the island (even when no size was ever published) and the window ask is made once per change', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  const fit = src.slice(src.indexOf('function fitCard()'), src.indexOf('function growText()'));
  assert.match(fit, /N\.sizeSync\(/, 'one rule decides both sizes');
  assert.doesNotMatch(fit, /if \(sizedKey\) \{ sizedKey = ''; root\.style\.height/, 'the reset no longer depends on a size having been published before');
  assert.match(fit, /publishSize\(closed\.islandH\)/, 'closing always tells the island, even if no size was ever published');
  assert.match(src, /function publishSize[\s\S]*abito:question-size/);
  const isl = fs.readFileSync(path.join(frontend, 'island.js'), 'utf8');
  const handler = isl.slice(isl.indexOf("addEventListener('abito:question-size'"), isl.indexOf("addEventListener('abito:question'"));
  // AVISOS-03 T13 (S9): the handler remembers the measured island height (clamped to the canvas) and redraws; a 0 (closed) lets it go
  assert.match(handler, /questionH = next/, 'the measured island height is stored');
  assert.match(handler, /if \(next !== questionH\) \{ questionH = next; render\(\); \}/, 'a new height redraws the card');
  assert.match(handler, /islandH === 0 \? 0|h > 0 \? [^\n]*: 0/, 'a closed question (0) clears the remembered height');
  // …and the question flag keeps driving the state; closing clears the remembered height too
  const onQ = isl.slice(isl.indexOf("addEventListener('abito:question', event"), isl.indexOf("addEventListener('abito:question', event") + 700);
  assert.match(onQ, /if \(show !== questionShown\) \{ questionShown = show; render\(\); \}/, 'the flag still drives the state');
  assert.match(onQ, /if \(!show\) questionH = 0;/, 'closing the question forgets its measured height');
});
test('closing paths: notify.js re-fits on every state change, outcome timer expiry and local expiry', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /outcomeTimer = setTimeout\(\(\) => render\(\)/, 'the outcome timer re-renders (and so re-fits)');
  assert.match(src, /setInterval\(\(\) => render\(\), 5000\)/, 'local expiry re-renders');
  assert.match(src, /fitCard\(\);\n  \}/, 'render ends in fitCard');
});

// ---- L5 (human): a click on the blobs column during «Recibida» dismisses the outcome early and applies the selection ----------------------
test('outcomeDismissible: only a SHOWING outcome (a word on screen, no pending question) can be dismissed by a blob click; nothing else is touched', () => {
  const D = N.outcomeDismissible;
  assert.equal(D({ question: 'outcome' }), true);
  for (const q of ['pending', 'expired', '', undefined, null]) assert.equal(D({ question: q }), false, `a ${String(q)} question is never dismissed by a blob click`);
  assert.equal(D(null), false);
  assert.equal(D({}), false);
});
test('L5 wiring: notify.js dismisses the outcome on the island\'s request, pills-view asks for it and then applies the selection', () => {
  const nv = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(nv, /abito:outcome-dismiss/, 'notify.js listens for the dismissal request');
  assert.match(nv, /outcomeUntil = 0;[\s\S]{0,200}render\(\)/, 'it ends the outcome now (the same state the timer reaches) and repaints');
  const pv = fs.readFileSync(path.join(frontend, 'pills-view.js'), 'utf8');
  assert.match(pv, /N\.outcomeDismissible|AbitoNotify\.outcomeDismissible/, 'pills-view decides with the shared rule');
  assert.match(pv, /abito:outcome-dismiss/);
  assert.match(pv, /const clickable = \(\) =>/, 'the click gate is one function: on screen OR a dismissible outcome');
});

// ---- AC-08 (K-B2): the SAME card answers the daemon's island-agent/1 asks carried by `chat:state` ------------------------
// `chat:state.asks` is [{id, kind select|confirm|input, title, message, placeholder, options, multiSelect?, answering}] and
// `answered_asks` the ids the daemon accepted. The card maps an ask onto the pending shape it already draws, and answers
// through `chat_action` with the same closed verb frontend/chat-view.js askPayload builds (S1, S4, S5).
const ASK_CONFIRM = { id: 'a-yes', kind: 'confirm', title: '¿Borrar notas.md?', message: 'Se borra notas.md', placeholder: null, options: [], answering: false };
const ASK_SELECT = { id: 'a-sel', kind: 'select', title: '¿Qué rama?', message: null, placeholder: null, options: ['main', 'dev', 'prod'], answering: false };
const ASK_INPUT = { id: 'a-txt', kind: 'input', title: 'Tu nombre', message: null, placeholder: 'tu nombre', options: [], answering: false };
const ASK_MULTI = { id: 'a-multi', kind: 'select', title: '¿Qué extras?', message: null, placeholder: null, options: ['ESLint', 'Tailwind', 'Vitest'], multiSelect: true, answering: false };
const chatState = (asks, extra = {}) => ({ asks, answered_asks: [], turns: [], availability: { state: 'busy', message: 'x' }, ...extra });

test('AC-08 K-B2 chatAskPending: an ask becomes the pending shape this card already draws (confirm = the approval look)', () => {
  const confirm = N.chatAskPending(ASK_CONFIRM, 5000);
  assert.equal(confirm.kind, 'approval');
  assert.equal(confirm.text, '¿Borrar notas.md?');
  assert.deepEqual(confirm.options.map(o => o.label), ['Aprobar', 'Rechazar'], 'the pair the approval look matches BY LABEL');
  assert.deepEqual([confirm.source, confirm.agent, confirm.expires_at, confirm.allow_free_text], ['chat', 'pi', 5000, false]);
  // what the card finally reads: the chat id is enough for a chat-sourced entry, and the mapping survives fromPending
  const n = N.fromPending(confirm);
  assert.deepEqual([n.id, n.kind, n.source, n.agent], ['a-yes', 'approval', 'chat', 'pi']);
  const sel = N.fromPending(N.chatAskPending(ASK_SELECT, 1));
  assert.deepEqual([sel.kind, sel.source, sel.multiSelect, sel.allowFreeText], ['question', 'chat', false, false]);
  assert.deepEqual(sel.options.map(o => [o.index, o.label]), [[0, 'main'], [1, 'dev'], [2, 'prod']]);
  assert.equal(N.fromPending(N.chatAskPending(ASK_MULTI, 1)).multiSelect, true, 'multi_select only when the ask says so');
  const input = N.fromPending(N.chatAskPending(ASK_INPUT, 1));
  assert.deepEqual([input.kind, input.allowFreeText, input.options.length], ['question', true, 0], 'an input ask takes only text');
  // the title is what is shown; the message and then the fallback cover an untitled ask
  assert.equal(N.fromPending(N.chatAskPending({ ...ASK_SELECT, title: '', message: 'Detalle' }, 1)).text, 'Detalle');
  assert.equal(N.fromPending(N.chatAskPending({ ...ASK_SELECT, title: '  ', message: null }, 1)).text, 'Koda necesita tu respuesta');
  // never a card for something unanswerable
  assert.equal(N.chatAskPending({ ...ASK_SELECT, id: 'a sel' }, 1), null, 'the daemon SAFE_ID grammar');
  assert.equal(N.chatAskPending({ ...ASK_SELECT, kind: 'editor' }, 1), null, 'a kind this card cannot answer');
  assert.equal(N.chatAskPending({ ...ASK_SELECT, options: [] }, 1), null, 'a select with nothing to choose');
  assert.equal(N.chatAskPending({ ...ASK_SELECT, options: ['ok', 7, null] }, 1).options.length, 1, 'a non-label is dropped, never renamed');
  assert.equal(N.chatAskPending(null, 1), null);
});

test('AC-08 K-B2 options: QP/1 stays capped at 4; a chat select carries up to 50 and never drops a shown option', () => {
  assert.equal(N.fromPending(pending({ options: Array.from({ length: 6 }, (_, i) => ({ index: i, label: `o${i}`, description: '' })) })).options.length, 4, 'QP/1: MAX_OPTIONS');
  const many = Array.from({ length: 60 }, (_, i) => `opción ${i}`);
  const n = N.fromPending(N.chatAskPending({ id: 'a-big', kind: 'select', title: 't', options: many }, 1));
  assert.equal(n.options.length, N.CHAT_MAX_OPTIONS);
  assert.equal(N.CHAT_MAX_OPTIONS, 50);
  assert.deepEqual(n.options.slice(0, 3).map(o => o.label), ['opción 0', 'opción 1', 'opción 2']);
  assert.equal(n.options.at(-1).label, 'opción 49', 'the shown list is the whole list: no option disappears');
  assert.equal(N.CHAT_MAX_PICKS, 8);
});

test('AC-08 K-B2 channel: the 120 s sentinel is fixed the first time an ask is seen, and an identical state re-fires nothing', () => {
  const ch = N.createChatChannel();
  const a = ch.view(chatState([ASK_SELECT]), 1000);
  assert.equal(a.pending.expires_at, 1000 + N.CHAT_ASK_MS, 'the daemon closes the ask at 120 s: the card shows that same deadline');
  assert.equal(N.CHAT_ASK_MS, 120000);
  const b = ch.view(chatState([ASK_SELECT], { turns: [{ turn_id: 't-9' }] }), 5000);
  assert.equal(b, a, 'the same state is the SAME object (no repeat cue, no reveal, no restarted outcome)');
  assert.equal(b.pending.expires_at, a.pending.expires_at, 'the sentinel never moves while the ask is open');
  assert.equal(ch.view(chatState([ASK_CONFIRM]), 9000).pending.expires_at, 9000 + N.CHAT_ASK_MS, 'a new ask gets its own');
});

test('AC-08 K-B2 channel: an ask that left withdraws the card; one the daemon answered shows «Recibida»', () => {
  const closed = N.createChatChannel();
  closed.view(chatState([ASK_SELECT]), 1000);
  const gone = closed.view(chatState([]), 2000);
  assert.equal(gone.pending, null, 'answered in another surface, expired or closed: the card goes away (S4)');
  assert.equal(gone.notice, null, 'no word for a question this card never answered nor the daemon called answered');
  const answered = N.createChatChannel();
  answered.view(chatState([ASK_SELECT]), 1000);
  const done = answered.view(chatState([], { answered_asks: ['a-sel'] }), 2000);
  assert.equal(done.notice, 'answered');
  assert.equal(N.phase(done, { now: 2000 }).outcome.word, 'Recibida', 'the outcome the card shows');
  // a fresh ask after the outcome clears it
  assert.equal(answered.view(chatState([ASK_CONFIRM]), 3000).notice, null);
  // another client's answer leaves this card unanswerable, never merely «gone»
  const theirs = N.createChatChannel();
  theirs.view(chatState([ASK_CONFIRM]), 1000);
  assert.equal(theirs.view(chatState([], { answered_asks: ['a-confirm-otro'] }), 2000).notice, null);
});

test('AC-08 K-B2 chatReply: the ONE closed chat_action verb the chat card also sends — labels exactly as shown', () => {
  const confirm = N.fromPending(N.chatAskPending(ASK_CONFIRM, 1));
  assert.deepEqual(N.chatReply(confirm, { index: 0 }), { action: 'answer', ask_id: 'a-yes', confirmed: true });
  assert.deepEqual(N.chatReply(confirm, { index: 1 }), { action: 'answer', ask_id: 'a-yes', confirmed: false });
  assert.equal(N.chatReply(confirm, { index: 2 }), null, 'a confirm has two answers, never a third');
  const sel = N.fromPending(N.chatAskPending(ASK_SELECT, 1));
  assert.deepEqual(N.chatReply(sel, { index: 1 }), { action: 'answer', ask_id: 'a-sel', value: 'dev' }, 'the SHOWN label, never the index');
  assert.equal(N.chatReply(sel, { index: 9 }), null, 'never a label the ask did not show');
  assert.deepEqual(N.chatReply(sel, { cancelled: true }), { action: 'answer', ask_id: 'a-sel', cancelled: true });
  const multi = N.fromPending(N.chatAskPending(ASK_MULTI, 1));
  assert.deepEqual(N.chatReply(multi, { picks: ['Tailwind', 'ESLint', 'Tailwind'] }), { action: 'answer', ask_id: 'a-multi', picks: ['Tailwind', 'ESLint'] }, 'shown labels, once each');
  assert.equal(N.chatReply(multi, { picks: ['No existe'] }), null, 'a label the ask never showed is never sent');
  assert.equal(N.chatReply(multi, { picks: [] }), null, 'a pick set is 1..8');
  const wide = N.fromPending(N.chatAskPending({ id: 'a-10', kind: 'select', title: 't', multiSelect: true, options: Array.from({ length: 10 }, (_, i) => `o${i}`) }, 1));
  assert.equal(N.chatReply(wide, { picks: Array.from({ length: 9 }, (_, i) => `o${i}`) }), null, 'at most 8 distinct shown labels');
  assert.equal(N.chatReply(wide, { picks: Array.from({ length: 8 }, (_, i) => `o${i}`) }).picks.length, 8, 'eight is allowed');
  const input = N.fromPending(N.chatAskPending(ASK_INPUT, 1));
  assert.deepEqual(N.chatReply(input, { text: 'mi nombre' }), { action: 'answer', ask_id: 'a-txt', value: 'mi nombre' }, 'typed text, verbatim');
  assert.equal(N.chatReply(input, { text: '   ' }), null, 'blank is not an answer');
  assert.equal(N.chatReply(N.fromPending(pending()), { index: 0 }), null, 'a QP/1 question never answers through chat_action');
  assert.equal(N.chatReply(confirm, null), null);
  // the draft's picks are read in the order the card shows them
  assert.deepEqual(N.pickedLabels(multi, { picked: [2, 0], text: '', other: false }), ['ESLint', 'Vitest']);
  assert.deepEqual(N.pickedLabels(sel, { picked: [7], text: '', other: false }), []);
});

test('AC-08 K-D bound: a chat input answer takes up to 8192 UTF-16 units (an emoji is two), counted like the daemon', () => {
  const n = N.fromPending(N.chatAskPending(ASK_INPUT, 1));
  assert.equal(n.source, 'chat');
  assert.equal(N.CHAT_ANSWER_UNITS, 8192, 'chat.rs ANSWER_MAX_UNITS / chatclient MAX_ANSWER_CHARS');
  assert.equal(N.CHAT_ANSWER_TOO_LONG, 'La respuesta es demasiado larga (máx. 8192 caracteres).');
  const atLimit = 'ñ'.repeat(8192);
  assert.deepEqual(N.chatReply(n, { text: atLimit }), { action: 'answer', ask_id: 'a-txt', value: atLimit }, 'exactly 8192 units is an answer');
  const emoji = '😀'.repeat(4096); // 4096 × 2 UTF-16 units
  assert.equal(emoji.length, 8192);
  assert.deepEqual(N.chatReply(n, { text: emoji }), { action: 'answer', ask_id: 'a-txt', value: emoji }, 'an emoji is two units, never one');
  for (const over of [`${atLimit}x`, `${emoji}x`, 'a'.repeat(8193)]) {
    assert.equal(over.length, 8193);
    assert.equal(N.chatReply(n, { text: over }), null, 'over the bound nothing travels');
    assert.equal(N.chatReplyProblem(n, { text: over }), N.CHAT_ANSWER_TOO_LONG, 'and it says why, never a silent no-op');
  }
  // the QP/1 free-text bound (2000/4000) does not apply to the chat lane at all
  assert.ok(N.chatReply(n, { text: 'a'.repeat(5000) }), '5000 units travel: it is the chat lane');
  assert.equal(N.chatReplyProblem(n, { text: 'hola' }), '');
  assert.equal(N.chatReplyProblem(N.fromPending(N.chatAskPending(ASK_SELECT, 1)), { index: 0 }), '', 'a length problem only');
  assert.equal(N.chatReplyProblem(N.fromPending(N.chatAskPending(ASK_MULTI, 1)), { picks: ['Tailwind'] }), '', 'a pick set has no text bound here');
  assert.equal(N.chatReplyProblem(n, { text: '   ' }), '', 'blank is not a length problem');
});

test('AC-08 K-B2 gate: SAFE_ID is admitted only for a chat-sourced entry; every QP/1 gate keeps its UUID strictness', () => {
  assert.equal(N.fromPending(pending({ id: 'a-sel' })), null, 'QP/1: a daemon ask id is still not a UUID');
  assert.equal(N.fromPending({ ...pending({ id: 'a-sel' }), source: 'chat' }).id, 'a-sel');
  for (const bad of ['a sel', 'a<script>', 'x'.repeat(129), '', 'a\nb', 7]) {
    assert.equal(N.fromPending({ ...pending({ id: bad }), source: 'chat' }), null, JSON.stringify(bad));
  }
  // the transport-notice opener keeps its own gate: only a chat-sourced notice may carry a SAFE_ID
  assert.equal(N.openPayload({ isTrusted: true }, { id: 'a-sel' }, 'finished'), null);
  assert.deepEqual(N.openPayload({ isTrusted: true }, { id: 'a-sel', source: 'chat' }, 'finished'), { id: 'a-sel', kind: 'finished' });
  assert.equal(N.openPayload({ isTrusted: true }, { id: 'a sel', source: 'chat' }, 'question'), null);
});

test('AC-08 K-B2 multiselect cap: a chat pick set of more than 8 is refused on the card, never truncated', () => {
  const n = N.fromPending(N.chatAskPending({ id: 'a-10', kind: 'select', title: 't', multiSelect: true, options: Array.from({ length: 10 }, (_, i) => `o${i}`) }, 1));
  const ok = { picked: [0, 1], text: '', other: false };
  assert.equal(N.multiView(n, ok).canDone, true);
  const nine = { picked: [0, 1, 2, 3, 4, 5, 6, 7, 8], text: '', other: false };
  assert.deepEqual(N.multiView(n, nine), { label: 'Hecho (9)', canDone: false, reason: 'Hasta 8' });
  assert.equal(N.chatReply(n, { picks: N.pickedLabels(n, nine) }), null, 'the refused draft has no verb at all');
  // Pi\'s own structured questions keep their rule
  assert.equal(N.multiView(N.fromPending(multiP()), { picked: [0, 1, 2], text: '', other: false }).canDone, true);
});

test('BEHAVIOUR K-D: a chat input answer travels up to the daemon bound, and over it the card says why (never a silent no-op)', async () => {
  const open = async () => {
    const h = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
    await settle(); await settle(); h.pastGuard();
    h.push('chat:state', chatState([ASK_INPUT]));
    await settle(); h.pastGuard();
    return h;
  };
  // the island field itself accepts the daemon's bound, never the QP/1 2000-character one
  const ok = await open();
  assert.equal(ok.nodes['question-text'].maxLength, N.CHAT_ANSWER_UNITS, 'the field stops at 8192 units, like the daemon');
  // 1) inside the bound: it travels (the QP/1 2000-character travel bound used to swallow it silently)
  ok.nodes['question-text'].value = 'a'.repeat(3000);
  ok.fire(ok.nodes['question-freeform'], 'submit');
  await settle(); await settle();
  const sent = ok.chatCalls();
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.deepEqual([sent[0].action, sent[0].ask_id, sent[0].value.length], ['answer', 'a-txt', 3000]);
  // 2) over 8192 UTF-16 units: nothing leaves the page and the sentence is announced
  const over = await open();
  over.nodes['question-text'].value = `${'😀'.repeat(4096)}x`; // 8193 UTF-16 units
  assert.equal(over.nodes['question-text'].value.length, 8193);
  over.fire(over.nodes['question-freeform'], 'submit');
  await settle(); await settle();
  assert.deepEqual(over.chatCalls(), [], 'the over-limit answer is never sent');
  assert.equal(over.nodes['question-live'].textContent, N.CHAT_ANSWER_TOO_LONG, 'and the human is told why in Spanish');
});

// ---- BEHAVIOUR: the real notify.js answers the daemon's asks through chat_action ----------------------------------------
const askRows = h => h.nodes['question-options'].children.filter(b => b.dataset && b.dataset.kind === 'option');
const askPrimary = h => h.nodes['question-primary'];

test('BEHAVIOUR K-B2: a confirm ask wears the approval look and answers chat_action once with the boolean', async () => {
  const h = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); h.pastGuard();
  h.push('chat:state', chatState([ASK_CONFIRM]));
  await settle(); h.pastGuard();
  assert.equal(h.nodes.capsule.dataset.question, 'pending', 'the card is on screen');
  assert.equal(h.nodes.question.dataset.look, 'approval');
  const buttons = h.nodes['question-approval-actions'].children;
  assert.deepEqual(buttons.map(b => b.dataset.index), ['1', '0'], 'Rechazar N | Aprobar Y: the approval look');
  const labelOf = b => b.children.map(c => c.textContent).join(' ');
  assert.deepEqual(buttons.map(labelOf), ['Rechazar N', 'Aprobar Y'], 'the look\'s own labels and keys, never a chat word');
  h.click(buttons.find(b => b.dataset.index === '0'));
  h.click(buttons.find(b => b.dataset.index === '0')); // a double click sends nothing more
  await settle(); await settle();
  assert.deepEqual(h.chatCalls(), [{ action: 'answer', ask_id: 'a-yes', confirmed: true }], 'one closed chat_action verb');
  // the daemon accepted it and the ask leaves the list: «Recibida», nothing else sent
  h.push('chat:state', chatState([], { answered_asks: ['a-yes'] }));
  await settle();
  assert.equal(h.nodes['question-state-word'].textContent, 'Recibida');
  assert.equal(h.chatCalls().length, 1, 'a second answer never leaves the page');
});

test('BEHAVIOUR K-B2: a select answers with the SHOWN label through chat_action; «Omitir» cancels', async () => {
  const h = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); h.pastGuard();
  h.push('chat:state', chatState([ASK_SELECT]));
  await settle(); h.pastGuard();
  const rows = askRows(h);
  assert.deepEqual(rows.map(b => b.title), ['main', 'dev', 'prod'], 'every shown option is a row, in the daemon\'s order');
  h.click(rows[1]);
  await settle(); await settle();
  assert.deepEqual(h.chatCalls(), [{ action: 'answer', ask_id: 'a-sel', value: 'dev' }]);
  // a fresh island: «Omitir» is the daemon's cancelled
  const q = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); q.pastGuard();
  q.push('chat:state', chatState([ASK_SELECT]));
  await settle(); q.pastGuard();
  q.click(q.nodes['question-skip']);
  await settle(); await settle();
  assert.deepEqual(q.chatCalls(), [{ action: 'answer', ask_id: 'a-sel', cancelled: true }]);
});

test('BEHAVIOUR K-B2: a multiSelect ask sends the picked labels as picks; a 9th pick is refused on the card', async () => {
  const h = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); h.pastGuard();
  h.push('chat:state', chatState([ASK_MULTI]));
  await settle(); h.pastGuard();
  const rows = () => askRows(h);
  h.click(rows()[2]); h.click(rows()[0]); // Vitest, then ESLint
  await settle(); h.pastGuard();
  assert.equal(askPrimary(h).textContent, 'Hecho (2)');
  assert.equal(askPrimary(h).dataset.kind, 'done');
  h.click(askPrimary(h));
  await settle(); await settle();
  assert.deepEqual(h.chatCalls(), [{ action: 'answer', ask_id: 'a-multi', picks: ['ESLint', 'Vitest'] }], 'the SHOWN labels, in the card\'s order');
  // a ninth pick is refused ON THE CARD (never truncated to eight and sent): the daemon takes 1..8 distinct labels
  const wide = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); wide.pastGuard();
  wide.push('chat:state', chatState([{ ...ASK_MULTI, id: 'a-10', options: Array.from({ length: 10 }, (_, i) => `o${i}`) }]));
  await settle(); wide.pastGuard();
  for (let i = 0; i < 9; i += 1) { wide.click(askRows(wide)[i]); await settle(); wide.pastGuard(); }
  assert.equal(askPrimary(wide).textContent, 'Hecho (9)');
  assert.equal(askPrimary(wide).disabled, true, 'nine picks: «Hecho» is not pressable');
  assert.equal(wide.nodes['question-reason'].textContent, 'Hasta 8', 'the card says why, in words');
  wide.click(askPrimary(wide));
  await settle(); await settle();
  assert.deepEqual(wide.chatCalls(), [], 'nothing was sent');
});

test('BEHAVIOUR K-B2: an input ask shows the field at once and sends the typed text as value, with no QP/1 byte budget', async () => {
  const h = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); h.pastGuard();
  h.push('chat:state', chatState([ASK_INPUT]));
  await settle(); h.pastGuard();
  assert.equal(h.nodes['question-freeform'].hidden, false, 'the field is there without opening «Otra cosa…»');
  h.nodes['question-text'].value = 'mi nombre';
  h.nodes['question-text'].maxLength = 2000;
  h.fire(h.nodes['question-freeform'], 'submit');
  await settle(); await settle();
  assert.deepEqual(h.chatCalls(), [{ action: 'answer', ask_id: 'a-txt', value: 'mi nombre' }], 'the user\'s own words, untouched');
  assert.equal(h.calls.some(c => c && c.action === 'budget'), false, 'an island-agent ask has no QP/1 byte budget to ask for');
});

test('BEHAVIOUR K-B2: an ask that closes elsewhere withdraws the card; nothing is sent and no word is invented', async () => {
  const h = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); h.pastGuard();
  h.push('chat:state', chatState([ASK_SELECT]));
  await settle(); h.pastGuard();
  assert.equal(askRows(h).length, 3);
  h.push('chat:state', chatState([]));
  await settle();
  assert.equal(h.nodes.capsule.dataset.question, '', 'the card is withdrawn (S4)');
  assert.equal(h.nodes['question-options'].children.length, 0);
  assert.equal(h.nodes['question-state'].hidden, true, 'no «Recibida» for a question the daemon never called answered');
  assert.deepEqual(h.chatCalls(), []);
});

test('BEHAVIOUR K-B2: a refused answer shows as refused and changes nothing else; the card waits for the daemon', async () => {
  const refused = { code: 'ask_closed', message: 'Esa pregunta ya no está abierta.' };
  const h = harness({ phase: 'expanded', view: 'overview' }, { question: snap(null) });
  await settle(); await settle(); h.pastGuard();
  h.push('chat:state', chatState([ASK_CONFIRM]));
  await settle(); h.pastGuard();
  h.respond((cmd, p) => (cmd === 'chat_action' && p.action === 'answer' ? Promise.reject(refused) : null));
  const approve = h.nodes['question-approval-actions'].children.find(b => b.dataset.index === '0');
  h.click(approve);
  await settle(); await settle(); await settle();
  assert.equal(h.nodes['question-live'].textContent, 'Esa pregunta ya no está abierta.', 'the refusal is announced');
  assert.equal(h.nodes['question-state-word'].textContent, 'Rechazada', 'and shown, without pretending it was answered');
  assert.equal(h.nodes.capsule.dataset.question, 'pending', 'nothing else changed: the daemon closes it');
  assert.equal(h.chatCalls().length, 1);
  // the daemon then closes the ask: the card leaves without inventing an outcome
  h.push('chat:state', chatState([]));
  await settle();
  assert.equal(h.nodes.capsule.dataset.question, '');
  assert.equal(h.chatCalls().length, 1, 'a refusal never retries by itself');
});

test('BEHAVIOUR K-B2: when both lanes carry a request the QP/1 question stays head and the chat ask waits its turn', async () => {
  const h = harness({ phase: 'expanded', view: 'overview' }); // the boot view: one live Pi question
  await settle(); await settle(); h.pastGuard();
  assert.equal(h.nodes['question-body'].textContent, '¿Qué rama uso?');
  h.push('chat:state', chatState([ASK_SELECT]));
  await settle(); h.pastGuard();
  assert.equal(h.nodes['question-body'].textContent, '¿Qué rama uso?', 'the QP/1 question keeps the head, unchanged');
  assert.deepEqual(h.chatCalls(), [], 'nothing of the chat ask was answered');
  // the Pi question resolves (the old lane, unchanged) and the chat ask becomes the head
  h.push('question:state', snap(null, { notice: 'answered' }));
  await settle(); h.pastGuard();
  assert.equal(askRows(h).length, 3, 'the chat ask is on screen now');
  assert.equal(h.nodes.question.dataset.look, '');
});

test('AC-08 K-B2 wiring: notify.js listens to chat:state next to question:state and only answers chat asks through chat_action', () => {
  const src = fs.readFileSync(path.join(frontend, 'notify.js'), 'utf8');
  assert.match(src, /listen\('chat:state'/, 'the island-agent lane is a second source of the same card');
  assert.match(src, /invoke\('chat_action'/, 'the answer goes through the daemon chat lane');
  assert.match(src, /function headSnap|const headSnap/, 'one head: the QP/1 question stays first while it is pending');
  assert.match(src, /N\.chatReply\(/, 'the verb is the shared pure mapper, never built in the page');
  assert.match(src, /N\.createChatChannel\(/, 'the 120 s sentinel and the outcome live in the pure channel');
  assert.doesNotMatch(src, /innerHTML[^\n]*(title|message|label|options)/, 'ask text stays plain text');
});

// ONE summary for the whole file, after every async behaviour check has settled (a failure fails the run).
Promise.all(pendingTests).then(() => console.log(`notify-view-check: ${passed} passed`), e => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
