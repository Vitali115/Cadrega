//! Text in the order the web build puts it. Chromium's `Intl.Collator` is ICU's collation;
//! ICU4X is the same algorithm on the same CLDR data, so titles sort here as they do there,
//! numbers by their value and letters without regard to case or accents, in every script.
use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::preferences::CollationNumericOrdering;
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use icu_locale_core::locale;
use std::cmp::Ordering;
use std::sync::LazyLock;

/// `new Intl.Collator("it", { numeric: true, sensitivity: "base" })` (sidebarView.ts):
/// "Chat 2" before "Chat 10", "eclair" the same as "Éclair".
static TITLES: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| {
    let mut prefs = CollatorPreferences::from(locale!("it"));
    prefs.numeric_ordering = Some(CollationNumericOrdering::True);
    let mut options = CollatorOptions::default();
    options.strength = Some(Strength::Primary);
    Collator::try_new(prefs, options).expect("the compiled collation data has Italian")
});

/// `a.localeCompare(b)`: every difference counts, case and accents last.
static IDS: LazyLock<CollatorBorrowed<'static>> =
    LazyLock::new(|| Collator::try_new(CollatorPreferences::from(locale!("it")), CollatorOptions::default()).expect("the compiled collation data has Italian"));

pub fn compare_titles(a: &str, b: &str) -> Ordering {
    TITLES.compare(a, b)
}

/// The tie-break between two chats that sort alike: their ids.
pub fn compare_ids(a: &str, b: &str) -> Ordering {
    IDS.compare(a, b)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_by_value_letters_without_case_or_accents() {
        assert_eq!(compare_titles("Chat 2", "Chat 10"), Ordering::Less);
        assert_eq!(compare_titles("Chat 02", "chat 2"), Ordering::Equal);
        assert_eq!(compare_titles("Éclair", "eclair"), Ordering::Equal);
        assert_eq!(compare_titles("zeta", "Àlfa"), Ordering::Greater);
        assert_eq!(compare_ids("a", "A"), Ordering::Less);
    }
}
