//! A new conversation: the bot's empty desk, who it is, and work it can
//! take on, starting with its own skills.
//! Choosing one puts the request in the composer to edit and send; nothing
//! is sent until the owner sends it.
//!
//! Mirrors `apps/web/src/domains/conversations/presentation/welcome.tsx` and
//! the `.welcome` rules in `chat.css`.

use rune::{El, Icon, Tx, col, icon, row, text};

use super::Look;
use crate::avatar::{RAPHIE_FACE, bot_avatar};
use crate::icons;
use crate::state::Ui;
use crate::theme::{Theme, font};
use crate::widgets::{centered, one_line};

/// One card: its icon, title, detail and the request it puts in the
/// composer (the web's `WelcomeJob`).
#[derive(Clone)]
pub struct Job {
    pub glyph: &'static Icon,
    pub title: String,
    pub detail: String,
    pub request: String,
}

/// General work, for a bot with fewer than three skills, as on the web.
const GENERAL: [(&Icon, &str, &str, &str); 3] = [
    (
        &icons::CALENDAR_CLOCK,
        "Send me a morning briefing",
        "Your day, every morning",
        "Send me a short briefing of my day every morning.",
    ),
    (
        &icons::MAIL,
        "Keep an eye on my inbox",
        "Draft replies for my OK",
        "Keep an eye on my inbox and draft replies for me to check before anything is sent.",
    ),
    (
        &icons::SEARCH,
        "Research something",
        "And write it up",
        "Research this for me and write up what you find: ",
    ),
];

const THINK: (&Icon, &str, &str, &str) = (
    &icons::MESSAGE_SQUARE,
    "Help me think something through",
    "No setup needed",
    "Help me think something through: ",
);

/// Cards shown: the bot's first skills, topped up with general work.
const SHOWN: usize = 4;

fn job((glyph, title, detail, request): (&'static Icon, &str, &str, &str)) -> Job {
    Job {
        glyph,
        title: title.to_owned(),
        detail: detail.to_owned(),
        request: request.to_owned(),
    }
}

/// Four cards for this bot: up to three of its skills (name, description),
/// in the order the bot lists them, then general work to fill, and thinking
/// something through last. A bot without skills gets the general four. The
/// web's `welcomeJobs`.
pub fn jobs<'a>(skills: impl IntoIterator<Item = (&'a str, &'a str)>) -> Vec<Job> {
    let mut cards: Vec<Job> = skills
        .into_iter()
        .take(SHOWN - 1)
        .map(|(name, description)| Job {
            glyph: &icons::SPARKLES,
            title: skill_title(name),
            detail: first_sentence(description),
            request: format!("/{name} "),
        })
        .collect();
    let fill = SHOWN - 1 - cards.len();
    cards.extend(GENERAL.into_iter().take(fill).map(job));
    cards.push(job(THINK));
    cards
}

