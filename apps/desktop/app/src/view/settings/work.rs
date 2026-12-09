//! Settings → Work: what a bot is keeping track of, as a list to triage,
//! and the dialog that opens or edits an item.
//!
//! Mirrors `work-settings.tsx` and `work-item-row.tsx`, and the `.work-*`
//! rules in `shared/styles/settings/automation.css`. The list's logic and
//! the dialog's state are in `crate::work`.

use raphie_core::contracts::{ScheduledJob, WorkActor, WorkItem, WorkLink, WorkStatus};
use raphie_core::engine::Command;
use raphie_core::handoffs::bot_label;
use rune::{Color, Cursor, El, Span, TextEdit, Tx, col, icon, row, text, text_input};

use crate::work::{linked_href, linked_state};
use rune_kit::Dialog;

use super::parts::{Scope, page, status};
use crate::format::{ago, clock, date_time, is_today, month_day, now_ms};
use crate::icons;
use crate::sections::BotSection;
use crate::state::Ui;
use crate::theme::{Theme, font};
use crate::view::Look;
use crate::view::handoffs::markdown;
use crate::widgets::{
    Field, Kind, Size, button, dialog_footer, icon_button, one_line, pressable, text_field,
};
use crate::work::{CLAMP_HEIGHT, WorkSource, WorkView, group_open, summary};

pub fn work(s: &Ui, bot_id: &str, look: &Look, overlays: &mut Vec<El>) -> El {
    let t = &look.theme;
    let name = s
        .model
        .bots
        .iter()
        .find(|bot| bot.id == bot_id)
        .map_or(bot_id, |bot| bot.name.as_str());
    let body = match s.model.work.get(bot_id) {
        Some(lists) => {
            let jobs = s.model.jobs.get(bot_id).map_or(&[][..], Vec::as_slice);
            list(s, &lists.open, &lists.closed, jobs, name, look)
        }
        None => vec![loading(s, bot_id, t)],
    };
    dialog(s, name, look, overlays);
    page(
        "rd-page-work",
        "Work",
        &BotSection::Work.lede(name),
        Scope::Bot { id: bot_id, name },
        body,
        look,
    )
}

/// The items are on their way, or could not be fetched.
fn loading(s: &Ui, bot_id: &str, t: &Theme) -> El {
    let failed = s
        .model
        .work_error
        .as_ref()
        .is_some_and(|(bot, _)| bot == bot_id);
    if !failed {
        return status(t, "Work", "Loading work…", None);
    }
    let bot_id = bot_id.to_owned();
    status(
        t,
        "Work",
        "Could not load work items.",
        Some(pressable(
            button(t, Kind::Outline, Size::Regular, None, "Retry").key("rd-work-retry"),
            true,
            move |s: &mut Ui| {
                s.model.work_error = None;
                s.command(Command::LoadWork {
                    bot_id: bot_id.clone(),
                });
            },
        )),
    )
}

fn error_line(t: &Theme, error: &str) -> El {
    text(error.to_owned())
        .role("alert")
        .font(font(12.5, 500.0))
        .color(t.error)
        .wrap()
}

/// Quiet wrapped text, the web's `.automation-note`.
fn note(t: &Theme, content: impl Into<String>) -> El {
    text(content)
        .font(font(12.0, 400.0).lh(19.2))
        .color(t.muted_foreground)
        .wrap()
}

/// The web's `.work-empty`.
fn empty(t: &Theme, key: &str, content: String) -> El {
    text(content)
        .key(key.to_owned())
        .font(font(13.0, 400.0).lh(20.8))
        .color(t.muted_foreground)
        .wrap()
}

/// What a row needs besides its item.
struct Ctx<'a> {
    ui: &'a Ui,
    bot: &'a str,
    busy: bool,
    view: &'a WorkView,
    focus: Option<&'a str>,
    jobs: &'a [ScheduledJob],
    now: i64,
}

