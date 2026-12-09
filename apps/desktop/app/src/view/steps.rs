//! The tools a run used: a one-line summary that unfolds into what the bot
//! did, with a link to the run's events under Settings → Activity, and the
//! decision bar a pending approval is answered with, over each call's
//! arguments. In a chat the dock on the composer holds that bar, so the
//! steps only mark that one waits.
//!
//! Mirrors `apps/web/src/domains/approvals/presentation/tool-steps.tsx` and
//! `tool-decision.tsx`, and the `.steps`, `.step` and `.decision` rules in
//! `chat.css`.

use std::f32::consts::FRAC_PI_2;

use raphie_core::contracts::{Channel, Decision, Scope, SessionApproval};
use std::collections::HashMap;

use raphie_core::projections::{
    ApprovalState, StepState, ToolStep, approval_state, format_duration, pretty, step_state,
};
use raphie_core::tool_phrases::{
    is_plumbing, service_name, steps_summary, tool_phrase, tool_words,
};
use rune::{El, Icon, LiveRegion, ScrollSpec, Span, TextCase, col, el, icon, row, text};
use rune_kit::Loader;

use super::Look;
use crate::format;
use crate::icons;
use crate::state::Ui;
use crate::theme::{Theme, font, mono};
use crate::widgets::{CornerInk, Kind, Size, button, copy_corner, just_copied, pressable};

/// One run's tool activity, as the conversation shows it.
pub struct Run<'a> {
    /// The turn the run answers; its id keys the block.
    pub turn_id: &'a str,
    pub steps: &'a [ToolStep],
    /// What the run is doing right now, with how long it has been going.
    /// `None` once the run has finished.
    pub working: Option<Working>,
    /// Whether a pending approval is decided here. In a chat, the dock on
    /// the composer decides it, and the steps only mark that it waits.
    pub decide: bool,
    /// Whether what the bot said before each call shows with it. A running
    /// turn shows its words above the steps instead.
    pub notes: bool,
}

pub struct Working {
    pub label: String,
    pub elapsed: String,
}

/// The owner's name for each of the selected bot's saved connections, by id.
pub fn connection_names(s: &Ui) -> HashMap<String, String> {
    s.model
        .bot_id
        .as_ref()
        .and_then(|bot_id| s.model.mcp.get(bot_id))
        .map(|items| {
            items
                .iter()
                .map(|connection| (connection.id.clone(), connection.name.clone()))
                .collect()
        })
        .unwrap_or_default()
}

/// The owner's name for the connection a step's tool came from.
fn named<'a>(names: &'a HashMap<String, String>, step: &ToolStep) -> Option<&'a str> {
    step.connection
        .as_ref()
        .and_then(|id| names.get(id))
        .map(String::as_str)
}

/// Settled work is one quiet line in the bot's words; unfolding it lists
/// what the bot did, with a link to the run's events in Activity for the
/// tools, arguments and results. A pending approval decided here forces the
/// tools open because the owner decides on their arguments.
pub fn tool_steps(s: &Ui, run: &Run, now: i64, look: &Look) -> Option<El> {
    let working = run.working.is_some();
    let needs_you = run
        .steps
        .iter()
        .any(|step| step_state(step, now, working) == StepState::Pending);
    let names = connection_names(s);
    // How the bot works shows only in the details, unless it went wrong.
    let did: Vec<&ToolStep> = run
        .steps
        .iter()
        .filter(|step| !is_plumbing(step) || step_state(step, now, working) != StepState::Done)
        .collect();
    if !working && !needs_you && did.is_empty() {
        // Nothing to summarize: what the bot said on the way is all there is.
        return said_only(run, look);
    }
    let deciding = needs_you && run.decide;
    let expanded = deciding || s.open_runs.contains(run.turn_id);
    let mut block = col()
        .key(format!("rd-steps-{}", run.turn_id))
        .role("group")
        .label("Tool activity")
        .w_full()
        .child(header(run, &did, &names, needs_you, expanded, look));
    if expanded && !run.steps.is_empty() {
        block = block.child(if deciding {
            technical(s, run, now, look).mt(6.0)
        } else {
            detail(run, &did, &names, now, look)
        });
    }
    // Screen readers hear a run start to need the owner.
    if needs_you {
        block = block.live_region(LiveRegion::Polite);
    }
    Some(block)
}

