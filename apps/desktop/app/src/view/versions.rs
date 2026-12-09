//! When this app and a runtime are of releases that no longer match: a
//! screen that asks for the app to be updated when the signed-in runtime is
//! newer, a pill in the header when it is older, and an alert above the
//! composer for a bot on a paired runtime of another release.
//!
//! Mirrors `apps/web/src/domains/settings/presentation/version-notices.tsx`
//! and the `.runtime-version-*` and `.version-gate-*` rules in
//! `bot-workspace.css`. The rule for a mismatch is `updates::version_gap`.

use raphie_core::engine::Command;
use raphie_core::updates::{VersionGap, release_page, shown_version};
use rune::{El, Span, Tx, col, icon, row, text};
use rune_kit::{Placement, popover, scrim};

use super::Look;
use crate::icons;
use crate::state::Ui;
use crate::theme::{font, mono};
use crate::widgets::{Kind, Size, build_badge, button, icon_button, pressable};

/// The element the pill's explanation hangs from.
const PILL: &str = "rd-runtime-version";

/// What to call the signed-in runtime.
fn runtime_name(s: &Ui) -> String {
    s.model.runtime_name().unwrap_or("Your runtime").to_owned()
}

/// Whether the signed-in runtime is newer than this app, so the app has to
/// be updated before it can go on.
pub fn update_required(s: &Ui) -> bool {
    s.model.main_version_gap() == Some(VersionGap::RuntimeNewer)
}

/// In place of the workspace while the signed-in runtime is newer.
pub fn gate(s: &Ui, look: &Look) -> El {
    let t = &look.theme;
    let name = runtime_name(s);
    let runtime = s
        .model
        .main_runtime_version()
        .unwrap_or_default()
        .to_owned();
    let client = s.model.client_version().unwrap_or_default();
    let download = format!("Download {}", shown_version(&runtime));
    let card = col()
        .key("rd-update-required")
        .role("alertdialog")
        .w_full()
        .max_w(440.0)
        .radius(14.0)
        .fill(t.card)
        .border(1.0, t.border)
        .padding(24.0)
        .gap(12.0)
        .child(
            row()
                .w(36.0)
                .h(36.0)
                .radius(10.0)
                .fill(t.accent_soft)
                .center()
                .child(icon(&icons::DOWNLOAD, 18.0).color(t.accent)),
        )
        .child(
            text("Update Raphie to keep going")
                .role("heading")
                .font(font(17.0, 600.0))
                .color(t.foreground),
        )
        .child(
            text(format!(
                "{name} now runs Raphie {}, and this app is {}. To keep using Raphie, update the desktop app.",
                shown_version(&runtime),
                shown_version(client),
            ))
            .font(font(13.5, 400.0))
            .color(t.muted_foreground)
            .wrap(),
        )
        .child(
            row()
                .gap(8.0)
                .pt(4.0)
                .child(
                    button(t, Kind::Primary, Size::Regular, None, &download)
                        .key("rd-update-download")
                        // Opening a browser needs Rune's `Tx`.
                        .on_press_tx(move |s: &mut Ui, tx: &mut Tx| {
                            s.open_link(&release_page(&runtime), tx)
                        }),
                )
                .child(pressable(
                    button(t, Kind::Outline, Size::Regular, None, "Sign out")
                        .key("rd-update-sign-out"),
                    true,
                    |s: &mut Ui| s.command(Command::SignOut),
                )),
        )
        .child(
            text("Open the new version once it is installed; this one can't talk to that runtime.")
                .font(font(12.0, 400.0))
                .color(t.muted_foreground)
                .wrap(),
        );
    col()
        .key("rd-update-screen")
        .w_full()
        .h_full()
        .fill(t.background)
        .child(
            // This band moves the window, since the app draws its own title bar.
            row()
                .w_full()
                .h(44.0)
                .pl((look.lights + 12.0).max(24.0))
                .center_y()
                .window_drag()
                .children(build_badge(t, s.flavor, s.release_channel, false)),
        )
        .child(
            col()
                .w_full()
                .grow(1.0)
                .min_h(0.0)
                .px(16.0)
                .pb(60.0)
                .center()
                .child(card),
        )
}

/// In the header, when the signed-in runtime is older than this app; it
/// opens how to update it.
pub fn pill(s: &Ui, look: &Look, overlays: &mut Vec<El>) -> Option<El> {
    if s.model.main_version_gap() != Some(VersionGap::RuntimeOlder) {
        return None;
    }
    let t = &look.theme;
    let name = runtime_name(s);
    let mut pill = row()
        .key(PILL)
        .role("button")
        .label(format!("{name} needs an update"))
        .h(28.0)
        .px(10.0)
        .gap(5.0)
        .center_y()
        .radius(14.0)
        .fill(t.attention_soft)
        .child(
            icon(&icons::TRIANGLE_ALERT, 13.0)
                .color(t.attention)
                .a11y_hidden(),
        )
        .child(
            text("Update runtime")
                .font(font(12.0, 600.0))
                .color(t.attention),
        );
    if s.version_pill_open {
        pill = pill.border(1.5, t.attention);
        explain(s, look, &name, overlays);
    }
    Some(pressable(pill, true, |s: &mut Ui| {
        s.version_pill_open = !s.version_pill_open;
    }))
}

