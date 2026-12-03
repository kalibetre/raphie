//! What a bot did with its tools, in its own words: what it did, and what
//! it is doing while a tool runs.
//!
//! Mirrors `apps/web/src/domains/conversations/application/tool-phrases.ts`.

use crate::projections::ToolStep;

/// A built-in tool's phrases: what the bot did, and what it is doing.
fn phrases(tool: &str) -> Option<(&'static str, &'static str)> {
    Some(match tool {
        "memory_retain" => (
            "Noted something to remember",
            "Noting something to remember",
        ),
        "memory_revise" => ("Updated a note", "Updating a note"),
        "memory_forget" => ("Forgot a note", "Forgetting a note"),
        "memory_recall" => ("Checked what I remember", "Checking what I remember"),
        "memory_reflect" => (
            "Thought over what I remember",
            "Thinking over what I remember",
        ),
        "schedule_create" => ("Scheduled a job", "Scheduling a job"),
        "schedule_update" => ("Updated a scheduled job", "Updating a scheduled job"),
        "schedule_delete" => ("Removed a scheduled job", "Removing a scheduled job"),
        "schedule_list" => ("Checked the schedule", "Checking the schedule"),
        "work_open" => (
            "Started keeping track of this",
            "Starting to keep track of this",
        ),
        "work_update" => ("Updated a work item", "Updating a work item"),
        "work_close" => ("Closed a work item", "Closing a work item"),
        "work_start" => ("Started on it in the background", "Starting on it"),
        "work_read" => ("Checked a work item", "Checking a work item"),
        "work_list" => ("Checked my work items", "Checking my work items"),
        "web_search" => ("Searched the web", "Searching the web"),
        "read_document" => ("Read a document", "Reading a document"),
        "send_file" => ("Sent a file", "Sending a file"),
        "send_to_channel" => ("Sent it to your chat", "Sending it to your chat"),
        "read_skill" => ("Read a skill", "Reading a skill"),
        "save_skill" => ("Saved a skill", "Saving a skill"),
        "handoff_create" => ("Handed off a task", "Handing off a task"),
        "handoff_follow_up" => ("Followed up on a handoff", "Following up on a handoff"),
        "handoff_list" | "handoff_read" => {
            ("Checked on handed-off work", "Checking on handed-off work")
        }
        "update_owner_profile" => (
            "Updated what I know about you",
            "Updating what I know about you",
        ),
        "update_personality" => ("Updated my personality", "Updating my personality"),
        "update_instructions" => ("Updated my instructions", "Updating my instructions"),
        "save_rule" => ("Updated my standing rules", "Updating my standing rules"),
        "workspace_exec" | "bash" => ("Ran a command", "Running a command"),
        _ => return None,
    })
}

/// Whether the step used one of the bot's own tools, not a connected one.
fn built_in(step: &ToolStep) -> bool {
    step.server.is_none() && step.connection.is_none()
}

/// A built-in tool's phrases, if the step used one that has them.
fn own(step: &ToolStep) -> Option<(&'static str, &'static str)> {
    built_in(step).then(|| phrases(&step.tool)).flatten()
}

/// Tools that are how the bot works, not what it did for the owner: finding
/// its own tools, and asking. `show_card` is gone, but replies from before UI
/// blocks still list it. Their details stay with the technical ones.
pub fn is_plumbing(step: &ToolStep) -> bool {
    built_in(step)
        && matches!(
            step.tool.as_str(),
            "tool_search" | "show_card" | "ask_owner"
        )
}

/// A connected service's tool, sorted by what it does from the words in its
/// name: what it did, and what it is doing. Anything else just used the
/// service.
fn service_kind(step: &ToolStep) -> Option<(&'static str, &'static str)> {
    const KINDS: [(&[&str], &str, &str); 7] = [
        (
            &["search", "query", "find", "lookup"],
            "Searched",
            "Searching",
        ),
        (
            &[
                "list", "get", "read", "fetch", "view", "show", "describe", "check", "skills",
            ],
            "Checked",
            "Checking",
        ),
        (
            &["create", "add", "new", "insert", "upload"],
            "Added to",
            "Adding to",
        ),
        (
            &[
                "update",
                "edit",
                "set",
                "modify",
                "rename",
                "move",
                "label",
                "mark",
                "apply",
                "configure",
            ],
            "Updated",
            "Updating",
        ),
        (
            &["delete", "remove", "trash", "archive", "unlink", "cancel"],
            "Cleaned up",
            "Cleaning up",
        ),
        (
            &[
                "send", "post", "reply", "comment", "forward", "publish", "share",
            ],
            "Sent to",
            "Sending to",
        ),
        (
            &["launch", "start", "spawn", "dispatch"],
            "Started work in",
            "Starting work in",
        ),
    ];
    let tool = step.tool.to_lowercase();
    let words: Vec<&str> = tool.split(|c: char| !c.is_ascii_alphanumeric()).collect();
    KINDS
        .iter()
        .find(|(names, _, _)| words.iter().any(|word| names.contains(word)))
        .map(|(_, done, doing)| (*done, *doing))
}

/// The service's name: the owner's name for the connection, or else its
/// namespace in words.
pub fn service_name(step: &ToolStep, named: Option<&str>) -> String {
    if let Some(named) = named {
        return named.to_owned();
    }
    let raw = step.server.as_deref().unwrap_or("a connected service");
    let mut chars = raw.chars();
    match chars.next() {
        Some(first) => first
            .to_uppercase()
            .chain(chars)
            .collect::<String>()
            .replace('_', " "),
        None => String::new(),
    }
}

