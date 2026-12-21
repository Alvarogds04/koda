'use strict';
/* K3-12 T8 · browser mount of the Abitobots rail (#bots): the artboard's direction B (design/abitobots/03-isla-b-raiz.html,
   frames 1 · 2 · 2b) inside the real island. All decisions come from the pure model (island-abitobots.js, window.AbitoBots);
   this file only DRAWS them — every string goes through the model's `clean` and is written with textContent, so no data can
   ever become markup — and it wires the discs, the @ / skill popup and the keyboard. Every action needs a trusted event.
   It asks the host for NOTHING about the family (JC-36/38/39 have no engine yet): the only call is `island_shape`, because
   #island is sized inline by island.js and the grown 300 box would otherwise take no clicks in its lower half (same report
   «Hoy» makes). */
/* K3-15 T5a · PROVENANCE (imported verbatim, never merged and never cherry-picked). Commit
   bca043749c00b6f2877701e09658d616cade6c36 (K3-12 slice 2, native review review-ad49623767e80d40, ancestor bd1fa84),
   imported on 2026-12-10 with `git show bca0437:<path>`, three files and no others:
     apps/desktop-tauri/frontend/island-abitobots.js
     apps/desktop-tauri/frontend/island-abitobots-mount.js
     apps/desktop-tauri/test-node/fixtures/abitobots-draft-fixtures.json
   at the coordinator's and the human's authorization (odd/tasks/k3-15-isla-consola.md L16). This provenance comment is the
   ONLY difference from those bytes. The island's left rail (island-rails-mount.js) is drawn from the MODEL
   (island-abitobots.js, window.AbitoBots) as the ONE source of the Abitobots list; this mount — K3-12's own full view — is
   imported with it and stays inert until that view (#bots) exists in the island. */