/// What the bot did, each with what it said first, then the link to the
/// run's events in Activity (the web's `.steps-detail`).
fn detail(
    run: &Run,
    did: &[&ToolStep],
    names: &HashMap<String, String>,
    now: i64,
    look: &Look,
) -> El {
    let t = &look.theme;
    let working = run.working.is_some();
    let mut list = col().w_full().gap(8.0);
    for step in run.steps {
        if let (true, Some(note)) = (run.notes, &step.note) {
            list = list.child(
                text(note.clone())
                    .key(format!("rd-step-note-{}", step.id))
                    .font(font(13.0, 400.0).italic())
                    .color(t.muted_foreground)
                    .wrap()
                    .selectable(true),
            );
        }
        if !did.iter().any(|d| d.id == step.id) {
            continue;
        }
        let state = step_state(step, now, working);
        let mut item = col().key(format!("rd-did-{}", step.id)).w_full().gap(1.0);
        // One thing done is already the header's line.
        if did.len() > 1 {
            item = item.child(
                text(tool_phrase(step, named(names, step)))
                    .font(font(13.0, 400.0))
                    .color(t.foreground)
                    .wrap(),
            );
        }
        if let Some(note) = did_note(step, state, named(names, step), now) {
            let ink = match state {
                StepState::Pending => t.attention,
                StepState::Uncertain | StepState::Rejected => t.error,
                _ => t.muted_foreground,
            };
            item = item.child(text(note).font(font(12.0, 400.0)).color(ink).wrap());
        }
        list = list.child(item);
    }
    // A step that went wrong is the one worth opening in Activity.
    let wrong = run.steps.iter().find(|step| {
        matches!(
            step_state(step, now, working),
            StepState::Uncertain | StepState::Rejected
        )
    });
    let label = if wrong.is_some() {
        "See what happened in activity"
    } else {
        "View in activity"
    };
    let run_id = run.turn_id.to_owned();
    let step = wrong.map(|step| {
        step.approval
            .as_ref()
            .map_or_else(|| step.id.clone(), |approval| approval.id.clone())
    });
    let link = row()
        .key(format!("rd-steps-activity-{}", run.turn_id))
        .role("link")
        .label(label)
        .gap(4.0)
        .center_y()
        .focusable(true)
        .focus_ring(2.0, 2.0, t.accent)
        .child(
            text(label)
                .font(font(12.0, 400.0))
                .color(t.muted_foreground)
                // One span over the whole label draws the underline.
                .spans(vec![
                    Span::new(0, label.len()).underline(t.muted_foreground),
                ])
                .a11y_hidden(),
        )
        .child(
            icon(&icons::ARROW_RIGHT, 12.0)
                .color(t.muted_foreground)
                .a11y_hidden(),
        )
        .on_press(move |s: &mut Ui| s.open_run_activity(&run_id, step.clone()));
    col()
        .w_full()
        .gap(8.0)
        .mt(4.0)
        .ml(7.0)
        .pl(13.0)
        .border_sides([0.0, 0.0, 0.0, 1.0], t.border)
        .child(list)
        .child(row().child(link))
}

