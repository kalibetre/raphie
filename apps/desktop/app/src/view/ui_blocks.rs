//! A UI block the bot composed in its reply, as the web's `UiBlock` draws
//! it: the components the runtime checked against Raphie's catalog, with
//! links out. Read-only.
//!
//! In sync with `apps/web/src/domains/conversations/presentation/ui-block.tsx`
//! and `apps/web/src/shared/styles/ui-blocks.css`. It shares the card's parts
//! in `cards.rs`, as the web's block shares the card's look.

use raphie_core::contracts::{CardColor, CardLink, CardProgress, CardTone, UiLink, UiNode};
use rune::{Cursor, El, Tx, col, el, row, text};
use rune_kit::Markdown;

use super::Look;
use super::cards;
use super::cards::{
    badge, due, heading, line, link, out_arrow, people, progress, rule, second, small, tag, title,
};
use crate::format;
use crate::state::Ui;
use crate::theme::{Theme, font};

/// What every component of one block is drawn with.
struct Draw<'a> {
    look: &'a Look,
    /// What was copied a moment ago, so a code block's Copy shows a check.
    copied: &'a Option<(String, i64)>,
    /// The owner's day, as days since 1970-01-01, for due dates.
    today: i64,
}

impl Draw<'_> {
    fn t(&self) -> &Theme {
        &self.look.theme
    }
}

/// A block the bot composed, framed as a card is. `key` names it among the
/// reply's parts; `at` is when the reply was said, what a schedule is read
/// as of. A timeline the runtime laid out is drawn as a day in its own frame,
/// as the card it replaces was; the components around it share one frame.
pub fn block(s: &Ui, key: &str, nodes: &[UiNode], at: i64, now: i64, look: &Look) -> Vec<El> {
    let t = &look.theme;
    let draw = Draw {
        look,
        copied: &s.copied,
        today: format::local_day(now),
    };
    let frame = |n: usize| {
        col()
            .key(format!("{key}-{n}"))
            .role("group")
            .w_full()
            .mt(8.0)
            .mb(4.0)
            .radius(12.0)
            .fill(t.card)
            .border(1.0, t.border)
            .clip_rounded(12.0)
    };
    let mut out = Vec::new();
    let mut run: Vec<UiNode> = Vec::new();
    let flush = |run: &mut Vec<UiNode>, out: &mut Vec<El>| {
        if run.is_empty() {
            return;
        }
        let n = out.len();
        let mut body = frame(n);
        for part in blocks(&draw, &format!("{key}-{n}"), run, false) {
            body = body.child(part);
        }
        out.push(body);
        run.clear();
    };
    for node in nodes {
        match node {
            UiNode::Timeline {
                title: words,
                warning,
                schedule: Some(schedule),
                ..
            } => {
                flush(&mut run, &mut out);
                let id = format!("{key}-{}", out.len());
                out.push(cards::day_view(
                    s,
                    &cards::DayView {
                        id: &id,
                        title: words.as_deref().unwrap_or("Events"),
                        warning: warning.as_deref(),
                        sources: &schedule.sources,
                        items: &schedule.items,
                        at,
                    },
                    now,
                    look,
                ));
            }
            other => run.push(other.clone()),
        }
    }
    flush(&mut run, &mut out);
    out
}

/// Where a block is still being written: drawn once the reply is complete.
pub fn pending(key: &str, t: &Theme) -> El {
    let bar = |width: f32, height: f32| {
        el().w_frac(width)
            .h(height)
            .radius(4.0)
            .fill(t.muted)
            .a11y_hidden()
    };
    col()
        .key(key.to_owned())
        .role("status")
        .label("Preparing a block…")
        .w_full()
        .mt(8.0)
        .mb(4.0)
        .padding(12.0)
        .gap(8.0)
        .radius(12.0)
        .fill(t.card)
        .border(1.0, t.border)
        .child(bar(0.4, 14.0))
        .child(bar(0.8, 10.0))
        .child(bar(0.6, 10.0))
}

/// Whether a component draws a line between itself and what is above it,
/// as the web's rows, tables, nested sections and group bands do.
fn ruled(node: &UiNode) -> bool {
    matches!(
        node,
        UiNode::Row { .. }
            | UiNode::Table { .. }
            | UiNode::Section { .. }
            | UiNode::Timeline { .. }
            | UiNode::Board { .. }
    )
}