/// The toolbar, the filters, then items grouped by where they stand.
fn list(
    s: &Ui,
    open: &[WorkItem],
    closed: &[WorkItem],
    jobs: &[ScheduledJob],
    bot: &str,
    look: &Look,
) -> Vec<El> {
    let t = &look.theme;
    let view = &s.work_view;
    let cx = Ctx {
        ui: s,
        bot,
        busy: s.model.changing_work || s.model.changing_job,
        view,
        focus: s.work_focus.as_deref(),
        jobs,
        now: now_ms(),
    };
    let add = pressable(
        button(
            t,
            Kind::Primary,
            Size::Small,
            Some(&icons::PLUS),
            "New item",
        )
        .key("rd-work-new"),
        true,
        |s: &mut Ui| s.open_work_form(None),
    );
    let placeholder = format!("Search {} items…", open.len() + closed.len());
    let search = text_field(
        t,
        Field {
            key: "rd-work-search",
            label: "Search work",
            placeholder: &placeholder,
            edit: &view.query,
            disabled: false,
            compact: true,
        },
        |s: &mut Ui| &mut s.work_view.query,
        |_: &mut Ui, _: &mut Tx| {},
    );
    let toolbar = row()
        .w_full()
        .gap(8.0)
        .center_y()
        .child(row().grow(1.0).min_w(0.0).child(search))
        .child(add);
    let mut filters = row().key("rd-work-filters").w_full().gap(6.0).flex_wrap();
    for (source, label, slug) in [
        (None, "All", "all"),
        (Some(WorkSource::Chat), "From chat", "chat"),
        (Some(WorkSource::Job), "Jobs", "jobs"),
        (Some(WorkSource::Handoff), "Handoffs", "handoffs"),
    ] {
        let count = open
            .iter()
            .filter(|item| source.is_none_or(|source| WorkSource::of(item) == source))
            .count();
        filters = filters.child(filter(t, slug, label, count, view.source == source, source));
    }
    let mut body = vec![col().w_full().gap(10.0).child(toolbar).child(filters)];
    // Above the list, so a failed change shows where it was made. While the
    // dialog is open it shows the error itself.
    let error = s
        .model
        .work_change_error
        .as_ref()
        .or(s.model.job_error.as_ref());
    if let (false, Some(error)) = (s.work_form.open, error) {
        body.push(error_line(t, error).key("rd-work-error"));
    }

    let shown_open: Vec<&WorkItem> = open.iter().filter(|item| view.shows(item)).collect();
    let shown_closed: Vec<&WorkItem> = closed.iter().filter(|item| view.shows(item)).collect();
    let narrowed = view.narrowed();
    if open.is_empty() && !narrowed {
        body.push(empty(
            t,
            "rd-work-empty",
            format!(
                "Nothing open. {bot} opens an item when something you ask for will take longer than one reply. Ask {bot} about any item in the chat, or change one here."
            ),
        ));
    } else if narrowed && shown_open.is_empty() && shown_closed.is_empty() {
        let query = view.query.text.trim();
        let what = if query.is_empty() {
            String::new()
        } else {
            format!(" “{query}”")
        };
        body.push(empty(t, "rd-work-empty", format!("Nothing matches{what}.")));
    }
    let groups = group_open(shown_open);
    for (slug, title, items) in [
        ("working", "Working now", &groups.working),
        ("waiting", "Waiting", &groups.waiting),
        ("open", "Open", &groups.active),
    ] {
        if !items.is_empty() {
            body.push(section(t, slug, title, items, &cx, look));
        }
    }
    if !groups.parked.is_empty() {
        body.push(folded(
            t,
            "parked",
            "Parked",
            &groups.parked,
            view.show_parked,
            None,
            &cx,
            look,
            |s: &mut Ui| s.work_view.show_parked = !s.work_view.show_parked,
        ));
    }
    if !shown_closed.is_empty() {
        body.push(folded(
            t,
            "done",
            "Done",
            &shown_closed,
            view.show_closed,
            Some(view.closed_shown),
            &cx,
            look,
            |s: &mut Ui| s.work_view.show_closed = !s.work_view.show_closed,
        ));
    }
    body
}

/// One of "All", "From chat", "Jobs" and "Handoffs", with its open count.
fn filter(
    t: &Theme,
    slug: &str,
    label: &str,
    count: usize,
    on: bool,
    source: Option<WorkSource>,
) -> El {
    let (fill, ink, edge) = if on {
        (t.primary, t.primary_foreground, t.primary)
    } else {
        (t.card, t.muted_foreground, t.border)
    };
    let chip = row()
        .key(format!("rd-work-filter-{slug}"))
        .role("button")
        .label(format!("{label} {count}"))
        .checked(on)
        .h(26.0)
        .px(10.0)
        .gap(5.0)
        .center_y()
        .radius(13.0)
        .fill(fill)
        .border(1.0, edge)
        .hover(if on { t.primary } else { t.hover })
        .focus_ring(2.0, 2.0, t.accent)
        .child(
            text(label.to_owned())
                .font(font(12.0, 550.0))
                .color(ink)
                .a11y_hidden(),
        )
        .child(
            text(count.to_string())
                .font(font(12.0, 450.0))
                .color(ink.alpha(0.75))
                .a11y_hidden(),
        );
    pressable(chip, true, move |s: &mut Ui| s.work_view.source = source)
}

/// A group's small uppercase title and count.
fn section_title(t: &Theme, title: &str, count: usize) -> El {
    row()
        .gap(6.0)
        .center_y()
        .min_w(0.0)
        .child(
            text(title.to_uppercase())
                .font(font(11.0, 650.0))
                .color(t.muted_foreground),
        )
        .child(
            text(count.to_string())
                .font(font(11.0, 500.0))
                .color(t.muted_foreground),
        )
}

