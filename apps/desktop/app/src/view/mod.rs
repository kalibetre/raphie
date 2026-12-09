//! What the window shows, as a function of state: `view(&Ui) -> El`.
//!
//! Rune calls `view` after every change and diffs the result against the last
//! one, animating whatever moved. A view never changes state itself; buttons
//! carry closures (`on_press`, ...) that Rune runs *between* frames with
//! `&mut Ui`, after which it calls `view` again.
//!
//! The layout follows the web workspace region by region, one module each:
//!
//! ```text
//! ┌──────────────────┬───────────────────────────────┐
//! │ roster (bots)    │ header                        │
//! ├──────────────────┼───────────────────────────────┤
//! │ sessions (the    │ conversation  or  welcome     │
//! │ bot's list)      │ composer                      │
//! └──────────────────┴───────────────────────────────┘
//! ```
//!
//! Element keys made here start with `rd-`, because Rune keys the parts of
//! its own components (`label`, `value`, ...) in the same namespace.

mod add_teammate;
mod asks;
mod attachments;
mod cards;
mod compaction;
mod composer;
mod conversation;
mod dock;
mod handoffs;
mod header;
mod inbox;
mod model_picker;
mod onboarding;
mod permissions;
mod quote;
pub(crate) mod roster;
mod self_updates;
mod settings;
mod setup;
mod sign_in;
mod steps;
mod switcher;
mod ui_blocks;
mod versions;
mod viewer;
mod welcome;
mod work_tab;

use std::path::PathBuf;

use raphie_core::attachments::Upload;
use raphie_core::model::AuthState;
use raphie_core::settings::ThemeChoice;
use rune::{Cursor, Cx, Drag, El, LiveRegion, Phase, Tx, col, el, row, text};
use rune_kit::Kit;

use crate::avatar::Tones;
use crate::icons;
use crate::sections::Page;
use crate::state::{Screen, Ui};
use crate::theme::{Theme, font};
use crate::widgets::{icon_button, pressable};

/// What every region needs in order to draw: the colours, the kit components
/// styled with them, each bot's colour, and where the window's own buttons
/// sit. Built once per `view` call and passed down by reference.
pub struct Look {
    pub theme: Theme,
    pub kit: Kit,
    pub tones: Tones,
    /// How far the macOS traffic lights reach in from the left edge, in
    /// points; 0 in full screen, on other platforms and in headless runs.
    pub lights: f32,
    /// One column at a time, as on a phone (below `state::NARROW`).
    pub narrow: bool,
}

pub fn view(s: &Ui, cx: &mut Cx<Ui>) -> El {
    // The theme follows the OS: `system_dark` changes when the owner switches
    // appearance, and Rune re-runs the view and springs the colours across.
    // Settings → Appearance can pin it to light or dark instead.
    let dark = match s.theme {
        ThemeChoice::System => cx.system_dark(),
        ThemeChoice::Light => false,
        ThemeChoice::Dark => true,
    };
    let theme = Theme::new(dark);
    let look = Look {
        kit: theme.kit(),
        tones: Tones::assign(&s.model.bots),
        lights: cx.titlebar_inset(),
        narrow: s.narrow(),
        theme,
    };
    // Drop-down lists float over the page. A view that has one puts it in
    // `overlays`, and `rune_kit::root` draws them above everything else.
    // `&mut` lends the list to the views so they can add to it.
    let mut overlays: Vec<El> = Vec::new();
    let base = match &s.model.auth {
        // A runtime newer than this app: nothing else until it is updated.
        AuthState::SignedIn if versions::update_required(s) => versions::gate(s, &look),
        // With no bots at all, onboarding creates one, whatever was open.
        AuthState::SignedIn if s.empty_roster() => onboarding::onboarding(s, &look),
        AuthState::SignedIn => match &s.screen {
            // A fresh install starts with onboarding, in place of the workspace.
            Screen::Workspace if s.shows_onboarding() => onboarding::onboarding(s, &look),
            Screen::Workspace => workspace(s, &look, &mut overlays),
            // Adding a teammate takes the window, as onboarding does.
            Screen::Settings(Page::NewBot) => add_teammate::add_teammate(s, &look),
            Screen::Settings(page) => settings::settings(s, page, &look, &mut overlays),
        },
        _ => sign_in::sign_in(s, &look),
    };
    // An enlarged picture covers everything else, drop-down lists included.
    if let (AuthState::SignedIn, Some(shown)) = (&s.model.auth, &s.viewer)
        && let Some(viewer) = viewer::viewer(s, shown, &look)
    {
        overlays.push(viewer);
    }
    // Replies that arrive while another app is in front stay new until
    // this window is looked at again.
    rune_kit::root(base, overlays).on_window_focus(|s: &mut Ui, focused: bool, _: &mut Tx| {
        s.window_focused = focused;
        s.mark_read();
    })
}

