//! Settings → Profile: a bot's name, description, colour and personality,
//! with a save bar that appears once something changed.
//!
//! Mirrors `bot-profile-form.tsx`, `bot-profile-fields.tsx`,
//! `bot-color-picker.tsx`, `personality-presets.tsx`,
//! `built-in-instructions.tsx`,
//! `reply-style-fields.tsx`, `self-update-fields.tsx` and `save-bar.tsx`, and
//! the `.bot-editor-*`, `.bot-color-*`, `.personality-*`, `.reply-style-*`,
//! `.self-update*` and `.save-bar` rules in
//! `shared/styles/settings/`. The form's rules live in `crate::profile`.

use raphie_core::contracts::{
    BotProfile, ReplyFormatting, ReplyLength, ReplyStyle, ReplyWarmth, SelfUpdates,
};
use rune::color::hex;
use rune::{
    Color, Cursor, Drag, El, Key, KeyEvent, ScrollSpec, Tx, col, el, icon, row, text, text_input,
};
use rune_kit::Dialog;

use super::instructions::{Instructions, instructions_field};
use super::parts::{SaveBar, Scope, group, page, save_bar as save_bar_of, setting};
use crate::avatar::{PALETTE_NAMES, Tones, bot_avatar, tone_of};
use crate::icons;
use crate::sections::{BotSection, Page};
use crate::state::Ui;
use crate::theme::{Theme, font};
use crate::view::Look;
use crate::widgets::{Field, Kind, Size, button, pressable, switch, text_field};

pub fn profile(s: &Ui, bot_id: &str, look: &Look, overlays: &mut Vec<El>) -> El {
    let t = &look.theme;
    let lede = |name: &str| {
        format!("The identity, color and personality {name} brings to your conversations.")
    };
    // `let ... else` covers a bot that was deleted while Settings was open.
    let Some(bot) = s.model.bots.iter().find(|bot| bot.id == bot_id) else {
        let gone = section(
            t,
            "Bot",
            "This bot no longer exists.",
            col().key("rd-profile-gone"),
        );
        return page(
            "rd-page-profile",
            "Profile",
            &lede(bot_id),
            Scope::Bot {
                id: bot_id,
                name: bot_id,
            },
            vec![gone],
            look,
        );
    };
    let (identity, personality) = fields(s, &bot.id, look);
    let history = {
        let bot_id = bot.id.clone();
        pressable(
            button(t, Kind::Ghost, Size::Small, None, "View revision history ↗")
                .key("rd-profile-history"),
            true,
            move |s: &mut Ui| {
                s.open_settings(Some(Page::Bot {
                    bot_id: bot_id.clone(),
                    section: BotSection::History,
                }));
            },
        )
        .self_start()
    };
    let mut groups = vec![
        where_it_runs(s, &bot.id, t),
        identity,
        personality,
        own_instructions(s, t),
    ];
    groups.extend(built_in_instructions(s, t));
    groups.push(replies(s, t));
    groups.extend(self_updates(s, t));
    groups.push(history);
    // Any bot can be deleted, the last one too: onboarding then makes the
    // next.
    groups.push(delete_section(s, bot, t));
    delete_dialog(s, bot, look, overlays);
    page(
        "rd-page-profile",
        "Profile",
        &lede(&bot.name),
        Scope::Bot {
            id: &bot.id,
            name: &bot.name,
        },
        groups,
        look,
    )
}

/// Which runtime the bot runs on: its own page says so, since the roster
/// lists every runtime's bots without naming where they run (the web's
/// `bot-runtime.tsx`).
fn where_it_runs(s: &Ui, bot_id: &str, t: &Theme) -> El {
    let runtime = s.model.runtime_of(bot_id);
    let paired = s
        .model
        .paired_runtimes
        .iter()
        .flatten()
        .find(|paired| paired.id == runtime);
    let (name, description) = if runtime.is_empty() {
        (
            s.model.runtime_name().unwrap_or("This runtime").to_owned(),
            "The runtime this app signed in to.".to_owned(),
        )
    } else {
        match paired {
            Some(paired) => (
                paired.name.clone(),
                format!("A paired runtime, at {}.", paired.origin.host()),
            ),
            None => (
                "A paired runtime".to_owned(),
                "A paired runtime.".to_owned(),
            ),
        }
    };
    group(
        t,
        "Where it runs",
        "",
        vec![setting(t, None, &name, &description, None).key("rd-profile-runtime")],
    )
}

