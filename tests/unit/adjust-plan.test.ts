import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAdjustPlan, stateChanged } from "../../src/plan/adjust.js";
import { loadModule } from "../../src/workflows/module.js";
import type {
  AgentSetupState,
  Answers,
  ProjectContext,
  SkillsPackage,
} from "../../src/types.js";
import type { WorkflowModule } from "../../src/workflows/module.js";

const ctx = {} as ProjectContext;
const packages: Record<string, SkillsPackage> = {
  demo: {
    description: "d",
    skills: [{ source: "local", path: "/src-skills/demo" }],
  },
};

function state(over: Partial<AgentSetupState> = {}): AgentSetupState {
  return {
    version: 1,
    agents: ["claude-code"],
    launchAgent: "claude-code",
    projectType: "minimal",
    workflows: ["superpowers"],
    skillPackages: [],
    linkMode: "link",
    ownedPaths: [],
    installedSkills: [],
    ...over,
  };
}

function answersFrom(s: AgentSetupState, over: Partial<Answers> = {}): Answers {
  return {
    agents: s.agents,
    launchAgent: s.launchAgent,
    projectType: s.projectType,
    workflows: s.workflows,
    skillPackages: s.skillPackages,
    extraSkills: [],
    git: { kind: "skip" },
    linkMode: s.linkMode,
    autoLaunch: false,
    ...over,
  };
}

function deps(modules: Record<string, WorkflowModule> = {}) {
  return { packages, modules };
}

describe("stateChanged", () => {
  it("is false for identical persisted fields and true for projectType/launchAgent changes", () => {
    const s = state();
    expect(stateChanged(s, answersFrom(s))).toBe(false);
    expect(stateChanged(s, answersFrom(s, { projectType: "web" }))).toBe(true);
    expect(stateChanged(s, answersFrom(s, { launchAgent: null }))).toBe(true);
  });
});

describe("buildAdjustPlan", () => {
  it("returns an empty plan when nothing changed", async () => {
    const s = state();
    expect(await buildAdjustPlan(s, answersFrom(s), ctx, deps())).toEqual([]);
  });

  it("maps a deselected builtin workflow to its remove-marker", async () => {
    const s = state();
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, { workflows: ["none"] }),
      ctx,
      deps(),
    );
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({
      type: "remove-marker",
      path: "AGENTS.md",
      marker: "airdy:workflow:superpowers",
    });
  });

  it("maps a deselected module workflow via its definition, and warns when it is unavailable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-adjmod-"));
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
    await mkdir(join(dir, "files"), { recursive: true });
    const mod = await loadModule(dir);
    const s = state({ workflows: ["verify-loop"] });
    const answers = answersFrom(s, { workflows: ["none"] });

    const plan = await buildAdjustPlan(s, answers, ctx, deps({ "verify-loop": mod }));
    expect(plan).toContainEqual({
      type: "remove-json",
      path: ".claude/settings.json",
      patch: { hooks: { Stop: [{ id: "verify" }] } },
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const planNoMod = await buildAdjustPlan(s, answers, ctx, deps());
    expect(planNoMod).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("verify-loop"));
    warnSpy.mockRestore();
    await rm(dir, { recursive: true, force: true });
  });

  it("adds a newly selected skill package and the .claude/skills link", async () => {
    const s = state();
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, { skillPackages: ["demo"] }),
      ctx,
      deps(),
    );
    expect(plan).toContainEqual({
      type: "copy-dir",
      from: "/src-skills/demo",
      to: join(".agents", "skills", "demo"),
    });
    expect(plan).toContainEqual({
      type: "symlink",
      path: ".claude/skills",
      target: "../.agents/skills",
    });
  });

  it("maps a deselected skill package to remove-dir with the source as reference", async () => {
    const s = state({ skillPackages: ["demo"] });
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, { skillPackages: [] }),
      ctx,
      deps(),
    );
    expect(plan).toEqual([
      {
        type: "remove-dir",
        path: join(".agents", "skills", "demo"),
        compareTo: "/src-skills/demo",
      },
    ]);
  });

  it("maps a linkMode change to a single migrate-link", async () => {
    const s = state();
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, { linkMode: "copy" }),
      ctx,
      deps(),
    );
    expect(plan).toEqual([
      {
        type: "migrate-link",
        path: ".claude/skills",
        source: ".agents/skills",
        target: "../.agents/skills",
        toMode: "copy",
      },
    ]);
  });

  it("agent deselection retracts even though additions are gated off .claude", async () => {
    const s = state({
      agents: ["claude-code", "codex"],
      ownedPaths: [".claude/skills"],
    });
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, {
        agents: ["codex"],
        launchAgent: "codex",
        skillPackages: ["demo"], // addition whose .claude link must be gated off
      }),
      ctx,
      deps(),
    );
    // retract actions present (bypass the gate)
    expect(plan).toContainEqual(
      expect.objectContaining({ type: "remove-file", path: "CLAUDE.md" }),
    );
    expect(plan).toContainEqual(
      expect.objectContaining({ type: "remove-dir", path: ".claude/skills" }),
    );
    // contribute-direction .claude additions are gated off
    expect(
      plan.some((a) => a.type === "symlink" && a.path === ".claude/skills"),
    ).toBe(false);
  });

  it("produces no actions for a projectType-only change", async () => {
    const s = state();
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, { projectType: "web" }),
      ctx,
      deps(),
    );
    expect(plan).toEqual([]);
  });

  it("removes an installed skill that is no longer selected", async () => {
    const s = state({
      ownedPaths: [".agents/skills/frontend-design"],
      installedSkills: [{ name: "frontend-design", source: "anthropics/skills" }],
    });
    const plan = await buildAdjustPlan(s, answersFrom(s), ctx, deps());
    expect(plan).toContainEqual(
      expect.objectContaining({ type: "remove-dir", path: ".agents/skills/frontend-design" }),
    );
  });

  it("installs a newly selected curated skill", async () => {
    const s = state();
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, {
        extraSkills: [
          { source: "git", repo: "anthropics/skills", subdir: "skills/frontend-design", name: "frontend-design" },
        ],
      }),
      ctx,
      deps(),
    );
    expect(plan).toContainEqual(
      expect.objectContaining({ type: "exec-install", name: "frontend-design", sourceArg: "anthropics/skills" }),
    );
  });

  it("preserves an installed skill that is still selected (no duplicate install, no removal)", async () => {
    const s = state({
      ownedPaths: [".agents/skills/frontend-design"],
      installedSkills: [{ name: "frontend-design", source: "anthropics/skills" }],
    });
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, {
        extraSkills: [{ source: "git", repo: "anthropics/skills", name: "frontend-design" }],
      }),
      ctx,
      deps(),
    );
    expect(plan).toEqual([]);
  });

  it("a linkMode-only adjust that keeps its installed skills proposes no exec-install", async () => {
    const s = state({
      linkMode: "link",
      ownedPaths: [".agents/skills/frontend-design"],
      installedSkills: [{ name: "frontend-design", source: "anthropics/skills" }],
    });
    const plan = await buildAdjustPlan(
      s,
      answersFrom(s, {
        linkMode: "copy",
        // the wizard round-trips a still-checked installed skill back as a git ref
        extraSkills: [{ source: "git", repo: "anthropics/skills", name: "frontend-design" }],
      }),
      ctx,
      deps(),
    );
    expect(plan.some((a) => a.type === "exec-install")).toBe(false);
    expect(plan).toContainEqual(
      expect.objectContaining({ type: "migrate-link", toMode: "copy" }),
    );
  });
});
