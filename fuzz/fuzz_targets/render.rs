//! Output formats: any secret set, rendered in every format and read back by a
//! reader that knows the consumer's grammar rather than prick's.
//!
//! Properties, for every set of keys and values:
//!
//! 1. `format::render` returns; it never panics.
//! 2. **A key that fails `keyname::validate` is never emitted** by a format
//!    that writes keys unquoted (`env`, `shell`). The keys come from the
//!    server, and in those formats a key is shell or `.env` syntax.
//! 3. `env`: the output reads back through `dotenv::parse` as the same set, or
//!    the render was refused for a C0 control character that is in a value.
//! 4. `shell`: a POSIX shell reading the output assigns each variable exactly
//!    its value, and no character of a value reaches the shell unquoted.
//! 5. `yaml`: every line is one `"KEY": "VALUE"` entry that YAML 1.2 and 1.1
//!    readers both decode to the same key and value.
//! 6. `json`: the output parses as a JSON object equal to the set.

#![no_main]

use std::collections::BTreeMap;

use arbitrary::Arbitrary;
use libfuzzer_sys::fuzz_target;
use prick_core::dotenv;
use prick_core::format::{FormatError, OutputFormat, render};
use prick_core::keyname::{self, MAX_KEY_LEN};
use prick_fuzz::{read_shell_exports, read_yaml_mapping, show};

/// A key as the fuzzer supplies it. Most arbitrary strings are not key names,
/// so half the keys are bent into one; that keeps the round-trip properties
/// exercised instead of the rejection path alone.
#[derive(Debug, Arbitrary)]
enum Key {
    Raw(String),
    Valid(String),
}

impl Key {
    fn into_string(self) -> String {
        match self {
            Self::Raw(raw) => raw,
            Self::Valid(raw) => {
                let mut name = String::from("_");
                name.extend(raw.chars().filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_'));
                name.truncate(MAX_KEY_LEN);
                name
            }
        }
    }
}

fuzz_target!(|entries: Vec<(Key, String)>| {
    let secrets: BTreeMap<String, String> =
        entries.into_iter().map(|(key, value)| (key.into_string(), value)).collect();
    let expected: Vec<(String, String)> =
        secrets.iter().map(|(key, value)| (key.clone(), value.clone())).collect();
    let invalid_key = secrets.keys().find(|key| keyname::validate(key).is_err());

    for format in OutputFormat::ALL {
        let rendered = match render(format, &secrets) {
            Ok(rendered) => rendered,
            Err(FormatError::UnrepresentableControl { key, code, .. }) => {
                assert_eq!(format, OutputFormat::Env, "{format} refused a control character");
                let value = &secrets[&key];
                let control = char::from_u32(code).expect("a reported code is a character");
                assert!(
                    code < 0x20 && !matches!(control, '\n' | '\r' | '\t'),
                    "env refused U+{code:04X}, which it can escape"
                );
                assert!(value.contains(control), "env refused a character `{key}` does not hold");
                continue;
            }
            Err(other) => {
                assert!(
                    invalid_key.is_some(),
                    "{format} refused a set whose every key is valid: {other}"
                );
                continue;
            }
        };
        assert!(
            rendered.is_empty() || rendered.ends_with('\n'),
            "{format} output does not end with a newline"
        );

        match format {
            OutputFormat::Env | OutputFormat::Shell => {
                if let Some(key) = invalid_key {
                    panic!("{format} emitted the invalid key `{}`", show(key));
                }
                let read = if format == OutputFormat::Env {
                    dotenv::parse(&rendered).map_err(|err| err.to_string())
                } else {
                    read_shell_exports(&rendered)
                };
                let read = read.unwrap_or_else(|err| panic!("{format} output unreadable: {err}"));
                assert_eq!(read, expected, "{format} output reads back differently");
            }
            OutputFormat::Yaml => {
                let read = read_yaml_mapping(&rendered)
                    .unwrap_or_else(|err| panic!("yaml output unreadable: {err}"));
                assert_eq!(read, expected, "yaml output reads back differently");
            }
            OutputFormat::Json => {
                let read: BTreeMap<String, String> = serde_json::from_str(&rendered)
                    .unwrap_or_else(|err| panic!("json output unreadable: {err}"));
                assert_eq!(read, secrets, "json output reads back differently");
            }
        }
    }
});