/// One tool step in words: what the bot did.
pub fn tool_phrase(step: &ToolStep, service: Option<&str>) -> String {
    if let Some((done, _)) = own(step) {
        return done.to_owned();
    }
    if built_in(step) {
        return format!("Used {}", step.tool);
    }
    let name = service_name(step, service);
    match service_kind(step) {
        Some((done, _)) => format!("{done} {name}"),
        None => format!("Used {name}"),
    }
}

/// One running tool step in words: what the bot is doing.
pub fn tool_doing(step: &ToolStep, service: Option<&str>) -> String {
    if let Some((_, doing)) = own(step) {
        return doing.to_owned();
    }
    if is_plumbing(step) {
        return "Getting ready".to_owned();
    }
    if built_in(step) {
        return format!("Using {}", step.tool);
    }
    let name = service_name(step, service);
    match service_kind(step) {
        Some((_, doing)) => format!("{doing} {name}"),
        None => format!("Using {name}"),
    }
}

/// A connected tool's own name in words, without its namespace or a length
/// hash.
pub fn tool_words(step: &ToolStep) -> String {
    let tool = step.tool.as_str();
    // A name cut to fit ends in `_` and eight hex digits.
    let tool = match tool.len().checked_sub(9) {
        Some(at)
            if tool.is_char_boundary(at)
                && tool[at..].starts_with('_')
                && tool[at + 1..]
                    .chars()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) =>
        {
            &tool[..at]
        }
        _ => tool,
    };
    tool.split(['_', '-'])
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// A finished turn's tools in one line: each distinct phrase once, in order,
/// the first two named and the rest counted. `service` gives the owner's
/// name for a step's connection.
pub fn steps_summary<'a>(
    steps: impl IntoIterator<Item = &'a ToolStep>,
    service: impl Fn(&ToolStep) -> Option<String>,
) -> String {
    let mut said: Vec<String> = Vec::new();
    for step in steps {
        let phrase = tool_phrase(step, service(step).as_deref());
        if !said.contains(&phrase) {
            said.push(phrase);
        }
    }
    // Later phrases continue the sentence, so they start in lower case.
    for phrase in said.iter_mut().skip(1) {
        let mut chars = phrase.chars();
        if let Some(first) = chars.next() {
            *phrase = first.to_lowercase().chain(chars).collect();
        }
    }
    if said.len() <= 2 {
        said.join(" and ")
    } else {
        format!("{} and {} more", said[..2].join(", "), said.len() - 2)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(tool: &str) -> ToolStep {
        ToolStep {
            id: tool.into(),
            connection: None,
            server: None,
            tool: tool.into(),
            started_at: 0,
            done_at: None,
            args: None,
            result: None,
            failed: false,
            approval: None,
            note: None,
        }
    }

    fn connected(tool: &str) -> ToolStep {
        ToolStep {
            connection: Some("id".into()),
            ..step(tool)
        }
    }

    fn served(tool: &str, server: &str) -> ToolStep {
        ToolStep {
            server: Some(server.into()),
            ..step(tool)
        }
    }

    #[test]
    fn built_in_tools_say_what_the_bot_did_and_is_doing() {
        assert_eq!(
            tool_phrase(&step("schedule_update"), None),
            "Updated a scheduled job"
        );
        assert_eq!(
            tool_phrase(&step("memory_retain"), None),
            "Noted something to remember"
        );
        assert_eq!(tool_doing(&step("web_search"), None), "Searching the web");
    }

    #[test]
    fn a_connected_tool_says_what_it_did_in_the_service_the_owner_named() {
        let list = connected("t3_thread_list");
        assert_eq!(tool_phrase(&list, Some("T3 Code")), "Checked T3 Code");
        assert_eq!(tool_doing(&list, Some("T3 Code")), "Checking T3 Code");
        assert_eq!(
            tool_phrase(&connected("t3_thread_launch"), Some("T3 Code")),
            "Started work in T3 Code"
        );
        assert_eq!(
            tool_phrase(&connected("search"), Some("Executor")),
            "Searched Executor"
        );
        assert_eq!(
            tool_phrase(&served("create_draft", "gmail"), None),
            "Added to Gmail"
        );
        assert_eq!(
            tool_phrase(&served("execute", "executor"), None),
            "Used Executor"
        );
        assert_eq!(tool_phrase(&step("mystery"), None), "Used mystery");
    }

    #[test]
    fn a_connected_tools_own_name_reads_as_words_without_a_length_hash() {
        assert_eq!(tool_words(&step("t3_thread_list")), "t3 thread list");
        assert_eq!(
            tool_words(&step("list_scheduled_tasks_a1b2c3d4")),
            "list scheduled tasks"
        );
    }

    #[test]
    fn finding_tools_and_showing_cards_are_how_the_bot_works() {
        assert!(is_plumbing(&step("tool_search")));
        assert!(is_plumbing(&step("show_card")));
        assert!(!is_plumbing(&served("show_card", "x")));
        assert!(!is_plumbing(&step("web_search")));
    }

    #[test]
    fn a_summary_says_each_thing_once_and_counts_past_the_second() {
        let none = |_: &ToolStep| None;
        assert_eq!(
            steps_summary(&[step("memory_retain"), step("memory_retain")], none),
            "Noted something to remember"
        );
        assert_eq!(
            steps_summary(&[step("web_search"), step("memory_retain")], none),
            "Searched the web and noted something to remember"
        );
        assert_eq!(
            steps_summary(
                &[
                    step("schedule_update"),
                    step("memory_retain"),
                    step("web_search"),
                    step("read_document"),
                ],
                none
            ),
            "Updated a scheduled job, noted something to remember and 2 more"
        );
        assert_eq!(
            steps_summary(
                &[connected("t3_thread_list"), connected("t3_thread_read")],
                |_| Some("T3 Code".into())
            ),
            "Checked T3 Code"
        );
    }
}
