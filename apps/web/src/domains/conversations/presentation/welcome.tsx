import {
  CalendarClock,
  type LucideIcon,
  Mail,
  MessageSquare,
  Search,
  Sparkles,
} from "lucide-react";
import type { ReactNode } from "react";

import {
  type WelcomeJob,
  welcomeJobs,
  type WelcomeSkill,
} from "../application/welcome-jobs";

const icons: Record<WelcomeJob["kind"], LucideIcon> = {
  briefing: CalendarClock,
  inbox: Mail,
  research: Search,
  think: MessageSquare,
  skill: Sparkles,
};

/**
 * A new conversation: the bot's empty desk, who it is, and work it can take
 * on, starting with its own skills.
 */
export function Welcome({
  disabled,
  onSuggest,
  avatar,
  name,
  description,
  skills,
}: {
  disabled: boolean;
  onSuggest: (text: string) => void;
  avatar: ReactNode;
  /** The bot's name and description, while its profile is still loading. */
  name?: string;
  description?: string;
  skills: readonly WelcomeSkill[];
}) {
  return (
    <div className="welcome">
      <div className="welcome-avatar">{avatar}</div>
      <h2>{name || "I’m ready when you are."}</h2>
      <p>
        {description?.trim() || "Give me something to look after, or just ask."}
      </p>
      <div className="welcome-jobs" role="group" aria-label="Things to ask">
        {welcomeJobs(skills).map(({ kind, title, detail, request }) => {
          const Icon = icons[kind];
          return (
            <button
              key={request}
              className="welcome-job"
              disabled={disabled}
              title={kind === "skill" ? request.trim() : undefined}
              onClick={() => onSuggest(request)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>
                <strong>{title}</strong>
                <small>{detail}</small>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
