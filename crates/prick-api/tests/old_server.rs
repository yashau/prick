//! Proof that this client reads what the previous server says.
//!
//! A user's server is often a release behind their `prk`, so every op has to
//! accept the previous release's answers: its fields, its omissions and its
//! error envelopes. `tests/fixtures/responses/<app tag>/` holds that release's
//! own account of them:
//!
//! - `openapi.json`, its spec, copied from the tag;
//! - `captured.json`, what its Worker actually answered on each route the CLI
//!   calls and to the requests it refuses, recorded with
//!   `e2e/capture-responses.ts` against that release's e2e Worker.
//!
//! Every op in `ops` is then called (the same list `contract.rs` uses) against
//! a server that answers each route of the old spec with:
//!
//! 1. the captured answer;
//! 2. an answer built from the old spec with **only the required fields** at
//!    every depth, and `null` wherever a field may be null;
//! 3. an answer built from the old spec with **every field** it declares, none
//!    of them null;
//!
//! and every op must succeed. Then each captured error envelope is served on
//! every route, and every op must fail with the server's own code and the
//! kind its status means.
//!
//! An op whose route the old spec does not have cannot pass, which is the
//! point: the CLI may not depend on a route the previous server lacks.
//!
//! Every release directory present is checked. After an app release, record
//! its answers (see `e2e/capture-responses.ts`) and copy its spec beside them.

mod common;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use prick_api::{Client, Config, Credential};
use prick_core::classify::ErrorKind;
use serde_json::{Map, Value, json};
use wiremock::matchers::{method, path_regex};
use wiremock::{Mock, MockServer, ResponseTemplate};

use common::call_every_op;

/// Ops whose route the capture could not provoke on the e2e Worker, so case 1
/// serves them the spec-built answer instead. `adopt` needs a token Access
/// holds and prick does not; a rekey there meets the harness's deliberately
/// undecryptable row and is captured as an error.
const NOT_CAPTURED: [&str; 2] = ["POST /api/v1/service-tokens/adopt", "POST /api/v1/admin/rekey"];

const METHODS: [&str; 5] = ["get", "post", "put", "patch", "delete"];

/// Every recorded app release, by directory.
fn releases() -> Vec<PathBuf> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/responses");
    let mut found: Vec<PathBuf> = std::fs::read_dir(&root)
        .expect("the fixture tree exists")
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    found.sort();
    assert!(
        found.iter().any(|path| path.ends_with("app-v2026.1119.0")),
        "the previous release's responses are missing"
    );
    found
}

fn fixture(release: &Path, name: &str) -> Value {
    let path = release.join(name);
    let text = std::fs::read_to_string(&path)
        .map_err(|err| format!("{}: {err}", path.display()))
        .expect("the fixture is readable");
    serde_json::from_str(&text).expect("the fixture is JSON")
}

/// One route of the old spec.
struct Route {
    /// `GET /api/v1/projects/{project}`.
    key: String,
    method: String,
    /// The path as a regex: each `{parameter}` one segment.
    pattern: String,
    /// The success status and its JSON schema, if the answer has a body.
    status: u16,
    schema: Option<Value>,
}

fn routes(spec: &Value) -> Vec<Route> {
    let mut routes = Vec::new();
    for (template, item) in spec["paths"].as_object().expect("the spec has paths") {
        for verb in METHODS {
            let Some(operation) = item.get(verb) else { continue };
            let responses = operation["responses"].as_object().expect("responses");
            let (status, response) = responses
                .iter()
                .find(|(status, _)| status.starts_with('2'))
                .expect("every operation has a success response");
            let mut pattern = String::from("^");
            for segment in template.split('/').skip(1) {
                pattern.push('/');
                if segment.starts_with('{') {
                    pattern.push_str("[^/]+");
                } else {
                    // `{key}` is a whole segment; a custom method such as
                    // `secrets:batch` is literal text, `:` included.
                    let literal = segment.split('{').next().unwrap_or(segment);
                    pattern.push_str(&regex_escape(literal));
                    if segment.contains('{') {
                        pattern.push_str("[^/]+");
                    }
                }
            }
            pattern.push('$');
            routes.push(Route {
                key: format!("{} {template}", verb.to_ascii_uppercase()),
                method: verb.to_ascii_uppercase(),
                pattern,
                status: status.parse().expect("a numeric status"),
                schema: response.pointer("/content/application~1json/schema").cloned(),
            });
        }
    }
    routes
}

