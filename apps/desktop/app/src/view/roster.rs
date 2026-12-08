//! The team down the left edge: requests that wait on the owner, one row
//! per bot with what it is doing, and the brand with where Raphie runs and
//! the settings gear.
//!
//! Mirrors `apps/web/src/domains/settings/presentation/bot-sidebar.tsx` and
//! the `.bot-roster` rules in `bot-workspace.css`.

use raphie_core::contracts::{BotProfile, SessionSummary};
use raphie_core::model::StreamStatus;
use rune::color::hex;
use rune::{Color, El, LiveRegion, ScrollSpec, TextCase, col, el, icon, row, text};

use super::Look;
use crate::avatar::{MARK_FACE, bot_avatar, sage_tone};
use crate::icons;
use crate::sections::Page;
use crate::state::Ui;
use crate::theme::{Theme, font};
use crate::widgets::{build_badge, build_badge_width, icon_button, one_line, pressable};

/// What a teammate is doing, from its conversations as last heard.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Presence {
    /// Its runtime does not answer, so what it last said is out of date.
    Offline,
    NeedsYou,
    NeedsSetup,
    Working,
    Replied(usize),
    Available,
}

impl Presence {
    pub fn label(self) -> String {
        match self {
            Presence::Offline => "Offline".into(),
            Presence::NeedsYou => "Needs you".into(),
            Presence::NeedsSetup => "Needs setup".into(),
            Presence::Working => "Working".into(),
            Presence::Replied(1) => "1 new message".into(),
            Presence::Replied(n) => format!("{n} new messages"),
            Presence::Available => "Available".into(),
        }
    }

    fn color(self, t: &Theme) -> Color {
        match self {
            Presence::NeedsYou | Presence::NeedsSetup => t.attention,
            Presence::Replied(_) => t.accent,
            _ => t.muted_foreground,
        }
    }

    fn dot(self, t: &Theme) -> Color {
        match self {
            Presence::NeedsYou => t.attention,
            Presence::NeedsSetup | Presence::Offline => t.muted_foreground,
            // The web's `--info` fallback, a calm blue.
            Presence::Working => hex("#4a6fa5").unwrap_or(t.accent),
            _ => t.accent,
        }
    }
}

/// A conversation that waits on the owner: an approval or a question.
pub fn needs_you(session: &SessionSummary) -> bool {
    session.waiting || session.asking
}

/// What waits on the owner from one teammate, for the roster: how many
/// questions and approvals, whether one is a question, what the newest is
/// about, and the conversation to open. That is the chat when its dock holds
/// them all (its own and its work items'); otherwise the newest conversation
/// it doesn't hold, such as a group's.
pub struct WaitingOnOwner<'a> {
    pub questions: u32,
    pub approvals: u32,
    pub title: &'a str,
    pub session: &'a SessionSummary,
    pub last_at: i64,
}

/// What waits on the owner in a teammate's `sessions`, if anything does.
/// A session that cannot count what waits counts as one.
pub fn waiting_on_owner<'a>(sessions: &[&'a SessionSummary]) -> Option<WaitingOnOwner<'a>> {
    let waiting: Vec<&SessionSummary> = sessions
        .iter()
        .copied()
        .filter(|session| needs_you(session))
        .collect();
    let latest = waiting
        .iter()
        .copied()
        .max_by_key(|session| session.last_at)?;
    Some(WaitingOnOwner {
        // A conversation that waits counts as at least one of its kind.
        questions: waiting
            .iter()
            .filter(|session| session.asking)
            .map(|session| session.questions.unwrap_or(1).max(1))
            .sum(),
        approvals: waiting
            .iter()
            .filter(|session| session.waiting)
            .map(|session| {
                let total = session.pending.unwrap_or(1);
                total.saturating_sub(session.questions.unwrap_or(0)).max(1)
            })
            .sum(),
        title: &latest.title,
        session: waiting
            .iter()
            .copied()
            .filter(|session| !session.chat && session.work.is_none())
            .max_by_key(|session| session.last_at)
            .or_else(|| sessions.iter().copied().find(|session| session.chat))
            .unwrap_or(latest),
        last_at: latest.last_at,
    })
}

/// The roster's line for what one teammate waits on the owner for.
/// Each kind is named; a mix is counted as things.
pub fn waiting_line(name: &str, questions: u32, approvals: u32) -> String {
    match (questions, approvals) {
        (0 | 1, 0) => format!("{name} has a question"),
        (n, 0) => format!("{name} has {n} questions"),
        (0, 1) => format!("{name} needs your OK"),
        (0, n) => format!("{name} needs {n} OKs"),
        (q, a) => format!("{name} needs you for {} things", q + a),
    }
}

