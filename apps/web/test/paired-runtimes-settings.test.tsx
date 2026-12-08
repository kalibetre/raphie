import { test } from "bun:test";
import assert from "node:assert/strict";

import type { PairedRuntimeView } from "@raphie/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import {
  addressHost,
  afterPoll,
  type PairingStep,
} from "../src/domains/settings/application/runtime-pairing";
import { usePairedRuntimes } from "../src/domains/settings/infrastructure/use-paired-runtimes";
import { PairedRuntimes } from "../src/domains/settings/presentation/paired-runtimes";
import { BackendContext } from "../src/infrastructure/http/backend-context";
import { BackendWorkspace } from "../src/infrastructure/http/backend-workspace";

const homelab: PairedRuntimeView = {
  id: "b0b0b0b0-0000-4000-8000-000000000002",
  name: "homelab",
  address: "https://homelab.tail1234.ts.net",
  paired: true,
  pairedAt: 1,
};

const approving: Extract<PairingStep, { step: "approve" }> = {
  step: "approve",
  address: homelab.address,
  start: {
    pairing: "p-1",
    userCode: "ABCD-EFGH",
    verificationUrl: `${homelab.address}/device?user_code=ABCD-EFGH`,
    interval: 5,
    expiresIn: 600,
  },
  wait: 5,
};

test("a pairing waits, slows down when asked, and ends on approval, denial or expiry", () => {
  assert.equal(afterPoll(approving, { status: "pending" }), approving);
  assert.equal(
    (afterPoll(approving, { status: "slow_down" }) as typeof approving).wait,
    10,
  );
  assert.deepEqual(
    afterPoll(approving, { status: "paired", runtime: homelab }),
    { step: "paired", runtime: homelab },
  );
  for (const status of ["denied", "expired"] as const) {
    const next = afterPoll(approving, { status });
    assert.equal(next.step, "address");
    // The address stays, ready to start again.
    assert.equal((next as { address: string }).address, homelab.address);
    assert.match((next as { error: string }).error, /Start again/);
  }
  assert.equal(addressHost(homelab.address), "homelab.tail1234.ts.net");
  assert.equal(addressHost("not an address"), "not an address");
});

function render(items: PairedRuntimeView[]) {
  const workspace = new BackendWorkspace("http://127.0.0.1:4317");
  workspace.queries.setQueryData(["paired-runtimes"], { items });
  try {
    return renderToStaticMarkup(
      <BackendContext.Provider
        value={{ workspace, backend: workspace, selectBot: async () => {} }}
      >
        <QueryClientProvider client={workspace.queries}>
          <PairedRuntimes />
        </QueryClientProvider>
      </BackendContext.Provider>,
    );
  } finally {
    workspace.dispose();
  }
}

test("Settings lists paired runtimes, and one that refused this host asks to be paired again", () => {
  const html = render([
    homelab,
    {
      ...homelab,
      id: "c0c0c0c0-0000-4000-8000-000000000003",
      name: "attic",
      address: "https://attic.example",
      paired: false,
    },
  ]);
  assert.match(html, /Other runtimes/);
  assert.match(html, /Pair a runtime/);
  assert.match(html, /homelab\.tail1234\.ts\.net/);
  assert.match(html, /aria-label="Forget homelab"/);
  assert.doesNotMatch(html, /aria-label="Pair homelab again"/);
  assert.match(
    html,
    /attic\.example no longer accepts this web host\. Pair it again\./,
  );
  assert.match(html, /aria-label="Pair attic again"/);
});

test("Settings says when no runtime is paired yet", () => {
  assert.match(render([]), /None paired/);
});

test("a pairing that finishes while the list never loaded reloads it instead of hiding the others", async () => {
  const { act, create } = await import("react-test-renderer");
  const workspace = new BackendWorkspace("http://test");
  let lists = 0;
  let answer: () => Promise<unknown> = () =>
    Promise.reject(new Error("Raphie is not answering."));
  Object.defineProperty(workspace, "api", {
    value: async (path: string) => {
      if (path === "/api/web/paired-runtimes") {
        lists += 1;
        return answer();
      }
      throw new Error(`unexpected ${path}`);
    },
  });
  let hook!: ReturnType<typeof usePairedRuntimes>;

  function Probe() {
    hook = usePairedRuntimes();
    return null;
  }

  workspace.queries.setDefaultOptions({ queries: { retry: false } });
  let root!: ReturnType<typeof create>;
  try {
    await act(async () => {
      root = create(
        <BackendContext.Provider
          value={{ workspace, backend: workspace, selectBot: async () => {} }}
        >
          <QueryClientProvider client={workspace.queries}>
            <Probe />
          </QueryClientProvider>
        </BackendContext.Provider>,
      );
    });
    // The list failed to load: a finished pairing asks for it again.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    answer = async () => ({ items: [homelab] });
    const before = lists;
    const attic = {
      ...homelab,
      id: "attic",
      name: "attic",
      address: "https://attic.example",
    };
    await act(async () => {
      hook.paired(attic);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.ok(lists > before);
    assert.deepEqual(
      hook.data?.map((runtime) => runtime.id),
      [homelab.id],
    );

    // Loaded: it joins the list at once, replacing an entry for the same runtime.
    await act(async () => {
      hook.paired(attic);
      hook.paired({ ...attic, name: "attic, renamed" });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    assert.deepEqual(
      hook.data?.map((runtime) => runtime.name),
      ["homelab", "attic, renamed"],
    );
  } finally {
    await act(async () => root?.unmount());
    workspace.dispose();
  }
});
