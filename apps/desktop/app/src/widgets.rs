//! The small controls every screen shares, drawn like the web workspace's
//! (its shadcn `Button` and `Input`, and a few classes from its CSS).
//!
//! The web's root font size is 14 px, so its Tailwind sizes (written in rem)
//! come out at 14/16 of their usual pixels: an `h-8` button is 28 pt tall,
//! `text-sm` is 12.25 pt. That is where the odd numbers below come from.
//!
//! Each is a plain function that returns an element. Rune elements are
//! builders: `row().h(32.0).fill(colour)` makes a new value at each step, so a
//! function can return a half-finished element and the caller can keep going
//! (`.key("rd-send")`, a press handler).

use raphie_core::flavor::Flavor;
use raphie_core::updates::ReleaseChannel;
use rune::{Align, Color, El, Icon, TextEdit, Tx, col, el, icon, row, text, text_input};

use crate::state::Ui;
use crate::theme::{Theme, font};

/// How a button is painted (the web's `variant`).
#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    /// Filled with the primary colour: the one main action.
    Primary,
    /// A bordered button on the page colour: the alternative.
    Outline,
    /// No fill until hovered: toolbar actions.
    Ghost,
    /// Filled with the error colour: an action that removes something.
    Destructive,
}

/// A button's height and padding (the web's `size`).
#[derive(Clone, Copy, PartialEq)]
pub enum Size {
    /// 21 pt: inside a card (`size="xs"`).
    Tiny,
    /// 28 pt: beside other controls (`size="sm"`).
    Small,
    /// 31.5 pt (the default).
    Regular,
    /// 38.5 pt: the sign-in form (`h-11`).
    Large,
}

/// A button with a label and an optional icon before it. It only looks like
/// a button until the caller gives it a handler with [`pressable`].
pub fn button(t: &Theme, kind: Kind, size: Size, glyph: Option<&'static Icon>, label: &str) -> El {
    let (height, pad, gap, radius) = match size {
        Size::Tiny => (21.0, 7.0, 3.5, 7.0),
        // A small button with an icon has a little less padding.
        Size::Small if glyph.is_some() => (28.0, 8.75, 5.25, 7.0),
        Size::Small => (28.0, 10.5, 5.25, 7.0),
        Size::Regular => (31.5, 14.0, 7.0, 7.0),
        Size::Large => (38.5, 14.0, 7.0, 10.5),
    };
    let ink = match kind {
        Kind::Primary => t.primary_foreground,
        Kind::Outline | Kind::Ghost => t.foreground,
        Kind::Destructive => Color::WHITE,
    };
    let mut e = row()
        .role("button")
        .label(label)
        .h(height)
        .px(pad)
        .gap(gap)
        .center()
        .radius(radius);
    e = paint(t, e, kind);
    // The tiny size uses Tailwind's `text-xs` and a smaller icon.
    let (style, glyph_size) = if size == Size::Tiny {
        (font(10.5, 500.0), 10.5)
    } else {
        (BUTTON_FONT, 14.0)
    };
    if let Some(glyph) = glyph {
        e = e.child(icon(glyph, glyph_size).color(ink).a11y_hidden());
    }
    e.child(text(label).font(style).color(ink).a11y_hidden())
}

/// Tailwind's `text-sm font-medium` at the web's root size.
const BUTTON_FONT: rune::TextStyle = rune::TextStyle::new(12.25, 500.0).lh(17.5);

/// A dialog's actions in a band along its bottom, as the web's
/// `DialogFooter` draws them: a top border, a muted fill and the buttons on
/// the right, the main one last. In a narrow window they stack full width
/// with the main one on top. `radius` rounds the band's bottom corners to
/// the surface it closes.
pub fn dialog_footer(t: &Theme, narrow: bool, radius: f32, actions: Vec<El>) -> El {
    let band = if narrow {
        col()
            .gap(8.0)
            .children(actions.into_iter().rev().map(|a| a.w_full()))
    } else {
        row().gap(8.0).justify_end().center_y().children(actions)
    };
    col()
        .key("dialog-footer")
        .w_full()
        .child(el().w_full().h(1.0).fill(t.border))
        .child(
            band.w_full()
                .px(16.0)
                .py(14.0)
                .fill(t.muted.alpha(0.5))
                .corners([0.0, 0.0, radius, radius]),
        )
}