pub fn presence(s: &Ui, bot_id: &str) -> Presence {
    if !s.model.reach.is_up() {
        return Presence::Offline;
    }
    let sessions = s.sessions_of(bot_id);
    // Known only once the bot's settings are here.
    let unready = s
        .model
        .settings
        .get(bot_id)
        .is_some_and(|settings| settings.models.is_empty());
    if sessions.iter().any(|session| needs_you(session)) {
        Presence::NeedsYou
    } else if unready {
        Presence::NeedsSetup
    } else if sessions.iter().any(|session| session.working) {
        Presence::Working
    } else {
        match sessions
            .iter()
            .filter(|session| s.unread_in(bot_id, session) > 0)
            .count()
        {
            0 => Presence::Available,
            n => Presence::Replied(n),
        }
    }
}

/// The section label above a group (the web's `.roster-label`).
fn label(t: &Theme, words: &str) -> El {
    text(words)
        .font(font(10.0, 400.0).tracking(1.0))
        .color(t.muted_foreground)
        // Drawn in capitals; screen readers hear the words as written.
        .text_case(TextCase::Uppercase)
}

pub fn roster(s: &Ui, look: &Look) -> El {
    let t = &look.theme;
    let width = s.visible_roster_width();
    let bots = &s.model.bots;
    let mut list = col().w_full().px(10.0).gap(2.0);
    for bot in bots {
        list = list.child(bot_row(s, bot, look));
    }
    list = list.child(add_row(t));
    // The team fills the roster and scrolls past it.
    let bots_list = col()
        .key("rd-bots")
        .role("navigation")
        .label("Your team")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(list);
    col()
        .key("rd-roster")
        .w(width)
        .h_full()
        .pb(14.0)
        .fill(t.sidebar)
        // Only a right edge: `[top, right, bottom, left]` widths.
        .border_sides([0.0, 1.0, 0.0, 0.0], t.border)
        // A band as tall as the header beside it, which holds the window's
        // own buttons and the build badge, and moves the window.
        .child(band(s, look, width))
        .children(requests(s, look))
        .child(row().w_full().px(20.0).pb(8.0).child(label(t, "Your team")))
        .child(bots_list)
        .child(footer(s, look))
}

/// How wide the roster is when it is folded to a rail of avatars: wider
/// than the web's 64, so the macOS window buttons (about 68 points in) sit
/// inside it rather than across its edge.
pub const RAIL: f32 = 84.0;

/// The roster folded to a rail: what waits on the owner, each teammate and
/// "Add a teammate" as avatars named on hover, then the brand mark and the
/// gear. The web's collapsed `.bot-roster`.
pub fn rail(s: &Ui, look: &Look) -> El {
    let t = &look.theme;
    let mut list = col().w_full().px(14.0).gap(2.0);
    for bot in &s.model.bots {
        list = list.child(rail_bot(s, bot, look));
    }
    list = list.child(rail_add(t));
    let bots_list = col()
        .key("rd-bots")
        .role("navigation")
        .label("Your team")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec {
            stick_bottom: false,
        })
        .child(list);
    let brand = sage_tone();
    col()
        .key("rd-rail")
        .w(RAIL)
        .h_full()
        .pb(14.0)
        .fill(t.sidebar)
        .border_sides([0.0, 1.0, 0.0, 0.0], t.border)
        // The window's buttons sit over this band and reach past the rail.
        .child(
            row()
                .w_full()
                .h(if look.lights > 0.0 { 44.0 } else { 14.0 })
                .window_drag(),
        )
        .children(rail_requests(s, look))
        .child(bots_list)
        .child(
            col()
                .key("rd-account")
                .w_full()
                .mt(12.0)
                .gap(10.0)
                .items_center()
                .child(bot_avatar(MARK_FACE, brand, MARK))
                .child(
                    icon_button(t, &icons::SETTINGS, GEAR, "Settings (⌘,)")
                        .key("rd-settings")
                        .on_press(|s: &mut Ui| s.open_settings(None)),
                ),
        )
}

