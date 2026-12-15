//! Shared chrome strings. Only the two native namespaces enter the shell binary.
use std::collections::HashMap;
use std::sync::{
    OnceLock,
    atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering::SeqCst},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Locale { It, En }

impl Locale {
    pub fn code(self) -> &'static str {
        match self { Self::It => "it", Self::En => "en" }
    }
    pub fn intl_tag(self) -> &'static str {
        match self { Self::It => "it-IT", Self::En => "en-US" }
    }
    pub fn from_code(code: &str) -> Option<Self> {
        match code { "it" => Some(Self::It), "en" => Some(Self::En), _ => None }
    }
}

static CURRENT_LOCALE: AtomicU8 = AtomicU8::new(Locale::It as u8);
static RUNTIME_INIT: AtomicBool = AtomicBool::new(false);
static LOCALE_GEN: AtomicU64 = AtomicU64::new(0);
static SYSTEM_LOCALES: OnceLock<Vec<String>> = OnceLock::new();

pub fn locale() -> Locale {
    match CURRENT_LOCALE.load(SeqCst) {
        x if x == Locale::En as u8 => Locale::En,
        _ => Locale::It,
    }
}
pub fn locale_gen() -> u64 { LOCALE_GEN.load(SeqCst) }

pub fn set_locale(next: Locale) -> bool {
    if CURRENT_LOCALE.swap(next as u8, SeqCst) == next as u8 { return false; }
    LOCALE_GEN.fetch_add(1, SeqCst);
    true
}

#[cfg(target_os = "macos")]
fn preferred_languages() -> Vec<String> {
    use core_foundation::{array::CFArray, base::TCFType, string::CFString};
    // Core Foundation's equivalent of NSLocale.preferredLanguages returns an
    // owned array of language identifiers. The wrapper releases it after copying.
    unsafe {
        let raw = core_foundation_sys::locale::CFLocaleCopyPreferredLanguages();
        if raw.is_null() { return Vec::new(); }
        let languages = CFArray::<CFString>::wrap_under_create_rule(raw);
        languages.iter().map(|s| s.to_string()).collect()
    }
}

#[cfg(not(target_os = "macos"))]
fn preferred_languages() -> Vec<String> {
    std::env::var("LANG").into_iter().collect()
}

pub fn system_locales() -> &'static [String] {
    SYSTEM_LOCALES.get_or_init(preferred_languages)
}

pub fn resolve_locale(pref: Option<&str>, system: &[String]) -> Locale {
    pref.and_then(Locale::from_code).or_else(|| {
        system.iter().find_map(|tag| {
            let code = tag.trim().split(['-', '_', '.']).next()?;
            Locale::from_code(&code.to_ascii_lowercase())
        })
    }).unwrap_or(Locale::En)
}

pub fn init_runtime_locale() {
    RUNTIME_INIT.store(true, SeqCst);
    apply_language_preference(None);
}

pub fn apply_language_preference(pref: Option<&str>) -> bool {
    let next = match pref.and_then(Locale::from_code) {
        Some(explicit) => explicit,
        None if RUNTIME_INIT.load(SeqCst) => resolve_locale(None, system_locales()),
        None => Locale::It,
    };
    set_locale(next)
}

type Dictionary = HashMap<&'static str, &'static str>;
const IT: [&str; 2] = [
    include_str!("../../../packages/i18n/locales/it/common.json"),
    include_str!("../../../packages/i18n/locales/it/shell.json"),
];
const EN: [&str; 2] = [
    include_str!("../../../packages/i18n/locales/en/common.json"),
    include_str!("../../../packages/i18n/locales/en/shell.json"),
];

fn dictionary(lang: Locale) -> &'static Dictionary {
    static ITALIAN: OnceLock<Dictionary> = OnceLock::new();
    static ENGLISH: OnceLock<Dictionary> = OnceLock::new();
    let (cache, files) = match lang {
        Locale::It => (&ITALIAN, IT),
        Locale::En => (&ENGLISH, EN),
    };
    cache.get_or_init(|| {
        let mut words = Dictionary::new();
        for file in files {
            let entries: HashMap<String, String> = serde_json::from_str(file).expect("embedded i18n catalog");
            for (key, value) in entries {
                words.insert(key.leak(), value.leak());
            }
        }
        words
    })
}

fn lookup(key: &str) -> Option<&'static str> {
    let primary = locale();
    let fallback = match primary { Locale::It => Locale::En, Locale::En => Locale::It };
    dictionary(primary).get(key).or_else(|| dictionary(fallback).get(key)).copied()
}

