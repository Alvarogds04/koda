//! Island interaction policy. Pointer travel distinguishes clicks from cancelled gestures;
//! every view lives in the same native window. The expanded card grows toward the free half of its screen
//! (geometry::growth_edge_at, isla-cualquier-lado S1): every plan carries that edge to the page.
use crate::geometry::{self, Edge, Rect};

pub trait WindowIo {
    fn outer_position(&self) -> (i32, i32);
    fn size(&self) -> (i32, i32);
    fn scale(&self) -> f64;
    fn set_outer_position(&self, x: i32, y: i32);
}

pub fn screen_at(io: &dyn WindowIo, client: (f64, f64)) -> (f64, f64) {
    let (x, y) = io.outer_position();
    (x as f64 + client.0 * io.scale(), y as f64 + client.1 * io.scale())
}

#[derive(Debug)]
struct Press { last: (f64, f64), movement: f64 }

#[derive(Debug, PartialEq)]
pub enum ReleaseOutcome {
    Toggle(TogglePlan),
    Cancelled,
}

impl ReleaseOutcome {
    /// Island gestures no longer produce placements to persist.
    pub fn saved_position(&self) -> Option<(i32, i32)> { None }
}

#[derive(Debug, PartialEq)]
pub enum TogglePlan {
    Expand { size: (i32, i32), rect: Rect, edge: Edge },
    Collapse { size: (i32, i32), rect: Rect, edge: Edge },
}
impl TogglePlan {
    pub fn size(&self) -> (i32, i32) {
        match self { Self::Expand { size, .. } | Self::Collapse { size, .. } => *size }
    }
    pub fn rect(&self) -> Rect {
        match self { Self::Expand { rect, .. } | Self::Collapse { rect, .. } => *rect }
    }
    pub fn edge(&self) -> Edge {
        match self { Self::Expand { edge, .. } | Self::Collapse { edge, .. } => *edge }
    }
    pub fn is_expand(&self) -> bool { matches!(self, Self::Expand { .. }) }
}

#[derive(Debug, PartialEq)]
pub struct ViewPlan {
    pub chat: bool,
    pub size: (i32, i32),
    pub rect: Rect,
    /// Compatibility read-back: the stage is always the fixed window too.
    pub stage: Rect,
    pub visible: (i32, i32),
    pub edge: Edge,
}

