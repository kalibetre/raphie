//! The engine: everything that waits on the network, off the UI thread.
//!
//! # Threads and ownership
//!
//! ```text
//!   UI thread                         engine (Tokio runtime, worker threads)
//!   ─────────                         ──────────────────────────────────────
//!   Client::send(Command) ──mpsc──▶   Engine::run loop ──spawns──▶ tasks
//!   Client::drain() ◀──────mpsc───   Emitter::emit(Event)  ◀──────┘
//!        ▲                                   │
//!        └──────── notify() (Rune's Waker) ──┘   "new events, run poll"
//! ```
//!
//! The UI never touches engine state and the engine never touches UI state;
//! they only exchange messages. That is why no `Mutex` is needed: the
//! [`Engine`] struct is owned by one async task, and tasks it spawns report
//! back through channels instead of sharing it. Rust's ownership rules turn
//! this into a compile-time guarantee: a task cannot hold `&mut Engine`,
//! because the run loop already owns it.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc as std_mpsc;
use std::time::Duration;

use futures_util::StreamExt;
use serde::de::DeserializeOwned;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::sleep;

use crate::api::{ApiClient, ApiError, ChannelAnswer, bot_path};
use crate::attachments::{FileBytes, MAX_BYTES, TOO_LARGE, Upload, upload_name};
use crate::auth::{AccessToken, DevicePolicy, Secret, TokenStore};
use crate::channels::{Channel, ChannelChange};
use crate::contracts::ApprovalMode;
use crate::contracts::ModelSelection;
use crate::contracts::NewBot;
use crate::contracts::QuoteRef;
use crate::contracts::SaveOwnerProfile;
use crate::contracts::SaveSkill;
use crate::contracts::WorkChange;
use crate::contracts::{
    ApprovalStatus, BotProfile, ControlAction, Decision, Page, Scope, SessionObservation,
    SessionSummary, SubmitMessage, UpdateBotProfile,
};
use crate::contracts::{AskAnswer, AskStatus};
use crate::handoff_links::{self, LinkError};
use crate::inbox::JobUpdates;
use crate::jobs::{JobAction, NewJob};
use crate::local_install;
use crate::mcp::{McpAction, NewMcpConnection};
use crate::memory::MemoryUpdate;
use crate::model::{
    AnswerOutcome, DecisionOutcome, Event, PairedRuntimeView, Pairing, Reach, SkillOutcome,
    StreamStatus,
};
use crate::origin::Origin;
use crate::paired::{self, Unapproved};
use crate::sandbox::SandboxUpdate;
use crate::settings::Settings;
use crate::sse::SseParser;
use crate::updates;
use crate::workspace::save_download;

/// Called after events are queued, from an engine thread. In the app this is
/// Rune's `Waker`, which schedules the UI's `poll`. Same shape as
/// `rune::Waker`, so the core does not need to depend on Rune.
pub type Notify = Arc<dyn Fn() + Send + Sync>;

/// Where imported skills come from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SkillSource {
    /// A .zip of skill folders on this machine.
    Zip { path: std::path::PathBuf },
    /// A link to a GitHub repository or a folder in one.
    GitHub { url: String },
}

/// One change to a bot's skills, as the engine carries it out.
enum SkillChange {
    Save {
        name: String,
        skill: SaveSkill,
        create: bool,
    },
    Enable {
        name: String,
        enabled: bool,
    },
    Remove {
        name: String,
    },
    Import {
        source: SkillSource,
        replace: bool,
    },
}

/// What the owner asked for.
#[derive(Clone, Debug, PartialEq)]
pub enum Command {
    /// Sign in to `origin`: reuse a stored token, or start device sign-in.
    Connect {
        origin: Origin,
    },
    /// At launch: sign in with a stored token only. Without one, show the
    /// sign-in screen rather than starting a device code unprompted.
    Restore {
        origin: Origin,
    },
    CancelSignIn,
    /// Forget this device's token. The device stays listed in Settings →
    /// Account on the host until disconnected there.
    SignOut,
    /// Back to the sign-in screen to connect to another address, keeping
    /// this one's token so connecting to it again needs no new approval.
    ChangeAddress,
    /// Ask now whether the signed-in Raphie answers.
    CheckReach,
    /// List the other runtimes this app is paired with, checking that each
    /// still accepts it.
    LoadPairedRuntimes,
    /// Pair with another runtime at `origin`, or pair one that refused this
    /// app again: a device code approved there.
    PairRuntime {
        origin: Origin,
    },
    /// Stop waiting for a pairing's approval.
    CancelPairing,
    /// Forget a paired runtime's token. It lists this app as a device until
    /// it is disconnected there.
    ForgetRuntime {
        origin: Origin,
    },
    SelectBot {
        bot_id: String,
    },
    /// Open a session, or `None` for a new conversation.
    SelectSession {
        session_id: Option<String>,
    },
    LoadMoreSessions {
        after: String,
    },
    LoadOlder {
        session_id: String,
        before: String,
    },
    /// Send a message. `attachments` are ids of files already uploaded
    /// with [`Command::Attach`].
    Send {
        text: String,
        attachments: Vec<String>,
        /// The model to start a new session with; `None` for the bot's
        /// default, and for a session that exists.
        model: Option<ModelSelection>,
        /// The command mode to start a new session with.
        approval_mode: Option<ApprovalMode>,
        /// An earlier message of the open session that this one quotes.
        quote: Option<QuoteRef>,
    },
    /// Ask what needs the owner beyond the conversation on screen: the
    /// first page of each of `session_bots`' conversations, and each of
    /// `job_bots`' undismissed job runs.
    LoadInbox {
        session_bots: Vec<String>,
        job_bots: Vec<String>,
    },
    /// Dismiss one job run from the notifications.
    AcknowledgeRun {
        bot_id: String,
        run_id: String,
    },
    /// Start signing a bot in to a subscription: a new connection, or
    /// `connection_id` renewed.
    StartProviderSignIn {
        bot_id: String,
        provider: String,
        name: String,
        connection_id: Option<String>,
    },
    /// Ask where a sign-in has got to.
    PollProviderSignIn {
        bot_id: String,
        id: String,
    },
    /// Answer a sign-in's question; the answer is secret.
    AnswerProviderSignIn {
        bot_id: String,
        id: String,
        prompt_id: String,
        value: Secret,
    },
    CancelProviderSignIn {
        bot_id: String,
        id: String,
    },
    /// Share that the owner has read `reply_count` of a session's replies.
    MarkRead {
        bot_id: String,
        session_id: String,
        reply_count: u32,
    },
    /// Fetch the picture of an image attachment, to preview it.
    LoadPreview {
        bot_id: String,
        id: String,
    },
    /// Ask GitHub whether a newer Raphie has been released. Works signed
    /// in or not: it does not involve the host.
    CheckForUpdates,
    /// Look for a Raphie installed for this user on this computer, at the
    /// port its installer saved. Works signed in or not.
    FindLocalInstall,
    /// Ask how a session treats commands.
    LoadApprovalMode {
        session_id: String,
    },
    /// Change how a session treats commands.
    SetApprovalMode {
        session_id: String,
        mode: ApprovalMode,
    },
    /// Change the model an existing session answers with.
    ChooseModel {
        session_id: String,
        model: ModelSelection,
    },
    /// Upload files to a bot, one after another, so they can go with the
    /// next message.
    Attach {
        bot_id: String,
        uploads: Vec<Upload>,
    },
    /// Save one uploaded file to this machine's Downloads folder.
    DownloadAttachment {
        bot_id: String,
        id: String,
        name: String,
    },
    Decide {
        approval_id: String,
        decision: Decision,
        scope: Scope,
    },
    /// Answer a bot's question.
    Answer {
        ask_id: String,
        answer: AskAnswer,
    },
    /// Fetch the bot list again, to notice changes made in another client.
    RefreshBots,
    /// Save a bot's name, description, colour and personality.
    SaveProfile {
        bot_id: String,
        update: UpdateBotProfile,
    },
    /// Load a bot's model connections and models.
    LoadSettings {
        bot_id: String,
    },
    /// Make a model the default for a bot's new sessions.
    SetDefaultModel {
        bot_id: String,
        model_id: String,
        connection_id: String,
    },
    /// Add, rename, re-key, remove or try a provider connection.
    ChangeConnection {
        bot_id: String,
        change: ConnectionChange,
    },
    /// Load a bot's memory settings.
    LoadMemory {
        bot_id: String,
    },
    /// Save a bot's memory settings.
    SaveMemory {
        bot_id: String,
        update: MemoryUpdate,
    },
    /// Ask the runtime to reach the bot's saved memory back end.
    TestMemory {
        bot_id: String,
    },
    /// Load the saved versions of a bot's profile.
    LoadBotHistory {
        bot_id: String,
    },
    /// Load the built-in personalities a bot can start from.
    LoadPersonalityPresets,
    /// Create a bot.
    CreateBot {
        bot: NewBot,
        /// The paired runtime to create it on; `""` for the signed-in one.
        runtime: String,
    },
    /// Delete a bot and everything the runtime keeps for it. `name` and
    /// `revision` are the bot as the owner confirmed it.
    DeleteBot {
        bot_id: String,
        name: String,
        revision: u32,
    },
    /// Load a bot's skills.
    LoadSkills {
        bot_id: String,
    },
    /// Find what a reply's `save_skill` step changed, for its note `note`:
    /// the change call `call` made between `from` and `to`.
    LoadSkillChange {
        bot_id: String,
        note: String,
        call: String,
        from: i64,
        to: i64,
    },
    /// Undo the bot's skill change `id`, then reload the bot's skills.
    UndoSkillChange {
        bot_id: String,
        id: String,
    },
    /// Load one skill with its files, for the editor.
    LoadSkill {
        bot_id: String,
        name: String,
    },
    /// Create (`create`) or save a skill's text files.
    SaveSkill {
        bot_id: String,
        name: String,
        skill: SaveSkill,
        create: bool,
    },
    /// Turn a skill on or off.
    EnableSkill {
        bot_id: String,
        name: String,
        enabled: bool,
    },
    /// Delete a skill's folder.
    RemoveSkill {
        bot_id: String,
        name: String,
    },
    /// Install the skills in a .zip, or under a GitHub link.
    ImportSkills {
        bot_id: String,
        source: SkillSource,
        replace: bool,
    },
    /// Load what a bot knows about the owner.
    LoadOwner {
        bot_id: String,
    },
    /// Save what a bot knows about the owner.
    SaveOwner {
        bot_id: String,
        owner: SaveOwnerProfile,
    },
    /// Load what the backend's runtime says about itself, such as
    /// Raphie's built-in instructions. One answer serves every bot of that backend.
    LoadRuntimeInfo,
    /// Load a bot's sandbox settings, provider, limits and usage.
    LoadSandbox {
        bot_id: String,
    },
    /// Save a bot's sandbox settings.
    SaveSandbox {
        bot_id: String,
        update: SandboxUpdate,
    },
    /// Load the install's exported traces from the last `hours` hours (1,
    /// 6 or 24).
    LoadTraces {
        hours: u8,
    },
    /// Load a bot's most recent durable events, or with `run`, only that
    /// run's events however old.
    LoadBotActivity {
        bot_id: String,
        run: Option<String>,
    },
    /// Load the install's own settings, which belong to no bot.
    LoadInstall,
    /// Switch the install's trace collection on or off.
    SetTelemetry {
        enabled: bool,
    },
    /// Rename the runtime: what every paired app shows beside its bots.
    RenameRuntime {
        name: String,
    },
    /// Write an export to this machine's Downloads folder. `name` is what
    /// to call the file; `contents` is its text.
    SaveExport {
        name: String,
        contents: String,
    },
    /// Load a bot's handoffs and the bots it can hand tasks to.
    LoadHandoffs {
        bot_id: String,
    },
    /// Stop the other bot's work on one of a bot's handoffs.
    CancelHandoff {
        bot_id: String,
        id: String,
    },
    /// Load the signed-in runtime's handoff links and the ones it granted.
    LoadHandoffLinks,
    /// Let the signed-in runtime's bots hand tasks to the paired runtime
    /// `runtime`'s bots, or stop them. Only from this machine: the link uses
    /// the paired runtime's address as this app knows it.
    SetHandoffLink {
        runtime: String,
        on: bool,
    },
    /// Withdraw a link the signed-in runtime granted.
    RevokeHandoffGrant {
        id: String,
    },
    /// Load a bot's work items, open and closed.
    LoadWork {
        bot_id: String,
    },
    /// Open a work item, as the owner.
    OpenWork {
        bot_id: String,
        title: String,
        notes: String,
        status: Option<crate::contracts::WorkStatus>,
        reminder_at: Option<i64>,
    },
    /// Stop one work item's running background work.
    CancelWork {
        bot_id: String,
        id: String,
    },
    /// Change, close or reopen one work item, as the owner.
    ChangeWork {
        bot_id: String,
        id: String,
        change: WorkChange,
    },
    /// Load a bot's scheduled jobs.
    LoadJobs {
        bot_id: String,
    },
    /// Schedule a job.
    AddJob {
        bot_id: String,
        job: NewJob,
    },
    /// Resume, pause, remove or run one job.
    ChangeJob {
        bot_id: String,
        id: String,
        action: JobAction,
    },
    /// Load a page of job runs: every job's, or only `job_id`'s; the
    /// newest, or the page after the cursor `before`. `ticket` comes from
    /// `RunHistory::begin_load` and returns with the answer.
    LoadJobRuns {
        bot_id: String,
        job_id: Option<String>,
        before: Option<String>,
        ticket: u64,
    },
    /// Load what one folder of a bot's workspace holds.
    LoadWorkspaceFiles {
        bot_id: String,
        path: String,
    },
    /// Save one workspace file to this machine's Downloads folder. `name`
    /// is what to call it; `revision` is the listing it was chosen from.
    DownloadWorkspaceFile {
        bot_id: String,
        path: String,
        name: String,
        revision: u64,
    },
    /// Load a bot's Discord and Telegram connections.
    LoadChannels {
        bot_id: String,
    },
    /// Load where a bot's scheduled results go.
    LoadChannelHome {
        bot_id: String,
    },
    /// Make one change to a bot's channels.
    ChangeChannel {
        bot_id: String,
        change: ChannelChange,
    },
    /// Load a bot's connections to MCP servers.
    LoadMcp {
        bot_id: String,
    },
    /// Add a connection to an MCP server.
    AddMcp {
        bot_id: String,
        connection: NewMcpConnection,
    },
    /// Enable, pause or remove one MCP connection.
    ChangeMcp {
        bot_id: String,
        id: String,
        action: McpAction,
    },
    /// Load a page of a bot's saved memories: the first, or the one after
    /// the cursor `after`. `ticket` comes from `MemoryBrowser::begin_load`
    /// and returns with the answer.
    BrowseMemory {
        bot_id: String,
        after: Option<String>,
        ticket: u64,
    },
    /// Search a bot's saved memories.
    SearchMemory {
        bot_id: String,
        query: String,
        ticket: u64,
    },
    /// Replace what one memory says.
    ReviseMemory {
        bot_id: String,
        id: String,
        content: String,
    },
    /// Remove one memory from what the bot remembers.
    ForgetMemory {
        bot_id: String,
        id: String,
    },
    /// Stop a session's run, or steer or re-queue one of its queued messages.
    Control {
        session_id: String,
        action: ControlAction,
        turn_id: Option<String>,
    },
}

