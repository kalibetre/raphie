/** The longest a handoff waits between tries while the other runtime is unreachable. */
export const MAX_UNREACHABLE_WAIT_MS = 60_000;

/** How long to wait before the next try, growing from one second to a minute. */
export const unreachableWait = (attempts: number) =>
  Math.min(MAX_UNREACHABLE_WAIT_MS, 1000 * 2 ** Math.max(0, attempts - 1));
