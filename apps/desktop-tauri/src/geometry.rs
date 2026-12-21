//! Pure island geometry. Native rectangles are physical pixels; page/input-shape
//! dimensions are logical pixels. Every view shares one native window, placed top-centre until the human drags it.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect { pub x: i32, pub y: i32, pub w: i32, pub h: i32 }
impl Rect {
    pub fn right(&self) -> i32 { self.x + self.w }
    pub fn bottom(&self) -> i32 { self.y + self.h }
}

/// The edge the expanded card is anchored on (isla-cualquier-lado S1, design/isla-cualquier-lado/02-tarjeta-flotante.html): Top grows
/// down, Bottom grows up. There are no Left/Right edges: horizontal placement never changes the card's shape.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Edge { #[default] Top, Bottom }

/// Logical px the expanded card keeps from every work-area edge (artboard 02: «margen mínimo 12 a los bordes»). The compact disc
/// is exempt: it may touch any edge (island-free-drag S3).
pub const EDGE_GAP: i32 = 12;

/// The growth rule of artboard 02: a card whose centre is in the upper half of its monitor's work area hangs from its top edge
/// and grows down; in the lower half it stands on its bottom edge and grows up. The exact midpoint is Top. Same unit for both
/// rectangles (physical px); compared doubled so a half-pixel centre is exact.
pub fn growth_edge(card: Rect, area: Rect) -> Edge {
    let centre2 = 2 * i64::from(card.y) + i64::from(card.h);
    let middle2 = 2 * i64::from(area.y) + i64::from(area.h);
    if centre2 <= middle2 { Edge::Top } else { Edge::Bottom }
}

/// The page's settled report of the box it draws, when it really describes a card (the folded disc is not one).
fn reported_card_height(reported: Option<i32>) -> Option<i32> { reported.filter(|&h| h > COMPACT_DOT.1) }
/// The visible height of the OPEN card, for the drop-spot arithmetic (island_move_end): the page's last settled report of the box
/// it DRAWS — a canvas card (460/520/540), a taller take-over or question card — else the card the PLAN draws for THIS work area
/// and scale (clamp_card_height), so the plan and its fallback never disagree (R4-001-REG-01). Never the native window height.
pub fn visible_card_height(reported: Option<i32>, area_h_phys: i32, scale: f64) -> i32 {
    reported_card_height(reported).unwrap_or_else(|| clamp_card_height(CHAT_MAX_H, area_h_phys, scale))
}

/// `area` shrunk by `gap` on every side, or `area` itself when it is too small to give the gap up (being on screen wins).
fn inset(area: Rect, gap: i32) -> Rect {
    if gap <= 0 || area.w <= 2 * gap || area.h <= 2 * gap { return area; }
    Rect { x: area.x + gap, y: area.y + gap, w: area.w - 2 * gap, h: area.h - 2 * gap }
}
fn edge_gap(scale: f64) -> i32 { (f64::from(EDGE_GAP) * valid_scale(scale)).round() as i32 }

/// Where a released drag leaves the island (island_move_end), as the disc spot to save and the edge to lay the card out for.
/// `window` is the native window the human released (physical px); `edge` the one it was laid out for; `card_h` the open card's
/// logical visible height (geometry::visible_card_height). Folded, the disc spot is read back from the window for `edge`
/// (disc_origin_y): in the upper half the window's top IS the spot, in the lower half the disc stands on the window's bottom.
/// Open, the CARD stays exactly where it was seen: it is read from the window for `edge`, the growth rule picks the edge for
/// that card, and the spot is its top (Top) or one disc above its bottom (Bottom), so placing the open island at the spot rebuilds
/// the released card without a jump. The edge returned is the one the placement derives from the spot (growth_edge_at), so the
/// placement, the stored edge and the page's `data-edge` never disagree.
pub fn drop_spot(window: Rect, expanded: bool, edge: Edge, card_h: i32, area: Rect, scale: f64) -> ((i32, i32), Edge) {
    let y = if expanded {
        let (cw, ch) = scaled_size((CANVAS_REST.0, card_h.max(COMPACT_DOT.1)), scale);
        let top = match edge { Edge::Top => window.y, Edge::Bottom => window.bottom() - ch };
        match growth_edge(Rect { x: window.x, y: top, w: cw, h: ch }, area) {
            Edge::Top => top,
            Edge::Bottom => top + ch - scaled_size(COMPACT_DOT, scale).1,
        }
    } else { disc_origin_y(window, edge, scale) };
    ((window.x, y), growth_edge_at(y, area, scale))
}
/// The growth edge of the island whose disc spot is at `origin_y`: the canvas card opened downward from there is the reference
/// (CANVAS_REST, the rest island), so the answer depends on where the human dropped the island and never flips between the plans
/// of one expanded card (physical px).
pub fn growth_edge_at(origin_y: i32, area: Rect, scale: f64) -> Edge {
    let (w, h) = scaled_size(CANVAS_REST, scale);
    growth_edge(Rect { x: area.x, y: origin_y, w, h }, area)
}
/// The TOP of what the human actually SEES, in physical px (isla-cualquier-lado T6c): in the upper half the island hangs from the
/// window's top, in the lower half it stands on the window's bottom edge, so its visible top is `visible_h` above that edge.
/// `visible_h` is the height of the drawn box (scaled_height of the logical size: the folded disc, the open card). A stale report
/// taller than the window never puts the island above its own window.
pub fn visible_top(window: Rect, edge: Edge, visible_h: i32) -> i32 {
    match edge { Edge::Top => window.y, Edge::Bottom => (window.bottom() - visible_h).max(window.y) }
}
/// The visible top of the island as everything that AIMS at it reads it (the desktop pet, isla-cualquier-lado T6c): folded the
/// island is the disc, open it is the card the page draws, and geometry::visible_top puts that height on the edge the core chose.
/// characterhost::island_origin is this rule plus the window and the core read, so the arithmetic lives here with its own test
/// instead of only inside a function that needs a Tauri AppHandle (R3-wiring-source-grep-only, T7).
pub fn island_visible_top(window: Rect, edge: Edge, expanded: bool, reported: Option<i32>, _chat: bool, chat_height: i32, scale: f64) -> i32 {
    // No report: the height the PLAN is drawing (Core::chat_height). This caller (characterhost::island_origin) has no work area in
    // scope, so the plan's own number travels here instead of the area.
    let visible = if expanded { reported_card_height(reported).unwrap_or_else(|| chat_height.clamp(CHAT_MIN_H, CHAT_MAX_H)) } else { COMPACT_DOT.1 };
    visible_top(window, edge, scaled_height(visible, scale))
}
/// A logical height in physical px, rounded exactly like every other native size.
pub fn scaled_height(h: i32, scale: f64) -> i32 { scaled_size((0, h), scale).1 }
/// The disc spot of a native window laid out for `edge`: in the upper half, the window starts at the disc's top; in the lower half
/// the window stands on the disc's bottom edge, so its spot is one disc above the window's bottom (visible_top with the disc's
/// height). Folded and expanded, every placement in geometry.rs and every read-back in core.rs and island_move_end go through it.
pub fn disc_origin_y(window: Rect, edge: Edge, scale: f64) -> i32 {
    visible_top(window, edge, scaled_height(COMPACT_DOT.1, scale))
}

/// The whole compact island, in logical px: Koda's DISC and nothing else — no bar, no activity line, no mini mascots, no «Responder»
/// pill, in NO compact state (island-free-drag S3/S5: the human's «que no aparezca la barra y que directamente sea nada más el
/// circulito»). A pending question/permission rides it as a state signal and is read when the island is opened. The page draws this
/// box (island-layout.js COMPACT_DOT_W / COMPACT_DOT_H) and a test keeps the two declarations in step.
pub const COMPACT_DOT: (i32, i32) = (40, 32);

// ── K3-15 T10a (S15) — the approved canvas ────────────────────────────────────────────────────────────────────────────────────
// Human decision (9-dic, verbatim): «lo quiero exactamente igual en tamaño y todo igual al canvas», choice «canvas completo,
// ventana crece». The canvas was measured in real Chromium on the design boards 01-05 (`.isl.V`, px CSS), so these are the
// card's ONE size table and the native window only grows around their maximum. Every state of the island is a canvas state:
// chat, questions, notices, permissions and «finished» alike (no 150/240/300/224 heights remain as design targets).

/// The rest island 504x460: the left rail at its minimum 72, the centre 360 and the right rail at its minimum 72.
pub const CANVAS_REST: (i32, i32) = (504, 460);
/// The rest island with the LEFT rail open (72 + 128 | 360 | 72): 632x460.
pub const CANVAS_LEFT_OPEN: (i32, i32) = (632, 460);
/// Both rails open (72 + 128 | 360 | 72 + 128): 760x460, the widest canvas.
pub const CANVAS_BOTH_OPEN: (i32, i32) = (760, 460);
/// The island folded with `\`: 200x460.
pub const CANVAS_FOLD: (i32, i32) = (200, 460);
/// Folded with both rails at their minimum: 72x460, the narrowest card of the design.
pub const CANVAS_FOLD_MIN: (i32, i32) = (72, 460);
/// The Compositor menu: 504x520.
pub const CANVAS_MENU_H: i32 = 520;
/// The Finanzas page: 504x540, the tallest canvas.
pub const CANVAS_PAGE_H: i32 = 540;
/// The radius of every canvas card, on all four corners (was 26). The folded disc keeps its own 16 (see islandshape).
pub const CANVAS_RADIUS: i32 = 20;
/// The widest and the tallest canvas: the ONE native window is built around it (ISLAND_WINDOW).
pub const CANVAS_MAX: (i32, i32) = (CANVAS_BOTH_OPEN.0, CANVAS_PAGE_H);

/// One logical native window for compact, canvas cards, questions and chat: 792x580 = CANVAS_MAX (760x540) plus the same kind of
/// transparent air the old window kept around its card — 16 px each side horizontally and 40 px below. Written as the literal the
/// conf and the native checks read (test-node/overview-view-check.cjs); geometry's own test proves the air (>= 16 / >= 40). The
/// window never follows the view; it only grows for a long question (clamp_window_height, the 70 % cap).
pub const ISLAND_WINDOW: (i32, i32) = (792, 580);
/// AVISOS-03 T6 (S4, L10): the native island window is user-resizable and never smaller than 760x460 logical px.
/// The default ISLAND_WINDOW (792x580) stays above the floor; the drawn card sizes and the folded disc do not change.
pub const MIN_WINDOW: (i32, i32) = (760, 460);
/// The chat card is a canvas card too (T10a): the canvas' own height where the work area fits it (clamp_card_height), its
/// rail-dependent width from the page's `island_shape` report. The old prompt-rule growth (240 + 40 per message) is gone.
pub const CHAT_COLUMN_W: i32 = CANVAS_REST.0;
/// The card's floor and ceiling on any work area: never shorter than the old chat minimum (240, below it the card's controls
/// are unreachable) and never taller than the canvas.
pub const CHAT_MIN_H: i32 = 240;
pub const CHAT_MAX_H: i32 = CANVAS_REST.1;
/// The air a canvas card keeps above the far edge of the work area (the old chat rule's CHAT_BOTTOM_AIR): laid out EDGE_GAP
/// below the top, this is what is left below it before the card has to shrink.
pub const CARD_BOTTOM_AIR: i32 = 16;
pub const CLICK_THRESHOLD_PX: f64 = 6.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum View { Compact, Overview, Chat }

/// `(native window, visible island)` in logical pixels. Settings has its own window.
pub fn view_sizes(view: View, _area_w_phys: i32, area_h_phys: i32, scale: f64) -> ((i32, i32), (i32, i32)) {
    let visible = match view {
        View::Compact => COMPACT_DOT,
        View::Overview => overview_visible(area_h_phys, scale),
        View::Chat => chat_visible(area_h_phys, scale),
    };
    (ISLAND_WINDOW, visible)
}

