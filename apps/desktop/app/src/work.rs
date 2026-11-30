//! Settings → Work: how the list is searched, filtered and grouped, what
//! the page shows open, and the "New item" and "Edit item" dialog.
//!
//! Mirrors `apps/web/src/domains/settings/application/work-list.ts` and the
//! draft in `apps/web/src/domains/settings/presentation/work-settings.tsx`.

use std::collections::{HashMap, HashSet};

use raphie_core::contracts::{WorkChange, WorkItem, WorkLink, WorkStatus};
use rune::TextEdit;

use crate::jobs::{local_fields, local_moment};

/// The longest title and notes, as the web's inputs allow.
pub const TITLE_MAX: usize = 80;
pub const NOTES_MAX: usize = 2_000;

/// What is typed into the dialog.
pub struct WorkForm {
    /// Whether the dialog is open.
    pub open: bool,
    /// The item being edited; `None` for a new one.
    pub id: Option<String>,
    pub title: TextEdit,
    pub notes: TextEdit,
    pub deferred: bool,
    pub can_remind: bool,
    pub reminder: TextEdit,
    /// The fields the dialog opened with, so a save sends only
    /// what the owner changed and leaves the bot's later edits alone.
    started: (String, String),
    started_reminder: String,
    /// What is wrong with what was typed, found when it was saved.
    pub error: Option<&'static str>,
}

impl Default for WorkForm {
    fn default() -> WorkForm {
        WorkForm {
            open: false,
            id: None,
            title: TextEdit::new(""),
            notes: TextEdit::new(""),
            deferred: false,
            can_remind: true,
            reminder: TextEdit::new(""),
            started: (String::new(), String::new()),
            started_reminder: String::new(),
            error: None,
        }
    }
}

impl WorkForm {
    /// An open dialog for a new item, or for editing `item`.
    pub fn opened(item: Option<&WorkItem>) -> WorkForm {
        let title = item.map_or("", |item| item.title.as_str());
        let notes = item.map_or("", |item| item.notes.as_str());
        let reminder = item
            .and_then(|item| item.reminder_at)
            .map(|at| {
                let (date, time) = local_fields(at);
                format!("{date} {time}")
            })
            .unwrap_or_default();
        WorkForm {
            open: true,
            id: item.map(|item| item.id.clone()),
            title: TextEdit::new(title),
            notes: TextEdit::new(notes),
            deferred: false,
            can_remind: item.is_none_or(|item| item.origin.is_none()),
            reminder: TextEdit::new(&reminder),
            started: (title.to_owned(), notes.to_owned()),
            started_reminder: reminder,
            error: None,
        }
    }

    /// What is too long to save, if anything.
    pub fn problem(&self) -> Option<&'static str> {
        if self.title.text.trim().chars().count() > TITLE_MAX {
            Some("A title can be at most 80 characters.")
        } else if self.notes.text.trim().chars().count() > NOTES_MAX {
            Some("Notes can be at most 2,000 characters.")
        } else {
            None
        }
    }

    /// An edited reminder, or an error if the new local time is invalid.
    pub fn reminder_change(&self, now: i64) -> Result<Option<Option<i64>>, &'static str> {
        let reminder = self.reminder.text.trim();
        if !self.can_remind || reminder == self.started_reminder {
            return Ok(None);
        }
        if reminder.is_empty() {
            return Ok(Some(None));
        }
        let time = reminder
            .split_once(' ')
            .and_then(|(date, time)| local_moment(date, time))
            .ok_or("Use YYYY-MM-DD HH:MM for the reminder.")?;
        if time <= now {
            return Err("Choose a reminder time in the future.");
        }
        Ok(Some(Some(time)))
    }

    /// For an edit, only the fields the owner changed.
    pub fn change(&self, reminder_at: Option<Option<i64>>) -> Option<WorkChange> {
        let title = self.title.text.trim();
        let notes = self.notes.text.trim();
        let change = WorkChange {
            title: (title != self.started.0.trim()).then(|| title.to_owned()),
            notes: (notes != self.started.1.trim()).then(|| notes.to_owned()),
            status: None,
            reminder_at,
        };
        (change.title.is_some() || change.notes.is_some() || reminder_at.is_some())
            .then_some(change)
    }

    /// Whether there is a title to save.
    pub fn is_complete(&self) -> bool {
        !self.title.text.trim().is_empty()
    }
}

