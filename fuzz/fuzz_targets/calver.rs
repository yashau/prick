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
    assert!(CalVer::parse(&storage) == Ok(version), "the storage form does not read back");
    assert!(CalVer::parse_human(&human) == Ok(version), "the human form does not read back");

    let json = serde_json::to_string(&version).expect("a CalVer serialises");
    let back: Option<CalVer> = serde_json::from_str(&json).ok();
    assert!(back == Some(version), "the serde form does not read back");

    if let Some(next) = version.next_on_same_day() {
        assert!(next > version && next.same_day(&version), "N + 1 does not follow N");
    }
}

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };

    if let Ok(version) = CalVer::parse(input) {
        assert!(version.to_string() == input, "an accepted storage form is not canonical");
        check(version);
    }
    if let Ok(version) = CalVer::parse_human(input) {
        assert!(version.to_human() == input, "an accepted human form is not canonical");
        check(version);
    }

    // Two versions in one input, `A B`, compared both ways.
    let Some((left, right)) = input.split_once(' ') else { return };
    if let (Ok(a), Ok(b)) = (CalVer::parse(left), CalVer::parse(right)) {
        let expected =
            (a.year(), a.month(), a.day(), a.n()).cmp(&(b.year(), b.month(), b.day(), b.n()));
        assert!(a.cmp(&b) == expected, "two versions compare out of release order");
        assert!(b.cmp(&a) == expected.reverse(), "Ord is not antisymmetric");
        assert!((a == b) == (expected == Ordering::Equal), "Eq disagrees with Ord");
    }
});
