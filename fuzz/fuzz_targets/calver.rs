//! CalVer: both spellings parsed, written back, and compared.
//!
//! Properties, for every UTF-8 input:
//!
//! 1. `CalVer::parse` and `CalVer::parse_human` return; they never panic.
//! 2. Each spelling is canonical: a string either parser accepts is exactly
//!    what the matching writer (`Display`, `to_human`) produces for the result.
//! 3. A version from either parser is read back unchanged from either
//!    spelling, and through its serde form.
//! 4. `Ord` is release order: year, month, day, then `N`.

#![no_main]

use std::cmp::Ordering;

use libfuzzer_sys::fuzz_target;
use prick_core::calver::CalVer;

fn check(version: CalVer) {
    let storage = version.to_string();
    let human = version.to_human();
    assert_eq!(CalVer::parse(&storage), Ok(version), "`{storage}` does not read back");
    assert_eq!(CalVer::parse_human(&human), Ok(version), "`{human}` does not read back");

    let json = serde_json::to_string(&version).expect("a CalVer serialises");
    let back: CalVer = serde_json::from_str(&json)
        .unwrap_or_else(|err| panic!("{json} does not deserialise: {err}"));
    assert_eq!(back, version);

    if let Some(next) = version.next_on_same_day() {
        assert!(next > version && next.same_day(&version), "{next} does not follow {version}");
    }
}

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };

    if let Ok(version) = CalVer::parse(input) {
        assert_eq!(version.to_string(), input, "`{input}` is not the canonical storage form");
        check(version);
    }
    if let Ok(version) = CalVer::parse_human(input) {
        assert_eq!(version.to_human(), input, "`{input}` is not the canonical human form");
        check(version);
    }

    // Two versions in one input, `A B`, compared both ways.
    let Some((left, right)) = input.split_once(' ') else { return };
    if let (Ok(a), Ok(b)) = (CalVer::parse(left), CalVer::parse(right)) {
        let expected =
            (a.year(), a.month(), a.day(), a.n()).cmp(&(b.year(), b.month(), b.day(), b.n()));
        assert_eq!(a.cmp(&b), expected, "{a} and {b} compare out of release order");
        assert_eq!(b.cmp(&a), expected.reverse());
        assert_eq!(a == b, expected == Ordering::Equal);
    }
});
