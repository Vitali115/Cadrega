//! A list that fades at its edges while they hide rows, over glass (sidebar.css `.sb-scroll`'s
//! mask): the top fade's curve (poses.rs `edge`), as long as the list is scrolled from the edge
//! up to the curve's ramp, and its 7 % past the edge, where the rows go on under what is drawn
//! over them (the New Chat row, the footer). Over a ground of one colour the sidebar paints the
//! fade in that colour; over glass there is none, and GPUI has no masks. So each row fades
//! itself, as it is painted: at the curve's value in the middle of what of it is drawn, which
//! over a few rows reads as the gradient does, and leaves a row cut at the list's very ends at
//! the curve's 7 %, never a sharp edge.
use gpui::{AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement, LayoutId, Pixels, Window};
use std::cell::Cell;
use std::rc::Rc;

/// The list's edges this frame: its bounds in sight (recorded as it is laid out, before any row
/// is painted), how far each edge fades, and how far past each the rows go on, under what lies
/// over the list there.
#[derive(Default)]
pub struct Edges {
    pub list: Cell<Option<Bounds<Pixels>>>,
    pub top: Cell<f32>,
    pub bottom: Cell<f32>,
    pub over_top: Cell<f32>,
    pub over_bottom: Cell<f32>,
}

impl Edges {
    /// The mask's value for a row painted at `bounds`.
    fn alpha(&self, bounds: Bounds<Pixels>) -> f32 {
        let Some(list) = self.list.get() else { return 1. };
        let (top, bottom) = (f32::from(list.origin.y), f32::from(list.origin.y + list.size.height));
        let (outer_top, outer_bottom) = (top - self.over_top.get().max(0.), bottom + self.over_bottom.get().max(0.));
        let (from, to) = (f32::from(bounds.origin.y).max(outer_top), f32::from(bounds.origin.y + bounds.size.height).min(outer_bottom));
        if to <= from {
            return 1.;
        }
        let y = (from + to) / 2.;
        crate::poses::edge(y - top, self.top.get()) * crate::poses::edge(bottom - y, self.bottom.get())
    }
}

/// `child`, faded by where it is painted within `edges`' list.
pub fn edged(child: impl IntoElement, edges: &Rc<Edges>) -> AnyElement {
    Edged { child: Some(child.into_any_element()), edges: edges.clone() }.into_any_element()
}

struct Edged {
    child: Option<AnyElement>,
    edges: Rc<Edges>,
}

impl IntoElement for Edged {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl Element for Edged {
    type RequestLayoutState = AnyElement;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, AnyElement) {
        let mut child = self.child.take().expect("laid out once");
        (child.request_layout(window, cx), child)
    }

    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, child: &mut AnyElement, window: &mut Window, cx: &mut App) {
        child.prepaint(window, cx);
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, bounds: Bounds<Pixels>, child: &mut AnyElement, _: &mut (), window: &mut Window, cx: &mut App) {
        let alpha = self.edges.alpha(bounds);
        window.with_element_opacity((alpha < 1.).then_some(alpha), |window| child.paint(window, cx));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{point, px, size};

    #[test]
    fn rows_fade_by_how_far_into_the_edge_they_are() {
        use crate::poses::{VISIBILITY, edge};
        let edges = Edges::default();
        edges.list.set(Some(Bounds::new(point(px(0.), px(100.)), size(px(300.), px(400.)))));
        edges.bottom.set(36.);
        let row = |y: f32| Bounds::new(point(px(0.), px(y)), size(px(300.), px(30.)));
        assert_eq!(edges.alpha(row(200.)), 1.);
        // Half inside, its inside's middle 8 from the edge: the curve's value there.
        assert!((edges.alpha(row(484.)) - edge(8., 36.)).abs() < 1e-4);
        // The top edge fades only while scrolled from it: at the top, the first row is whole.
        assert_eq!(edges.alpha(row(100.)), 1.);
        edges.top.set(20.);
        assert!((edges.alpha(row(95.)) - edge(12.5, 20.)).abs() < 1e-4);
        // Rows going on past an edge, under the footer or the New Chat row: the curve's 7 %, and
        // a row cut at the list's very end is no brighter than that.
        edges.over_bottom.set(54.);
        edges.over_top.set(37.);
        assert!((edges.alpha(row(520.)) - VISIBILITY[0]).abs() < 1e-6);
        assert!((edges.alpha(row(540.)) - VISIBILITY[0]).abs() < 1e-6);
        assert!((edges.alpha(row(65.)) - VISIBILITY[0]).abs() < 1e-6);
        // Never brighter going towards an edge.
        let mut last = 1.;
        for y in (300..552).step_by(2) {
            let a = edges.alpha(row(y as f32));
            assert!(a <= last + 1e-6, "{a} after {last} at {y}");
            last = a;
        }
    }
}
