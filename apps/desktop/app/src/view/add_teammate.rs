//! A new bot joins the team the way the first one did: the owner names it,
//! says what it will handle and picks its colour, then chooses how it works.
//! Once created it opens and asks for a way to think on its own screen.
//! Onboarding meets the first bot through the same two steps.
//!
//! Mirrors `apps/web/src/presentation/workspace/onboarding.tsx` (its `new`
//! mode) and `teammate-steps.tsx`, and the `.onboarding-field` rules in
//! `bot-workspace.css`.

use rune::color::hex;
use rune::{Color, El, Tx, col, el, icon, row, text};

use super::Look;
use super::onboarding::{card, flow, heading, lede};
use crate::avatar::{PALETTE_NAMES, bot_avatar, tone_of};
use crate::icons;
use crate::state::Ui;
use crate::theme::{Theme, font};
use crate::widgets::{Field, Kind, Size, button, icon_button, one_line, pressable, text_field};

const STEPS: [&str; 3] = ["Meet your new teammate", "How they work", "A way to think"];

/// What differs between meeting the first bot and a new one.
pub(super) struct MeetCopy<'a> {
    pub bot_id: &'a str,
    pub heading: &'static str,
    pub lede: &'static str,
    /// The prefix of the step's element keys.
    pub keys: &'static str,
    /// Where the teammate will run, when there is a choice.
    pub place: Option<El>,
}

/// "Nothing": the new teammate starts knowing nothing of the owner.
const KNOWS_NOTHING: &str = "Nothing";

/// The copy field's label.
const KNOWS_LABEL: &str = "Start with what another bot knows about you";

pub fn add_teammate(s: &Ui, look: &Look) -> El {
    let t = &look.theme;
    let close = pressable(
        icon_button(t, &icons::X, 16.0, "Close").key("rd-add-close"),
        true,
        |s: &mut Ui| s.cancel_new_bot(),
    );
    let (at, step) = if s.adding_work {
        let name = s.profile.name.text.trim().to_owned();
        let creating = s.model.creating_bot;
        let back = pressable(
            button(
                t,
                Kind::Ghost,
                Size::Regular,
                Some(&icons::ARROW_LEFT),
                "Back",
            )
            .key("rd-add-back"),
            !creating,
            |s: &mut Ui| s.adding_work = false,
        );
        let label = if creating {
            "Adding…".to_owned()
        } else {
            format!("Add {name}")
        };
        let create = pressable(
            button(t, Kind::Primary, Size::Large, None, &label).key("rd-add-create"),
            !creating,
            |s: &mut Ui| s.save_profile(),
        );
        let knows = knows(s, look);
        (1, work_step(s, look, "new-bot", knows, back, create))
    } else {
        let cancel = pressable(
            button(t, Kind::Ghost, Size::Regular, None, "Cancel").key("rd-add-cancel"),
            true,
            |s: &mut Ui| s.cancel_new_bot(),
        );
        let next = |s: &mut Ui| {
            if s.profile.name.text.trim().is_empty() {
                return;
            }
            s.adding_work = true;
            s.start_from_first_preset();
        };
        let copy = MeetCopy {
            bot_id: "new-bot",
            heading: "Meet your new teammate",
            lede: "Give them a name, a colour and something to look after.",
            keys: "rd-add",
            place: runs_on(s, look),
        };
        (0, meet_step(s, look, copy, cancel, next))
    };
    flow(s, look, &STEPS, at, Some(close), step)
}

/// The teammate, in the colour being chosen.
fn avatar(s: &Ui, bot_id: &str) -> El {
    let color = s
        .profile
        .color
        .clone()
        .unwrap_or_else(|| PALETTE_NAMES[1].1.to_owned());
    let tone =
        tone_of(&color).unwrap_or_else(|| tone_of(PALETTE_NAMES[1].1).expect("a valid colour"));
    bot_avatar(bot_id, tone, 64.0)
}

