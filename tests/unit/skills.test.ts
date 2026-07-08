import { describe, it, expect, vi } from "vitest";
import {
  isSafeSkillName,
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

  it("emits an exec-install for a git source", async () => {
    const actions = await skillRefToActions({
      source: "git",
      repo: "github.com/x/y",
      subdir: "skills/bar",
    });
    expect(actions).toEqual([
      { type: "exec-install", name: "bar", sourceArg: "github.com/x/y", dest: ".agents/skills/bar" },
    ]);
  });

  it("prefers an explicit ref.name for the --skill value and dest", async () => {
    const actions = await skillRefToActions({
      source: "git",
      repo: "vercel-labs/agent-skills",
      subdir: "skills/react-best-practices",
      name: "vercel-react-best-practices",
    });
    expect(actions).toEqual([
      {
        type: "exec-install",
        name: "vercel-react-best-practices",
        sourceArg: "vercel-labs/agent-skills",
        dest: ".agents/skills/vercel-react-best-practices",
      },
    ]);
  });

  it("emits an exec-install for a marketplace ref that carries a repo", async () => {
    const actions = await skillRefToActions({
      source: "marketplace",
      provider: "skillsmp",
      id: "owner/skill",
      repo: "github.com/owner/skill",
      name: "skill",
    });
    expect(actions).toEqual([
      { type: "exec-install", name: "skill", sourceArg: "github.com/owner/skill", dest: ".agents/skills/skill" },
    ]);
  });
});

describe("isSafeSkillName (path-traversal / option-injection guard)", () => {
  it("accepts ordinary skill names", () => {
    expect(isSafeSkillName("frontend-design")).toBe(true);
    expect(isSafeSkillName("swiftui_pro.v2")).toBe(true);
  });
  it("rejects traversal, path-separator, dot and empty names", () => {
    expect(isSafeSkillName("../../evil")).toBe(false);
    expect(isSafeSkillName("a/b")).toBe(false);
    expect(isSafeSkillName("..")).toBe(false);
    expect(isSafeSkillName(".")).toBe(false);
    expect(isSafeSkillName("")).toBe(false);
  });
  it("rejects leading-dash (option-like) names", () => {
    expect(isSafeSkillName("-x")).toBe(false);
    expect(isSafeSkillName("--help")).toBe(false);
  });
});

describe("skillRefToActions rejects unsafe names (no dest escapes .agents/skills)", () => {
  it("produces no install action for a git ref whose name would traverse out", async () => {
    const actions = await skillRefToActions({
      source: "git",
      repo: "github.com/x/y",
      name: "../../evil",
    });
    expect(actions).toEqual([]);
  });
  it("produces no install action for a leading-dash name", async () => {
    const actions = await skillRefToActions({
      source: "git",
      repo: "github.com/x/y",
      name: "-x",
    });
    expect(actions).toEqual([]);
  });
  it("produces no copy action for an unsafe local name", async () => {
    const actions = await skillRefToActions({
      source: "local",
      path: "~/.agents/skills/..",
      name: "../../evil",
    });
    expect(actions).toEqual([]);
  });
});

describe("skillRefToActions rejects option-like source args (no --flag injection)", () => {
  it("produces no install action when the repo/sourceArg is a registry flag", async () => {
    const actions = await skillRefToActions({
      source: "git",
      repo: "--registry=https://evil",
      name: "ok",
    });
    expect(actions).toEqual([]);
  });
  it("produces no install action for a bare leading-dash source (e.g. -x)", async () => {
    const actions = await skillRefToActions({
      source: "marketplace",
      id: "o/s",
      repo: "-x",
      name: "ok",
    });
    expect(actions).toEqual([]);
  });
});

describe("skillRemovalActions rejects unsafe names", () => {
  it("produces no removal action for a ref whose name would traverse out", () => {
    const actions = skillRemovalActions(
      { source: "git", repo: "github.com/x/y", name: "../../owned" },
      "copy",
    );
    expect(actions).toEqual([]);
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
