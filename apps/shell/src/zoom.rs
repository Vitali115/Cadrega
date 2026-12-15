//! The app's zoom (docs/shell.md, "Zoom"). The person zooms the app with ⌘+ and ⌘−, and
//! Chromium keeps that zoom for the core's host (127.0.0.1) in the profile, where every page
//! of the app takes it. The native chrome is drawn at the same zoom (GPUI's `set_zoom`,
//! vendor/CADREGA.md), so pages and chrome meet as they did in one page.
//!
//! The shell reads the level where Chromium keeps it, before its window draws: the profile's
//! `Preferences`, `partition.per_host_zoom_levels.<partition>.127.0.0.1`, where Electron names
//! the default partition by the hash libc++'s `std::hash<std::string>` gives its path (the
//! data folder, as the helper sets `userData`). Changes go to the helper's pages
//! (`surface.zoom`), and Chromium keeps them there for the next launch.
use std::path::Path;

/// The host the core's pages are served from: Chromium keeps one zoom for it, whatever the port.
const HOST: &str = "127.0.0.1";

/// Electron's zoom steps (its View menu's roles): half a level, a level being a factor of 1.2,
/// between Chromium's limits of a quarter and five times.
pub const STEP: f32 = 0.5;
const MIN_LEVEL: f32 = -7.5;
const MAX_LEVEL: f32 = 8.5;

/// A zoom level as the factor pages are drawn at: 1.2 to the level, as Chromium has it.
pub fn factor(level: f32) -> f32 {
    1.2f32.powf(level)
}

pub fn clamp(level: f32) -> f32 {
    level.clamp(MIN_LEVEL, MAX_LEVEL)
}

/// The level Chromium keeps for the app's pages in the profile at `data`, or 0.
/// `CADREGA_ZOOM=<level>` gives another, for the checks (the fixture has no profile).
pub fn level(data: Option<&Path>) -> f32 {
    if let Some(level) = std::env::var("CADREGA_ZOOM").ok().and_then(|l| l.parse::<f32>().ok()) {
        return clamp(level);
    }
    let Some(data) = data else { return 0. };
    let Ok(text) = std::fs::read_to_string(data.join("Preferences")) else { return 0. };
    let Ok(prefs) = serde_json::from_str::<serde_json::Value>(&text) else { return 0. };
    let key = partition_key(&data.to_string_lossy()).to_string();
    let levels = &prefs["partition"]["per_host_zoom_levels"][&key];
    let level = levels[HOST].as_f64().or_else(|| prefs["partition"]["default_zoom_level"][&key].as_f64()).unwrap_or(0.);
    clamp(level as f32)
}

