import type { WriteAction } from "../types.js";
import { mergeMarkdown } from "../merge/markdown.js";
import { deepMergeJson } from "../merge/json.js";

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
