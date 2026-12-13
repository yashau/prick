//! Every file a released `prk` wrote is read by this build the way that
//! release read it (AGENTS.md, rule 11).
//!
//! `tests/fixtures/on-disk/<release>/<case>/` holds what that release's own
//! binary wrote -- `config/` is its configuration directory, `project/` the
//! `.prick.toml` and `.prick.local.toml` it pinned -- recorded by
//! `mise run fixtures:disk` from the released binary, never in CI. Beside
//! them, `expect.json` is that binary's own `prk --json profile list`, and
//! `expect-project.json` its `prk --json profile show` from the project: what
//! the release resolved. For each case this build must
//!
//! 1. load the directory and print the same `profile list`, writing nothing;
//! 2. select the same profile from the project, by its allow list;
//! 3. remove every profile in turn, keeping each remaining profile exactly as
//!    it was, and every remaining credential file byte for byte; and
//! 4. leave only files the release can read back: `config.toml` at version 1
//!    and each session file at wire version 1.
//!
//! A release before profiles (2026.1004.0) has no `profile list` to record.
//! Its one session must read as the `default` profile for the URL it holds.
//!
//! A URL form the release refused when typed is recorded as `refused.json`
//! (the form and the release's error) in place of a configuration: that
//! release wrote nothing for it, so there is nothing of it to read.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use serde_json::Value;

/// The latest CLI release, whose fixtures every build must have.
const LATEST: &str = "v2026.1119.0";

/// The fixture tree.
fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/on-disk")
}

/// Every `<release>/<case>` directory, sorted.
fn cases() -> Vec<(String, PathBuf)> {
    let mut found = Vec::new();
    for release in std::fs::read_dir(fixtures()).expect("the fixture tree exists").flatten() {
        if !release.path().is_dir() {
            continue;
        }
        for case in std::fs::read_dir(release.path()).expect("a release directory").flatten() {
            let name = format!(
                "{}/{}",
                release.file_name().to_string_lossy(),
                case.file_name().to_string_lossy()
            );
            found.push((name, case.path()));
        }
    }
    found.sort();
    found
}

/// Copies a directory tree.
fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).expect("a staging directory");
    for entry in std::fs::read_dir(from).expect("a fixture directory").flatten() {
        let target = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_tree(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), &target).expect("a fixture file copies");
        }
    }
}

/// Every file under a directory with its bytes.
fn snapshot(dir: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(next) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&next) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                pending.push(path);
            } else {
                let bytes = std::fs::read(&path).expect("a staged file");
                files.insert(
                    path.strip_prefix(dir).expect("a path under the directory").to_path_buf(),
                    bytes,
                );
            }
        }
    }
    files
}

/// One case, copied somewhere this build may write.
struct Staged {
    _dir: tempfile::TempDir,
    home: PathBuf,
    config: PathBuf,
    project: Option<PathBuf>,
}

fn stage(case: &Path) -> Staged {
    let dir = tempfile::tempdir().expect("a temporary directory");
    let home = dir.path().to_path_buf();
    let config = home.join("config");
    copy_tree(&case.join("config"), &config);
    let project = case.join("project").is_dir().then(|| {
        let project = home.join("project");
        copy_tree(&case.join("project"), &project);
        // `.prick.local.toml` is honoured only where git ignores it. The
        // `.gitignore` saying so is written here rather than kept beside the
        // fixture, where it would make git skip the file it names.
        std::fs::write(project.join(".gitignore"), ".prick.local.toml\n").expect("a .gitignore");
        // With a cleared environment: run from a git hook, this inherits
        // GIT_DIR, and `git init <dir>` would then re-initialise the
        // repository being committed to -- setting `core.bare = true` in its
        // shared config -- instead of creating one here.
        let init = isolated(Command::new("git").args(["init", "--quiet"]).arg(&project), &home)
            .output()
            .expect("git runs");
        assert!(init.status.success(), "git init: {}", String::from_utf8_lossy(&init.stderr));
        assert!(project.join(".git").is_dir(), "git init made no repository in the staged project");
        project
    });
    Staged { _dir: dir, home, config, project }
}

/// A command with nothing of this process's environment but what a program
/// needs to start, and a home of its own.
///
/// Not the rest: under a git hook (`test:rust` runs in pre-push) the
/// environment carries `GIT_DIR`, and a `git init` -- ours, or the `git
/// check-ignore` prk runs -- would act on the repository being pushed. A
/// `git init <dir>` there re-initialises it and sets `core.bare = true` in
/// its config. Windows also needs `SystemRoot` to start most programs.
fn isolated<'a>(command: &'a mut Command, home: &Path) -> &'a mut Command {
    command.env_clear().env("PATH", std::env::var_os("PATH").unwrap_or_default());
    for name in ["SystemRoot", "SYSTEMROOT"] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    command.env("HOME", home).env("USERPROFILE", home)
}

