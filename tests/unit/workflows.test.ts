import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadModule,
  moduleToActions,
  builtinSuperpowersActions,
} from "../../src/workflows/module.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "airdy-wf-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeFixture() {
  await writeFile(
    join(dir, "module.json"),
    JSON.stringify({
      name: "verify-loop",
      description: "d",
      agents: ["claude-code"],
      platforms: ["darwin", "linux"],
    }),
  );
  await writeFile(
    join(dir, "hooks.json"),
    JSON.stringify({ hooks: { Stop: [{ id: "verify" }] } }),
  );
  await writeFile(
    join(dir, "docs.md"),
    "## Verify Loop\nStop hook enforces verification.",
  );
  await mkdir(join(dir, "files", ".claude", "hooks"), { recursive: true });
  await writeFile(
    join(dir, "files", ".claude", "hooks", "verify.sh"),
    "#!/bin/sh\necho ok\n",
  );
}

describe("loadModule", () => {
  it("parses manifest, hooks, docs, and lists files recursively", async () => {
    await writeFixture();
    const mod = await loadModule(dir);
    expect(mod.name).toBe("verify-loop");
    expect(mod.agents).toEqual(["claude-code"]);
    expect(mod.hooksPatch).toEqual({ hooks: { Stop: [{ id: "verify" }] } });
    expect(mod.docsSection).toContain("Verify Loop");
    expect(mod.files).toContain(join(".claude", "hooks", "verify.sh"));
  });
});

describe("moduleToActions", () => {
  it("produces copy, merge-json, and merge-markdown actions", async () => {
    await writeFixture();
    const mod = await loadModule(dir);
    const actions = await moduleToActions(mod);
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: "write-file",
        path: join(".claude", "hooks", "verify.sh"),
        mode: "overwrite",
      }),
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: "merge-json",
        path: ".claude/settings.json",
      }),
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: "merge-markdown",
        path: "AGENTS.md",
        marker: "airdy:workflow:verify-loop",
      }),
    );
  });
});

describe("builtinSuperpowersActions", () => {
  it("emits only an AGENTS.md docs section", () => {
    const actions = builtinSuperpowersActions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "merge-markdown",
      path: "AGENTS.md",
      marker: "airdy:workflow:superpowers",
    });
  });
});