fn field_label(t: &Theme, words: &str) -> El {
    text(words.to_owned())
        .font(font(12.5, 400.0))
        .color(t.muted_foreground)
}

/// Meeting a teammate: a name, what it will handle and a colour, in the
/// profile draft. `left` is Back or Cancel; `next` moves on.
pub(super) fn meet_step(
    s: &Ui,
    look: &Look,
    copy: MeetCopy<'_>,
    left: El,
    next: impl Fn(&mut Ui) + Copy + 'static,
) -> El {
    let t = &look.theme;
    let named = !s.profile.name.text.trim().is_empty();
    let chosen = s.profile.color.clone().unwrap_or_default();
    let mut swatches = row().gap(8.0).flex_wrap().justify_center().mt(4.0).mb(6.0);
    for (name, color) in PALETTE_NAMES {
        let mut swatch = el()
            .key(format!("{}-color-{}", copy.keys, name.to_lowercase()))
            .role("radio")
            .label(name)
            .help(name)
            .size(26.0, 26.0)
            .radius(13.0)
            .fill(hex(color).unwrap_or(Color::WHITE))
            .focus_ring(2.0, 2.0, t.accent)
            .on_press(move |s: &mut Ui| s.profile.color = Some(color.to_owned()));
        if chosen.eq_ignore_ascii_case(color) {
            swatch = swatch.outline(2.0, 2.0, t.foreground);
        }
        swatches = swatches.child(swatch);
    }
    let name_key = format!("{}-name", copy.keys);
    let description_key = format!("{}-description", copy.keys);
    col()
        .items_center()
        .child(
            card()
                .child(avatar(s, copy.bot_id))
                .child(heading(t, copy.heading))
                .child(lede(t, copy.lede))
                .child(
                    col()
                        .w_full()
                        .mt(8.0)
                        .gap(6.0)
                        .child(field_label(t, "Name"))
                        .child(text_field(
                            t,
                            Field {
                                key: &name_key,
                                label: "Name",
                                placeholder: "Researcher",
                                edit: &s.profile.name,
                                disabled: false,
                                compact: false,
                            },
                            |s: &mut Ui| &mut s.profile.name,
                            move |s: &mut Ui, _: &mut Tx| next(s),
                        ))
                        .child(field_label(t, "What will they handle?").mt(8.0))
                        .child(text_field(
                            t,
                            Field {
                                key: &description_key,
                                label: "What will they handle?",
                                placeholder: "Reads up on things and writes them down",
                                edit: &s.profile.description,
                                disabled: false,
                                compact: false,
                            },
                            |s: &mut Ui| &mut s.profile.description,
                            move |s: &mut Ui, _: &mut Tx| next(s),
                        ))
                        .child(
                            text("Your other teammates read this to know when to hand work over.")
                                .font(font(12.0, 400.0))
                                .color(t.faint)
                                .wrap(),
                        ),
                )
                .child(swatches)
                .children(copy.place),
        )
        .child(actions(
            left,
            pressable(
                button(t, Kind::Primary, Size::Large, None, "Next")
                    .key(format!("{}-next", copy.keys)),
                named,
                next,
            ),
        ))
}