fn section(t: &Theme, slug: &str, title: &str, items: &[&WorkItem], cx: &Ctx, look: &Look) -> El {
    col()
        .key(format!("rd-work-section-{slug}"))
        .w_full()
        .gap(8.0)
        .child(section_title(t, title, items.len()).px(2.0))
        .child(card(
            t,
            items.iter().map(|item| item_row(item, cx, look)).collect(),
        ))
}

/// A group that stays folded until opened ("Parked", "Done"), showing
/// what is in it while folded, and up to `limit` items open.
#[allow(clippy::too_many_arguments)]
fn folded(
    t: &Theme,
    slug: &str,
    title: &str,
    items: &[&WorkItem],
    shown: bool,
    limit: Option<usize>,
    cx: &Ctx,
    look: &Look,
    toggle: fn(&mut Ui),
) -> El {
    // A search or filter shows what it found in every group, so the group
    // can't be folded meanwhile.
    let forced = cx.view.narrowed();
    let shown = shown || forced;
    let chevron = if shown {
        &icons::CHEVRON_DOWN
    } else {
        &icons::CHEVRON_RIGHT
    };
    let mut head = row()
        .key(format!("rd-work-{slug}-toggle"))
        .role("button")
        .label(format!("{title} {}", items.len()))
        .expanded(shown)
        .w_full()
        .min_w(0.0)
        .px(2.0)
        .gap(6.0)
        .center_y()
        .focus_ring(2.0, 2.0, t.accent)
        .child(icon(chevron, 14.0).color(t.muted_foreground).a11y_hidden())
        .child(section_title(t, title, items.len()));
    if !shown {
        let peek = items
            .iter()
            .take(3)
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        head = head.child(one_line(peek, font(11.0, 500.0), t.muted_foreground).shrink());
    }
    let mut group = col()
        .key(format!("rd-work-section-{slug}"))
        .w_full()
        .gap(8.0)
        .child(if forced {
            section_title(t, title, items.len()).px(2.0)
        } else {
            pressable(head, true, toggle)
        });
    if shown {
        let limit = limit.unwrap_or(items.len());
        let mut rows: Vec<El> = items
            .iter()
            .take(limit)
            .map(|item| item_row(item, cx, look))
            .collect();
        if items.len() > limit {
            let more = (items.len() - limit).min(crate::work::CLOSED_PAGE);
            rows.push(pressable(
                row()
                    .key("rd-work-more")
                    .role("button")
                    .label(format!("Show {more} more"))
                    .w_full()
                    .px(14.0)
                    .py(10.0)
                    .hover(t.muted)
                    .child(
                        text(format!("Show {more} more"))
                            .font(font(12.0, 550.0))
                            .color(t.muted_foreground)
                            .a11y_hidden(),
                    ),
                true,
                |s: &mut Ui| s.work_view.closed_shown += crate::work::CLOSED_PAGE,
            ));
        }
        group = group.child(card(t, rows));
    }
    group
}

/// The web's `.work-list`: a bordered card with a hairline between rows.
fn card(t: &Theme, rows: Vec<El>) -> El {
    let mut card = col()
        .w_full()
        .radius(12.0)
        .fill(t.card)
        .border(1.0, t.border)
        .border_layout()
        .clip_rounded(11.0)
        .shadow(1.0, 2.0, t.shadow[0].color);
    for (index, row) in rows.into_iter().enumerate() {
        card = card.child(if index == 0 {
            row
        } else {
            row.border_sides([1.0, 0.0, 0.0, 0.0], t.border)
        });
    }
    card
}

fn status_label(status: WorkStatus) -> &'static str {
    match status {
        WorkStatus::Active => "Active",
        WorkStatus::Waiting => "Waiting",
        WorkStatus::Deferred => "Deferred",
        WorkStatus::Done => "Done",
        WorkStatus::Dropped => "Dropped",
        WorkStatus::Unknown => "Unknown",
    }
}

/// A time of day when `at` is today, else its month and day.
fn soon(at: i64, now: i64) -> String {
    if is_today(at, now) && !is_today(at, now + 86_400_000) {
        clock(at)
    } else {
        month_day(at)
    }
}

/// The dot before a title: green while active or running, amber while
/// waiting, a grey ring while parked, grey once closed.
fn dot(t: &Theme, item: &WorkItem) -> El {
    let gray = t.columns[0];
    let dot = row().size(8.0, 8.0).radius(4.0).a11y_hidden();
    if item.run.is_some() {
        return dot.fill(t.accent).outline(3.0, 0.0, t.accent_soft);
    }
    match item.status {
        WorkStatus::Waiting => dot.fill(t.attention),
        WorkStatus::Deferred => dot.border(1.5, gray),
        WorkStatus::Done | WorkStatus::Dropped => dot.fill(gray),
        _ => dot.fill(t.accent),
    }
}

