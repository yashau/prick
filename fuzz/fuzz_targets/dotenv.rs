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
use prick_fuzz::show;

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };
    let Ok(pairs) = dotenv::parse(input) else { return };

    for (index, (key, _)) in pairs.iter().enumerate() {
        assert!(keyname::validate(key).is_ok(), "parse returned the invalid key `{}`", show(key));
        assert!(
            pairs[..index].iter().all(|(earlier, _)| earlier != key),
            "parse returned `{key}` twice"
        );
    }

    let mut written = String::new();
    for (key, value) in &pairs {
        match env_line(key, value) {
            Ok(line) => {
                written.push_str(&line);
                written.push('\n');
            }
            Err(FormatError::UnrepresentableControl { code, .. }) => {
                assert!(code < 0x20, "refused U+{code:04X}, which is not a C0 control");
                return;
            }
            Err(other) => panic!("env_line failed on a parsed pair: {other}"),
        }
    }

    let reread = dotenv::parse(&written)
        .unwrap_or_else(|err| panic!("prick cannot read its own output back: {err}"));
    assert_eq!(reread, pairs, "the written document reads back differently");
});
