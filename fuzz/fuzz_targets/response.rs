//! Reading a server's response before it is parsed: the status, the headers
//! and the one thing ever kept from a body, its HTML `<title>`.
//!
//! The bytes come from whatever answered the request -- a proxy, a captive
//! portal, an attacker -- so these functions see hostile input in ordinary use.
//!
//! Properties, for every status, header set and body:
//!
//! 1. `html_title`, `ResponseFacts::cloudflare_error_code`, `classify` and
//!    `body_cap` return; they never panic.
//! 2. A title is at most `TITLE_CAP` characters, non-empty, holds no control
//!    character and no run of whitespace, and starts and ends with neither --
//!    it is printed to a terminal, and an escape sequence in it would be
//!    interpreted there.
//! 3. A Cloudflare error code is a four-digit number in 1000..1200 that
//!    appears in the title.

#![no_main]

use arbitrary::Arbitrary;
use libfuzzer_sys::fuzz_target;
use prick_api::ResponseFacts;
use prick_api::response::{BODY_CAP, NON_JSON_BODY_CAP, TITLE_CAP, body_cap, classify, html_title};
use prick_fuzz::show;

#[derive(Debug, Arbitrary)]
struct Input {
    status: u16,
    content_type: Option<String>,
    cf_ray: Option<String>,
    cf_mitigated: Option<String>,
    www_authenticate: Option<String>,
    location: Option<String>,
    request_id: Option<String>,
    truncated: bool,
    body: Vec<u8>,
}

fuzz_target!(|input: Input| {
    let title = html_title(&input.body);
    if let Some(title) = &title {
        assert!(!title.is_empty(), "an empty title is reported");
        assert!(title.chars().count() <= TITLE_CAP, "the title is over {TITLE_CAP} characters");
        assert!(
            !title.chars().any(char::is_control),
            "`{}` holds a control character",
            show(title)
        );
        assert_eq!(
            title.split_whitespace().collect::<Vec<_>>().join(" "),
            *title,
            "`{}` holds untidy whitespace",
            show(title)
        );
    }

    let mut facts = ResponseFacts::default();
    facts.status = input.status;
    facts.content_type = input.content_type;
    facts.cf_ray = input.cf_ray;
    facts.cf_mitigated = input.cf_mitigated;
    facts.www_authenticate = input.www_authenticate;
    facts.location = input.location;
    facts.request_id = input.request_id;
    facts.title = title;
    facts.truncated = input.truncated;

    if let Some(code) = facts.cloudflare_error_code() {
        assert!((1000..1200).contains(&code), "{code} is not a Cloudflare error number");
        let title = facts.title.as_deref().expect("a code comes from a title");
        assert!(title.contains(&code.to_string()), "{code} is not in `{}`", show(title));
    }

    let cap = body_cap(&facts);
    assert!(cap == BODY_CAP || cap == NON_JSON_BODY_CAP);
    let _ = classify(&facts);
});
