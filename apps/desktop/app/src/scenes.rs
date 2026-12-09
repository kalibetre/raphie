//! Named states for headless snapshots and tests, filled with made-up data.
//!
//! `raphie-desktop --snap out.png --scene conversation --theme dark` renders
//! one without a window or a network. They are synthetic on purpose: never
//! paste real conversations here.

use raphie_core::attachments::FileBytes;
use raphie_core::auth::DeviceCode;
use raphie_core::contracts::ApprovalMode;
use raphie_core::contracts::{
    Account, BotProfile, ChannelHomeSettings, ChannelSettings, McpConnection, MemoryEvidence,
    MemoryPage, MemoryStatus, Page as Paged, RuntimeSettings, SandboxInfo, SessionActivity,
    SessionObservation, SessionSummary, TelegramPairingCode, WorkspaceListing,
};
use raphie_core::contracts::{ActivityEvent, BotRevision, InstallSettings, TraceDiagnostics};
use raphie_core::contracts::{JobRun, ScheduledJob};
use raphie_core::contracts::{OwnerProfile, RuntimeInfo};
use raphie_core::contracts::{PersonalityPreset, SelfUpdates};
use raphie_core::contracts::{SkillChange, SkillDetail, SkillSummary};
use raphie_core::engine::Command;
use raphie_core::flavor::Flavor;
use raphie_core::inbox::JobUpdates;
use raphie_core::mcp::McpTransport;
use raphie_core::model::{AuthState, Event, PairedRuntimeView, Pairing, Reach};
use raphie_core::model_library::PickerFilter;
use raphie_core::origin::Origin;
use raphie_core::updates::{ReleaseChannel, Update, UpdateStatus};
use rune::TextEdit;
use serde_json::{Value, json};

use crate::format::{self, now_ms};
use crate::sections::{BotSection, Page};
use crate::skills::SkillEditor;
use crate::state::{Dropdown, Ui};

/// The first bot's id: a UUID, as every bot's is.
pub const FIRST_BOT: &str = "6f1c2a9e-0b7d-4c3e-9a51-2d8e4f6b7c10";

/// A named change to a fresh [`Ui`], as `AppSpec::scenes` takes them.
pub type Scene = (&'static str, fn(&mut Ui));

pub const SCENES: &[Scene] = &[
    ("sign-in", sign_in),
    ("sign-in-error", sign_in_error),
    ("sign-in-this-mac", sign_in_this_mac),
    ("device-code", device_code),
    ("onboarding", onboarding),
    ("onboarding-teammate", onboarding_teammate),
    ("onboarding-work", onboarding_work),
    ("onboarding-provider", onboarding_provider),
    ("onboarding-empty", onboarding_empty),
    ("new-conversation", new_conversation),
    ("conversation-opened", conversation_opened),
    ("scheduled-failures", scheduled_failures),
    ("bot-setup", bot_setup),
    ("teammate-setup", teammate_setup),
    ("conversations", conversations),
    ("team-paired", team_paired),
    ("unread", unread),
    ("inbox", inbox),
    ("bot-switcher", bot_switcher),
    ("bot-switcher-open", bot_switcher_open),
    ("inbox-empty", inbox_empty),
    ("conversation", conversation),
    ("conversation-quote", conversation_quote),
    ("conversation-long-link", conversation_long_link),
    ("compaction", compaction),
    ("compaction-open", compaction_open),
    ("attachments", attachments),
    ("image-viewer", image_viewer),
    ("reply-files", reply_files),
    ("permissions", permissions),
    ("composer", composer),
    ("handoff-working", handoff_working),
    ("handoff-waiting", handoff_waiting),
    ("handoff-result", handoff_result),
    ("handoff-several", handoff_several),
    ("handoff-task", handoff_task),
    ("handoff-read", handoff_read),
    ("handoff-remote", handoff_remote),
    ("handoff-remote-task", handoff_remote_task),
    ("mentions-remote", mentions_remote),
    ("mentions", mentions),
    ("composer-full-access", composer_full_access),
    ("composer-context", composer_context),
    ("composer-nearly-full", composer_nearly_full),
    ("model-picker", model_picker),
    ("model-picker-favorites", model_picker_favorites),
    ("model-picker-family", model_picker_family),
    ("tools", tools),
    ("tools-unfinished", tools_unfinished),
    ("tools-connected", tools_connected),
    ("reply-failed", reply_failed),
    ("streaming", streaming),
    ("working", working),
    ("approval", approval),
    ("chat-background", chat_background),
    ("chat-dock", chat_dock),
    ("chat-receipt", chat_receipt),
    ("chat-dock-folded", chat_dock_folded),
    ("ask", ask),
    ("ask-rows", ask_rows),
    ("ask-confirm", ask_confirm),
    ("ask-own-words", ask_own_words),
    ("ask-answered", ask_answered),
    ("card-timeline", card_timeline),
    ("card-list", card_list),
    ("card-sources", card_sources),
    ("card-narrow", card_narrow),
    ("card-earlier", card_earlier),
    ("card-week", card_week),
    ("card-board", card_board),
    ("card-board-narrow", card_board_narrow),
    ("card-item", card_item),
    ("card-linked", card_linked),
    ("ui-blocks", ui_blocks),
    ("ui-blocks-writing", ui_blocks_writing),
    ("command-approval", command_approval),
    ("settings-account", settings_account),
    ("settings-account-unreachable", settings_account_unreachable),
    ("settings-account-runtimes", settings_account_runtimes),
    (
        "settings-account-handoff-links",
        settings_account_handoff_links,
    ),
    (
        "settings-account-handoff-links-remote",
        settings_account_handoff_links_remote,
    ),
    ("settings-profile-paired", settings_profile_paired),
    ("settings-account-pairing", settings_account_pairing),
    (
        "settings-account-pairing-code",
        settings_account_pairing_code,
    ),
    (
        "settings-account-runtime-down",
        settings_account_runtime_down,
    ),
    ("settings-appearance", settings_appearance),
    ("settings-about", settings_about),
    ("settings-about-update", settings_about_update),
    ("dev-build", dev_build),
    ("nightly-build", nightly_build),
    ("nightly-build-narrow", nightly_build_narrow),
    ("roster-rail", roster_rail),
    ("runtime-named", runtime_named),
    ("runtime-down", runtime_down),
    ("runtime-newer", runtime_newer),
    ("runtime-older", runtime_older),
    ("runtime-older-open", runtime_older_open),
    ("paired-runtime-older", paired_runtime_older),
    ("paired-runtime-newer", paired_runtime_newer),
    ("settings-about-nightly", settings_about_nightly),
    ("settings-profile", settings_profile),
    ("settings-profile-only-bot", settings_profile_only_bot),
    ("settings-profile-edited", settings_profile_edited),
    (
        "settings-profile-instructions",
        settings_profile_instructions,
    ),
    ("settings-profile-presets", settings_profile_presets),
    ("settings-history", settings_history),
    ("settings-history-restore", settings_history_restore),
    ("settings-new-bot", settings_new_bot),
    ("add-teammate-work", add_teammate_work),
    ("add-teammate-runs-on", add_teammate_runs_on),
    ("add-teammate-work-knows", add_teammate_work_knows),
    ("settings-delete-bot", settings_delete_bot),
    ("settings-models", settings_models),
    ("settings-models-filter", settings_models_filter),
    ("settings-providers", settings_providers),
    ("settings-providers-add", settings_providers_add),
    ("settings-providers-empty", settings_providers_empty),
    ("settings-providers-edit", settings_providers_edit),
    ("settings-providers-sign-in", settings_providers_sign_in),
    (
        "settings-providers-device-code",
        settings_providers_device_code,
    ),
    (
        "settings-providers-subscription",
        settings_providers_subscription,
    ),
    ("settings-memory", settings_memory),
    ("settings-memory-hindsight", settings_memory_hindsight),
    ("settings-memory-loading", settings_memory_loading),
    ("settings-memories", settings_memories),
    ("settings-memories-editing", settings_memories_editing),
    ("settings-memories-search", settings_memories_search),
    ("settings-memories-empty", settings_memories_empty),
    ("settings-work", settings_work),
    ("settings-work-edit", settings_work_edit),
    ("settings-work-running", settings_work_running),
    ("settings-work-job", settings_work_job),
    ("settings-work-item", settings_work_item),
    ("settings-work-linked", settings_work_linked),
    ("conversation-work", conversation_work),
    ("settings-jobs", settings_jobs),
    ("settings-jobs-create", settings_jobs_create),
    ("settings-jobs-empty", settings_jobs_empty),
    ("settings-jobs-loading", settings_jobs_loading),
    ("settings-workspace", settings_workspace),
    ("settings-workspace-folder", settings_workspace_folder),
    ("settings-workspace-empty", settings_workspace_empty),
    ("settings-workspace-loading", settings_workspace_loading),
    ("settings-sandbox", settings_sandbox),
    ("settings-sandbox-container", settings_sandbox_container),
    ("settings-sandbox-loading", settings_sandbox_loading),
    ("settings-channels", settings_channels),
    ("settings-channels-discord", settings_channels_discord),
    ("settings-channels-slack", settings_channels_slack),
    ("settings-channels-slack-down", settings_channels_slack_down),
    (
        "settings-channels-reconnecting",
        settings_channels_reconnecting,
    ),
    ("settings-channels-telegram", settings_channels_telegram),
    ("settings-channels-empty", settings_channels_empty),
    ("settings-channels-loading", settings_channels_loading),
    ("settings-mcp", settings_mcp),
    ("settings-skills", settings_skills),
    ("composer-slash", composer_slash),
    ("conversation-skill", conversation_skill),
    ("conversation-self-updates", conversation_self_updates),
    ("conversation-skill-notes", conversation_skill_notes),
    ("settings-skills-by-bot", settings_skills_by_bot),
    ("settings-skills-empty", settings_skills_empty),
    ("settings-skills-editor", settings_skills_editor),
    ("settings-skills-new", settings_skills_new),
    ("settings-skills-import", settings_skills_import),
    ("settings-mcp-command", settings_mcp_command),
    ("settings-mcp-empty", settings_mcp_empty),
    ("settings-mcp-loading", settings_mcp_loading),
    ("settings-owner", settings_owner),
    ("settings-owner-edited", settings_owner_edited),
    ("settings-owner-loading", settings_owner_loading),
    ("settings-diagnostics", settings_diagnostics),
    (
        "settings-diagnostics-unavailable",
        settings_diagnostics_unavailable,
    ),
    ("settings-activity", settings_activity),
    ("settings-activity-empty", settings_activity_empty),
    ("settings-activity-loading", settings_activity_loading),
    ("settings-activity-run", settings_activity_run),
];

const ORIGIN: &str = "https://raphie.example.ts.net";

pub fn sign_in(ui: &mut Ui) {
    ui.origin_field = TextEdit::new(ORIGIN);
    ui.model.auth = AuthState::SignedOut { notice: None };
}

pub fn sign_in_error(ui: &mut Ui) {
    ui.origin_field = TextEdit::new("http://raphie.example.ts.net");
    ui.model.auth = AuthState::SignedOut {
        notice: Some("Use https://, or http:// only for 127.0.0.1 or localhost.".into()),
    };
}

/// The remembered address no longer answers, and Raphie installed on this
/// Mac does: it is offered.
pub fn sign_in_this_mac(ui: &mut Ui) {
    ui.origin_field = TextEdit::new("http://127.0.0.1:4321");
    ui.model.auth = AuthState::SignedOut {
        notice: Some("Could not reach Raphie: error sending request".into()),
    };
    ui.model.local_install = Origin::parse("http://127.0.0.1:24320").ok();
}

pub fn device_code(ui: &mut Ui) {
    sign_in(ui);
    ui.model.auth = AuthState::AwaitingApproval(DeviceCode {
        user_code: "WXYZ-1234".into(),
        verification_url: format!("{ORIGIN}/device?user_code=WXYZ-1234"),
        expires_in: 600,
    });
}

/// A fresh install: one bot, no model, nothing said yet. Onboarding
/// starts with the app's welcome.
pub fn onboarding(ui: &mut Ui) {
    let origin = Origin::parse("http://127.0.0.1:24320").expect("a valid origin");
    ui.model.apply(Event::SignedIn { origin });
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots: vec![bot(FIRST_BOT, "Raphie", "Your personal assistant.", None)],
    });
    ui.model.apply(Event::BotSelected {
        bot_id: FIRST_BOT.into(),
    });
    ui.model.apply(Event::Sessions {
        bot_id: FIRST_BOT.into(),
        page: Paged {
            items: vec![],
            next: None,
        },
        more: false,
    });
    let mut settings = subscription_settings();
    settings.connections.clear();
    settings.models.clear();
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(settings),
    });
    ui.model
        .apply(Event::PersonalityPresets(teammate_presets()));
}

/// No bots at all, as after the last one is deleted: onboarding from the
/// welcome, which creates the next bot.
pub fn onboarding_empty(ui: &mut Ui) {
    let origin = Origin::parse("http://127.0.0.1:24320").expect("a valid origin");
    ui.model.apply(Event::SignedIn { origin });
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots: Vec::new(),
    });
    ui.model
        .apply(Event::PersonalityPresets(teammate_presets()));
}

/// Onboarding's second step, with a teal colour chosen.
pub fn onboarding_teammate(ui: &mut Ui) {
    onboarding(ui);
    ui.onboarding_next();
    ui.profile.color = Some("#83bcb4".into());
}

/// Onboarding's third step: how the first bot works.
pub fn onboarding_work(ui: &mut Ui) {
    onboarding_teammate(ui);
    ui.onboarding_next();
}

/// Onboarding's last step: the bot asks for a way to think.
pub fn onboarding_provider(ui: &mut Ui) {
    onboarding(ui);
    ui.onboarding = crate::state::Onboarding::Provider;
}

/// Signed in, with two bots and a few sessions, on a new conversation.
pub fn new_conversation(ui: &mut Ui) {
    let origin = Origin::parse(ORIGIN).expect("a valid origin");
    ui.model.apply(Event::SignedIn { origin });
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots: vec![
            bot(FIRST_BOT, "Raphie", "Your personal assistant.", None),
            bot("b-research", "Research", "Reads and summarises.", None),
        ],
    });
    ui.model.apply(Event::BotSelected {
        bot_id: FIRST_BOT.into(),
    });
    let now = now_ms();
    let sessions = vec![
        summary(
            "s-1",
            "Plan the week",
            "Let’s make some room for the day.",
            now - 4 * 60_000,
            false,
            false,
        ),
        summary(
            "s-2",
            "Check the calendar",
            "What's on my calendar on 21 October?",
            now - 3_600_000,
            true,
            true,
        ),
        summary(
            "s-3",
            "Tea preferences",
            "Noted: jasmine tea.",
            now - 2 * 86_400_000,
            false,
            false,
        ),
    ];
    ui.model.apply(Event::Sessions {
        bot_id: FIRST_BOT.into(),
        page: Paged {
            items: sessions,
            next: None,
        },
        more: false,
    });
}

/// Settings → Account.
pub fn settings_account(ui: &mut Ui) {
    new_conversation(ui);
    ui.model.apply(Event::Account(Some(Account {
        email: "owner@example.com".into(),
        name: "Owner".into(),
    })));
    ui.model.apply(Event::Install(InstallSettings {
        telemetry_enabled: true,
        name: "homelab".into(),
    }));
    ui.open_settings(Some(Page::Account));
    ui.model.apply(Event::PairedRuntimes(Vec::new()));
    ui.expanded_bots.insert(FIRST_BOT.into());
}

/// Settings → Account with two other runtimes paired, one of which no
/// longer accepts this app.
pub fn settings_account_runtimes(ui: &mut Ui) {
    settings_account(ui);
    ui.model.apply(Event::PairedRuntimes(vec![
        PairedRuntimeView {
            origin: Origin::parse("https://attic.tail1234.ts.net").unwrap(),
            id: "runtime-attic".into(),
            name: "attic".into(),
            paired: true,
        },
        PairedRuntimeView {
            origin: Origin::parse("https://studio.tail1234.ts.net").unwrap(),
            id: "runtime-studio".into(),
            name: "studio".into(),
            paired: false,
        },
    ]));
    ui.runtimes_notice = Some("Paired with attic.".into());
}

/// Settings → Account signed in on this machine, with handoffs to attic
/// on, to studio on while it can't be reached, and from laptop granted.
pub fn settings_account_handoff_links(ui: &mut Ui) {
    settings_account(ui);
    // Links are turned on from the signed-in runtime's own machine.
    let origin = Origin::parse("http://127.0.0.1:24320").expect("a valid origin");
    ui.model.apply(Event::SignedIn { origin });
    ui.open_settings(Some(Page::Account));
    ui.model.apply(Event::PairedRuntimes(vec![
        PairedRuntimeView {
            origin: Origin::parse("https://attic.tail1234.ts.net").unwrap(),
            id: "runtime-attic".into(),
            name: "attic".into(),
            paired: true,
        },
        PairedRuntimeView {
            origin: Origin::parse("https://studio.tail1234.ts.net").unwrap(),
            id: "runtime-studio".into(),
            name: "studio".into(),
            paired: true,
        },
        PairedRuntimeView {
            origin: Origin::parse("https://garage.tail1234.ts.net").unwrap(),
            id: "runtime-garage".into(),
            name: "garage".into(),
            paired: true,
        },
    ]));
    let link = |id: &str, name: &str, state: &str, bots: Value| {
        json!({
            "id": format!("grant-{id}"),
            "runtime": { "id": id, "name": name },
            "address": format!("https://{name}.tail1234.ts.net"),
            "state": state,
            "checkedAt": now_ms() - 60_000,
            "bots": bots,
        })
    };
    ui.model.apply(Event::HandoffLinks(from_json(json!({
        "links": [
            link("runtime-attic", "attic", "reachable", json!([
                { "id": "b-archivist", "name": "Archivist" },
                { "id": "b-ledger", "name": "Ledger" },
            ])),
            link("runtime-studio", "studio", "unreachable", json!([
                { "id": "b-scout", "name": "Scout" },
            ])),
        ],
        "grants": [{
            "id": "grant-laptop",
            "runtime": { "id": "runtime-laptop", "name": "laptop" },
            "createdAt": now_ms() - 86_400_000,
            "usedAt": now_ms() - 12 * 60_000,
        }],
    }))));
}

/// The same, signed in over the network: links can't be turned on here.
pub fn settings_account_handoff_links_remote(ui: &mut Ui) {
    settings_account_handoff_links(ui);
    let origin = Origin::parse(ORIGIN).expect("a valid origin");
    ui.model.apply(Event::SignedIn { origin });
}

/// Two paired runtimes' bots in the one team: attic's answer, studio's
/// does not, so only its bot is offline.
fn pair_team(ui: &mut Ui) {
    ui.model.apply(Event::PairedRuntimes(vec![
        PairedRuntimeView {
            origin: Origin::parse("https://attic.tail1234.ts.net").unwrap(),
            id: "runtime-attic".into(),
            name: "attic".into(),
            paired: true,
        },
        PairedRuntimeView {
            origin: Origin::parse("https://studio.tail1234.ts.net").unwrap(),
            id: "runtime-studio".into(),
            name: "studio".into(),
            paired: true,
        },
    ]));
    ui.model.apply(Event::Bots {
        runtime: "runtime-attic".into(),
        bots: vec![bot(
            "b-archivist",
            "Archivist",
            "Files and finds old documents.",
            Some("#83bcb4"),
        )],
    });
    ui.model.apply(Event::Bots {
        runtime: "runtime-studio".into(),
        bots: vec![bot(
            "b-scout",
            "Scout",
            "Watches the news.",
            Some("#e3a586"),
        )],
    });
    ui.model.apply(Event::RuntimeReach {
        runtime: "runtime-studio".into(),
        up: false,
    });
}

/// The sidebar with bots on paired runtimes beside this runtime's.
pub fn team_paired(ui: &mut Ui) {
    conversations(ui);
    pair_team(ui);
}

/// Profile of a bot on a paired runtime: it says where it runs.
pub fn settings_profile_paired(ui: &mut Ui) {
    settings_account(ui);
    pair_team(ui);
    ui.open_settings(Some(Page::Bot {
        bot_id: "b-archivist".into(),
        section: BotSection::Profile,
    }));
}