/// The two cards every profile has: Identity and Personality. `id` is the
/// bot's id, or [`NEW_BOT`] for one being created; it picks the face and
/// the colour Raphie would choose.
fn fields(s: &Ui, id: &str, look: &Look) -> (El, El) {
    let t = &look.theme;
    let saving = s.model.saving_profile || s.model.creating_bot;
    let identity = section(
        t,
        "Identity",
        "How this bot appears in your sidebar and conversations.",
        col()
            .w_full()
            .gap(10.0)
            .child(label(t, "Name"))
            .child(text_field(
                t,
                Field {
                    key: "rd-profile-name",
                    label: "Name",
                    placeholder: "Research assistant",
                    edit: &s.profile.name,
                    disabled: saving,
                    compact: true,
                },
                |s: &mut Ui| &mut s.profile.name,
                |s: &mut Ui, _: &mut Tx| s.save_profile(),
            ))
            .child(label(t, "Description"))
            .child(text_field(
                t,
                Field {
                    key: "rd-profile-description",
                    label: "Description",
                    placeholder: "What this bot helps you with",
                    edit: &s.profile.description,
                    disabled: saving,
                    compact: true,
                },
                |s: &mut Ui| &mut s.profile.description,
                |s: &mut Ui, _: &mut Tx| s.save_profile(),
            ))
            .child(color_picker(s, id, look)),
    );
    let personality = section(
        t,
        "Personality",
        "Tone, values and working style, shared across this bot’s conversations.",
        col()
            .w_full()
            .gap(10.0)
            .children(presets(s, t))
            .child(personality_editor(s, t))
            .child(
                text("Pick a starting point above, then make it yours. Models, connections and memory are configured separately.")
                    .font(font(11.0, 400.0))
                    .color(t.muted_foreground)
                    .wrap(),
            ),
    );
    (identity, personality)
}

/// The built-in personalities as cards, three to a row, above the editor:
/// picking one puts its text in the editor, to save as it is or edit first.
/// The card whose text is the editor's is marked. Nothing until they have
/// arrived. Mirrors `personality-presets.tsx` and `.personality-preset*`.
fn presets(s: &Ui, t: &Theme) -> Option<El> {
    let presets = s.model.personality_presets.as_ref()?;
    if presets.is_empty() {
        return None;
    }
    let saving = s.model.saving_profile || s.model.creating_bot;
    let current = s.profile.personality.text.trim();
    let mut grid = col()
        .key("rd-profile-presets")
        .role("group")
        .label("Start from")
        .w_full()
        .gap(8.0)
        .mb(2.0);
    for three in presets.chunks(3) {
        let mut line = row().w_full().gap(8.0);
        for preset in three {
            let on = preset.personality == current;
            let personality = preset.personality.clone();
            let card = col()
                .key(format!("rd-profile-preset-{}", preset.id))
                .role("button")
                .label(preset.name.clone())
                .checked(on)
                .focusable(!saving)
                // Three cards share a row equally.
                .grow(1.0)
                .min_w(0.0)
                .gap(2.0)
                .px(12.0)
                .py(10.0)
                .radius(8.0)
                .fill(t.card)
                // The web adds an inset ring to the accent border: drawn
                // inside, so the chosen card does not move.
                .border(
                    if on { 2.0 } else { 1.0 },
                    if on { t.accent } else { t.border },
                )
                .hover(t.muted)
                .cursor(Cursor::Pointer)
                .focus_ring(2.0, 2.0, t.accent)
                .child(
                    text(preset.name.clone())
                        .font(font(13.0, 600.0))
                        .color(t.foreground),
                )
                .child(
                    text(preset.summary.clone())
                        .font(font(11.5, 400.0).lh(16.7))
                        .color(t.muted_foreground)
                        .wrap(),
                );
            line = line.child(pressable(card, !saving, move |s: &mut Ui| {
                s.pick_preset(&personality)
            }));
        }
        for _ in three.len()..3 {
            // An empty partner keeps a short last row's cards as wide as
            // the ones above.
            line = line.child(el().grow(1.0).min_w(0.0).px(12.0));
        }
        grid = grid.child(line);
    }
    Some(grid)
}

/// "Instructions": how this bot works with its own tools and services.
fn own_instructions(s: &Ui, t: &Theme) -> El {
    instructions_field(
        t,
        Instructions {
            key: "rd-profile-instructions",
            title: "Instructions",
            note: "How this bot works: what you want it to do every time, and how to use its own tools and services. It follows them in every conversation, after Raphie’s built-in instructions, below. When you tell it “always”, “from now on” or to note something, it adds it here.",
            placeholder: "- Ask before booking anything before 10 AM.\n- Executor holds my calendar, mail, Jira and GitHub; look there first.\n- Fizzy is my task board: show it as a board, by column.",
            edit: &s.profile.instructions,
            busy: s.model.saving_profile || s.model.creating_bot,
            status: revision_label(s),
        },
        |s: &mut Ui| &mut s.profile.instructions,
    )
}

