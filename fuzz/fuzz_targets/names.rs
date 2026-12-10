//! Names that become identifiers or URL path segments: scopes, slugs and the
//! path-segment encoder.
//!
//! Properties, for every UTF-8 input:
//!
//! 1. `Scope::parse` returns, and a scope it accepts is written back by
//!    `Display` as a string that parses to the same scope.
//! 2. `slugify` produces a slug or nothing; a valid slug is its own slug.
//! 3. `encode_segment` writes only unreserved characters and `%XX` escapes --
//!    never a `/`, `?` or `#` -- and percent-decoding it gives the input back.
//! 4. `join` puts each non-empty segment in exactly one path segment.

#![no_main]

use libfuzzer_sys::fuzz_target;
use percent_encoding::percent_decode_str;
use prick_core::scope::Scope;
use prick_core::slug::{is_slug, slugify};
use prick_core::urlpath::{encode_segment, join};
use prick_fuzz::show;

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };

    if let Ok(scope) = Scope::parse(input) {
        let written = scope.to_string();
        assert_eq!(
            Scope::parse(&written),
            Ok(scope.clone()),
            "`{}` does not read back",
            show(&written)
        );
        assert_eq!(Scope::new(scope.project(), scope.environment()), Ok(scope));
    }

    match slugify(input) {
        Some(slug) => {
            assert!(is_slug(&slug), "slugify produced `{slug}`, which is not a slug");
            assert_eq!(slugify(&slug).as_deref(), Some(slug.as_str()), "slugify is not idempotent");
        }
        None => assert!(!is_slug(input), "`{input}` is a slug but slugify refused it"),
    }
    if is_slug(input) {
        assert_eq!(slugify(input).as_deref(), Some(input), "a slug is changed by slugify");
    }

    let encoded = encode_segment(input);
    assert!(
        encoded.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-._~%".contains(&byte)),
        "`{encoded}` holds a character outside the unreserved set"
    );
    let decoded = percent_decode_str(&encoded).decode_utf8().expect("the encoding is UTF-8");
    assert_eq!(decoded, input, "`{encoded}` does not decode to its input");

    let segments: Vec<&str> = input.split('\u{0}').collect();
    let joined = join("https://prick.example/api", &segments);
    let path = joined.strip_prefix("https://prick.example/api").expect("the base is kept");
    let expected: Vec<&str> =
        segments.iter().copied().filter(|segment| !segment.is_empty()).collect();
    let pieces: Vec<&str> = path.split('/').skip(1).collect();
    assert_eq!(pieces.len(), expected.len(), "`{joined}` has the wrong number of segments");
    for (piece, segment) in pieces.iter().zip(&expected) {
        let decoded = percent_decode_str(piece).decode_utf8().expect("the encoding is UTF-8");
        assert_eq!(&decoded, segment);
    }
});