/// What to do to a bot's provider connections.
#[derive(Clone, Debug, PartialEq)]
pub enum ConnectionChange {
    Add {
        provider: String,
        name: String,
        key: Secret,
    },
    Edit {
        id: String,
        name: String,
        /// `None` keeps the saved key.
        key: Option<Secret>,
    },
    Remove {
        id: String,
        name: String,
    },
    /// Try a saved connection (`id`), or a key not saved yet.
    Test {
        id: Option<String>,
        key: Option<Secret>,
    },
}

/// Timings, adjustable so tests run in milliseconds.
#[derive(Clone, Debug)]
pub struct EngineConfig {
    pub device: DevicePolicy,
    /// First and largest wait before reconnecting a dropped event stream.
    pub reconnect_min: Duration,
    pub reconnect_max: Duration,
    /// Waits between attempts to send a message that met a network error.
    pub send_retries: Vec<Duration>,
    /// Where to remember the last origin; `None` remembers nothing.
    pub settings_path: Option<PathBuf>,
    /// Where downloaded workspace files are saved; `None` saves nothing.
    pub downloads: Option<PathBuf>,
    /// The list of releases to check for updates; `None` checks nothing.
    pub releases_url: Option<String>,
    /// Where a local installation saved its ports
    /// ([`local_install::ports_file`]); `None` looks at the default port.
    pub local_ports_file: Option<PathBuf>,
    /// How often a signed-in app checks that Raphie still answers.
    pub reach_every: Duration,
}

impl Default for EngineConfig {
    fn default() -> EngineConfig {
        EngineConfig {
            device: DevicePolicy::default(),
            reconnect_min: Duration::from_secs(1),
            reconnect_max: Duration::from_secs(15),
            send_retries: vec![Duration::from_secs(1), Duration::from_secs(3)],
            settings_path: Settings::default_path(),
            downloads: dirs::download_dir(),
            releases_url: Some(updates::RELEASES_URL.to_owned()),
            local_ports_file: local_install::ports_file(),
            reach_every: Duration::from_secs(10),
        }
    }
}

/// The UI's handle on a running engine.
pub struct Client {
    inbox: mpsc::UnboundedSender<Input>,
    events: std_mpsc::Receiver<Event>,
    // `Option` so `Drop` can take the runtime out and shut it down.
    runtime: Option<tokio::runtime::Runtime>,
}

impl Client {
    /// Starts the engine on its own Tokio runtime. `notify` runs (on an engine
    /// thread) whenever new events are ready for [`Client::drain`].
    pub fn start(store: Arc<dyn TokenStore>, config: EngineConfig, notify: Notify) -> Client {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("raphie-engine")
            .enable_all()
            .build()
            .expect("the engine's runtime starts");
        let (inbox, commands) = mpsc::unbounded_channel();
        let (events_tx, events) = std_mpsc::channel();
        let paired = config
            .settings_path
            .as_deref()
            .map(|path| paired::from_settings(&Settings::load(path)))
            .unwrap_or_default();
        let engine = Engine {
            store,
            config,
            emit: Emitter {
                events: events_tx,
                notify,
            },
            inbox: inbox.clone(),
            api: None,
            bot_id: None,
            session_id: None,
            sign_in: None,
            sessions_stream: None,
            session_stream: None,
            reach: None,
            bots_missing: Default::default(),
            paired,
            pairing: None,
            pairing_generation: 0,
            main_id: None,
            others: HashMap::new(),
            watchers: HashMap::new(),
            bot_home: HashMap::new(),
        };
        runtime.spawn(engine.run(commands));
        Client {
            inbox,
            events,
            runtime: Some(runtime),
        }
    }

    /// Queues a command. Never blocks.
    pub fn send(&self, command: Command) {
        // Fails only after the engine stopped, when there is no one to tell.
        let _ = self.inbox.send(Input::Command(command));
    }

    /// Takes every event that arrived since the last call. Never blocks.
    pub fn drain(&self) -> Vec<Event> {
        self.events.try_iter().collect()
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        // Stop the engine's tasks without waiting for open streams to end.
        if let Some(runtime) = self.runtime.take() {
            runtime.shutdown_background();
        }
    }
}

/// The engine's inbox: the owner's commands plus results from its own tasks.
enum Input {
    Command(Command),
    Authorized {
        api: ApiClient,
    },
    SessionCreated {
        bot_id: String,
        session_id: String,
    },
    /// A bot was deleted: stop following it if it is the one open.
    BotDeleted {
        bot_id: String,
    },
    /// A decision was recorded: read the open conversation `session_id`
    /// afresh, in case its stream stopped carrying changes.
    Resync {
        session_id: String,
    },
    /// A request came back 401: the token is no longer valid.
    Expired,
    /// The runtime answers again after signing in found it out of reach:
    /// list its bots, as signing in would have.
    LoadBots,
    /// A pairing ended: the runtime now paired, or why not. `generation`
    /// tells a pairing since cancelled or replaced from the current one.
    Paired {
        generation: u64,
        result: Result<PairedRuntimeView, String>,
    },
    /// Which runtime the app signed in to at `origin`.
    MainIdentity {
        origin: Origin,
        id: String,
    },
    /// The paired runtimes as just checked.
    PairedChecked(Vec<PairedRuntimeView>),
    /// A paired runtime's client, with its token, ready for its bots.
    PairedApi {
        runtime: String,
        api: ApiClient,
    },
    /// A runtime's bots as it just listed them; `runtime` is `""` for the
    /// signed-in one.
    Listed {
        runtime: String,
        bots: Vec<BotProfile>,
    },
    /// A bot was created on `runtime`.
    Created {
        runtime: String,
        profile: BotProfile,
    },
    /// A paired runtime refused this app's token.
    Refused {
        runtime: String,
    },
    /// The signed-in runtime refused this app's token, checked after some
    /// request was refused.
    SignedOut,
}

/// Sends events to the UI and wakes it. Cloned into every task.
#[derive(Clone)]
struct Emitter {
    events: std_mpsc::Sender<Event>,
    notify: Notify,
}

impl Emitter {
    fn emit(&self, event: Event) {
        if self.events.send(event).is_ok() {
            (self.notify)();
        }
    }
}

/// A spawned task that is cancelled when this value is dropped or replaced.
///
/// Tokio does not cancel a task when its `JoinHandle` is dropped, so this
/// wrapper does (RAII: cleanup tied to a value's lifetime). Assigning a new
/// What a sign-in command asks of the runtime.
enum SignInStep {
    Start {
        provider: String,
        name: String,
        connection_id: Option<String>,
    },
    Poll {
        id: String,
    },
    Answer {
        id: String,
        prompt_id: String,
        value: Secret,
    },
    Cancel {
        id: String,
    },
}

/// `Task` to a field drops the old one, which aborts the old stream.
struct Task(JoinHandle<()>);

impl Task {
    fn spawn(future: impl Future<Output = ()> + Send + 'static) -> Task {
        Task(tokio::spawn(future))
    }
}

impl Drop for Task {
    fn drop(&mut self) {
        self.0.abort();
    }
}

struct Engine {
    store: Arc<dyn TokenStore>,
    config: EngineConfig,
    emit: Emitter,
    inbox: mpsc::UnboundedSender<Input>,
    /// Present while signed in.
    api: Option<ApiClient>,
    bot_id: Option<String>,
    session_id: Option<String>,
    sign_in: Option<Task>,
    sessions_stream: Option<Task>,
    session_stream: Option<Task>,
    /// Checks, while signed in, that Raphie still answers.
    reach: Option<Task>,
    /// Signing in could not list the bots because the runtime was out of
    /// reach; the reach check lists them once it answers.
    bots_missing: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// The other runtimes this app is paired with, kept in the settings.
    paired: Vec<PairedRuntimeView>,
    /// A pairing waiting for its approval.
    pairing: Option<Task>,
    /// Counts pairings, so a late answer from one cancelled or replaced
    /// leaves the dialog alone.
    pairing_generation: u64,
    /// The identity of the runtime this app signed in to, once known.
    main_id: Option<String>,
    /// Each paired runtime's client, by runtime id, once its token is read.
    others: HashMap<String, ApiClient>,
    /// Lists each paired runtime's bots and checks that it answers.
    watchers: HashMap<String, Task>,
    /// The paired runtime each of its bots runs on; a bot not here runs on
    /// the signed-in one. Bot ids are UUIDs, unique across runtimes.
    bot_home: HashMap<String, String>,
}

impl Engine {
    async fn run(mut self, mut inbox: mpsc::UnboundedReceiver<Input>) {
        // Each input is handled quickly; anything slow is spawned as a task,
        // so the loop is always ready for the next command.
        while let Some(input) = inbox.recv().await {
            match input {
                Input::Command(command) => self.command(command),
                Input::Authorized { api } => self.authorized(api),
                Input::SessionCreated { bot_id, session_id } => {
                    if self.bot_id.as_deref() == Some(bot_id.as_str()) && self.session_id.is_none()
                    {
                        self.open_session(Some(session_id.clone()));
                        self.emit.emit(Event::SessionCreated { bot_id, session_id });
                    }
                }
                Input::Resync { session_id } => {
                    if self.session_id.as_deref() == Some(session_id.as_str()) {
                        self.open_session(Some(session_id));
                    }
                }
                Input::BotDeleted { bot_id } => {
                    if self.bot_id.as_deref() == Some(bot_id.as_str()) {
                        self.bot_id = None;
                        self.session_id = None;
                        self.sessions_stream = None;
                        self.session_stream = None;
                    }
                    self.emit.emit(Event::BotDeleted { bot_id });
                }
                Input::LoadBots => self.load_bots(),
                Input::Paired { generation, result } => self.paired(generation, result),
                Input::PairedChecked(checked) => self.paired_checked(checked),
                Input::MainIdentity { origin, id } => {
                    if self.api.as_ref().is_some_and(|api| api.origin() == &origin) {
                        self.main_id = Some(id);
                        self.drop_main_from_paired();
                    }
                }
                Input::Expired => self.confirm_expired(),
                Input::SignedOut => {
                    if let Some(api) = self.api.take() {
                        self.sign_out(api.origin().clone(), Some(signed_out_notice()));
                    }
                }
                Input::PairedApi { runtime, api } => {
                    if self.watchers.contains_key(&runtime) {
                        self.others.insert(runtime, api);
                    }
                }
                Input::Listed { runtime, bots } => self.listed(runtime, bots),
                Input::Created { runtime, profile } => {
                    if !runtime.is_empty() {
                        self.bot_home.insert(profile.id.clone(), runtime.clone());
                    }
                    self.emit.emit(Event::BotCreated { runtime, profile });
                }
                Input::Refused { runtime } => {
                    if let Some(known) = self.paired.iter_mut().find(|known| known.id == runtime) {
                        known.paired = false;
                        self.emit.emit(Event::PairedRuntimes(self.paired.clone()));
                    }
                }
            }
        }
    }

