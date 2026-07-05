import { basename, join } from "node:path";
import { readdir, readFile, lstat, readlink } from "node:fs/promises";
import { spawn as nodeSpawn } from "node:child_process";
import type {
  AgentId,
  Answers,
  ExecReport,
  ProjectContext,
  WriteAction,
} from "./types.js";
import { parseArgs } from "./cli/args.js";
import { getVersion } from "./version.js";
import { detectContext, checkPreflight } from "./context.js";
import {
  loadUserConfig,
  mergePackages,
  loadAnswersFromConfig,
} from "./config/user.js";
import {
  readState,
  answersFromState,
  stateAction,
} from "./state/agentsetup.js";
import { buildPlan, describePlan } from "./plan/builder.js";
import { executePlan } from "./plan/executor.js";
import {
  resolveConflict,
  resolveLinkConflict,
  previewAction,
  applyChoice,
  unifiedDiff,
} from "./plan/conflicts.js";
import { promptConflict, promptOverwritePath } from "./prompts/conflict.js";
import { preGit, postGit } from "./git/steps.js";
import { getAdapter } from "./adapters/index.js";
import { loadModule } from "./workflows/module.js";
import type { WorkflowModule } from "./workflows/module.js";
import { runWizard, confirmPlan } from "./prompts/wizard.js";

export interface SpawnedChild {
  on(event: "exit", listener: (code: number | null) => void): SpawnedChild;
  on(event: "error", listener: (err: Error) => void): SpawnedChild;
}

export type SpawnFn = (
  cmd: string,
  args: string[],
  opts: { cwd: string; stdio: "inherit" },
) => SpawnedChild;

export interface MainDeps {
  spawn?: SpawnFn;
  home?: string;
  isTTY?: boolean;
}

async function loadPresetModules(
  sources: string[],
): Promise<Record<string, WorkflowModule>> {
  const modules: Record<string, WorkflowModule> = {};
  for (const src of sources) {
    let entries: string[];
    try {
      entries = await readdir(src);
    } catch {
      continue; // preset source dir missing; skip
    }
    for (const entry of entries) {
      try {
        const mod = await loadModule(join(src, entry));
        modules[mod.name] = mod;
      } catch {
        // not a module dir (no module.json); ignore
      }
    }
  }
  return modules;
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "ENOENT"
  );
}

// Only a genuinely absent file counts as "no conflict". Any other read error
// (permission denied, a directory in the file's place) must surface, not be
// silently treated as absent — otherwise the conflict layer would let a write
// proceed against a file it could not actually read.
async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (isEnoent(err)) return null;
    throw err;
  }
}

// Only a genuinely absent destination counts as "no conflict" here too (see
// readIfExists above): any other lstat error (permission denied, etc.) must
// propagate rather than be silently treated as absent.
async function probeLink(
  abs: string,
): Promise<{ exists: boolean; currentLink: string | null }> {
  let st;
  try {
    st = await lstat(abs);
  } catch (err) {
    if (isEnoent(err)) return { exists: false, currentLink: null };
    throw err;
  }
  let currentLink: string | null = null;
  if (st.isSymbolicLink()) {
    try {
      currentLink = await readlink(abs);
    } catch {
      currentLink = null;
    }
  }
  return { exists: true, currentLink };
}

