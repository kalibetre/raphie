//! Settings → Account: what this runtime is called, the other runtimes
//! this app is paired with and handoffs between them, who this device is
//! signed in as, and signing out.
//!
//! The web's Account page (`account-settings.tsx`) also lists connected
//! devices and passkeys. The web host answers those requests only for a
//! signed-in browser, never for a device token, so this page points to the
//! browser for them rather than pretending.

use raphie_core::engine::Command;
use raphie_core::model::{Pairing, Reach};
use rune::{El, LiveRegion, Tx, col, row, text};
use rune_kit::{Dialog, Loader};

use super::parts::{Scope, alert_with, group, group_with, page, setting, setting_with};
use crate::icons;
use crate::sections::Page;
use crate::state::{RUNTIME_NAME_LIMIT, Ui};
use crate::theme::{Theme, font, mono};
use crate::view::Look;
use crate::widgets::{Field, Kind, Size, button, pressable, text_field};

/// How wide the name field and its Save button get beside the row's text
/// (the web's `.runtime-name-field`, 320px).
const NAME_FIELD_WIDTH: f32 = 320.0;

pub fn account(s: &Ui, look: &Look, overlays: &mut Vec<El>) -> El {
    let t = &look.theme;
    let account = s.model.account.as_ref();
    let name = account
        .map(|a| a.name.as_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Administrator");
    let email = account.map_or("Account details unavailable", |a| a.email.as_str());
    let address = s
        .model
        .origin
        .as_ref()
        .map(ToString::to_string)
        .unwrap_or_default();

    let reach = &s.model.reach;
    let answering = if reach.is_up() {
        format!("{address} · Connected")
    } else {
        format!("{address} · Not answering")
    };
    let change = pressable(
        button(t, Kind::Outline, Size::Small, None, "Change address")
            .key("rd-account-change-address"),
        true,
        Ui::change_address,
    );
    let signed_in = group(
        t,
        "Signed in",
        "The administrator this device is connected as.",
        vec![
            setting(t, Some(&icons::USER_ROUND), name, email, None).key("rd-account-identity"),
            setting(
                t,
                Some(&icons::RADIO),
                "Raphie address",
                &answering,
                Some(change),
            )
            .key("rd-account-address"),
        ],
    );
    let mut groups = Vec::new();
    if let Some(down) = not_answering(s, reach, &address, look) {
        groups.push(down);
    }
    groups.push(runtime_name(s, t));
    groups.push(paired_runtimes(s, t));
    groups.extend(super::handoff_links::handoff_links(s, t));
    pair_dialog(s, look, overlays);
    groups.push(signed_in);
    let in_browser = group(
        t,
        "Connected devices and passkeys",
        "Raphie only lets a signed-in browser list devices or change passkeys, so a lost device cannot disconnect the others.",
        vec![setting(
            t,
            None,
            "Manage in the browser",
            "Disconnect a device you no longer trust, or register a passkey.",
            Some(
                button(
                    t,
                    Kind::Outline,
                    Size::Regular,
                    Some(&icons::EXTERNAL_LINK),
                    "Open in browser",
                )
                .key("rd-account-web")
                .on_press_tx(|s: &mut Ui, tx: &mut Tx| s.open_web(&Page::Account, tx)),
            ),
        )],
    );
    let sign_out = group(
        t,
        "Sign out",
        "Forgets this device's sign-in. The device stays listed in the browser's Account settings until you disconnect it there.",
        vec![setting(
            t,
            None,
            "This device",
            "Approve a new device code to sign in again.",
            Some(pressable(
                button(t, Kind::Outline, Size::Regular, None, "Sign out")
                    .key("rd-account-sign-out"),
                true,
                |s: &mut Ui| {
                    s.close_settings();
                    s.command(Command::SignOut);
                },
            )),
        )],
    );
    page(
        "rd-page-account",
        "Account",
        "The administrator signed in to this Raphie server.",
        Scope::App,
        {
            groups.extend([in_browser, sign_out]);
            groups
        },
        look,
    )
}

/// What this runtime is called on its bots' Profiles, and renaming it (the web's
/// `runtime-name.tsx`).
fn runtime_name(s: &Ui, t: &Theme) -> El {
    let row = match s.saved_runtime_name() {
        None => {
            let waiting = if s.model.install_failed {
                "Could not load the runtime’s name."
            } else {
                "Loading…"
            };
            setting(t, None, "Name", waiting, None)
        }
        Some(_) => name_form(s, t),
    };
    group(
        t,
        "This runtime",
        "Each bot's Profile names the runtime it runs on, in every client paired with this one.",
        vec![row.key("rd-account-runtime-name")],
    )
}

/// Whether the Name row's text would have too little room beside the field
/// and Save: in a narrow window, or a page squeezed by the navigation (the
/// web's `.runtime-name-form` container query).
fn name_row_tight(s: &Ui) -> bool {
    if s.narrow() {
        return true;
    }
    if s.workspace_width <= 0.0 {
        return false;
    }
    let nav = if s.roster_open {
        super::nav::WIDTH
    } else {
        0.0
    };
    // The page's padding, then the row's.
    let page = (s.workspace_width - nav).min(super::parts::PAGE_WIDTH) - 88.0;
    page - 36.0 - NAME_FIELD_WIDTH - 16.0 < 200.0
}

/// The Name row: the field and Save beside the row's text or, when that
/// leaves the text too little room, under it.
fn name_form(s: &Ui, t: &Theme) -> El {
    let renaming = s.model.renaming_runtime;
    let description = match &s.model.rename_runtime_error {
        Some(message) => text(message.clone())
            .key("rd-runtime-name-error")
            .role("alert")
            .font(font(12.5, 400.0))
            .color(t.error)
            .wrap(),
        None => text(format!(
            "Starts as this machine’s name. Up to {RUNTIME_NAME_LIMIT} characters."
        ))
        .font(font(12.5, 400.0))
        .color(t.muted_foreground)
        .wrap(),
    };
    let field = text_field(
        t,
        Field {
            key: "rd-runtime-name",
            label: "Runtime name",
            placeholder: "",
            edit: &s.runtime_name,
            disabled: false,
            compact: true,
        },
        |s: &mut Ui| &mut s.runtime_name,
        |s: &mut Ui, _: &mut Tx| s.rename_runtime(),
    );
    let save = pressable(
        button(
            t,
            Kind::Outline,
            Size::Regular,
            None,
            if renaming { "Saving…" } else { "Save" },
        )
        .key("rd-runtime-name-save"),
        s.can_rename_runtime(),
        Ui::rename_runtime,
    );
    let controls = row()
        .gap(8.0)
        .center_y()
        .child(row().grow(1.0).min_w(0.0).child(field))
        .child(save);
    if name_row_tight(s) {
        col()
            .w_full()
            .px(18.0)
            .py(14.0)
            .gap(12.0)
            .child(
                col()
                    .w_full()
                    .gap(2.0)
                    .child(text("Name").font(font(13.5, 560.0)).color(t.foreground))
                    .child(description),
            )
            .child(controls.w_full())
    } else {
        setting_with(
            t,
            None,
            "Name",
            description,
            Some(controls.w(NAME_FIELD_WIDTH)),
        )
    }
}

/// Why Raphie does not answer at `address`, with a way to try again or to
/// connect somewhere else; `None` while it answers.
fn not_answering(s: &Ui, reach: &Reach, address: &str, look: &Look) -> Option<El> {
    let t = &look.theme;
    let (title, message) = match reach {
        Reach::Up => return None,
        Reach::RuntimeDown(_) => (
            "Raphie is not running",
            format!(
                "The web host at {address} answered, but Raphie's runtime behind it did not. On that computer, run raphie status to check it. This app reconnects when it is back."
            ),
        ),
        Reach::Unreachable(reason) => (
            "Can't reach Raphie",
            format!(
                "Nothing answered at {address} ({reason}). Check that Raphie is running and that this Mac can reach it, or change the address below."
            ),
        ),
    };
    let checking = s.model.checking_reach;
    let actions = row().gap(8.0).flex_wrap().child(pressable(
        button(
            t,
            Kind::Outline,
            Size::Small,
            Some(&icons::REFRESH_CW),
            if checking { "Checking…" } else { "Try again" },
        )
        .key("rd-account-check"),
        !checking,
        Ui::check_reach,
    ));
    Some(alert_with(
        t,
        "rd-account-unreachable",
        title,
        &message,
        Some(actions),
    ))
}

/// The owner's other runtimes, each paired with this app directly (the
/// web's `paired-runtimes.tsx`, where the web host pairs instead).
fn paired_runtimes(s: &Ui, t: &Theme) -> El {
    let pair = pressable(
        button(t, Kind::Outline, Size::Small, None, "Pair a runtime").key("rd-pair-runtime"),
        true,
        |s: &mut Ui| s.open_pairing(""),
    );
    let mut rows = Vec::new();
    match &s.model.paired_runtimes {
        None => rows.push(setting(
            t,
            None,
            "Loading…",
            "Checking which runtimes are paired.",
            None,
        )),
        Some(runtimes) if runtimes.is_empty() => rows.push(
            setting(
                t,
                None,
                "None paired",
                "Runtimes you pair appear here.",
                None,
            )
            .key("rd-paired-none"),
        ),
        Some(runtimes) => {
            for runtime in runtimes {
                let host = runtime.origin.host();
                let description = if runtime.paired {
                    host
                } else {
                    format!("{host} no longer accepts this app. Pair it again.")
                };
                let mut actions = row().gap(8.0).flex_wrap();
                if !runtime.paired {
                    let address = runtime.origin.as_str().to_owned();
                    actions = actions.child(pressable(
                        button(t, Kind::Outline, Size::Small, None, "Pair again")
                            .key(format!("rd-paired-again-{}", runtime.id))
                            .label(format!("Pair {} again", runtime.name)),
                        true,
                        move |s: &mut Ui| s.open_pairing(&address),
                    ));
                }
                let origin = runtime.origin.clone();
                let name = runtime.name.clone();
                actions = actions.child(pressable(
                    button(t, Kind::Outline, Size::Small, None, "Forget")
                        .key(format!("rd-paired-forget-{}", runtime.id))
                        .label(format!("Forget {}", runtime.name)),
                    true,
                    move |s: &mut Ui| s.forget_runtime(origin.clone(), &name),
                ));
                rows.push(
                    setting(t, None, &runtime.name, &description, Some(actions))
                        .key(format!("rd-paired-{}", runtime.id)),
                );
            }
        }
    }
    if let Some(notice) = &s.runtimes_notice {
        rows.push(
            row().w_full().px(18.0).py(14.0).child(
                text(notice.clone())
                    .key("rd-paired-notice")
                    .live_region(LiveRegion::Polite)
                    .font(font(12.5, 400.0))
                    .color(t.muted_foreground)
                    .wrap(),
            ),
        );
    }
    group_with(
        t,
        "Other runtimes",
        "Your other Raphie machines, paired with this app.",
        Some(pair),
        rows,
    )
}

/// "Pair a runtime": its address, then the code to approve on that
/// runtime's own web page while this app waits.
fn pair_dialog(s: &Ui, look: &Look, overlays: &mut Vec<El>) {
    if !s.pairing_open {
        return;
    }
    let t = &look.theme;
    let pairing = &s.model.pairing;
    let busy = pairing.in_progress();
    let mut body = col()
        .key("rd-pair-form")
        .w_full()
        .px(16.0)
        .pb(16.0)
        .gap(12.0);
    let description = match pairing {
        Pairing::Approve { origin, code } => {
            let url = code.verification_url.clone();
            body = body
                .child(
                    text(format!(
                        "Open {} signed in, and check that it shows this code:",
                        origin.host()
                    ))
                    .font(font(12.5, 400.0))
                    .color(t.muted_foreground)
                    .wrap(),
                )
                .child(
                    text(code.user_code.clone())
                        .key("rd-pair-code")
                        .font(rune::TextStyle {
                            weight: 600.0,
                            ..mono(22.0).tracking(2.5)
                        })
                        .color(t.foreground)
                        .selectable(true)
                        .selection_color(t.selection())
                        .label(format!(
                            "Code {}",
                            crate::view::sign_in::spell_out(&code.user_code)
                        )),
                )
                .child(
                    row().gap(8.0).flex_wrap().child(
                        button(
                            t,
                            Kind::Primary,
                            Size::Regular,
                            Some(&icons::EXTERNAL_LINK),
                            &format!("Open {}", origin.host()),
                        )
                        .key("rd-pair-open")
                        .on_press_tx(move |s: &mut Ui, tx: &mut Tx| s.open_link(&url, tx)),
                    ),
                )
                .child(
                    row()
                        .gap(7.0)
                        .center_y()
                        .child(
                            Loader::new()
                                .size(14.0)
                                .color(t.muted_foreground)
                                .build(&look.kit),
                        )
                        .child(
                            text("Waiting for approval…")
                                .key("rd-pair-waiting")
                                .live_region(LiveRegion::Polite)
                                .font(font(12.5, 400.0))
                                .color(t.muted_foreground),
                        ),
                )
                .child(row().gap(8.0).child(pressable(
                    button(t, Kind::Ghost, Size::Regular, None, "Cancel").key("rd-pair-cancel"),
                    true,
                    |s: &mut Ui| s.close_pairing(),
                )));
            "Approve it there; this finishes by itself.".to_owned()
        }
        _ => {
            body = body.child(text_field(
                t,
                Field {
                    key: "rd-pair-address",
                    label: "Runtime address",
                    placeholder: "https://raphie.your-tailnet.ts.net",
                    edit: &s.pair_address,
                    disabled: busy,
                    compact: false,
                },
                |s: &mut Ui| &mut s.pair_address,
                |s: &mut Ui, _: &mut Tx| s.pair_runtime(),
            ));
            if let Pairing::Failed(message) = pairing
                && s.pair_address.text == s.pair_tried
            {
                body = body.child(
                    text(message.clone())
                        .key("rd-pair-error")
                        .role("alert")
                        .font(font(12.5, 500.0))
                        .color(t.error)
                        .wrap(),
                );
            }
            body = body.child(
                row()
                    .w_full()
                    .gap(8.0)
                    .flex_wrap()
                    .child(pressable(
                        button(
                            t,
                            Kind::Primary,
                            Size::Regular,
                            None,
                            if busy { "Asking…" } else { "Pair" },
                        )
                        .key("rd-pair-submit"),
                        !busy && !s.pair_address.text.trim().is_empty(),
                        |s: &mut Ui| s.pair_runtime(),
                    ))
                    .child(pressable(
                        button(t, Kind::Ghost, Size::Regular, None, "Cancel").key("rd-pair-cancel"),
                        true,
                        |s: &mut Ui| s.close_pairing(),
                    )),
            );
            "Enter the address of the other Raphie machine’s web workspace.".to_owned()
        }
    };
    Dialog::new("rd-pair", "Pair a runtime")
        .description(&description)
        .width(480.0)
        .fit()
        .open(true)
        .on_close(|s: &mut Ui| s.close_pairing())
        .child(body)
        .build(&look.kit, overlays);
}
