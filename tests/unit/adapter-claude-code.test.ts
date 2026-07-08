import { describe, it, expect } from "vitest";
import { claudeCodeAdapter } from "../../src/adapters/claude-code.js";
import { getAdapter } from "../../src/adapters/index.js";
import type { AgentSetupState, Answers, ProjectContext } from "../../src/types.js";

function baseAnswers(over: Partial<Answers> = {}): Answers {
  return {
    agents: ["claude-code"],
    launchAgent: "claude-code",
    projectType: "minimal",
    workflows: ["none"],
    skillPackages: [],
    extraSkills: [],
    git: { kind: "skip" },
    linkMode: "link",
    ...over,
  };
}
const ctx = {} as ProjectContext;

describe("claudeCodeAdapter", () => {
  it("always writes a CLAUDE.md pointer as create-mode", () => {
    const actions = claudeCodeAdapter.contribute(baseAnswers(), ctx);
    const claudeMd = actions.find(
      (a) => a.type === "write-file" && a.path === "CLAUDE.md",
    );
    expect(claudeMd).toBeDefined();
    expect(claudeMd).toMatchObject({ mode: "create" });
    expect((claudeMd as { contents: string }).contents).toContain("AGENTS.md");
  });

  it("emits a .claude/skills symlink in link mode when skills are selected", () => {
    const actions = claudeCodeAdapter.contribute(
      baseAnswers({ skillPackages: ["core"] }),
      ctx,
    );
    expect(actions).toContainEqual({
      type: "symlink",
      path: ".claude/skills",
      target: "../.agents/skills",
    });
  });

  it("emits a copy-dir in copy mode", () => {
    const actions = claudeCodeAdapter.contribute(
      baseAnswers({ skillPackages: ["core"], linkMode: "copy" }),
      ctx,
    );
    expect(actions).toContainEqual({
      type: "copy-dir",
      from: ".agents/skills",
      to: ".claude/skills",
    });
  });

  it("emits no skills link when no skills are selected", () => {
    const actions = claudeCodeAdapter.contribute(baseAnswers(), ctx);
    expect(
      actions.some((a) => a.type === "symlink" || a.type === "copy-dir"),
    ).toBe(false);
  });

  it("registry resolves the adapter by id", () => {
    expect(getAdapter("claude-code").id).toBe("claude-code");
  });
});

function baseState(over: Partial<AgentSetupState> = {}): AgentSetupState {
  return {
    version: 1,
    agents: ["claude-code"],
    launchAgent: "claude-code",
    projectType: "minimal",
    workflows: ["none"],
    skillPackages: [],
    linkMode: "link",
    ownedPaths: [],
    installedSkills: [],
    ...over,
  };
}

describe("claudeCodeAdapter.retract", () => {
  it("removes the CLAUDE.md pointer guarded by its exact contents", () => {
    const actions = claudeCodeAdapter.retract(baseState(), ctx);
    const claudeMd = actions.find(
      (a) => a.type === "remove-file" && a.path === "CLAUDE.md",
    );
    expect(claudeMd).toBeDefined();
    expect((claudeMd as { expected: string }).expected).toContain("AGENTS.md");
  });

  it("removes .claude/skills only when airdy owns it", () => {
    const without = claudeCodeAdapter.retract(baseState(), ctx);
    expect(without.some((a) => a.type === "remove-dir")).toBe(false);
    const withSkills = claudeCodeAdapter.retract(
      baseState({ ownedPaths: [".claude/skills"] }),
      ctx,
    );
    expect(withSkills).toContainEqual({
      type: "remove-dir",
      path: ".claude/skills",
      compareTo: ".agents/skills",
    });
  });
});
