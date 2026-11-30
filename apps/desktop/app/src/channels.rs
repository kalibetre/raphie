//! What is typed on Settings → Channels: the Discord and Slack forms and
//! the Telegram token.
//!
//! Mirrors the form state in `apps/web/src/domains/settings/presentation/
//! channel-settings.tsx`, `slack-settings.tsx` and `telegram-settings.tsx`.
//! The checks on what was typed live in the core (`raphie_core::channels`).

use raphie_core::auth::Secret;
use raphie_core::channels::{DiscordUpdate, SlackUpdate};
use raphie_core::contracts::{DiscordChannel, SlackChannel};
use rune::TextEdit;

/// What the web says when a form with edits is closed by its button.
pub const UNSAVED: &str = "Save your changes or choose Cancel to discard them.";

/// The Discord form. The token is a secure field: it draws dots, and Rune
/// wipes it from memory when it is cleared or dropped.
pub struct DiscordForm {
    /// Whether the form is unfolded under the Discord row.
    pub open: bool,
    pub token: TextEdit,
    /// One field per allowed Discord user.
    pub user_ids: Vec<TextEdit>,
    pub channel_id: TextEdit,
    /// The ids and channel the form started from, to tell edits from them.
    started: (Vec<String>, String),
    /// What is wrong with the form, found before anything was sent.
    pub error: Option<&'static str>,
}

impl DiscordForm {
    /// A folded, empty form.
    pub fn new() -> DiscordForm {
        DiscordForm {
            open: false,
            token: TextEdit::new("").secure(),
            user_ids: Vec::new(),
            channel_id: TextEdit::new(""),
            started: (Vec::new(), String::new()),
            error: None,
        }
    }

    /// An unfolded form showing the saved settings, if there are any.
    pub fn of(saved: Option<&DiscordChannel>) -> DiscordForm {
        let (ids, channel) = match saved {
            Some(discord) => (discord.allowed_user_ids.clone(), discord.channel_id.clone()),
            None => (Vec::new(), String::new()),
        };
        DiscordForm {
            open: true,
            user_ids: ids.iter().map(|id| TextEdit::new(id.clone())).collect(),
            channel_id: TextEdit::new(channel.clone()),
            started: (ids, channel),
            ..DiscordForm::new()
        }
    }

    /// The ids as typed, one per field, blanks included.
    fn typed_ids(&self) -> Vec<String> {
        self.user_ids
            .iter()
            .map(|field| field.text.clone())
            .collect()
    }

    /// Whether anything differs from what the form started with.
    pub fn is_dirty(&self) -> bool {
        !self.token.text.is_empty()
            || self.typed_ids() != self.started.0
            || self.channel_id.text != self.started.1
    }

    /// What a save would send: ids trimmed and blank rows left out.
    pub fn update(&self) -> DiscordUpdate {
        DiscordUpdate {
            token: (!self.token.text.trim().is_empty())
                .then(|| Secret::new(self.token.text.trim())),
            allowed_user_ids: self
                .user_ids
                .iter()
                .map(|field| field.text.trim().to_owned())
                .filter(|id| !id.is_empty())
                .collect(),
            channel_id: self.channel_id.text.trim().to_owned(),
        }
    }
}

impl Default for DiscordForm {
    fn default() -> DiscordForm {
        DiscordForm::new()
    }
}

/// The Slack form. Both tokens are secure fields, like Discord's.
pub struct SlackForm {
    /// Whether the form is unfolded under the Slack row.
    pub open: bool,
    pub bot_token: TextEdit,
    pub app_token: TextEdit,
    /// One field per allowed Slack member.
    pub user_ids: Vec<TextEdit>,
    pub channel_id: TextEdit,
    /// The ids and channel the form started from, to tell edits from them.
    started: (Vec<String>, String),
    /// What is wrong with the form, found before anything was sent.
    pub error: Option<&'static str>,
}

impl SlackForm {
    /// A folded, empty form.
    pub fn new() -> SlackForm {
        SlackForm {
            open: false,
            bot_token: TextEdit::new("").secure(),
            app_token: TextEdit::new("").secure(),
            user_ids: Vec::new(),
            channel_id: TextEdit::new(""),
            started: (Vec::new(), String::new()),
            error: None,
        }
    }

