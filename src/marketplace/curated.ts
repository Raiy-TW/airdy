import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { CuratedEntry } from "../types.js";
import { isSafeSkillName } from "../skills/package.js";

// dist/marketplace/curated.js and src/marketplace/curated.ts both resolve the
// snapshot relative to the repo/package root: ../../data/curated.json.
const HERE = dirname(fileURLToPath(import.meta.url));
export const CURATED_DATA_PATH = join(HERE, "..", "..", "data", "curated.json");

const CORRUPT_MSG =
  "data/curated.json is missing or corrupt. Reinstall airdy (npm i -g airdy@latest, or clear the npx cache) to restore the bundled skill snapshot.";

function isEntry(v: unknown): v is CuratedEntry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  const src = e.source as Record<string, unknown> | undefined;
  return (
    typeof e.name === "string" &&
    // reject a name that would escape .agents/skills on install (defense in
    // depth: the bundled snapshot is trusted, but validate it like any feed)
    isSafeSkillName(e.name) &&
    typeof e.description === "string" &&
    typeof src === "object" &&
    src !== null &&
    typeof src.repo === "string" &&
    typeof src.subdir === "string" &&
    Array.isArray(e.projectTypes)
  );
}

export function loadCurated(dataPath: string = CURATED_DATA_PATH): CuratedEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(dataPath, "utf8"));
  } catch {
    throw new Error(CORRUPT_MSG);
  }
  if (!Array.isArray(parsed) || !parsed.every(isEntry)) {
    throw new Error(CORRUPT_MSG);
  }
  return parsed as CuratedEntry[];
}
