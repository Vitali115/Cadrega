use std::path::Path;

// Keep the path itself out of distributed binaries. The launcher applies the same FNV-1a
// calculation to the canonical executable path's ancestor directories.
pub fn id(path: &Path) -> u64 {
    path.as_os_str().as_encoded_bytes().iter().fold(0xcbf29ce484222325, |hash, byte| {
        (hash ^ u64::from(*byte)).wrapping_mul(0x100000001b3)
    })
}
