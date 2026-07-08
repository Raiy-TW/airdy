import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { multiselect } from "@clack/prompts";
import { runWizard } from "../../src/prompts/wizard.js";
import { SkillsMpQuotaError } from "../../src/marketplace/skillsmp.js";
import type {
  CuratedEntry,
  ProjectContext,
  SearchResult,
} from "../../src/types.js";
import type { UserConfig } from "../../src/config/user.js";

const mocks = vi.hoisted(() => {
  const queue: unknown[] = [];
  const CANCEL = Symbol("cancel");
  const next = () => Promise.resolve(queue.shift());
  return { queue, CANCEL, next };
});

vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: (v: unknown) => v === mocks.CANCEL,
  select: vi.fn(mocks.next),
  multiselect: vi.fn(mocks.next),
  confirm: vi.fn(mocks.next),
  text: vi.fn(mocks.next),
}));

const ctxStub: ProjectContext = {
  cwd: "/tmp/proj",
  isEmpty: false,
  isGitRepo: false,
  hasAgentsMd: false,
  hasClaudeMd: false,
  hasClaudeDir: false,
  hasAgentSetup: false,
  cli: { git: false, claude: true, codex: true, gh: false, npx: false },
};

const userConfigStub: UserConfig = {
  packages: {},
  preferences: {},
  presetSources: [],
};

beforeEach(() => {
  mocks.queue.length = 0;
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

const suggestions: CuratedEntry[] = [
  { name: "frontend-design", description: "UI", source: { repo: "anthropics/skills", subdir: "skills/frontend-design" }, projectTypes: ["web"] },
];

describe("runWizard skills step", () => {
  it("pre-selects curated suggestions and turns them into git refs", async () => {
    // prompt order: agents, projectType, workflows, skills-multiselect, git, launch
    mocks.queue.push(
      ["claude-code"],
      "web",
      ["none"],
      ["curated:frontend-design"], // skills multiselect
      "skip",                       // git select
      false,                        // single-agent launch confirm
    );
    const answers = await runWizard(ctxStub, userConfigStub, {}, {
      suggestions,
      search: async () => [],
    });
    // The skills multiselect must be *seeded* with the curated suggestion, not
    // merely reachable by a manual toggle. multiselect call order:
    // [0] agents, [1] workflows, [2] skills — assert the skills call's
    // initialValues carries the pre-selection (regression guard: an unseeded
    // build would pass [] here).
    const skillsCall = vi.mocked(multiselect).mock.calls[2][0];
    expect(skillsCall.initialValues).toContain("curated:frontend-design");
    expect(answers!.extraSkills).toEqual([
      { source: "git", repo: "anthropics/skills", subdir: "skills/frontend-design", name: "frontend-design" },
    ]);
  });

  it("shows and pre-selects only curated suggestions for the chosen project type", async () => {
    // Full snapshot carries both a backend skill and a web-only one; picking
    // "backend" must filter the web-only entry out of the skills step entirely
    // (spec §1: 建議項依 projectType 過濾), not just pre-check the wrong set.
    const mixed: CuratedEntry[] = [
      { name: "backend-skill", description: "API", source: { repo: "r/be", subdir: "s/be" }, projectTypes: ["backend"] },
      { name: "vercel-react-view-transitions", description: "web", source: { repo: "r/web", subdir: "s/web" }, projectTypes: ["web"] },
    ];
    mocks.queue.push(
      ["claude-code"],
      "backend",                   // projectType
      ["none"],
      ["curated:backend-skill"],   // skills multiselect (the seeded value)
      "skip",
      false,
    );
    const answers = await runWizard(ctxStub, userConfigStub, {}, {
      suggestions: mixed,
      search: async () => [],
    });
    const skillsCall = vi.mocked(multiselect).mock.calls[2][0];
    const optionValues = (skillsCall.options as { value: string }[]).map((o) => o.value);
    expect(optionValues).toContain("curated:backend-skill");
    expect(optionValues).not.toContain("curated:vercel-react-view-transitions");
    expect(skillsCall.initialValues).toEqual(["curated:backend-skill"]);
    // and the resolved refs carry only the backend entry
    expect(answers!.extraSkills).toEqual([
      { source: "git", repo: "r/be", subdir: "s/be", name: "backend-skill" },
    ]);
  });

  it("runs the search sub-flow and merges the chosen result", async () => {
    const result: SearchResult = { id: "o/s", name: "s", description: "d", repo: "github.com/o/s", stars: 3 };
    mocks.queue.push(
      ["claude-code"],
      "web",
      ["none"],
      ["curated:frontend-design", "__search__"], // pick suggestion + search
      "react",   // search query text
      ["o/s"],   // search-results multiselect (value = result.id)
      "",        // second search query (empty -> exit loop)
      "skip",
      false,
    );
    const answers = await runWizard(ctxStub, userConfigStub, {}, {
      suggestions,
      search: async () => [result],
    });
    const names = answers!.extraSkills.map((r) => r.name);
    expect(names).toContain("frontend-design");
    expect(names).toContain("s");
  });

  it("shows a hint and keeps going when the marketplace search hits the quota", async () => {
    mocks.queue.push(
      ["claude-code"],
      "web",
      ["none"],
      ["curated:frontend-design", "__search__"], // pick suggestion + search
      "react",   // search query text (loop ends after the throw)
      "skip",    // git select
      false,     // launch confirm
    );
    const answers = await runWizard(ctxStub, userConfigStub, {}, {
      suggestions,
      search: async () => {
        throw new SkillsMpQuotaError();
      },
    });
    // the wizard must not abort: curated ref still returned, no throw
    expect(answers).not.toBeNull();
    expect(answers!.extraSkills.map((r) => r.name)).toEqual(["frontend-design"]);
    // and the quota hint reached the user
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("quota"),
    );
  });
});
