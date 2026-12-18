//! What the window's island holds, worked out from what the window already knows (notch/derive.ts):
//! the core's pushes as the shell keeps them (every chat, every approval), the network, the link
//! to the core, the providers' versions, the accounts that need the person, the paired Computers'
//! chats that wait, the reminders that have come, and which chat is in front. Pure: the same
//! snapshot in gives the same answer out, and nothing here detects anything twice.
//!
//! Two kinds of answer:
//! - `standing`: what is true now and stays while it is (a permission waiting, the network
//!   down, a budget used up). The binder adds what is new and removes what is gone.
//! - `moments`: what just happened (a chat failed, a started chat finished, a fork is ready, the
//!   network is back). Pushed once.
//!
//! The chat in front speaks for itself (its approval card, its red notice, its Orchestra rows):
//! what concerns it is left out.
use super::model::{js_number, NoticeData, Sender};
use super::words::{account_name, adapter_label, adapter_of, failure_body, provider_label};
use cadrega_core_client::{Approval, Conversation, Provider, RunState};
use serde_json::Value;
use std::collections::HashMap;

/// A paired Computer's chat waiting for the person, as the shell says it (`waiting_elsewhere`):
/// its qualified key, title and Computer's name. Its notice opens it here.
#[derive(Clone, Debug, PartialEq)]
pub struct ElsewhereChat {
    pub key: String,
    pub title: String,
    pub computer: String,
}

/// A provider whose command has a newer version (the core's `provider.versions`).
#[derive(Clone, Debug, PartialEq)]
pub struct ProviderUpdate {
    pub provider: String,
    /// What the person reads: «Codex», «Claude Code».
    pub label: String,
    pub installed: String,
    pub latest: String,
    /// "cli", "cadrega" or "self".
    pub via: String,
}

/// A saved chat's reminder that has come (crates/sidebar `later_come`).
#[derive(Clone, Debug, PartialEq)]
pub struct Reminder {
    pub chat: String,
    pub title: String,
    pub until: f64,
    pub note: Option<String>,
}

pub struct Input<'a> {
    pub now: f64,
    /// Settings › Notifiche `orchestraFinished`: each started chat that finishes, not the whole work.
    pub orchestra_each: bool,
    /// The conversation in front ("" for none).
    pub front: &'a str,
    pub conversations: &'a [Conversation],
    pub approvals: &'a [Approval],
    /// The Mac's network.
    pub online: bool,
    /// The live link to the core.
    pub linked: bool,
    pub updates: &'a [ProviderUpdate],
    /// Each account that needs the person (the core's `accounts` push): its id, and "signin",
    /// "key" or "billing".
    pub needs: &'a [(String, String)],
    /// The accounts' names as Settings › Providers shows them, by instance id.
    pub account_names: &'a HashMap<String, String>,
    pub elsewhere: &'a [ElsewhereChat],
    /// «Ricordamelo»: the reminders that have come, and when the next one comes.
    pub reminders: &'a [Reminder],
    pub reminder_next: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Standing {
    Ask { key: String, approval: Approval, title: Option<String>, provider: Option<Provider>, orchestra: bool },
    /// `period`: the quota period it belongs to: a closing holds for it alone. `account`: the
    /// account it is about: «Apri» opens Settings › Providers there. `need`: what that account needs.
    Notice { key: String, notice: NoticeData, root: Option<String>, period: Option<String>, account: Option<String>, need: Option<String> },
    Update { key: String, update: ProviderUpdate },
    Elsewhere { key: String, chat: ElsewhereChat },
    Later { key: String, reminder: Reminder },
}

impl Standing {
    pub fn key(&self) -> &str {
        match self {
            Standing::Ask { key, .. } | Standing::Notice { key, .. } | Standing::Update { key, .. } | Standing::Elsewhere { key, .. } | Standing::Later { key, .. } => key,
        }
    }
    /// The topic the settings judge it by.
    pub fn topic(&self) -> &str {
        match self {
            Standing::Ask { .. } => "ask",
            Standing::Notice { notice, .. } => &notice.topic,
            Standing::Update { .. } => "update",
            Standing::Elsewhere { .. } => "chat-elsewhere",
            Standing::Later { .. } => "later",
        }
    }
}

