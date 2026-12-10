//! Server URLs: validation and normalisation, which decide whether two
//! spellings name one server.
//!
//! Properties, for every UTF-8 input:
//!
//! 1. `normalize_url`, `host_of`, `validate_url`, `validate_url_shape` and
//!    `same_server` return; they never panic.
//! 2. A URL `validate_url` accepts is returned in a form that is already
//!    normal: normalising it again, or validating it again, changes nothing.
//!    That form is what a profile stores, so a stored URL is one the same
//!    check accepts as written.
//! 3. The accepted form names the same server as the input, under the same
//!    host.
//! 4. `validate_url` accepts only what `validate_url_shape` accepts, and
//!    returns the same form.

#![no_main]

use std::fmt::Debug;

use libfuzzer_sys::fuzz_target;
use prick_core::profile::{host_of, normalize_url, same_server, validate_url, validate_url_shape};
use prick_fuzz::show;

fn check_stored<E: Debug>(input: &str, stored: &str, validate: fn(&str) -> Result<String, E>) {
    assert_eq!(normalize_url(stored), stored, "`{}` is stored un-normalised", show(stored));
    let again = validate(stored)
        .unwrap_or_else(|err| panic!("stored `{}` fails its own check: {err:?}", show(stored)));
    assert_eq!(again, stored, "validating `{}` again changes it", show(stored));
    assert!(same_server(input, stored), "`{}` and its stored form differ", show(input));
    assert_eq!(host_of(input), host_of(stored), "`{}` changed host when stored", show(input));
}

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };

    let _ = host_of(input);
    let _ = normalize_url(input);

    let shape = validate_url_shape(input);
    if let Ok(stored) = &shape {
        check_stored(input, stored, validate_url_shape);
    }
    if let Ok(stored) = validate_url(input) {
        assert_eq!(
            shape.as_ref().ok(),
            Some(&stored),
            "validate_url accepts what the shape check refuses"
        );
        check_stored(input, &stored, validate_url);
    }
});
