import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile, lstat, readlink, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, executeAdjust } from "../../src/main.js";
import { readState, repairAnswers } from "../../src/state/agentsetup.js";
import { detectContext } from "../../src/context.js";
import { loadModule } from "../../src/workflows/module.js";
import { mergeMarkdown } from "../../src/merge/markdown.js";
import { confirm, select } from "@clack/prompts";
import type { AgentSetupState, Answers, ExecFn } from "../../src/types.js";

// Interactive-removal mock: only the end-to-end deselect test below drives
// prompts; every other test here runs non-interactive (interactive:false) and
// never touches these. Deliberately NOT the throw-on-any-prompt mock used by
// marketplace.test.ts — a git-sourced skill removal has no local source to
// diff against, so resolveRemoveDir returns needs-user and this path MUST
// reach promptRemove and answer it (select -> "remove").
vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: () => false,
  select: vi.fn(),
  multiselect: vi.fn(),
  confirm: vi.fn(),
  text: vi.fn(),
}));

// Fake `npx skills add`: materialize .agents/skills/<name> so the install
// "lands" without the real network (CI never calls the real `npx skills`).
const fakeExec: ExecFn = async (_cmd, args, opts) => {
  if (args[0] === "skills" && args[1] === "add") {
    const name = args[args.indexOf("--skill") + 1];
    await mkdir(join(opts.cwd, ".agents", "skills", name), { recursive: true });
    await writeFile(
      join(opts.cwd, ".agents", "skills", name, "SKILL.md"),
      `---\nname: ${name}\n---\nbody`,
    );
  }
  return { code: 0, stdout: "", stderr: "" };
};

