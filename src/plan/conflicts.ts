import type { LinkMode, WriteAction } from "../types.js";
import { extractMarkerBody, mergeMarkdown } from "../merge/markdown.js";
import { deepMergeJson, removeJson } from "../merge/json.js";

export type ConflictChoice = "skip" | "overwrite" | "merge";

const AIRDY_OWNED_FILES = new Set(["agentsetup.json"]);

// Ownership is per-path: a path airdy actually wrote in a prior run (recorded in
// agentsetup.json's ownedPaths) plus airdy's own state file. A blanket "state
// exists -> overwrite anything" rule silently clobbers files the user chose to
// keep, so it is gone.
export function isAirdyOwned(path: string, owned: Set<string>): boolean {
  return AIRDY_OWNED_FILES.has(path) || owned.has(path);
}

export function resolveConflict(
  action: WriteAction,
  existing: string | null,
  owned: Set<string>,
): "proceed" | "needs-user" {
  // merge-* are additive per key/marker; symlink/copy-dir go through
  // resolveLinkConflict which needs filesystem probes.
  if (action.type !== "write-file") return "proceed";
  if (existing === null) return "proceed";
  // planned content identical to what exists: nothing to ask — a create-mode
  // write is then skipped by the executor, an overwrite writes the same bytes
  if (existing === action.contents) return "proceed";
  if (isAirdyOwned(action.path, owned)) return "proceed";
  return "needs-user";
}

export interface LinkProbe {
  exists: boolean;
  currentLink: string | null; // readlink result when the dest is a symlink
}

// symlink / copy-dir destinations: a pre-existing, non-airdy path at the
// destination is a conflict on the FIRST run. An already-correct symlink or an
// airdy-owned path proceeds (idempotent re-run).
export function resolveLinkConflict(
  dest: string,
  desiredLink: string | null, // symlink target; null for copy-dir
  probe: LinkProbe,
  owned: Set<string>,
): "proceed" | "needs-user" {
  if (!probe.exists) return "proceed";
  if (isAirdyOwned(dest, owned)) return "proceed";
  if (desiredLink !== null && probe.currentLink === desiredLink)
    return "proceed";
  return "needs-user";
}

export function previewAction(action: WriteAction, existing: string): string {
  switch (action.type) {
    case "write-file":
      return action.contents;
    case "merge-markdown":
      return mergeMarkdown(existing, action.marker, action.section);
    case "merge-json": {
      let base: unknown = {};
      try {
        base = JSON.parse(existing);
      } catch {
        base = {};
      }
      return JSON.stringify(deepMergeJson(base, action.patch), null, 2) + "\n";
    }
    default:
      return existing;
  }
}

export function applyChoice(
  action: WriteAction,
  choice: ConflictChoice,
  existing: string,
): WriteAction | null {
  if (choice === "skip") return null;
  if (action.type !== "write-file") return action;
  if (choice === "overwrite") return { ...action, mode: "overwrite" };
  // merge: append the planned contents after the existing ones
  const sep = existing.endsWith("\n") ? "\n" : "\n\n";
  return {
    type: "write-file",
    path: action.path,
    mode: "overwrite",
    contents: existing + sep + action.contents,
  };
}