/// A square button showing only an icon; `label` names it for screen readers
/// and is its tooltip.
pub fn icon_button(t: &Theme, glyph: &'static Icon, glyph_size: f32, label: &str) -> El {
    let e = row()
        .role("button")
        .label(label)
        .help(label)
        .size(28.0, 28.0)
        .center()
        .radius(7.0)
        .child(icon(glyph, glyph_size).color(t.foreground).a11y_hidden());
    paint(t, e, Kind::Ghost)
}

/// Whether the copy named `id` happened a moment ago, so its button shows a
/// check and "Copied" (the web's `CopyButton`).
pub fn just_copied(s: &Ui, id: &str) -> bool {
    s.copied.as_ref().is_some_and(|(copied, at)| {
        copied == id && crate::format::now_ms() - at < crate::state::COPIED_FOR_MS
    })
}

/// Makes `e` copy `text` when pressed and mark the copy `id` for a moment.
fn copies(e: El, id: String, text: String) -> El {
    e.on_press_tx(move |s: &mut Ui, tx: &mut Tx| {
        tx.copy(text.clone());
        s.copied = Some((id.clone(), crate::format::now_ms()));
        // Back to Copy once the moment has passed.
        tx.wake_after(std::time::Duration::from_millis(
            crate::state::COPIED_FOR_MS as u64 + 50,
        ));
    })
}

/// An outline button that says `label` and copies `text`; its key is `key`,
/// which also names the copy.
pub fn copy_button(s: &Ui, t: &Theme, size: Size, key: &str, label: &str, text: String) -> El {
    let copied = just_copied(s, key);
    let glyph: &'static Icon = if copied {
        &crate::icons::CHECK
    } else {
        &crate::icons::COPY
    };
    let e = button(
        t,
        Kind::Outline,
        size,
        Some(glyph),
        if copied { "Copied" } else { label },
    )
    .key(key);
    copies(e, key.to_owned(), text)
}

/// The colours a corner Copy button needs, held by value so a closure (a
/// code block's frame) can own them.
#[derive(Clone, Copy)]
pub struct CornerInk {
    fill: Color,
    ink: Color,
    hover: Color,
    ring: Color,
}

impl CornerInk {
    pub fn of(t: &Theme) -> CornerInk {
        CornerInk {
            fill: t.card,
            ink: t.muted_foreground,
            hover: t.hover,
            ring: t.accent,
        }
    }
}

/// The small Copy icon in a code block's top right corner (the web's
/// `.copyable-button`): 24 pt, a check once copied. `key` also names the copy.
pub fn copy_corner(ink: CornerInk, copied: bool, key: &str, text: String) -> El {
    let (label, glyph): (&str, &'static Icon) = if copied {
        ("Copied", &crate::icons::CHECK)
    } else {
        ("Copy", &crate::icons::COPY)
    };
    let e = row()
        .key(key)
        .role("button")
        .label(label)
        .help(label)
        .size(24.0, 24.0)
        .center()
        .radius(7.0)
        .fill(ink.fill)
        .hover(ink.hover)
        .focus_ring(2.0, 2.0, ink.ring)
        .child(icon(glyph, 12.0).color(ink.ink).a11y_hidden())
        .pin(None, Some(6.0), Some(6.0), None);
    copies(e, key.to_owned(), text)
}

