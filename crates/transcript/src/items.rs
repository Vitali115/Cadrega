//! One live event applied to a loaded record: `mergeItemEvent` (packages/client/src/items.ts),
//! with the budget of `boundParts` and `withParts` (contracts/activity.ts).
use crate::js::{code_points, tail_utf16, tail_utf16_of, text_tail_of};
use cadrega_core_client::{Event, Item, ItemPart, NativeReferences, PartOperation, SavedEvent};
use serde_json::{Map, Value};

/// The text a record keeps visible, in UTF-16 code units (`VISIBLE_TEXT_LIMIT`).
pub const VISIBLE_TEXT_LIMIT: usize = 32_768;

#[derive(Debug, Clone, PartialEq)]
pub enum Merged {
    Item(Box<Item>),
    /// An older or repeated event.
    Stale,
    /// A part's revision no longer chains: the window reads its page again.
    Resync,
    /// An event for a record that is not loaded.
    Missing,
}

/// Is this one of the five events that change a record?
pub fn is_item_event(event: &SavedEvent) -> bool {
    matches!(event.event, Event::ItemStart(_) | Event::ItemDelta(_) | Event::ItemPart(_) | Event::ItemUpdate(_) | Event::ItemComplete(_))
}

pub fn merge_item_event(previous: Option<&Item>, e: &SavedEvent) -> Merged {
    let seq = e.seq;
    if let Event::ItemStart(start) = &e.event {
        if previous.is_some_and(|p| p.seq >= seq) {
            return Merged::Stale;
        }
        let mut item = start.item.clone();
        item.attachments.get_or_insert_with(Vec::new);
        item.native.get_or_insert_with(NativeReferences::default);
        item.length = code_points(&start.item.text);
        item.text = tail_utf16(&start.item.text, VISIBLE_TEXT_LIMIT);
        item.order = seq;
        item.seq = seq;
        return Merged::Item(Box::new(item));
    }
    let Some(previous) = previous else { return Merged::Missing };
    if previous.seq >= seq {
        return Merged::Stale;
    }
    match &e.event {
        Event::ItemUpdate(update) => match updated(previous, &update.patch, seq) {
            Some(item) => Merged::Item(Box::new(item)),
            // A patch that leaves the record unreadable as a record: read the page again.
            None => Merged::Resync,
        },
        Event::ItemPart(part) => {
            let at = previous.parts.as_ref().and_then(|parts| parts.iter().position(|p| p.id == part.part.id));
            let old = at.and_then(|at| previous.parts.as_ref().map(|parts| &parts[at]));
            if old.is_some_and(|old| old.revision >= part.revision) {
                return Merged::Stale;
            }
            if old.map_or(0, |old| old.revision) != part.base_revision {
                return Merged::Resync;
            }
            let append = part.operation == PartOperation::Append;
            // The record copied once, and the part's text grown where it is: every word written
            // comes through here, and copied five times over and counted (its parts, the old
            // text with the new, the part put back, the record, its tail), an answer cost the
            // more to write the longer it was (seen 2026-11-13: 0.02 ms a frame at its first
            // words, 0.55 ms at 17,000 characters, ten chats writing in the Panoramica).
            let mut item = previous.clone();
            item.seq = seq;
            let mut parts = item.parts.take().unwrap_or_default();
            let added = code_points(&part.text);
            match at {
                Some(at) => {
                    let p = &mut parts[at];
                    p.kind = part.part.kind.clone();
                    p.format = part.part.format.clone();
                    p.label = part.part.label.clone();
                    if append {
                        p.text.push_str(&part.text);
                        p.length += added;
                    } else {
                        p.text = part.text.clone();
                        p.length = added;
                    }
                    p.revision = part.revision;
                    p.seq = seq;
                }
                None => parts.push(ItemPart {
                    id: part.part.id.clone(),
                    kind: part.part.kind.clone(),
                    format: part.part.format.clone(),
                    label: part.part.label.clone(),
                    text: part.text.clone(),
                    length: added,
                    revision: part.revision,
                    order: seq,
                    seq,
                }),
            }
            Merged::Item(Box::new(with_parts(item, bound_parts(parts, VISIBLE_TEXT_LIMIT))))
        }
        Event::ItemDelta(delta) => {
            let mut item = previous.clone();
            item.text.push_str(&delta.text);
            item.text = tail_utf16_of(std::mem::take(&mut item.text), VISIBLE_TEXT_LIMIT);
            item.length = previous.length + code_points(&delta.text);
            item.seq = seq;
            Merged::Item(Box::new(item))
        }
        Event::ItemComplete(complete) => {
            let mut item = previous.clone();
            item.status = complete.status;
            item.seq = seq;
            Merged::Item(Box::new(item))
        }
        _ => Merged::Missing,
    }
}

