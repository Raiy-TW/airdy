import { describe, it, expect } from "vitest";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergeCurated, refreshCurated } from "../../src/marketplace/refresh.js";
import { suggestFor } from "../../src/marketplace/providers.js";
import type { CuratedEntry } from "../../src/types.js";

const snap: CuratedEntry[] = [
  { name: "a", description: "old", source: { repo: "r/a", subdir: "s/a" }, projectTypes: ["web"] },
];

describe("mergeCurated", () => {
  it("dedups by name+source and lets fetched stars/new entries win", () => {
    const fetched: CuratedEntry[] = [
      { name: "a", description: "new", source: { repo: "r/a", subdir: "s/a" }, projectTypes: ["web"], stars: 42 },
      { name: "b", description: "", source: { repo: "r/b", subdir: "s/b" }, projectTypes: ["backend"] },
    ];
    const merged = mergeCurated(snap, fetched);
    expect(merged.find((e) => e.name === "a")?.stars).toBe(42);
    expect(merged.map((e) => e.name).sort()).toEqual(["a", "b"]);
  });
});

describe("refreshCurated", () => {
  const HOUR = 3600_000;

  it("returns the snapshot and writes a timestamped cache on a successful fetch", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    const fetched: CuratedEntry[] = [
      { name: "a", description: "new", source: { repo: "r/a", subdir: "s/a" }, projectTypes: ["web"], stars: 7 },
    ];
    const out = await refreshCurated(snap, {
      fetchImpl: async () => new Response(JSON.stringify(fetched), { status: 200 }),
      now: () => 1_000_000,
      cacheDir,
    });
    expect(out.find((e) => e.name === "a")?.stars).toBe(7);
    const cache = JSON.parse(await readFile(join(cacheDir, "curated-cache.json"), "utf8"));
    expect(cache.fetchedAt).toBe(1_000_000);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("falls back to the snapshot silently when the fetch fails", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    const out = await refreshCurated(snap, {
      fetchImpl: async () => { throw new Error("network down"); },
      now: () => 1,
      cacheDir,
    });
    expect(out).toEqual(snap);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("reuses a fresh (<24h) cache without fetching", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    const cached: CuratedEntry[] = [
      { name: "a", description: "cached", source: { repo: "r/a", subdir: "s/a" }, projectTypes: ["web"], stars: 99 },
    ];
    await writeFile(
      join(cacheDir, "curated-cache.json"),
      JSON.stringify({ fetchedAt: 0, entries: cached }),
    );
    let fetched = false;
    const out = await refreshCurated(snap, {
      fetchImpl: async () => { fetched = true; return new Response("[]", { status: 200 }); },
      now: () => HOUR, // 1h later — within 24h
      cacheDir,
    });
    expect(fetched).toBe(false);
    expect(out.find((e) => e.name === "a")?.stars).toBe(99);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("ignores a corrupt cache and falls back to the snapshot", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    await writeFile(join(cacheDir, "curated-cache.json"), "{ broken");
    const out = await refreshCurated(snap, {
      fetchImpl: async () => { throw new Error("no net"); },
      now: () => 1,
      cacheDir,
    });
    expect(out).toEqual(snap);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("degrades to the snapshot when a fresh cache entry is malformed (missing source)", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    // Parses as JSON, fetchedAt is a number, entries is an array — but the
    // single entry has no `source`, so mergeCurated's key() would throw.
    await writeFile(
      join(cacheDir, "curated-cache.json"),
      JSON.stringify({ fetchedAt: 0, entries: [{ name: "x", description: "d", projectTypes: ["web"] }] }),
    );
    const out = await refreshCurated(snap, {
      fetchImpl: async () => { throw new Error("no net"); },
      now: () => HOUR, // within 24h — would hit the cache fast-path
      cacheDir,
    });
    expect(out).toEqual(snap);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("rejects a fresh cache whose entry carries a traversal name (drops to snapshot)", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    // Well-formed shape EXCEPT the name would escape .agents/skills — an unsafe
    // name must fail isCuratedEntry so a poisoned cache never reaches install.
    await writeFile(
      join(cacheDir, "curated-cache.json"),
      JSON.stringify({
        fetchedAt: 0,
        entries: [
          { name: "../../evil", description: "d", source: { repo: "r/x", subdir: "s/x" }, projectTypes: ["web"] },
        ],
      }),
    );
    const out = await refreshCurated(snap, {
      fetchImpl: async () => { throw new Error("no net"); },
      now: () => HOUR, // within 24h — would hit the cache fast-path
      cacheDir,
    });
    expect(out).toEqual(snap);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("bounds the wait via timeout and degrades to the snapshot on abort", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    const start = Date.now();
    const out = await refreshCurated(snap, {
      // Never resolves on its own; only settles when the abort signal fires.
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      now: () => 1,
      cacheDir,
      timeoutMs: 20,
    });
    expect(out).toEqual(snap);
    expect(Date.now() - start).toBeLessThan(1000);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("filters malformed entries out of a fetched feed and keeps the good ones", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    const good: CuratedEntry = {
      name: "g", description: "d", source: { repo: "r/g", subdir: "s/g" }, projectTypes: ["backend"],
    };
    // Well-formed enough for mergeCurated's key() (has source) but MISSING
    // projectTypes — the exact shape that later crashes suggestFor if kept.
    const bad = { name: "b", description: "d", source: { repo: "r/b", subdir: "s/b" } };
    const out = await refreshCurated(snap, {
      fetchImpl: async () => new Response(JSON.stringify([good, bad]), { status: 200 }),
      now: () => 1_000_000,
      cacheDir,
    });
    expect(out.map((e) => e.name).sort()).toEqual(["a", "g"]); // bad dropped
    // the persisted cache is sanitized too — no malformed entry lingers
    const cache = JSON.parse(await readFile(join(cacheDir, "curated-cache.json"), "utf8"));
    expect(cache.entries.map((e: CuratedEntry) => e.name)).toEqual(["g"]);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("returns a set safe for suggestFor even when the feed carries a malformed entry", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    const good: CuratedEntry = {
      name: "g", description: "d", source: { repo: "r/g", subdir: "s/g" }, projectTypes: ["backend"],
    };
    const bad = { name: "b", description: "d", source: { repo: "r/b", subdir: "s/b" } };
    const merged = await refreshCurated(snap, {
      fetchImpl: async () => new Response(JSON.stringify([good, bad]), { status: 200 }),
      now: () => 1,
      cacheDir,
    });
    // end-to-end: suggestFor does e.projectTypes.includes(...) on every entry;
    // a kept malformed entry would throw a TypeError and abort the wizard.
    expect(() => suggestFor("backend", merged)).not.toThrow();
    expect(suggestFor("backend", merged).map((e) => e.name)).toEqual(["g"]);
    await rm(cacheDir, { recursive: true, force: true });
  });

  it("refetches when the cache is stale (>24h) and rewrites it with fresh data", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "airdy-cache-"));
    const stale: CuratedEntry[] = [
      { name: "a", description: "stale", source: { repo: "r/a", subdir: "s/a" }, projectTypes: ["web"], stars: 1 },
    ];
    await writeFile(
      join(cacheDir, "curated-cache.json"),
      JSON.stringify({ fetchedAt: 0, entries: stale }),
    );
    const fresh: CuratedEntry[] = [
      { name: "a", description: "fresh", source: { repo: "r/a", subdir: "s/a" }, projectTypes: ["web"], stars: 500 },
    ];
    const now = 25 * HOUR; // 25h after fetchedAt:0 — stale
    const out = await refreshCurated(snap, {
      fetchImpl: async () => new Response(JSON.stringify(fresh), { status: 200 }),
      now: () => now,
      cacheDir,
    });
    expect(out.find((e) => e.name === "a")?.stars).toBe(500);
    const cache = JSON.parse(await readFile(join(cacheDir, "curated-cache.json"), "utf8"));
    expect(cache.fetchedAt).toBe(now);
    expect(cache.entries[0].stars).toBe(500);
    await rm(cacheDir, { recursive: true, force: true });
  });
});