    fn command(&mut self, command: Command) {
        match command {
            Command::Connect { origin } => self.connect(origin, false),
            Command::Restore { origin } => self.connect(origin, true),
            Command::LoadPairedRuntimes => self.load_paired_runtimes(),
            Command::PairRuntime { origin } => self.pair_runtime(origin),
            Command::CancelPairing => self.stop_pairing(),
            Command::ForgetRuntime { origin } => self.forget_runtime(origin),
            Command::CancelSignIn => {
                self.sign_in = None;
                self.emit.emit(Event::SignedOut { notice: None });
            }
            Command::SignOut => {
                if let Some(api) = self.api.take() {
                    self.stop_pairing();
                    self.sign_out(api.origin().clone(), None);
                }
            }
            Command::ChangeAddress => {
                if self.api.take().is_some() {
                    self.stop_pairing();
                    self.leave_host();
                    self.emit.emit(Event::SignedOut { notice: None });
                }
            }
            Command::CheckReach => self.check_reach(),
            Command::SelectBot { bot_id } => self.select_bot(bot_id),
            Command::SelectSession { session_id } => self.open_session(session_id),
            Command::LoadMoreSessions { after } => self.load_more_sessions(after),
            Command::LoadOlder { session_id, before } => self.load_older(session_id, before),
            Command::Send {
                text,
                attachments,
                model,
                approval_mode,
                quote,
            } => self.send(text, attachments, model, approval_mode, quote),
            Command::LoadInbox {
                session_bots,
                job_bots,
            } => self.load_inbox(session_bots, job_bots),
            Command::AcknowledgeRun { bot_id, run_id } => self.acknowledge_run(bot_id, run_id),
            Command::CheckForUpdates => self.check_for_updates(),
            Command::FindLocalInstall => self.find_local_install(),
            Command::LoadPreview { bot_id, id } => self.load_preview(bot_id, id),
            Command::StartProviderSignIn {
                bot_id,
                provider,
                name,
                connection_id,
            } => self.provider_sign_in(
                bot_id,
                SignInStep::Start {
                    provider,
                    name,
                    connection_id,
                },
            ),
            Command::PollProviderSignIn { bot_id, id } => {
                self.provider_sign_in(bot_id, SignInStep::Poll { id })
            }
            Command::AnswerProviderSignIn {
                bot_id,
                id,
                prompt_id,
                value,
            } => self.provider_sign_in(
                bot_id,
                SignInStep::Answer {
                    id,
                    prompt_id,
                    value,
                },
            ),
            Command::CancelProviderSignIn { bot_id, id } => {
                self.provider_sign_in(bot_id, SignInStep::Cancel { id });
            }
            Command::MarkRead {
                bot_id,
                session_id,
                reply_count,
            } => self.mark_read(bot_id, session_id, reply_count),
            Command::LoadApprovalMode { session_id } => self.load_approval_mode(session_id),
            Command::SetApprovalMode { session_id, mode } => {
                self.set_approval_mode(session_id, mode);
            }
            Command::ChooseModel { session_id, model } => self.choose_model(session_id, model),
            Command::Attach { bot_id, uploads } => self.attach(bot_id, uploads),
            Command::DownloadAttachment { bot_id, id, name } => {
                self.download_attachment(bot_id, id, name);
            }
            Command::Decide {
                approval_id,
                decision,
                scope,
            } => self.decide(approval_id, decision, scope),
            Command::Answer { ask_id, answer } => self.answer(ask_id, answer),
            Command::Control {
                session_id,
                action,
                turn_id,
            } => self.control(session_id, action, turn_id),
            Command::RefreshBots => self.refresh_bots(),
            Command::ChangeConnection { bot_id, change } => self.change_connection(bot_id, change),
            Command::LoadSettings { bot_id } => self.load_settings(bot_id),
            Command::LoadMemory { bot_id } => self.load_memory(bot_id),
            Command::SaveMemory { bot_id, update } => self.save_memory(bot_id, update),
            Command::TestMemory { bot_id } => self.test_memory(bot_id),
            Command::LoadBotHistory { bot_id } => self.load_bot_history(bot_id),
            Command::LoadPersonalityPresets => self.load_personality_presets(),
            Command::CreateBot { bot, runtime } => self.create_bot(bot, runtime),
            Command::DeleteBot {
                bot_id,
                name,
                revision,
            } => self.delete_bot(bot_id, name, revision),
            Command::LoadSkills { bot_id } => self.load_skills(bot_id),
            Command::LoadSkill { bot_id, name } => self.load_skill(bot_id, name),
            Command::LoadSkillChange {
                bot_id,
                note,
                call,
                from,
                to,
            } => self.load_skill_change(bot_id, note, call, from, to),
            Command::UndoSkillChange { bot_id, id } => self.undo_skill_change(bot_id, id),
            Command::SaveSkill {
                bot_id,
                name,
                skill,
                create,
            } => self.change_skill(
                bot_id,
                SkillChange::Save {
                    name,
                    skill,
                    create,
                },
            ),
            Command::EnableSkill {
                bot_id,
                name,
                enabled,
            } => self.change_skill(bot_id, SkillChange::Enable { name, enabled }),
            Command::RemoveSkill { bot_id, name } => {
                self.change_skill(bot_id, SkillChange::Remove { name })
            }
            Command::ImportSkills {
                bot_id,
                source,
                replace,
            } => self.change_skill(bot_id, SkillChange::Import { source, replace }),
            Command::LoadOwner { bot_id } => self.load_owner(bot_id),
            Command::SaveOwner { bot_id, owner } => self.save_owner(bot_id, owner),
            Command::LoadRuntimeInfo => self.load_runtime_info(),
            Command::LoadSandbox { bot_id } => self.load_sandbox(bot_id),
            Command::SaveSandbox { bot_id, update } => self.save_sandbox(bot_id, update),
            Command::LoadTraces { hours } => self.load_traces(hours),
            Command::LoadBotActivity { bot_id, run } => self.load_bot_activity(bot_id, run),
            Command::LoadInstall => self.load_install(),
            Command::SetTelemetry { enabled } => self.set_telemetry(enabled),
            Command::RenameRuntime { name } => self.rename_runtime(name),
            Command::SaveExport { name, contents } => self.save_export(name, contents),
            Command::LoadHandoffs { bot_id } => self.load_handoffs(bot_id),
            Command::CancelHandoff { bot_id, id } => self.cancel_handoff(bot_id, id),
            Command::LoadHandoffLinks => self.load_handoff_links(),
            Command::SetHandoffLink { runtime, on } => self.set_handoff_link(runtime, on),
            Command::RevokeHandoffGrant { id } => self.revoke_handoff_grant(id),
            Command::LoadWork { bot_id } => self.load_work(bot_id),
            Command::OpenWork {
                bot_id,
                title,
                notes,
                status,
                reminder_at,
            } => self.save_work(
                bot_id,
                None,
                WorkChange {
                    title: Some(title),
                    notes: Some(notes),
                    status,
                    reminder_at: reminder_at.map(Some),
                },
            ),
            Command::ChangeWork { bot_id, id, change } => self.save_work(bot_id, Some(id), change),
            Command::CancelWork { bot_id, id } => self.cancel_work(bot_id, id),
            Command::LoadJobs { bot_id } => self.load_jobs(bot_id),
            Command::AddJob { bot_id, job } => self.add_job(bot_id, job),
            Command::ChangeJob { bot_id, id, action } => self.change_job(bot_id, id, action),
            Command::LoadJobRuns {
                bot_id,
                job_id,
                before,
                ticket,
            } => self.load_job_runs(bot_id, job_id, before, ticket),
            Command::LoadWorkspaceFiles { bot_id, path } => self.load_workspace_files(bot_id, path),
            Command::DownloadWorkspaceFile {
                bot_id,
                path,
                name,
                revision,
            } => self.download_workspace_file(bot_id, path, name, revision),
            Command::LoadChannels { bot_id } => self.load_channels(bot_id),
            Command::LoadChannelHome { bot_id } => self.load_channel_home(bot_id),
            Command::ChangeChannel { bot_id, change } => self.change_channel(bot_id, change),
            Command::LoadMcp { bot_id } => self.load_mcp(bot_id),
            Command::AddMcp { bot_id, connection } => self.add_mcp(bot_id, connection),
            Command::ChangeMcp { bot_id, id, action } => self.change_mcp(bot_id, id, action),
            Command::BrowseMemory {
                bot_id,
                after,
                ticket,
            } => self.browse_memory(bot_id, after, ticket),
            Command::SearchMemory {
                bot_id,
                query,
                ticket,
            } => self.search_memory(bot_id, query, ticket),
            Command::ReviseMemory {
                bot_id,
                id,
                content,
            } => self.change_memory(bot_id, id, Some(content)),
            Command::ForgetMemory { bot_id, id } => self.change_memory(bot_id, id, None),
            Command::SetDefaultModel {
                bot_id,
                model_id,
                connection_id,
            } => self.set_default_model(bot_id, model_id, connection_id),
            Command::SaveProfile { bot_id, update } => self.save_profile(bot_id, update),
        }
    }

    // ----- Signing in and out -----

    fn connect(&mut self, origin: Origin, restore_only: bool) {
        // Starting over: drop the old session's streams and any sign-in.
        self.api = None;
        self.sessions_stream = None;
        self.session_stream = None;
        self.emit.emit(Event::Connecting {
            origin: origin.clone(),
        });
        let api = match ApiClient::new(origin) {
            Ok(api) => api,
            Err(error) => {
                self.emit.emit(Event::SignedOut {
                    notice: Some(error.to_string()),
                });
                return;
            }
        };
        let store = self.store.clone();
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let policy = self.config.device;
        self.sign_in = Some(Task::spawn(async move {
            match sign_in(api, store, policy, restore_only, &emit).await {
                Ok(Some(api)) => {
                    let _ = inbox.send(Input::Authorized { api });
                }
                Ok(None) => emit.emit(Event::SignedOut { notice: None }),
                Err(message) => emit.emit(Event::SignedOut {
                    notice: Some(message),
                }),
            }
        }));
    }

    fn authorized(&mut self, api: ApiClient) {
        self.sign_in = None;
        if let Some(path) = &self.config.settings_path {
            // Change only the origin: the file also holds the appearance.
            let mut settings = Settings::load(path);
            settings.origin = Some(api.origin().as_str().to_owned());
            // Remembering the origin is a convenience; failing to is harmless.
            let _ = settings.save(path);
        }
        self.emit.emit(Event::SignedIn {
            origin: api.origin().clone(),
        });
        self.api = Some(api.clone());
        self.main_id = None;
        // A runtime paired before is now the signed-in one: it shares its
        // token with the sign-in, so it leaves the list of other runtimes.
        self.drop_main_from_paired();
        self.bot_id = None;
        self.session_id = None;
        self.watch_reach(api.clone());
        tell_host_version(&self.emit, &api);
        // The runtime's name, for where the bots run.
        self.load_runtime_info();
        self.watch_paired();
        // Who is signed in, for Settings → Account. Nothing depends on it, so
        // a failure only leaves the name out.
        let emit = self.emit.clone();
        let account_api = api.clone();
        tokio::spawn(async move {
            if let Ok(account) = account_api.account().await {
                emit.emit(Event::Account(account));
            }
        });
        self.load_bots();
    }

