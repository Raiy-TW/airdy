import { readFile, lstat } from "node:fs/promises";
import { join } from "node:path";
import { CLAUDE_POINTER } from "../adapters/claude-code.js";

export type BrownfieldCategory =
  | "merge-markdown" // merge(marker 區塊)
  | "merge-json" // merge(逐鍵合併)
  | "untouched" // 不碰
  | "prompt"; // 執行時詢問(三選一衝突解析)

export interface BrownfieldEntry {
  path: string;
  category: BrownfieldCategory;
  note: string;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

async function readIfFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

// Read-only pre-scan of a project that has agent config but no airdy state
// (spec Phase 3): one entry per detected fingerprint, classified by what a
// subsequent setup run WOULD do to it. Never writes anything.
export async function scanBrownfield(root: string): Promise<BrownfieldEntry[]> {
  const entries: BrownfieldEntry[] = [];
  if (await exists(join(root, "AGENTS.md"))) {
    entries.push({
      path: "AGENTS.md",
      category: "merge-markdown",
      note: "kept; airdy appends/updates only its own marker sections",
    });
  }
  const claudeMd = await readIfFile(join(root, "CLAUDE.md"));
  if (claudeMd !== null) {
    if (claudeMd === CLAUDE_POINTER) {
      entries.push({
        path: "CLAUDE.md",
        category: "untouched",
        note: "already the airdy pointer; left as-is",
      });
    } else {
      entries.push({
        path: "CLAUDE.md",
        category: "prompt",
        note: "existing non-pointer file; you will choose skip/overwrite/merge during setup",
      });
    }
  }
  if (await exists(join(root, ".claude", "settings.json"))) {
    entries.push({
      path: ".claude/settings.json",
      category: "merge-json",
      note: "kept; airdy appends its keys/entries without overwriting yours",
    });
  }
  if (await exists(join(root, ".claude", "skills"))) {
    entries.push({
      path: ".claude/skills",
      category: "untouched",
      note: "left as-is unless you select skills (then you are asked first)",
    });
  }
  if (await exists(join(root, ".claude", "hooks"))) {
    entries.push({
      path: ".claude/hooks",
      category: "untouched",
      note: "airdy writes here only when a workflow module ships hook files",
    });
  }
  if (await exists(join(root, ".codex"))) {
    entries.push({
      path: ".codex/",
      category: "untouched",
      note: "airdy currently writes nothing here",
    });
  }
  return entries;
}

const CATEGORY_LABELS: Record<BrownfieldCategory, string> = {
  "merge-markdown": "merge (marker sections)",
  "merge-json": "merge (per-key append)",
  untouched: "untouched",
  prompt: "asks during setup",
};

export function describeBrownfield(entries: BrownfieldEntry[]): string {
  return entries
    .map(
      (e) => `  ${CATEGORY_LABELS[e.category].padEnd(24)} ${e.path} — ${e.note}`,
    )
    .join("\n");
}
