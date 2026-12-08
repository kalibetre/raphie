//! Turning handoff links between runtimes on and off: the paired runtime
//! grants with its own token, the signed-in runtime starts using the grant
//! with its token, against fake web hosts over real HTTP on loopback.

mod support;

use std::sync::Arc;

use raphie_core::auth::MemoryStore;
use raphie_core::engine::{Command, EngineConfig};
use raphie_core::model::{AuthState, Event, Model, Pairing};
use serde_json::json;
use support::{Driver, FakeHost, TOKEN};

const OTHER_TOKEN: &str = "device-token-attic";

/// Signed in to `main` and paired with `other`, its client ready.
fn paired(main: &FakeHost, other: &FakeHost, name: &str) -> Driver {
    let dir = std::env::temp_dir().join(format!("raphie-links-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let config = EngineConfig {
        settings_path: Some(dir.join("settings.json")),
        ..support::fast_config()
    };
    let mut driver = Driver::with_config(Arc::new(MemoryStore::new()), config);
    driver.send(Command::Connect {
        origin: main.origin.clone(),
    });
    driver.until("signed in", |m, _| m.auth == AuthState::SignedIn);
    driver.send(Command::PairRuntime {
        origin: other.origin.clone(),
    });
    driver.until("paired", |m, _| matches!(m.pairing, Pairing::Paired(_)));
    // Its bots listed: its client, with its token, is ready.
    driver.until("its bots", |_, seen| {
        seen.iter()
            .any(|e| matches!(e, Event::Bots { runtime, .. } if runtime == "runtime-b"))
    });
    driver
}

fn other_runtime() -> FakeHost {
    let host = FakeHost::start();
    host.with(|h| {
        h.runtime_id = Some("runtime-b".into());
        h.runtime_name = Some("attic".into());
        h.token = Some(OTHER_TOKEN.into());
    });
    host
}

fn settled(m: &Model) -> bool {
    m.setting_handoff_link.is_none()
}

fn bearer(token: &str) -> Option<String> {
    Some(format!("Bearer {token}"))
}

#[test]
fn turning_a_link_on_grants_it_there_and_uses_it_here() {
    let main = FakeHost::start();
    main.with(|h| h.runtime_name = Some("laptop".into()));
    let other = other_runtime();
    let mut driver = paired(&main, &other, "on");

    driver.model.setting_handoff_link = Some("runtime-b".into());
    driver.send(Command::SetHandoffLink {
        runtime: "runtime-b".into(),
        on: true,
    });
    driver.until("linked", |m, seen| {
        settled(m)
            && seen.iter().any(|e| {
                matches!(e, Event::HandoffLinkSet { runtime, error: None } if runtime == "runtime-b")
            })
    });

    // The paired runtime granted it to the signed-in one, asked with its own token.
    let grants = other.requests("/api/runtime/handoff-links/grants");
    assert_eq!(grants.len(), 1);
    assert_eq!(grants[0].authorization, bearer(OTHER_TOKEN));
    assert_eq!(grants[0].client_marker.as_deref(), Some("web"));
    assert_eq!(
        other.with(|h| h.grant_bodies.clone()),
        vec![json!({ "runtime": { "id": "workspace-1", "name": "laptop" } })]
    );
    // The signed-in runtime uses it at the paired one's address, with the
    // token the grant carried, asked with the signed-in token.
    let used: Vec<_> = main
        .requests("/api/runtime/handoff-links")
        .into_iter()
        .filter(|seen| seen.method == "POST")
        .collect();
    assert_eq!(used.len(), 1);
    assert_eq!(used[0].authorization, bearer(TOKEN));
    assert_eq!(
        main.with(|h| h.link_bodies.clone()),
        vec![json!({ "address": other.origin.as_str(), "token": "link-token-grant-1" })]
    );
    // The settings show it.
    let links = driver.model.handoff_links.clone().unwrap();
    assert_eq!(links.links.len(), 1);
    assert_eq!(links.links[0].runtime.id, "runtime-b");
    assert_eq!(driver.model.handoff_links_error, None);

    // Off again: the signed-in runtime stops using it.
    driver.model.setting_handoff_link = Some("runtime-b".into());
    driver.send(Command::SetHandoffLink {
        runtime: "runtime-b".into(),
        on: false,
    });
    driver.until("unlinked", |m, _| {
        settled(m)
            && m.handoff_links
                .as_ref()
                .is_some_and(|links| links.links.is_empty())
    });
    let removed: Vec<_> = main
        .requests("/api/runtime/handoff-links/grant-1")
        .into_iter()
        .filter(|seen| seen.method == "DELETE")
        .collect();
    assert_eq!(removed.len(), 1);
    assert_eq!(removed[0].authorization, bearer(TOKEN));
    // The paired runtime is asked nothing to turn it off.
    assert!(
        other
            .requests("/api/runtime/handoff-links")
            .iter()
            .all(|seen| seen.method != "DELETE")
    );
}

#[test]
fn a_grant_the_signed_in_runtime_refuses_is_withdrawn_again() {
    let main = FakeHost::start();
    main.with(|h| h.refuse_links = Some("Couldn't reach attic at that address.".into()));
    let other = other_runtime();
    let mut driver = paired(&main, &other, "refused");

    driver.send(Command::SetHandoffLink {
        runtime: "runtime-b".into(),
        on: true,
    });
    driver.until("refused", |m, _| {
        m.handoff_links_error.as_deref() == Some("Couldn't reach attic at that address.")
    });
    let withdrawn: Vec<_> = other
        .requests("/api/runtime/handoff-links/grants/grant-1")
        .into_iter()
        .filter(|seen| seen.method == "DELETE")
        .collect();
    assert_eq!(withdrawn.len(), 1);
    assert_eq!(withdrawn[0].authorization, bearer(OTHER_TOKEN));
    assert!(other.with(|h| h.handoff_grants.is_empty()));
}

#[test]
fn a_link_is_only_turned_on_from_the_signed_in_runtimes_machine() {
    let main = FakeHost::start();
    let other = other_runtime();
    let mut driver = paired(&main, &other, "remote");
    // Pretend the signed-in runtime is reached over the network.
    driver.model.origin =
        Some(raphie_core::origin::Origin::parse("https://raphie.example").unwrap());
    assert!(!driver.model.links_from_here());
    // The fake hosts are on loopback, so the engine itself would allow it.
    driver.model.origin = Some(main.origin.clone());
    assert!(driver.model.links_from_here());
}

#[test]
fn forgetting_a_runtime_turns_its_link_off_first_and_grants_can_be_removed() {
    let main = FakeHost::start();
    let other = other_runtime();
    let mut driver = paired(&main, &other, "forget");
    driver.send(Command::SetHandoffLink {
        runtime: "runtime-b".into(),
        on: true,
    });
    driver.until("linked", |m, _| {
        m.handoff_links
            .as_ref()
            .is_some_and(|links| links.links.len() == 1)
    });

    driver.send(Command::ForgetRuntime {
        origin: other.origin.clone(),
    });
    driver.until("unlinked", |m, _| {
        m.handoff_links
            .as_ref()
            .is_some_and(|links| links.links.is_empty())
    });
    assert!(main.with(|h| h.handoff_links.is_empty()));

    // A grant to another runtime, removed from here.
    main.with(|h| {
        h.handoff_grants.push(json!({
            "id": "g-9", "runtime": { "id": "runtime-c", "name": "studio" },
            "createdAt": 1, "usedAt": null
        }));
    });
    driver.send(Command::LoadHandoffLinks);
    driver.until("listed", |m, _| {
        m.handoff_links
            .as_ref()
            .is_some_and(|links| links.grants.len() == 1)
    });
    driver.model.revoking_grant = Some("g-9".into());
    driver.send(Command::RevokeHandoffGrant { id: "g-9".into() });
    driver.until("removed", |m, _| {
        m.revoking_grant.is_none()
            && m.handoff_links
                .as_ref()
                .is_some_and(|links| links.grants.is_empty())
    });
    assert_eq!(driver.model.handoff_links_error, None);
}
