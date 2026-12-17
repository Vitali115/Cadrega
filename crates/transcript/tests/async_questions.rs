use cadrega_core_client::{Item, SavedEvent};
use cadrega_transcript::{Merged, merge_item_event};
use serde_json::json;

#[test]
fn async_questions_survive_live_updates_and_reloading_a_page() {
    let questions = json!([{ "title": "Quale versione?", "options": ["Breve", "Estesa"] }, { "title": "Altre note?" }]);
    let item: Item = serde_json::from_value(json!({
        "id": "i", "conversationId": "c", "kind": "assistant", "status": "running", "text": "Quale versione?"
    })).unwrap();
    let update: SavedEvent = serde_json::from_value(json!({
        "type": "item.update", "conversationId": "c", "itemId": "i", "seq": 2, "patch": { "asyncQuestions": questions }
    })).unwrap();
    let Merged::Item(live) = merge_item_event(Some(&item), &update) else { panic!("update did not merge") };
    assert_eq!(live.rest.get("asyncQuestions"), Some(&questions));
    let reloaded: Item = serde_json::from_value(serde_json::to_value(live).unwrap()).unwrap();
    assert_eq!(reloaded.rest.get("asyncQuestions"), Some(&questions));
    assert_eq!(reloaded.questionnaire_state(), None);
}
