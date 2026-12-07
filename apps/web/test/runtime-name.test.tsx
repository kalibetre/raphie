import { test } from "bun:test";
import assert from "node:assert/strict";

import type { InstallSettings, RuntimeInfo } from "@raphie/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import {
  installSettingsQuery,
  saveInstallSettings,
} from "../src/domains/settings/infrastructure/install-settings-query";
import { RuntimeName } from "../src/domains/settings/presentation/runtime-name";
import { BackendContext } from "../src/infrastructure/http/backend-context";
import { BackendWorkspace } from "../src/infrastructure/http/backend-workspace";

const info = (name: string): RuntimeInfo =>
  ({ name, builtInInstructions: "" }) as RuntimeInfo;

test("the sidebar's runtime name follows the install's settings, from any client", async () => {
  const original = globalThis.fetch;
  const workspace = new BackendWorkspace("http://127.0.0.1:4317", "a");
  let saved: InstallSettings = { telemetryEnabled: true, name: "homelab" };
  globalThis.fetch = (async (path: string, options?: RequestInit) => {
    // Install-wide, never under the bot.
    assert.equal(path, "/api/install");
    if (options?.body)
      saved = { ...saved, ...JSON.parse(options.body as string) };
    return Response.json(saved);
  }) as typeof fetch;
  try {
    workspace.queries.setQueryData(["install-runtime"], info("homelab"));
    // Renamed in another client: loading the settings brings the name.
    saved = { ...saved, name: "attic" };
    await workspace.queries.fetchQuery(installSettingsQuery(workspace));
    assert.equal(
      workspace.queries.getQueryData<RuntimeInfo>(["install-runtime"])?.name,
      "attic",
    );
    // Any save does too, and the settings cache holds the answer.
    await saveInstallSettings(workspace, { name: "Home lab" });
    assert.equal(
      workspace.queries.getQueryData<RuntimeInfo>(["install-runtime"])?.name,
      "Home lab",
    );
    assert.deepEqual(
      workspace.queries.getQueryData<InstallSettings>(["install-settings"]),
      { telemetryEnabled: true, name: "Home lab" },
    );
  } finally {
    workspace.dispose();
    globalThis.fetch = original;
  }
});

test("Settings shows the runtime's name in a field held to the runtime's limit", () => {
  const workspace = new BackendWorkspace("http://127.0.0.1:4317");
  workspace.queries.setQueryData(["install-settings"], {
    telemetryEnabled: true,
    name: "homelab",
  } satisfies InstallSettings);
  try {
    const html = renderToStaticMarkup(
      <BackendContext.Provider
        value={{ workspace, backend: workspace, selectBot: async () => {} }}
      >
        <QueryClientProvider client={workspace.queries}>
          <RuntimeName />
        </QueryClientProvider>
      </BackendContext.Provider>,
    );
    assert.match(html, /This runtime/);
    assert.match(html, /value="homelab"/);
    assert.match(html, /maxLength="40"/);
    assert.match(html, /Up to 40 characters\./);
    assert.match(html, /class="runtime-name-form"/);
  } finally {
    workspace.dispose();
  }
});
