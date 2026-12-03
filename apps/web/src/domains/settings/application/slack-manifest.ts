/** Slack limits an app's name to 35 characters and its bot's to 80. */
const APP_NAME_LIMIT = 35;
const BOT_NAME_LIMIT = 80;

/** Words YAML reads as a boolean or null rather than as text. */
const YAML_WORDS = new Set([
  "true",
  "false",
  "null",
  "yes",
  "no",
  "on",
  "off",
  "y",
  "n",
  "~",
]);

/**
 * A YAML scalar: plain when that is unambiguous, otherwise quoted. A name
 * with no letter (`007`, `1.5`, a date) or one YAML reads as a boolean or
 * null is quoted too, so it stays text.
 */
function scalar(value: string) {
  return /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(value) &&
    !/ $/.test(value) &&
    /[A-Za-z]/.test(value) &&
    !YAML_WORDS.has(value.toLowerCase())
    ? value
    : JSON.stringify(value);
}

/** The first `limit` characters, never splitting an emoji in two. */
const cut = (text: string, limit: number) =>
  Array.from(text).slice(0, limit).join("").trim();

/**
 * The Slack app manifest a bot needs: Socket Mode, the `/home` command, and
 * the scopes and events Raphie uses. Keep it the same as the manifest in the
 * Slack guide; a test compares them.
 */
export function slackManifest(botName?: string) {
  const name = botName?.trim() || "Raphie";
  return `display_information:
  name: ${scalar(cut(name, APP_NAME_LIMIT))}
features:
  app_home:
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
  bot_user:
    display_name: ${scalar(cut(name, BOT_NAME_LIMIT))}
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
`;
}