export async function resolvePlanConflicts(
  plan: WriteAction[],
  root: string,
  ownedPaths: string[],
  interactive: boolean,
): Promise<{ finalPlan: WriteAction[]; conflictSkipped: string[] }> {
  const owned = new Set(ownedPaths);
  const finalPlan: WriteAction[] = [];
  const conflictSkipped: string[] = [];
  for (const action of plan) {
    if (action.type === "write-file") {
      const existing = await readIfExists(join(root, action.path));
      if (resolveConflict(action, existing, owned) === "proceed") {
        finalPlan.push(action);
        continue;
      }
      if (!interactive) {
        // --yes default: skip existing non-airdy files, report them
        conflictSkipped.push(action.path);
        continue;
      }
      const diff = unifiedDiff(
        existing ?? "",
        previewAction(action, existing ?? ""),
        action.path,
      );
      const choice = await promptConflict(action.path, diff);
      const resolved = applyChoice(action, choice, existing ?? "");
      if (resolved) finalPlan.push(resolved);
      else conflictSkipped.push(action.path);
      continue;
    }

    if (action.type === "symlink" || action.type === "copy-dir") {
      const dest = action.type === "symlink" ? action.path : action.to;
      const desired = action.type === "symlink" ? action.target : null;
      const probe = await probeLink(join(root, dest));
      if (resolveLinkConflict(dest, desired, probe, owned) === "proceed") {
        finalPlan.push(action);
        continue;
      }
      if (!interactive) {
        conflictSkipped.push(dest);
        continue;
      }
      const overwrite = await promptOverwritePath(dest);
      if (overwrite) finalPlan.push(action);
      else conflictSkipped.push(dest);
      continue;
    }

    // merge-markdown / merge-json: additive per marker/key and idempotent
    finalPlan.push(action);
  }
  return { finalPlan, conflictSkipped };
}

// The executor's applied/skipped entries are labels; map an action back to the
// project-relative destination path it actually writes.
function actionLabel(a: WriteAction): string {
  return "path" in a ? a.path : `${a.from} -> ${a.to}`;
}

function actionDest(a: WriteAction): string {
  return a.type === "copy-dir" ? a.to : a.path;
}

// Only actions that wholly create/replace their destination confer ownership;
// merge-markdown/merge-json only merge into a path that may pre-exist as a
// user file, so an applied merge must never mark its target airdy-owned.
function isAuthoringAction(action: WriteAction): boolean {
  return (
    action.type === "write-file" ||
    action.type === "symlink" ||
    action.type === "copy-dir"
  );
}

// Union of prior ownedPaths with the destinations actually authored this run.
function nextOwnedPaths(
  prior: string[],
  finalPlan: WriteAction[],
  report: ExecReport,
): string[] {
  const applied = new Set(report.applied);
  const owned = new Set(prior);
  for (const action of finalPlan) {
    if (!isAuthoringAction(action)) continue;
    if (applied.has(actionLabel(action))) owned.add(actionDest(action));
  }
  return [...owned].sort();
}

export async function launchOrPrint(
  launchAgent: AgentId,
  ctx: ProjectContext,
  cwd: string,
  opts: { interactive: boolean; spawn: SpawnFn },
): Promise<number> {
  const adapter = getAdapter(launchAgent);
  if (adapter.trustNote) console.log(`\nNote: ${adapter.trustNote}`);
  const { cmd, args } = adapter.launchCommand(ctx);
  const full = [cmd, ...args].join(" ");

  // print-only path (dry-run, non-interactive, or --yes): never spawn
  if (!opts.interactive) {
    console.log(`\nTo start ${launchAgent}: ${full}`);
    return 0;
  }

  // guard: if the launch agent's CLI is not installed, print the command with a
  // note instead of spawning a process that would immediately fail (consistent
  // with checkPreflight's warning).
  const cliKey = adapter.cliName as "claude" | "codex";
  const cliAvailable = ctx.cli?.[cliKey] ?? false;
  if (!cliAvailable) {
    console.log(`\nTo start ${launchAgent}: ${full}`);
    console.log(
      `(${cmd} CLI not found on PATH — install it, then run the command above)`,
    );
    return 0;
  }

  console.log(`\nLaunching ${launchAgent}...`);
  return await new Promise<number>((resolve) => {
    const child = opts.spawn(cmd, args, { cwd, stdio: "inherit" });
    child.on("error", (err) => {
      console.error(`could not launch ${cmd}: ${err.message}`);
      resolve(1);
    });
    child.on("exit", (code) => resolve(code ?? 0));
  });
}

const HELP = `airdy — project setup wizard for coding agents

Usage: airdy [options]

Options:
  -y, --yes            non-interactive; requires --config
      --config <file>  answers JSON for non-interactive mode
      --dry-run        print the plan without writing
      --copy           copy skills into .claude/skills instead of symlinking
  -v, --version        print version
  -h, --help           print this help`;