/// What waits on the owner on the rail: each teammate's avatar on the
/// request's tint, the line on hover.
fn rail_requests(s: &Ui, look: &Look) -> Option<El> {
    let t = &look.theme;
    let mut waiting: Vec<(&BotProfile, WaitingOnOwner)> = s
        .model
        .bots
        .iter()
        .filter_map(|bot| Some((bot, waiting_on_owner(&s.sessions_of(&bot.id))?)))
        .collect();
    // Not while the runtime is out of reach: what it last said may be done.
    if waiting.is_empty() || !s.model.reach.is_up() {
        return None;
    }
    waiting.sort_by_key(|(_, waiting)| std::cmp::Reverse(waiting.last_at));
    let mut list = col()
        .key("rd-requests")
        .role("region")
        .label("Needs you")
        .w_full()
        .px(14.0)
        .pb(14.0)
        .gap(6.0);
    for (bot, waiting) in waiting.into_iter().take(3) {
        let headline = waiting_line(&bot.name, waiting.questions, waiting.approvals);
        let card = row()
            .key(format!("rd-request-{}", bot.id))
            .role("button")
            .label(format!("{headline}: {}", waiting.title))
            .help(headline)
            .w_full()
            .py(7.0)
            .center()
            .radius(10.0)
            .fill(t.attention_soft.mix(t.card, 0.45))
            .border(1.0, t.attention.mix(t.border, 0.65))
            .child(bot_avatar(&bot.id, look.tones.of(&bot.id), 30.0));
        let (bot_id, session_id) = (bot.id.clone(), waiting.session.id.clone());
        list = list.child(pressable(card, true, move |s: &mut Ui| {
            s.open_conversation(&bot_id, &session_id)
        }));
    }
    Some(list)
}

fn rail_bot(s: &Ui, bot: &BotProfile, look: &Look) -> El {
    let t = &look.theme;
    let selected = s.model.bot_id.as_deref() == Some(bot.id.as_str());
    let status = presence(s, &bot.id);
    let id = bot.id.clone();
    let row = row()
        .key(format!("rd-bot-{}", bot.id))
        .role("button")
        .label(format!("{}, {}", bot.name, status.label()))
        .help(format!("{} · {}", bot.name, status.label()))
        .w_full()
        .py(7.0)
        .center()
        .radius(9.0)
        .child(avatar_with_presence(bot, status, selected, look));
    let row = if selected {
        row.fill(t.hover)
    } else {
        row.hover(t.hover.alpha(0.55))
    };
    pressable(row, true, move |s: &mut Ui| s.choose_bot(&id))
}

fn rail_add(t: &Theme) -> El {
    let row = row()
        .key("rd-add-teammate")
        .role("button")
        .label("Add a teammate")
        .help("Add a teammate")
        .w_full()
        .py(7.0)
        .center()
        .radius(9.0)
        .hover(t.hover.alpha(0.55))
        .child(add_icon(t));
    pressable(row, true, |s: &mut Ui| s.open_settings(Some(Page::NewBot)))
}

/// A bot's avatar with its presence dot on the corner, ringed in the row's
/// colour.
fn avatar_with_presence(bot: &BotProfile, status: Presence, selected: bool, look: &Look) -> El {
    let t = &look.theme;
    row()
        .size(30.0, 30.0)
        .center()
        .child(bot_avatar(&bot.id, look.tones.of(&bot.id), 30.0))
        .child({
            let ring = if selected { t.hover } else { t.sidebar };
            let dot = row()
                .key(format!("rd-bot-{}-presence", bot.id))
                .size(10.0, 10.0)
                .center()
                .radius(5.0)
                .fill(status.dot(t))
                .border(2.0, ring)
                .absolute(21.0, 21.0)
                .a11y_hidden();
            // Offline is an empty ring, not a state (the web's
            // `.roster-presence.offline`).
            if status == Presence::Offline {
                dot.child(el().size(3.0, 3.0).radius(1.5).fill(ring))
            } else {
                dot
            }
        })
}

/// The plus in a muted circle, "Add a teammate"'s avatar.
fn add_icon(t: &Theme) -> El {
    row()
        .size(30.0, 30.0)
        .center()
        .radius(15.0)
        .fill(t.muted)
        .child(
            icon(&icons::PLUS, 15.0)
                .color(t.muted_foreground)
                .a11y_hidden(),
        )
}

