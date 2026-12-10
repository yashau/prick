//! The OAuth redirect: the request line the loopback listener reads off a
//! socket, and the redirect an operator pastes.
//!
//! Anything on the machine can connect to the loopback port, so the request
//! line is untrusted input in ordinary use.
//!
//! Properties, for every UTF-8 input:
//!
//! 1. `parse_request_line`, `parse_redirect` and `parse_query` return; they
//!    never panic.
//! 2. An accepted request line has an alphabetic method and a target starting
//!    with `/`; its path is a prefix of the target and holds no `?` or `#`,
//!    and its query, when present, holds no `#`.
//! 3. `parse_redirect` accepts exactly the inputs whose query carries a `code`
//!    or an `error` parameter.
//! 4. A query of plain `key=value` pairs decodes to exactly those pairs.

#![no_main]

use libfuzzer_sys::fuzz_target;
use prick_auth::callback::{parse_query, parse_redirect, parse_request_line};
use prick_fuzz::show;

fuzz_target!(|data: &[u8]| {
    let Ok(input) = std::str::from_utf8(data) else { return };

    if let Some(line) = parse_request_line(input) {
        assert!(!line.method.is_empty() && line.method.bytes().all(|b| b.is_ascii_alphabetic()));
        assert!(line.target.starts_with('/'), "target `{}`", show(line.target));
        let path = line.path();
        assert!(line.target.starts_with(path));
        assert!(!path.contains(['?', '#']), "path `{}` keeps its query", show(path));
        if let Some(query) = line.query() {
            assert!(!query.contains('#'), "query `{}` keeps its fragment", show(query));
        }
    }

    let parsed = parse_query(input);
    if let Ok(params) = parse_redirect(input) {
        assert!(params.iter().any(|(key, _)| key == "code" || key == "error"));
    }

    // Plain pairs: no character that the form encoding gives a meaning to.
    let plain = !input.contains(['%', '+', '#', '?']);
    if plain {
        let expected: Vec<(String, String)> = input
            .split('&')
            .filter(|pair| !pair.is_empty())
            .map(|pair| {
                let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
                (key.to_owned(), value.to_owned())
            })
            .collect();
        assert_eq!(parsed, expected, "`{}` decodes to other pairs", show(input));
        // A pasted redirect is trimmed first: a stray space from a copy is not
        // part of the first key.
        let carries =
            parse_query(input.trim()).iter().any(|(key, _)| key == "code" || key == "error");
        assert_eq!(parse_redirect(input).is_ok(), carries, "`{}`", show(input));
    }
});
