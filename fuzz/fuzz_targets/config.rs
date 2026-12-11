//! The TOML files prk reads from disk: `config.toml`, `.prick.toml` and
//! `.prick.local.toml`, through the same functions `prk` loads them with.
//!
//! Properties, for every UTF-8 input:
//!
//! 1. `parse_config`, `parse_project_file` and `parse_local_file` return; they
//!    never panic, and neither does validating what they return.
//! 2. A `config.toml` that loads is written back by `serialize_config` as a
//!    file that loads to the same profiles. Every `prk profile` command
//!    rewrites this file, so a value that did not survive the trip would be
//!    changed by a command that did not mean to change it.
//! 3. A project file and a local file that parse are written back by
//!    `serialize_toml` as files that parse to the same contents, and validate
//!    the same way.

#![no_main]

use std::path::Path;

use libfuzzer_sys::fuzz_target;
use prick_auth::profiles::{
    parse_config, parse_local_file, parse_project_file, serialize_config, serialize_toml,
};
use prick_core::profile::ProjectContext;

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else { return };
    let path = Path::new("fuzz.toml");

    if let Ok(config) = parse_config(text, path) {
        let written = serialize_config(&config);
        let reread = parse_config(&written, path).ok();
        assert!(reread.is_some(), "a loaded config.toml does not load once rewritten");
        assert!(reread.as_ref() == Some(&config), "config.toml changes when rewritten");
    }

    let file = parse_project_file(text, path).ok();
    let local = parse_local_file(text, path).ok();

    if let Some(file) = &file {
        let reread = parse_project_file(&serialize_toml(file), path).ok();
        assert!(reread.is_some(), "a .prick.toml does not parse once rewritten");
        assert!(reread.as_ref() == Some(file), ".prick.toml changes when rewritten");
    }
    if let Some(local) = &local {
        let reread = parse_local_file(&serialize_toml(local), path).ok();
        assert!(reread.is_some(), "a .prick.local.toml does not parse once rewritten");
        assert!(reread.as_ref() == Some(local), ".prick.local.toml changes when rewritten");
    }

    if let Some(file) = file {
        let context = ProjectContext {
            path: ".prick.toml".to_owned(),
            file,
            local_path: Some(".prick.local.toml".to_owned()),
            local,
        };
        if context.validate().is_ok() {
            for allow in &context.file.allow {
                assert!(context.allows(&allow.instance), "a listed instance is not allowed");
            }
            let _ = (context.project(), context.env());
        }
    }
});
