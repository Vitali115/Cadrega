use super::*;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::atomic::AtomicUsize;

fn location(folder: &Path) -> Location {
    Location {
        folder: folder.into(),
        mirror: false,
        window: None,
        road: Road::Mock,
    }
}
fn no_electron() -> Result<Value, String> {
    panic!("unexpected migration")
}
fn notify() -> Notify {
    Arc::new(|_| {})
}

#[test]
fn legacy_absence_empty_and_native_file_skip_helper() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("bozze.json");
    for contents in [
        None,
        Some(r#"{"version":3,"keys":{}}"#),
        Some(r#"{"version":1,"drafts":{}}"#),
    ] {
        if let Some(text) = contents {
            fs::write(&file, text).unwrap();
        }
        let mut disk = Disk::new(location(dir.path()), "local");
        assert!(disk.load(&no_electron).unwrap().drafts.is_empty());
    }
}

#[test]
fn truncated_legacy_archive_refuses_migration() {
    for mirror in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let loc = Location { mirror, ..location(dir.path()) };
        let prefix = if mirror { "finestra-" } else { "" };
        let legacy = dir.path().join(format!("{prefix}bozze.json"));
        fs::write(&legacy, []).unwrap();
        assert!(matches!(Disk::new(loc, "local").load(&no_electron), Err("migrationFailed")));
        assert!(fs::read(&legacy).unwrap().is_empty());
        assert!(!dir.path().join(format!("{prefix}bozze-native-v1.enc")).exists());
    }
}

#[test]
fn migration_preserves_records_and_legacy_bytes_across_failures_and_restart() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("bozze.json");
    let new = dir.path().join("bozze-native-v1.enc");
    let original = br#"{"version":3,"keys":{"chat":{"draft":{"sealed":"old","at":111},"attempt":{"sealed":"old2"}}}}"#;
    fs::write(&file, original).unwrap();
    let disk = || Disk::new(location(dir.path()), "local");
    for invalid in [
        Err("timeout".into()),
        Ok(json!({"state":"open","drafts":{},"attempts":{},"clears":{}})),
    ] {
        assert!(disk().load(&|| invalid.clone()).is_err());
        assert_eq!(fs::read(&file).unwrap(), original);
        assert!(!new.exists());
    }
    let record = json!({"attemptId":id(),"ids":{"queueId":id()},"content":{"text":"held"},"at":22,"state":{"kind":"uncertain"}});
    let draft = json!({"text":"message in clear only in memory","files":[]});
    let calls = AtomicUsize::new(0);
    {
        let records = disk().load(&|| {
            calls.fetch_add(1,Ordering::Relaxed);
            Ok(json!({"state":"open","drafts":{"chat":draft},"attempts":{"chat":{"attempt":record,"sending":false}},"clears":{"chat":9}}))
        }).unwrap();
        assert_eq!(records.saved["chat"], 111);
    }
    let records = disk().load(&no_electron).unwrap();
    assert_eq!(records.attempts["chat"], record);
    assert_eq!(records.drafts["chat"], draft);
    assert_eq!(records.clears["chat"], 9);
    assert_eq!(
        fs::metadata(&new).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert!(!String::from_utf8_lossy(&fs::read(&new).unwrap()).contains("message in clear"));
    assert_eq!(fs::read(&file).unwrap(), original);
    assert_eq!(calls.load(Ordering::Relaxed), 1);
    assert!(
        Disk::new(location(dir.path()), "other-pin")
            .load(&no_electron)
            .is_err()
    );
}