/// The tag before a title for an item from a job or another bot, or whose
/// work runs in another app.
fn source_tag(t: &Theme, item: &WorkItem) -> Option<El> {
    let (label, ink) = match item.origin.as_ref() {
        Some(origin) => {
            let other = origin.bot.as_ref().map(bot_label).unwrap_or_default();
            match origin.kind.as_str() {
                "job" => ("Job".to_owned(), t.sources[1]),
                "handoff-sent" => (format!("To {other}"), t.sources[2]),
                "handoff-received" => (format!("From {other}"), t.sources[2]),
                _ => return None,
            }
        }
        None => (item.link.as_ref()?.app.clone(), t.sources[3]),
    };
    Some(
        row()
            .h(18.0)
            .px(6.0)
            .center_y()
            .radius(5.0)
            .fill(t.muted)
            .child(text(label).font(font(11.0, 600.0)).color(ink)),
    )
}

/// One item: a line while closed, a header and body while open.
fn item_row(item: &WorkItem, cx: &Ctx, look: &Look) -> El {
    let t = &look.theme;
    let open = cx.view.open.as_deref() == Some(item.id.as_str());
    let mut el = if open {
        open_item(item, cx, look)
    } else {
        line(item, cx, t)
    };
    el = el.key(format!("rd-work-{}", item.id));
    // The item a link from the chat asked for, marked.
    if cx.focus == Some(item.id.as_str()) {
        el = el.fill(t.accent_soft);
    }
    el
}

/// A closed row: its title, when, and one line on where it stands.
fn line(item: &WorkItem, cx: &Ctx, t: &Theme) -> El {
    let key = |part: &str| format!("rd-work-{}-{part}", item.id);
    let closed = !item.status.is_open() && item.status != WorkStatus::Unknown;
    let (stamp, stamp_ink) = if item.run.is_some() {
        ("Working".to_owned(), t.accent)
    } else if let (true, Some(mark)) = (closed, &item.closed) {
        (ago(mark.at, cx.now), t.muted_foreground)
    } else if let Some(at) = item.reminder_at {
        (format!("Reminder {}", soon(at, cx.now)), t.muted_foreground)
    } else if let Some(at) = item.next_at {
        (format!("Next {}", soon(at, cx.now)), t.muted_foreground)
    } else {
        (ago(item.updated_at, cx.now), t.muted_foreground)
    };
    let mut title = row().grow(1.0).min_w(0.0).gap(6.0).center_y();
    if let Some(tag) = source_tag(t, item) {
        title = title.child(tag);
    }
    title = title.child(one_line(item.title.clone(), font(13.5, 580.0), t.foreground).shrink());
    let mut content = col().grow(1.0).min_w(0.0).gap(2.0).child(
        row().w_full().gap(10.0).center_y().child(title).child(
            text(stamp)
                .key(key("when"))
                .font(font(11.5, if item.run.is_some() { 600.0 } else { 400.0 }))
                .color(stamp_ink),
        ),
    );
    let (waiting, said) = summary(item);
    if waiting.is_some() || said.is_some() {
        let mut sum = row().w_full().min_w(0.0).key(key("summary"));
        if let Some(waiting) = waiting {
            sum = sum.child(one_line(
                format!("Waiting on {waiting}"),
                font(12.0, 550.0),
                t.attention,
            ));
        }
        if let Some(said) = said {
            let said = if waiting.is_some() {
                format!(" · {said}")
            } else {
                said
            };
            sum = sum.child(one_line(said, font(12.0, 400.0), t.muted_foreground).shrink());
        }
        content = content.child(sum);
    }
    let id = item.id.clone();
    pressable(
        row()
            .role("button")
            .label(item.title.clone())
            .expanded(false)
            .w_full()
            .px(14.0)
            .py(10.0)
            .gap(10.0)
            .items_start()
            .hover(t.muted)
            .focus_ring(2.0, -2.0, t.accent)
            .child(dot(t, item).mt(5.0))
            .child(content),
        true,
        move |s: &mut Ui| s.toggle_work_item(&id),
    )
}