/// "Add bot" with paired runtimes: it asks where the new one runs.
pub fn add_teammate_runs_on(ui: &mut Ui) {
    settings_account(ui);
    pair_team(ui);
    ui.open_settings(Some(Page::NewBot));
    ui.profile.name = TextEdit::new("Travel");
}

/// "Pair a runtime", with an address it refused.
pub fn settings_account_pairing(ui: &mut Ui) {
    settings_account(ui);
    ui.open_pairing("http://studio.local");
    ui.pair_tried = "http://studio.local".into();
    ui.model.apply(Event::Pairing(Pairing::Failed(
        "Use https://, or http:// only for 127.0.0.1 or localhost.".into(),
    )));
}

/// "Pair a runtime", waiting for the code to be approved there.
pub fn settings_account_pairing_code(ui: &mut Ui) {
    settings_account(ui);
    ui.open_pairing("https://attic.tail1234.ts.net");
    ui.model.apply(Event::Pairing(Pairing::Approve {
        origin: Origin::parse("https://attic.tail1234.ts.net").unwrap(),
        code: DeviceCode {
            user_code: "WXYZ-1234".into(),
            verification_url: "https://attic.tail1234.ts.net/device?user_code=WXYZ-1234".into(),
            expires_in: 600,
        },
    }));
}

/// Settings → Account when nothing answers at the address.
pub fn settings_account_unreachable(ui: &mut Ui) {
    settings_account(ui);
    ui.model.apply(Event::Reach(Reach::Unreachable(
        "error sending request".into(),
    )));
}

/// Settings → Account when the web host answers but the runtime does not.
pub fn settings_account_runtime_down(ui: &mut Ui) {
    settings_account(ui);
    ui.model.apply(Event::Reach(Reach::RuntimeDown(
        "The runtime is unavailable. Please retry.".into(),
    )));
}

/// Settings → Appearance.
pub fn settings_appearance(ui: &mut Ui) {
    settings_account(ui);
    ui.open_settings(Some(Page::Appearance));
}

/// Settings → About, before any check.
pub fn settings_about(ui: &mut Ui) {
    settings_account(ui);
    ui.model.apply(Event::HostVersion("v0.0.4".into()));
    ui.open_settings(Some(Page::About));
}

/// Settings → About once a check has found a newer release.
pub fn settings_about_update(ui: &mut Ui) {
    settings_about(ui);
    ui.model.update = UpdateStatus::Available(Update {
        version: "v0.0.5".into(),
        url: "https://github.com/kalibetre/raphie/releases/tag/v0.0.5".into(),
    });
}

/// The conversation list as the dev build draws it, with its badge.
pub fn dev_build(ui: &mut Ui) {
    conversations(ui);
    ui.flavor = Flavor::Dev;
}

/// A nightly release: the "NIGHTLY" pill beside the brand.
pub fn nightly_build(ui: &mut Ui) {
    conversations(ui);
    ui.flavor = Flavor::Release;
    ui.release_channel = ReleaseChannel::Nightly;
}

/// A nightly release with the roster at its narrowest: only the badge's moon
/// has room beside the brand.
pub fn nightly_build_narrow(ui: &mut Ui) {
    nightly_build(ui);
    ui.roster_width = crate::state::ROSTER_MIN;
}

/// The roster folded to a rail of avatars, with a teammate waiting on the
/// owner.
pub fn roster_rail(ui: &mut Ui) {
    approval(ui);
    ui.roster_open = false;
}

/// The runtime has said its name, so the roster's footer uses it instead
/// of the address.
pub fn runtime_named(ui: &mut Ui) {
    conversations(ui);
    let origin = ui.model.origin.clone().expect("a signed-in scene");
    ui.model.apply(Event::RuntimeInfo {
        origin,
        info: RuntimeInfo {
            built_in_instructions: BUILT_IN_INSTRUCTIONS.into(),
            name: Some("homelab".into()),
            ..Default::default()
        },
    });
}

/// The runtime stopped answering: its bots, as last listed, show offline.
pub fn runtime_down(ui: &mut Ui) {
    conversations(ui);
    ui.model.apply(Event::Reach(Reach::RuntimeDown(
        "The runtime is unavailable. Please retry.".into(),
    )));
}

/// This app as v0.5.0, signed in to homelab running `version`.
fn runtime_release(ui: &mut Ui, version: &str) {
    ui.model.client_version = Some("v0.5.0".into());
    let origin = ui.model.origin.clone().expect("a signed-in scene");
    ui.model.apply(Event::RuntimeInfo {
        origin,
        info: RuntimeInfo {
            name: Some("homelab".into()),
            version: Some(version.into()),
            ..Default::default()
        },
    });
}

/// The signed-in runtime is a newer release: the app must be updated.
pub fn runtime_newer(ui: &mut Ui) {
    conversation(ui);
    runtime_release(ui, "v0.6.0");
}

/// The signed-in runtime is an older release: a pill in the header.
pub fn runtime_older(ui: &mut Ui) {
    conversation(ui);
    runtime_release(ui, "v0.4.2");
}

/// The same, with how to update it open.
pub fn runtime_older_open(ui: &mut Ui) {
    runtime_older(ui);
    ui.version_pill_open = true;
}

/// Archivist's chat, on attic, a paired runtime of `version`.
fn paired_release(ui: &mut Ui, version: &str) {
    conversations(ui);
    pair_team(ui);
    runtime_release(ui, "v0.5.0");
    ui.model.apply(Event::RuntimeVersion {
        runtime: "runtime-attic".into(),
        version: version.into(),
    });
    ui.select_bot("b-archivist");
    // A narrow window shows its chat, not the roster.
    ui.narrow_home = false;
}

/// A bot on a paired runtime older than this app: an alert over the composer.
pub fn paired_runtime_older(ui: &mut Ui) {
    paired_release(ui, "v0.4.0");
}

/// A bot on a paired runtime newer than this app.
pub fn paired_runtime_newer(ui: &mut Ui) {
    paired_release(ui, "v0.7.1");
}

/// Settings → About in a nightly release.
pub fn settings_about_nightly(ui: &mut Ui) {
    settings_about(ui);
    ui.flavor = Flavor::Release;
    ui.release_channel = ReleaseChannel::Nightly;
    ui.model.apply(Event::HostVersion(
        "v0.0.4-nightly.20261116.43884865813.1".into(),
    ));
}

/// Settings → Profile, as opened.
pub fn settings_profile(ui: &mut Ui) {
    settings_account(ui);
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Profile,
    }));
    let origin = ui.model.origin.clone().expect("a signed-in scene");
    ui.model.apply(Event::RuntimeInfo {
        origin,
        info: RuntimeInfo {
            built_in_instructions: BUILT_IN_INSTRUCTIONS.into(),
            name: Some("homelab".into()),
            ..Default::default()
        },
    });
}

/// Settings → Profile for the only bot left, which can be deleted too.
pub fn settings_profile_only_bot(ui: &mut Ui) {
    settings_account(ui);
    let mut bots = ui.model.bots.clone();
    bots.retain(|bot| bot.id == FIRST_BOT);
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots,
    });
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Profile,
    }));
}

/// Settings → Profile for a bot with instructions, one more line being
/// typed.
pub fn settings_profile_instructions(ui: &mut Ui) {
    settings_account(ui);
    let mut bots = ui.model.bots.clone();
    if let Some(bot) = bots.iter_mut().find(|bot| bot.id == FIRST_BOT) {
        bot.instructions = "- Executor holds my calendar, mail and Jira; look there first.\n- Answer with a card when I ask about my day.".into();
    }
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots,
    });
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Profile,
    }));
    ui.profile.instructions = TextEdit::new(format!(
        "{}\n- Launch T3 threads with automatic permissions.",
        ui.profile.instructions.text
    ));
}

/// Settings → Profile with unsaved changes, so the save bar shows.
pub fn settings_profile_edited(ui: &mut Ui) {
    settings_profile(ui);
    ui.profile.description = TextEdit::new("Plans my week and keeps notes.");
    ui.profile.color = Some("#83bcb4".into());
}

/// Memory settings as the runtime answers them, for the built-in back end
/// or a Hindsight server that holds a key.
pub fn memory_status(hindsight: bool) -> MemoryStatus {
    let (provider, reflect, endpoint, bank) = if hindsight {
        (
            "hindsight",
            "provider",
            "https://hindsight.example.ts.net",
            "raphie",
        )
    } else {
        ("builtin", "model-assisted", "", "")
    };
    serde_json::from_value(json!({
        "configuration": {
            "enabled": true, "provider": provider, "scope": "owner",
            "endpoint": endpoint, "bankId": bank, "hasCredential": hindsight,
        },
        "capabilities": {
            "browse": !hindsight, "retain": true, "recall": true, "reflect": reflect,
            "revise": !hindsight, "forget": !hindsight,
            "consolidation": if hindsight { "provider" } else { "none" },
        },
        "error": null,
    }))
    .expect("the scene's memory settings match the contract")
}

fn open_memory(ui: &mut Ui, status: Option<MemoryStatus>) {
    settings_account(ui);
    if let Some(status) = status {
        ui.model.apply(Event::Memory {
            bot_id: FIRST_BOT.into(),
            status,
        });
    }
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Memory,
    }));
}

/// Settings → Memory on the built-in back end, nothing edited.
pub fn settings_memory(ui: &mut Ui) {
    open_memory(ui, Some(memory_status(false)));
}

/// Settings → Memory before the settings have arrived.
pub fn settings_memory_loading(ui: &mut Ui) {
    open_memory(ui, None);
}

/// Settings → Memory on Hindsight, with the bank changed and a new key
/// typed, so the save bar shows.
pub fn settings_memory_hindsight(ui: &mut Ui) {
    open_memory(ui, Some(memory_status(true)));
    ui.memory.bank_id = TextEdit::new("raphie-work");
    // A made-up key. The field is secure, so the snapshot shows dots.
    ui.memory.key = TextEdit::new("hs-not-a-real-key").secure();
}

/// Made-up saved versions of the Research bot's profile, newest first.
pub fn bot_revisions() -> Vec<BotRevision> {
    serde_json::from_value(json!([
        {
            "id": "b-research", "revision": 3, "name": "Research",
            "description": "Reads and summarises.", "color": null,
            "personality": "Read the source before summarising it.\nSay what is uncertain, and why.\nPrefer the primary source to a write-up of it.",
            "createdAt": 1_794_200_400_000_i64, "updatedAt": 1_794_650_100_000_i64,
        },
        {
            "id": "b-research", "revision": 2, "name": "Research",
            "description": "Reads papers", "color": "#83bcb4",
            "personality": "Read the source before summarising it.\nSay what is uncertain.",
            "createdAt": 1_794_200_400_000_i64, "updatedAt": 1_794_563_700_000_i64,
        },
        {
            "id": "b-research", "revision": 1, "name": "Reader",
            "description": "", "color": null, "personality": "Be brief.",
            "createdAt": 1_794_200_400_000_i64, "updatedAt": 1_794_200_400_000_i64,
        },
    ]))
    .expect("the scene's revisions match the contract")
}

/// The Research bot at revision 3, on one of its settings pages.
fn open_research(ui: &mut Ui, section: BotSection) {
    settings_account(ui);
    let mut bots = ui.model.bots.clone();
    if let Some(research) = bots.iter_mut().find(|bot| bot.id == "b-research") {
        research.revision = 3;
    }
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots,
    });
    ui.open_settings(Some(Page::Bot {
        bot_id: "b-research".into(),
        section,
    }));
}

/// Settings → Profile → Revision history, the current revision unfolded.
pub fn settings_history(ui: &mut Ui) {
    open_research(ui, BotSection::History);
    let items = bot_revisions();
    // The bot as the host has it is its newest revision.
    set_research(ui, |research| {
        research.personality = items[0].personality.clone();
    });
    ui.model.apply(Event::BotHistory {
        bot_id: "b-research".into(),
        items,
    });
}

/// Changes the Research bot in the list, as if the host had sent it so.
fn set_research(ui: &mut Ui, change: impl FnOnce(&mut BotProfile)) {
    let mut bots = ui.model.bots.clone();
    if let Some(research) = bots.iter_mut().find(|bot| bot.id == "b-research") {
        change(research);
    }
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots,
    });
}

/// The built-in personalities, as `GET /api/bots/personalities` lists them
/// (`packages/runtime/src/domains/bots/domain/personalities.ts`), with the
/// texts shortened.
pub fn personality_presets() -> Vec<PersonalityPreset> {
    [
        (
            "candid",
            "Candid",
            "Concise, honest and warm. The default.",
            "Be concise, thoughtful and candid. Use a warm, natural voice.",
        ),
        (
            "chief-of-staff",
            "Chief of staff",
            "Organised and proactive; keeps your week on track.",
            "Act like a trusted chief of staff. Keep track of commitments and loose ends.",
        ),
        (
            "companion",
            "Warm companion",
            "Friendly and patient; remembers the small things.",
            "Be warm, patient and encouraging, like a good friend who is also very capable.",
        ),
        (
            "coach",
            "Coach",
            "Asks good questions and holds you to your goals.",
            "Act as a supportive but demanding coach. Help set clear goals and small next steps.",
        ),
        (
            "analyst",
            "Analyst",
            "Precise and sourced; shows its reasoning.",
            "Be precise, rigorous and neutral. State conclusions first, then the evidence.",
        ),
        (
            "creative",
            "Creative partner",
            "Playful and generative; builds on ideas.",
            "Be a playful, curious creative partner. Offer several distinct options.",
        ),
    ]
    .into_iter()
    .map(|(id, name, summary, personality)| PersonalityPreset {
        id: id.into(),
        name: name.into(),
        summary: summary.into(),
        personality: personality.into(),
    })
    .collect()
}

/// Settings → Profile for a bot that last changed its own personality to
/// the Analyst preset: the presets over the editor, the Analyst card
/// chosen, and the Self-updates switches.
pub fn settings_profile_presets(ui: &mut Ui) {
    let presets = personality_presets();
    let analyst = presets[4].personality.clone();
    settings_account(ui);
    ui.model.apply(Event::PersonalityPresets(presets));
    set_research(ui, |research| {
        research.revision = 4;
        research.personality = analyst;
        research.changed_by = Some("bot".into());
    });
    ui.open_settings(Some(Page::Bot {
        bot_id: "b-research".into(),
        section: BotSection::Profile,
    }));
}

/// The Research bot's revisions after it changed its own personality to
/// the Analyst preset (revision 4), newest first.
pub fn bot_revisions_by_bot() -> Vec<BotRevision> {
    let analyst = personality_presets()[4].personality.clone();
    let mut items: Vec<BotRevision> = from_json(json!([{
        "id": "b-research", "revision": 4, "name": "Research",
        "description": "Reads and summarises.", "color": null,
        "personality": analyst, "changedBy": "bot", "preset": "analyst",
        "createdAt": 1_794_200_400_000_i64, "updatedAt": 1_794_736_500_000_i64,
    }]));
    let mut older = bot_revisions();
    for revision in &mut older {
        revision.changed_by = Some("owner".into());
    }
    items.extend(older);
    items
}

/// Revision history with the bot's own change on top, tagged, and the
/// owner's revision 3 unfolded with "Restore this personality".
pub fn settings_history_restore(ui: &mut Ui) {
    let items = bot_revisions_by_bot();
    settings_account(ui);
    ui.model
        .apply(Event::PersonalityPresets(personality_presets()));
    let current = items[0].personality.clone();
    set_research(ui, |research| {
        research.revision = 4;
        research.personality = current;
        research.changed_by = Some("bot".into());
    });
    ui.open_settings(Some(Page::Bot {
        bot_id: "b-research".into(),
        section: BotSection::History,
    }));
    ui.model.apply(Event::BotHistory {
        bot_id: "b-research".into(),
        items,
    });
    ui.open_revisions = [4, 3].into_iter().collect();
}

/// "Add bot", with a name and what they handle typed.
pub fn settings_new_bot(ui: &mut Ui) {
    settings_account(ui);
    ui.open_settings(Some(Page::NewBot));
    ui.profile.name = TextEdit::new("Travel");
    ui.profile.description = TextEdit::new("Plans trips and keeps the bookings straight.");
}

/// A few built-in personalities, for the steps that choose one.
fn teammate_presets() -> Vec<raphie_core::contracts::PersonalityPreset> {
    from_json(json!([
        { "id": "candid", "name": "Candid", "summary": "Concise, honest and warm. The default.", "personality": "Be candid." },
        { "id": "analyst", "name": "Analyst", "summary": "Precise and sourced; shows its reasoning.", "personality": "Be precise." },
        { "id": "coach", "name": "Coach", "summary": "Asks good questions and holds you to your goals.", "personality": "Be a coach." }
    ]))
}

/// "Add bot" choosing how they work, from the built-in personalities.
pub fn add_teammate_work(ui: &mut Ui) {
    settings_new_bot(ui);
    ui.model
        .apply(Event::PersonalityPresets(teammate_presets()));
    ui.profile.personality = TextEdit::new("Be precise.");
    ui.adding_work = true;
}

/// "Add bot" starting with what Research knows about the owner.
pub fn add_teammate_work_knows(ui: &mut Ui) {
    add_teammate_work(ui);
    ui.profile.owner_from = Some("b-research".into());
}

/// A bot's Profile with "Delete bot" asking for its name.
pub fn settings_delete_bot(ui: &mut Ui) {
    open_research(ui, BotSection::Profile);
    ui.ask_delete_bot();
    ui.delete_confirmation = TextEdit::new("Resear");
}

/// Made-up exported traces: a run with a model call, a tool call that
/// failed, and a span with no status of its own.
pub fn trace_diagnostics(export_enabled: bool) -> TraceDiagnostics {
    serde_json::from_value(json!({
        "source": "otlp", "state": "ready", "exportEnabled": export_enabled,
        "from": 1_794_646_500_000_i64, "to": 1_794_650_100_000_i64, "spanLimit": 500,
        "spans": [
            {
                "traceId": "4bf92f3577b34da6a3ce929d0e0e4736", "spanId": "00f067aa0ba902b7",
                "parentSpanId": null, "name": "run.turn",
                "startedAt": 1_794_650_040_000_i64, "durationMs": 9412.6, "status": "ok",
                "attributes": { "session.id": "0190a1b2-c3d4", "bot.id": FIRST_BOT },
            },
            {
                "traceId": "4bf92f3577b34da6a3ce929d0e0e4736", "spanId": "a2fb4a1d1a96d312",
                "parentSpanId": "00f067aa0ba902b7", "name": "model.call",
                "startedAt": 1_794_650_041_000_i64, "durationMs": 3120.4, "status": "unset",
                "attributes": { "bot.id": FIRST_BOT, "model.id": "claude-fable", "model.input_tokens": 1840, "model.output_tokens": 312 },
            },
            {
                "traceId": "4bf92f3577b34da6a3ce929d0e0e4736", "spanId": "c7ad6b7169203331",
                "parentSpanId": "00f067aa0ba902b7", "name": "tool.mcp_calendar_list_events",
                "startedAt": 1_794_650_045_000_i64, "durationMs": 804.0, "status": "error",
                "attributes": { "bot.id": "b-research", "tool.name": "mcp_calendar_list_events", "execution.outcome": "timeout" },
            },
        ],
    }))
    .expect("the scene's traces match the contract")
}

/// Made-up durable events, oldest first as the runtime lists them.
pub fn bot_events() -> Vec<ActivityEvent> {
    serde_json::from_value(json!([
        {
            "id": 4101, "at": 1_794_650_040_120_i64, "attemptId": "att-7c1", "conversationId": 12,
            "runId": "run-320", "operationId": null, "pluginId": null,
            "type": "model.started", "summary": "model started", "detailsJson": "{}",
        },
        {
            "id": 4102, "at": 1_794_650_043_480_i64, "attemptId": "att-7c1", "conversationId": 12,
            "runId": "run-320", "operationId": "call-88", "pluginId": "mcp",
            "type": "tool.started", "summary": "mcp_calendar_list_events started",
            "detailsJson": "{\"range\":\"this week\"}",
        },
        {
            "id": 4103, "at": 1_794_650_044_290_i64, "attemptId": "att-7c1", "conversationId": 12,
            "runId": "run-320", "operationId": "call-88", "pluginId": "mcp",
            "type": "tool.failed", "summary": "mcp_calendar_list_events failed",
            "detailsJson": "{\"error\":\"timeout\"}",
        },
        {
            "id": 4104, "at": 1_794_650_049_530_i64, "attemptId": "att-7c1", "conversationId": 12,
            "runId": "run-320", "operationId": null, "pluginId": null,
            "type": "model.completed", "summary": "model completed",
            "detailsJson": "{\"stopReason\":\"stop\",\"tokens\":2152}",
        },
    ]))
    .expect("the scene's events match the contract")
}

