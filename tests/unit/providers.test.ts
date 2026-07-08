import { describe, it, expect } from "vitest";
import { suggestFor, curatedProvider } from "../../src/marketplace/providers.js";
import type { CuratedEntry } from "../../src/types.js";

const entries: CuratedEntry[] = [
  { name: "a", description: "", source: { repo: "r/a", subdir: "s/a" }, projectTypes: ["web", "desktop"] },
  { name: "b", description: "", source: { repo: "r/b", subdir: "s/b" }, projectTypes: ["backend"] },
];

describe("suggestFor", () => {
  it("filters entries by project type", () => {
    expect(suggestFor("web", entries).map((e) => e.name)).toEqual(["a"]);
    expect(suggestFor("backend", entries).map((e) => e.name)).toEqual(["b"]);
    expect(suggestFor("minimal", entries)).toEqual([]);
  });
});

describe("curatedProvider", () => {
  it("suggest delegates to suggestFor", () => {
    expect(curatedProvider(entries).suggest("desktop").map((e) => e.name)).toEqual(["a"]);
  });
});