/// `nodes` as the blocks they draw, with a line above each one that takes
/// one, except a first one at the top of its parent. `headed` says the
/// parent drew a heading above them.
fn blocks(draw: &Draw, key: &str, nodes: &[UiNode], headed: bool) -> Vec<El> {
    let mut out = Vec::new();
    for (n, node) in nodes.iter().enumerate() {
        let Some(drawn) = block_node(draw, &format!("{key}-{n}"), node) else {
            continue;
        };
        if ruled(node) && (headed || !out.is_empty()) {
            out.push(rule(draw.t()));
        }
        out.push(drawn);
    }
    out
}

/// "and 3 more": what a component left out past its most.
fn omitted(count: Option<u32>, t: &Theme) -> Option<El> {
    count.filter(|count| *count > 0).map(|count| {
        row()
            .w_full()
            .px(12.0)
            .py(8.0)
            .child(small(format!("and {count} more"), t).font(font(12.5, 400.0)))
    })
}

fn push_omitted(mut body: El, count: Option<u32>, t: &Theme) -> El {
    if let Some(line) = omitted(count, t) {
        body = body.child(rule(t)).child(line);
    }
    body
}

/// A tone's ink for text and stats; plain text has none.
fn ink(tone: Option<CardTone>, t: &Theme) -> rune::Color {
    match tone {
        Some(CardTone::Good) => t.accent,
        Some(CardTone::Attention) => t.attention,
        Some(CardTone::Bad) => t.error,
        Some(CardTone::Neutral) => t.muted_foreground,
        _ => t.foreground,
    }
}

/// A title, linked with its arrow when it has a page, or opening the app
/// what it shows lives in: linked work opens in its own app. Only Raphie
/// sets such an app link.
fn titled(key: &str, words: &str, url: Option<&str>, open: Option<&UiLink>, t: &Theme) -> El {
    let name = text(words.to_owned())
        .font(font(14.0, 600.0))
        .color(t.foreground)
        .wrap()
        .shrink()
        .min_w(0.0);
    let line = row().w_full().gap(4.0).center_y().min_w(0.0);
    let opens =
        open.and_then(|open| crate::work::linked_href(Some(&open.url)).map(|url| (open, url)));
    match (url, opens) {
        (Some(url), _) => line
            .child(link(name, format!("{key}-title"), words, url))
            .child(out_arrow(t)),
        (None, Some((open, url))) => {
            let url = url.to_owned();
            line.child(
                name.key(format!("{key}-title"))
                    .role("link")
                    .label(format!("{words} ({})", open.text))
                    .focusable(true)
                    .cursor(Cursor::Pointer)
                    .on_press_tx(move |s: &mut Ui, tx: &mut Tx| s.open_linked(&url, tx)),
            )
            .child(out_arrow(t))
        }
        (None, None) => line.child(name),
    }
}

/// A section's, timeline's or board's heading, over where it came from.
fn head(
    key: &str,
    words: Option<&str>,
    url: Option<&str>,
    open: Option<&UiLink>,
    about: Option<&str>,
    t: &Theme,
) -> Option<El> {
    if words.is_none() && about.is_none() {
        return None;
    }
    let mut head = col().w_full().px(12.0).pt(10.0).pb(8.0);
    if let Some(words) = words {
        head = head.child(titled(key, words, url, open, t));
    }
    if let Some(about) = about {
        head = head.child(small(about.to_owned(), t));
    }
    Some(head)
}

/// An inline component: drawn on a line with others, in a row, a field or a
/// table cell. Components that stand only inside their parent draw nothing.
fn inline(draw: &Draw, key: &str, node: &UiNode) -> Option<El> {
    let t = draw.t();
    Some(match node {
        UiNode::Text { text: words, tone } => text(words.clone())
            .font(font(14.0, 400.0))
            .color(ink(*tone, t))
            .wrap()
            .shrink()
            .min_w(0.0),
        UiNode::Meta { text: words } | UiNode::Key { text: words } => {
            small(words.clone(), t).wrap().shrink().min_w(0.0)
        }
        UiNode::Link { text: words, url } => title(key, words, Some(url), t.foreground),
        UiNode::Badge { text: words, tone } => badge(words, *tone, t),
        UiNode::Tag { text: words } => tag(words, t),
        UiNode::People { names } => people(names, t),
        UiNode::Date { value, due: true } => due(value, draw.today, t),
        UiNode::Date { value, due: false } => small(format::short_date(value), t),
        UiNode::Progress { done, total } => progress(
            CardProgress {
                done: *done,
                total: *total,
            },
            t,
        ),
        _ => return None,
    })
}

