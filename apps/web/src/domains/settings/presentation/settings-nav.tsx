import { ArrowLeft, ChevronRight } from "lucide-react";
import { useState } from "react";

import {
  readLocal,
  writeLocal,
} from "../../../infrastructure/preferences/storage";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../../shared/ui/collapsible";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "../../../shared/ui/sidebar";
import { useTeam } from "../infrastructure/use-runtime-roster";
import { BotAvatar } from "./bot-avatar";
import {
  isAppSection,
  parentSection,
  type Section,
  sections,
} from "./settings-sections";

const botEntries: readonly Section[] = [
  "bot",
  "owner",
  "providers",
  "models",
  "memory",
  "mcp",
  "skills",
  "channels",
  "sandbox",
  "workspace",
  "work",
  "jobs",
  "activity",
];
// Diagnostics is here, not under a bot: one trace store serves every bot.
const appEntries: readonly Section[] = [
  "account",
  "general",
  "telemetry",
  "plugins",
];
const label = (id: Section) => sections.find((s) => s.id === id)!.label;
const expandedKey = "raphie:settings-expanded";

/** Settings sidebar content: every bot's pages grouped above the app's. */
export function SettingsNav({
  section,
  runtime,
  botId,
  onSelect,
  onBack,
}: {
  section: Section;
  /** The selected bot's runtime; `""` for this host's own. */
  runtime: string;
  botId: string;
  onSelect: (botId: string, section: Section, runtime: string) => void;
  onBack: () => void;
}) {
  // Every bot, whichever runtime it runs on, as the sidebar lists them.
  const bots = useTeam().team.flatMap((roster) =>
    roster.bots.map((bot) => ({
      ...bot,
      runtime: roster.runtime,
      key: roster.runtime ? `${roster.runtime}/${bot.id}` : bot.id,
    })),
  );
  const selected = runtime ? `${runtime}/${botId}` : botId;
  const { setOpenMobile } = useSidebar();
  const current = parentSection[section] ?? section;
  const app = isAppSection(section) || section === "new-bot";
  // Expanding only reveals pages; it never navigates, so drafts stay intact.
  // Saved because selecting another bot's page remounts the bot scope; the
  // current bot always starts open.
  const [expanded, setExpanded] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(readLocal(expandedKey) ?? "[]") as unknown;
      const ids = Array.isArray(saved) ? saved.map(String) : [];
      return ids.includes(selected) ? ids : [...ids, selected];
    } catch {
      return [selected];
    }
  });
  const toggle = (id: string, open: boolean) => {
    const next = open
      ? [...new Set([...expanded, id])]
      : expanded.filter((e) => e !== id);
    setExpanded(next);
    writeLocal(expandedKey, JSON.stringify(next));
  };
  const select = (id: string, next: Section, place: string) => {
    setOpenMobile(false);
    onSelect(id, next, place);
  };
  return (
    <>
      <SidebarHeader className="settings-sidebar-header flex-row items-center">
        <BotAvatar id="raphie" color="#b5c99b" />
        Settings
      </SidebarHeader>
      <SidebarContent>
        <nav aria-label="Settings">
          <SidebarGroup>
            <SidebarGroupLabel>Bots</SidebarGroupLabel>
            <SidebarMenu>
              {bots.map((bot) => {
                const open = expanded.includes(bot.key);
                const here = !app && bot.key === selected;
                return (
                  <Collapsible
                    key={bot.key}
                    open={open}
                    onOpenChange={(next) => toggle(bot.key, next)}
                    render={<SidebarMenuItem />}
                  >
                    <CollapsibleTrigger
                      render={
                        <SidebarMenuButton
                          className="settings-bot-trigger"
                          // Collapsed over the current page: mark the group.
                          isActive={here && !open}
                          aria-label={`${bot.name} settings`}
                        />
                      }
                    >
                      <BotAvatar id={bot.id} />
                      <span>{bot.name}</span>
                      <ChevronRight
                        aria-hidden="true"
                        className="settings-chevron"
                      />
                    </CollapsibleTrigger>
                    <CollapsibleContent>
                      <SidebarMenuSub>
                        {botEntries.map((entry) => {
                          const active = here && current === entry;
                          return (
                            <SidebarMenuSubItem key={entry}>
                              <SidebarMenuSubButton
                                render={<button type="button" />}
                                className="w-full"
                                isActive={active}
                                aria-current={active ? "page" : undefined}
                                onClick={() =>
                                  select(bot.id, entry, bot.runtime)
                                }
                              >
                                {label(entry)}
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          );
                        })}
                      </SidebarMenuSub>
                    </CollapsibleContent>
                  </Collapsible>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
          <SidebarGroup>
            <SidebarGroupLabel>App</SidebarGroupLabel>
            <SidebarMenu>
              {appEntries.map((entry) => (
                <SidebarMenuItem key={entry}>
                  <SidebarMenuButton
                    isActive={section === entry}
                    aria-current={section === entry ? "page" : undefined}
                    onClick={() => select(botId, entry, runtime)}
                  >
                    {label(entry)}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        </nav>
      </SidebarContent>
      <SidebarFooter>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={onBack}>
              <ArrowLeft /> Back to conversations
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </>
  );
}
