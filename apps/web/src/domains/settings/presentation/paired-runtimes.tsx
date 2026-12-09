import type { PairedRuntimeView } from "@raphie/contracts";
import {
  type FormEvent,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { Button, buttonVariants } from "../../../shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../../shared/ui/dialog";
import { Input } from "../../../shared/ui/input";
import {
  addressHost,
  afterPoll,
  pairingFrom,
  type PairingStep,
} from "../application/runtime-pairing";
import { usePairedRuntimes } from "../infrastructure/use-paired-runtimes";
import { Group, Row } from "./settings-group";

/** Settings → Account: the owner's other runtimes, reached through this host. */
export function PairedRuntimes() {
  const runtimes = usePairedRuntimes();
  const [pairing, setPairing] = useState<string>();
  const [message, setMessage] = useState("");

  async function forget(runtime: PairedRuntimeView) {
    setMessage("");
    try {
      await runtimes.forget.mutateAsync(runtime.id);
      setMessage(
        `Forgot ${runtime.name}. It lists this web host as a device until you disconnect it there.`,
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not forget it.",
      );
    }
  }

  return (
    <Group
      title="Other runtimes"
      note="Your other Raphie machines, paired with this web host. Anyone who can sign in here can use them too."
      action={
        <Button
          variant="outline"
          onClick={() => {
            setMessage("");
            setPairing("");
          }}
        >
          Pair a runtime
        </Button>
      }
    >
      {runtimes.data === undefined && (
        <Row
          title={runtimes.isError ? "Couldn’t load runtimes" : "Loading…"}
          description={
            runtimes.isError
              ? "Reload the page to try again."
              : "Checking which runtimes are paired."
          }
        />
      )}
      {runtimes.data?.length === 0 && (
        <Row title="None paired" description="Runtimes you pair appear here." />
      )}
      {runtimes.data?.map((runtime) => (
        <Row
          key={runtime.id}
          title={runtime.name}
          description={
            runtime.paired
              ? addressHost(runtime.address)
              : `${addressHost(runtime.address)} no longer accepts this web host. Pair it again.`
          }
        >
          <div className="paired-runtime-actions">
            {!runtime.paired && (
              <Button
                variant="outline"
                onClick={() => {
                  setMessage("");
                  setPairing(runtime.address);
                }}
                aria-label={`Pair ${runtime.name} again`}
              >
                Pair again
              </Button>
            )}
            <Button
              variant="outline"
              disabled={runtimes.forget.isPending}
              onClick={() => void forget(runtime)}
              aria-label={`Forget ${runtime.name}`}
            >
              {runtimes.forget.isPending &&
              runtimes.forget.variables === runtime.id
                ? "Forgetting…"
                : "Forget"}
            </Button>
          </div>
        </Row>
      ))}
      {message && (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          {message}
        </p>
      )}
      {pairing !== undefined && (
        <PairRuntime
          address={pairing}
          onClose={() => setPairing(undefined)}
          onPaired={(runtime) => {
            runtimes.paired(runtime);
            setPairing(undefined);
            setMessage(`Paired with ${runtime.name}.`);
          }}
        />
      )}
    </Group>
  );
}

/** Enter the other runtime's address, then approve the code there. */
function PairRuntime({
  address,
  onClose,
  onPaired,
}: {
  address: string;
  onClose: () => void;
  onPaired: (runtime: PairedRuntimeView) => void;
}) {
  const runtimes = usePairedRuntimes();
  const [state, setState] = useState<PairingStep>(pairingFrom(address));
  // An answer that arrives after the dialog closed must not reopen or close
  // anything; a runtime paired meanwhile is still listed.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function begin(event: FormEvent) {
    event.preventDefault();
    if (state.step !== "address" || !state.address.trim()) return;
    const typed = state.address.trim();
    setState({ step: "starting", address: typed });
    try {
      const start = await runtimes.start(typed);
      if (!open.current) return;
      setState({
        step: "approve",
        address: typed,
        start,
        wait: start.interval,
      });
    } catch (error) {
      if (!open.current) return;
      setState({
        step: "address",
        address: typed,
        error:
          error instanceof Error ? error.message : "Could not start pairing.",
      });
    }
  }

  // Ask whether it was approved, no faster than that runtime allows.
  const approving = state.step === "approve" ? state : undefined;
  const ask = useEffectEvent(
    async (current: Extract<PairingStep, { step: "approve" }>) => {
      try {
        const next = afterPoll(
          current,
          await runtimes.poll(current.start.pairing),
        );
        if (!open.current) {
          if (next.step === "paired") runtimes.paired(next.runtime);
          return;
        }
        if (next.step === "paired") onPaired(next.runtime);
        // A new object each poll, so a pending answer asks again.
        else setState(next === current ? { ...current } : next);
      } catch (error) {
        if (!open.current) return;
        setState({
          step: "address",
          address: current.address,
          error: error instanceof Error ? error.message : "Pairing stopped.",
        });
      }
    },
  );
  useEffect(() => {
    if (!approving) return;
    const timer = setTimeout(() => void ask(approving), approving.wait * 1000);
    return () => clearTimeout(timer);
  }, [approving]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pair a runtime</DialogTitle>
          <DialogDescription>
            {state.step === "approve"
              ? "Approve it there; this finishes by itself."
              : "Enter the address of the other Raphie machine’s web workspace."}
          </DialogDescription>
        </DialogHeader>
        {state.step === "approve" ? (
          <>
            <div className="runtime-pairing-code">
              <p className="runtime-pairing-label">
                Open {addressHost(state.address)} signed in, and check that it
                shows this code:
              </p>
              <p className="runtime-pairing-value" aria-label="Pairing code">
                {state.start.userCode}
              </p>
              <p role="status" className="text-sm text-muted-foreground">
                Waiting for approval…
              </p>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <a
                className={buttonVariants()}
                href={state.start.verificationUrl}
                target="_blank"
                rel="noreferrer noopener"
              >
                Open {addressHost(state.address)}
              </a>
            </DialogFooter>
          </>
        ) : (
          <form
            className="runtime-pairing-form"
            onSubmit={(event) => void begin(event)}
          >
            <Input
              aria-label="Runtime address"
              placeholder="https://raphie.your-tailnet.ts.net"
              value={state.address}
              disabled={state.step === "starting"}
              autoFocus
              onChange={(event) => setState(pairingFrom(event.target.value))}
            />
            {state.step === "address" && state.error && (
              <p role="alert" className="text-sm text-destructive">
                {state.error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={state.step === "starting" || !state.address.trim()}
              >
                {state.step === "starting" ? "Asking…" : "Pair"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
