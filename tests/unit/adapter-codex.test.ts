import { describe, it, expect } from "vitest";
import { codexAdapter } from "../../src/adapters/codex.js";
import { getAdapter } from "../../src/adapters/index.js";
import type { AgentSetupState, Answers, ProjectContext } from "../../src/types.js";

const answers = {
  agents: ["codex"],
  launchAgent: "codex",
  projectType: "minimal",
  workflows: ["none"],
  skillPackages: [],
  extraSkills: [],
  git: { kind: "skip" },
  linkMode: "link",
} as Answers;

describe("codexAdapter", () => {
  it("contributes no extra files by default (AGENTS.md is native)", () => {
    expect(codexAdapter.contribute(answers, {} as ProjectContext)).toEqual([]);
  });

  it("launches with the codex command", () => {
    expect(codexAdapter.launchCommand({} as ProjectContext)).toEqual({
      cmd: "codex",
      args: [],
    });
  });

  it("carries a trust note", () => {
    expect(codexAdapter.trustNote).toMatch(/trust/i);
  });

  it("is resolvable from the registry", () => {
    expect(getAdapter("codex").id).toBe("codex");
  });
});

describe("codexAdapter.retract", () => {
  const state: AgentSetupState = {
    version: 1,
    agents: ["codex"],
    launchAgent: "codex",
    projectType: "minimal",
    workflows: ["none"],
    skillPackages: [],
    linkMode: "link",
    ownedPaths: [".codex/config.toml", "AGENTS.md"],
    installedSkills: [],
  };

  it("removes only owned paths under .codex/", () => {
    expect(codexAdapter.retract(state, {} as ProjectContext)).toEqual([
      { type: "remove-file", path: ".codex/config.toml" },
    ]);
  });

  it("returns nothing when no .codex paths are owned", () => {
    expect(
      codexAdapter.retract({ ...state, ownedPaths: [] }, {} as ProjectContext),
    ).toEqual([]);
  });
});
