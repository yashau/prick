//! On Windows, a client follows the proxy set in Internet Options.
//!
//! reqwest takes its system proxy from hyper-util, which reads the Internet
//! Options proxy out of the registry, under
//! `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`, through
//! `windows-registry`. The workspace holds that crate to a
//! release older than the one hyper-util would choose on its own (see the
//! workspace `Cargo.toml`), so this test drives the whole path, registry to
//! request, with the version actually in the tree: it writes a proxy into the
//! signed-in user's settings, sends a request for a host that does not exist,
//! and expects it at the proxy.
//!
//! The test changes a setting every program the user runs reads, for as long
//! as it runs, so it is ignored by default. `mise run test:rust:system-proxy`
//! runs it, and CI's Windows job does that on a runner nobody signs in to. The
//! previous values are put back when the test ends, pass or fail.

#![cfg(windows)]

use std::time::Duration;

use prick_api::{Body, Client, Config, Credential};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// Where Internet Options keeps the per-user proxy settings.
const INTERNET_SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

/// A host under `.invalid`, which never resolves: a request for it can only
/// arrive anywhere by way of the proxy.
const UNREACHABLE_ORIGIN: &str = "http://prick-system-proxy.invalid";

/// The proxy variables hyper-util reads before it looks at the registry. Any
/// of them set would answer the question this test asks of the registry.
const PROXY_VARIABLES: [&str; 9] = [
    "HTTP_PROXY",
    "http_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
    "REQUEST_METHOD",
];

/// One registry value as it was before the test: present with a value, or absent.
enum Saved {
    Number(&'static str, Option<u32>),
    Text(&'static str, Option<String>),
}

/// Puts the user's proxy settings back the way they were.
struct Restore {
    key: windows_registry::Key,
    saved: Vec<Saved>,
}

impl Restore {
    fn capture(key: windows_registry::Key) -> Self {
        let saved = vec![
            Saved::Number("ProxyEnable", key.get_u32("ProxyEnable").ok()),
            Saved::Text("ProxyServer", key.get_string("ProxyServer").ok()),
            Saved::Text("ProxyOverride", key.get_string("ProxyOverride").ok()),
        ];
        Self { key, saved }
    }
}

impl Drop for Restore {
    fn drop(&mut self) {
        // Best effort, value by value: one that cannot be restored must not
        // stop the others being restored.
        for saved in &self.saved {
            let _ = match saved {
                Saved::Number(name, Some(value)) => self.key.set_u32(name, *value),
                Saved::Text(name, Some(value)) => self.key.set_string(name, value),
                Saved::Number(name, None) | Saved::Text(name, None) => self.key.remove_value(name),
            };
        }
    }
}

#[tokio::test]
#[ignore = "changes the signed-in user's Internet Options proxy while it runs; `mise run test:rust:system-proxy` runs it"]
async fn a_request_goes_through_the_proxy_set_in_internet_options() {
    for name in PROXY_VARIABLES {
        assert!(
            std::env::var_os(name).is_none(),
            "{name} is set, and hyper-util reads it before the registry; unset it to run this test",
        );
    }

    let proxy = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v1/health"))
        .respond_with(ResponseTemplate::new(204))
        .expect(1)
        .mount(&proxy)
        .await;

    let open = || {
        windows_registry::CURRENT_USER
            .create(INTERNET_SETTINGS)
            .expect("the Internet Settings key opens for writing")
    };
    let _restore = Restore::capture(open());
    let key = open();
    key.set_string("ProxyServer", format!("http={}", proxy.address()))
        .expect("ProxyServer is written");
    key.set_string("ProxyOverride", "").expect("ProxyOverride is written");
    key.set_u32("ProxyEnable", 1).expect("ProxyEnable is written");

    // Built after the registry is written: the system proxy is read when the
    // client is.
    let config = Config::new(UNREACHABLE_ORIGIN)
        .with_timeout(Duration::from_secs(10))
        .with_retries(0, Duration::ZERO);
    let client = Client::new(config, Credential::Anonymous).expect("a client builds");
    let url = client.url(&["health"]);

    let received = client
        .fetch(reqwest::Method::GET, &url, Body::None)
        .await
        .expect("the request reaches the proxy rather than failing to resolve the host");
    assert_eq!(received.facts.status, 204);

    let requests = proxy.received_requests().await.expect("requests were recorded");
    assert_eq!(requests.len(), 1, "exactly one request reached the proxy");
    assert_eq!(
        requests[0].url.host_str(),
        Some("prick-system-proxy.invalid"),
        "the proxy was asked for the origin's host, as a forward proxy is",
    );
}