/// Raphie's built-in instructions, shortened.
const BUILT_IN_INSTRUCTIONS: &str = "## Cards\nWhen your answer is a set of items the owner will scan, such as a day's events, open tickets or the tasks on a board, call show_card with them instead of writing a list or table.\n\n## Questions\nWhen you need the owner to decide something before you can go on, call ask_owner with the question and its answers.";

/// A made-up owner who has filled in a bot's Settings → You.
pub fn owner_profile() -> OwnerProfile {
    OwnerProfile {
        name: "Hana Girma".into(),
        call_me: "Hana".into(),
        time_zone: "Africa/Addis_Ababa".into(),
        about: "I run a small design studio. Mornings are for deep work, so keep anything non-urgent until after lunch.".into(),
        updated_at: Some(1_794_650_049_530.0),
    }
}

/// Opens the first bot's Settings → You with `owner` loaded, or still
/// loading.
fn open_owner(ui: &mut Ui, owner: Option<OwnerProfile>) {
    settings_account(ui);
    if let Some(owner) = owner {
        ui.model.apply(Event::Owner {
            bot_id: FIRST_BOT.into(),
            owner,
        });
    }
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Owner,
    }));
}

/// Settings → You, filled in, nothing edited.
pub fn settings_owner(ui: &mut Ui) {
    open_owner(ui, Some(owner_profile()));
}

/// Settings → You with the time zone changed, so the save bar shows.
pub fn settings_owner_edited(ui: &mut Ui) {
    open_owner(ui, Some(owner_profile()));
    ui.owner.time_zone = "Europe/Berlin".into();
}

/// Settings → You before the profile has arrived.
pub fn settings_owner_loading(ui: &mut Ui) {
    open_owner(ui, None);
}

/// Opens Settings → Diagnostics with `traces` for the last hour.
fn open_diagnostics(ui: &mut Ui, traces: Option<TraceDiagnostics>) {
    settings_account(ui);
    ui.model.apply(Event::Install(InstallSettings {
        telemetry_enabled: true,
        name: "homelab".into(),
    }));
    ui.open_settings(Some(Page::Diagnostics));
    if let Some(data) = traces {
        ui.model.apply(Event::Traces {
            hours: 1,
            data: Box::new(data),
        });
    }
}

/// Settings → Diagnostics with three spans, the failed one unfolded.
pub fn settings_diagnostics(ui: &mut Ui) {
    open_diagnostics(ui, Some(trace_diagnostics(true)));
    ui.spans
        .open
        .insert("4bf92f3577b34da6a3ce929d0e0e4736:c7ad6b7169203331".into());
}

/// Diagnostics while the trace backend does not answer.
pub fn settings_diagnostics_unavailable(ui: &mut Ui) {
    open_diagnostics(ui, None);
    ui.model.apply(Event::TracesFailed { hours: 1 });
}

fn open_activity(ui: &mut Ui, events: Option<Vec<ActivityEvent>>) {
    settings_account(ui);
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Activity,
    }));
    if let Some(items) = events {
        ui.model.apply(Event::BotActivity {
            bot_id: FIRST_BOT.into(),
            run: None,
            items,
        });
    }
}

/// Settings → Activity with four events, the failed one unfolded.
pub fn settings_activity(ui: &mut Ui) {
    open_activity(ui, Some(bot_events()));
    ui.events.open.insert("4103".into());
}

/// Activity before the bot did anything.
pub fn settings_activity_empty(ui: &mut Ui) {
    open_activity(ui, Some(Vec::new()));
}

/// Activity before the events have arrived.
pub fn settings_activity_loading(ui: &mut Ui) {
    open_activity(ui, None);
}

/// Activity opened from a reply's steps: one run's events, its failed step
/// unfolded and marked.
pub fn settings_activity_run(ui: &mut Ui) {
    settings_account(ui);
    ui.open_run_activity("run-320", Some("call-88".into()));
    ui.model.apply(Event::BotActivity {
        bot_id: FIRST_BOT.into(),
        run: Some("run-320".into()),
        items: bot_events(),
    });
}

/// Made-up jobs in the states a card can show: recurring and active with a
/// finished run, a one-time reminder that failed, and a paused job that
/// never ran, saved before Raphie recorded who makes a job.
pub fn scheduled_jobs() -> Vec<ScheduledJob> {
    serde_json::from_value(json!([
        {
            "id": "job-brief", "name": "Morning project brief",
            "prompt": "Summarize the project's open tasks and suggest today's priorities.",
            "everyMinutes": 1440, "firstRunAt": 1_794_200_400_000_i64,
            "enabled": true, "nextRunAt": 1_794_718_800_000_i64,
            "lastRunAt": 1_794_632_400_000_i64, "lastStatus": "submitted", "confirmed": true,
            "lastRun": {
                "id": "run-104", "jobId": "job-brief", "name": "Morning project brief",
                "scheduledFor": 1_794_632_400_000_i64, "startedAt": 1_794_632_400_000_i64,
                "finishedAt": 1_794_632_460_000_i64, "status": "completed",
                "sessionId": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "turnId": "t-311",
                "acknowledgedAt": null,
            },
        },
        {
            "id": "job-renewal", "name": "Renew the domain",
            "prompt": "Remind me to renew the domain before it lapses.",
            "everyMinutes": null, "firstRunAt": 1_794_546_000_000_i64,
            "enabled": false, "nextRunAt": 1_794_546_000_000_i64,
            "lastRunAt": 1_794_546_000_000_i64, "lastStatus": "failed", "confirmed": true,
            "lastRun": {
                "id": "run-101", "jobId": "job-renewal", "name": "Renew the domain",
                "scheduledFor": 1_794_546_000_000_i64, "startedAt": 1_794_546_000_000_i64,
                "finishedAt": 1_794_546_001_000_i64, "status": "failed",
                "failureReason": "no_model", "sessionId": null, "turnId": null,
                "acknowledgedAt": null,
            },
        },
        {
            "id": "job-digest", "name": "Weekly reading digest",
            "prompt": "List what I saved to read this week, shortest first.",
            "everyMinutes": 10080, "firstRunAt": 1_794_805_200_000_i64,
            "enabled": false, "nextRunAt": 1_794_805_200_000_i64,
            "lastRunAt": null, "lastStatus": null,
        },
    ]))
    .expect("the scene's jobs match the contract")
}

/// A made-up page of runs, newest first, with more behind it.
pub fn job_runs() -> Paged<JobRun> {
    serde_json::from_value(json!({
        "items": [
            {
                "id": "run-105", "jobId": "job-brief", "name": "Morning project brief",
                "scheduledFor": 1_794_650_000_000_i64, "late": true,
                "startedAt": 1_794_650_100_000_i64, "finishedAt": null, "status": "running",
                "sessionId": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "turnId": "t-320",
                "acknowledgedAt": null,
            },
            {
                "id": "run-104", "jobId": "job-brief", "name": "Morning project brief",
                "scheduledFor": 1_794_632_400_000_i64, "startedAt": 1_794_632_400_000_i64,
                "finishedAt": 1_794_632_460_000_i64, "status": "completed",
                "sessionId": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b", "turnId": "t-311",
                "acknowledgedAt": null,
            },
            {
                "id": "run-101", "jobId": "job-renewal", "name": "Renew the domain",
                "scheduledFor": 1_794_546_000_000_i64, "startedAt": 1_794_546_000_000_i64,
                "finishedAt": 1_794_546_001_000_i64, "status": "failed",
                "failureReason": "no_model", "sessionId": null, "turnId": null,
                "acknowledgedAt": null,
            },
        ],
        "next": "cursor-older",
    }))
    .expect("the scene's runs match the contract")
}

/// Opens Settings → Scheduled jobs with `jobs`, and answers the runs it
/// asks for with `runs`.
fn open_jobs(ui: &mut Ui, jobs: Option<Vec<ScheduledJob>>, runs: Option<Paged<JobRun>>) {
    settings_account(ui);
    if let Some(items) = jobs {
        ui.model.apply(Event::Jobs {
            bot_id: FIRST_BOT.into(),
            items,
        });
    }
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Jobs,
    }));
    // The page asked for the newest runs; the answer carries its ticket.
    if let (Some(Command::LoadJobRuns { ticket, .. }), Some(page)) = (ui.sent.last(), runs) {
        ui.model.apply(Event::JobRuns {
            ticket: *ticket,
            older: false,
            page,
        });
    }
}

/// A made-up bot's work items: four open, one a scheduled job's and one
/// handed to another bot, and two closed.
pub fn work_items() -> raphie_core::model::WorkLists {
    let item = |value: serde_json::Value| -> raphie_core::contracts::WorkItem {
        serde_json::from_value(value).expect("the scene's work items match the contract")
    };
    raphie_core::model::WorkLists {
        open: vec![
            item(json!({
                "id": "w-2", "title": "Venue research for the team offsite", "status": "active",
                "notes": "Shortlist of five venues in Lisbon and Porto with room for 30, catering and a meeting room. Checking availability for the second week of December.",
                "result": { "text": "Three venues have the second week free.", "at": 1_794_650_000_000_i64 },
                "opened": { "at": 1_794_600_000_000_i64, "by": "bot" },
                "updatedAt": 1_794_650_000_000_i64,
            })),
            item(json!({
                "id": "w-1", "title": "Flights to Lisbon", "status": "waiting",
                "waitingOn": "you to pick a date",
                "reminderAt": 1_794_690_000_000_i64,
                "notes": "Two direct options for the first week of December. Prices hold until Friday.",
                "opened": { "at": 1_794_500_000_000_i64, "by": "bot" },
                "updatedAt": 1_794_640_000_000_i64,
            })),
            item(json!({
                "id": "w-5", "title": "Morning brief", "status": "active",
                "notes": "Summarise today's calendar and open work.",
                "origin": { "kind": "job", "jobId": "job-1" },
                "nextAt": 1_794_690_000_000_i64,
                "result": { "text": "Good morning. You have two meetings today.", "at": 1_794_630_000_000_i64 },
                "opened": { "at": 1_794_100_000_000_i64, "by": "owner" },
                "updatedAt": 1_794_630_000_000_i64,
            })),
            item(json!({
                "id": "w-6", "title": "Compare memory backends", "status": "waiting",
                "waitingOn": "Research to finish",
                "notes": "Compare Hindsight and Honcho and recommend one.",
                "origin": { "kind": "handoff-sent", "handoffId": "h-1", "bot": { "id": "research", "name": "Research" } },
                "opened": { "at": 1_794_620_000_000_i64, "by": "bot" },
                "updatedAt": 1_794_620_000_000_i64,
            })),
        ],
        closed: vec![
            item(json!({
                "id": "w-4", "title": "Book a dentist appointment", "status": "dropped",
                "notes": "",
                "opened": { "at": 1_794_400_000_000_i64, "by": "owner" },
                "updatedAt": 1_794_450_000_000_i64,
                "closed": { "at": 1_794_450_000_000_i64, "by": "owner" },
            })),
            item(json!({
                "id": "w-3", "title": "Renew passport", "status": "done",
                "notes": "",
                "result": { "text": "Appointment booked for 3 December.", "at": 1_794_300_000_000_i64 },
                "opened": { "at": 1_794_200_000_000_i64, "by": "bot" },
                "updatedAt": 1_794_300_000_000_i64,
                "closed": { "at": 1_794_300_000_000_i64, "by": "bot" },
            })),
        ],
    }
}

/// Settings → Work with open and closed items.
pub fn settings_work(ui: &mut Ui) {
    settings_account(ui);
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Work,
    }));
    let lists = work_items();
    ui.model.apply(Event::Work {
        bot_id: FIRST_BOT.into(),
        open: lists.open,
        closed: lists.closed,
    });
}

/// A job with a page-long prompt, as the Work page shows its item's.
pub const LONG_PROMPT: &str = "## What to check\n\n- Pricing pages of Acme, Northwind, Globex and Initech: every tier, monthly and annual.\n- New add-ons, seat minimums or usage caps.\n- Only what changed since last week; skip the report if nothing moved.\n\n## How to report\n\nOne table per competitor with the old and new price. Flag anything over 5% in **bold**. Save the raw page snapshots under `pricing/` in the workspace.\n\n## Notes\n\nGlobex hides annual prices behind a form; use the sales PDF from October and say that it may be stale.\n\nNorthwind prices by region. Check the US and EU pages and report both when they differ.";

/// Work with its job's item open: the job's long prompt, clamped, and a
/// failed last run.
pub fn settings_work_job(ui: &mut Ui) {
    settings_work(ui);
    let job: ScheduledJob = serde_json::from_value(json!({
        "id": "job-1", "name": "Morning brief", "prompt": LONG_PROMPT,
        "everyMinutes": 1440, "firstRunAt": 1_794_200_400_000_i64,
        "enabled": true, "nextRunAt": 1_794_690_000_000_i64,
        "lastRunAt": null, "lastStatus": null, "confirmed": true, "lastRun": null,
    }))
    .expect("the scene's job matches the contract");
    ui.model.apply(Event::Jobs {
        bot_id: FIRST_BOT.into(),
        items: vec![job],
    });
    if let Some(lists) = ui.model.work.get_mut(FIRST_BOT)
        && let Some(item) = lists.open.iter_mut().find(|item| item.id == "w-5")
    {
        item.notes = LONG_PROMPT.into();
        if let Some(result) = item.result.as_mut() {
            result.outcome = Some("failed".into());
        }
    }
    ui.work_view.open = Some("w-5".into());
}

/// Work with an item from the chat open, waiting on the owner.
pub fn settings_work_item(ui: &mut Ui) {
    settings_work(ui);
    ui.work_view.open = Some("w-1".into());
}

/// Work with an item whose work runs in T3 Code open: waiting on the
/// owner there, with its branch and pull request.
pub fn settings_work_linked(ui: &mut Ui) {
    settings_work(ui);
    let linked: raphie_core::contracts::WorkItem = serde_json::from_value(json!({
        "id": "w-7", "title": "Reproduce the checkout timeout", "status": "waiting",
        "waitingOn": "T3 Code",
        "notes": "Some users see checkout time out after 30 seconds.",
        "link": {
            "app": "T3 Code", "ref": "5f1c2a90", "title": "Reproduce the checkout timeout",
            "url": "t3-thread://v2/fixture/5f1c2a90", "state": "running", "needsOwner": true,
            "branch": "fix/checkout-timeout",
            "pullRequests": [{ "label": "acme/shop#42", "url": "https://github.com/acme/shop/pull/42", "state": "open" }],
        },
        "opened": { "at": 1_794_660_000_000_i64, "by": "bot" },
        "updatedAt": 1_794_670_000_000_i64,
    }))
    .expect("the scene's linked item matches the contract");
    if let Some(lists) = ui.model.work.get_mut(FIRST_BOT) {
        lists.open.insert(0, linked);
    }
    ui.work_view.open = Some("w-7".into());
}

/// Work with its first item running in the background.
pub fn settings_work_running(ui: &mut Ui) {
    settings_work(ui);
    if let Some(lists) = ui.model.work.get_mut(FIRST_BOT) {
        lists.open[0].run = Some(raphie_core::contracts::WorkRun {
            started_at: now_ms() - 60_000,
            turn_id: Some("t-run".into()),
        });
    }
}

/// The chat with two background results and a work item reminder.
pub fn conversation_work(ui: &mut Ui) {
    conversation(ui);
    let Some(observation) = ui
        .model
        .conversation
        .as_mut()
        .and_then(|c| c.observation.as_mut())
    else {
        return;
    };
    use raphie_core::contracts::{HandoffOutcome, TurnWork, TurnWorkKind};
    // The second is a task Raphie handed off: its tab names the sender.
    for (turn, (title, outcome, request, from)) in observation.turns.iter_mut().zip([
        (
            "Venue research",
            HandoffOutcome::Completed,
            "look into venues for the offsite",
            None,
        ),
        (
            "Catering quotes",
            HandoffOutcome::Cancelled,
            "compare catering quotes",
            Some("Raphie"),
        ),
    ]) {
        turn.work = Some(TurnWork {
            item_id: "w-2".into(),
            title: title.into(),
            kind: TurnWorkKind::Result,
            outcome: Some(outcome),
            request: Some(request.into()),
            from: from.map(Into::into),
        });
    }
    let mut reminder = turn(
        "t3",
        -60_000,
        "",
        Some("Reminder: Flights to Lisbon"),
        "done",
    );
    reminder["work"] = json!({
        "itemId": "w-1",
        "title": "Flights to Lisbon",
        "kind": "reminder",
    });
    observation.turns.push(from_json(reminder));
}

/// Work with an item open in the "Edit item" dialog.
pub fn settings_work_edit(ui: &mut Ui) {
    settings_work(ui);
    ui.open_work_form(Some("w-1"));
}

/// Settings → Scheduled jobs with three jobs and their recent runs.
pub fn settings_jobs(ui: &mut Ui) {
    open_jobs(ui, Some(scheduled_jobs()), Some(job_runs()));
}

/// Scheduled jobs with the "Create a job" dialog open on a draft whose
/// date is not one.
pub fn settings_jobs_create(ui: &mut Ui) {
    settings_jobs(ui);
    ui.open_job_form();
    ui.job.name = TextEdit::new("Friday wrap-up");
    ui.job.prompt = TextEdit::new("Summarize what shipped this week and what slipped.");
    ui.job.minutes = TextEdit::new("10080");
    ui.job.date = TextEdit::new("next Friday");
    ui.job.time = TextEdit::new("16:30");
    ui.add_job();
}

/// Scheduled jobs before any job was created.
pub fn settings_jobs_empty(ui: &mut Ui) {
    let nothing = Paged {
        items: Vec::new(),
        next: None,
    };
    open_jobs(ui, Some(Vec::new()), Some(nothing));
}

/// Scheduled jobs before the jobs have arrived.
pub fn settings_jobs_loading(ui: &mut Ui) {
    open_jobs(ui, None, None);
}

/// A made-up listing of the top of a workspace, or of its `reports` folder.
pub fn workspace_listing(folder: bool) -> WorkspaceListing {
    let items = if folder {
        json!([
            {
                "path": "/workspace/reports/q3-summary.csv", "name": "q3-summary.csv",
                "kind": "file", "bytes": 48_211, "modifiedAt": 1_794_563_700_000_i64,
            },
            {
                "path": "/workspace/reports/q3-summary.md", "name": "q3-summary.md",
                "kind": "file", "bytes": 6_402, "modifiedAt": 1_794_563_760_000_i64,
            },
        ])
    } else {
        json!([
            {
                "path": "/workspace/reports", "name": "reports",
                "kind": "directory", "bytes": 0, "modifiedAt": 1_794_563_760_000_i64,
            },
            {
                "path": "/workspace/README.md", "name": "README.md",
                "kind": "file", "bytes": 1_180, "modifiedAt": 1_794_300_000_000_i64,
            },
            {
                "path": "/workspace/latest", "name": "latest",
                "kind": "symlink", "bytes": 0, "modifiedAt": 1_794_563_760_000_i64,
            },
            {
                "path": "/workspace/plan-2027.xlsx", "name": "plan-2027.xlsx",
                "kind": "file", "bytes": 2_411_724, "modifiedAt": 1_794_650_100_000_i64,
            },
        ])
    };
    serde_json::from_value(json!({
        "path": if folder { "/workspace/reports" } else { "/workspace" },
        "revision": 41,
        "items": items,
    }))
    .expect("the scene's workspace listing matches the contract")
}

fn open_workspace(ui: &mut Ui, listing: Option<WorkspaceListing>) {
    settings_account(ui);
    ui.model.apply(Event::Sandbox {
        bot_id: FIRST_BOT.into(),
        info: Box::new(sandbox_info(false)),
    });
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Workspace,
    }));
    if let Some(listing) = listing {
        // A listing of a folder below the top means the owner opened it.
        ui.model.files.open(FIRST_BOT, &listing.path);
        ui.model.apply(Event::WorkspaceFiles {
            bot_id: FIRST_BOT.into(),
            listing,
        });
    }
}