/// The chat card's height: the canvas, whatever the conversation says (the prompt-rule growth of the old card is gone; the page
/// reports the rail-dependent WIDTH, Rust decides the height). Kept as a function so the page's `{h}` path and its tests stay.
pub fn chat_prompt_height(_messages: u32) -> i32 { CANVAS_REST.1 }
fn valid_scale(scale: f64) -> f64 {
    if scale.is_finite() && scale > 0.0 { scale } else { 1.0 }
}
/// A canvas card `canvas_h` tall on a work area `area_h_phys` tall: the canvas WHERE IT FITS, else the room the area leaves
/// below its EDGE_GAP top and the CARD_BOTTOM_AIR at the far edge, never below CHAT_MIN_H and never above the canvas. The page
/// scrolls its body inside a card shorter than the canvas (T10b).
pub fn clamp_card_height(canvas_h: i32, area_h_phys: i32, scale: f64) -> i32 {
    let area_h = (f64::from(area_h_phys.max(0)) / valid_scale(scale)).floor() as i32;
    canvas_h.min((area_h - EDGE_GAP - CARD_BOTTOM_AIR).max(CHAT_MIN_H))
}
/// The chat card's height in logical px (`desired` is the page's `{h}` report: it never decides the height, see
/// chat_prompt_height). The room a short work area leaves wins over the canvas; see clamp_card_height.
pub fn clamp_chat_height(_desired: i32, area_h_phys: i32, scale: f64) -> i32 {
    clamp_card_height(CANVAS_REST.1, area_h_phys, scale)
}
/// The overview card: the rest canvas' width and the SAME card height as the chat, so every view of one screen draws one card.
pub fn overview_visible(area_h_phys: i32, scale: f64) -> (i32, i32) {
    (CANVAS_REST.0, clamp_card_height(CANVAS_REST.1, area_h_phys, scale))
}
pub fn chat_visible(area_h_phys: i32, scale: f64) -> (i32, i32) {
    chat_visible_for(area_h_phys, scale, CANVAS_REST.1)
}
pub fn chat_visible_for(area_h_phys: i32, scale: f64, desired: i32) -> (i32, i32) {
    (CHAT_COLUMN_W, clamp_chat_height(desired, area_h_phys, scale))
}
pub fn scaled_size(size: (i32, i32), scale: f64) -> (i32, i32) {
    let scale = valid_scale(scale);
    ((size.0 as f64 * scale).round() as i32, (size.1 as f64 * scale).round() as i32)
}
pub fn intersect(a: Rect, b: Rect) -> Option<Rect> {
    let x = a.x.max(b.x);
    let y = a.y.max(b.y);
    let right = a.right().min(b.right());
    let bottom = a.bottom().min(b.bottom());
    (right > x && bottom > y).then_some(Rect { x, y, w: right - x, h: bottom - y })
}
pub fn clamp_x(x: i32, w: i32, area: Rect) -> i32 {
    x.max(area.x).min((area.right() - w).max(area.x))
}
/// Being on screen wins over the preferred size on a smaller work area.
pub fn clamp_rect(rect: Rect, area: Rect) -> Rect {
    let w = rect.w.max(1).min(area.w);
    let h = rect.h.max(1).min(area.h);
    Rect { x: clamp_x(rect.x, w, area), y: rect.y.max(area.y).min((area.y + area.h - h).max(area.y)), w, h }
}
pub fn initial_position(area: Rect, w: i32, h: i32) -> Rect {
    Rect { x: clamp_x(area.x + (area.w - w) / 2, w, area), y: area.y, w, h }
}
pub fn island_window_rect(area: Rect, scale: f64) -> Rect {
    island_window_rect_h(area, scale, ISLAND_WINDOW.1)
}
/// The same top-centred window, `height` logical pixels tall (grown on demand for a long question). Width and the top anchor
/// never change; a work area shorter than the request wins (clamp_rect keeps the window on screen).
pub fn island_window_rect_h(area: Rect, scale: f64, height: i32) -> Rect {
    island_window_rect_on(area, area, scale, height)
}
/// Horizontally centred on `monitor` (the default spot is the top centre of the SCREEN), vertically EDGE_GAP below the top of `area`
/// (a top panel pushes it down; isla-cualquier-lado S1: the floating card no longer touches the edge) and kept inside `area`. A side
/// dock shrinks the work area asymmetrically, so centring on the work area put the island 23 px off to one side on a 46 px dock.
pub fn island_window_rect_on(monitor: Rect, area: Rect, scale: f64, height: i32) -> Rect {
    let (w, h) = scaled_size((ISLAND_WINDOW.0, height), scale);
    let centred = Rect { x: monitor.x + (monitor.w - w) / 2, y: area.y + edge_gap(scale), w, h };
    clamp_rect(centred, area)
}
/// The scale to lay the island out with, or None while no monitor backs it. Under XWayland native scaling the X screen is drawn
/// at an integer multiple of the logical one (GNOME 125 %: root 3072x1728 for a 1920x1080 monitor, GDK scale 2) and GDK reports it
/// only through a monitor; with no RandR output at all (the virtual screen-share monitor removed) GDK answers 1 while the root keeps
/// its native geometry, and that 1 is a fallback, not a reading: placing from it made the island half size and off-centre.
pub fn effective_scale(reported: f64, monitor: Option<Rect>) -> Option<f64> {
    monitor.filter(|m| m.w > 0 && m.h > 0)?;
    Some(valid_scale(reported))
}
/// `island_window_rect_on` for a monitor that may not exist: None means «keep the last placement and wait» (the caller places again
/// when the monitor appears or the scale changes). The size, the centre and the input region all use the one `effective_scale`.
pub fn island_window_rect_for(monitor: Option<Rect>, area: Rect, reported_scale: f64, height: i32) -> Option<Rect> {
    let scale = effective_scale(reported_scale, monitor)?;
    Some(island_window_rect_on(monitor?, area, scale, height))
}
/// Where the human dragged the island: the DISC's spot in physical px — its x is the window's left (the disc is centred in the
/// window), its y is the disc's top edge on screen — and whether it is expanded now. The window is placed AROUND the disc, so the
/// spot is the one thing that survives every edge, fold and window size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Placed { pub origin: (i32, i32), pub expanded: bool }
/// The island at the spot the human dragged it to, kept usable inside `area`. Compact, only the DISC has to stay on screen, so the
/// transparent rest of the window may leave `area` and the disc reaches every edge. Expanded, the card grows toward the free half
/// of the screen (growth_edge_at). The window around the kept box follows the same one rule: in the upper half it hangs from the
/// spot's top, in the lower half it STANDS ON the spot's bottom edge — for the open card and for the folded disc alike, so the room
/// a 350x96 question toast plus its 12 px neck needs is inside the window (isla-cualquier-lado T6b). The card's column (the
/// window's full height, the card's width) keeps EDGE_GAP from every work-area edge: near an edge it shifts just enough, and
/// collapsing returns it to `origin`. The DISC's screen position never changes: only the window around it moves.
pub fn island_window_rect_placed(placed: Placed, area: Rect, scale: f64, height: i32) -> Rect {
    let (w, h) = scaled_size((ISLAND_WINDOW.0, height), scale);
    let (kept, side, edge) = placed_kept(placed, area, scale, height);
    let y = if edge == Edge::Bottom { kept.bottom() - h } else { kept.y };
    // compact-anywhere: the FOLDED window is centred on the disc, 376 px of transparent air on each side, and the system (mutter/XWayland) keeps a
    // window inside the work area. A window that hung off the screen was pushed back, and the disc, centred in it, could never get closer to the
    // edge than half a window (the human's 0.2.0 and 0.2.1: «de ahi no pasa»). So the window the system gets stays inside the area and the DISC
    // takes the difference (compact_disc_shift). The open card already keeps itself inside (EDGE_GAP) and keeps its behaviour.
    let x = if placed.expanded { kept.x - side } else { clamp_x(kept.x - side, w, area) };
    Rect { x, y, w, h }
}
/// How far the folded DISC sits from the centre of its window, in physical px (negative: towards the window's left). The disc is where the
/// human dropped it (kept on screen); the window is that spot's window moved horizontally the least that puts it inside the work area, so the
/// shift is exactly the move: disc on screen = window.x + (window.w - disc.w) / 2 + shift. 0 away from the sides and for the open card.
pub fn compact_disc_shift(placed: Placed, area: Rect, scale: f64, height: i32) -> i32 {
    if placed.expanded { return 0; }
    let (w, _) = scaled_size((ISLAND_WINDOW.0, height), scale);
    let (kept, side, _) = placed_kept(placed, area, scale, height);
    (kept.x - side) - clamp_x(kept.x - side, w, area)
}
/// A folded drag (island_move): the pointer asks for the window at `virtual_x` (physical px, may leave the area); the native window
/// stays inside the work area and the disc goes on inside it, up to the area's edge. Returns (window x, disc shift). It is the
/// placement's own rule, so what the release saves (window x + shift) places back to this same window and shift.
pub fn folded_drag_x(virtual_x: i32, area: Rect, scale: f64, height: i32) -> (i32, i32) {
    let placed = Placed { origin: (virtual_x, area.y), expanded: false };
    (island_window_rect_placed(placed, area, scale, height).x, compact_disc_shift(placed, area, scale, height))
}
/// The disc shift as the page and the input region read it: logical px of the window (GDK and the webview scale it).
pub fn logical_shift(shift: i32, scale: f64) -> i32 {
    (f64::from(shift) / valid_scale(scale)).round() as i32
}
/// compact-anywhere T6: what the PAGE needs to draw the island growing out of its disc, for the window it is in right now (folded or open).
/// Returns (disc, card) in physical px, both as an offset from that window's centre: `disc` is where the folded disc is, `card` where the open
/// card's column ends up. The window moves when the island opens or folds (the card keeps EDGE_GAP from the area's edges, the folded window only
/// stays inside the area), so the page draws the box at `disc + (card - disc) * progress` and nothing jumps: the disc and the card are the same
/// place on screen whichever window draws them. Folded, `disc` is `compact_disc_shift`. A disc away from the sides is (0, 0).
pub fn island_shift_pair(placed: Placed, area: Rect, scale: f64, height: i32) -> (i32, i32) {
    let folded = Placed { expanded: false, ..placed };
    let open = Placed { expanded: true, ..placed };
    let here = island_window_rect_placed(placed, area, scale, height);
    let (kept, side, _) = placed_kept(folded, area, scale, height);
    let disc_window_left = kept.x - side; // the window centred on the disc, which may leave the area
    (disc_window_left - here.x, island_window_rect_placed(open, area, scale, height).x - here.x)
}
/// The box the placement keeps on screen (the disc folded, the open card's column expanded), the transparent air beside it inside the
/// window, and the growth edge: the one place island_window_rect_placed and compact_disc_shift agree on.
fn placed_kept(placed: Placed, area: Rect, scale: f64, height: i32) -> (Rect, i32, Edge) {
    let (w, h) = scaled_size((ISLAND_WINDOW.0, height), scale);
    let disc = scaled_size(COMPACT_DOT, scale);
    let edge = growth_edge_at(placed.origin.1, area, scale);
    let (keep, room, keep_y) = if placed.expanded {
        let y = match edge { Edge::Top => placed.origin.1, Edge::Bottom => placed.origin.1 + disc.1 - h };
        // the open card's column is the WIDEST canvas (760): the same 16 px of side air the window always had, whatever rails are open
        ((scaled_size(CANVAS_MAX, scale).0, h), inset(area, edge_gap(scale)), y)
    } else { (disc, area, placed.origin.1) };
    let (kw, kh) = (keep.0.min(w), keep.1.min(h));
    let side = (w - kw) / 2;
    (clamp_rect(Rect { x: placed.origin.0 + side, y: keep_y, w: kw, h: kh }, room), side, edge)
}
/// `island_window_rect_for`, or the dragged placement when the human moved the island. No monitor still means «wait».
pub fn island_window_rect_where(monitor: Option<Rect>, area: Rect, reported_scale: f64, height: i32, placed: Option<Placed>) -> Option<Rect> {
    let scale = effective_scale(reported_scale, monitor)?;
    Some(match placed {
        Some(placed) => island_window_rect_placed(placed, area, scale, height),
        None => island_window_rect_on(monitor?, area, scale, height),
    })
}
/// AVISOS-03 T6 (S4): the grow-only window size of the placement funnel. The host never infers who resized the native
/// window; it hands in the size the window HAS NOW and the size the current view NEEDS (logical px), and gets back the
/// per-axis maximum, never smaller than the 760x460 floor and never larger than the work area. A size the human made is
/// therefore never shrunk, while a window smaller than what the view needs is grown only up to that need.
pub fn grow_only_window_size(current: (i32, i32), needed: (i32, i32), area: Rect, scale: f64) -> (i32, i32) {
    let scale = valid_scale(scale);
    let area_w = (f64::from(area.w.max(0)) / scale).floor() as i32;
    let area_h = (f64::from(area.h.max(0)) / scale).floor() as i32;
    let w = current.0.max(needed.0).max(MIN_WINDOW.0).min(area_w.max(MIN_WINDOW.0));
    let h = current.1.max(needed.1).max(MIN_WINDOW.1).min(area_h.max(MIN_WINDOW.1));
    (w, h)
}
/// A long question may grow the native window up to this share of the work-area height (human: «abito se ajusta al tamaño»).
pub const WINDOW_GROWTH_PERCENT: i32 = 70;
/// The page asks for a logical height; Rust decides: never below the fixed window, never above 70% of the work area.
pub fn clamp_window_height(desired: i32, area_h_phys: i32, scale: f64) -> i32 {
    let area_h = (f64::from(area_h_phys.max(0)) / valid_scale(scale)).floor() as i32;
    let cap = (i64::from(area_h) * i64::from(WINDOW_GROWTH_PERCENT) / 100) as i32;
    desired.max(ISLAND_WINDOW.1).min(cap.max(ISLAND_WINDOW.1))
}
/// Page-reported logical dimensions are bounded by the DISC (the smallest compact island) and the actual window.
pub fn clamp_island_shape(w: i32, h: i32, window: (i32, i32)) -> (i32, i32) {
    (w.max(COMPACT_DOT.0).min(window.0.max(0)), h.max(COMPACT_DOT.1).min(window.1.max(0)))
}
/// GDK input rectangle in window-local logical pixels.
pub fn island_shape_rect(shape: (i32, i32), window: (i32, i32)) -> (i32, i32, i32, i32) {
    let (w, h) = clamp_island_shape(shape.0, shape.1, window);
    ((window.0 - w) / 2, 0, w, h)
}
/// Union of the centred endpoints plus 16 pixels of spring air on every exposed
/// edge. Top stays at zero; all air is clipped to the fixed window.
pub fn transition_shape(previous: (i32, i32), destination: (i32, i32), window: (i32, i32)) -> (i32, i32) {
    let previous = clamp_island_shape(previous.0, previous.1, window);
    let destination = clamp_island_shape(destination.0, destination.1, window);
    clamp_island_shape(previous.0.max(destination.0).saturating_add(32), previous.1.max(destination.1).saturating_add(16), window)
}
/// NaN fails closed to cancellation, never an accidental toggle.
pub fn is_click(movement: f64, threshold: f64) -> bool { movement < threshold }

