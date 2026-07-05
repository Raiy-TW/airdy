import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectContext, checkPreflight } from "../../src/context.js";
import type { Answers, ProjectContext } from "../../src/types.js";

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
      cli: { git: false, claude: true, codex: true, gh: true },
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
      cli: { git: true, claude: false, codex: true, gh: true },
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