/// Settings → Workspace at the top of the workspace.
pub fn settings_workspace(ui: &mut Ui) {
    open_workspace(ui, Some(workspace_listing(false)));
}

/// Workspace inside a folder, just after a file was downloaded.
pub fn settings_workspace_folder(ui: &mut Ui) {
    open_workspace(ui, Some(workspace_listing(true)));
    ui.model.files.saved = Some("q3-summary.csv".into());
}

/// Workspace before the bot wrote any file.
pub fn settings_workspace_empty(ui: &mut Ui) {
    let mut listing = workspace_listing(false);
    listing.items.clear();
    open_workspace(ui, Some(listing));
}

/// Workspace before the listing has arrived.
pub fn settings_workspace_loading(ui: &mut Ui) {
    open_workspace(ui, None);
}

/// Made-up sandbox details: just-bash as first installed, or a container
/// the owner has acknowledged.
pub fn sandbox_info(container: bool) -> SandboxInfo {
    let (id, name) = if container {
        ("container", "Container")
    } else {
        ("just-bash", "just-bash")
    };
    serde_json::from_value(json!({
        "settings": {
            "provider": id, "idleMinutes": 30,
            "diskQuotaMiB": if container { json!(4096) } else { Value::Null },
            "hostNetworkAcknowledged": container, "revision": 3,
        },
        "providers": [
            { "id": "just-bash", "name": "just-bash", "available": true, "reason": null },
            { "id": "container", "name": "Container", "available": true, "reason": null },
        ],
        "provider": { "id": id, "name": name, "version": "2.9.0" },
        "isolation": if container { "container" } else { "virtual-filesystem" },
        "capabilities": { "network": container, "hostFiles": false, "nativeCode": container },
        "root": "/workspace", "revision": 41,
        "executions": { "admitted": 1, "capacity": 8, "runtimeConcurrency": 4 },
        "usage": {
            "fileBytes": 18_874_368,
            "entries": if container { Value::Null } else { json!(1284) },
            "receiptBytes": if container { Value::Null } else { json!(412_672) },
        },
        "limits": {
            "timeoutMs": 120_000, "sourceBytes": 65_536, "outputBytes": 1_048_576,
            "fileBytes": if container { json!(4_294_967_296_u64) } else { json!(104_857_600) },
            "entries": if container { Value::Null } else { json!(10_000) },
            "receiptsBytes": if container { Value::Null } else { json!(10_485_760) },
        },
    }))
    .expect("the scene's sandbox details match the contract")
}

fn open_sandbox(ui: &mut Ui, info: Option<SandboxInfo>) {
    settings_account(ui);
    if let Some(info) = info {
        ui.model.apply(Event::Sandbox {
            bot_id: FIRST_BOT.into(),
            info: Box::new(info),
        });
    }
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Sandbox,
    }));
}

/// Settings → Sandbox on just-bash, nothing edited.
pub fn settings_sandbox(ui: &mut Ui) {
    open_sandbox(ui, Some(sandbox_info(false)));
}

/// Sandbox on a container, with the idle minutes edited so the save bar
/// shows.
pub fn settings_sandbox_container(ui: &mut Ui) {
    open_sandbox(ui, Some(sandbox_info(true)));
    ui.sandbox.idle = TextEdit::new("90");
}

/// Sandbox before the details have arrived.
pub fn settings_sandbox_loading(ui: &mut Ui) {
    open_sandbox(ui, None);
}

/// Made-up channels: Discord connected for two users, Slack connected to a
/// workspace for one member, and Telegram connected with one verified
/// account. `pairing` puts a pairing code out.
pub fn channel_settings(pairing: bool) -> ChannelSettings {
    serde_json::from_value(json!({
        "discord": {
            "allowedUserIds": ["318274650912345678", "402915873364512001"],
            "channelId": "", "connected": true, "tokenConfigured": true, "conflict": false,
        },
        "slack": {
            "allowedUserIds": ["U012AB3CD"], "channelId": "", "teamName": "Northwind",
            "connected": true, "problem": null, "tokenConfigured": true, "conflict": false,
        },
        "telegram": {
            "enabled": true, "connected": true, "tokenConfigured": true,
            "botUsername": "raphie_example_bot", "verifiedUserIds": ["7300112233"],
            "pairingExpiresAt": if pairing { json!(PAIRING_EXPIRES) } else { Value::Null },
            "problem": null,
        },
    }))
    .expect("the scene's channels match the contract")
}

/// When the scenes' pairing code expires.
const PAIRING_EXPIRES: i64 = 1_794_650_400_000;

/// A made-up home channel: one Telegram conversation, selected or not.
pub fn channel_home(selected: bool) -> ChannelHomeSettings {
    serde_json::from_value(json!({
        "selected": if selected { json!("telegram:7300112233") } else { Value::Null },
        "destinations": [{
            "id": "telegram:7300112233", "platform": "telegram",
            "conversationId": "telegram:7300112233", "userId": "7300112233",
        }],
    }))
    .expect("the scene's home channel matches the contract")
}

fn open_channels(ui: &mut Ui, settings: Option<ChannelSettings>, home: ChannelHomeSettings) {
    settings_account(ui);
    if let Some(settings) = settings {
        ui.model.apply(Event::Channels {
            bot_id: FIRST_BOT.into(),
            settings,
        });
        ui.model.apply(Event::ChannelHome {
            bot_id: FIRST_BOT.into(),
            home,
        });
    }
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Channels,
    }));
}

/// Settings → Channels with both services connected and a home channel.
pub fn settings_channels(ui: &mut Ui) {
    open_channels(ui, Some(channel_settings(false)), channel_home(true));
}

/// Channels with the Discord form open on an application another bot
/// already uses.
pub fn settings_channels_discord(ui: &mut Ui) {
    let mut settings = channel_settings(false);
    if let Some(discord) = &mut settings.discord {
        discord.connected = false;
        discord.conflict = true;
    }
    open_channels(ui, Some(settings), channel_home(true));
    ui.toggle_discord();
}

/// Channels with the Slack form open on its saved settings.
pub fn settings_channels_slack(ui: &mut Ui) {
    open_channels(ui, Some(channel_settings(false)), channel_home(true));
    ui.toggle_slack();
}

/// Channels with Slack reconnecting by itself and Discord needing a save.
pub fn settings_channels_reconnecting(ui: &mut Ui) {
    let mut settings = channel_settings(false);
    if let Some(slack) = &mut settings.slack {
        slack.connected = false;
    }
    if let Some(discord) = &mut settings.discord {
        discord.connected = false;
    }
    open_channels(ui, Some(settings), channel_home(true));
}

/// Channels with Slack refusing its app-level token: the longest Slack
/// status.
pub fn settings_channels_slack_down(ui: &mut Ui) {
    let mut settings = channel_settings(false);
    if let Some(slack) = &mut settings.slack {
        slack.connected = false;
        slack.problem = Some("token".into());
    }
    open_channels(ui, Some(settings), channel_home(true));
}

/// Channels with the Telegram panel open and a pairing code out.
pub fn settings_channels_telegram(ui: &mut Ui) {
    open_channels(ui, Some(channel_settings(true)), channel_home(false));
    ui.toggle_telegram();
    ui.model.telegram_pairing = Some((
        FIRST_BOT.into(),
        TelegramPairingCode {
            code: "K7Q2-M9XD".into(),
            expires_at: PAIRING_EXPIRES,
        },
    ));
}

/// Channels before anything was connected.
pub fn settings_channels_empty(ui: &mut Ui) {
    let nothing = ChannelSettings {
        discord: None,
        slack: None,
        telegram: None,
    };
    let home = ChannelHomeSettings {
        selected: None,
        destinations: Vec::new(),
    };
    open_channels(ui, Some(nothing), home);
}

/// Channels before the settings have arrived.
pub fn settings_channels_loading(ui: &mut Ui) {
    let home = ChannelHomeSettings {
        selected: None,
        destinations: Vec::new(),
    };
    open_channels(ui, None, home);
}

/// Made-up MCP connections in each state a row can show: connected, waiting
/// for authorization, and paused.
pub fn mcp_connections() -> Vec<McpConnection> {
    serde_json::from_value(json!([
        {
            "id": "mcp-calendar", "name": "Calendar",
            "summary": "Calendars, events and free time.",
            "transport": "http", "address": "https://calendar.example.com/mcp",
            "enabled": true, "connected": true, "toolCount": 12, "credentialConfigured": true,
        },
        {
            "id": "mcp-docs", "name": "Team docs",
            "summary": "Search and read the team's documents.",
            "transport": "http", "address": "https://docs.example.com/mcp",
            "enabled": true, "connected": false, "toolCount": 0, "credentialConfigured": false,
            "authorizationUrl": "https://docs.example.com/oauth/authorize?state=made-up",
        },
        {
            "id": "mcp-files", "name": "Project files",
            "summary": "A kanban tracker. An account has boards; a board holds cards in columns. A new card starts in triage until someone moves it to a column.",
            "transport": "stdio", "address": "npx",
            "enabled": false, "connected": false, "toolCount": 0, "credentialConfigured": false,
        },
    ]))
    .expect("the scene's MCP connections match the contract")
}

/// Made-up skills: one on, one off, and one with a broken SKILL.md.
pub fn skill_list() -> Vec<SkillSummary> {
    serde_json::from_value(json!([
        {
            "name": "literature-review", "enabled": false, "problem": null,
            "description": "Find, read and compare papers on a topic; cite every claim.",
            "files": ["SKILL.md"],
        },
        {
            "name": "notes", "enabled": true, "description": "",
            "problem": "SKILL.md has no description.", "files": ["SKILL.md"],
        },
        {
            "name": "weekly-report", "enabled": true, "problem": null,
            "description": "Write the Friday status report from this week's notes, in the team template.",
            "files": ["SKILL.md", "assets/template.md", "assets/logo.png"],
        },
    ]))
    .expect("the scene's skills match the contract")
}

/// The weekly-report skill with its files, as the editor loads it.
pub fn skill_detail() -> SkillDetail {
    serde_json::from_value(json!({
        "name": "weekly-report", "enabled": true, "problem": null,
        "description": "Write the Friday status report from this week's notes, in the team template.",
        "files": ["SKILL.md", "assets/template.md", "assets/logo.png"],
        "contents": [
            {
                "path": "SKILL.md", "bytes": 240,
                "text": "---\nname: weekly-report\ndescription: Write the Friday status report from this week's notes, in the team template.\n---\n\n# Weekly report\n\n1. Read this week's notes in the workspace.\n2. Fill assets/template.md section by section.\n3. Keep each section under five bullets.\n",
            },
            { "path": "assets/template.md", "bytes": 30, "text": "# Week of …\n\n## Done\n\n## Next\n" },
            { "path": "assets/logo.png", "bytes": 2048, "text": null },
        ],
    }))
    .expect("the scene's skill matches the contract")
}

fn open_skills(ui: &mut Ui, items: Option<Vec<SkillSummary>>) {
    settings_account(ui);
    if let Some(items) = items {
        ui.model.apply(Event::Skills {
            bot_id: FIRST_BOT.into(),
            items,
        });
    }
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Skills,
    }));
}

/// A conversation whose message invoked a skill: it shows as the skill.
pub fn conversation_skill(ui: &mut Ui) {
    open(
        ui,
        "s-1",
        observation(
            "Weekly report",
            vec![turn(
                "t1",
                -60_000,
                "/weekly-report for the design team",
                Some("Here is this week's report."),
                "done",
            )],
            None,
            "idle",
            vec![],
            vec![],
        ),
    );
    ui.model.apply(Event::Skills {
        bot_id: FIRST_BOT.into(),
        items: skill_list(),
    });
}

/// A reply in which the bot changed its own personality and what it knows
/// about the owner: a note for each under the reply, with Undo while its
/// change is the current revision.
pub fn conversation_self_updates(ui: &mut Ui) {
    open(
        ui,
        "s-1",
        observation(
            "Shorter replies",
            vec![turn(
                "t1",
                -60_000,
                "Keep your replies shorter from now on. Also, I moved to Berlin.",
                Some("Done. I will keep replies short, and I noted that you live in Berlin now."),
                "done",
            )],
            None,
            "idle",
            vec![],
            vec![
                activity(
                    1,
                    -58_000,
                    "t1",
                    Some("op-p"),
                    "tool.started",
                    "update_personality started",
                    json!({}),
                ),
                activity(
                    2,
                    -57_600,
                    "t1",
                    Some("op-p"),
                    "tool.completed",
                    "update_personality completed",
                    json!({}),
                ),
                activity(
                    3,
                    -57_400,
                    "t1",
                    Some("op-o"),
                    "tool.started",
                    "update_owner_profile started",
                    json!({}),
                ),
                activity(
                    4,
                    -57_000,
                    "t1",
                    Some("op-o"),
                    "tool.completed",
                    "update_owner_profile completed",
                    json!({}),
                ),
                activity(
                    5,
                    -55_000,
                    "t1",
                    None,
                    "model.completed",
                    "model completed",
                    json!({"stopReason": "stop", "usage": {"totalTokens": 412, "cost": {"total": 0.0021}}}),
                ),
            ],
        ),
    );
    let mut bots = ui.model.bots.clone();
    bots[0].revision = 4;
    bots[0].changed_by = Some("bot".into());
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots,
    });
    let revision = |number: u32, offset_ms: i64, by: &str, personality: &str| {
        from_json::<BotRevision>(json!({
            "revision": number, "name": "Raphie", "description": "Your personal assistant.",
            "color": null, "personality": personality, "changedBy": by,
            "updatedAt": now_ms() + offset_ms,
        }))
    };
    ui.model.apply(Event::BotHistory {
        bot_id: FIRST_BOT.into(),
        items: vec![
            revision(
                4,
                -57_800,
                "bot",
                "Be thoughtful and candid. Keep replies short.",
            ),
            revision(3, -900_000, "owner", PERSONALITY),
        ],
    });
    ui.model.apply(Event::Owner {
        bot_id: FIRST_BOT.into(),
        owner: OwnerProfile {
            time_zone: "Europe/Berlin".into(),
            updated_at: Some((now_ms() - 57_200) as f64),
            ..owner_profile()
        },
    });
}

/// Two replies in which the bot saved skills: it wrote release-notes, then
/// improved the owner's weekly-report. Only the latest change of each can
/// be undone.
pub fn conversation_skill_notes(ui: &mut Ui) {
    let step = |id: i64, offset: i64, op: &str, kind: &str| {
        activity(
            id,
            offset,
            if op == "op-s1" { "t1" } else { "t2" },
            Some(op),
            kind,
            &format!("save_skill {}", kind.trim_start_matches("tool.")),
            json!({}),
        )
    };
    open(
        ui,
        "s-1",
        observation(
            "Release notes",
            vec![
                turn(
                    "t1",
                    -120_000,
                    "Write this week's release notes, same as last Friday.",
                    Some(
                        "Done; they're in release-notes.md. This is the third Friday, so I saved the steps as a skill: next time just say /release-notes.",
                    ),
                    "done",
                ),
                turn(
                    "t2",
                    -60_000,
                    "In the weekly report, lead with risks from now on.",
                    Some("Done. I updated your weekly-report skill to put risks first."),
                    "done",
                ),
            ],
            None,
            "idle",
            vec![],
            vec![
                step(1, -118_000, "op-s1", "tool.started"),
                step(2, -117_600, "op-s1", "tool.completed"),
                step(3, -58_000, "op-s2", "tool.started"),
                step(4, -57_600, "op-s2", "tool.completed"),
            ],
        ),
    );
    let now = now_ms();
    let change = |op: &str, name: &str, kind: &str, offset: i64| {
        from_json::<SkillChange>(json!({
            "id": format!("c-{op}"), "callId": op, "name": name, "kind": kind,
            "at": now + offset, "undoable": true, "undone": false,
        }))
    };
    let found = [
        change("op-s1", "release-notes", "created", -117_800),
        change("op-s2", "weekly-report", "edited", -57_800),
    ];
    for note in ui.self_update_notes() {
        let change = found
            .iter()
            .find(|change| change.call_id == note.id)
            .cloned();
        ui.model.apply(Event::SkillChangeFound {
            note: note.key(),
            change,
        });
    }
    ui.model.apply(Event::Skills {
        bot_id: FIRST_BOT.into(),
        items: bot_skill_list(),
    });
}

/// Settings → Skills after the bot wrote one skill and edited another.
pub fn settings_skills_by_bot(ui: &mut Ui) {
    open_skills(ui, Some(bot_skill_list()));
}

/// The scene's skills with release-notes written by the bot and
/// weekly-report edited by it.
pub fn bot_skill_list() -> Vec<SkillSummary> {
    let now = now_ms();
    let mut items = skill_list();
    for item in &mut items {
        if item.name == "weekly-report" {
            item.bot_change = Some(from_json(json!({ "kind": "edited", "at": now - 57_800 })));
        }
    }
    items.push(from_json(json!({
        "name": "release-notes", "enabled": true, "problem": null,
        "description": "Write release notes from the week's merged pull requests, grouped by area.",
        "files": ["SKILL.md"],
        "botChange": { "kind": "created", "at": now - 117_800 },
    })));
    items.sort_by(|a, b| a.name.cmp(&b.name));
    items
}

/// A new conversation with "/" typed: commands, then the bot's skills.
pub fn composer_slash(ui: &mut Ui) {
    new_conversation(ui);
    ui.model.apply(Event::Skills {
        bot_id: FIRST_BOT.into(),
        items: skill_list(),
    });
    ui.composer = TextEdit::new("/");
    ui.composer.focused = true;
    ui.composer.set_caret(1);
}

/// Settings → Skills with one skill on, one off and one broken.
pub fn settings_skills(ui: &mut Ui) {
    open_skills(ui, Some(skill_list()));
}

/// Skills before the bot has any.
pub fn settings_skills_empty(ui: &mut Ui) {
    open_skills(ui, Some(Vec::new()));
}

/// The editor on weekly-report, with its template open and edited.
pub fn settings_skills_editor(ui: &mut Ui) {
    open_skills(ui, Some(skill_list()));
    ui.open_skill("weekly-report");
    ui.model.apply(Event::Skill {
        bot_id: FIRST_BOT.into(),
        detail: Box::new(skill_detail()),
    });
    ui.skills.editor = Some(SkillEditor::of(&skill_detail()));
    if let Some(editor) = &mut ui.skills.editor {
        editor.open = 1;
        editor.files[1].1 = TextEdit::new("# Week of …\n\n## Done\n\n## Next\n\n## Risks\n");
    }
}

/// The editor on a new skill, from the template.
pub fn settings_skills_new(ui: &mut Ui) {
    open_skills(ui, Some(skill_list()));
    ui.new_skill();
}

/// The import dialog on its GitHub tab, with a link typed.
pub fn settings_skills_import(ui: &mut Ui) {
    open_skills(ui, Some(skill_list()));
    ui.skills.import.open = true;
    ui.skills.import.github = true;
    ui.skills.import.url = TextEdit::new("https://github.com/acme/skills/tree/main/skills/pdf");
}

fn open_mcp(ui: &mut Ui, connections: Option<Vec<McpConnection>>) {
    settings_account(ui);
    if let Some(items) = connections {
        ui.model.apply(Event::Mcp {
            bot_id: FIRST_BOT.into(),
            items,
        });
    }
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Mcp,
    }));
}

/// Settings → MCP with connections in every state.
pub fn settings_mcp(ui: &mut Ui) {
    open_mcp(ui, Some(mcp_connections()));
}