    /// Lists the signed-in runtime's bots, then selects the first through
    /// the inbox so the selection happens on the engine loop like any
    /// other. A runtime that does not answer is reported as such, and its
    /// bots are listed once it answers again.
    fn load_bots(&mut self) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let missing = self.bots_missing.clone();
        tokio::spawn(async move {
            let answer = api.bots().await;
            match answer {
                Ok(bots) => {
                    let first = first_bot(&bots);
                    let _ = inbox.send(Input::Listed {
                        runtime: String::new(),
                        bots,
                    });
                    if let Some(bot_id) = first {
                        let _ = inbox.send(Input::Command(Command::SelectBot { bot_id }));
                    }
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => match reach_of::<()>(&Err(error.clone())) {
                    // Out of reach: the bots it listed last show, offline,
                    // until the reach check finds it back.
                    Some(reach) if reach != Reach::Up => {
                        missing.store(true, std::sync::atomic::Ordering::SeqCst);
                        emit.emit(Event::Reach(reach));
                    }
                    _ => emit.emit(Event::Problem(error.to_string())),
                },
            }
        });
    }

    /// Stops everything that talks to the signed-in host.
    fn leave_host(&mut self) {
        self.sign_in = None;
        self.sessions_stream = None;
        self.session_stream = None;
        self.reach = None;
        self.bot_id = None;
        self.session_id = None;
        self.watchers.clear();
        self.others.clear();
        self.bot_home.clear();
    }

    fn sign_out(&mut self, origin: Origin, notice: Option<String>) {
        self.leave_host();
        let store = self.store.clone();
        let emit = self.emit.clone();
        tokio::spawn(async move {
            // The credential store is a blocking OS call: run it on Tokio's
            // blocking pool so it cannot stall the async worker threads.
            let deleted = tokio::task::spawn_blocking(move || store.delete(&origin)).await;
            let notice = match deleted {
                Ok(Err(error)) => Some(error.to_string()),
                _ => notice,
            };
            emit.emit(Event::SignedOut { notice });
        });
    }

    // ----- Other runtimes -----

    /// Lists the paired runtimes at once, then again once each is checked.
    fn load_paired_runtimes(&mut self) {
        self.emit.emit(Event::PairedRuntimes(self.paired.clone()));
        let store = self.store.clone();
        let inbox = self.inbox.clone();
        let runtimes = self.paired.clone();
        tokio::spawn(async move {
            let checked = paired::check(runtimes, store).await;
            let _ = inbox.send(Input::PairedChecked(checked));
        });
    }

    fn pair_runtime(&mut self, origin: Origin) {
        if self.api.as_ref().is_some_and(|api| api.origin() == &origin) {
            self.emit.emit(Event::Pairing(Pairing::Failed(
                "That address is the runtime this app signed in to.".into(),
            )));
            return;
        }
        self.emit
            .emit(Event::Pairing(Pairing::Asking(origin.clone())));
        self.pairing_generation += 1;
        let generation = self.pairing_generation;
        let main = self.api.clone();
        let main_id = self.main_id.clone();
        let known = self.paired.clone();
        let store = self.store.clone();
        let policy = self.config.device;
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        self.pairing = Some(Task::spawn(async move {
            let code_origin = origin.clone();
            let approved = paired::approve(origin, main, main_id, policy, |code| {
                emit.emit(Event::Pairing(Pairing::Approve {
                    origin: code_origin,
                    code,
                }));
            })
            .await;
            match approved {
                // Approved there: finish apart from this task, so cancelling
                // now cannot leave a token kept but unlisted.
                Ok(approved) => {
                    tokio::spawn(async move {
                        let result = paired::finish(approved, known, store).await;
                        let _ = inbox.send(Input::Paired { generation, result });
                    });
                }
                Err(message) => {
                    let _ = inbox.send(Input::Paired {
                        generation,
                        result: Err(message),
                    });
                }
            }
        }));
    }

    /// Stops waiting for a pairing; one already approved still finishes,
    /// and is listed without a word.
    fn stop_pairing(&mut self) {
        self.pairing = None;
        self.pairing_generation += 1;
        self.emit.emit(Event::Pairing(Pairing::Idle));
    }

    /// A pairing ended. A runtime paired again, at its address or under its
    /// identity, replaces its old entry. One that ended after it was
    /// cancelled is listed, since its token is kept, but says nothing.
    fn paired(&mut self, generation: u64, result: Result<PairedRuntimeView, String>) {
        let current = generation == self.pairing_generation;
        if current {
            self.pairing = None;
        }
        match result {
            Ok(runtime) => {
                let name = runtime.name.clone();
                self.paired
                    .retain(|known| known.id != runtime.id && known.origin != runtime.origin);
                self.paired.push(runtime);
                self.save_paired();
                self.emit.emit(Event::PairedRuntimes(self.paired.clone()));
                // Paired again: its new token replaces the old client.
                if let Some(id) = self.paired.last().map(|runtime| runtime.id.clone()) {
                    self.watchers.remove(&id);
                    self.others.remove(&id);
                }
                self.watch_paired();
                if current {
                    self.emit.emit(Event::Pairing(Pairing::Paired(name)));
                }
            }
            Err(message) if current => self.emit.emit(Event::Pairing(Pairing::Failed(message))),
            Err(_) => {}
        }
    }

    /// A check's answers, applied to the runtimes still listed: one forgotten
    /// or paired while it ran stays as it is now.
    fn paired_checked(&mut self, checked: Vec<PairedRuntimeView>) {
        let mut renamed = false;
        for runtime in &mut self.paired {
            if let Some(answer) = checked
                .iter()
                .find(|answer| answer.origin == runtime.origin && answer.id == runtime.id)
            {
                runtime.paired = answer.paired;
                if runtime.name != answer.name {
                    runtime.name = answer.name.clone();
                    renamed = true;
                }
            }
        }
        // Only names are kept in the file; whether each is paired is checked.
        if renamed {
            self.save_paired();
        }
        self.emit.emit(Event::PairedRuntimes(self.paired.clone()));
    }

    /// Drops the signed-in runtime from the paired list, by address or by
    /// identity, leaving its token to the sign-in.
    fn drop_main_from_paired(&mut self) {
        let Some(api) = &self.api else { return };
        let before = self.paired.len();
        let main_id = self.main_id.as_deref();
        self.paired.retain(|runtime| {
            &runtime.origin != api.origin() && Some(runtime.id.as_str()) != main_id
        });
        if self.paired.len() != before {
            self.save_paired();
            self.emit.emit(Event::PairedRuntimes(self.paired.clone()));
            self.watch_paired();
        }
    }

    fn forget_runtime(&mut self, origin: Origin) {
        // Forgetting a runtime ends the signed-in runtime's link to it too,
        // best effort, while this app can still say which one it is.
        let unlink = self
            .api
            .clone()
            .filter(|home| home.origin().is_local() && home.origin() != &origin)
            .zip(
                self.paired
                    .iter()
                    .find(|runtime| runtime.origin == origin)
                    .map(|runtime| runtime.id.clone()),
            );
        self.paired.retain(|runtime| runtime.origin != origin);
        self.save_paired();
        self.emit.emit(Event::PairedRuntimes(self.paired.clone()));
        self.watch_paired();
        // The signed-in runtime's token belongs to the sign-in.
        if self.api.as_ref().is_some_and(|api| api.origin() == &origin) {
            return;
        }
        let store = self.store.clone();
        let emit = self.emit.clone();
        tokio::spawn(async move {
            if let Some((home, id)) = unlink
                && handoff_links::unlink(&home, &id).await.is_ok()
                && let Ok(links) = home.handoff_links().await
            {
                emit.emit(Event::HandoffLinks(links));
            }
            if let Err(message) = paired::forget(store, origin).await {
                emit.emit(Event::Problem(message));
            }
        });
    }

    /// Keeps the paired list in the settings file, beside the appearance
    /// and the last origin.
    fn save_paired(&self) {
        if let Some(path) = &self.config.settings_path {
            let mut settings = Settings::load(path);
            settings.paired = paired::to_settings(&self.paired);
            // A list that is not saved is paired again next launch; the
            // tokens are kept either way.
            let _ = settings.save(path);
        }
    }

    // ----- Whether Raphie answers -----

    /// Checks every `reach_every` that Raphie still answers, and reports
    /// when that changes.
    fn watch_reach(&mut self, api: ApiClient) {
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let every = self.config.reach_every;
        let missing = self.bots_missing.clone();
        self.reach = Some(Task::spawn(async move {
            let mut last = Reach::Up;
            // The name and release sign-in fetched; a rename anywhere, or
            // an update, shows up here.
            let mut said = None;
            loop {
                sleep(every).await;
                let answer = api.reach().await;
                let Some(reach) = reach_of(&answer) else {
                    let _ = inbox.send(Input::Expired);
                    return;
                };
                if let Ok(Some(info)) = answer
                    && said.as_ref() != Some(&(info.name.clone(), info.version.clone()))
                {
                    said = Some((info.name.clone(), info.version.clone()));
                    emit.emit(Event::RuntimeInfo {
                        origin: api.origin().clone(),
                        info,
                    });
                }
                // Signing in found it out of reach: back now, its bots load.
                // This check never saw it down, so it says so itself.
                if reach == Reach::Up && missing.swap(false, std::sync::atomic::Ordering::SeqCst) {
                    let _ = inbox.send(Input::LoadBots);
                    if last == Reach::Up {
                        emit.emit(Event::Reach(Reach::Up));
                    }
                }
                if reach != last {
                    // Back after a stop: perhaps updated meanwhile.
                    if reach == Reach::Up {
                        tell_host_version(&emit, &api);
                    }
                    last = reach.clone();
                    emit.emit(Event::Reach(reach));
                }
            }
        }));
    }

