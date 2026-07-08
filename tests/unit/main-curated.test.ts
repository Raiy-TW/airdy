import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Regression guard for moving loadCurated() into the fresh-wizard branch only:
// force it to hard-throw (as a missing/corrupt data/curated.json would) and
// prove the --yes path still completes without ever calling it. If loadCurated
// were back above the branch dispatch, main() would throw here instead of 0.
vi.mock("../../src/marketplace/curated.js", () => ({
  loadCurated: vi.fn(() => {
    throw new Error("data/curated.json is missing or corrupt");
  }),
}));

import { main } from "../../src/main.js";
import { loadCurated } from "../../src/marketplace/curated.js";

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-curated-"));
  home = await mkdtemp(join(tmpdir(), "airdy-curated-home-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("loadCurated is off the non-wizard paths", () => {
  it("completes a --yes run even when curated.json is unreadable", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["codex"],
        projectType: "minimal",
        git: { kind: "skip" },
      }),
    );
    const code = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code).toBe(0);
    expect(loadCurated).not.toHaveBeenCalled();
  });
});