fn regex_escape(text: &str) -> String {
    text.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                ch.to_string()
            } else {
                format!("\\{ch}")
            }
        })
        .collect()
}

/// An instance of a JSON schema: only what it requires, or everything it
/// declares.
///
/// Arrays carry one element either way, so the elements' own fields are read
/// too. Strings follow the format or pattern where one is a recognisable
/// identifier, so a value the client checks the shape of passes.
fn instance(schema: &Value, full: bool) -> Value {
    if let Some(value) = schema.get("const") {
        return value.clone();
    }
    if let Some(first) = schema.get("enum").and_then(|values| values.get(0)) {
        return first.clone();
    }
    for union in ["anyOf", "oneOf"] {
        if let Some(branches) = schema.get(union).and_then(Value::as_array) {
            let is_null = |branch: &&Value| branch.get("type") == Some(&json!("null"));
            if !full && branches.iter().any(|branch| is_null(&branch)) {
                return Value::Null;
            }
            let branch = branches.iter().find(|branch| !is_null(branch)).unwrap_or(&branches[0]);
            return instance(branch, full);
        }
    }
    let kind = match schema.get("type") {
        Some(Value::Array(kinds)) => {
            if !full && kinds.contains(&json!("null")) {
                return Value::Null;
            }
            kinds.iter().find(|kind| *kind != "null").and_then(Value::as_str).unwrap_or("null")
        }
        Some(Value::String(kind)) => kind.as_str(),
        _ if schema.get("properties").is_some() => "object",
        _ => "null",
    };
    match kind {
        "object" => {
            let required: Vec<&str> = schema
                .get("required")
                .and_then(Value::as_array)
                .map(|names| names.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let mut object = Map::new();
            if let Some(properties) = schema.get("properties").and_then(Value::as_object) {
                for (name, property) in properties {
                    if full || required.contains(&name.as_str()) {
                        object.insert(name.clone(), instance(property, full));
                    }
                }
            }
            if let Some(extra) =
                schema.get("additionalProperties").filter(|extra| extra.is_object())
                && full
            {
                object.insert("ZZ_EXTRA".to_owned(), instance(extra, full));
            }
            Value::Object(object)
        }
        "array" => {
            json!([instance(schema.get("items").unwrap_or(&Value::Null), full)])
        }
        "string" => Value::String(string_for(schema)),
        "integer" | "number" => {
            let floor = schema
                .get("minimum")
                .and_then(Value::as_i64)
                .or_else(|| schema.get("exclusiveMinimum").and_then(Value::as_i64).map(|n| n + 1))
                .unwrap_or(1);
            json!(floor)
        }
        "boolean" => json!(false),
        _ => Value::Null,
    }
}

fn string_for(schema: &Value) -> String {
    let pattern = schema.get("pattern").and_then(Value::as_str).unwrap_or("");
    if pattern.contains("{32}") {
        return "0123456789abcdef0123456789abcdef".to_owned();
    }
    match schema.get("format").and_then(Value::as_str) {
        Some("uuid") => "00000000-0000-7000-8000-000000000000".to_owned(),
        Some("date-time") => "2026-12-11T00:00:00.000Z".to_owned(),
        Some("uri") => "https://prick.example.com".to_owned(),
        _ => {
            let min = schema.get("minLength").and_then(Value::as_u64).unwrap_or(1);
            "a".repeat(usize::try_from(min.max(1)).unwrap_or(1))
        }
    }
}

/// Answers each route with `answer(route)`, and calls every op.
async fn call_with(
    release: &Path,
    answer: impl Fn(&Route) -> ResponseTemplate,
) -> Vec<(&'static str, Result<(), prick_api::ApiError>)> {
    let server = MockServer::start().await;
    for route in routes(&fixture(release, "openapi.json")) {
        Mock::given(method(route.method.as_str()))
            .and(path_regex(route.pattern.as_str()))
            .respond_with(answer(&route))
            .mount(&server)
            .await;
    }
    let config = Config::new(server.uri())
        .with_timeout(Duration::from_secs(5))
        .with_retries(0, Duration::ZERO);
    let client = Client::new(config, Credential::Anonymous).expect("a client");
    call_every_op(&client).await
}

fn template(status: u16, body: Option<&Value>) -> ResponseTemplate {
    let template = ResponseTemplate::new(status).insert_header("x-request-id", "zz-request");
    match body {
        Some(body) => template
            .set_body_raw(serde_json::to_vec(body).expect("serialisable"), "application/json"),
        None => template,
    }
}

fn spec_built(route: &Route, full: bool) -> ResponseTemplate {
    match &route.schema {
        Some(schema) => template(route.status, Some(&instance(schema, full))),
        None => template(route.status, None),
    }
}

fn assert_all_succeed(what: &str, outcomes: &[(&'static str, Result<(), prick_api::ApiError>)]) {
    let failed: Vec<String> = outcomes
        .iter()
        .filter_map(|(op, outcome)| outcome.as_ref().err().map(|err| format!("{op}: {err}")))
        .collect();
    assert!(
        failed.is_empty(),
        "{what}: these ops refuse the previous server's answer:\n{}",
        failed.join("\n")
    );
}

#[tokio::test]
async fn every_op_reads_what_the_previous_server_answered() {
    for release in releases() {
        reads_what_was_captured(&release).await;
    }
}

async fn reads_what_was_captured(release: &Path) {
    let captured = fixture(release, "captured.json");
    let answers: BTreeMap<String, Value> = captured["routes"]
        .as_object()
        .expect("captured routes")
        .iter()
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let outcomes = call_with(release, |route| match answers.get(&route.key) {
        Some(answer) => template(
            u16::try_from(answer["status"].as_u64().expect("a status")).expect("a status"),
            Some(&answer["body"]).filter(|body| !body.is_null()),
        ),
        // An op on a route that has no capture fails on this status, by
        // name, rather than passing on a made-up answer.
        None if NOT_CAPTURED.contains(&route.key.as_str()) => spec_built(route, true),
        None => template(599, None),
    })
    .await;
    assert_all_succeed(&format!("{}: captured", release.display()), &outcomes);
}

#[tokio::test]
async fn every_op_reads_an_answer_with_only_the_required_fields_and_every_null() {
    for release in releases() {
        let outcomes = call_with(&release, |route| spec_built(route, false)).await;
        assert_all_succeed(&format!("{}: required fields only", release.display()), &outcomes);
    }
}

#[tokio::test]
async fn every_op_reads_an_answer_with_every_declared_field() {
    for release in releases() {
        let outcomes = call_with(&release, |route| spec_built(route, true)).await;
        assert_all_succeed(&format!("{}: every field", release.display()), &outcomes);
    }
}

#[tokio::test]
async fn every_op_reports_the_previous_servers_errors_as_it_sent_them() {
    for release in releases() {
        reports_the_captured_errors(&release).await;
    }
}

async fn reports_the_captured_errors(release: &Path) {
    let captured = fixture(release, "captured.json");
    let errors = captured["errors"].as_object().expect("captured errors");
    assert!(errors.len() >= 7, "only {} error envelopes were captured", errors.len());
    for (name, error) in errors {
        let status = u16::try_from(error["status"].as_u64().expect("a status")).expect("a status");
        let code = error["body"]["code"].as_str().expect("an envelope with a code");
        let outcomes = call_with(release, |_| template(status, Some(&error["body"]))).await;
        for (op, outcome) in &outcomes {
            assert!(outcome.is_err(), "{name}: {op} succeeded on an error status");
            let Err(err) = outcome else { continue };
            assert_eq!(err.server_code(), Some(code), "{name}: {op} lost the server's code");
            assert_eq!(err.kind(), ErrorKind::from_status(status), "{name}: {op}");
        }
    }
}
