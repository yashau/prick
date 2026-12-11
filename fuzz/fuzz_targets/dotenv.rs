//! `.env` parsing: any document, parsed and written back out.
//!
//! Properties, for every UTF-8 input:
//!
//! 1. `dotenv::parse` returns; it never panics.
//! 2. Every key it returns is a valid key name, and no key appears twice.
//! 3. Each pair written back with `format::env_line` is either refused for a
//!    control character the `env` format cannot carry, or read back by
//!    `dotenv::parse` as exactly the same pairs in the same order.

#![no_main]

use libfuzzer_sys::fuzz_target;
use prick_core::format::{FormatError, env_line};
use prick_core::{dotenv, keyname};

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };
    let Ok(pairs) = dotenv::parse(input) else { return };

    for (index, (key, _)) in pairs.iter().enumerate() {
        assert!(keyname::validate(key).is_ok(), "parse returned an invalid key");
        assert!(
            pairs[..index].iter().all(|(earlier, _)| earlier != key),
            "parse returned a key twice"
        );
    }

    let mut written = String::new();
    for (key, value) in &pairs {
        match env_line(key, value) {
            Ok(line) => {
                written.push_str(&line);
                written.push('\n');
            }
            Err(err) => {
                let is_control =
                    matches!(err, FormatError::UnrepresentableControl { code, .. } if code < 0x20);
                assert!(
                    is_control,
                    "env_line refused a parsed pair for a reason other than a C0 control"
                );
                return;
            }
        }
    }

    let reread = dotenv::parse(&written).expect("prick cannot read its own .env output back");
    assert!(reread == pairs, "the written document reads back differently");
});
