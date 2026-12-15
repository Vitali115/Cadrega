//! Where a link in the timeline goes, by MarkdownContent's rules: an absolute path (or a
//! `file:` URL on this machine) opens the file (`localFileLink`,
//! packages/client/src/local-file-link.ts), a `cadrega-evidence:` link opens the evidence
//! in the browser, anything else is the page's own navigation, which the app routes.

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkTarget {
    /// `files.openLocal(cwd, path)`.
    LocalFile { cwd: String, path: String },
    /// `browser.openEvidence(href)`.
    Evidence(String),
    /// Followed as a link: the web build's `<a href>`.
    Address(String),
    /// An unsafe address, emptied by the URL transform: nothing happens.
    None,
}

fn decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// `localFileLink`: absolute Markdown file links are files, never routes below the renderer.
pub fn local_file_link(href: &str) -> Option<(String, String)> {
    let mut path = href.to_string();
    if let Some(rest) = href.strip_prefix("file:") {
        // `file://host/path`: only this machine's.
        let rest = rest.strip_prefix("//").unwrap_or(rest);
        let (host, tail) = match rest.find('/') {
            Some(i) => (&rest[..i], &rest[i..]),
            None => (rest, ""),
        };
        if !host.is_empty() && host != "localhost" {
            return None;
        }
        // The URL's pathname: what comes before its query and fragment.
        path = tail.split(['?', '#']).next().unwrap_or_default().to_string();
    }
    if !path.starts_with('/') || path.starts_with("//") {
        return None;
    }
    // Line references belong to the link, not to the filename.
    let mut trimmed = path.as_str();
    if let Some(at) = trimmed.rfind("#L") {
        let tail = &trimmed[at + 2..];
        let (line, column) = tail.split_once('C').unwrap_or((tail, "1"));
        if !line.is_empty() && line.chars().all(|c| c.is_ascii_digit()) && !column.is_empty() && column.chars().all(|c| c.is_ascii_digit()) {
            trimmed = &trimmed[..at];
        }
    }
    let numeric = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    if let Some((head, last)) = trimmed.rsplit_once(':')
        && numeric(last)
    {
        trimmed = match head.rsplit_once(':') {
            Some((before, mid)) if numeric(mid) => before,
            _ => head,
        };
    }
    let path = decode(trimmed)?;
    if path.chars().any(|c| (c as u32) < 0x20) || path.ends_with('/') {
        return None;
    }
    let slash = path.rfind('/')?;
    let cwd = if slash == 0 { "/".to_string() } else { path[..slash].to_string() };
    Some((cwd, path[slash + 1..].to_string()))
}

/// MarkdownContent's evidence pattern: `cadrega-evidence:<64 hex>/<n>-<uuid>.png`.
pub fn is_evidence(href: &str) -> bool {
    let Some(rest) = href.strip_prefix("cadrega-evidence:") else { return false };
    let Some((hash, file)) = rest.split_once('/') else { return false };
    let hex = |s: &str| s.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f'));
    let Some(name) = file.strip_suffix(".png") else { return false };
    let Some((n, uuid)) = name.split_once('-') else { return false };
    hash.len() == 64 && hex(hash) && !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) && uuid.len() == 36 && uuid.chars().all(|c| c == '-' || matches!(c, '0'..='9' | 'a'..='f'))
}

/// Where a click on a link with this (transformed) address goes.
pub fn route(href: &str) -> LinkTarget {
    if href.is_empty() {
        return LinkTarget::None;
    }
    if let Some((cwd, path)) = local_file_link(href) {
        return LinkTarget::LocalFile { cwd, path };
    }
    if href.starts_with("cadrega-evidence:") {
        return LinkTarget::Evidence(href.to_string());
    }
    LinkTarget::Address(href.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_files_as_the_web_reads_them() {
        let cases: &[(&str, Option<(&str, &str)>)] = &[
            ("/Users/a/b.ts", Some(("/Users/a", "b.ts"))),
            ("/Users/a/b.ts#L12", Some(("/Users/a", "b.ts"))),
            ("/Users/a/b.ts#L12C3", Some(("/Users/a", "b.ts"))),
            ("/Users/a/b.ts:12", Some(("/Users/a", "b.ts"))),
            ("/Users/a/b.ts:12:4", Some(("/Users/a", "b.ts"))),
            ("/Users/a/my%20file.md", Some(("/Users/a", "my file.md"))),
            ("/x", Some(("/", "x"))),
            ("file:///tmp/x.md", Some(("/tmp", "x.md"))),
            ("file://localhost/tmp/x.md", Some(("/tmp", "x.md"))),
            ("file://other/tmp/x.md", None),
            ("//cdn.example/x", None),
            ("https://example.com/x", None),
            ("docs/a.md", None),
            ("/Users/a/", None),
        ];
        for (href, want) in cases {
            assert_eq!(local_file_link(href), want.map(|(c, p)| (c.to_string(), p.to_string())), "{href}");
        }
    }

    #[test]
    fn routes() {
        assert_eq!(route(""), LinkTarget::None);
        assert_eq!(route("https://a.b"), LinkTarget::Address("https://a.b".into()));
        assert!(matches!(route("/tmp/a.md"), LinkTarget::LocalFile { .. }));
        let evidence = format!("cadrega-evidence:{}/1-{}.png", "a".repeat(64), "0123abcd-0123-4567-89ab-0123456789ab");
        assert!(is_evidence(&evidence));
        assert_eq!(route(&evidence), LinkTarget::Evidence(evidence.clone()));
    }
}

/// `encodeURIComponent`, for a path's parts and a query's values.
pub fn encode_component(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}
