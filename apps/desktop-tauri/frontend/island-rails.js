'use strict';
/* K3-15 T1 (S1 · S3) «Isla Consola»: the two rails of the expanded island and the fold to Koda.
   Pure view-model first (Node-testable, no DOM): the state of each rail (open|min), the data-* attributes that carry it, the
   labels and aria the three controls show, the keys `[` `]` `\` with their gates, the S3 counter rule and the rail tracks.
   K3-15 T5a (S15/L19): the tracks ARE the approved canvas' own table — 72 minimized | 360 centre | 200 open — so the card is
   504 at rest, 632 with one rail open and 760 with both. Nothing here is a second width model: the three numbers are the
   canvas' and the mount publishes them; the island reads the SAME rail state for the one box it reports to the host.
   The DOM lives in island-rails-mount.js. Loaded as a classic script (window.AbitoIslandRails) and by
   test-node/island-rails-check.cjs: no host verb is added and no state is duplicated. */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const api = factory();
  if (isNode) module.exports = api;
  else root.AbitoIslandRails = Object.freeze(api);
})(typeof self !== 'undefined' ? self : this, () => {
  const RAILS = Object.freeze(['left', 'right']);
  const OPEN = 'open';
  const MIN = 'min';
  // A minimized rail keeps its own COLUMN — the canvas 72, where an Abitobot item still shows icon + label + badge (S3) — and an
  // open rail takes the canvas 200. The centre never moves: it is the canvas 360 in every rail state, so the card is
  // 72+360+72 = 504 at rest and 632/760 as the rails open (L19's own table, the only width model left in the island).
  const MIN_W = 72;
  const OPEN_W = 200;
  const CENTRE_W = 360;
  // «Abrir/Mín» names: the design's own words (left = Minikodas, right = the queue), S11 keeps them out of the screen's copy:
  // they only ever reach an accessible name and the island's own tooltip.
  const NAME = Object.freeze({ left: 'Minikodas', right: 'la cola' });
  const FOLD_ON = 'Desplegar la isla desde Koda';
  const FOLD_OFF = 'Minimizar todo a Koda';

  const isRail = rail => rail === 'left' || rail === 'right';
  /** The state of the two rails, from anything. K3-15 T5a (S1/L19): the canvas' REST card is 72|360|72, i.e. both rails are at
   *  their minimum, so an absent or unknown value is that minimum — never a guessed open rail (632/760 have to be asked for). */
  const state = o => ({ left: o && o.left === OPEN ? OPEN : MIN, right: o && o.right === OPEN ? OPEN : MIN });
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

  // ---- S2: the rail shows four Abitobots, counts the rest and offers them in a search list ----------------------------------
  /** The rows the rail's column keeps before it starts scrolling. The human's own limit — «que pasa si tengo mas de 4
   *  abitobot?» — and the one number the fade, the count and the search list all agree on. */
  const RAIL_VISIBLE = 4;
  const MORE_MAX = 99;
  const capped = n => (n > MORE_MAX ? `${MORE_MAX}+` : String(n));
  /**
   * S2: what the rail shows of a list and what it hides. The column keeps RAIL_VISIBLE rows and the list scrolls under them,
   * so `hidden` is exactly what does not fit and the control says it in the same number the disc and the row carry:
   * «+N» at the 72 minimum (icon only) and «+N más» at the 200 open. With nothing hidden there is no control at all.
   */
  function overflow(total) {
    const n = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
    const visible = Math.min(n, RAIL_VISIBLE);
    const hidden = n - visible;
    return { total: n, visible, hidden, show: hidden > 0, word: `+${capped(hidden)}`, label: `+${capped(hidden)} más` };
  }
  // the search list is case AND accent insensitive (NFD + the combining marks dropped), and it is a substring filter: what a
  // person types in a search box is a piece of a name, not its beginning.
  const fold = s => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  /** S2: the Abitobots the search list offers for a query — all of them when it is empty, by name or by id otherwise. */
  function searchBots(bots, query) {
    const list = Array.isArray(bots) ? bots.filter(b => b && typeof b === 'object') : [];
    const q = fold(query).trim();
    if (!q) return list;
    return list.filter(bot => fold(bot.name).includes(q) || fold(bot.id).includes(q));
  }

  // ---- the tracks: the canvas table, and nothing else ---------------------------------------------------------------
  /**
   * The three tracks of a rail state and the card they add up to: 72|360|72 = 504 at rest, 200|360|72 = 632 with the left
   * rail open and 200|360|200 = 760 with both. A minimized rail is NEVER zero: it is the canvas' own 72 with its items on it.
   */
  function railWidths(o) {
    const s = state(o);
    const left = s.left === MIN ? MIN_W : OPEN_W;
    const right = s.right === MIN ? MIN_W : OPEN_W;
    return { left, right, centre: CENTRE_W, width: left + CENTRE_W + right, open: { left: OPEN_W, right: OPEN_W }, min: MIN_W };
  }
  /** The card's width for a rail state (504 / 632 / 760) — the number island.js reports as the drawn box. */
  const cardWidth = o => railWidths(o).width;

  // ---- the keys: trusted, unmodified, not while typing, and only where the island shows the rails --------------------------
  const isTyping = el => !!el && (el.isContentEditable === true || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || ''));
  /** The idle expanded overview: the only state whose columns the rails own (a take-over card keeps its keys, and an
   *  Abitobot's own page keeps the card at its 504x540 canvas with the rails at their minimum). */
  const idle = ctx => !!ctx && ctx.phase === 'expanded' && ctx.view === 'overview' && !ctx.card && !ctx.finanzas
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

  return { RAILS, MIN_W, OPEN_W, CENTRE_W, NAME, FOLD_ON, FOLD_OFF, RAIL_VISIBLE, state, toggle, folded, attrs, labels, badge, countLabel, withCount, overflow, searchBots, railWidths, cardWidth, key, idle, isTyping };
});
