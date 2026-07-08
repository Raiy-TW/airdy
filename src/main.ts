import { basename, isAbsolute, join } from "node:path";
import { readdir, readFile, lstat, readlink } from "node:fs/promises";
import { spawn as nodeSpawn } from "node:child_process";
import { homedir } from "node:os";
import type {
  AgentId,
  AgentSetupState,
  Answers,
  CuratedEntry,
  ExecFn,
  ExecReport,
  InstalledSkill,
  ProjectContext,
  RemovalAction,
  WriteAction,
} from "./types.js";
import { parseArgs } from "./cli/args.js";
import { getVersion } from "./version.js";
import { detectContext, checkPreflight, execInstallPreflight } from "./context.js";
import {
  loadUserConfig,
  mergePackages,
  loadAnswersFromConfig,
} from "./config/user.js";
import { readState, repairAnswers, stateAction } from "./state/agentsetup.js";
import { nextInstalledSkills } from "./state/installed.js";
import { buildAdjustPlan, stateChanged } from "./plan/adjust.js";
import type { AdjustDeps } from "./plan/adjust.js";
import { buildPlan, describePlan } from "./plan/builder.js";
import { executePlan } from "./plan/executor.js";
import {
  resolveConflict,
  resolveLinkConflict,
  resolveRemoveMarker,
  resolveRemoveJson,
  resolveRemoveFile,
  resolveRemoveDir,
  resolveMigrateLink,
  previewAction,
  applyChoice,
  unifiedDiff,
} from "./plan/conflicts.js";
import type { RemovalResolution } from "./plan/conflicts.js";
import {
  promptConflict,
  promptOverwritePath,
  promptRemove,
} from "./prompts/conflict.js";
import { isRemovalOrMigration } from "./plan/executor.js";
import { dirsEqual } from "./plan/compare.js";
import { preGit, postGit } from "./git/steps.js";
import { getAdapter } from "./adapters/index.js";
import { loadModule } from "./workflows/module.js";
import type { WorkflowModule } from "./workflows/module.js";
import {
  runWizard,
  confirmPlan,
  confirmContinueSetup,
} from "./prompts/wizard.js";
import { runAdjustWizard } from "./prompts/adjust.js";
import { scanBrownfield, describeBrownfield } from "./scan/brownfield.js";
import { loadCurated } from "./marketplace/curated.js";
import { refreshCurated } from "./marketplace/refresh.js";
import { searchSkillsMp } from "./marketplace/skillsmp.js";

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
  exec?: ExecFn;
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