(function () {
  const B = window.AbitoBots, doc = document;
  const root = doc.getElementById('bots');
  if (!B || !root) return;
  const capsule = doc.getElementById('capsule');
  const island = doc.getElementById('island');
  const $ = id => doc.getElementById(id);
  const byId = { rail: $('bots-rail'), main: $('bots-main'), face: $('bots-face'), name: $('bots-name'), role: $('bots-role'),
    model: $('bots-model'), log: $('bots-log'), comp: $('bots-comp'), pop: $('bots-pop'), input: $('bots-input'),
    live: $('bots-live'), open: $('open-bots'), title: $('nusa-title') };
  if (!byId.rail || !byId.log || !byId.input || !byId.pop) return;
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const invoke = window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke;
  const BOTS_GROWN = 300, NOTCH_FLAT = 150;
  let selected = 'finanzas';   // the artboard opens on the bot that waits for you
  let popup = null, cursor = 0, titleBack = '', shapeTimer = 0, items = [];
  const isOpen = () => !!capsule && capsule.dataset.bots === 'open';
  const say = text => { if (byId.live) byId.live.textContent = text || ''; };
  const osCalm = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const reduced = () => doc.documentElement.dataset.motion === 'reduce' || osCalm();

  // ---- the grown box, reported to the host (the one thing the page cannot let island.js decide here) ----
  const box = () => { const r = island ? island.getBoundingClientRect() : null; return r && r.width > 0 ? { w: Math.round(r.width), h: Math.round(r.height) } : { w: 720, h: isOpen() ? BOTS_GROWN : NOTCH_FLAT }; };
  const shape = (settled, size) => { if (!invoke) return; try { invoke('island_shape', { payload: { w: size.w, h: size.h, settled } }).catch(() => {}); } catch { /* optional bridge */ } };
  const settle = () => { clearTimeout(shapeTimer); shape(true, box()); };
  function report(open) {
    if (!invoke) return;
    shape(false, { w: 720, h: open ? BOTS_GROWN : NOTCH_FLAT });
    clearTimeout(shapeTimer);
    shapeTimer = setTimeout(settle, reduced() ? 0 : 340);
  }

  // ---- the notch's own title: it says what the notch is showing, and island.js repaints it ----
  function paintTitle() {
    if (!byId.title) return;
    if (!isOpen()) { if (titleBack) { byId.title.textContent = titleBack; titleBack = ''; } return; }
    if (!titleBack) titleBack = byId.title.textContent || 'Inicio';
    byId.title.textContent = 'Bots';
  }

  // ---- paint: the rail (one 32px disc per contact, the ring as CSS, the unread count) ----
  function railItem(bot) {
    const item = el('button', 'bots-item');
    item.type = 'button';
    item.dataset.id = bot.id;
    item.setAttribute('aria-pressed', bot.id === selected ? 'true' : 'false');
    const disc = el('span', 'bots-disc', B.avatarFor(bot));
    disc.setAttribute('aria-hidden', 'true');
    const ring = B.ringFor(bot);
    if (ring) disc.dataset.ring = ring;
    item.append(disc);
    const unread = B.unreadFor(bot);
    if (unread) { const badge = el('span', 'bots-badge', String(unread)); badge.setAttribute('aria-hidden', 'true'); item.append(badge); }
    const word = B.RING_WORD[B.ringFor(bot)] || '';
    item.setAttribute('aria-label', [B.clean(bot.name, 40), word, unread ? `${unread} sin leer` : ''].filter(Boolean).join(' · '));
    item.addEventListener('click', e => { if (e.isTrusted !== true) return; select(bot.id); });
    return item;
  }
  function paintRail() {
    byId.rail.replaceChildren(...B.bots().map(railItem));
  }
  function paintPressed() {
    for (const item of byId.rail.querySelectorAll('.bots-item')) item.setAttribute('aria-pressed', item.dataset.id === selected ? 'true' : 'false');
  }

  // ---- paint: the head (face, name, what it is, the model) ----
  function paintHead() {
    const bot = B.findBot(selected);
    if (byId.face) {
      byId.face.textContent = B.avatarFor(bot);
      const ring = B.ringFor(bot);
      if (ring) byId.face.dataset.ring = ring; else delete byId.face.dataset.ring;
    }
    if (byId.name) byId.name.textContent = B.clean(bot && bot.name, 80);
    if (byId.role) byId.role.textContent = B.clean(bot && bot.role, 120);
    if (byId.model) { byId.model.textContent = B.modelLine(bot); byId.model.hidden = byId.model.textContent === ''; }
  }

  // ---- paint: the log (bubbles and the artboard's install card) ----
  function installCard(m) {
    const bot = B.findBot(selected);
    const card = el('div', 'bots-card');
    card.append(el('b', 'bots-card-t', `Instalar ${B.clean(bot && bot.name, 40)}`));
    for (const row of B.installRows(m.install)) {
      const line = el('div', 'bots-row');
      const left = el('span', 'bots-grow');
      left.append(el('span', 'bots-b', row.name), el('span', 'bots-sub', ` · ${row.detail}`));
      line.append(left, el('span', 'bots-chip', row.chip));
      card.append(line);
    }
    const bar = el('span', 'bots-bar');
    const fill = el('i', 'bots-fill');
    const pct = Number.isFinite(m.percent) ? Math.max(0, Math.min(100, m.percent)) : 0;
    fill.style.width = `${pct}%`;
    bar.append(fill);
    card.append(bar, el('span', 'bots-note', B.installNote(m.install)));
    return card;
  }
  function message(m, bot) {
    const msg = el('div', 'bots-msg');
    msg.dataset.me = m.me === true ? 'true' : 'false';
    if (m.me !== true) {
      const face = el('span', 'bots-disc bots-msg-face', B.avatarFor(bot));
      face.setAttribute('aria-hidden', 'true');
      msg.append(face);
    }
    const bubble = el('div', 'bots-bubble');
    if (m.me !== true && m.who) bubble.append(el('span', 'bots-who', B.clean(m.who, 40)));
    const line = el('p', 'bots-text');
    const parts = Array.isArray(m.parts) ? m.parts : [];
    for (const part of parts) {
      const text = B.clean(part.t, 400);
      line.append(part.men ? el('span', 'bots-mark', text) : doc.createTextNode(text));
    }
    bubble.append(line);
    if (m.sub) bubble.append(el('span', 'bots-sub', B.clean(m.sub, 200)));
    if (m.at) bubble.title = B.stamp(m.at);
    msg.append(bubble);
    return msg;
  }  function paintLog() {
    const bot = B.findBot(selected);
    const rows = B.logFor(selected);
    if (!rows.length) { byId.log.replaceChildren(el('p', 'bots-empty', 'Todavía no hablaste con este bot.')); return; }
    const nodes = rows.map(m => (m.card === 'install' ? installCard(m) : message(m, bot)));
    byId.log.replaceChildren(...nodes);
    byId.log.scrollTop = byId.log.scrollHeight;
  }

  // ---- paint: the popup above the composer (@ mentions and / skills) ----
  function paintPopup() {
    const bot = B.findBot(selected);
    const groups = popup && popup.kind ? B.popupGroups(popup, bot) : [];
    byId.pop.replaceChildren();
    items = [];
    const open = groups.length > 0;
    byId.pop.hidden = !open;
    byId.input.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open) return;
    for (const group of groups) {
      byId.pop.append(el('p', 'bots-pop-h', B.clean(group.title, 60)));
      for (const item of group.items) {
        const row = el('button', 'bots-pop-o');
        row.type = 'button';
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', items.length === cursor ? 'true' : 'false');
        row.dataset.kind = item.kind;
        row.append(el('span', 'bots-pop-k', item.kind === 'skill' ? '/' : '@'));
        row.append(el('span', 'bots-pop-l', item.label));
        if (item.detail) row.append(el('span', 'bots-pop-d', item.detail));
        row.addEventListener('click', e => { if (e.isTrusted !== true) return; pick(item); });
        byId.pop.append(row);
        items.push(item);
      }
    }
    const chosen = byId.pop.querySelectorAll('.bots-pop-o')[cursor];
    if (chosen) chosen.setAttribute('aria-selected', 'true');
  }
  function moveCursor(delta) {
    const rows = byId.pop.querySelectorAll('.bots-pop-o');
    if (!rows.length) return;
    cursor = Math.max(0, Math.min(rows.length - 1, cursor + delta));
    rows.forEach((r, i) => r.setAttribute('aria-selected', i === cursor ? 'true' : 'false'));
    if (rows[cursor].scrollIntoView) rows[cursor].scrollIntoView({ block: 'nearest' });
  }
  function pick(item) {
    const r = B.applyPick(byId.input.value, popup, item);
    byId.input.value = r.text;
    popup = B.popupFor(r.text, r.caret);
    cursor = 0;
    try { byId.input.setSelectionRange(r.caret, r.caret); } catch { /* older WebKit */ }
    paintPopup();
    say(`${item.label} elegido.`);
  }

  // ---- one place that shows and hides the view ----
  function paintAll() { paintHead(); paintLog(); paintPopup(); paintPressed(); }
  function focusFirst() {
    const item = byId.rail.querySelector(`.bots-item[data-id="${selected}"]`) || byId.rail.querySelector('.bots-item');
    if (item && item.focus) item.focus();
  }
  function select(id) {
    if (id === selected) return;
    selected = id;
    popup = null;
    cursor = 0;
    byId.input.value = '';
    paintAll();
    const bot = B.findBot(selected);
    say(`Chat con ${B.clean(bot && bot.name, 40)}. ${B.permLine(bot)}.`);
  }
  function setOpen(on, focus) {
    if (!capsule || isOpen() === on) return;
    if (on) capsule.dataset.bots = 'open'; else delete capsule.dataset.bots;
    if (byId.open) byId.open.setAttribute('aria-pressed', on ? 'true' : 'false');
    report(on);
    // the island keeps ONE view at a time: «Hoy» listens to this and closes itself (and this closes itself on abito:hoy-open)
    try { doc.dispatchEvent(new CustomEvent('abito:bots-open', { detail: { open: on } })); } catch { /* no CustomEvent: nothing to announce */ }
    paintTitle();
    if (on) { popup = null; cursor = 0; paintAll(); if (focus) focusFirst(); }
    else { popup = null; paintPopup(); say(''); }
  }

  // ---- wiring (every action needs a trusted event) ----
  paintRail();
  paintAll();
  if (byId.open) byId.open.addEventListener('click', e => { if (e.isTrusted !== true) return; setOpen(!isOpen(), true); });
  byId.input.addEventListener('input', () => { popup = B.popupFor(byId.input.value, byId.input.selectionStart); cursor = 0; paintPopup(); });
  byId.input.addEventListener('click', e => {
    if (e.isTrusted !== true) return;
    popup = B.popupFor(byId.input.value, byId.input.selectionStart); cursor = 0; paintPopup();
  });
  byId.input.addEventListener('keydown', e => {
    if (e.isTrusted !== true) return;
    if (!popup || !popup.kind) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); moveCursor(e.key === 'ArrowDown' ? 1 : -1); return; }
    if (e.key === 'Enter' || e.key === 'Tab') {
      if (!items[cursor]) return;
      e.preventDefault();
      pick(items[cursor]);
    }
  });
  const homeTab = $('home-tab');
  if (homeTab) homeTab.addEventListener('click', () => { if (isOpen()) setOpen(false, false); }, true);
  doc.addEventListener('abito:nusa-tab', () => { if (isOpen()) setOpen(false, false); });
  doc.addEventListener('abito:hoy-open', e => { if (e && e.detail && e.detail.open === true && isOpen()) setOpen(false, false); });
  doc.addEventListener('keydown', e => {
    if (!isOpen()) return;
    if (e.key !== 'Escape') {
      // the pager behind the panel must never walk on an arrow key: it is not on screen (island-nusa-mount.js reads its own state)
      if (doc.activeElement !== byId.input && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) e.stopPropagation();
      return;
    }
    if (popup && popup.kind) { popup = null; paintPopup(); e.preventDefault(); return; }
    setOpen(false, false);
    if (byId.open && byId.open.focus) byId.open.focus();
  }, true);
  if (capsule && typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (isOpen()) paintTitle(); })
      .observe(capsule, { attributes: true, attributeFilter: ['data-hoy', 'data-view', 'data-phase', 'data-takeover', 'data-card'] });
  }
  // island.js / island-nusa-mount.js repaint #nusa-title on their own events: while this view is open it says so, and the
  // observer puts the word back instead of racing for it (the guard stops it from re-entering on its own write).
  if (byId.title && typeof MutationObserver === 'function') {
    new MutationObserver(() => { if (isOpen() && byId.title.textContent !== 'Bots') byId.title.textContent = 'Bots'; })
      .observe(byId.title, { childList: true, characterData: true, subtree: true });
  }
  window.addEventListener('resize', () => { if (isOpen()) settle(); });
  paintTitle();
})();
