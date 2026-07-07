import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePlanConflicts, nextOwnedPaths } from "../../src/main.js";
import { mergeMarkdown } from "../../src/merge/markdown.js";
import type { ExecReport, WriteAction } from "../../src/types.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-rmres-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("resolvePlanConflicts removal handling (non-interactive)", () => {
  it("passes a clean remove-marker through and skips an edited one", async () => {
    await writeFile(
      join(root, "AGENTS.md"),
      mergeMarkdown("# T\n", "airdy:workflow:sp", "Body"),
    );
    const clean: WriteAction = {
      type: "remove-marker", path: "AGENTS.md", marker: "airdy:workflow:sp", expected: "Body",
    };
    const r1 = await resolvePlanConflicts([clean], root, [], false);
    expect(r1.finalPlan).toEqual([clean]);

    await writeFile(
      join(root, "AGENTS.md"),
      mergeMarkdown("# T\n", "airdy:workflow:sp", "user edited this"),
    );
    const r2 = await resolvePlanConflicts([clean], root, [], false);
    expect(r2.finalPlan).toEqual([]);
    expect(r2.conflictSkipped).toEqual(["AGENTS.md"]);
  });

  it("always skips remove-json on unparseable settings and reports it", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(join(root, ".claude", "settings.json"), "{ not json");
    const action: WriteAction = {
      type: "remove-json", path: ".claude/settings.json", patch: { a: 1 },
    };
    const { finalPlan, conflictSkipped } = await resolvePlanConflicts(
      [action], root, [], false,
    );
    expect(finalPlan).toEqual([]);
    expect(conflictSkipped).toEqual([".claude/settings.json"]);
  });

  it("remove-file proceeds only when owned and byte-identical", async () => {
    await writeFile(join(root, "CLAUDE.md"), "pointer\n");
    const action: WriteAction = {
      type: "remove-file", path: "CLAUDE.md", expected: "pointer\n",
    };
    const owned = await resolvePlanConflicts([action], root, ["CLAUDE.md"], false);
    expect(owned.finalPlan).toEqual([action]);
    const notOwned = await resolvePlanConflicts([action], root, [], false);
    expect(notOwned.conflictSkipped).toEqual(["CLAUDE.md"]);
  });

  it("remove-dir proceeds for an owned dir matching its reference, skips on drift", async () => {
    await mkdir(join(root, ".agents", "skills", "demo"), { recursive: true });
    await writeFile(join(root, ".agents", "skills", "demo", "SKILL.md"), "hi");
    await mkdir(join(root, "src-ref", "demo"), { recursive: true });
    await writeFile(join(root, "src-ref", "demo", "SKILL.md"), "hi");
    const action: WriteAction = {
      type: "remove-dir",
      path: ".agents/skills/demo",
      compareTo: join(root, "src-ref", "demo"),
    };
    const ok = await resolvePlanConflicts([action], root, [".agents/skills/demo"], false);
    expect(ok.finalPlan).toEqual([action]);

    await writeFile(join(root, ".agents", "skills", "demo", "SKILL.md"), "edited");
    const drift = await resolvePlanConflicts([action], root, [".agents/skills/demo"], false);
    expect(drift.conflictSkipped).toEqual([".agents/skills/demo"]);
  });

  it("remove-dir on an owned symlink proceeds without content comparison", async () => {
    await mkdir(join(root, ".agents", "skills"), { recursive: true });
    await mkdir(join(root, ".claude"), { recursive: true });
    await symlink("../.agents/skills", join(root, ".claude", "skills"));
    const action: WriteAction = {
      type: "remove-dir", path: ".claude/skills", compareTo: ".agents/skills",
    };
    const res = await resolvePlanConflicts([action], root, [".claude/skills"], false);
    expect(res.finalPlan).toEqual([action]);
  });

  it("migrate-link copy->link is skipped when the copy drifted", async () => {
    await mkdir(join(root, ".agents", "skills", "demo"), { recursive: true });
    await writeFile(join(root, ".agents", "skills", "demo", "SKILL.md"), "hi");
    await mkdir(join(root, ".claude", "skills", "demo"), { recursive: true });
    await writeFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "edited");
    const action: WriteAction = {
      type: "migrate-link",
      path: ".claude/skills",
      source: ".agents/skills",
      target: "../.agents/skills",
      toMode: "link",
    };
    const drift = await resolvePlanConflicts([action], root, [".claude/skills"], false);
    expect(drift.conflictSkipped).toEqual([".claude/skills"]);

    await writeFile(join(root, ".claude", "skills", "demo", "SKILL.md"), "hi");
    const clean = await resolvePlanConflicts([action], root, [".claude/skills"], false);
    expect(clean.finalPlan).toEqual([action]);
  });
});

describe("nextOwnedPaths removal pruning", () => {
  it("drops applied removals from ownership and keeps skipped ones", () => {
    const plan: WriteAction[] = [
      { type: "remove-file", path: "CLAUDE.md", expected: "x" },
      { type: "remove-dir", path: ".claude/skills" },
    ];
    const report: ExecReport = {
      applied: ["CLAUDE.md"],
      skipped: [".claude/skills"],
      failed: null,
      failures: [],
    };
    expect(nextOwnedPaths(["CLAUDE.md", ".claude/skills"], plan, report)).toEqual([
      ".claude/skills",
    ]);
  });
});
