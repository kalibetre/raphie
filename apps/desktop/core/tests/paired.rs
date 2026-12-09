//! Pairing other runtimes beside the one the app signed in to, against fake
//! web hosts over real HTTP on loopback.

mod support;

use std::sync::Arc;

use raphie_core::auth::{MemoryStore, TokenStore};
use raphie_core::engine::{Command, EngineConfig};
use std::time::Duration;

use raphie_core::model::{AuthState, Event, Pairing};
use raphie_core::settings::Settings;
use support::{Driver, FIRST_BOT, FakeHost, TOKEN};

/// Signed in to `main`, with settings kept at `path`.
fn signed_in(main: &FakeHost, store: &MemoryStore, path: &std::path::Path) -> Driver {
    let config = EngineConfig {
        settings_path: Some(path.to_owned()),
        ..support::fast_config()
    };
    let mut driver = Driver::with_config(Arc::new(store.clone()), config);
    driver.send(Command::Connect {
        origin: main.origin.clone(),
    });
    driver.until("signed in", |m, _| m.auth == AuthState::SignedIn);
    driver
}

fn settings_file(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("raphie-paired-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    dir.join("settings.json")
}

fn other_runtime() -> FakeHost {
    let host = FakeHost::start();
    host.with(|h| {
        h.runtime_id = Some("runtime-b".into());
        h.runtime_name = Some("attic".into());
        h.pending_polls = 1;
    });
    host
}

#[test]
fn another_runtime_is_paired_with_its_own_token_and_kept_across_launches() {
    let main = FakeHost::start();
    let other = other_runtime();
    let store = MemoryStore::new();
    let path = settings_file("pair");
    let mut driver = signed_in(&main, &store, &path);

    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until(
        "the code to approve there",
        |m, _| matches!(&m.pairing, Pairing::Approve { code, .. } if code.user_code == "WXYZ-1234"),
    );
    driver.until("paired", |m, _| {
        m.pairing == Pairing::Paired("attic".into())
    });
    let runtimes = driver.model.paired_runtimes.clone().unwrap();
    assert_eq!(runtimes.len(), 1);
    assert_eq!(runtimes[0].origin, other.origin);
    assert_eq!(runtimes[0].id, "runtime-b");
    assert!(runtimes[0].paired);
    // Its token is its own, kept under its address.
    assert!(store.load(&other.origin).unwrap().is_some());
    // Asked as a device: no browser credentials.
    for seen in other.requests("/api/auth/device") {
        assert!(seen.authorization.is_none() && !seen.cookie && !seen.origin_header);
    }

    // The next launch knows it without asking.
    let saved = Settings::load(&path);
    assert_eq!(saved.paired.len(), 1);
    assert_eq!(saved.paired[0].id, "runtime-b");
    drop(driver);
    let mut again = signed_in(&main, &store, &path);
    again.send(Command::LoadPairedRuntimes);
    again.until("checked", |m, _| {
        m.paired_runtimes
            .as_ref()
            .is_some_and(|r| r.len() == 1 && r[0].paired)
    });
    // The check asked with that runtime's token.
    assert!(
        other
            .requests("/api/runtime")
            .iter()
            .any(|seen| { seen.authorization.as_deref() == Some(&*format!("Bearer {TOKEN}")) })
    );
}

#[test]
fn neither_the_signed_in_runtime_nor_one_paired_elsewhere_can_be_paired() {
    let main = FakeHost::start();
    let store = MemoryStore::new();
    let path = settings_file("refuse");
    let mut driver = signed_in(&main, &store, &path);

    // Its own address.
    driver.send(Command::PairRuntime {
        origin: main.origin.clone(),
    });
    driver.until("refused", |m, _| matches!(m.pairing, Pairing::Failed(_)));

    // The same runtime at another address: it reports the same identity.
    let alias = FakeHost::start();
    driver.send(Command::PairRuntime {
        origin: alias.origin.clone(),
    });
    driver.until("refused after approval", |m, _| {
        matches!(&m.pairing, Pairing::Failed(message) if message.contains("signed in to") && message.contains("Disconnect the newest one"))
    });
    assert!(store.load(&alias.origin).unwrap().is_none());

    // A runtime already paired elsewhere.
    let first = other_runtime();
    driver.send(Command::PairRuntime {
        origin: first.origin.clone(),
    });
    driver.until("paired", |m, _| matches!(m.pairing, Pairing::Paired(_)));
    let second = other_runtime();
    driver.send(Command::PairRuntime {
        origin: second.origin.clone(),
    });
    driver.until(
        "refused",
        |m, _| matches!(&m.pairing, Pairing::Failed(message) if message.contains("already paired")),
    );
    assert_eq!(driver.model.paired_runtimes.as_ref().unwrap().len(), 1);
}

#[test]
fn a_runtime_that_refuses_the_app_asks_to_be_paired_again_and_one_forgotten_is_gone() {
    let main = FakeHost::start();
    let other = other_runtime();
    let store = MemoryStore::new();
    let path = settings_file("forget");
    let mut driver = signed_in(&main, &store, &path);
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until("paired", |m, _| matches!(m.pairing, Pairing::Paired(_)));

    // Away is not a refusal.
    other.with(|h| h.runtime_down = true);
    driver.send(Command::LoadPairedRuntimes);
    driver.until("checked while away", |m, seen| {
        seen.iter()
            .filter(|e| matches!(e, Event::PairedRuntimes(_)))
            .count()
            >= 3
            && m.paired_runtimes
                .as_ref()
                .is_some_and(|r| r.len() == 1 && r[0].paired)
    });
    other.with(|h| h.runtime_down = false);

    // Disconnected there.
    other.with(|h| h.revoked = true);
    driver.send(Command::LoadPairedRuntimes);
    driver.until("no longer paired", |m, _| {
        m.paired_runtimes
            .as_ref()
            .is_some_and(|r| r.len() == 1 && !r[0].paired)
    });
    // Signed in still: only that runtime refused.
    assert_eq!(driver.model.auth, AuthState::SignedIn);

    driver.send(Command::ForgetRuntime {
        origin: other.origin.clone(),
    });
    driver.until("forgotten", |m, _| {
        m.paired_runtimes.as_ref().is_some_and(Vec::is_empty)
    });
    for _ in 0..100 {
        if store.load(&other.origin).unwrap().is_none() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(store.load(&other.origin).unwrap().is_none());
    assert!(Settings::load(&path).paired.is_empty());
    // The signed-in runtime's token is untouched.
    assert!(store.load(&main.origin).unwrap().is_some());
}

#[test]
fn a_denied_code_says_so_and_cancelling_stops_waiting() {
    let main = FakeHost::start();
    let other = other_runtime();
    let store = MemoryStore::new();
    let mut driver = signed_in(&main, &store, &settings_file("deny"));
    other.with(|h| h.deny = true);
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until(
        "denied",
        |m, _| matches!(&m.pairing, Pairing::Failed(message) if message.contains("denied")),
    );

    other.with(|h| {
        h.deny = false;
        h.pending_polls = 10_000;
    });
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until("waiting", |m, _| {
        matches!(m.pairing, Pairing::Approve { .. })
    });
    driver.send(Command::CancelPairing);
    driver.until("stopped", |m, _| m.pairing == Pairing::Idle);
    let polls = other.requests("/api/auth/device/token").len();
    std::thread::sleep(std::time::Duration::from_millis(100));
    assert_eq!(other.requests("/api/auth/device/token").len(), polls);
}

fn lists(seen: &[Event]) -> usize {
    seen.iter()
        .filter(|e| matches!(e, Event::PairedRuntimes(_)))
        .count()
}

fn listed(m: &raphie_core::model::Model) -> Vec<String> {
    m.paired_runtimes
        .as_ref()
        .map(|r| r.iter().map(|runtime| runtime.id.clone()).collect())
        .unwrap_or_default()
}

#[test]
fn a_slow_check_neither_brings_back_a_forgotten_runtime_nor_drops_a_new_one() {
    let main = FakeHost::start();
    let slow = other_runtime();
    let store = MemoryStore::new();
    let path = settings_file("overlap");
    let mut driver = signed_in(&main, &store, &path);
    driver.send(Command::PairRuntime {
        origin: slow.origin.clone(),
    });
    driver.until("paired", |m, _| matches!(m.pairing, Pairing::Paired(_)));

    // A check that takes a while to hear back.
    slow.with(|h| h.runtime_delay = Some(Duration::from_millis(500)));
    let asked = slow.requests("/api/runtime").len();
    driver.send(Command::LoadPairedRuntimes);
    for _ in 0..200 {
        if slow.requests("/api/runtime").len() > asked {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    let before = lists(&driver.seen);

    // Meanwhile: forget the one being checked, and pair another.
    driver.send(Command::ForgetRuntime {
        origin: slow.origin.clone(),
    });
    let fresh = FakeHost::start();
    fresh.with(|h| {
        h.runtime_id = Some("runtime-c".into());
        h.runtime_name = Some("studio".into());
    });
    driver.send(Command::PairRuntime {
        origin: fresh.origin.clone(),
    });
    driver.until("paired again", |m, _| {
        m.pairing == Pairing::Paired("studio".into())
    });
    // The check lands: forget, pair and check each listed once more.
    driver.until("the check landed", |_, seen| lists(seen) >= before + 3);
    assert_eq!(listed(&driver.model), vec!["runtime-c".to_owned()]);
    let saved = Settings::load(&path);
    assert_eq!(saved.paired.len(), 1);
    assert_eq!(saved.paired[0].id, "runtime-c");
}

#[test]
fn a_paired_runtime_signed_in_to_leaves_the_list_and_keeps_its_token() {
    let main = FakeHost::start();
    let other = other_runtime();
    let store = MemoryStore::new();
    let path = settings_file("main");
    let mut driver = signed_in(&main, &store, &path);
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until("paired", |m, _| matches!(m.pairing, Pairing::Paired(_)));

    // Connect to it: its token signs in without asking.
    driver.send(Command::ChangeAddress);
    driver.until("signed out", |m, _| m.auth != AuthState::SignedIn);
    driver.send(Command::Connect {
        origin: other.origin.clone(),
    });
    // Signing out empties the list too: wait for the engine to send the
    // list without it, which it saves first.
    driver.until("signed in there, and gone from the list", |m, _| {
        m.auth == AuthState::SignedIn && m.paired_runtimes.as_ref().is_some_and(Vec::is_empty)
    });
    assert!(Settings::load(&path).paired.is_empty());

    // Forgetting it there anyway leaves the sign-in's token alone.
    driver.send(Command::ForgetRuntime {
        origin: other.origin.clone(),
    });
    std::thread::sleep(Duration::from_millis(100));
    assert!(store.load(&other.origin).unwrap().is_some());
}

#[test]
fn cancelling_after_approval_still_lists_the_runtime_it_keeps_a_token_for() {
    let main = FakeHost::start();
    let other = other_runtime();
    other.with(|h| {
        h.pending_polls = 0;
        h.runtime_delay = Some(Duration::from_millis(300));
    });
    let store = MemoryStore::new();
    let mut driver = signed_in(&main, &store, &settings_file("late"));
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    // Approved there; asking which runtime it is takes a while.
    driver.until("approved", |_, _| {
        !other.requests("/api/runtime").is_empty()
    });
    driver.send(Command::CancelPairing);
    driver.until("listed", |m, _| listed(m) == vec!["runtime-b".to_owned()]);
    // The dialog stays closed: no word about it.
    assert_eq!(driver.model.pairing, Pairing::Idle);
    assert!(store.load(&other.origin).unwrap().is_some());
}

#[test]
fn pairing_waits_to_know_which_runtime_this_app_signed_in_to() {
    let main = FakeHost::start();
    main.with(|h| h.runtime_down = true);
    let other = other_runtime();
    let store = MemoryStore::new();
    let mut driver = signed_in(&main, &store, &settings_file("unknown"));
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until(
        "refused before asking",
        |m, _| matches!(&m.pairing, Pairing::Failed(message) if message.contains("not answering")),
    );
    assert!(other.requests("/api/auth/device/code").is_empty());
}

#[test]
fn a_paired_runtimes_bots_join_the_team_and_are_asked_there() {
    // This app's own runtime runs one bot; the paired one runs the fake's
    // usual two, so the first bot's routes are served there.
    let main = FakeHost::start();
    main.with(|h| {
        h.bots = Some(vec![serde_json::json!({
            "id": "b-home", "name": "Home", "description": "", "personality": "",
            "color": null, "revision": 1, "createdAt": 1, "updatedAt": 1
        })])
    });
    let other = other_runtime();
    let store = MemoryStore::new();
    let path = settings_file("team");
    let config = EngineConfig {
        settings_path: Some(path.clone()),
        reach_every: Duration::from_millis(40),
        ..support::fast_config()
    };
    let mut driver = Driver::with_config(Arc::new(store.clone()), config);
    driver.send(Command::Connect {
        origin: main.origin.clone(),
    });
    driver.until("signed in", |m, _| m.auth == AuthState::SignedIn);
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until("paired", |m, _| matches!(m.pairing, Pairing::Paired(_)));

    // One team: this runtime's bot first, then the paired runtime's.
    driver.until("the team", |m, _| m.bots.len() == 3);
    let ids: Vec<&str> = driver.model.bots.iter().map(|b| b.id.as_str()).collect();
    assert_eq!(ids, ["b-home", FIRST_BOT, "b-research"]);
    assert_eq!(driver.model.runtime_of("b-home"), "");
    assert_eq!(driver.model.runtime_of(FIRST_BOT), "runtime-b");

    // Opening one of its bots asks that runtime, with that runtime's token.
    driver.send(Command::SelectBot {
        bot_id: FIRST_BOT.into(),
    });
    driver.until("its sessions", |m, _| {
        m.bot_id.as_deref() == Some(FIRST_BOT) && m.sessions_loaded
    });
    assert!(!other.requests("/api/sessions/events").is_empty());
    assert!(main.requests("/api/sessions/events").is_empty());

    // A bot created there is created there.
    driver.send(Command::CreateBot {
        bot: raphie_core::contracts::NewBot {
            name: "Archivist".into(),
            description: "Files things".into(),
            personality: "Be tidy.".into(),
            reply_style: Default::default(),
            self_updates: None,
            color: None,
            owner_from: None,
        },
        runtime: "runtime-b".into(),
    });
    driver.until("created there", |m, _| {
        m.bots
            .iter()
            .any(|bot| bot.name == "Archivist" && m.runtime_of(&bot.id) == "runtime-b")
    });
    assert_eq!(other.with(|h| h.bot_creates.len()), 1);
    assert_eq!(main.with(|h| h.bot_creates.len()), 0);

    // Away: only its bots are offline.
    other.with(|h| h.runtime_down = true);
    driver.until("its bots offline", |m, _| {
        !m.bot_reachable(FIRST_BOT) && m.bot_reachable("b-home")
    });
    other.with(|h| h.runtime_down = false);
    driver.until("back", |m, _| m.bot_reachable(FIRST_BOT));

    // Refusing this app there asks to pair it again, and signs nothing out.
    other.with(|h| h.revoked = true);
    driver.until("refused", |m, _| {
        m.paired_runtimes
            .as_ref()
            .is_some_and(|r| r.len() == 1 && !r[0].paired)
            && !m.bot_reachable(FIRST_BOT)
    });
    assert_eq!(driver.model.auth, AuthState::SignedIn);

    // Forgotten: its bots leave the team.
    driver.send(Command::ForgetRuntime {
        origin: other.origin.clone(),
    });
    driver.until("only this runtime's", |m, _| {
        m.bots.iter().map(|b| b.id.as_str()).collect::<Vec<_>>() == ["b-home"]
    });
}

#[test]
fn each_runtime_says_which_release_it_runs() {
    // The signed-in runtime says it; one older than the handshake is known
    // by its web host's release instead.
    let main = FakeHost::start();
    main.with(|h| h.runtime_version = Some("v0.6.0".into()));
    let other = other_runtime();
    other.with(|h| h.version = Some("v0.4.2".into()));
    let store = MemoryStore::new();
    let config = EngineConfig {
        settings_path: Some(settings_file("versions")),
        // Checked often, so a restart shows up within the test.
        reach_every: Duration::from_millis(100),
        ..support::fast_config()
    };
    let mut driver = Driver::with_config(Arc::new(store.clone()), config);
    driver.send(Command::Connect {
        origin: main.origin.clone(),
    });
    driver.until("signed in", |m, _| m.auth == AuthState::SignedIn);
    driver.until("the runtime's release", |m, _| {
        m.main_runtime_version() == Some("v0.6.0")
    });

    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until("paired", |m, _| {
        m.pairing == Pairing::Paired("attic".into())
    });
    driver.until("the paired runtime's release", |m, _| {
        m.runtime_versions.get("runtime-b").map(String::as_str) == Some("v0.4.2")
    });

    // Updated, which restarts it: back up, it says its release itself.
    other.with(|h| h.runtime_down = true);
    driver.until("down for the update", |m, _| {
        m.runtimes_down.contains("runtime-b")
    });
    other.with(|h| {
        h.runtime_down = false;
        h.runtime_version = Some("v0.6.1".into());
    });
    driver.until("its new release", |m, _| {
        m.runtime_versions.get("runtime-b").map(String::as_str) == Some("v0.6.1")
    });
}