/// "Start with what another bot knows about you": the bot whose owner
/// profile a new teammate starts with, copied once, or nothing, as faces
/// to pick from like the colour swatches (the web's `.onboarding-knows`).
/// Shown only while other bots run where the new one will; the first one
/// is chosen until the owner picks another.
fn knows(s: &Ui, look: &Look) -> Option<El> {
    // Only a bot on the same runtime can lend what it knows.
    let bots = s.model.bots_of(&s.runs_on);
    if bots.is_empty() {
        return None;
    }
    let t = &look.theme;
    let disabled = s.model.creating_bot;
    // A blank face: the muted circle "Add bot" wears, with a cross.
    let nothing = row()
        .size(36.0, 36.0)
        .center()
        .radius(18.0)
        .fill(t.muted)
        .child(icon(&icons::X, 15.0).color(t.muted_foreground));
    let mut faces = row()
        .key("rd-teammate-owner-from")
        .role("radiogroup")
        .label(KNOWS_LABEL)
        .w_full()
        .flex_wrap()
        .gap(10.0)
        .child(knows_face(
            t,
            "rd-teammate-owner-from-none",
            KNOWS_NOTHING,
            nothing,
            s.profile.owner_from.is_none(),
            disabled,
            None,
        ));
    for bot in &bots {
        faces = faces.child(knows_face(
            t,
            &format!("rd-teammate-owner-from-{}", bot.id),
            &bot.name,
            bot_avatar(&bot.id, look.tones.of(&bot.id), 36.0),
            s.profile.owner_from.as_deref() == Some(bot.id.as_str()),
            disabled,
            Some(bot.id.clone()),
        ));
    }
    Some(
        col()
            .key("rd-teammate-owner-from-field")
            .w_full()
            .mt(8.0)
            .gap(6.0)
            .child(field_label(t, KNOWS_LABEL))
            .child(faces)
            .child(
                text("Your name, time zone and a few lines about you, copied once. Each bot keeps its own from then on.")
                    .font(font(12.0, 400.0))
                    .color(t.faint)
                    .wrap(),
            ),
    )
}

/// One choice of what a new teammate starts knowing: a face with its name
/// under it, ringed when chosen. `from` is the bot to copy from, or `None`
/// for nothing.
fn knows_face(
    t: &Theme,
    key: &str,
    name: &str,
    face: El,
    on: bool,
    disabled: bool,
    from: Option<String>,
) -> El {
    // A circle round the face, so the ring is round like a swatch's.
    let mut face = row()
        .size(36.0, 36.0)
        .center()
        .radius(18.0)
        .a11y_hidden()
        .child(face);
    if on {
        face = face.outline(2.0, 2.0, t.foreground);
    }
    let pick = col()
        .key(key.to_owned())
        .role("radio")
        .label(name.to_owned())
        .checked(on)
        .w(64.0)
        .py(4.0)
        .gap(6.0)
        .items_center()
        .radius(10.0)
        .focus_ring(2.0, 2.0, t.accent)
        .child(face)
        .child(one_line(
            name.to_owned(),
            font(12.0, if on { 600.0 } else { 400.0 }),
            if on { t.foreground } else { t.muted_foreground },
        ));
    pressable(pick, !disabled, move |s: &mut Ui| {
        s.profile.owner_from = from.clone();
    })
}

/// "Runs on": the runtime a new teammate is created on, shown only when
/// this app is paired with another. Starts as the open bot's runtime, as
/// the web's does. A segmented control for a few runtimes, pills past
/// three (the web's `.onboarding-runs-on`).
fn runs_on(s: &Ui, look: &Look) -> Option<El> {
    let choices = s.runtime_choices();
    if choices.len() < 2 {
        return None;
    }
    let t = &look.theme;
    let many = choices.len() > 3;
    let disabled = s.model.creating_bot;
    let mut group = row()
        .key("rd-add-runs-on")
        .role("radiogroup")
        .label("Runs on")
        .w_full();
    group = if many {
        group.flex_wrap().gap(6.0)
    } else {
        group.gap(2.0).padding(3.0).radius(10.0).fill(t.muted)
    };
    for (runtime, name) in choices {
        // A segment's share of the row follows its name's width (padding,
        // icon and gap, then roughly 7px a character), as the web's
        // `flex: 1 1 auto` does, so a long name takes the room short ones
        // leave instead of ending in an ellipsis beside empty space.
        let share = 39.0 + 7.0 * name.chars().count() as f32;
        let on = runtime == s.runs_on;
        let ink = match (many, on) {
            (true, true) => t.background,
            (_, true) => t.foreground,
            _ => t.muted_foreground,
        };
        let mut item = row()
            .key(format!(
                "rd-add-runs-on-{}",
                if runtime.is_empty() { "here" } else { &runtime }
            ))
            .role("radio")
            .label(name.clone())
            .checked(on)
            .min_w(0.0)
            .gap(6.0)
            .center()
            .focus_ring(2.0, 2.0, t.accent)
            .child(icon(&icons::SERVER, 13.0).color(ink).a11y_hidden())
            .child(one_line(name, font(12.5, if on { 500.0 } else { 400.0 }), ink).shrink());
        item = if many {
            item.px(12.0)
                .py(5.0)
                .radius(999.0)
                .border(1.0, if on { t.foreground } else { t.border })
                .fill(if on { t.foreground } else { t.card })
        } else {
            let item = item.grow(share).px(10.0).py(6.0).radius(8.0);
            if on {
                item.fill(t.background).shadow(1.0, 2.0, t.shadow[0].color)
            } else {
                item
            }
        };
        group = group.child(pressable(item, !disabled, move |s: &mut Ui| {
            s.choose_runs_on(runtime.clone());
        }));
    }
    Some(
        col()
            .key("rd-add-runs-on-field")
            .w_full()
            .mt(8.0)
            .gap(6.0)
            .child(field_label(t, "Runs on"))
            .child(group),
    )
}