/// MCP with the form set to a local command whose arguments are not
/// a JSON array, so the form says so.
pub fn settings_mcp_command(ui: &mut Ui) {
    open_mcp(ui, Some(Vec::new()));
    ui.mcp.name = TextEdit::new("Project files");
    ui.mcp.choose(McpTransport::Stdio);
    ui.mcp.address = TextEdit::new("npx");
    ui.mcp.args = TextEdit::new("-y a-server");
    // A made-up value. The field is secure, so the snapshot shows dots.
    ui.mcp.env = TextEdit::new(r#"{"API_TOKEN":"not-a-real-token"}"#).secure();
    ui.add_mcp();
}

/// MCP before any server was connected.
pub fn settings_mcp_empty(ui: &mut Ui) {
    open_mcp(ui, Some(Vec::new()));
}

/// MCP before the connections have arrived.
pub fn settings_mcp_loading(ui: &mut Ui) {
    open_mcp(ui, None);
}

/// Made-up saved memories, newest first, as the runtime lists them.
pub fn memory_evidence() -> Vec<MemoryEvidence> {
    serde_json::from_value(json!([
        {
            "id": "mem_01jc8x2v7q", "kind": "fact", "revision": 2,
            "content": "Prefers short answers with the conclusion first, then the reasoning.",
            "source": "session:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b/turn:t-204",
            "eventTime": 1_794_650_100_000_i64,
        },
        {
            "id": "mem_01jc7m4k2d", "kind": "experience", "revision": 1,
            "content": "Moved the weekly planning review to Friday mornings after two Mondays were lost to travel.",
            "source": "session:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b/turn:t-188",
            "eventTime": 1_794_563_700_000_i64,
        },
        {
            "id": "mem_01jc5p9s8h", "kind": "fact", "revision": 1,
            "content": "Works in UTC+3 and keeps evenings after 19:00 free.",
            "source": "session:0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b/turn:t-121",
            "eventTime": 0,
        },
    ]))
    .expect("the scene's memories match the contract")
}

/// Opens Settings → Memory → Browse memory, and answers the list it asks
/// for with `page` (when the back end lists memories at all).
fn open_memories(ui: &mut Ui, hindsight: bool, page: Option<MemoryPage>) {
    settings_account(ui);
    ui.model.apply(Event::Memory {
        bot_id: FIRST_BOT.into(),
        status: memory_status(hindsight),
    });
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::MemoryBrowse,
    }));
    // The page asked for the first page; the answer carries its ticket.
    if let (Some(Command::BrowseMemory { ticket, .. }), Some(page)) = (ui.sent.last(), page) {
        ui.model.apply(Event::MemoryListed {
            ticket: *ticket,
            more: false,
            page,
        });
    }
}

/// Browse memory with a first page of saved memories, one source unfolded.
pub fn settings_memories(ui: &mut Ui) {
    open_memories(
        ui,
        false,
        Some(MemoryPage {
            evidence: memory_evidence(),
            next: Some("cursor-2".into()),
            total: 14,
        }),
    );
    ui.memories.open_sources.insert("mem_01jc8x2v7q".into());
}

/// Browse memory with one memory being corrected and another waiting on
/// "Confirm forget".
pub fn settings_memories_editing(ui: &mut Ui) {
    open_memories(
        ui,
        false,
        Some(MemoryPage {
            evidence: memory_evidence(),
            next: None,
            total: 3,
        }),
    );
    ui.correct_memory("mem_01jc8x2v7q");
    ui.memories.forgetting = Some("mem_01jc7m4k2d".into());
}

/// Browse memory on Hindsight, which searches but does not list.
pub fn settings_memories_search(ui: &mut Ui) {
    open_memories(ui, true, None);
}

/// Browse memory before anything was remembered.
pub fn settings_memories_empty(ui: &mut Ui) {
    open_memories(
        ui,
        false,
        Some(MemoryPage {
            evidence: Vec::new(),
            next: None,
            total: 0,
        }),
    );
}

/// Settings → Providers, with two connections.
pub fn settings_providers(ui: &mut Ui) {
    settings_account(ui);
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Providers,
    }));
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(model_settings()),
    });
}

/// Settings → Providers for a bot with no connection yet.
pub fn settings_providers_empty(ui: &mut Ui) {
    settings_account(ui);
    ui.open_settings(Some(Page::Bot {
        bot_id: "b-research".into(),
        section: BotSection::Providers,
    }));
    let mut settings = model_settings();
    settings.connections.clear();
    settings.models.clear();
    ui.model.apply(Event::BotSettings {
        bot_id: "b-research".into(),
        settings: Box::new(settings),
    });
}

/// A new bot with no provider: it asks for a way to think instead of
/// offering an empty chat.
pub fn bot_setup(ui: &mut Ui) {
    new_conversation(ui);
    ui.model.apply(Event::BotSelected {
        bot_id: "b-research".into(),
    });
    let mut settings = model_settings();
    settings.connections.clear();
    settings.models.clear();
    ui.model.apply(Event::BotSettings {
        bot_id: "b-research".into(),
        settings: Box::new(settings),
    });
}

/// A teammate just added: no model, and its conversation list has come
/// back empty, so it joins through the teammate flow's last step.
pub fn teammate_setup(ui: &mut Ui) {
    bot_setup(ui);
    ui.model.apply(Event::Sessions {
        bot_id: "b-research".into(),
        page: Paged {
            items: vec![],
            next: None,
        },
        more: false,
    });
}

/// Settings → Providers while editing a connection, after a test of a new
/// key failed.
pub fn settings_providers_edit(ui: &mut Ui) {
    settings_providers(ui);
    ui.edit_connection("c-router", "Work");
    ui.providers.key = TextEdit::new("sk-not-a-real-key").secure();
    ui.model.apply(Event::ConnectionFailed {
        message: "The provider rejected this API key.".into(),
    });
}

/// Settings → Providers while adding a connection, with a key typed.
pub fn settings_providers_add(ui: &mut Ui) {
    settings_providers(ui);
    ui.add_connection(FIRST_BOT);
    ui.providers.name = TextEdit::new("Side project");
    // A made-up key. The field is secure, so the snapshot shows dots.
    ui.providers.key = TextEdit::new("sk-not-a-real-key").secure();
}

/// Settings with an OpenAI subscription offered next to the API-key
/// providers, as a runtime with subscriptions lists them.
fn subscription_settings() -> RuntimeSettings {
    let mut settings = model_settings();
    settings.providers = from_json(json!([
        { "id": "anthropic", "name": "Anthropic", "auth": ["api_key"] },
        { "id": "openrouter", "name": "OpenRouter", "auth": ["api_key"] },
        { "id": "openai", "name": "OpenAI", "auth": ["subscription"], "signInLabel": "Sign in with ChatGPT" }
    ]));
    settings
}

/// Settings → Providers adding an OpenAI subscription, waiting for the
/// owner: the page to open and the redirect address to paste, as Pi's
/// "Sign in with ChatGPT" asks.
pub fn settings_providers_sign_in(ui: &mut Ui) {
    settings_providers(ui);
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(subscription_settings()),
    });
    ui.add_connection(FIRST_BOT);
    ui.choose_connection_provider("openai");
    ui.model.apply(Event::ProviderSignIn {
        bot_id: FIRST_BOT.into(),
        sign_in: from_json(json!({
            "id": "sign-in-1", "provider": "openai", "name": "OpenAI 1", "status": "waiting",
            "events": [{ "type": "auth_url", "url": "https://auth.openai.com/oauth/authorize?state=x",
                         "instructions": "Complete sign-in in your browser." }],
            "prompt": { "id": "p-1", "type": "manual_code",
                        "message": "Complete login in your browser, or paste the final redirect URL here:",
                        "placeholder": "http://127.0.0.1:1455/auth/callback" }
        })),
    });
}

/// Settings → Providers, signing in with a code to enter on the provider's
/// page.
pub fn settings_providers_device_code(ui: &mut Ui) {
    settings_providers(ui);
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(subscription_settings()),
    });
    ui.add_connection(FIRST_BOT);
    ui.choose_connection_provider("openai");
    ui.model.apply(Event::ProviderSignIn {
        bot_id: FIRST_BOT.into(),
        sign_in: from_json(json!({
            "id": "sign-in-2", "provider": "openai", "name": "OpenAI 1", "status": "waiting",
            "events": [{ "type": "device_code", "userCode": "8F3K-2QPL",
                         "verificationUri": "https://auth.openai.com/codex/device" }]
        })),
    });
}

/// Settings → Providers with an OpenAI subscription whose sign-in expired.
pub fn settings_providers_subscription(ui: &mut Ui) {
    settings_providers(ui);
    let mut settings = subscription_settings();
    settings.connections.push(from_json(json!({
        "id": "openai_1", "provider": "openai", "name": "ChatGPT",
        "auth": "subscription", "needsSignIn": true
    })));
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(settings),
    });
}

/// Settings → Models, with a catalogue loaded.
pub fn settings_models(ui: &mut Ui) {
    settings_account(ui);
    ui.open_settings(Some(Page::Bot {
        bot_id: FIRST_BOT.into(),
        section: BotSection::Models,
    }));
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(model_settings()),
    });
}

/// Settings → Models with the "Model source" list open.
pub fn settings_models_filter(ui: &mut Ui) {
    settings_models(ui);
    ui.models.open = Some(Dropdown::Source);
}

/// A made-up catalogue: two connections, five models from three makers.
pub fn model_settings() -> RuntimeSettings {
    let model = |id: &str,
                 name: &str,
                 connection: (&str, &str),
                 vision: bool,
                 price: Option<(f64, f64)>| {
        json!({
            "id": id, "name": name, "provider": if connection.0 == "c-router" { "openrouter" } else { "anthropic" },
            "connectionId": connection.0, "connectionName": connection.1,
            "contextWindow": 1_000_000, "maxOutputTokens": 128_000, "reasoning": true,
            "inputModalities": if vision { json!(["text", "image"]) } else { json!(["text"]) },
            "pricing": price.map(|(input, output)| json!({ "input": input, "output": output }))
        })
    };
    let (router, direct) = (("c-router", "Work"), ("c-direct", "Personal"));
    from_json(json!({
        "provider": "c-direct", "providerEnabled": true,
        "credentialSource": "saved", "modelId": "claude-fable",
        "providers": [{ "id": "anthropic", "name": "Anthropic" }, { "id": "openrouter", "name": "OpenRouter" }],
        "connections": [
            { "id": "c-direct", "provider": "anthropic", "name": "Personal" },
            { "id": "c-router", "provider": "openrouter", "name": "Work" }
        ],
        "models": [
            model("claude-fable", "Claude Fable Latest", direct, true, Some((10.0, 50.0))),
            model("claude-haiku", "Claude Haiku Latest", direct, true, Some((1.0, 5.0))),
            model("anthropic/claude-opus", "Anthropic: Claude Opus", router, true, Some((5.0, 25.0))),
            model("openai/gpt-next", "OpenAI: GPT Next", router, false, Some((2.5, 0.075))),
            model("~meta-llama/llama-next", "Llama Next", router, false, None),
        ]
    }))
}

/// The selected bot's conversations in the sidebar, with "Plan the week"
/// open beside them.
pub fn conversations(ui: &mut Ui) {
    conversation(ui);
}

/// The sidebar's conversations with replies not read yet: two new in one
/// conversation, and one that was read to its end.
pub fn unread(ui: &mut Ui) {
    new_conversation(ui);
    for session in &mut ui.model.sessions {
        session.reply_count = match session.id.as_str() {
            "s-1" => Some(3),
            "s-3" => Some(1),
            _ => None,
        };
    }
    // One of "Plan the week"'s three replies was read here; "Tea
    // preferences" was read to its end.
    let origin = ui
        .model
        .origin
        .as_ref()
        .map(|origin| origin.as_str().to_owned());
    if let Some(origin) = origin {
        ui.read_replies.read(&origin, FIRST_BOT, "s-1", 1);
        ui.read_replies.read(&origin, FIRST_BOT, "s-3", 1);
    }
}

/// The inbox with something of every kind: an approval, a job that failed
/// and one that was interrupted in another bot's chat. New replies in two
/// bots show on the roster instead.
pub fn inbox(ui: &mut Ui) {
    unread(ui);
    let now = now_ms();
    // The Research bot's conversations, as the inbox's last round heard them.
    let papers: SessionSummary = from_json(json!({
        "id": "r-1", "title": "This week's papers", "origin": "web",
        "lastAt": now - 20 * 60_000, "working": false, "failed": false, "waiting": false,
        "preview": "Summarise the three new papers.",
        "replyPreview": "All three argue for smaller, cheaper evaluation sets.",
        "turnCount": 4, "replyCount": 2,
    }));
    ui.model.apply(Event::InboxSessions {
        bot_id: "b-research".into(),
        sessions: vec![papers],
    });
    let run =
        |id: &str, name: &str, status: &str, ago_ms: i64, at: Option<(&str, &str)>| -> JobRun {
            from_json(json!({
                "id": id, "jobId": "j-1", "name": name, "startedAt": now - ago_ms - 30_000,
                "finishedAt": now - ago_ms, "status": status,
                "sessionId": at.map(|(session, _)| session), "turnId": at.map(|(_, turn)| turn),
                "failureReason": if status == "failed" { json!("no_model") } else { json!(null) },
            }))
        };
    ui.model.apply(Event::JobUpdates {
        bot_id: FIRST_BOT.into(),
        updates: JobUpdates {
            runs: vec![run(
                "run-2",
                "Morning brief",
                "failed",
                26 * 3_600_000,
                None,
            )],
            total: 1,
            more: false,
        },
    });
    // Two hours ago, or halfway back to midnight when that is sooner, so the
    // run is always earlier today.
    let midnight = chrono::Local::now()
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .and_then(|day| day.and_local_timezone(chrono::Local).earliest())
        .map_or(now, |day| day.timestamp_millis());
    let earlier_today = ((now - midnight) / 2).min(2 * 3_600_000);
    ui.model.apply(Event::JobUpdates {
        bot_id: "b-research".into(),
        updates: JobUpdates {
            runs: vec![run(
                "run-1",
                "Weekly digest",
                "interrupted",
                earlier_today,
                Some(("r-1", "rt-2")),
            )],
            total: 1,
            more: false,
        },
    });
    ui.inbox_open = true;
}

/// A narrow window's chat while Research waits on the owner: the pill
/// beside the bell shows it.
pub fn bot_switcher(ui: &mut Ui) {
    conversation(ui);
    ui.narrow_home = false;
    let waiting: SessionSummary = from_json(json!({
        "id": "r-1", "title": "Send the weekly digest", "origin": "web",
        "lastAt": now_ms() - 60_000, "working": false, "failed": false, "waiting": true,
        "pending": 1, "preview": "", "turnCount": 2,
    }));
    ui.model.apply(Event::InboxSessions {
        bot_id: "b-research".into(),
        sessions: vec![waiting],
    });
}

/// The same, with the header's list of bots open.
pub fn bot_switcher_open(ui: &mut Ui) {
    bot_switcher(ui);
    ui.switcher_open = true;
}

/// The inbox with nothing in it.
pub fn inbox_empty(ui: &mut Ui) {
    conversation(ui);
    // Nothing waits for approval and no reply is new.
    for session in &mut ui.model.sessions {
        session.waiting = false;
    }
    ui.inbox_open = true;
}

pub fn conversation(ui: &mut Ui) {
    conversation_with(ui, finished_activity());
}

/// "Plan the week" with quotes: the second message quotes the bot's
/// first, and the owner is about to quote their own first message.
pub fn conversation_quote(ui: &mut Ui) {
    conversation(ui);
    if let Some(observation) = ui
        .model
        .conversation
        .as_mut()
        .and_then(|c| c.observation.as_mut())
    {
        let first = observation.turns[0].clone();
        if let Some(second) = observation.turns.get_mut(1) {
            second.quote = Some(raphie_core::contracts::Quote {
                turn_id: first.id.clone(),
                author: raphie_core::contracts::QuoteAuthor::Bot,
                excerpt: first.answer.clone().unwrap_or_default(),
            });
        }
        ui.quote(
            &first.id,
            raphie_core::contracts::QuoteAuthor::Owner,
            &first.text,
        );
    }
}

/// "Plan the week" where the owner pasted a long link, a run of text with
/// nowhere to break.
pub fn conversation_long_link(ui: &mut Ui) {
    conversation(ui);
    // In a phone-sized window, the chat rather than the roster.
    ui.narrow_home = false;
    if let Some(turn) = ui
        .model
        .conversation
        .as_mut()
        .and_then(|c| c.observation.as_mut())
        .and_then(|o| o.turns.get_mut(1))
    {
        turn.text = "Can you check this? https://example.com/dashboard/0f9e1fa9b46c7525b103c4d1/agents/01a2560b9d0f71549a2a/configuration?section=template#diff6b5e701c10e552bde0862ef291e525d6d3ff4e7553c79a273d2db".into();
    }
}

fn conversation_with(ui: &mut Ui, activity: Vec<Value>) {
    open(
        ui,
        "s-1",
        observation(
            "Plan the week",
            vec![
                turn(
                    "t1",
                    -600_000,
                    "What should I focus on today?",
                    Some(PLAN),
                    "done",
                ),
                turn(
                    "t2",
                    -300_000,
                    "Show me how to list files in Rust.",
                    Some(CODE),
                    "done",
                ),
            ],
            None,
            "idle",
            vec![],
            activity,
        ),
    );
}

/// A long conversation whose earlier messages were summarized before its
/// latest question.
pub fn compaction(ui: &mut Ui) {
    let mut asked = turn(
        "t3",
        -60_000,
        "And question 57?",
        Some("Question 57 is fine as written."),
        "done",
    );
    asked["compaction"] = json!({
        "at": now_ms() - 60_000,
        "reason": "threshold",
        "summary": "## Goal\nReview the launch plan question by question.\n\n## Progress\n### Done\n- [x] Questions 1–56 reviewed\n\n## Key Decisions\n- **Ship Thursday**: the owner confirmed the date.\n\n## Next Steps\n1. Answer question 57"
    });
    open(
        ui,
        "s-1",
        observation(
            "Launch plan review",
            vec![
                turn(
                    "t1",
                    -600_000,
                    "What should I focus on today?",
                    Some(PLAN),
                    "done",
                ),
                turn(
                    "t2",
                    -300_000,
                    "Question 56: the rollout order?",
                    Some("Staging first, then everyone."),
                    "done",
                ),
                asked,
            ],
            None,
            "idle",
            vec![],
            vec![],
        ),
    );
}

/// The same, with the summary open.
pub fn compaction_open(ui: &mut Ui) {
    compaction(ui);
    ui.open_summaries.insert("t3".into());
}

/// The conversation with the composer's command permissions open, set
/// to run commands without asking.
pub fn permissions(ui: &mut Ui) {
    conversation(ui);
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(model_settings()),
    });
    ui.model.command_mode.open("s-1");
    ui.model
        .command_mode
        .loaded("s-1", ApprovalMode::FullAccess);
    ui.permissions_open = true;
}

/// The conversation once its models and command mode have loaded: the
/// composer names the model and shows how full its context is.
pub fn composer(ui: &mut Ui) {
    conversation(ui);
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(model_settings()),
    });
    ui.model.command_mode.open("s-1");
    ui.model.command_mode.loaded("s-1", ApprovalMode::Ask);
}

/// The composer set to run commands without asking, which reads in amber.
pub fn composer_full_access(ui: &mut Ui) {
    composer(ui);
    ui.model
        .command_mode
        .loaded("s-1", ApprovalMode::FullAccess);
}

/// The composer after a model call that filled `tokens` of the model's
/// million-token context.
fn composer_after_call(ui: &mut Ui, tokens: u64) {
    composer(ui);
    let call: SessionActivity = from_json(activity(
        8,
        -293_000,
        "t2",
        None,
        "model.completed",
        "model completed",
        json!({"stopReason": "stop", "usage": {"totalTokens": tokens, "cost": {"total": 0.62}}}),
    ));
    if let Some(observation) = ui
        .model
        .conversation
        .as_mut()
        .and_then(|conversation| conversation.observation.as_mut())
    {
        observation.activity.push(call);
    }
}

/// The composer with the context 62% full.
pub fn composer_context(ui: &mut Ui) {
    composer_after_call(ui, 620_000);
}

/// The composer with the context 85% full: the ring turns amber.
pub fn composer_nearly_full(ui: &mut Ui) {
    composer_after_call(ui, 850_000);
}

/// The conversation with the composer's model picker open.
pub fn model_picker(ui: &mut Ui) {
    conversation(ui);
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(model_settings()),
    });
    ui.favorites = vec!["c-router:openai/gpt-next".into()];
    ui.open_model_picker();
}

/// The picker showing only the starred models.
pub fn model_picker_favorites(ui: &mut Ui) {
    model_picker(ui);
    ui.model_picker.filter = PickerFilter::Favorites;
}

