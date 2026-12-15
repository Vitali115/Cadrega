//! Read capabilities, as `packages/contracts/src/read-capability.ts` makes them: a window on
//! another Computer reads a board's or widget's resource with a capability for that one resource
//! (its element, route, path parameters and selectors), signed with the window's token. The native
//! timeline reads its stills this way (GPT-6.2 Astra's F5); the bytes are the page's, byte for
//! byte (the tests share a vector with packages/connect/src/ingress.test.ts).

use sha2::{Digest, Sha256};

/// What a capability names: a board of a canvas, a widget's page, or a widget being written.
pub enum ReadElement<'a> {
    Board { canvas: &'a str, board: &'a str },
    Widget { sha256: &'a str },
    Stream { item: &'a str },
}

const FORMAT: &str = "r2";
const LABEL: &str = "cadrega-read-capability";

/// JavaScript's `encodeURIComponent`: all but `A–Z a–z 0–9 - _ . ! ~ * ' ( )` as UTF-8 `%XX`.
fn encode_uri_component(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

fn element_name(element: &ReadElement) -> String {
    let e = encode_uri_component;
    match element {
        ReadElement::Board { canvas, board } => format!("board:{}:{}", e(canvas), e(board)),
        ReadElement::Widget { sha256 } => format!("widget:{}", e(sha256)),
        ReadElement::Stream { item } => format!("stream:{}", e(item)),
    }
}

fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for i in 0..=chunk.len() {
            out.push(ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

fn hmac_sha256_hex(key: &[u8], message: &[u8]) -> String {
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(block.map(|b| b ^ 0x36));
    inner.update(message);
    let mut outer = Sha256::new();
    outer.update(block.map(|b| b ^ 0x5c));
    outer.update(inner.finalize());
    outer.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// A capability for one resource: `route` with its path `params` and its `selectors` (each a
/// name and the value as served; a route's every selector, as `describeResource` writes them).
pub fn read_capability(secret: &str, element: &ReadElement, route: &str, params: &[(&str, &str)], selectors: &[(&str, &str)]) -> String {
    let lines = |values: &[(&str, &str)], mark: &str| {
        let mut sorted: Vec<&(&str, &str)> = values.iter().collect();
        sorted.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
        sorted.iter().map(|(k, v)| format!("{mark}{k}={}", encode_uri_component(v))).collect::<Vec<_>>()
    };
    let name = element_name(element);
    let mut text = vec![LABEL.to_string(), FORMAT.to_string(), "GET".to_string(), name.clone(), route.to_string()];
    text.extend(lines(params, ""));
    text.extend(lines(selectors, "?"));
    format!("{FORMAT}.{}.{}", base64url(name.as_bytes()), hmac_sha256_hex(secret.as_bytes(), text.join("\n").as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    // The same vectors as packages/connect/src/ingress.test.ts («the shell's capabilities are the page's»).
    #[test]
    fn a_still_of_a_board_and_of_a_widget_signed_as_the_page_signs_them() {
        let secret = "f00d".repeat(16);
        let canvas = "0f8e2a3c-1b2d-4e5f-8a9b-0c1d2e3f4a5b";
        assert_eq!(
            read_capability(&secret, &ReadElement::Board { canvas, board: "Studio è.dc.html" }, "canvas.posters", &[("id", canvas), ("name", "abc-k.400x300.dark.jpg")], &[]),
            "r2.Ym9hcmQ6MGY4ZTJhM2MtMWIyZC00ZTVmLThhOWItMGMxZDJlM2Y0YTViOlN0dWRpbyUyMCVDMyVBOC5kYy5odG1s.4998519d7577f5e670a356657c34c964046a22ffbab285e1db5f3687959959bc"
        );
        let sha = "ab".repeat(32);
        assert_eq!(
            read_capability(&secret, &ReadElement::Widget { sha256: &sha }, "widgets.poster", &[("name", "abababababababababab-k.400x300.light.jpg")], &[]),
            "r2.d2lkZ2V0OmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWI.3fbecff3e4df7bfd188b8ffe226ba1b1197794cc135ff07b27797ca02997a47c"
        );
    }

    // GPT-6.2 Astra's fifth reading (review-tests/fifth-capability.controls.test.ts compiled this
    // signer beside the page's): the same 48 resources, six routes, both revisions, both bridges,
    // separators and escapes, from one file the page's test reads too
    // (packages/connect/src/fifth-capability.review.test.ts).
    #[test]
    fn the_shared_vectors_of_all_six_routes() {
        let vectors: serde_json::Value = serde_json::from_str(include_str!("../tests/capability-vectors.json")).unwrap();
        let pairs = |v: &serde_json::Value| -> Vec<(String, String)> { v.as_array().unwrap().iter().map(|p| (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())).collect() };
        let vectors = vectors.as_array().unwrap();
        assert_eq!(vectors.len(), 48);
        for v in vectors {
            let e = &v["element"];
            let s = |k: &str| e[k].as_str().unwrap();
            let element = match s("kind") {
                "board" => ReadElement::Board { canvas: s("canvas"), board: s("board") },
                "widget" => ReadElement::Widget { sha256: s("sha256") },
                _ => ReadElement::Stream { item: s("item") },
            };
            let (params, selectors) = (pairs(&v["params"]), pairs(&v["selectors"]));
            let params: Vec<(&str, &str)> = params.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
            let selectors: Vec<(&str, &str)> = selectors.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
            assert_eq!(read_capability(v["secret"].as_str().unwrap(), &element, v["route"].as_str().unwrap(), &params, &selectors), v["expected"].as_str().unwrap(), "{v}");
        }
    }

    #[test]
    fn encodes_as_javascript_does() {
        assert_eq!(encode_uri_component("a b/è?&=!~*'()-_.z"), "a%20b%2F%C3%A8%3F%26%3D!~*'()-_.z");
        assert_eq!(base64url(b"board:x"), "Ym9hcmQ6eA");
    }
}
