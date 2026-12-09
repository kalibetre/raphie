import type { ModelSelection, Quote } from "@raphie/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import {
  type CSSProperties,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { BotActivity } from "../../domains/activity/presentation/bot-activity";
import {
  arrangeDock,
  dockItems,
  type DockView,
  foldDock,
  openDock,
  settleDock,
  skipTop,
  unfoldDock,
} from "../../domains/conversations/application/dock";
import { dockViews } from "../../domains/conversations/application/dock-views";
import {
  contextTokens,
  runUsage,
} from "../../domains/conversations/application/run-projection";
import { useHandoffs } from "../../domains/conversations/infrastructure/use-handoffs";
import { Chat } from "../../domains/conversations/presentation/chat";
import { Composer } from "../../domains/conversations/presentation/composer";
import { QuestionDock } from "../../domains/conversations/presentation/question-dock";
import { lastSessionKey } from "../../domains/conversations/presentation/sessions/last-session";
import { Welcome } from "../../domains/conversations/presentation/welcome";
import { Diagnostics } from "../../domains/diagnostics/presentation/diagnostics";
import { useEnabledPlugins } from "../../domains/settings/infrastructure/plugins/use-enabled-plugins";
import { useSkills } from "../../domains/settings/infrastructure/use-skills";
import { BotAvatar } from "../../domains/settings/presentation/bot-avatar";
import {
  BotSetup,
  useNeedsSetup,
} from "../../domains/settings/presentation/bot-setup";
import { BotSidebar } from "../../domains/settings/presentation/bot-sidebar";
import { BotTonesProvider } from "../../domains/settings/presentation/bot-tones";
import type { Section } from "../../domains/settings/presentation/settings";
import { Settings } from "../../domains/settings/presentation/settings";
import { SettingsMain } from "../../domains/settings/presentation/settings-main";
import { SettingsNav } from "../../domains/settings/presentation/settings-nav";
import {
  PairedRuntimeVersionAlert,
  RuntimeNewerGate,
  RuntimeOlderPill,
  usePairedRuntimeGap,
} from "../../domains/settings/presentation/version-notices";
import { useBackend } from "../../infrastructure/http/backend-context";
import { writeLocal } from "../../infrastructure/preferences/storage";
import { Button } from "../../shared/ui/button";
import {
  Sidebar,
  SidebarInset,
  SidebarProvider,
} from "../../shared/ui/sidebar";
import { TooltipProvider } from "../../shared/ui/tooltip";
import { useIsMobile } from "../../shared/ui/use-mobile";
import { notificationItems } from "./notification-items";
import { Notifications, useJobNotifications } from "./notifications";
import { TeammateFlow, type TeammateFlowMode } from "./onboarding";
import { showsOnboarding, WelcomedContext } from "./onboarding-gate";
import { PanelResizeHandle } from "./panel-resize-handle";
import { teamKey, useBotInbox } from "./use-bot-inbox";
import { useWorkspaceLayout } from "./use-workspace-layout";
import { useLiveState } from "./use-workspace-state";
import { WorkspaceAlert } from "./workspace-alert";
import { WorkspaceHeader } from "./workspace-header";