/// The picker narrowed to one family, with the family list open.
pub fn model_picker_family(ui: &mut Ui) {
    model_picker(ui);
    ui.model_picker.filter = PickerFilter::Family("anthropic".into());
    ui.model_picker.family_open = true;
}

/// A message sent with two files, and two more waiting in the composer.
pub fn attachments(ui: &mut Ui) {
    // Ids are 64 hex digits, as the runtime's are.
    let file = |digit: &str, name: &str, size: u64, mime: &str| {
        json!({
            "id": digit.repeat(64), "name": name, "size": size,
            "path": format!("/workspace/uploads/{}/{name}", digit.repeat(64)),
            "mimeType": mime,
        })
    };
    let mut sent = turn(
        "t1",
        -300_000,
        "Compare the floor plan with the quote and tell me what is missing.",
        Some(
            "The quote leaves out the **second bathroom** shown on the plan, and prices the kitchen at 14 m² where the plan shows 17 m².",
        ),
        "done",
    );
    sent["attachments"] = json!([
        file("a", "floor-plan.png", 1_843_200, "image/png"),
        file(
            "b",
            "Renovation quote (revised, with appendix).pdf",
            412_314,
            "application/pdf"
        ),
    ]);
    open(
        ui,
        "s-1",
        observation("Renovation quote", vec![sent], None, "idle", vec![], vec![]),
    );
    let bot_id = ui.model.bot_id.clone().unwrap_or_else(|| FIRST_BOT.into());
    ui.model.attachments.begin(&bot_id, 2);
    for waiting in [
        file("c", "site-photo.png", 2_306_867, "image/png"),
        file("d", "measurements.csv", 812, "application/octet-stream"),
    ] {
        let waiting = serde_json::from_value(waiting).expect("an attachment");
        ui.model.attachments.added(&bot_id, waiting);
    }
    ui.model.attachments.finished(&bot_id);
    ui.composer = TextEdit::new("And these two from this morning.");
    // Their pictures, as if fetched. Drawn as SVG so no image file is kept
    // in the repository; the decoder reads the format from the bytes.
    for (digit, picture) in [("a", FLOOR_PLAN_SVG), ("c", SITE_PHOTO_SVG)] {
        let id = digit.repeat(64);
        ui.model.previews.begin(&bot_id, &id);
        let bytes = FileBytes::from(picture.as_bytes().to_vec());
        ui.model.previews.loaded(&bot_id, &id, bytes);
    }
}

/// The floor plan from `attachments`, shown enlarged.
pub fn image_viewer(ui: &mut Ui) {
    attachments(ui);
    let bot_id = ui.model.bot_id.clone().unwrap_or_else(|| FIRST_BOT.into());
    ui.open_viewer(&bot_id, &"a".repeat(64), "floor-plan.png");
}

/// A reply that sends back a chart, shown in it, and a report to download.
pub fn reply_files(ui: &mut Ui) {
    let file = |digit: &str, name: &str, size: u64, mime: &str| {
        json!({
            "id": digit.repeat(64), "name": name, "size": size,
            "path": format!("/workspace/out/{name}"), "mimeType": mime,
        })
    };
    let mut sent = turn(
        "t1",
        -300_000,
        "Chart this week's sign-ups and send me the report.",
        Some(
            "Here is the week's chart: sign-ups peaked on **Saturday**. The full report is attached.",
        ),
        "done",
    );
    sent["replyFiles"] = json!([
        file("e", "weekly-chart.png", 5_402, "image/png"),
        file("f", "weekly-report.pdf", 182_311, "application/pdf"),
    ]);
    open(
        ui,
        "s-1",
        observation("Weekly sign-ups", vec![sent], None, "idle", vec![], vec![]),
    );
    // A narrow window shows the conversation, not the roster.
    ui.narrow_home = false;
    let bot_id = ui.model.bot_id.clone().unwrap_or_else(|| FIRST_BOT.into());
    let id = "e".repeat(64);
    ui.model.previews.begin(&bot_id, &id);
    ui.model
        .previews
        .loaded(&bot_id, &id, FileBytes::from(CHART_SVG.as_bytes().to_vec()));
}

/// A made-up bar chart, wider than it is tall.
const CHART_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
<rect width="640" height="360" fill="#fdfcf8"/>
<g fill="#4a7a57">
<rect x="54" y="212" width="52" height="118"/><rect x="134" y="140" width="52" height="190"/>
<rect x="214" y="176" width="52" height="154"/><rect x="294" y="103" width="52" height="227"/>
<rect x="374" y="154" width="52" height="176"/><rect x="454" y="78" width="52" height="252"/>
<rect x="534" y="123" width="52" height="207"/>
</g>
<path d="M30 330h580" stroke="#6f6b61" stroke-width="2"/>
</svg>"##;

/// A made-up floor plan: walls on paper. No text: the SVG renderer has
/// no fonts.
const FLOOR_PLAN_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260" viewBox="0 0 400 260">
<rect width="400" height="260" fill="#f4f1e8"/>
<g fill="none" stroke="#3b4a5c" stroke-width="6">
<rect x="30" y="30" width="340" height="200"/>
<path d="M200 30v120M200 190v40M30 130h110M260 130h110M260 130v100"/>
</g>
</svg>"##;

/// A made-up site photo: sky, a hill and a house.
const SITE_PHOTO_SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#8fb8de"/><stop offset="1" stop-color="#dbe8f2"/></linearGradient></defs>
<rect width="300" height="300" fill="url(#sky)"/>
<circle cx="230" cy="70" r="28" fill="#f3d27a"/>
<path d="M0 210 Q150 150 300 200 V300 H0 Z" fill="#7fa36b"/>
<rect x="95" y="160" width="90" height="70" fill="#d9c7a7"/>
<path d="M85 165 L140 120 L195 165 Z" fill="#a4553f"/>
<rect x="128" y="195" width="24" height="35" fill="#6b4a33"/>
</svg>"##;

/// A reply that failed, with the reason and the model provider's own words.
pub fn reply_failed(ui: &mut Ui) {
    let mut failed = turn(
        "t2",
        -60_000,
        "Which accounts can I connect to the calendar app?",
        None,
        "error",
    );
    failed["failure"] = json!({
        "message": "The model returned an error.",
        "detail": "429 Too Many Requests: rate limit reached for requests per minute. Try again in 20s."
    });
    open(
        ui,
        "s-1",
        observation(
            "Plan the week",
            vec![
                turn(
                    "t1",
                    -600_000,
                    "What should I focus on today?",
                    Some(PLAN),
                    "done",
                ),
                failed,
            ],
            None,
            "failed",
            vec![],
            vec![],
        ),
    );
}

/// A daily briefing that failed three times in a row this morning, after a
/// run that worked: the failures read as one, said by the bot.
pub fn scheduled_failures(ui: &mut Ui) {
    let job = |id: &str, ago: i64, status: &str, message: Option<&str>| {
        let mut t = turn(id, ago, "Brief me on today.", None, status);
        t["scheduled"] = json!({ "name": "Daily calendar briefing" });
        if let Some(message) = message {
            t["failure"] =
                json!({ "message": message, "detail": "getaddrinfo ENOTFOUND openrouter.ai" });
        } else {
            t["answer"] = json!("Two meetings today: design review at 10 and a call at 3.");
        }
        t
    };
    open(
        ui,
        "s-1",
        observation(
            "Daily calendar briefing",
            vec![
                job("t1", -86_400_000, "done", None),
                job("t2", -3_000_000, "error", Some("Request timed out.")),
                job("t3", -2_000_000, "error", Some("Connection error.")),
                job("t4", -1_000_000, "error", Some("Request timed out.")),
            ],
            None,
            "failed",
            vec![],
            vec![],
        ),
    );
}

/// The conversation opened from the roster: in a narrow window it takes the
/// roster's place, with a way back.
pub fn conversation_opened(ui: &mut Ui) {
    conversation(ui);
    ui.narrow_home = false;
}

/// The same conversation with the second reply's tool steps unfolded.
pub fn tools(ui: &mut Ui) {
    conversation(ui);
    ui.open_runs.insert("t2".into());
    ui.open_steps.insert("op-1".into());
}

/// "Show me how to list files in Rust." with its steps open: it said what it
/// would do before each call, and searched a saved connection the owner
/// named Jira.
pub fn tools_connected(ui: &mut Ui) {
    let said = |text: &str| {
        json!({"stopReason": "toolUse", "content": [{"type": "text", "text": text}],
            "usage": {"totalTokens": 640, "cost": {"total": 0.0031}}})
    };
    let mut events = finished_activity()
        .into_iter()
        .map(|mut event| {
            match event["id"].as_i64() {
                Some(2) => {
                    event["detailsJson"] =
                        said("I’ll read your notes first, then look for the ticket.")
                            .to_string()
                            .into();
                }
                Some(5 | 6) => {
                    let summary = event["summary"].as_str().unwrap_or_default().replace(
                        "mcp_docs_search",
                        "mcp_c_0a575b9aefcd4d5ba880b653eed0dada_search",
                    );
                    event["summary"] = summary.into();
                }
                _ => {}
            }
            event
        })
        .collect::<Vec<_>>();
    // The second call's words, said just before it.
    events.insert(
        4,
        activity(
            40,
            -298_100,
            "t2",
            None,
            "model.completed",
            "model completed",
            said("Your notes don’t name it. I’ll search Jira for the ticket."),
        ),
    );
    conversation_with(ui, events);
    let bot_id = ui.model.bot_id.clone().unwrap_or_default();
    let jira = from_json(json!({
        "id": "0a575b9a-efcd-4d5b-a880-b653eed0dada", "name": "Jira",
        "transport": "http", "address": "https://example.test/mcp", "enabled": true,
        "connected": true, "toolCount": 3
    }));
    ui.model.mcp.insert(bot_id, vec![jira]);
    ui.open_runs.insert("t2".into());
}

/// The finished reply's second tool call without its end in the journal,
/// as when a nested call leaves with its caller: it shows as finished, not
/// running.
pub fn tools_unfinished(ui: &mut Ui) {
    let activity = finished_activity()
        .into_iter()
        .filter(|event| event["id"] != 6)
        .collect();
    conversation_with(ui, activity);
    ui.open_runs.insert("t2".into());
}

pub fn streaming(ui: &mut Ui) {
    open(
        ui,
        "s-1",
        observation(
            "Plan the week",
            vec![
                turn(
                    "t1",
                    -600_000,
                    "What should I focus on today?",
                    Some(PLAN),
                    "done",
                ),
                turn("t2", -1_000, "And tomorrow?", None, "pending"),
            ],
            Some("Tomorrow, start with the **review**, then"),
            "writing",
            vec![],
            vec![activity(
                1,
                -900,
                "t2",
                None,
                "model.started",
                "model started",
                json!({}),
            )],
        ),
    );
}

/// A reply composed with UI blocks, as the fixture's "ui blocks" message
/// shows it on the web: every component of the catalog.
pub fn ui_blocks(ui: &mut Ui) {
    let now = now_ms();
    let day = |offset: i64, clock: Option<&str>| {
        let date = chrono::DateTime::from_timestamp_millis(now + offset * 86_400_000)
            .map(|at| at.format("%Y-%m-%d").to_string())
            .unwrap_or_default();
        clock.map_or(date.clone(), |clock| format!("{date}T{clock}:00Z"))
    };
    let at = |minutes: i64| now + minutes * 60_000;
    let mut reply = turn(
        "t1",
        -30_000,
        "Show me ui blocks",
        Some("Two pull requests need you."),
        "done",
    );
    reply["replyParts"] = json!([
        { "kind": "markdown", "text": "Two pull requests need you, and **AF-512's CI is red**." },
        { "kind": "ui", "nodes": [{
            "type": "section", "title": "Waiting on your review",
            "url": "https://github.com/pulls/review-requested", "source": "GitHub",
            "warning": "Bitbucket could not be read: its token has expired.",
            "more": { "text": "and 4 more on GitHub", "url": "https://github.com/pulls" },
            "children": [
                { "type": "row", "children": [
                    { "type": "key", "text": "#88" },
                    { "type": "link", "text": "Fix token refresh after reconnect",
                      "url": "https://github.com/acme/api/pull/88" },
                    { "type": "badge", "text": "CI failing", "tone": "bad" },
                    { "type": "people", "names": ["Mara Tesfaye"] },
                    { "type": "meta", "text": "3d" }
                ] },
                { "type": "row", "children": [
                    { "type": "key", "text": "#91" },
                    { "type": "link", "text": "Cache board queries",
                      "url": "https://github.com/acme/api/pull/91" },
                    { "type": "badge", "text": "Passing", "tone": "good" },
                    { "type": "tag", "text": "perf" },
                    { "type": "progress", "done": 2, "total": 3 },
                    { "type": "meta", "text": "5h" }
                ] }
            ]
        }] },
        { "kind": "markdown", "text": "This week so far:" },
        { "kind": "ui", "nodes": [{ "type": "grid", "columns": 3, "children": [
            { "type": "stat", "label": "Merged", "value": "12", "tone": "good" },
            { "type": "stat", "label": "Open", "value": "7" },
            { "type": "stat", "label": "Failing", "value": "1", "tone": "bad" }
        ] }] },
        { "kind": "ui", "nodes": [{ "type": "table", "columns": ["Check", "Result", "Took"], "children": [
            { "type": "table-row", "children": [
                { "type": "text", "text": "lint" },
                { "type": "badge", "text": "passing", "tone": "good" },
                { "type": "meta", "text": "38s" } ] },
            { "type": "table-row", "children": [
                { "type": "text", "text": "unit tests" },
                { "type": "badge", "text": "2 failed", "tone": "bad" },
                { "type": "meta", "text": "4m 12s" } ] }
        ] }] },
        { "kind": "ui", "nodes": [{ "type": "timeline", "title": "Your next two days",
            // As the runtime lays it out: sorted, overlaps badged, free time between.
            "schedule": {
                "sources": ["Work", "Personal"],
                "items": [
                    { "kind": "event", "title": "Standup", "start": at(-70), "end": at(-55),
                      "sources": [0],
                      "link": { "label": "Join", "url": "https://meet.example.com/abc" } },
                    { "kind": "gap", "start": at(-55), "end": at(40) },
                    { "kind": "event", "title": "Dentist", "start": at(40), "end": at(100),
                      "sources": [1], "url": "https://calendar.example.com/e/1",
                      "badge": { "label": "Overlaps", "tone": "attention" } },
                    { "kind": "event", "title": "Sprint review", "start": at(70), "end": at(130),
                      "sources": [0], "badge": { "label": "Overlaps", "tone": "attention" } }
                ]
            },
            "children": [
            { "type": "event", "title": "Standup", "start": day(0, Some("06:30")),
              "end": day(0, Some("06:45")), "source": "Work",
              "link": { "text": "Join", "url": "https://meet.example.com/abc" } },
            { "type": "event", "title": "Dentist", "start": day(0, Some("11:00")),
              "end": day(0, Some("12:00")), "source": "Personal",
              "url": "https://calendar.example.com/e/1" },
            { "type": "event", "title": "Holiday", "start": day(1, None) },
            { "type": "event", "title": "Sprint review", "start": day(1, Some("12:00")),
              "end": day(1, Some("13:00")), "source": "Work" }
        ] }] },
        { "kind": "ui", "nodes": [{ "type": "board", "title": "AF board",
            "url": "https://example.atlassian.net/boards/7", "children": [
            { "type": "column", "title": "In progress", "color": "blue", "children": [
                { "type": "row", "children": [
                    { "type": "key", "text": "AF-512" },
                    { "type": "link", "text": "Retry failed webhook deliveries",
                      "url": "https://example.atlassian.net/browse/AF-512" },
                    { "type": "date", "value": day(-2, None), "due": true },
                    { "type": "people", "names": ["Kalkidan Betre", "Mara Tesfaye"] }
                ] } ] },
            { "type": "column", "title": "Review", "color": "purple", "count": 4, "children": [
                { "type": "row", "children": [
                    { "type": "key", "text": "AF-498" },
                    { "type": "link", "text": "Export audit log as CSV",
                      "url": "https://example.atlassian.net/browse/AF-498" },
                    { "type": "tag", "text": "backend" }
                ] } ] },
            { "type": "column", "title": "Done", "color": "green", "children": [] }
        ] }] },
        { "kind": "ui", "nodes": [{ "type": "section",
            "title": "AF-512 · Retry failed webhook deliveries",
            "url": "https://example.atlassian.net/browse/AF-512", "children": [
            { "type": "field", "label": "Status", "children": [
                { "type": "badge", "text": "In progress", "tone": "attention" } ] },
            { "type": "field", "label": "Assignee", "children": [
                { "type": "people", "names": ["Kalkidan Betre"] },
                { "type": "text", "text": "Kalkidan Betre" } ] },
            { "type": "field", "label": "Due", "children": [
                { "type": "date", "value": day(1, None), "due": true } ] },
            { "type": "text", "text": "Deliveries that fail with a 5xx are dropped. Retry them with backoff, up to five times, and record each attempt." },
            { "type": "checklist", "children": [
                { "type": "step", "text": "Store failed deliveries", "done": true },
                { "type": "step", "text": "Retry with exponential backoff", "done": true },
                { "type": "step", "text": "Show attempts in the admin page" } ] },
            { "type": "code", "language": "sh", "text": "bun test packages/webhooks --filter retry" }
        ] }] }
    ]);
    let seen = observation(
        "Show me ui blocks",
        vec![reply],
        None,
        "idle",
        vec![],
        finished_activity(),
    );
    open(ui, "s-3", seen);
}

/// A reply still being written: its UI block is a placeholder until the
/// reply is complete.
pub fn ui_blocks_writing(ui: &mut Ui) {
    open(
        ui,
        "s-1",
        observation(
            "Show me ui blocks",
            vec![turn("t2", -1_000, "Show me ui blocks", None, "pending")],
            Some(
                "Two pull requests need you.\n\n```ui\n{\"type\": \"section\", \"title\": \"Waiting",
            ),
            "writing",
            vec![],
            vec![activity(
                1,
                -900,
                "t2",
                None,
                "model.started",
                "model started",
                json!({}),
            )],
        ),
    );
}

/// A tool is running, and a second message waits in the queue.
pub fn working(ui: &mut Ui) {
    let mut queued = turn("t3", -4_000, "Also check Friday.", None, "pending");
    queued["queueMode"] = json!("followUp");
    open(
        ui,
        "s-1",
        observation(
            "Plan the week",
            vec![
                turn("t2", -12_000, "What's on this week?", None, "pending"),
                queued,
            ],
            None,
            "tool",
            vec![],
            vec![
                activity(
                    1,
                    -11_000,
                    "t2",
                    None,
                    "model.completed",
                    "model completed",
                    json!({"stopReason": "toolUse"}),
                ),
                activity(
                    2,
                    -10_500,
                    "t2",
                    Some("op-1"),
                    "tool.started",
                    "mcp_calendar_list_events started",
                    json!({"week": "2026-W43"}),
                ),
            ],
        ),
    );
    ui.open_runs.insert("t2".into());
}

/// A question a bot asked the owner, waiting for the answer.
fn asking(ui: &mut Ui, question: Value) {
    let mut seen = observation(
        "Book the dentist",
        vec![turn(
            "t1",
            -30_000,
            "Book the dentist next week.",
            None,
            "pending",
        )],
        None,
        "question",
        vec![],
        vec![],
    );
    seen.asks = vec![from_json(question)];
    open(ui, "s-3", seen);
}

const DENTIST: &str = "Dr. Amare has three openings next week. Which one?";

fn question(text: &str, options: Value, danger: bool) -> Value {
    json!({
        "id": "ask-1", "conversationId": "s-3", "turnId": "t1",
        "question": text,
        "options": options, "danger": danger,
        "createdAt": now_ms() - 20_000, "expiresAt": now_ms() + 3_600_000,
        "status": "pending", "answer": null, "answeredVia": null
    })
}

pub fn ask(ui: &mut Ui) {
    asking(
        ui,
        question(
            DENTIST,
            json!([{ "label": "Tue 9:30" }, { "label": "Wed 14:00" }, { "label": "Fri 11:15" }]),
            false,
        ),
    );
}

/// Answers with details show as rows.
pub fn ask_rows(ui: &mut Ui) {
    asking(
        ui,
        question(
            "Which clinic should I book?",
            json!([
                { "label": "Bole", "detail": "Tue 9:30 · 12 minutes away" },
                { "label": "Kazanchis", "detail": "Fri 11:15 · 25 minutes away" }
            ]),
            false,
        ),
    );
}

