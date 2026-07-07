import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { main } from "../../src/main.js";
import { repairAnswers } from "../../src/state/agentsetup.js";
import type { AgentSetupState } from "../../src/types.js";

// Queue-driven clack mock (same pattern as tests/unit/adjust-wizard.test.ts):
// only the interactive-adjust tests push answers; the --yes and corrupt-state
// tests never reach a prompt.
const mocks = vi.hoisted(() => {
  const queue: unknown[] = [];
  const CANCEL = Symbol("cancel");
  const next = () => Promise.resolve(queue.shift());
  return { queue, CANCEL, next };
});

vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: (v: unknown) => v === mocks.CANCEL,
  select: vi.fn(mocks.next),
  multiselect: vi.fn(mocks.next),
  confirm: vi.fn(mocks.next),
  text: vi.fn(mocks.next),
}));

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-dispatch-"));
  home = await mkdtemp(join(tmpdir(), "airdy-dispatch-home-"));
  mocks.queue.length = 0;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("repairAnswers", () => {
  it("maps state to full answers with git skipped and no extra skills", () => {
    const state: AgentSetupState = {
      version: 1,
      agents: ["claude-code"],
      launchAgent: "claude-code",
      projectType: "backend",
      workflows: ["superpowers"],
      skillPackages: ["core"],
      linkMode: "copy",
      ownedPaths: ["CLAUDE.md"],
    };
    expect(repairAnswers(state)).toEqual({
      agents: ["claude-code"],
      launchAgent: "claude-code",
      projectType: "backend",
      workflows: ["superpowers"],
      skillPackages: ["core"],
      extraSkills: [],
      git: { kind: "skip" },
      linkMode: "copy",
      autoLaunch: false,
    });
  });
});

describe("main dispatch", () => {
  it("errors out on a corrupt agentsetup.json instead of opening a wizard or brownfield", async () => {
    await writeFile(join(root, "agentsetup.json"), "{ not valid json");
    const code = await main([], root, { home, isTTY: true });
    expect(code).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("agentsetup.json"),
    );
  });

  it("errors out on a corrupt state under --yes repair too", async () => {
    await writeFile(join(root, "agentsetup.json"), "{ not valid json");
    const code = await main(["--yes"], root, { home });
    expect(code).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("agentsetup.json"),
    );
  });

  it("--yes without --config repairs from the recorded state", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["claude-code"],
        projectType: "minimal",
        workflows: ["superpowers"],
        git: { kind: "skip" },
      }),
    );
    expect(await main(["--yes", "--config", "answers.json"], root, { home })).toBe(0);
    // damage an owned file, then repair without --config
    await rm(join(root, "CLAUDE.md"));
    const code = await main(["--yes"], root, { home });
    expect(code).toBe(0);
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toContain("AGENTS.md");
  });

  it("--yes without --config and without state still errors", async () => {
    expect(await main(["--yes"], root, { home })).toBe(1);
    expect(console.error).toHaveBeenCalledWith("--yes requires --config <file>");
  });
});

describe("main dispatch: interactive adjust", () => {
  const state: AgentSetupState = {
    version: 1,
    agents: ["claude-code"],
    launchAgent: "claude-code",
    projectType: "minimal",
    workflows: ["superpowers"],
    skillPackages: [],
    linkMode: "link",
    ownedPaths: [],
  };

  it("routes interactive + valid state into adjust mode and early-exits on no changes", async () => {
    await writeFile(
      join(root, "agentsetup.json"),
      JSON.stringify(state, null, 2) + "\n",
    );
    const before = await readFile(join(root, "agentsetup.json"), "utf8");
    // adjust-wizard prompt order: agents, projectType, workflows,
    // skillPackages, extraUrls, linkMode, launch-confirm (single agent) —
    // every answer identical to state, launch declined.
    mocks.queue.push(
      ["claude-code"],
      "minimal",
      ["superpowers"],
      [],
      "",
      "link",
      false,
    );
    const code = await main([], root, { home, isTTY: true });
    expect(code).toBe(0);
    // adjust-mode discriminator: only executeAdjust prints this
    expect(console.log).toHaveBeenCalledWith("No configuration changes.");
    // early exit writes nothing: state byte-identical, no wizard-plan files
    expect(await readFile(join(root, "agentsetup.json"), "utf8")).toBe(before);
    await expect(readFile(join(root, "AGENTS.md"), "utf8")).rejects.toThrow();
  });

  it("applies a workflow deselection end-to-end and gates the launch", async () => {
    // real setup run first, so the removal has actual files + state to work on
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["claude-code"],
        projectType: "minimal",
        workflows: ["superpowers"],
        git: { kind: "skip" },
      }),
    );
    expect(await main(["--yes", "--config", "answers.json"], root, { home })).toBe(0);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain(
      "airdy:workflow:superpowers",
    );

    // adjust: deselect superpowers, decline auto-launch, confirm the plan
    mocks.queue.push(
      ["claude-code"],
      "minimal",
      ["none"],
      [],
      "",
      "link",
      false, // launch-confirm: print only
      true, // confirmPlan: apply
    );
    const spawnCalls: unknown[] = [];
    const code = await main([], root, {
      home,
      isTTY: true,
      spawn: (...a) => {
        spawnCalls.push(a);
        return new EventEmitter();
      },
    });
    expect(code).toBe(0);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).not.toContain(
      "airdy:workflow:superpowers",
    );
    const persisted = JSON.parse(
      await readFile(join(root, "agentsetup.json"), "utf8"),
    ) as AgentSetupState;
    expect(persisted.workflows).toEqual(["none"]);
    // autoLaunch declined → print-only, never spawn
    expect(spawnCalls).toHaveLength(0);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("To start claude-code"),
    );
  });
});