#[test]
fn corrupt_store_requires_seen_incarnation_before_reset_and_keeps_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("bozze-native-v1.enc");
    fs::write(&file, b"broken").unwrap();
    let a = Arbiter::new(location(dir.path()), "local", Box::new(no_electron));
    let ask = |c| a.request(1, c, notify()).unwrap();
    let read = ask(json!({"op":"load"}));
    assert_eq!(read["reason"], "unopenable");
    assert_eq!(
        ask(json!({"op":"save","key":"x","seq":1,"clears":0,"draft":{"text":"bad"}}))["failed"],
        true
    );
    assert_eq!(
        ask(json!({"op":"reset","seen":{"incarnation":0,"reason":"unopenable"}}))["refused"],
        "changed"
    );
    assert_eq!(fs::read(&file).unwrap(), b"broken");
    assert_eq!(ask(json!({"op":"reset","seen":read}))["ok"], true);
    assert_eq!(ask(json!({"op":"load"}))["drafts"], json!({}));
    assert_eq!(
        ask(json!({"op":"reset","seen":read}))["refused"],
        "notUnavailable"
    );
    assert!(
        fs::read_dir(dir.path()).unwrap().flatten().any(|e| e
            .path()
            .extension()
            .is_some_and(|x| x == "bak")
            && fs::read(e.path()).unwrap() == b"broken")
    );
}

#[test]
fn document_clear_order_and_return_lifecycle() {
    let dir = tempfile::tempdir().unwrap();
    let a = Arbiter::new(location(dir.path()), "local", Box::new(no_electron));
    let ask = |doc, c| a.request(doc, c, notify()).unwrap();
    let read = json!({"op":"load","key":"chat"});
    let save = |seq, clears, text: &str| json!({"op":"save","key":"chat","seq":seq,"clears":clears,"draft":{"text":text}});
    assert_eq!(ask(1, save(1, 0, "early"))["reading"], true);
    assert_eq!(ask(1, read.clone())["state"], "open");
    assert_eq!(ask(1, save(2, 0, "test")), json!({}));
    let old = ask(1, save(1, 0, "old"));
    assert_eq!((&old["failed"], &old["superseded"]), (&json!(true), &json!(true)));
    assert_eq!(ask(1, read.clone())["drafts"]["chat"]["text"], "test", "the older save is not written");
    assert_eq!(ask(2, save(1, 0, "intruder"))["notHolder"], true);
    let begin = |grant: &str, clears| json!({"op":"begin","key":"chat","grant":grant,"clears":clears,"content":{"text":"restore","attachments":[],"selection":{"provider":"x"}}});
    let grant = id();
    let attempt = ask(1, begin(&grant, 0));
    assert_eq!(attempt["yours"], true);
    assert_eq!(attempt["clears"], 1);
    assert_eq!(ask(1, begin(&grant, 0))["refused"], "spent");
    assert_eq!(ask(1, save(3, 0, "stale"))["stale"], true);
    assert_eq!(ask(2, read.clone())["attempts"]["chat"]["sending"], false);
    assert_eq!(
        ask(
            1,
            json!({"op":"finish","grant":grant,"outcome":{"kind":"done"}})
        )["refused"],
        "notSender"
    );
    let claim = id();
    let claim_cmd = json!({"op":"claim","grant":claim,"attemptId":attempt["attempt"]["attemptId"],"key":"chat"});
    assert_eq!(ask(2, claim_cmd.clone())["yours"], true);
    let mut forget = json!({"op":"forget","attemptId":attempt["attempt"]["attemptId"],"key":"chat","to":"draft"});
    assert_eq!(ask(2, forget.clone())["refused"], "sending");
    assert_eq!(
        ask(
            2,
            json!({"op":"finish","grant":claim,"outcome":{"kind":"uncertain"}})
        )["ok"],
        true
    );
    assert_eq!(ask(2, claim_cmd)["refused"], "spent");
    let restored = ask(2, forget.clone());
    assert_eq!(restored["draft"]["text"], "restore");
    assert_eq!(restored["clears"], 2);
    let attempt2 = ask(2, begin(&id(), 2));
    a.gone(2);
    assert_eq!(ask(2, read.clone())["reason"], "notHolder");
    assert_eq!(ask(3, read.clone())["attempts"]["chat"]["sending"], false);
    forget["attemptId"] = attempt2["attempt"]["attemptId"].clone();
    forget["to"] = json!("nothing");
    assert_eq!(ask(3, save(1, 3, "keep")), json!({}));
    assert!(ask(3, forget)["n"].is_number());
    assert_eq!(ask(3, read.clone())["drafts"]["chat"]["text"], "keep");
    let grant3 = id();
    assert_eq!(ask(3, begin(&grant3, 3))["yours"], true);
    assert_eq!(
        ask(
            3,
            json!({"op":"finish","grant":grant3,"outcome":{"kind":"done"}})
        )["ok"],
        true
    );
    assert_eq!(ask(3, read)["attempts"], json!({}));
}

