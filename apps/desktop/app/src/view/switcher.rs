//! In a narrow window, the header's way between bots: the open bot's name
//! opens a list of every bot, and a pill beside the bell shows which others
//! need the owner.
//!
//! Mirrors `apps/web/src/domains/settings/presentation/bot-switcher.tsx` and
//! the `.bot-switcher` and `.needs-you-pill` rules in `bot-workspace.css`.

use raphie_core::contracts::BotProfile;
use rune::{El, col, el, icon, row, text};
use rune_kit::{Placement, popover, scrim};

use super::Look;
use super::roster::{Presence, others_needing_you, presence, waiting_on_owner, waiting_reason};
use crate::avatar::bot_avatar;
use crate::icons;
use crate::sections::{BotSection, Page};
use crate::state::Ui;
use crate::theme::{Theme, font};
use crate::widgets::{one_line, pressable};

/// The element the list hangs from.
const TRIGGER: &str = "rd-switcher";

/// One bot in the list, with what it is doing or waits on the owner for.
struct Entry<'a> {
    bot: &'a BotProfile,
    status: Presence,
    line: String,
    /// The waiting conversation to open in place of its chat.
    waiting: Option<String>,
}

fn entries(s: &Ui) -> Vec<Entry<'_>> {
    s.model
        .bots
        .iter()
        .map(|bot| {
            let status = presence(s, &bot.id);
            let sessions = s.sessions_of(&bot.id);
            let waiting = (status == Presence::NeedsYou)
                .then(|| waiting_on_owner(&sessions))
                .flatten();
            let line = match &waiting {
                Some(waiting) => {
                    let reason = waiting_reason(waiting.questions, waiting.approvals);
                    let mut chars = reason.chars();
                    let first = chars.next().map(|c| c.to_uppercase().collect::<String>());
                    format!(
                        "{}{} · {}",
                        first.unwrap_or_default(),
                        chars.as_str(),
                        waiting.title
                    )
                }
                None => status.label(),
            };
            Entry {
                bot,
                status,
                line,
                waiting: waiting.map(|waiting| waiting.session.id.clone()),
            }
        })
        .collect()
}

/// The open bot's avatar and name, which open the list of bots.
pub fn trigger(s: &Ui, look: &Look) -> Option<El> {
    let t = &look.theme;
    let bot = s.model.selected_bot()?;
    let open = s.switcher_open;
    let mut button = row()
        .key(TRIGGER)
        .role("button")
        .label(format!("{}. Switch bot", bot.name))
        .h(32.0)
        .max_w(180.0)
        .pl(4.0)
        .pr(8.0)
        .gap(7.0)
        .center_y()
        .radius(8.0)
        .child(bot_avatar(&bot.id, look.tones.of(&bot.id), 22.0))
        .child(one_line(bot.name.clone(), font(14.0, 600.0), t.foreground).shrink())
        .child(
            icon(
                if open {
                    &icons::CHEVRON_UP
                } else {
                    &icons::CHEVRON_DOWN
                },
                14.0,
            )
            .color(t.muted_foreground)
            .a11y_hidden(),
        );
    button = if open {
        button.fill(t.hover)
    } else {
        button.hover(t.hover)
    };
    Some(pressable(button, true, |s: &mut Ui| {
        s.switcher_open = !s.switcher_open;
    }))
}

/// Which other bots need the owner: their avatars and how many, amber when
/// one waits on an answer. Nothing when none do.
pub fn pill(s: &Ui, look: &Look) -> Option<El> {
    let t = &look.theme;
    let statuses: Vec<(&str, Presence)> = s
        .model
        .bots
        .iter()
        .map(|bot| (bot.id.as_str(), presence(s, &bot.id)))
        .collect();
    let (others, attention) = others_needing_you(&statuses, s.model.bot_id.as_deref());
    if others.is_empty() {
        return None;
    }
    let label = match others.as_slice() {
        [one] => {
            let name = s
                .model
                .bots
                .iter()
                .find(|bot| bot.id == *one)
                .map_or("A bot", |bot| bot.name.as_str());
            format!("{name} needs you")
        }
        many => format!("{} bots need you", many.len()),
    };
    let (fill, ink) = if attention {
        (t.attention_soft, t.attention)
    } else {
        (t.accent_soft, t.accent)
    };
    let mut faces = row().a11y_hidden();
    for (i, id) in others.iter().take(3).enumerate() {
        let face = bot_avatar(id, look.tones.of(id), 20.0);
        // Each face tucks 7 points under the one before it.
        faces = faces.child(if i == 0 { face } else { face.ml(-7.0) });
    }
    let mut pill = row()
        .key("rd-needs-you")
        .role("button")
        .label(label.clone())
        .help(label)
        .h(28.0)
        .pl(4.0)
        .pr(10.0)
        .gap(6.0)
        .center_y()
        .radius(14.0)
        .fill(fill)
        .child(faces)
        .child(
            text(others.len().to_string())
                .font(font(12.0, 600.0))
                .color(ink)
                .a11y_hidden(),
        );
    if s.switcher_open {
        pill = pill.border(1.5, ink);
    }
    Some(pressable(pill, true, |s: &mut Ui| {
        s.switcher_open = !s.switcher_open;
    }))
}

