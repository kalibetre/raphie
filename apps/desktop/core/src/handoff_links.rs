//! Handoff links between runtimes: which paired runtimes the signed-in
//! runtime's bots may hand tasks to, which runtimes may hand tasks to its
//! bots, and turning a link on or off.
//!
//! Mirrors `apps/web/src/domains/settings/application/handoff-links.ts`
//! for what Settings → Account says, and `linkRuntime` / `unlinkRuntime`
//! in `apps/web/src/infrastructure/http/paired-runtime-routes.server.ts`
//! for the requests. The web host turns a link on for its browsers; this
//! app holds a token for both runtimes, so it asks each itself. The grant's
//! token passes straight from one runtime to the other and is never kept.

use crate::api::{ApiClient, ApiError};
use crate::contracts::{HandoffGrant, HandoffLink, HandoffLinkState, RuntimeRef};
use crate::model::PairedRuntimeView;

/// One paired runtime as the settings show it: whether the signed-in
/// runtime's bots may hand it tasks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkRow<'a> {
    pub runtime: RowRuntime<'a>,
    pub link: Option<&'a HandoffLink>,
}

/// The runtime a row names. `paired` is false for a runtime this app isn't
/// paired with, or one that refused it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RowRuntime<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub paired: bool,
}

/// Every paired runtime with the link the signed-in runtime holds to it,
/// then links to runtimes this app isn't paired with, which can only be
/// turned off here.
pub fn link_rows<'a>(
    runtimes: &'a [PairedRuntimeView],
    links: &'a [HandoffLink],
) -> Vec<LinkRow<'a>> {
    let paired = runtimes.iter().map(|runtime| LinkRow {
        runtime: RowRuntime {
            id: &runtime.id,
            name: &runtime.name,
            paired: runtime.paired,
        },
        link: links.iter().find(|link| link.runtime.id == runtime.id),
    });
    let unpaired = links
        .iter()
        .filter(|link| !runtimes.iter().any(|runtime| runtime.id == link.runtime.id))
        .map(|link| LinkRow {
            runtime: RowRuntime {
                id: &link.runtime.id,
                name: &link.runtime.name,
                paired: false,
            },
            link: Some(link),
        });
    paired.chain(unpaired).collect()
}

/// What a link's row says under the runtime's name.
pub fn link_status(row: &LinkRow<'_>) -> String {
    let name = row.runtime.name;
    let Some(link) = row.link else {
        return if row.runtime.paired {
            format!("Your bots here can’t hand tasks to {name}’s bots.")
        } else {
            format!("{name} no longer accepts this app. Pair it again first.")
        };
    };
    let bots = match link.bots.len() {
        1 => "1 bot".to_owned(),
        count => format!("{count} bots"),
    };
    match link.state {
        HandoffLinkState::Refused => {
            format!("{name} no longer accepts tasks from here. Turn this off and on again.")
        }
        HandoffLinkState::Unreachable => {
            format!("Can’t reach {name} right now; tasks for its {bots} wait until it’s back.")
        }
        HandoffLinkState::Reachable | HandoffLinkState::Unknown => {
            format!("Your bots here can hand tasks to its {bots}.")
        }
    }
}

/// What a link's row says when this app can't turn links on: it reaches
/// the signed-in runtime over the network, so the address it knows a
/// paired runtime by may not work from that runtime's machine.
pub const LINK_FROM_HOME: &str =
    "Turn this on from a client on the machine whose bots hand the tasks.";

/// What a grant's row says: who may hand tasks to the signed-in runtime's
/// bots, and when it last did. `long` writes a time more than an hour ago.
pub fn grant_status(grant: &HandoffGrant, now: i64, long: impl Fn(i64) -> String) -> String {
    let Some(used) = grant.used_at else {
        return "Hasn’t handed anything over yet.".to_owned();
    };
    let minutes = ((now - used) as f64 / 60_000.0).round() as i64;
    if minutes < 1 {
        "Last in touch just now.".to_owned()
    } else if minutes < 60 {
        format!("Last in touch {minutes} min ago.")
    } else {
        format!("Last in touch {}.", long(used))
    }
}

/// Lets the runtime behind `home` hand tasks to the bots of the paired
/// runtime behind `paired`: `paired` grants a link, with its own token, and
/// `home` starts using it at the address this app reaches `paired` by. A
/// grant `home` refuses is withdrawn again.
pub(crate) async fn link(
    home: &ApiClient,
    paired: &ApiClient,
    name: &str,
) -> Result<HandoffLink, LinkError> {
    let didnt_grant =
        |error: String| LinkError::Failed(format!("{name} didn't grant the link: {error}"));
    let info = home.runtime_info().await.map_err(LinkError::home)?;
    let Some(identity) = info.identity else {
        return Err(LinkError::Failed(
            "This runtime didn't say who it is.".to_owned(),
        ));
    };
    let this = RuntimeRef {
        id: identity.id,
        name: info
            .name
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "Raphie".to_owned()),
    };
    let issued = paired
        .grant_handoff_link(&this)
        .await
        .map_err(|error| match error {
            ApiError::Unauthenticated => LinkError::PairedRefused,
            error => didnt_grant(error.to_string()),
        })?;
    match home
        .create_handoff_link(paired.origin().as_str(), &issued.token)
        .await
    {
        Ok(link) => Ok(link),
        Err(error) => {
            // Unused, the grant is withdrawn again.
            let _ = paired.revoke_handoff_grant(&issued.grant.id).await;
            Err(LinkError::home(error))
        }
    }
}