#[test]
fn size_limits_and_oldest_draft_kept_aside() {
    let dir = tempfile::tempdir().unwrap();
    let mut disk = Disk::new(location(dir.path()), "local");
    disk.load(&no_electron).unwrap();
    let mut state = State::new(disk);
    let apply = |s: &mut State, c| s.apply(1, &c, notify()).unwrap();
    apply(&mut state, json!({"op":"load"}));
    for n in 0..LIMIT {
        let k = format!("c{n}");
        state
            .records
            .drafts
            .insert(k.clone(), json!({"text":"keep"}));
        state.records.saved.insert(k.clone(), n as u64);
        state.records.attempts.insert(k, json!({"sent":false}));
    }
    let big = "m".repeat(ENTRY_BYTES);
    let begin = |text: &str| json!({"op":"begin","key":"new","clears":0,"grant":id(),"content":{"text":text}});
    assert_eq!(apply(&mut state, begin(&big))["refused"], "tooLong");
    assert_eq!(apply(&mut state, begin("m"))["refused"], "full");
    let save = |seq, text: &str| json!({"op":"save","key":"new","clears":0,"seq":seq,"draft":{"text":text}});
    assert_eq!(apply(&mut state, save(1, &big))["tooLong"], true);
    state.records.attempts.remove("c2");
    assert_eq!(apply(&mut state, save(2, "m"))["setAside"], 1);
    assert_eq!(state.records.aside[0]["chat"], "c2");
    assert_eq!(state.records.drafts.len(), LIMIT);
}

#[test]
fn queued_write_deadline_fences_the_late_call_and_all_future_writes() {
    let dir = tempfile::tempdir().unwrap();
    let a = Arbiter::start(
        location(dir.path()),
        "local",
        Box::new(no_electron),
        Duration::from_millis(100),
    );
    // Hold the worker immediately after the first read. The deadline includes
    // this queue wait, before the queued save enters the disk writer.
    let (entered, waiting) = mpsc::channel();
    let gate = Arc::new(std::sync::Barrier::new(2));
    std::thread::scope(|scope| {
        let barrier = gate.clone();
        let listener: Notify = Arc::new(move |v| {
            if v["state"] == "open" {
                entered.send(()).unwrap();
                barrier.wait();
            }
        });
        scope.spawn(|| a.request(1, json!({"op":"load"}), listener).unwrap());
        waiting.recv_timeout(Duration::from_secs(5)).unwrap();
        let save =
            json!({"op":"save","key":"new","clears":0,"seq":1,"draft":{"text":"never written"}});
        let answer = a.request(1, save, notify()).unwrap();
        gate.wait();
        assert_eq!(answer["failed"], true);
    });
    let load = a.request(1, json!({"op":"load"}), notify()).unwrap();
    assert_eq!(load["reason"], "writeLate");
    assert!(!dir.path().join("bozze-native-v1.enc").exists());
}

#[test]
fn second_reader_receives_changes_and_gone_revokes_sender() {
    let dir = tempfile::tempdir().unwrap();
    let a = Arbiter::new(location(dir.path()), "paired-pin", Box::new(no_electron));
    let (changes, rx) = mpsc::channel();
    let listener: Notify = Arc::new(move |v| changes.send(v).unwrap());
    assert_eq!(
        a.request(8, json!({"op":"read"}), listener).unwrap()["state"],
        "reading"
    );
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap()["state"],
        "open"
    );
    a.request(7, json!({"op":"load"}), notify()).unwrap();
    let grant = id();
    a.request(
        7,
        json!({"op":"begin","key":"c","content":{"text":"held"},"grant":grant,"clears":0}),
        notify(),
    )
    .unwrap();
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap()["attempts"]["c"]["sender"],
        grant
    );
    a.gone(7);
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(5)).unwrap()["attempts"]["c"]["sending"],
        false
    );
}