/// `conversation_id`: where its «Apri» goes. `occurrence`: which happening it tells (a fork's
/// failure by its own id, a swap by its turn): «Apri» stands for both, so a press armed on one
/// happening never acts on the next one pushed under the same id.
#[derive(Clone, Debug, PartialEq)]
pub struct Moment {
    pub notice: NoticeData,
    pub conversation_id: Option<String>,
    pub occurrence: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Answer {
    pub standing: Vec<Standing>,
    pub moments: Vec<Moment>,
}

/// How long the link to the core may be down before it is said: a quick reconnect is not news.
pub const LINK_GRACE_MS: f64 = 2500.;

pub fn provider_id(provider: Provider) -> &'static str {
    match provider {
        Provider::Codex => "codex",
        Provider::Claude => "claude",
        Provider::Grok => "grok",
        Provider::Meta => "meta",
        Provider::Antigravity => "antigravity",
        Provider::Opencode => "opencode",
        Provider::Mistral => "mistral",
        Provider::Demo => "demo",
        Provider::Unknown => "unknown",
    }
}

/// The tree a chat belongs to: its root, or itself.
fn tree_of(c: &Conversation) -> &str {
    c.orchestra.as_ref().map(|o| o.root.as_str()).filter(|root| !root.is_empty()).unwrap_or(&c.id)
}

fn busy(state: RunState) -> bool {
    matches!(state, RunState::Running | RunState::Approval | RunState::Cancelling)
}

fn text<'a>(value: Option<&'a Value>, key: &str) -> Option<&'a str> {
    value?.get(key)?.as_str()
}
fn number(value: Option<&Value>, key: &str) -> Option<f64> {
    value?.get(key)?.as_f64()
}

/// What of a chat the next snapshot is compared with (the fields `prev` is read for).
#[derive(Clone, Debug, PartialEq)]
struct Was {
    state: RunState,
    swap_turn: Option<String>,
    fork_outcome: Option<String>,
    /// Whether it had a derived work, and that work's end.
    work: Option<Option<f64>>,
    held: Option<(f64, String, u32)>,
    report_turn: Option<String>,
    stalled_turn: Option<String>,
}

impl Was {
    fn of(c: &Conversation) -> Was {
        Was {
            state: c.state,
            swap_turn: text(c.model_swap.as_ref(), "turnId").map(str::to_string),
            fork_outcome: text(c.fork_outcome.as_ref(), "id").map(str::to_string),
            work: c.orchestra_work.as_ref().filter(|w| w.is_object()).map(|w| w.get("endedAt").and_then(Value::as_f64)),
            held: c.orchestra_held.as_ref().map(|h| (h.since, h.reason.clone(), h.count)),
            report_turn: c.orchestra.as_ref().and_then(|o| o.report.as_ref()).and_then(|r| r.turn_id.clone()),
            stalled_turn: c.orchestra.as_ref().and_then(|o| o.stalled.as_ref()).map(|s| s.turn_id.clone()),
        }
    }
}

/// Voce & Chiamate 3.5: a chat whose voice is on, or a linked voice chat (a call's own): the
/// island says nothing of it, its call is the Floating Call Pill's.
pub fn in_call(c: &Conversation) -> bool {
    c.voice.as_deref().is_some_and(|v| !v.is_empty()) || c.voice_link_of.is_some()
}

/// What each need is called on the island, and what it means for the account's chats.
fn need_words(need: &str) -> Option<(&'static str, &'static str, &'static str)> {
    Some(match need {
        "signin" => ("login-expired", cadrega_i18n::t("shell.notch.signInExpired"), cadrega_i18n::t("shell.notch.untilYouSignInAgain")),
        "key" => ("key-invalid", cadrega_i18n::t("shell.notch.invalidKey"), cadrega_i18n::t("shell.notch.untilYouChangeTheKey")),
        "billing" => ("billing-refused", cadrega_i18n::t("shell.notch.paymentDeclined"), cadrega_i18n::t("shell.notch.untilPaymentGoesThrough")),
        _ => return None,
    })
}