/// Stops the runtime behind `home` handing tasks to the runtime `runtime_id`.
pub(crate) async fn unlink(home: &ApiClient, runtime_id: &str) -> Result<(), LinkError> {
    let links = home.handoff_links().await.map_err(LinkError::home)?;
    if let Some(link) = links
        .links
        .iter()
        .find(|link| link.runtime.id == runtime_id)
    {
        home.delete_handoff_link(&link.id)
            .await
            .map_err(LinkError::home)?;
    }
    Ok(())
}

/// Why turning a link on or off failed.
#[derive(Debug)]
pub(crate) enum LinkError {
    /// The signed-in runtime refused this app's token.
    SignedOut,
    /// The paired runtime refused this app's token.
    PairedRefused,
    Failed(String),
}

impl LinkError {
    fn home(error: ApiError) -> LinkError {
        match error {
            ApiError::Unauthenticated => LinkError::SignedOut,
            error => LinkError::Failed(error.to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::origin::Origin;

    fn runtime(paired: bool) -> PairedRuntimeView {
        PairedRuntimeView {
            origin: Origin::parse("https://homelab.example").unwrap(),
            id: "homelab-id".into(),
            name: "homelab".into(),
            paired,
        }
    }

    fn link(state: &str, bots: usize) -> HandoffLink {
        serde_json::from_value(serde_json::json!({
            "id": "g",
            "runtime": { "id": "homelab-id", "name": "homelab" },
            "address": "https://homelab.example",
            "state": state,
            "checkedAt": 1,
            "bots": (0..bots).map(|i| serde_json::json!({ "id": i.to_string(), "name": "Bot" })).collect::<Vec<_>>(),
        }))
        .unwrap()
    }

    // The same cases as apps/web/test/handoff-runtimes.test.ts.
    #[test]
    fn each_paired_runtime_shows_whether_its_bots_may_be_handed_tasks() {
        let runtimes = [runtime(true)];
        let none: [HandoffLink; 0] = [];
        let rows = link_rows(&runtimes, &none);
        assert!(link_status(&rows[0]).contains("can’t hand tasks"));
        let links = [link("reachable", 1)];
        let rows = link_rows(&runtimes, &links);
        assert_eq!(
            link_status(&rows[0]),
            "Your bots here can hand tasks to its 1 bot."
        );
        let away = link("unreachable", 2);
        assert_eq!(
            link_status(&LinkRow {
                runtime: rows[0].runtime,
                link: Some(&away),
            }),
            "Can’t reach homelab right now; tasks for its 2 bots wait until it’s back."
        );
        let refused = link("refused", 1);
        assert!(
            link_status(&LinkRow {
                runtime: rows[0].runtime,
                link: Some(&refused),
            })
            .contains("no longer accepts")
        );
        let gone = [runtime(false)];
        assert!(link_status(&link_rows(&gone, &none)[0]).contains("Pair it again first."));
    }

    #[test]
    fn a_link_to_a_runtime_this_app_isnt_paired_with_is_listed_to_turn_off() {
        let links = [link("reachable", 1)];
        let rows = link_rows(&[], &links);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].runtime.name, "homelab");
        assert!(!rows[0].runtime.paired);
        assert!(rows[0].link.is_some());
    }

    #[test]
    fn a_grant_says_when_it_was_last_used() {
        let grant = |used: Option<i64>| HandoffGrant {
            id: "g".into(),
            runtime: RuntimeRef {
                id: "r".into(),
                name: "laptop".into(),
            },
            created_at: 0,
            used_at: used,
        };
        let long = |_| "8 Dec, 09:00".to_owned();
        let now = 10 * 60 * 60_000;
        assert_eq!(
            grant_status(&grant(None), now, long),
            "Hasn’t handed anything over yet."
        );
        assert_eq!(
            grant_status(&grant(Some(now - 10_000)), now, long),
            "Last in touch just now."
        );
        assert_eq!(
            grant_status(&grant(Some(now - 5 * 60_000)), now, long),
            "Last in touch 5 min ago."
        );
        assert_eq!(
            grant_status(&grant(Some(now - 3 * 60 * 60_000)), now, long),
            "Last in touch 8 Dec, 09:00."
        );
    }

    #[test]
    fn links_and_grants_decode_with_the_token_kept_out_of_sight() {
        let issued: crate::contracts::IssuedHandoffGrant =
            serde_json::from_value(serde_json::json!({
                "grant": {
                    "id": "g-1", "runtime": { "id": "laptop-id", "name": "laptop" },
                    "createdAt": 5, "usedAt": null
                },
                "token": "hl_secret"
            }))
            .unwrap();
        assert_eq!(issued.grant.used_at, None);
        assert_eq!(issued.token.expose(), "hl_secret");
        assert!(!format!("{issued:?}").contains("hl_secret"));
        let links: crate::contracts::HandoffLinks = serde_json::from_value(serde_json::json!({
            "links": [{
                "id": "g-2", "runtime": { "id": "r", "name": "attic" },
                "address": "https://attic.example", "state": "somewhere-new",
                "checkedAt": null, "bots": []
            }],
            "grants": []
        }))
        .unwrap();
        assert_eq!(links.links[0].state, HandoffLinkState::Unknown);
        assert_eq!(links.links[0].checked_at, None);
    }
}