#[derive(Debug, Default)]
pub struct Core {
    pub edge: Edge,
    pub expanded: bool,
    pub chat: bool,
    press: Option<Press>,
    chat_height: i32,
}
impl Core {
    pub fn new() -> Self { Self::default() }
    pub fn press(&mut self, io: &dyn WindowIo, client: (f64, f64)) {
        self.press = Some(Press { last: screen_at(io, client), movement: 0.0 });
    }
    pub fn press_active(&self) -> bool { self.press.is_some() }
    /// Track travel only. The character's independent host owns desktop dragging.
    pub fn drag(&mut self, io: &dyn WindowIo, _area: Rect, client: (f64, f64)) -> Option<(i32, i32)> {
        let press = self.press.as_mut()?;
        let next = screen_at(io, client);
        press.movement += (next.0 - press.last.0).hypot(next.1 - press.last.1);
        press.last = next;
        None
    }
    pub fn release(&mut self, io: &dyn WindowIo, area: Rect, client: (f64, f64), cancelled: bool) -> ReleaseOutcome {
        let Some(press) = self.press.take() else { return ReleaseOutcome::Cancelled };
        let next = screen_at(io, client);
        let movement = press.movement + (next.0 - press.last.0).hypot(next.1 - press.last.1);
        // Pointer releases only open the compact bar. Collapse remains an
        // explicit/non-press action, even for stale or direct IPC callers.
        if self.expanded || cancelled || !geometry::is_click(movement, geometry::CLICK_THRESHOLD_PX) {
            return ReleaseOutcome::Cancelled;
        }
        ReleaseOutcome::Toggle(self.toggle(io, area))
    }
    pub fn toggle(&mut self, io: &dyn WindowIo, area: Rect) -> TogglePlan {
        let rect = geometry::island_window_rect(area, io.scale());
        let size = (rect.w, rect.h);
        let edge = self.growth_edge(io, area);
        self.edge = edge;
        self.expanded = !self.expanded;
        self.chat = false;
        if self.expanded { TogglePlan::Expand { size, rect, edge } }
        else { TogglePlan::Collapse { size, rect, edge } }
    }
    pub fn plan_view(&mut self, io: &dyn WindowIo, area: Rect, chat: bool) -> Option<ViewPlan> {
        if !self.expanded || self.chat == chat { return None; }
        // K3-15 T10a: every view draws a canvas card, shortened on a short screen (clamp_card_height); no prompt-rule growth.
        // The height the plan draws is KEPT: every no-report fallback (visible_card_height, island_visible_top, drop_spot) reads it.
        self.chat_height = geometry::clamp_chat_height(self.chat_height(), area.h, io.scale());
        let visible = if chat {
            geometry::chat_visible_for(area.h, io.scale(), self.chat_height)
        } else { geometry::overview_visible(area.h, io.scale()) };
        self.chat = chat;
        Some(self.view_plan(io, area, visible))
    }
    /// The height the plan draws for this work area (clamp_card_height). 0 = nothing planned yet: the canvas, the roomiest case.
    pub fn chat_height(&self) -> i32 {
        if self.chat_height == 0 { geometry::CHAT_MAX_H } else { self.chat_height.clamp(geometry::CHAT_MIN_H, geometry::CHAT_MAX_H) }
    }
    /// The page's `height` action (chat.js). With the canvas (T10a) the chat card's height IS the canvas height where the work area
    /// fits it, so this only validates and then reports «nothing to change»: the growth rule that used to move it is gone, and the
    /// plan never resizes the native window for it. A short work area shortens the card in plan_view, not here.
    pub fn plan_chat_height(&mut self, io: &dyn WindowIo, area: Rect, desired: i32) -> Option<ViewPlan> {
        if !self.expanded || !self.chat { return None; }
        let height = geometry::clamp_chat_height(desired, area.h, io.scale());
        if height == self.chat_height() { return None; }
        self.chat_height = height;
        Some(self.view_plan(io, area, (geometry::CHAT_COLUMN_W, height)))
    }
    fn view_plan(&mut self, io: &dyn WindowIo, area: Rect, visible: (i32, i32)) -> ViewPlan {
        let rect = geometry::island_window_rect(area, io.scale());
        let edge = self.growth_edge(io, area);
        self.edge = edge;
        ViewPlan { chat: self.chat, size: (rect.w, rect.h), rect, stage: rect, visible, edge }
    }
    /// Where the island is now decides the side the card grows to: the disc spot is read back from the live window for the edge
    /// the window was laid out with, so one expanded card never flips edge. Folded, that edge is `self.edge` too: the window
    /// hangs from the disc's top in the upper half and stands on the disc's bottom in the lower half
    /// (geometry::island_window_rect_placed), and the placement and the release keep `self.edge` in step with it.
    fn growth_edge(&self, io: &dyn WindowIo, area: Rect) -> Edge {
        let (x, y) = io.outer_position();
        let (w, h) = io.size();
        let origin_y = geometry::disc_origin_y(Rect { x, y, w, h }, self.edge, io.scale());
        geometry::growth_edge_at(origin_y, area, io.scale())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    fn area() -> Rect { Rect { x: 0, y: 32, w: 1920, h: 1048 } }
    struct FakeIo { pos: Cell<(i32, i32)>, size: Cell<(i32, i32)>, scale: f64 }
    impl FakeIo {
        fn compact_top() -> Self {
            Self { pos: Cell::new((624, 32)), size: Cell::new(geometry::ISLAND_WINDOW), scale: 1.0 }
        }
        fn apply(&self, plan: &TogglePlan) {
            self.size.set(plan.size()); self.pos.set((plan.rect().x, plan.rect().y));
        }
    }
    impl WindowIo for FakeIo {
        fn outer_position(&self) -> (i32, i32) { self.pos.get() }
        fn size(&self) -> (i32, i32) { self.size.get() }
        fn scale(&self) -> f64 { self.scale }
        fn set_outer_position(&self, x: i32, y: i32) { self.pos.set((x, y)); }
    }
    fn expanded_top() -> (Core, FakeIo) {
        let io = FakeIo::compact_top(); let mut core = Core::new(); io.apply(&core.toggle(&io, area())); (core, io)
    }
    #[test]
    fn every_view_plan_keeps_the_fixed_window_and_chat_reports_are_idempotent() {
        for scale in [1.0, 1.25, 2.0] {
            let mut io = FakeIo::compact_top(); io.scale = scale;
            let rect = geometry::island_window_rect(area(), scale);
            io.pos.set((rect.x, rect.y)); io.size.set((rect.w, rect.h));
            let mut core = Core::new();
            assert_eq!(core.toggle(&io, area()).rect(), rect);
            let chat = core.plan_view(&io, area(), true).unwrap();
            assert_eq!((chat.rect, chat.stage, chat.size), (rect, rect, (rect.w, rect.h)));
            assert!(core.plan_chat_height(&io, area(), 240).is_none());
            // T10a: no prompt-rule growth, so no reported height ever changes the card or the window
            assert!(core.plan_chat_height(&io, area(), geometry::CANVAS_PAGE_H).is_none(), "the chat card is the canvas: nothing to grow");
            assert!(core.plan_chat_height(&io, area(), i32::MAX).is_none());
            assert_eq!(core.plan_view(&io, area(), false).unwrap().rect, rect);
            assert_eq!(core.toggle(&io, area()).rect(), rect);
        }
    }
    #[test]
    fn dragging_the_island_never_moves_it_or_produces_a_saved_position() {
        for expanded in [false, true] {
            let io = FakeIo::compact_top(); let mut core = Core::new(); core.expanded = expanded;
            let original = io.outer_position(); core.press(&io, (20.0, 16.0));
            assert_eq!(core.drag(&io, area(), (200.0, 800.0)), None);
            let released = core.release(&io, area(), (200.0, 800.0), false);
            assert_eq!(released, ReleaseOutcome::Cancelled); assert_eq!(released.saved_position(), None);
            assert_eq!(io.outer_position(), original); assert_eq!(core.expanded, expanded);
        }
    }
    #[test]
    fn an_expanded_press_never_toggles_even_without_a_question_or_movement() {
        let (mut core, io) = expanded_top();
        core.plan_view(&io, area(), true).unwrap();
        core.press(&io, (20.0, 16.0));
        assert_eq!(core.release(&io, area(), (20.0, 16.0), false), ReleaseOutcome::Cancelled);
        assert!(core.expanded && core.chat);
        assert!(!core.press_active());
    }

    #[test]
    fn drag_without_press_is_ignored() {
        assert_eq!(Core::new().drag(&FakeIo::compact_top(), area(), (10.0, 10.0)), None);
    }
    #[test]
    fn short_click_toggles_to_overview_anchored_at_top() {
        let io = FakeIo::compact_top(); let mut core = Core::new();
        core.press(&io, (50.0, 20.0)); core.drag(&io, area(), (53.0, 20.0));
        let ReleaseOutcome::Toggle(plan) = core.release(&io, area(), (53.0, 20.0), false) else { panic!("short click"); };
        assert!(plan.is_expand()); assert_eq!(plan.rect(), geometry::island_window_rect(area(), 1.0));
        assert!(core.expanded); assert_eq!(core.edge, Edge::Top);
    }
    // isla-cualquier-lado S1/S5 (T5): the edge the expanded card grows from follows where the island IS (geometry::growth_edge),
    // no longer a hard-coded Top. area() is y 32..1080, midpoint 556; the card is 150 tall at the window's top.
    #[test]
    fn an_island_in_the_lower_half_expands_anchored_on_its_bottom_edge() {
        let io = FakeIo::compact_top(); io.pos.set((564, 800));
        let mut core = Core::new();
        let plan = core.toggle(&io, area());
        assert!(plan.is_expand());
        assert_eq!(plan.edge(), Edge::Bottom, "the rest canvas' centre 800 + 230 is below the midpoint 556");
        assert_eq!(core.edge, Edge::Bottom);
        // the views of the same expanded card report the same edge
        let chat = core.plan_view(&io, area(), true).unwrap();
        assert_eq!(chat.edge, Edge::Bottom);
        // collapsing reports where it is too (the window laid out for Bottom stands on the disc's bottom edge)
        io.pos.set((564, 800 + geometry::COMPACT_DOT.1 - geometry::ISLAND_WINDOW.1));
        assert_eq!(core.toggle(&io, area()).edge(), Edge::Bottom);
    }
    #[test]
    fn an_island_in_the_upper_half_expands_anchored_on_its_top_edge_and_the_edge_follows_a_move() {
        let io = FakeIo::compact_top(); io.pos.set((584, 200));
        let mut core = Core::new();
        assert_eq!(core.toggle(&io, area()).edge(), Edge::Top);
        assert_eq!(core.plan_view(&io, area(), true).unwrap().edge, Edge::Top);
        // the human dropped it in the lower half: the next plan reads the new spot
        io.pos.set((584, 900));
        let back = core.plan_view(&io, area(), false).unwrap();
        assert_eq!(back.edge, Edge::Bottom); assert_eq!(core.edge, Edge::Bottom);
        // laid out for Bottom, the window stands on the disc's bottom edge: reading it back finds the same spot, no flip
        io.pos.set((584, 900 + geometry::COMPACT_DOT.1 - geometry::ISLAND_WINDOW.1));
        assert_eq!(core.plan_view(&io, area(), true).unwrap().edge, Edge::Bottom);
        // exactly on the midpoint (spot 326: canvas centre 326 + 230 = 556) a compact island grows down
        let io = FakeIo::compact_top(); io.pos.set((584, 326));
        assert_eq!(Core::new().toggle(&io, area()).edge(), Edge::Top);
        io.pos.set((584, 327));
        assert_eq!(Core::new().toggle(&io, area()).edge(), Edge::Bottom);
    }
    #[test]
    fn the_growth_edge_reads_the_card_at_the_window_scale() {
        // scale 2: the rest canvas is 920 physical px tall; a window at y 300 has its card centre at 760 (> 556): Bottom. At scale 1
        // the same spot is centre 300 + 230 = 530: Top.
        let mut io = FakeIo::compact_top(); io.pos.set((584, 300)); io.scale = 2.0;
        assert_eq!(Core::new().toggle(&io, area()).edge(), Edge::Bottom);
        io.scale = 1.0;
        assert_eq!(Core::new().toggle(&io, area()).edge(), Edge::Top);
    }
    #[test]
    fn a_folded_window_standing_on_the_disc_reads_the_disc_and_never_its_top() {
        // isla-cualquier-lado T6b: in the lower half the folded window stands on the disc (geometry::island_window_rect_placed),
        // so the disc spot is one disc above the window's BOTTOM, not the window's top. Reading the top here would say Top
        // (152 + 230 = 382 <= 556) for a disc at 700, and the card would open downward from the wrong spot.
        let io = FakeIo { pos: Cell::new((584, 700 + geometry::COMPACT_DOT.1 - geometry::ISLAND_WINDOW.1)), size: Cell::new(geometry::ISLAND_WINDOW), scale: 1.0 };
        let mut core = Core::new();
        core.edge = Edge::Bottom; // the folded window on this spot was laid out for Bottom
        assert_eq!(core.toggle(&io, area()).edge(), Edge::Bottom, "the disc at 700 is below the midpoint 556");
        assert_eq!(core.edge, Edge::Bottom);
        // the upper half still reads the window's top: the two edges are one rule over the same spot
        let io = FakeIo::compact_top();
        assert_eq!(Core::new().toggle(&io, area()).edge(), Edge::Top);
        // dragged up while folded, the same window (still laid out for Bottom) is read through its own edge: the disc at 300 is
        // above the midpoint, so the window that holds it hangs above the work area's top
        io.pos.set((584, 300 + geometry::COMPACT_DOT.1 - geometry::ISLAND_WINDOW.1));
        let mut core = Core::new();
        core.edge = Edge::Bottom;
        assert_eq!(core.toggle(&io, area()).edge(), Edge::Top, "disc 300 is above the midpoint");
    }
    #[test]
    fn cancelled_release_never_toggles() {
        let io = FakeIo::compact_top(); let mut core = Core::new(); core.press(&io, (50.0, 20.0));
        core.drag(&io, area(), (53.0, 20.0));
        assert_eq!(core.release(&io, area(), (53.0, 20.0), true), ReleaseOutcome::Cancelled);
        assert!(!core.expanded); assert!(!core.press_active());
    }
    #[test]
    fn press_without_movement_and_cancelled_is_cancelled() {
        let io = FakeIo::compact_top(); let mut core = Core::new(); core.press(&io, (50.0, 20.0));
        assert_eq!(core.release(&io, area(), (50.0, 20.0), true), ReleaseOutcome::Cancelled);
        assert!(!core.expanded);
    }
    #[test]
    fn press_without_release_state_is_kept_for_the_next_move() {
        let io = FakeIo::compact_top(); let mut core = Core::new(); core.press(&io, (50.0, 20.0));
        assert!(core.press_active()); assert_eq!(core.drag(&io, area(), (50.0, 60.0)), None);
        assert!(core.press_active()); assert!(!core.expanded);
    }
    #[test]
    fn chat_view_needs_the_overview_first() {
        let mut core = Core::new(); assert_eq!(core.plan_view(&FakeIo::compact_top(), area(), true), None); assert!(!core.chat);
    }
    #[test]
    fn overview_to_chat_becomes_the_column_and_back() {
        let (mut core, io) = expanded_top(); let open = core.plan_view(&io, area(), true).unwrap();
        assert!(open.chat && core.expanded); assert_eq!(open.visible, geometry::CANVAS_REST);
        assert_eq!(core.plan_view(&io, area(), true), None);
        let back = core.plan_view(&io, area(), false).unwrap(); assert!(!back.chat);
        assert_eq!(back.visible, geometry::CANVAS_REST); assert_eq!(back.rect, open.rect);
    }
    #[test]
    fn the_chat_fits_the_work_area_height() {
        for h in [1048, 768, 560, 300] {
            let a = Rect { h, ..area() }; let (mut core, io) = expanded_top();
            let plan = core.plan_view(&io, a, true).unwrap(); assert!(plan.rect.bottom() <= a.bottom());
        }
    }
    #[test]
    fn the_chat_height_the_page_reports_never_grows_or_shrinks_the_card_by_itself() {
        // K3-15 T10a: the page still sends `{h}` for a conversation, but the chat card is the canvas (or the room a short work
        // area leaves) and Rust has no growth rule left: every report answers «no plan», so the window is never resized for a chat.
        let (mut core, io) = expanded_top();
        assert!(core.plan_chat_height(&io, area(), 280).is_none());
        assert_eq!(core.plan_view(&io, area(), true).unwrap().visible.1, geometry::CANVAS_REST.1);
        for desired in [280, geometry::CANVAS_PAGE_H, 9999, -1, i32::MAX] {
            assert!(core.plan_chat_height(&io, area(), desired).is_none(), "{desired}");
        }
        assert_eq!(core.chat_height(), geometry::CANVAS_REST.1);
        let short = Rect { h: 320, ..area() }; core.plan_view(&io, short, false).unwrap();
        assert!(core.plan_chat_height(&io, short, i32::MAX).is_none(), "the shortened card agrees with the page's report");
    }
    #[test]
    fn a_view_switch_draws_the_same_card_on_every_view_of_the_same_screen() {
        let (mut core, io) = expanded_top(); core.plan_view(&io, area(), true).unwrap();
        core.plan_view(&io, area(), false).unwrap();
        assert_eq!(core.plan_view(&io, area(), true).unwrap().visible, geometry::CANVAS_REST);
        core.plan_view(&io, area(), false).unwrap();
        // a short screen: the chat and the overview draw the ONE shortened canvas card, switch after switch
        let short = Rect { h: 320, ..area() };
        let card = (geometry::CANVAS_REST.0, 320 - geometry::EDGE_GAP - 16);
        for _ in 0..2 {
            let chat = core.plan_view(&io, short, true).unwrap();
            assert_eq!(chat.visible, card, "the chat card is the room a 320 px work area leaves");
            let overview = core.plan_view(&io, short, false).unwrap();
            assert_eq!(overview.visible, card, "the overview draws the same card");
            assert!(chat.rect == overview.rect && chat.rect.bottom() <= short.bottom(), "the same one window, clamped to the work area");
            assert!(card.1 < geometry::CANVAS_REST.1 && card.1 >= geometry::CHAT_MIN_H, "the card is shortened, never above the canvas nor under the floor");
        }
    }
    // R4-001-REG-01: the height a no-report placement reads is the card the plan draws for THIS work area, never the fixed canvas.
    #[test]
    fn the_planned_card_is_what_a_no_report_placement_reads() {
        for (area_h, card) in [(1080, geometry::CANVAS_REST.1), (320, 320 - geometry::EDGE_GAP - 16), (200, geometry::CHAT_MIN_H)] {
            let a = Rect { h: area_h, ..area() };
            let (mut core, io) = expanded_top();
            core.chat = true; // this area's first plan is the OVERVIEW's: nothing planned a chat here
            let overview = core.plan_view(&io, a, false).unwrap();
            let planned = core.chat_height();
            let chat = core.plan_view(&io, a, true).unwrap();
            assert_eq!((overview.visible.1, planned, chat.visible), (card, card, (geometry::CANVAS_REST.0, card)), "{area_h} px: one card, planned and drawn");
        }
    }
    #[test]
    fn collapsing_from_chat_lands_compact_and_forgets_the_chat_view() {
        let (mut core, io) = expanded_top(); core.plan_view(&io, area(), true).unwrap();
        let collapse = core.toggle(&io, area()); assert!(!collapse.is_expand()); assert!(!core.chat && !core.expanded);
        io.apply(&collapse); assert!(core.toggle(&io, area()).is_expand()); assert!(!core.chat);
    }
    #[test]
    fn release_threshold_counts_travel_and_the_final_segment() {
        for (moves, end) in [(vec![], (26.0, 16.0)), (vec![(24.0, 16.0)], (20.0, 16.0)), (vec![], (f64::NAN, 16.0))] {
            let io = FakeIo::compact_top(); let mut core = Core::new(); core.press(&io, (20.0, 16.0));
            for at in moves { core.drag(&io, area(), at); }
            assert_eq!(core.release(&io, area(), end, false), ReleaseOutcome::Cancelled);
        }
    }
}
