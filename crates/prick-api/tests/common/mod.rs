//! What the client tests share: every op, called once with sentinel
//! arguments, and the sentinels themselves.
//!
//! `contract.rs` reads the requests these calls make against the spec;
//! `old_server.rs` reads what each call makes of a previous server's answers.
//! One list, so an op added to `ops` is added to both.

use secrecy::SecretString;

use prick_api::ops;
use prick_api::{
    ApiError, BatchRequest, Client, DisplayNameChange, GrantScope, IdentityUpdate, ImportFormat,
    ImportRequest, NewServiceToken, RevealReason, ServiceTokenGrant, WriteMode,
};

/// A project slug. Matches the slug grammar; no route has a literal segment
/// that could collide with it.
pub(crate) const PROJECT: &str = "zzproject";
/// An environment slug.
pub(crate) const ENVIRONMENT: &str = "zzenvironment";
/// A secret key. A valid POSIX environment variable name, and not one of the
/// loader-controlling names `prick_core::keyname` refuses.
pub(crate) const KEY: &str = "ZZKEY";
/// A second key, so a batch can both set and delete without naming one key
/// twice. Body-only; it never reaches a path.
pub(crate) const OTHER_KEY: &str = "ZZOLDKEY";
/// An identity or grant id. A syntactically valid UUIDv7.
pub(crate) const UUID: &str = "00000000-0000-7000-8000-000000000000";

/// A service token's client id. Body-only.
pub(crate) const CLIENT_ID: &str = "e367826f93b8d71185e03fe518aff3b4.access";

/// Every `pub async fn` in `ops`, called once, in the order it is declared.
///
/// The name recorded for a call is `stringify!` of the function that was
/// called, so the label on a failure cannot disagree with what ran.
pub(crate) async fn call_every_op(client: &Client) -> Vec<(&'static str, Result<(), ApiError>)> {
    /// Calls one op and records its name.
    macro_rules! exercise {
        ($called:ident, $op:ident($($argument:expr),* $(,)?)) => {{
            let outcome = ops::$op($($argument),*).await.map(|_| ());
            $called.push((stringify!($op), outcome));
        }};
    }

    let mut called: Vec<(&'static str, Result<(), ApiError>)> = Vec::new();
    let value = SecretString::from("zz-value");
    let batch = BatchRequest {
        mode: WriteMode::Replace,
        set: vec![(KEY, &value)],
        // Keyed by a key that is also in `set`, which is what `BatchBody`
        // refines: a description for a key the batch does not write is a 422,
        // so a contract call that sent one would be recording a request the
        // server refuses.
        descriptions: vec![(KEY, Some("contract test"))],
        delete: vec![OTHER_KEY],
        expected_rev: Some(1),
        reason: Some("contract test"),
    };
    let import = ImportRequest {
        format: ImportFormat::Env,
        content: "ZZKEY=zz-value\n",
        mode: WriteMode::Merge,
        dry_run: true,
        expected_rev: Some(1),
        reason: Some("contract test"),
    };
    let scope = GrantScope::Environment { project: PROJECT, environment: ENVIRONMENT };
    // Both fields at once, so the body check reads both property names off the
    // spec rather than only whichever one a one-field call happened to send.
    let identity = IdentityUpdate {
        display_name: DisplayNameChange::Set("Contract test"),
        disabled: Some(true),
    };

    exercise!(called, health(client));
    exercise!(called, whoami(client));

    exercise!(called, list_projects(client));
    exercise!(called, create_project(client, PROJECT, "Zz", Some("contract test")));
    exercise!(called, get_project(client, PROJECT));
    exercise!(called, update_project(client, PROJECT, Some("Zz"), Some("contract test")));
    exercise!(called, delete_project(client, PROJECT));

    exercise!(called, list_environments(client, PROJECT));
    exercise!(called, get_environment(client, PROJECT, ENVIRONMENT));
    exercise!(
        called,
        create_environment(client, PROJECT, ENVIRONMENT, "Zz", Some("contract test"))
    );
    exercise!(called, delete_environment(client, PROJECT, ENVIRONMENT));

    exercise!(called, list_secrets(client, PROJECT, ENVIRONMENT));
    exercise!(called, reveal_secret(client, PROJECT, ENVIRONMENT, KEY, RevealReason::Run));
    exercise!(called, export_secrets(client, PROJECT, ENVIRONMENT));
    exercise!(called, secret_versions(client, PROJECT, ENVIRONMENT, KEY));
    exercise!(called, write_secrets(client, PROJECT, ENVIRONMENT, &batch));
    exercise!(called, import_secrets(client, PROJECT, ENVIRONMENT, &import));
    exercise!(called, rollback_secret(client, PROJECT, ENVIRONMENT, KEY, 1, Some("contract test")));

    exercise!(called, list_identities(client));
    exercise!(called, update_identity(client, UUID, &identity));
    exercise!(called, explain_identity_permissions(client, UUID));
    exercise!(called, list_unknown_identities(client));
    exercise!(called, list_grants(client));
    exercise!(called, create_grant(client, UUID, "reader", scope, Some(1_760_000_000_000)));
    exercise!(called, revoke_grant(client, UUID));

    exercise!(called, keyring_status(client));
    exercise!(called, rekey_page(client, prick_api::REKEY_MAX_PAGE));

    // Every optional field set, so the body check reads each property name off
    // the spec.
    let token = NewServiceToken {
        name: "Contract test",
        duration: Some("8760h"),
        grant: Some(ServiceTokenGrant {
            role: "reader",
            scope: GrantScope::Environment { project: PROJECT, environment: ENVIRONMENT },
            expires_at: Some(1_760_000_000_000),
        }),
    };
    exercise!(called, capabilities(client));
    exercise!(called, list_service_tokens(client));
    exercise!(called, create_service_token(client, &token));
    exercise!(called, rotate_service_token(client, UUID, Some(3600)));
    exercise!(called, refresh_service_token(client, UUID));
    exercise!(called, revoke_service_token(client, UUID));
    exercise!(called, adopt_service_token(client, CLIENT_ID, Some("Contract test")));
    exercise!(called, reconcile_service_tokens(client, true));

    called
}