/// Before something that can't be taken back, the action is the red button.
pub fn ask_confirm(ui: &mut Ui) {
    asking(
        ui,
        question(
            "214 newsletters are over a year old. Delete them?",
            json!([{ "label": "Delete 214" }, { "label": "Keep them" }]),
            true,
        ),
    );
}

pub fn ask_own_words(ui: &mut Ui) {
    ask(ui);
    ui.own_answer = Some(("ask-1".to_owned(), TextEdit::new("Any morning works")));
}

/// After the answer: one line under the question, then the reply.
pub fn ask_answered(ui: &mut Ui) {
    let mut seen = observation(
        "Book the dentist",
        vec![turn(
            "t1",
            -30_000,
            "Book the dentist next week.",
            Some("Booked Wed 14:00 with Dr. Amare."),
            "done",
        )],
        None,
        "idle",
        vec![],
        finished_activity(),
    );
    let mut answered = question(
        DENTIST,
        json!([{ "label": "Tue 9:30" }, { "label": "Wed 14:00" }, { "label": "Fri 11:15" }]),
        false,
    );
    answered["status"] = json!("answered");
    answered["answer"] = json!({ "choice": 1 });
    answered["answeredVia"] = json!("web");
    seen.asks = vec![from_json(answered)];
    open(ui, "s-3", seen);
}

/// A reply with a card under it.
fn showing(ui: &mut Ui, asked: &str, said: &str, card: Value) {
    let mut reply = turn("t1", -30_000, asked, Some(said), "done");
    // As the runtime serves it: the card, as components, after the reply.
    reply["replyParts"] = json!([
        { "kind": "markdown", "text": said },
        { "kind": "ui", "nodes": card_nodes(&card) }
    ]);
    let seen = observation(
        asked,
        vec![reply],
        None,
        "idle",
        vec![],
        finished_activity(),
    );
    open(ui, "s-3", seen);
}