// IO front-end for the pure removal resolvers: reads the current file /
// dir state, then delegates the judgement. Spec Phase 1 安全網:內容比對不符
// 降級詢問;寧可多問,不靜默刪錯。
async function resolveRemovalAction(
  action: RemovalAction,
  root: string,
  owned: Set<string>,
): Promise<RemovalResolution> {
  switch (action.type) {
    case "remove-marker": {
      const existing = await readIfExists(join(root, action.path));
      return resolveRemoveMarker(existing, action.marker, action.expected);
    }
    case "remove-json": {
      const existing = await readIfExists(join(root, action.path));
      return resolveRemoveJson(existing, action.patch);
    }
    case "remove-file": {
      const existing = await readIfExists(join(root, action.path));
      return resolveRemoveFile(existing, action.expected, owned.has(action.path));
    }
    case "remove-dir": {
      const abs = join(root, action.path);
      let st = null;
      try {
        st = await lstat(abs);
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
      if (st === null) return { outcome: "proceed" };
      if (st.isSymbolicLink()) {
        // removing a symlink loses no content; ownership still gates it
        return owned.has(action.path)
          ? { outcome: "proceed" }
          : {
              outcome: "needs-user",
              reason: "the path is not recorded as written by airdy",
            };
      }
      let contentsMatch: boolean | null = null;
      if (action.compareTo !== undefined) {
        contentsMatch = await dirsEqual(
          abs,
          isAbsolute(action.compareTo)
            ? action.compareTo
            : join(root, action.compareTo),
        );
      }
      return resolveRemoveDir(true, owned.has(action.path), contentsMatch);
    }
    case "migrate-link": {
      const abs = join(root, action.path);
      let st = null;
      try {
        st = await lstat(abs);
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
      const destIsSymlink = st === null ? null : st.isSymbolicLink();
      let driftFree: boolean | null = null;
      if (action.toMode === "link" && st !== null && !st.isSymbolicLink()) {
        driftFree = await dirsEqual(abs, join(root, action.source));
      }
      // For an existing symlink, whether it is airdy's own: target matches what
      // airdy would have created, or the path is recorded as owned.
      let symlinkTargetMatches: boolean | null = null;
      if (st !== null && st.isSymbolicLink()) {
        let currentLink: string | null = null;
        try {
          currentLink = await readlink(abs);
        } catch {
          currentLink = null;
        }
        symlinkTargetMatches = currentLink === action.target;
      }
      return resolveMigrateLink(
        action.toMode,
        destIsSymlink,
        driftFree,
        symlinkTargetMatches,
        owned.has(action.path),
      );
    }
  }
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

    if (isRemovalOrMigration(action)) {
      const resolution = await resolveRemovalAction(action, root, owned);
      if (resolution.outcome === "proceed") {
        finalPlan.push(action);
        continue;
      }
      if (resolution.outcome === "blocked") {
        // cannot compute the removal at all: show the raw file (interactive)
        // and always skip — the user handles it manually.
        if (interactive) {
          console.log(`\n${action.path}: ${resolution.reason}`);
          const raw = await readIfExists(join(root, action.path));
          if (raw !== null) console.log(raw);
        }
        conflictSkipped.push(action.path);
        continue;
      }
      if (!interactive) {
        // --yes: a removal needing consent is skipped and reported
        conflictSkipped.push(action.path);
        continue;
      }
      const proceed = await promptRemove(action.path, resolution.reason);
      if (proceed) finalPlan.push(action);
      else conflictSkipped.push(action.path);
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
  if (a.type === "copy-dir") return `${a.from} -> ${a.to}`;
  // must match executor's label() (plan/executor.ts): report.applied stores an
  // exec-install by its dest, so ownership tracking keys on dest here too.
  if (a.type === "exec-install") return a.dest;
  return a.path;
}

function actionDest(a: WriteAction): string {
  if (a.type === "copy-dir") return a.to;
  if (a.type === "exec-install") return a.dest;
  return a.path;
}

// Only actions that wholly create/replace their destination confer ownership;
// merge-markdown/merge-json only merge into a path that may pre-exist as a
// user file, so an applied merge must never mark its target airdy-owned.
function isAuthoringAction(action: WriteAction): boolean {
  return (
    action.type === "write-file" ||
    action.type === "symlink" ||
    action.type === "copy-dir" ||
    action.type === "exec-install"
  );
}

// Union of prior ownedPaths with the destinations actually authored this run,
// minus the paths whose removal actually applied (spec: 移除成功的路徑從
// ownedPaths 剔除). migrate-link keeps ownership: the path remains an airdy
// artifact in either mode. Exported for tests.
export function nextOwnedPaths(
  prior: string[],
  finalPlan: WriteAction[],
  report: ExecReport,
): string[] {
  const applied = new Set(report.applied);
  const owned = new Set(prior);
  for (const action of finalPlan) {
    if (
      (action.type === "remove-file" || action.type === "remove-dir") &&
      applied.has(actionLabel(action))
    ) {
      owned.delete(action.path);
      continue;
    }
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

export interface AdjustOutcome {
  code: number;
  launch: boolean;
}

// Adjust-mode flow (spec Phase 2): minimal plan from the state diff, existing
// conflict machinery, then ONE state write after execution — this path never
// double-writes agentsetup.json.
export async function executeAdjust(
  state: AgentSetupState,
  answers: Answers,
  ctx: ProjectContext,
  cwd: string,
  deps: AdjustDeps,
  opts: { interactive: boolean; dryRun: boolean; exec?: ExecFn },
): Promise<AdjustOutcome> {
  const plan = await buildAdjustPlan(state, answers, ctx, deps);
  if (plan.length === 0 && !stateChanged(state, answers)) {
    console.log("No configuration changes.");
    return { code: 0, launch: false };
  }
  if (answers.projectType !== state.projectType) {
    console.log(
      `Note: project type changed to "${answers.projectType}". The AGENTS.md template will NOT be re-applied — only the recorded setting changes. Edit AGENTS.md yourself if you want the new template's sections.`,
    );
  }
  if (plan.length > 0) {
    console.log("\nPlanned changes:");
    console.log(describePlan(plan));
  }
  if (opts.dryRun) {
    console.log("\n(dry run — nothing written)");
    return { code: 0, launch: false };
  }
  if (opts.interactive) {
    const ok = await confirmPlan();
    if (!ok) {
      console.log("Aborted.");
      return { code: 1, launch: false };
    }
  }

  const { finalPlan, conflictSkipped } = await resolvePlanConflicts(
    plan,
    cwd,
    state.ownedPaths,
    opts.interactive,
  );
  if (conflictSkipped.length > 0) {
    console.log(`Skipped (needs manual review): ${conflictSkipped.join(", ")}`);
  }

  // Adjust can add skills via search / git-URL too, which become exec-installs;
  // warn up front when npx is missing (mirrors the fresh-wizard preflight in
  // main()) instead of only surfacing a post-hoc install failure.
  for (const w of execInstallPreflight(finalPlan, ctx)) console.warn(`! ${w}`);
  const report = await executePlan(finalPlan, cwd, { exec: opts.exec });

  // A skipped/failed linkMode migration must not be recorded as done: keep the
  // old mode so a later repair run cannot silently discard kept local edits.
  const migrationPlanned = plan.some((a) => a.type === "migrate-link");
  const migrationApplied = finalPlan.some(
    (a) =>
      a.type === "migrate-link" &&
      (report.applied.includes(a.path) || report.skipped.includes(a.path)),
  );
  const persistedAnswers =
    migrationPlanned && !migrationApplied
      ? { ...answers, linkMode: state.linkMode }
      : answers;
  if (migrationPlanned && !migrationApplied) {
    console.log(
      `linkMode change not applied; keeping the recorded mode "${state.linkMode}".`,
    );
  }

  const newOwned = nextOwnedPaths(state.ownedPaths, finalPlan, report);
  const newInstalled = nextInstalledSkills(state.installedSkills, finalPlan, report);
  const stateReport = await executePlan(
    [stateAction(persistedAnswers, newOwned, newInstalled)],
    cwd,
  );
  if (stateReport.failed) {
    console.warn(
      `! failed to persist ownership state: ${stateReport.failed.error} (re-run may re-prompt)`,
    );
  }

  if (report.failures.length > 0) {
    console.error(`\n${report.failures.length} removal step(s) failed:`);
    for (const f of report.failures) {
      const dest = actionDest(f.action);
      console.error(`  ${dest}: ${f.error}`);
    }
    console.error(
      `Applied ${report.applied.length}; the listed items were not completed. Re-running will not retry them: the configuration is already recorded, so a re-run diffs to no changes. Fix the cause, then toggle the affected item off and on again, or remove the listed paths manually.`,
    );
    return { code: 1, launch: false };
  }
  if (report.failed) {
    console.error(`\nStopped: ${report.failed.error}`);
    console.error(
      `Applied ${report.applied.length}; the rest were not applied. Re-running will not retry them: the configuration is already recorded, so a re-run diffs to no changes. Fix the cause, then toggle the affected item off and on again, or remove the listed paths manually.`,
    );
    return { code: 1, launch: false };
  }
  console.log(
    `\nDone. ${report.applied.length} written, ${report.skipped.length} unchanged.`,
  );
  return { code: 0, launch: true };
}

const CORRUPT_STATE_MSG =
  "agentsetup.json exists but is not valid JSON. Fix it, or delete it and re-run airdy to rebuild the configuration through the full wizard.";

const HELP = `airdy — project setup wizard for coding agents

Usage: airdy [options]

Options:
  -y, --yes            non-interactive; use --config, or repair recorded state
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
  const modules = await loadPresetModules(userConfig.presetSources);
  const state = await readState(cwd);
  const ownedPaths = state?.ownedPaths ?? [];
  const priorInstalled: InstalledSkill[] = state?.installedSkills ?? [];
  const homeDir = deps.home ?? homedir();
  const cacheDir = join(homeDir, ".config", "airdy");

  // Marketplace search closure, shared by the adjust and fresh-wizard skills
  // steps (both offer the "search marketplace" sub-flow). Curated *suggestions*
  // are deliberately NOT loaded here: only the fresh-wizard branch loads them
  // (see below), so adjust and --yes never touch curated.json or the network
  // (Task 15/16 invariant). Adjust is for tuning an existing config — it lists
  // installed skills + selected packages; new skills come via search / git-URL.
  const searchSkills = (q: string) =>
    searchSkillsMp(q, {
      fetchImpl: fetch,
      apiKey: userConfig.preferences.skillsmpApiKey,
    });

  // brownfield pre-scan (spec Phase 3): no recorded state, but existing agent
  // config on disk. A corrupt state file is NOT brownfield — the dispatch
  // below errors out before any wizard. Read-only; --yes prints and continues.
  const brownfield = ctx.hasAgentSetup ? [] : await scanBrownfield(cwd);
  if (brownfield.length > 0) {
    console.log("Existing agent configuration detected. Import summary:");
    console.log(describeBrownfield(brownfield));
  }

  let answers: Answers;
  if (args.yes) {
    if (args.configPath) {
      answers = await loadAnswersFromConfig(args.configPath, cwd, args.copy);
    } else if (ctx.hasAgentSetup) {
      if (state === null) {
        console.error(CORRUPT_STATE_MSG);
        return 1;
      }
      // repair semantics: re-apply the recorded configuration as-is through
      // the same idempotent full plan a re-run produces
      answers = repairAnswers(state);
    } else {
      console.error("--yes requires --config <file>");
      return 1;
    }
  } else if (ctx.hasAgentSetup) {
    if (state === null) {
      console.error(CORRUPT_STATE_MSG);
      return 1;
    }
    // adjust mode: per-item menu prefilled from state; git never re-runs.
    // No curated suggestions — see searchSkills comment (invariant).
    const adjusted = await runAdjustWizard(userConfig, state, {
      search: searchSkills,
    });
    if (!adjusted) {
      console.log("Cancelled.");
      return 1;
    }
    for (const w of checkPreflight(adjusted, ctx)) console.warn(`! ${w}`);
    const outcome = await executeAdjust(
      state,
      adjusted,
      ctx,
      cwd,
      { packages, modules },
      { interactive, dryRun: args.dryRun, exec: deps.exec },
    );
    if (outcome.code !== 0 || !outcome.launch || !adjusted.launchAgent) {
      return outcome.code;
    }
    const wantSpawn = interactive && (adjusted.autoLaunch ?? true);
    return await launchOrPrint(adjusted.launchAgent, ctx, cwd, {
      interactive: wantSpawn,
      spawn: spawnFn,
    });
  } else {
    if (brownfield.length > 0 && interactive) {
      const cont = await confirmContinueSetup();
      if (!cont) {
        console.log("Aborted.");
        return 1;
      }
    }
    // Curated suggestions for the wizard's skills step: the bundled snapshot
    // refreshed against the live feed with a 24h cache (best-effort — network
    // or a corrupt bundled snapshot degrade to no/stale suggestions rather than
    // aborting the wizard). Loaded here — in the fresh-wizard branch only — so
    // adjust and --yes never touch curated.json or the network.
    let suggestions: CuratedEntry[] = [];
    try {
      const snapshot = loadCurated();
      suggestions = await refreshCurated(snapshot, {
        fetchImpl: fetch,
        now: Date.now,
        cacheDir,
      });
    } catch {
      // corrupt bundled snapshot: proceed with no suggestions rather than abort;
      // the loadCurated error message (reinstall hint) is surfaced by --version
      // health paths, not the happy path.
      suggestions = [];
    }
    const result = await runWizard(ctx, userConfig, {}, {
      suggestions,
      search: searchSkills,
    });
    if (!result) {
      console.log("Cancelled.");
      return 1;
    }
    answers = result;
  }

  for (const w of checkPreflight(answers, ctx)) console.warn(`! ${w}`);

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

  for (const w of execInstallPreflight(finalPlan, ctx)) console.warn(`! ${w}`);
  const report = await executePlan(finalPlan, cwd, { exec: deps.exec });

  // Persist provenance: union prior ownedPaths with the destinations actually
  // written this run (even on a partial/failed run, so a re-run recognises them).
  const newOwned = nextOwnedPaths(ownedPaths, finalPlan, report);
  const newInstalled = nextInstalledSkills(priorInstalled, finalPlan, report);
  const stateReport = await executePlan(
    [stateAction(answers, newOwned, newInstalled)],
    cwd,
  );
  if (stateReport.failed) {
    // Ownership loss is safe-direction (a re-run may just re-prompt for
    // already-answered settings), so warn instead of failing the run.
    console.warn(
      `! failed to persist ownership state: ${stateReport.failed.error} (re-run may re-prompt)`,
    );
  }

  // exec-install / removal steps are continue-on-failure: a failed `npx skills
  // add` lands in report.failures, not report.failed. Mirror executeAdjust —
  // report the list and exit nonzero — so a failed install on the PRIMARY path
  // is never silently swallowed (spec §4).
  if (report.failures.length > 0) {
    console.error(`\n${report.failures.length} step(s) failed:`);
    for (const f of report.failures) {
      console.error(`  ${actionDest(f.action)}: ${f.error}`);
    }
    console.error(
      `Applied ${report.applied.length}; the listed items were not completed. Fix the cause, then re-run.`,
    );
    return 1;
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