export async function main(
  argv: string[],
  cwd: string,
  deps: MainDeps = {},
): Promise<number> {
  const args = parseArgs(argv);
  if (args.version) {
    console.log(getVersion());
    return 0;
  }
  if (args.help) {
    console.log(HELP);
    return 0;
  }

  // shared interactivity predicate: conflict prompting and launch both use it
  // (non-TTY without --yes must never open a clack prompt)
  const interactive =
    !args.yes && (deps.isTTY ?? process.stdout.isTTY === true);
  const spawnFn: SpawnFn =
    deps.spawn ?? ((cmd, cmdArgs, opts) => nodeSpawn(cmd, cmdArgs, opts));

  const ctx = await detectContext(cwd);
  const userConfig = await loadUserConfig(deps.home);
  const packages = mergePackages(userConfig);
  const state = await readState(cwd);
  const ownedPaths = state?.ownedPaths ?? [];

  let answers: Answers;
  if (args.yes) {
    if (!args.configPath) {
      console.error("--yes requires --config <file>");
      return 1;
    }
    answers = await loadAnswersFromConfig(args.configPath, cwd, args.copy);
  } else {
    const prefill = state ? answersFromState(state) : {};
    const result = await runWizard(ctx, userConfig, prefill);
    if (!result) {
      console.log("Cancelled.");
      return 1;
    }
    answers = result;
  }

  for (const w of checkPreflight(answers, ctx)) console.warn(`! ${w}`);

  const modules = await loadPresetModules(userConfig.presetSources);
  const plan = await buildPlan(answers, ctx, {
    projectName: basename(cwd),
    packages,
    modules,
    ownedPaths,
  });
  console.log("\nPlanned changes:");
  console.log(describePlan(plan));

  if (args.dryRun) {
    console.log("\n(dry run — nothing written)");
    if (answers.launchAgent) {
      // print-only path: never spawn under --dry-run
      await launchOrPrint(answers.launchAgent, ctx, cwd, {
        interactive: false,
        spawn: spawnFn,
      });
    }
    return 0;
  }
  if (!args.yes) {
    const ok = await confirmPlan();
    if (!ok) {
      console.log("Aborted.");
      return 1;
    }
  }

  // three-way conflict resolution driven by per-path provenance (ownedPaths)
  const { finalPlan, conflictSkipped } = await resolvePlanConflicts(
    plan,
    cwd,
    ownedPaths,
    interactive,
  );
  if (conflictSkipped.length > 0) {
    console.log(
      `Skipped (existing files not created by airdy): ${conflictSkipped.join(", ")}`,
    );
  }

  if (ctx.cli.git && answers.git.kind !== "skip") {
    try {
      await preGit(answers.git, cwd);
    } catch (err) {
      console.warn(`! git step failed: ${(err as Error).message}`);
    }
  }

  const report = await executePlan(finalPlan, cwd);

  // Persist provenance: union prior ownedPaths with the destinations actually
  // written this run (even on a partial/failed run, so a re-run recognises them).
  const newOwned = nextOwnedPaths(ownedPaths, finalPlan, report);
  const stateReport = await executePlan([stateAction(answers, newOwned)], cwd);
  if (stateReport.failed) {
    // Ownership loss is safe-direction (a re-run may just re-prompt for
    // already-answered settings), so warn instead of failing the run.
    console.warn(
      `! failed to persist ownership state: ${stateReport.failed.error} (re-run may re-prompt)`,
    );
  }

  if (report.failed) {
    console.error(`\nStopped: ${report.failed.error}`);
    console.error(
      `Applied ${report.applied.length}; the rest were not applied. Re-run to continue.`,
    );
    return 1;
  }
  console.log(
    `\nDone. ${report.applied.length} written, ${report.skipped.length} unchanged.`,
  );

  if (answers.git.kind === "gh-create" && ctx.cli.gh) {
    try {
      await postGit(answers.git, cwd);
    } catch (err) {
      console.warn(`! gh repo create failed: ${(err as Error).message}`);
    }
  }

  if (answers.launchAgent) {
    // spawn only when interactive AND the user did not choose print-only
    const wantSpawn = interactive && (answers.autoLaunch ?? true);
    return await launchOrPrint(answers.launchAgent, ctx, cwd, {
      interactive: wantSpawn,
      spawn: spawnFn,
    });
  }
  return 0;
}
