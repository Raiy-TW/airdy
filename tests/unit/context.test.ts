import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectContext, checkPreflight, execInstallPreflight } from "../../src/context.js";
import type { Answers, ProjectContext, WriteAction } from "../../src/types.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "airdy-ctx-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("detectContext", () => {
  it("reports an empty non-repo directory", async () => {
    const ctx = await detectContext(dir);
    expect(ctx.isEmpty).toBe(true);
    expect(ctx.isGitRepo).toBe(false);
    expect(ctx.hasClaudeMd).toBe(false);
  });

  it("detects existing files and git repo", async () => {
    await mkdir(join(dir, ".git"));
    await writeFile(join(dir, "CLAUDE.md"), "x");
    await mkdir(join(dir, ".claude"));
    const ctx = await detectContext(dir);
    expect(ctx.isEmpty).toBe(false);
    expect(ctx.isGitRepo).toBe(true);
    expect(ctx.hasClaudeMd).toBe(true);
    expect(ctx.hasClaudeDir).toBe(true);
  });
});

describe("checkPreflight", () => {
  it("warns when a git action needs git but git is absent", () => {
    const ctx = {
      cli: { git: false, claude: true, codex: true, gh: true, npx: true },
    } as ProjectContext;
    const answers = {
      git: { kind: "init", branch: "main" },
      agents: ["codex"],
      launchAgent: "codex",
    } as Answers;
    const warns = checkPreflight(answers, ctx);
    expect(warns.join(" ")).toMatch(/git/i);
  });

  it("warns when the launch agent CLI is missing", () => {
    const ctx = {
      cli: { git: true, claude: false, codex: true, gh: true, npx: true },
    } as ProjectContext;
    const answers = {
      git: { kind: "skip" },
      agents: ["claude-code"],
      launchAgent: "claude-code",
    } as Answers;
    const warns = checkPreflight(answers, ctx);
    expect(warns.join(" ")).toMatch(/claude/i);
  });
});

describe("execInstallPreflight", () => {
  const base = (npx: boolean): ProjectContext => ({
    cwd: "/x", isEmpty: true, isGitRepo: false, hasAgentsMd: false,
    hasClaudeMd: false, hasClaudeDir: false, hasAgentSetup: false,
    cli: { git: true, claude: true, codex: true, gh: true, npx },
  });
  const plan: WriteAction[] = [
    { type: "exec-install", name: "a", sourceArg: "x/y", dest: ".agents/skills/a" },
  ];

  it("warns when the plan installs skills but npx is missing", () => {
    const warn = execInstallPreflight(plan, base(false))[0];
    expect(warn).toMatch(/npx/);
    // the warning must describe the real failure mode: exec-install throws
    // (report.failures), it is not a benign skip.
    expect(warn).toMatch(/fail/);
    expect(warn).not.toMatch(/skipped/);
  });
  it("stays silent when npx is present", () => {
    expect(execInstallPreflight(plan, base(true))).toEqual([]);
  });
  it("stays silent when no exec-install is planned", () => {
    expect(execInstallPreflight([], base(false))).toEqual([]);
  });
});