#[cfg(test)]
mod tests {
    use super::*;
    fn area() -> Rect { Rect { x: 0, y: 32, w: 1920, h: 1048 } }

    #[test]
    fn a_dragged_island_stays_where_it_was_released() {
        // upper half: the window hangs from the disc spot, so the window does not move either, folded or open
        for expanded in [false, true] {
            let placed = Placed { origin: (100, 300), expanded };
            assert_eq!(island_window_rect_placed(placed, area(), 1.0, ISLAND_WINDOW.1), Rect { x: 100, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        }
        // isla-cualquier-lado S1/T6b: in the lower half the window stands on the disc's bottom edge (700 + 32), folded and open
        // alike, so the DISC is still exactly where it was released and the toast above it is inside the window
        for expanded in [false, true] {
            let low = Placed { origin: (100, 700), expanded };
            assert_eq!(island_window_rect_placed(low, area(), 1.0, ISLAND_WINDOW.1), Rect { x: 100, y: 700 + 32 - ISLAND_WINDOW.1, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        }
    }
    #[test]
    fn a_compact_island_may_reach_any_edge_while_the_disc_stays_on_screen() {
        // S3: compact is only the disc, so the DISC (not a bar) is what placement keeps inside the work area. The window is placed
        // AROUND the disc (isla-cualquier-lado T6b): its top is the disc's top in the upper half and one window above it in the
        // lower half, so what the human sees is read as the disc, never as the window.
        let side = (ISLAND_WINDOW.0 - COMPACT_DOT.0) / 2; // transparent air beside the disc
        let compact = |origin| island_window_rect_placed(Placed { origin, expanded: false }, area(), 1.0, ISLAND_WINDOW.1);
        // compact-anywhere: the native window the system gets is ALWAYS inside the work area (mutter pushes a window that leaves it, which is what
        // stopped the disc 376 px from the edge); the disc is read from the window plus its shift inside it
        let disc = |origin| {
            let w = compact(origin);
            let shift = compact_disc_shift(Placed { origin, expanded: false }, area(), 1.0, ISLAND_WINDOW.1);
            Rect { x: w.x + side + shift, y: disc_origin_y(w, growth_edge_at(origin.1, area(), 1.0), 1.0), w: COMPACT_DOT.0, h: COMPACT_DOT.1 }
        };
        assert_eq!(disc((-5000, 300)), Rect { x: 0, y: 300, w: COMPACT_DOT.0, h: COMPACT_DOT.1 }, "left edge");
        assert_eq!(compact((-5000, 300)).x, 0, "the window itself stays inside the work area: the disc moves inside it");
        assert_eq!(disc((5000, 300)), Rect { x: 1920 - COMPACT_DOT.0, y: 300, w: COMPACT_DOT.0, h: COMPACT_DOT.1 }, "right edge: the disc is clamped to the screen");
        assert_eq!(disc((500, 5000)), Rect { x: 500 + side, y: 1080 - COMPACT_DOT.1, w: COMPACT_DOT.0, h: COMPACT_DOT.1 }, "bottom edge: the disc, not the window");
        assert_eq!(compact((500, 5000)), Rect { x: 500, y: 1080 - ISLAND_WINDOW.1, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 }, "the window stands on the disc at the bottom edge");
        assert_eq!(compact_disc_shift(Placed { origin: (500, 5000), expanded: false }, area(), 1.0, ISLAND_WINDOW.1), 0, "a disc away from the sides is not shifted");
        assert_eq!(disc((500, -5000)), Rect { x: 500 + side, y: 32, w: COMPACT_DOT.0, h: COMPACT_DOT.1 }, "never above the top panel");
        assert_eq!(compact((500, -5000)), Rect { x: 500, y: 32, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
    }
    #[test]
    fn an_expanded_island_near_an_edge_shifts_just_enough_to_show_everything() {
        // isla-cualquier-lado S1: the card keeps EDGE_GAP (12) from the edges; the window's 16 px of side air may leave the screen
        let open = |origin| island_window_rect_placed(Placed { origin, expanded: true }, area(), 1.0, ISLAND_WINDOW.1);
        assert_eq!(open((500, 1060)), Rect { x: 500, y: 1080 - 12 - ISLAND_WINDOW.1, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        assert_eq!(open((-300, 300)), Rect { x: 12 - 16, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        assert_eq!(open((1900, 300)), Rect { x: 1920 - 12 - CANVAS_MAX.0 - 16, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        // a scaled screen keeps physical origins and scales the kept box
        let big = Rect { x: 0, y: 0, w: 3840, h: 2160 };
        let hidpi = island_window_rect_placed(Placed { origin: (5000, 5000), expanded: false }, big, 2.0, ISLAND_WINDOW.1);
        // compact at scale 2: the 80x64 disc is what stays on screen (clamped to the area's bottom-right), the 1584-wide
        // window stays inside the work area and the disc takes the difference as its shift
        assert_eq!(hidpi, Rect { x: 3840 - ISLAND_WINDOW.0 * 2, y: 2160 - ISLAND_WINDOW.1 * 2, w: ISLAND_WINDOW.0 * 2, h: ISLAND_WINDOW.1 * 2 });
    }
    // compact-anywhere (human, 17-nov: «tiene que poder moversele libremente por toda la ventana»; his 0.2.0 and 0.2.1 both stopped the disc 376 px
    // from the edge). The disc is centred in the ONE native window (ISLAND_WINDOW) and the system keeps that window inside the work area, so the disc could never get
    // closer than half a window. The window is now always inside the area and the DISC shifts inside it.
    fn human_area() -> Rect { Rect { x: 47, y: 32, w: 1873, h: 1048 } } // his screen: 1920x1080 with a 47 px dock on the left and the top bar
    fn disc_on_screen(origin: (i32, i32), area: Rect, scale: f64) -> i32 {
        let placed = Placed { origin, expanded: false };
        let w = island_window_rect_placed(placed, area, scale, ISLAND_WINDOW.1);
        let (dw, _) = scaled_size(COMPACT_DOT, scale);
        let side = (w.w - dw) / 2;
        w.x + side + compact_disc_shift(placed, area, scale, ISLAND_WINDOW.1)
    }
    #[test]
    fn the_compact_disc_reaches_both_edges_of_his_real_work_area() {
        let area = human_area();
        let side = (ISLAND_WINDOW.0 - COMPACT_DOT.0) / 2;
        // left edge: the disc is dropped at the dock's edge; the window sits at the dock, the disc is pushed to its left side
        let left = Placed { origin: (area.x - side, 300), expanded: false };
        assert_eq!(island_window_rect_placed(left, area, 1.0, ISLAND_WINDOW.1), Rect { x: 47, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        assert_eq!(compact_disc_shift(left, area, 1.0, ISLAND_WINDOW.1), -side, "the disc moves to the window's left side");
        assert_eq!(disc_on_screen(left.origin, area, 1.0), 47, "and stands at the work area's left edge");
        // right edge: his real window WAS 752x340+1168+288 (the 0.2.x island), so the screen's right edge (1920) was the window's: the
        // disc could not pass 1544. The one window is now 792 wide (CANVAS_MAX + its air) and the same rule holds.
        let right = Placed { origin: (area.right() - COMPACT_DOT.0 - side, 288), expanded: false };
        let w = island_window_rect_placed(right, area, 1.0, ISLAND_WINDOW.1);
        assert_eq!(w.right(), 1920, "the window ends at the screen's right edge");
        assert_eq!(compact_disc_shift(right, area, 1.0, ISLAND_WINDOW.1), side, "the disc moves to the window's right side");
        assert_eq!(disc_on_screen(right.origin, area, 1.0) + COMPACT_DOT.0, 1920, "and its right edge touches the screen's");
    }
    #[test]
    fn the_disc_never_moves_whatever_the_shift() {
        // the invariant: wherever the human drops it, the disc is on screen exactly there and the window is inside the area
        for scale in [1.0, 2.0] {
            let (dw, _) = scaled_size(COMPACT_DOT, scale);
            let (ww, _) = scaled_size(ISLAND_WINDOW, scale);
            let side = (ww - dw) / 2;
            for area in [area(), human_area(), Rect { x: 0, y: 0, w: 2560, h: 1440 }] {
                for dx in [-3000, -1, 0, 1, 300, 1000, 2000, 5000] {
                    let origin = (dx, 400);
                    let placed = Placed { origin, expanded: false };
                    let w = island_window_rect_placed(placed, area, scale, ISLAND_WINDOW.1);
                    let wanted = (origin.0 + side).max(area.x).min(area.right() - dw); // the disc is kept on screen
                    assert_eq!(disc_on_screen(origin, area, scale), wanted, "scale {scale} area {area:?} origin {origin:?}: the disc is where it was dropped");
                    assert!(w.x >= area.x && w.right() <= area.right(), "scale {scale} area {area:?} origin {origin:?}: the window {w:?} is inside the area");
                }
            }
        }
    }
    #[test]
    fn an_expanded_island_has_no_shift() {
        for origin in [(-300, 300), (500, 300), (1900, 300)] {
            assert_eq!(compact_disc_shift(Placed { origin, expanded: true }, area(), 1.0, ISLAND_WINDOW.1), 0);
        }
    }
    #[test]
    fn an_area_narrower_than_the_window_keeps_the_window_at_its_left_and_shifts_the_disc() {
        // the native window is CANVAS_MAX + its air wide whatever the screen; on a 600 px area it cannot be inside, so it starts at the area's left (what the
        // system would do anyway) and the disc shift still puts the disc exactly where it was dropped
        let narrow = Rect { x: 0, y: 0, w: 600, h: 800 };
        let side = (ISLAND_WINDOW.0 - COMPACT_DOT.0) / 2;
        let placed = Placed { origin: (100, 200), expanded: false };
        assert_eq!(island_window_rect_placed(placed, narrow, 1.0, ISLAND_WINDOW.1).x, 0);
        assert_eq!(disc_on_screen(placed.origin, narrow, 1.0), 100 + side);
    }
    // compact-anywhere T2 (S4/S5): the drag is the app's, not the system's. While the folded disc is dragged the window follows the
    // pointer up to the work area's edge and the disc goes on inside it; the release saves the VIRTUAL window left (window + shift), so
    // the saved spot means what it always meant and the disc does not snap -side px back at the release (it did when the clamped window
    // left was saved).
    #[test]
    fn a_folded_drag_keeps_the_window_inside_and_moves_the_disc_on_inside_it() {
        let area = human_area();
        let side = (ISLAND_WINDOW.0 - COMPACT_DOT.0) / 2;
        assert_eq!(folded_drag_x(500, area, 1.0, ISLAND_WINDOW.1), (500, 0), "away from the sides the window follows the pointer");
        assert_eq!(folded_drag_x(47 - 100, area, 1.0, ISLAND_WINDOW.1), (47, -100), "past the left edge the window stops, the disc goes on");
        assert_eq!(folded_drag_x(-5000, area, 1.0, ISLAND_WINDOW.1), (47, -side), "the disc stops at the work area's edge");
        assert_eq!(folded_drag_x(1920 - ISLAND_WINDOW.0 + 80, area, 1.0, ISLAND_WINDOW.1), (1920 - ISLAND_WINDOW.0, 80), "right edge");
        assert_eq!(folded_drag_x(5000, area, 1.0, ISLAND_WINDOW.1), (1920 - ISLAND_WINDOW.0, side), "the disc stops at the screen's right edge");
        // the drag and the placement agree: what the release saves (window + shift) is placed back to the same window and shift
        for virtual_x in [-5000, -200, 0, 47, 500, 1300, 1500, 5000] {
            for scale in [1.0, 2.0] {
                let a = if scale == 1.0 { area } else { Rect { x: 0, y: 0, w: 3840, h: 2160 } };
                let (window_x, shift) = folded_drag_x(virtual_x, a, scale, ISLAND_WINDOW.1);
                let placed = Placed { origin: (window_x + shift, 400), expanded: false };
                assert_eq!(island_window_rect_placed(placed, a, scale, ISLAND_WINDOW.1).x, window_x, "x {virtual_x} scale {scale}: the release keeps the window");
                assert_eq!(compact_disc_shift(placed, a, scale, ISLAND_WINDOW.1), shift, "x {virtual_x} scale {scale}: and the shift");
            }
        }
    }
    // compact-anywhere T6 (human, 17-nov: «al abrir la animacion no sale desde donde esta el koda compactado»). The window moves when the island
    // opens (the card column keeps EDGE_GAP, the folded window only stays inside the area), so the page needs, for the window it is IN right now,
    // where the DISC is and where the CARD ends up, both as offsets from that window's centre: it draws the box between the two while it grows.
    #[test]
    fn the_disc_and_the_card_offsets_from_the_window_he_opens_at_the_left_edge() {
        let area = human_area();
        let side = (ISLAND_WINDOW.0 - COMPACT_DOT.0) / 2;
        let origin = (area.x - side, 300); // his disc dropped at the dock's edge
        let folded = Placed { origin, expanded: false };
        let open = Placed { origin, expanded: true };
        assert_eq!(island_window_rect_placed(open, area, 1.0, ISLAND_WINDOW.1).x, 43, "the open card keeps 12 px from the dock: the window moves 4 px");
        assert_eq!(island_shift_pair(folded, area, 1.0, ISLAND_WINDOW.1), (-side, -4), "folded: the disc is side px left of the centre, the card will be 4 left of it");
        assert_eq!(island_shift_pair(open, area, 1.0, ISLAND_WINDOW.1), (-(side - 4), 0), "open: the disc is still at the same screen spot, 4 px left of the card's centre");
    }
    #[test]
    fn the_disc_and_the_card_never_move_on_screen_whichever_window_the_page_is_in() {
        // continuity: the disc on screen and the card on screen come out the same from the folded and from the open window
        for scale in [1.0, 2.0] {
            let (dw, _) = scaled_size(COMPACT_DOT, scale);
            let (ww, _) = scaled_size(ISLAND_WINDOW, scale);
            for area in [area(), human_area(), Rect { x: 0, y: 0, w: 2560, h: 1440 }] {
                for dx in [-3000, -300, 0, 47, 500, 1300, 2000, 5000] {
                    let origin = (dx, 400);
                    let (folded, open) = (Placed { origin, expanded: false }, Placed { origin, expanded: true });
                    let (wf, wo) = (island_window_rect_placed(folded, area, scale, ISLAND_WINDOW.1), island_window_rect_placed(open, area, scale, ISLAND_WINDOW.1));
                    let (df, cf) = island_shift_pair(folded, area, scale, ISLAND_WINDOW.1);
                    let (d_o, co) = island_shift_pair(open, area, scale, ISLAND_WINDOW.1);
                    let at = |w: Rect, off: i32| w.x + ww / 2 + off;
                    assert_eq!(at(wf, df), at(wo, d_o), "scale {scale} {area:?} x {dx}: the disc stays where it is on screen");
                    assert_eq!(at(wf, cf), at(wo, co), "scale {scale} {area:?} x {dx}: the card is the same card whichever window draws it");
                    assert_eq!(at(wo, co), wo.x + ww / 2, "the open window is centred on its card");
                    assert_eq!(df, compact_disc_shift(folded, area, scale, ISLAND_WINDOW.1), "folded, the disc offset is the compact shift");
                    assert!(dw > 0);
                }
            }
        }
    }
    #[test]
    fn a_disc_away_from_the_sides_has_nothing_to_travel() {
        for p in [Placed { origin: (900, 300), expanded: false }, Placed { origin: (900, 300), expanded: true }] {
            assert_eq!(island_shift_pair(p, area(), 1.0, ISLAND_WINDOW.1), (0, 0));
        }
    }
    #[test]
    fn the_page_and_the_click_region_get_the_shift_in_logical_px() {
        assert_eq!(logical_shift(-356, 1.0), -356);
        assert_eq!(logical_shift(-712, 2.0), -356);
        assert_eq!(logical_shift(-445, 1.25), -356);
        assert_eq!(logical_shift(0, 1.5), 0);
        assert_eq!(logical_shift(-100, f64::NAN), -100, "a junk scale reads as 1 like everywhere else");
    }
    #[test]
    fn without_a_dragged_origin_the_island_is_placed_top_centre_as_before() {
        let monitor = Rect { x: 0, y: 0, w: 1920, h: 1080 };
        assert_eq!(island_window_rect_where(Some(monitor), area(), 1.0, ISLAND_WINDOW.1, None), island_window_rect_for(Some(monitor), area(), 1.0, ISLAND_WINDOW.1));
        let placed = Placed { origin: (100, 300), expanded: false };
        assert_eq!(island_window_rect_where(Some(monitor), area(), 1.0, ISLAND_WINDOW.1, Some(placed)), Some(Rect { x: 100, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 }));
        assert_eq!(island_window_rect_where(None, area(), 1.0, ISLAND_WINDOW.1, Some(placed)), None, "no monitor: keep the last placement");
    }

    // --- isla-cualquier-lado S1/S5 (T5): the expanded island is a floating card that grows toward the free half of its screen ----------

    #[test]
    fn a_card_in_the_upper_half_grows_down_and_one_in_the_lower_half_grows_up() {
        // work area y 32..1080: midpoint 556. The card is the rest canvas (504x460, T10a)
        let card = |y| Rect { x: 600, y, w: CANVAS_REST.0, h: CANVAS_REST.1 };
        assert_eq!(growth_edge(card(44), area()), Edge::Top, "near the top: anchored on its top edge, grows down");
        assert_eq!(growth_edge(card(300), area()), Edge::Top);
        assert_eq!(growth_edge(card(700), area()), Edge::Bottom, "lower half: anchored on its bottom edge, grows up");
        assert_eq!(growth_edge(card(1080 - 12 - CANVAS_REST.1), area()), Edge::Bottom);
        // only the vertical centre counts: horizontal placement never changes the shape
        for x in [-5000, 0, 1500, 5000] { assert_eq!(growth_edge(Rect { x, ..card(700) }, area()), Edge::Bottom); }
    }
    #[test]
    fn a_card_centred_exactly_on_the_work_area_midpoint_grows_down() {
        // centre 326 + 230 = 556 = 32 + 1048 / 2: the tie is pinned to Top (today's behaviour); one pixel lower is Bottom
        let top = 556 - CANVAS_REST.1 / 2;
        assert_eq!(growth_edge(Rect { x: 600, y: top, w: CANVAS_REST.0, h: CANVAS_REST.1 }, area()), Edge::Top);
        assert_eq!(growth_edge(Rect { x: 600, y: top + 1, w: CANVAS_REST.0, h: CANVAS_REST.1 }, area()), Edge::Bottom);
        // an odd height puts the centre on a half pixel: exact, no rounding toward either half
        let odd = Rect { x: 0, y: 0, w: 100, h: 101 }; // midpoint 50.5
        assert_eq!(growth_edge(Rect { x: 0, y: 0, w: 40, h: 101 }, odd), Edge::Top, "centre 50.5 == midpoint 50.5");
        assert_eq!(growth_edge(Rect { x: 0, y: 1, w: 40, h: 100 }, odd), Edge::Bottom, "centre 51 > 50.5");
    }
    #[test]
    fn the_growth_edge_is_read_on_the_cards_own_monitor_even_with_a_negative_origin() {
        // a secondary monitor above-left of the primary: work area y -1080..0, midpoint -540
        let second = Rect { x: -1920, y: -1080, w: 1920, h: 1040 }; // a 40 px bottom panel: midpoint -560
        let card = |y| Rect { x: -1500, y, w: CANVAS_REST.0, h: CANVAS_REST.1 };
        assert_eq!(growth_edge(card(-1068), second), Edge::Top);
        let mid = -560 - CANVAS_REST.1 / 2; // the card's top when its centre is the midpoint
        assert_eq!(growth_edge(card(mid), second), Edge::Top, "centre -560 is the midpoint");
        assert_eq!(growth_edge(card(mid + 1), second), Edge::Bottom);
        assert_eq!(growth_edge(card(-200), second), Edge::Bottom, "near its own bottom, although above the primary's midpoint");
        // a physical-pixel monitor at scale 2 to the right: the rule is the same on physical px
        let hidpi = Rect { x: 1920, y: 0, w: 3840, h: 2096 };
        assert_eq!(growth_edge(Rect { x: 2400, y: 1500, w: 1440, h: 300 }, hidpi), Edge::Bottom);
        assert_eq!(growth_edge(Rect { x: 2400, y: 24, w: 1440, h: 300 }, hidpi), Edge::Top);
    }
    #[test]
    fn an_expanded_card_keeps_12px_from_every_work_area_edge_while_the_disc_may_touch_them() {
        assert_eq!(EDGE_GAP, 12);
        let open = |origin| island_window_rect_placed(Placed { origin, expanded: true }, area(), 1.0, ISLAND_WINDOW.1);
        let side = (ISLAND_WINDOW.0 - CANVAS_MAX.0) / 2; // 16 px of transparent air each side of the widest card
        for origin in [(-5000, -5000), (5000, 5000), (-5000, 5000), (5000, -5000), (500, 32), (500, 1060), (0, 500), (1200, 500)] {
            let w = open(origin);
            let (left, right) = (w.x + side, w.right() - side);
            assert!(left >= 12 && right <= 1920 - 12, "{origin:?}: card x {left}..{right} keeps 12 px from the sides");
            assert!(w.y >= 32 + 12 && w.bottom() <= 1080 - 12, "{origin:?}: window y {}..{} keeps 12 px from the top and bottom", w.y, w.bottom());
        }
        assert_eq!(open((-5000, -5000)), Rect { x: 12 - side, y: 44, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 }, "top-left corner: the card is exactly 12 px in");
        assert_eq!(open((5000, 5000)), Rect { x: 1920 - 12 - CANVAS_MAX.0 - side, y: 1080 - 12 - ISLAND_WINDOW.1, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        // well inside the work area nothing moves (upper half: the window hangs from the disc spot)
        assert_eq!(open((100, 300)), Rect { x: 100, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        // the gap is logical: 24 physical px at scale 2
        let hidpi = island_window_rect_placed(Placed { origin: (-5000, -5000), expanded: true }, area(), 2.0, ISLAND_WINDOW.1);
        assert_eq!((hidpi.x + 32, hidpi.y), (24, 32 + 24));
        // compact: the disc still reaches every edge (island-free-drag S3)
        let compact = island_window_rect_placed(Placed { origin: (500, -5000), expanded: false }, area(), 1.0, ISLAND_WINDOW.1);
        assert_eq!(compact.y, 32);
    }
    #[test]
    fn a_card_dropped_in_the_lower_half_opens_upward_from_the_discs_bottom_edge() {
        let open = |y| island_window_rect_placed(Placed { origin: (100, y), expanded: true }, area(), 1.0, ISLAND_WINDOW.1);
        // the disc's bottom edge (y + 32) is where the card stands: the window bottom
        for y in [600, 700, 900] { assert_eq!(open(y).bottom(), y + 32, "disc at {y}"); }
        // a disc on the bottom edge: the card keeps its 12 px
        assert_eq!(open(1080 - 32).bottom(), 1080 - 12);
        // the edge is the same function of the spot both ways: Top hangs from the spot, Bottom ends one disc below it
        for y in [100, 326, 600, 700, 900] {
            let edge = growth_edge_at(y, area(), 1.0);
            assert_eq!(disc_origin_y(open(y), edge, 1.0), y, "spot {y} ({edge:?}) round-trips");
        }
        assert_eq!(growth_edge_at(326, area(), 1.0), Edge::Top); assert_eq!(growth_edge_at(327, area(), 1.0), Edge::Bottom);
        // a taller (question) window still stands on the disc's bottom edge
        assert_eq!(island_window_rect_placed(Placed { origin: (100, 900), expanded: true }, area(), 1.0, 500).bottom(), 932);
        // scale 2: 64 px disc, 1160 px window
        let hidpi = island_window_rect_placed(Placed { origin: (100, 1500), expanded: true }, Rect { x: 0, y: 0, w: 3840, h: 2160 }, 2.0, ISLAND_WINDOW.1);
        assert_eq!((hidpi.y, hidpi.bottom()), (1500 + 64 - scaled_height(ISLAND_WINDOW.1, 2.0), 1564));
    }
    #[test]
    fn dropping_an_open_card_keeps_it_where_it_was_released_and_round_trips_through_the_placement() {
        // island_move_end: the window the human released, laid out for `edge`, gives back the disc spot to save; placing the open
        // island at that spot rebuilds exactly the released window (no jump), and the edge it reports is the one to lay out for.
        let h = ISLAND_WINDOW.1;
        let again = |spot: (i32, i32), height| island_window_rect_placed(Placed { origin: spot, expanded: true }, area(), 1.0, height);
        // compact: the window's top-left IS the spot in the upper half; a window standing on the disc reads the disc back
        assert_eq!(drop_spot(Rect { x: 300, y: 900, w: ISLAND_WINDOW.0, h }, false, Edge::Top, 150, area(), 1.0), ((300, 900), Edge::Bottom));
        assert_eq!(drop_spot(Rect { x: 300, y: -300, w: ISLAND_WINDOW.0, h }, false, Edge::Bottom, 150, area(), 1.0), ((300, 248), Edge::Top), "dragged to the top: the disc is the window's bottom (580 - 32 above -300), and the edge flips around it");
        // an open lower-half card dragged within the lower half: the spot is one disc above the window bottom, nothing moves
        let low = Rect { x: 300, y: 400, w: ISLAND_WINDOW.0, h };
        let (spot, edge) = drop_spot(low, true, Edge::Bottom, 150, area(), 1.0);
        assert_eq!((spot, edge), ((300, low.bottom() - 32), Edge::Bottom));
        assert_eq!(spot.1, disc_origin_y(low, Edge::Bottom, 1.0));
        assert_eq!(again(spot, h), low, "lower half: the released window comes back unchanged");
        // an open upper-half card: the spot is the window top
        let high = Rect { x: 300, y: 200, w: ISLAND_WINDOW.0, h };
        assert_eq!(drop_spot(high, true, Edge::Top, 150, area(), 1.0), ((300, 200), Edge::Top));
        assert_eq!(again((300, 200), h), high);
        // dragged ACROSS the midpoint: the card stays where it was seen and the edge flips. A bottom-anchored card dropped high
        // (its window at the work area's top) now hangs from its own top; a top-anchored card dropped low stands on its own bottom.
        let (spot, edge) = drop_spot(Rect { x: 300, y: 44, w: ISLAND_WINDOW.0, h }, true, Edge::Bottom, CANVAS_REST.1, area(), 1.0);
        assert_eq!((spot, edge), ((300, 164), Edge::Top));
        assert_eq!(again(spot, h).y, 164, "the card's top stays at 164");
        let (spot, edge) = drop_spot(Rect { x: 300, y: 800, w: ISLAND_WINDOW.0, h }, true, Edge::Top, 150, area(), 1.0);
        assert_eq!((spot, edge), ((300, 800 + 150 - 32), Edge::Bottom));
        assert_eq!(again(spot, h).bottom(), 950, "the card's bottom stays at 950");
        // the open card's real height (the tallest canvas, the Finanzas page) is what stays put when it crosses
        let (spot, edge) = drop_spot(Rect { x: 300, y: 700, w: ISLAND_WINDOW.0, h }, true, Edge::Top, CANVAS_PAGE_H, area(), 1.0);
        assert_eq!((spot, edge), ((300, 700 + CANVAS_PAGE_H - 32), Edge::Bottom));
        // scale 2: the disc is 64 physical px
        let big = Rect { x: 0, y: 0, w: 3840, h: 2160 };
        let w2 = Rect { x: 100, y: 1200, w: ISLAND_WINDOW.0 * 2, h: ISLAND_WINDOW.1 * 2 };
        assert_eq!(drop_spot(w2, true, Edge::Bottom, 150, big, 2.0), ((100, w2.bottom() - 64), Edge::Bottom));
    }
    // --- isla-cualquier-lado T6b: the folded window follows the SAME growth rule, so a toast above the disc is inside it ----------

    #[test]
    fn a_folded_island_in_the_lower_half_stands_on_the_discs_bottom_edge() {
        // isla-cualquier-lado T6b: the question toast hangs ABOVE the disc in the lower half, so the window must hold it (350 wide x
        // 96 tall plus the 12 px neck) above the disc instead of growing downward from the disc's top.
        let folded = |y| island_window_rect_placed(Placed { origin: (100, y), expanded: false }, area(), 1.0, ISLAND_WINDOW.1);
        // upper half: unchanged, the window hangs from the disc's top
        assert_eq!(folded(300), Rect { x: 100, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 });
        // lower half: the window stands on the disc's bottom edge, so the disc is at its BOTTOM and the room above it is freed
        for y in [560, 700, 1048] {
            let w = folded(y);
            assert_eq!(w.bottom(), y + COMPACT_DOT.1, "the disc's bottom edge is the window's bottom edge (disc at {y})");
            assert_eq!(disc_origin_y(w, Edge::Bottom, 1.0), y, "the disc stays exactly where the human left it (disc at {y})");
            assert!(w.bottom() - COMPACT_DOT.1 - w.y >= 96 + 12, "room above the disc for the 96 px toast and its 12 px neck (disc at {y})");
        }
        // the window is placed around the disc, never the disc around the window: the two edges are one rule (growth_edge_at)
        for y in [100, 481, 482, 700, 1000] {
            let edge = growth_edge_at(y, area(), 1.0);
            assert_eq!(disc_origin_y(folded(y), edge, 1.0), y, "spot {y} ({edge:?}) round-trips");
        }
        // scale 2: 64 physical px disc, 1160 px window
        let big = Rect { x: 0, y: 0, w: 3840, h: 2160 };
        let w2 = island_window_rect_placed(Placed { origin: (200, 1400), expanded: false }, big, 2.0, ISLAND_WINDOW.1);
        assert_eq!(disc_origin_y(w2, Edge::Bottom, 2.0), 1400);
        assert_eq!(w2.bottom(), 1400 + 64);
    }

    #[test]
    fn a_folded_disc_on_the_bottom_edge_never_changes_the_discs_screen_position() {
        // the disc may touch any edge (island-free-drag S3): near the bottom it is clamped, and the window still stands on it
        let clamped = island_window_rect_placed(Placed { origin: (100, 5000), expanded: false }, area(), 1.0, ISLAND_WINDOW.1);
        assert_eq!(clamped.bottom() - COMPACT_DOT.1, 1080 - COMPACT_DOT.1, "the disc sits on the work area's bottom edge");
        assert_eq!(clamped.y, 1080 - ISLAND_WINDOW.1, "the window stands on the disc: it ends where the disc does");
        // and it is not the old top-hanging window any more
        assert_ne!(clamped.y, 1080 - COMPACT_DOT.1);
    }

    #[test]
    fn dropping_a_folded_island_reads_the_disc_back_for_the_edge_it_was_laid_out_with() {
        // island_move_end while folded: the disc spot is read for the edge the window was laid out with, so a lower-half island keeps
        // the disc exactly where the human released it and the window is rebuilt around it
        let folded = |spot_y| island_window_rect_placed(Placed { origin: (300, spot_y), expanded: false }, area(), 1.0, ISLAND_WINDOW.1);
        // top anchored: the window's top-left IS the disc spot
        let high = Rect { x: 300, y: 300, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 };
        assert_eq!(drop_spot(high, false, Edge::Top, 150, area(), 1.0), ((300, 300), Edge::Top));
        assert_eq!(folded(300), high, "the released folded window comes back unchanged");
        // bottom anchored: the window stands on the disc, so its top is one disc and one window above the spot
        let low = folded(900);
        assert_eq!(drop_spot(low, false, Edge::Bottom, 150, area(), 1.0), ((300, 900), Edge::Bottom));
        assert_eq!(folded(900), low);
        // the same folded window read through the two edges: the disc is where that edge says (Top: its top; Bottom: one disc
        // above its bottom), so the saved spot is the one the placement rebuilds
        let top = Rect { x: 300, y: 44, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 };
        let (spot, edge) = drop_spot(top, false, Edge::Top, 150, area(), 1.0);
        assert_eq!((spot, edge), ((300, 44), Edge::Top));
        let (spot, edge) = drop_spot(top, false, Edge::Bottom, 150, area(), 1.0);
        assert_eq!((spot, edge), ((300, 44 + ISLAND_WINDOW.1 - COMPACT_DOT.1), Edge::Bottom), "a bottom-anchored window's disc is one disc above its bottom");
    }

    #[test]
    fn one_drop_keeps_the_open_card_where_it_was_released_for_every_card_height_and_both_edges() {
        // isla-cualquier-lado T5b (R3-drop-card-height): every canvas card (the rest 460, the Compositor menu 520, the Finanzas page
        // 540) released for either edge. The spot's placement must rebuild the card's OWN rect (top for Top, bottom for Bottom), and
        // the edge it reports must be the one that same spot derives (growth_edge_at), so placement, stored edge and data-edge can
        // never disagree.
        let again = |spot: (i32, i32), height| island_window_rect_placed(Placed { origin: spot, expanded: true }, area(), 1.0, height);
        for ch in [CANVAS_REST.1, CANVAS_MENU_H, CANVAS_PAGE_H] {
            for y in [44, 200, 300, 400, 480] {
                for edge in [Edge::Top, Edge::Bottom] {
                    let window = Rect { x: 300, y, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 };
                    let card = match edge { Edge::Top => Rect { x: 300, y, w: CANVAS_REST.0, h: ch }, Edge::Bottom => Rect { x: 300, y: y + ISLAND_WINDOW.1 - ch, w: CANVAS_REST.0, h: ch } };
                    let (spot, next) = drop_spot(window, true, edge, ch, area(), 1.0);
                    assert_eq!(next, growth_edge_at(spot.1, area(), 1.0), "{ch}x{edge:?}@{y}: one read decides the edge");
                    let rebuilt = again(spot, ISLAND_WINDOW.1);
                    assert_eq!(rebuilt.w, ISLAND_WINDOW.0);
                    if next == Edge::Top { assert_eq!(rebuilt.y, card.y, "{ch}x{edge:?}@{y}: the card's top stays put"); }
                    else { assert_eq!(rebuilt.bottom(), card.bottom(), "{ch}x{edge:?}@{y}: the card's bottom stays put"); }
                }
            }
        }
        // the case a disc-height guess gets wrong: a rest canvas released BOTTOM-anchored with its real centre above the midpoint
        // (window 44..624 -> card 164..624, centre 394). The spot is the card's top, so the card does not move at all.
        let (spot, edge) = drop_spot(Rect { x: 300, y: 44, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 }, true, Edge::Bottom, CANVAS_REST.1, area(), 1.0);
        assert_eq!((spot, edge), ((300, 164), Edge::Top));
        assert_eq!(again(spot, ISLAND_WINDOW.1).y, 164, "the card's top is rebuilt at 164, not at the disc-height guess");
    }

    // --- isla-cualquier-lado T6c: what the human SEES decides where the desktop pet lands -----------------------------

    #[test]
    fn the_visible_top_of_the_island_is_the_side_the_human_sees() {
        // the desktop pet flies to the island's VISIBLE top, never to the transparent window: in the upper half that is the
        // window's top (folded and open alike); in the lower half the island stands on the window's bottom edge, so the visible
        // top is one visible height above it (folded disc 32, a canvas card 460 / 520 / 540).
        let window = Rect { x: 100, y: 200, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 };
        for visible in [COMPACT_DOT.1, CANVAS_REST.1, CANVAS_MENU_H, CANVAS_PAGE_H] { assert_eq!(visible_top(window, Edge::Top, visible), 200, "upper half: the window top, whatever is drawn ({visible})"); }
        assert_eq!(visible_top(window, Edge::Bottom, COMPACT_DOT.1), 200 + ISLAND_WINDOW.1 - COMPACT_DOT.1, "folded disc on the window's bottom edge");
        assert_eq!(visible_top(window, Edge::Bottom, CANVAS_REST.1), 200 + ISLAND_WINDOW.1 - CANVAS_REST.1, "the open rest canvas");
        assert_eq!(visible_top(window, Edge::Bottom, CANVAS_PAGE_H), 200 + ISLAND_WINDOW.1 - CANVAS_PAGE_H, "the Finanzas page");
        // scale 2: the same rule in physical px (the disc is 64, the cards 920 and 1080)
        let big = Rect { x: 200, y: 400, w: ISLAND_WINDOW.0 * 2, h: ISLAND_WINDOW.1 * 2 };
        assert_eq!(visible_top(big, Edge::Top, 64), 400);
        assert_eq!(visible_top(big, Edge::Bottom, 64), 400 + big.h - 64);
        assert_eq!(visible_top(big, Edge::Bottom, scaled_height(CANVAS_REST.1, 2.0)), 400 + big.h - 920);
        assert_eq!(visible_top(big, Edge::Bottom, scaled_height(CANVAS_PAGE_H, 2.0)), 400 + big.h - 1080);
        // a stale report taller than the window never puts the island above its own window
        assert_eq!(visible_top(window, Edge::Bottom, 900), 200);
        // and the folded disc is ONE case of this same rule: disc_origin_y delegates to it
        for scale in [1.0, 1.25, 2.0] {
            let win = Rect { x: 0, y: 500, w: scaled_height(ISLAND_WINDOW.0, scale), h: scaled_height(ISLAND_WINDOW.1, scale) };
            for edge in [Edge::Top, Edge::Bottom] {
                assert_eq!(disc_origin_y(win, edge, scale), visible_top(win, edge, scaled_height(COMPACT_DOT.1, scale)));
            }
        }
    }

    /// R3-wiring-source-grep-only (T7): the pet's arithmetic is proven HERE, not by grepping characterhost for a call. Folded it is
    /// the disc whatever the report says; open it is the card the page DRAWS, else the chat's height, else the rest canvas.
    #[test]
    fn island_visible_top_reads_the_drawn_height_from_the_state_the_pet_reads() {
        let window = Rect { x: 100, y: 200, w: ISLAND_WINDOW.0, h: ISLAND_WINDOW.1 };
        // folded: the disc, whatever the report or the chat say
        for (reported, chat, chat_h) in [(Some(CANVAS_REST.1), true, CANVAS_REST.1), (None, false, CANVAS_REST.1), (Some(COMPACT_DOT.1), false, CANVAS_REST.1)] {
            assert_eq!(island_visible_top(window, Edge::Top, false, reported, chat, chat_h, 1.0), 200, "upper half: the window top");
            assert_eq!(island_visible_top(window, Edge::Bottom, false, reported, chat, chat_h, 1.0), 200 + ISLAND_WINDOW.1 - COMPACT_DOT.1, "lower half: one disc above the window bottom");
        }
        // open: the height the page draws wins
        assert_eq!(island_visible_top(window, Edge::Bottom, true, Some(CANVAS_REST.1), false, CANVAS_REST.1, 1.0), 200 + ISLAND_WINDOW.1 - CANVAS_REST.1);
        assert_eq!(island_visible_top(window, Edge::Bottom, true, Some(CANVAS_PAGE_H), true, CANVAS_REST.1, 1.0), 200 + ISLAND_WINDOW.1 - CANVAS_PAGE_H, "the taller Finanzas page card");
        // no report: the card the plan draws (the canvas, or the room a short work area leaves), never a raw constant
        assert_eq!(island_visible_top(window, Edge::Bottom, true, None, true, 280, 1.0), 200 + ISLAND_WINDOW.1 - 280, "the chat's planned card");
        assert_eq!(island_visible_top(window, Edge::Bottom, true, None, false, 280, 1.0), 200 + ISLAND_WINDOW.1 - 280, "the overview reads the same planned card");
        assert_eq!(island_visible_top(window, Edge::Bottom, true, Some(COMPACT_DOT.1), false, CANVAS_REST.1, 1.0), 200 + ISLAND_WINDOW.1 - CANVAS_REST.1);
        // a stale report taller than the window never puts the island above its own window
        assert_eq!(island_visible_top(window, Edge::Bottom, true, Some(900), false, CANVAS_REST.1, 1.0), 200);
        // the same rule in physical px at scale 2: the disc is 64, the rest canvas 920
        let big = Rect { x: 0, y: 0, w: ISLAND_WINDOW.0 * 2, h: ISLAND_WINDOW.1 * 2 };
        assert_eq!(island_visible_top(big, Edge::Bottom, false, None, false, 0, 2.0), big.h - scaled_height(COMPACT_DOT.1, 2.0));
        assert_eq!(island_visible_top(big, Edge::Bottom, true, Some(CANVAS_REST.1), false, CANVAS_REST.1, 2.0), big.h - scaled_height(CANVAS_REST.1, 2.0));
        // folded it is exactly one case of visible_top, so the two rules can never drift
        for edge in [Edge::Top, Edge::Bottom] {
            assert_eq!(island_visible_top(window, edge, false, Some(CANVAS_PAGE_H), true, CANVAS_PAGE_H, 1.0), visible_top(window, edge, COMPACT_DOT.1));
        }
    }

    // R4-001-REG-01: the no-report fallback is the card the plan draws for THIS work area (clamp_card_height), never the canvas.
    #[test]
    fn a_no_report_placement_reads_the_card_the_plan_draws_not_the_canvas() {
        let area = Rect { x: 0, y: 32, w: 1920, h: 320 };
        let window = island_window_rect(area, 1.0);
        let card = chat_visible(area.h, 1.0).1; // 292: the height plan_view draws for this work area
        // bottom-anchored and no report: the card's top meets the window's bottom edge, and the drop spot is one disc above it
        assert_eq!((island_visible_top(window, Edge::Bottom, true, None, false, card, 1.0) + card, island_visible_top(window, Edge::Bottom, true, None, true, card, 1.0) + card, drop_spot(window, true, Edge::Bottom, card, area, 1.0)), (window.bottom(), window.bottom(), ((window.x, window.bottom() - COMPACT_DOT.1), Edge::Bottom)));
        assert_eq!((visible_card_height(None, area.h, 1.0), visible_card_height(None, 1048, 1.0)), (card, CANVAS_REST.1), "the placement's own fallback: the planned card, and the canvas on a roomy screen");
    }
    #[test]
    fn a_logical_visible_height_is_physical_px_like_every_native_size() {
        assert_eq!(scaled_height(COMPACT_DOT.1, 1.0), 32);
        assert_eq!(scaled_height(COMPACT_DOT.1, 2.0), 64);
        assert_eq!(scaled_height(CANVAS_REST.1, 2.0), 920);
        assert_eq!(scaled_height(CANVAS_REST.1, 1.25), 575);
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] { assert_eq!(scaled_height(CANVAS_REST.1, bad), CANVAS_REST.1, "{bad}"); }
    }

    #[test]
    fn the_drop_spot_uses_the_height_that_is_laid_out_not_a_guess() {
        // island_move_end reads the page's settled report, else the card the plan draws for that work area; never the window height.
        assert_eq!(visible_card_height(Some(CANVAS_REST.1), 1048, 1.0), CANVAS_REST.1, "a rest canvas is its own height");
        assert_eq!(visible_card_height(Some(CANVAS_PAGE_H), 1048, 1.0), CANVAS_PAGE_H, "the drawn Finanzas card wins over the guess");
        assert_eq!(visible_card_height(None, 1048, 1.0), CANVAS_REST.1, "no report on a roomy screen: the card the plan draws");
        assert_eq!(visible_card_height(None, 320, 1.0), 320 - EDGE_GAP - CARD_BOTTOM_AIR, "no report on a short screen: the room the plan draws");
        assert_eq!(visible_card_height(Some(COMPACT_DOT.1), 1048, 1.0), CANVAS_REST.1, "the folded disc is not a card height");
        assert_eq!(visible_card_height(Some(10000), 1048, 1.0), 10000, "whatever the page really draws, no second rule");
    }

    #[test]
    fn the_default_placement_leaves_12px_between_the_work_area_top_and_the_card() {
        assert_eq!(island_window_rect(area(), 1.0).y, 32 + 12);
        assert_eq!(island_window_rect(Rect { x: 0, y: 64, w: 3840, h: 2096 }, 2.0).y, 64 + 24, "12 logical px at scale 2");
        let monitor = Rect { x: 0, y: 0, w: 1920, h: 1080 };
        assert_eq!(island_window_rect_for(Some(monitor), monitor, 1.0, ISLAND_WINDOW.1).map(|r| r.y), Some(12));
    }

    #[test]
    fn scaled_size_applies_scale_factor() {
        assert_eq!(scaled_size(COMPACT_DOT, 1.0), (40, 32));
        assert_eq!(scaled_size(ISLAND_WINDOW, 1.0), (792, 580));
        assert_eq!(scaled_size(COMPACT_DOT, 2.0), (80, 64));
        assert_eq!(scaled_size(COMPACT_DOT, 1.25), (50, 40));
        assert_eq!(scaled_size((304, 44), 1.25), (380, 55));
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(scaled_size(COMPACT_DOT, bad), COMPACT_DOT);
        }
    }
    #[test]
    fn intersect_overlaps_and_rejects() {
        let a = Rect { x:0, y:0, w:100, h:100 };
        assert_eq!(intersect(a, Rect { x:50,y:50,w:100,h:100 }), Some(Rect { x:50,y:50,w:50,h:50 }));
        assert_eq!(intersect(a, Rect { x:200,y:0,w:10,h:10 }), None);
        let inner = Rect { x:10,y:10,w:50,h:50 };
        assert_eq!(intersect(a, inner), Some(inner));
    }
    #[test]
    fn clamp_x_keeps_window_inside_work_area() {
        assert_eq!(clamp_x(500,304,area()),500);
        assert_eq!(clamp_x(1900,304,area()),1920-304);
        assert_eq!(clamp_x(-20,304,area()),0);
        assert_eq!(clamp_x(9999,4000,area()),0);
    }
    #[test]
    fn clamp_rect_ports_electron_clamp_bounds() {
        let negative = Rect { x:-1920,y:-200,w:1920,h:1080 };
        assert_eq!(clamp_rect(Rect { x:-4000,y:-600,w:520,h:720 },negative), Rect { x:-1920,y:-200,w:520,h:720 });
        let tiny = Rect { x:-20,y:-30,w:80,h:60 };
        assert_eq!(clamp_rect(Rect { x:1000,y:1000,w:520,h:720 },tiny),tiny);
        for width in (1..700).step_by(19) {
            let work = Rect { x:-1700,y:-100,w:width,h:width+10 };
            let r = clamp_rect(Rect { x:500,y:900,w:520,h:720 },work);
            assert!(r.x >= work.x && r.y >= work.y && r.right() <= work.right() && r.bottom() <= work.bottom());
        }
        let inside = Rect { x:100,y:100,w:304,h:44 };
        assert_eq!(clamp_rect(inside,area()),inside);
    }
    #[test]
    fn initial_position_is_top_center() {
        assert_eq!(initial_position(area(),304,44),Rect { x:808,y:32,w:304,h:44 });
    }
    #[test]
    fn is_click_threshold_boundary() {
        assert!(is_click(0.0,CLICK_THRESHOLD_PX)); assert!(is_click(5.99,CLICK_THRESHOLD_PX));
        assert!(!is_click(6.0,CLICK_THRESHOLD_PX)); assert!(!is_click(42.0,CLICK_THRESHOLD_PX));
        assert!(!is_click(f64::NAN,CLICK_THRESHOLD_PX));
    }
    #[test]
    fn chat_column_width_is_fixed_and_every_view_uses_the_same_native_window() {
        assert_eq!(CHAT_COLUMN_W, CANVAS_REST.0);
        assert_eq!(view_sizes(View::Chat,1920,1048,1.0),(ISLAND_WINDOW,CANVAS_REST));
    }
    #[test]
    fn the_chat_card_is_the_canvas_whatever_the_prompt_rule_used_to_say() {
        // K3-15 T10a: the prompt-rule growth (240 + 40 per message, capped at 300) is GONE; the chat card is a canvas card.
        assert_eq!((CHAT_MIN_H, CHAT_MAX_H), (240, CANVAS_REST.1), "the floor is the old chat minimum, the ceiling the canvas");
        for messages in [0,1,2,3,50,u32::MAX] { assert_eq!(chat_prompt_height(messages), CANVAS_REST.1, "{messages} messages never grow the card"); }
        assert_eq!(chat_visible(1048,1.0),CANVAS_REST);
    }
    #[test]
    fn the_desired_chat_height_never_moves_the_card_off_the_canvas() {
        for desired in [-5,0,239,240,270,300,301,656,i32::MAX] { assert_eq!(chat_visible_for(1048,1.0,desired),CANVAS_REST, "{desired}"); }
        assert_eq!(chat_visible_for(320,1.0,300).1, 320 - EDGE_GAP - 16, "a short work area shrinks the card to its room, whatever the page asks");
        assert_eq!(chat_visible_for(2096,2.0,280),chat_visible_for(1048,1.0,280));
    }
    // K3-15 T10a correction (R4-001): a work area too short for the canvas shrinks the card to its room, floor 240; the page
    // scrolls its body inside it (T10b).
    #[test]
    fn a_roomy_work_area_keeps_the_canvas_card_in_the_chat_and_in_the_overview() {
        for area_h in [1080,1048,900,768,600] { assert_eq!((chat_visible(area_h,1.0), view_sizes(View::Overview,1920,area_h,1.0).1), (CANVAS_REST,CANVAS_REST), "on {area_h} px"); }
        assert_eq!(chat_visible(2096,2.0), CANVAS_REST, "1080 logical at scale 2 is the same roomy screen");
    }
    #[test]
    fn a_short_work_area_shrinks_the_card_to_the_room_it_leaves_and_never_below_the_floor() {
        // EDGE_GAP (12) below the top plus 16 px of air at the far edge: 320 - 28 = 292, over the 240 floor
        for area_h in [480,400,330,320] {
            for card in [chat_visible(area_h,1.0).1, view_sizes(View::Overview,1920,area_h,1.0).1.1] {
                assert_eq!(card, area_h - EDGE_GAP - 16, "work area {area_h}: the card is the room, not the canvas");
                assert!(card < CANVAS_REST.1 && card >= CHAT_MIN_H, "work area {area_h}");
            }
        }
        // the window still clamps to the work area and the shortened card fits inside it
        let short = Rect { x: 0, y: 32, w: 1920, h: 320 }; let window = island_window_rect(short, 1.0);
        assert_eq!((window.h, window.bottom(), chat_visible(320,1.0).1 <= window.h), (320, short.bottom(), true), "the window is clamped to a 320 px work area and holds the card");
        // a tiny screen keeps the floor instead of collapsing the card (clamp_rect keeps the window clickable)
        for area_h in [240,200,150,0] { assert_eq!((chat_visible(area_h,1.0).1, view_sizes(View::Overview,1920,area_h,1.0).1.1), (CHAT_MIN_H,CHAT_MIN_H), "work area {area_h}"); }
    }
    #[test]
    fn the_card_never_exceeds_the_canvas_on_any_work_area_nor_drops_under_the_floor() {
        for scale in [1.0,1.25,2.0,0.0,f64::NAN] {
            let cards = (0..4000).step_by(7).chain([i32::MAX]).map(|h| chat_visible(h,scale).1).collect::<Vec<_>>();
            assert!(cards.iter().all(|&c| (CHAT_MIN_H..=CANVAS_REST.1).contains(&c)) && cards.windows(2).all(|w| w[0] <= w[1]) && cards.last() == Some(&CANVAS_REST.1), "scale {scale}: bounded, monotonic, and i32::MAX is the canvas");
        }
    }
    #[test]
    fn chat_is_never_shorter_than_the_old_horizontal_chat() {
        assert_eq!(CHAT_MIN_H, 240, "the old chat minimum is the card's floor again");
        for h in [0,1,100,240,300,400] { assert!(chat_visible(h,1.0).1 >= CHAT_MIN_H); }
        assert_eq!(chat_visible(100,1.0).1, CHAT_MIN_H, "a tiny work area keeps the floor");
    }
    #[test]
    fn chat_size_is_in_logical_px_whatever_the_scale() {
        assert_eq!(chat_visible(2096,2.0),chat_visible(1048,1.0));
        assert_eq!(chat_visible(1310,1.25),chat_visible(1048,1.0));
        assert_eq!(scaled_size(ISLAND_WINDOW,2.0),(1584,1160));
        for bad in [0.0,-1.0,f64::NAN,f64::INFINITY] { assert_eq!(chat_visible(1048,bad),chat_visible(1048,1.0)); }
    }
    #[test]
    fn the_canvas_and_the_disc_are_untouched_by_the_chat_view() {
        assert_eq!(CANVAS_REST,(504, 460)); assert_eq!(COMPACT_DOT,(40,32));
        assert_eq!(CHAT_COLUMN_W,CANVAS_REST.0); assert_eq!((CHAT_MIN_H, CHAT_MAX_H), (240, CANVAS_REST.1));
    }
    #[test]
    fn the_view_table_agrees_with_the_per_view_functions() {
        assert_eq!(view_sizes(View::Compact,1920,1048,1.0),(ISLAND_WINDOW,COMPACT_DOT));
        assert_eq!(view_sizes(View::Overview,1920,1048,1.0),(ISLAND_WINDOW,CANVAS_REST));
        assert_eq!(view_sizes(View::Chat,1920,1048,1.0),(ISLAND_WINDOW,chat_visible(1048,1.0)));
    }
    #[test]
    fn the_view_table_derived_views_follow_the_work_area_and_scale() {
        for h in [1048,768,600,400] {
            let (window,visible) = view_sizes(View::Chat,1920,h,1.0);
            assert_eq!(window,ISLAND_WINDOW); assert_eq!(visible.1,chat_visible(h,1.0).1); assert!(window.1 >= visible.1);
        }
        for scale in [1.0,1.25,2.0,0.0,f64::NAN] {
            for view in [View::Compact,View::Overview,View::Chat] {
                assert_eq!(view_sizes(view,1920,1048,scale).0,ISLAND_WINDOW);
            }
        }
    }
    #[test]
    fn transition_input_shape_holds_both_endpoints_and_spring_air() {
        // every endpoint is a canvas size now: the union plus 32 px of spring air in x and 16 in y
        assert_eq!(transition_shape(COMPACT_DOT, CANVAS_REST, ISLAND_WINDOW), (536, 476));
        assert_eq!(transition_shape((CANVAS_REST.0, CANVAS_PAGE_H), COMPACT_DOT, ISLAND_WINDOW), (536, 556));
        assert_eq!(transition_shape(ISLAND_WINDOW, CANVAS_MAX, ISLAND_WINDOW), ISLAND_WINDOW);
        assert_eq!(transition_shape((CANVAS_REST.0, CANVAS_MENU_H), COMPACT_DOT, (500, 200)), (500, 200));
        assert_eq!(transition_shape(CANVAS_REST, COMPACT_DOT, ISLAND_WINDOW),
            transition_shape(COMPACT_DOT, CANVAS_REST, ISLAND_WINDOW));
    }

    // --- #493 step B (human: «Fija arriba al centro, como Coucou»): ONE fixed window ------------------------------------

    #[test]
    fn the_island_window_is_one_fixed_size_for_every_view() {
        assert_eq!(ISLAND_WINDOW, (792, 580), "CANVAS_MAX 760x540 + 16 px of air each side and 40 px below");
        for view in [View::Compact, View::Overview, View::Chat] {
            let (window, visible) = view_sizes(view, 1920, 1048, 1.0);
            assert_eq!(window, ISLAND_WINDOW, "{view:?}: the native window never changes with the view");
            assert!(visible.0 <= window.0 && visible.1 <= window.1 - 16, "{view:?}: the visible island fits inside with air");
        }
        assert_eq!(view_sizes(View::Compact, 1920, 1048, 1.0).1, COMPACT_DOT);
        assert_eq!(view_sizes(View::Overview, 1920, 1048, 1.0).1, CANVAS_REST);
        assert_eq!(view_sizes(View::Chat, 1920, 1048, 1.0).1, CANVAS_REST);
    }

    #[test]
    fn the_island_window_sits_top_centre_of_the_work_area_and_is_clamped_to_it() {
        let a = area();
        let r = island_window_rect(a, 1.0);
        assert_eq!((r.w, r.h), (792, 580));
        assert_eq!(r.y, a.y + EDGE_GAP, "isla-cualquier-lado S1: 12 px below the top edge (was flush)");
        assert_eq!(r.x + r.w / 2, a.x + a.w / 2, "centred on the work area");
        // physical px at another scale
        let big = Rect { x: 0, y: 64, w: 3840, h: 2096 };
        let r2 = island_window_rect(big, 2.0);
        assert_eq!((r2.w, r2.h, r2.y), (1584, 1160, 64 + 24));
        // a work area smaller than the window shrinks it onto the screen, never off it
        let tiny = Rect { x: 10, y: 20, w: 500, h: 300 };
        let r3 = island_window_rect(tiny, 1.0);
        assert_eq!((r3.x, r3.y, r3.w, r3.h), (10, 20, 500, 300));
        assert!(clamp_rect(r3, tiny) == r3);
    }

    #[test]
    fn the_input_shape_is_the_visible_island_clamped_between_the_bar_and_the_window() {
        // the page reports what it draws; Rust never lets it make the island unclickable (below the DISC) or larger than the window
        for (asked, expected) in [((40, 32), (40, 32)), ((504, 460), (504, 460)), ((760, 540), (760, 540)), ((0, 0), (40, 32)), ((-5, 9), (40, 32)),
            ((10_000, 10_000), (792, 580)), ((504, 5_000), (504, 580)), ((100, 200), (100, 200))] {
            assert_eq!(clamp_island_shape(asked.0, asked.1, ISLAND_WINDOW), expected, "{asked:?}");
        }
        // a window clamped by a small screen bounds it too
        assert_eq!(clamp_island_shape(760, 540, (500, 300)), (500, 300));
        // and the rect inside the window: horizontally centred, glued to the top — the disc's own box in compact
        assert_eq!(island_shape_rect(CANVAS_MAX, ISLAND_WINDOW), (16, 0, 760, 540));
        assert_eq!(island_shape_rect(COMPACT_DOT, ISLAND_WINDOW), ((ISLAND_WINDOW.0 - COMPACT_DOT.0) / 2, 0, COMPACT_DOT.0, COMPACT_DOT.1));
        assert_eq!(island_shape_rect(ISLAND_WINDOW, ISLAND_WINDOW), (0, 0, 792, 580));
    }

    #[test]
    fn window_height_grows_on_demand_up_to_70_percent_of_the_work_area_and_never_below_the_fixed_window() {
        // 1048 logical px of work area at scale 1 -> cap floor(1048 * 0.70) = 733
        assert_eq!(clamp_window_height(300, 1048, 1.0), ISLAND_WINDOW.1, "never shorter than the fixed window");
        assert_eq!(clamp_window_height(ISLAND_WINDOW.1, 1048, 1.0), ISLAND_WINDOW.1);
        assert_eq!(clamp_window_height(600, 1048, 1.0), 600);
        assert_eq!(clamp_window_height(733, 1048, 1.0), 733);
        assert_eq!(clamp_window_height(900, 1048, 1.0), 733, "capped at 70% of the work area");
        assert_eq!(clamp_window_height(i32::MAX, 1048, 1.0), 733);
        assert_eq!(clamp_window_height(i32::MIN, 1048, 1.0), ISLAND_WINDOW.1);
        // physical work area is divided by the scale: 2096 phys at 2.0 is the same 1048 logical px
        assert_eq!(clamp_window_height(900, 2096, 2.0), 733);
        // a short screen never pushes the window below its fixed size (clamp_rect keeps it on screen)
        assert_eq!(clamp_window_height(900, 400, 1.0), ISLAND_WINDOW.1);
        // junk scale falls back to 1
        for bad in [0.0, -2.0, f64::NAN, f64::INFINITY] { assert_eq!(clamp_window_height(900, 1048, bad), 733, "{bad}"); }
    }
    #[test]
    fn a_taller_window_keeps_the_top_anchor_the_width_and_the_screen() {
        let area = area();
        let base = island_window_rect(area, 1.0);
        assert_eq!(island_window_rect_h(area, 1.0, ISLAND_WINDOW.1), base, "the default height is the fixed window");
        let tall = island_window_rect_h(area, 1.0, 600);
        assert_eq!((tall.x, tall.y, tall.w, tall.h), (base.x, base.y, base.w, 600));
        // too tall for the area: clamp_rect keeps it on screen
        let huge = island_window_rect_h(area, 1.0, 5000);
        assert_eq!((huge.y, huge.h), (area.y, area.h));
        assert_eq!(island_window_rect_h(area, 2.0, 500).h, 1000, "the height is logical, scaled to physical");
    }

    #[test]
    fn the_window_is_centred_on_the_monitor_not_on_a_work_area_a_side_dock_has_shifted() {
        // 1920x1080 monitor, a 46 px dock on the LEFT: GNOME's work area is x=46, w=1874, so its centre is 983 (23 px right of the
        // screen centre 960). The island hangs from the top centre of the SCREEN (like a notch), not of what a dock left over.
        let monitor = Rect { x: 0, y: 0, w: 1920, h: 1080 };
        let work = Rect { x: 46, y: 0, w: 1874, h: 1080 };
        let r = island_window_rect_on(monitor, work, 1.0, ISLAND_WINDOW.1);
        assert_eq!(r.x + r.w / 2, 960, "window centre = monitor centre");
        assert_eq!((r.x, r.w), (564, 792));
        assert_eq!(r.y, work.y + EDGE_GAP, "the top still honours the work area (a top panel pushes it down), 12 px below it");
        // a top panel: y comes from the work area, x from the monitor
        let top = island_window_rect_on(monitor, Rect { x: 0, y: 32, w: 1920, h: 1048 }, 1.0, ISLAND_WINDOW.1);
        assert_eq!((top.x, top.y), (564, 32 + 12));
        // a second monitor to the right keeps its own centre
        let second = Rect { x: 1920, y: 0, w: 2560, h: 1440 };
        let r2 = island_window_rect_on(second, second, 1.0, ISLAND_WINDOW.1);
        assert_eq!(r2.x + r2.w / 2, 1920 + 1280);
        // the dock on the RIGHT shifts the other way: still the monitor centre
        let right = island_window_rect_on(monitor, Rect { x: 0, y: 0, w: 1874, h: 1080 }, 1.0, ISLAND_WINDOW.1);
        assert_eq!(right.x + right.w / 2, 960);
        // a monitor narrower than the window clamps inside the work area (being on screen wins)
        let tiny = island_window_rect_on(Rect { x: 0, y: 0, w: 500, h: 400 }, Rect { x: 0, y: 0, w: 500, h: 400 }, 1.0, ISLAND_WINDOW.1);
        assert!(tiny.x >= 0 && tiny.right() <= 500);
        // without a monitor the work area is the only truth: today's behaviour
        assert_eq!(island_window_rect_h(work, 1.0, ISLAND_WINDOW.1), island_window_rect_on(work, work, 1.0, ISLAND_WINDOW.1));
    }

    // ── The display scale under XWayland native scaling (#503, handoff «isla escala 125») ──
    // GNOME at 125 %: the logical screen is 1536x864 and Xwayland draws it at an integer 2x, so the X root is 3072x1728 and the
    // monitor the island sees is 3072x1728 PHYSICAL px with GDK scale 2. With NO RandR output (the virtual screen-share monitor
    // removed) GDK falls back to scale 1 while the root keeps its native geometry: reading that 1 as a measurement drew the island
    // at half size and off-centre. A scale is only a measurement while a monitor backs it.
    fn native_125() -> Rect { Rect { x: 0, y: 0, w: 3072, h: 1728 } }

    #[test]
    fn a_scale_is_a_reading_only_while_a_monitor_backs_it() {
        assert_eq!(effective_scale(2.0, Some(native_125())), Some(2.0));
        assert_eq!(effective_scale(1.0, Some(Rect { x: 0, y: 0, w: 1920, h: 1080 })), Some(1.0));
        assert_eq!(effective_scale(1.0, None), None, "no monitor: GDK's 1 is a fallback, not a reading");
        assert_eq!(effective_scale(2.0, None), None);
        assert_eq!(effective_scale(2.0, Some(Rect { x: 0, y: 0, w: 0, h: 0 })), None, "a 0-wide monitor is no monitor");
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(effective_scale(bad, Some(native_125())), Some(1.0), "a junk reading with a monitor falls back to 1 like valid_scale");
        }
    }

    #[test]
    fn the_island_keeps_its_logical_size_and_the_screen_centre_at_1_1_25_native_and_2() {
        // (monitor in X px, GDK scale, expected window in X px, expected centre x)
        for (monitor, scale, size, centre) in [
            (Rect { x: 0, y: 0, w: 1920, h: 1080 }, 1.0, (792, 580), 960),
            (native_125(), 2.0, (1584, 1160), 1536),
            (Rect { x: 0, y: 0, w: 3840, h: 2160 }, 2.0, (1584, 1160), 1920),
        ] {
            let r = island_window_rect_for(Some(monitor), monitor, scale, ISLAND_WINDOW.1).expect("a monitor is there");
            assert_eq!((r.w, r.h), size, "logical 792x580 at scale {scale}");
            assert_eq!(r.x + r.w / 2, centre, "centred on the monitor's X geometry at scale {scale}");
            assert_eq!(r.y, monitor.y + (f64::from(EDGE_GAP) * scale) as i32, "12 logical px below the top at scale {scale}");
            assert_eq!(r.w as f64 / scale, 792.0, "the same LOGICAL width whatever the scale");
        }
    }

    #[test]
    fn without_a_monitor_nothing_is_placed_and_the_decision_does_not_depend_on_launch_timing() {
        let stale_area = Rect { x: 94, y: 64, w: 2978, h: 1664 };
        for scale in [1.0, 2.0, 1.25] {
            assert_eq!(island_window_rect_for(None, stale_area, scale, ISLAND_WINDOW.1), None, "no monitor at scale {scale}: keep the last placement");
            assert_eq!(island_window_rect_for(Some(Rect { x: 0, y: 0, w: 0, h: 0 }), stale_area, scale, ISLAND_WINDOW.1), None);
        }
        // launching with no monitor and the monitor arriving later gives EXACTLY what launching with it present gives
        let present = island_window_rect_for(Some(native_125()), native_125(), 2.0, ISLAND_WINDOW.1);
        let waited = [None, None].into_iter().chain([Some(native_125())]).fold(None, |last, m| island_window_rect_for(m, native_125(), 2.0, ISLAND_WINDOW.1).or(last));
        assert_eq!(waited, present);
    }


    #[test]
    fn the_disc_the_island_page_declares_is_the_one_geometry_keeps_on_screen() {
        // One source of truth: island-layout.js declares the disc's box as COMPACT_DOT_W / COMPACT_DOT_H, and geometry::COMPACT_DOT
        // (the native input shape, the placement keep-box and the hidden strip's activation zone) is exactly that box. A page disc
        // that moved without this constant silently shrank the clickable island (or kept a bar on screen that is not drawn).
        let js = include_str!("../frontend/island-layout.js");
        let declared = |name: &str| -> i32 {
            let at = js.find(&format!("const {name} = ")).unwrap_or_else(|| panic!("island-layout.js declares {name}"));
            js[at..].split_once('=').expect("a value").1.trim_start().chars().take_while(|c| c.is_ascii_digit()).collect::<String>()
                .parse::<i32>().unwrap_or_else(|_| panic!("{name} is a decimal constant"))
        };
        assert_eq!((declared("COMPACT_DOT_W"), declared("COMPACT_DOT_H")), COMPACT_DOT,
            "island-layout.js COMPACT_DOT_W / COMPACT_DOT_H vs geometry::COMPACT_DOT");
        assert!(COMPACT_DOT.0 <= ISLAND_WINDOW.0 && COMPACT_DOT.1 <= ISLAND_WINDOW.1, "the disc fits the window");
    }

    // --- K3-15 T10a (S15; human, 9-dic: «lo quiero exactamente igual en tamaño y todo igual al canvas», choice «canvas
    // completo, ventana crece»): the card IS the design's canvas, and the ONE native window is built around its maximum. ---

    #[test]
    fn the_canvas_is_the_approved_table_of_the_boards() {
        // the rest island 504x460 (left rail min 72 | centre 360 | right rail min 72), the left rail open 632x460, both open
        // 760x460, the folded island 200x460, folded with both rails at their minimum 72x460, the Compositor menu 504x520, the
        // Finanzas page 504x540; radius 20 on every card (was 26).
        assert_eq!(CANVAS_REST, (504, 460));
        assert_eq!(CANVAS_LEFT_OPEN, (632, 460));
        assert_eq!(CANVAS_BOTH_OPEN, (760, 460));
        assert_eq!(CANVAS_FOLD, (200, 460));
        assert_eq!(CANVAS_FOLD_MIN, (72, 460));
        assert_eq!(CANVAS_MENU_H, 520);
        assert_eq!(CANVAS_PAGE_H, 540);
        assert_eq!(CANVAS_RADIUS, 20);
        assert_eq!(CANVAS_MAX, (760, 540));
        // the rail arithmetic the boards measure: 504 = 72 + 360 + 72, and each open rail adds the same 128
        let rail = CANVAS_LEFT_OPEN.0 - CANVAS_REST.0;
        assert_eq!(rail, CANVAS_BOTH_OPEN.0 - CANVAS_LEFT_OPEN.0, "the two rails add the same width");
        assert_eq!(CANVAS_REST.0, CANVAS_FOLD_MIN.0 + 360 + CANVAS_FOLD_MIN.0, "72 | centre 360 | 72");
        assert_eq!(CANVAS_MAX, (CANVAS_BOTH_OPEN.0, CANVAS_PAGE_H), "the widest and the tallest canvas");
        // the disc is NOT a canvas card (the product's fold-to-Koda disc): untouched (open question for the human)
        assert_eq!(COMPACT_DOT, (40, 32));
    }

    #[test]
    fn the_one_window_is_the_canvas_max_plus_air_and_every_canvas_size_fits_inside_it() {
        assert_eq!(ISLAND_WINDOW, (792, 580), "canvas 760x540 + 16 px of air each side and 40 px below");
        let air_x = (ISLAND_WINDOW.0 - CANVAS_MAX.0) / 2;
        let air_bottom = ISLAND_WINDOW.1 - CANVAS_MAX.1;
        assert!(air_x >= 16, "at least 16 px of side air, got {air_x}");
        assert!(air_bottom >= 40, "at least 40 px below the card, got {air_bottom}");
        for (w, h) in [CANVAS_REST, CANVAS_LEFT_OPEN, CANVAS_BOTH_OPEN, CANVAS_FOLD, CANVAS_FOLD_MIN,
            (CANVAS_REST.0, CANVAS_MENU_H), (CANVAS_REST.0, CANVAS_PAGE_H)] {
            assert!(w <= ISLAND_WINDOW.0 - 2 * air_x.max(16) && h <= ISLAND_WINDOW.1 - air_bottom.max(40), "{w}x{h} does not fit the window with its air");
            // the native input shape of a canvas card is that card, centred in the window: never the whole window
            assert_eq!(island_shape_rect((w, h), ISLAND_WINDOW), ((ISLAND_WINDOW.0 - w) / 2, 0, w, h), "{w}x{h}: the centred card");
        }
        // the transition union still holds every endpoint plus the spring air inside the same window
        let (tw, th) = transition_shape(COMPACT_DOT, CANVAS_MAX, ISLAND_WINDOW);
        assert!((tw, th) == (792, 556), "the canvas transition union {tw}x{th} plus its air fits the window");
        assert!(tw <= ISLAND_WINDOW.0 && th <= ISLAND_WINDOW.1);
    }

    #[test]
    fn the_default_window_is_top_centre_of_the_monitor_at_792_wide() {
        let monitor = Rect { x: 0, y: 0, w: 1920, h: 1080 };
        let r = island_window_rect_on(monitor, area(), 1.0, ISLAND_WINDOW.1);
        assert_eq!((r.w, r.h), ISLAND_WINDOW);
        assert_eq!(r.x, 564, "(1920 - 792) / 2");
        assert_eq!(r.x + r.w / 2, 960, "centred on the monitor");
        assert_eq!(r.y, 32 + EDGE_GAP, "top-centred, EDGE_GAP below the work area's top");
        // at scale 2 the same logical window, still centred on the monitor
        let big = Rect { x: 0, y: 0, w: 3840, h: 2160 };
        let r2 = island_window_rect_on(big, big, 2.0, ISLAND_WINDOW.1);
        assert_eq!((r2.w, r2.h), (1584, 1160));
        assert_eq!(r2.x + r2.w / 2, 1920);
    }

    #[test]
    fn every_view_draws_a_canvas_card_so_the_visible_size_is_the_canvas() {
        assert_eq!(view_sizes(View::Overview, 1920, 1048, 1.0).1, CANVAS_REST, "the overview card is the rest canvas");
        assert_eq!(view_sizes(View::Chat, 1920, 1048, 1.0).1, CANVAS_REST, "the chat card is a canvas card too");
        assert_eq!(view_sizes(View::Compact, 1920, 1048, 1.0).1, COMPACT_DOT, "the folded island is still only the disc");
        // no prompt-rule growth any more: the chat card is the canvas height on every conversation and screen
        assert_eq!(chat_prompt_height(0), CANVAS_REST.1);
        assert_eq!(chat_prompt_height(50), CANVAS_REST.1);
        assert_eq!(clamp_chat_height(240, 1048, 1.0), CANVAS_REST.1);
        assert_eq!(clamp_chat_height(900, 300, 2.0), CHAT_MIN_H, "150 logical px of work area keeps the floor");
        assert_eq!(chat_visible(1048, 1.0), CANVAS_REST);
        assert_eq!(chat_visible_for(2096, 2.0, 300), CANVAS_REST);
        // the card that is drawn is the card the drop-spot arithmetic falls back to
        assert_eq!(visible_card_height(None, 1048, 1.0), CANVAS_REST.1);
        assert_eq!(visible_card_height(None, 100, 1.0), CHAT_MIN_H, "a tiny work area keeps the floor");
        assert_eq!(visible_card_height(Some(CANVAS_PAGE_H), 1048, 1.0), CANVAS_PAGE_H, "a taller canvas the page really draws wins");
    }

    // --- AVISOS-03 T6 (S4, L10): the native island window is user-resizable with a 760x460 floor ----------------

    #[test]
    fn the_native_window_minimum_is_760_by_460_and_the_default_stays_above_it() {
        assert_eq!(MIN_WINDOW, (760, 460), "S4/L10: the native island window never goes below 760x460 logical px");
        assert!(ISLAND_WINDOW.0 >= MIN_WINDOW.0 && ISLAND_WINDOW.1 >= MIN_WINDOW.1, "the default 792x580 window is at least the floor");
        // the drawn sizes do not change with the resizable window (L10)
        assert_eq!(COMPACT_DOT, (40, 32));
        assert_eq!(CANVAS_REST, (504, 460));
        assert_eq!(CANVAS_BOTH_OPEN, (760, 460));
        assert_eq!(CANVAS_MAX, (760, 540));
        // the drawn card stays centred and top-anchored inside a larger user-resized window
        let big = (1000, 700);
        assert_eq!(clamp_island_shape(CANVAS_REST.0, CANVAS_REST.1, big), CANVAS_REST);
        assert_eq!(island_shape_rect(CANVAS_REST, big), ((1000 - CANVAS_REST.0) / 2, 0, CANVAS_REST.0, CANVAS_REST.1));
        assert_eq!(island_shape_rect(COMPACT_DOT, big), ((1000 - COMPACT_DOT.0) / 2, 0, COMPACT_DOT.0, COMPACT_DOT.1));
    }

    #[test]
    fn the_placement_funnel_only_grows_the_window_the_user_made() {
        let a = area(); // 1920x1048 at scale 1
        // the default view needs the ISLAND_WINDOW envelope (792x580 = the 760x540 max card plus its air); a window made
        // smaller than that is grown back to the envelope, never further and never below the current size
        assert_eq!(grow_only_window_size(MIN_WINDOW, ISLAND_WINDOW, a, 1.0), ISLAND_WINDOW, "a shrunk window is grown to the envelope the card needs");
        assert_eq!(grow_only_window_size(ISLAND_WINDOW, ISLAND_WINDOW, a, 1.0), ISLAND_WINDOW, "the default window is left alone");
        assert_eq!(grow_only_window_size((1000, 700), ISLAND_WINDOW, a, 1.0), (1000, 700), "a window the human enlarged is never shrunk back down");
        // a long question taller than the current window grows only the height, keeping the human's wider window
        assert_eq!(grow_only_window_size((1000, 580), (792, 760), a, 1.0), (1000, 760));
        assert_eq!(grow_only_window_size(ISLAND_WINDOW, (792, 733), a, 1.0), (792, 733));
        // per axis: a taller current window is kept while the width grows to what the view needs
        assert_eq!(grow_only_window_size((792, 900), ISLAND_WINDOW, a, 1.0), (792, 900));
        // never below the 760x460 floor
        assert_eq!(grow_only_window_size((100, 100), (100, 100), a, 1.0), MIN_WINDOW);
        // clamped to the work area, converted from the logical sizes with the same scale
        assert_eq!(grow_only_window_size((3000, 2000), (3000, 2000), a, 1.0), (a.w, a.h));
        let big = Rect { x: 0, y: 0, w: 3840, h: 2160 };
        assert_eq!(grow_only_window_size((2000, 1400), ISLAND_WINDOW, big, 2.0), (1920, 1080));
        // a work area smaller than the floor still keeps the floor
        let tiny = Rect { x: 0, y: 0, w: 600, h: 400 };
        assert_eq!(grow_only_window_size((100, 100), ISLAND_WINDOW, tiny, 1.0), MIN_WINDOW);
        // no event classification: repeating the funnel never changes its own answer
        let once = grow_only_window_size((1000, 580), (792, 760), a, 1.0);
        assert_eq!(grow_only_window_size(once, (792, 760), a, 1.0), once);
        assert_eq!(grow_only_window_size(once, ISLAND_WINDOW, a, 1.0), once, "the same window survives every later placement");
    }
}
