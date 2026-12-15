//! The native Wallet of this Mac's core. The core retains all Wallet policy and storage.
use base64::{Engine, engine::general_purpose::STANDARD};
use ring::{aead, rand::{SecureRandom, SystemRandom}};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixStream;
use std::sync::{Arc, Mutex, PoisonError, atomic::{AtomicBool, Ordering}};
use std::time::Duration;
use zeroize::Zeroizing;

const PREFIX: &str = "v2-native:";
const AAD: &[u8] = b"cadrega-wallet-v2";
const FRAME_LIMIT: usize = 2 * 1024 * 1024;
const FAILED: &str = "Secure store unavailable";

trait KeyStore {
    fn available(&self) -> bool;
    fn key(&self, create: bool) -> Result<[u8; 32], &'static str>;
}

struct SystemStore;

/// The Wallet key as the Keychain last gave it, for this process: the core unseals each of its
/// connections' secrets once (wallet/store.ts `secrets`), and refreshes and saves seal again, each
/// a request here; without this every one of them read the Keychain item, and a Keychain that asks
/// («Consenti») asked at each, from the first turn that reached a Wallet server on. A refusal or
/// an error is never kept, so a later request (after an unlock, or a «Consenti») still can
/// succeed; a blocked road never gets here (`operation` refuses first).
static WALLET_KEY: Mutex<Option<Zeroizing<[u8; 32]>>> = Mutex::new(None);

/// A store whose key, once read, is the process's (`WALLET_KEY`). Held while the Keychain is
/// asked: a second request waits for that answer instead of putting up a second prompt.
struct Remembered<'a, S: KeyStore> {
    store: &'a S,
    slot: &'a Mutex<Option<Zeroizing<[u8; 32]>>>,
}

impl<S: KeyStore> KeyStore for Remembered<'_, S> {
    fn available(&self) -> bool {
        self.store.available()
    }
    fn key(&self, create: bool) -> Result<[u8; 32], &'static str> {
        let mut kept = self.slot.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(key) = kept.as_ref() {
            return Ok(**key);
        }
        let key = self.store.key(create)?;
        *kept = Some(Zeroizing::new(key));
        Ok(key)
    }
}

#[cfg(target_os = "macos")]
impl KeyStore for SystemStore {
    fn available(&self) -> bool {
        // Obtain the default keychain reference; never read a password or request an unlock here.
        security_framework::os::macos::keychain::SecKeychain::default().is_ok()
    }
    fn key(&self, create: bool) -> Result<[u8; 32], &'static str> {
        use security_framework::os::macos::keychain::SecKeychain;
        const SERVICE: &str = "it.cadrega.shell.wallet";
        const ACCOUNT: &str = "aes-256-gcm-v2";
        let chain = SecKeychain::default().map_err(|_| FAILED)?;
        let read = || chain.find_generic_password(SERVICE, ACCOUNT);
        match read() {
            Ok((key, _)) => key.as_ref().try_into().map_err(|_| FAILED),
            Err(error) if create && error.code() == -25300 => {
                let mut key = [0; 32];
                SystemRandom::new().fill(&mut key).map_err(|_| FAILED)?;
                // Add only: another shell may have created the key in the meantime.
                match chain.add_generic_password(SERVICE, ACCOUNT, &key) {
                    Ok(_) => Ok(key),
                    Err(error) if error.code() == -25299 => read().map_err(|_| FAILED)?.0.as_ref().try_into().map_err(|_| FAILED),
                    Err(_) => Err(FAILED),
                }
            }
            Err(_) => Err(FAILED),
        }
    }
}

#[cfg(not(target_os = "macos"))]
impl KeyStore for SystemStore {
    fn available(&self) -> bool { false }
    fn key(&self, _: bool) -> Result<[u8; 32], &'static str> { Err(FAILED) }
}

fn sign_in(value: &str) -> Result<url::Url, &'static str> {
    let url = url::Url::parse(value).map_err(|_| "Invalid sign-in address")?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if url.scheme() == "https" || (url.scheme() == "http" && local) { Ok(url) }
    else { Err("Invalid sign-in address") }
}

