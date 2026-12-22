'use strict';
/* HU-057 T3/T4: the three bodies of the Nusa notch (Inicio · Agentes · Avisos), drawn into #nusa-panel with DOM nodes and
   textContent only. Decisions live in the pure model (island-nusa.js). No host verb is added: agent_action (Hoy) and
   window.desktop (snapshot/onState/dismiss/click) are the ones island.js already uses. The Inicio has no ask field: it is Koda, its state
   line and five icon buttons that click the real destinations. Every action needs a trusted event. */
(function () {
  const N = window.AbitoNusa, doc = document;
  const panel = doc.getElementById('nusa-panel'), chip = doc.getElementById('nusa-state'), capsule = doc.getElementById('capsule');
  if (!N || !panel) return;
  const invoke = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
  const call = (cmd, payload) => (invoke ? invoke(cmd, { payload }) : Promise.reject(new Error('no ipc')));
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const NS = 'http://www.w3.org/2000/svg';
  function icon(paths) {
    const svg = doc.createElementNS(NS, 'svg');
    for (const [k, v] of [['viewBox', '0 0 20 20'], ['width', '14'], ['height', '14'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round'], ['aria-hidden', 'true']]) svg.setAttribute(k, v);
    for (const d of paths) { const p = doc.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); }
    return svg;
  }

  // ---- shared state: sessions view, notices snapshot, flags ----
  let view = null, focusId = null, tab = 'inicio', notices = [], noticeProblem = '';
  const flags = () => ({
    waiting: !!capsule && capsule.dataset.question === 'pending',
    finished: !!capsule && capsule.dataset.noticeBand === 'true',
  });
  const rows = () => (view && view.state === 'ready' && Array.isArray(view.rows) ? view.rows : []);
  const focus = () => N.focusView(rows(), focusId, flags());

  // ---- Inicio ----
  // welcome-home (odd/tasks/welcome-home.md): Koda alone (drawn by koda-skin.js, centred by CSS), «Koda · en reposo» under it and five icon
  // buttons. No ask field: a request is made from Chat. Every button REUSES the real destination with a click; it adds no host verb and no state.
  const home = { built: false };
  const NS_FILL = 'http://www.w3.org/2000/svg';
  // real glyphs: bubble is the vendored Coucou path (24 grid, filled); plug / bell are the notch's own strokes (20 grid). Hoy and Ajustes are NOT here: the
  // header already has their discs (#open-hoy, #open-settings) and the human saw the repetition on his screen (16-nov).
  const DOCK = [
    { label: 'Conversar con Koda', tip: 'Chat', target: 'open-chat', fill: 'M12 3.6c-5 0-9 3.3-9 7.4 0 2.3 1.3 4.4 3.3 5.7-.2 1.2-.8 2.4-1.7 3.4 1.9-.2 3.6-.9 4.9-1.9 .8.2 1.6.3 2.5.3 5 0 9-3.3 9-7.5s-4-7.4-9-7.4z' },
    { label: 'Agentes', tip: 'Agentes', target: 'nusa-tab-agentes', tab: 'agentes', stroke: ['M7 2v4M13 2v4M5 6h10v3a5 5 0 0 1-10 0zM10 14v4'] },
    { label: 'Avisos', tip: 'Avisos', target: 'nusa-tab-avisos', tab: 'avisos', stroke: ['M5 14V9a5 5 0 0 1 10 0v5l1.5 2h-13z', 'M8.5 18a1.5 1.5 0 0 0 3 0'] },
  ];
  function dockGlyph(spec) {
    const svg = doc.createElementNS(NS_FILL, 'svg'); svg.setAttribute('aria-hidden', 'true');
    if (spec.stroke) {
      for (const [k, v] of [['viewBox', '0 0 20 20'], ['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '1.8'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) svg.setAttribute(k, v);
      for (const d of spec.stroke) { const p = doc.createElementNS(NS_FILL, 'path'); p.setAttribute('d', d); svg.append(p); }
      return svg;
    }
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'currentColor');
    const p = doc.createElementNS(NS_FILL, 'path'); p.setAttribute('d', spec.fill); svg.append(p); return svg;
  }
  function buildHome() {
    home.root = el('div', 'nusa-home');
    home.sub = el('div', 'nusa-sub'); home.live = el('div', 'nusa-live');
    home.dock = el('div', 'nusa-dock'); home.dock.setAttribute('role', 'group'); home.dock.setAttribute('aria-label', 'Ir a');
    for (const spec of DOCK) {
      const b = el('button', 'nusa-dock-btn'); b.type = 'button'; b.setAttribute('aria-label', spec.label); b.dataset.target = spec.target;
      b.dataset.tip = spec.tip; b.append(dockGlyph(spec)); // the visible label is CSS (::after): it is not panel text and never reserves a line
      b.addEventListener('click', e => {
        if (e.isTrusted !== true) return;
        // Agentes / Avisos: the pager dots ignore a synthetic click (isTrusted), so the dock asks the mount to switch tab itself (same select())
        if (spec.tab) { doc.dispatchEvent(new CustomEvent('abito:nusa-go', { detail: { tab: spec.tab } })); return; }
        const to = doc.getElementById(spec.target); // Chat: its opener accepts a click
        if (to) to.click();
      });
      home.dock.append(b);
    }
    home.root.append(home.sub, home.live, home.dock);
    home.built = true;
  }
  function paintHome() {
    if (!home.built) buildHome();
    const f = focus();
    home.sub.textContent = f ? f.line : 'Koda · en reposo';
    home.live.textContent = f && f.live ? f.live : '';
    home.live.hidden = !(f && f.live);
    panel.replaceChildren(home.root);
  }

  // ---- Agentes ----
  const JUMPABLE = /^s-[0-9a-f]{8}$/; // the same shape the ticker accepts for the closed focus_host verb
  function paintAgents() {
    const list = N.agentRows(rows(), {}), f = focus();
    const wrap = el('div', 'nusa-agents');
    if (!list.length) wrap.append(el('div', 'nusa-empty', 'Sin agentes conectados'));
    const more = N.moreAgents(view);
    for (const r of list.slice(0, more.show ? N.AGENT_ROWS_LINKED : N.AGENT_ROWS)) {
      const row = el('div', 'nusa-agent'); row.dataset.state = r.state; row.dataset.id = r.id; row.dataset.focus = f && f.id === r.id ? 'true' : 'false';
      row.style.setProperty('--agent', r.hex); row.setAttribute('aria-label', r.aria);
      const bar = el('i', 'nusa-agent-bar'); bar.setAttribute('aria-hidden', 'true');
      const name = el('span', 'nusa-agent-name', r.kind ? `${r.kind} · ${r.name}` : r.name);
      const st = el('span', 'nusa-chip nusa-agent-chip', r.stateWord);
      const tick = el('span', 'nusa-ticker');
      const shown = r.ticker.slice(-2); // two lines fit the 30px row: the previous action rises, the current one is highlighted
      shown.forEach((t, i) => { tick.append(el('span', i === shown.length - 1 ? 'nusa-tick nusa-tick-now' : 'nusa-tick', t)); });
      row.append(bar, name, st, tick);
      row.setAttribute('role', 'button'); row.tabIndex = 0; row.setAttribute('aria-label', r.aria + ' — seleccionar');
      const select = () => doc.dispatchEvent(new CustomEvent('abito:session-select', { detail: { id: row.dataset.id } })); // the ticker re-checks canFocus and the id
      row.addEventListener('click', e => { if (e.isTrusted === true) select(); });
      row.addEventListener('keydown', e => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(); } });
      if (JUMPABLE.test(r.id)) {
        const go = el('button', 'nusa-link nusa-jump', '↗'); go.type = 'button';
        go.setAttribute('aria-label', 'Abrir la terminal de ' + r.name); go.title = 'Abrir la terminal de ' + r.name;
        go.addEventListener('click', e => { // deterministic: select this session, then open its terminal; never also a row click
          e.stopPropagation();
          if (e.isTrusted !== true) return;
          select(); doc.dispatchEvent(new CustomEvent('abito:session-jump', { detail: { id: row.dataset.id } }));
        });
        go.addEventListener('keydown', e => { e.stopPropagation(); });
        row.append(go);
      }
      wrap.append(row);
    }
    if (more.show) wrap.append(allLink(more.label));
    panel.replaceChildren(wrap);
  }

  // «Ver todas (N)»: opens the existing sessions overlay (sessions-ticker.js) through ONE document event, dispatched only from a
  // trusted click here (the ticker re-checks canFocus). data-nusa-sessions="open" shows the overlay in the notch (island-nusa.css)
  // and is cleared when the overlay's `hidden` comes back; closing returns to this tab with the focus on the link.
  let overlayWatch = null;
  function allLink(label) {
    const b = el('button', 'nusa-link nusa-all', label); b.type = 'button';
    b.addEventListener('click', e => {
      if (e.isTrusted !== true) return;
      const ov = doc.querySelector('.sessions-all');
      if (!ov || !capsule) return;
      capsule.dataset.nusaSessions = 'open'; // before the dispatch: the overlay takes focus on open and must already be visible
      doc.dispatchEvent(new CustomEvent('abito:sessions-all-open'));
      if (ov.hidden) { delete capsule.dataset.nusaSessions; return; } // the ticker refused (canFocus): nothing changes
      if (overlayWatch) overlayWatch.disconnect();
      overlayWatch = new MutationObserver(() => {
        if (!ov.hidden) return;
        overlayWatch.disconnect(); overlayWatch = null; delete capsule.dataset.nusaSessions;
        const back = panel.querySelector('.nusa-all'); if (back) back.focus();
      });
      overlayWatch.observe(ov, { attributes: true, attributeFilter: ['hidden'] });
    });
    return b;
  }

  // same rows (ids, order) -> refresh only state, focus and tickers in place; any structural change returns false (full repaint)
  function updateAgents() {
    const wrap = panel.firstChild;
    if (!wrap || wrap.className !== 'nusa-agents') return false;
    const more = N.moreAgents(view), list = N.agentRows(rows(), {}).slice(0, more.show ? N.AGENT_ROWS_LINKED : N.AGENT_ROWS), nodes = Array.from(wrap.querySelectorAll('.nusa-agent')), f = focus();
    if (!list.length || list.length !== nodes.length || list.some((r, i) => nodes[i].dataset.id !== r.id)) return false;
    list.forEach((r, i) => {
      const row = nodes[i];
      row.dataset.state = r.state; row.dataset.focus = f && f.id === r.id ? 'true' : 'false';
      row.querySelector('.nusa-agent-chip').textContent = r.stateWord;
      const shown = r.ticker.slice(-2), tick = row.querySelector('.nusa-ticker');
      const same = Array.from(tick.children).map(c => c.textContent).join('\n') === shown.join('\n');
      if (!same) { tick.replaceChildren(...shown.map((t, k) => el('span', k === shown.length - 1 ? 'nusa-tick nusa-tick-now' : 'nusa-tick', t))); }
    });
    const link = wrap.querySelector('.nusa-all'); // the link follows the model in place: no full repaint for a count change
    if (!more.show && link) { link.remove(); } else if (more.show && !link) { wrap.append(allLink(more.label)); } else if (link && link.textContent !== more.label) { link.textContent = more.label; }
    return true;
  }

  // ---- Avisos ----
  // A click needs its button to exist from pointerdown to pointerup. A snapshot refresh (same notices, any revision)
  // updates the rows IN PLACE by notice id (the rule `updateAgents` follows): only a notice that really arrived or left
  // creates or removes its row. A host refusal is said next to its notice with the host's own Spanish reason.
  let noticeWrap = null, folderProblem = { id: '', text: '' };
  const noticeById = id => notices.find(n => n && n.id === id) || null;
  const noticeText = e => (typeof e === 'string' && e) || (e && typeof e.message === 'string' && e.message) || 'No se pudo abrir la carpeta del proyecto en Gentle Shell.';
  // A late answer (a host refusal, a dismissal) never repaints the panel over another tab: the state stays, and the next
  // Avisos render shows it (the refusal is painted only if its notice is still there).
  const repaintNotices = () => { if (tab === 'avisos') paintNotices(); };
  function paintNoticeRow(row, l, n) {
    row.dataset.tone = l.tone || '';
    row.querySelector('.nusa-notice-text').textContent = l.text;
    row.querySelector('.nusa-notice-age').textContent = l.age || (n && n.time) || '';
    const age = row.querySelector('.nusa-notice-age');
    let x = row.querySelector('.nusa-dismiss');
    if (!x) {
      x = el('button', 'nusa-link nusa-dismiss', 'Descartar'); x.type = 'button';
      x.addEventListener('click', e => { if (e.isTrusted === true) dismiss([row.dataset.id]); });
      row.append(x);
    }
    const openable = !!(n && (n.kind === 'finished' || n.kind === 'question') && window.desktop && typeof window.desktop.click === 'function');
    let ver = row.querySelector('.nusa-ver');
    if (openable && !ver) {
      ver = el('button', 'nusa-link nusa-ver', 'Ver'); ver.type = 'button';
      ver.addEventListener('click', e => { const cur = noticeById(row.dataset.id); if (e.isTrusted === true && cur) { try { window.desktop.click({ id: cur.id, kind: cur.kind }).catch(() => {}); } catch { /* native refusal never falls back */ } } });
      x.before(ver);
    } else if (!openable && ver) ver.remove();
    // AVISOS-03 T7: a Gentle Shell notice whose folder the island holds opens that PROJECT FOLDER in Gentle Shell
    // Desktop (closed host verb, resolved by id; no path ever leaves the page). Unknown folder: nothing changes.
    const wantsFolder = !!(n && n.kind === 'attention' && n.agent === 'gentle-shell' && n.folderOpen === true);
    let folder = row.querySelector('.nusa-folder');
    if (wantsFolder && !folder) {
      folder = el('button', 'nusa-link nusa-folder', 'Abrir carpeta del proyecto'); folder.type = 'button';
      folder.setAttribute('aria-label', 'Abrir la carpeta del proyecto en Gentle Shell');
      folder.title = 'Abrir la carpeta del proyecto en Gentle Shell';
      folder.addEventListener('click', e => {
        if (e.isTrusted !== true) return;
        const id = row.dataset.id, refuse = error => { folderProblem = { id, text: noticeText(error) }; repaintNotices(); };
        if (folderProblem.text) { folderProblem = { id: '', text: '' }; repaintNotices(); }
        try { call('focus_host', { target: 'gentle-shell', origin: 'notice', id }).then(() => {}, refuse); } catch (error) { refuse(error); }
      });
      x.before(folder);
    } else if (!wantsFolder && folder) folder.remove();
  }
  function paintNotices() {
    const v = N.noticeLines(notices, Date.now()), lines = v.lines.slice(0, 3), byId = new Map(notices.map(n => [n && n.id, n]));
    if (!noticeWrap || noticeWrap.parentNode !== panel) { noticeWrap = el('div', 'nusa-notices'); panel.replaceChildren(noticeWrap); }
    const wrap = noticeWrap, want = new Set(lines.map(l => l.id));
    for (const r of [...wrap.querySelectorAll('.nusa-notice')]) if (!want.has(r.dataset.id)) r.remove();
    if (folderProblem.id && !want.has(folderProblem.id)) folderProblem = { id: '', text: '' };
    let cursor = null, refusal = null; // cursor: the node this row goes after; null = top of the wrap
    for (const l of lines) {
      const n = byId.get(l.id) || null, row = [...wrap.querySelectorAll('.nusa-notice')].find(r => r.dataset.id === l.id) || el('div', 'nusa-notice');
      row.dataset.id = l.id;
      if (!row.firstChild) row.append(el('i', 'nusa-notice-dot'), el('span', 'nusa-notice-text'), el('span', 'nusa-notice-age'));
      paintNoticeRow(row, l, n);
      if (!row.isConnected || row.previousElementSibling !== cursor) { if (cursor) cursor.after(row); else wrap.prepend(row); }
      cursor = row;
      if (folderProblem.text && folderProblem.id === l.id) {
        if (!refusal) { refusal = el('div', 'nusa-problem nusa-folder-problem'); refusal.setAttribute('role', 'status'); }
        refusal.textContent = folderProblem.text;
        if (row.nextElementSibling !== refusal) row.after(refusal);
        cursor = refusal;
      }
    }
    for (const b of [...wrap.querySelectorAll('.nusa-folder-problem')]) if (b !== refusal) b.remove();
    let empty = wrap.querySelector('.nusa-empty');
    if (!lines.length) { if (!empty) empty = el('div', 'nusa-empty', 'Sin avisos'); if (!empty.isConnected || empty.previousElementSibling) wrap.prepend(empty); }
    else if (empty) empty.remove();
    let all = wrap.querySelector('.nusa-markall');
    if (v.markAll) {
      if (!all) { all = el('button', 'nusa-markall', 'Marcar todo como leído'); all.type = 'button'; all.addEventListener('click', e => { if (e.isTrusted === true) dismiss(notices.map(n => n && n.id).filter(Boolean)); }); }
      if (!all.isConnected || all.previousElementSibling !== cursor) { if (cursor) cursor.after(all); else wrap.prepend(all); }
    } else if (all) all.remove();
    let problem = wrap.querySelector('.nusa-notice-problem');
    if (noticeProblem) {
      if (!problem) { problem = el('div', 'nusa-problem nusa-notice-problem'); problem.setAttribute('role', 'status'); }
      problem.textContent = noticeProblem;
      if (wrap.lastElementChild !== problem) wrap.append(problem);
    } else if (problem) problem.remove();
  }
  function dismiss(ids) { // the existing exact-id verb, once per notice (Rust refuses an unknown id with zero mutation)
    const d = window.desktop;
    N.dismissAll(d && typeof d.dismiss === 'function' ? id => d.dismiss(id) : null, ids).then(r => {
      if (r.snapshot) setNotices(r.snapshot.notices);
      noticeProblem = N.dismissFeedback(r);
      repaintNotices();
    });
  }
  function setNotices(list) { notices = Array.isArray(list) ? list : []; repaintNotices(); }

  // ---- state chip (right column, under Koda) ----
  function paintChip() {
    if (!chip) return;
    const f = focus(), fl = flags();
    const state = f ? f.state : fl.waiting ? 'waiting' : fl.finished ? 'finished' : 'idle';
    chip.hidden = false; chip.replaceChildren();
    const dot = el('i', 'nusa-chip-dot'); dot.style.background = N.veilColor(state, f && f.color);
    chip.append(dot, doc.createTextNode(f ? f.chip : (N.STATE_WORD[state] || (state === 'finished' ? 'Terminó' : 'En reposo'))));
    if (f) chip.title = f.agent;
  }

  function paint() {
    if (tab === 'agentes') paintAgents();
    else if (tab === 'avisos') paintNotices();
    else paintHome();
    paintChip();
  }
  doc.addEventListener('abito:sessions-view', e => {
    view = e.detail ? e.detail.view : null; focusId = e.detail ? e.detail.focusId : null;
    if (tab === 'avisos') { paintChip(); return; } // notices come from their own snapshot: a session event never rebuilds them (it would eat a click)
    if (tab === 'agentes') { if (!updateAgents()) paintAgents(); paintChip(); return; }
    if (tab === 'inicio' && home.built && home.dock.contains(doc.activeElement)) { const f = focus(); home.sub.textContent = f ? f.line : 'Koda · en reposo'; home.live.textContent = f && f.live ? f.live : ''; home.live.hidden = !(f && f.live); paintChip(); } else paint(); // a focused dock button must not be rebuilt under the keyboard
  });
  doc.addEventListener('abito:nusa-tab', e => { tab = e.detail.tab; paint(); });
  if (capsule) new MutationObserver(paintChip).observe(capsule, { attributes: true, attributeFilter: ['data-question', 'data-notice-band'] });
  try { if (window.desktop) { window.desktop.onState(s => setNotices(s && s.notices)); window.desktop.snapshot().then(s => setNotices(s && s.notices), () => {}); } } catch { /* facade optional */ }

  // ---- K2-13 T6b-1 «Hoy» (S2/S3/S5/S13/S17/S19): the island's day ------------------------------------------------
  // The data arrives already folded by the client (agentclient.rs: one bounded, closed `hoy` view per frame). This mount
  // only DRAWS it: every string is written with textContent from the pure model (island-nusa.js) — the item text comes
  // from models and Telegram posts, so it is never markup. A decision asks the daemon (`hoy_approve` / `hoy_reject {id}`,
  // no PIN, L17) and the row's word comes BACK from the daemon: a click never announces its own success. K3-15 T10b (S15): Hoy is ONE
  // more canvas state — the card is 504x460 like every other (geometry::CANVAS_REST), so there is no grown box and no 150 to give back;
  // the page reports the card it draws (`island_shape`), which is what the host lays out.
  (function hoyMount() {
    const root = doc.getElementById('hoy');
    if (!root || !capsule || !N || !N.hoyRows) return;
    const island = doc.getElementById('island');
    const byId = id => doc.getElementById(id);
    const HOY_CARD = { w: 504, h: 460 }; // the canvas (K3-15 T10b): Hoy no longer grows the island
    const parts = { summary: byId('hoy-summary'), problem: byId('hoy-problem'), demo: byId('hoy-demo'), tabs: byId('hoy-tabs'), panel: byId('hoy-panel'),
      list: byId('hoy-list'), empty: byId('hoy-empty'), secondary: byId('hoy-secondary'), secondaryN: byId('hoy-secondary-n'),
      props: byId('hoy-props'), fixNote: byId('hoy-fix-note'), foot: byId('hoy-foot'), live: byId('hoy-live'), open: byId('open-hoy') };
    // K3-15 T7: the words live in the model, never in two places: the mount writes them once with textContent
    if (parts.demo) parts.demo.textContent = N.HOY_DEMO_MARKER;
    if (parts.fixNote) parts.fixNote.textContent = N.HOY_DEMO_NOTE;
    const GLYPHS = {
      buy: ['M4 16 16 4', 'M9 4h7v7'], sell: ['M16 4 4 16', 'M11 16H4V9'], send: ['M3 10 17 4 13 17 9 12z'],
      result: ['M6 3h7l3 3v11H6z', 'M8 9h6M8 12h6M8 15h4'], error: ['M10 3.5 18 17H2z', 'M10 8v4', 'M10 14.4v.1'],
    };
    let hoyView = null, hoyTabId = null, tabChosen = false, hoyBusy = '', shapeTimer = 0, refusal = '', rowNodes = new Map(), hoySig = 'none';
    // B1/B2: one decision in flight at a time, judged only by the daemon's own later state
    let pending = null, errorN = 0, readFrom = -1, movedAt = 0;
    const rowOrder = new Map(); // tab id -> the ids in the order they were FIRST drawn (a repaint never re-sorts)
    const SECONDARY = 'resultados/propuestas'; // the feed's own section is a list like any other: same order, same guard
    // R1-001: a decided proposal KEEPS its slot in the feed's section until the day is rendered deliberately again (another
    // tab, or closed and reopened); removing it would slide an equal-height sibling under the button that was just pressed.
    const keptInFeed = new Set();
    let guardSig = '';          // what a decision click would MEET right now: the proposals' ids/words and the painted pairs
    // K3-15 T7: a decision taken on a row of the CLOSED TEST SET lives here and nowhere else — no host verb, no storage, no
    // timer: the fixture row is the one that moves, and the row itself says it is test data.
    const demoDecided = new Map();
    const withDemoState = (row, want) => ({
      id: row.id, tab: row.tab, kind: row.kind, action: row.action, pending: false, status: want, state: N.HOY_DEMO_STATE[want],
      title: row.title, sub: row.sub, chip: row.chip, full: row.full, when: row.when, cause: row.cause, metric: row.metric,
      demo: true, fix: false, approve: row.approve, reject: row.reject, actions: false,
      aria: [N.HOY_DEMO_MARKER, row.title, row.sub, N.HOY_DEMO_STATE[want]].filter(Boolean).join('. '),
    });
    /** The rows of what is on screen: the daemon's day, or the closed test set while there is no day (S9/L7). */
    const feedRows = now => N.hoyRows(N.hoyFeed(hoyView), Number.isFinite(now) ? now : Date.now());
    const isOpen = () => capsule.dataset.hoy === 'open';
    // K3-15 T10b: an empty day and a full one are the SAME card — the empty line says why, nothing gives room back
    const flatDay = () => hoyView !== null && !(Array.isArray(hoyView.items) && hoyView.items.length > 0);
    const shown = () => root.offsetHeight > 0;
    // F6: the app's own switch (html[data-motion]) AND the OS preference, like the notch's own mounts
    // (settings-nusa-mount.js, question-toast.js): a system set to reduce motion is not overruled by a default switch.
    const osCalm = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const reduced = () => N.motionReduced(doc.documentElement.dataset.motion, osCalm());
    const say = text => { if (parts.live) parts.live.textContent = text || ''; };
    const problem = text => { refusal = text || ''; if (!parts.problem) return; parts.problem.textContent = refusal; parts.problem.hidden = !refusal; };

    // ---- the box, reported to the host: it must be the card the page really draws (K3-15 T10b: the canvas) ----
    const box = () => { const r = island ? island.getBoundingClientRect() : null; return r && r.width > 0 ? { w: Math.round(r.width), h: Math.round(r.height) } : { w: HOY_CARD.w, h: HOY_CARD.h }; };
    // T10b correction: the height the card WILL take is island.js' own publication (`#capsule[data-card-h]`: the canvas 460, or the shorter
    // card a 240-floor work area leaves). The destination used to be a fixed 460, so opening Hoy in a shortened card told the host a box
    // 220 px taller than the one drawn; the fallback is the canvas for a page that has not rendered yet.
    const cardH = () => { const h = Number(capsule.dataset.cardH); return Number.isFinite(h) && h > 0 ? Math.round(h) : HOY_CARD.h; };
    const destination = () => ({ w: HOY_CARD.w, h: cardH() });
    const shape = (settled, size) => { if (!invoke) return; try { invoke('island_shape', { payload: { w: size.w, h: size.h, settled } }).catch(() => {}); } catch { /* optional bridge */ } };
    const settle = () => { clearTimeout(shapeTimer); shape(true, box()); };
    function report() {                         // the destination first (the host draws air and shadow from it), then the settled box
      if (!invoke) return;
      shape(false, destination());
      clearTimeout(shapeTimer);
      shapeTimer = setTimeout(settle, reduced() ? 0 : 340);
    }
    function reassert() {                        // island.js reports the same card on its transitions: keep the report honest
      if (!isOpen() || !shown()) return;
      clearTimeout(shapeTimer);
      shapeTimer = setTimeout(settle, 80);
    }

    // ---- paint ----
    function rowNode(row) {
      const li = el('li', 'hoy-row');
      li.dataset.kind = row.kind; li.dataset.state = row.status; li.dataset.id = row.id;
      if (row.action) li.dataset.action = row.action;
      if (row.demo) li.dataset.demo = 'true';      // K3-15 T7: the row says it is test data, in its own data and its name
      li.tabIndex = 0;                            // a row is readable with the keyboard; Enter on it NEVER decides (no handler)
      li.setAttribute('aria-label', row.aria);
      if (row.full) li.title = row.full;          // the whole stored sentence, on hover, as plain text
      const glyph = el('i', 'hoy-glyph'); glyph.setAttribute('aria-hidden', 'true');
      glyph.append(icon(GLYPHS[row.kind === 'proposal' ? (row.action || 'buy') : row.kind === 'error' ? 'error' : 'result']));
      const body = el('div', 'hoy-body');
      body.append(el('span', 'hoy-tt', row.title), el('span', 'hoy-sub', row.sub));
      // S10: the cause has its own line, so «what failed» and «why» are never the same run of text
      if (row.cause) body.append(el('span', 'hoy-cause', row.cause));
      if (Array.isArray(row.metric) && row.metric.length) {
        const line = el('span', 'hoy-metric');
        line.append(el('b', null, row.metric[0]));
        for (const figure of row.metric.slice(1)) line.append(el('span', null, figure));
        body.append(line);
      }
      if (row.chip) { const chip = el('span', 'hoy-chip', row.chip); chip.title = 'De dónde salió el texto'; body.append(chip); }
      li.append(glyph, body);
      if (row.state) li.append(stateNode(row));
      if (row.actions) li.append(actions(row));
      if (row.fix) li.append(fixActions(row));
      return li;
    }
    function stateNode(row) {
      const wrap = el('span', 'hoy-state');
      wrap.append(icon(row.state.startsWith('Aprobada') ? ['M3.5 10.5l4 4 8-9'] : ['M5 5l10 10', 'M15 5 5 15']));
      wrap.append(doc.createTextNode(row.state));
      return wrap;
    }
    function actions(row) {
      const wrap = el('div', 'hoy-acts');
      const yes = el('button', 'hoy-btn hoy-approve', 'Aprobar');
      const no = el('button', 'hoy-btn hoy-reject', 'Rechazar');
      yes.type = 'button'; yes.setAttribute('aria-label', row.approve);
      no.type = 'button'; no.setAttribute('aria-label', row.reject);
      // a decision in flight closes EVERY decision on the panel, not only its own row: the daemon re-sorts its day, so
      // the next button under the cursor may belong to another proposal (the verifier's double approval, B1)
      yes.disabled = no.disabled = !!hoyBusy;
      yes.addEventListener('click', e => { if (e.isTrusted !== true) return; decide(row.id, 'approve'); });
      no.addEventListener('click', e => { if (e.isTrusted !== true) return; decide(row.id, 'reject'); });
      // K3-15 T7/S4: deny on the LEFT, allow on the RIGHT — the same pair, in the same order, as every island surface
      wrap.append(no, yes);
      return wrap;
    }
    // K3-15 T7/S9: «Reintentar» + «Ver en la terminal» on an error. This story wires NO retry and NO terminal verb, so the
    // two controls are inert and honest: aria-disabled (still focusable, still announced) and the one visible note that says
    // when they will work. A click reaches no host and claims nothing.
    function fixActions(row) {
      const wrap = el('div', 'hoy-fix');
      const retry = el('button', 'hoy-fix-btn', 'Reintentar');
      const terminal = el('button', 'hoy-fix-btn', 'Ver en la terminal');
      retry.type = 'button'; terminal.type = 'button';
      retry.setAttribute('aria-label', `Reintentar: ${row.title}`);
      terminal.setAttribute('aria-label', `Ver en la terminal: ${row.title}`);
      for (const b of [retry, terminal]) { b.setAttribute('aria-disabled', 'true'); b.setAttribute('aria-describedby', 'hoy-fix-note'); }
      wrap.append(retry, terminal);
      return wrap;
    }
    /** Paint one list with the page's own order, and remember it: a repaint never re-sorts a row already under the pointer. */
    function paintList(list, key, rows) {
      const ordered = N.hoyOrder(rowOrder.get(key) || [], rows);
      rowOrder.set(key, ordered.map(r => r.id));
      if (!list) return ordered;
      list.textContent = '';
      for (const row of ordered) { const node = rowNode(row); rowNodes.set(row.id, node); list.append(node); }
      return ordered;
    }
    // R1-001: ONE movement guard for every list of rows. A button decides the id its row was PAINTED for, so what matters is
    // what a click would MEET: the proposals the daemon sends (their ids, their words, their order) and the painted pixel of
    // every Aprobar / Rechazar. A decided row leaving, a reorder, an insertion, or a layout shift of what sits above the pair
    // all arm it, and a click inside HOY_CLICK_GUARD_MS is swallowed instead of landing on the neighbour.
    function armGuard(settled) {
      const data = settled.filter(r => r.tab === 'propuestas').map(r => `${r.id}:${r.status}`).join(',');
      const pairs = Array.from(rowNodes.values()).filter(n => n.querySelector('.hoy-acts .hoy-btn')).map(n => {
        const b = n.querySelector('.hoy-acts .hoy-btn:last-child').getBoundingClientRect();
        return `${n.dataset.id}@${Math.round(b.x)},${Math.round(b.y)}`;
      }).join(',');
      const sig = `${data}|${pairs}`;
      if (guardSig && sig !== guardSig) movedAt = Date.now(); // it moved: hold the clicks a moment
      guardSig = sig;
    }
    // TV-002: a DELIBERATE render (another tab or view, Hoy opened or closed) moves nothing under the pointer, so it rebases
    // the guard instead of arming it: the next decision click is honoured, and only a change WITHIN a stable tab arms it.
    const rebaseGuard = () => { guardSig = ''; movedAt = 0; };
    function paintHoy() {
      // K3-15 T7/S9: what is drawn is the FEED — the daemon's own day as soon as there is one, the closed test set until
      // then — and every count, every row and the marker follow that same choice.
      const feed = N.hoyFeed(hoyView);
      const counts = N.hoyCounts({ items: feed.items, truncated: hoyView ? hoyView.truncated : false });
      // the opening tab is the model's choice (the feed first) until the human picks one: before the first answer there is
      // no data to choose from, so nothing is frozen then
      hoyTabId = N.hoyTab(counts, tabChosen ? hoyTabId : null);
      const active = N.HOY_TABS.find(t => t.id === hoyTabId) || N.HOY_TABS[0];
      if (parts.summary) parts.summary.textContent = N.hoySummary(counts);
      if (parts.demo) parts.demo.hidden = !feed.demo;   // the pill is VISIBLE exactly while test data is on screen
      for (const t of N.HOY_TABS) {
        const b = byId('hoy-tab-' + t.id);
        if (!b) continue;
        const on = t.id === hoyTabId, n = counts[t.id] || 0;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.tabIndex = on ? 0 : -1;
        b.setAttribute('aria-label', `${t.title}, ${n} ${t.id === 'propuestas' ? (n === 1 ? 'espera tu sí' : 'esperan tu sí') : t.id === 'errores' ? (n === 1 ? 'aviso' : 'avisos') : (n === 1 ? 'resultado' : 'resultados')}`);
        const num = b.querySelector('.hoy-n');
        // K3-15 T1 (S3): the counter is a badge on the tab's top-right corner and 0 draws NOTHING (the tab's accessible name
        // above already says the number: the badge is a picture of it, never the only reading)
        if (num) { num.textContent = String(n); num.hidden = n === 0; }
      }
      if (parts.panel) parts.panel.setAttribute('aria-labelledby', 'hoy-tab-' + active.id);
      // the order is the page's own while the panel stays on this tab: a decided row (or a row the daemon moved) keeps
      // the place it had, so the Aprobar / Rechazar under the cursor always belongs to the proposal it was aimed at
      const settled = feedRows().map(r => (demoDecided.has(r.id) ? withDemoState(r, demoDecided.get(r.id)) : r));
      rowNodes = new Map();
      const rows = paintList(parts.list, active.id, settled.filter(r => r.tab === active.id));
      // S9: the proposals that wait are SECONDARY — their own section under the feed, and only there. The row a decision just
      // settled stays here, with its own word, so nothing slides under the pointer; its home list is still its own tab.
      const waits = active.id === 'resultados' ? settled.filter(r => r.tab === 'propuestas' && (r.pending || keptInFeed.has(r.id))) : [];
      for (const id of Array.from(keptInFeed)) if (!settled.some(r => r.id === id && r.tab === 'propuestas')) keptInFeed.delete(id);
      if (parts.secondary) parts.secondary.hidden = waits.length === 0;
      const waiting = waits.filter(r => r.pending).length;
      if (parts.secondaryN) { parts.secondaryN.textContent = String(waiting); parts.secondaryN.hidden = waiting === 0; }
      if (parts.props) paintList(parts.props, SECONDARY, waits);
      armGuard(settled);
      // the honest note under the errors, and only while an error of the test set is on screen with its two inert actions
      if (parts.fixNote) parts.fixNote.hidden = !(active.id === 'errores' && rows.some(r => r.fix));
      if (parts.empty) { parts.empty.hidden = rows.length > 0; parts.empty.textContent = N.hoyEmpty(active.id); }
      if (parts.foot) {
        const cut = counts.truncated;
        parts.foot.hidden = !cut;
        parts.foot.textContent = cut ? '«Hoy» guarda más de lo que cabe: se ven los primeros elementos.' : '';
      }
      if (parts.open) parts.open.setAttribute('aria-label', counts.pending ? `Hoy · ${counts.pending} ${counts.pending === 1 ? 'propuesta espera' : 'propuestas esperan'} tu sí` : 'Hoy');
      const flat = flatDay();                  // an empty day gives the room back, and the host hears about it
      if ((capsule.dataset.hoyEmpty === 'true') !== flat) {
        if (flat) capsule.dataset.hoyEmpty = 'true'; else delete capsule.dataset.hoyEmpty;
        if (isOpen()) report();
      }
      problem(refusal);
    }

    // ---- data ----
    // The client publishes its whole state on every change (the sessions ticker polls too), so a repaint only happens when
    // «Hoy» itself moved: a rebuild resets the list's scroll and the focused row, and nothing else may do that.
    function applyHoy(next) {
      if (!next || typeof next !== 'object' || !Array.isArray(next.items)) return;
      const sig = JSON.stringify(next.items) + (next.truncated === true ? '+' : '');
      if (sig === hoySig) return;
      hoySig = sig;
      hoyView = { items: next.items, truncated: next.truncated === true };
      if (isOpen()) paintHoy();
    }
    // `keep`: the caller already said something true (the deadline's «no sabemos») that a successful read must not erase
    function load(keep) {
      const unavailable = () => { readFrom = -1; problem(N.hoyRefusal('unavailable')); say(N.hoyRefusal('unavailable')); };
      call('agent_action', { action: 'view' }).then(v => {
        observeHoy(v);                                                // the first ask also connects the client
        const n0 = errorN;                                            // an error already there is not THIS read's answer
        readFrom = n0;
        return call('agent_action', { action: 'hoy_list' }).then(list => {
          observeHoy(list);
          const p = N.hoyReadProblem(n0, list);                       // F5: a refused or unavailable read is said
          if (p || !keep) { problem(p); if (p) say(p); }
          readFrom = -1;
        }, unavailable);
      }, unavailable);
    }
    // One view from ANY path — the command's write-time reply, a read's answer, an `agent:state` push — goes through
    // here: the day follows the daemon, and a decision is finished only by the daemon's own state (B1/B2).
    function observeHoy(view, snapshot) {
      if (!view || typeof view !== 'object') return;
      if (snapshot !== false) applyHoy(view.hoy);   // a write-time reply is the day BEFORE the command: it never replaces it
      errorN = Math.max(errorN, N.hoyErrorN(view));
      if (pending) {
        const d = pending;
        const r = N.hoyDecision(d.n0, view, d.id, d.want);
        if (r.state === 'waiting') return;
        finishDecision();
        if (r.state === 'ok') say(d.how === 'approve' ? `Aprobada: ${d.label}. Se ejecutó una vez.` : `Rechazada: ${d.label}. No se hizo nada.`);
        else { const t = N.hoyRefusal(r.code); problem(t); say(t); }
        return;
      }
      if (readFrom >= 0) {                          // a read was asked and the daemon refused it afterwards (F5)
        const p = N.hoyReadProblem(readFrom, view);
        if (p) { readFrom = -1; problem(p); say(p); }
      }
    }
    function finishDecision() {
      const d = pending;
      pending = null;
      if (d) clearTimeout(d.timer);
      hoyBusy = '';
      if (d) keptInFeed.add(d.id);   // R1-001: its slot stays until the day is drawn deliberately again (see paintHoy)
      paintHoy();
      const node = d ? rowNodes.get(d.id) : null;   // the buttons just left: keep the keyboard on the row it acted on
      // the row it decided keeps its place; if the day no longer has it at all, the keyboard lands on the first row of the
      // panel (or on the open tab), never on the body
      const next = node || (parts.list && parts.list.querySelector('.hoy-row')) || byId('hoy-tab-' + hoyTabId);
      // `preventScroll`: taking the focus back must not scroll the section and slide the rows under the pointer (R1-001)
      if (next && typeof next.focus === 'function') next.focus({ preventScroll: true });
    }
    const UNKNOWN = 'No sabemos si el daemon registró la decisión.';
    // K3-15 T7: a row of the CLOSED TEST SET decides itself, in place, and says so. No host verb, no storage, no timer: the
    // fixture is the only thing that moves, and the row keeps saying it is test data.
    function decideDemo(id, how) {
      const want = how === 'approve' ? 'approved' : 'rejected';
      demoDecided.set(id, want);
      keptInFeed.add(id);            // R1-001: the fixture keeps its slot too, so nothing slides under the pointer
      problem('');
      paintHoy();
      say(`${N.HOY_DEMO_STATE[want]}: no se envió nada al daemon.`);
      // the buttons just left; the row keeps its place, so the keyboard stays on it (and nothing scrolls under the pointer)
      const next = rowNodes.get(id) || (parts.list && parts.list.querySelector('.hoy-row')) || byId('hoy-tab-' + hoyTabId);
      if (next && typeof next.focus === 'function') next.focus({ preventScroll: true });
    }
    function decide(id, how) {
      if (hoyBusy || pending) return;
      if (!N.hoyGuardOpen(movedAt, Date.now())) return; // the rows moved this instant: this button may be another proposal's
      const row = feedRows().find(r => r.id === id);
      if (row && row.demo) { decideDemo(id, how); return; }   // test data: decided by the page, sent nowhere
      const d = { id, how, want: how === 'approve' ? 'approved' : 'rejected', label: row ? row.title : 'la propuesta', n0: errorN, timer: 0 };
      hoyBusy = id; problem(''); say(''); pending = d;
      // the deadline: silence is not a success and not a failure — say it does not know, and ask the day again
      d.timer = setTimeout(() => {
        if (pending !== d) return;
        pending = null; hoyBusy = '';
        problem(UNKNOWN); say(UNKNOWN); paintHoy(); load(true);
      }, N.HOY_WAIT_MS);
      paintHoy();
      call('agent_action', { action: how === 'approve' ? 'hoy_approve' : 'hoy_reject', id }).then(v => observeHoy(v, false), () => {
        if (pending !== d) return;
        finishDecision();
        const t = N.hoyRefusal('unavailable');
        problem(t); say(t);
      });
    }
    function focusTab() { const b = byId('hoy-tab-' + (hoyTabId || 'propuestas')); if (b && typeof b.focus === 'function') b.focus(); }
    function setOpen(on, focus) {
      if (isOpen() === on) return;
      if (on) capsule.dataset.hoy = 'open'; else delete capsule.dataset.hoy;
      if (parts.open) parts.open.setAttribute('aria-pressed', on ? 'true' : 'false');
      report();
      // closed: the day follows the daemon's own order again when it is opened, and a deliberate re-render is exactly when
      // the feed's section lets its settled rows go (R1-001 keeps them only until then)
      rowOrder.clear(); keptInFeed.clear(); rebaseGuard();
      if (!on) { problem(''); return; }
      problem(''); paintHoy(); load();
      if (focus) focusTab();
    }

    // ---- wiring (every action needs a trusted event) ----
    for (const t of N.HOY_TABS) {
      const b = byId('hoy-tab-' + t.id);
      if (!b) continue;
      b.addEventListener('click', e => {
        if (e.isTrusted !== true) return;
        tabChosen = true; hoyTabId = t.id; keptInFeed.clear(); rebaseGuard(); paintHoy(); say(`Pestaña ${t.title}. ${N.hoyEmpty(t.id)}`);
      });
      b.addEventListener('keydown', e => {
        if (e.isTrusted !== true) return;
        const to = N.hoyTabKey(e, N.HOY_TABS.findIndex(x => x.id === t.id));
        if (to === null) return;
        e.preventDefault(); e.stopPropagation();
        tabChosen = true; hoyTabId = N.HOY_TABS[to].id; keptInFeed.clear(); rebaseGuard(); paintHoy();
        const next = byId('hoy-tab-' + hoyTabId); if (next && typeof next.focus === 'function') next.focus();
        say(`Pestaña ${N.HOY_TABS[to].title}.`);
      });
    }
    if (parts.open) parts.open.addEventListener('click', e => { if (e.isTrusted !== true) return; setOpen(!isOpen(), true); });
    const homeTab = byId('home-tab');
    if (homeTab) homeTab.addEventListener('click', () => { if (isOpen()) setOpen(false, false); }, true);
    doc.addEventListener('abito:nusa-tab', () => { if (isOpen()) { setOpen(false, false); const b = byId('open-hoy'); if (b && typeof b.focus === 'function') b.focus(); } });
    doc.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || !isOpen()) return;
      setOpen(false, false);
      const b = byId('open-hoy'); if (b && typeof b.focus === 'function') b.focus();
    }, true);
    // a take-over (question, permission, finished card) hides Hoy by CSS; the title and the box must follow it back
    if (capsule) new MutationObserver(() => { if (isOpen()) { reassert(); } }).observe(capsule, { attributes: true, attributeFilter: ['data-question', 'data-card', 'data-takeover', 'data-phase', 'data-view'] });
    window.addEventListener('resize', () => { if (isOpen()) settle(); });
    try {
      const listen = window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen;
      if (listen) listen('agent:state', ev => { const p = ev && ev.payload; if (p) observeHoy(p); }).catch(() => {});
    } catch { /* optional facade */ }
    paintHoy();
  })();
  paint();
})();
