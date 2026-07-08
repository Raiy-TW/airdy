import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { multiselect } from "@clack/prompts";
import { main } from "../../src/main.js";
import { repairAnswers } from "../../src/state/agentsetup.js";
import { loadCurated } from "../../src/marketplace/curated.js";
import { refreshCurated } from "../../src/marketplace/refresh.js";
import type { AgentSetupState, CuratedEntry } from "../../src/types.js";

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

// A deliberately POPULATED curated catalog: proves the adjust path never
// touches it (never calls loadCurated/refreshCurated, never pre-checks a
// curated entry) even when a live catalog is available. If adjust regressed
// to loading curated, loadCurated below would fire and the initialValues
// assertion would see `curated:` entries.
const CURATED_SAMPLE: CuratedEntry[] = [
  {
    name: "frontend-design",
    description: "UI",
    source: { repo: "anthropics/skills", subdir: "skills/frontend-design" },
    projectTypes: ["web", "minimal"],
  },
];
vi.mock("../../src/marketplace/curated.js", () => ({
  loadCurated: vi.fn(() => CURATED_SAMPLE),
}));
vi.mock("../../src/marketplace/refresh.js", () => ({
  refreshCurated: vi.fn(async (snapshot: CuratedEntry[]) => snapshot),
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
      installedSkills: [],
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

  it("rebuilds extraSkills from installedSkills for reinstall", () => {
    const state: AgentSetupState = {
      version: 1,
      agents: ["claude-code"],
      launchAgent: "claude-code",
      projectType: "backend",
      workflows: ["none"],
      skillPackages: [],
      linkMode: "link",
      ownedPaths: [],
      installedSkills: [{ name: "frontend-design", source: "anthropics/skills" }],
    };
    expect(repairAnswers(state).extraSkills).toEqual([
      { source: "git", repo: "anthropics/skills", name: "frontend-design" },
    ]);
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
    installedSkills: [],
  };

  it("routes interactive + valid state into adjust mode and early-exits on no changes", async () => {
    await writeFile(
      join(root, "agentsetup.json"),
      JSON.stringify(state, null, 2) + "\n",
    );
    const before = await readFile(join(root, "agentsetup.json"), "utf8");
    // adjust-wizard prompt order: agents, projectType, workflows,
    // skills-multiselect, linkMode, launch-confirm (single agent) — every
    // answer identical to state, launch declined.
    mocks.queue.push(
      ["claude-code"],
      "minimal",
      ["superpowers"],
      [],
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

  it("never loads curated suggestions nor pre-checks them in adjust mode", async () => {
    await writeFile(
      join(root, "agentsetup.json"),
      JSON.stringify(state, null, 2) + "\n",
    );
    mocks.queue.push(
      ["claude-code"],
      "minimal",
      ["superpowers"],
      [],
      "link",
      false,
    );
    const code = await main([], root, { home, isTTY: true });
    expect(code).toBe(0);
    // invariant (Task 15/16): adjust/--yes must not touch curated.json or the
    // network — even though a populated catalog is mocked as available.
    expect(loadCurated).not.toHaveBeenCalled();
    expect(refreshCurated).not.toHaveBeenCalled();
    // skills multiselect is the 3rd multiselect (agents, workflows, skills):
    // it must offer/pre-check NO curated entry — pre-checking one would slip an
    // unrequested exec-install past the "Planned changes" review if accepted.
    const skillsCall = vi.mocked(multiselect).mock.calls[2][0] as {
      options: { value: string }[];
      initialValues?: string[];
    };
    expect(
      (skillsCall.initialValues ?? []).some((v) => v.startsWith("curated:")),
    ).toBe(false);
    expect(skillsCall.options.some((o) => o.value.startsWith("curated:"))).toBe(
      false,
    );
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
