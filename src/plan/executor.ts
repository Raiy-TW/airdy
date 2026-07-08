import {
  mkdir,
  readFile,
  writeFile,
  symlink,
  cp,
  lstat,
  unlink,
  readlink,
  realpath,
  rm,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { execFile } from "node:child_process";
import type { ExecFn, ExecReport, RemovalAction, WriteAction } from "../types.js";
import { mergeMarkdown, removeMarkdownSection } from "../merge/markdown.js";
import { deepMergeJson, removeJson } from "../merge/json.js";

const defaultExec: ExecFn = (cmd, args, opts) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd: opts.cwd }, (err, stdout, stderr) => {
      const code =
        err && typeof (err as { code?: unknown }).code === "number"
          ? ((err as { code: number }).code)
          : err
            ? 1
            : 0;
      resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
  });

function label(action: WriteAction): string {
  if (action.type === "exec-install") return action.dest;
  if ("path" in action) return action.path;
  return `${action.from} -> ${action.to}`;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await lstat(p);
    return true;
  } catch {
    return false;
  }
}

// Every write DESTINATION must stay inside the target project directory.
// Resolves `relPath` against `root` and throws if it escapes lexically.
function resolveContained(root: string, relPath: string): string {
  const resolvedRoot = resolve(root);
  const abs = resolve(resolvedRoot, relPath);
  if (abs !== resolvedRoot && !abs.startsWith(resolvedRoot + sep)) {
    throw new Error(
      `refusing to write outside the project root: "${relPath}" resolves to "${abs}", which is not inside "${resolvedRoot}"`,
    );
  }
  return abs;
}

// Lexical containment is not enough: a symlinked ancestor (e.g. `.claude` -> a
// global config dir) can redirect writes outside the project. Resolve the
// destination's deepest EXISTING ancestor via realpath and require it to be
// inside realpath(root), so writes can never land outside the project tree.
async function assertRealpathContained(
  realRoot: string,
  abs: string,
): Promise<void> {
  let dir = dirname(abs);
  while (!(await pathExists(dir))) {
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const realDir = await realpath(dir);
  if (realDir !== realRoot && !realDir.startsWith(realRoot + sep)) {
    throw new Error(
      `refusing to write outside the project root via a symlinked ancestor: "${abs}" resolves under "${realDir}", which is not inside "${realRoot}"`,
    );
  }
}

// The ancestor check above only covers the deepest EXISTING ancestor: if the
// destination itself already exists as a symlink (e.g. a cloned repo ships
// `.claude/settings.json -> ~/.claude/settings.json`), writes that go through
// `readFile`/`writeFile` on that path follow the link. Require the final path,
// if it is itself a symlink, to also realpath inside realRoot. Actions that
// replace the link itself (`symlink`) don't write through it and opt out.
async function assertFinalPathContained(
  realRoot: string,
  abs: string,
): Promise<void> {
  let st;
  try {
    st = await lstat(abs);
  } catch {
    return; // destination doesn't exist yet; nothing to follow
  }
  if (!st.isSymbolicLink()) return;
  const real = await realpath(abs);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) {
    throw new Error(
      `refusing to write outside the project root via a symlinked destination: "${abs}" resolves to "${real}", which is not inside "${realRoot}"`,
    );
  }
}

async function containedDest(
  root: string,
  realRoot: string,
  relPath: string,
  opts: { checkFinalPath?: boolean } = {},
): Promise<string> {
  const abs = resolveContained(root, relPath);
  await assertRealpathContained(realRoot, abs);
  if (opts.checkFinalPath !== false) {
    await assertFinalPathContained(realRoot, abs);
  }
  return abs;
}

function isEnoent(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "ENOENT"
  );
}

export function isRemovalOrMigration(
  action: WriteAction,
): action is RemovalAction {
  return (
    action.type === "remove-marker" ||
    action.type === "remove-json" ||
    action.type === "remove-file" ||
    action.type === "remove-dir" ||
    action.type === "migrate-link"
  );
}

