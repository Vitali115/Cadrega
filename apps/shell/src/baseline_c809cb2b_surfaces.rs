// A tab's surface as the main line opens and closes it: copied from c809cb2b by baseline.rs
// (`write_the_copy`). Not to be edited: `the_copy_is_the_main_line_s` compares it with that commit.
#![allow(dead_code)]
use super::*;

/// The surfaces as the main line's window has them, for what a tab's surface asks of them.
pub(crate) struct MainLine(pub(crate) Surfaces);

impl MainLine {
    pub(crate) fn has(&self, id: &str) -> bool {
        self.0.main_line_has(id)
    }
    pub(crate) fn open(&mut self, helper: &Helper, id: &str, query: SurfaceQuery, size: (f32, f32)) {
        self.0.main_line_open(helper, id, query, size)
    }
    pub(crate) fn open_browser(&mut self, helper: &Helper, id: &str, tab_id: &str, conversation_id: &str, url: Option<String>, size: (f32, f32)) {
        self.0.main_line_open_browser(helper, id, tab_id, conversation_id, url, size)
    }
    pub(crate) fn browser_of(&self, id: &str) -> Option<Option<&str>> {
        self.0.main_line_browser_of(id)
    }
    pub(crate) fn close(&mut self, helper: &Helper, id: &str) {
        self.0.main_line_close(helper, id)
    }
}

impl Surfaces {
    pub fn main_line_has(&self, id: &str) -> bool {
        self.layers.contains_key(id)
    }

    pub fn main_line_open(&mut self, helper: &Helper, id: &str, query: SurfaceQuery, size: (f32, f32)) {
        if self.layers.contains_key(id) || !helper.is_up() {
            return;
        }
        // Rounded as every later size is, so the page's word on what it drew matches.
        let sent = (size.0.round() as i32, size.1.round() as i32);
        if sent.0 <= 0 || sent.1 <= 0 {
            return;
        }
        self.opened += 1;
        self.layers.insert(id.to_string(), Layer { sent, page: true, opened: self.opened, away: Some(std::time::Instant::now()), ..Default::default() });
        self.trace.note(id, What::Opened, sent.0, sent.1);
        helper.set_epoch(id, 0);
        helper.send(&ToHelper::Open { id: id.to_string(), query, width: sent.0 as f32, height: sent.1 as f32 });
    }

    pub fn main_line_open_browser(&mut self, helper: &Helper, id: &str, tab_id: &str, conversation_id: &str, url: Option<String>, size: (f32, f32)) {
        if self.layers.contains_key(id) || !helper.is_up() {
            return;
        }
        let sent = ((size.0 * self.zoom).round() as i32, (size.1 * self.zoom).round() as i32);
        if sent.0 <= 0 || sent.1 <= 0 {
            return;
        }
        self.opened += 1;
        self.layers.insert(id.to_string(), Layer { sent, opened: self.opened, away: Some(std::time::Instant::now()), browser: Some(tab_id.to_string()), ..Default::default() });
        self.trace.note(id, What::Opened, sent.0, sent.1);
        helper.set_epoch(id, 0);
        helper.send(&ToHelper::Browser {
            id: id.to_string(),
            tab_id: tab_id.to_string(),
            conversation_id: conversation_id.to_string(),
            url,
            width: sent.0 as f32,
            height: sent.1 as f32,
        });
    }

    pub fn main_line_browser_of(&self, id: &str) -> Option<Option<&str>> {
        self.layers.get(id).map(|l| l.browser.as_deref())
    }

    pub fn main_line_close(&mut self, helper: &Helper, id: &str) {
        if self.layers.contains_key(id) && known(id) {
            self.trace.note(id, What::Closed, 0, 0);
        }
        self.drop_echo(id);
        self.drop_layer(&pointer_id(id));
        if let Some(layer) = self.layers.remove(id) {
            if let Some(clip) = layer.clip {
                transaction(|| unsafe {
                    let _: () = msg_send![clip as id, removeFromSuperlayer];
                });
            }
            helper.send(&ToHelper::Close { id: id.to_string() });
        }
        if self.focused.as_deref() == Some(id) {
            self.focused = None;
            self.focused_at = 0;
            self.discard |= self.text.composing();
            self.text.reset();
        }
    }
}
