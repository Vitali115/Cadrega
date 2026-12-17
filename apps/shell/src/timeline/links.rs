//! Where a link in the timeline goes, by MarkdownContent's rules: an absolute path (or a
//! `file:` URL on this machine) opens the file (`localFileLink`,
//! packages/client/src/local-file-link.ts), a `cadrega-evidence:` link opens the evidence
//! in the browser. The chat's panel owns web links, Spazio pages and relative files.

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
    let mut trimmed = path.split(['?', '#']).next()?;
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
    if path.chars().any(char::is_control) || path.ends_with('/') || path.starts_with("//") {
        return None;
    }
    let slash = path.rfind('/')?;
    let cwd = if slash == 0 { "/".to_string() } else { path[..slash].to_string() };
    Some((cwd, path[slash + 1..].to_string()))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Destination {
    Web(String),
    Page(String),
    Relative(String),
}

/// Only explicit web addresses go to the browser. A relative path is decoded once
/// and anchored at the source conversation, even in a side chat.
pub fn destination(href: &str) -> Option<Destination> {
    if href.is_empty() || href.len() > 8192 || href.contains(['\\', '\0']) || href.chars().any(char::is_control) {
        return None;
    }
    if let Some(page) = href.strip_prefix("spazio:page/") {
        let id = page.split('#').next()?;
        return (!id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')))
            .then(|| Destination::Page(id.into()));
    }
    if href.get(..7).is_some_and(|s| s.eq_ignore_ascii_case("http://")) || href.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("https://")) {
        let url = url::Url::parse(href).ok()?;
        return (url.has_host() && url.username().is_empty() && url.password().is_none()).then(|| Destination::Web(url.into()));
    }
    if href.starts_with(['/', '#', '?']) {
        return None;
    }
    // Exclude schemes with a numeric payload before stripping line numbers.
    if let Some((prefix, _)) = href.split_once(':')
        && !matches!(prefix, "Makefile" | "Dockerfile")
        && prefix.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && prefix.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-'))
    {
        return None;
    }
    let (parent, name) = local_file_link(&format!("/{href}"))?;
    let path = if parent == "/" { name } else { format!("{}/{name}", &parent[1..]) };
    if path.contains([':', '\\']) || path.split('/').any(|p| p == "..") || matches!(path.as_str(), "." | "") {
        return None;
    }
    Some(Destination::Relative(path))
}

pub fn icon(href: &str) -> Option<&'static str> {
    if href.starts_with('#') {
        return None;
    }
    if local_file_link(href).is_some() || is_evidence(href) {
        return Some("file");
    }
    match destination(href)? {
        Destination::Web(_) => Some("cxArrowUpRight"),
        Destination::Page(_) => Some("codexPage"),
        Destination::Relative(_) => Some("file"),
    }
}

/// Separate a line or column only in file labels, keeping the complete link
/// and byte range available for selection, search and accessibility.
fn location_start(label: &str) -> Option<usize> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit());
    if let Some((file, lines)) = label.rsplit_once("#L") {
        let (first, last) = lines.split_once("-L").unwrap_or((lines, lines));
        if digits(first) && digits(last) { return Some(file.len()); }
    }
    let (path, number) = label.rsplit_once(':')?;
    if !digits(number) { return None; }
    Some(path.rsplit_once(':').filter(|(_, line)| digits(line)).map_or(path.len(), |(file, _)| file.len()))
}

pub fn prepare_files(line: &mut super::markdown::Inline) {
    use super::markdown::{Link, Run};
    if !line.runs.iter().any(|r| r.mark.link.is_some() || r.mark.code.is_some()) { return; }
    let mut at = 0;
    let runs = std::mem::take(&mut line.runs);
    line.runs.reserve(runs.len());
    for mut run in runs {
        let label = &line.text[at..at + run.len];
        at += run.len;
        if run.mark.code.is_some() && run.mark.link.is_none() && inline_path(label)
            && let Ok(id) = u16::try_from(line.links.len())
        {
            line.links.push(Link { href: label.to_string(), title: None, note: None });
            run.mark.link = Some(id);
        }
        if let Some(id) = run.mark.link
            && let Some(n) = location_start(label)
            && n > 0 && line.links.get(id as usize).and_then(|l| icon(&l.href)) == Some("file")
        {
            line.runs.push(Run { len: n, mark: run.mark });
            run.len -= n;
            run.mark.location = true;
        }
        line.runs.push(run);
    }
}

/// A backticked path in prose, never a command, expression or code fence.
pub fn inline_path(text: &str) -> bool {
    if text.len() > 1024 || !text.chars().all(|c| c.is_alphanumeric() || "._/-@:#".contains(c)) {
        return false;
    }
    let path = text.split(['#', ':']).next().unwrap_or_default();
    let name = path.rsplit('/').next().unwrap_or_default();
    let ext = name.rsplit_once('.').map(|(_, ext)| ext).unwrap_or_default();
    (matches!(name, "README.md" | "Cargo.toml" | "package.json" | "Dockerfile" | "Makefile" | "tsconfig.json")
        || (path.contains('/') && !ext.is_empty() && ext.len() <= 10 && ext.bytes().all(|b| b.is_ascii_alphanumeric())))
        && (local_file_link(text).is_some() || matches!(destination(text), Some(Destination::Relative(_))))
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
    if is_evidence(href) {
        return LinkTarget::Evidence(href.to_string());
    }
    if href.starts_with('#') || destination(href).is_some() {
        LinkTarget::Address(href.to_string())
    } else {
        LinkTarget::None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reply_targets_keep_files_in_their_chat_and_only_web_in_the_browser() {
        assert_eq!(destination("./docs/a%20b.md#L7-L9"), Some(Destination::Relative("./docs/a b.md".into())));
        assert_eq!(destination("README.md:4:7"), Some(Destination::Relative("README.md".into())));
        assert_eq!(destination("spazio:page/a_b-12"), Some(Destination::Page("a_b-12".into())));
        assert_eq!(destination("https://example.org/a?q=1#test"), Some(Destination::Web("https://example.org/a?q=1#test".into())));
        assert_eq!(icon("file:///tmp/icon.png"), Some("file"));
        assert_eq!(icon("https://example.org/a.png"), Some("cxArrowUpRight"));
        assert_eq!(icon("spazio:page/a_b-12"), Some("codexPage"));
        assert_eq!(icon("#user-content-fn-1"), None);
        assert_eq!(route("javascript:1"), LinkTarget::None);
        assert_eq!(destination("Makefile:1"), Some(Destination::Relative("Makefile".into())));
        assert!(inline_path("apps/desktop/main.ts:7"));
        assert!(!inline_path("cat apps/desktop/main.ts"));
        assert!(!inline_path("node.env"));
        for bad in ["%2e%2e/file", "//cdn.example.com", "file://evil/a", "javascript:alert(1)", "data:text/html,X", "spazio:page/../x", "https://user@evil.test/", "a%00.txt", "foo/%2e%2e/a", "mailto:a@b.c"] {
            assert_eq!(route(bad), LinkTarget::None, "{bad}");
        }
    }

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