/// A card as the components that replace it, as the runtime's `cardNodes`
/// in `packages/runtime/src/domains/ui-blocks/domain/from-card.ts` makes them.
fn card_nodes(card: &Value) -> Value {
    let sources: Vec<String> = card["sources"]
        .as_array()
        .map(|all| {
            all.iter()
                .filter_map(|s| s.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let named = |of: &Value| {
        of.as_array()
            .map(|positions| {
                positions
                    .iter()
                    .filter_map(|p| p.as_u64().and_then(|p| sources.get(p as usize)).cloned())
                    .collect::<Vec<_>>()
                    .join(" + ")
            })
            .unwrap_or_default()
    };
    let badge = |b: &Value| json!({ "type": "badge", "text": b["label"], "tone": b["tone"] });
    let row = |r: &Value| {
        let mut parts = Vec::new();
        if r["key"].is_string() {
            parts.push(json!({ "type": "key", "text": r["key"] }));
        }
        parts.push(if r["url"].is_string() {
            json!({ "type": "link", "text": r["title"], "url": r["url"] })
        } else {
            json!({ "type": "text", "text": r["title"] })
        });
        if r["detail"].is_string() {
            parts.push(json!({ "type": "meta", "text": r["detail"] }));
        }
        for tag in r["tags"].as_array().into_iter().flatten() {
            parts.push(json!({ "type": "tag", "text": tag }));
        }
        if r["progress"].is_object() {
            parts.push(json!({ "type": "progress", "done": r["progress"]["done"], "total": r["progress"]["total"] }));
        }
        if r["badge"].is_object() {
            parts.push(badge(&r["badge"]));
        }
        if r["due"].is_string() {
            parts.push(json!({ "type": "date", "value": r["due"], "due": true }));
        }
        if r["people"].as_array().is_some_and(|p| !p.is_empty()) {
            parts.push(json!({ "type": "people", "names": r["people"] }));
        }
        if r["link"].is_object() {
            parts.push(
                json!({ "type": "link", "text": r["link"]["label"], "url": r["link"]["url"] }),
            );
        }
        if r["trailing"].is_string() {
            parts.push(json!({ "type": "meta", "text": r["trailing"] }));
        }
        let mut node = json!({ "type": "row", "children": parts });
        let source = named(&r["sources"]);
        if !source.is_empty() {
            node["source"] = json!(source);
        }
        node
    };
    let mut section = json!({ "type": "section", "title": card["title"] });
    for key in ["url", "warning"] {
        if card[key].is_string() {
            section[key] = card[key].clone();
        }
    }
    if sources.len() == 1 {
        section["source"] = json!(sources[0]);
    }
    if card["more"].is_object() {
        section["more"] = json!({ "text": card["more"]["label"], "url": card["more"]["url"] });
    }
    let mut children: Vec<Value> = Vec::new();
    if let Some(stats) = card["stats"].as_array().filter(|s| !s.is_empty()) {
        children.push(json!({
            "type": "grid", "columns": stats.len().clamp(2, 4),
            "children": stats.iter().map(|s| json!({ "type": "stat", "label": s["label"], "value": s["value"] })).collect::<Vec<_>>()
        }));
    }
    match card["type"].as_str() {
        Some("list") => {
            for group in card["groups"].as_array().into_iter().flatten() {
                if group["label"].is_string() {
                    children.push(json!({ "type": "heading", "text": group["label"] }));
                }
                children.extend(group["rows"].as_array().into_iter().flatten().map(row));
            }
            section["children"] = json!(children);
            json!([section])
        }
        Some("timeline") => {
            let mut node = json!({
                "type": "timeline", "title": card["title"], "children": [],
                "schedule": { "sources": card["sources"], "items": card["items"] }
            });
            if card["warning"].is_string() {
                node["warning"] = card["warning"].clone();
            }
            json!([node])
        }
        Some("board") => {
            let columns: Vec<Value> = card["columns"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|c| json!({
                    "type": "column", "title": c["label"], "color": c["color"], "count": c["count"],
                    "children": c["rows"].as_array().into_iter().flatten().map(row).collect::<Vec<_>>()
                }))
                .collect();
            let mut board = json!({ "type": "board", "title": card["title"], "children": columns });
            if card["url"].is_string() {
                board["url"] = card["url"].clone();
            }
            json!([board])
        }
        _ => {
            for f in card["fields"].as_array().into_iter().flatten() {
                let mut parts = Vec::new();
                if f["badge"].is_object() {
                    parts.push(badge(&f["badge"]));
                }
                if let Some(people) = f["people"].as_array().filter(|p| !p.is_empty()) {
                    parts.push(json!({ "type": "people", "names": people }));
                    let names: Vec<&str> = people.iter().filter_map(Value::as_str).collect();
                    parts.push(json!({ "type": "text", "text": names.join(", ") }));
                }
                if f["due"].is_string() {
                    parts.push(json!({ "type": "date", "value": f["due"], "due": true }));
                }
                for tag in f["tags"].as_array().into_iter().flatten() {
                    parts.push(json!({ "type": "tag", "text": tag }));
                }
                if f["value"].is_string() {
                    parts.push(if f["url"].is_string() {
                        json!({ "type": "link", "text": f["value"], "url": f["url"] })
                    } else {
                        json!({ "type": "text", "text": f["value"] })
                    });
                }
                children.push(json!({ "type": "field", "label": f["label"], "children": parts }));
            }
            if card["body"].is_string() {
                children.push(json!({ "type": "text", "text": card["body"] }));
            }
            if card["steps"].is_object() {
                let items = card["steps"]["items"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                let total = card["steps"]["total"].as_u64().unwrap_or(0);
                let mut list = json!({
                    "type": "checklist",
                    "children": items.iter().map(|s| json!({ "type": "step", "text": s["label"], "done": s["done"].as_bool().unwrap_or(false) })).collect::<Vec<_>>()
                });
                if total > items.len() as u64 {
                    list["omitted"] = json!(total - items.len() as u64);
                }
                children.push(list);
            }
            if card["key"].is_string() {
                section["title"] = json!(format!(
                    "{} · {}",
                    card["key"].as_str().unwrap_or_default(),
                    card["title"].as_str().unwrap_or_default()
                ));
            }
            if card["open"].is_object() {
                section["open"] =
                    json!({ "text": card["open"]["label"], "url": card["open"]["url"] });
            }
            section["children"] = json!(children);
            json!([section])
        }
    }
}

/// A day read from two calendars, around the present: one event is over,
/// two overlap, one is on both calendars and one takes the whole day.
pub fn card_timeline(ui: &mut Ui) {
    let now = now_ms();
    let at = |minutes: i64| now + minutes * 60_000;
    // An all-day event's start is midnight UTC of its date.
    let today = format::local_day(now) * 86_400_000;
    showing(
        ui,
        "What's my schedule like today?",
        "Five things today. Sprint planning overlaps the dentist, and I couldn't read the side-project calendar.",
        json!({
            "type": "timeline", "title": "Today",
            "sources": ["Work calendar", "Personal calendar"],
            "warning": "Side-project calendar couldn't be read",
            "items": [
                { "kind": "event", "title": "Out of office: Hana", "allDay": true,
                  "start": today, "sources": [0] },
                { "kind": "event", "title": "Standup", "detail": "Meet · 6 people",
                  "url": "https://calendar.example.com/e/1",
                  "start": at(-70), "end": at(-55), "sources": [0] },
                { "kind": "gap", "start": at(-55), "end": at(40) },
                { "kind": "event", "title": "1:1 with Mara", "detail": "Room Baobab",
                  "start": at(40), "end": at(70), "sources": [0] },
                { "kind": "event", "title": "Sprint planning", "detail": "Meet · 9 people",
                  "badge": { "label": "Overlaps", "tone": "attention" },
                  "link": { "label": "Join", "url": "https://meet.example.com/abc" },
                  "start": at(70), "end": at(130), "sources": [0] },
                { "kind": "event", "title": "Dentist", "detail": "Bole Road clinic",
                  "badge": { "label": "Overlaps", "tone": "attention" },
                  "start": at(100), "end": at(145), "sources": [1] },
                { "kind": "event", "title": "Team farewell call", "detail": "Zoom",
                  "link": { "label": "Join", "url": "https://zoom.example.com/j/1" },
                  "start": at(180), "end": at(210), "sources": [0, 1] }
            ]
        }),
    );
}

fn tickets() -> Value {
    json!({
        "type": "list", "title": "AF board · open",
        "url": "https://example.atlassian.net/boards/7",
        "sources": ["Jira"],
        "stats": [
            { "label": "Open", "value": "7" },
            { "label": "In progress", "value": "2" },
            { "label": "Blocked", "value": "1" }
        ],
        "more": { "label": "and 3 more in To do · Open in Jira",
                  "url": "https://example.atlassian.net/boards/7?status=todo" },
        "groups": [
            { "label": "In progress", "rows": [
                { "key": "AF-512", "title": "Retry failed webhook deliveries",
                  "url": "https://example.atlassian.net/browse/AF-512",
                  "badge": { "label": "High", "tone": "bad" }, "trailing": "2d" },
                { "key": "AF-498", "title": "Export report as CSV",
                  "url": "https://example.atlassian.net/browse/AF-498",
                  "badge": { "label": "Medium", "tone": "neutral" }, "trailing": "5d" }
            ] },
            { "label": "Blocked", "rows": [
                { "key": "AF-471", "title": "Rotate payment provider keys",
                  "detail": "Waiting on vendor",
                  "badge": { "label": "Blocked", "tone": "attention" }, "trailing": "9d" }
            ] },
            { "label": "To do", "rows": [
                { "key": "AF-520", "title": "Paginate the audit log",
                  "badge": { "label": "Medium", "tone": "neutral" }, "trailing": "1d" }
            ] }
        ]
    })
}

/// Tickets in groups, with headline numbers and a line for the rest.
pub fn card_list(ui: &mut Ui) {
    showing(
        ui,
        "What are the open tickets on my Jira AF board?",
        "Seven open, one blocked on the vendor.",
        tickets(),
    );
}

/// Rows from two services, each marked with its source's colour.
pub fn card_sources(ui: &mut Ui) {
    showing(
        ui,
        "Do I have a PR waiting for my review?",
        "Two. The oldest has waited three days.",
        json!({
            "type": "list", "title": "Waiting for your review",
            "sources": ["GitHub", "Bitbucket"],
            "groups": [{ "rows": [
                { "key": "#214", "title": "Cache board queries per sprint",
                  "detail": "acme/billing · by tesfa · +182 −40",
                  "url": "https://github.example.com/acme/billing/pull/214",
                  "badge": { "label": "Checks pass", "tone": "good" },
                  "trailing": "3d", "sources": [0] },
                { "key": "#87", "title": "Drop the legacy export endpoint",
                  "detail": "acme/reports · by lior · +12 −310",
                  "url": "https://bitbucket.example.com/acme/reports/pull-requests/87",
                  "badge": { "label": "Checks fail", "tone": "bad" },
                  "link": { "label": "Checks",
                            "url": "https://bitbucket.example.com/acme/reports/pipelines/87" },
                  "trailing": "5h", "sources": [1] }
            ] }]
        }),
    );
}

/// A date `days` from today on this machine, as the runtime writes one.
fn day_from_now(days: i64) -> String {
    (chrono::Local::now().date_naive() + chrono::Duration::days(days))
        .format("%Y-%m-%d")
        .to_string()
}

/// A board's columns with their counts, and tasks with who has them, tags,
/// checklist progress and due dates.
pub fn card_board(ui: &mut Ui) {
    showing(
        ui,
        "What is on my Fizzy board?",
        "Six cards on ALX - FIT. One in review is overdue.",
        json!({
            "type": "board", "title": "ALX - FIT",
            "url": "https://app.fizzy.example/boards/3",
            "sources": ["Fizzy"],
            "columns": [
                { "label": "Priority", "color": "orange", "count": 2, "rows": [
                    { "key": "#107", "title": "Update the document with the AI update notes",
                      "url": "https://app.fizzy.example/cards/107",
                      "people": ["Kalkidan Betre"], "tags": ["docs"],
                      "progress": { "done": 2, "total": 5 }, "trailing": "Nov 12" },
                    { "key": "#108", "title": "AI 200 interactive elements (review request)",
                      "people": ["Mara Tesfaye", "Kalkidan Betre"],
                      "due": day_from_now(1), "trailing": "Nov 12" }
                ] },
                { "label": "In Review", "color": "blue", "count": 9, "rows": [
                    { "key": "#94", "title": "SE 202 Redesign",
                      "people": ["Kalkidan Betre"],
                      "due": day_from_now(-3), "trailing": "Nov 3" },
                    { "key": "#93", "title": "Review and Fix of Understanding AI",
                      "due": day_from_now(12), "trailing": "Oct 25" }
                ] },
                { "label": "Done", "color": "green", "count": 0, "rows": [] },
                { "label": "No column", "color": "gray", "count": 1, "rows": [
                    { "key": "#96", "title": "SE 202 Course Overview needs to be re-built",
                      "trailing": "Oct 30" }
                ] }
            ]
        }),
    );
}

pub fn card_board_narrow(ui: &mut Ui) {
    card_board(ui);
    ui.narrow_home = false;
}

/// One task opened up: its facts, the start of its description, its steps.
pub fn card_item(ui: &mut Ui) {
    showing(
        ui,
        "Open card 107",
        "It's in Priority with two of six steps done.",
        json!({
            "type": "item", "title": "Update the document with the AI update notes",
            "url": "https://app.fizzy.example/cards/107",
            "sources": ["Fizzy"], "key": "#107",
            "more": { "label": "4 comments · last from Mara, Nov 12" },
            "fields": [
                { "label": "Column", "badge": { "label": "Priority", "tone": "attention" } },
                { "label": "Assigned", "people": ["Kalkidan Betre"] },
                { "label": "Due", "due": day_from_now(1) },
                { "label": "Tags", "tags": ["docs", "ai"] },
                { "label": "Board", "value": "ALX - FIT" }
            ],
            "body": "Fold the notes from the AI 200 update into the course document, then ask for a second read.",
            "steps": { "done": 2, "total": 6, "items": [
                { "label": "Collect the update notes", "done": true },
                { "label": "Draft section 3", "done": true },
                { "label": "Update the glossary" },
                { "label": "Ask for a second read" },
                { "label": "Publish" }
            ] }
        }),
    );
}

/// Linked work's card, as Raphie shows it when a T3 Code thread finishes:
/// its state, what it runs on, branch, pull request, latest message and a
/// way into the app.
pub fn card_linked(ui: &mut Ui) {
    showing(
        ui,
        "Investigate the checkout timeout in a new T3 Code thread",
        "The checkout timeout thread is done. It reproduced the bug and opened acme/shop#42.",
        json!({
            "type": "item", "title": "Reproduce the checkout timeout",
            "sources": ["T3 Code"], "key": "5f1c2a90",
            "fields": [
                { "label": "Status", "badge": { "label": "Completed", "tone": "good" } },
                { "label": "Runs on", "value": "Opus · medium effort · claude work" },
                { "label": "Branch", "value": "fix/checkout-timeout" },
                { "label": "Pull request", "value": "acme/shop#42 · open",
                  "url": "https://github.com/acme/shop/pull/42" }
            ],
            "body": "Reproduced it: checkout times out when the payment provider takes over 30 seconds. Added a failing test and a fix that retries with backoff.",
            "open": { "label": "Open in T3 Code", "url": "t3-thread://v2/fixture/5f1c2a90" }
        }),
    );
}

/// A card in a narrow window: a row's badge and age go under its title.
pub fn card_narrow(ui: &mut Ui) {
    card_timeline(ui);
    ui.narrow_home = false;
}

/// Today's schedule with the events already over unfolded.
pub fn card_earlier(ui: &mut Ui) {
    card_timeline(ui);
    let day = format::local_day(now_ms());
    ui.open_card_days.insert(format!("rd-card-card-1-{day}"));
}

/// A schedule over two days: a heading for each, and a strip for today.
pub fn card_week(ui: &mut Ui) {
    let now = now_ms();
    let at = |minutes: i64| now + minutes * 60_000;
    let day = 86_400_000;
    let date = |offset: i64| {
        (chrono::NaiveDate::default() + chrono::Duration::days(format::local_day(now) + offset))
            .format("%Y-%m-%d")
            .to_string()
    };
    showing(
        ui,
        "What does my week look like?",
        "Two busy days; tomorrow's lunch overlaps quarterly planning.",
        json!({
            "type": "timeline", "title": "This week",
            "sources": ["Work calendar", "Personal calendar"],
            "items": [
                { "kind": "day", "date": date(0) },
                { "kind": "event", "title": "Design review: onboarding v2", "detail": "Room 4B",
                  "link": { "label": "Join", "url": "https://meet.example.com/xyz" },
                  "start": at(60), "end": at(120), "sources": [0] },
                { "kind": "day", "date": date(1) },
                { "kind": "event", "title": "Standup", "detail": "Meet",
                  "link": { "label": "Join", "url": "https://meet.example.com/abc" },
                  "start": at(0) + day, "end": at(15) + day, "sources": [0] },
                { "kind": "gap", "start": at(15) + day, "end": at(120) + day },
                { "kind": "event", "title": "Lunch with Abel",
                  "badge": { "label": "Overlaps", "tone": "attention" },
                  "start": at(120) + day, "end": at(180) + day, "sources": [1] },
                { "kind": "event", "title": "Quarterly planning", "detail": "Main hall",
                  "badge": { "label": "Overlaps", "tone": "attention" },
                  "start": at(150) + day, "end": at(240) + day, "sources": [0] }
            ]
        }),
    );
}

pub fn approval(ui: &mut Ui) {
    let now = now_ms();
    open(
        ui,
        "s-2",
        observation(
            "Check the calendar",
            vec![turn(
                "t1",
                -60_000,
                "What's on my calendar on 21 October?",
                None,
                "pending",
            )],
            None,
            "approval",
            vec![json!({
                "id": APPROVAL_ID, "conversationId": "s-2",
                "server": "calendar", "tool": "execute",
                "argumentsJson": "{\"code\":\"return calendar.events.list({ date: \\\"2026-10-21\\\" });\"}",
                "createdAt": now - 30_000, "expiresAt": now + 570_000, "status": "pending",
                "decidedVia": null, "execution": "waiting"
            })],
            vec![
                activity(
                    1,
                    -31_000,
                    "t1",
                    Some("op-1"),
                    "tool.started",
                    "mcp_calendar_execute started",
                    json!({}),
                ),
                activity(
                    2,
                    -30_000,
                    "t1",
                    Some(APPROVAL_ID),
                    "approval.requested",
                    "approval requested",
                    json!({}),
                ),
            ],
        ),
    );
}

/// The chat, with an approval and a question from background work waiting
/// at its end.
pub fn chat_background(ui: &mut Ui) {
    let now = now_ms();
    let mut seen = observation(
        "Chat",
        vec![turn(
            "t1",
            -120_000,
            "Tidy the reports folder in the background.",
            Some("On it. I've started it in the background."),
            "done",
        )],
        None,
        "idle",
        vec![],
        vec![],
    );
    seen.background = from_json(json!([{
        "itemId": "w-6", "title": "Tidy the reports folder and archive everything older than a quarter, by month", "sessionId": "s-work",
        "toolApprovals": [{
            "id": APPROVAL_ID, "conversationId": "s-work",
            "connectionIdentity": "raphie.workspace.command",
            "server": "workspace", "tool": "bash",
            "argumentsJson": "{\"command\":\"rm reports/2026-09-*.pdf\"}",
            "createdAt": now - 30_000, "expiresAt": now + 570_000, "status": "pending",
            "decidedVia": null, "execution": "waiting"
        }],
        "asks": [{
            "id": "ask-bg", "turnId": "t-work",
            "question": "Keep the September summary, or remove it with the rest?",
            "options": [{ "label": "Keep it" }, { "label": "Remove it" }],
            "createdAt": now - 20_000, "expiresAt": now + 570_000, "status": "pending"
        }]
    }]));
    open(ui, "s-2", seen);
}

/// The chat after the owner answered its background work's question, before
/// they last wrote: the receipt sits in the chat where it was answered.
pub fn chat_receipt(ui: &mut Ui) {
    chat_background(ui);
    let now = now_ms();
    if let Some(observation) = ui
        .model
        .conversation
        .as_mut()
        .and_then(|c| c.observation.as_mut())
    {
        observation.background[0].tool_approvals.clear();
        let ask = &mut observation.background[0].asks[0];
        ask.status = raphie_core::contracts::AskStatus::Answered;
        ask.answer = Some(raphie_core::contracts::AskAnswer::Choice { choice: 0 });
        ask.settled_at = Some(now - 200_000);
    }
}

/// The chat with three things waiting on the owner: the bot's own question
/// on top of the dock, and its background work's approval and question
/// peeking behind it. The roster counts them on one line.
pub fn chat_dock(ui: &mut Ui) {
    chat_background(ui);
    let now = now_ms();
    if let Some(observation) = ui
        .model
        .conversation
        .as_mut()
        .and_then(|c| c.observation.as_mut())
    {
        observation.turns.push(from_json(turn(
            "t2",
            -90_000,
            "And book the dentist next week.",
            None,
            "pending",
        )));
        let mut asked = question(
            DENTIST,
            json!([{ "label": "Tue 9:30" }, { "label": "Wed 14:00" }, { "label": "Fri 11:15" }]),
            false,
        );
        asked["turnId"] = json!("t2");
        asked["createdAt"] = json!(now - 60_000);
        observation.asks = vec![from_json(asked)];
    }
    for session in &mut ui.model.sessions {
        if session.id == "s-2" {
            // Two questions and an approval.
            session.asking = true;
            session.waiting = true;
            session.pending = Some(3);
            session.questions = Some(2);
        }
    }
}

/// The dock folded to a bar: three wait, the composer is back to the chat.
pub fn chat_dock_folded(ui: &mut Ui) {
    chat_dock(ui);
    ui.fold_dock();
    // In a phone-width window, the chat rather than the roster.
    ui.narrow_home = false;
}

/// A shell command waiting for approval, which can also be allowed for the
/// rest of the conversation.
pub fn command_approval(ui: &mut Ui) {
    let now = now_ms();
    open(
        ui,
        "s-2",
        observation(
            "Tidy the notes",
            vec![turn(
                "t1",
                -20_000,
                "List my notes folder.",
                None,
                "pending",
            )],
            None,
            "approval",
            vec![json!({
                "id": COMMAND_APPROVAL_ID, "conversationId": "s-2",
                "connectionIdentity": "raphie.workspace.command",
                "server": "workspace", "tool": "bash",
                "argumentsJson": "{\"command\":\"ls -la notes\\nwc -l notes/*.md\"}",
                "createdAt": now - 10_000, "expiresAt": now + 590_000, "status": "pending",
                "decidedVia": null, "execution": "waiting"
            })],
            vec![
                activity(
                    1,
                    -11_000,
                    "t1",
                    Some("op-1"),
                    "tool.started",
                    "bash started",
                    json!({}),
                ),
                activity(
                    2,
                    -10_000,
                    "t1",
                    Some(COMMAND_APPROVAL_ID),
                    "approval.requested",
                    "approval requested",
                    json!({}),
                ),
            ],
        ),
    );
}

pub const APPROVAL_ID: &str = "6f1d7f8e-2a7b-4f1e-9c4e-1b2a3c4d5e6f";
pub const COMMAND_APPROVAL_ID: &str = "0b7c1a52-93de-4c1f-8a44-5d6e7f809a1b";

// ───────────────────────── builders ─────────────────────────

/// A bot's personality, as Settings → Profile shows it.
const PERSONALITY: &str = "Be thoughtful and candid. Explain uncertainty.\n\nNever claim an action succeeded without confirmation.";

const PLAN: &str = "Let’s make some room for the day.\n\n1. **Choose one priority.** Start with the work that matters most.\n2. **Leave a little breathing room.** Keep a gap between meetings.\n3. **Close the loop.** Write down your next step before you finish.\n\nWhat would you like to focus on first?";

const CODE: &str = "Use `std::fs::read_dir`; each entry can fail on its own, so handle both levels:\n\n```rust\nuse std::fs;\n\nfn main() -> std::io::Result<()> {\n    for entry in fs::read_dir(\".\")? {\n        let entry = entry?;\n        println!(\"{}\", entry.path().display());\n    }\n    Ok(())\n}\n```\n\nThe `?` returns the error to the caller instead of panicking.";

fn open(ui: &mut Ui, session_id: &str, observation: SessionObservation) {
    new_conversation(ui);
    ui.model.select_session(Some(session_id.into()));
    ui.model.apply(Event::Observation {
        session_id: session_id.into(),
        observation: Box::new(observation),
    });
}

fn bot(id: &str, name: &str, description: &str, color: Option<&str>) -> BotProfile {
    BotProfile {
        instructions: String::new(),
        id: id.into(),
        name: name.into(),
        description: description.into(),
        color: color.map(str::to_owned),
        personality: PERSONALITY.into(),
        reply_style: Default::default(),
        self_updates: Some(SelfUpdates::NEW_BOT),
        changed_by: None,
        revision: 3,
    }
}

fn summary(
    id: &str,
    title: &str,
    preview: &str,
    last_at: i64,
    working: bool,
    waiting: bool,
) -> SessionSummary {
    from_json(json!({
        "id": id, "title": title, "origin": "web", "lastAt": last_at, "working": working,
        "failed": false, "waiting": waiting, "preview": preview, "turnCount": 2
    }))
}

fn turn(id: &str, offset_ms: i64, text: &str, answer: Option<&str>, status: &str) -> Value {
    json!({
        "id": id, "source": "web", "text": text, "createdAt": now_ms() + offset_ms,
        "status": status, "answer": answer
    })
}

/// One journal entry, `offset_ms` from now.
fn activity(
    id: i64,
    offset_ms: i64,
    run_id: &str,
    operation_id: Option<&str>,
    kind: &str,
    summary: &str,
    details: Value,
) -> Value {
    json!({
        "id": id, "at": now_ms() + offset_ms, "attemptId": "a", "conversationId": "s-1",
        "runId": run_id, "operationId": operation_id, "pluginId": null,
        "type": kind, "summary": summary, "detailsJson": details.to_string()
    })
}

/// The journal behind the finished conversation: one plain reply, then a
/// reply that read a file and searched the web first.
fn finished_activity() -> Vec<Value> {
    let usage = |tokens: u64, cost: f64| json!({"stopReason": "stop", "usage": {"totalTokens": tokens, "cost": {"total": cost}}});
    vec![
        activity(
            1,
            -598_000,
            "t1",
            None,
            "model.completed",
            "model completed",
            usage(88, 0.0004),
        ),
        activity(
            2,
            -299_000,
            "t2",
            None,
            "model.completed",
            "model completed",
            json!({"stopReason": "toolUse", "usage": {"totalTokens": 640, "cost": {"total": 0.0031}}}),
        ),
        activity(
            3,
            -298_500,
            "t2",
            Some("op-1"),
            "tool.started",
            "read_file started",
            json!({"path": "notes/rust.md"}),
        ),
        activity(
            4,
            -298_200,
            "t2",
            Some("op-1"),
            "tool.completed",
            "read_file completed",
            json!({}),
        ),
        activity(
            5,
            -298_000,
            "t2",
            Some("op-2"),
            "tool.started",
            "mcp_docs_search started",
            json!({"query": "std::fs::read_dir"}),
        ),
        activity(
            6,
            -295_700,
            "t2",
            Some("op-2"),
            "tool.completed",
            "mcp_docs_search completed",
            json!({}),
        ),
        activity(
            7,
            -294_000,
            "t2",
            None,
            "model.completed",
            "model completed",
            usage(1210, 0.0092),
        ),
    ]
}

fn observation(
    title: &str,
    turns: Vec<Value>,
    live: Option<&str>,
    phase: &str,
    approvals: Vec<Value>,
    activity: Vec<Value>,
) -> SessionObservation {
    from_json(json!({
        "session": {
            "id": "s-1", "title": title, "origin": "web", "lastAt": now_ms(),
            "working": phase != "idle", "failed": false, "waiting": phase == "approval",
            "preview": "", "turnCount": turns.len()
        },
        "turns": turns,
        "toolApprovals": approvals,
        "live": live.map(|text| json!({ "text": text, "generating": true })),
        "activity": activity,
        "nextBefore": null,
        "phase": phase,
        "error": null
    }))
}

fn from_json<T: serde::de::DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).expect("scene data matches the contract types")
}

/// A brief Raphie handed to Research, as its handoff list says.
fn handoff(id: &str, bot: (&str, &str), title: &str, from_turn: &str, waiting: bool) -> Value {
    json!({
        "id": id,
        "to": { "id": bot.0, "name": bot.1 },
        "title": title,
        "fromSessionId": "s-1",
        "toSessionId": format!("{}-task", bot.0),
        "status": "working",
        "createdAt": now_ms() - 120_000,
        "waiting": waiting,
        "requests": [{
            "brief": format!("{title}. Return a short answer with sources."),
            "fromTurnId": from_turn,
            "sentAt": now_ms() - 120_000,
            "turnId": format!("{id}-turn"),
            "finishedAt": null,
            "outcome": null
        }]
    })
}

fn handoffs(ui: &mut Ui, items: Vec<Value>) {
    ui.model.apply(Event::Handoffs {
        bot_id: FIRST_BOT.into(),
        list: from_json(json!({
            "targets": [
                { "id": "b-research", "name": "Research" },
                { "id": "b-writer", "name": "Writer" },
                { "id": "b-finance", "name": "Finance" }
            ],
            "items": items
        })),
    });
}

/// The conversation where Raphie handed a task to Research, with the
/// composer's models loaded so its toolbar is complete.
fn handed_off(ui: &mut Ui, extra: Vec<Value>) {
    let mut turns = vec![turn(
        "t1",
        -120_000,
        "Ask @Research to compare Hindsight and Honcho for our memory layer.",
        Some(
            "I've asked @Research for the comparison. Its answer will come back here as a new message when it's ready.",
        ),
        "done",
    )];
    turns.extend(extra);
    open(
        ui,
        "s-1",
        observation("Memory backend choice", turns, None, "idle", vec![], vec![]),
    );
    ui.model.apply(Event::Bots {
        runtime: String::new(),
        bots: vec![
            bot(FIRST_BOT, "Raphie", "Your personal assistant.", None),
            bot("b-research", "Research", "Reads and summarises.", None),
            bot("b-writer", "Writer", "Drafts and edits.", None),
            bot("b-finance", "Finance", "Budgets and spend.", None),
        ],
    });
    ui.model.apply(Event::BotSettings {
        bot_id: FIRST_BOT.into(),
        settings: Box::new(model_settings()),
    });
    ui.model.command_mode.open("s-1");
    ui.model.command_mode.loaded("s-1", ApprovalMode::Ask);
}

/// Research is working on the task: its card, and its ring in the composer.
pub fn handoff_working(ui: &mut Ui) {
    handed_off(ui, vec![]);
    handoffs(
        ui,
        vec![handoff(
            "h-1",
            ("b-research", "Research"),
            "Compare Hindsight and Honcho",
            "t1",
            false,
        )],
    );
}

/// Research waits for the owner's approval: the card and the ring turn amber.
pub fn handoff_waiting(ui: &mut Ui) {
    handed_off(ui, vec![]);
    handoffs(
        ui,
        vec![handoff(
            "h-1",
            ("b-research", "Research"),
            "Compare Hindsight and Honcho",
            "t1",
            true,
        )],
    );
}

/// The result came back: its card with the report open, and Raphie's summary.
pub fn handoff_result(ui: &mut Ui) {
    let mut result = turn(
        "t2",
        -30_000,
        "**Hindsight** fits a single-owner, self-hosted setup better.\n\n- It runs as one container next to the runtime.\n- Honcho needs Postgres and a worker.\n\nSources: the projects' self-hosting guides.",
        Some(
            "Research recommends **Hindsight**: it runs as one container, where Honcho needs Postgres and a worker. Want @Research to check the migration risk?",
        ),
        "done",
    );
    result["handoff"] = json!({
        "id": "h-1", "kind": "result",
        "bot": { "id": "b-research", "name": "Research" },
        "title": "Compare Hindsight and Honcho", "outcome": "completed"
    });
    handed_off(ui, vec![result]);
    let mut done = handoff(
        "h-1",
        ("b-research", "Research"),
        "Compare Hindsight and Honcho",
        "t1",
        false,
    );
    done["status"] = json!("completed");
    done["requests"][0]["finishedAt"] = json!(now_ms() - 30_000);
    done["requests"][0]["outcome"] = json!("completed");
    handoffs(ui, vec![done]);
    ui.open_reports.insert("t2".into());
}

/// The owner asked what Research found in its own session; Raphie read it
/// and says where the answer came from.
pub fn handoff_read(ui: &mut Ui) {
    let mut asked = turn(
        "t2",
        -20_000,
        "I asked Research about open-source tools directly. What did it find?",
        Some(
            "Research named **Mem0**, **Zep/Graphiti**, **Letta** and **Cognee**. It suggests Mem0 or Zep/Graphiti on your own Postgres for self-hosting.",
        ),
        "done",
    );
    asked["readSessions"] = json!([{
        "handoffId": "h-1",
        "bot": { "id": "b-research", "name": "Research" },
        "sessionId": "s-research",
        "title": "Agent memory research"
    }]);
    handed_off(ui, vec![asked]);
}

/// One reply handed out three tasks while an earlier one still runs; the
/// composer's list of bots at work is open.
pub fn handoff_several(ui: &mut Ui) {
    handed_off(
        ui,
        vec![turn(
            "t2",
            -60_000,
            "Prep me for Thursday: pricing from @Research, a draft from @Writer, last quarter's spend from @Finance.",
            Some("Three tasks out. I'll pull everything into one brief for Thursday."),
            "done",
        )],
    );
    handoffs(
        ui,
        vec![
            handoff(
                "h-4",
                ("b-finance", "Finance"),
                "Pull last quarter's spend",
                "t2",
                true,
            ),
            handoff(
                "h-3",
                ("b-writer", "Writer"),
                "Draft the switch announcement",
                "t2",
                false,
            ),
            handoff(
                "h-2",
                ("b-research", "Research"),
                "Check Hindsight's pricing",
                "t2",
                false,
            ),
            handoff(
                "h-1",
                ("b-research", "Research"),
                "Compare Hindsight and Honcho",
                "t1",
                false,
            ),
        ],
    );
    ui.delegates_open = true;
}

/// Research's side: the brief Raphie handed off, its answer, and the note
/// in place of the composer.
pub fn handoff_task(ui: &mut Ui) {
    new_conversation(ui);
    ui.model.apply(Event::BotSelected {
        bot_id: "b-research".into(),
    });
    let mut brief = turn(
        "t1",
        -120_000,
        "Compare Hindsight and Honcho as Raphie's memory backend: retrieval quality, self-hosting effort and cost. Return a recommendation with sources.",
        Some(
            "**Hindsight** fits better for a single-owner, self-hosted setup. It runs as one container; Honcho needs Postgres and a worker.",
        ),
        "done",
    );
    brief["handoff"] = json!({
        "id": "h-1", "kind": "task",
        "bot": { "id": FIRST_BOT, "name": "Raphie" },
        "title": "Compare Hindsight and Honcho"
    });
    let mut observation = observation(
        "Compare Hindsight and Honcho",
        vec![brief],
        None,
        "idle",
        vec![],
        vec![],
    );
    observation.session.handed_off_by = Some(raphie_core::contracts::HandedOffBy {
        id: FIRST_BOT.into(),
        name: "Raphie".into(),
        session_id: Some("s-asked".into()),
        runtime: None,
    });
    ui.model.select_session(Some("s-1".into()));
    ui.model.apply(Event::Observation {
        session_id: "s-1".into(),
        observation: Box::new(observation),
    });
}

/// The bots Raphie can hand tasks to, with Scout on studio, a runtime
/// this one holds a handoff link to.
const REMOTE_TARGETS: &str = r#"[
    { "id": "b-research", "name": "Research" },
    { "id": "b-writer", "name": "Writer" },
    { "id": "b-scout", "name": "Scout", "runtime": { "id": "runtime-studio", "name": "studio" } }
]"#;

/// A task handed to Scout on studio, which can't be reached: the card
/// names its runtime and says the task waits. This app isn't paired with
/// studio, so the card can't open it.
pub fn handoff_remote(ui: &mut Ui) {
    handed_off(ui, vec![]);
    let mut item = handoff(
        "h-1",
        ("b-scout", "Scout"),
        "Check the studio's printer queue",
        "t1",
        false,
    );
    item["to"]["runtime"] = json!({ "id": "runtime-studio", "name": "studio" });
    item["unreachable"] = json!(true);
    ui.model.apply(Event::Handoffs {
        bot_id: FIRST_BOT.into(),
        list: from_json(json!({
            "targets": serde_json::from_str::<Value>(REMOTE_TARGETS).unwrap(),
            "items": [item],
        })),
    });
    // In a narrow window the conversation shows, not the roster.
    ui.narrow_home = false;
}

/// Scout on studio handed this task to Research: the brief and the note
/// name studio.
pub fn handoff_remote_task(ui: &mut Ui) {
    handoff_task(ui);
    let studio = raphie_core::contracts::RuntimeRef {
        id: "runtime-studio".into(),
        name: "studio".into(),
    };
    let open = ui.model.conversation.as_mut().expect("a conversation");
    let observation = open.observation.as_mut().expect("its observation");
    observation.session.handed_off_by = Some(raphie_core::contracts::HandedOffBy {
        id: "b-scout".into(),
        name: "Scout".into(),
        session_id: Some("s-asked".into()),
        runtime: Some(studio.clone()),
    });
    for turn in &mut observation.turns {
        if let Some(handoff) = &mut turn.handoff {
            handoff.bot.id = "b-scout".into();
            handoff.bot.name = "Scout".into();
            handoff.bot.runtime = Some(studio.clone());
        }
    }
}

/// "@" typed with a bot on another runtime among the ones offered.
pub fn mentions_remote(ui: &mut Ui) {
    handoff_remote(ui);
    ui.composer = TextEdit::new("Ask @");
    ui.composer.focused = true;
}

/// "@" typed in the composer: the bots to hand the task to.
pub fn mentions(ui: &mut Ui) {
    handoff_working(ui);
    ui.composer = TextEdit::new("Ask @R");
    ui.composer.focused = true;
}
