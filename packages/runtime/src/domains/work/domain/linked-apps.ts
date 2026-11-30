import type { WorkLink } from "@raphie/contracts";

import { clip, LIMITS } from "./work-item.ts";

/** What a connected service answered a call with. */
export type CallResult = { text: string; structured?: unknown };

/**
 * An agent app Raphie recognises by the tools its connection offers, and
 * whose results it reads to follow the work started there. Nothing else in
 * Raphie names the app: a connection without its tools is an ordinary one.
 */
export type LinkedApp = {
  app: string;
  /** Whether a connection with these tools is this app. */
  recognises: (tools: readonly string[]) => boolean;
  /** The work a successful call started, when it started any. */
  started: (tool: string, result: CallResult) => WorkLink | undefined;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The result's data: its structured content, or its text read as JSON. */
function data(result: CallResult) {
  const structured = record(result.structured);
  if (structured) return structured;
  try {
    return record(JSON.parse(result.text));
  } catch {
    return undefined;
  }
}

/** The address in a Markdown link, `[title](address)`, or the text itself. */
function address(link: string) {
  const markdown = /^\[[^\]]*\]\(([^)\s]+)\)$/.exec(link);
  const url = markdown?.[1] ?? link;
  return /^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(url) ? url : undefined;
}

const T3_TOOLS = ["t3_thread_launch", "t3_thread_read", "t3_thread_wait"];

/**
 * T3 Code: its MCP server starts threads with `t3_thread_launch`, which
 * answers with the thread's id, title, status and a Markdown link.
 */
export const T3_CODE: LinkedApp = {
  app: "T3 Code",
  recognises: (tools) => T3_TOOLS.every((name) => tools.includes(name)),
  started(tool, result) {
    if (tool !== "t3_thread_launch") return undefined;
    const answer = data(result);
    const thread = record(answer?.thread) ?? answer;
    const ref = text(thread?.threadId) ?? text(thread?.id);
    if (!thread || !ref) return undefined;
    const link = text(thread.link);
    const url = link && address(link);
    const state = text(thread.status);
    return {
      app: "T3 Code",
      ref,
      title: clip(text(thread.title) ?? `Thread ${ref}`, LIMITS.title),
      ...(url ? { url } : {}),
      ...(state ? { state } : {}),
    };
  },
};

const APPS = [T3_CODE];

/** The linked app a connection with these tools is, if any. */
export function linkedAppFor(tools: readonly string[]) {
  return APPS.find((app) => app.recognises(tools));
}