/// Inline components on one line that wraps when it must.
fn inlines(draw: &Draw, key: &str, nodes: &[UiNode]) -> El {
    let mut line = row()
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .gaps(2.0, 8.0)
        .center_y()
        .flex_wrap();
    for (n, node) in nodes.iter().enumerate() {
        if let Some(part) = inline(draw, &format!("{key}-{n}"), node) {
            line = line.child(part);
        }
    }
    line
}

/// A headline number over what it counts. `padded` gives it the block's
/// side padding when it stands alone.
fn stat(label: &str, value: &str, tone: Option<CardTone>, padded: bool, t: &Theme) -> El {
    let mut stat = col()
        .min_w(0.0)
        .child(
            text(value.to_owned())
                .font(font(18.0, 600.0).lh(23.5))
                .color(ink(tone, t))
                .wrap()
                .shrink()
                .min_w(0.0),
        )
        .child(small(label.to_owned(), t));
    if padded {
        stat = stat.px(12.0).py(8.0);
    }
    stat
}

/// A block component: one that takes the width of its parent.
fn block_node(draw: &Draw, key: &str, node: &UiNode) -> Option<El> {
    let t = draw.t();
    Some(match node {
        UiNode::Section {
            title: words,
            open,
            url,
            source,
            warning,
            more,
            children,
            omitted: left,
        } => {
            let mut body = col().w_full().role("group");
            if let Some(words) = words {
                body = body.label(words.clone());
            }
            let head = head(
                key,
                words.as_deref(),
                url.as_deref(),
                open.as_ref(),
                source.as_deref(),
                t,
            );
            let headed = head.is_some();
            if let Some(head) = head {
                body = body.child(head);
            }
            if let Some(warning) = warning {
                if headed {
                    body = body.child(rule(t));
                }
                body = body.child(
                    row()
                        .w_full()
                        .px(12.0)
                        .py(6.0)
                        .fill(t.attention_soft)
                        .child(
                            text(warning.clone())
                                .font(font(12.5, 400.0))
                                .color(t.attention)
                                .wrap()
                                .shrink()
                                .min_w(0.0),
                        ),
                );
            }
            for part in blocks(draw, key, children, headed || warning.is_some()) {
                body = body.child(part);
            }
            body = push_omitted(body, *left, t);
            if let Some(more) = more {
                let words = small(more.text.clone(), t).font(font(12.5, 400.0));
                let mut foot = row().w_full().px(12.0).py(10.0).gap(4.0).center_y();
                foot = match &more.url {
                    Some(url) => foot
                        .child(link(words, format!("{key}-more"), &more.text, url))
                        .child(out_arrow(t)),
                    None => foot.child(words),
                };
                body = body.child(rule(t)).child(foot);
            }
            body
        }
        UiNode::Stack {
            children,
            omitted: left,
        } => {
            let mut body = col().w_full().gap(4.0);
            for part in blocks(draw, key, children, false) {
                body = body.child(part);
            }
            push_omitted(body, *left, t)
        }
        UiNode::Row { source, children } => {
            let mut line = row()
                .key(key.to_owned())
                .w_full()
                .min_w(0.0)
                .min_h(44.0)
                .px(12.0)
                .py(8.0)
                .gap(8.0)
                .center_y()
                .child(inlines(draw, key, children));
            if let Some(source) = source {
                line = line.child(small(source.clone(), t));
            }
            line
        }
        UiNode::Grid { columns, children } => {
            let across = usize::from((*columns).clamp(2, 4));
            let mut grid = col().w_full().px(12.0).py(8.0).gap(8.0);
            for (r, cells) in children.chunks(across).enumerate() {
                let mut line = row().w_full().gap(16.0);
                for (c, cell) in cells.iter().enumerate() {
                    let cell_key = format!("{key}-{r}-{c}");
                    let drawn = match cell {
                        // A stat in a grid takes no padding of its own.
                        UiNode::Stat { label, value, tone } => {
                            Some(stat(label, value, *tone, false, t))
                        }
                        other => inline(draw, &cell_key, other)
                            .or_else(|| block_node(draw, &cell_key, other)),
                    };
                    line = line.child(col().grow(1.0).min_w(0.0).children(drawn));
                }
                // A short last row keeps its cells the width of the others.
                for _ in cells.len()..across {
                    line = line.child(el().grow(1.0).a11y_hidden());
                }
                grid = grid.child(line);
            }
            grid
        }
        UiNode::Divider => rule(t).my(4.0),
        UiNode::Heading { text: words } => row().w_full().px(12.0).pt(12.0).pb(8.0).child(
            text(words.clone())
                .font(font(13.0, 600.0))
                .color(t.foreground)
                .wrap()
                .shrink()
                .min_w(0.0),
        ),
        UiNode::Code {
            text: code,
            language,
        } => {
            // Drawn as the reply's own fenced code.
            let fence = "`".repeat(code.matches('`').count().max(2) + 1);
            let source = format!(
                "{fence}{}\n{code}\n{fence}",
                language.as_deref().unwrap_or("")
            );
            col().w_full().px(12.0).py(8.0).child(
                super::handoffs::copyable_code(
                    Markdown::new(source.clone()),
                    draw.copied,
                    &source,
                    t,
                )
                .style(t.markdown(&draw.look.kit))
                .selectable(true)
                .build(&draw.look.kit),
            )
        }
        UiNode::Stat { label, value, tone } => stat(label, value, *tone, true, t),
        UiNode::Field { label, children } => row()
            .w_full()
            .px(12.0)
            .py(4.0)
            .gap(14.0)
            .child(
                text(label.clone())
                    .font(font(13.0, 400.0))
                    .color(t.muted_foreground)
                    .min_w(80.0),
            )
            .child(inlines(draw, key, children)),
        UiNode::Checklist {
            children,
            omitted: left,
        } => {
            let mut list = col().w_full().px(12.0).py(8.0).gap(4.0).role("list");
            for node in children {
                let UiNode::Step { text: words, done } = node else {
                    continue;
                };
                let mut check = row().size(14.0, 14.0).radius(4.0).center().a11y_hidden();
                check = if *done {
                    check
                        .fill(t.accent)
                        .child(rune::icon(&crate::icons::CHECK, 10.0).color(t.card))
                } else {
                    check.border(1.5, t.border)
                };
                list = list.child(
                    row()
                        .role("listitem")
                        .label(format!("{}: {words}", if *done { "Done" } else { "To do" }))
                        .w_full()
                        .gap(8.0)
                        .center_y()
                        .child(check)
                        .child(
                            text(words.clone())
                                .font(font(13.5, 400.0))
                                .color(if *done {
                                    t.muted_foreground
                                } else {
                                    t.foreground
                                })
                                // A done step is struck through, as on the web.
                                .strikes(done.then_some((0, words.len(), Some(t.muted_foreground))))
                                .wrap()
                                .shrink()
                                .min_w(0.0)
                                .a11y_hidden(),
                        ),
                );
            }
            if let Some(left) = left.filter(|left| *left > 0) {
                list = list.child(small(format!("and {left} more"), t));
            }
            list
        }
        UiNode::Table {
            columns,
            children,
            omitted: left,
        } => {
            let mut table = col().w_full().role("table");
            let mut header = row().w_full().px(12.0).py(6.0).gap(12.0).fill(t.muted);
            for column in columns {
                header = header.child(
                    col().grow(1.0).min_w(0.0).child(
                        text(column.clone())
                            .font(font(12.0, 500.0))
                            .color(t.muted_foreground),
                    ),
                );
            }
            table = table.child(header);
            for (r, node) in children.iter().enumerate() {
                let UiNode::TableRow { children: cells } = node else {
                    continue;
                };
                let mut line = row()
                    .role("row")
                    .w_full()
                    .min_h(36.0)
                    .px(12.0)
                    .py(8.0)
                    .gap(12.0)
                    .center_y();
                for c in 0..columns.len() {
                    let cell = cells
                        .get(c)
                        .and_then(|cell| inline(draw, &format!("{key}-{r}-{c}"), cell));
                    // A row, so a badge keeps its own width in its cell.
                    line = line.child(row().grow(1.0).min_w(0.0).center_y().children(cell));
                }
                table = table.child(rule(t)).child(line);
            }
            push_omitted(table, *left, t)
        }
        UiNode::Timeline {
            title: words,
            warning,
            children,
            omitted: left,
            ..
        } => timeline(
            draw,
            key,
            words.as_deref(),
            warning.as_deref(),
            children,
            *left,
        ),
        UiNode::Board {
            title: words,
            url,
            children,
            omitted: left,
        } => {
            let mut body = col().w_full().role("group");
            if let Some(words) = words {
                body = body.label(words.clone());
            }
            let head = head(key, words.as_deref(), url.as_deref(), None, None, t);
            let headed = head.is_some();
            if let Some(head) = head {
                body = body.child(head);
            }
            let counts: Vec<(CardColor, &str, u32)> = children
                .iter()
                .filter_map(|node| match node {
                    UiNode::Column {
                        title: name,
                        color,
                        count,
                        children: rows,
                        omitted: hidden,
                    } => Some((
                        *color,
                        name.as_str(),
                        count.unwrap_or(rows.len() as u32 + hidden.unwrap_or(0)),
                    )),
                    _ => None,
                })
                .collect();
            if counts.len() > 1 {
                // The board at a glance: each column as wide as its share.
                let mut spread = row()
                    .w_full()
                    .h(6.0)
                    .gap(2.0)
                    .px(12.0)
                    .mt(2.0)
                    .mb(8.0)
                    .a11y_hidden();
                let mut names = row()
                    .role("list")
                    .label("Columns")
                    .w_full()
                    .px(12.0)
                    .pb(10.0)
                    .gaps(2.0, 12.0)
                    .flex_wrap();
                for (color, name, count) in &counts {
                    if *count > 0 {
                        spread = spread.child(
                            el().h(6.0)
                                .min_w(6.0)
                                .grow(*count as f32)
                                .radius(3.0)
                                .fill(t.column(*color)),
                        );
                    }
                    names = names.child(
                        row()
                            .gap(5.0)
                            .center_y()
                            .child(
                                el().size(8.0, 8.0)
                                    .radius(4.0)
                                    .fill(t.column(*color))
                                    .a11y_hidden(),
                            )
                            .child(small((*name).to_owned(), t))
                            .child(
                                text(count.to_string())
                                    .font(font(12.0, 600.0))
                                    .color(t.foreground),
                            ),
                    );
                }
                body = body.child(spread).child(names);
            }
            for (c, node) in children.iter().enumerate() {
                let UiNode::Column {
                    title: name,
                    color,
                    count,
                    children: rows,
                    omitted: hidden,
                } = node
                else {
                    continue;
                };
                let shown = rows.len() as u32;
                let count = count.unwrap_or(shown + hidden.unwrap_or(0));
                if headed || c > 0 {
                    body = body.child(rule(t));
                }
                body = body.child(column_band(name, *color, count, t));
                for part in blocks(draw, &format!("{key}-{c}"), rows, true) {
                    body = body.child(part);
                }
                if count > shown {
                    body = body.child(rule(t)).child(
                        row().w_full().px(12.0).py(8.0).child(
                            small(format!("{} more in {name}", count - shown), t)
                                .font(font(12.5, 400.0)),
                        ),
                    );
                }
            }
            push_omitted(body, *left, t)
        }
        // An inline component standing alone takes a line of its own; one
        // that only stands inside its parent is drawn there.
        other => row()
            .w_full()
            .px(12.0)
            .py(8.0)
            .child(inline(draw, key, other)?),
    })
}