/// The fill, border, hover and focus look of one button kind.
fn paint(t: &Theme, e: El, kind: Kind) -> El {
    let e = match kind {
        Kind::Primary => e
            .fill(t.primary)
            // `hover` and `press` draw a colour over the fill.
            .hover(t.background.alpha(0.1))
            .press(t.background.alpha(0.2)),
        Kind::Outline => e
            .fill(t.background)
            .border(1.0, outline_border(t))
            .hover(t.hover.alpha(0.6))
            .press(t.hover),
        Kind::Ghost => e.hover(t.hover).press(t.hover),
        Kind::Destructive => e
            // The web's `bg-destructive`, at 60% in dark mode.
            .fill(t.error.alpha(if t.dark { 0.6 } else { 1.0 }))
            .hover(t.background.alpha(0.1))
            .press(t.background.alpha(0.2)),
    };
    // The web's `:focus-visible`: a ring only when focus came from the keyboard.
    e.focus_ring(2.0, 2.0, t.accent)
}

fn outline_border(t: &Theme) -> Color {
    // The web gives dark-mode outline buttons a stronger edge, since the
    // border colour nearly matches the card there.
    if t.dark {
        t.foreground.alpha(0.2)
    } else {
        t.border
    }
}

/// Makes `e` do `action` when pressed, or look and act disabled.
///
/// `impl Fn(&mut Ui) + 'static` reads: any closure that takes the state by
/// mutable reference and borrows nothing short-lived (`'static`), because
/// Rune keeps it until the next frame and runs it then.
pub fn pressable(e: El, enabled: bool, action: impl Fn(&mut Ui) + 'static) -> El {
    if enabled {
        e.on_press(action)
    } else {
        // The web's `disabled:opacity-50`.
        e.disabled(true).layer_opacity(0.5)
    }
}

/// A quiet text button in the composer's toolbar that opens a list: a
/// glyph, a name and a chevron, with no fill until hovered (the web's
/// `.composer-model-trigger`), so the draft stays the loudest thing in the
/// composer. `label` is what a screen reader calls it; `open` says whether
/// its list shows; `attention` paints it all in amber (Full access).
///
/// It keeps its width; a caller whose name may be long adds `.max_w(..)`
/// and `.shrink()`, and the name is then cut with "…".
pub fn toolbar_chip(
    t: &Theme,
    key: &str,
    glyph: &'static Icon,
    label: String,
    name: impl Into<String>,
    open: bool,
    attention: bool,
) -> El {
    let (ink, quiet) = if attention {
        (t.attention, t.attention)
    } else {
        (t.foreground, t.muted_foreground)
    };
    row()
        .key(key.to_owned())
        .role("button")
        .label(label)
        .expanded(open)
        .min_h(28.0)
        .min_w(0.0)
        .px(8.0)
        .py(4.0)
        .gap(5.0)
        .center_y()
        .radius(8.0)
        .hover(t.hover)
        .press(t.hover)
        .focus_ring(1.0, 1.0, t.accent)
        .child(icon(glyph, 13.0).color(quiet).a11y_hidden())
        .child(one_line(name, font(12.5, 550.0), ink).shrink())
        .child(
            icon(&crate::icons::CHEVRON_DOWN, 12.0)
                .color(quiet)
                .a11y_hidden(),
        )
}

/// A small rounded count, like the web's `.reply-count`.
pub fn count_badge(t: &Theme, count: usize) -> El {
    row()
        .min_w(17.0)
        .px(5.0)
        .py(1.0)
        .center()
        .radius(9.0)
        .fill(t.accent_soft)
        .child(
            text(count.to_string())
                .font(font(10.0, 550.0))
                .color(t.accent),
        )
}

/// The pill beside the brand that says which build this is: "DEV" for the
/// dev build, "NIGHTLY" with a moon for a nightly release, none for stable.
/// `compact` draws only the badge's icon, for a brand with no room for the
/// word; a screen reader still hears which build it is.
pub fn build_badge(
    t: &Theme,
    flavor: Flavor,
    channel: ReleaseChannel,
    compact: bool,
) -> Option<El> {
    if flavor.is_dev() {
        Some(dev_badge(t, compact))
    } else if channel.is_nightly() {
        Some(nightly_badge(t, compact))
    } else {
        None
    }
}

