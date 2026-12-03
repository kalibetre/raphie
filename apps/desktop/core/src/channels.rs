//! Settings → Channels: what can be done to a bot's Discord, Slack and
//! Telegram connections and its home channel, the checks made before a
//! change is sent, how each connection is described, and the Slack app
//! manifest.
//!
//! The limits are the runtime's (`routes.ts` in
//! `packages/runtime/src/domains/channels/presentation/http`). The runtime
//! still checks everything itself, and its word is final.

use crate::auth::Secret;
use crate::contracts::{DiscordChannel, SlackChannel, TelegramChannel, TelegramProblem};

/// The three parts of the Channels page. Messages and errors are kept per
/// part, so a Telegram failure does not show under Discord.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Channel {
    Discord,
    Slack,
    Telegram,
    Home,
}

/// One save of a bot's Discord settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiscordUpdate {
    /// A new bot token; `None` keeps the saved one.
    pub token: Option<Secret>,
    /// The Discord users who may message the bot.
    pub allowed_user_ids: Vec<String>,
    /// The one channel the bot answers in, or empty for anywhere.
    pub channel_id: String,
}

impl DiscordUpdate {
    /// What is wrong with these settings, if anything, in words for the
    /// owner. `saved` says whether the runtime already holds a token.
    pub fn problem(&self, saved: bool) -> Option<&'static str> {
        if !saved && self.token.is_none() {
            return Some("Enter a Discord bot token.");
        }
        if self.allowed_user_ids.len() > 100 {
            return Some("A bot can have at most 100 allowed Discord users.");
        }
        if !self.allowed_user_ids.iter().all(|id| is_discord_id(id)) {
            return Some("A Discord user ID is a number of up to 32 digits.");
        }
        // Each id must appear once: compare every id with the ones after it.
        let ids = &self.allowed_user_ids;
        if (0..ids.len()).any(|i| ids[i + 1..].contains(&ids[i])) {
            return Some("User IDs must be unique.");
        }
        if !self.channel_id.is_empty() && !is_discord_id(&self.channel_id) {
            return Some("A Discord channel ID is a number of up to 32 digits.");
        }
        None
    }
}

/// The runtime's rule for Discord ids: `^\d{1,32}$`.
fn is_discord_id(text: &str) -> bool {
    (1..=32).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
}

/// One save of a bot's Slack settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SlackUpdate {
    /// A new bot token (xoxb-…); `None` keeps the saved one.
    pub bot_token: Option<Secret>,
    /// A new app-level token (xapp-…); `None` keeps the saved one.
    pub app_token: Option<Secret>,
    /// The Slack members who may message the bot.
    pub allowed_user_ids: Vec<String>,
    /// The one channel the bot answers @mentions in, or empty for any.
    pub channel_id: String,
}

impl SlackUpdate {
    /// What is wrong with these settings, if anything, worded as the web and
    /// runtime word it. `saved` says whether the runtime already holds the
    /// tokens.
    pub fn problem(&self, saved: bool) -> Option<&'static str> {
        let token = |token: &Option<Secret>, prefix: &str| {
            token
                .as_ref()
                .is_none_or(|t| is_slack_token(t.expose(), prefix))
        };
        if !saved && self.bot_token.is_none() {
            return Some("Enter a Slack bot token.");
        }
        if !saved && self.app_token.is_none() {
            return Some("Enter a Slack app-level token.");
        }
        if !token(&self.bot_token, "xoxb-") {
            return Some("Enter a bot token (xoxb-…).");
        }
        if !token(&self.app_token, "xapp-") {
            return Some("Enter an app-level token (xapp-…).");
        }
        if self.allowed_user_ids.len() > 100 {
            return Some("A bot can have at most 100 allowed Slack members.");
        }
        if !self
            .allowed_user_ids
            .iter()
            .all(|id| is_slack_id(id, &['U', 'W']))
        {
            return Some("Enter Slack member IDs, such as U012AB3CD.");
        }
        let ids = &self.allowed_user_ids;
        if (0..ids.len()).any(|i| ids[i + 1..].contains(&ids[i])) {
            return Some("User IDs must be unique.");
        }
        if !self.channel_id.is_empty() && !is_slack_id(&self.channel_id, &['C', 'G']) {
            return Some("Enter a channel ID, such as C012AB3CD.");
        }
        None
    }
}

