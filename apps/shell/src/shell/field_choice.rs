//! A pointer choice offers the main field the cursor if the window and the document still
//! have room for it. The numbered offer carries no key, text or composition.
use super::Shell;
use crate::front::Front;
use gpui::{Context, Window};
use serde_json::json;

#[derive(Default)]
pub(super) struct Choices {
    next: u64,
    current: Option<Choice>,
}

struct Choice {
    front: Front,
    seq: u64,
    sent: Option<(String, u64)>,
}

impl Choices {
    pub(super) fn other_than(&self, front: &Front) -> bool {
        self.current.as_ref().is_some_and(|choice| &choice.front != front)
    }

    fn begin(&mut self, front: Front) {
        self.next += 1;
        self.current = Some(Choice { front, seq: self.next, sent: None });
    }
}

impl Choice {
    fn answers(&self, page: &str, generation: Option<u64>, seq: u64, chat: &str) -> bool {
        self.seq == seq && crate::column::id_on_page(&self.front) == Some(chat)
            && self.sent.as_ref().is_some_and(|(id, g)| id == page && Some(*g) == generation)
    }
}

impl Shell {
    /// The invitation belongs to the existing document. Ordinary input and frames
    /// keep its current epoch while the page answers.
    fn tell_field_choice(&self, page: &str, choice: serde_json::Value) {
        self.helper.send(&crate::protocol::ToHelper::Context {
            id: page.into(), context: json!({"fieldChoice": choice}),
        });
    }

    fn field_in_front(&self, front: &Front) -> bool {
        &self.current == front && &self.typing_front() == front
            && self.pending_chat().as_ref().is_none_or(|to| to == front)
            && !self.modal() && !self.pano_is_open() && self.composer_meant(front)
    }

    pub(crate) fn choose_field(&mut self, front: Front) {
        if crate::switches::focus_after_choice() == Some("0") { return }
        self.cancel_field();
        if self.modal() || self.pano_is_open() || self.remote_tab_covers(&front) || !self.may_come_in(&front)
            || !self.parent_composer_meant(self.panel_of(&front).place_for(&front)) { return }
        self.field_choice.begin(front);
        self.offer_field();
    }

    pub(crate) fn cancel_field(&mut self) {
        if let Some(choice) = self.field_choice.current.take()
            && let Some((page, generation)) = choice.sent
            && self.surfaces.generation(&page) == Some(generation) {
            self.tell_field_choice(&page, serde_json::Value::Null);
        }
    }

    /// Offer only once the selected chat has a drawn band. Ready, arrival and first
    /// exposure call this on their transitions. No input is stored with the offer.
    pub(super) fn offer_field(&mut self) {
        let Some(choice) = self.field_choice.current.as_ref() else { return };
        if !self.field_visible || !self.field_in_front(&choice.front) { return }
        let page = self.keyboard_surface(&choice.front);
        let Some(state) = self.surfaces.page(&page).filter(|p| p.ready) else { return };
        if choice.sent.as_ref().is_some_and(|(id, g)| id == &page && *g == state.generation) { return }
        let message = json!({"chat": crate::column::id_on_page(&choice.front), "seq": choice.seq});
        let choice = self.field_choice.current.as_mut().unwrap();
        choice.sent = Some((page.clone(), state.generation));
        self.tell_field_choice(&page, message);
    }

    fn accepts_field_answer(&self, page: &str, seq: u64, chat: &str) -> bool {
        self.field_choice.current.as_ref().is_some_and(|choice|
            choice.answers(page, self.surfaces.generation(page), seq, chat))
    }

    /// A matching reply is consumed once, even when the root or the field is no longer free.
    /// A default composer can be named while GPUI actually sends keys to the root.
    pub(super) fn field_chosen(&mut self, page: &str, seq: u64, chat: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !self.accepts_field_answer(page, seq, chat) { return }
        let choice = self.field_choice.current.take().unwrap();
        self.tell_field_choice(page, serde_json::Value::Null);
        if !self.focus.is_focused(window) || self.surfaces.focused.as_deref().is_some_and(|id| id != page)
            || !self.field_in_front(&choice.front) || self.keyboard_surface(&choice.front) != page
            || !self.field_visible || !self.surfaces.is_ready(page)
            || !self.surfaces.placed(page).is_some_and(|placement| placement.opacity > 0.) { return }

        self.press_surface(Some(page), None, window, cx);
    }

    /// A negative answer never has a Window on which to change focus.
    pub(super) fn field_declined(&mut self, page: &str, seq: u64, chat: &str) {
        if self.accepts_field_answer(page, seq, chat) { self.cancel_field(); }
    }

    pub(crate) fn field_after_passage(&mut self) {
        if self.field_choice.other_than(&self.current) && self.pending.is_none() {
            self.cancel_field();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_same_named_chat_or_page_opened_again_cannot_confirm_a_choice() {
        let pin = crate::front::Pin::new(&"a".repeat(43)).unwrap();
        let named = Front::parse(&format!("{}/chat/same", pin.as_str())).unwrap();
        let page = crate::computer_helpers::page_of(&pin);
        let mut choices = Choices::default();
        choices.begin(Front::here("same").unwrap());
        choices.begin(named);
        let choice = choices.current.as_mut().unwrap();
        choice.sent = Some((page.clone(), 21));
        assert!(!choice.answers("composer", Some(21), 2, "same"));
        assert!(!choice.answers(&page, Some(20), 2, "same"));
        assert!(!choice.answers(&page, Some(21), 1, "same"));
        assert!(!choice.answers(&page, Some(21), 2, "other"));
        assert!(choice.answers(&page, Some(21), 2, "same"));
    }
}
