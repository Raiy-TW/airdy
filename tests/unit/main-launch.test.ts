import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectContext } from "../../src/types.js";

// Drive main() interactively by mocking the wizard (answers source) and the
// context detector (CLI availability). Everything else — config, state, plan
// builder, executor — runs for real against a temp project + temp home.

function fakeContext(
  over: Partial<ProjectContext["cli"]> = {},
): ProjectContext {
  return {
    cwd: "",
    isEmpty: true,
    isGitRepo: false,
    hasAgentsMd: false,
    hasClaudeMd: false,
    hasClaudeDir: false,
    hasAgentSetup: false,
    cli: { git: false, claude: false, codex: true, gh: false, npx: false, ...over },
  };
}

vi.mock("../../src/context.js", () => ({
  detectContext: vi.fn(async () => fakeContext()),
  checkPreflight: vi.fn(() => []),
  execInstallPreflight: vi.fn(() => []),
  commandExists: vi.fn(async () => false),
}));

// main() now eagerly refreshes curated suggestions (real network fetch) before
// calling runWizard, even though runWizard itself is mocked below — stub the
// refresh so these tests stay hermetic (no live skillsmp.com fetch).
vi.mock("../../src/marketplace/refresh.js", () => ({
  refreshCurated: vi.fn(async (snapshot: unknown) => snapshot),
}));

vi.mock("../../src/prompts/wizard.js", () => ({
  runWizard: vi.fn(async () => ({
    agents: ["codex"],
    launchAgent: "codex",
    projectType: "minimal",
    workflows: ["none"],
    skillPackages: [],
    extraSkills: [],
    git: { kind: "skip" },
    linkMode: "link",
    autoLaunch: true,
  })),
  confirmPlan: vi.fn(async () => true),
}));

import { main } from "../../src/main.js";
import { detectContext } from "../../src/context.js";
import { runWizard } from "../../src/prompts/wizard.js";
import type { Answers } from "../../src/types.js";

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-launch-"));
  home = await mkdtemp(join(tmpdir(), "airdy-launch-home-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  vi.clearAllMocks();
});

describe("main interactive launch", () => {
  it("awaits the launched agent and returns the child's exit code", async () => {
    const child = new EventEmitter();
    const spawnCalls: unknown[] = [];
    const p = main([], root, {
      isTTY: true,
      home,
      spawn: (cmd, args, opts) => {
        spawnCalls.push([cmd, args, opts]);
        return child;
      },
    });
    await vi.waitFor(() => {
      if (spawnCalls.length === 0) throw new Error("spawn not called yet");
    });
    child.emit("exit", 7);
    expect(await p).toBe(7);
    expect(spawnCalls).toHaveLength(1);
  });

  it("does not spawn and returns 0 when the launch CLI is missing", async () => {
    vi.mocked(detectContext).mockResolvedValueOnce(
      fakeContext({ codex: false }),
    );
    const spawnCalls: unknown[] = [];
    const code = await main([], root, {
      isTTY: true,
      home,
      spawn: (...a) => {
        spawnCalls.push(a);
        return new EventEmitter();
      },
    });
    expect(spawnCalls).toHaveLength(0);
    expect(code).toBe(0);
    expect(runWizard).toHaveBeenCalled();
  });

  it("prints instead of spawning when the user chose print-only (autoLaunch=false)", async () => {
    vi.mocked(runWizard).mockResolvedValueOnce({
      agents: ["codex"],
      launchAgent: "codex",
      projectType: "minimal",
      workflows: ["none"],
      skillPackages: [],
      extraSkills: [],
      git: { kind: "skip" },
      linkMode: "link",
      autoLaunch: false,
    } as Answers);
    const spawnCalls: unknown[] = [];
    const code = await main([], root, {
      isTTY: true,
      home,
      spawn: (...a) => {
        spawnCalls.push(a);
        return new EventEmitter();
      },
    });
    expect(spawnCalls).toHaveLength(0);
    expect(code).toBe(0);
  });
});
