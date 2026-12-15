//! The deck's cards and which of them show (apps/renderer/src/pip/deck.ts `PipCards`, `deckCards`,
//! `deckTree`, `treeCards`, `cardLabel`): a port, case for case (`tests`, from deck.test.ts).
use super::layout::VISIBLE;
use crate::protocol::{PipCardMeta, PipChat};
use std::collections::{HashMap, HashSet};

/// The cards a deck shows and their order: new pages join at the back, the front stays until the
/// person brings another one forward.
#[derive(Clone, Debug, Default)]
pub struct PipCards {
    cards: HashMap<String, PipCardMeta>,
    order: Vec<String>,
}

impl PipCards {
    pub fn set(&mut self, card: PipCardMeta) {
        if !self.cards.contains_key(&card.id) {
            self.order.push(card.id.clone());
        }
        self.cards.insert(card.id.clone(), card);
    }

    /// Takes a card out; true if it was there.
    pub fn drop(&mut self, id: &str) -> bool {
        self.order.retain(|x| x != id);
        self.cards.remove(id).is_some()
    }

    pub fn promote(&mut self, id: &str) {
        if !self.cards.contains_key(id) {
            return;
        }
        self.order.retain(|x| x != id);
        self.order.insert(0, id.to_string());
    }

    pub fn get(&self, id: &str) -> Option<&PipCardMeta> {
        self.cards.get(id)
    }

    pub fn len(&self) -> usize {
        self.order.len()
    }

    pub fn is_empty(&self) -> bool {
        self.order.is_empty()
    }

    /// Every card in deck order, or a chat's.
    pub fn list(&self, conversation: Option<&str>) -> Vec<&PipCardMeta> {
        self.ordered().filter(|c| conversation.is_none_or(|id| c.conversation_id == id)).collect()
    }

    /// The cards of any of these chats (a chat and those started under it), in deck order.
    pub fn list_of(&self, conversations: &HashSet<String>) -> Vec<&PipCardMeta> {
        self.ordered().filter(|c| conversations.contains(&c.conversation_id)).collect()
    }

    fn ordered(&self) -> impl Iterator<Item = &PipCardMeta> {
        self.order.iter().filter_map(|id| self.cards.get(id))
    }

    pub fn clear(&mut self) {
        self.cards.clear();
        self.order.clear();
    }
}

/// The cards a deck shows of more than it can fan: the front stays, with the four most recently
/// active behind it, the chat in front's own pages first when two are as recent; in deck order.
/// `presented`: the page the panel shows, whose card leaves. The second number: the cards left out ("+N").
pub fn deck_cards<'a>(cards: &[&'a PipCardMeta], front: &str, presented: Option<&str>) -> (Vec<&'a PipCardMeta>, usize) {
    let all: Vec<&PipCardMeta> = cards.iter().copied().filter(|c| presented.is_none_or(|p| c.id != p)).collect();
    if all.len() <= VISIBLE {
        return (all, 0);
    }
    let (first, rest) = (all[0], &all[1..]);
    let order: HashMap<&str, usize> = all.iter().enumerate().map(|(i, c)| (c.id.as_str(), i)).collect();
    let own = |c: &PipCardMeta| if c.conversation_id == front { 0 } else { 1 };
    let mut ranked = rest.to_vec();
    // Stable, as JavaScript's sort: the most recently active first, then the chat's own, then deck order.
    ranked.sort_by(|a, b| {
        b.active.partial_cmp(&a.active).unwrap_or(std::cmp::Ordering::Equal).then(own(a).cmp(&own(b))).then(order[a.id.as_str()].cmp(&order[b.id.as_str()]))
    });
    let chosen: HashSet<&str> = ranked.iter().take(VISIBLE - 1).map(|c| c.id.as_str()).collect();
    let mut shown = vec![first];
    shown.extend(rest.iter().copied().filter(|c| chosen.contains(c.id.as_str())));
    let more = all.len() - shown.len();
    (shown, more)
}

/// The chat in front and the chats started under it (`tree`), and those by id for their cards' labels.
pub fn deck_tree(front: &str, chats: &[PipChat]) -> (HashSet<String>, HashMap<String, PipChat>) {
    let tree = std::iter::once(front).chain(chats.iter().map(|c| c.id.as_str())).filter(|id| !id.is_empty()).map(str::to_string).collect();
    (tree, chats.iter().map(|c| (c.id.clone(), c.clone())).collect())
}

/// What the panel and the person say of the chat in front (deck.ts `treeCards`' `context`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Shown<'a> {
    pub presented: bool,
    pub presented_page: Option<&'a str>,
    /// «Nascondi per questa chat».
    pub hidden: bool,
}