/// The runtime's rule for a Slack token: `^{prefix}[A-Za-z0-9-]{10,500}$`.
fn is_slack_token(text: &str, prefix: &str) -> bool {
    text.strip_prefix(prefix).is_some_and(|rest| {
        (10..=500).contains(&rest.len())
            && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

/// The runtime's rule for a Slack member or channel id: one of `first`,
/// then 2 to 32 capital letters or digits.
fn is_slack_id(text: &str, first: &[char]) -> bool {
    let mut chars = text.chars();
    chars.next().is_some_and(|c| first.contains(&c))
        && (2..=32).contains(&chars.clone().count())
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())
}

/// The runtime's rule for a Telegram bot token:
/// `^\d{1,20}:[A-Za-z0-9_-]{20,100}$`.
pub fn is_telegram_token(text: &str) -> bool {
    let Some((id, key)) = text.split_once(':') else {
        return false;
    };
    (1..=20).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_digit())
        && (20..=100).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// One change to a bot's channels.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChannelChange {
    SaveDiscord(DiscordUpdate),
    RemoveDiscord,
    SaveSlack(SlackUpdate),
    RemoveSlack,
    /// Connect Telegram with this bot token, or replace the saved one.
    SaveTelegram(Secret),
    /// Start or stop receiving Telegram messages, keeping the token.
    EnableTelegram(bool),
    RemoveTelegram,
    /// Revoke one verified Telegram account, by its numeric id.
    UnpairTelegram(String),
    /// Ask for a one-time code that verifies the owner's Telegram account.
    PairTelegram,
    /// Send scheduled results to this destination, or `None` for web only.
    SelectHome(Option<String>),
}

impl ChannelChange {
    /// What this change will have done once the runtime accepts it.
    pub fn outcome(&self) -> ChannelOutcome {
        match self {
            ChannelChange::SaveDiscord(_) => ChannelOutcome::DiscordSaved,
            ChannelChange::RemoveDiscord => ChannelOutcome::DiscordRemoved,
            ChannelChange::SaveSlack(_) => ChannelOutcome::SlackSaved,
            ChannelChange::RemoveSlack => ChannelOutcome::SlackRemoved,
            ChannelChange::SaveTelegram(_) => ChannelOutcome::TelegramSaved,
            ChannelChange::EnableTelegram(true) => ChannelOutcome::TelegramEnabled,
            ChannelChange::EnableTelegram(false) => ChannelOutcome::TelegramDisabled,
            ChannelChange::RemoveTelegram => ChannelOutcome::TelegramRemoved,
            ChannelChange::UnpairTelegram(_) => ChannelOutcome::TelegramUnpaired,
            ChannelChange::PairTelegram => ChannelOutcome::TelegramPairing,
            ChannelChange::SelectHome(_) => ChannelOutcome::HomeSelected,
        }
    }
}

/// A change the runtime accepted. Unlike [`ChannelChange`] it carries no
/// token, so it can travel in events and be copied freely.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelOutcome {
    DiscordSaved,
    DiscordRemoved,
    SlackSaved,
    SlackRemoved,
    TelegramSaved,
    TelegramEnabled,
    TelegramDisabled,
    TelegramRemoved,
    TelegramUnpaired,
    TelegramPairing,
    HomeSelected,
}

impl ChannelOutcome {
    /// The part of the page this belongs to.
    pub fn channel(self) -> Channel {
        match self {
            ChannelOutcome::DiscordSaved | ChannelOutcome::DiscordRemoved => Channel::Discord,
            ChannelOutcome::SlackSaved | ChannelOutcome::SlackRemoved => Channel::Slack,
            ChannelOutcome::HomeSelected => Channel::Home,
            _ => Channel::Telegram,
        }
    }