/// What the bot said on the way, when its steps were only how it works
/// (the web's `.steps-said-only`); nothing when it said nothing.
fn said_only(run: &Run, look: &Look) -> Option<El> {
    let t = &look.theme;
    let notes: Vec<&String> = if run.notes {
        run.steps
            .iter()
            .filter_map(|step| step.note.as_ref())
            .collect()
    } else {
        Vec::new()
    };
    if notes.is_empty() {
        return None;
    }
    let mut block = col()
        .key(format!("rd-steps-{}", run.turn_id))
        .role("group")
        .label("Tool activity")
        .w_full()
        .gap(6.0);
    for note in notes {
        block = block.child(
            text(note.clone())
                .font(font(13.0, 400.0).italic())
                .color(t.muted_foreground)
                .wrap()
                .selectable(true),
        );
    }
    Some(block)
}

/// What the owner may want to know about one thing the bot did: the
/// service and tool it used, and anything about it that was not routine.
fn did_note(step: &ToolStep, state: StepState, service: Option<&str>, now: i64) -> Option<String> {
    let approval = step.approval.as_ref();
    let used = (step.server.is_some() || step.connection.is_some())
        .then(|| format!("{} · {}", service_name(step, service), tool_words(step)));
    let how = match state {
        StepState::Pending => Some("needs your approval"),
        StepState::Uncertain => Some("outcome unknown"),
        StepState::Rejected => Some(
            if approval.is_some_and(|a| approval_state(a, now) == ApprovalState::Expired) {
                "approval expired"
            } else {
                "you declined"
            },
        ),
        StepState::Running => Some("in progress"),
        // Only a decision the owner made is worth repeating to them.
        StepState::Done
            if approval.is_some_and(|a| a.decided_via.is_some() || a.decided_app.is_some()) =>
        {
            Some("you approved")
        }
        StepState::Done => None,
    };
    let notes: Vec<String> = used.into_iter().chain(how.map(str::to_owned)).collect();
    (!notes.is_empty()).then(|| notes.join(" · "))
}

/// Every tool call with its arguments, result and timing.
fn technical(s: &Ui, run: &Run, now: i64, look: &Look) -> El {
    let mut list = col().w_full();
    for (index, step) in run.steps.iter().enumerate() {
        let last = index + 1 == run.steps.len();
        list = list.child(step_row(s, step, last, now, run, look));
    }
    list
}

/// "Updated a work item and searched Jira", "Checking Jira…  12s elapsed"
/// or "Waiting for your approval": press it to unfold what the bot did.
fn header(
    run: &Run,
    did: &[&ToolStep],
    names: &HashMap<String, String>,
    needs_you: bool,
    expanded: bool,
    look: &Look,
) -> El {
    let t = &look.theme;
    let count = run.steps.len();
    let label = if needs_you && run.decide {
        "Waiting for your approval".to_owned()
    } else if needs_you {
        "Needs your approval".to_owned()
    } else if let Some(working) = &run.working {
        working.label.clone()
    } else {
        // Settled work says what the bot did, in its words; the details keep
        // the tools, arguments and timings.
        steps_summary(did.iter().copied(), |step| {
            named(names, step).map(str::to_owned)
        })
    };
    // From the first step's start to the last step's end, on hover.
    let first = run.steps.first().map_or(0, |step| step.started_at);
    let last = run
        .steps
        .iter()
        .map(|step| step.done_at.unwrap_or(step.started_at))
        .max()
        .unwrap_or(first);
    let tools = if count == 1 { "tool" } else { "tools" };
    let timing = format!("{count} {tools} · {}", format_duration(last - first));
    let ink = if needs_you {
        t.attention
    } else {
        t.muted_foreground
    };
    let lead = if needs_you {
        icon(&icons::SHIELD_QUESTION_MARK, 14.0).color(ink)
    } else if run.working.is_some() {
        Loader::new().size(14.0).color(ink).build(&look.kit)
    } else {
        // A quiet dot: settled work needs nothing from the owner.
        el().size(6.0, 6.0).mx(4.0).radius(3.0).fill(t.accent)
    };
    let weight = if needs_you { 560.0 } else { 400.0 };
    let mut header = row()
        .key(format!("rd-steps-toggle-{}", run.turn_id))
        .role("button")
        .label(label.clone())
        .pl(2.0)
        .pr(6.0)
        .py(3.0)
        .gap(7.0)
        .center_y()
        .radius(6.0)
        .child(lead.a11y_hidden())
        .child(
            text(label)
                .font(font(13.0, weight))
                .color(ink)
                .a11y_hidden(),
        );
    if run.working.is_none() && !needs_you {
        header = header.help(timing);
    }
    if let (Some(working), false) = (&run.working, needs_you) {
        header = header.child(
            text(format!("{} elapsed", working.elapsed))
                .font(font(11.5, 400.0))
                .color(t.faint)
                .a11y_hidden(),
        );
    }
    // Nothing to unfold without steps, and nothing to fold while one of
    // them waits for the owner's decision here.
    let foldable = count > 0 && !(needs_you && run.decide);
    if foldable {
        let turn_id = run.turn_id.to_owned();
        header = header
            .child(
                icon(&icons::CHEVRON_RIGHT, 14.0)
                    .color(ink)
                    // Points right when folded, down when unfolded.
                    .icon_rotation(if expanded { FRAC_PI_2 } else { 0.0 })
                    .a11y_hidden(),
            )
            .hover(t.hover.alpha(0.6))
            .focus_ring(2.0, 2.0, t.accent)
            .on_press(move |s: &mut Ui| Ui::toggle(&mut s.open_runs, &turn_id));
    }
    // A row keeps the header as wide as its text, not the whole column.
    row().w_full().child(header)
}