/// How a teammate works: a built-in personality to start from, and for a
/// new one, what it knows of the owner (`knows`). `left` is Back and
/// `right` finishes the step.
pub(super) fn work_step(
    s: &Ui,
    look: &Look,
    bot_id: &str,
    knows: Option<El>,
    left: El,
    right: El,
) -> El {
    let t = &look.theme;
    let name = s.profile.name.text.trim().to_owned();
    let current = s.profile.personality.text.trim().to_owned();
    let mut presets = col()
        .key("rd-teammate-presets")
        .role("group")
        .label("Personality")
        .w_full()
        .gap(8.0)
        .mt(8.0);
    for preset in s.model.personality_presets.iter().flatten() {
        let on = preset.personality == current;
        let personality = preset.personality.clone();
        presets = presets.child(
            col()
                .key(format!("rd-teammate-preset-{}", preset.id))
                .role("radio")
                .label(preset.name.clone())
                .checked(on)
                .w_full()
                .gap(2.0)
                .px(14.0)
                .py(12.0)
                .radius(11.0)
                .fill(t.card)
                .border(
                    if on { 2.0 } else { 1.0 },
                    if on { t.foreground } else { t.border },
                )
                .hover(t.hover)
                .focus_ring(2.0, 2.0, t.accent)
                .child(
                    text(preset.name.clone())
                        .font(font(13.5, 600.0))
                        .color(t.foreground),
                )
                .child(
                    text(preset.summary.clone())
                        .font(font(12.5, 400.0))
                        .color(t.muted_foreground),
                )
                .on_press(move |s: &mut Ui| {
                    s.profile.personality = rune::TextEdit::new(personality.clone());
                }),
        );
    }
    let mut body = card()
        .child(avatar(s, bot_id))
        .child(heading(t, &format!("How should {name} work?")))
        .child(lede(
            t,
            "Pick a starting personality. You can put it in your own words later in Settings.",
        ))
        .child(presets);
    // Until the built-in personalities arrive, say so rather than show
    // nothing to pick from.
    if s.model.personality_presets.is_none() {
        body = body.child(
            text("Loading personalities…")
                .key("rd-teammate-presets-loading")
                .font(font(13.0, 400.0))
                .color(t.muted_foreground),
        );
    }
    body = body.children(knows);
    if let Some(error) = &s.model.profile_error {
        body = body.child(
            text(error.clone())
                .font(font(13.0, 400.0))
                .color(t.error)
                .wrap(),
        );
    }
    col().items_center().child(body).child(actions(left, right))
}

fn actions(left: El, right: El) -> El {
    row()
        .w_full()
        .max_w(440.0)
        .mt(8.0)
        .justify_between()
        .center_y()
        .child(left)
        .child(right)
}