/// Static even on a miss. Never leak caller-provided keys into the process.
pub fn t(key: &str) -> &'static str {
    lookup(key).unwrap_or("⟦missing translation⟧")
}

// Single pass: inserted values, including braces in a chat title, are opaque.
fn interpolate(mut text: &str, vars: &[(&str, &str)], count: Option<i64>) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(text.len());
    while let Some((before, tail)) = text.split_once('{') {
        let Some((name, rest)) = tail.split_once('}') else { break };
        out.push_str(before);
        if let Some((_, value)) = vars.iter().find(|(k, _)| *k == name) {
            out.push_str(value);
        } else if let Some(n) = count.filter(|_| name == "count") {
            write!(out, "{n}").unwrap();
        } else {
            write!(out, "{{{name}}}").unwrap();
        }
        text = rest;
    }
    out.push_str(text);
    out
}

pub fn tf(key: &str, vars: &[(&str, &str)]) -> String {
    interpolate(lookup(key).unwrap_or(key), vars, None)
}

pub fn t_plural(key: &str, count: i64, vars: &[(&str, &str)]) -> String {
    let category = match (locale(), count.unsigned_abs()) {
        (_, 1) => "one",
        (Locale::It, n) if n != 0 && n % 1_000_000 == 0 => "many",
        _ => "other",
    };
    let template = lookup(&format!("{key}.{category}"))
        .or_else(|| lookup(&format!("{key}.other"))).unwrap_or(key);
    interpolate(template, vars, Some(count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_catalogs_agree() {
        for (it, en) in IT.into_iter().zip(EN) {
            let read = |file| serde_json::from_str::<std::collections::BTreeMap<String,String>>(file).unwrap();
            let (it, en) = (read(it), read(en));
            assert!(it.keys().eq(en.keys()));
            assert!(it.values().chain(en.values()).all(|s| !s.trim().is_empty()));
        }
        assert_eq!(dictionary(Locale::It).len(), dictionary(Locale::En).len());
    }

    #[test]
    fn resolve_in_preference_order() {
        let system = ["fr".into(), "IT_it".into(), "en-GB".into()];
        assert_eq!(resolve_locale(None, &system), Locale::It);
        assert_eq!(resolve_locale(Some("system"), &system[2..]), Locale::En);
        assert_eq!(resolve_locale(Some("en"), &system), Locale::En);
        assert_eq!(resolve_locale(Some("es"), &system), Locale::It);
        assert_eq!(resolve_locale(None, &[]), Locale::En);
        assert_eq!(resolve_locale(None, &system[..1]), Locale::En);
        assert_eq!(Locale::It.intl_tag(), "it-IT");
        assert_eq!(Locale::from_code(Locale::En.code()), Some(Locale::En));
    }

    // Only this test mutates process-global state.
    #[test]
    fn lookup_format_and_runtime_changes() {
        assert_eq!(locale(), Locale::It);
        assert!(!apply_language_preference(None));
        assert_eq!(t("common.save"), "Salva");
        assert!(std::ptr::eq(t("common.save"), t("common.save")));
        assert_eq!(tf("shell.menu.quit", &[("app","Cadrega")]), "Esci da Cadrega");
        assert_eq!(tf("missing", &[]), "missing");
        assert_eq!(t_plural("common.items", 1, &[]), "1 elemento");
        assert_eq!(t_plural("common.items", 2, &[("count","due")]), "due elementi");
        assert!(apply_language_preference(Some("en")));
        assert_eq!(locale_gen(), 1);
        assert!(!set_locale(Locale::En));
        assert_eq!(locale_gen(), 1);
        assert_eq!(t("common.save"), "Save");
        assert_eq!(tf("shell.menu.quit", &[]), "Quit {app}");
        assert_eq!(tf("shell.menu.quit", &[("app", "{name}"), ("name", "X")]), "Quit {name}");
        assert_eq!(t_plural("common.items", -1, &[]), "-1 item");
        assert_eq!(t_plural("common.items", 0, &[]), "0 items");
        assert!(apply_language_preference(Some("system")));
        assert_eq!(locale(), Locale::It);
        assert_eq!(locale_gen(), 2);
        init_runtime_locale();
        assert_eq!(locale(), resolve_locale(None, system_locales()));
        assert!(!apply_language_preference(None));
    }
}
