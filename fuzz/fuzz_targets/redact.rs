//! Redaction: the last line of defence applied to text about to be shown.
//!
//! Properties, for every text and set of secrets:
//!
//! 1. `redact` returns; it never panics.
//! 2. **Every character inside any occurrence of any secret is gone**,
//!    occurrences that overlap included, and nothing outside one is changed.
//!    Checked against [`prick_fuzz::reference_redact`], which marks the covered
//!    characters first and substitutes after, so neither the order of the
//!    secrets nor the placeholder's own text can affect it. Adjacent
//!    placeholders are compared as one: where one secret ends and the next
//!    begins is not something the output has to show.
//! 3. `contains_any` is true exactly when some non-empty secret occurs.

#![no_main]

use arbitrary::Arbitrary;
use libfuzzer_sys::fuzz_target;
use prick_core::redact::{PLACEHOLDER, contains_any, redact};
use prick_fuzz::{reference_redact, show};

#[derive(Debug, Arbitrary)]
struct Input {
    haystack: String,
    secrets: Vec<String>,
}

/// Collapses each run of adjacent placeholders into one.
fn collapse(text: &str) -> String {
    let double = PLACEHOLDER.repeat(2);
    let mut out = text.to_owned();
    while out.contains(&double) {
        out = out.replace(&double, PLACEHOLDER);
    }
    out
}

fuzz_target!(|input: Input| {
    let secrets: Vec<&str> = input.secrets.iter().map(String::as_str).collect();
    let actual = redact(&input.haystack, &secrets);
    let expected = reference_redact(&input.haystack, &secrets, PLACEHOLDER);
    assert_eq!(
        collapse(&actual),
        collapse(&expected),
        "redacting `{}` with {:?}",
        show(&input.haystack),
        secrets.iter().map(|secret| show(secret)).collect::<Vec<_>>()
    );

    let occurs = secrets.iter().any(|secret| !secret.is_empty() && input.haystack.contains(secret));
    assert_eq!(contains_any(&input.haystack, &secrets), occurs);
});
