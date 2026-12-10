//! Key names: the validator against the grammar it documents.
//!
//! Properties, for every UTF-8 input:
//!
//! 1. `keyname::validate` accepts exactly `[A-Za-z_][A-Za-z0-9_]*` of at most
//!    `MAX_KEY_LEN` bytes, checked against a byte-by-byte reading of that
//!    grammar written here.
//! 2. `keyname::classify_env` calls a name loader-controlled exactly when it is
//!    on the exact list or starts with `LD_` or `DYLD_`, case-sensitively.
//! 3. An accepted name survives a `.env` round trip unchanged.

#![no_main]

use libfuzzer_sys::fuzz_target;
use prick_core::keyname::{self, MAX_KEY_LEN};
use prick_core::{dotenv, format};
use prick_fuzz::show;

fn grammar_accepts(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_KEY_LEN
        && !bytes[0].is_ascii_digit()
        && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
}

fn loader_controlled(name: &str) -> bool {
    const EXACT: &[&str] = &[
        "BASH_ENV",
        "ENV",
        "GIT_SSH_COMMAND",
        "GLIBC_TUNABLES",
        "IFS",
        "NODE_OPTIONS",
        "NODE_REPL_EXTERNAL_MODULE",
        "PATH",
        "PERL5OPT",
        "PERL5LIB",
        "PYTHONPATH",
        "PYTHONSTARTUP",
        "PYTHONHOME",
        "RUBYLIB",
        "RUBYOPT",
    ];
    EXACT.contains(&name) || name.starts_with("LD_") || name.starts_with("DYLD_")
}

fuzz_target!(|data: &[u8]| {
    let Ok(name) = std::str::from_utf8(data) else { return };

    let accepted = keyname::validate(name).is_ok();
    assert_eq!(accepted, grammar_accepts(name), "validate disagrees on `{}`", show(name));
    assert_eq!(
        keyname::is_loader_controlled(name),
        loader_controlled(name),
        "classify_env disagrees on `{}`",
        show(name)
    );

    if accepted {
        let line = format::env_line(name, "v").expect("a valid key with a plain value renders");
        let read = dotenv::parse(&line).expect("a rendered line parses");
        assert_eq!(read, [(name.to_owned(), "v".to_owned())]);
    }
});