/// One tool call: its state icon in the left gutter, details on the right.
fn step_row(s: &Ui, step: &ToolStep, last: bool, now: i64, run: &Run, look: &Look) -> El {
    let t = &look.theme;
    let state = step_state(step, now, run.working.is_some());
    // A step waiting for a decision made here.
    let deciding = state == StepState::Pending && run.decide;
    let approval = step.approval.as_ref();

    // The icon and its colours say how the step went.
    let (glyph, ink, fill): (Option<&'static Icon>, _, _) = match state {
        StepState::Pending => (
            Some(&icons::SHIELD_QUESTION_MARK),
            t.attention,
            t.attention_soft,
        ),
        StepState::Running => (None, t.muted_foreground, t.muted),
        StepState::Done => (Some(&icons::CHECK), t.accent, t.accent_soft),
        StepState::Rejected => (Some(&icons::X), t.error, t.muted),
        StepState::Uncertain => (Some(&icons::CIRCLE_ALERT), t.error, t.muted),
    };
    let badge = match glyph {
        Some(glyph) => icon(glyph, 13.0).color(ink),
        // A running step spins.
        None => Loader::new().size(13.0).color(ink).build(&look.kit),
    };
    let mut gutter = col().w(20.0).items_center().child(
        row()
            .size(20.0, 20.0)
            .mt(1.0)
            .center()
            .radius(10.0)
            .fill(fill)
            .child(badge.a11y_hidden()),
    );
    if !last {
        // The line that joins this step to the next one.
        gutter = gutter.child(el().w(1.0).grow(1.0).fill(t.border));
    }

    let status = match (state, approval) {
        (StepState::Pending, _) => "needs approval".to_owned(),
        (StepState::Uncertain, _) => "outcome unknown".to_owned(),
        (_, Some(approval)) => decided(approval, now),
        (StepState::Done, None) => match step.done_at {
            Some(done_at) => format_duration(done_at - step.started_at),
            None => "finished".to_owned(),
        },
        _ => "running".to_owned(),
    };
    let mut name = row().gap(6.0).center_y().grow(1.0).min_w(0.0);
    if step.server.is_some() || step.connection.is_some() {
        let service = step
            .connection
            .as_ref()
            .and_then(|id| connection_names(s).remove(id));
        name = name.child(
            text(service_name(step, service.as_deref()))
                .font(font(13.0, 400.0))
                .color(t.muted_foreground),
        );
    }
    name = name.child(text(step.tool.clone()).font(mono(12.0)).color(t.foreground));
    let step_id = step.id.clone();
    let summary = row()
        .key(format!("rd-step-toggle-{}", step.id))
        .role("button")
        .label(format!("{} {status}", step.tool))
        .w_full()
        .min_h(22.0)
        .gap(10.0)
        .center_y()
        .radius(6.0)
        .child(name)
        .child(
            text(status)
                .font(font(11.5, 400.0))
                .color(if state == StepState::Pending {
                    t.attention
                } else {
                    t.faint
                }),
        )
        .on_press(move |s: &mut Ui| Ui::toggle(&mut s.open_steps, &step_id));

    let mut body = col().grow(1.0).min_w(0.0).pb(8.0).child(summary);
    // A step waiting for the owner's decision here always shows what it
    // would run.
    let open = deciding || s.open_steps.contains(&step.id);
    if open {
        // The approval holds the exact arguments; the journal's copy may be cut.
        let args = approval
            .map(|approval| approval.arguments_json.as_str())
            .or(step.args.as_deref());
        if let Some(args) = args {
            body = body.child(section_label("Arguments", t)).child(code_box(
                s,
                &format!("rd-step-args-{}", step.id),
                pretty(args),
                t,
            ));
        }
        if let Some(result) = &step.result {
            body = body.child(section_label("Result", t)).child(code_box(
                s,
                &format!("rd-step-result-{}", step.id),
                result.clone(),
                t,
            ));
        }
        if state == StepState::Uncertain {
            body = body.child(
                text("This action may have executed. Check the external service before asking again.")
                    .font(font(12.5, 400.0))
                    .color(t.attention)
                    .wrap()
                    .mt(8.0)
                    .live_region(LiveRegion::Polite),
            );
        }
    }
    if let (true, Some(approval)) = (deciding, approval) {
        body = body.child(decision(
            approval,
            s.model.deciding.contains(&approval.id),
            t,
        ));
    }
    row()
        .key(format!("rd-step-{}", step.id))
        .w_full()
        .gap(10.0)
        .child(gutter)
        .child(body)
}

