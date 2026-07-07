import { describe, it, expect, vi } from "vitest";
import {
  resolveSkillRefs,
  skillName,
  skillRefToActions,
  skillRemovalActions,
} from "../../src/skills/package.js";
import type { SkillRef, SkillsPackage } from "../../src/types.js";

const packages: Record<string, SkillsPackage> = {
  core: {
    description: "core",
    skills: [{ source: "local", path: "~/.agents/skills/foo" }],
  },
  web: {
    description: "web",
    skills: [{ source: "git", repo: "github.com/x/y", subdir: "skills/bar" }],
  },
};

describe("resolveSkillRefs", () => {
  it("flattens selected packages plus extra skills and de-dups", () => {
    const extra: SkillRef[] = [
      { source: "local", path: "~/.agents/skills/foo" },
    ];
    const refs = resolveSkillRefs(["core", "web"], packages, extra);
    expect(refs).toHaveLength(2); // foo (deduped) + bar
  });
});

describe("skillName", () => {
  it("derives the dir name from local path basename", () => {
    expect(
      skillName({ source: "local", path: "~/.agents/skills/swiftui-pro" }),
    ).toBe("swiftui-pro");
  });
  it("derives the dir name from git subdir basename", () => {
    expect(
      skillName({
        source: "git",
        repo: "github.com/x/y",
        subdir: "skills/bar",
      }),
    ).toBe("bar");
  });
});

describe("skillRefToActions", () => {
  it("emits a copy-dir into .agents/skills for a local source with ~ expansion", async () => {
    const actions = await skillRefToActions({
      source: "local",
      path: "~/.agents/skills/foo",
    });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "copy-dir",
      to: ".agents/skills/foo",
    });
    expect((actions[0] as { from: string }).from).not.toContain("~");
  });

  it("returns no actions for a marketplace source (POST-MVP)", async () => {
    const actions = await skillRefToActions({
      source: "marketplace",
      provider: "skillsmp",
      id: "o/s",
    });
    expect(actions).toEqual([]);
  });

  it("returns no actions for a git source and warns it is deferred to post-MVP", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const actions = await skillRefToActions({
        source: "git",
        repo: "github.com/x/y",
        subdir: "skills/bar",
      });
      expect(actions).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      const message = warnSpy.mock.calls[0]![0] as string;
      expect(message).toContain("bar");
      expect(message).toContain("github.com/x/y");
      expect(message).toMatch(/post-mvp/i);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe("skillRemovalActions", () => {
  it("link mode removes only .agents/skills/<name>, compared to the expanded source", () => {
    const actions = skillRemovalActions(
      { source: "local", path: "~/.agents/skills/foo" },
      "link",
    );
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "remove-dir",
      path: ".agents/skills/foo",
    });
    expect((actions[0] as { compareTo?: string }).compareTo).not.toContain("~");
  });

  it("copy mode removes the .claude copy first, compared against the .agents dir", () => {
    const actions = skillRemovalActions(
      { source: "local", path: "~/.agents/skills/foo" },
      "copy",
    );
    expect(actions).toHaveLength(2);
    expect(actions[0]).toEqual({
      type: "remove-dir",
      path: ".claude/skills/foo",
      compareTo: ".agents/skills/foo",
    });
    expect(actions[1]).toMatchObject({
      type: "remove-dir",
      path: ".agents/skills/foo",
    });
  });

  it("a git-source ref has no local reference dir (compareTo undefined -> will prompt)", () => {
    const actions = skillRemovalActions(
      { source: "git", repo: "github.com/x/y", subdir: "skills/bar" },
      "link",
    );
    expect(actions).toEqual([
      { type: "remove-dir", path: ".agents/skills/bar", compareTo: undefined },
    ]);
  });
});
