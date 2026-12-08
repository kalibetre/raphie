import type {
  PairedRuntimeView,
  RuntimePairingPoll,
  RuntimePairingStart,
} from "@raphie/contracts";

/**
 * Pairing another runtime, step by step: enter its address, approve the
 * code on that runtime's own web page, wait here until it says yes.
 */
export type PairingStep =
  | { step: "address"; address: string; error?: string }
  | { step: "starting"; address: string }
  | {
      step: "approve";
      address: string;
      start: RuntimePairingStart;
      /** Seconds until the next poll. */
      wait: number;
    };

/** A poll's outcome: the next step, or the runtime now paired. */
export type PollOutcome =
  PairingStep | { step: "paired"; runtime: PairedRuntimeView };

export const pairingFrom = (address = ""): PairingStep => ({
  step: "address",
  address,
});

/** RFC 8628: a slow_down asks for five more seconds between polls. */
const SLOW_DOWN_SECONDS = 5;

/** What one poll's answer means for the pairing. */
export function afterPoll(
  current: Extract<PairingStep, { step: "approve" }>,
  poll: RuntimePairingPoll,
): PollOutcome {
  switch (poll.status) {
    case "paired":
      return { step: "paired", runtime: poll.runtime };
    case "pending":
      return current;
    case "slow_down":
      return { ...current, wait: current.wait + SLOW_DOWN_SECONDS };
    case "denied":
      return {
        step: "address",
        address: current.address,
        error: "The code was denied there. Start again to pair it.",
      };
    case "expired":
      return {
        step: "address",
        address: current.address,
        error: "The code expired before it was approved. Start again.",
      };
  }
}

/** The host name to show for an address, such as `homelab.tailnet.ts.net`. */
export function addressHost(address: string) {
  try {
    return new URL(address).host;
  } catch {
    return address;
  }
}