#[test]
fn mirror_and_in_window_stores_are_independent() {
    let dir = tempfile::tempdir().unwrap();
    let mut loc = location(dir.path());
    loc.mirror = true;
    let mirror = Arbiter::new(loc, "pin", Box::new(no_electron));
    mirror.request(1, json!({"op":"load"}), notify()).unwrap();
    mirror
        .request(
            1,
            json!({"op":"save","key":"chat","seq":1,"clears":0,"draft":{"text":"mirror"}}),
            notify(),
        )
        .unwrap();
    let local = Arbiter::new(location(dir.path()), "pin", Box::new(no_electron));
    let loaded = local.request(1, json!({"op":"load"}), notify()).unwrap();
    assert_eq!(loaded["drafts"], json!({}));
    assert!(dir.path().join("finestra-bozze-native-v1.enc").exists());
}

#[test]
fn without_a_seal_the_legacy_archive_stays_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("bozze.json");
    fs::write(&file, b"encrypted legacy fixture").unwrap();
    let mut loc = location(dir.path());
    loc.road = Road::None;
    let a = Arbiter::new(loc, "local", Box::new(no_electron));
    let unavailable = a.request(1, json!({"op":"load"}), notify()).unwrap();
    assert_eq!(unavailable["reason"], "noSecureStore");
    assert_eq!(unavailable["resettable"], false);
    assert_eq!(fs::read(&file).unwrap(), b"encrypted legacy fixture");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn fresh_incarnation_restores_durable_attempt_with_no_sender_and_fresh_clear_fences() {
    let dir = tempfile::tempdir().unwrap();
    let start = || Arbiter::new(location(dir.path()), "local", Box::new(no_electron));
    let old = start();
    old.request(1, json!({"op":"load"}), notify()).unwrap();
    let held = old
        .request(
            1,
            json!({"op":"begin","key":"new","grant":id(),"clears":0,"content":{"text":"hello"}}),
            notify(),
        )
        .unwrap();
    assert_eq!(held["clears"], 1);
    old.shutdown();
    let fresh = start()
        .request(1, json!({"op":"load","key":"new"}), notify())
        .unwrap();
    assert_eq!(fresh["clears"]["new"], 0);
    assert_eq!(fresh["attempts"]["new"]["sending"], false);
    assert_eq!(fresh["attempts"]["new"]["attempt"], held["attempt"]);
}

/// Wave 8 bug 2 at the store: a send that comes before the keystroke's save raises the clear
/// number, so that save is `stale` (not `superseded`) and writes nothing; in order, the save is
/// written and the send takes it. Only the order of arrival differs.
#[test]
fn a_save_and_its_send_in_either_order() {
    let dir = tempfile::tempdir().unwrap();
    let a = Arbiter::new(location(dir.path()), "local", Box::new(no_electron));
    let ask = |c| a.request(1, c, notify()).unwrap();
    let all = json!({"op":"load"});
    ask(all.clone());
    let save = |key: &str, seq, clears| json!({"op":"save","key":key,"seq":seq,"clears":clears,"draft":{"text":"ciao"}});
    let begin = |key: &str, clears| json!({"op":"begin","key":key,"grant":id(),"clears":clears,"content":{"text":"ciao"}});
    assert_eq!(ask(save("one", 1, 0)), json!({}));
    assert_eq!(ask(begin("one", 0))["yours"], true);
    assert!(ask(all.clone())["drafts"].get("one").is_none(), "the send took it");
    assert_eq!(ask(begin("two", 0))["clears"], 1);
    let late = ask(save("two", 2, 0));
    assert_eq!(late["stale"], true);
    assert!(late.get("superseded").is_none());
    assert!(ask(all)["drafts"].get("two").is_none(), "a stale save writes nothing");
}
