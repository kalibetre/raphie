import { MAX_RUNTIME_NAME } from "@raphie/contracts/install";
import { type FormEvent, useState } from "react";

import { Button } from "../../../shared/ui/button";
import { Input } from "../../../shared/ui/input";
import { useRuntimeName } from "../infrastructure/use-runtime-name";
import { Group, Row } from "./settings-group";

/** Settings → Account: what this runtime is called beside its bots. */
export function RuntimeName() {
  const runtime = useRuntimeName();
  return (
    <Group
      title="This runtime"
      note="Every app paired with this runtime shows its name beside its bots, so you can tell where each bot runs."
    >
      {runtime.name === undefined ? (
        <Row
          title="Name"
          description={
            runtime.isError ? "Could not load the runtime’s name." : "Loading…"
          }
        />
      ) : (
        <NameForm key={runtime.name} saved={runtime.name} />
      )}
    </Group>
  );
}

function NameForm({ saved }: { saved: string }) {
  const runtime = useRuntimeName();
  const [draft, setDraft] = useState(saved);
  const name = draft.trim();
  const changed = name !== saved;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (name && changed) runtime.rename.mutate(name);
  }

  return (
    <form className="runtime-name-form" onSubmit={submit}>
      <Row
        title="Name"
        description={
          runtime.rename.error ? (
            <span role="alert" className="runtime-name-error">
              {runtime.rename.error.message}
            </span>
          ) : (
            `Starts as this machine’s name. Up to ${MAX_RUNTIME_NAME} characters.`
          )
        }
      >
        <div className="runtime-name-field">
          <Input
            aria-label="Runtime name"
            value={draft}
            maxLength={MAX_RUNTIME_NAME}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            disabled={!name || !changed || runtime.rename.isPending}
          >
            {runtime.rename.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      </Row>
    </form>
  );
}
