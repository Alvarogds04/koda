'use strict';
/* K3-15 T1 (S1 · S3): the browser mount of the island's two rails and the fold to Koda (#island-rails).
   Every decision is island-rails.js (window.AbitoIslandRails); this file only paints and wires:
     - the state lives on the island root as data-left / data-right (open|min) and data-fold (on|off), so the stylesheet —
       and nothing else — decides what a minimized rail looks like;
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
  const island = $('island'), foldBtn = $('rail-fold');
  const btn = { left: $('rail-left'), right: $('rail-right') };
  const bdg = { left: $('rail-left-badge'), right: $('rail-right-badge') };
  // ONE state, read back from the root it lives on: a reload, or another mount, never disagrees with the attributes
  let state = R.state({ left: capsule.dataset.left, right: capsule.dataset.right });
  let counts = { active: 0, waiting: 0 };
  const host = () => (window.desktop && typeof window.desktop === 'object' ? window.desktop : null);
  const phase = () => capsule.dataset.phase || 'compact';
  const total = () => (island && island.clientWidth > 0 ? island.clientWidth : 720);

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
    // the widths are the A+E model's own numbers (never a second width model): the stylesheet only consumes them
    const w = R.railWidths(total(), state);
    if (w) {
      capsule.style.setProperty('--rail-left', `${w.left}px`);
      capsule.style.setProperty('--rail-right', `${w.right}px`);
    }
    paintCounts();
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

  // the keys: the model's gate runs BEFORE preventDefault, so nothing is ever swallowed from the cards or a text field
  doc.addEventListener('keydown', e => {
    const what = R.key(e, { typing: R.isTyping(doc.activeElement), phase: phase(), view: capsule.dataset.view, card: capsule.dataset.card,
      question: capsule.dataset.question, takeover: capsule.dataset.takeover });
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
  paint();
})();