/// «Lavoro: accesso scaduto»: one standing notice per account, keyed by its id (two accounts of
/// one provider are two).
fn need_notice(account: &str, need: &str, names: &HashMap<String, String>) -> Option<Standing> {
    let (topic, what, until) = need_words(need)?;
    let name = account_name(account, names);
    let adapter = if adapter_of(account).is_empty() { account } else { adapter_of(account) };
    let provider = adapter_label(adapter);
    Some(Standing::Notice {
        key: format!("account:{account}"),
        account: Some(account.to_string()),
        need: Some(need.to_string()),
        // What the person closed is remembered with its word: a need that turns into another shows again.
        period: Some(need.to_string()),
        root: None,
        notice: NoticeData {
            sender: Some(Sender::Provider { provider: adapter.to_string(), account: Some(account.to_string()), account_label: Some(name.clone()) }),
            topic: topic.into(),
            // The provider above the headline only when the account's own name is not already it.
            provider: (name != provider).then_some(provider),
            source: Some(account.to_string()),
            title: format!("{name}: {what}"),
            short: Some(format!("{name}: {what}")),
            body: Some(cadrega_i18n::tf("shell.notch.itsChatsWontStart", &[("until", &(until).to_string())])),
            ..NoticeData::default()
        },
    })
}

/// The deriver: holds the previous snapshot, so that a change of state is told once (a chat that
/// turns failed), and a first snapshot after a start tells nothing that merely is (every chat
/// that failed yesterday).
#[derive(Default)]
pub struct Deriver {
    prev: Option<HashMap<String, Was>>,
    link_down_since: Option<f64>,
    link_said: bool,
    net_said: bool,
    failed_transport: HashMap<Provider, String>,
    /// When the next reminder comes, as the last snapshot said.
    reminder_next: Option<f64>,
}

impl Deriver {
    /// When it next needs to look again by itself, or none: the link's grace, or the next reminder
    /// to come (the window's one timer for both; nothing polls).
    pub fn wake_at(&self) -> Option<f64> {
        let grace = self.link_down_since.filter(|_| !self.link_said).map(|since| since + LINK_GRACE_MS);
        match (grace, self.reminder_next) {
            (None, next) => next,
            (Some(grace), None) => Some(grace),
            (Some(grace), Some(next)) => Some(grace.min(next)),
        }
    }