/// libc++'s `std::hash<std::string>` on 64 bits: its CityHash64 (`__murmur2_or_cityhash`),
/// which Electron's zoom store names a partition by (`ZoomLevelDelegate`).
pub fn partition_key(path: &str) -> u64 {
    let s = path.as_bytes();
    let len = s.len();
    let n = len as u64;
    const K0: u64 = 0xc3a5c85c97cb3127;
    const K1: u64 = 0xb492b66fbe98f273;
    const K2: u64 = 0x9ae16a3b2f90404f;
    const K3: u64 = 0xc949d7c7509e6557;
    let w64 = |i: usize| u64::from_le_bytes(s[i..i + 8].try_into().unwrap());
    let w32 = |i: usize| u32::from_le_bytes(s[i..i + 4].try_into().unwrap());
    let rot = |v: u64, k: u32| if k == 0 { v } else { v.rotate_right(k) };
    let mix = |v: u64| v ^ (v >> 47);
    let len16 = |u: u64, v: u64| {
        const M: u64 = 0x9ddfea08eb382d69;
        let mut a = (u ^ v).wrapping_mul(M);
        a ^= a >> 47;
        let mut b = (v ^ a).wrapping_mul(M);
        b ^= b >> 47;
        b.wrapping_mul(M)
    };
    let weak = |w: u64, x: u64, y: u64, z: u64, a: u64, b: u64| {
        let a = a.wrapping_add(w);
        let mut b = rot(b.wrapping_add(a).wrapping_add(z), 21);
        let c = a;
        let a = a.wrapping_add(x).wrapping_add(y);
        b = b.wrapping_add(rot(a, 44));
        (a.wrapping_add(z), b.wrapping_add(c))
    };
    let weak_at = |i: usize, a: u64, b: u64| weak(w64(i), w64(i + 8), w64(i + 16), w64(i + 24), a, b);
    if len <= 16 {
        if len > 8 {
            let (a, b) = (w64(0), w64(len - 8));
            return len16(a, rot(b.wrapping_add(n), len as u32)) ^ b;
        }
        if len >= 4 {
            // The shift stays in 32 bits, as libc++ without its ABI fix has it.
            return len16(n.wrapping_add((w32(0) << 3) as u64), w32(len - 4) as u64);
        }
        if len > 0 {
            let y = s[0] as u32 + ((s[len >> 1] as u32) << 8);
            let z = len as u32 + ((s[len - 1] as u32) << 2);
            return mix((y as u64).wrapping_mul(K2) ^ (z as u64).wrapping_mul(K3)).wrapping_mul(K2);
        }
        return K2;
    }
    if len <= 32 {
        let a = w64(0).wrapping_mul(K1);
        let b = w64(8);
        let c = w64(len - 8).wrapping_mul(K2);
        let d = w64(len - 16).wrapping_mul(K0);
        return len16(
            rot(a.wrapping_sub(b), 43).wrapping_add(rot(c, 30)).wrapping_add(d),
            a.wrapping_add(rot(b ^ K3, 20)).wrapping_sub(c).wrapping_add(n),
        );
    }
    if len <= 64 {
        let mut z = w64(24);
        let mut a = w64(0).wrapping_add(n.wrapping_add(w64(len - 16)).wrapping_mul(K0));
        let mut b = rot(a.wrapping_add(z), 52);
        let mut c = rot(a, 37);
        a = a.wrapping_add(w64(8));
        c = c.wrapping_add(rot(a, 7));
        a = a.wrapping_add(w64(16));
        let vf = a.wrapping_add(z);
        let vs = b.wrapping_add(rot(a, 31)).wrapping_add(c);
        a = w64(16).wrapping_add(w64(len - 32));
        z = z.wrapping_add(w64(len - 8));
        b = rot(a.wrapping_add(z), 52);
        c = rot(a, 37);
        a = a.wrapping_add(w64(len - 24));
        c = c.wrapping_add(rot(a, 7));
        a = a.wrapping_add(w64(len - 16));
        let wf = a.wrapping_add(z);
        let ws = b.wrapping_add(rot(a, 31)).wrapping_add(c);
        let r = mix(vf.wrapping_add(ws).wrapping_mul(K2).wrapping_add(wf.wrapping_add(vs).wrapping_mul(K0)));
        return mix(r.wrapping_mul(K0).wrapping_add(vs)).wrapping_mul(K2);
    }
    let mut x = w64(len - 40);
    let mut y = w64(len - 16).wrapping_add(w64(len - 56));
    let mut z = len16(w64(len - 48).wrapping_add(n), w64(len - 24));
    let mut v = weak_at(len - 64, n, z);
    let mut w = weak_at(len - 32, y.wrapping_add(K1), x);
    x = x.wrapping_mul(K1).wrapping_add(w64(0));
    let (mut at, mut left) = (0, (len - 1) & !63);
    loop {
        x = rot(x.wrapping_add(y).wrapping_add(v.0).wrapping_add(w64(at + 8)), 37).wrapping_mul(K1);
        y = rot(y.wrapping_add(v.1).wrapping_add(w64(at + 48)), 42).wrapping_mul(K1);
        x ^= w.1;
        y = y.wrapping_add(v.0).wrapping_add(w64(at + 40));
        z = rot(z.wrapping_add(w.0), 33).wrapping_mul(K1);
        v = weak_at(at, v.1.wrapping_mul(K1), x.wrapping_add(w.0));
        w = weak_at(at + 32, z.wrapping_add(w.1), y.wrapping_add(w64(at + 16)));
        std::mem::swap(&mut z, &mut x);
        at += 64;
        left -= 64;
        if left == 0 {
            break;
        }
    }
    len16(len16(v.0, w.0).wrapping_add(mix(y).wrapping_mul(K1)).wrapping_add(z), len16(v.1, w.1).wrapping_add(x))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What libc++'s `std::hash<std::string>` answers (clang++, macOS), one path of each length class.
    #[test]
    fn keys_are_libcxx_hashes() {
        for (path, key) in [
            ("", 11160318154034397263u64),
            ("/", 14121821013549660620),
            ("/a", 13237276025655686461),
            ("/Users", 3676500327160057749),
            ("/Users/alice", 6471478118597291044),
            ("/tmp/scene/data", 7428421317734761811),
            ("/tmp/fid-zoomtest/a", 18339400860310027786),
            ("/Users/demo/Documents/Cadrega-3/.cadrega", 3908455626480408211),
            ("/Users/demo/Library/Application Support/Cadrega 3", 14246326931644201598),
            ("/Users/alice/Projects/cadrega.worktrees/zoom-check/.test-data/zoom/glass-sidebar-rail/shell-data", 3902579724535924427),
        ] {
            assert_eq!(partition_key(path), key, "{path:?}");
        }
    }

    #[test]
    fn the_level_is_read_for_the_profiles_own_partition() {
        let dir = std::env::temp_dir().join(format!("cadrega-zoom-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let key = partition_key(&dir.to_string_lossy());
        let prefs = serde_json::json!({ "partition": { "per_host_zoom_levels": { key.to_string(): { "127.0.0.1": 0.5, "example.com": 2 }, "1": { "127.0.0.1": 3 } } } });
        std::fs::write(dir.join("Preferences"), prefs.to_string()).unwrap();
        assert_eq!(level(Some(&dir)), 0.5);
        assert!((factor(0.5) - 1.0954).abs() < 1e-4);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(level(Some(&dir)), 0.);
    }
}
