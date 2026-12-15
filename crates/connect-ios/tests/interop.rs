use cadrega_connect_ios::ffi::*;
use serde_json::{json, Value};
use std::{
    ffi::{c_char, CStr, CString},
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

fn result(p: *mut c_char) -> Value {
    unsafe {
        let value: Value = serde_json::from_slice(CStr::from_ptr(p).to_bytes()).unwrap();
        cadrega_connect_free_string(p);
        assert!(value.get("ok").is_some(), "{value}");
        value["ok"].clone()
    }
}
fn c(s: &str) -> CString {
    CString::new(s).unwrap()
}
struct Host(Child);
impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn wait(mut read: impl FnMut() -> Value, expected: &str) -> Value {
    let until = Instant::now() + Duration::from_secs(12);
    loop {
        let v = read();
        if v["state"] == expected {
            return v;
        }
        assert!(
            v["state"] != "failed" && Instant::now() < until,
            "State {}, expected {expected}. Error {}",
            v["state"],
            v["error"]
                .as_str()
                .or(v["last_error"].as_str())
                .unwrap_or("none")
        );
        thread::sleep(Duration::from_millis(20));
    }
}
#[test]
fn node_host_and_relay() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    std::fs::create_dir_all(root.join("target")).unwrap();
    let dir = tempfile::Builder::new()
        .prefix("interop-")
        .tempdir_in(root.join("target"))
        .unwrap();
    let bundle = dir.path().join("host.mjs");
    let esbuild = [
        "../../node_modules/.bin/esbuild",
        "node_modules/.bin/esbuild",
    ]
    .iter()
    .map(|p| root.join(p))
    .find(|p| p.is_file())
    .expect("Install the repository's Node dependencies first");
    let build = Command::new(esbuild)
        .arg(root.join("tests/node-host.ts"))
        .args([
            "--bundle",
            "--platform=node",
            "--format=esm",
            "--packages=external",
        ])
        .arg(format!("--outfile={}", bundle.display()))
        .status()
        .expect("Install the repository's Node dependencies first");
    assert!(build.success());
    let data = tempfile::tempdir().unwrap();
    let mut node = Host(
        Command::new("node")
            .arg(bundle)
            .arg(data.path())
            .env("CADREGA_HOME", data.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut lines = BufReader::new(node.0.stdout.take().unwrap()).lines();
    let mut read = || -> Value {
        let line = lines.next().expect("Node fixture stopped").unwrap();
        serde_json::from_str(&line).unwrap()
    };
    let offer = read();
    let seed = [7; 32];
    result(unsafe { cadrega_connect_init(seed.as_ptr(), 32) });
    let handle = result(unsafe {
        cadrega_connect_pair_start(
            c(offer["code"].as_str().unwrap()).as_ptr(),
            c(offer["relay"].as_str().unwrap()).as_ptr(),
            c("iPhone").as_ptr(),
        )
    })
    .as_u64()
    .unwrap();
    let words = wait(
        || result(cadrega_connect_pair_status(handle)),
        "words_ready",
    );
    assert_eq!(read()["words"], words["words"]);
    result(cadrega_connect_pair_confirm(handle, true));
    let config = wait(|| result(cadrega_connect_pair_status(handle)), "saving")["computer"].clone();
    assert_eq!(config["fingerprint"], offer["pin"]);
    result(cadrega_connect_pair_saved(handle, true));
    wait(|| result(cadrega_connect_pair_status(handle)), "completed");
    result(cadrega_connect_pair_release(handle));
    let fixture = read();
    assert_eq!(fixture["ready"], true);
    let stdin = node.0.stdin.as_mut().unwrap();
    let dev = json!({"name":"Local Core","id":"dev","direct_http_url":fixture["core"],"bearer_token":fixture["token"]});
    for (cfg, expected) in [(&config, "relay"), (&dev, "direct")] {
        let added =
            result(unsafe { cadrega_connect_bridge_add_computer(c(&cfg.to_string()).as_ptr()) });
        let status = wait(
            || result(cadrega_connect_bridge_status_json())[0].clone(),
            "connected",
        );
        assert_eq!(status["road"], expected);
        if expected == "relay" {
            let id = c(added["id"].as_str().unwrap());
            let port = result(unsafe { cadrega_connect_bridge_open_screen_tunnel(id.as_ptr()) })
                .as_u64()
                .unwrap() as u16;
            let mut viewer = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            viewer
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut greeting = [0; 12];
            viewer.read_exact(&mut greeting).unwrap();
            assert_eq!(&greeting, b"RFB 003.008\n");
            viewer.write_all(&greeting).unwrap();
            let mut echo = [0; 12];
            viewer.read_exact(&mut echo).unwrap();
            assert_eq!(echo, greeting);
            result(unsafe { cadrega_connect_bridge_close_screen_tunnel(id.as_ptr()) });
        }
        writeln!(
            stdin,
            "{}",
            json!({"status":status,"direct":expected=="direct"})
        )
        .unwrap();
        assert_eq!(read()["passed"], true);
        if expected == "relay" {
            writeln!(stdin, "{}", json!({"cut":true})).unwrap();
            assert_eq!(read()["done"], true);
            wait(
                || result(cadrega_connect_bridge_status_json())[0].clone(),
                "reconnecting",
            );
            let reconnected = wait(
                || result(cadrega_connect_bridge_status_json())[0].clone(),
                "connected",
            );
            assert_eq!(reconnected["local_base_url"], status["local_base_url"]);
            writeln!(stdin, "{}", json!({"revoke":true})).unwrap();
            assert_eq!(read()["done"], true);
            wait(
                || result(cadrega_connect_bridge_status_json())[0].clone(),
                "revoked",
            );
        }
        result(unsafe {
            cadrega_connect_bridge_remove_computer(c(added["id"].as_str().unwrap()).as_ptr())
        });
    }
    let mut wrong = config;
    wrong["fingerprint"] = json!("Mkvi3qi8REYbAjPlH6SJAu1rHMZx53Oa8lUeC_5o9U4");
    wrong["direct_addr"] = json!(format!("127.0.0.1:{}", fixture["port"]));
    result(unsafe { cadrega_connect_bridge_add_computer(c(&wrong.to_string()).as_ptr()) });
    wait(
        || result(cadrega_connect_bridge_status_json())[0].clone(),
        "pin_mismatch",
    );
    result(unsafe {
        cadrega_connect_bridge_remove_computer(c(wrong["fingerprint"].as_str().unwrap()).as_ptr())
    });
    writeln!(stdin, "{}", json!({"quit":true})).unwrap();
    assert!(node.0.wait().unwrap().success());
}