fn workspace(s: &Ui, look: &Look, overlays: &mut Vec<El>) -> El {
    let t = &look.theme;
    // A narrow window shows one column, as a phone does: the roster is home,
    // and a conversation takes its place with a way back.
    if s.narrow() && s.narrow_home {
        return row()
            .key("rd-workspace")
            .w_full()
            .h_full()
            .fill(t.sidebar)
            .child(roster::roster(s, look, overlays))
            .on_layout(|s: &mut Ui, rect: [f32; 4]| {
                s.workspace_width = rect[2];
                s.workspace_height = rect[3];
            });
    }
    let mut main = col()
        .key("rd-main")
        .grow(1.0)
        .h_full()
        .min_w(0.0)
        .min_h(0.0)
        // Files dragged from Finder onto any part of the conversation are
        // attached to the next message.
        .on_drop_files(|s: &mut Ui, files: &[PathBuf], _: &mut Tx| {
            s.attach(files.iter().cloned().map(Upload::File).collect());
        })
        .on_drop_hover(|s: &mut Ui, over: bool, _: &mut Tx| s.drop_hover = over)
        .child(if s.inbox_open {
            inbox::header(s, look)
        } else {
            header::header(s, look, overlays)
        });
    if let Some(notice) = &s.model.notice {
        main = main.child(notice_banner(notice, t));
    }
    if s.inbox_open {
        // The inbox takes the conversation's place, composer included.
        main = main.child(inbox::page(s, look));
    } else {
        main = match &s.model.conversation {
            Some(conversation) => main.child(conversation::conversation(s, conversation, look)),
            // A bot without a model asks for one instead of offering an
            // empty chat, and has no composer until it can reply.
            None if s.needs_setup() => main.child(setup::setup(s, look)),
            None => main.child(welcome::welcome(s, look)),
        };
        if s.model.conversation.is_some() || !s.needs_setup() {
            main = main.child(composer::composer(s, look, overlays));
        }
    }

    let mut shell = row()
        .key("rd-workspace")
        .w_full()
        .h_full()
        .fill(t.background);
    let docked = s.roster_open && !s.narrow();
    if docked {
        shell = shell.child(roster::roster(s, look, overlays));
    } else if !s.narrow() {
        // Hidden, the roster folds to a rail of avatars.
        shell = shell.child(roster::rail(s, look));
    }
    shell = shell.child(main);
    // A handle on the roster's inner edge resizes it. It lies in the
    // overlay layer, so the conversation beside it cannot cover it.
    if s.workspace_width > 0.0 && docked {
        overlays.push(resize_handle(s.visible_roster_width(), t));
    }
    // The width bounds the roster's; the height, the bots' share of it.
    shell.on_layout(|s: &mut Ui, rect: [f32; 4]| {
        s.workspace_width = rect[2];
        s.workspace_height = rect[3];
    })
}

/// An 8-point strip over the roster's edge at `x` that resizes it while
/// dragged, as the web's `PanelResizeHandle` does: a 2-point accent line
/// shows along the edge while the pointer is over it.
fn resize_handle(x: f32, t: &Theme) -> El {
    el().key("rd-roster-resize")
        .label("Resize the bots column")
        .absolute(x - 4.0, 0.0)
        .w(8.0)
        .h_full()
        .cursor(Cursor::ResizeColumn)
        .center()
        .hover_group()
        .child(el().w(2.0).h_full().fill(t.accent).group_opacity(0.0, 1.0))
        .on_drag(|s: &mut Ui, drag: &mut Drag, _: &mut Tx| {
            // `data` keeps the width the drag started from.
            let start = match drag.phase {
                Phase::Down => {
                    drag.data = s.roster_width;
                    return;
                }
                _ => drag.data,
            };
            // A cancelled drag (Escape) puts the width back.
            let width = if drag.phase == Phase::Up && drag.cancelled() {
                start
            } else {
                start + drag.dx
            };
            s.resize_roster(width);
            if drag.phase == Phase::Up {
                s.save_layout();
            }
        })
}

/// A message for the owner (a stale approval, a failed send), styled like
/// the web's `.runtime-error` strip.
fn notice_banner(notice: &str, t: &Theme) -> El {
    row().w_full().px(28.0).pt(10.0).justify_center().child(
        row()
            .key("rd-notice")
            .max_w(780.0)
            .pl(12.0)
            .pr(4.0)
            .py(4.0)
            .gap(8.0)
            .center_y()
            .radius(8.0)
            .fill(t.attention_soft)
            // Screen readers announce the text when it appears.
            .live_region(LiveRegion::Polite)
            .child(
                text(notice.to_owned())
                    .font(font(13.0, 400.0))
                    .color(t.attention)
                    .wrap()
                    .shrink(),
            )
            .child(pressable(
                icon_button(t, &icons::X, 14.0, "Dismiss").key("rd-dismiss"),
                true,
                |s: &mut Ui| s.model.notice = None,
            )),
    )
}
