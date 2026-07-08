import { describe, it, expect, vi, beforeEach } from "vitest";
import { multiselect } from "@clack/prompts";
import { runAdjustWizard } from "../../src/prompts/adjust.js";
import type { AgentSetupState } from "../../src/types.js";
import type { UserConfig } from "../../src/config/user.js";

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

const state: AgentSetupState = {
  version: 1,
  agents: ["claude-code"],
  launchAgent: "claude-code",
  projectType: "backend",
  workflows: ["superpowers"],
  skillPackages: ["core"],
  linkMode: "link",
  ownedPaths: ["CLAUDE.md"],
  installedSkills: [],
};

const userConfig: UserConfig = {
  packages: { core: { description: "d", skills: [] } },
  preferences: {},
  presetSources: [],
};

beforeEach(() => {
  mocks.queue.length = 0;
  vi.clearAllMocks();
});

const deps = { search: async () => [] };

describe("runAdjustWizard", () => {
  it("prefills from state, skips git, and returns the adjusted answers", async () => {
    // prompt order: agents, projectType, workflows, skills-multiselect,
    // [search/git-url follow-ups only if their sentinels are chosen],
    // linkMode, launch-confirm (single agent)
    mocks.queue.push(["claude-code"], "backend", ["none"], [], "copy", false);
    const answers = await runAdjustWizard(userConfig, state, deps);
    expect(answers).not.toBeNull();
    expect(answers!.git).toEqual({ kind: "skip" });
    expect(answers!.workflows).toEqual(["none"]);
    expect(answers!.linkMode).toBe("copy");
    expect(answers!.autoLaunch).toBe(false);
    expect(answers!.launchAgent).toBe("claude-code");
    // prefill assertions: agents and skills menus start at state values
    const calls = vi.mocked(multiselect).mock.calls;
    expect(calls[0][0]).toMatchObject({ initialValues: ["claude-code"] });
    expect(calls[2][0]).toMatchObject({ initialValues: ["pkg:core"] });
  });

  it("returns null when a prompt is cancelled", async () => {
    mocks.queue.push(mocks.CANCEL);
    expect(await runAdjustWizard(userConfig, state, deps)).toBeNull();
  });

  it("drops a deselected installed skill from extraSkills", async () => {
    const stateWithInstalled: AgentSetupState = {
      ...state,
      installedSkills: [{ name: "frontend-design", source: "anthropics/skills" }],
    };
    // skills-multiselect selection is empty: both the installed skill AND the
    // "core" package are deselected this run.
    mocks.queue.push(["claude-code"], "backend", ["none"], [], "copy", false);
    const answers = await runAdjustWizard(userConfig, stateWithInstalled, deps);
    expect(answers).not.toBeNull();
    expect(answers!.extraSkills.map((r) => r.name)).not.toContain(
      "frontend-design",
    );
    // the installed-skill option is pre-checked alongside the package
    const calls = vi.mocked(multiselect).mock.calls;
    expect(calls[2][0]).toMatchObject({
      initialValues: ["installed:frontend-design", "pkg:core"],
    });
  });

  it("keeps a still-checked installed skill as a git ref in extraSkills", async () => {
    const stateWithInstalled: AgentSetupState = {
      ...state,
      installedSkills: [{ name: "frontend-design", source: "anthropics/skills" }],
    };
    // keep both pre-checked options selected
    mocks.queue.push(
      ["claude-code"],
      "backend",
      ["none"],
      ["installed:frontend-design", "pkg:core"],
      "copy",
      false,
    );
    const answers = await runAdjustWizard(userConfig, stateWithInstalled, deps);
    expect(answers).not.toBeNull();
    expect(answers!.extraSkills).toContainEqual({
      source: "git",
      repo: "anthropics/skills",
      name: "frontend-design",
    });
  });
});