/// "approved via telegram", "approved via desktop app", "rejected", "expired".
fn decided(approval: &SessionApproval, now: i64) -> String {
    let outcome = match approval_state(approval, now) {
        ApprovalState::Pending => "pending",
        ApprovalState::Approved => "approved",
        ApprovalState::Rejected => "rejected",
        ApprovalState::Expired => "expired",
        ApprovalState::Uncertain => "uncertain",
    };
    let via = match approval.decided_via {
        _ if approval.decided_app.as_deref() == Some("desktop") => " via desktop app",
        Some(Channel::Web) => " via web",
        Some(Channel::Discord) => " via discord",
        Some(Channel::Telegram) => " via telegram",
        Some(Channel::Unknown) | None => "",
    };
    format!("{outcome}{via}")
}

/// "ARGUMENTS", "RESULT".
fn section_label(label: &str, t: &Theme) -> El {
    text(label)
        .font(font(11.0, 400.0).tracking(0.6))
        .color(t.faint)
        // Drawn in capitals; screen readers get the word as written.
        .text_case(TextCase::Uppercase)
        .mt(8.0)
        .mb(4.0)
}

/// Monospaced text in a bordered box that scrolls once it is tall, with Copy
/// in its top right corner (the web's `CodeBlock` with `copy`).
pub(crate) fn code_box(s: &Ui, key: &str, content: String, t: &Theme) -> El {
    let copy_key = format!("{key}-copy");
    let copied = just_copied(s, &copy_key);
    let corner = copy_corner(CornerInk::of(t), copied, &copy_key, content.clone());
    col()
        .key(key)
        .w_full()
        .child(
            col()
                .key(format!("{key}-scroll"))
                .w_full()
                .max_h(260.0)
                .scroll(ScrollSpec {
                    stick_bottom: false,
                })
                .radius(8.0)
                .fill(t.card)
                .border(1.0, t.border)
                .child(
                    text(content)
                        .font(mono(12.0))
                        .color(t.foreground)
                        .selectable(true)
                        .selection_color(t.selection())
                        .wrap_anywhere()
                        // Room on the right for Copy.
                        .pl(12.0)
                        .pr(36.0)
                        .py(10.0),
                ),
        )
        .child(corner)
}

