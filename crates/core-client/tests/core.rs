//! The client against a real core: `pnpm build`'s dist/core/core.mjs, started as scripts/dev.mjs
//! starts it (the demo provider on) with a data directory and a home of its own, so nothing
//! of the person's is read or written. It needs node and the build, so it runs on demand:
//!
//!   pnpm build && cargo test -p cadrega-core-client --test core -- --ignored
use cadrega_core_client::*;
use futures::executor::block_on;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

struct Core {
    child: Child,
    endpoint: Endpoint,
    project: PathBuf,
    _scratch: tempfile::TempDir,
}

impl Core {
    fn start() -> Core {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap();
        let script = root.join("dist/core/core.mjs");
        assert!(script.exists(), "{} is missing: run pnpm build first", script.display());
        let scratch = tempfile::tempdir().unwrap();
        let (home, data, project) = (scratch.path().join("home"), scratch.path().join("data"), scratch.path().join("project"));
        for dir in [&home, &project] {
            std::fs::create_dir_all(dir).unwrap();
        }
        // The project as the core resolves it: macOS's /var is /private/var.
        let project = project.canonicalize().unwrap();
        let mut child = Command::new("node")
            .arg(&script)
            .current_dir(&root)
            .env_remove("CLAUDE_CONFIG_DIR")
            .env_remove("CADREGA_PORT")
            // Accounts, Bots and chats' folders live under the home: this one is empty.
            .env("HOME", &home)
            .env("CADREGA_DATA_DIR", &data)
            .env("CADREGA_DEMO", "1")
            .env("CADREGA_WORKSPACE", &project)
            .env("CADREGA_USAGE", "0")
            .env("CADREGA_PULL_REQUESTS", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("node");
        // Without an IPC channel the core prints its address: `Cadrega 3: <origin>/#<token>`.
        let (lines, ready) = mpsc::channel();
        let stdout = child.stdout.take().unwrap();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line.starts_with("Cadrega 3:") {
                    let _ = lines.send(line);
                }
            }
        });
        let line = ready.recv_timeout(Duration::from_secs(60)).unwrap_or_else(|_| {
            let _ = child.kill();
            panic!("the core did not say where it listens within a minute")
        });
        Core { endpoint: Endpoint::parse(&line).unwrap(), child, project, _scratch: scratch }
    }

    /// SIGTERM, as the desktop app stops it: the core closes its streams and its storage.
    fn stop(&mut self) {
        if self.child.try_wait().ok().flatten().is_some() {
            return;
        }
        let _ = Command::new("kill").args(["-TERM", &self.child.id().to_string()]).status();
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The next event `pick` takes, feeding every event to the state on the way.
fn wait_for<T>(events: &mut cadrega_core_client::Events, state: &mut State, what: &str, mut pick: impl FnMut(&StreamEvent) -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        match events.try_next_now() {
            Ok(Some(event)) => {
                state.apply(&event);
                if let Some(found) = pick(&event) {
                    return found;
                }
            }
            Err(()) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            Ok(None) => panic!("waiting for {what}: the stream ended"),
            Err(()) => panic!("waiting for {what}: nothing came"),
        }
    }
}

fn conversation_event(event: &StreamEvent, id: &str) -> Option<Conversation> {
    let StreamEvent::Push(Push::Events(events)) = event else { return None };
    events.iter().find_map(|saved| match &saved.event {
        Event::Conversation(conversation) if conversation.id == id => Some((**conversation).clone()),
        _ => None,
    })
}

