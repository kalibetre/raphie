import { Button } from "../../../shared/ui/button";
import { Switch } from "../../../shared/ui/switch";
import {
  grantStatus,
  linkRows,
  linkStatus,
} from "../application/handoff-links";
import { useHandoffLinks } from "../infrastructure/use-handoff-links";
import { usePairedRuntimes } from "../infrastructure/use-paired-runtimes";
import { Group, Row } from "./settings-group";

/**
 * Settings → Account: which paired runtimes this runtime's bots may hand
 * tasks to, and which runtimes may hand tasks to this one's.
 */
export function HandoffLinks() {
  const runtimes = usePairedRuntimes();
  const links = useHandoffLinks();
  const rows = linkRows(runtimes.data ?? [], links.data?.links ?? []);
  const grants = links.data?.grants ?? [];
  if (!rows.length && !grants.length) return null;
  const error = links.link.error ?? links.revoke.error;
  return (
    <Group
      title="Handoffs between runtimes"
      note="Let your bots here hand tasks to a paired runtime’s bots. The task runs there, and only the brief and the reply cross. Turn it on from the other runtime too for the other direction."
    >
      {rows.map((row) => {
        const busy =
          links.link.isPending &&
          links.link.variables?.runtime === row.runtime.id;
        return (
          <Row
            key={row.runtime.id}
            title={`Hand tasks to ${row.runtime.name}`}
            description={linkStatus(row)}
          >
            <Switch
              aria-label={`Let your bots here hand tasks to ${row.runtime.name}’s bots`}
              checked={!!row.link}
              disabled={
                busy ||
                links.data === undefined ||
                (!row.link && !row.runtime.paired)
              }
              onCheckedChange={(on) =>
                links.link.mutate({
                  runtime: row.runtime.id,
                  on,
                  ...(row.runtime.paired === undefined && row.link
                    ? { unpaired: row.link.id }
                    : {}),
                })
              }
            />
          </Row>
        );
      })}
      {grants.map((grant) => (
        <Row
          key={grant.id}
          title={`${grant.runtime.name} hands tasks here`}
          description={grantStatus(grant)}
        >
          <Button
            variant="outline"
            disabled={links.revoke.isPending}
            onClick={() => links.revoke.mutate(grant.id)}
            aria-label={`Stop ${grant.runtime.name} handing tasks here`}
          >
            Remove
          </Button>
        </Row>
      ))}
      {error && (
        <p role="alert" className="p-4 text-sm text-destructive">
          {error.message}
        </p>
      )}
    </Group>
  );
}
