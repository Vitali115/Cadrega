use crate::{
    bridge::Computer,
    identity::{self, Identity},
    pair::{self, Pair},
    session::Config,
};
use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    ffi::{c_char, CStr, CString},
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, LazyLock, Mutex, OnceLock,
    },
};
use tokio::runtime::Runtime;

static RT: LazyLock<Runtime> = LazyLock::new(|| {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("Tokio runtime")
});
static ID: OnceLock<Arc<Identity>> = OnceLock::new();
static PAIRS: LazyLock<Mutex<BTreeMap<u64, Pair>>> = LazyLock::new(Default::default);
static COMPUTERS: LazyLock<Mutex<BTreeMap<String, Arc<Computer>>>> =
    LazyLock::new(Default::default);
static NEXT: AtomicU64 = AtomicU64::new(1);

fn output(f: impl FnOnce() -> Result<Value>) -> *mut c_char {
    let result = catch_unwind(AssertUnwindSafe(|| {
        let v = match f() {
            Ok(v) => json!({"ok":v}),
            Err(e) => json!({"error":e.to_string()}),
        };
        CString::new(v.to_string())
            .expect("JSON escapes NUL")
            .into_raw()
    }));
    result.unwrap_or_else(|_| {
        CString::new(r#"{"error":"Internal Connect error"}"#)
            .unwrap()
            .into_raw()
    })
}
unsafe fn string(p: *const c_char) -> Result<String> {
    ensure!(!p.is_null(), "Null input");
    Ok(CStr::from_ptr(p).to_str()?.to_owned())
}
fn identity() -> Result<Arc<Identity>> {
    ID.get()
        .cloned()
        .context("Initialize the Connect identity first")
}
unsafe fn computer(id: *const c_char) -> Result<Arc<Computer>> {
    COMPUTERS
        .lock()
        .unwrap()
        .get(&string(id)?)
        .cloned()
        .context("Unknown Computer")
}
fn pair_action(h: u64, work: impl FnOnce(&Pair) -> Result<Value>) -> Result<Value> {
    work(PAIRS.lock().unwrap().get(&h).context("Unknown pairing")?)
}
#[no_mangle]
pub extern "C" fn cadrega_connect_generate_seed() -> *mut c_char {
    output(|| Ok(json!(identity::encode(identity::random::<32>()?))))
}
#[no_mangle]
pub unsafe extern "C" fn cadrega_connect_init(seed: *const u8, len: usize) -> *mut c_char {
    output(|| {
        ensure!(len == 32 && !seed.is_null(), "Expected 32-byte seed");
        let incoming = Identity::new(std::slice::from_raw_parts(seed, len).try_into()?)?;
        let pin = incoming.fingerprint.clone();
        let id = ID.get_or_init(|| Arc::new(incoming));
        ensure!(
            id.fingerprint == pin,
            "A different identity is already active"
        );
        Ok(json!(pin))
    })
}
#[no_mangle]
pub unsafe extern "C" fn cadrega_connect_pair_start(
    code: *const c_char,
    relay: *const c_char,
    name: *const c_char,
) -> *mut c_char {
    output(|| {
        let _runtime = RT.enter();
        let p = pair::start(identity()?, &string(code)?, &string(relay)?, &string(name)?)?;
        let h = NEXT.fetch_add(1, Ordering::Relaxed);
        PAIRS.lock().unwrap().insert(h, p);
        Ok(json!(h))
    })
}
#[no_mangle]
pub extern "C" fn cadrega_connect_pair_status(h: u64) -> *mut c_char {
    output(|| pair_action(h, |p| Ok(p.state.borrow().clone())))
}
#[no_mangle]
pub extern "C" fn cadrega_connect_pair_confirm(h: u64, approved: bool) -> *mut c_char {
    output(|| {
        pair_action(h, |p| {
            p.decide("words_ready", approved)?;
            Ok(json!(true))
        })
    })
}
#[no_mangle]
pub extern "C" fn cadrega_connect_pair_saved(h: u64, kept: bool) -> *mut c_char {
    output(|| {
        pair_action(h, |p| {
            p.decide("saving", kept)?;
            Ok(json!(true))
        })
    })
}
#[no_mangle]
pub extern "C" fn cadrega_connect_pair_cancel(h: u64) -> *mut c_char {
    output(|| {
        pair_action(h, |p| {
            p.cancel.cancel();
            Ok(json!(true))
        })
    })
}
#[no_mangle]
pub extern "C" fn cadrega_connect_pair_release(h: u64) -> *mut c_char {
    output(|| Ok(json!(PAIRS.lock().unwrap().remove(&h).is_some())))
}
#[no_mangle]
pub unsafe extern "C" fn cadrega_connect_bridge_add_computer(cfg: *const c_char) -> *mut c_char {
    output(|| {
        let cfg: Config = serde_json::from_str(&string(cfg)?)?;
        let mut registry = COMPUTERS.lock().unwrap();
        let c = RT.block_on(Computer::open(cfg, identity()?))?;
        if registry.contains_key(&c.id) {
            c.cancel.cancel();
            return Err(anyhow!("Computer already added"));
        }
        let status = c.status();
        registry.insert(c.id.clone(), c);
        Ok(status)
    })
}
#[no_mangle]
pub extern "C" fn cadrega_connect_bridge_status_json() -> *mut c_char {
    output(|| {
        Ok(json!(COMPUTERS
            .lock()
            .unwrap()
            .values()
            .map(|c| c.status())
            .collect::<Vec<_>>()))
    })
}
#[no_mangle]
pub unsafe extern "C" fn cadrega_connect_bridge_remove_computer(id: *const c_char) -> *mut c_char {
    output(|| {
        if let Some(c) = COMPUTERS.lock().unwrap().remove(&string(id)?) {
            c.cancel.cancel();
        }
        Ok(json!(true))
    })
}
#[no_mangle]
pub unsafe extern "C" fn cadrega_connect_bridge_open_screen_tunnel(
    id: *const c_char,
) -> *mut c_char {
    output(|| Ok(json!(RT.block_on(computer(id)?.open_screen())?)))
}
#[no_mangle]
pub unsafe extern "C" fn cadrega_connect_bridge_close_screen_tunnel(
    id: *const c_char,
) -> *mut c_char {
    output(|| {
        RT.block_on(computer(id)?.close_screen());
        Ok(json!(true))
    })
}
#[no_mangle]
pub unsafe extern "C" fn cadrega_connect_free_string(p: *mut c_char) {
    let _ = catch_unwind(|| {
        if !p.is_null() {
            drop(CString::from_raw(p))
        }
    });
}