/// What waits on the owner, one line per teammate, newest first.
fn requests(s: &Ui, look: &Look) -> Option<El> {
    let t = &look.theme;
    let mut waiting: Vec<(&BotProfile, WaitingOnOwner)> = s
        .model
        .bots
        .iter()
        .filter_map(|bot| Some((bot, waiting_on_owner(&s.sessions_of(&bot.id))?)))
        .collect();
    // Not while the runtime is out of reach: what it last said may be done.
    if waiting.is_empty() || !s.model.reach.is_up() {
        return None;
    }
    waiting.sort_by_key(|(_, waiting)| std::cmp::Reverse(waiting.last_at));
    let mut list = col()
        .key("rd-requests")
        .role("region")
        .label("Needs you")
        .w_full()
        .px(10.0)
        .pb(14.0)
        .gap(6.0);
    for (bot, waiting) in waiting.into_iter().take(3) {
        let session = waiting.session;
        let headline = waiting_line(&bot.name, waiting.questions, waiting.approvals);
        let card = row()
            .key(format!("rd-request-{}", bot.id))
            .role("button")
            .label(format!("{headline}: {}", waiting.title))
            .w_full()
            .px(10.0)
            .py(8.0)
            .gap(10.0)
            .center_y()
            .radius(10.0)
            .fill(t.attention_soft.mix(t.card, 0.45))
            .border(1.0, t.attention.mix(t.border, 0.65))
            .child(bot_avatar(&bot.id, look.tones.of(&bot.id), 22.0))
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .child(one_line(headline, font(12.0, 600.0), t.foreground))
                    .child(one_line(
                        waiting.title.to_owned(),
                        font(11.0, 400.0),
                        t.muted_foreground,
                    )),
            );
        let (bot_id, session_id) = (bot.id.clone(), session.id.clone());
        list = list.child(pressable(card, true, move |s: &mut Ui| {
            s.open_conversation(&bot_id, &session_id)
        }));
    }
    Some(list)
}

fn bot_row(s: &Ui, bot: &BotProfile, look: &Look) -> El {
    let t = &look.theme;
    let selected = s.model.bot_id.as_deref() == Some(bot.id.as_str());
    let status = presence(s, &bot.id);
    let id = bot.id.clone();
    let row = row()
        .key(format!("rd-bot-{}", bot.id))
        .role("button")
        .label(format!("{}, {}", bot.name, status.label()))
        .w_full()
        .px(10.0)
        .py(7.0)
        .gap(12.0)
        .center_y()
        .radius(9.0)
        .child(avatar_with_presence(bot, status, selected, look))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(one_line(bot.name.clone(), font(13.0, 550.0), t.foreground))
                .child(
                    one_line(status.label(), font(11.5, 400.0), status.color(t))
                        .key(format!("rd-bot-{}-status", bot.id)),
                ),
        );
    // Rows sit inside the sidebar's edges, rounded, in neutral greys: the
    // hover a wash, the selected row the full hover colour.
    let row = if selected {
        row.fill(t.hover)
    } else {
        row.hover(t.hover.alpha(0.55))
    };
    // `move` gives the closure its own copy of `id`, since it outlives this
    // function.
    pressable(row, true, move |s: &mut Ui| s.choose_bot(&id))
}

/// "Add a teammate", the last row of the team.
fn add_row(t: &Theme) -> El {
    let row = row()
        .key("rd-add-teammate")
        .role("button")
        .label("Add a teammate")
        .w_full()
        .px(10.0)
        .py(7.0)
        .gap(12.0)
        .center_y()
        .radius(9.0)
        .hover(t.hover.alpha(0.55))
        .child(add_icon(t))
        .child(one_line(
            "Add a teammate",
            font(13.0, 400.0),
            t.muted_foreground,
        ));
    pressable(row, true, |s: &mut Ui| s.open_settings(Some(Page::NewBot)))
}

