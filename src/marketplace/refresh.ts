import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CuratedEntry } from "../types.js";
import { isSafeSkillName } from "../skills/package.js";

const CACHE_FILE = "curated-cache.json";
const CACHE_TTL_MS = 24 * 3600_000; // 24h
const DEFAULT_TIMEOUT_MS = 2000;
// Anonymous, unauthenticated aggregate feed. Replaced by the cache on reuse.
const CURATED_FEED_URL = "https://skillsmp.com/api/v1/skills/curated";

export interface RefreshDeps {
  fetchImpl: typeof fetch;
  now: () => number;
  cacheDir: string;
  timeoutMs?: number;
}

interface CacheShape {
  fetchedAt: number;
  entries: CuratedEntry[];
}

function key(e: CuratedEntry): string {
  return `${e.name}|${e.source.repo}|${e.source.subdir}`;
}

// Guards cache/feed data (schema drift, half-hand-edits, concurrent-write
// races) so key() never dereferences a missing `source`.
function isCuratedEntry(v: unknown): v is CuratedEntry {
  if (typeof v !== "object" || v === null) return false;
  const e = v as Record<string, unknown>;
  const src = e.source as Record<string, unknown> | undefined;
  return (
    typeof e.name === "string" &&
    // an unsafe name would traverse out of .agents/skills on install; treat the
    // whole entry as malformed so a poisoned feed/cache never reaches an install
    isSafeSkillName(e.name) &&
    typeof e.description === "string" &&
    typeof src === "object" &&
    src !== null &&
    typeof src.repo === "string" &&
    typeof src.subdir === "string" &&
    Array.isArray(e.projectTypes)
  );
}

// Snapshot is the floor; fetched entries win on collision and add new ones.
export function mergeCurated(
  snapshot: CuratedEntry[],
  fetched: CuratedEntry[],
): CuratedEntry[] {
  const byKey = new Map<string, CuratedEntry>();
  for (const e of snapshot) byKey.set(key(e), e);
  for (const e of fetched) byKey.set(key(e), e);
  return [...byKey.values()];
}

async function readCache(cacheDir: string): Promise<CacheShape | null> {
  try {
    const raw = await readFile(join(cacheDir, CACHE_FILE), "utf8");
    const parsed = JSON.parse(raw) as CacheShape;
    if (
      typeof parsed.fetchedAt !== "number" ||
      !Array.isArray(parsed.entries) ||
      !parsed.entries.every(isCuratedEntry)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null; // missing, corrupt, or malformed cache is ignored
  }
}

// Best-effort: never throws. On any failure returns the offline snapshot.
export async function refreshCurated(
  snapshot: CuratedEntry[],
  deps: RefreshDeps,
): Promise<CuratedEntry[]> {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cached = await readCache(deps.cacheDir);
  if (cached && deps.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return mergeCurated(snapshot, cached.entries);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await deps.fetchImpl(CURATED_FEED_URL, { signal: controller.signal });
    if (!res.ok) return snapshot;
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) return snapshot;
    // Validate per-entry, symmetric with the cache-read path: an entry with a
    // valid `source` but missing/malformed `projectTypes` would survive
    // mergeCurated's key() and later crash suggestFor() (e.projectTypes.includes)
    // outside main's try/catch — aborting the wizard AFTER the user answered.
    // Filtering here upholds the "degrade silently to snapshot" guarantee and
    // (post name-guard) also sanitizes a poisoned feed.
    const fetched = (raw as unknown[]).filter(isCuratedEntry);
    const merged = mergeCurated(snapshot, fetched);
    await mkdir(deps.cacheDir, { recursive: true });
    await writeFile(
      join(deps.cacheDir, CACHE_FILE),
      JSON.stringify({ fetchedAt: deps.now(), entries: fetched } satisfies CacheShape),
    );
    return merged;
  } catch {
    return snapshot; // timeout / network / parse errors all degrade silently
  } finally {
    clearTimeout(timer);
  }
}
