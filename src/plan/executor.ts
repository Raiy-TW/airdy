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
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { ExecReport, WriteAction } from "../types.js";
import { mergeMarkdown } from "../merge/markdown.js";
import { deepMergeJson } from "../merge/json.js";

function label(action: WriteAction): string {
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

async function applyAction(
  action: WriteAction,
  root: string,
  realRoot: string,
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
  }
}

export async function executePlan(
  actions: WriteAction[],
  root: string,
): Promise<ExecReport> {
  const report: ExecReport = { applied: [], skipped: [], failed: null };
  // realpath the project root once; every write is checked against it.
  const realRoot = await realpath(resolve(root));
  for (const action of actions) {
    try {
      const result = await applyAction(action, root, realRoot);
      if (result === "applied") report.applied.push(label(action));
      else report.skipped.push(label(action));
    } catch (err) {
      report.failed = {
        action,
        error: err instanceof Error ? err.message : String(err),
      };
      return report;
    }
  }
  return report;
}