    /// What to tell the owner, as the web words it. A pairing code and a
    /// new home channel show themselves instead.
    pub fn message(self) -> Option<&'static str> {
        match self {
            ChannelOutcome::DiscordSaved => Some("Discord settings saved."),
            ChannelOutcome::DiscordRemoved => Some("Discord removed from this bot."),
            ChannelOutcome::SlackSaved => Some("Slack settings saved."),
            ChannelOutcome::SlackRemoved => Some("Slack removed from this bot."),
            ChannelOutcome::TelegramSaved => Some("Telegram connected."),
            ChannelOutcome::TelegramEnabled => Some("Telegram enabled."),
            ChannelOutcome::TelegramDisabled => Some("Telegram disabled."),
            ChannelOutcome::TelegramRemoved => Some("Telegram removed from this bot."),
            ChannelOutcome::TelegramUnpaired => Some("Telegram account revoked."),
            ChannelOutcome::TelegramPairing | ChannelOutcome::HomeSelected => None,
        }
    }
}

/// Where a channel's connection stands (the web's `ChannelState`): green
/// while connected, amber while the runtime reconnects by itself, red when
/// it needs the owner, grey when there is nothing to connect.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChannelState {
    Connected,
    Reconnecting,
    Disconnected,
    Off,
}

/// What a channel's row says under its name: a coloured pill, then detail.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChannelStatus {
    pub state: ChannelState,
    /// The pill's word.
    pub label: &'static str,
    /// What follows the pill: a name, a count or why it is down.
    pub detail: Option<String>,
}

impl ChannelStatus {
    fn of(state: ChannelState, detail: Option<&str>) -> ChannelStatus {
        let label = match state {
            ChannelState::Connected => "Connected",
            ChannelState::Reconnecting => "Reconnecting",
            ChannelState::Disconnected => "Disconnected",
            ChannelState::Off => "Not configured",
        };
        ChannelStatus {
            state,
            label,
            detail: detail
                .filter(|detail| !detail.is_empty())
                .map(str::to_owned),
        }
    }

    /// The pill and its detail as one line, for screen readers.
    pub fn text(&self) -> String {
        match &self.detail {
            Some(detail) => format!("{} · {detail}", self.label),
            None => self.label.to_owned(),
        }
    }
}

/// What the Discord row says under its name.
pub fn discord_status(saved: Option<&DiscordChannel>) -> ChannelStatus {
    use ChannelState::*;
    match saved {
        None => ChannelStatus::of(Off, None),
        Some(discord) if discord.conflict => {
            ChannelStatus::of(Disconnected, Some("Application used by another bot"))
        }
        Some(discord) if discord.connected => ChannelStatus::of(Connected, None),
        Some(_) => ChannelStatus::of(Disconnected, Some("Save settings to reconnect")),
    }
}

/// What the Slack row says under its name.
pub fn slack_status(saved: Option<&SlackChannel>) -> ChannelStatus {
    use ChannelState::*;
    match saved {
        None => ChannelStatus::of(Off, None),
        Some(slack) if slack.conflict => {
            ChannelStatus::of(Disconnected, Some("Slack app used by another bot"))
        }
        Some(slack) if slack.problem.as_deref() == Some("token") => ChannelStatus::of(
            Disconnected,
            Some("Slack refused the app-level token, save new tokens"),
        ),
        Some(slack) if !slack.connected => {
            ChannelStatus::of(Reconnecting, Some("Raphie retries on its own"))
        }
        Some(slack) => ChannelStatus::of(Connected, Some(&slack.team_name)),
    }
}

/// Slack limits an app's name to 35 characters and its bot's to 80.
const SLACK_APP_NAME_LIMIT: usize = 35;
const SLACK_BOT_NAME_LIMIT: usize = 80;