/// A preview without Markdown markers, on one line (the web's `sessionPreview`).
pub fn plain(preview: &str) -> String {
    preview
        .replace(['*', '_', '`', '#'], "")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The brand, where Raphie runs, and the settings gear at the brand mark's
/// size. "Not answering" when the last check found Raphie down, and
/// "Reconnecting…" while the open conversation's stream is down.
fn footer(s: &Ui, look: &Look) -> El {
    let t = &look.theme;
    let answering = s.model.reach.is_up();
    let streaming = s
        .model
        .conversation
        .as_ref()
        .is_none_or(|c| c.stream != StreamStatus::Reconnecting);
    let online = answering && streaming;
    let origin = s.model.origin.as_ref();
    let place = match (s.model.runtime_name(), origin) {
        (Some(name), _) => name.to_owned(),
        (None, Some(origin)) if !origin.is_local() => origin.host(),
        _ => "This Mac".to_owned(),
    };
    let wordmark = font(13.0, 650.0).tracking(-0.1);
    let brand = sage_tone();
    row()
        .key("rd-account")
        .w_full()
        .mt(12.0)
        .pl(20.0)
        .pr(10.0)
        .gap(8.0)
        .center_y()
        .child(bot_avatar(MARK_FACE, brand, MARK))
        .child(text("raphie").font(wordmark).color(t.foreground))
        .child(
            row()
                .grow(1.0)
                .min_w(0.0)
                .ml(4.0)
                .gap(6.0)
                .center_y()
                .help(origin.map(ToString::to_string).unwrap_or_default())
                .child(
                    el().size(6.0, 6.0)
                        .radius(3.0)
                        .fill(if online { t.accent } else { t.attention })
                        .a11y_hidden(),
                )
                .child(
                    one_line(
                        if !answering {
                            "Not answering".to_owned()
                        } else if streaming {
                            place
                        } else {
                            "Reconnecting…".to_owned()
                        },
                        font(12.0, 400.0),
                        t.muted_foreground,
                    )
                    .key("rd-stream-status")
                    .shrink()
                    .live_region(LiveRegion::Polite),
                ),
        )
        .child(
            icon_button(t, &icons::SETTINGS, GEAR, "Settings (⌘,)")
                .key("rd-settings")
                .on_press(|s: &mut Ui| s.open_settings(None)),
        )
}

/// The top band: the window's buttons, then a dev or nightly build's badge,
/// which says its word only when the roster has room for it.
fn band(s: &Ui, look: &Look, width: f32) -> El {
    let t = &look.theme;
    let inset = if look.lights > 0.0 {
        look.lights + 12.0
    } else {
        20.0
    };
    let compact = inset + build_badge_width(s.flavor, s.release_channel) + 12.0 > width;
    row()
        .w_full()
        .h(if look.lights > 0.0 { 44.0 } else { 14.0 })
        .pl(inset)
        .center_y()
        .window_drag()
        // An `Option` is a list of none or one, which is what `children` takes.
        .children(build_badge(t, s.flavor, s.release_channel, compact))
}

/// The brand mark's box. Its blob fills about four fifths of it, so the
/// gear's glyph is drawn that size to look as large.
const MARK: f32 = 22.0;
const GEAR: f32 = 18.0;

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, last_at: i64, extra: serde_json::Value) -> SessionSummary {
        let mut value = serde_json::json!({
            "id": id, "title": id, "origin": "web", "lastAt": last_at, "working": false,
            "failed": false, "waiting": false, "preview": "", "turnCount": 1
        });
        for (key, field) in extra.as_object().expect("an object") {
            value[key] = field.clone();
        }
        serde_json::from_value(value).expect("a session summary")
    }

    #[test]
    fn a_teammate_waiting_in_several_sessions_is_one_line_that_opens_its_chat() {
        let chat = session("chat", 10, serde_json::json!({ "chat": true }));
        let asking = session(
            "work",
            30,
            serde_json::json!({ "asking": true, "pending": 2, "questions": 2, "work": "w-6" }),
        );
        // A runtime that cannot count, or counts none, still counts one.
        let approval = session(
            "other",
            20,
            serde_json::json!({ "waiting": true, "work": "w-7" }),
        );
        let empty = session(
            "empty",
            5,
            serde_json::json!({ "waiting": true, "pending": 0, "work": "w-8" }),
        );
        let waiting =
            waiting_on_owner(&[&chat, &asking, &approval, &empty]).expect("something waits");
        assert_eq!((waiting.questions, waiting.approvals), (2, 2));
        // All of it is the chat's or its work items': the chat's dock.
        assert_eq!(waiting.session.id, "chat");
        assert_eq!(waiting.title, "work");
        assert_eq!(waiting.last_at, 30);
        // A group's approval isn't in the chat's dock: the group opens.
        let group = session("group", 40, serde_json::json!({ "waiting": true }));
        let waiting = waiting_on_owner(&[&chat, &asking, &group]).expect("something waits");
        assert_eq!(waiting.session.id, "group");
        // Without a chat, the latest session that waits opens.
        let waiting = waiting_on_owner(&[&approval, &asking]).expect("something waits");
        assert_eq!(waiting.session.id, "work");
        assert!(waiting_on_owner(&[&chat]).is_none());

        assert_eq!(waiting_line("Raphie", 3, 0), "Raphie has 3 questions");
        assert_eq!(waiting_line("Raphie", 1, 0), "Raphie has a question");
        assert_eq!(waiting_line("Raphie", 0, 1), "Raphie needs your OK");
        assert_eq!(waiting_line("Raphie", 0, 2), "Raphie needs 2 OKs");
        assert_eq!(
            waiting_line("Raphie", 1, 2),
            "Raphie needs you for 3 things"
        );
    }
}
