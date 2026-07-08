import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile, lstat, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirm, select } from "@clack/prompts";
import { executeAdjust } from "../../src/main.js";
import { executePlan } from "../../src/plan/executor.js";
import { builtinSuperpowersActions } from "../../src/workflows/module.js";
import type {
  AgentSetupState,
  Answers,
  ProjectContext,
  SkillsPackage,
} from "../../src/types.js";

// Only the interactive tests (abort, and the installed-skill removal below)
// drive a prompt; everything else runs non-interactive and never touches
// these mocks.
vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: () => false,
  select: vi.fn(),
  multiselect: vi.fn(),
  confirm: vi.fn(),
  text: vi.fn(),
}));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-adjexec-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const ctx = {} as ProjectContext;
const packages: Record<string, SkillsPackage> = {};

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

const opts = { interactive: false, dryRun: false };

describe("executeAdjust", () => {
  it("exits without writing anything when nothing changed", async () => {
    const s = state();
    const outcome = await executeAdjust(s, answersFrom(s), ctx, root, { packages, modules: {} }, opts);
    expect(outcome).toEqual({ code: 0, launch: false });
    expect(console.log).toHaveBeenCalledWith("No configuration changes.");
    await expect(lstat(join(root, "agentsetup.json"))).rejects.toThrow();
  });

  it("dry-run prints the plan and writes nothing", async () => {
    await executePlan(builtinSuperpowersActions(), root); // AGENTS.md with marker
    const before = await readFile(join(root, "AGENTS.md"), "utf8");
    const s = state();
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { workflows: ["none"] }),
      ctx,
      root,
      { packages, modules: {} },
      { interactive: false, dryRun: true },
    );
    expect(outcome).toEqual({ code: 0, launch: false });
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(before);
    await expect(lstat(join(root, "agentsetup.json"))).rejects.toThrow();
  });

  it("applies a workflow removal and writes the state exactly once", async () => {
    await executePlan(builtinSuperpowersActions(), root);
    const s = state();
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { workflows: ["none"] }),
      ctx,
      root,
      { packages, modules: {} },
      opts,
    );
    expect(outcome).toEqual({ code: 0, launch: true });
    const agentsMd = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agentsMd).not.toContain("airdy:workflow:superpowers");
    const persisted = JSON.parse(await readFile(join(root, "agentsetup.json"), "utf8"));
    expect(persisted.workflows).toEqual(["none"]);
  });

  it("prunes an applied removal from ownedPaths", async () => {
    await writeFile(join(root, "hook.sh"), "echo hook\n");
    const s = state({ workflows: ["none"], agents: ["claude-code", "codex"], ownedPaths: ["hook.sh", "CLAUDE.md"] });
    await writeFile(
      join(root, "CLAUDE.md"),
      `See [AGENTS.md](./AGENTS.md) for all project context, conventions, and workflows.\n\nThis file is only a pointer. Edit AGENTS.md, not this file.\n`,
    );
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { agents: ["codex"], launchAgent: "codex" }),
      ctx,
      root,
      { packages, modules: {} },
      opts,
    );
    expect(outcome.code).toBe(0);
    await expect(lstat(join(root, "CLAUDE.md"))).rejects.toThrow();
    const persisted = JSON.parse(await readFile(join(root, "agentsetup.json"), "utf8"));
    expect(persisted.ownedPaths).not.toContain("CLAUDE.md");
    expect(persisted.ownedPaths).toContain("hook.sh");
  });

  it("keeps the old linkMode in state when the migration was skipped on drift", async () => {
    // copy-mode layout with drift between .agents and .claude
    await mkdir(join(root, ".agents", "skills", "demo"), { recursive: true });
    await writeFile(join(root, ".agents", "skills", "demo", "SKILL.md"), "hi");
    await mkdir(join(root, ".claude", "skills", "demo"), { recursive: true });
    await writeFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "edited");
    const s = state({ linkMode: "copy", ownedPaths: [".claude/skills"] });
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { linkMode: "link" }),
      ctx,
      root,
      { packages, modules: {} },
      opts,
    );
    expect(outcome.code).toBe(0);
    // still a real dir: migration skipped
    expect((await lstat(join(root, ".claude/skills"))).isDirectory()).toBe(true);
    const persisted = JSON.parse(await readFile(join(root, "agentsetup.json"), "utf8"));
    expect(persisted.linkMode).toBe("copy");
  });

  it("lists failed removals, exits 1, and still writes the state once", async () => {
    await executePlan(builtinSuperpowersActions(), root);
    await chmod(join(root, "AGENTS.md"), 0o444); // remove-marker's rewrite -> EACCES
    const s = state();
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { workflows: ["none"] }),
      ctx,
      root,
      { packages, modules: {} },
      opts,
    );
    expect(outcome).toEqual({ code: 1, launch: false });
    expect(console.error).toHaveBeenCalledWith("\n1 removal step(s) failed:");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("AGENTS.md"),
    );
    // the guidance must not promise a retry (the config is already recorded)
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Re-running will not retry"),
    );
    expect(console.error).not.toHaveBeenCalledWith(
      expect.stringContaining("Re-run to continue"),
    );
    // failing removal left the section in place
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain(
      "airdy:workflow:superpowers",
    );
    // the single post-execution state write still happened
    const persisted = JSON.parse(
      await readFile(join(root, "agentsetup.json"), "utf8"),
    );
    expect(persisted.workflows).toEqual(["none"]);
  });

  it("fail-stops on a non-removal failure and exits 1", async () => {
    await writeFile(join(root, "AGENTS.md"), "# Project\n");
    await chmod(join(root, "AGENTS.md"), 0o444); // merge-markdown's write -> EACCES
    const s = state({ workflows: ["none"] });
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { workflows: ["superpowers"] }),
      ctx,
      root,
      { packages, modules: {} },
      opts,
    );
    expect(outcome).toEqual({ code: 1, launch: false });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Stopped:"),
    );
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Re-running will not retry"),
    );
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("# Project\n");
  });

  it("warns when the state write fails but still completes the run", async () => {
    await executePlan(builtinSuperpowersActions(), root);
    await writeFile(join(root, "agentsetup.json"), "{}\n");
    await chmod(join(root, "agentsetup.json"), 0o444); // state write -> EACCES
    const s = state();
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { workflows: ["none"] }),
      ctx,
      root,
      { packages, modules: {} },
      opts,
    );
    expect(outcome).toEqual({ code: 0, launch: true });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("failed to persist ownership state"),
    );
    // the removal itself was applied
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).not.toContain(
      "airdy:workflow:superpowers",
    );
    // the unwritable state file kept its old contents
    expect(await readFile(join(root, "agentsetup.json"), "utf8")).toBe("{}\n");
  });

  it("aborts without writing when the interactive confirm is declined", async () => {
    vi.mocked(confirm).mockResolvedValue(false);
    await executePlan(builtinSuperpowersActions(), root);
    const before = await readFile(join(root, "AGENTS.md"), "utf8");
    const s = state();
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { workflows: ["none"] }),
      ctx,
      root,
      { packages, modules: {} },
      { interactive: true, dryRun: false },
    );
    expect(outcome).toEqual({ code: 1, launch: false });
    expect(console.log).toHaveBeenCalledWith("Aborted.");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(before);
    await expect(lstat(join(root, "agentsetup.json"))).rejects.toThrow();
  });

  // Carry-forward regression (Task 16 review): the state write used to be the
  // 2-arg `stateAction(persistedAnswers, newOwned)`, which defaults
  // installedSkills to [] — wiping every recorded install on ANY adjust run,
  // even one that never touches skills at all.
  it("preserves installedSkills when the run does not touch skills", async () => {
    const installed = [{ name: "frontend-design", source: "anthropics/skills" }];
    const s = state({ installedSkills: installed });
    const outcome = await executeAdjust(
      s,
      answersFrom(s, { projectType: "web" }), // forces a state write with an empty plan
      ctx,
      root,
      { packages, modules: {} },
      opts,
    );
    expect(outcome).toEqual({ code: 0, launch: true });
    const persisted = JSON.parse(await readFile(join(root, "agentsetup.json"), "utf8"));
    expect(persisted.installedSkills).toEqual(installed);
  });

  it("warns up front when an adjust plan installs skills but npx is missing", async () => {
    // A newly added git skill produces an exec-install; without npx the fresh
    // wizard warns before writing (main.ts), adjust must do the same instead of
    // only surfacing a post-hoc "removal step(s) failed"-style error.
    const ctxNoNpx: ProjectContext = {
      cwd: root,
      isEmpty: false,
      isGitRepo: false,
      hasAgentsMd: false,
      hasClaudeMd: false,
      hasClaudeDir: false,
      hasAgentSetup: true,
      cli: { git: true, claude: true, codex: true, gh: true, npx: false },
    };
    const s = state({ workflows: ["none"] });
    // stub exec so no real `npx` is spawned; the preflight warning is what we assert
    const exec = vi.fn(async () => ({ code: 0, stdout: "", stderr: "" }));
    const outcome = await executeAdjust(
      s,
      answersFrom(s, {
        extraSkills: [{ source: "git", repo: "owner/repo", name: "newskill" }],
      }),
      ctxNoNpx,
      root,
      { packages, modules: {} },
      { interactive: false, dryRun: false, exec },
    );
    expect(outcome.code).toBe(0);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("npx not found"),
    );
  });

  it("removes a deselected installed skill and prunes it from installedSkills", async () => {
    await mkdir(join(root, ".agents", "skills", "frontend-design"), { recursive: true });
    await writeFile(join(root, ".agents", "skills", "frontend-design", "SKILL.md"), "hi");
    // the removal has no local source to diff against (content-match safety
    // net), so it needs-user; approve it via the interactive prompts.
    vi.mocked(confirm).mockResolvedValue(true);
    vi.mocked(select).mockResolvedValue("remove");
    const installed = [{ name: "frontend-design", source: "anthropics/skills" }];
    const s = state({
      installedSkills: installed,
      ownedPaths: [".agents/skills/frontend-design"],
    });
    const outcome = await executeAdjust(
      s,
      answersFrom(s),
      ctx,
      root,
      { packages, modules: {} },
      { interactive: true, dryRun: false },
    );
    expect(outcome.code).toBe(0);
    await expect(
      lstat(join(root, ".agents/skills/frontend-design")),
    ).rejects.toThrow();
    const persisted = JSON.parse(await readFile(join(root, "agentsetup.json"), "utf8"));
    expect(persisted.installedSkills).toEqual([]);
    expect(persisted.ownedPaths).not.toContain(".agents/skills/frontend-design");
  });
});
