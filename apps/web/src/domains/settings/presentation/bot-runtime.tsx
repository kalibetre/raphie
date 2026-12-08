import { useBackend } from "../../../infrastructure/http/backend-context";
import { addressHost } from "../application/runtime-pairing";
import { usePairedRuntimes } from "../infrastructure/use-paired-runtimes";
import { useRuntimeInfo } from "../infrastructure/use-runtime-info";
import { Group, Row } from "./settings-group";

/**
 * Which runtime the bot runs on: its own page says so, since the sidebar
 * lists every runtime's bots without naming where they run.
 */
export function BotRuntime() {
  const { workspace } = useBackend();
  const own = useRuntimeInfo();
  const paired = usePairedRuntimes();
  const other = workspace.runtime
    ? paired.data?.find((runtime) => runtime.id === workspace.runtime)
    : undefined;
  const name = workspace.runtime
    ? (other?.name ?? "A paired runtime")
    : (own.data?.name ?? "This runtime");
  return (
    <Group title="Where it runs">
      <Row
        title={name}
        description={
          other
            ? `A paired runtime, reached through this web host at ${addressHost(other.address)}.`
            : workspace.runtime
              ? "A paired runtime, reached through this web host."
              : "The runtime behind this web host."
        }
      />
    </Group>
  );
}
