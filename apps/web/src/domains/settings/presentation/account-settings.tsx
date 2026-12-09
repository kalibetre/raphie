import { useState } from "react";

import { signOut } from "../../../infrastructure/http/session";
import { Button } from "../../../shared/ui/button";
import { AuthorizedDevices } from "./authorized-devices";
import { HandoffLinks } from "./handoff-links";
import { PairedRuntimes } from "./paired-runtimes";
import { Passkeys } from "./passkeys";
import { RuntimeName } from "./runtime-name";
import { Group, Row } from "./settings-group";

export function AccountSettings() {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function leave() {
    setBusy(true);
    setMessage("");
    try {
      await signOut();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Could not sign out.",
      );
      setBusy(false);
    }
  }

  return (
    <>
      <RuntimeName />
      <PairedRuntimes />
      <HandoffLinks />
      <Passkeys />
      <AuthorizedDevices />
      <Group
        title="Sign out"
        note="Ends the session in this browser. Other browsers stay signed in; to end them all, run “raphie auth recover” on the Raphie machine."
      >
        <Row
          title="This browser"
          description="Use your password or a registered passkey to sign in again."
        >
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void leave()}
          >
            {busy ? "Signing out…" : "Sign out"}
          </Button>
        </Row>
        {message && <p role="status">{message}</p>}
      </Group>
    </>
  );
}
