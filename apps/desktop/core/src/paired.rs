//! Other runtimes this app is paired with, beside the one it signed in to.
//!
//! The app pairs with each runtime's web host directly, the way it signed in
//! to the first: a device code the owner approves there, and a token kept in
//! the OS credential store under that runtime's origin. The list itself is
//! in the settings file. The web's counterpart is the web host's
//! `paired-runtimes.server.ts`, which pairs on behalf of its browsers.

use std::sync::Arc;
use std::time::Duration;

use tokio::time::{Instant, sleep};

use crate::api::{ApiClient, ApiError};
use crate::auth::{AccessToken, DeviceCode, DevicePolicy, DevicePoll, TokenStore};
use crate::model::PairedRuntimeView;
use crate::origin::Origin;
use crate::settings::{PairedRuntime, Settings};

/// Longest name kept for a runtime, as the web host keeps it.
const NAME_LIMIT: usize = 80;

/// How a device code ended without a token.
#[derive(Debug)]
pub(crate) enum Unapproved {
    Denied,
    Expired,
    Failed(String),
}

/// Asks the host at `api` for a device code, hands it to `on_code` to show,
/// then waits for the owner to approve it there.
pub(crate) async fn await_approval(
    api: &ApiClient,
    policy: DevicePolicy,
    on_code: impl FnOnce(DeviceCode),
) -> Result<AccessToken, Unapproved> {
    let (code, device_code, interval) = api
        .request_device_code()
        .await
        .map_err(|e| Unapproved::Failed(e.to_string()))?;
    let deadline = Instant::now() + Duration::from_secs(code.expires_in);
    on_code(code);
    let mut wait = policy.initial_interval(interval);
    loop {
        sleep(wait).await;
        if Instant::now() >= deadline {
            return Err(Unapproved::Expired);
        }
        let answer = api
            .poll_device_token(&device_code)
            .await
            .map_err(|e| Unapproved::Failed(e.to_string()))?;
        wait = policy.next_interval(wait, &answer);
        match answer {
            DevicePoll::Pending | DevicePoll::SlowDown => continue,
            DevicePoll::Granted(token) => return Ok(token),
            DevicePoll::Denied => return Err(Unapproved::Denied),
            DevicePoll::Expired => return Err(Unapproved::Expired),
        }
    }
}

/// The paired runtimes the settings file lists, taken as paired until a
/// check says otherwise.
pub fn from_settings(settings: &Settings) -> Vec<PairedRuntimeView> {
    settings
        .paired
        .iter()
        .filter_map(|runtime| {
            Some(PairedRuntimeView {
                origin: Origin::parse(&runtime.origin).ok()?,
                id: runtime.id.clone(),
                name: runtime.name.clone(),
                paired: true,
            })
        })
        .collect()
}

/// What the settings file keeps of the paired runtimes.
pub fn to_settings(runtimes: &[PairedRuntimeView]) -> Vec<PairedRuntime> {
    runtimes
        .iter()
        .map(|runtime| PairedRuntime {
            origin: runtime.origin.as_str().to_owned(),
            id: runtime.id.clone(),
            name: runtime.name.clone(),
        })
        .collect()
}

/// A name fit to show: one line, bounded, or the host when there is none.
fn clean_name(name: Option<&str>, origin: &Origin) -> String {
    let clean: String = name
        .unwrap_or_default()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .trim()
        .chars()
        .take(NAME_LIMIT)
        .collect();
    if clean.is_empty() {
        origin.host()
    } else {
        clean
    }
}

/// What approval there leaves: a token for that runtime, and the identity
/// of the runtime this app signed in to, to refuse pairing it again.
pub(crate) struct Approved {
    api: ApiClient,
    token: AccessToken,
    main_id: Option<String>,
}

/// The first half of pairing with the runtime at `origin`: approval there.
/// Before asking for a code, it makes sure it knows which runtime this app
/// signed in to (`main`, or `main_id` when already known), so a refusal
/// later never follows an approval it could have avoided. Nothing exists
/// there until this returns, so it may be dropped at any point.
pub(crate) async fn approve(
    origin: Origin,
    main: Option<ApiClient>,
    main_id: Option<String>,
    policy: DevicePolicy,
    on_code: impl FnOnce(DeviceCode),
) -> Result<Approved, String> {
    let main_id = match (main_id, main) {
        (Some(id), _) => Some(id),
        (None, Some(main)) => Some(
            main.runtime_info()
                .await
                .ok()
                .and_then(|info| info.identity)
                .map(|identity| identity.id)
                .ok_or_else(|| {
                    "The runtime this app signed in to is not answering, so this can't tell \
                     whether that address is the same one. Try again once it answers."
                        .to_owned()
                })?,
        ),
        (None, None) => None,
    };
    let api = ApiClient::new(origin).map_err(|e| e.to_string())?;
    let token =
        await_approval(&api, policy, on_code)
            .await
            .map_err(|unapproved| match unapproved {
                Unapproved::Denied => {
                    "Pairing was denied there. Start again to pair it.".to_owned()
                }
                Unapproved::Expired => {
                    "The code expired before it was approved. Start again.".to_owned()
                }
                Unapproved::Failed(message) => message,
            })?;
    Ok(Approved {
        api,
        token,
        main_id,
    })
}

