import { describe, it, expect } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCurated, CURATED_DATA_PATH } from "../../src/marketplace/curated.js";

describe("loadCurated", () => {
  it("loads the shipped snapshot and every entry has the required shape", () => {
    const entries = loadCurated();
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      expect(typeof e.name).toBe("string");
      expect(typeof e.description).toBe("string");
      expect(typeof e.source.repo).toBe("string");
      expect(typeof e.source.subdir).toBe("string");
      expect(Array.isArray(e.projectTypes)).toBe(true);
    }
  });

  it("exposes the shipped data path", () => {
    expect(CURATED_DATA_PATH).toMatch(/curated\.json$/);
  });

  it("throws a reinstall hint when the file is corrupt", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-curated-"));
    const bad = join(dir, "curated.json");
    await writeFile(bad, "{ not json");
    expect(() => loadCurated(bad)).toThrow(/reinstall/i);
    await rm(dir, { recursive: true, force: true });
  });

  it("throws when the JSON is not an array of valid entries", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-curated-"));
    const bad = join(dir, "curated.json");
    await writeFile(bad, JSON.stringify([{ name: "x" }]));
    expect(() => loadCurated(bad)).toThrow();
    await rm(dir, { recursive: true, force: true });
  });

  it("rejects an entry whose name would escape the skills dir", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-curated-"));
    const bad = join(dir, "curated.json");
    await writeFile(
      bad,
      JSON.stringify([
        { name: "../../evil", description: "d", source: { repo: "r/x", subdir: "s/x" }, projectTypes: ["web"] },
      ]),
    );
    expect(() => loadCurated(bad)).toThrow();
    await rm(dir, { recursive: true, force: true });
  });
});