/// How many closed items show before "Show more".
pub const CLOSED_PAGE: usize = 20;

/// Where an item came from, as the Work page filters it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkSource {
    Chat,
    Job,
    Handoff,
}

impl WorkSource {
    pub fn of(item: &WorkItem) -> WorkSource {
        match item.origin.as_ref().map(|o| o.kind.as_str()) {
            Some("job") => WorkSource::Job,
            Some(kind) if kind.starts_with("handoff") => WorkSource::Handoff,
            _ => WorkSource::Chat,
        }
    }
}

/// What the Work page shows: its search, filter, the one open item, and
/// which folded groups and long texts are unfolded.
pub struct WorkView {
    pub query: TextEdit,
    /// `None` for every source.
    pub source: Option<WorkSource>,
    /// The item shown open; one at a time.
    pub open: Option<String>,
    pub show_parked: bool,
    pub show_closed: bool,
    pub closed_shown: usize,
    /// Long prompts and notes shown whole, as "w-1:prompt".
    pub whole: HashSet<String>,
    /// How tall each prompt or notes is drawn, by the same id, so only
    /// text that runs past [`CLAMP_HEIGHT`] is held to it.
    pub heights: HashMap<String, f32>,
}

/// How tall a prompt or notes is drawn before "Show all".
pub const CLAMP_HEIGHT: f32 = 184.0;

impl Default for WorkView {
    fn default() -> WorkView {
        WorkView {
            query: TextEdit::new(""),
            source: None,
            open: None,
            show_parked: false,
            show_closed: false,
            closed_shown: CLOSED_PAGE,
            whole: HashSet::new(),
            heights: HashMap::new(),
        }
    }
}

impl WorkView {
    /// Whether the search or a filter narrows the list.
    pub fn narrowed(&self) -> bool {
        !self.query.text.trim().is_empty() || self.source.is_some()
    }

    /// Whether `item` passes the filter and the search.
    pub fn shows(&self, item: &WorkItem) -> bool {
        self.source
            .is_none_or(|source| WorkSource::of(item) == source)
            && matches(item, &self.query.text)
    }

    /// Opens `item` as a link asks: the list cleared of filters, and its
    /// group unfolded far enough to show it at `closed_at` among the closed.
    pub fn reveal(&mut self, item: &WorkItem, closed_at: Option<usize>) {
        self.query = TextEdit::new("");
        self.source = None;
        self.open = Some(item.id.clone());
        if item.status == WorkStatus::Deferred {
            self.show_parked = true;
        }
        if let Some(at) = closed_at {
            self.show_closed = true;
            self.closed_shown = self.closed_shown.max(at + 1);
        }
    }
}

/// True when the item's title, notes, result, waiting reason, id, other bot
/// or linked work has every word of `query`, ignoring case.
pub fn matches(item: &WorkItem, query: &str) -> bool {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return true;
    }
    let other = item
        .origin
        .as_ref()
        .and_then(|o| o.bot.as_ref())
        .map(|bot| bot.name.as_str());
    let text = [
        Some(item.id.as_str()),
        Some(item.title.as_str()),
        Some(item.notes.as_str()),
        item.waiting_on.as_deref(),
        item.result.as_ref().map(|r| r.text.as_str()),
        other,
        item.link.as_ref().map(|link| link.app.as_str()),
        item.link.as_ref().map(|link| link.title.as_str()),
        item.link.as_ref().and_then(|link| link.branch.as_deref()),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join("\n")
    .to_lowercase();
    words.iter().all(|word| text.contains(word.as_str()))
}

