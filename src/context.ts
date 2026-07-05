import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Answers, ProjectContext } from "./types.js";

const pExecFile = promisify(execFile);

export async function commandExists(name: string): Promise<boolean> {
  const finder = process.platform === "win32" ? "where" : "which";
  try {
    await pExecFile(finder, [name]);
    return true;
  } catch {
    return false;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function detectContext(cwd: string): Promise<ProjectContext> {
  let entries: string[] = [];
  try {
    entries = await readdir(cwd);
  } catch {
    entries = [];
  }
  const visible = entries.filter((e) => e !== ".git");
  const [git, claude, codex, gh] = await Promise.all([
    commandExists("git"),
    commandExists("claude"),
    commandExists("codex"),
    commandExists("gh"),
  ]);
  return {
    cwd,
    isEmpty: visible.length === 0,
    isGitRepo: await exists(join(cwd, ".git")),
    hasAgentsMd: await exists(join(cwd, "AGENTS.md")),
    hasClaudeMd: await exists(join(cwd, "CLAUDE.md")),
    hasClaudeDir: await exists(join(cwd, ".claude")),
    hasAgentSetup: await exists(join(cwd, "agentsetup.json")),
    cli: { git, claude, codex, gh },
  };
}

export function checkPreflight(
  answers: Answers,
  ctx: ProjectContext,
): string[] {
  const warnings: string[] = [];
  const needsGit =
    answers.git.kind === "init" ||
    answers.git.kind === "clone" ||
    answers.git.kind === "gh-create";
  if (needsGit && !ctx.cli.git) {
    warnings.push(
      "git is not installed — the git step will be skipped. Install: https://git-scm.com",
    );
  }
  if (answers.git.kind === "gh-create" && !ctx.cli.gh) {
    warnings.push(
      "gh (GitHub CLI) is not installed — cannot create a remote repo. Install: https://cli.github.com",
    );
  }
  if (answers.launchAgent === "claude-code" && !ctx.cli.claude) {
    warnings.push(
      "claude CLI not found — files will be written but the agent will not auto-launch.",
    );
  }
  if (answers.launchAgent === "codex" && !ctx.cli.codex) {
    warnings.push(
      "codex CLI not found — files will be written but the agent will not auto-launch.",
    );
  }
  return warnings;
}