/// A board column's band: its colour, its name and how many it holds.
fn column_band(name: &str, color: CardColor, count: u32, t: &Theme) -> El {
    let words = |words: String| {
        text(words)
            .font(font(12.0, 500.0))
            .color(t.muted_foreground)
    };
    row()
        .w_full()
        .px(12.0)
        .py(6.0)
        .gap(8.0)
        .justify_between()
        .fill(t.muted)
        .child(
            row()
                .gap(6.0)
                .center_y()
                .child(
                    el().size(8.0, 8.0)
                        .radius(4.0)
                        .fill(t.column(color))
                        .a11y_hidden(),
                )
                .child(words(name.to_owned())),
        )
        .child(words(count.to_string()))
}

/// An event's start in milliseconds since the Unix epoch, or `None` for an
/// all-day event or a time that cannot be read.
fn instant(value: &str) -> Option<i64> {
    if value.len() == 10 {
        return None;
    }
    chrono::DateTime::parse_from_rfc3339(value)
        .or_else(|_| chrono::DateTime::parse_from_str(value, "%Y-%m-%dT%H:%M%:z"))
        .ok()
        .map(|at| at.timestamp_millis())
}

/// The calendar day an event falls on here, as days since 1970-01-01.
fn day_of(value: &str) -> i64 {
    match instant(value) {
        Some(at) => format::local_day(at),
        None => chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .map_or(0, |day| (day - chrono::NaiveDate::default()).num_days()),
    }
}