/// Open items in the page's groups, each most recently changed first.
#[derive(Default)]
pub struct OpenGroups<'a> {
    pub working: Vec<&'a WorkItem>,
    pub waiting: Vec<&'a WorkItem>,
    pub active: Vec<&'a WorkItem>,
    pub parked: Vec<&'a WorkItem>,
}

/// Running first, then those waiting, then the rest that are active, then
/// parked ones. A status this app doesn't know counts as active. Within a
/// group, as the bot ranks them: its own requests, waits and handoffs before
/// scheduled jobs, each most recently changed first.
pub fn group_open<'a>(items: impl IntoIterator<Item = &'a WorkItem>) -> OpenGroups<'a> {
    let mut recent: Vec<&WorkItem> = items.into_iter().collect();
    recent.sort_by_key(|item| {
        (
            WorkSource::of(item) == WorkSource::Job,
            std::cmp::Reverse(item.updated_at),
        )
    });
    let mut groups = OpenGroups::default();
    for item in recent {
        let group = if item.run.is_some() {
            &mut groups.working
        } else {
            match item.status {
                WorkStatus::Waiting => &mut groups.waiting,
                WorkStatus::Deferred => &mut groups.parked,
                _ => &mut groups.active,
            }
        };
        group.push(item);
    }
    groups
}

/// The line under an item's title: what it waits on, and its latest result's
/// (else its notes') first line of prose, past Markdown headings and without
/// list marks or emphasis.
pub fn summary(item: &WorkItem) -> (Option<&str>, Option<String>) {
    let waiting = (item.status == WorkStatus::Waiting)
        .then_some(item.waiting_on.as_deref())
        .flatten();
    let source = item
        .result
        .as_ref()
        .map_or(item.notes.as_str(), |r| r.text.as_str());
    let said = source
        .lines()
        .map(|line| {
            let line = line.trim_start();
            let line = ["- ", "* ", "+ ", "> "]
                .iter()
                .find_map(|mark| line.strip_prefix(mark))
                .or_else(|| {
                    let digits = line.find(|c: char| !c.is_ascii_digit())?;
                    (digits > 0).then(|| line[digits..].strip_prefix(". "))?
                })
                .unwrap_or(line);
            line.replace(['*', '_', '`'], "").trim().to_owned()
        })
        .find(|line| !line.is_empty() && !line.starts_with('#'));
    (waiting, said)
}

/// Linked work's state in words, as the web's `linkedState`: "Needs you",
/// "Running", "Rolled back".
pub fn linked_state(link: &WorkLink) -> Option<String> {
    if link.needs_owner {
        return Some("Needs you".into());
    }
    let words = link.state.as_deref()?.replace(['_', '-'], " ");
    let words = words.trim();
    let mut chars = words.chars();
    let first = chars.next()?;
    Some(first.to_uppercase().chain(chars).collect())
}