/// When the approval expires, and the answers (the web's `.decision`).
pub(crate) fn decision(approval: &SessionApproval, deciding: bool, t: &Theme) -> El {
    // Each closure needs its own copy of the id (see `learning-rust.md`,
    // "Cloning on purpose").
    let reject_id = approval.id.clone();
    let approve_id = approval.id.clone();
    let mut bar = row()
        .key(format!("rd-approval-{}", approval.id))
        .role("group")
        .label(format!(
            "Approval needed: {} {}",
            approval.server, approval.tool
        ))
        .w_full()
        .mt(10.0)
        .px(12.0)
        .py(10.0)
        .gap(8.0)
        .flex_wrap()
        .center_y()
        .radius(10.0)
        .fill(t.card)
        .border(1.0, t.attention_soft)
        .child(
            text(format!("Expires {}", format::clock(approval.expires_at)))
                .font(font(12.0, 400.0))
                .color(t.muted_foreground)
                .grow(1.0),
        )
        .child(pressable(
            button(t, Kind::Outline, Size::Small, Some(&icons::X), "Reject")
                .key(format!("rd-reject-{}", approval.id)),
            !deciding,
            move |s: &mut Ui| s.decide(&reject_id, Decision::Rejected, Scope::Once),
        ))
        .child(pressable(
            button(
                t,
                Kind::Primary,
                Size::Small,
                Some(&icons::CHECK),
                "Approve once",
            )
            .key(format!("rd-approve-{}", approval.id)),
            !deciding,
            move |s: &mut Ui| s.decide(&approve_id, Decision::Approved, Scope::Once),
        ));
    // Commands can also be allowed for the rest of the conversation.
    if approval.allows_session_scope() {
        let session_id = approval.id.clone();
        bar = bar.child(pressable(
            button(
                t,
                Kind::Outline,
                Size::Small,
                Some(&icons::SHIELD_CHECK),
                "Approve for session",
            )
            .key(format!("rd-approve-session-{}", approval.id))
            .help(format!(
                "Allow these exact arguments for {} in this bot conversation: {}",
                approval.tool, approval.arguments_json
            )),
            !deciding,
            move |s: &mut Ui| s.decide(&session_id, Decision::Approved, Scope::Session),
        ));
    }
    bar
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approval(extra: &str) -> SessionApproval {
        serde_json::from_str(&format!(
            r#"{{"id": "a", "server": "fixture", "tool": "execute",
                "argumentsJson": "{{}}", "createdAt": 0, "expiresAt": 1,
                "status": "approved", "execution": "done"{extra}}}"#
        ))
        .expect("an approval")
    }

    #[test]
    fn a_decision_names_the_app_or_channel_it_came_from() {
        // The desktop app reaches Raphie through the web host, so its
        // decisions arrive as `web`; the host marks them as the app's.
        let desktop = approval(r#", "decidedVia": "web", "decidedApp": "desktop""#);
        assert_eq!(decided(&desktop, 0), "approved via desktop app");
        assert_eq!(
            decided(&approval(r#", "decidedVia": "web""#), 0),
            "approved via web"
        );
        assert_eq!(
            decided(&approval(r#", "decidedVia": "telegram""#), 0),
            "approved via telegram"
        );
        // Full access approves without anyone deciding.
        assert_eq!(decided(&approval(""), 0), "approved");
    }
}