fn prk(staged: &Staged, cwd: &Path, args: &[&str]) -> Output {
    isolated(
        Command::new(env!("CARGO_BIN_EXE_prk"))
            .args(["--no-input", "--color", "never"])
            .args(args)
            .current_dir(cwd),
        &staged.home,
    )
    .env("PRK_CONFIG_DIR", &staged.config)
    .output()
    .expect("the binary under test runs")
}

fn json_of(case: &str, args: &str, output: &Output) -> Value {
    assert!(
        output.status.success(),
        "{case}: prk {args} exited {:?}\n{}",
        output.status.code(),
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout)
        .map_err(|err| format!("{case}: prk {args} printed no JSON: {err}"))
        .expect("JSON on stdout")
}

fn read_json(path: &Path) -> Value {
    let text = std::fs::read_to_string(path).expect("a fixture file is readable");
    serde_json::from_str(&text).expect("a fixture file is JSON")
}

/// The fields the 2026.1119.0 reader requires of a session file, at the wire
/// version it accepts. A file this build leaves behind must still have them.
fn assert_release_reads_session(case: &str, path: &Path) {
    let wire = read_json(path);
    assert_eq!(wire["version"], 1, "{case}: {} is not wire version 1", path.display());
    for field in ["api_url", "issuer", "client_id", "token_endpoint", "access_token"] {
        assert!(wire[field].is_string(), "{case}: {} lacks {field}", path.display());
    }
}

/// What a release before profiles left: one session file, read as `default`.
fn check_pre_profiles(case: &str, staged: &Staged) {
    let session = read_json(&staged.config.join("credentials.json"));
    let before = snapshot(&staged.config);
    let list =
        json_of(case, "profile list", &prk(staged, &staged.home, &["--json", "profile", "list"]));
    let profiles = list.as_array().expect("a list");
    assert_eq!(profiles.len(), 1, "{case}: {list}");
    assert_eq!(profiles[0]["name"], "default", "{case}");
    assert_eq!(profiles[0]["api_url"], session["api_url"], "{case}");
    assert_eq!(profiles[0]["signed_in"], true, "{case}");
    assert_eq!(snapshot(&staged.config), before, "{case}: reading it wrote to it");
}

/// Removes every profile in turn and checks what is left after each.
fn remove_each(case: &str, staged: &Staged, expected: &[Value]) {
    let mut remaining: Vec<Value> = expected.to_vec();
    while let Some(profile) = remaining.first().cloned() {
        let name = profile["name"].as_str().expect("a profile has a name").to_owned();
        let before = snapshot(&staged.config);
        let removed =
            prk(staged, &staged.home, &["profile", "remove", &name, "--yes", "--no-revoke"]);
        assert!(
            removed.status.success(),
            "{case}: profile remove {name} exited {:?}\n{}",
            removed.status.code(),
            String::from_utf8_lossy(&removed.stderr)
        );
        remaining.remove(0);

        let after = snapshot(&staged.config);
        let config = String::from_utf8(after[Path::new("config.toml")].clone())
            .expect("config.toml is UTF-8");
        assert!(
            config.lines().any(|line| line == "version = 1"),
            "{case}: after removing {name}, config.toml is no longer version 1:\n{config}"
        );
        // A session file is either untouched or gone; this build never
        // rewrites another profile's.
        for (path, bytes) in &after {
            if path.extension().is_some_and(|ext| ext == "json") {
                assert_eq!(before.get(path), Some(bytes), "{case}: {} changed", path.display());
                assert_release_reads_session(case, &staged.config.join(path));
            }
        }

        let list = json_of(
            case,
            "profile list",
            &prk(staged, &staged.home, &["--json", "profile", "list"]),
        );
        let listed: BTreeMap<String, Value> = list
            .as_array()
            .expect("a list")
            .iter()
            .map(|entry| {
                (entry["name"].as_str().expect("a profile has a name").to_owned(), entry.clone())
            })
            .collect();
        assert_eq!(listed.len(), remaining.len(), "{case}: after removing {name}: {list}");
        for profile in &remaining {
            let now = &listed[profile["name"].as_str().expect("a profile has a name")];
            // `default` moves when the default profile is the one removed;
            // everything else about a remaining profile stays as it was.
            for (field, value) in profile.as_object().expect("a profile is an object") {
                if field != "default" {
                    assert_eq!(
                        &now[field], value,
                        "{case}: {field} of {} changed",
                        profile["name"]
                    );
                }
            }
        }
    }
}