/// The cards over the chat in front: its pages and its tree's, five at most (`deck_cards`). While
/// the panel shows one of them (`presented`), the deck steps aside as it always did when only the
/// chat's own pages are there; with pages of other chats, only the card of the page shown leaves.
/// The person's own pages (`pinned`) stay over every chat, only their own page in the panel sends them away.
pub fn tree_cards<'a>(store: &'a PipCards, front: &str, tree: &HashSet<String>, context: Shown<'_>) -> (Vec<&'a PipCardMeta>, usize) {
    let away = |c: &PipCardMeta| context.presented && context.presented_page.is_some_and(|p| c.id == p);
    let mine: HashSet<&str> = store.list(None).into_iter().filter(|c| c.pinned && !away(c)).map(|c| c.id.as_str()).collect();
    let agents: Vec<&PipCardMeta> = if front.is_empty() || context.hidden { Vec::new() } else { store.list_of(tree).into_iter().filter(|c| !c.pinned).collect() };
    let others = agents.iter().any(|c| c.conversation_id != front);
    let theirs: HashSet<&str> = if context.presented && !others { HashSet::new() } else { agents.iter().filter(|c| !away(c)).map(|c| c.id.as_str()).collect() };
    let all: Vec<&PipCardMeta> = store.list(None).into_iter().filter(|c| mine.contains(c.id.as_str()) || theirs.contains(c.id.as_str())).collect();
    deck_cards(&all, front, None)
}