#[test]
#[ignore = "needs node and pnpm build"]
fn the_client_reads_and_writes_a_real_core() {
    let mut core = Core::start();
    let client = Client::new(core.endpoint.clone());
    let mut state = State::new();

    // The stream first, then the snapshot: what is pushed after it opens is not missed.
    let (stream, mut events) = client.events("");
    wait_for(&mut events, &mut state, "the stream to open", |event| matches!(event, StreamEvent::Opened { .. }).then_some(()));
    assert!(!state.is_bootstrapped());
    let since = state.since();
    let bootstrap = block_on(client.bootstrap()).unwrap();
    assert_eq!(bootstrap.default_cwd, core.project.to_str().unwrap());
    assert!(bootstrap.providers.iter().any(|p| p.id == Provider::Demo && p.available));
    assert!(bootstrap.conversations.is_empty());
    state.bootstrap(since, bootstrap);

    // A fresh data directory: the documents as the core starts them, and no appearance.
    let first = block_on(client.workspace_get()).unwrap();
    assert!(first.workspace.tabs.is_empty());
    let sidebar = block_on(client.sidebar_get()).unwrap();
    assert!(sidebar.sidebar.pinned.is_empty());
    assert_eq!(block_on(client.appearance_get()).unwrap(), None);

    // Ops go in, are applied with a newer revision, and the documents give them back.
    let applied = block_on(client.workspace_apply(vec![json!({ "type": "width.set", "width": 512 })])).unwrap();
    assert!(applied.revision > first.revision);
    let after = block_on(client.workspace_get()).unwrap();
    assert_eq!((after.workspace.width, after.revision), (512., applied.revision));
    let appearance = Appearance { theme: Theme::Light, ..Appearance::default() };
    client.call_blocking("appearance.save", json!({ "appearance": appearance })).unwrap();
    assert_eq!(block_on(client.appearance_get()).unwrap(), Some(appearance));

    let styles = block_on(client.style_list()).unwrap();
    assert_eq!(styles.active, "fume");
    assert!(styles.styles.iter().any(|s| s.id == "fume" && s.kind == StyleKind::Certified));
    let fume = block_on(client.style_get("fume")).unwrap().expect("Fumé");
    assert_eq!(fume.component_material(StyleComponent::Sidebar, Mode::Dark).fill.solid(), "#161616");
    assert_eq!(block_on(client.style_get("nobody")).unwrap(), None);

    // A chat made here comes back as a `conversation` event, and the state keeps it.
    let made = block_on(client.conversation_create(&NewConversation::in_folder(Provider::Demo, core.project.to_str().unwrap()))).unwrap();
    assert_eq!((made.title.as_str(), made.state, made.provider), ("New chat", RunState::Idle, Provider::Demo));
    let pushed = wait_for(&mut events, &mut state, "the new chat's event", |event| conversation_event(event, &made.id));
    assert_eq!(pushed.id, made.id);
    assert_eq!(state.conversations.first().map(|c| c.id.as_str()), Some(made.id.as_str()));

    // Both actions must name a real conversation. A stale card cannot start a turn.
    block_on(client.sidebar_apply(vec![json!({ "type": "chat.pin", "id": made.id, "pinned": true }), json!({ "type": "width.set", "width": 300 })])).unwrap();
    let after = block_on(client.sidebar_get()).unwrap();
    assert_eq!((after.sidebar.pinned, after.sidebar.width), (vec![made.id.clone()], Some(300)));
    assert!(pushed.deferred_questions.is_empty());
    let stale = client.call_blocking("question.reply", json!({
        "conversationId": made.id, "runId": "old", "id": "4ca90554-c6c3-4614-a649-740a00df7e10", "answer": "Estesa"
    })).unwrap_err();
    assert_eq!(stale.refusal(), Some("gone"));
    assert!(block_on(client.bootstrap()).unwrap().outbox.is_empty());

    let renamed = block_on(client.conversation_rename(&made.id, "Plan")).unwrap();
    assert_eq!(renamed.title, "Plan");
    wait_for(&mut events, &mut state, "the rename's event", |event| conversation_event(event, &made.id).filter(|c| c.title == "Plan"));
    assert_eq!(state.conversation(&made.id).unwrap().title, "Plan");
    // Wire 4 reads through an outcome. The refused reply left this chat empty.
    let read = block_on(client.conversation_read_through(&made.id, made.outcome)).unwrap();
    assert_eq!((read.outcome, read.seen), (0, 0));
    assert_eq!(block_on(client.conversation_read_through(&made.id, made.outcome)).unwrap(), read);

    // «Rigenera titolo» on a chat with nothing said yet is refused with its reason, before any model.
    let retitle = block_on(client.conversation_retitle(&made.id));
    assert!(matches!(retitle, Err(Error::Rejected(_))), "{retitle:?}");
    // The core's refusals arrive as such.
    let refused = block_on(client.conversation_rename("no-such-chat", "x"));
    assert!(matches!(refused, Err(Error::Rejected(_))), "{refused:?}");
    let unknown = client.call_blocking("no.such.method", Value::Null);
    assert!(matches!(unknown, Err(Error::Rejected(_))), "{unknown:?}");
    let stranger = Client::new(Endpoint::new(&core.endpoint.origin(), "not-the-token").unwrap());
    assert_eq!(block_on(stranger.bootstrap()).unwrap_err(), Error::Unauthorized);
    let (_refused_stream, mut refused_events) = stranger.events("");
    let lost = wait_for(&mut refused_events, &mut State::new(), "a refusal", |event| match event {
        StreamEvent::Lost(error) => Some(error.clone()),
        _ => None,
    });
    assert_eq!(lost, Error::Unauthorized);

    // Reading the chat: the stream opens again on it, with no reset.
    stream.watch(&made.id);
    wait_for(&mut events, &mut state, "the stream on the chat", |event| match event {
        StreamEvent::Opened { conversation_id } if *conversation_id == made.id => Some(()),
        StreamEvent::Push(Push::Reset) => panic!("a switch is not a break"),
        _ => None,
    });

    // The core goes: the stream says so, and keeps trying.
    core.stop();
    wait_for(&mut events, &mut state, "the stream to break", |event| matches!(event, StreamEvent::Lost(_)).then_some(()));
    drop(stream);
}
