'use strict';
/* K3-15 T1 (S1 · S3) «Isla Consola»: the two rails of the expanded island and the fold to Koda.
   Pure view-model first (Node-testable, no DOM): the state of each rail (open|min), the data-* attributes that carry it, the
   labels and aria the three controls show, the keys `[` `]` `\` with their gates, the S3 counter rule and the rail widths —
   the widths come from AbitoIslandLayout.columnWidths (the A+E model this island already draws with), never from a second
   width model. The DOM lives in island-rails-mount.js. Loaded as a classic script (window.AbitoIslandRails) and by
   test-node/island-rails-check.cjs, and required by nothing else: no host verb is added and no state is duplicated. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const layout = isNode ? require('./island-layout.js') : root.AbitoIslandLayout;
  const api = factory(layout);
  if (isNode) module.exports = api;
  else root.AbitoIslandRails = Object.freeze(api);
})(typeof self !== 'undefined' ? self : this, L => {
  const RAILS = Object.freeze(['left', 'right']);
  const OPEN = 'open';
  const MIN = 'min';
  // A minimized rail keeps exactly its own toggle: the freed room goes to the centre (railWidths), never to a second rail.
  const MIN_W = 24;
  // «Abrir/Mín» names: the design's own words (left = Minikodas, right = the queue), S11 keeps them out of the screen's copy:
  // they only ever reach an accessible name and the island's own tooltip.
  const NAME = Object.freeze({ left: 'Minikodas', right: 'la cola' });
  const FOLD_ON = 'Desplegar la isla desde Koda';
  const FOLD_OFF = 'Minimizar todo a Koda';

  const isRail = rail => rail === 'left' || rail === 'right';
  /** The state of the two rails, from anything: a missing or unknown value is the open rail (never a guessed collapse). */
  const state = o => ({ left: o && o.left === MIN ? MIN : OPEN, right: o && o.right === MIN ? MIN : OPEN });
  /** One rail toggled; an unknown rail changes nothing. */
  function toggle(o, rail) {
    const s = state(o);
    return isRail(rail) ? { ...s, [rail]: s[rail] === MIN ? OPEN : MIN } : s;
  }
  /** Folded to Koda = the island is not expanded. Derived from the phase the host already publishes, never a second truth. */
  const folded = phase => phase !== 'expanded';
  /** The three data-* attributes of the island root. */
  const attrs = (o, phase) => ({ ...state(o), fold: folded(phase) ? 'on' : 'off' });
  /** The aria each control shows. `expanded` is aria-expanded; `label` is its accessible name. */
  function labels(o, phase) {
    const s = state(o);
    const rail = id => ({ expanded: s[id] === OPEN, label: `${s[id] === OPEN ? 'Minimizar' : 'Ampliar'} ${NAME[id]}` });
    const fold = folded(phase);
    return { left: rail('left'), right: rail('right'), fold: { expanded: !fold, label: fold ? FOLD_ON : FOLD_OFF } };
  }

  // ---- S3: the counter rides the icon's top-right corner, and 0 draws nothing --------------------------------------------
  const BADGE_MAX = 99;
  /** `{ show, text }` for a count: shown only while there is something to count, capped so the badge never grows. */
  function badge(n) {
    const v = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    return { show: v > 0, text: v > BADGE_MAX ? `${BADGE_MAX}+` : String(v) };
  }
  /** The count as the design writes it («1 activa», «3 esperan»), or '' when there is none to say. */
  function countLabel(n, one, many) {
    const v = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    return v ? `${v} ${v === 1 ? one : many}` : '';
  }
  /** The accessible name keeps the count the badge draws (the 16px badge is a picture; the name is the reading). */
  const withCount = (label, count) => (count ? `${label} · ${count}` : label);

  // ---- the widths: the A+E model decides, this only says what a minimized rail releases -----------------------------------
  /**
   * The rail widths for a total inner width. Open rails take the numbers columnWidths already gives (status / blobs); a
   * minimized one takes MIN_W and the centre receives exactly what those two released, never less than the model's minimum.
   * K3-15 T10b (S15): the card is the 504 canvas now, and the A+E centre's 330 minimum cannot sit next to both columns in it —
   * that is what `fits:false` says (the three columns are the rails' own job in T5, and the canvas overview draws the Nusa body).
   * The two rails' OWN tracks never depend on that: a minimized rail is still exactly its 24px toggle strip, so the widths are
   * published either way and only the room a collapse hands to the centre is the model's to grant.
   */
  function railWidths(total, o) {
    if (!L || typeof L.columnWidths !== 'function') return null;
    const base = L.columnWidths(total, false);
    if (!base) return null;
    const s = state(o);
    // columnWidths keeps the model's own column numbers even when it answers `fits:false`, but it zeroes the centre and blobs
    // there; the right rail's open column falls back to the model's preferred blob column.
    const pref = L.W && Number.isFinite(L.W.blobsPref) ? L.W.blobsPref : 0;
    const open = { left: base.status, right: base.blobs > 0 ? base.blobs : pref };
    const left = s.left === MIN ? MIN_W : open.left;
    const right = s.right === MIN ? MIN_W : open.right;
    if (base.fits !== true) return { left, right, centre: base.centre, gap: base.gap, open, fits: false };
    const centre = base.centre + (base.status - left) + (base.blobs - right);
    const min = L.W && Number.isFinite(L.W.centreMin) ? L.W.centreMin : 0;
    return { left, right, centre: Math.max(min, centre), gap: base.gap, open: { left: base.status, right: base.blobs }, fits: true };
  }

  // ---- the keys: trusted, unmodified, not while typing, and only where the island shows the rails --------------------------
  const isTyping = el => !!el && (el.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
  /** The idle expanded overview: the only state whose columns the rails own (a take-over card keeps its keys). */
  const idle = ctx => !!ctx && ctx.phase === 'expanded' && ctx.view === 'overview' && !ctx.card
    && !['pending', 'expired', 'outcome'].includes(ctx.question || '') && !ctx.takeover;
  /**
   * `[` left · `]` right · `\` fold. null = not ours: the key is left untouched (no preventDefault), so a question, an
   * approval, a text field or the pager keep theirs. The callers must call preventDefault only on a non-null answer.
   */
  function key(e, ctx) {
    if (!e || e.isTrusted !== true || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null;
    if (ctx && ctx.typing) return null;
    if (!ctx || typeof ctx.phase !== 'string') return null;
    const k = e.key;
    // the fold is subject to the SAME gates as the two rails while the island is expanded (a question, an approval, a take-over
    // card, the chat or any other view keeps the key); only a folded island answers it unconditionally, to expand (restore)
    if (k === '\\') return ctx.phase === 'compact' || idle(ctx) ? 'fold' : null;
    if (k !== '[' && k !== ']') return null;
    if (!idle(ctx)) return null;
    return k === '[' ? 'left' : 'right';
  }

  return { RAILS, MIN_W, NAME, FOLD_ON, FOLD_OFF, state, toggle, folded, attrs, labels, badge, countLabel, withCount, railWidths, key, idle, isTyping };
});