/// How wide [`build_badge`] draws in full, or 0 when there is none.
pub fn build_badge_width(flavor: Flavor, channel: ReleaseChannel) -> f32 {
    let word = if flavor.is_dev() {
        "DEV"
    } else if channel.is_nightly() {
        "NIGHTLY"
    } else {
        return 0.0;
    };
    let (width, _) = rune::text::measure(word, &[], badge_font(), None);
    let moon = if flavor.is_dev() {
        0.0
    } else {
        BADGE_ICON + 3.0
    };
    BADGE_PAD * 2.0 + moon + width
}

const BADGE_PAD: f32 = 5.0;
const BADGE_ICON: f32 = 9.0;

fn badge_font() -> rune::TextStyle {
    font(9.0, 650.0).tracking(0.6)
}

/// "NIGHTLY" with a moon, in night-sky indigo; only the moon when compact.
pub fn nightly_badge(t: &Theme, compact: bool) -> El {
    let pill = row()
        .key("rd-nightly-badge")
        .px(BADGE_PAD)
        .py(1.0)
        .gap(3.0)
        .center()
        .radius(5.0)
        .fill(t.night_soft)
        .child(
            icon(&crate::icons::MOON, BADGE_ICON)
                .color(t.night)
                .a11y_hidden(),
        );
    if compact {
        pill.role("img").label("Nightly")
    } else {
        pill.child(text("NIGHTLY").font(badge_font()).color(t.night))
    }
}

/// "DEV" in amber, so the dev build is never taken for the release app; a
/// wrench when compact.
pub fn dev_badge(t: &Theme, compact: bool) -> El {
    let pill = row()
        .key("rd-dev-badge")
        .px(BADGE_PAD)
        .py(1.0)
        .center()
        .radius(5.0)
        .fill(t.attention_soft);
    if compact {
        pill.role("img").label("Dev build").child(
            icon(&crate::icons::WRENCH, BADGE_ICON)
                .color(t.attention)
                .a11y_hidden(),
        )
    } else {
        pill.child(text("DEV").font(badge_font()).color(t.attention))
    }
}

/// The green "connected" dot with its soft ring (`.status-dot`), amber when
/// `online` is false.
pub fn status_dot(t: &Theme, online: bool) -> El {
    let (dot, ring) = if online {
        (t.accent, t.accent_soft)
    } else {
        (t.attention, t.attention_soft)
    };
    el().size(7.0, 7.0)
        .radius(3.5)
        .fill(dot)
        .outline(3.0, 0.0, ring)
        .a11y_hidden()
}

/// An on/off switch, like the web's shadcn `Switch` (`h-5 w-9` at its 14 px
/// root). `label` names it for screen readers. Give it a handler with
/// [`pressable`].
pub fn switch(t: &Theme, on: bool, label: &str) -> El {
    let track = row()
        .role("switch")
        .label(label)
        .checked(on)
        .focusable(true)
        .size(31.5, 17.5)
        .padding(1.75)
        .center_y()
        .radius(8.75)
        .fill(if on { t.primary } else { t.border })
        .focus_ring(2.0, 2.0, t.accent);
    // The thumb sits at one end. It keeps its key, so Rune slides it across
    // when the switch flips instead of redrawing it at the other end.
    let track = if on { track.justify_end() } else { track };
    track.child(
        el().key(format!("{label}-thumb"))
            .size(14.0, 14.0)
            .radius(7.0)
            .fill(t.background)
            .a11y_hidden(),
    )
}

