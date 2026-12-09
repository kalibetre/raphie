import { afterEach, beforeEach, test } from "bun:test";
import assert from "node:assert/strict";

import type { RuntimeInfo } from "@raphie/contracts";
import { renderToStaticMarkup } from "react-dom/server";

import {
  PairedRuntimeVersionAlert,
  RuntimeOlderPill,
  usePairedRuntimeGap,
} from "../src/domains/settings/presentation/version-notices";
import { BackendContext } from "../src/infrastructure/http/backend-context";
import { BackendWorkspace } from "../src/infrastructure/http/backend-workspace";

const scope = globalThis as { __RAPHIE_VERSION__?: string };
const backend = new BackendWorkspace("http://127.0.0.1:4317");
const info = (name: string, version?: string) =>
  ({ name, version, builtInInstructions: "" }) as RuntimeInfo;

function render(node: React.ReactNode, runtime = "") {
  const workspace = runtime
    ? backend.paired(runtime).scoped("scout")
    : backend.scoped("scout");
  return renderToStaticMarkup(
    <BackendContext.Provider
      value={{ workspace, backend, selectBot: async () => {} }}
    >
      {node}
    </BackendContext.Provider>,
  );
}

beforeEach(() => {
  scope.__RAPHIE_VERSION__ = "v0.5.0";
  backend.queries.clear();
});

afterEach(() => {
  delete scope.__RAPHIE_VERSION__;
});

test("an older runtime of this host shows a pill to update it", () => {
  backend.queries.setQueryData(["install-runtime"], info("homelab", "v0.4.2"));
  assert.match(render(<RuntimeOlderPill />), /Update runtime/);
  // The same minor line, a runtime that doesn't say, or a development page: nothing.
  backend.queries.setQueryData(["install-runtime"], info("homelab", "v0.5.3"));
  assert.equal(render(<RuntimeOlderPill />), "");
  backend.queries.setQueryData(["install-runtime"], info("homelab"));
  assert.equal(render(<RuntimeOlderPill />), "");
  backend.queries.setQueryData(["install-runtime"], info("homelab", "v0.4.2"));
  scope.__RAPHIE_VERSION__ = "development";
  assert.equal(render(<RuntimeOlderPill />), "");
});

test("a bot on a paired runtime of another release warns above its composer", () => {
  backend.queries.setQueryData(
    ["paired-runtime-info", "attic-runtime"],
    info("attic", "v0.4.0"),
  );
  const older = render(
    <PairedRuntimeVersionAlert botName="Scout" />,
    "attic-runtime",
  );
  assert.match(older, /attic<\/strong> runs Raphie v0\.4\.0/);
  assert.match(older, /Some things may not work with Scout until attic/);
  backend.queries.setQueryData(
    ["paired-runtime-info", "attic-runtime"],
    info("attic", "v0.7.1"),
  );
  assert.match(
    render(<PairedRuntimeVersionAlert botName="Scout" />, "attic-runtime"),
    /newer than this page \(v0\.5\.0\)\. Update Raphie here to message Scout again\./,
  );
  // Newer: the composer is off, so the warning can't be closed.
  assert.doesNotMatch(
    render(<PairedRuntimeVersionAlert botName="Scout" />, "attic-runtime"),
    /Dismiss/,
  );
  assert.match(older, /Dismiss/);
  // A bot on this host's own runtime never shows it.
  assert.equal(render(<PairedRuntimeVersionAlert botName="Scout" />), "");
});

test("only a newer paired runtime turns its bots' composer off", () => {
  function Probe() {
    return <>{usePairedRuntimeGap().gap ?? "none"}</>;
  }

  backend.queries.setQueryData(
    ["paired-runtime-info", "attic-runtime"],
    info("attic", "v0.7.1"),
  );
  assert.equal(render(<Probe />, "attic-runtime"), "runtime-newer");
  backend.queries.setQueryData(
    ["paired-runtime-info", "attic-runtime"],
    info("attic", "v0.5.2"),
  );
  assert.equal(render(<Probe />, "attic-runtime"), "none");
  assert.equal(render(<Probe />), "none");
});
