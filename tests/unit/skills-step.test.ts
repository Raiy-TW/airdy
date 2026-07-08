import { describe, it, expect } from "vitest";
import {
  buildSkillOptions,
  partitionSkillSelection,
  curatedToRef,
  SEARCH_SENTINEL,
  GIT_URL_SENTINEL,
} from "../../src/prompts/skills-step.js";
import type { CuratedEntry } from "../../src/types.js";

const suggestions: CuratedEntry[] = [
  { name: "frontend-design", description: "UI", source: { repo: "anthropics/skills", subdir: "skills/frontend-design" }, projectTypes: ["web"], stars: 1200 },
];

describe("buildSkillOptions", () => {
  it("lists suggestions (pre-selected) + user packages + two sentinels", () => {
    const { options, initialValues } = buildSkillOptions(suggestions, {
      "my-pkg": { description: "mine", skills: [] },
    });
    expect(options.map((o) => o.value)).toEqual([
      "curated:frontend-design",
      "pkg:my-pkg",
      SEARCH_SENTINEL,
      GIT_URL_SENTINEL,
    ]);
    expect(initialValues).toEqual(["curated:frontend-design"]);
    expect(options[0].hint).toContain("★");
  });
});

describe("curatedToRef", () => {
  it("maps a curated entry to a git ref with explicit name", () => {
    expect(curatedToRef(suggestions[0])).toEqual({
      source: "git",
      repo: "anthropics/skills",
      subdir: "skills/frontend-design",
      name: "frontend-design",
    });
  });
});

describe("partitionSkillSelection", () => {
  it("splits packages, curated refs, and the two sentinels", () => {
    const out = partitionSkillSelection(
      ["curated:frontend-design", "pkg:my-pkg", SEARCH_SENTINEL, GIT_URL_SENTINEL],
      suggestions,
    );
    expect(out.skillPackages).toEqual(["my-pkg"]);
    expect(out.curatedRefs).toEqual([curatedToRef(suggestions[0])]);
    expect(out.wantSearch).toBe(true);
    expect(out.wantGitUrl).toBe(true);
  });

  it("ignores an unknown curated name", () => {
    const out = partitionSkillSelection(["curated:ghost"], suggestions);
    expect(out.curatedRefs).toEqual([]);
  });
});
