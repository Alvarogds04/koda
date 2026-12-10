'use strict';
/* K3-15 T1 (S1 · S3) · T5a (S1 · S2 raíl · S3 · S8) · T5b (S2 · R2-001 · R3-001): the browser mount of the island's two rails
   and the fold to Koda (#island-rails). Every decision is island-rails.js (window.AbitoIslandRails); this file only paints and wires:
     - the state lives on the island root as data-left / data-right (open|min) and data-fold (on|off), so the stylesheet —
       and nothing else — decides what a minimized rail looks like;
     - the LEFT rail is the Abitobots rail (S1/L16) and it is drawn from the ONE model imported verbatim from bca0437
       (window.AbitoBots): one <button> per Abitobot of that list, its face, its name and its unread count as the S3 badge on
       the icon's top-right corner, hidden at 0. Nothing here re-types the list, its faces, its rings or its counts;
     - a click on the bot that HAS a page (Finanzas, T6) opens it through the page's OWN entry point
       (window.AbitoFinanzasPage.open()) and nothing here opens anything else; the page is one canvas state (504x540), so it
       is shown with both rails at their canvas minimum, exactly as the design draws it (L19);
     - T5b (S2): the rail keeps four rows and scrolls the rest (the model's overflow()), fading the clipped edge and counting
       what does not fit in «+N» (72) / «+N más» (200). That control opens a search list of EVERY Abitobot — a text filter,
       arrows, Enter, Escape — drawn INSIDE the card beside the rail and never over the right one, and it opens a bot through
       the same press() a rail item uses: no second list, no second opener;
     - T5b (R2-001/R3-001): the rail's pressed mark is the page the island ACTUALLY shows (#capsule[data-finanzas], observed),
       never a history of clicks: a bot without a page is never marked, and closing the page clears the mark with it;
     - the rail toggles are real <button>s of index.html: aria-expanded, an accessible name in the design's own words and
       «data-tip» for the island's tooltip (S11: no decorative copy is ever drawn);
     - the fold reuses the host's OWN verbs (window.desktop.close / .expand — the same ones #header-fold and Escape use):
       no host call is added and no state is duplicated;
     - the counters are the ones the island already computes (abito:layout carries AbitoIslandLayout.statusCounts): the
       badge is drawn only while there is something to count, and the accessible name keeps the number (S3);
     - the keys `[` `]` `\` are gated by the model (trusted, unmodified, not while typing, idle expanded overview only), and
       preventDefault happens only after that gate, so a question, an approval, the chat field or the pager keep theirs. */