/// The second half: which runtime approved, and keeping its token. Refuses
/// the runtime this app signed in to, and a runtime already paired at
/// another address. A device exists there by now, so this runs to the end
/// even when the pairing is cancelled: a token it keeps is always listed.
pub(crate) async fn finish(
    approved: Approved,
    known: Vec<PairedRuntimeView>,
    store: Arc<dyn TokenStore>,
) -> Result<PairedRuntimeView, String> {
    let Approved {
        api,
        token,
        main_id,
    } = approved;
    let origin = api.origin().clone();
    // Tell the owner to disconnect the device there when this app does not
    // keep its token.
    let left = "Disconnect this app in that runtime's Settings → Account.";
    let info = api
        .with_token(token.clone())
        .runtime_info()
        .await
        .map_err(|e| format!("{e} {left}"))?;
    let Some(id) = info.identity.map(|identity| identity.id) else {
        return Err(format!(
            "{} did not answer like Raphie. {left}",
            origin.host()
        ));
    };
    if main_id.as_deref() == Some(id.as_str()) {
        return Err(
            "That address is the runtime this app signed in to, so it lists this app twice. \
             Disconnect the newest one in that runtime's Settings → Account."
                .to_owned(),
        );
    }
    if let Some(other) = known
        .iter()
        .find(|runtime| runtime.id == id && runtime.origin != origin)
    {
        return Err(format!(
            "That runtime is already paired at {}. Forget it there first. {left}",
            other.origin
        ));
    }
    save_token(&store, &origin, token).await?;
    Ok(PairedRuntimeView {
        name: clean_name(info.name.as_deref(), &origin),
        origin,
        id,
        paired: true,
    })
}

/// Asks each paired runtime whether it still accepts this app, and what it
/// is called now. One that does not answer stays paired: being away is not
/// a refusal.
pub(crate) async fn check(
    runtimes: Vec<PairedRuntimeView>,
    store: Arc<dyn TokenStore>,
) -> Vec<PairedRuntimeView> {
    let mut checked = Vec::with_capacity(runtimes.len());
    for mut runtime in runtimes {
        let origin = runtime.origin.clone();
        let reader = store.clone();
        let token = tokio::task::spawn_blocking(move || reader.load(&origin)).await;
        match token {
            Ok(Ok(None)) => runtime.paired = false,
            // The credential store could not be read: that says nothing
            // about the runtime, so it keeps what it was.
            Err(_) | Ok(Err(_)) => {}
            Ok(Ok(Some(token))) => match ApiClient::new(runtime.origin.clone()) {
                Ok(api) => match api.with_token(token).runtime_info().await {
                    Ok(info) => {
                        runtime.paired = true;
                        if info.name.is_some() {
                            runtime.name = clean_name(info.name.as_deref(), &runtime.origin);
                        }
                    }
                    Err(ApiError::Unauthenticated) => runtime.paired = false,
                    Err(_) => {}
                },
                Err(_) => runtime.paired = false,
            },
        }
        checked.push(runtime);
    }
    checked
}

/// Forgets a paired runtime's token. It lists this app as a device until
/// it is disconnected there.
pub(crate) async fn forget(store: Arc<dyn TokenStore>, origin: Origin) -> Result<(), String> {
    tokio::task::spawn_blocking(move || store.delete(&origin))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

async fn save_token(
    store: &Arc<dyn TokenStore>,
    origin: &Origin,
    token: AccessToken,
) -> Result<(), String> {
    let store = store.clone();
    let origin = origin.clone();
    tokio::task::spawn_blocking(move || store.save(&origin, &token))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_one_bounded_line_or_the_host() {
        let origin = Origin::parse("https://homelab.example").unwrap();
        assert_eq!(clean_name(Some(" attic\n\u{7} "), &origin), "attic");
        assert_eq!(clean_name(Some(""), &origin), "homelab.example");
        assert_eq!(clean_name(None, &origin), "homelab.example");
        assert_eq!(
            clean_name(Some(&"x".repeat(200)), &origin).chars().count(),
            NAME_LIMIT
        );
    }

    #[test]
    fn the_settings_file_keeps_each_runtime_without_its_state() {
        let settings = Settings {
            paired: vec![
                PairedRuntime {
                    origin: "https://homelab.example".into(),
                    id: "runtime-b".into(),
                    name: "homelab".into(),
                },
                // Unreadable entries are skipped, not fatal.
                PairedRuntime {
                    origin: "not an address".into(),
                    id: "x".into(),
                    name: "x".into(),
                },
            ],
            ..Settings::default()
        };
        let runtimes = from_settings(&settings);
        assert_eq!(runtimes.len(), 1);
        assert!(runtimes[0].paired);
        assert_eq!(to_settings(&runtimes), settings.paired[..1]);
    }
}