/// How to update the signed-in runtime, under the pill.
fn explain(s: &Ui, look: &Look, name: &str, overlays: &mut Vec<El>) {
    let t = &look.theme;
    let runtime = s.model.main_runtime_version().unwrap_or_default();
    let client = s.model.client_version().unwrap_or_default();
    let line = |content: String| {
        text(content)
            .font(font(13.0, 400.0))
            .color(t.muted_foreground)
            .wrap()
    };
    let code = |content: &str| {
        row()
            .w_full()
            .px(8.0)
            .py(6.0)
            .radius(6.0)
            .fill(t.muted)
            .child(
                text(content.to_owned())
                    .font(mono(12.0))
                    .color(t.foreground),
            )
    };
    let panel = col()
        .key("rd-runtime-version-help")
        .w(320.0_f32.min(s.workspace_width - 16.0))
        .padding(12.0)
        .gap(6.0)
        .child(
            text(format!("{name} needs an update"))
                .font(font(13.0, 600.0))
                .color(t.foreground),
        )
        .child(line(format!(
            "It runs Raphie {}, older than this app ({}). Newer features can fail until it is updated.",
            shown_version(runtime),
            shown_version(client),
        )))
        .child(line(format!("On {name}, run:")))
        .child(code("raphie update"))
        .child(
            text("A system service updates with sudo raphie update.")
                .font(font(12.0, 400.0))
                .color(t.muted_foreground)
                .wrap(),
        );
    overlays.push(scrim("rd-runtime-version-scrim", |s: &mut Ui| {
        s.version_pill_open = false;
    }));
    let surface = popover::raised(&look.kit, panel, 12.0)
        .fill(t.card)
        .border(1.0, t.border);
    overlays.push(popover::anchored(
        &look.kit,
        surface,
        PILL,
        Placement::BottomEnd,
        6.0,
    ));
}

/// Above the composer, for a bot on a paired runtime of another release
/// than this app, until the owner dismisses it.
pub fn alert(s: &Ui, look: &Look) -> Option<El> {
    let bot = s.model.selected_bot()?;
    let (gap, version) = s.model.bot_version_gap(&bot.id)?;
    let runtime = s.model.runtime_of(&bot.id).to_owned();
    let dismissed = format!("{runtime}:{version}");
    if gap == VersionGap::RuntimeOlder && s.version_alerts_dismissed.contains(&dismissed) {
        return None;
    }
    let t = &look.theme;
    let name = s
        .model
        .bot_runtime_name(&bot.id)
        .unwrap_or("Its runtime")
        .to_owned();
    let client = shown_version(s.model.client_version().unwrap_or_default());
    let rest = match gap {
        VersionGap::RuntimeOlder => format!(
            " runs Raphie {}, older than this app ({client}). Some things may not work with {} until {name} is updated.",
            shown_version(version),
            bot.name,
        ),
        VersionGap::RuntimeNewer => format!(
            " runs Raphie {}, newer than this app ({client}). Update the desktop app to message {} again.",
            shown_version(version),
            bot.name,
        ),
    };
    let words = format!("{name}{rest}");
    let message = rune::rich(
        words,
        vec![Span::new(0, name.len()).weight(600.0).color(t.foreground)],
    )
    .font(font(12.5, 400.0).lh(18.0))
    .color(t.foreground)
    .grow(1.0)
    .min_w(0.0)
    .shrink();
    let mut alert = row()
        .key("rd-runtime-version-alert")
        .role("alert")
        .w_full()
        .mb(8.0)
        .pl(12.0)
        .pr(6.0)
        .py(8.0)
        .gap(8.0)
        .center_y()
        .radius(12.0)
        .fill(t.attention_soft)
        .border(1.0, t.attention.alpha(0.35))
        .shadow(6.0, 18.0, t.shadow[1].color)
        .child(
            icon(&icons::TRIANGLE_ALERT, 15.0)
                .color(t.attention)
                .a11y_hidden(),
        )
        .child(message);
    alert = match gap {
        // The composer is off until the app is updated: no closing this.
        VersionGap::RuntimeNewer => {
            let page = release_page(version);
            alert.child(
                button(
                    t,
                    Kind::Outline,
                    Size::Small,
                    None,
                    &format!("Download {}", shown_version(version)),
                )
                .key("rd-runtime-version-download")
                .on_press_tx(move |s: &mut Ui, tx: &mut Tx| s.open_link(&page, tx)),
            )
        }
        VersionGap::RuntimeOlder => alert.child(pressable(
            icon_button(t, &icons::X, 14.0, "Dismiss").key("rd-runtime-version-dismiss"),
            true,
            move |s: &mut Ui| {
                s.version_alerts_dismissed.insert(dismissed.clone());
            },
        )),
    };
    Some(alert)
}