    /// An unfolded form showing the saved settings, if there are any.
    pub fn of(saved: Option<&SlackChannel>) -> SlackForm {
        let (ids, channel) = match saved {
            Some(slack) => (slack.allowed_user_ids.clone(), slack.channel_id.clone()),
            None => (Vec::new(), String::new()),
        };
        SlackForm {
            open: true,
            user_ids: ids.iter().map(|id| TextEdit::new(id.clone())).collect(),
            channel_id: TextEdit::new(channel.clone()),
            started: (ids, channel),
            ..SlackForm::new()
        }
    }

    /// Whether anything differs from what the form started with.
    pub fn is_dirty(&self) -> bool {
        let typed: Vec<String> = self.user_ids.iter().map(|f| f.text.clone()).collect();
        !self.bot_token.text.is_empty()
            || !self.app_token.text.is_empty()
            || typed != self.started.0
            || self.channel_id.text != self.started.1
    }

    /// What a save would send: ids trimmed and blank rows left out.
    pub fn update(&self) -> SlackUpdate {
        let secret = |field: &TextEdit| {
            let typed = web_trim(&field.text);
            (!typed.is_empty()).then(|| Secret::new(typed))
        };
        SlackUpdate {
            bot_token: secret(&self.bot_token),
            app_token: secret(&self.app_token),
            allowed_user_ids: self
                .user_ids
                .iter()
                .map(|field| web_trim(&field.text).to_owned())
                .filter(|id| !id.is_empty())
                .collect(),
            channel_id: web_trim(&self.channel_id.text).to_owned(),
        }
    }
}

/// Trimmed as JavaScript trims, which also drops a byte-order mark that a
/// pasted id can carry.
fn web_trim(text: &str) -> &str {
    text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

impl Default for SlackForm {
    fn default() -> SlackForm {
        SlackForm::new()
    }
}

/// The Telegram panel: whether it is unfolded, and a typed bot token.
pub struct TelegramForm {
    pub open: bool,
    /// A secure field, like Discord's.
    pub token: TextEdit,
    pub error: Option<&'static str>,
}

impl TelegramForm {
    pub fn new() -> TelegramForm {
        TelegramForm {
            open: false,
            token: TextEdit::new("").secure(),
            error: None,
        }
    }
}

impl Default for TelegramForm {
    fn default() -> TelegramForm {
        TelegramForm::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved() -> DiscordChannel {
        DiscordChannel {
            allowed_user_ids: vec!["1001".into()],
            channel_id: String::new(),
            connected: true,
            conflict: false,
        }
    }

    #[test]
    fn a_form_opened_on_saved_settings_has_nothing_to_save() {
        let form = DiscordForm::of(Some(&saved()));
        assert!(form.open && !form.is_dirty());
        assert_eq!(form.update().token, None);
        assert_eq!(form.update().allowed_user_ids, ["1001"]);
    }

    #[test]
    fn blank_rows_count_as_edits_but_are_not_sent() {
        let mut form = DiscordForm::of(Some(&saved()));
        form.user_ids.push(TextEdit::new(""));
        assert!(form.is_dirty());
        assert_eq!(form.update().allowed_user_ids, ["1001"]);
        form.user_ids[1] = TextEdit::new(" 1002 ");
        assert_eq!(form.update().allowed_user_ids, ["1001", "1002"]);
    }

    #[test]
    fn a_slack_form_sends_only_the_tokens_typed() {
        let saved = SlackChannel {
            allowed_user_ids: vec!["U012AB3CD".into()],
            channel_id: "C012AB3CD".into(),
            team_name: "Acme".into(),
            connected: true,
            problem: None,
            token_configured: true,
            conflict: false,
        };
        let mut form = SlackForm::of(Some(&saved));
        assert!(form.open && !form.is_dirty());
        assert_eq!(form.update().bot_token, None);
        assert_eq!(form.update().allowed_user_ids, ["U012AB3CD"]);
        form.app_token = TextEdit::new(" xapp-1-A0123456789-abc ").secure();
        assert!(form.is_dirty());
        let update = form.update();
        assert_eq!(update.bot_token, None);
        assert_eq!(update.app_token.unwrap().expose(), "xapp-1-A0123456789-abc");
    }

    #[test]
    fn a_typed_token_is_an_edit_and_is_sent_trimmed() {
        let mut form = DiscordForm::of(None);
        form.token = TextEdit::new(" not-a-real-token ").secure();
        assert!(form.is_dirty());
        let token = form.update().token.expect("a token was typed");
        assert_eq!(token.expose(), "not-a-real-token");
    }
}