/// Events by day in time order, each with its start over its end.
fn timeline(
    draw: &Draw,
    key: &str,
    words: Option<&str>,
    warning: Option<&str>,
    children: &[UiNode],
    left: Option<u32>,
) -> El {
    let t = draw.t();
    let mut events: Vec<&UiNode> = children
        .iter()
        .filter(|node| matches!(node, UiNode::Event { .. }))
        .collect();
    let start_of = |node: &UiNode| match node {
        UiNode::Event { start, .. } => (day_of(start), instant(start).unwrap_or(i64::MIN)),
        _ => (0, 0),
    };
    events.sort_by_key(|node| start_of(node));
    let several = {
        let mut days: Vec<i64> = events.iter().map(|node| start_of(node).0).collect();
        days.dedup();
        days.len() > 1
    };
    let mut body = col()
        .w_full()
        .role("group")
        .label(words.unwrap_or("Events").to_owned());
    let headed = words.is_some();
    if let Some(head) = head(key, words, None, None, None, t) {
        body = body.child(head);
    }
    if let Some(warning) = warning {
        body = body.child(rule(t)).child(
            row()
                .w_full()
                .px(12.0)
                .py(6.0)
                .fill(t.attention_soft)
                .child(
                    text(warning.to_owned())
                        .font(font(12.5, 400.0))
                        .color(t.attention)
                        .wrap()
                        .shrink()
                        .min_w(0.0),
                ),
        );
    }
    let mut day = None;
    for (n, node) in events.iter().enumerate() {
        let UiNode::Event {
            title: name,
            start,
            end,
            url,
            source,
            link: second_link,
        } = node
        else {
            continue;
        };
        let this_day = day_of(start);
        if (several || !headed) && day != Some(this_day) {
            let label = if this_day == draw.today {
                "Today".to_owned()
            } else {
                format::day_date(this_day)
            };
            if headed || day.is_some() {
                body = body.child(rule(t));
            }
            body = body.child(heading(label, None, t));
        }
        day = Some(this_day);
        let event_key = format!("{key}-{n}");
        let mut when = col().w(64.0).a11y_hidden();
        when = match instant(start) {
            None => when.child(small("All day".to_owned(), t).font(font(12.5, 400.0))),
            Some(at) => {
                let mut when = when.child(small(format::clock(at), t).font(font(12.5, 400.0)));
                if let Some(end) = end.as_deref().and_then(instant) {
                    when = when.child(small(format::clock(end), t).font(font(11.5, 400.0)));
                }
                when
            }
        };
        let mut main = col().grow(1.0).shrink().min_w(0.0).child(title(
            &event_key,
            name,
            url.as_deref(),
            t.foreground,
        ));
        if let Some(source) = source {
            main = main.child(small(source.clone(), t));
        }
        let mut row_el = line(&event_key).gap(12.0).child(when).child(main);
        if let Some(second_link) = second_link {
            row_el = row_el.child(second(
                &event_key,
                &CardLink {
                    label: second_link.text.clone(),
                    url: second_link.url.clone(),
                },
                t,
            ));
        }
        body = body.child(rule(t)).child(row_el);
    }
    push_omitted(body, left, t)
}