/// An open item: a header that stays in view with its actions, then its
/// facts, latest result, and prompt or notes.
fn open_item(item: &WorkItem, cx: &Ctx, look: &Look) -> El {
    let t = &look.theme;
    let key = |part: &str| format!("rd-work-{}-{part}", item.id);
    let by = |actor: WorkActor| match actor {
        WorkActor::Bot => cx.bot.to_owned(),
        WorkActor::Owner => "you".to_owned(),
    };
    let set = |status: WorkStatus| {
        let id = item.id.clone();
        move |s: &mut Ui| s.set_work_status(&id, status)
    };
    let busy = cx.busy;
    let running = item.run.is_some();
    let closed = matches!(item.status, WorkStatus::Done | WorkStatus::Dropped);
    let job_id = item
        .origin
        .as_ref()
        .filter(|o| o.kind == "job")
        .and_then(|o| o.job_id.clone());
    let job = job_id
        .as_ref()
        .and_then(|id| cx.jobs.iter().find(|job| &job.id == id));
    // A handoff's item reopens with its next request, not by hand.
    let handoff = WorkSource::of(item) == WorkSource::Handoff;

    let mut title = row().grow(1.0).min_w(0.0).gap(6.0).center_y().flex_wrap();
    if let Some(tag) = source_tag(t, item) {
        title = title.child(tag);
    }
    title = title.child(
        text(item.title.clone())
            .font(font(14.0, 600.0))
            .color(t.foreground)
            .wrap()
            .shrink(),
    );
    let id = item.id.clone();
    let close = pressable(
        icon_button(
            t,
            &icons::CHEVRON_UP,
            15.0,
            &format!("Close {}", item.title),
        )
        .key(key("toggle"))
        .expanded(true),
        true,
        move |s: &mut Ui| s.toggle_work_item(&id),
    );
    let mut actions = row().gap(8.0).flex_wrap().center_y().pl(24.0);
    let mut any = false;
    let mut add = |el: El| {
        actions = std::mem::replace(&mut actions, row()).child(el);
        any = true;
    };
    if running {
        let id = item.id.clone();
        add(pressable(
            button(t, Kind::Outline, Size::Small, None, "Stop run").key(key("cancel")),
            !busy,
            move |s: &mut Ui| s.cancel_work(&id),
        ));
    }
    if let Some(job_id) = &job_id {
        if !running && job.is_some() {
            let job_id = job_id.clone();
            add(pressable(
                button(t, Kind::Outline, Size::Small, None, "Run now").key(key("run")),
                !busy,
                move |s: &mut Ui| s.run_work_job(&job_id),
            ));
        }
        add(pressable(
            button(t, Kind::Ghost, Size::Small, None, "Edit job").key(key("job")),
            true,
            |s: &mut Ui| s.edit_work_job(),
        ));
    } else if item.status.is_open() {
        add(pressable(
            button(t, Kind::Outline, Size::Small, None, "Mark done").key(key("done")),
            !busy,
            set(WorkStatus::Done),
        ));
        let edit = item.id.clone();
        add(pressable(
            button(t, Kind::Ghost, Size::Small, None, "Edit").key(key("edit")),
            !busy,
            move |s: &mut Ui| s.open_work_form(Some(&edit)),
        ));
        if !handoff && !running {
            let (label, status) = if item.status == WorkStatus::Deferred {
                ("Make active", WorkStatus::Active)
            } else {
                ("Defer", WorkStatus::Deferred)
            };
            add(pressable(
                button(t, Kind::Ghost, Size::Small, None, label).key(key("defer")),
                !busy,
                set(status),
            ));
        }
        add(pressable(
            button(t, Kind::Ghost, Size::Small, None, "Drop").key(key("drop")),
            !busy,
            set(WorkStatus::Dropped),
        ));
    } else if closed && !handoff {
        add(pressable(
            button(t, Kind::Ghost, Size::Small, None, "Reopen").key(key("reopen")),
            !busy,
            set(WorkStatus::Active),
        ));
    }
    let mut head = col()
        .key(key("head"))
        .w_full()
        .gap(8.0)
        .pl(14.0)
        .pr(10.0)
        .py(10.0)
        .fill(t.muted)
        .border_sides([0.0, 0.0, 1.0, 0.0], t.border)
        .sticky_top(0.0)
        .child(
            row()
                .w_full()
                .gap(10.0)
                .center_y()
                .child(dot(t, item))
                .child(title)
                .child(close),
        );
    if any {
        head = head.child(actions);
    }

    // Its facts as small chips.
    let fact = |part: &str, content: String, ink: Color, fill: Color| {
        row().px(8.0).py(3.0).radius(6.0).fill(fill).child(
            text(content)
                .key(key(part))
                .font(font(
                    11.5,
                    if ink == t.muted_foreground {
                        400.0
                    } else {
                        550.0
                    },
                ))
                .color(ink)
                .wrap(),
        )
    };
    let quiet = |part: &str, content: String| fact(part, content, t.muted_foreground, t.muted);
    let mut facts = row().w_full().gap(6.0).flex_wrap();
    if let (WorkStatus::Waiting, Some(waiting)) = (item.status, &item.waiting_on) {
        facts = facts.child(fact(
            "badge",
            format!("Waiting on {waiting}"),
            t.attention,
            t.attention_soft,
        ));
    } else if !closed {
        let label = if running {
            "Working"
        } else {
            status_label(item.status)
        };
        facts = facts.child(quiet("badge", label.to_owned()));
    }
    if let Some(at) = item.reminder_at {
        facts = facts.child(quiet("reminder", format!("Reminder {}", date_time(at))));
    }
    if let Some(at) = item.next_at {
        facts = facts.child(quiet("next", format!("Next run {}", date_time(at))));
    }
    if let Some(outcome) = item.result.as_ref().and_then(|r| r.outcome.as_deref()) {
        let (label, ink) = match outcome {
            "completed" => ("Done", t.muted_foreground),
            "failed" => ("Failed", t.error),
            "cancelled" => ("Cancelled", t.muted_foreground),
            _ => ("Ended", t.muted_foreground),
        };
        facts = facts.child(fact("last", format!("Last run {label}"), ink, t.muted));
    }
    if let Some(origin) = &item.origin {
        let other = origin.bot.as_ref().map(bot_label).unwrap_or_default();
        match origin.kind.as_str() {
            "handoff-sent" => {
                facts = facts.child(quiet(
                    "handoff",
                    format!("Handed to {other} · its result comes back to the chat"),
                ));
            }
            "handoff-received" => {
                facts = facts.child(quiet(
                    "handoff",
                    format!("A task from {other} · the result goes back to it"),
                ));
            }
            _ => {}
        }
    }
    facts = facts.child(quiet(
        "opened",
        format!(
            "Opened by {}, {}",
            by(item.opened.by),
            date_time(item.opened.at)
        ),
    ));
    if let Some(mark) = &item.closed {
        facts = facts.child(quiet(
            "closed",
            format!(
                "{} by {}, {}",
                status_label(item.status),
                by(mark.by),
                date_time(mark.at)
            ),
        ));
    }
    facts = facts.child(quiet("id", item.id.clone()));

    let mut body = col()
        .key(key("body"))
        .w_full()
        .gap(14.0)
        .pl(38.0)
        .pr(14.0)
        .pt(12.0)
        .pb(16.0)
        .child(facts);
    if let Some(link) = &item.link {
        body = body.child(linked(&key("linked"), link, t));
    }
    if let Some(result) = &item.result {
        body = body.child(
            col()
                .key(key("result"))
                .w_full()
                .gap(4.0)
                .pl(10.0)
                .border_sides([0.0, 0.0, 0.0, 2.0], t.accent)
                .child(label(
                    t,
                    &format!("Latest result · {}", date_time(result.at)),
                ))
                .child(
                    text(result.text.clone())
                        .font(font(13.0, 400.0).lh(20.8))
                        .color(t.foreground)
                        .selectable(true)
                        .wrap(),
                ),
        );
    }
    // A job's item keeps (part of) the job's prompt as its notes: it shows
    // the job's whole prompt once the jobs are in, else those.
    if job_id.is_some() {
        let prompt = job.map_or(item.notes.as_str(), |job| job.prompt.as_str());
        if !prompt.is_empty() {
            body = body.child(long_text(item, "prompt", "Prompt", prompt, cx, look));
        }
    } else if !item.notes.is_empty() {
        body = body.child(long_text(item, "notes", "Notes", &item.notes, cx, look));
    }
    col().w_full().child(head).child(body)
}

