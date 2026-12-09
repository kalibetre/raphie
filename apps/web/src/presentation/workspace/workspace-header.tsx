import { ArrowLeft, Bell, ChevronsLeft, ChevronsRight } from "lucide-react";

import { BotAvatar } from "../../domains/settings/presentation/bot-avatar";
import {
  BotSwitcher,
  type BotSwitcherProps,
  BotSwitcherTrigger,
  NeedsYouPill,
} from "../../domains/settings/presentation/bot-switcher";
import { RuntimeOlderPill } from "../../domains/settings/presentation/version-notices";
import { Button } from "../../shared/ui/button";

export function WorkspaceHeader({
  title,
  breadcrumb,
  botId,
  description,
  collapsed,
  onToggleNavigation,
  onBack,
  switcher,
  onBotSettings,
  onNotifications,
  notificationCount,
}: {
  /** A session other than the chat; the chat is named by its bot alone. */
  title: string | undefined;
  breadcrumb: string;
  botId: string;
  description: string;
  collapsed: boolean;
  onToggleNavigation: () => void;
  onBack?: () => void;
  /** On a phone: the open bot's name switches bots, beside a pill for
   * the others that need the owner. */
  switcher?: BotSwitcherProps;
  onBotSettings: () => void;
  onNotifications: () => void;
  notificationCount: number;
}) {
  const bar = (
    <header className="workspace-header bot-workspace-header">
      {switcher ? (
        <div className="header-identity">
          <BotSwitcherTrigger />
        </div>
      ) : (
        <div className="header-identity">
          <Button
            className="navigation-toggle hidden md:inline-flex"
            variant="ghost"
            size="icon-sm"
            aria-label={
              collapsed ? "Expand sidebar (⌘B)" : "Collapse sidebar (⌘B)"
            }
            aria-pressed={!collapsed}
            onClick={onToggleNavigation}
          >
            {collapsed ? (
              <ChevronsRight size={16} />
            ) : (
              <ChevronsLeft size={16} />
            )}
          </Button>
          <BotAvatar id={botId} />
          <button
            className="header-bot"
            onClick={onBotSettings}
            aria-label={`Settings for ${breadcrumb}`}
            title={description || undefined}
          >
            <strong>{breadcrumb}</strong>
          </button>
        </div>
      )}
      <h1 className={title ? "header-conversation-title" : "sr-only"}>
        {title ?? `Chat with ${breadcrumb}`}
      </h1>
      <div className="header-actions">
        {onBack && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Back to the chat"
            title="Back to the chat"
            onClick={onBack}
          >
            <ArrowLeft size={16} />
          </Button>
        )}
        <RuntimeOlderPill />
        {switcher && <NeedsYouPill />}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Notifications${notificationCount ? `, ${notificationCount} updates` : ""}`}
          title="Notifications"
          onClick={onNotifications}
        >
          <Bell size={17} />
          {notificationCount > 0 && (
            <span className="notification-badge">
              {notificationCount > 99 ? "99+" : notificationCount}
            </span>
          )}
        </Button>
      </div>
    </header>
  );
  return switcher ? <BotSwitcher {...switcher}>{bar}</BotSwitcher> : bar;
}
