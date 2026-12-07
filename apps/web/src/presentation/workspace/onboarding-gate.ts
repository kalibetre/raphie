import { createContext } from "react";

/**
 * Whether the owner was welcomed in this window: onboarding that started
 * with no bots at all says hello first, and the bot it creates continues
 * where it left off instead of saying hello again.
 */
export const WelcomedContext = createContext(false);

/**
 * The teammate flow shows for a bot that cannot start yet: the workspace
 * has loaded, the bot has no model to reply with, nothing has been said to
 * it, no settings page is open, and the owner has not skipped it. On a
 * fresh install that is the one bot; later, a teammate just added.
 */
export function showsOnboarding(state: {
  loaded: boolean;
  needsSetup: boolean;
  conversations: number;
  settingsOpen: boolean;
  skipped: boolean;
}) {
  return (
    state.loaded &&
    state.needsSetup &&
    state.conversations === 0 &&
    !state.settingsOpen &&
    !state.skipped
  );
}