fn operation(op: &str, value: Option<&str>, blocked: bool, store: &impl KeyStore) -> Result<Value, &'static str> {
    if op == "open" {
        let url = sign_in(value.ok_or("Invalid sign-in address")?)?;
        if crate::shield::enabled() { crate::shield::fail("refused system handoff (open URL)") }
        if crate::collaudo::background() { return Ok(Value::Null) }
        #[cfg(target_os = "macos")]
        if std::process::Command::new("/usr/bin/open").args(["--", url.as_str()])
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
            .status().is_ok_and(|s| s.success()) { return Ok(Value::Null) }
        return Err("Cannot open sign-in address")
    }
    if op == "available" { return Ok(json!(!blocked && store.available())) }
    if blocked { return Err(FAILED) }
    let value = value.ok_or(FAILED)?;
    let cipher = |create| {
        let key = store.key(create)?;
        Ok::<_, &'static str>(aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &key).map_err(|_| FAILED)?))
    };
    let aad = aead::Aad::from(AAD);
    match op {
        "seal" => {
            // Reserve room in an unseal request for base64 expansion and protocol overhead.
            if value.len() > FRAME_LIMIT / 2 { return Err("Secret exceeds size limit") }
            let mut iv = [0; 12];
            SystemRandom::new().fill(&mut iv).map_err(|_| FAILED)?;
            let mut bytes = value.as_bytes().to_vec();
            cipher(true)?.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(iv), aad, &mut bytes).map_err(|_| FAILED)?;
            Ok(json!(format!("{PREFIX}{}", STANDARD.encode([iv.as_slice(), &bytes].concat()))))
        }
        "unseal" => {
            let mut bytes = STANDARD.decode(value.strip_prefix(PREFIX).ok_or(FAILED)?).map_err(|_| FAILED)?;
            if bytes.len() < 12 + aead::AES_256_GCM.tag_len() { return Err(FAILED) }
            let (iv, body) = bytes.split_at_mut(12);
            let nonce = aead::Nonce::try_assume_unique_for_key(iv).map_err(|_| FAILED)?;
            let plain = cipher(false)?.open_in_place(nonce, aad, body).map_err(|_| FAILED)?;
            Ok(json!(std::str::from_utf8(plain).map_err(|_| FAILED)?))
        }
        _ => Err("Unknown wallet operation")
    }
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Frame {
    #[serde(rename = "wallet.request")]
    Request { id: String, operation: String, value: Option<String> },
    #[serde(rename = "link.wallet.replaced")]
    Replaced,
}

fn session(mut stream: UnixStream, token: &str, blocked: bool, stop: &AtomicBool) -> std::io::Result<bool> {
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    writeln!(stream, "{}", json!({"type":"link.wallet","token":token}))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = Vec::new();
    while !stop.load(Ordering::Acquire) {
        line.clear();
        let size = match (&mut reader).take(FRAME_LIMIT as u64 + 1).read_until(b'\n', &mut line) {
            Ok(n) => n,
            Err(e) if line.is_empty() && matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => continue,
            Err(e) => return Err(e),
        };
        if size == 0 || size > FRAME_LIMIT || line.last() != Some(&b'\n') { break }
        let (id, name, value) = match serde_json::from_slice::<Frame>(&line) {
            Ok(Frame::Replaced) => return Ok(false),
            Ok(Frame::Request { id, operation, value }) => (id, operation, value),
            Err(_) => break,
        };
        if id.len() != 36 || uuid::Uuid::parse_str(&id).is_err() { break }
        let mut reply = json!({"type":"wallet.reply","id":id});
        match operation(&name, value.as_deref(), blocked, &Remembered { store: &SystemStore, slot: &WALLET_KEY }) {
            Ok(result) => reply["result"] = result,
            Err(error) => reply["error"] = json!(error),
        }
        writeln!(stream, "{reply}")?;
    }
    Ok(true)
}