/// `{ ...previous, ...patch, activity, agent, native, seq }`: the patch's fields over the
/// record's; `activity` and `agent` merged one level when the patch has them, `native` always.
fn updated(previous: &Item, patch: &Map<String, Value>, seq: u64) -> Option<Item> {
    let Value::Object(mut item) = serde_json::to_value(previous).ok()? else { return None };
    let before = item.clone();
    for (key, value) in patch {
        item.insert(key.clone(), value.clone());
    }
    for key in ["activity", "agent"] {
        let merged = match patch.get(key) {
            Some(Value::Object(fields)) => Some(Value::Object(spread(before.get(key), fields))),
            _ => before.get(key).cloned(),
        };
        match merged {
            Some(value) => item.insert(key.into(), value),
            None => item.remove(key),
        };
    }
    let native = match patch.get("native") {
        Some(Value::Object(fields)) => spread(before.get("native"), fields),
        _ => spread(before.get("native"), &Map::new()),
    };
    item.insert("native".into(), Value::Object(native));
    item.insert("seq".into(), Value::from(seq));
    serde_json::from_value(Value::Object(item)).ok()
}

fn spread(base: Option<&Value>, over: &Map<String, Value>) -> Map<String, Value> {
    let mut out = match base {
        Some(Value::Object(base)) => base.clone(),
        _ => Map::new(),
    };
    for (key, value) in over {
        out.insert(key.clone(), value.clone());
    }
    out
}

/// One text budget for the whole record, shared by its parts: each keeps its last code points.
pub fn bound_parts(parts: Vec<ItemPart>, budget: usize) -> Vec<ItemPart> {
    if parts.is_empty() {
        return parts;
    }
    let share = budget / parts.len();
    parts.into_iter().map(|p| ItemPart { text: text_tail_of(p.text, share), ..p }).collect()
}

/// The record's text from its parts: its prose, thoughts and output, a blank line between.
pub fn with_parts(mut item: Item, parts: Vec<ItemPart>) -> Item {
    let body: Vec<&ItemPart> = parts.iter().filter(|p| matches!(p.kind.as_str(), "text" | "reasoning" | "output")).collect();
    item.text = body.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n\n");
    item.length = body.iter().map(|p| p.length).sum::<u64>() + body.len().saturating_sub(1) as u64 * 2;
    item.parts = Some(parts);
    item
}

#[cfg(test)]
mod bridge_tests {
    use super::*;
    use crate::disclosure::notice_text;
    use cadrega_core_client::BridgeMode;
    use serde_json::json;

    fn event(v: Value) -> SavedEvent {
        SavedEvent::from_value(v).unwrap()
    }

    fn merged(previous: Option<&Item>, v: Value) -> Item {
        match merge_item_event(previous, &event(v)) {
            Merged::Item(item) => *item,
            other => panic!("not merged: {other:?}"),
        }
    }

    fn receipt(mode: &str, missed: u64) -> Value {
        json!({ "mode": mode, "missed": missed, "fromOrdinal": 2, "toOrdinal": 1 + missed, "afterSeq": 10, "throughSeq": 30, "providers": ["codex", "grok"], "chars": 640, "truncated": true, "masked": 2 })
    }