let root: string;
let home: string;
let skillSrc: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-adj-it-"));
  home = await mkdtemp(join(tmpdir(), "airdy-adj-it-home-"));
  skillSrc = await mkdtemp(join(tmpdir(), "airdy-adj-it-src-"));
  await mkdir(join(skillSrc, "demo-skill"), { recursive: true });
  await writeFile(join(skillSrc, "demo-skill", "SKILL.md"), "---\nname: demo-skill\n---\nbody");
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  await rm(skillSrc, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function setupWithModule() {
  // workflow-module fixture carrying files + hooks + docs (wizard.test.ts shape)
  const presetSrc = await mkdtemp(join(tmpdir(), "airdy-adj-preset-"));
  const modDir = join(presetSrc, "verify-loop");
  await mkdir(join(modDir, "files", ".claude", "hooks"), { recursive: true });
  await writeFile(
    join(modDir, "module.json"),
    JSON.stringify({
      name: "verify-loop",
      description: "d",
      agents: ["claude-code"],
      platforms: ["darwin", "linux"],
    }),
  );
  await writeFile(
    join(modDir, "hooks.json"),
    JSON.stringify({ hooks: { Stop: [{ id: "airdy-verify" }] } }),
  );
  await writeFile(join(modDir, "docs.md"), "## Verify Loop\nsection");
  await writeFile(join(modDir, "files", ".claude", "hooks", "verify.sh"), "#!/bin/sh\necho ok\n");
  await mkdir(join(home, ".config", "airdy"), { recursive: true });
  await writeFile(
    join(home, ".config", "airdy", "config.json"),
    JSON.stringify({ presetSources: [presetSrc] }),
  );
  // pre-existing user hook that must survive the removal
  await mkdir(join(root, ".claude"), { recursive: true });
  await writeFile(
    join(root, ".claude", "settings.json"),
    JSON.stringify({ hooks: { Stop: [{ id: "user-hook" }] } }),
  );
  await writeFile(
    join(root, "answers.json"),
    JSON.stringify({
      agents: ["claude-code"],
      projectType: "minimal",
      workflows: ["verify-loop"],
      git: { kind: "skip" },
    }),
  );
  expect(await main(["--yes", "--config", "answers.json"], root, { home })).toBe(0);
  return { presetSrc, modDir };
}

describe("integration: adjust mode", () => {
  it("workflow deselection removes marker, hooks, and files, and prunes ownedPaths", async () => {
    const { presetSrc, modDir } = await setupWithModule();
    const state = (await readState(root))!;
    expect(state.ownedPaths).toContain(join(".claude", "hooks", "verify.sh"));

    const ctx = await detectContext(root);
    const answers: Answers = { ...repairAnswers(state), workflows: ["none"] };
    const modules = { "verify-loop": await loadModule(modDir) };
    const outcome = await executeAdjust(
      state, answers, ctx, root,
      { packages: {}, modules },
      { interactive: false, dryRun: false },
    );
    expect(outcome.code).toBe(0);

    const agentsMd = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agentsMd).not.toContain("airdy:workflow:verify-loop");
    const settings = JSON.parse(await readFile(join(root, ".claude", "settings.json"), "utf8"));
    expect(settings.hooks.Stop.map((h: { id: string }) => h.id)).toEqual(["user-hook"]);
    await expect(lstat(join(root, ".claude", "hooks", "verify.sh"))).rejects.toThrow();

    const after = (await readState(root))!;
    expect(after.workflows).toEqual(["none"]);
    expect(after.ownedPaths).not.toContain(join(".claude", "hooks", "verify.sh"));
    await rm(presetSrc, { recursive: true, force: true });
  });

  it("--yes-style non-interactive adjust skips an edited marker and reports it", async () => {
    const { presetSrc, modDir } = await setupWithModule();
    // hand-edit the docs section airdy installed
    const agentsMd = await readFile(join(root, "AGENTS.md"), "utf8");
    await writeFile(
      join(root, "AGENTS.md"),
      agentsMd.replace("## Verify Loop\nsection", "## Verify Loop\nuser edited"),
    );
    const state = (await readState(root))!;
    const ctx = await detectContext(root);
    const answers: Answers = { ...repairAnswers(state), workflows: ["none"] };
    const modules = { "verify-loop": await loadModule(modDir) };
    const outcome = await executeAdjust(
      state, answers, ctx, root,
      { packages: {}, modules },
      { interactive: false, dryRun: false },
    );
    expect(outcome.code).toBe(0);
    // marker kept (skip), and the skip was reported
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toContain("user edited");
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("Skipped (needs manual review)"),
    );
    await rm(presetSrc, { recursive: true, force: true });
  });

  it("link -> copy migration succeeds; copy -> link with drift asks (skips under --yes)", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["claude-code"],
        projectType: "minimal",
        workflows: ["none"],
        extraSkills: [{ source: "local", path: join(skillSrc, "demo-skill") }],
        git: { kind: "skip" },
      }),
    );
    expect(await main(["--yes", "--config", "answers.json"], root, { home })).toBe(0);
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(true);

    // link -> copy
    const state1 = (await readState(root))!;
    const ctx = await detectContext(root);
    const toCopy: Answers = { ...repairAnswers(state1), linkMode: "copy" };
    const out1 = await executeAdjust(
      state1, toCopy, ctx, root,
      { packages: {}, modules: {} },
      { interactive: false, dryRun: false },
    );
    expect(out1.code).toBe(0);
    expect((await lstat(join(root, ".claude/skills"))).isDirectory()).toBe(true);
    expect(
      await readFile(join(root, ".claude/skills/demo-skill/SKILL.md"), "utf8"),
    ).toContain("body");
    expect((await readState(root))!.linkMode).toBe("copy");

    // drift, then copy -> link: skipped non-interactively, old mode kept
    await writeFile(join(root, ".claude/skills/demo-skill/SKILL.md"), "local edit");
    const state2 = (await readState(root))!;
    const toLink: Answers = { ...repairAnswers(state2), linkMode: "link" };
    const out2 = await executeAdjust(
      state2, toLink, ctx, root,
      { packages: {}, modules: {} },
      { interactive: false, dryRun: false },
    );
    expect(out2.code).toBe(0);
    expect((await lstat(join(root, ".claude/skills"))).isDirectory()).toBe(true);
    expect(
      await readFile(join(root, ".claude/skills/demo-skill/SKILL.md"), "utf8"),
    ).toBe("local edit");
    expect((await readState(root))!.linkMode).toBe("copy");

    // revert the drift -> the same migration now proceeds
    await writeFile(
      join(root, ".claude/skills/demo-skill/SKILL.md"),
      await readFile(join(root, ".agents/skills/demo-skill/SKILL.md"), "utf8"),
    );
    const state3 = (await readState(root))!;
    const out3 = await executeAdjust(
      state3, { ...repairAnswers(state3), linkMode: "link" }, ctx, root,
      { packages: {}, modules: {} },
      { interactive: false, dryRun: false },
    );
    expect(out3.code).toBe(0);
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(root, ".claude/skills"))).toBe("../.agents/skills");
    expect((await readState(root))!.linkMode).toBe("link");
  });

  it("adds a skill and switches link->copy in one adjust without a fail-stop", async () => {
    const second = await mkdtemp(join(tmpdir(), "airdy-adj-it-src2-"));
    await mkdir(join(second, "second-skill"), { recursive: true });
    await writeFile(join(second, "second-skill", "SKILL.md"), "---\nname: second-skill\n---\nbody2");

    // initial link-mode project with one skill installed by airdy
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["claude-code"],
        projectType: "minimal",
        workflows: ["none"],
        extraSkills: [{ source: "local", path: join(skillSrc, "demo-skill") }],
        git: { kind: "skip" },
      }),
    );
    expect(await main(["--yes", "--config", "answers.json"], root, { home })).toBe(0);
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(true);

    // one adjust round: add a second skill AND switch link -> copy
    const state = (await readState(root))!;
    const ctx = await detectContext(root);
    const answers: Answers = {
      ...repairAnswers(state),
      extraSkills: [
        { source: "local", path: join(skillSrc, "demo-skill") },
        { source: "local", path: join(second, "second-skill") },
      ],
      linkMode: "copy",
    };
    const outcome = await executeAdjust(
      state, answers, ctx, root,
      { packages: {}, modules: {} },
      { interactive: false, dryRun: false },
    );
    expect(outcome.code).toBe(0); // no fail-stop from an addition racing the migration
    // .claude/skills is now a real copy holding both skills
    expect((await lstat(join(root, ".claude/skills"))).isDirectory()).toBe(true);
    expect(
      await readFile(join(root, ".claude/skills/demo-skill/SKILL.md"), "utf8"),
    ).toContain("body");
    expect(
      await readFile(join(root, ".claude/skills/second-skill/SKILL.md"), "utf8"),
    ).toContain("body2");
    expect((await readState(root))!.linkMode).toBe("copy");
    await rm(second, { recursive: true, force: true });
  });

  it("keeps a user-authored .claude/skills symlink when linkMode switches under --yes", async () => {
    // The user's own symlink, pointing at their location — airdy never wrote it
    // and does not own the path.
    await mkdir(join(root, ".claude"), { recursive: true });
    await mkdir(join(root, "my-skills"), { recursive: true });
    await symlink("../my-skills", join(root, ".claude", "skills"));
    const state: AgentSetupState = {
      version: 1,
      agents: ["claude-code"],
      launchAgent: "claude-code",
      projectType: "minimal",
      workflows: ["none"],
      skillPackages: [],
      linkMode: "link",
      ownedPaths: [],
      installedSkills: [],
    };
    const ctx = await detectContext(root);
    const toCopy: Answers = { ...repairAnswers(state), linkMode: "copy" };
    const outcome = await executeAdjust(
      state, toCopy, ctx, root,
      { packages: {}, modules: {} },
      { interactive: false, dryRun: false },
    );
    expect(outcome.code).toBe(0);
    // symlink intact, still pointing at the user's own location
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(root, ".claude/skills"))).toBe("../my-skills");
    // migration skipped + reported, old linkMode retained
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("Skipped (needs manual review)"),
    );
    expect((await readState(root))!.linkMode).toBe("link");
  });

  it("--dry-run adjust prints removal lines and writes nothing", async () => {
    await writeFile(
      join(root, "AGENTS.md"),
      mergeMarkdown("# T\n", "airdy:workflow:superpowers", "section body"),
    );
    // state claims superpowers; deselect it under --dry-run
    const state: AgentSetupState = {
      version: 1,
      agents: ["claude-code"],
      launchAgent: "claude-code",
      projectType: "minimal",
      workflows: ["superpowers"],
      skillPackages: [],
      linkMode: "link",
      ownedPaths: [],
      installedSkills: [],
    };
    const before = await readFile(join(root, "AGENTS.md"), "utf8");
    const ctx = await detectContext(root);
    const outcome = await executeAdjust(
      state,
      { ...repairAnswers(state), workflows: ["none"] },
      ctx, root,
      { packages: {}, modules: {} },
      { interactive: false, dryRun: true },
    );
    expect(outcome).toEqual({ code: 0, launch: false });
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe(before);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("remove   AGENTS.md [airdy:workflow:superpowers]"),
    );
  });
});