/// "Built-in instructions": Raphie's, as the backend's runtime ships
/// them, the same for each of its bots, read-only in the frame of the personality's editor. Left
/// out until they arrive, and for a runtime that sends none.
fn built_in_instructions(s: &Ui, t: &Theme) -> Option<El> {
    let shipped = s
        .model
        .built_in_instructions()
        .filter(|text| !text.is_empty())?;
    Some(section(
        t,
        "Built-in instructions",
        "How every bot works with the tools Raphie gives them all, such as UI blocks and questions. This bot follows these in every conversation, before its own instructions. They come with the Raphie it runs on and change as tools are added.",
        col()
            .key("rd-built-in-instructions")
            .w_full()
            .radius(8.0)
            .border(1.0, t.border)
            .border_layout()
            .clip_rounded(7.0)
            .child(
                row()
                    .w_full()
                    .px(14.0)
                    .py(11.0)
                    .justify_end()
                    .center_y()
                    .fill(t.muted)
                    .border_sides([0.0, 0.0, 1.0, 0.0], t.border)
                    .child(
                        text("Read-only · updated with each release")
                            .font(font(10.0, 400.0))
                            .color(t.muted_foreground),
                    ),
            )
            .child(
                // Scrolling once it is taller than the web's 360 px.
                col()
                    .key("rd-built-in-instructions-scroll")
                    .w_full()
                    .max_h(360.0)
                    .scroll(ScrollSpec {
                        stick_bottom: false,
                    })
                    .fill(t.card)
                    .child(
                        text(shipped.to_owned())
                            .key("rd-built-in-instructions-text")
                            .label("Raphie’s built-in instructions")
                            .font(font(13.0, 400.0).lh(22.0))
                            .color(t.muted_foreground)
                            .selectable(true)
                            .selection_color(t.selection())
                            .wrap_anywhere()
                            .padding(16.0),
                    ),
            ),
    ))
}

/// "Self-updates": what the bot may change by itself, as three switches.
/// Left out for a runtime too old to say. Mirrors `self-update-fields.tsx`
/// and the `.self-update*` rules.
fn self_updates(s: &Ui, t: &Theme) -> Option<El> {
    let value = s.profile.self_updates?;
    let saving = s.model.saving_profile || s.model.creating_bot;
    let line = |key: &'static str,
                title: &'static str,
                note: &'static str,
                on: bool,
                set: fn(&mut SelfUpdates, bool)| {
        row()
            .key(format!("rd-self-update-{key}"))
            .w_full()
            .py(12.0)
            .gap(16.0)
            .justify_between()
            .center_y()
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .gap(2.0)
                    .child(text(title).font(font(13.0, 500.0)).color(t.foreground))
                    .child(
                        text(note)
                            .font(font(11.5, 400.0))
                            .color(t.muted_foreground)
                            .wrap(),
                    ),
            )
            .child(pressable(
                switch(t, on, title).key(format!("rd-self-update-{key}-switch")),
                !saving,
                move |s: &mut Ui| {
                    if let Some(value) = s.profile.self_updates.as_mut() {
                        set(value, !on);
                        s.profile.message = None;
                    }
                },
            ))
    };
    let personality = line(
        "personality",
        "Update its personality",
        "When you ask for a different manner, or it learns what works for you. It also adds to its instructions when you say “always” or ask it to note something.",
        value.personality,
        |value, on| value.personality = on,
    );
    let owner = line(
        "owner",
        "Update “You”",
        "What it knows about you: your name, time zone and a few lines about you. Other bots keep their own.",
        value.owner,
        |value, on| value.owner = on,
    )
    .border_sides([1.0, 0.0, 0.0, 0.0], t.border);
    let skills = line(
        "skills",
        "Write its own skills",
        "When it notices a task you repeat, or works out how something of yours is done. It can improve your skills too.",
        value.skills,
        |value, on| value.skills = on,
    )
    .border_sides([1.0, 0.0, 0.0, 0.0], t.border);
    Some(section(
        t,
        "Self-updates",
        "Changes are saved right away and shown in the conversation, where you can undo them. Earlier ones are in revision history, the You page and Skills.",
        col()
            .key("rd-self-updates")
            .w_full()
            .child(personality)
            .child(owner)
            .child(skills),
    ))
}

