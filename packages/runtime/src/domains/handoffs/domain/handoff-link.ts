import { InputError } from "../../../shared/application/input-error.ts";

/** The longest a handoff waits between tries while the other runtime is unreachable. */
export const MAX_UNREACHABLE_WAIT_MS = 60_000;

/** How long to wait before the next try, growing from one second to a minute. */
export const unreachableWait = (attempts: number) =>
  Math.min(MAX_UNREACHABLE_WAIT_MS, 1000 * 2 ** Math.max(0, attempts - 1));

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

/**
 * Another runtime's web address, `scheme://host[:port]`. Plain HTTP only on
 * this machine, since a link token must not cross a network unencrypted.
 */
export function linkAddress(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new InputError(
      "Enter an address such as https://raphie.example.com.",
    );
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  )
    throw new InputError("Enter only the runtime's address, without a path.");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK.includes(url.hostname))
  )
    throw new InputError(
      "Use an https address. Plain http works only on this machine.",
    );
  return url.origin;
}