export function Workspace({
  sessionId,
  legacyConversationId,
  view,
  section = "bot",
  skill,
  message,
  item,
  run,
  step,
}: {
  sessionId?: string;
  legacyConversationId?: number;
  view?: "settings" | "notifications";
  section?: Section;
  /** A skill to open when `section` is Skills. */
  skill?: string;
  /** The turn whose message the chat opens at, as an inbox entry links. */
  message?: string;
  /** A work item to show when `section` is Work. */
  item?: string;
  /** A run whose events show when `section` is Activity. */
  run?: string;
  /** The step of that run to open in Activity. */
  step?: string;
}) {
  const { workspace } = useBackend();
  // A paired runtime newer than this page may not understand what it sends.
  const pairedGap = usePairedRuntimeGap().gap;
  // Keeps the bot's runtime in every address that names the bot.
  const runtime = workspace.runtime || undefined;
  const api = workspace.api;
  const queries = useQueryClient();
  const bot = workspace.botId;
  const navigate = useNavigate();
  const {
    data,
    connected,
    isPending,
    error,
    refetch,
    legacySessionId,
    sessionMissing,
    nextBefore,
    loadOlder,
    loadingOlder,
  } = useLiveState(sessionId, legacyConversationId);
  const inbox = useBotInbox(data?.conversations);
  const notificationBots = inbox.bots.data?.items ?? [];
  // Every runtime's bots, reachable or not, so a paired bot keeps its own
  // colour, as the desktop's tones do.
  const teamBots = inbox.team.flatMap((roster) => roster.bots);
  const skillItems = useSkills().list.data?.items;
  // Skills a message can invoke, so "/name" at its start shows as a skill,
  // and a new conversation offers them.
  const usableSkills = useMemo(
    () => (skillItems ?? []).filter((skill) => skill.enabled && !skill.problem),
    [skillItems],
  );
  const skillNames = useMemo(
    () => usableSkills.map((skill) => skill.name),
    [usableSkills],
  );
  const jobNotifications = useJobNotifications(notificationBots);
  const notifications = notificationItems(
    notificationBots,
    inbox.byBot,
    jobNotifications.entries,
  );
  // Approvals, and every job run not yet dismissed, including those past
  // the loaded page.
  const notificationCount =
    notifications.length +
    jobNotifications.count -
    jobNotifications.entries.length;
  const botProfile = inbox.bots.data?.items.find(
    (b) => b.id === workspace.botId,
  );
  const summaries = [
    ...new Map(
      [
        ...(data?.conversations ?? []),
        ...(inbox.byBot.get(workspace.botId) ?? []),
      ].map((s) => [s.id, s]),
    ).values(),
  ].sort((a, b) => b.lastAt - a.lastAt);
  const chat = summaries.find((s) => s.chat);
  const conversation = data?.conversations.find(
    (c) => c.sessionId === (sessionId ?? legacySessionId),
  );
  const {
    setSidebar,
    collapsed,
    collapse,
    toggleCollapsed,
    resizePanel,
    visibleNavigationWidth,
    navigationMax,
  } = useWorkspaceLayout();
  const [suggestion, setSuggestion] = useState<{ text: string; at: number }>();
  // The earlier message the next one quotes, in the open session only.
  const [quoting, setQuoting] = useState<Quote & { sessionId: string }>();
  const quote =
    quoting && quoting.sessionId === sessionId ? quoting : undefined;
  // What waits on the owner here, docked on the composer, arranged as the
  // owner left it in this conversation.
  const views = useSyncExternalStore(
    dockViews.subscribe,
    dockViews.get,
    dockViews.get,
  );
  const waiting =
    data && conversation
      ? dockItems(data, conversation.id, botProfile?.name ?? "Raphie")
      : [];
  const dock = arrangeDock(
    waiting,
    (conversation && views[conversation.id]) || openDock,
  );
  const docked = dock.items;
  const arrange = (change: (view: DockView) => DockView) => {
    if (conversation) dockViews.set(conversation.id, change);
  };
  // Something new at a folded dock opens it for good, the new item on top.
  // A cheap check after every render; it writes only when the dock settles.
  useEffect(() => {
    if (!conversation) return;
    dockViews.set(conversation.id, (view) => settleDock(view, docked) ?? view);
  });
  const handoffQuery = useHandoffs();
  const handoffs = handoffQuery.data?.items;
  // A handoff is saved inside its tool call, so once a tool step completes or
  // a turn settles the list has it. Refetch then, rather than waiting for the
  // next poll, so its card arrives with the reply.
  const handoffSignal = [
    ...(data?.turns ?? []).map((turn) => `${turn.id}:${turn.status}`),
    (data?.activity ?? []).filter((event) => event.type === "tool.completed")
      .length,
  ].join("|");
  useEffect(() => {
    void queries.invalidateQueries({ queryKey: ["handoffs"] });
  }, [handoffSignal, queries]);
  const [enabled, setEnabled] = useEnabledPlugins();
  // A bot without a model asks for one instead of offering an empty chat.
  const needsSetup = useNeedsSetup();
  // A fresh install, one bot without a model and nothing said yet, starts
  // with onboarding; skipping it shows the bot's own setup instead.
  const [skippedOnboarding, setSkippedOnboarding] = useState(false);
  const welcomed = useContext(WelcomedContext);
  const mobile = useIsMobile();
  // A phone opens on the bots; this is the chosen bot's chat, open before
  // its first message gives it an address.
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    if (sessionId) setComposing(false);
  }, [sessionId]);
  const conversationId = conversation?.id;
  const missing =
    sessionMissing ||
    (!!(sessionId || legacyConversationId) && !!data && !conversation);
  useEffect(() => {
    if (legacyConversationId && conversation?.sessionId) {
      void navigate({
        to: "/sessions/$sessionId",
        params: { sessionId: conversation.sessionId },
        search: {
          bot,
          runtime,
          view,
          section: view === "settings" ? section : undefined,
        },
        replace: true,
      });
    }
  }, [
    legacyConversationId,
    conversation?.sessionId,
    navigate,
    view,
    section,
    bot,
    runtime,
  ]);
  const busy = !!data?.turns.some(
    (t) => t.conversationId === conversationId && t.status === "pending",
  );
  const usage = data?.turns
    .filter((t) => t.conversationId === conversationId)
    .map((t) => runUsage(t.id, data.activity))
    .reduce(
      (sum, u) => ({
        tokens: sum.tokens + (u?.tokens ?? 0),
        cost: sum.cost + (u?.cost ?? 0),
      }),
      { tokens: 0, cost: 0 },
    );
  const contextUsed = data
    ? contextTokens(
        data.turns
          .filter((t) => t.conversationId === conversationId)
          .map((t) => t.id),
        data.activity,
      )
    : undefined;
  const readSessionId = conversation?.sessionId;
  const readCount = conversation?.replyCount ?? 0;
  const markInboxRead = inbox.markRead;
  const markRead = useCallback(() => {
    if (readSessionId) markInboxRead(workspace.botId, readSessionId, readCount);
  }, [markInboxRead, workspace.botId, readSessionId, readCount]);
  useEffect(() => {
    if (readSessionId)
      writeLocal(
        lastSessionKey(workspace.home, workspace.botId),
        readSessionId,
      );
  }, [workspace.home, workspace.botId, readSessionId]);

  async function send(
    text: string,
    eventId: string,
    model?: ModelSelection,
    attachments?: string[],
    approvalMode?: "ask" | "full-access",
  ) {
    const sent = await api<{
      id: string;
      sessionId: string;
    }>("/api/sessions/messages", {
      text,
      attachments,
      eventId,
      sessionId: conversationId,
      approvalMode,
      model,
      ...(quote
        ? { quote: { turnId: quote.turnId, author: quote.author } }
        : {}),
    });
    setSuggestion(undefined);
    setQuoting(undefined);
    await refetch();
    workspace.assertActive();
    if (conversationId !== sent.sessionId)
      await navigate({
        to: "/sessions/$sessionId",
        params: { sessionId: sent.sessionId },
        search: {
          bot,
          runtime,
        },
      });
  }

  function select(id?: string, nextView?: "settings") {
    setSuggestion(undefined);
    setComposing(!id && mobile && !nextView);
    // A session not among the summaries is named by its session id.
    const selected = summaries.find((c) => c.id === id)?.sessionId ?? id;
    if (selected)
      void navigate({
        to: "/sessions/$sessionId",
        params: { sessionId: selected },
        search: {
          bot,
          runtime,
          view: nextView,
        },
      });
    else
      void navigate({
        to: "/",
        search: {
          bot,
          runtime,
          view: nextView,
        },
      });
    setSidebar(false);
  }

  /** Opens a settings page, and on Work, one item on it. */
  function openSettings(next: Section, workItem?: string) {
    const search = {
      bot,
      runtime,
      view: "settings" as const,
      section: next,
      ...(workItem ? { item: workItem } : {}),
    };
    if (conversation)
      void navigate({
        to: "/sessions/$sessionId",
        params: { sessionId: conversation.sessionId },
        search,
      });
    else void navigate({ to: "/", search });
  }

  function selectSettings(id: string, next: Section, place: string) {
    if (id === workspace.botId && place === workspace.runtime)
      openSettings(next);
    else
      void navigate({
        to: "/",
        search: {
          bot: id,
          runtime: place || undefined,
          view: "settings",
          section: next,
        },
      });
  }

  // The chat is named by its bot; any other session by its own title.
  const title =
    conversation && !conversation.chat
      ? conversation.title
      : missing
        ? "Conversation unavailable"
        : undefined;
  const settings = view === "settings";

  // On a phone the bots are a screen of their own, until a bot is chosen.
  const listScreen =
    mobile && !view && !sessionId && !legacyConversationId && !composing;
  // A bot opens on its chat, once it has one.
  const chatId = chat?.sessionId;
  useEffect(() => {
    if (view || sessionId || legacyConversationId || listScreen || !chatId)
      return;
    void navigate({
      to: "/sessions/$sessionId",
      params: { sessionId: chatId },
      search: { bot, runtime },
      replace: true,
    });
  }, [
    view,
    sessionId,
    legacyConversationId,
    listScreen,
    chatId,
    navigate,
    bot,
    runtime,
  ]);
  const teammates = {
    team: inbox.team,
    runtime: workspace.runtime,
    botId: workspace.botId,
    sessions: (place: string, id: string) =>
      inbox.byMember.get(teamKey(place, id)) ?? [],
    unread: inbox.unread,
    needsSetup,
    onOpen: (botId: string, id: string, place: string) =>
      void navigate({
        to: "/sessions/$sessionId",
        params: { sessionId: id },
        search: { bot: botId, runtime: place || undefined },
      }),
    onSelect: (id: string, place: string) => {
      // Choosing a teammate opens its chat.
      setComposing(mobile);
      void navigate({
        to: "/",
        search: { bot: id, runtime: place || undefined },
      });
    },
  };
  const roster = (
    <BotSidebar
      {...teammates}
      connected={connected}
      onRetry={inbox.retryTeam}
      onSettings={() => {
        openSettings("bot");
      }}
      onCreate={() => {
        void navigate({
          to: "/",
          search: { bot, runtime, view: "settings", section: "new-bot" },
        });
      }}
    />
  );
  const content = (
    <TooltipProvider delay={300}>
      <RuntimeNewerGate />
      {/* One shadcn sidebar shell; only its content changes between views. */}
      <SidebarProvider
        open={!collapsed}
        onOpenChange={(open) => collapse(!open)}
        style={
          {
            "--sidebar-width": `${visibleNavigationWidth}px`,
            "--sidebar-width-icon": "64px",
          } as CSSProperties
        }
        // No width animation: the sidebar tracks its resize handle exactly.
        className="workspace-shell [&_[data-slot=sidebar-container]]:transition-none [&_[data-slot=sidebar-gap]]:transition-none"
      >
        <a className="skip-link" href="#main">
          {settings ? "Skip to settings" : "Skip to conversation"}
        </a>
        {/* Mobile chat keeps its bot strip; mobile settings use the sheet. */}
        {(settings || !mobile) && (
          <Sidebar
            aria-label={settings ? "Settings navigation" : "Bots"}
            // Collapsed, the team stays as a rail of avatars; settings hide.
            collapsible={settings ? "offcanvas" : "icon"}
          >
            {settings ? (
              <SettingsNav
                section={section}
                runtime={workspace.runtime}
                botId={workspace.botId}
                onBack={() => select(conversationId)}
                onSelect={selectSettings}
              />
            ) : (
              roster
            )}
          </Sidebar>
        )}
        {!collapsed && !mobile && (
          <PanelResizeHandle
            side="left"
            value={visibleNavigationWidth}
            maxWidth={navigationMax}
            onChange={resizePanel}
          />
        )}
        <SidebarInset id="main" className="main-panel">
          {settings ? (
            <SettingsMain
              section={section}
              botId={workspace.botId}
              onBack={() => select(conversationId)}
            >
              <Settings
                section={section}
                skill={skill}
                item={item}
                enabled={enabled}
                setEnabled={setEnabled}
                traces={<Diagnostics bots={inbox.bots.data?.items ?? []} />}
                activity={
                  <BotActivity
                    run={run}
                    step={step}
                    onShowAll={() => openSettings("activity")}
                  />
                }
                onParent={(next) =>
                  selectSettings(workspace.botId, next, workspace.runtime)
                }
              />
            </SettingsMain>
          ) : (
            <>
              {listScreen ? (
                <>
                  <RuntimeOlderPill band />
                  {roster}
                </>
              ) : view === "notifications" ? (
                <header className="workspace-header notifications-global-header">
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Back to conversation"
                    title="Back to conversation"
                    onClick={() => {
                      if (sessionId)
                        void navigate({
                          to: "/sessions/$sessionId",
                          params: { sessionId },
                          search: { bot, runtime },
                        });
                      else select(conversationId);
                    }}
                  >
                    <ArrowLeft size={16} />
                  </Button>
                  <strong>Inbox</strong>
                  <span>All bots</span>
                </header>
              ) : (
                <WorkspaceHeader
                  title={title}
                  breadcrumb={botProfile?.name ?? "Raphie"}
                  botId={workspace.botId}
                  description={
                    botProfile?.description ?? "Your personal assistant"
                  }
                  onBack={view ? () => select(conversationId) : undefined}
                  switcher={
                    mobile && !view
                      ? {
                          ...teammates,
                          onAll: () => {
                            setComposing(false);
                            void navigate({
                              to: "/",
                              search: { bot, runtime },
                            });
                          },
                          onBotSettings: () => openSettings("bot"),
                        }
                      : undefined
                  }
                  onBotSettings={() => openSettings("bot")}
                  notificationCount={notificationCount}
                  onNotifications={() =>
                    void navigate({
                      to: sessionId ? "/sessions/$sessionId" : "/",
                      ...(sessionId ? { params: { sessionId } } : {}),
                      search: { bot, runtime, view: "notifications" },
                    })
                  }
                  collapsed={collapsed}
                  onToggleNavigation={toggleCollapsed}
                />
              )}
              {listScreen ? null : view === "notifications" ? (
                <Notifications
                  items={notifications}
                  jobs={jobNotifications}
                  count={notificationCount}
                  onOpen={(botId, id, turnId) =>
                    void navigate({
                      to: "/sessions/$sessionId",
                      params: { sessionId: id },
                      search: {
                        bot: botId,
                        runtime,
                        message: turnId,
                      },
                    })
                  }
                />
              ) : error ? (
                <WorkspaceAlert
                  title="Couldn’t connect to your workspace"
                  description="Your saved sessions and drafts are still on this device. Check that the runtime is running, then try again."
                  icon="connection"
                  onAction={() => void refetch()}
                  action="Try again"
                />
              ) : isPending ? (
                <div className="loading-state" role="status">
                  <div />
                  <div />
                  <div />
                  <p>Connecting to your workspace…</p>
                </div>
              ) : missing && !view ? (
                <WorkspaceAlert
                  title="Session not found"
                  description="This link doesn’t match a session in the current workspace."
                  icon="missing"
                  onAction={() => select()}
                  action="Go to the chat"
                />
              ) : (
                <>
                  {needsSetup && !conversation ? (
                    <BotSetup
                      botId={workspace.botId}
                      name={botProfile?.name ?? "Raphie"}
                      onProviders={() => openSettings("providers")}
                    />
                  ) : (
                    <div className="chat-stage">
                      {nextBefore && (
                        <button
                          disabled={loadingOlder}
                          onClick={() => void loadOlder()}
                        >
                          {loadingOlder ? "Loading…" : "Load earlier messages"}
                        </button>
                      )}
                      {conversation && data ? (
                        <Chat
                          key={conversation.id}
                          state={data}
                          conversationId={conversation.id}
                          onRead={markRead}
                          handoffs={handoffs}
                          bots={notificationBots}
                          skills={skillNames}
                          author={{
                            name: botProfile?.name ?? "Raphie",
                            avatar: <BotAvatar id={workspace.botId} />,
                          }}
                          onCancelHandoff={(id) =>
                            handoffQuery.cancel.mutateAsync(id)
                          }
                          reveal={message}
                          onOpenWorkItem={(id) => openSettings("work", id)}
                          onQuote={(next) =>
                            setQuoting({
                              ...next,
                              sessionId: conversation.sessionId,
                            })
                          }
                        />
                      ) : (
                        <Welcome
                          avatar={<BotAvatar id={workspace.botId} />}
                          name={botProfile?.name}
                          description={botProfile?.description}
                          skills={usableSkills}
                          disabled={!connected || !data?.model}
                          onSuggest={(text) =>
                            setSuggestion({ text, at: Date.now() })
                          }
                        />
                      )}
                      <Composer
                        key={`composer-${conversationId ?? "new"}`}
                        botName={botProfile?.name}
                        notice={
                          <PairedRuntimeVersionAlert
                            botName={botProfile?.name}
                          />
                        }
                        handoffs={handoffs}
                        mentionables={handoffQuery.data?.targets}
                        handedOffBy={conversation?.handedOffBy}
                        conversationId={conversationId}
                        suggestion={suggestion}
                        model={conversation?.model ?? data?.model ?? null}
                        needsModel={!data?.model}
                        usage={usage?.tokens ? usage : undefined}
                        contextUsed={contextUsed}
                        disabled={
                          !connected ||
                          !data?.model ||
                          (!!conversationId && !conversation) ||
                          pairedGap === "runtime-newer"
                        }
                        busy={busy}
                        enabledPlugins={enabled}
                        onStop={async () => {
                          if (!conversationId) return;
                          await api(`/api/sessions/${conversationId}/control`, {
                            action: "stop",
                          });
                          await refetch();
                        }}
                        onSend={send}
                        quote={quote}
                        onClearQuote={() => setQuoting(undefined)}
                        dock={
                          docked.length > 0 && (
                            <QuestionDock
                              items={docked}
                              folded={dock.folded}
                              onSkip={() =>
                                arrange((view) => skipTop(view, docked))
                              }
                              onFold={() =>
                                arrange((view) => foldDock(view, docked))
                              }
                              onUnfold={() => arrange(unfoldDock)}
                            />
                          )
                        }
                        answering={
                          docked[0]?.ask && !dock.folded
                            ? (text) =>
                                api(`/api/asks/${docked[0]!.ask!.id}`, {
                                  text,
                                })
                            : undefined
                        }
                        onManageSkills={() =>
                          void navigate({
                            to: "/",
                            search: {
                              bot,
                              runtime,
                              view: "settings",
                              section: "skills",
                            },
                          })
                        }
                        onChooseModel={async (model) => {
                          if (!conversationId) return;
                          await api(
                            `/api/sessions/${conversationId}/model`,
                            model,
                          );
                          await refetch();
                        }}
                        onModelSettings={() => {
                          if (conversation)
                            void navigate({
                              to: "/sessions/$sessionId",
                              params: { sessionId: conversation.sessionId },
                              search: {
                                bot,
                                runtime,
                                view: "settings",
                                section: "models",
                              },
                            });
                          else
                            void navigate({
                              to: "/",
                              search: {
                                bot,
                                runtime,
                                view: "settings",
                                section: "models",
                              },
                            });
                        }}
                      />
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  );
  const teamSize = inbox.bots.data?.items.length ?? 0;
  const flow: TeammateFlowMode | undefined =
    view === "settings" && section === "new-bot"
      ? { kind: "new" }
      : botProfile &&
          showsOnboarding({
            loaded: !!data,
            needsSetup,
            conversations: summaries.length,
            settingsOpen: !!view,
            skipped: skippedOnboarding,
          })
        ? teamSize === 1 && !welcomed
          ? { kind: "first", bot: botProfile }
          : { kind: "setup", bot: botProfile, welcomed }
        : undefined;
  // A teammate joins through one flow, the first or any later one; it takes
  // the window until the bot can reply or the owner leaves it.
  if (flow)
    return (
      <BotTonesProvider bots={teamBots}>
        <TeammateFlow
          key={flow.kind === "new" ? "new" : flow.bot.id}
          mode={flow}
          onProviders={() => openSettings("providers")}
          onClose={() =>
            flow.kind === "new"
              ? select(conversationId)
              : setSkippedOnboarding(true)
          }
          onCreated={(id, place) =>
            void navigate({
              to: "/",
              search: { bot: id, runtime: place || undefined },
            })
          }
        />
      </BotTonesProvider>
    );
  return <BotTonesProvider bots={teamBots}>{content}</BotTonesProvider>;
}