export function unifiedDiff(
  oldText: string,
  newText: string,
  path: string,
): string {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const m = a.length;
  const n = b.length;
  // LCS length table (small files only: config/docs, not source trees)
  const lcs: number[][] = Array.from({ length: m + 1 }, () =>
    new Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const lines: string[] = [`--- ${path} (existing)`, `+++ ${path} (planned)`];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push(`  ${a[i]}`);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      lines.push(`- ${a[i]}`);
      i++;
    } else {
      lines.push(`+ ${b[j]}`);
      j++;
    }
  }
  while (i < m) {
    lines.push(`- ${a[i]}`);
    i++;
  }
  while (j < n) {
    lines.push(`+ ${b[j]}`);
    j++;
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Removal / migration resolution (spec Phase 1 安全網).
// "proceed"    — safe to run silently.
// "needs-user" — content no longer matches what airdy wrote; ask (interactive)
//                or skip-and-report (--yes).
// "blocked"    — cannot compute the removal at all (unparseable JSON): show
//                the raw file, always skip.
// ---------------------------------------------------------------------------

export type RemovalResolution =
  | { outcome: "proceed" }
  | { outcome: "needs-user"; reason: string }
  | { outcome: "blocked"; reason: string };

export function resolveRemoveMarker(
  existing: string | null,
  marker: string,
  expected: string,
): RemovalResolution {
  if (existing === null) return { outcome: "proceed" }; // executor skips
  const body = extractMarkerBody(existing, marker);
  if (body === null) return { outcome: "proceed" }; // nothing to remove
  if (body === expected) return { outcome: "proceed" };
  return {
    outcome: "needs-user",
    reason: `the ${marker} section no longer matches the module's current content (edited?)`,
  };
}

export function resolveRemoveJson(
  existingText: string | null,
  patch: unknown,
): RemovalResolution {
  if (existingText === null) return { outcome: "proceed" };
  let base: unknown;
  try {
    base = JSON.parse(existingText);
  } catch {
    return {
      outcome: "blocked",
      reason: "the file is not valid JSON; fix or edit it manually",
    };
  }
  const { missing } = removeJson(base, patch);
  if (missing.length === 0) return { outcome: "proceed" };
  return {
    outcome: "needs-user",
    reason: `these module-defined entries were not found verbatim (edited or already removed): ${missing.join(", ")}`,
  };
}

export function resolveRemoveFile(
  existing: string | null,
  expected: string | undefined,
  owned: boolean,
): RemovalResolution {
  if (existing === null) return { outcome: "proceed" };
  if (owned && expected !== undefined && existing === expected) {
    return { outcome: "proceed" };
  }
  const reason = !owned
    ? "the path is not recorded as written by airdy"
    : expected === undefined
      ? "airdy cannot verify the current content matches what it wrote"
      : "the content no longer matches what airdy wrote (edited?)";
  return { outcome: "needs-user", reason };
}

export function resolveRemoveDir(
  exists: boolean,
  owned: boolean,
  contentsMatch: boolean | null, // null = no reference dir available to compare
): RemovalResolution {
  if (!exists) return { outcome: "proceed" };
  if (owned && contentsMatch === true) return { outcome: "proceed" };
  const reason = !owned
    ? "the directory is not recorded as written by airdy"
    : contentsMatch === null
      ? "no reference copy is available to verify the contents"
      : "the contents differ from what airdy installed (local edits?)";
  return { outcome: "needs-user", reason };
}

export function resolveMigrateLink(
  toMode: LinkMode,
  destIsSymlink: boolean | null, // null = destination missing
  driftFree: boolean | null, // copy->link real dir only; null otherwise
  symlinkTargetMatches: boolean | null, // readlink === expected target; null when dest is not a symlink
  owned: boolean, // dest path recorded in ownedPaths
): RemovalResolution {
  if (destIsSymlink === null) return { outcome: "proceed" }; // nothing to migrate over
  if (destIsSymlink) {
    // A pre-existing symlink at the destination may be replaced/retargeted
    // silently ONLY when it is airdy's own: its target matches what airdy would
    // have created, or the path is recorded as owned. A user-authored symlink
    // pointing elsewhere must be confirmed — link->copy would unlink it,
    // copy->link would retarget it, either way destroying the user's link.
    if (symlinkTargetMatches === true || owned) return { outcome: "proceed" };
    return {
      outcome: "needs-user",
      reason:
        "the existing .claude/skills symlink was not created by airdy and points elsewhere; " +
        (toMode === "copy"
          ? "replacing it with a copy would remove your link"
          : "switching to link mode would retarget it"),
    };
  }
  // Destination is a real (non-symlink) directory.
  if (toMode === "copy") return { outcome: "proceed" }; // link->copy: executor skips a real dir
  if (driftFree === true) return { outcome: "proceed" };
  return {
    outcome: "needs-user",
    reason:
      "the copied skills differ from .agents/skills; switching to link mode discards those local changes",
  };
}