pub(crate) fn attach(link: crate::core::Link, pid: u32, stop: Arc<AtomicBool>, road: crate::platform::keychain::Road) {
    let blocked = road != crate::platform::keychain::Road::Keychain;
    std::thread::spawn(move || {
        while !stop.load(Ordering::Acquire) {
            let Ok(socket) = UnixStream::connect(&link.path) else { break };
            // A stale or replaced socket must never receive a credential or invoke this Mac's Wallet.
            if crate::helper::peer_pid(&socket) != Some(pid) { break }
            if matches!(session(socket, &link.token, blocked, &stop), Ok(false)) { break }
            std::thread::sleep(Duration::from_millis(250));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Memory;
    impl KeyStore for Memory {
        fn available(&self) -> bool { true }
        fn key(&self, _: bool) -> Result<[u8; 32], &'static str> { Ok([1; 32]) }
    }
    #[test]
    fn native_round_trip_nonce_tamper_and_prefix() {
        let seal = || operation("seal", Some("test secret"), false, &Memory).unwrap().as_str().unwrap().to_owned();
        let sealed = seal();
        assert_ne!(sealed, seal());
        assert_eq!(operation("unseal", Some(&sealed), false, &Memory), Ok(json!("test secret")));
        let mut bytes = STANDARD.decode(sealed.strip_prefix(PREFIX).unwrap()).unwrap();
        bytes[12] ^= 1;
        assert!(operation("unseal", Some(&format!("{PREFIX}{}", STANDARD.encode(bytes))), false, &Memory).is_err());
        assert!(operation("unseal", Some("legacy"), false, &Memory).is_err());
    }
    #[test]
    fn blocked_never_queries_the_store() {
        struct Forbidden;
        impl KeyStore for Forbidden {
            fn available(&self) -> bool { panic!("real keychain access") }
            fn key(&self, _: bool) -> Result<[u8; 32], &'static str> { panic!("real keychain access") }
        }
        assert_eq!(operation("available", None, true, &Forbidden), Ok(json!(false)));
        for op in ["seal", "unseal"] { assert!(operation(op, Some("secret"), true, &Forbidden).is_err()); }
    }
    /// Wave 8 bug 1: the Keychain item is read once per process however many secrets the core
    /// seals and unseals; a refusal is not kept (the next request asks again); nothing missing
    /// is created by an unseal.
    #[test]
    fn the_wallet_key_is_read_once_and_a_refusal_is_never_kept() {
        use std::cell::{Cell, RefCell};
        struct Keychain { reads: Cell<u32>, answers: RefCell<Vec<Result<[u8; 32], &'static str>>>, created: Cell<bool> }
        impl KeyStore for Keychain {
            fn available(&self) -> bool { true }
            fn key(&self, create: bool) -> Result<[u8; 32], &'static str> {
                self.reads.set(self.reads.get() + 1);
                self.created.set(self.created.get() || create);
                self.answers.borrow_mut().remove(0)
            }
        }
        let keychain = Keychain { reads: Cell::new(0), answers: RefCell::new(vec![Err(FAILED), Err(FAILED), Ok([9; 32])]), created: Cell::new(false) };
        let slot = Mutex::new(None);
        let store = Remembered { store: &keychain, slot: &slot };
        // No key yet: an unseal reads without creating, and its refusal is not kept.
        assert!(operation("unseal", Some("v2-native:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), false, &store).is_err());
        assert!(!keychain.created.get());
        assert!(operation("seal", Some("primo"), false, &store).is_err(), "refused once");
        let sealed = operation("seal", Some("primo"), false, &store).unwrap();
        assert_eq!(keychain.reads.get(), 3);
        for _ in 0..5 {
            assert_eq!(operation("unseal", sealed.as_str(), false, &store), Ok(json!("primo")));
            operation("seal", Some("altro"), false, &store).unwrap();
        }
        assert_eq!(keychain.reads.get(), 3, "read once, then the process's");
        // The same ciphertext opens with a plain read of the same key: nothing changes on disk.
        assert_eq!(operation("unseal", sealed.as_str(), false, &Memory9), Ok(json!("primo")));
        // A blocked road never uses the kept key.
        assert!(slot.lock().unwrap().is_some());
        struct Forbidden;
        impl KeyStore for Forbidden {
            fn available(&self) -> bool { panic!("real keychain access") }
            fn key(&self, _: bool) -> Result<[u8; 32], &'static str> { panic!("real keychain access") }
        }
        let kept = Remembered { store: &Forbidden, slot: &slot };
        assert_eq!(operation("available", None, true, &kept), Ok(json!(false)));
        for op in ["seal", "unseal"] { assert!(operation(op, sealed.as_str(), true, &kept).is_err()); }
        struct Memory9;
        impl KeyStore for Memory9 {
            fn available(&self) -> bool { true }
            fn key(&self, _: bool) -> Result<[u8; 32], &'static str> { Ok([9; 32]) }
        }
    }
    #[test]
    fn wire_handshake_blocked_status_and_invalid_request_id() {
        let (client, mut core) = UnixStream::pair().unwrap();
        core.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        let worker = std::thread::spawn(move || session(client, "test token", true, &AtomicBool::new(false)));
        let mut lines = BufReader::new(core.try_clone().unwrap()).lines();
        let hello: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
        assert_eq!(hello, json!({"type":"link.wallet","token":"test token"}));
        let id = uuid::Uuid::new_v4().to_string();
        writeln!(core, "{}", json!({"type":"wallet.request","operation":"available","id":id})).unwrap();
        let answer: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
        assert_eq!(answer, json!({"type":"wallet.reply","id":id,"result":false}));
        writeln!(core, "{}", json!({"type":"wallet.request","operation":"seal","id":"bad","value":"private"})).unwrap();
        assert!(lines.next().is_none());
        worker.join().unwrap().unwrap();
    }
    #[test]
    fn only_https_and_local_http_sign_in() {
        for url in ["https://example.test/a?x=1&y=2", "http://localhost:10", "http://[::1]:3", "http://127.0.0.1"] { assert!(sign_in(url).is_ok()); }
        for url in ["http://localhost.attacker.test", "file:///etc/hosts", "javascript:test()", "data:text/html,test", "-a"] { assert!(sign_in(url).is_err()); }
    }
}