/// The address linked work opens at, when it is safe to follow, as the
/// web's `linkedHref`: an app's own scheme or the web, never script or data.
pub fn linked_href(url: Option<&str>) -> Option<&str> {
    let url = url?;
    let (scheme, rest) = url.split_once("://")?;
    let named = scheme
        .chars()
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic())
        && scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'));
    let blocked = ["javascript", "data", "vbscript", "file", "blob"]
        .iter()
        .any(|bad| scheme.eq_ignore_ascii_case(bad));
    (named && !blocked && !rest.is_empty() && !url.contains(char::is_whitespace)).then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_work_reads_in_words_and_opens_only_at_safe_addresses() {
        let link = |extra: serde_json::Value| -> WorkLink {
            let mut value = serde_json::json!({ "app": "T3 Code", "ref": "t-1", "title": "Bug" });
            for (key, field) in extra.as_object().unwrap() {
                value[key] = field.clone();
            }
            serde_json::from_value(value).unwrap()
        };
        assert_eq!(
            linked_state(&link(serde_json::json!({ "state": "rolled_back" }))).as_deref(),
            Some("Rolled back")
        );
        assert_eq!(
            linked_state(&link(
                serde_json::json!({ "state": "running", "needsOwner": true })
            ))
            .as_deref(),
            Some("Needs you")
        );
        assert_eq!(linked_state(&link(serde_json::json!({}))), None);
        assert_eq!(
            linked_href(Some("t3-thread://v2/env/t-1")),
            Some("t3-thread://v2/env/t-1")
        );
        assert_eq!(
            linked_href(Some("https://example.com/x")),
            Some("https://example.com/x")
        );
        assert_eq!(linked_href(Some("javascript://alert(1)")), None);
        assert_eq!(linked_href(Some("DATA://x")), None);
        assert_eq!(linked_href(Some("see the sidebar")), None);
        assert_eq!(linked_href(None), None);
        let found = item(
            "w-9",
            serde_json::json!({ "link": { "app": "T3 Code", "ref": "t-1", "title": "Reproduce", "branch": "fix/checkout" } }),
        );
        assert!(matches(&found, "t3 checkout"));
    }

    fn item(id: &str, extra: serde_json::Value) -> WorkItem {
        let mut value = serde_json::json!({
            "id": id, "title": id, "status": "active", "notes": "",
            "opened": { "at": 1, "by": "owner" }, "updatedAt": 1,
        });
        for (key, field) in extra.as_object().unwrap() {
            value[key] = field.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn open_items_group_by_where_they_stand_newest_change_first() {
        let items = [
            item("w-1", serde_json::json!({})),
            item("w-2", serde_json::json!({ "updatedAt": 2 })),
            item("w-3", serde_json::json!({ "status": "waiting" })),
            item(
                "w-4",
                serde_json::json!({ "status": "waiting", "run": { "startedAt": 1 } }),
            ),
            item("w-5", serde_json::json!({ "status": "deferred" })),
            // A job changed last still follows the bot's own items.
            item(
                "w-6",
                serde_json::json!({ "updatedAt": 9, "origin": { "kind": "job", "jobId": "j" } }),
            ),
        ];
        let groups = group_open(&items);
        let ids = |group: &[&WorkItem]| group.iter().map(|i| i.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(&groups.working), ["w-4"]);
        assert_eq!(ids(&groups.waiting), ["w-3"]);
        assert_eq!(ids(&groups.active), ["w-2", "w-1", "w-6"]);
        assert_eq!(ids(&groups.parked), ["w-5"]);
    }

    #[test]
    fn search_matches_every_word_across_an_item() {
        let it = item(
            "w-7",
            serde_json::json!({
                "title": "Kitchen quotes", "notes": "Ortega is fastest",
                "origin": { "kind": "handoff-sent", "handoffId": "h", "bot": { "id": "b", "name": "Researcher" } },
            }),
        );
        assert!(matches(&it, "kitchen ORTEGA"));
        assert!(matches(&it, "researcher"));
        assert!(matches(&it, "w-7"));
        assert!(!matches(&it, "kitchen plumbing"));
        assert!(matches(&it, "  "));
        assert_eq!(WorkSource::of(&it), WorkSource::Handoff);
    }

    #[test]
    fn the_summary_is_the_first_line_of_prose() {
        let it = item(
            "w-1",
            serde_json::json!({ "notes": "## What to check\n\n- **Acme** pricing\n" }),
        );
        assert_eq!(summary(&it).1.as_deref(), Some("Acme pricing"));
        let waiting = item(
            "w-2",
            serde_json::json!({ "status": "waiting", "waitingOn": "you" }),
        );
        assert_eq!(summary(&waiting), (Some("you"), None));
    }
}
