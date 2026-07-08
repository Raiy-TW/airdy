import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, readFile, mkdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../../src/main.js";
import type { ExecFn } from "../../src/types.js";

// full-file mock: any clack prompt reached during a --yes run is a bug (the
// non-interactive path must never enter the wizard or the search sub-flow).
// Mirrors tests/integration/brownfield.test.ts's "must not be reached" pattern.
vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: () => false,
  confirm: vi.fn(async () => {
    throw new Error("confirm must not be reached");
  }),
  select: vi.fn(async () => {
    throw new Error("select must not be reached");
  }),
  multiselect: vi.fn(async () => {
    throw new Error("multiselect must not be reached");
  }),
  text: vi.fn(async () => {
    throw new Error("text must not be reached");
  }),
}));

let root: string;
let home: string;

// Fake `npx skills add`: create the skill dir so the install "lands". Fake
// `skills-ref validate`: succeed. Everything else: succeed no-op.
const fakeExec: ExecFn = async (_cmd, args, opts) => {
  if (args[0] === "skills" && args[1] === "add") {
    const nameIdx = args.indexOf("--skill") + 1;
    const name = args[nameIdx];
    await mkdir(join(opts.cwd, ".agents", "skills", name), { recursive: true });
    await writeFile(
      join(opts.cwd, ".agents", "skills", name, "SKILL.md"),
      `---\nname: ${name}\n---\nbody`,
    );
  }
  return { code: 0, stdout: "", stderr: "" };
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-mkt-"));
  home = await mkdtemp(join(tmpdir(), "airdy-mkt-home-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("marketplace install → state → adjust remove", () => {
  it("installs a git-URL skill via exec-install and records it in state (dir, installedSkills, ownedPaths)", async () => {
    // 1. non-interactive setup that installs one skill by git URL
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["claude-code"],
        projectType: "web",
        workflows: ["none"],
        skillPackages: [],
        extraSkills: [
          { source: "git", repo: "anthropics/skills", subdir: "skills/frontend-design", name: "frontend-design" },
        ],
        git: { kind: "skip" },
        linkMode: "link",
      }),
    );
    const code = await main(["--yes", "--config", "answers.json"], root, { home, exec: fakeExec });
    expect(code).toBe(0);

    // skill landed
    expect(
      await readFile(join(root, ".agents/skills/frontend-design/SKILL.md"), "utf8"),
    ).toContain("body");
    // recorded in state
    const state = JSON.parse(await readFile(join(root, "agentsetup.json"), "utf8"));
    expect(state.installedSkills).toEqual([
      { name: "frontend-design", source: "anthropics/skills" },
    ]);
    expect(state.ownedPaths).toContain(".agents/skills/frontend-design");
  });

  it("--yes repair reinstalls a missing installed-skill dir idempotently", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["claude-code"], projectType: "web", workflows: ["none"],
        skillPackages: [],
        extraSkills: [{ source: "git", repo: "anthropics/skills", subdir: "skills/frontend-design", name: "frontend-design" }],
        git: { kind: "skip" }, linkMode: "link",
      }),
    );
    await main(["--yes", "--config", "answers.json"], root, { home, exec: fakeExec });
    await rm(join(root, ".agents/skills/frontend-design"), { recursive: true, force: true });
    // repair: no --config, reads state.installedSkills
    const code = await main(["--yes"], root, { home, exec: fakeExec });
    expect(code).toBe(0);
    expect((await stat(join(root, ".agents/skills/frontend-design"))).isDirectory()).toBe(true);
  });

  it("--yes never enters the wizard or search sub-flow (no clack prompt reached)", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["claude-code"], projectType: "web", workflows: ["none"],
        skillPackages: [],
        extraSkills: [{ source: "git", repo: "anthropics/skills", subdir: "skills/frontend-design", name: "frontend-design" }],
        git: { kind: "skip" }, linkMode: "link",
      }),
    );
    // loadAnswersFromConfig short-circuits the whole wizard/search path; if any
    // clack prompt (search's `text`, or the wizard's `select`/`multiselect`)
    // were reached, the mock above would throw and this await would reject.
    const code = await main(["--yes", "--config", "answers.json"], root, { home, exec: fakeExec });
    expect(code).toBe(0);

    const state = JSON.parse(await readFile(join(root, "agentsetup.json"), "utf8"));
    expect(state.installedSkills).toEqual([
      { name: "frontend-design", source: "anthropics/skills" },
    ]);
  });
});