/// Words YAML reads as a boolean or null rather than as text.
const YAML_WORDS: [&str; 10] = [
    "true", "false", "null", "yes", "no", "on", "off", "y", "n", "~",
];

/// A YAML scalar: plain when that is unambiguous, otherwise quoted. A name
/// with no letter (`007`, `1.5`, a date) or one YAML reads as a boolean or
/// null is quoted too, so it stays text.
fn yaml_scalar(value: &str) -> String {
    let mut chars = value.chars();
    let plain = chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || " ._-".contains(c))
        && !value.ends_with(' ')
        && value.chars().any(|c| c.is_ascii_alphabetic())
        && !YAML_WORDS.contains(&value.to_ascii_lowercase().as_str());
    if plain {
        value.to_owned()
    } else {
        serde_json::to_string(value).unwrap_or_else(|_| "\"Raphie\"".to_owned())
    }
}

/// The Slack app manifest a bot needs: Socket Mode, the `/home` command,
/// and the scopes and events Raphie uses. The same as `slack-manifest.ts`
/// on the web and the manifest in the Slack guide; a test compares them.
pub fn slack_manifest(bot_name: &str) -> String {
    let name = match bot_name.trim() {
        "" => "Raphie",
        name => name,
    };
    let cut = |limit: usize| {
        name.chars()
            .take(limit)
            .collect::<String>()
            .trim()
            .to_owned()
    };
    format!(
        "display_information:
  name: {app}
features:
  app_home:
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
  bot_user:
    display_name: {bot}
    always_online: true
  slash_commands:
    - command: /home
      description: Send this bot's scheduled updates here
      should_escape: false
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - channels:history
      - chat:write
      - commands
      - files:read
      - files:write
      - groups:history
      - im:history
      - users:read
settings:
  event_subscriptions:
    bot_events:
      - app_mention
      - message.channels
      - message.groups
      - message.im
  interactivity:
    is_enabled: true
  socket_mode_enabled: true
",
        app = yaml_scalar(&cut(SLACK_APP_NAME_LIMIT)),
        bot = yaml_scalar(&cut(SLACK_BOT_NAME_LIMIT)),
    )
}

/// What the Telegram row says under its name.
pub fn telegram_status(saved: Option<&TelegramChannel>) -> ChannelStatus {
    use ChannelState::*;
    let Some(telegram) = saved else {
        return ChannelStatus::of(Off, None);
    };
    if !telegram.enabled {
        return ChannelStatus {
            label: "Disabled",
            ..ChannelStatus::of(Off, Some("Token saved"))
        };
    }
    if let Some(problem) = telegram.problem {
        // Raphie keeps polling through a network problem; the others need the owner.
        let state = if problem == TelegramProblem::Network {
            Reconnecting
        } else {
            Disconnected
        };
        return ChannelStatus::of(state, Some(telegram_problem(problem)));
    }
    let accounts = match telegram.verified_user_ids.len() {
        0 => "no verified account yet".to_owned(),
        1 => "1 verified account".to_owned(),
        many => format!("{many} verified accounts"),
    };
    ChannelStatus::of(
        Connected,
        Some(&format!("@{} · {accounts}", telegram.bot_username)),
    )
}