    /// `say` then `sayBridge` (packages/core/src/engine.ts): the «Modello» notice starts without
    /// its receipt, which comes once the session is bound as an `item.update` of `{ bridge }`.
    #[test]
    fn a_live_update_puts_the_receipt_on_its_notice_and_leaves_its_text() {
        let start = json!({ "type": "item.start", "seq": 40, "item": { "id": "n", "conversationId": "c", "runId": "r", "turnId": "t", "kind": "notice", "title": "Modello", "text": "Claude · Fable 5.2", "status": "completed", "provider": "claude" } });
        let notice = merged(None, start);
        assert!(notice.bridge.is_none());
        assert_eq!(notice_text(&notice), "Claude · Fable 5.2");
        for (mode, missed, words) in [
            ("short_bridge", 1, "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve il turno che non aveva visto"),
            ("short_bridge", 3, "Claude · Fable 5.2 · il nuovo modello ha ricevuto in breve i 3 turni che non aveva visto"),
            ("long_index", 80, "Claude · Fable 5.2 · il nuovo modello ha ricevuto l'indice dei 80 turni che non aveva visto e li legge dalla cronologia se servono"),
            ("history_off", 1, "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede il turno precedente"),
            ("history_off", 6, "Claude · Fable 5.2 · cronologia spenta: il nuovo modello non vede i 6 turni precedenti"),
        ] {
            let update = json!({ "type": "item.update", "seq": 44, "conversationId": "c", "itemId": "n", "patch": { "bridge": receipt(mode, missed) } });
            let said = merged(Some(&notice), update.clone());
            assert_eq!((said.text.as_str(), said.length, said.seq, said.order, said.status), ("Claude · Fable 5.2", notice.length, 44, 40, notice.status));
            assert_eq!(said.bridge.as_ref().map(|b| (b.missed, b.through_seq, b.truncated)), Some((missed, 30, true)));
            assert_eq!(notice_text(&said), words);
            // The same event again changes nothing.
            assert_eq!(merge_item_event(Some(&said), &event(update)), Merged::Stale);
            // A later change of the notice keeps its receipt whole.
            let later = merged(Some(&said), json!({ "type": "item.update", "seq": 50, "conversationId": "c", "itemId": "n", "patch": { "title": "Modello" } }));
            assert_eq!((later.bridge.as_ref(), later.seq), (said.bridge.as_ref(), 50));
            assert_eq!(serde_json::to_value(&later).unwrap()["bridge"], receipt(mode, missed));
            let ended = merged(Some(&later), json!({ "type": "item.complete", "seq": 51, "conversationId": "c", "itemId": "n", "status": "completed" }));
            assert_eq!(notice_text(&ended), words);
        }
    }

    /// A «Continuità» notice gets its receipt the same way and goes on saying its own text; a
    /// receipt that does not read, or of a mode not known, costs neither the record nor a resync.
    #[test]
    fn only_modello_words_its_receipt_and_a_strange_one_is_no_resync() {
        let text = "il nuovo modello ha ricevuto in breve i 2 turni che non aveva visto";
        let own = merged(None, json!({ "type": "item.start", "seq": 7, "item": { "id": "k", "conversationId": "c", "runId": "r", "kind": "notice", "title": "Continuità", "text": text, "status": "completed", "provider": "codex" } }));
        let said = merged(Some(&own), json!({ "type": "item.update", "seq": 8, "conversationId": "c", "itemId": "k", "patch": { "bridge": receipt("short_bridge", 2) } }));
        assert_eq!(said.bridge.as_ref().map(|b| b.mode), Some(BridgeMode::ShortBridge));
        assert_eq!(notice_text(&said), text);
        let modello = merged(None, json!({ "type": "item.start", "seq": 7, "item": { "id": "n", "conversationId": "c", "runId": "r", "kind": "notice", "title": "Modello", "text": "Codex", "status": "completed", "provider": "codex" } }));
        let later = merged(Some(&modello), json!({ "type": "item.update", "seq": 8, "conversationId": "c", "itemId": "n", "patch": { "bridge": receipt("folded_index", 2) } }));
        assert_eq!((later.bridge.as_ref().map(|b| b.mode), notice_text(&later).as_ref()), (Some(BridgeMode::Unknown), "Codex"));
        let broken = merged(Some(&modello), json!({ "type": "item.update", "seq": 8, "conversationId": "c", "itemId": "n", "patch": { "bridge": "?" } }));
        assert!(broken.bridge.is_none() && broken.seq == 8 && notice_text(&broken) == "Codex");
        // A patch of something else never makes a receipt up.
        let titled = merged(Some(&modello), json!({ "type": "item.update", "seq": 8, "conversationId": "c", "itemId": "n", "patch": { "text": "Codex · GPT" } }));
        assert!(titled.bridge.is_none() && notice_text(&titled) == "Codex · GPT");
    }
}