(function () {
  const R = window.AbitoIslandRails, doc = document;
  const capsule = doc.getElementById('capsule'), rails = doc.getElementById('island-rails');
  if (!R || !capsule || !rails) return;
  const $ = id => doc.getElementById(id);
  const island = $('island'), foldBtn = $('rail-fold'), botsList = $('abitobots-list');
  const railEl = $('abitobots-rail'), moreBtn = $('abitobots-more');
  const findEl = $('abitobots-search'), findInput = $('abitobots-find'), foundEl = $('abitobots-found'), noneEl = $('abitobots-none');
  const btn = { left: $('rail-left'), right: $('rail-right') };
  const bdg = { left: $('rail-left-badge'), right: $('rail-right-badge') };
  // the ONE Abitobot with a main page today (S8, T6): its id and nothing else opens the page
  const PAGES = Object.freeze({ finanzas: 'Finanzas' });
  // ONE state, read back from the root it lives on: a reload, or another mount, never disagrees with the attributes
  let state = R.state({ left: capsule.dataset.left, right: capsule.dataset.right });
  let counts = { active: 0, waiting: 0 };
  // S2: the search list's own state (open, the text in the field, the active row) — the ROWS come from the model every time
  let finder = { open: false, query: '', cursor: 0, ids: [] };
  // S2/T5c (the T5b review's first advisory): the four-row limit is the MODEL's ONE number, so the mount publishes it to the
  // layout as --ab-visible and the stylesheet's clamp is computed from it. Changing RAIL_VISIBLE changes the drawn clamp and
  // the «+N» count together; nothing in the CSS repeats the 4.
  if (railEl) { try { railEl.style.setProperty('--ab-visible', String(R.RAIL_VISIBLE)); } catch { /* old engines: the CSS fallback holds */ } }
  const host = () => (window.desktop && typeof window.desktop === 'object' ? window.desktop : null);
  const phase = () => capsule.dataset.phase || 'compact';
  const model = () => (window.AbitoBots && typeof window.AbitoBots.bots === 'function' ? window.AbitoBots : null);

  function paintCounts() {
    const spec = { left: R.badge(counts.active), right: R.badge(counts.waiting) };
    const names = { left: R.countLabel(counts.active, 'activa', 'activas'), right: R.countLabel(counts.waiting, 'espera', 'esperan') };
    for (const rail of R.RAILS) {
      const el = bdg[rail], b = spec[rail], b2 = btn[rail];
      if (el) { el.hidden = !b.show; el.textContent = b.show ? b.text : ''; }
      if (b2) {
        const label = R.labels(state, phase())[rail].label;
        const name = R.withCount(label, names[rail]);
        b2.setAttribute('aria-label', name);
        b2.setAttribute('data-tip', name); // the island's own tooltip (island-layout.js moves titles to data-tip inside #island)
      }
    }
  }

  // ---- the LEFT rail: one item per Abitobot, straight from the model -------------------------------------------------------
  const el = (tag, cls, text) => { const n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  function railItem(B, bot) {
    const item = el('button', 'ab-item');
    item.type = 'button';
    item.dataset.id = bot.id;
    if (PAGES[bot.id]) item.dataset.page = PAGES[bot.id];
    item.setAttribute('aria-pressed', 'false');
    const ico = el('span', 'ab-ico');
    const disc = el('span', 'ab-disc', B.avatarFor(bot));
    disc.setAttribute('aria-hidden', 'true');
    const ring = B.ringFor(bot);
    if (ring) disc.dataset.ring = ring;
    const unread = B.unreadFor(bot);
    const badge = el('span', 'ab-badge', unread ? String(unread) : '');
    badge.setAttribute('aria-hidden', 'true');
    badge.hidden = !unread; // S3: nothing is drawn at 0 — not even a «0»
    ico.append(disc, badge);
    const name = el('span', 'ab-name', B.clean(bot.name, 80));
    item.append(ico, name);
    const word = B.RING_WORD[ring] || '';
    item.setAttribute('aria-label', [name.textContent, word, unread ? `${unread} sin leer` : ''].filter(Boolean).join(' · '));
    item.title = name.textContent; // island-layout.js moves it to data-tip (the island's tooltip) inside #island
    item.addEventListener('click', e => { if (e.isTrusted !== true) return; press(bot.id); });
    return item;
  }
  function paintBots() {
    const B = model();
    if (!botsList || !B) return;
    const list = B.bots();
    botsList.replaceChildren(...list.map(bot => railItem(B, bot)));
    paintMore(list.length);
    paintScrollEnd();
    paintPressed();
  }
  /**
   * T5c (the T5b review's advisory): the clipped-edge fade belongs to the edge that really hides rows. The rail publishes
   * WHERE its list is scrolled — `data-scroll-end` — and the stylesheet keys the gradient on it, so at the end of the list
   * nothing dims the last row. Recomputed when the list is painted and on every scroll of the list: no polling, no timer.
   */
  function paintScrollEnd() {
    if (!railEl || !botsList) return;
    const at = botsList.scrollTop + botsList.clientHeight >= botsList.scrollHeight - 1;
    const value = at ? 'true' : 'false';
    if (railEl.dataset.scrollEnd !== value) railEl.dataset.scrollEnd = value;
  }
  /**
   * S2: the overflow control and the rail's own «it does not fit» flag, both straight from the model — the rail never
   * measures itself, and the number it draws is the one the fade and the search list agree on. With nothing hidden the
   * control is not drawn at all (and a search list that was open goes with it).
   */
  function paintMore(total) {
    const over = R.overflow(total);
    if (railEl) railEl.setAttribute('data-overflow', over.show ? 'true' : 'false');
    if (!moreBtn) return;
    moreBtn.hidden = !over.show;
    if (!over.show) { closeFind(false); return; }
    const disc = moreBtn.querySelector('.ab-disc'), label = moreBtn.querySelector('.ab-name');
    if (disc) disc.textContent = over.word;
    if (label) label.textContent = over.label;
    // the accessible name keeps what the disc cannot say at the 72 track, and it is the same number
    moreBtn.setAttribute('aria-label', over.label);
    moreBtn.title = over.label;
  }
  /**
   * R2-001: the rail's mark IS the page the island shows — #capsule[data-finanzas] is the one truth (finanzas-page.js owns
   * it) and the stylesheet keys on the very same attribute — so it is never a history of clicks. Only a bot that has a page
   * can be marked, and closing the page (its «Volver», Escape, the island folding) clears the mark with no second path.
   * R3-001: a bot without a page is not marked at all, so a click on it can never leave a page open under a wrong selection.
   */
  function paintPressed() {
    if (!botsList) return;
    const shown = capsule.dataset.finanzas === 'open';
    for (const item of botsList.querySelectorAll('.ab-item')) {
      const marked = shown && !!item.dataset.page;
      item.setAttribute('aria-pressed', marked ? 'true' : 'false');
    }
  }
  /** A press marks nothing by itself: it asks the ONE opener for the bot's page, and the mark follows what is shown. */
  function press(id) {
    const item = botsList ? botsList.querySelector(`.ab-item[data-id="${id}"]`) : null;
    if (!item) return false;
    const page = window.AbitoFinanzasPage;
    // R3-001: a bot without a page does nothing visible — no mark, no page, no card movement
    if (!item.dataset.page || !page || typeof page.open !== 'function') return false;
    // L19: the page is the 504x540 canvas state and the design shows it with both rails at their minimum
    if (state.left !== 'min' || state.right !== 'min') {
      state = { left: 'min', right: 'min' };
      paint();
    }
    const drawn = page.open() !== false;
    paintPressed();
    return drawn;
  }

  // ---- S2: the search list of every Abitobot -------------------------------------------------------------------------------
  const optionId = index => `abopt-${index}`;
  function findRow(B, bot, index) {
    const row = el('button', 'ab-opt');
    row.type = 'button';
    row.id = optionId(index);
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', index === finder.cursor ? 'true' : 'false');
    row.dataset.id = bot.id;
    const ico = el('span', 'ab-opt-ico');
    const disc = el('span', 'ab-disc', B.avatarFor(bot));
    disc.setAttribute('aria-hidden', 'true');
    const ring = B.ringFor(bot);
    if (ring) disc.dataset.ring = ring;
    const unread = B.unreadFor(bot);
    const badge = el('span', 'ab-badge', unread ? String(unread) : '');
    badge.setAttribute('aria-hidden', 'true');
    badge.hidden = !unread; // S3: nothing is drawn at 0
    ico.append(disc, badge);
    const name = el('span', 'ab-opt-name', B.clean(bot.name, 80));
    row.append(ico, name);
    const word = B.RING_WORD[ring] || '';
    row.setAttribute('aria-label', [name.textContent, word, unread ? `${unread} sin leer` : ''].filter(Boolean).join(' · '));
    row.addEventListener('click', e => { if (e.isTrusted !== true) return; choose(bot.id); });
    return row;
  }
  /** The rows are ALWAYS the model's — filtered by the pure searchBots(), never a second list kept here. */
  function paintFind() {
    const B = model();
    if (!foundEl || !B) return;
    const rows = R.searchBots(B.bots(), finder.query);
    finder.ids = rows.map(bot => bot.id);
    finder.cursor = rows.length ? Math.max(0, Math.min(finder.cursor, rows.length - 1)) : -1;
    foundEl.replaceChildren(...rows.map((bot, index) => findRow(B, bot, index)));
    foundEl.hidden = rows.length === 0;
    if (noneEl) noneEl.hidden = rows.length > 0;
    if (!findInput) return;
    findInput.setAttribute('aria-expanded', finder.open ? 'true' : 'false');
    if (finder.cursor >= 0) findInput.setAttribute('aria-activedescendant', optionId(finder.cursor));
    else findInput.removeAttribute('aria-activedescendant');
  }
  function closeFind(back) {
    if (!finder.open) return false;
    finder = { open: false, query: '', cursor: 0, ids: [] };
    if (findEl) findEl.hidden = true;
    if (findInput) { findInput.value = ''; findInput.setAttribute('aria-expanded', 'false'); findInput.removeAttribute('aria-activedescendant'); }
    if (moreBtn) moreBtn.setAttribute('aria-expanded', 'false');
    if (back && moreBtn && typeof moreBtn.focus === 'function') { try { moreBtn.focus({ preventScroll: true }); } catch { /* old engines */ } }
    return true;
  }
  function openFind() {
    if (!findEl || !moreBtn || moreBtn.hidden) return;
    finder = { open: true, query: '', cursor: 0, ids: [] };
    findEl.hidden = false;
    if (findInput) findInput.value = '';
    moreBtn.setAttribute('aria-expanded', 'true');
    paintFind();
    if (findInput && typeof findInput.focus === 'function') findInput.focus();
  }
  /** S2: choosing a row is the SAME act as pressing its rail item — one opener (press), never a second one. */
  function choose(id) {
    closeFind(false);
    if (!press(id) && moreBtn && typeof moreBtn.focus === 'function') { try { moreBtn.focus({ preventScroll: true }); } catch { /* old engines */ } }
  }

  function paint() {
    const a = R.attrs(state, phase());
    if (capsule.dataset.left !== a.left) capsule.dataset.left = a.left;
    if (capsule.dataset.right !== a.right) capsule.dataset.right = a.right;
    if (capsule.dataset.fold !== a.fold) capsule.dataset.fold = a.fold;
    const lb = R.labels(state, phase());
    for (const rail of R.RAILS) {
      const b = btn[rail];
      if (!b) continue;
      b.setAttribute('aria-expanded', String(lb[rail].expanded));
    }
    if (foldBtn) { foldBtn.setAttribute('aria-expanded', String(lb.fold.expanded)); foldBtn.setAttribute('aria-label', lb.fold.label); foldBtn.setAttribute('data-tip', lb.fold.label); }
    // the tracks are the canvas' own numbers (72 | 360 | 200): the stylesheet only consumes them and island.js reads the SAME
    // state for the one box it reports, so the drawn card and the native input region can never disagree
    const w = R.railWidths(state);
    capsule.style.setProperty('--rail-left', `${w.left}px`);
    capsule.style.setProperty('--rail-right', `${w.right}px`);
    paintCounts();
    // T5c: the rail's own clamp depends on the row height of ITS track (50 minimized, 40 open) and on the card it is drawn in,
    // so where the list ends is re-read every time the rail is painted; a folded island has no drawn list and no fade either
    paintScrollEnd();
  }

  // ---- the two rails: one function per action, shared by the keys and the buttons --------------------------------------
  function setRail(rail) {
    state = R.toggle(state, rail);
    paint();
  }
  // ---- the fold: the host's own close / expand, with the focus moved where the island goes ------------------------------
  function setFold() {
    const d = host();
    const wasExpanded = phase() === 'expanded';
    const hadFocus = !!doc.activeElement && island && island.contains(doc.activeElement);
    const done = () => {
      paint();
      // focus follows the view: the folded island is the compact disc's own button; opening it back returns to the fold
      const to = wasExpanded ? $('island-toggle') : foldBtn;
      if (hadFocus && to && typeof to.focus === 'function' && !to.hidden) { try { to.focus({ preventScroll: true }); } catch { /* old engines */ } }
    };
    if (wasExpanded) { if (d && typeof d.close === 'function') d.close().then(done, paint); else paint(); return; }
    if (d && typeof d.expand === 'function') d.expand().then(done, paint); else paint();
  }
  const act = what => (what === 'fold' ? setFold() : setRail(what));

  for (const rail of R.RAILS) {
    const b = btn[rail];
    if (!b) continue;
    b.addEventListener('click', e => { if (e.isTrusted !== true) return; setRail(rail); });
  }
  if (foldBtn) foldBtn.addEventListener('click', e => { if (e.isTrusted !== true) return; setFold(); });
  // ---- S2: the overflow control toggles the search list, and every key of that list is handled where it is typed -------
  // T5c: the clipped-edge fade follows the list's scroll position (paintScrollEnd), never a timer
  if (botsList) botsList.addEventListener('scroll', paintScrollEnd, { passive: true });
  if (moreBtn) moreBtn.addEventListener('click', e => { if (e.isTrusted !== true) return; if (finder.open) closeFind(true); else openFind(); });
  if (findInput) {
    // the filter: the model folds case and accents and returns the rows, the mount only paints them
    findInput.addEventListener('input', () => { finder.query = findInput.value; finder.cursor = 0; paintFind(); });
    findInput.addEventListener('keydown', e => {
      if (e.isComposing) return;
      const key = e.key;
      if (key === 'ArrowDown' || key === 'ArrowUp') {
        if (!finder.ids.length) return;
        e.preventDefault();
        const step = key === 'ArrowDown' ? 1 : -1;
        finder.cursor = Math.max(0, Math.min(finder.ids.length - 1, finder.cursor + step));
        paintFind();
        const row = foundEl ? foundEl.querySelector(`#${optionId(finder.cursor)}`) : null;
        if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (key === 'Enter') {
        const id = finder.ids[finder.cursor];
        if (!id) return;
        e.preventDefault();
        choose(id);
        return;
      }
      if (key === 'Escape') {
        // the list closes and the focus goes back to the control: the island's own Escape (fold) never runs behind it
        e.preventDefault();
        e.stopPropagation();
        closeFind(true);
        return;
      }
      if (key === 'Tab') closeFind(false);
    });
  }

  // the keys: the model's gate runs BEFORE preventDefault, so nothing is ever swallowed from the cards or a text field
  doc.addEventListener('keydown', e => {
    const what = R.key(e, { typing: R.isTyping(doc.activeElement), phase: phase(), view: capsule.dataset.view, card: capsule.dataset.card,
      question: capsule.dataset.question, takeover: capsule.dataset.takeover, finanzas: capsule.dataset.finanzas });
    if (!what) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    act(what);
  });

  // the counters: the island already publishes AbitoIslandLayout.statusCounts after every snapshot (island-layout.js)
  doc.addEventListener('abito:layout', e => {
    const c = e.detail && e.detail.counts;
    counts = { active: Number.isFinite(c && c.active) ? c.active : 0, waiting: Number.isFinite(c && c.waiting) ? c.waiting : 0 };
    paintCounts();
  });
  // the fold mirrors the phase the host publishes (never a second truth): folding elsewhere (Escape, #header-fold, the
  // inactivity rule) keeps this control's label and state honest
  if (typeof MutationObserver === 'function') new MutationObserver(paint).observe(capsule, { attributes: true, attributeFilter: ['data-phase'] });
  // R2-001: the mark follows the page the island SHOWS (finanzas-page.js publishes and removes #capsule[data-finanzas]):
  // observed, never polled, and no second close path
  if (typeof MutationObserver === 'function') new MutationObserver(paintPressed).observe(capsule, { attributes: true, attributeFilter: ['data-finanzas'] });
  paintBots();
  paint();
})();