/// "weekly-report" as "Weekly report".
pub fn skill_title(name: &str) -> String {
    let words = name
        .split(['-', '_'])
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = words.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// A description's first sentence, without its full stop. A sentence ends
/// where the next starts with a capital, so "e.g. for" stays whole.
pub fn first_sentence(description: &str) -> String {
    let text = description.trim();
    let mut end = text.len();
    for (i, c) in text.char_indices() {
        if !matches!(c, '.' | '!' | '?') {
            continue;
        }
        let rest = &text[i + c.len_utf8()..];
        let next = rest.trim_start();
        if next.len() < rest.len() && next.starts_with(|n: char| n.is_ascii_uppercase()) {
            end = i + c.len_utf8();
            break;
        }
    }
    let sentence = text[..end].strip_suffix('.').unwrap_or(&text[..end]);
    if sentence.is_empty() {
        "A skill".to_owned()
    } else {
        sentence.to_owned()
    }
}

/// Below this width the jobs stack in one column, as on the web.
const TWO_COLUMNS: f32 = 520.0;

pub fn welcome(s: &Ui, look: &Look) -> El {
    let t = &look.theme;
    let bot = s.model.selected_bot();
    let bot_id = bot.map_or(RAPHIE_FACE, |b| b.id.as_str());
    // Who the bot is, while its profile is still loading.
    let heading = bot
        .map(|b| b.name.trim())
        .filter(|name| !name.is_empty())
        .unwrap_or("I’m ready when you are.");
    let lede = bot
        .map(|b| b.description.trim())
        .filter(|description| !description.is_empty())
        .unwrap_or("Give me something to look after, or just ask.");
    let cards = jobs(
        s.usable_skills()
            .map(|skill| (skill.name.as_str(), skill.description.as_str())),
    );
    // The pane beside the roster, less its padding, up to the jobs' width.
    let pane = s.main_width();
    let room = (pane - 64.0).clamp(0.0, 560.0);
    let columns = if pane >= TWO_COLUMNS { 2 } else { 1 };
    // Equal columns: a flexible row would size each card by its text.
    let card_width = (room - 8.0 * (columns as f32 - 1.0)) / columns as f32;
    let mut grid = col().key("rd-jobs").w_full().max_w(560.0).mt(24.0).gap(8.0);
    for (index, pair) in cards.chunks(columns).enumerate() {
        let mut line = row().w_full().gap(8.0);
        for (offset, job) in pair.iter().enumerate() {
            line = line.child(job_card(index * columns + offset, job, t).w(card_width));
        }
        grid = grid.child(line);
    }
    col()
        .key("rd-empty")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .padding(32.0)
        // Extra room below keeps the greeting where the web has it, centred
        // in the pane as if the composer floated over it.
        .pb(74.0)
        .center()
        .child(bot_avatar(bot_id, look.tones.of(bot_id), 64.0).mb(14.0))
        .child(
            text(heading.to_owned())
                .role("heading")
                .font(font(26.0, 600.0).tracking(-0.5))
                .color(t.foreground)
                .mt(8.0)
                .mb(6.0),
        )
        .child(centered(
            lede.to_owned(),
            font(14.0, 400.0).lh(22.4),
            t.muted_foreground,
        ))
        .child(grid)
}

/// One kind of work: pressing it puts its request in the composer.
fn job_card(index: usize, job: &Job, t: &Theme) -> El {
    let request = job.request.clone();
    row()
        .key(format!("rd-welcome-job-{index}"))
        .role("button")
        .label(job.title.clone())
        .min_w(0.0)
        .px(14.0)
        .py(12.0)
        .gap(10.0)
        .items_start()
        .radius(11.0)
        .fill(t.card)
        .border(1.0, t.border)
        .hover(t.hover)
        .focus_ring(2.0, 2.0, t.accent)
        .child(
            icon(job.glyph, 16.0)
                .color(t.muted_foreground)
                .mt(2.0)
                .a11y_hidden(),
        )
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .gap(1.0)
                .child(one_line(job.title.clone(), font(13.5, 550.0), t.foreground))
                .child(one_line(
                    job.detail.clone(),
                    font(12.0, 400.0),
                    t.muted_foreground,
                )),
        )
        .on_press_tx(move |s: &mut Ui, tx: &mut Tx| {
            s.suggest(&request);
            tx.focus("rd-composer", false);
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn titles(cards: &[Job]) -> Vec<&str> {
        cards.iter().map(|card| card.title.as_str()).collect()
    }

    #[test]
    fn a_bot_without_skills_offers_the_general_four() {
        assert_eq!(
            titles(&jobs([])),
            [
                "Send me a morning briefing",
                "Keep an eye on my inbox",
                "Research something",
                "Help me think something through",
            ]
        );
    }

    #[test]
    fn a_bots_skills_come_first_topped_up_with_general_work() {
        let one = jobs([("review", "Reviews a change.")]);
        assert_eq!(
            titles(&one),
            [
                "Review",
                "Send me a morning briefing",
                "Keep an eye on my inbox",
                "Help me think something through",
            ]
        );
        let many = jobs([("a", ""), ("b", ""), ("c", ""), ("d", "")]);
        assert_eq!(
            titles(&many),
            ["A", "B", "C", "Help me think something through"]
        );
    }

    #[test]
    fn a_skill_card_invokes_the_skill_and_says_what_it_does() {
        let card = &jobs([("diagnosing-bugs", "Use diagnosing-bugs. More detail here.")])[0];
        assert_eq!(card.title, "Diagnosing bugs");
        assert_eq!(card.detail, "Use diagnosing-bugs");
        assert_eq!(card.request, "/diagnosing-bugs ");
    }

    #[test]
    fn names_and_descriptions_read_as_a_title_and_one_line() {
        assert_eq!(skill_title("weekly_report"), "Weekly report");
        assert_eq!(
            first_sentence("Drafts replies, e.g. for work! Then more."),
            "Drafts replies, e.g. for work!"
        );
        assert_eq!(first_sentence("  "), "A skill");
    }
}