/// The open list, added to `overlays` while it shows.
pub fn list(s: &Ui, look: &Look, overlays: &mut Vec<El>) {
    if !s.switcher_open || s.model.selected_bot().is_none() {
        return;
    }
    let t = &look.theme;
    let current = s.model.bot_id.as_deref();
    let all = entries(s);
    let statuses: Vec<(&str, Presence)> = all
        .iter()
        .map(|entry| (entry.bot.id.as_str(), entry.status))
        .collect();
    let (others, _) = others_needing_you(&statuses, current);
    let mut panel = col()
        .w(360.0_f32.min(s.workspace_width - 16.0))
        .padding(6.0);
    if !others.is_empty() {
        panel = panel.child(label(t, "NEEDS YOU"));
        for id in &others {
            if let Some(entry) = all.iter().find(|entry| entry.bot.id == *id) {
                panel = panel.child(item(entry, false, look));
            }
        }
        panel = panel.child(label(t, "BOTS"));
    }
    for entry in all
        .iter()
        .filter(|entry| !others.contains(&entry.bot.id.as_str()))
    {
        panel = panel.child(item(entry, Some(entry.bot.id.as_str()) == current, look));
    }
    panel = panel.child(footer(t));
    overlays.push(scrim("rd-switcher-scrim", |s: &mut Ui| {
        s.switcher_open = false;
    }));
    let surface = popover::raised(&look.kit, panel.key("rd-switcher-list"), 12.0)
        .fill(t.card)
        .border(1.0, t.border);
    overlays.push(popover::anchored(
        &look.kit,
        surface,
        TRIGGER,
        Placement::BottomStart,
        6.0,
    ));
}

fn label(t: &Theme, content: &str) -> El {
    row().px(10.0).pt(8.0).pb(4.0).child(
        text(content.to_owned())
            .font(font(10.5, 600.0))
            .color(t.muted_foreground),
    )
}

fn item(entry: &Entry, selected: bool, look: &Look) -> El {
    let t = &look.theme;
    let bot = entry.bot;
    let mut row = row()
        .key(format!("rd-switch-{}", bot.id))
        .role("button")
        .label(format!("{}, {}", bot.name, entry.line))
        .w_full()
        .min_h(48.0)
        .px(10.0)
        .py(7.0)
        .gap(10.0)
        .center_y()
        .radius(8.0)
        .child(bot_avatar(&bot.id, look.tones.of(&bot.id), 30.0))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(one_line(bot.name.clone(), font(13.5, 600.0), t.foreground))
                .child(one_line(
                    entry.line.clone(),
                    font(12.0, 400.0),
                    entry.status.color(t),
                )),
        );
    if selected {
        row = row
            .fill(t.hover)
            .child(icon(&icons::CHECK, 16.0).color(t.accent).a11y_hidden());
    } else {
        row = row.hover(t.hover);
        if matches!(entry.status, Presence::NeedsYou | Presence::Replied(_)) {
            row = row.child(
                el().size(8.0, 8.0)
                    .radius(4.0)
                    .fill(entry.status.dot(t))
                    .a11y_hidden(),
            );
        }
    }
    let id = bot.id.clone();
    let waiting = entry.waiting.clone();
    pressable(row, true, move |s: &mut Ui| {
        s.switcher_open = false;
        match &waiting {
            Some(session) => s.open_conversation(&id, session),
            None if s.model.bot_id.as_deref() != Some(id.as_str()) => s.choose_bot(&id),
            None => {}
        }
    })
}

fn footer(t: &Theme) -> El {
    let button = |key: &str, glyph: &'static rune::Icon, content: &str| {
        row()
            .key(key.to_owned())
            .role("button")
            .label(content.to_owned())
            .grow(1.0)
            .h(34.0)
            .gap(6.0)
            .center()
            .radius(8.0)
            .hover(t.hover)
            .child(icon(glyph, 14.0).color(t.muted_foreground).a11y_hidden())
            .child(
                text(content.to_owned())
                    .font(font(12.5, 400.0))
                    .color(t.muted_foreground),
            )
    };
    row()
        .w_full()
        .mt(4.0)
        .pt(4.0)
        .gap(4.0)
        .border_sides([1.0, 0.0, 0.0, 0.0], t.border)
        .child(pressable(
            button("rd-switcher-all", &icons::USERS, "All bots"),
            true,
            |s: &mut Ui| s.go_home(),
        ))
        .child(pressable(
            button("rd-switcher-settings", &icons::SETTINGS, "Bot settings"),
            true,
            |s: &mut Ui| {
                let Some(bot_id) = s.model.bot_id.clone() else {
                    return;
                };
                s.open_settings(Some(Page::Bot {
                    bot_id,
                    section: BotSection::Profile,
                }));
            },
        ))
}