/// The web's `.work-row-linked`: where the item's work runs in another app,
/// its state, branch, pull requests and a way there.
fn linked(key: &str, link: &WorkLink, t: &Theme) -> El {
    let mut head = row().w_full().min_w(0.0).gap(8.0).center_y().wrap().child(
        text(link.title.clone())
            .font(font(13.0, 550.0))
            .color(t.foreground)
            .selectable(true)
            .wrap(),
    );
    if let Some(state) = linked_state(link) {
        let (fill, ink) = if link.needs_owner {
            (t.attention_soft, t.attention)
        } else if link.state.as_deref() == Some("failed") {
            (t.muted, t.error)
        } else {
            (t.muted, t.muted_foreground)
        };
        head = head.child(
            row()
                .h(20.0)
                .px(7.0)
                .center_y()
                .radius(999.0)
                .fill(fill)
                .child(text(state).font(font(11.5, 550.0)).color(ink)),
        );
    }
    let mut block = col()
        .key(key)
        .w_full()
        .min_w(0.0)
        .gap(6.0)
        .px(12.0)
        .py(10.0)
        .radius(10.0)
        .fill(t.card)
        .border(1.0, t.border)
        .child(label(t, &format!("In {}", link.app)))
        .child(head);
    if let Some(branch) = &link.branch {
        block = block.child(
            text(format!("Branch {branch}"))
                .font(font(12.0, 400.0).mono())
                .color(t.muted_foreground)
                .selectable(true)
                .wrap(),
        );
    }
    if !link.pull_requests.is_empty() {
        let mut pulls = row().w_full().min_w(0.0).gap(12.0).wrap();
        for (n, pull) in link.pull_requests.iter().enumerate() {
            let url = pull.url.clone();
            let words = match &pull.state {
                Some(state) => format!("{} · {state}", pull.label),
                None => pull.label.clone(),
            };
            let underline = Span::new(0, pull.label.len()).underline(t.foreground);
            pulls = pulls.child(
                text(words)
                    .key(format!("{key}-pull-{n}"))
                    .font(font(12.5, 400.0))
                    .color(t.foreground)
                    // One span over the label draws the underline.
                    .spans(vec![underline])
                    .cursor(Cursor::Pointer)
                    .role("link")
                    .label(format!("{} (opens your browser)", pull.label))
                    .focusable(true)
                    .on_press_tx(move |s: &mut Ui, tx: &mut Tx| s.open_linked(&url, tx)),
            );
        }
        block = block.child(pulls);
    }
    if let Some(url) = linked_href(link.url.as_deref()) {
        let url = url.to_owned();
        block = block.child(
            row()
                .key(format!("{key}-open"))
                .gap(5.0)
                .center_y()
                .role("link")
                .label(format!("Open in {}", link.app))
                .focusable(true)
                .cursor(Cursor::Pointer)
                .child({
                    let words = format!("Open in {}", link.app);
                    let underline = Span::new(0, words.len()).underline(t.foreground);
                    text(words)
                        .font(font(12.5, 550.0))
                        .color(t.foreground)
                        .spans(vec![underline])
                        .a11y_hidden()
                })
                .child(
                    icon(&icons::EXTERNAL_LINK, 12.0)
                        .color(t.foreground)
                        .a11y_hidden(),
                )
                .on_press_tx(move |s: &mut Ui, tx: &mut Tx| s.open_linked(&url, tx)),
        );
    }
    block
}