    fn check_reach(&mut self) {
        let Some(api) = self.api.clone() else { return };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let answer = api.reach().await;
            match reach_of(&answer) {
                Some(reach) => {
                    if reach == Reach::Up {
                        tell_host_version(&emit, &api);
                    }
                    if let Ok(Some(info)) = answer {
                        emit.emit(Event::RuntimeInfo {
                            origin: api.origin().clone(),
                            info,
                        });
                    }
                    emit.emit(Event::Reach(reach));
                }
                None => {
                    let _ = inbox.send(Input::Expired);
                }
            }
        });
    }

    // ----- Bots on paired runtimes -----

    /// The client for the runtime `bot_id` runs on: the signed-in one, or
    /// a paired one once its token is read.
    fn api_for(&self, bot_id: &str) -> Option<ApiClient> {
        match self.bot_home.get(bot_id) {
            Some(runtime) => self.others.get(runtime).cloned(),
            None => self.api.clone(),
        }
    }

    /// The client for the open bot's runtime.
    fn active_api(&self) -> Option<ApiClient> {
        self.bot_id
            .as_deref()
            .and_then(|bot_id| self.api_for(bot_id))
    }

    /// The paired runtime `bot_id` runs on; `""` for the signed-in one.
    fn runtime_of(&self, bot_id: &str) -> String {
        self.bot_home.get(bot_id).cloned().unwrap_or_default()
    }

    /// A runtime's bots as it just listed them: each paired one's are
    /// remembered as running there, then the app hears of them.
    fn listed(&mut self, runtime: String, bots: Vec<BotProfile>) {
        if !runtime.is_empty() {
            if !self.watchers.contains_key(&runtime) {
                // Forgotten while it answered.
                return;
            }
            self.bot_home.retain(|_, home| home != &runtime);
            for bot in &bots {
                self.bot_home.insert(bot.id.clone(), runtime.clone());
            }
        }
        self.emit.emit(Event::Bots { runtime, bots });
    }

    /// Follows every paired runtime while signed in: one watcher each,
    /// started for a runtime newly paired and stopped for one forgotten.
    fn watch_paired(&mut self) {
        if self.api.is_none() {
            return;
        }
        let listed: Vec<String> = self
            .paired
            .iter()
            .map(|runtime| runtime.id.clone())
            .collect();
        self.watchers.retain(|id, _| listed.contains(id));
        self.others.retain(|id, _| listed.contains(id));
        self.bot_home.retain(|_, home| listed.contains(home));
        self.emit.emit(Event::PairedRuntimes(self.paired.clone()));
        for runtime in self.paired.clone() {
            if self.watchers.contains_key(&runtime.id) {
                continue;
            }
            let id = runtime.id.clone();
            let task = Task::spawn(watch_runtime(
                runtime,
                self.store.clone(),
                self.inbox.clone(),
                self.emit.clone(),
                self.config.reach_every,
            ));
            self.watchers.insert(id, task);
        }
    }

    /// Some request was refused. Signs out only if the signed-in runtime
    /// refuses this app too: a paired runtime refusing it is shown on that
    /// runtime instead, by its watcher.
    fn confirm_expired(&mut self) {
        let Some(api) = self.api.clone() else { return };
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            if let Err(ApiError::Unauthenticated) = api.reach().await {
                let _ = inbox.send(Input::SignedOut);
            }
        });
    }

    // ----- Bots and sessions -----

    fn select_bot(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        self.bot_id = Some(bot_id.clone());
        self.session_id = None;
        self.session_stream = None;
        self.emit.emit(Event::BotSelected {
            bot_id: bot_id.clone(),
        });
        let path = bot_path(&bot_id, "/api/sessions/events");
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let config = self.config.clone();
        self.sessions_stream = Some(Task::spawn(async move {
            follow::<Page<SessionSummary>>(&api, &path, &config, &inbox, &emit, |page| {
                Event::Sessions {
                    bot_id: bot_id.clone(),
                    page,
                    more: false,
                }
            })
            .await;
        }));
    }

    fn load_more_sessions(&mut self, after: String) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.sessions(&bot_id, Some(&after)).await {
                Ok(page) => emit.emit(Event::Sessions {
                    bot_id,
                    page,
                    more: true,
                }),
                Err(error) => report(error, &inbox, &emit),
            }
        });
    }

    fn open_session(&mut self, session_id: Option<String>) {
        self.session_id = session_id.clone();
        self.session_stream = None;
        let (Some(api), Some(bot_id), Some(session_id)) =
            (self.active_api(), self.bot_id.clone(), session_id)
        else {
            return;
        };
        let path = bot_path(&bot_id, &format!("/api/sessions/{session_id}/events"));
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let config = self.config.clone();
        self.session_stream = Some(Task::spawn(async move {
            follow::<SessionObservation>(&api, &path, &config, &inbox, &emit, |observation| {
                Event::Observation {
                    session_id: session_id.clone(),
                    observation: Box::new(observation),
                }
            })
            .await;
        }));
    }

    fn load_older(&mut self, session_id: String, before: String) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.history(&bot_id, &session_id, &before).await {
                Ok(page) => emit.emit(Event::OlderTurns { session_id, page }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::OlderFailed {
                    session_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    // ----- Messages and approvals -----

    fn send(
        &mut self,
        text: String,
        attachments: Vec<String>,
        model: Option<ModelSelection>,
        approval_mode: Option<ApprovalMode>,
        quote: Option<QuoteRef>,
    ) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            self.emit.emit(Event::MessageFailed {
                message: "Choose a bot before sending.".into(),
            });
            return;
        };
        let message = SubmitMessage {
            text,
            // One id per message, reused on retry: the runtime admits it once.
            event_id: uuid::Uuid::new_v4().to_string(),
            session_id: self.session_id.clone(),
            attachments,
            // Only a new session takes its model and command mode from
            // the message. `filter` keeps a value only when the test holds.
            model: model.filter(|_| self.session_id.is_none()),
            approval_mode: approval_mode.filter(|_| self.session_id.is_none()),
            // A quote points into the open session, so needs one.
            quote: quote.filter(|_| self.session_id.is_some()),
        };
        let new_session = message.session_id.is_none();
        let retries = self.config.send_retries.clone();
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let mut waits = retries.into_iter();
            let result = loop {
                match api.submit(&bot_id, &message).await {
                    Err(error) if error.is_transient() => match waits.next() {
                        Some(wait) => sleep(wait).await,
                        None => break Err(error),
                    },
                    other => break other,
                }
            };
            match result {
                Ok(receipt) => {
                    if new_session {
                        let _ = inbox.send(Input::SessionCreated {
                            bot_id,
                            session_id: receipt.session_id.clone(),
                        });
                    }
                    emit.emit(Event::MessageAccepted { receipt });
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::MessageFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_inbox(&mut self, session_bots: Vec<String>, job_bots: Vec<String>) {
        // One task per request, so a slow bot does not hold up the rest.
        // Each bot is asked on its own runtime.
        for bot_id in session_bots {
            let Some(api) = self.api_for(&bot_id) else {
                continue;
            };
            let (emit, inbox) = (self.emit.clone(), self.inbox.clone());
            tokio::spawn(async move {
                match api.sessions(&bot_id, None).await {
                    Ok(page) => emit.emit(Event::InboxSessions {
                        bot_id,
                        sessions: page.items,
                    }),
                    Err(ApiError::Unauthenticated) => {
                        let _ = inbox.send(Input::Expired);
                    }
                    // A missed round keeps what was known; the next one
                    // asks again.
                    Err(_) => {}
                }
            });
        }
        for bot_id in job_bots {
            let Some(api) = self.api_for(&bot_id) else {
                continue;
            };
            let (emit, inbox) = (self.emit.clone(), self.inbox.clone());
            tokio::spawn(async move {
                match api.job_notifications(&bot_id).await {
                    Ok(page) => emit.emit(Event::JobUpdates {
                        bot_id,
                        updates: JobUpdates {
                            // An older runtime sends no total: count what came.
                            total: page.total.unwrap_or(page.items.len()),
                            more: page.next.is_some(),
                            runs: page.items,
                        },
                    }),
                    Err(ApiError::Unauthenticated) => {
                        let _ = inbox.send(Input::Expired);
                    }
                    Err(_) => emit.emit(Event::JobUpdatesFailed { bot_id }),
                }
            });
        }
    }

    fn acknowledge_run(&mut self, bot_id: String, run_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.acknowledge_run(&bot_id, &run_id).await {
                Ok(()) => emit.emit(Event::RunAcknowledged { bot_id, run_id }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(_) => emit.emit(Event::RunAcknowledgeFailed),
            }
        });
    }

    /// One step of a subscription sign-in; the answer reports where it is.
    fn provider_sign_in(&mut self, bot_id: String, step: SignInStep) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let answer = match &step {
                SignInStep::Start {
                    provider,
                    name,
                    connection_id,
                } => {
                    api.start_sign_in(&bot_id, provider, name, connection_id.as_deref())
                        .await
                }
                SignInStep::Poll { id } => api.sign_in(&bot_id, id).await,
                SignInStep::Answer {
                    id,
                    prompt_id,
                    value,
                } => api.answer_sign_in(&bot_id, id, prompt_id, value).await,
                SignInStep::Cancel { id } => api.cancel_sign_in(&bot_id, id).await,
            };
            match answer {
                Ok(sign_in) => emit.emit(Event::ProviderSignIn { bot_id, sign_in }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // A poll that fails is tried again on the next tick.
                Err(_) if matches!(step, SignInStep::Poll { .. }) => {}
                Err(error) => emit.emit(Event::ProviderSignInFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn mark_read(&mut self, bot_id: String, session_id: String, reply_count: u32) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            // A failure is harmless: this computer's own record still has
            // it, and the next read sends again.
            if let Err(ApiError::Unauthenticated) =
                api.mark_read(&bot_id, &session_id, reply_count).await
            {
                let _ = inbox.send(Input::Expired);
            }
        });
    }

    fn load_preview(&mut self, bot_id: String, id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.download_attachment(&bot_id, &id).await {
                Ok(bytes) => emit.emit(Event::PreviewLoaded {
                    bot_id,
                    id,
                    bytes: bytes.into(),
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(_) => emit.emit(Event::PreviewFailed { bot_id, id }),
            }
        });
    }

    fn check_for_updates(&mut self) {
        // About shows the signed-in Raphie's version beside this app's,
        // so look at both again.
        if let Some(api) = &self.api {
            tell_host_version(&self.emit, api);
        }
        let emit = self.emit.clone();
        let Some(url) = self.config.releases_url.clone() else {
            emit.emit(Event::UpdateChecked(Err(
                "Update checks are off in this build.".into(),
            )));
            return;
        };
        tokio::spawn(async move {
            emit.emit(Event::UpdateChecked(updates::check(&url).await));
        });
    }

    fn find_local_install(&mut self) {
        let emit = self.emit.clone();
        let origin = local_install::origin_at(self.config.local_ports_file.as_deref());
        tokio::spawn(async move {
            let found = local_install::answers(&origin).await;
            emit.emit(Event::LocalInstall(found.then_some(origin)));
        });
    }

    fn load_approval_mode(&mut self, session_id: String) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.approval_mode(&bot_id, &session_id).await {
                Ok(mode) => emit.emit(Event::ApprovalMode { session_id, mode }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(_) => emit.emit(Event::ApprovalModeFailed { session_id }),
            }
        });
    }

    fn set_approval_mode(&mut self, session_id: String, mode: ApprovalMode) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.set_approval_mode(&bot_id, &session_id, mode).await {
                // The runtime's answer is the mode now in force.
                Ok(mode) => emit.emit(Event::ApprovalModeSaved { session_id, mode }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(_) => emit.emit(Event::ApprovalModeSaveFailed { session_id }),
            }
        });
    }

    fn choose_model(&mut self, session_id: String, model: ModelSelection) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.choose_model(&bot_id, &session_id, &model).await {
                Ok(()) => emit.emit(Event::ModelChosen { session_id, model }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::ModelChoiceFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn attach(&mut self, bot_id: String, uploads: Vec<Upload>) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            // Whatever happens, the last event says the uploads are over,
            // so the composer never waits forever.
            let outcome = upload_all(&api, &bot_id, uploads, &emit).await;
            let failed = |message: String| {
                emit.emit(Event::AttachFailed {
                    bot_id: bot_id.clone(),
                    message,
                });
            };
            match outcome {
                Ok(()) => {}
                Err(AttachStop::Api(ApiError::Unauthenticated)) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(AttachStop::Api(error)) => failed(error.to_string()),
                Err(AttachStop::Refused(message)) => failed(message),
            }
            emit.emit(Event::AttachFinished { bot_id });
        });
    }

    fn download_attachment(&mut self, bot_id: String, id: String, name: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let folder = self.config.downloads.clone();
        tokio::spawn(async move {
            let failed = |message: String| emit.emit(Event::AttachmentSaveFailed { message });
            let Some(folder) = folder else {
                failed("This machine has no Downloads folder to save to.".into());
                return;
            };
            let bytes = match api.download_attachment(&bot_id, &id).await {
                Ok(bytes) => bytes,
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => {
                    failed(error.to_string());
                    return;
                }
            };
            let written =
                tokio::task::spawn_blocking(move || save_download(&folder, &name, &bytes)).await;
            match written {
                Ok(Ok(saved)) => {
                    let saved_as = saved
                        .file_name()
                        .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
                    emit.emit(Event::AttachmentSaved { saved_as });
                }
                Ok(Err(error)) => failed(format!("Could not save the file: {error}.")),
                Err(_) => failed("Could not save the file.".into()),
            }
        });
    }

    fn decide(&mut self, approval_id: String, decision: Decision, scope: Scope) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let open = self.session_id.clone();
        tokio::spawn(async move {
            let outcome = match api.decide(&bot_id, &approval_id, decision, scope).await {
                Ok(status) => decision_outcome(decision, status),
                Err(ApiError::NotFound(_)) => DecisionOutcome::Gone,
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => DecisionOutcome::Failed(error.to_string()),
            };
            // The runtime has the decision: a conversation whose stream went
            // quiet would keep the card up, and approving again changes
            // nothing, so it is read afresh.
            if let (Some(session_id), false) = (open, matches!(outcome, DecisionOutcome::Failed(_)))
            {
                let _ = inbox.send(Input::Resync { session_id });
            }
            emit.emit(Event::Decided {
                approval_id,
                outcome,
            });
        });
    }

    fn answer(&mut self, ask_id: String, answer: AskAnswer) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let outcome = match api.answer(&bot_id, &ask_id, &answer).await {
                Ok(AskStatus::Answered) => AnswerOutcome::Applied,
                Ok(_) => AnswerOutcome::Late,
                Err(ApiError::NotFound(_)) => AnswerOutcome::Gone,
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => AnswerOutcome::Failed(error.to_string()),
            };
            emit.emit(Event::Answered { ask_id, outcome });
        });
    }

    fn load_settings(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.settings(&bot_id).await {
                Ok(settings) => emit.emit(Event::BotSettings {
                    bot_id,
                    settings: Box::new(settings),
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::BotSettingsFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn set_default_model(&mut self, bot_id: String, model_id: String, connection_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api
                .set_default_model(&bot_id, &model_id, &connection_id)
                .await
            {
                Ok(settings) => emit.emit(Event::DefaultModelSet {
                    bot_id,
                    settings: Box::new(settings),
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::DefaultModelFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn change_connection(&mut self, bot_id: String, change: ConnectionChange) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            // Every change but a test answers with the settings afterwards.
            let outcome = match &change {
                ConnectionChange::Add {
                    provider,
                    name,
                    key,
                } => api
                    .add_connection(&bot_id, provider, name, key)
                    .await
                    .map(|settings| (Some(settings), "Connection added.".to_owned())),
                ConnectionChange::Edit { id, name, key } => api
                    .edit_connection(&bot_id, id, name, key.as_ref())
                    .await
                    .map(|settings| (Some(settings), "Connection saved.".to_owned())),
                ConnectionChange::Remove { id, name } => {
                    api.remove_connection(&bot_id, id).await.map(|settings| {
                        (
                            Some(settings),
                            format!("{name} removed. Other connections are unchanged."),
                        )
                    })
                }
                ConnectionChange::Test { id, key } => api
                    .test_connection(&bot_id, id.as_deref(), key.as_ref())
                    .await
                    .map(|()| (None, "Connection successful.".to_owned())),
            };
            match outcome {
                Ok((settings, message)) => emit.emit(Event::ConnectionChanged {
                    bot_id,
                    settings: settings.map(Box::new),
                    message,
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::ConnectionFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_memory(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.memory(&bot_id).await {
                Ok(status) => emit.emit(Event::Memory { bot_id, status }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::MemoryFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn save_memory(&mut self, bot_id: String, update: MemoryUpdate) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.save_memory(&bot_id, &update).await {
                Ok(status) => emit.emit(Event::MemorySaved { bot_id, status }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::MemorySaveFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn test_memory(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            // Either way the owner gets one line saying how it went.
            let message = match api.test_memory(&bot_id).await {
                Ok(()) => "Connection successful.".to_owned(),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => error.to_string(),
            };
            emit.emit(Event::MemoryTested { message });
        });
    }

    fn load_bot_history(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.bot_history(&bot_id).await {
                Ok(items) => emit.emit(Event::BotHistory { bot_id, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::BotHistoryFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_personality_presets(&mut self) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.personality_presets().await {
                Ok(items) => emit.emit(Event::PersonalityPresets(items)),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // Presets are a convenience: without them the editor is
                // still there, as on the web.
                Err(_) => {}
            }
        });
    }

    fn create_bot(&mut self, bot: NewBot, runtime: String) {
        let api = if runtime.is_empty() {
            self.api.clone()
        } else {
            self.others.get(&runtime).cloned()
        };
        let Some(api) = api else {
            self.emit.emit(Event::BotCreateFailed {
                message: "That runtime is not answering. Try again once it does.".into(),
            });
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.create_bot(&bot).await {
                Ok(profile) => {
                    let _ = inbox.send(Input::Created {
                        runtime: runtime.clone(),
                        profile,
                    });
                    // The list as the host has it now, in its order.
                    if let Ok(bots) = api.bots().await {
                        let _ = inbox.send(Input::Listed { runtime, bots });
                    }
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::BotCreateFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn delete_bot(&mut self, bot_id: String, name: String, revision: u32) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let runtime = self.runtime_of(&bot_id);
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.delete_bot(&bot_id, &name, revision).await {
                // Through the engine loop, which stops following the bot
                // before the app hears it is gone.
                Ok(()) => {
                    let _ = inbox.send(Input::BotDeleted { bot_id });
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => {
                    // The bot may have changed elsewhere: read the list so
                    // the page shows it as it is now.
                    if let Ok(bots) = api.bots().await {
                        let _ = inbox.send(Input::Listed { runtime, bots });
                    }
                    emit.emit(Event::BotDeleteFailed {
                        message: error.to_string(),
                    });
                }
            }
        });
    }

    fn load_skills(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.skills(&bot_id).await {
                Ok(items) => emit.emit(Event::Skills { bot_id, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::SkillsFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_skill(&mut self, bot_id: String, name: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.skill(&bot_id, &name).await {
                Ok(detail) => emit.emit(Event::Skill {
                    bot_id,
                    detail: Box::new(detail),
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::SkillFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    /// Any change to a bot's skills; the list is read again afterwards.
    fn load_skill_change(
        &mut self,
        bot_id: String,
        note: String,
        call: String,
        from: i64,
        to: i64,
    ) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.skill_change(&bot_id, &call, from, to).await {
                Ok(change) => emit.emit(Event::SkillChangeFound { note, change }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // The note waits for the next try; it shows nothing meanwhile.
                Err(_) => {}
            }
        });
    }

    fn undo_skill_change(&mut self, bot_id: String, id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let error = match api.undo_skill_change(&bot_id, &id).await {
                Ok(items) => {
                    emit.emit(Event::Skills {
                        bot_id: bot_id.clone(),
                        items,
                    });
                    None
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => Some(error.to_string()),
            };
            emit.emit(Event::SkillChangeUndone { error });
            // Refused or not, show the skills as they are now.
            if let Ok(items) = api.skills(&bot_id).await {
                emit.emit(Event::Skills { bot_id, items });
            }
        });
    }

    fn change_skill(&mut self, bot_id: String, change: SkillChange) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let outcome = match change {
                SkillChange::Save {
                    name,
                    skill,
                    create,
                } => api
                    .save_skill(&bot_id, &name, &skill, create)
                    .await
                    .map(|detail| SkillOutcome::Saved(Box::new(detail))),
                SkillChange::Enable { name, enabled } => api
                    .enable_skill(&bot_id, &name, enabled)
                    .await
                    .map(|_| SkillOutcome::Changed),
                SkillChange::Remove { name } => api
                    .remove_skill(&bot_id, &name)
                    .await
                    .map(|()| SkillOutcome::Removed),
                SkillChange::Import { source, replace } => match source {
                    SkillSource::Zip { path } => match read_zip(&path).await {
                        Ok((name, bytes)) => {
                            api.import_skills_zip(&bot_id, &name, &bytes, replace).await
                        }
                        Err(error) => Err(error),
                    },
                    SkillSource::GitHub { url } => {
                        api.import_skills_github(&bot_id, &url, replace).await
                    }
                }
                .map(|import| SkillOutcome::Imported(import.installed)),
            };
            match outcome {
                Ok(outcome) => {
                    emit.emit(Event::SkillChanged {
                        bot_id: bot_id.clone(),
                        outcome,
                    });
                    if let Ok(items) = api.skills(&bot_id).await {
                        emit.emit(Event::Skills { bot_id, items });
                    }
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::SkillChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_owner(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.owner(&bot_id).await {
                Ok(owner) => emit.emit(Event::Owner { bot_id, owner }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::OwnerFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_runtime_info(&mut self) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.runtime_info().await {
                Ok(info) => {
                    if let Some(identity) = &info.identity {
                        let _ = inbox.send(Input::MainIdentity {
                            origin: api.origin().clone(),
                            id: identity.id.clone(),
                        });
                    }
                    emit.emit(Event::RuntimeInfo {
                        origin: api.origin().clone(),
                        info,
                    });
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // Read-only and optional: the Profile page leaves it out,
                // and the footer falls back to the address.
                Err(_) => {}
            }
        });
    }

    fn save_owner(&mut self, bot_id: String, owner: SaveOwnerProfile) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.save_owner(&bot_id, &owner).await {
                Ok(owner) => emit.emit(Event::OwnerSaved { bot_id, owner }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::OwnerSaveFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_sandbox(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.sandbox(&bot_id).await {
                Ok(info) => emit.emit(Event::Sandbox {
                    bot_id,
                    info: Box::new(info),
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::SandboxFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn save_sandbox(&mut self, bot_id: String, update: SandboxUpdate) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.save_sandbox(&bot_id, &update).await {
                Ok(settings) => emit.emit(Event::SandboxSaved { bot_id, settings }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => {
                    emit.emit(Event::SandboxSaveFailed {
                        message: error.to_string(),
                    });
                    // A refusal often means the settings changed elsewhere:
                    // read them again so the form can say so.
                    if let Ok(info) = api.sandbox(&bot_id).await {
                        emit.emit(Event::Sandbox {
                            bot_id,
                            info: Box::new(info),
                        });
                    }
                }
            }
        });
    }

    fn load_traces(&mut self, hours: u8) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.traces(hours).await {
                Ok(data) => emit.emit(Event::Traces {
                    hours,
                    data: Box::new(data),
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // The page says the trace backend is unavailable; the
                // reason is not shown, so it is not carried.
                Err(_) => emit.emit(Event::TracesFailed { hours }),
            }
        });
    }

    fn load_bot_activity(&mut self, bot_id: String, run: Option<String>) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.bot_activity(&bot_id, run.as_deref()).await {
                Ok(items) => emit.emit(Event::BotActivity { bot_id, run, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(_) => emit.emit(Event::BotActivityFailed { bot_id }),
            }
        });
    }

    fn load_install(&mut self) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.install_settings().await {
                Ok(settings) => emit.emit(Event::Install(settings)),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(_) => emit.emit(Event::InstallFailed),
            }
        });
    }

    fn set_telemetry(&mut self, enabled: bool) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.set_telemetry(enabled).await {
                Ok(settings) => emit.emit(Event::TelemetrySet(settings)),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::TelemetryFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn rename_runtime(&mut self, name: String) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.rename_runtime(&name).await {
                Ok(settings) => emit.emit(Event::RuntimeRenamed {
                    origin: api.origin().clone(),
                    settings,
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::RuntimeRenameFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    /// Writes text the UI prepared into the Downloads folder. Nothing goes
    /// over the network: the text is already on this machine.
    fn save_export(&mut self, name: String, contents: String) {
        let emit = self.emit.clone();
        let folder = self.config.downloads.clone();
        tokio::spawn(async move {
            let failed = |message: String| emit.emit(Event::ExportFailed { message });
            let Some(folder) = folder else {
                failed("This machine has no Downloads folder to save to.".into());
                return;
            };
            // Writing a file blocks, so it runs on Tokio's thread pool for
            // blocking work.
            let written = tokio::task::spawn_blocking(move || {
                save_download(&folder, &name, contents.as_bytes())
            })
            .await;
            match written {
                Ok(Ok(saved)) => {
                    let saved_as = saved
                        .file_name()
                        .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
                    emit.emit(Event::ExportSaved { saved_as });
                }
                Ok(Err(error)) => failed(format!("Could not save the file: {error}.")),
                Err(_) => failed("Could not save the file.".into()),
            }
        });
    }

    fn load_handoffs(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.handoffs(&bot_id).await {
                Ok(list) => emit.emit(Event::Handoffs { bot_id, list }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // A failed refresh keeps the list shown; the next one retries.
                Err(_) => {}
            }
        });
    }

    fn cancel_handoff(&mut self, bot_id: String, id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.cancel_handoff(&bot_id, &id).await {
                Ok(()) => match api.handoffs(&bot_id).await {
                    Ok(list) => emit.emit(Event::Handoffs { bot_id, list }),
                    Err(_) => emit.emit(Event::HandoffCancelled { id }),
                },
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::HandoffCancelFailed {
                    id,
                    message: error.to_string(),
                }),
            }
        });
    }

    // ----- Handoff links between runtimes -----

    fn load_handoff_links(&mut self) {
        let Some(home) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match home.handoff_links().await {
                Ok(links) => emit.emit(Event::HandoffLinks(links)),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // An older runtime has none; the group stays hidden.
                Err(_) => {}
            }
        });
    }

    fn set_handoff_link(&mut self, runtime: String, on: bool) {
        let Some(home) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let failed = |error: &str| Event::HandoffLinkSet {
            runtime: runtime.clone(),
            error: Some(error.to_owned()),
        };
        if !home.origin().is_local() {
            emit.emit(failed(handoff_links::LINK_FROM_HOME));
            return;
        }
        // A link to a runtime this app isn't paired with can still be turned off.
        let paired = self.paired.iter().find(|known| known.id == runtime);
        let name = paired.map_or_else(|| runtime.clone(), |known| known.name.clone());
        let other = if on {
            let Some(paired) = paired else {
                emit.emit(failed("No runtime is paired by that id."));
                return;
            };
            if !paired.paired {
                emit.emit(failed(&format!(
                    "{name} no longer accepts this app. Pair it again."
                )));
                return;
            }
            let Some(other) = self.others.get(&runtime).cloned() else {
                emit.emit(failed(&format!(
                    "{name} isn't answering yet. Try again in a moment."
                )));
                return;
            };
            Some(other)
        } else {
            None
        };
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let result = match &other {
                Some(other) => handoff_links::link(&home, other, &name).await.map(drop),
                None => handoff_links::unlink(&home, &runtime).await,
            };
            let error = match result {
                Ok(()) => None,
                Err(LinkError::SignedOut) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(LinkError::PairedRefused) => {
                    let _ = inbox.send(Input::Refused {
                        runtime: runtime.clone(),
                    });
                    Some(format!("{name} no longer accepts this app. Pair it again."))
                }
                Err(LinkError::Failed(message)) => Some(message),
            };
            if let Ok(links) = home.handoff_links().await {
                emit.emit(Event::HandoffLinks(links));
            }
            emit.emit(Event::HandoffLinkSet { runtime, error });
        });
    }

    fn revoke_handoff_grant(&mut self, id: String) {
        let Some(home) = self.api.clone() else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let error = match home.revoke_handoff_grant(&id).await {
                Ok(()) => None,
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => Some(error.to_string()),
            };
            if let Ok(links) = home.handoff_links().await {
                emit.emit(Event::HandoffLinks(links));
            }
            emit.emit(Event::HandoffGrantRevoked { id, error });
        });
    }

    fn load_work(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            fetch_work(&api, bot_id, &inbox, &emit).await;
        });
    }

    /// Stops an item's run, then fetches the lists again.
    fn cancel_work(&mut self, bot_id: String, id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.cancel_work(&bot_id, &id).await {
                Ok(()) => {
                    emit.emit(Event::WorkSaved {
                        bot_id: bot_id.clone(),
                    });
                    fetch_work(&api, bot_id, &inbox, &emit).await;
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::WorkChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    /// Opens a work item (without `id`) or changes one, then fetches the
    /// lists again.
    fn save_work(&mut self, bot_id: String, id: Option<String>, change: WorkChange) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let saved = match &id {
                Some(id) => api.change_work(&bot_id, id, &change).await,
                None => {
                    api.open_work(
                        &bot_id,
                        change.title.as_deref().unwrap_or_default(),
                        change.notes.as_deref().unwrap_or_default(),
                        change.status,
                        change.reminder_at.flatten(),
                    )
                    .await
                }
            };
            match saved {
                Ok(_) => {
                    emit.emit(Event::WorkSaved {
                        bot_id: bot_id.clone(),
                    });
                    fetch_work(&api, bot_id, &inbox, &emit).await;
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::WorkChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_jobs(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.jobs(&bot_id).await {
                Ok(items) => emit.emit(Event::Jobs { bot_id, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::JobsFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn add_job(&mut self, bot_id: String, job: NewJob) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.add_job(&bot_id, &job).await {
                Ok(items) => emit.emit(Event::JobAdded { bot_id, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::JobChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn change_job(&mut self, bot_id: String, id: String, action: JobAction) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.change_job(&bot_id, &id, action).await {
                Ok(items) => emit.emit(Event::JobChanged {
                    bot_id,
                    items,
                    ran: action == JobAction::Run,
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::JobChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_job_runs(
        &mut self,
        bot_id: String,
        job_id: Option<String>,
        before: Option<String>,
        ticket: u64,
    ) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let older = before.is_some();
            let page = api
                .job_runs(&bot_id, job_id.as_deref(), before.as_deref())
                .await;
            match page {
                Ok(page) => emit.emit(Event::JobRuns {
                    ticket,
                    older,
                    page,
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::JobRunsFailed {
                    ticket,
                    older,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_workspace_files(&mut self, bot_id: String, path: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.workspace_files(&bot_id, &path).await {
                Ok(listing) => emit.emit(Event::WorkspaceFiles { bot_id, listing }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::WorkspaceFilesFailed {
                    bot_id,
                    path,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn download_workspace_file(
        &mut self,
        bot_id: String,
        path: String,
        name: String,
        revision: u64,
    ) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        let folder = self.config.downloads.clone();
        tokio::spawn(async move {
            let failed = |message: String| emit.emit(Event::FileDownloadFailed { message });
            let Some(folder) = folder else {
                failed("This machine has no Downloads folder to save to.".into());
                return;
            };
            let bytes = match api.download_workspace_file(&bot_id, &path, revision).await {
                Ok(bytes) => bytes,
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => {
                    failed(error.to_string());
                    return;
                }
            };
            // Writing a file blocks, so it runs on Tokio's thread pool for
            // blocking work instead of holding up the engine.
            let written =
                tokio::task::spawn_blocking(move || save_download(&folder, &name, &bytes)).await;
            match written {
                Ok(Ok(saved)) => {
                    let saved_as = saved
                        .file_name()
                        .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
                    emit.emit(Event::FileDownloaded { saved_as });
                }
                Ok(Err(error)) => failed(format!("Could not save the file: {error}.")),
                Err(_) => failed("Could not save the file.".into()),
            }
        });
    }

    fn load_channels(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.channels(&bot_id).await {
                Ok(settings) => emit.emit(Event::Channels { bot_id, settings }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::ChannelsFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn load_channel_home(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.channel_home(&bot_id).await {
                Ok(home) => emit.emit(Event::ChannelHome { bot_id, home }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::ChannelHomeFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn change_channel(&mut self, bot_id: String, change: ChannelChange) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let outcome = change.outcome();
            let answer = match api.change_channel(&bot_id, &change).await {
                Ok(answer) => answer,
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                    return;
                }
                Err(error) => {
                    emit.emit(Event::ChannelChangeFailed {
                        channel: outcome.channel(),
                        message: error.to_string(),
                    });
                    return;
                }
            };
            let pairing = match answer {
                ChannelAnswer::Home(home) => {
                    emit.emit(Event::ChannelHome {
                        bot_id: bot_id.clone(),
                        home,
                    });
                    None
                }
                ChannelAnswer::Pairing(code) => Some(code),
                ChannelAnswer::Done => None,
            };
            // Read the settings again rather than piece them together from
            // each route's answer. If that fails the change still happened;
            // the page's next load catches up.
            let settings = match outcome.channel() {
                Channel::Home => None,
                _ => api.channels(&bot_id).await.ok(),
            };
            emit.emit(Event::ChannelChanged {
                bot_id,
                outcome,
                settings,
                pairing,
            });
        });
    }

    fn load_mcp(&mut self, bot_id: String) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.mcp(&bot_id).await {
                Ok(items) => emit.emit(Event::Mcp { bot_id, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::McpFailed {
                    bot_id,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn add_mcp(&mut self, bot_id: String, connection: NewMcpConnection) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.add_mcp(&bot_id, &connection).await {
                Ok(items) => emit.emit(Event::McpAdded { bot_id, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::McpChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn change_mcp(&mut self, bot_id: String, id: String, action: McpAction) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.change_mcp(&bot_id, &id, action).await {
                Ok(items) => emit.emit(Event::McpChanged { bot_id, items }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::McpChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn browse_memory(&mut self, bot_id: String, after: Option<String>, ticket: u64) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let more = after.is_some();
            match api.memory_evidence(&bot_id, after.as_deref()).await {
                Ok(page) => emit.emit(Event::MemoryListed { ticket, more, page }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::MemoryLoadFailed {
                    ticket,
                    more,
                    message: error.to_string(),
                }),
            }
        });
    }

    fn search_memory(&mut self, bot_id: String, query: String, ticket: u64) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.recall_memory(&bot_id, &query).await {
                Ok(recall) => emit.emit(Event::MemoryRecalled {
                    ticket,
                    evidence: recall.evidence,
                }),
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => emit.emit(Event::MemoryLoadFailed {
                    ticket,
                    more: false,
                    message: error.to_string(),
                }),
            }
        });
    }

    /// Corrects a memory (`content` is what it should say) or forgets it
    /// (`None`).
    fn change_memory(&mut self, bot_id: String, id: String, content: Option<String>) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            let result = match &content {
                Some(content) => api.revise_memory(&bot_id, &id, content).await,
                None => api.forget_memory(&bot_id, &id).await,
            };
            match (result, content) {
                (Ok(()), Some(content)) => emit.emit(Event::MemoryRevised { id, content }),
                (Ok(()), None) => emit.emit(Event::MemoryForgotten { id }),
                (Err(ApiError::Unauthenticated), _) => {
                    let _ = inbox.send(Input::Expired);
                }
                (Err(error), _) => emit.emit(Event::MemoryChangeFailed {
                    message: error.to_string(),
                }),
            }
        });
    }

    fn refresh_bots(&mut self) {
        let Some(api) = self.api.clone() else {
            return;
        };
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.bots().await {
                Ok(bots) => {
                    let _ = inbox.send(Input::Listed {
                        runtime: String::new(),
                        bots,
                    });
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                // A refresh is a convenience; the list on screen stays.
                Err(_) => {}
            }
        });
    }

    fn save_profile(&mut self, bot_id: String, update: UpdateBotProfile) {
        let Some(api) = self.api_for(&bot_id) else {
            return;
        };
        let runtime = self.runtime_of(&bot_id);
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            match api.save_profile(&bot_id, &update).await {
                Ok(profile) => {
                    emit.emit(Event::ProfileSaved(profile));
                    // The new revision joins the history, which revision
                    // history and the notes under replies read.
                    if let Ok(items) = api.bot_history(&bot_id).await {
                        emit.emit(Event::BotHistory { bot_id, items });
                    }
                }
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(error) => {
                    // The save may have lost to another client's: fetch the
                    // list so the page can say the bot changed elsewhere.
                    if let Ok(bots) = api.bots().await {
                        let _ = inbox.send(Input::Listed { runtime, bots });
                    }
                    emit.emit(Event::ProfileFailed {
                        bot_id,
                        message: error.to_string(),
                    });
                }
            }
        });
    }

    fn control(&mut self, session_id: String, action: ControlAction, turn_id: Option<String>) {
        let (Some(api), Some(bot_id)) = (self.active_api(), self.bot_id.clone()) else {
            return;
        };
        let emit = self.emit.clone();
        let inbox = self.inbox.clone();
        tokio::spawn(async move {
            // Success needs no event: the session stream shows the run
            // stopping or the message changing queue.
            match api
                .control(&bot_id, &session_id, action, turn_id.as_deref())
                .await
            {
                Ok(()) => {}
                Err(ApiError::Unauthenticated) => {
                    let _ = inbox.send(Input::Expired);
                }
                Err(_) if action == ControlAction::Stop => emit.emit(Event::Problem(
                    "Could not stop this task. It may already have finished.".into(),
                )),
                Err(_) => emit.emit(Event::Problem(
                    "This message could not be changed. It may already have been picked up.".into(),
                )),
            }
        });
    }
}

/// The device sign-in, start to finish. `Ok(None)` means "no stored token"
/// in restore mode; `Err` carries a message for the sign-in screen.
async fn sign_in(
    api: ApiClient,
    store: Arc<dyn TokenStore>,
    policy: DevicePolicy,
    restore_only: bool,
    emit: &Emitter,
) -> Result<Option<ApiClient>, String> {
    let origin = api.origin().clone();
    // 1. A token saved earlier for this origin, if it still works.
    let lookup = origin.clone();
    let reader = store.clone();
    let saved = tokio::task::spawn_blocking(move || reader.load(&lookup))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if let Some(token) = saved {
        let candidate = api.with_token(token);
        match candidate.bots().await {
            Ok(_) => return Ok(Some(candidate)),
            Err(ApiError::Unauthenticated) => {
                let remover = store.clone();
                let forget = origin.clone();
                let _ = tokio::task::spawn_blocking(move || remover.delete(&forget)).await;
                if restore_only {
                    return Err(signed_out_notice());
                }
            }
            Err(error) => return Err(error.to_string()),
        }
    } else if restore_only {
        return Ok(None);
    }

    // 2. A new device code, approved by the owner in a browser.
    match paired::await_approval(&api, policy, |code| emit.emit(Event::DeviceCode(code))).await {
        Ok(token) => {
            save_token(&store, &origin, token.clone()).await?;
            Ok(Some(api.with_token(token)))
        }
        Err(Unapproved::Denied) => Err("Sign-in was denied in the browser.".into()),
        Err(Unapproved::Expired) => Err("The sign-in code expired. Start again.".into()),
        Err(Unapproved::Failed(message)) => Err(message),
    }
}

async fn save_token(
    store: &Arc<dyn TokenStore>,
    origin: &Origin,
    token: AccessToken,
) -> Result<(), String> {
    let store = store.clone();
    let origin = origin.clone();
    tokio::task::spawn_blocking(move || store.save(&origin, &token))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// How many of a paired runtime's checks go by between asking its release.
const VERSION_EVERY_TICKS: u32 = 10;

/// The release a runtime runs: what it says itself, or what its web host
/// says for a runtime older than the version handshake.
async fn runtime_version(api: &ApiClient) -> Option<String> {
    if let Ok(Some(info)) = api.reach().await
        && let Some(version) = info.version
    {
        return Some(version);
    }
    api.host_version().await.ok()
}

/// Lists a paired runtime's bots every `every`, which also tells whether it
/// answers. Its bots show offline while it does not, and for good once it
/// refuses this app's token, until it is paired again.
async fn watch_runtime(
    runtime: PairedRuntimeView,
    store: Arc<dyn TokenStore>,
    inbox: mpsc::UnboundedSender<Input>,
    emit: Emitter,
    every: Duration,
) {
    let id = runtime.id.clone();
    let down = |emit: &Emitter| {
        emit.emit(Event::RuntimeReach {
            runtime: id.clone(),
            up: false,
        })
    };
    let origin = runtime.origin.clone();
    let token = tokio::task::spawn_blocking(move || store.load(&origin)).await;
    let (Ok(Ok(Some(token))), Ok(api)) = (token, ApiClient::new(runtime.origin.clone())) else {
        down(&emit);
        return;
    };
    let api = api.with_token(token);
    let _ = inbox.send(Input::PairedApi {
        runtime: id.clone(),
        api: api.clone(),
    });
    let mut last = None;
    // Its release, asked when it comes up and now and then after, since
    // an update restarts it.
    let mut version: Option<String> = None;
    let mut ticks: u32 = 0;
    loop {
        let up = match api.bots().await {
            Ok(bots) => {
                let _ = inbox.send(Input::Listed {
                    runtime: id.clone(),
                    bots,
                });
                if (last != Some(true) || ticks.is_multiple_of(VERSION_EVERY_TICKS))
                    && let Some(now) = runtime_version(&api).await
                    && version.as_ref() != Some(&now)
                {
                    version = Some(now.clone());
                    emit.emit(Event::RuntimeVersion {
                        runtime: id.clone(),
                        version: now,
                    });
                }
                ticks = ticks.wrapping_add(1);
                true
            }
            Err(ApiError::Unauthenticated) => {
                let _ = inbox.send(Input::Refused {
                    runtime: id.clone(),
                });
                down(&emit);
                return;
            }
            Err(_) => false,
        };
        if last != Some(up) {
            last = Some(up);
            emit.emit(Event::RuntimeReach {
                runtime: id.clone(),
                up,
            });
        }
        sleep(every).await;
    }
}

/// Follows an event stream until cancelled, turning each JSON event into an
/// [`Event`] with `wrap`, and reconnecting with a growing wait when it drops.
///
/// `T: DeserializeOwned` lets one function serve both streams: the compiler
/// makes a copy of it for each `T` it is called with (monomorphisation).
async fn follow<T: DeserializeOwned>(
    api: &ApiClient,
    path: &str,
    config: &EngineConfig,
    inbox: &mpsc::UnboundedSender<Input>,
    emit: &Emitter,
    wrap: impl Fn(T) -> Event,
) {
    let session_id = stream_session_id(path);
    let mut wait = config.reconnect_min;
    loop {
        match api.open_stream(path).await {
            Ok(response) => {
                let mut parser = SseParser::new();
                let mut body = response.bytes_stream();
                // `next().await` yields each network chunk as it arrives and
                // `None` when the server ends the stream.
                while let Some(chunk) = body.next().await {
                    let Ok(chunk) = chunk else { break };
                    for data in parser.push(&chunk) {
                        match serde_json::from_str::<T>(&data) {
                            Ok(value) => {
                                wait = config.reconnect_min;
                                emit.emit(wrap(value));
                            }
                            Err(error) => emit.emit(Event::Problem(format!(
                                "Unexpected update from Raphie: {error}"
                            ))),
                        }
                    }
                }
            }
            Err(ApiError::Unauthenticated) => {
                let _ = inbox.send(Input::Expired);
                return;
            }
            Err(ApiError::NotFound(_)) => {
                emit.emit(Event::Problem("This conversation no longer exists.".into()));
                return;
            }
            Err(ApiError::Locked) => {
                emit.emit(Event::Problem(ApiError::Locked.to_string()));
            }
            Err(_) => {}
        }
        // The stream ended or failed: say so, wait, and try again.
        if let Some(session_id) = &session_id {
            emit.emit(Event::Stream {
                session_id: session_id.clone(),
                status: StreamStatus::Reconnecting,
            });
        }
        sleep(wait).await;
        wait = (wait * 2).min(config.reconnect_max);
    }
}

/// The session id in a `/sessions/<id>/events` path, for stream status events.
fn stream_session_id(path: &str) -> Option<String> {
    let rest = path.split("/sessions/").nth(1)?;
    let id = rest.strip_suffix("/events")?;
    (!id.is_empty()).then(|| id.to_owned())
}

fn report(error: ApiError, inbox: &mpsc::UnboundedSender<Input>, emit: &Emitter) {
    if error == ApiError::Unauthenticated {
        let _ = inbox.send(Input::Expired);
    } else {
        emit.emit(Event::Problem(error.to_string()));
    }
}

/// Fetches a bot's open and closed work items and reports them, or why not.
async fn fetch_work(
    api: &ApiClient,
    bot_id: String,
    inbox: &mpsc::UnboundedSender<Input>,
    emit: &Emitter,
) {
    let lists = async {
        Ok::<_, ApiError>((
            api.work_items(&bot_id, false).await?,
            api.work_items(&bot_id, true).await?,
        ))
    };
    match lists.await {
        Ok((open, closed)) => emit.emit(Event::Work {
            bot_id,
            open,
            closed,
        }),
        Err(ApiError::Unauthenticated) => {
            let _ = inbox.send(Input::Expired);
        }
        Err(error) => emit.emit(Event::WorkFailed {
            bot_id,
            message: error.to_string(),
        }),
    }
}

/// The bot that opens first: the first in the list, which the runtime
/// keeps in creation order. No bot is special.
fn first_bot(bots: &[BotProfile]) -> Option<String> {
    bots.first().map(|b| b.id.clone())
}

fn decision_outcome(asked: Decision, status: ApprovalStatus) -> DecisionOutcome {
    match (asked, status) {
        (Decision::Approved, ApprovalStatus::Approved)
        | (Decision::Rejected, ApprovalStatus::Rejected) => DecisionOutcome::Applied,
        (_, ApprovalStatus::Approved | ApprovalStatus::Rejected | ApprovalStatus::Expired) => {
            DecisionOutcome::AlreadySettled(status)
        }
        (_, ApprovalStatus::Pending | ApprovalStatus::Unknown) => {
            DecisionOutcome::Failed("The runtime did not record the decision. Try again.".into())
        }
    }
}

fn signed_out_notice() -> String {
    "This device was signed out (it may have been disconnected in Settings → Account). Sign in again."
        .into()
}

/// Why attaching stopped: a file this client refused or could not read
/// (with the sentence to show), or a failed upload.
enum AttachStop {
    Refused(String),
    Api(ApiError),
}

/// Reads and uploads each chosen file in turn, reporting each one as it is
/// filed. Stops at the first that fails; the ones before it stay attached.
async fn upload_all(
    api: &ApiClient,
    bot_id: &str,
    uploads: Vec<Upload>,
    emit: &Emitter,
) -> Result<(), AttachStop> {
    // Read everything first: one file that is too large refuses the whole
    // choice before anything is sent, as on the web.
    let mut files = Vec::with_capacity(uploads.len());
    for upload in uploads {
        files.push(read_upload(upload).await.map_err(AttachStop::Refused)?);
    }
    for (name, bytes) in files {
        let file = api
            .upload_attachment(bot_id, &name, &bytes.0)
            .await
            .map_err(AttachStop::Api)?;
        emit.emit(Event::Attached {
            bot_id: bot_id.to_owned(),
            file,
        });
    }
    Ok(())
}

/// The name and bytes of one chosen file, or the sentence that says why
/// it cannot be attached. A file on disk is read on Tokio's thread pool
/// for blocking work.
async fn read_upload(upload: Upload) -> Result<(String, FileBytes), String> {
    match upload {
        Upload::Bytes { name, bytes } => {
            if bytes.0.len() as u64 > MAX_BYTES {
                return Err(TOO_LARGE.to_owned());
            }
            Ok((upload_name(&name), bytes))
        }
        Upload::File(path) => {
            let read = tokio::task::spawn_blocking(move || {
                let name = upload_name(&path.to_string_lossy());
                let unreadable = |error: std::io::Error| format!("Could not read {name}: {error}.");
                // Ask the size before reading, so a huge file is refused
                // without being loaded.
                let details = std::fs::metadata(&path).map_err(unreadable)?;
                if !details.is_file() {
                    return Err("Only files can be attached, not folders.".to_owned());
                }
                if details.len() > MAX_BYTES {
                    return Err(TOO_LARGE.to_owned());
                }
                let bytes = std::fs::read(&path).map_err(unreadable)?;
                Ok((name, FileBytes::from(bytes)))
            })
            .await;
            // The outer error is the blocking task itself failing.
            read.unwrap_or_else(|_| Err("Could not read the file.".to_owned()))
        }
    }
}

/// What a connection check means, or `None` when the token was refused.
/// Any answer from the runtime counts as up, even a refusal: only no
/// answer, or the web host saying the runtime is unavailable, is down.
/// Asks the signed-in Raphie which release it runs, for Settings → About.
/// Nothing depends on it, so a failure leaves the last answer shown.
fn tell_host_version(emit: &Emitter, api: &ApiClient) {
    let emit = emit.clone();
    let api = api.clone();
    tokio::spawn(async move {
        if let Ok(version) = api.host_version().await {
            emit.emit(Event::HostVersion(version));
        }
    });
}

fn reach_of<T>(result: &Result<T, ApiError>) -> Option<Reach> {
    match result {
        Err(ApiError::Unauthenticated) => None,
        Err(ApiError::Network(error)) => Some(Reach::Unreachable(error.clone())),
        Err(ApiError::Rejected { status, message }) if *status >= 500 => {
            Some(Reach::RuntimeDown(message.clone()))
        }
        Err(ApiError::Locked) => Some(Reach::RuntimeDown(ApiError::Locked.to_string())),
        _ => Some(Reach::Up),
    }
}

/// The file name and bytes of a .zip chosen to import, refused past the
/// runtime's 8 MiB limit before it is sent.
async fn read_zip(path: &std::path::Path) -> Result<(String, Vec<u8>), ApiError> {
    let too_large = || ApiError::Rejected {
        status: 413,
        message: "A .zip is at most 8 MiB.".into(),
    };
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|error| ApiError::Rejected {
            status: 400,
            message: format!("Could not read the file: {error}"),
        })?;
    if meta.len() > 8 * 1024 * 1024 {
        return Err(too_large());
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|error| ApiError::Rejected {
            status: 400,
            message: format!("Could not read the file: {error}"),
        })?;
    let name = path.file_name().map_or_else(
        || "skills.zip".to_owned(),
        |name| name.to_string_lossy().into_owned(),
    );
    Ok((name, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_check_is_down_only_when_nothing_or_no_runtime_answers() {
        let network = ApiError::Network("connection refused".into());
        assert_eq!(
            reach_of::<()>(&Err(network)),
            Some(Reach::Unreachable("connection refused".into()))
        );
        let unavailable = ApiError::Rejected {
            status: 503,
            message: "The runtime is unavailable. Please retry.".into(),
        };
        assert!(matches!(
            reach_of::<()>(&Err(unavailable)),
            Some(Reach::RuntimeDown(_))
        ));
        // An older host without the route still answered.
        assert_eq!(
            reach_of::<()>(&Err(ApiError::NotFound("no".into()))),
            Some(Reach::Up)
        );
        assert_eq!(reach_of(&Ok(())), Some(Reach::Up));
        assert_eq!(reach_of::<()>(&Err(ApiError::Unauthenticated)), None);
    }

    #[test]
    fn a_stale_decision_reports_the_earlier_outcome() {
        assert_eq!(
            decision_outcome(Decision::Approved, ApprovalStatus::Approved),
            DecisionOutcome::Applied
        );
        assert_eq!(
            decision_outcome(Decision::Approved, ApprovalStatus::Rejected),
            DecisionOutcome::AlreadySettled(ApprovalStatus::Rejected)
        );
        assert_eq!(
            decision_outcome(Decision::Rejected, ApprovalStatus::Expired),
            DecisionOutcome::AlreadySettled(ApprovalStatus::Expired)
        );
    }

    #[test]
    fn stream_status_names_the_session() {
        assert_eq!(
            stream_session_id("/api/bots/b/sessions/abc/events").as_deref(),
            Some("abc")
        );
        assert_eq!(stream_session_id("/api/sessions/events"), None);
    }

    #[test]
    fn the_first_bot_opens_first() {
        let bot = |id: &str| BotProfile {
            instructions: String::new(),
            id: id.into(),
            name: id.into(),
            description: String::new(),
            color: None,
            personality: String::new(),
            reply_style: Default::default(),
            self_updates: None,
            changed_by: None,
            revision: 1,
        };
        assert_eq!(first_bot(&[bot("b"), bot("a")]).as_deref(), Some("b"));
        assert_eq!(first_bot(&[]), None);
    }
}