fn telegram_problem(problem: TelegramProblem) -> &'static str {
    match problem {
        TelegramProblem::Conflict => {
            "Telegram reports another poller or webhook for this bot. Remove the webhook or stop the other poller."
        }
        TelegramProblem::Token => "Telegram rejected the saved token. Enter a new token and save.",
        TelegramProblem::Network => "Cannot reach Telegram right now. Raphie keeps retrying.",
        TelegramProblem::Duplicate => {
            "This Telegram bot is connected to another Raphie bot. Remove it there first."
        }
        TelegramProblem::Unknown => "Telegram is not receiving messages.",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn update(ids: &[&str], channel: &str) -> DiscordUpdate {
        DiscordUpdate {
            token: None,
            allowed_user_ids: ids.iter().map(|id| (*id).to_owned()).collect(),
            channel_id: channel.to_owned(),
        }
    }

    #[test]
    fn discord_needs_a_token_once_and_numeric_unique_ids() {
        assert!(update(&[], "").problem(false).unwrap().contains("token"));
        assert_eq!(update(&[], "").problem(true), None);
        assert_eq!(update(&["123", "456"], "789").problem(true), None);
        assert!(
            update(&["12a"], "")
                .problem(true)
                .unwrap()
                .contains("user ID")
        );
        assert!(
            update(&["1", "2", "1"], "")
                .problem(true)
                .unwrap()
                .contains("unique")
        );
        assert!(
            update(&[], "general")
                .problem(true)
                .unwrap()
                .contains("channel ID")
        );
        let with_token = DiscordUpdate {
            token: Some(Secret::new("not-a-real-token")),
            ..update(&[], "")
        };
        assert_eq!(with_token.problem(false), None);
    }

    fn slack(bot: Option<&str>, app: Option<&str>, ids: &[&str], channel: &str) -> SlackUpdate {
        SlackUpdate {
            bot_token: bot.map(Secret::new),
            app_token: app.map(Secret::new),
            allowed_user_ids: ids.iter().map(|id| (*id).to_owned()).collect(),
            channel_id: channel.to_owned(),
        }
    }

    #[test]
    fn slack_needs_both_tokens_once_and_follows_the_runtime_s_rules() {
        let bot = "xoxb-1234567890-abcdef";
        let app = "xapp-1-A0123456789-abc";
        assert!(
            slack(None, None, &[], "")
                .problem(false)
                .unwrap()
                .contains("bot token")
        );
        assert!(
            slack(Some(bot), None, &[], "")
                .problem(false)
                .unwrap()
                .contains("app-level")
        );
        // Token lengths after the prefix: 10 to 500.
        let sized = |n: usize| format!("xoxb-{}", "a".repeat(n));
        assert!(
            slack(Some(&sized(9)), None, &[], "")
                .problem(true)
                .is_some()
        );
        assert_eq!(slack(Some(&sized(10)), None, &[], "").problem(true), None);
        assert_eq!(slack(Some(&sized(500)), None, &[], "").problem(true), None);
        assert!(
            slack(Some(&sized(501)), None, &[], "")
                .problem(true)
                .is_some()
        );
        assert_eq!(slack(Some(bot), Some(app), &[], "").problem(false), None);
        assert_eq!(
            slack(None, None, &["U012AB3CD", "W0ABC"], "C012AB3CD").problem(true),
            None
        );
        assert!(
            slack(Some("xoxp-1234567890"), None, &[], "")
                .problem(true)
                .unwrap()
                .contains("xoxb")
        );
        assert!(
            slack(None, Some("xoxb-1234567890"), &[], "")
                .problem(true)
                .unwrap()
                .contains("xapp")
        );
        assert!(
            slack(None, None, &["u012ab3cd"], "")
                .problem(true)
                .unwrap()
                .contains("member IDs")
        );
        assert!(slack(None, None, &["U1"], "").problem(true).is_some());
        assert!(
            slack(None, None, &["U012", "U012"], "")
                .problem(true)
                .unwrap()
                .contains("unique")
        );
        assert!(
            slack(None, None, &[], "general")
                .problem(true)
                .unwrap()
                .contains("channel ID")
        );
        assert_eq!(slack(None, None, &[], "G0ABC").problem(true), None);
    }

    #[test]
    fn the_slack_summary_says_where_it_is_connected() {
        let saved = SlackChannel {
            allowed_user_ids: vec![],
            channel_id: String::new(),
            team_name: "Acme".into(),
            connected: true,
            problem: None,
            token_configured: true,
            conflict: false,
        };
        assert_eq!(slack_status(None).text(), "Not configured");
        assert_eq!(slack_status(Some(&saved)).text(), "Connected · Acme");
        let conflict = SlackChannel {
            conflict: true,
            ..saved.clone()
        };
        assert!(slack_status(Some(&conflict)).text().contains("another bot"));
        let down = SlackChannel {
            connected: false,
            ..saved.clone()
        };
        assert_eq!(slack_status(Some(&down)).state, ChannelState::Reconnecting);
        let refused = SlackChannel {
            connected: false,
            problem: Some("token".into()),
            ..saved
        };
        let refused = slack_status(Some(&refused));
        assert_eq!(refused.state, ChannelState::Disconnected);
        assert!(refused.text().contains("refused"));
    }

    #[test]
    fn the_slack_manifest_is_the_one_the_guide_shows() {
        let guide = include_str!("../../../docs/src/content/docs/guides/slack.mdx");
        let start = guide
            .find("### App manifest")
            .expect("the guide has the manifest");
        let block = &guide[start..];
        let block = &block[block.find("```yaml\n").unwrap() + 8..];
        let block = &block[..block.find("```").unwrap()];
        assert_eq!(slack_manifest(""), block);
        // Named after the bot, within Slack's limits, quoted when YAML could misread it.
        assert!(slack_manifest("Research Assistant").contains("  name: Research Assistant\n"));
        assert!(slack_manifest("Ops: on-call #2").contains("  name: \"Ops: on-call #2\"\n"));
        let long = "A".repeat(90);
        assert!(slack_manifest(&long).contains(&format!("  name: {}\n", "A".repeat(35))));
        assert!(slack_manifest(&long).contains(&format!("    display_name: {}\n", "A".repeat(80))));
        // Names YAML would read as a number, boolean or date stay text.
        for name in ["007", "1.5", "true", "No", "2026-11-28"] {
            assert!(
                slack_manifest(name).contains(&format!("  name: \"{name}\"\n")),
                "{name}"
            );
        }
        // Cut by characters, as the web cuts, never mid-emoji.
        let emoji = "🎂".repeat(40);
        assert!(slack_manifest(&emoji).contains(&format!("  name: \"{}\"\n", "🎂".repeat(35))));
    }

    #[test]
    fn a_telegram_token_is_digits_a_colon_and_a_key() {
        assert!(is_telegram_token("123456:ABCDEFGHIJKLMNOPQRSTUVWX_-"));
        assert!(!is_telegram_token("123456:short"));
        assert!(!is_telegram_token("bot:ABCDEFGHIJKLMNOPQRSTUVWX"));
        assert!(!is_telegram_token("no colon here"));
    }

    #[test]
    fn a_change_never_prints_its_token() {
        let change = ChannelChange::SaveTelegram(Secret::new("123456:not-a-real-token-at-all"));
        let printed = format!("{change:?} {:?}", change.outcome());
        assert!(!printed.contains("not-a-real-token"), "{printed}");
        assert_eq!(change.outcome().channel(), Channel::Telegram);
        assert_eq!(change.outcome().message(), Some("Telegram connected."));
    }

    #[test]
    fn telegram_is_described_by_its_state() {
        let mut telegram = TelegramChannel {
            enabled: true,
            connected: true,
            bot_username: "raphie_bot".into(),
            verified_user_ids: vec!["42".into()],
            pairing_expires_at: None,
            problem: None,
        };
        assert_eq!(telegram_status(None).text(), "Not configured");
        assert_eq!(
            telegram_status(Some(&telegram)).text(),
            "Connected · @raphie_bot · 1 verified account"
        );
        telegram.verified_user_ids.clear();
        assert!(
            telegram_status(Some(&telegram))
                .text()
                .ends_with("no verified account yet")
        );
        telegram.problem = Some(TelegramProblem::Network);
        assert_eq!(
            telegram_status(Some(&telegram)).state,
            ChannelState::Reconnecting
        );
        telegram.problem = Some(TelegramProblem::Token);
        assert!(
            telegram_status(Some(&telegram))
                .text()
                .starts_with("Disconnected · Telegram rejected")
        );
        telegram.enabled = false;
        assert_eq!(
            telegram_status(Some(&telegram)).text(),
            "Disabled · Token saved"
        );
    }
}
