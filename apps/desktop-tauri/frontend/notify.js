'use strict';
/* N6 — the notification surface (Pi question with 1..N reply options).
   - Talks to Rust ONLY through `question_action` with the closed set
     view / answer{id,index} / text{id,text} / decline{id} / budget{id,text}.
     It never names a route, a wire token, a scope or a session, and sends no
     label back: the host maps the index to the emitted option.
   - Only a TRUSTED human gesture (event.isTrusted === true) on this view's own
     controls or the digits 1..N answers. No timer, rule or model output ever
     does. Escape only leaves the free-text field; it never declines.
   - Plain text only (textContent). Nothing is persisted in the page.
   - Sound cues are pure ids (N.soundFor): a new question asks for snd.question,
     a new permission for snd.approval (K2-07). They reach the sound engine
     through the page's cue event (see sound-wiring.js); the engine and the human's «Sonido»
     preference decide whether anything plays.
   - #266: a NEW question is a reveal event dispatched through `abito:question`
     (the gate is the pure N.createRevealGate); a boot replay of the same
     pending is history and never reveals. Revealing opens the island — it is
     never an answer and never touches the trusted-input rules above. */
(() => {
  const N = window.AbitoNotify;
  const ICONS = window.AbitoIcons;
  const $ = id => document.getElementById(id);
  const root = $('question');
  const capsule = $('capsule');
  if (!N || !root || !ICONS) return;
  const invoke = (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke)
    || (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) || null;
  const listen = (window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen) || null;
  const action = payload => (invoke ? invoke('question_action', { payload }) : Promise.reject(new Error('no ipc')));
  // AC-08 (K-B2): the island-agent/1 asks travel on the daemon CHAT lane and are answered through `chat_action` — the same closed
  // verb the chat card sends (`{action:'answer', ask_id, value|confirmed|cancelled|picks}`). `chat_action` admits the main window
  // (the island) and the window gate lives in Rust, never here.
  const chatAction = payload => (invoke ? invoke('chat_action', { payload }) : Promise.reject(new Error('no ipc')));
  const icon = name => ICONS.svg(name);
  // Icons are DOM NODES parsed from the CLOSED own registry's literal markup (never data), like island.js: no markup sink in this file.
  const svgParser = typeof DOMParser === 'function' ? new DOMParser() : null;
  function putIcon(host, name) {
    if (!host) return;
    const markup = icon(name);
    const parsed = svgParser && markup ? svgParser.parseFromString(markup, 'image/svg+xml').documentElement : null;
    const nodes = parsed && parsed.nodeName === 'svg' ? [document.importNode(parsed, true)] : [];
    if (typeof host.replaceChildren === 'function') host.replaceChildren(...nodes); else host.textContent = '';
  }
  for (const el of root.querySelectorAll('[data-icon]')) putIcon(el, el.dataset.icon);

  const body = $('question-body');
  const optionsEl = $('question-options');
  const freeform = $('question-freeform');
  const textEl = $('question-text');
  const wordEl = $('question-word');
  const sendEl = $('question-send');
  const skipEl = $('question-skip');
  const live = $('question-live');
  const expiryEl = $('question-expiry');
  const stateEl = $('question-state');
  const askerName = $('question-asker-name');
  const queueEl = $('question-queue');
  const stepEl = $('question-step'), stepHeader = $('question-step-header'), summaryEl = $('question-summary');
  const navEl = $('question-nav'), prevEl = $('question-prev'), primaryEl = $('question-primary');
  // S5 (K3-15 T3b): the CLI that asks (its own closed glyph, in the agent's colour) and the way to its terminal.
  const cliEl = $('question-cli'), terminalEl = $('question-terminal');
  // structured answers: the wizard state for a questionnaire, the draft for a multi-select (both die with the question)
  let wizard = null, multiDraft = N.newDraft();

  let expiryTimer = null;
  function syncExpiryTimer() {
    const pending = snapshot && N.fromPending(snapshot.pending);
    const active = pending && Date.now() < pending.expiresAt;
    if (active && expiryTimer === null) expiryTimer = setInterval(() => render(), 5000);
    else if (!active && expiryTimer !== null) { clearInterval(expiryTimer); expiryTimer = null; }
  }
  // AC-08 (K-B2): TWO sources, ONE card. `question:state` (the QP/1 lane, K-C removes it later) and `chat:state` (the daemon's
  // island-agent/1 asks). `snapshot` is always the HEAD the card draws; the two lanes are kept and the head is recomputed.
  let snapshot = null;
  let questionSnap = null; // the QP/1 lane, byte for byte the one it always was
  let chatSnap = null;     // the island-agent lane, mapped by the pure channel below
  const chatChannel = N.createChatChannel ? N.createChatChannel() : null;
  // K3-11 «Koda se minimiza sola si no queda nada pendiente»: a QP/1 question and the island-agent asks are different lanes in
  // the host, but the human only cares about «¿queda algo por responder?». The merged fact of both is published here (the ONE
  // place they meet) so the island can fold back after the LAST answer and never while the other lane still waits. The approval
  // card is not read here: it is the host's own protected fact, and `auto_close_verdict` refuses the fold while it is live.
  const laneLive = s => !!s && s.available !== false && !!N.fromPending(s.pending);
  let mergedPending = null; // null until the first render: the boot state is not a transition
  // K3-11/H6: the host clears the head and sets `notice = sent` in ONE locked section (src/transport.rs:137 commit_delivery,
  // :142 notice = Sent) and only publishes `notice = answered` AFTER the producer's round trip (:1135-1145 Inbound::Resolved).
  // The merged boolean therefore stops moving on «Enviada», so the confirmation — the only fact that asks for a fold — needs an
  // edge of its own. That edge cannot be the head: an «answered» notice names NO answer (src/transport_view.rs:12-16, the
  // `notice` field :52 is a bare word), and two answers can be in flight at once. What the snapshot DOES say is what is still in
  // flight (`deliveries`, transport_view.rs:50): human_with pushes one (transport.rs:139-144) and Inbound::Resolved removes
  // exactly one (:1135-1145). So a confirmation is settled — authoritative — only when nothing waits AND nothing is in flight,
  // and an earlier answer's «answered» can never own the fold while a later answer is still unconfirmed. `sawLive` keeps a boot
  // replay of an old notice as history, `confirmedPublished` keeps one settled «answered» from republishing on re-renders.
  let sawLive = false;
  let confirmedPublished = false;
  function publishPending(view) {
    const pending = laneLive(questionSnap) || laneLive(chatSnap);
    const inFlight = [questionSnap, chatSnap].reduce((n, s) => n + (s && Array.isArray(s.deliveries) ? s.deliveries.length : 0), 0);
    const settled = !pending && inFlight === 0;
    if (pending) sawLive = true; // a card really waited while this page was up
    if (!settled) confirmedPublished = false; // work again (waiting or unconfirmed): the next settled «answered» is a NEW one
    const confirmed = settled && !!view && !!view.outcome && view.outcome.outcome === 'answered';
    if (pending === mergedPending) {
      // The pending flag did not move. The ONE fact still missing is the confirmation of the LAST answer that already cleared it:
      // «Enviada» published a cancellation and «Recibida» asks for the fold once nothing is left in flight.
      if (!confirmed || !sawLive || confirmedPublished) return;
      confirmedPublished = true;
      document.dispatchEvent(new CustomEvent('abito:asks-pending', { detail: { pending: false, foldAfterMs: OUTCOME_MS } }));
      return;
    }
    const boot = mergedPending === null;
    mergedPending = pending;
    if (boot) return; // nothing happened yet: a boot replay never asks for a fold
    // R1-001 (review-21f2add37040174f): only a CONFIRMED answer — «Recibida», with nothing left in flight — asks for the fold, with
    // the confirmation's own 3 s. An expiry, a cancel, an agent closing its question or a problem outcome leaves an idle
    // notice-opened island to the inactivity fold it already has.
    const asks = confirmed && sawLive;
    confirmedPublished = asks; // a host that confirms without an intermediate «sent» render publishes it HERE
    document.dispatchEvent(new CustomEvent('abito:asks-pending', {
      detail: { pending, foldAfterMs: asks ? OUTCOME_MS : null },
    }));
  }
  // an ask answered from this card sends ONCE: the id is marked before the write and a second gesture sends nothing
  const MAX_CHAT_SENT = 32;
  const chatSent = new Set();
  let refused = null; // the ask whose answer the daemon refused (ask_closed / ask_answered): shown, and nothing else changes
  let previous = null;
  let inFlight = false;
  let budget = null;
  let budgetSeq = 0;
  let renderedId = null;
  // K2-08 S4: a key or click answers only the request that was RENDERED. When the head changes (answered, expired, replaced) input
  // is ignored for HEAD_GUARD_MS, so a Y pressed as A resolves can never approve B, which appears under the same keys and buttons.
  // The guard is ARMED whenever a head first becomes visible: a swap, the first head after an empty state, and every time a head comes
  // (back) on screen. A monotonic clock (performance.now) so a wall-clock jump never shortens or skips it.
  const HEAD_GUARD_MS = 500;
  const tick = () => (typeof performance !== 'undefined' && performance && typeof performance.now === 'function' ? performance.now() : Date.now());
  let headChangedAt = -Infinity, visibleId = null;
  const inHeadGuard = () => tick() - headChangedAt < HEAD_GUARD_MS;
  // Focus rules (S4/S5): a request never takes the focus out of a field the human is typing in outside the take-over, and keys answer
  // the card (approvals, and plain/multi-select/form/free-text via cardKey) only when the focus is inside #question or on the page
  // itself; a key aimed at any other control outside the card (editable or not) is left to that control, its default untouched.
  const editable = e => !!e && (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName || '') || e.isContentEditable === true);
  const inCard = e => !!e && typeof root.contains === 'function' && root.contains(e);
  const focusFree = e => !e || e === document.body || e === document.documentElement;
  const keysReachCard = () => { const at = document.activeElement; return focusFree(at) || inCard(at); };
  let answered = null; // { id, role } of the last answer sent, for «Permitido. Siguiente: …» (S6)
  const limiter = N.createCueLimiter();
  const revealGate = N.createRevealGate ? N.createRevealGate() : null;

  const say = text => { if (text) { live.textContent = ''; requestAnimationFrame(() => { live.textContent = text; }); } };
  const el = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text) n.textContent = text; return n; };

  // ---- S5 (K3-15 T3b): the asking CLI, and «Ver en la terminal» -------------------------------------------------------------------
  // The glyph comes from island-header.js's closed registry (ICON_NAMES: cliClaude / cliCodex / cliPi), so nothing here is drawn
  // from data. An unknown agent — or a page without that registry, or a DOM without SVG — paints NO glyph instead of a generic one.
  const SVGNS = 'http://www.w3.org/2000/svg';
  function paintCli(agent) {
    if (!cliEl) return;
    const chip = $('question-asker');
    const H = window.AbitoIslandHeader;
    const name = H && typeof H.cliIconFor === 'function' ? H.cliIconFor(agent) : null;
    const glyph = name && H.CLI_PATHS ? H.CLI_PATHS[name] : null;
    if (chip) chip.dataset.cli = glyph ? 'on' : 'off'; // the chip's own dot steps aside for the CLI mark
    if (!glyph || typeof document.createElementNS !== 'function' || typeof cliEl.replaceChildren !== 'function') {
      // R3-001: an agent this app does not draw clears the slot (mark AND its data-agent), so the PREVIOUS asker's glyph never
      // stays beside a new one. `hidden` alone is not enough: the slot's own `display` is author CSS, so island-nusa.css pins
      // `#question-cli[hidden] { display: none }` too.
      if (typeof cliEl.replaceChildren === 'function') cliEl.replaceChildren();
      else cliEl.textContent = '';
      cliEl.dataset.agent = '';
      cliEl.hidden = true; return;
    }
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '14'); svg.setAttribute('height', '14'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVGNS, 'path');
    path.setAttribute('d', glyph); path.setAttribute('fill', 'none'); path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', String((H.STROKE && H.STROKE[name]) || 1.6));
    path.setAttribute('stroke-linecap', 'round'); path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    cliEl.replaceChildren(svg);
    cliEl.dataset.agent = typeof agent === 'string' ? agent : '';
    cliEl.hidden = false;
  }
  // The finished notice card's own closed host verb and payload shape (island.js `focus_host {target, origin, id}`), with the
  // host's `pending` origin for a question: no new command, no new capability. The request is the view-model's, so an ask with no
  // terminal origin (the chat lane) gets no request and therefore no button.
  function paintTerminal(n, enabled) {
    if (!terminalEl) return;
    const req = n ? N.terminalRequest(n) : null;
    terminalEl.hidden = !req;
    terminalEl.disabled = !req || !enabled;
    // AVISOS-03 T7: for Gentle Shell the same closed host verb opens the PROJECT FOLDER, and the text says so.
    const folder = !!req && req.target === (N.GENTLE_SHELL || 'gentle-shell');
    terminalEl.textContent = folder ? (N.FOLDER_LABEL || 'Abrir carpeta del proyecto') : 'Ver en la terminal';
    terminalEl.setAttribute('aria-label', folder ? (N.FOLDER_ARIA || 'Abrir la carpeta del proyecto en Gentle Shell') : terminalEl.textContent);
  }
  if (terminalEl) terminalEl.addEventListener('click', event => {
    if (event.isTrusted !== true || !invoke) return;
    const n = snapshot && N.fromPending(snapshot.pending);
    const req = n && n.id === renderedId ? N.terminalRequest(n) : null;
    if (!req) return;
    invoke('focus_host', { payload: req }).then(() => {}, error => say((error && error.message) || 'No se pudo abrir la terminal.'));
  });

  // D1 (human ruling): a finished question outcome is a CONFIRMATION, not a state. It shows for
  // OUTCOME_MS (3 s; 4 s for the problem outcomes the host marks persistent) and then the island
  // returns to its previous view by itself. The host keeps `notice` in its snapshot; only a NEW
  // outcome (a question that was pending is gone, or the notice word changed) restarts the clock.
  const OUTCOME_MS = 3000, OUTCOME_PROBLEM_MS = 4000;
  let outcomeKey = null, outcomeUntil = 0, outcomeTimer = 0, outcomeAgent = ''; // HU-075: who asked the question that just went away («<Agente> sigue con tu respuesta»)
  function trackOutcome(prev, next) {
    const view = N.phase(next, { inFlight: false, now: Date.now() });
    if (view.kind !== 'outcome') { outcomeKey = null; outcomeUntil = 0; outcomeAgent = ''; return; }
    const word = view.outcome.outcome;
    const before = prev ? N.fromPending(prev.pending) : null;
    if (before) outcomeAgent = N.askerName(before);
    const fresh = !!before || (prev && prev.notice !== next.notice) || (outcomeKey !== null && outcomeKey !== word);
    if (fresh) {
      outcomeKey = word;
      outcomeUntil = Date.now() + (view.outcome.persistent ? OUTCOME_PROBLEM_MS : OUTCOME_MS);
      clearTimeout(outcomeTimer);
      outcomeTimer = setTimeout(() => render(), outcomeUntil - Date.now() + 30);
    } else if (outcomeKey === null) { outcomeKey = word; outcomeUntil = 0; } // boot replay: history, never shown
  }
  function current() {
    const view = N.phase(snapshot, { inFlight, now: Date.now() });
    if (view.kind === 'outcome' && Date.now() >= outcomeUntil) return { kind: 'none', controlsEnabled: false };
    // AC-08: the answer already left this card: it waits for the daemon (the card stays, the controls are dead)
    if (view.notification && view.notification.source === 'chat' && chatSent.has(view.notification.id)) return { ...view, controlsEnabled: false };
    return view;
  }
  // Every answering path (click, key, text, skip) requires the notification to be
  // visible: expanded + overview + no covering card. Hidden never answers.
  const onScreen = () => N.onScreen({ phase: capsule.dataset.phase, view: capsule.dataset.view, card: capsule.dataset.card });

  // ---- the options: ONE vertical numbered list for every question (human: «Pregunta / 1. respuesta / 2. respuesta / N. otra cosa») ----
  // plain question: a row answers at once; multi-select: rows are checkboxes + «Hecho»; questionnaire: one question per step with
  // Anterior / Siguiente and a final summary. The LAST row is «N. Otra cosa…» when the question takes free text: selecting it
  // reveals the growing textarea inline; Enter sends, Esc closes it.
  const isStructured = n => !!(n && (n.form || n.multiSelect));
  const stepItem = n => (n.form ? (wizard && !wizard.review ? n.form[wizard.step] : null) : (n.multiSelect ? multiItemOf(n) : N.singleItem(n)));
  const multiItemOf = n => ({ header: '', text: n.text, options: n.options, multiSelect: true, allowFreeText: n.allowFreeText });
  const stepDraft = n => (n.form ? (wizard && !wizard.review ? wizard.drafts[wizard.step] : null) : multiDraft);
  const setStepDraft = (n, draft) => { if (n.form) wizard = { ...wizard, drafts: wizard.drafts.map((d, i) => (i === wizard.step ? draft : d)) }; else multiDraft = draft; };
  // E: a permission request (harness «asks permission», or Pi's kind=approval with two labels) wears the approval look instead of a
  // numbered list. It is the SAME answer path: the buttons send the option index through choose().
  const approvalEl = $('question-approval');
  const layout = () => window.AbitoIslandLayout;
  const approvalOf = n => (layout() && n ? layout().approvalView(n, N.askerName(n)) : null);
  function renderApproval(n, view) {
    const a = approvalOf(n);
    const on = !!a && !isStructured(n);
    approvalEl.hidden = !on;
    root.dataset.look = on ? 'approval' : '';
    if (!on) { approvalFor = null; return false; }
    $('question-approval-title').textContent = a.title;
    const cmd = $('question-approval-cmd'); cmd.textContent = a.command; cmd.title = a.command;
    $('question-approval-note').hidden = !a.secretsHidden;
    const box = $('question-approval-actions');
    // the buttons are rebuilt on every render: keep the focus on the same action OF THE SAME REQUEST (never carried to a new head)
    const had = approvalFor === n.id && box.contains && box.contains(document.activeElement) ? document.activeElement.dataset.index : null;
    box.textContent = '';
    const forId = n.id; // S4: a button answers only the request it was drawn for
    approvalFor = forId;
    for (const act of a.actions) {
      const b = el('button', `q-approval-btn q-${act.role}`);
      b.type = 'button'; b.disabled = !view.controlsEnabled; b.dataset.index = String(act.index);
      b.append(el('span', 'q-label', act.label), el('span', 'q-kbd', act.key));
      b.setAttribute('aria-label', `${act.label} (${act.key})`);
      b.setAttribute('aria-keyshortcuts', act.key);
      b.addEventListener('click', event => { if (renderedId === forId) choose(event, act.index); });
      box.append(b);
      if (had !== null && had === b.dataset.index) b.focus();
    }
    return true;
  }
  // S5: a new head puts the focus on «Rechazar», never on the approve button (an extra Enter must not authorize)
  let approvalFor = null; // the request the approval buttons were last built for
  function focusReject() {
    if (root.inert || !onScreen() || approvalEl.hidden) return false;
    const at = document.activeElement;
    if (editable(at) && !inCard(at)) return true; // the human is typing elsewhere: the head's focus turn is spent without moving it
    const reject = [...$('question-approval-actions').querySelectorAll('button')].find(b => b.className.split(' ').includes('q-reject'));
    if (reject) reject.focus();
    return !!reject;
  }
  let focusedId = null; // the head that already got its focus (a new head, or the first time it is on screen)
  // S3: the next head slides in from the right (island-nusa.css; none with reduced motion). Re-armed on every swap.
  function slideIn() {
    delete root.dataset.enter;
    void root.offsetWidth;
    root.dataset.enter = 'next';
  }
  function headSay(n) {
    const last = answered; answered = null;
    if (last && last.id !== n.id) return N.nextAnnouncement(last.role, n);
    const look = isStructured(n) ? null : approvalOf(n);
    return N.headAnnouncement(n, snapshot, look) || `${N.askedBy(n)}: ${n.text}`;
  }
  let rowsKey = '', rowsFor = null; // rowsFor: the request the numbered rows were last built for
  function rowNode(r, enabled, forId) {
    const b = el('button', r.kind === 'other' ? 'q-option q-other' : 'q-option');
    b.type = 'button'; b.disabled = !enabled; b.dataset.number = String(r.number); b.dataset.kind = r.kind;
    if (r.kind === 'option') b.dataset.index = String(r.index);
    // EVERY row says whether it is chosen, without hover: a checkbox row is role=checkbox, a single-choice row of a questionnaire step is a
    // radio (the chosen option showed only the hover highlight before; it only appeared in the final summary)
    const inStep = r.control === 'row' && !!(snapshot && N.fromPending(snapshot.pending) && (N.fromPending(snapshot.pending).form || N.fromPending(snapshot.pending).multiSelect));
    b.dataset.selected = r.checked ? 'true' : 'false';
    // S5: [number tile] [label over its description] [the mark at the right]. The row stays ONE full-width button, so the whole
    // row is the control and the keyboard/pointer path is unchanged; the mark only says what state it is in.
    b.append(el('span', 'q-key', String(r.number)));
    const text = el('span', 'q-text');
    text.append(el('span', 'q-label', r.label));
    if (r.description) text.append(el('span', 'q-desc', r.description));
    b.append(text);
    if (r.control === 'checkbox') { b.setAttribute('role', 'checkbox'); b.setAttribute('aria-checked', r.checked ? 'true' : 'false'); b.append(el('span', 'q-box')); }
    else if (inStep && r.kind === 'option') { b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', r.checked ? 'true' : 'false'); b.append(el('span', 'q-dot')); }
    else if (r.kind === 'other') b.setAttribute('aria-expanded', r.checked ? 'true' : 'false');
    b.setAttribute('aria-label', r.description ? `${r.number}. ${r.label}. ${r.description}` : `${r.number}. ${r.label}`);
    b.setAttribute('aria-keyshortcuts', String(r.number));
    b.title = r.label;
    b.addEventListener('click', event => { if (renderedId === forId) activateRow(event, r); }); // S4: a row answers only its own request
    return b;
  }
  function renderOptions(n, enabled) {
    if (renderApproval(n, { controlsEnabled: enabled })) { rowsKey = ''; rowsFor = null; optionsEl.textContent = ''; return; }
    const item = stepItem(n), draft = stepDraft(n);
    if (!item) { rowsKey = ''; rowsFor = null; optionsEl.textContent = ''; if (n.form && wizard && wizard.review) renderSummary(n); return; }
    const model = N.optionRows(item, draft);
    // rebuilt only when what it shows changes: a rebuild between mouse-down and mouse-up would swallow the click
    const key = [n.id, n.form ? wizard.step : 0, enabled, model.rows.map(r => `${r.checked ? 1 : 0}${r.label}`).join('|')].join(':');
    if (key === rowsKey) return;
    rowsKey = key;
    // the focus comes back to the same row only for the SAME request: row N of a new head never inherits it (S4)
    const focused = rowsFor === n.id && optionsEl.contains && optionsEl.contains(document.activeElement) ? document.activeElement.dataset && document.activeElement.dataset.number : null;
    optionsEl.textContent = '';
    rowsFor = n.id;
    for (const r of model.rows) optionsEl.append(rowNode(r, enabled, n.id));
    if (focused && optionsEl.querySelectorAll) { const back = [...optionsEl.querySelectorAll('button')].find(b => b.dataset.number === focused); if (back) back.focus(); }
  }
  function renderSummary(n) {
    const v = N.formView(n, wizard);
    summaryEl.textContent = '';
    for (const row of v.summary) {
      const r = el('div', 'q-sum-row'); r.setAttribute('role', 'listitem');
      r.append(el('strong', 'q-sum-head', row.header || row.text), el('span', 'q-sum-text', row.header ? row.text : ''), el('span', 'q-sum-answer', row.answer));
      summaryEl.append(r);
    }
  }
  // one row was activated (trusted click, or the digit that names it)
  function activateRow(event, r) {
    const n = snapshot && N.fromPending(snapshot.pending);
    if (!n || !N.trusted(event) || !onScreen() || inHeadGuard() || n.id !== renderedId) return;
    const item = stepItem(n);
    if (!item) return;
    if (r.kind === 'other') { toggleOtherRow(n); return; }
    if (!isStructured(n)) { choose(event, r.index); return; } // plain question: a row IS the answer
    pick(r.index);
  }
  function pick(index) {
    const n = snapshot && N.fromPending(snapshot.pending);
    if (!n || !onScreen() || inHeadGuard() || n.id !== renderedId) return;
    if (n.form) wizard = N.formReduce(n, wizard, { type: 'toggle', index });
    else multiDraft = N.toggleOption(stepItem(n), multiDraft, index);
    render();
  }
  function toggleOtherRow(n) {
    const item = stepItem(n);
    if (!item || !item.allowFreeText) return;
    const draft = stepDraft(n), next = N.toggleOther(item, draft);
    setStepDraft(n, next);
    if (!next.other) textEl.value = '';
    render();
    if (next.other) textEl.focus(); else { const row = optionsEl.querySelectorAll ? [...optionsEl.querySelectorAll('button')].find(b => b.dataset.kind === 'other') : null; if (row) row.focus(); }
  }
  function paintCard(n, view) {
    const structured = isStructured(n);
    stepEl.hidden = !(structured && n.form); summaryEl.hidden = !(structured && n.form && wizard && wizard.review);
    navEl.hidden = !structured;
    // AC-08/K-D: a chat-sourced ask answers under the DAEMON's bound (UTF-16 units); the QP/1 free-text bound of
    // 2000/4000 belongs to the other lane. Without this the island silently stopped the human at 2000 characters.
    textEl.maxLength = n && n.source === 'chat' ? N.CHAT_ANSWER_UNITS : n ? n.freeTextMax : 2000;
    const item = n ? stepItem(n) : null, draft = n ? stepDraft(n) : null;
    const showText = !!(item && N.optionRows(item, draft).showText);
    freeform.hidden = !showText;
    if (n && n.form) {
      const v = N.formView(n, wizard);
      stepHeader.textContent = v.mode === 'review' ? v.label : `${v.stepText}${v.header ? ` · ${v.header}` : ''}`;
      // S8: progress dots (decoration) next to the text «Paso N de M»; Atrás keeps every answer (drafts)
      let dotsEl = $('question-dots');
      if (!dotsEl) { dotsEl = document.createElement('span'); dotsEl.id = 'question-dots'; dotsEl.setAttribute('aria-hidden', 'true'); stepEl.append(dotsEl); }
      dotsEl.replaceChildren(...(v.dots || []).map(d => { const i = document.createElement('i'); i.dataset.state = d; return i; }));
      body.textContent = v.mode === 'review' ? 'Revisá tus respuestas antes de enviarlas.' : v.text;
      body.title = body.textContent;
      prevEl.hidden = !v.canPrev; prevEl.disabled = !view.controlsEnabled || !v.canPrev;
      primaryEl.textContent = v.primary.label; primaryEl.dataset.kind = v.primary.kind;
      primaryEl.disabled = !view.controlsEnabled || !v.primary.enabled;
    } else if (n && n.multiSelect) {
      const v = N.multiView(n, multiDraft);
      prevEl.hidden = true;
      primaryEl.textContent = v.label; primaryEl.dataset.kind = 'done'; primaryEl.disabled = !view.controlsEnabled || !v.canDone;
      // v8 S7: the reason is visible text beside the disabled button (and its accessible description), gone once it can be pressed
      const why = $('question-reason'); if (why) { why.textContent = v.reason || ''; why.hidden = !v.reason; }
      if (v.reason) primaryEl.setAttribute('aria-description', v.reason); else primaryEl.removeAttribute('aria-description');
      primaryEl.removeAttribute('title');
    }
    if (item && showText && textEl.value !== draft.text && document.activeElement !== textEl) { textEl.value = draft.text; growText(); } // each step keeps its own draft
  }
  // The keyboard context for whatever question is on screen.
  function keyContext(n) {
    const item = stepItem(n), draft = stepDraft(n);
    const structured = isStructured(n);
    let primary, canPrev = false, review = false;
    if (n.form) { const v = N.formView(n, wizard); primary = v.primary; canPrev = v.canPrev; review = v.mode === 'review'; }
    else if (n.multiSelect) primary = { kind: 'done', enabled: N.multiView(n, multiDraft).canDone };
    else primary = { kind: 'text', enabled: !sendEl.disabled && !freeform.hidden };
    return { typing: document.activeElement === textEl, optionCount: item ? item.options.length : 0, hasOther: !!(item && item.allowFreeText),
      review, canPrev, otherOpen: !!(draft && draft.other), primary, structured };
  }
  function cardKey(event) {
    const n = snapshot && N.fromPending(snapshot.pending);
    const view = current();
    if (!n || !view.controlsEnabled || root.inert || !onScreen() || inHeadGuard()) return false;
    // S4: the same focus rule as approvals: with the focus on another control outside #question (a button, link, field…) the key is
    // that control's (Enter on #header-fold folds), so return WITHOUT preventDefault
    if (!keysReachCard()) return false;
    const ctx = keyContext(n);
    const intent = N.keyIntent(event, ctx);
    if (!intent) return false;
    event.preventDefault(); event.stopPropagation();
    runIntent(event, n, intent);
    return true;
  }
  function moveFocus(delta) {
    const rows = optionsEl.querySelectorAll ? [...optionsEl.querySelectorAll('button')] : [];
    if (!rows.length) return;
    const at = rows.indexOf(document.activeElement);
    rows[(at < 0 ? (delta > 0 ? 0 : rows.length - 1) : (at + delta + rows.length) % rows.length)].focus();
  }
  function runIntent(event, n, intent) {
    const item = stepItem(n);
    if (intent.type === 'toggle') {
      const o = item && item.options[intent.index];
      if (o) activateRow(event, { kind: 'option', index: o.index });
      return;
    }
    if (intent.type === 'other') { toggleOtherRow(n); return; }
    if (intent.type === 'move') { moveFocus(intent.delta); return; }
    if (intent.type === 'next' || intent.type === 'back' || intent.type === 'prev') { wizard = N.formReduce(n, wizard, { type: intent.type }); render(); return; }
    if (intent.type === 'text') { if (!sendEl.disabled) freeform.requestSubmit(); return; }
    if (intent.type === 'done') sendDone(event, n);
    if (intent.type === 'send') sendStructured(event, N.formPayload(n, wizard));
  }
  // AC-08: the closed `answer_many` verb is the QP/1 lane's; an island-agent ask takes its SHOWN labels as `picks`
  function sendDone(event, n) {
    if (!n) return;
    if (n.source === 'chat') { sendChatAnswer(event, n, { picks: N.pickedLabels(n, multiDraft) }); return; }
    sendStructured(event, N.manyPayload(n, multiDraft));
  }
  // AC-08/K-D: a chat answer that cannot travel says WHY instead of doing nothing. `chatReply` refuses silently by design
  // (a label the ask never showed is never sent); the ONE case with a sentence is an over-limit typed answer, and the
  // card announces it in Spanish. A plain no-verb answer keeps the card as it is.
  function sendChatAnswer(event, n, answer) {
    const payload = N.chatReply(n, answer);
    if (payload) { sendChat(event, n, payload); return; }
    const why = N.chatReplyProblem(n, answer);
    if (why) say(why);
  }
  // AC-08: one answer per ask, through the daemon chat lane. A refused answer (ask_closed / ask_answered) is SHOWN as refused and
  // changes nothing else — the card stays until the daemon's own next state closes it; any other refusal frees the card again.
  function sendChat(event, n, payload) {
    if (!N.trusted(event) || !n || n.source !== 'chat' || !payload) return;
    if (!onScreen() || inHeadGuard() || n.id !== renderedId || chatSent.has(n.id) || inFlight) return;
    const view = current();
    if (!view.notification || !view.controlsEnabled || view.notification.id !== n.id) return;
    chatSent.add(n.id);
    if (chatSent.size > MAX_CHAT_SENT) chatSent.delete(chatSent.values().next().value);
    answered = { id: n.id, role: 'option' };
    inFlight = true; render();
    chatAction(payload).then(() => {
      inFlight = false; refused = null;
      if (typeof payload.value === 'string') textEl.value = '';
      render(); // the daemon publishes chat:state right after: the card leaves, or shows «Recibida»
    }, error => {
      inFlight = false;
      const code = error && error.code;
      if (code === 'ask_closed' || code === 'ask_answered') {
        refused = n.id; render();
        say((error && error.message) || 'Esa pregunta ya no está disponible.');
        return;
      }
      chatSent.delete(n.id); // a failed write was never an answer: the card is answerable again
      render();
      say((error && error.message) || 'No se pudo enviar.');
    });
  }
  function sendStructured(event, payload) {
    if (!N.trusted(event) || !onScreen() || !payload || inHeadGuard() || payload.id !== renderedId) return;
    const view = current();
    if (!view.notification || !view.controlsEnabled || view.notification.id !== renderedId) return;
    const sent = pushSeq;
    inFlight = true; render();
    action(payload).then(next => finish(next, sent), error => { finish(null, sent); say((error && error.message) || 'No se pudo enviar.'); });
  }

  // Flash fix V2: the auto-return is a CROSS-fade. The overview layers normally enter after a 160ms delay
  // (the island grows first); right after an outcome that delay left a dark gap, so `data-crossfade`
  // cancels it for one enter duration (read from the --dur-view-in token, never a literal).
  let outcomeOnScreen = false, crossfadeTimer = 0;
  function crossfade() {
    const raw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dur-view-in'));
    capsule.dataset.crossfade = 'true';
    clearTimeout(crossfadeTimer);
    crossfadeTimer = setTimeout(() => { delete capsule.dataset.crossfade; }, (Number.isFinite(raw) ? raw : 400) + 100);
  }
  let shownSent = null;
  function announceShown() {
    const show = !!capsule.dataset.question;
    if (show === shownSent) return;
    shownSent = show;
    document.dispatchEvent(new CustomEvent('abito:question', { detail: { pending: !!(snapshot && N.fromPending(snapshot.pending)), show, reveal: false } }));
  }
  function render() {
    syncExpiryTimer();
    const view = current();
    publishPending(view); // K3-11: the merged pending fact of both lanes, published before anything draws it
    const n = view.notification || null;
    if (outcomeOnScreen && view.kind !== 'outcome' && !n) crossfade();
    outcomeOnScreen = view.kind === 'outcome';
    const showing = !!n && onScreen();
    const outcome = view.outcome || null;
    root.inert = !(showing || (outcome && capsule.dataset.view === 'overview'));
    capsule.dataset.question = n ? (view.kind === 'expired' ? 'expired' : 'pending') : (outcome ? 'outcome' : '');
    // S2 (abito-avisos-ux): which outcome is on screen, so the island can make Abito react to it (presentation only)
    const word = !n && outcome ? outcome.outcome : '';
    if ((capsule.dataset.outcome || '') !== word) { if (word) capsule.dataset.outcome = word; else delete capsule.dataset.outcome; }
    // The island's «a question is shown» flag (height, mascot position, «?» badge) used to be told only when a snapshot ARRIVED. The
    // «Recibida» timer and the local expiry clear data-question from render() alone, so the flag stayed true: the island kept its
    // 200px height with the mascot 26px lower and the «?» badge (screen gate). Every change of data-question now tells it.
    announceShown();
    if (n) {
      const fresh = renderedId !== n.id, swapped = fresh && renderedId !== null;
      if (fresh) {
        renderedId = n.id; textEl.value = ''; budget = null; refused = null; wizard = n.form ? N.formStart(n) : null; rowsKey = '';
        root.scrollTop = 0; // R3-001: a NEW card starts at the top; a refit of the same card keeps the reader's position
        // AC-08: an island-agent `input` ask IS a text field — «Otra cosa…» is already open (there are no options to pick first)
        multiDraft = n.source === 'chat' && n.allowFreeText ? { ...N.newDraft(), other: true } : N.newDraft();
        say(headSay(n));
      }
      body.textContent = n.text;
      paintCli(n.agent); // S5: who asks, in the CLI's own mark (no glyph for an agent this app does not draw)
      paintTerminal(n, view.controlsEnabled);
      renderOptions(n, view.controlsEnabled); // keyed: rebuilt only when what it shows changes
      // S4: a head that FIRST becomes visible (a swap, the first after an empty state, or coming back on screen) arms the guard
      if (showing && visibleId !== n.id) { visibleId = n.id; headChangedAt = tick(); }
      if (!showing) visibleId = null;
      if (focusedId !== n.id && focusReject()) focusedId = n.id;
      if (swapped) slideIn();
      // #266 S2: the visible asker, slug-derived via textContent only; display-only,
      // so a page without the chip must still answer (same guard style as island.js).
      if (askerName) askerName.textContent = N.askerLine(n); // Coucou's who-row: bold name + «pregunta» (askedBy stays the announcement text)
      if (queueEl) { queueEl.textContent = N.queueLabel(snapshot); queueEl.hidden = !queueEl.textContent; }
      body.title = n.text; // the full text stays reachable when the view cuts it to two lines
      for (const b of optionsEl.querySelectorAll('button')) b.disabled = !view.controlsEnabled;
      skipEl.disabled = !view.controlsEnabled;
      expiryEl.hidden = false;
      $('question-expiry-word').textContent = N.expiryWord(n.expiresAt, Date.now());
      expiryEl.setAttribute('aria-label', `Vence en ${N.expiryWord(n.expiresAt, Date.now())}`);
      expiryEl.dataset.tone = view.kind === 'expired' ? 'faint' : 'sun';
    } else {
      answered = null; focusedId = null; visibleId = null; refused = null; delete root.dataset.enter;
      renderedId = null; rowsKey = ''; rowsFor = null; approvalFor = null; body.textContent = ''; if (askerName) askerName.textContent = ''; if (queueEl) { queueEl.textContent = ''; queueEl.hidden = true; } optionsEl.textContent = ''; freeform.hidden = true; expiryEl.hidden = true; skipEl.disabled = true;
      paintCli(null); paintTerminal(null, false);
    }
    paintCard(n, view);
    skipEl.hidden = !n; // no pending notification: nothing to skip (outcome states show only icon + word)
    paintState(view);
    paintText(view);
    growText();
    fitCard();
  }

  // AC-08: a refused answer (the question was already closed or answered elsewhere) is shown where an outcome is shown, while the
  // card itself stays exactly as it was: nothing else changes, and the daemon's own next state decides what happens.
  const refusalOf = view => (refused !== null && view && view.notification && view.notification.id === refused ? N.outcomeView('rejected') : null);
  function paintState(view) {
    const o = view.outcome || refusalOf(view);
    stateEl.hidden = !o;
    if (!o) return;
    stateEl.dataset.tone = o.tone;
    stateEl.dataset.kind = o.outcome === 'sent' ? 'sent' : '';
    stateEl.setAttribute('aria-label', o.aria);
    putIcon($('question-state-icon'), o.icon);
    $('question-state-word').textContent = o.word;
    // HU-075: «Recibida · <Agente> sigue con tu respuesta» — only the producer's own acknowledgement carries the phrase
    if (!noteEl) { noteEl = el('span', ''); noteEl.id = 'question-state-note'; stateEl.parentNode.insertBefore(noteEl, stateEl.nextSibling); }
    noteEl.textContent = o.outcome === 'answered' && outcomeAgent ? `${outcomeAgent} sigue con tu respuesta` : '';
    noteEl.hidden = !noteEl.textContent;
  }
  let noteEl = null;

  // Auto-size: the card is as tall as its content (min 148), the island follows through `abito:question-size`; past the cap the card
  // scrolls inside itself. Measured with height:auto, so nothing is ever clipped and the buttons stay inside the card.
  let sizedKey = '', maxIslandH = N.QUESTION_MAX_ISLAND_H, askedWindowH = 0;
  // The page only ASKS for a window height; Rust clamps it (never below 340, never above 70% of the work area) and answers with
  // the height it granted. The card then fits inside what was granted and scrolls beyond it.
  function askWindow(islandH) {
    const want = N.windowHeightFor(islandH);
    if (!invoke || want === askedWindowH) return Promise.resolve(false);
    askedWindowH = want;
    return invoke('island_window_height', { payload: { h: want } }).then(res => {
      const granted = res && Number.isFinite(res.h) ? res.h : N.windowHeightFor(0);
      maxIslandH = Math.max(N.QUESTION_MAX_ISLAND_H, granted - 8);
      return true;
    }, () => false);
  }
  let sentIslandH = -1;
  function publishSize(islandH) {
    // always tell the island, even the first time: a stale larger height must never survive a question that closed
    if (islandH !== sentIslandH) { sentIslandH = islandH; document.dispatchEvent(new CustomEvent('abito:question-size', { detail: { islandH } })); }
  }
  // K3-15 T10b (S15) + AVISOS-03 T13 (S9): the take-over is drawn INSIDE the card the page draws, so its CEILING is the most the work
  // area leaves (island.js publishes it on #capsule as `data-card-max`); the drawn height itself (`data-card-h`) is now the content's
  // own, so reading it back as the ceiling would ratchet the card down on every fit. The canvas is the fallback, as before.
  function drawnCardMax() {
    const h = parseInt(capsule.dataset.cardMax || '', 10);
    return Number.isFinite(h) && h > 0 ? h : N.QUESTION_MAX_ISLAND_H;
  }
  document.addEventListener('abito:card-size', () => {
    const state = capsule.dataset.question;
    if (state !== 'pending' && state !== 'expired') return; // a closed/outcome card is not sized by the card around it
    sizedKey = ''; // the body the page now draws is a different one: measure and fit again
    fitCard();
  });
  // AVISOS-03 T13 (R3-001): the CEILING itself changes when the work area grows or shrinks. The drawn height (`data-card-h`) may stay
  // the same (a long question fitted to the old smaller ceiling was scrolling), so react to an actual `data-card-max` change and
  // refit: the card grows into the new room and shrinks back when it goes. island.js writes the attribute once per change, so this
  // never feeds back into itself.
  new MutationObserver(() => {
    const state = capsule.dataset.question;
    if (state !== 'pending' && state !== 'expired') return;
    sizedKey = '';
    fitCard();
  }).observe(capsule, { attributes: true, attributeFilter: ['data-card-max'] });
  function fitCard() {
    const state = capsule.dataset.question;
    // HU-075: «Recibida» keeps the height the pending question had (no 255 -> 224 -> 150); the close below publishes the closed size once
    if (state === 'outcome') return;
    if (state !== 'pending' && state !== 'expired') {
      const closed = N.sizeSync({ question: state, islandH: 0 });
      sizedKey = ''; root.style.height = ''; root.style.overflowY = '';
      publishSize(closed.islandH);
      askWindow(closed.islandH); maxIslandH = N.QUESTION_MAX_ISLAND_H; // closed: the fixed window again
      return;
    }
    // T13 (S9): #question is absolutely positioned with top:42 and bottom:10, so `height: auto` alone STRETCHES it to the card and
    // offsetHeight measured the card, never the content. Lifting `bottom` for the read makes offsetHeight the real content height.
    const keepTop = root.scrollTop;
    root.style.height = 'auto'; root.style.bottom = 'auto'; root.style.overflowY = 'hidden';
    const content = root.offsetHeight;
    root.style.bottom = '';
    const layout = N.questionLayout(content, Math.min(maxIslandH, drawnCardMax()));
    root.style.height = `${layout.cardH}px`; root.style.overflowY = layout.scroll ? 'auto' : 'hidden';
    // R3-001: measuring left the scroller without overflow, so the browser clamped its position to 0; the refit goes back to where
    // the reader was, clamped by the browser to the new maximum (at the bottom, keeping the bottom is enough)
    root.scrollTop = keepTop;
    const key = `${layout.cardH}:${layout.scroll}`;
    if (key !== sizedKey) { sizedKey = key; publishSize(N.sizeSync({ question: state, islandH: layout.islandH }).islandH); }
    // does the content want more than the window granted so far? ask once for the uncapped size, then refit inside the grant
    const wanted = N.questionLayout(content, 10000);
    if (wanted.islandH > maxIslandH) askWindow(wanted.islandH).then(changed => { if (changed) { sizedKey = ''; fitCard(); } });
  }
  function growText() {
    textEl.style.height = 'auto';
    const fit = N.textareaHeight(textEl.scrollHeight);
    textEl.style.height = `${fit.height}px`; textEl.style.overflowY = fit.scroll ? 'auto' : 'hidden';
  }

  function paintText(view) {
    const text = textEl.value;
    const word = N.textWord(budget, text);
    wordEl.hidden = !word; wordEl.textContent = word;
    textEl.dataset.invalid = word ? 'true' : 'false';
    const sn = snapshot && N.fromPending(snapshot.pending);
    sendEl.hidden = !!(sn && (sn.form || sn.multiSelect));
    const canSend = sn && sn.source === 'chat' ? text.trim().length > 0 : N.canSendText(budget, text);
    sendEl.disabled = sendEl.hidden || !(view.controlsEnabled && canSend);
  }

  // ---- answering: trusted gestures only -------------------------------------
  function finish(next, sent) {
    inFlight = false;
    // a state pushed while the send was in flight is newer than this reply: keep it (the ack can beat the invoke)
    if (next && typeof next === 'object' && N.replyIsCurrent(sent, pushSeq)) { questionSnap = next; refresh(); } else render();
  }
  let pushSeq = 0;
  function choose(event, index) {
    if (!N.trusted(event)) return;
    if (!onScreen() || inHeadGuard()) return;
    const view = current();
    if (!view.notification || !view.controlsEnabled) return;
    if (view.notification.source === 'chat') { sendChatAnswer(event, view.notification, { index }); return; }
    const sent = pushSeq;
    const look = approvalOf(view.notification), act = look && look.actions.find(a => a.index === index);
    answered = { id: view.notification.id, role: act ? act.role : 'option' };
    inFlight = true; render();
    // S6: a failed send was never an answer: no «Permitido. Siguiente: …» for it
    action({ action: 'answer', id: view.notification.id, index }).then(next => finish(next, sent), error => { answered = null; finish(null, sent); say((error && error.message) || 'No se pudo enviar.'); });
  }
  function decline(event) {
    if (!N.trusted(event)) return;
    if (!onScreen() || inHeadGuard()) return;
    const view = current();
    if (!view.notification || !view.controlsEnabled) return;
    if (view.notification.source === 'chat') { sendChatAnswer(event, view.notification, { cancelled: true }); return; }
    const sent = pushSeq;
    answered = { id: view.notification.id, role: 'decline' };
    inFlight = true; render();
    action({ action: 'decline', id: view.notification.id }).then(next => finish(next, sent), error => { answered = null; finish(null, sent); say((error && error.message) || 'No se pudo omitir.'); });
  }
  function submitText(event) {
    event.preventDefault();
    if (!N.trusted(event) || !onScreen() || inHeadGuard()) return;
    const view = current();
    if (!view.notification || !view.controlsEnabled || view.notification.id !== renderedId) return;
    // AC-08: an island-agent `input` ask takes the typed text as its `value`; the QP/1 byte budget does not exist on that lane
    if (view.notification.source === 'chat') { sendChatAnswer(event, view.notification, { text: textEl.value }); return; }
    if (!N.canSendText(budget, textEl.value)) return;
    const text = textEl.value;
    const sent = pushSeq;
    inFlight = true; render();
    action({ action: 'text', id: view.notification.id, text }).then(next => { textEl.value = ''; budget = null; finish(next, sent); },
      error => { finish(null, sent); say((error && error.message) || 'No se pudo enviar.'); });
  }
  skipEl.addEventListener('click', decline);
  // S4: «Atrás» / «Siguiente» / «Hecho» / «Enviar» act only on the rendered request and never inside the head-change guard
  const structuredAct = event => { const n = structuredNow(); return n && n.id === renderedId && N.trusted(event) && onScreen() && !inHeadGuard() ? n : null; };
  prevEl.addEventListener('click', event => { const n = structuredAct(event); if (n) runIntent(event, n, { type: 'prev' }); });
  primaryEl.addEventListener('click', event => {
    const n = structuredAct(event);
    if (n && !primaryEl.disabled) runIntent(event, n, { type: primaryEl.dataset.kind || 'next' });
  });
  freeform.addEventListener('submit', submitText);
  const structuredNow = () => { const n = snapshot && N.fromPending(snapshot.pending); return isStructured(n) ? n : null; };
  textEl.addEventListener('input', () => {
    growText(); fitCard();
    const view = current();
    if (!view.notification) return;
    const sn = snapshot && N.fromPending(snapshot.pending);
    if (sn && sn.source === 'chat') { paintText(view); return; } // AC-08: that lane has no byte budget to ask
    if (sn) { // the draft lives in the page; a structured answer is validated again by the host on send (all-or-nothing)
      if (sn.form) wizard = N.formReduce(sn, wizard, { type: 'text', text: textEl.value });
      else multiDraft = N.setDraftText(stepItem(sn), multiDraft, textEl.value);
      paintCard(sn, view);
      if (isStructured(sn)) return;
    }
    const seq = ++budgetSeq;
    const value = textEl.value;
    if (!value) { budget = null; paintText(view); return; }
    action({ action: 'budget', id: view.notification.id, text: value }).then(b => { if (seq === budgetSeq) { budget = b; paintText(current()); } },
      () => { if (seq === budgetSeq) { budget = null; paintText(current()); } });
    paintText(view);
  });
  textEl.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    // Esc closes «Otra cosa…» (never declines); Enter = Enviar / Siguiente / Hecho; Shift+Enter is a newline
    if (cardKey(event)) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); textEl.blur(); }
  });
  // Digits 1..N pick an option (never while typing, never with modifiers).
  document.addEventListener('keydown', event => {
    const view = current();
    if (!view.notification || !view.controlsEnabled || root.inert || !onScreen() || inHeadGuard()) return;
    // S4: never from #chat-input or another editable field outside the take-over (input/textarea/select/contenteditable)
    const at = document.activeElement;
    if (editable(at) && !inCard(at)) return;
    const pend = snapshot && N.fromPending(snapshot.pending), look = pend && pend.id === renderedId && approvalOf(pend);
    if (look && layout()) {
      // an approval (Y/N, and the digits that name its options) answers only with the focus inside #question or on the page itself,
      // never from a control outside the take-over
      if (!keysReachCard()) return;
      const idx = layout().approvalKey(event, look, { typing: document.activeElement === textEl });
      if (idx >= 0) { event.preventDefault(); choose(event, idx); return; }
    }
    cardKey(event);
  });

  // ---- state stream ------------------------------------------------------------------
  // AC-08 (K-B2): ONE head out of two sources. A live QP/1 question always keeps the card (that lane is unchanged, and K-C removes
  // it later); a live island-agent ask is next; otherwise whichever lane has an outcome to show, the QP/1 one first.
  function headSnap() {
    const q = questionSnap, c = chatSnap;
    if (!q) return c;
    if (!c) return q;
    const live = s => !!s && s.available !== false && !!N.fromPending(s.pending); // an unavailable lane holds nothing
    if (live(q)) return q;
    if (live(c)) return c;
    return (q.notice ? q : null) || (c.notice ? c : null) || q;
  }
  // A channel moved: re-derive the head. An IDENTICAL push is not a repaint either: the card already shows that state, and the
  // chat lane pushes on every streamed chunk (the pure channel hands back the very same object when nothing changed).
  function refresh() {
    const next = headSnap();
    if (next === snapshot) return;
    if (!next) { render(); return; }
    apply(next);
  }
  // AC-08: `chat:state` is the island-agent lane. An ask that left the list frees its once-only mark, so a genuine re-issue of the
  // same id can be answered again, and never a stale one.
  function chatPushed(payload) {
    const live = new Set((payload && Array.isArray(payload.asks) ? payload.asks : []).map(a => a && a.id));
    for (const id of [...chatSent]) if (!live.has(id)) chatSent.delete(id);
    chatSnap = chatChannel ? chatChannel.view(payload, Date.now()) : null;
    if (chatSnap) refresh();
  }
  function apply(next) {
    if (!next || typeof next !== 'object') return;
    if (N.regressesToSent(snapshot, next)) return; // never roll a delivered answer back to «Enviada»
    previous = snapshot; snapshot = next;
    trackOutcome(previous, next);
    // Cue ids go to the sound engine through the page event (see sound-wiring.js).
    // K2-07: a permission (kind=approval or the approval look) plays snd.approval, any other new question snd.question
    const cue = N.soundFor(previous, snapshot, n => !isStructured(n) && !!approvalOf(n));
    // #313: the gate is the sound ENGINE (off until the human enables it, silent until ready), not a constant
    if (cue && limiter.allow(cue, Date.now())) document.dispatchEvent(new CustomEvent('abito:cue', { detail: cue }));
    render();
    // S6: a request waiting BEHIND the head expired (the head stays): it went to its terminal; the counter already went down
    const gone = N.hiddenExpired(previous, snapshot, Date.now()); // expires_at is wall-clock ms from the host
    if (gone.length) say(N.hiddenExpiredAnnouncement(gone));
    // a pending question is also a compact signal (sun dot): island.js reads capsule.dataset.question
    // #266: a genuinely NEW live question additionally asks the island to reveal itself;
    // the pure gate says which snapshots are events (boot replays and churn are not).
    const reveal = revealGate ? revealGate.question(snapshot, Date.now()) : false;
    document.dispatchEvent(new CustomEvent('abito:question', { detail: { pending: !!(N.fromPending(snapshot.pending)), show: !!capsule.dataset.question, reveal } }));
  }
  // L5 (human): a click on a blob during «Recibida» dismisses the outcome at once (the state the 3 s timer reaches) so the selection applies now.
  document.addEventListener('abito:outcome-dismiss', () => {
    if (!N.outcomeDismissible({ question: capsule.dataset.question })) return;
    outcomeUntil = 0; clearTimeout(outcomeTimer);
    render();
  });
  document.addEventListener('island:view', render);
  new MutationObserver(render).observe(capsule, { attributes: true, attributeFilter: ['data-card', 'data-view', 'data-phase'] });
  if (listen) listen('question:state', event => { pushSeq += 1; questionSnap = event && event.payload; refresh(); }).catch(() => {});
  if (listen && chatChannel) listen('chat:state', event => { chatPushed(event && event.payload); }).catch(() => {});
  action({ action: 'view' }).then(view => { questionSnap = view; refresh(); }, () => {});
})();