/// The web's `.work-row-label`: a small uppercase caption.
fn label(t: &Theme, content: &str) -> El {
    text(content.to_uppercase())
        .font(font(11.0, 600.0))
        .color(t.muted_foreground)
}

/// A prompt or notes as formatted text, clamped with a fade until asked
/// for when long.
fn long_text(item: &WorkItem, part: &str, title: &str, source: &str, cx: &Ctx, look: &Look) -> El {
    let t = &look.theme;
    let id = format!("{}:{part}", item.id);
    // Held short only once drawn taller than that.
    let long = cx
        .view
        .heights
        .get(&id)
        .is_some_and(|height| *height > CLAMP_HEIGHT + 1.0);
    let whole = cx.view.whole.contains(&id);
    let measured = id.clone();
    let clamped = long && !whole;
    let text = col()
        .w_full()
        .child(markdown(cx.ui, source, look))
        .on_layout(move |s: &mut Ui, rect: [f32; 4]| {
            // While held short, only a height that keeps it long is taken,
            // so the clamp can't undo itself.
            if clamped && rect[3] <= CLAMP_HEIGHT + 1.0 {
                return;
            }
            let heights = &mut s.work_view.heights;
            if heights.get(&measured) != Some(&rect[3]) {
                heights.insert(measured.clone(), rect[3]);
            }
        });
    let mut shown = col().w_full().child(text);
    if long && !whole {
        shown = shown.max_h(CLAMP_HEIGHT).clip_fade(0.0, 0.0, 0.0, 56.0);
    }
    let mut el = col()
        .key(format!("rd-work-{}-{part}", item.id))
        .w_full()
        .gap(4.0)
        .child(label(t, title))
        .child(shown);
    if long {
        let (glyph, words) = if whole {
            (&icons::CHEVRON_UP, "Show less".to_owned())
        } else {
            (
                &icons::CHEVRON_DOWN,
                format!("Show all {}", title.to_lowercase()),
            )
        };
        el = el.child(pressable(
            button(t, Kind::Ghost, Size::Small, Some(glyph), &words)
                .key(format!("rd-work-{}-{part}-more", item.id))
                .expanded(whole),
            true,
            move |s: &mut Ui| Ui::toggle(&mut s.work_view.whole, &id),
        ));
    }
    el
}