#[test]
fn every_released_layout_reads_as_its_release_read_it() {
    let cases = cases();
    assert!(
        cases.iter().any(|(name, _)| name.starts_with(&format!("{LATEST}/"))),
        "the latest release's fixtures are missing"
    );
    for (case, dir) in &cases {
        if dir.join("refused.json").exists() {
            assert!(!dir.join("config").exists(), "{case}: a refused form with a configuration");
            continue;
        }
        let staged = stage(dir);
        let expect = dir.join("expect.json");
        if !expect.exists() {
            check_pre_profiles(case, &staged);
            continue;
        }

        // 1. The same profiles, and reading writes nothing.
        let before = snapshot(&staged.config);
        let list = json_of(
            case,
            "profile list",
            &prk(&staged, &staged.home, &["--json", "profile", "list"]),
        );
        let expected = read_json(&expect);
        assert_eq!(list, expected, "{case}: `profile list` differs from the release's");
        assert_eq!(snapshot(&staged.config), before, "{case}: reading it wrote to it");

        // 2. The project selects the same deployment, from the files that
        // selected it then: a fixture that lost its local file would compare
        // against a different question.
        if let Some(project) = &staged.project {
            let expected_project = read_json(&dir.join("expect-project.json"));
            if expected_project["source"] == "local_file" {
                assert!(
                    project.join(".prick.local.toml").is_file(),
                    "{case}: the release chose by .prick.local.toml, which the fixture lacks"
                );
            }
            let shown = json_of(
                case,
                "profile show",
                &prk(&staged, project, &["--json", "profile", "show"]),
            );
            assert_eq!(
                shown, expected_project,
                "{case}: the project selects a different profile than the release did"
            );
        }

        // 3 and 4.
        remove_each(case, &staged, expected.as_array().unwrap());
    }
}

#[test]
fn a_session_this_build_writes_is_the_one_each_release_wrote() {
    // The release reads its own files, so a session this build saves -- after a
    // refresh, say -- has to come out as the same document: same fields, same
    // values, same wire version. Anything else is a file the previous release
    // may not be able to read.
    let mut checked = 0;
    for (case, dir) in cases() {
        let config = dir.join("config");
        let mut sessions = vec![config.join("credentials.json")];
        if let Ok(entries) = std::fs::read_dir(config.join("credentials")) {
            sessions.extend(entries.flatten().map(|entry| entry.path()));
        }
        for written in sessions.into_iter().filter(|path| path.exists()) {
            let from = tempfile::tempdir().unwrap();
            std::fs::copy(&written, from.path().join("credentials.json")).unwrap();
            let session =
                prick_auth::TokenStore::in_dir(from.path(), prick_auth::StorageBackend::File)
                    .load()
                    .unwrap_or_else(|err| panic!("{case}: {}: {err}", written.display()))
                    .expect("a session");

            let to = tempfile::tempdir().unwrap();
            let store = prick_auth::TokenStore::in_dir(to.path(), prick_auth::StorageBackend::File);
            store.save(&session).unwrap();
            assert_eq!(
                read_json(&store.path()),
                read_json(&written),
                "{case}: {} is written back differently",
                written.display()
            );
            checked += 1;
        }
    }
    assert!(checked >= 5, "only {checked} session files were checked");
}

#[test]
fn every_url_form_on_the_list_has_a_fixture_from_each_release_with_profiles() {
    // A new line in urls.txt is a case only once `mise run fixtures:disk` has
    // recorded it, as what the release stored or as its refusal; this is what
    // says it has not been.
    let urls = std::fs::read_to_string(fixtures().join("urls.txt")).unwrap();
    let forms = urls
        .lines()
        .filter(|line| !line.trim().is_empty() && !line.trim_start().starts_with('#'))
        .count();
    let cases = cases();
    let releases: BTreeSet<&str> = cases
        .iter()
        .filter(|(name, _)| name.contains("/url-"))
        .filter_map(|(name, _)| name.split('/').next())
        .collect();
    assert!(releases.contains(LATEST), "the latest release recorded no URL form");
    for release in releases {
        let prefix = format!("{release}/url-");
        let recorded = cases.iter().filter(|(name, _)| name.starts_with(&prefix)).count();
        assert_eq!(recorded, forms, "{release}: urls.txt and the recorded url-* cases disagree");
    }
}