/// Whose a card is, said on it only when it is not the chat in front's own page, nor the person's.
pub fn card_label<'a>(card: &PipCardMeta, front: &str, chats: &'a HashMap<String, PipChat>) -> Option<&'a PipChat> {
    (card.conversation_id != front && !card.pinned).then(|| chats.get(&card.conversation_id)).flatten()
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn card(id: &str, conversation: &str) -> PipCardMeta {
        PipCardMeta { id: id.into(), conversation_id: conversation.into(), title: id.into(), url: format!("https://example.test/{id}"), width: 1280., height: 800., ..Default::default() }
    }
    fn at(id: &str, conversation: &str, active: f64) -> PipCardMeta {
        PipCardMeta { active, ..card(id, conversation) }
    }
    fn ids(cards: &[&PipCardMeta]) -> Vec<String> {
        cards.iter().map(|c| c.id.clone()).collect()
    }
    fn chat(id: &str, title: &str, provider: &str, depth: usize) -> PipChat {
        PipChat { id: id.into(), title: title.into(), provider: provider.into(), depth }
    }

    #[test]
    fn keeps_the_front_new_pages_join_at_the_back_a_card_behind_comes_forward_only_when_chosen() {
        let mut deck = PipCards::default();
        deck.set(card("one", "a"));
        deck.set(card("two", "a"));
        deck.set(card("other", "b"));
        deck.set(PipCardMeta { at: 5., ..card("one", "a") });
        assert_eq!(ids(&deck.list(Some("a"))), ["one", "two"]);
        assert_eq!(deck.list(Some("a"))[0].at, 5.);
        deck.promote("two");
        assert_eq!(ids(&deck.list(None)), ["two", "one", "other"]);
        assert!(deck.drop("two"));
        assert!(!deck.drop("two"));
        assert_eq!(ids(&deck.list(Some("a"))), ["one"]);
        deck.promote("nobody");
        assert_eq!(ids(&deck.list(None)), ["one", "other"]);
    }

    #[test]
    fn fans_the_front_and_the_four_most_recently_active_the_rest_as_more() {
        let cards = [at("front", "a", 1.), at("k1", "kid", 10.), at("k2", "kid", 50.), at("own", "a", 40.), at("k3", "kid", 40.), at("k4", "kid", 30.), at("k5", "kid", 20.)];
        let refs: Vec<&PipCardMeta> = cards.iter().collect();
        let (shown, more) = deck_cards(&refs, "a", None);
        assert_eq!(ids(&shown), ["front", "k2", "own", "k3", "k4"]);
        assert_eq!(more, 2);
        let tie = [at("front", "a", 1.), at("k1", "kid", 9.), at("k2", "kid", 9.), at("k3", "kid", 9.), at("k4", "kid", 9.), at("own", "a", 9.)];
        let refs: Vec<&PipCardMeta> = tie.iter().collect();
        let (shown, more) = deck_cards(&refs, "a", None);
        assert_eq!(ids(&shown), ["front", "k1", "k2", "k3", "own"]);
        assert_eq!(more, 1);
        let refs: Vec<&PipCardMeta> = cards[..3].iter().collect();
        let (shown, more) = deck_cards(&refs, "a", None);
        assert_eq!((ids(&shown), more), (vec!["front".to_string(), "k1".into(), "k2".into()], 0));
    }

    #[test]
    fn drops_only_the_card_of_the_page_the_panel_shows() {
        let cards: Vec<PipCardMeta> = ["p1", "p2", "p3", "p4", "p5", "p6"].iter().map(|id| card(id, if *id == "p1" { "a" } else { "kid" })).collect();
        let refs: Vec<&PipCardMeta> = cards.iter().collect();
        let (shown, more) = deck_cards(&refs, "a", Some("p3"));
        assert!(!ids(&shown).contains(&"p3".to_string()));
        assert_eq!(shown.len(), 5);
        assert_eq!(more, 0);
    }

    #[test]
    fn lists_the_cards_of_the_chat_in_front_and_of_its_tree_labelling_only_the_others() {
        let mut store = PipCards::default();
        store.set(card("own", "a"));
        store.set(card("kid-page", "kid"));
        store.set(card("grandkid-page", "grandkid"));
        store.set(card("elsewhere", "b"));
        let chats = [chat("kid", "Test dell'API", "claude", 0), chat("grandkid", "Revisione", "grok", 1)];
        let (tree, by_id) = deck_tree("a", &chats);
        let (cards, _) = tree_cards(&store, "a", &tree, Shown::default());
        assert_eq!(ids(&cards), ["own", "kid-page", "grandkid-page"]);
        let labels: Vec<Option<&str>> = cards.iter().map(|c| card_label(c, "a", &by_id).map(|c| c.title.as_str())).collect();
        assert_eq!(labels, [None, Some("Test dell'API"), Some("Revisione")]);
        let presented = Shown { presented: true, presented_page: Some("own"), hidden: false };
        assert_eq!(ids(&tree_cards(&store, "a", &tree, presented).0), ["kid-page", "grandkid-page"]);
        assert!(tree_cards(&store, "a", &deck_tree("a", &[]).0, presented).0.is_empty());
        assert!(tree_cards(&store, "", &tree, Shown::default()).0.is_empty());
    }

    #[test]
    fn keeps_the_persons_own_pages_over_every_chat_until_they_take_them_off() {
        let mut store = PipCards::default();
        store.set(card("agent-page", "a"));
        store.set(PipCardMeta { pinned: true, ..card("video", "b") });
        let seen = |store: &PipCards, context: Shown, front: &str| ids(&tree_cards(store, front, &deck_tree(front, &[]).0, context).0);
        assert_eq!(seen(&store, Shown::default(), "a"), ["agent-page", "video"]);
        let (_, labels) = deck_tree("a", &[chat("b", "B", "demo", 0)]);
        assert!(card_label(store.list(None)[1], "a", &labels).is_none());
        assert_eq!(seen(&store, Shown::default(), "c"), ["video"]);
        assert_eq!(seen(&store, Shown::default(), ""), ["video"]);
        assert_eq!(seen(&store, Shown { hidden: true, ..Shown::default() }, "a"), ["video"]);
        assert_eq!(seen(&store, Shown { presented: true, presented_page: Some("agent-page"), hidden: false }, "a"), ["video"]);
        assert!(seen(&store, Shown { presented: true, presented_page: Some("video"), hidden: false }, "b").is_empty());
        store.drop("video");
        assert_eq!(seen(&store, Shown::default(), "a"), ["agent-page"]);
        store.set(PipCardMeta { pinned: true, ..card("agent-page", "a") });
        let (cards, _) = tree_cards(&store, "a", &deck_tree("a", &[]).0, Shown { hidden: true, ..Shown::default() });
        assert_eq!(cards.iter().map(|c| (c.id.as_str(), c.pinned)).collect::<Vec<_>>(), [("agent-page", true)]);
    }

    /// The spec's own cases for `tree_cards` (spec-pip-overlay.md §2.6, «Test PR1»).
    #[test]
    fn tree_cards_keep_pins_hide_only_agents_and_the_front_with_more() {
        let mut store = PipCards::default();
        // A pin of a chat outside the tree, first in the deck: it is the front and stays.
        store.set(PipCardMeta { pinned: true, active: 0., ..card("pin", "outside") });
        for (i, id) in ["a1", "a2", "k1", "k2", "k3", "k4"].iter().enumerate() {
            store.set(at(id, if id.starts_with('a') { "a" } else { "kid" }, 10. + i as f64));
        }
        let (tree, _) = deck_tree("a", &[chat("kid", "Kid", "demo", 0)]);
        let (cards, more) = tree_cards(&store, "a", &tree, Shown::default());
        assert_eq!(ids(&cards), ["pin", "k1", "k2", "k3", "k4"]);
        assert_eq!(more, 2);
        // Hidden: the agents' cards go, the pin stays.
        assert_eq!(ids(&tree_cards(&store, "a", &tree, Shown { hidden: true, ..Shown::default() }).0), ["pin"]);
        // Presented with cards of the tree's: only the page shown leaves.
        let shown = Shown { presented: true, presented_page: Some("k4"), hidden: false };
        assert!(!ids(&tree_cards(&store, "a", &tree, shown).0).contains(&"k4".to_string()));
        // Presented without any card of a started chat: every agent card leaves, the pin stays.
        let (own_tree, _) = deck_tree("a", &[]);
        assert_eq!(ids(&tree_cards(&store, "a", &own_tree, Shown { presented: true, presented_page: Some("a1"), hidden: false }).0), ["pin"]);
    }
}