/// The work item form, with an optional reminder for items from this chat.
fn dialog(s: &Ui, bot: &str, look: &Look, overlays: &mut Vec<El>) {
    let t = &look.theme;
    let form = &s.work_form;
    if !form.open {
        return;
    }
    let busy = s.model.changing_work;
    let caption = |content: &str| text(content).font(font(12.0, 550.0)).color(t.foreground);
    let editing = form.id.is_some();

    // Notes run to a few lines, so they are a text area in a box.
    let mut notes = text_input(&form.notes, font(12.25, 400.0).lh(19.0))
        .key("rd-work-notes-input")
        .label("Notes")
        .w_full()
        .color(t.foreground)
        .placeholder(
            "What it is about, and anything to keep in mind.",
            t.muted_foreground,
        )
        .caret(t.foreground, t.selection())
        .disabled(busy);
    if !busy {
        notes = notes
            .on_edit(|s: &mut Ui| &mut s.work_form.notes)
            // In a paragraph, Return starts a new line.
            .on_submit(|s: &mut Ui, _: &mut Tx| s.work_form.notes.insert("\n"));
    }
    let notes_box = col()
        .key("rd-work-notes")
        .w_full()
        .min_h(80.0)
        .padding(10.0)
        .radius(7.0)
        .fill(t.background.alpha(0.5))
        .border(1.0, t.border)
        .child(notes);

    let mut body = col()
        .key("rd-work-form")
        .w_full()
        .px(16.0)
        .pb(16.0)
        .gap(10.0)
        .child(caption("Title"))
        .child(text_field(
            t,
            Field {
                key: "rd-work-title",
                label: "Title",
                placeholder: "Flights to Lisbon",
                edit: &form.title,
                disabled: busy,
                compact: true,
            },
            |s: &mut Ui| &mut s.work_form.title,
            |s: &mut Ui, _: &mut Tx| s.save_work_form(),
        ))
        .child(caption("Notes"))
        .child(notes_box);
    if !editing {
        let kind = |deferred| {
            if deferred == form.deferred {
                Kind::Primary
            } else {
                Kind::Outline
            }
        };
        body = body.child(caption("Status")).child(
            row()
                .gap(8.0)
                .flex_wrap()
                .child(pressable(
                    button(t, kind(false), Size::Small, None, "Active")
                        .key("rd-work-status-active"),
                    !busy,
                    |s: &mut Ui| s.work_form.deferred = false,
                ))
                .child(pressable(
                    button(t, kind(true), Size::Small, None, "Deferred")
                        .key("rd-work-status-deferred"),
                    !busy,
                    |s: &mut Ui| s.work_form.deferred = true,
                )),
        );
    }
    if form.can_remind {
        const REMINDER: &str = "Reminder (optional)";
        body = body
            .child(caption(REMINDER))
            .child(text_field(
                t,
                Field {
                    key: "rd-work-reminder",
                    label: REMINDER,
                    placeholder: "YYYY-MM-DD HH:MM",
                    edit: &form.reminder,
                    disabled: busy,
                    compact: true,
                },
                |s: &mut Ui| &mut s.work_form.reminder,
                |s: &mut Ui, _: &mut Tx| s.save_work_form(),
            ))
            .child(note(
                t,
                "Uses your device’s time zone. The reminder appears in your private chat.",
            ));
        if !form.reminder.text.is_empty() {
            body = body.child(pressable(
                button(t, Kind::Ghost, Size::Small, None, "Clear reminder")
                    .key("rd-work-clear-reminder"),
                !busy,
                |s: &mut Ui| s.work_form.reminder = TextEdit::new(""),
            ));
        }
    }
    // What is wrong with the form first, then what the runtime refused.
    let error = form
        .error
        .map(str::to_owned)
        .or_else(|| s.model.work_change_error.clone());
    if let Some(error) = error {
        body = body.child(error_line(t, &error).key("rd-work-form-error"));
    }
    let footer = dialog_footer(
        t,
        s.narrow(),
        6.0,
        vec![
            pressable(
                button(t, Kind::Outline, Size::Regular, None, "Cancel").key("rd-work-cancel"),
                !busy,
                |s: &mut Ui| s.close_work_form(),
            ),
            pressable(
                button(
                    t,
                    Kind::Primary,
                    Size::Regular,
                    None,
                    if editing { "Save" } else { "Add item" },
                )
                .key("rd-work-save"),
                !busy && form.is_complete(),
                |s: &mut Ui| s.save_work_form(),
            ),
        ],
    );

    let description = if editing {
        format!("Update what {bot} is keeping track of.")
    } else {
        format!(
            "Something for {bot} to keep track of. It looks items up when your messages call for it."
        )
    };
    Dialog::new("rd-work", if editing { "Edit item" } else { "New item" })
        .description(&description)
        .width(560.0)
        .fit()
        .open(true)
        .on_close(|s: &mut Ui| s.close_work_form())
        .child(body)
        .child(footer)
        .build(&look.kit, overlays);
}