/// A check box with its caption, like the web form's native one.
pub fn checkbox(t: &Theme, checked: bool, label: &str) -> El {
    let mut box_ = row().size(14.0, 14.0).center().radius(3.5).a11y_hidden();
    box_ = if checked {
        box_.fill(t.primary)
            .child(icon(&crate::icons::CHECK, 10.0).color(t.primary_foreground))
    } else {
        box_.border(1.0, outline_border(t))
    };
    row()
        .role("checkbox")
        .label(label)
        .checked(checked)
        .focusable(true)
        .gap(8.0)
        .center_y()
        .radius(4.0)
        .focus_ring(2.0, 2.0, t.accent)
        .child(box_)
        .child(
            text(label)
                .font(font(12.5, 400.0))
                .color(t.foreground)
                .a11y_hidden(),
        )
}

/// What a [`text_field`] shows. A struct rather than five more arguments, so
/// the call site names each one. `<'a>` says the struct only borrows these
/// values, for as long as the borrow called `'a` lasts.
pub struct Field<'a> {
    pub key: &'a str,
    /// The field's name for screen readers.
    pub label: &'a str,
    pub placeholder: &'a str,
    /// The text and caret, read from `Ui`.
    pub edit: &'a TextEdit,
    pub disabled: bool,
    /// The settings forms' shorter field (the web's default `Input`);
    /// otherwise the sign-in form's taller one.
    pub compact: bool,
}

/// A one-line text field in a bordered box, like the sign-in form's inputs.
///
/// `access` tells Rune where the field's state lives so typing can change
/// it; `submit` runs on Return. Both may be closures that capture values
/// (the index of a row, say). `for<'a>` in `access`'s type says the
/// reference it returns lives exactly as long as the `Ui` it was given.
pub fn text_field(
    t: &Theme,
    field: Field,
    access: impl for<'a> Fn(&'a mut Ui) -> &'a mut TextEdit + 'static,
    submit: impl Fn(&mut Ui, &mut Tx) + 'static,
) -> El {
    let Field {
        key,
        label,
        placeholder,
        edit,
        disabled,
        compact,
    } = field;
    let (height, radius) = if compact { (31.5, 7.0) } else { (38.5, 10.5) };
    let input_key = format!("{key}-input");
    let mut input = text_input(edit, font(12.25, 400.0))
        .single_line()
        .key(input_key.clone())
        .label(label)
        .grow(1.0)
        .min_w(0.0)
        // Text longer than the box, a long placeholder above all, stops
        // inside its padding instead of running over what is beside it.
        .clip_rounded(0.0)
        .color(t.foreground)
        .placeholder(placeholder, t.muted_foreground)
        .caret(t.foreground, t.selection())
        .disabled(disabled);
    if !disabled {
        input = input.on_edit(access).on_submit(submit);
    }
    let focused = edit.focused && !disabled;
    let mut field = row()
        .key(key)
        .w_full()
        .h(height)
        .px(10.5)
        .center_y()
        .radius(radius)
        .fill(t.background.alpha(0.5))
        .border(1.0, if focused { t.accent } else { t.border })
        .child(input);
    if focused {
        // The web's focus ring: three soft points outside the border.
        field = field.outline(3.0, 0.0, t.accent.alpha(0.3));
    }
    if disabled {
        field.layer_opacity(0.5)
    } else {
        // A press on the box's padding focuses the text inside it.
        field.on_press_tx(move |_: &mut Ui, tx: &mut Tx| tx.focus(input_key.clone(), false))
    }
}

/// A caption over a control, like the web form's `<label>`.
pub fn labelled(t: &Theme, label: &str, control: El) -> El {
    col()
        .w_full()
        .gap(5.25)
        .child(text(label).font(BUTTON_FONT).color(t.foreground))
        .child(control)
}

/// One line of quiet text, cut with an ellipsis if it does not fit.
pub fn one_line(content: impl Into<String>, style: rune::TextStyle, color: Color) -> El {
    text(content).font(style).color(color).truncate()
}

/// Wrapped, centred text.
pub fn centered(content: impl Into<String>, style: rune::TextStyle, color: Color) -> El {
    text(content)
        .font(style)
        .color(color)
        .wrap()
        .align(Align::Center)
}