/// A reply slider's stops, left to right, and how each sets the style.
type Stops = [(&'static str, fn(&mut ReplyStyle)); 3];

/// The Replies card: length, warmth and formatting as three-stop sliders
/// and emoji as a switch, beside a sample reply that follows them. Mirrors
/// `reply-style-fields.tsx`.
fn replies(s: &Ui, t: &Theme) -> El {
    let style = s.profile.reply_style;
    let saving = s.model.saving_profile || s.model.creating_bot;
    let length: Stops = [
        ("Short", |r| r.length = ReplyLength::Short),
        ("Balanced", |r| r.length = ReplyLength::Balanced),
        ("Detailed", |r| r.length = ReplyLength::Detailed),
    ];
    let warmth: Stops = [
        ("Plain", |r| r.warmth = ReplyWarmth::Plain),
        ("Default", |r| r.warmth = ReplyWarmth::Default),
        ("Warm", |r| r.warmth = ReplyWarmth::Warm),
    ];
    let formatting: Stops = [
        ("Prose", |r| r.formatting = ReplyFormatting::Prose),
        ("Default", |r| r.formatting = ReplyFormatting::Default),
        ("Lists & tables", |r| {
            r.formatting = ReplyFormatting::Structured
        }),
    ];
    let at = |stops: &Stops| {
        stops
            .iter()
            .position(|(_, set)| {
                let mut probe = style;
                set(&mut probe);
                probe == style
            })
            .unwrap_or(1)
    };
    let emoji = style.emoji;
    let controls = col()
        .grow(1.1)
        .min_w(0.0)
        .gap(14.0)
        .child(slider(t, "length", "Length", &length, at(&length), saving))
        .child(slider(t, "warmth", "Warmth", &warmth, at(&warmth), saving))
        .child(slider(
            t,
            "formatting",
            "Formatting",
            &formatting,
            at(&formatting),
            saving,
        ))
        .child(
            row()
                .w_full()
                .justify_between()
                .center_y()
                .child(text("Emoji").font(font(13.0, 500.0)).color(t.foreground))
                .child(pressable(
                    switch(t, emoji, "Emoji").key("rd-reply-emoji"),
                    !saving,
                    move |s: &mut Ui| {
                        s.profile.reply_style.emoji = !emoji;
                        s.profile.message = None;
                    },
                )),
        );
    section(
        t,
        "Replies",
        "How this bot writes back. Its personality can still ask for more.",
        row()
            .w_full()
            .gap(20.0)
            .child(controls)
            .child(sample(t, &style)),
    )
}

/// One reply setting as a slider with three stops: a track, the chosen
/// stop as a handle, and the two ends named beneath. The track is one
/// focusable control: a press or drag anywhere on it picks the nearest
/// stop, and the arrow keys (or Home and End) step between them.
fn slider(t: &Theme, key: &str, name: &str, stops: &Stops, at: usize, saving: bool) -> El {
    let small = |content: &str| {
        text(content.to_owned())
            .font(font(11.5, 400.0))
            .color(t.muted_foreground)
    };
    let mut track = row()
        .key(format!("rd-reply-{key}-track"))
        .role("slider")
        .label(name)
        .a11y_value(stops[at].0)
        .w_full()
        .h(20.0)
        .center_y()
        .px(2.0)
        .radius(10.0)
        .cursor(Cursor::Pointer)
        .focusable(!saving)
        .focus_ring(2.0, 2.0, t.accent);
    for (index, (label, _)) in stops.iter().enumerate() {
        if index > 0 {
            // The track between two stops: filled up to the chosen one.
            let filled = index <= at;
            let mut line = el()
                .grow(1.0)
                .h(4.0)
                .fill(if filled { t.accent } else { t.muted });
            if !filled {
                line = line.border(1.0, t.border);
            }
            track = track.child(line.a11y_hidden());
        }
        let mark = if index == at {
            el().key(format!("rd-reply-{key}-handle"))
                .size(16.0, 16.0)
                .radius(8.0)
                .fill(t.card)
                .border(2.0, t.accent)
        } else {
            el().size(6.0, 6.0)
                .radius(3.0)
                .fill(if index < at { t.accent } else { t.border })
        };
        track = track.child(
            row()
                .key(format!(
                    "rd-reply-{key}-{}",
                    label.to_lowercase().replace(' ', "-")
                ))
                .size(20.0, 20.0)
                .center()
                .child(mark)
                .a11y_hidden(),
        );
    }
    if saving {
        track = track.layer_opacity(0.5);
    } else {
        let stops = *stops;
        let choose = move |s: &mut Ui, index: usize| {
            let before = s.profile.reply_style;
            stops[index].1(&mut s.profile.reply_style);
            if s.profile.reply_style != before {
                s.profile.message = None;
            }
        };
        track = track
            // The stops' centres sit 12 points in from either end.
            .on_drag(move |s: &mut Ui, drag: &mut Drag, _: &mut Tx| {
                let span = (drag.w - 24.0).max(1.0);
                let index = (((drag.x - 12.0) / span) * 2.0).round().clamp(0.0, 2.0);
                choose(s, index as usize);
            })
            .on_key(move |s: &mut Ui, event: &KeyEvent, _: &mut Tx| {
                let index = match event.key {
                    Key::Left | Key::Down => at.saturating_sub(1),
                    Key::Right | Key::Up => (at + 1).min(2),
                    Key::Home => 0,
                    Key::End => 2,
                    _ => return false,
                };
                choose(s, index);
                true
            });
    }
    col()
        .w_full()
        .gap(4.0)
        .child(
            row()
                .w_full()
                .justify_between()
                .center_y()
                .child(
                    text(name.to_owned())
                        .font(font(13.0, 500.0))
                        .color(t.foreground),
                )
                .child(small(stops[at].0).key(format!("rd-reply-{key}-value"))),
        )
        .child(track)
        .child(
            row()
                .w_full()
                .justify_between()
                .child(small(stops[0].0))
                .child(small(stops[2].0)),
        )
}

/// The sample reply beside the sliders, as `reply-sample.ts` writes it.
fn sample(t: &Theme, style: &ReplyStyle) -> El {
    let line = |content: String, weight: f32| {
        text(content)
            .font(font(12.5, weight).lh(20.0))
            .color(t.foreground)
            .wrap()
    };
    let lead = match style.warmth {
        ReplyWarmth::Plain => "Wed 14:00, Bole clinic. It works.",
        ReplyWarmth::Default => "Wed 14:00 at Bole clinic works.",
        ReplyWarmth::Warm => "Good news: Wed 14:00 at Bole clinic works for Dr. Amare!",
    };
    let lead = if style.emoji {
        format!("{lead} 🦷")
    } else {
        lead.to_owned()
    };
    let context = match style.length {
        ReplyLength::Short => None,
        ReplyLength::Balanced => Some("Dr. Amare has a 30-minute slot."),
        ReplyLength::Detailed => Some(
            "Dr. Amare has a 30-minute slot. Tuesday was earlier but clashes with your 9:00 call, and he's away from Friday.",
        ),
    };
    let mut body = col()
        .key("rd-reply-sample")
        .role("figure")
        .label("Sample reply")
        .grow(1.0)
        .min_w(0.0)
        .gap(6.0)
        .padding(14.0)
        .radius(12.0)
        .fill(t.background)
        .border(1.0, t.border)
        .child(
            text("SAMPLE REPLY")
                .font(font(10.5, 500.0))
                .color(t.muted_foreground),
        )
        .child(line(lead, 600.0).key("rd-reply-sample-lead"));
    if let Some(context) = context {
        body = body.child(line(context.to_owned(), 400.0));
    }
    if style.formatting == ReplyFormatting::Structured {
        body = body.child(line("Before you go".to_owned(), 600.0));
    }
    if style.formatting == ReplyFormatting::Prose {
        body.child(line(
            "Bring last year's X-ray; parking is behind the building.".to_owned(),
            400.0,
        ))
    } else {
        ["Bring last year's X-ray", "Parking is behind the building"]
            .into_iter()
            .fold(body, |body, note| {
                body.child(line(format!("•  {note}"), 400.0))
            })
    }
}

/// "Delete bot", under the form: what it removes, and the button that asks
/// for confirmation.
fn delete_section(s: &Ui, bot: &BotProfile, t: &Theme) -> El {
    let busy = s.model.saving_profile || s.model.deleting_bot;
    // Unsaved edits, or a newer revision elsewhere, would make the
    // confirmation name a bot that is not the one on the host.
    let stale = s.profile.is_dirty() || s.profile.changed_elsewhere(bot);
    col()
        .key("rd-delete-bot")
        .w_full()
        .pt(24.0)
        .gap(10.5)
        .border_sides([1.0, 0.0, 0.0, 0.0], t.border)
        .child(
            text("Delete bot")
                .role("heading")
                .font(font(14.0, 500.0))
                .color(t.foreground),
        )
        .child(
            text("Permanently remove this bot and all its local data. Save or discard profile changes first.")
                .font(font(12.25, 400.0))
                .color(t.muted_foreground)
                .wrap(),
        )
        .child(
            pressable(
                button(t, Kind::Destructive, Size::Regular, None, "Delete bot…")
                    .key("rd-delete-bot-open"),
                !busy && !stale,
                |s: &mut Ui| s.ask_delete_bot(),
            )
            .self_start(),
        )
}

/// "Delete <name>?": says what is lost and takes the bot's name as
/// confirmation. A modal: Rune keeps focus inside it.
fn delete_dialog(s: &Ui, bot: &BotProfile, look: &Look, overlays: &mut Vec<El>) {
    let t = &look.theme;
    if !s.deleting_bot {
        return;
    }
    let busy = s.model.deleting_bot;
    let quiet = |content: &str| {
        text(content)
            .font(font(12.25, 400.0).lh(19.0))
            .color(t.muted_foreground)
            .wrap()
    };
    let mut body = col()
        .key("rd-delete-bot-form")
        .w_full()
        .px(16.0)
        .pb(16.0)
        .gap(14.0)
        // The kit's own description is one unwrapped line, so the long
        // warning sits here, where it wraps.
        .child(quiet(
            "This permanently removes its profile history, conversations, attachments, local memory, connections, scheduled jobs and workspace files. This cannot be undone.",
        ))
        .child(quiet(
            "External memory and messages stay in their services. Provider keys are not revoked. Backups are not erased.",
        ))
        .child(
            col()
                .w_full()
                .gap(7.0)
                .child(
                    text(format!("Type {} to confirm", bot.name))
                        .font(font(12.25, 400.0))
                        .color(t.foreground)
                        .wrap(),
                )
                .child(text_field(
                    t,
                    Field {
                        key: "rd-delete-bot-name",
                        label: "Bot name",
                        placeholder: "",
                        edit: &s.delete_confirmation,
                        disabled: busy,
                        compact: true,
                    },
                    |s: &mut Ui| &mut s.delete_confirmation,
                    |s: &mut Ui, _: &mut Tx| s.delete_bot(),
                )),
        );
    if let Some(error) = &s.model.delete_bot_error {
        body = body.child(
            text(error.clone())
                .key("rd-delete-bot-error")
                .role("alert")
                .font(font(12.25, 400.0))
                .color(t.error)
                .wrap(),
        );
    }
    body = body.child(
        row()
            .w_full()
            .gap(8.0)
            .justify_end()
            .center_y()
            .child(pressable(
                button(t, Kind::Outline, Size::Regular, None, "Cancel").key("rd-delete-bot-cancel"),
                !busy,
                |s: &mut Ui| s.close_delete_bot(),
            ))
            .child(pressable(
                button(
                    t,
                    Kind::Destructive,
                    Size::Regular,
                    None,
                    if busy {
                        "Deleting…"
                    } else {
                        "Permanently delete bot"
                    },
                )
                .key("rd-delete-bot-confirm"),
                // Only the bot's name, typed exactly, enables the button.
                !busy && s.delete_confirmed(),
                |s: &mut Ui| s.delete_bot(),
            )),
    );
    Dialog::new("rd-delete-bot-dialog", format!("Delete {}?", bot.name))
        .width(480.0)
        .fit()
        .open(true)
        .on_close(|s: &mut Ui| s.close_delete_bot())
        .child(body)
        .build(&look.kit, overlays);
}

/// A card with a heading and a line of explanation over its fields (the
/// web's `.bot-editor-section`).
pub(super) fn section(t: &Theme, title: &str, note: &str, body: El) -> El {
    col()
        .w_full()
        .padding(18.0)
        .radius(14.0)
        .fill(t.card)
        .border(1.0, t.border)
        .child(
            text(title)
                .role("heading")
                .font(font(13.0, 550.0))
                .color(t.foreground)
                .mb(8.0),
        )
        .child(
            text(note)
                .font(font(12.0, 400.0).lh(21.6))
                .color(t.muted_foreground)
                .wrap()
                .mb(20.0),
        )
        .child(body)
}

pub(super) fn label(t: &Theme, content: &str) -> El {
    text(content)
        .font(font(12.0, 560.0))
        .color(t.foreground)
        .mt(8.0)
}

/// The bot's face in the chosen colour, the palette to choose from, and a
/// field for any other colour.
fn color_picker(s: &Ui, id: &str, look: &Look) -> El {
    let t = &look.theme;
    let chosen = s.profile.color.as_deref();
    // What Raphie would pick if the owner chose nothing: the roster's
    // colours worked out as if this bot had no colour of its own.
    let automatic = {
        let mut others = s.model.bots.clone();
        match others.iter_mut().find(|other| other.id == id) {
            Some(this) => this.color = None,
            // A bot being created is not in the roster yet: stand in for it.
            None => others.push(BotProfile {
                instructions: String::new(),
                id: id.to_owned(),
                name: String::new(),
                description: String::new(),
                color: None,
                personality: String::new(),
                reply_style: Default::default(),
                self_updates: None,
                changed_by: None,
                revision: 0,
            }),
        }
        Tones::assign(&others).of(id)
    };
    let tone = chosen.and_then(tone_of).unwrap_or(automatic);
    let ring = |e: El, on: bool| {
        // The web marks the pressed choice with an outline 3 points out.
        if on {
            e.outline(2.0, 3.0, t.foreground)
        } else {
            e
        }
    };

    // The web draws no ring on its Automatic button; "Automatic color"
    // beside the face says it is chosen.
    let mut options = row().w_full().gap(8.0).flex_wrap().center_y().child(
        button(t, Kind::Outline, Size::Small, None, "Automatic")
            .key("rd-profile-color-automatic")
            .on_press(|s: &mut Ui| {
                s.profile.color = None;
                s.profile.message = None;
            }),
    );
    for (name, color) in PALETTE_NAMES {
        let on = chosen == Some(color);
        let mut swatch = row()
            .key(format!("rd-profile-color-{}", name.to_lowercase()))
            .role("button")
            .label(name)
            .help(name)
            .size(32.0, 32.0)
            .center()
            .radius(16.0)
            .fill(hex(color).unwrap_or(Color::WHITE))
            .border(1.0, hue("#27332933"))
            .focus_ring(2.0, 2.0, t.accent)
            .on_press(move |s: &mut Ui| {
                s.profile.color = Some(color.to_owned());
                s.profile.message = None;
            });
        if on {
            swatch = swatch.child(
                icon(&icons::CHECK, 16.0)
                    .color(hue("#273329"))
                    .a11y_hidden(),
            );
        }
        options = options.child(ring(swatch, on));
    }

    let custom = row()
        .gap(10.0)
        .center_y()
        .mt(20.0)
        .mb(12.0)
        .child(
            // A sample of the colour in use.
            row()
                .size(36.0, 32.0)
                .padding(2.0)
                .radius(6.0)
                .fill(t.card)
                .border(1.0, t.border)
                .border_layout()
                .child(el().w_full().h_full().radius(3.0).fill(tone.body)),
        )
        .child(row().w(120.0).child(text_field(
            t,
            Field {
                key: "rd-profile-custom-color",
                label: "Custom color",
                placeholder: "#b5c99b",
                edit: &s.profile.custom_color,
                disabled: s.model.saving_profile,
                compact: true,
            },
            |s: &mut Ui| &mut s.profile.custom_color,
            |s: &mut Ui, _: &mut Tx| use_custom(s),
        )))
        .child(pressable(
            button(t, Kind::Outline, Size::Small, None, "Use").key("rd-profile-custom-use"),
            true,
            use_custom,
        ))
        .child(
            text("Custom color")
                .font(font(12.0, 560.0))
                .color(t.foreground),
        );

    col()
        .w_full()
        .mt(12.0)
        .child(text("Bot color").font(font(12.0, 550.0)).color(t.foreground))
        .child(
            row()
                .gap(12.0)
                .center_y()
                .my(16.0)
                .child(bot_avatar(id, tone, 32.0))
                .child(
                    text(match chosen {
                        Some(color) => color.to_uppercase(),
                        None => "Automatic color".to_owned(),
                    })
                    .key("rd-profile-color-name")
                    .font(font(12.0, 400.0))
                    .color(t.muted_foreground),
                ),
        )
        .child(options)
        .child(custom)
        .child(
            text("Used for this bot’s avatar and settings. Automatic avoids colors already in use. A custom color is six hex digits, like #b5c99b.")
                .font(font(11.0, 400.0))
                .color(t.muted_foreground)
                .wrap(),
        )
}

/// Takes the typed custom colour, or says why not.
fn use_custom(s: &mut Ui) {
    if !s.profile.use_custom_color() {
        s.model.profile_error = Some("A custom color is six hex digits, like #b5c99b.".into());
    } else {
        s.model.profile_error = None;
    }
}

/// A fixed colour from the web's CSS (not a theme token).
fn hue(literal: &str) -> Color {
    hex(literal).unwrap_or(Color::BLACK)
}

/// "Revision 4", and who saved it when it was the bot: the heading of the
/// personality and instructions editors.
fn revision_label(s: &Ui) -> String {
    s.profile
        .saved
        .as_ref()
        .map_or(String::new(), |saved| match saved.changed_by.as_deref() {
            Some("bot") => format!("Revision {} · edited by {}", saved.revision, saved.name),
            _ => format!("Revision {}", saved.revision),
        })
}

/// The personality as the owner writes it: a bar with its revision over the editor.
fn personality_editor(s: &Ui, t: &Theme) -> El {
    let revision = revision_label(s);
    let mut editor = text_input(&s.profile.personality, font(13.0, 400.0).lh(22.0))
        .key("rd-profile-personality")
        .label("Personality")
        .w_full()
        .color(t.foreground)
        .caret(t.foreground, t.selection())
        .disabled(s.model.saving_profile);
    if !s.model.saving_profile {
        editor = editor
            .on_edit(|s: &mut Ui| &mut s.profile.personality)
            // In a document, Return starts a new line instead of submitting.
            .on_submit(|s: &mut Ui, _: &mut Tx| s.profile.personality.insert("\n"));
    }
    col()
        .w_full()
        .radius(8.0)
        .border(1.0, t.border)
        .border_layout()
        .clip_rounded(7.0)
        .child(
            row()
                .w_full()
                .px(14.0)
                .py(11.0)
                .gap(10.0)
                .justify_end()
                .center_y()
                .fill(t.muted)
                .border_sides([0.0, 0.0, 1.0, 0.0], t.border)
                .child(
                    text(revision)
                        .key("rd-profile-revision")
                        .font(font(10.0, 400.0))
                        .color(t.muted_foreground),
                ),
        )
        .child(
            col()
                .key("rd-profile-personality-box")
                .w_full()
                .min_h(270.0)
                .padding(16.0)
                .fill(t.card)
                .child(editor)
                // A press on the empty part of the box puts the caret in.
                .on_press_tx(|_: &mut Ui, tx: &mut Tx| tx.focus("rd-profile-personality", false)),
        )
}

/// The bar docked under the page while there is something to save or to
/// say. `None` on a clean page, so it stays quiet.
pub fn save_bar(s: &Ui, look: &Look) -> Option<El> {
    let t = &look.theme;
    let draft = &s.profile;
    if draft.creating {
        return Some(create_bar(s, t));
    }
    let saved = draft.saved.as_ref()?;
    let dirty = draft.is_dirty();
    let saving = s.model.saving_profile;
    let elsewhere = dirty
        && s.profile_bot()
            .is_some_and(|latest| draft.changed_elsewhere(latest));
    // The most useful problem first: a conflict, then what the host said,
    // then what is wrong with the form itself.
    let error: Option<String> = if elsewhere {
        Some("This bot changed elsewhere. Your draft is preserved. Copy any edits you want to keep, then Discard to load the latest revision.".into())
    } else if let Some(error) = &s.model.profile_error {
        Some(error.clone())
    } else if dirty {
        draft.blocker()
    } else {
        None
    };
    let visible = dirty || saving || draft.message.is_some() || error.is_some();
    if !visible {
        return None;
    }
    let status = match &draft.message {
        Some(message) if !dirty => message.clone(),
        _ if dirty => "Unsaved changes".to_owned(),
        _ => format!("Revision {} · Saved to this bot.", saved.revision),
    };
    let save_label = if saving { "Saving…" } else { "Save changes" };
    Some(save_bar_of(
        t,
        SaveBar {
            key: "rd-profile",
            error,
            status,
            save_label,
            can_save: s.can_save_profile(),
            can_discard: dirty && !saving,
            extra: None,
        },
        |s: &mut Ui| s.discard_profile(),
        |s: &mut Ui| s.save_profile(),
    ))
}

/// The bar under "Create a bot". It always shows: there is always a bot to
/// create or a way out.
fn create_bar(s: &Ui, t: &Theme) -> El {
    let draft = &s.profile;
    let dirty = draft.is_dirty();
    let creating = s.model.creating_bot;
    // What the host refused first, then what the form still needs. An
    // untouched form is not nagged about its empty name.
    let error = match &s.model.profile_error {
        Some(error) => Some(error.clone()),
        None if dirty => draft.blocker(),
        None => None,
    };
    let cancel = pressable(
        button(t, Kind::Ghost, Size::Regular, None, "Cancel").key("rd-profile-cancel"),
        !creating,
        |s: &mut Ui| s.cancel_new_bot(),
    );
    save_bar_of(
        t,
        SaveBar {
            key: "rd-profile",
            error,
            status: if dirty {
                "Unsaved changes".to_owned()
            } else {
                "Independent configuration. No settings are copied.".to_owned()
            },
            save_label: if creating {
                "Creating…"
            } else {
                "Create bot"
            },
            can_save: s.can_save_profile(),
            can_discard: dirty && !creating,
            extra: Some(cancel),
        },
        |s: &mut Ui| s.discard_profile(),
        |s: &mut Ui| s.save_profile(),
    )
}
