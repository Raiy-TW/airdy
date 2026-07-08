import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlan, describePlan } from "../../src/plan/builder.js";
import type {
  Answers,
  ProjectContext,
  SkillsPackage,
} from "../../src/types.js";

let skillSrc: string;
beforeEach(async () => {
  skillSrc = await mkdtemp(join(tmpdir(), "airdy-skillsrc-"));
  await mkdir(join(skillSrc, "demo"), { recursive: true });
  await writeFile(
    join(skillSrc, "demo", "SKILL.md"),
    "---\nname: demo\n---\nhi",
  );
});
afterEach(async () => {
  await rm(skillSrc, { recursive: true, force: true });
});

function answers(over: Partial<Answers> = {}): Answers {
  return {
    agents: ["claude-code", "codex"],
    launchAgent: "claude-code",
    projectType: "minimal",
    workflows: ["superpowers"],
    skillPackages: ["core"],
    extraSkills: [],
    git: { kind: "init", branch: "main" },
    linkMode: "link",
    ...over,
  };
}

function deps(): {
  projectName: string;
  packages: Record<string, SkillsPackage>;
  modules: {};
  ownedPaths: string[];
} {
  return {
    projectName: "demo-proj",
    packages: {
      core: {
        description: "c",
        skills: [{ source: "local", path: join(skillSrc, "demo") }],
      },
    },
    modules: {},
    ownedPaths: [],
  };
}
const ctx = {} as ProjectContext;

describe("buildPlan", () => {
  it("emits the full file-output matrix in dependency order", async () => {
    const plan = await buildPlan(answers(), ctx, deps());
    const paths = plan.map((a) => {
      if (a.type === "copy-dir") return `${a.from}->${a.to}`;
      if (a.type === "exec-install") return `npx skills add ${a.sourceArg} --skill ${a.name}`;
      return a.path;
    });
    expect(paths).toContain("AGENTS.md");
    expect(paths).toContain(".gitignore");
    expect(paths).toContain("CLAUDE.md");
    expect(paths).toContain("agentsetup.json");
    expect(
      plan.some(
        (a) =>
          a.type === "merge-markdown" &&
          a.marker === "airdy:workflow:superpowers",
      ),
    ).toBe(true);
    expect(
      plan.some(
        (a) =>
          a.type === "copy-dir" && a.to === join(".agents", "skills", "demo"),
      ),
    ).toBe(true);
    // .claude/skills symlink must come after the skill copy-dir
    const skillIdx = plan.findIndex(
      (a) =>
        a.type === "copy-dir" && a.to === join(".agents", "skills", "demo"),
    );
    const linkIdx = plan.findIndex(
      (a) => a.type === "symlink" && a.path === ".claude/skills",
    );
    expect(linkIdx).toBeGreaterThan(skillIdx);
  });

  it("drops .claude/* writes when claude-code is not selected", async () => {
    const plan = await buildPlan(
      answers({ agents: ["codex"], launchAgent: "codex" }),
      ctx,
      deps(),
    );
    expect(
      plan.some((a) => ("path" in a ? a.path.startsWith(".claude") : false)),
    ).toBe(false);
    expect(plan.some((a) => "path" in a && a.path === "CLAUDE.md")).toBe(false);
  });

  it("omits .gitignore when git action is skip", async () => {
    const plan = await buildPlan(
      answers({ git: { kind: "skip" } }),
      ctx,
      deps(),
    );
    expect(plan.some((a) => "path" in a && a.path === ".gitignore")).toBe(
      false,
    );
  });
});

describe("describePlan", () => {
  it("renders one line per action", async () => {
    const plan = await buildPlan(answers(), ctx, deps());
    const text = describePlan(plan);
    expect(text.split("\n").length).toBe(plan.length);
    expect(text).toContain("AGENTS.md");
  });

  it("renders a non-empty install line for an exec-install action", () => {
    const text = describePlan([
      {
        type: "exec-install",
        name: "frontend-design",
        sourceArg: "anthropics/skills",
        dest: ".agents/skills/frontend-design",
      },
    ]);
    expect(text).toContain("install");
    expect(text).toContain("frontend-design");
    expect(text).toContain("anthropics/skills");
    expect(text.trim()).not.toBe("");
  });
});