    pub fn update(&mut self, input: &Input) -> Answer {
        let (now, front) = (input.now, input.front);
        let by_id: HashMap<&str, &Conversation> = input.conversations.iter().map(|c| (c.id.as_str(), c)).collect();
        let front_tree = by_id.get(front).map_or(front, |c| tree_of(c));
        let mut standing = Vec::new();
        let mut moments: Vec<Moment> = Vec::new();

        // The agent needs you: every approval of a chat not in front.
        for a in input.approvals {
            if a.conversation_id == front {
                continue;
            }
            let chat = by_id.get(a.conversation_id.as_str());
            standing.push(Standing::Ask { key: format!("ask:{}", a.id), approval: a.clone(), title: chat.map(|c| c.title.clone()), provider: chat.map(|c| c.provider), orchestra: chat.is_some_and(|c| c.orchestra.is_some()) });
        }

        // A paired Computer's chat waiting for the person: told by the shell, opened here (P1b).
        for chat in input.elsewhere {
            standing.push(Standing::Elsewhere { key: format!("elsewhere:{}", chat.key), chat: chat.clone() });
        }

        // «Ricordamelo»: every reminder that has come, its chat in front too: the person asked to
        // be told, and nothing else says it (the one rule's exception).
        for reminder in input.reminders {
            standing.push(Standing::Later { key: format!("later:{}", reminder.chat), reminder: reminder.clone() });
        }
        self.reminder_next = input.reminder_next;

        // Voce & Chiamate 3.5: a call, ringing, starting, live or ending, is never the island's.
        // Its one face is the Floating Call Pill of the window's call layer (call.rs): the island
        // saying it too overflowed the banner and doubled the call.

        // Orchestra: a tree whose budget or chats are used up, when the tree is not in front.
        for c in input.conversations {
            if c.orchestra.is_some() || c.id == front_tree {
                continue;
            }
            if let Some(over) = &c.orchestra_over {
                let count: u32 = input.conversations.iter().filter(|child| tree_of(child) == c.id).filter_map(|child| child.orchestra_held.as_ref()).filter(|held| held.reason == "budget").map(|held| held.count).sum();
                standing.push(Standing::Notice {
                    key: format!("orchestra-budget:{}", c.id),
                    root: Some(c.id.clone()),
                    period: Some(period_of(over)),
                    account: None,
                    need: None,
                    notice: NoticeData {
                        topic: "orchestra-budget".into(),
                        count: Some(count.max(1)),
                        chat: Some(c.id.clone()),
                        chat_name: Some(c.title.clone()),
                        title: cadrega_i18n::t("shell.notch.theBudgetIsUsedUp").into(),
                        short: Some(cadrega_i18n::t("shell.notch.budgetUsedUp").into()),
                        body: Some(cadrega_i18n::t("shell.notch.runningChatsWillFinishNo").into()),
                        ..NoticeData::default()
                    },
                });
            }
            if let Some(full) = &c.orchestra_full {
                standing.push(Standing::Notice {
                    key: format!("orchestra-full:{}", c.id),
                    root: Some(c.id.clone()),
                    period: Some(period_of(full)),
                    account: None,
                    need: None,
                    notice: NoticeData {
                        topic: "orchestra-full".into(),
                        chat: Some(c.id.clone()),
                        chat_name: Some(c.title.clone()),
                        title: cadrega_i18n::t("shell.notch.theChatLimitWasReached").into(),
                        short: Some(cadrega_i18n::t("shell.notch.chatLimitReached").into()),
                        body: Some(cadrega_i18n::t("shell.notch.noNewChatsWillStart").into()),
                        ..NoticeData::default()
                    },
                });
            }
        }

        // Accounts that need the person: one standing notice each, while the core says it stands.
        for (account, need) in input.needs {
            standing.extend(need_notice(account, need, input.account_names));
        }

        // The network.
        if !input.online {
            standing.push(Standing::Notice {
                key: "net".into(),
                root: None,
                period: None,
                account: None,
                need: None,
                notice: NoticeData { topic: "net-down".into(), title: cadrega_i18n::t("shell.notch.offline").into(), short: Some(cadrega_i18n::t("shell.notch.offline").into()), body: Some(cadrega_i18n::t("shell.notch.chatsWillResumeWhenYoure").into()), ..NoticeData::default() },
            });
            self.net_said = true;
        } else if self.net_said {
            self.net_said = false;
            moments.push(Moment { conversation_id: None, occurrence: None, notice: NoticeData { topic: "net-back".into(), title: cadrega_i18n::t("shell.notch.backOnline").into(), short: Some(cadrega_i18n::t("shell.notch.backOnline").into()), ..NoticeData::default() } });
        }

        // The core: said only once it has been down longer than a quick reconnect.
        if !input.linked {
            let since = *self.link_down_since.get_or_insert(now);
            if now - since >= LINK_GRACE_MS {
                self.link_said = true;
            }
            if self.link_said {
                standing.push(Standing::Notice {
                    key: "core".into(),
                    root: None,
                    period: None,
                    account: None,
                    need: None,
                    notice: NoticeData { topic: "core-down".into(), title: cadrega_i18n::t("shell.notch.cadregaIsReconnecting").into(), short: Some(cadrega_i18n::t("shell.notch.reconnecting").into()), body: Some(cadrega_i18n::t("shell.notch.theChatEngineIsntResponding").into()), ..NoticeData::default() },
                });
            }
        } else {
            self.link_down_since = None;
            if self.link_said {
                self.link_said = false;
                moments.push(Moment { conversation_id: None, occurrence: None, notice: NoticeData { topic: "core-back".into(), title: cadrega_i18n::t("shell.notch.connectedAgain").into(), short: Some(cadrega_i18n::t("shell.notch.reconnected").into()), ..NoticeData::default() } });
            }
        }

        // Updates of the providers' commands.
        for u in input.updates {
            standing.push(Standing::Update { key: format!("update:{}", u.provider), update: u.clone() });
        }

        // Changes since the last snapshot: what failed, finished, was forked.
        if let Some(before) = &self.prev {
            for c in input.conversations {
                // A chat entering the list announces nothing: a fork's tab appears while its history
                // is still being copied, and only the outcome of its command says how it went (below).
                let Some(was) = before.get(&c.id) else { continue };
                // A chat on a call, and a call's own voice chat: what happens there is the call's,
                // said by its pill (call.rs), never by the island.
                if in_call(c) {
                    continue;
                }
                let in_front = c.id == front || (c.orchestra.is_some() && tree_of(c) == front_tree);
                let about = |topic: &str, title: String| NoticeData { topic: topic.into(), chat: Some(c.id.clone()), chat_name: Some(c.title.clone()), title, ..NoticeData::default() };
                // Another model than asked: once per turn, when the chat is not in front.
                if let Some(turn) = text(c.model_swap.as_ref(), "turnId").filter(|turn| Some(*turn) != was.swap_turn.as_deref() && c.id != front) {
                    let swap = c.model_swap.as_ref();
                    let got = swap.and_then(|s| s.get("gotNames")).and_then(Value::as_array).map(|names| names.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")).unwrap_or_default();
                    let asked = text(swap, "askedName").unwrap_or_default();
                    moments.push(Moment {
                        conversation_id: Some(c.id.clone()),
                        occurrence: Some(format!("turn:{turn}")),
                        notice: NoticeData { short: Some(cadrega_i18n::tf("shell.notch.insteadOf", &[("got", &(got).to_string()), ("asked", &(asked).to_string())])), body: Some(cadrega_i18n::tf("shell.notch.thisTurnRanOnInstead", &[("got", &(got).to_string()), ("asked", &(asked).to_string())])), ..about("model-swapped", cadrega_i18n::tf("shell.notch.replied", &[("got", &(got).to_string())])) },
                    });
                }
                // A fork's one outcome, said once, by its id, from the record alone: it names the
                // fork and its title, and where «Apri» goes. Nothing is said when no end can be opened.
                let outcome = c.fork_outcome.as_ref();
                if let (Some(id), Some(open)) = (text(outcome, "id").filter(|id| Some(*id) != was.fork_outcome.as_deref()), text(outcome, "open").filter(|open| !open.is_empty())) {
                    let fork = text(outcome, "fork").filter(|fork| !fork.is_empty());
                    if outcome.and_then(|o| o.get("ok")).and_then(Value::as_bool) == Some(true) {
                        // «Fork riuscito», unless the fork itself is in front.
                        if let Some(fork) = fork.filter(|fork| *fork != front) {
                            moments.push(Moment {
                                conversation_id: Some(open.to_string()),
                                occurrence: Some(format!("fork-done:{id}")),
                                notice: NoticeData {
                                    topic: "fork-done".into(),
                                    chat: Some(fork.to_string()),
                                    chat_name: Some(text(outcome, "forkTitle").unwrap_or(&c.title).to_string()),
                                    title: cadrega_i18n::t("shell.notch.forkCreated").into(),
                                    short: Some(cadrega_i18n::t("shell.notch.forkCreated").into()),
                                    body: Some(cadrega_i18n::t("shell.notch.itsReady").into()),
                                    ..NoticeData::default()
                                },
                            });
                        }
                    } else if c.id != front && fork != Some(front) {
                        // «Fork non riuscito», when neither the chat that asked it nor the fork
                        // itself is in front: «Apri» goes where the banner or its card is.
                        moments.push(Moment {
                            conversation_id: Some(open.to_string()),
                            occurrence: Some(format!("fork-failed:{id}")),
                            notice: NoticeData {
                                short: Some(cadrega_i18n::t("shell.notch.forkFailed").into()),
                                body: Some(if fork.is_some() { cadrega_i18n::t("shell.notch.seeItsTabForWhat").into() } else { cadrega_i18n::t("shell.notch.itWasntCreated").into() }),
                                ..about("fork-failed", cadrega_i18n::t("shell.notch.forkFailed").into())
                            },
                        });
                    }
                }
                let work = c.orchestra_work.as_ref();
                if let (false, Some(ended), Some(was_work)) = (input.orchestra_each || c.id == front_tree || busy(c.state), number(work, "endedAt"), was.work) && (was_work != Some(ended) || busy(was.state)) {
                    let minutes = ((ended - number(work, "startedAt").unwrap_or(ended)) / 60000.).round().max(1.);
                    let chats = number(work, "chats").unwrap_or(0.);
                    moments.push(Moment { conversation_id: Some(c.id.clone()), occurrence: Some(js_number(ended)), notice: about("orchestra-finished", cadrega_i18n::tf("shell.notch.doneChatsInMin", &[("value", &(js_number(chats)).to_string()), ("second", &(js_number(minutes)).to_string())])) });
                }
                if let Some(held) = c.orchestra_held.as_ref().filter(|held| !in_front && was.held.as_ref() != Some(&(held.since, held.reason.clone(), held.count)) && !["quota", "budget", "quiet"].contains(&held.reason.as_str())) {
                    let topic = if held.reason == "paused" {
                        "orchestra-paused"
                    } else if held.reason.contains("failed") {
                        "orchestra-delivery-failed"
                    } else {
                        "orchestra-held"
                    };
                    let title = if topic == "orchestra-delivery-failed" {
                        cadrega_i18n::t("shell.notch.deliveryFailed").to_string()
                    } else if held.count == 1 {
                        cadrega_i18n::t("shell.notch.oneResponseAwaitingDelivery").to_string()
                    } else {
                        cadrega_i18n::tf("shell.notch.responsesAwaitingDelivery", &[("value", &(held.count).to_string())])
                    };
                    moments.push(Moment { conversation_id: Some(c.id.clone()), occurrence: Some(js_number(held.since)), notice: NoticeData { count: Some(held.count), ..about(topic, title) } });
                }
                let link = c.orchestra.as_ref();
                if let Some(report) = link.and_then(|o| o.report.as_ref()).filter(|r| !in_front && r.status == "interrupted" && r.turn_id != was.report_turn && matches!(r.reason.as_deref(), Some("time" | "lost"))) {
                    moments.push(Moment { conversation_id: Some(c.id.clone()), occurrence: report.turn_id.clone(), notice: about("orchestra-failed", if report.reason.as_deref() == Some("time") { cadrega_i18n::t("shell.notch.timedOut").into() } else { cadrega_i18n::t("shell.notch.sessionInterrupted").into() }) });
                }
                if let Some(stalled) = link.and_then(|o| o.stalled.as_ref()).filter(|s| !in_front && Some(s.turn_id.as_str()) != was.stalled_turn.as_deref()) {
                    moments.push(Moment { conversation_id: Some(c.id.clone()), occurrence: Some(stalled.turn_id.clone()), notice: about("orchestra-stalled", cadrega_i18n::t("shell.notch.noProgress").into()) });
                }
                let failure = c.resume.as_ref().and_then(|r| r.failure.as_ref());
                let label = provider_label(provider_id(c.provider));
                if c.state == RunState::Failed && was.state != RunState::Failed {
                    if failure.is_some_and(|f| f.class == "transport") && input.online {
                        self.failed_transport.insert(c.provider, c.id.clone());
                        moments.push(Moment {
                            conversation_id: None,
                            occurrence: None,
                            notice: NoticeData { topic: "provider-down".into(), provider: Some(label.clone()), source: Some(provider_id(c.provider).into()), title: cadrega_i18n::tf("shell.notch.isntResponding", &[("label", &(label).to_string())]), short: Some(cadrega_i18n::tf("shell.notch.isntResponding", &[("label", &(label).to_string())])), body: Some(cadrega_i18n::t("shell.notch.youreOnlineTheServiceIs").into()), ..NoticeData::default() },
                        });
                    }
                    if in_front || failure.is_some_and(|f| f.class == "usage_limit") {
                        continue;
                    }
                    // The account's standing notice says it (its need comes with this failure): not twice.
                    if failure.is_some_and(|f| f.class == "auth" && f.need.is_some()) {
                        continue;
                    }
                    let (topic, word, title, short) = if c.orchestra.is_some() {
                        ("orchestra-failed", cadrega_i18n::t("shell.orchestra.failed"), cadrega_i18n::tf("shell.notch.namedFailed", &[("value", &(c.title).to_string())]), cadrega_i18n::tf("shell.notch.failureTitle", &[("value", &(c.title).to_string())]))
                    } else {
                        ("chat-failed", cadrega_i18n::t("shell.orchestra.stopped"), cadrega_i18n::tf("shell.notch.stopped", &[("value", &(c.title).to_string())]), cadrega_i18n::tf("shell.remote.stoppedShort", &[("value", &(c.title).to_string())]))
                    };
                    moments.push(Moment {
                        conversation_id: Some(c.id.clone()),
                        occurrence: c.last_turn_id.clone().or_else(|| c.resume.as_ref().map(|r| r.turn_id.clone())),
                        notice: NoticeData { topic: topic.into(), word: Some(word.into()), chat: Some(c.id.clone()), title, short: Some(short), body: failure_body(failure, now), ..NoticeData::default() },
                    });
                } else if c.state == RunState::Completed && busy(was.state) {
                    if self.failed_transport.remove(&c.provider).is_some() {
                        moments.push(Moment {
                            conversation_id: None,
                            occurrence: None,
                            notice: NoticeData { topic: "provider-back".into(), provider: Some(label.clone()), source: Some(provider_id(c.provider).into()), title: cadrega_i18n::tf("shell.notch.isRespondingAgain", &[("label", &(label).to_string())]), short: Some(cadrega_i18n::tf("shell.notch.isBack", &[("label", &(label).to_string())])), ..NoticeData::default() },
                        });
                    }
                    // A long-running background turn, or an individual child when requested.
                    if c.orchestra.is_none() && !in_front && c.turn_started_at.is_some_and(|started| c.turn_ended_at.unwrap_or(now) - started >= 30000.) {
                        moments.push(Moment { conversation_id: Some(c.id.clone()), occurrence: c.last_turn_id.clone(), notice: NoticeData { sender: Some(Sender::provider(provider_id(c.provider))), ..about("chat-finished", cadrega_i18n::t("shell.notch.finished").into()) } });
                    }
                    if c.orchestra.is_some() && !in_front && input.orchestra_each {
                        moments.push(Moment {
                            conversation_id: Some(c.id.clone()),
                            occurrence: c.last_turn_id.clone().or_else(|| Some(js_number(c.turn_ended_at.unwrap_or(c.updated_at)))),
                            notice: NoticeData { topic: "orchestra-done".into(), chat: Some(c.id.clone()), title: cadrega_i18n::tf("shell.notch.chatFinished", &[("value", &(c.title).to_string())]), short: Some(cadrega_i18n::tf("shell.remote.finishedShort", &[("value", &(c.title).to_string())])), ..NoticeData::default() },
                        });
                    }
                }
            }
        }

        for m in &mut moments {
            let Some(c) = m.conversation_id.as_deref().and_then(|id| by_id.get(id)) else { continue };
            if m.notice.topic.starts_with("orchestra-") {
                m.notice.sender = Some(Sender::Orchestra { root: Some(tree_of(c).to_string()) });
            } else if m.notice.sender.is_none() {
                m.notice.sender = Some(Sender::provider(provider_id(c.provider)));
            }
            if m.notice.chat_name.is_none() {
                m.notice.chat_name = Some(c.title.clone());
            }
        }
        self.prev = Some(input.conversations.iter().map(|c| (c.id.clone(), Was::of(c))).collect());
        Answer { standing, moments }
    }
}

/// The quota period of a tree's «used up» mark: when it was reached (`String(c.orchestraOver.at)`).
fn period_of(mark: &Value) -> String {
    mark.get("at").and_then(Value::as_f64).map(js_number).unwrap_or_else(|| "undefined".into())
}

/// The reminders that have come, as the sidebar's document says them (crates/sidebar `later_come`).
pub fn reminders(conversations: &[Conversation], state: &cadrega_core_client::SidebarState, now: f64) -> (Vec<Reminder>, Option<f64>) {
    let come = cadrega_sidebar::later_come(conversations, state, now);
    let rows = come.rows.iter().filter_map(|(chat, later)| Some(Reminder { chat: chat.id.clone(), title: chat.title.clone(), until: later.until?, note: later.note.clone() })).collect();
    (rows, come.next)
}