// Full spec line "deselect an installed git skill -> remove-dir": a REAL
// exec-install (via the injected fake exec) records the skill in state, then an
// interactive adjust deselects it and removes it. Distinct from the unit test
// tests/unit/adjust-execute.test.ts:286, which hand-seeds state — this chains
// the real install's recorded ownedPaths (the actionLabel fix) into the removal.
describe("integration: adjust deselect removes an installed git skill (end to end)", () => {
  it("real install records the skill, then interactive deselect removes the dir and prunes state", async () => {
    // 1. real install of a git-URL skill through main() + the fake exec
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
    expect(
      await main(["--yes", "--config", "answers.json"], root, { home, exec: fakeExec }),
    ).toBe(0);

    // recorded through the real code path — installedSkills AND ownedPaths.
    // The ownedPaths entry is exactly what the actionLabel fix restored; without
    // it, the exec-install dest never reaches ownedPaths and the prune below
    // would be vacuous.
    const installed = (await readState(root))!;
    expect(installed.installedSkills).toEqual([
      { name: "frontend-design", source: "anthropics/skills" },
    ]);
    expect(installed.ownedPaths).toContain(join(".agents", "skills", "frontend-design"));

    // 2. interactive adjust that DESELECTS the git skill (extraSkills emptied).
    // git ref -> no local source to diff -> resolveRemoveDir needs-user ->
    // promptRemove; approve the plan (confirm) and the removal (select "remove").
    vi.mocked(confirm).mockResolvedValue(true);
    vi.mocked(select).mockResolvedValue("remove");
    const ctx = await detectContext(root);
    const deselected: Answers = { ...repairAnswers(installed), extraSkills: [] };
    const outcome = await executeAdjust(
      installed, deselected, ctx, root,
      { packages: {}, modules: {} },
      { interactive: true, dryRun: false, exec: fakeExec },
    );
    expect(outcome.code).toBe(0);

    // 3. dir gone, and pruned from BOTH installedSkills and ownedPaths
    await expect(
      lstat(join(root, ".agents", "skills", "frontend-design")),
    ).rejects.toThrow();
    const after = (await readState(root))!;
    expect(after.installedSkills).toEqual([]);
    expect(after.ownedPaths).not.toContain(join(".agents", "skills", "frontend-design"));
  });
});
