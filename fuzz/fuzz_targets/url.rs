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
//! 5. A URL stored today always loads: `validate_stored_url` accepts every
//!    URL `validate_url` accepts, and `validate_stored_url_shape` every URL
//!    `validate_url_shape` accepts and every URL `validate_stored_url` accepts.

#![no_main]

use libfuzzer_sys::fuzz_target;
use prick_core::profile::{
    host_of, normalize_url, same_server, validate_stored_url, validate_stored_url_shape,
    validate_url, validate_url_shape,
};

fn check_stored<E>(input: &str, stored: &str, validate: fn(&str) -> Result<String, E>) {
    assert!(normalize_url(stored) == stored, "a URL is stored un-normalised");
    let again = validate(stored).ok();
    assert!(again.is_some(), "a stored URL fails its own check");
    assert!(again.as_deref() == Some(stored), "validating a stored URL again changes it");
    assert!(same_server(input, stored), "a URL and its stored form name different servers");
    assert!(host_of(input) == host_of(stored), "a URL changed host when stored");
}

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };

    let _ = host_of(input);
    let _ = normalize_url(input);

    let shape = validate_url_shape(input);
    if let Ok(stored) = &shape {
        check_stored(input, stored, validate_url_shape);
        assert!(
            validate_stored_url_shape(input).is_ok(),
            "a URL the shape check accepts does not load"
        );
    }
    if validate_stored_url(input).is_ok() {
        assert!(
            validate_stored_url_shape(input).is_ok(),
            "a stored URL loads with its own credential but not as a pre-profiles session"
        );
    }
    if let Ok(stored) = validate_url(input) {
        assert!(
            shape.as_ref().ok() == Some(&stored),
            "validate_url accepts what the shape check refuses"
        );
        check_stored(input, &stored, validate_url);
        assert!(validate_stored_url(input).is_ok(), "a URL validate_url accepts does not load");
    }
});