export function continuesOnFailure(action: WriteAction): boolean {
  return isRemovalOrMigration(action) || action.type === "exec-install";
}

async function applyAction(
  action: WriteAction,
  root: string,
  realRoot: string,
  exec: ExecFn,
): Promise<"applied" | "skipped"> {
  switch (action.type) {
    case "write-file": {
      const abs = await containedDest(root, realRoot, action.path);
      await mkdir(dirname(abs), { recursive: true });
      if (action.mode === "create" && (await pathExists(abs))) return "skipped";
      await writeFile(abs, action.contents);
      return "applied";
    }
    case "merge-markdown": {
      const abs = await containedDest(root, realRoot, action.path);
      await mkdir(dirname(abs), { recursive: true });
      let existing = "";
      try {
        existing = await readFile(abs, "utf8");
      } catch (err) {
        if (!isEnoent(err)) throw err;
        existing = "";
      }
      const merged = mergeMarkdown(existing, action.marker, action.section);
      if (merged === existing) return "skipped";
      await writeFile(abs, merged);
      return "applied";
    }
    case "merge-json": {
      const abs = await containedDest(root, realRoot, action.path);
      await mkdir(dirname(abs), { recursive: true });
      let existingText: string | null = null;
      try {
        existingText = await readFile(abs, "utf8");
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
      // JSON.parse errors on an existing (corrupt) file are intentionally
      // NOT caught here: they must propagate to the fail-stop report rather
      // than silently clobber the file with a fresh merge.
      const base: unknown =
        existingText === null ? {} : JSON.parse(existingText);
      const merged = deepMergeJson(base, action.patch);
      if (
        existingText !== null &&
        JSON.stringify(merged) === JSON.stringify(base)
      ) {
        return "skipped";
      }
      await writeFile(abs, JSON.stringify(merged, null, 2) + "\n");
      return "applied";
    }
    case "symlink": {
      const abs = await containedDest(root, realRoot, action.path, {
        checkFinalPath: false,
      });
      await mkdir(dirname(abs), { recursive: true });
      if (await pathExists(abs)) {
        try {
          if ((await readlink(abs)) === action.target) return "skipped";
        } catch {
          // not a symlink; fall through to replace
        }
        await unlink(abs);
      }
      await symlink(action.target, abs);
      return "applied";
    }
    case "copy-dir": {
      const absFrom = isAbsolute(action.from)
        ? action.from
        : join(root, action.from);
      const absTo = await containedDest(root, realRoot, action.to);
      await mkdir(dirname(absTo), { recursive: true });
      // Always reported "applied": comparing directory trees for idempotency
      // isn't worth the complexity at MVP scale.
      await cp(absFrom, absTo, { recursive: true });
      return "applied";
    }
    case "remove-marker": {
      const abs = await containedDest(root, realRoot, action.path);
      let existing: string;
      try {
        existing = await readFile(abs, "utf8");
      } catch (err) {
        if (isEnoent(err)) return "skipped";
        throw err;
      }
      const removed = removeMarkdownSection(existing, action.marker);
      if (removed === existing) return "skipped";
      await writeFile(abs, removed);
      return "applied";
    }
    case "remove-json": {
      const abs = await containedDest(root, realRoot, action.path);
      let existingText: string;
      try {
        existingText = await readFile(abs, "utf8");
      } catch (err) {
        if (isEnoent(err)) return "skipped";
        throw err;
      }
      // JSON.parse errors propagate to the failure report: the conflict layer
      // downgrades unparseable files to a prompt/skip before execution, so a
      // parse error here means the file changed under us — do not touch it.
      const base: unknown = JSON.parse(existingText);
      const { result } = removeJson(base, action.patch);
      if (JSON.stringify(result) === JSON.stringify(base)) return "skipped";
      await writeFile(abs, JSON.stringify(result, null, 2) + "\n");
      return "applied";
    }
    case "remove-file": {
      // checkFinalPath: false — we remove the entry itself and never write
      // through it (same opt-out as the symlink action); lexical + ancestor
      // realpath containment still applies.
      const abs = await containedDest(root, realRoot, action.path, {
        checkFinalPath: false,
      });
      try {
        await lstat(abs);
      } catch (err) {
        if (isEnoent(err)) return "skipped";
        throw err;
      }
      await unlink(abs);
      return "applied";
    }
    case "remove-dir": {
      const abs = await containedDest(root, realRoot, action.path, {
        checkFinalPath: false,
      });
      let st;
      try {
        st = await lstat(abs);
      } catch (err) {
        if (isEnoent(err)) return "skipped";
        throw err;
      }
      if (st.isSymbolicLink()) {
        // remove the link itself; never follow it into the target
        await unlink(abs);
        return "applied";
      }
      await rm(abs, { recursive: true });
      return "applied";
    }
    case "migrate-link": {
      const abs = await containedDest(root, realRoot, action.path, {
        checkFinalPath: false,
      });
      let st = null;
      try {
        st = await lstat(abs);
      } catch (err) {
        if (!isEnoent(err)) throw err;
      }
      if (action.toMode === "copy") {
        if (st && !st.isSymbolicLink()) return "skipped"; // already a real dir
        if (st) await unlink(abs);
        const absSource = await containedDest(root, realRoot, action.source, {
          checkFinalPath: false,
        });
        await mkdir(dirname(abs), { recursive: true });
        await cp(absSource, abs, { recursive: true });
        return "applied";
      }
      // toMode === "link"
      if (st && st.isSymbolicLink()) {
        try {
          if ((await readlink(abs)) === action.target) return "skipped";
        } catch {
          // unreadable link; replace it
        }
        await unlink(abs);
      } else if (st) {
        await rm(abs, { recursive: true });
      }
      await mkdir(dirname(abs), { recursive: true });
      await symlink(action.target, abs);
      return "applied";
    }
    case "exec-install": {
      const abs = await containedDest(root, realRoot, action.dest, {
        checkFinalPath: false,
      });
      // idempotent: a present dest means the skill is already installed
      if (await pathExists(abs)) return "skipped";
      const add = await exec(
        "npx",
        ["skills", "add", action.sourceArg, "--skill", action.name, "-y"],
        { cwd: root },
      );
      if (add.code !== 0) {
        throw new Error(
          `npx skills add failed for ${action.name} (${action.sourceArg}): ${add.stderr.trim() || `exit ${add.code}`}`,
        );
      }
      // validation is advisory: a failure warns but does not fail the install
      const val = await exec(
        "npx",
        ["skills-ref", "validate", action.dest],
        { cwd: root },
      );
      if (val.code !== 0) {
        console.warn(
          `airdy: skills-ref validate reported issues for ${action.dest}: ${val.stderr.trim() || val.stdout.trim() || `exit ${val.code}`}`,
        );
      }
      return "applied";
    }
  }
}

export async function executePlan(
  actions: WriteAction[],
  root: string,
  opts: { exec?: ExecFn } = {},
): Promise<ExecReport> {
  const exec = opts.exec ?? defaultExec;
  const report: ExecReport = {
    applied: [],
    skipped: [],
    failed: null,
    failures: [],
  };
  // realpath the project root once; every write is checked against it.
  const realRoot = await realpath(resolve(root));
  for (const action of actions) {
    try {
      const result = await applyAction(action, root, realRoot, exec);
      if (result === "applied") report.applied.push(label(action));
      else report.skipped.push(label(action));
    } catch (err) {
      const failure = {
        action,
        error: err instanceof Error ? err.message : String(err),
      };
      if (continuesOnFailure(action)) {
        report.failures.push(failure);
        continue;
      }
      report.failed = failure;
      return report;
    }
  }
  return report;
}
