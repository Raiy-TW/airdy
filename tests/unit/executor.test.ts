import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtemp,
  rm,
  mkdir,
  writeFile,
  readFile,
  lstat,
  readlink,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { executePlan } from "../../src/plan/executor.js";
import type { WriteAction } from "../../src/types.js";

let root: string;
let skillSrc: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-exec-"));
  skillSrc = await mkdtemp(join(tmpdir(), "airdy-src-"));
  await writeFile(join(skillSrc, "SKILL.md"), "hi");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(skillSrc, { recursive: true, force: true });
});

describe("executePlan", () => {
  it("creates files and skips create-mode writes that already exist", async () => {
    const actions: WriteAction[] = [
      {
        type: "write-file",
        path: "AGENTS.md",
        mode: "create",
        contents: "first",
      },
    ];
    await executePlan(actions, root);
    const report = await executePlan(actions, root); // second run
    expect(report.skipped.some((s) => s.includes("AGENTS.md"))).toBe(true);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("first");
  });

  it("merges markdown idempotently", async () => {
    const action: WriteAction = {
      type: "merge-markdown",
      path: "AGENTS.md",
      marker: "airdy:wf",
      section: "Body",
    };
    await executePlan(
      [
        {
          type: "write-file",
          path: "AGENTS.md",
          mode: "create",
          contents: "# T\n",
        },
      ],
      root,
    );
    await executePlan([action], root);
    const r2 = await executePlan([action], root);
    expect(r2.skipped.some((s) => s.includes("AGENTS.md"))).toBe(true);
    const text = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(text.match(/airdy:wf:start/g)).toHaveLength(1);
  });

  it("deep-merges json without dropping existing keys", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(
      join(root, ".claude", "settings.json"),
      JSON.stringify({ a: 1 }),
    );
    await executePlan(
      [{ type: "merge-json", path: ".claude/settings.json", patch: { b: 2 } }],
      root,
    );
    const merged = JSON.parse(
      await readFile(join(root, ".claude", "settings.json"), "utf8"),
    );
    expect(merged).toEqual({ a: 1, b: 2 });
  });

  it("creates a symlink and copies a directory (absolute from)", async () => {
    const report = await executePlan(
      [
        { type: "copy-dir", from: skillSrc, to: ".agents/skills/demo" },
        {
          type: "symlink",
          path: ".claude/skills",
          target: "../.agents/skills",
        },
      ],
      root,
    );
    expect(report.failed).toBeNull();
    expect(
      await readFile(join(root, ".agents/skills/demo/SKILL.md"), "utf8"),
    ).toBe("hi");
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(
      true,
    );
    expect(await readlink(join(root, ".claude/skills"))).toBe(
      "../.agents/skills",
    );
  });

  it("stops at the first failure and reports it", async () => {
    const report = await executePlan(
      [
        {
          type: "copy-dir",
          from: "/no/such/source/path",
          to: ".agents/skills/x",
        },
        {
          type: "write-file",
          path: "AGENTS.md",
          mode: "overwrite",
          contents: "should-not-run",
        },
      ],
      root,
    );
    expect(report.failed).not.toBeNull();
    expect(report.applied).toHaveLength(0);
  });

  it("rejects a write-file path that escapes the project root, writing nothing there", async () => {
    const escapedPath = join(dirname(root), "escape.txt");
    const report = await executePlan(
      [
        {
          type: "write-file",
          path: "../escape.txt",
          mode: "overwrite",
          contents: "pwned",
        },
      ],
      root,
    );
    expect(report.failed).not.toBeNull();
    expect(report.failed?.error).toContain("escape.txt");
    await expect(lstat(escapedPath)).rejects.toThrow();
  });

  it("rejects a write whose ancestor is a symlink escaping the root (realpath containment)", async () => {
    const outside = await mkdtemp(join(tmpdir(), "airdy-outside-"));
    // .claude is a symlink pointing outside the project — lexically it looks
    // contained, but realpath must catch the escape before writing.
    await symlink(outside, join(root, ".claude"));
    const report = await executePlan(
      [{ type: "merge-json", path: ".claude/settings.json", patch: { a: 1 } }],
      root,
    );
    expect(report.failed).not.toBeNull();
    // nothing was written through the symlink into the outside directory
    await expect(lstat(join(outside, "settings.json"))).rejects.toThrow();
    await rm(outside, { recursive: true, force: true });
  });

  it("rejects a merge-json write whose final path is itself a symlink escaping the root", async () => {
    const outside = await mkdtemp(join(tmpdir(), "airdy-outside-"));
    const outsideFile = join(outside, "settings.json");
    const original = JSON.stringify({ secret: "keep-me" });
    await writeFile(outsideFile, original);
    // .claude/settings.json is a symlink to a file OUTSIDE the project — the
    // ancestor (.claude) is a real dir inside root, so the ancestor check
    // passes; only a final-path check catches this.
    await mkdir(join(root, ".claude"), { recursive: true });
    await symlink(outsideFile, join(root, ".claude", "settings.json"));
    const report = await executePlan(
      [{ type: "merge-json", path: ".claude/settings.json", patch: { a: 1 } }],
      root,
    );
    expect(report.failed).not.toBeNull();
    expect(await readFile(outsideFile, "utf8")).toBe(original);
    await rm(outside, { recursive: true, force: true });
  });

  it("still allows a normal nested path inside the root", async () => {
    const report = await executePlan(
      [
        {
          type: "write-file",
          path: "sub/dir/file.txt",
          mode: "overwrite",
          contents: "ok",
        },
      ],
      root,
    );
    expect(report.failed).toBeNull();
    expect(await readFile(join(root, "sub/dir/file.txt"), "utf8")).toBe("ok");
  });

  it("rejects escaping paths for every write destination (markdown, json, symlink, copy-dir.to)", async () => {
    const escapeCases: WriteAction[] = [
      {
        type: "merge-markdown",
        path: "../escape.md",
        marker: "m",
        section: "s",
      },
      { type: "merge-json", path: "../escape.json", patch: { a: 1 } },
      { type: "symlink", path: "../escape-link", target: "somewhere" },
      { type: "copy-dir", from: skillSrc, to: "../escape-dir" },
    ];
    for (const action of escapeCases) {
      const report = await executePlan([action], root);
      expect(report.failed, JSON.stringify(action)).not.toBeNull();
    }
  });

  it("fails and does not overwrite when the existing merge-json target is corrupt", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    const target = join(root, ".claude", "settings.json");
    await writeFile(target, "{ not valid json");
    const report = await executePlan(
      [{ type: "merge-json", path: ".claude/settings.json", patch: { b: 2 } }],
      root,
    );
    expect(report.failed).not.toBeNull();
    expect(await readFile(target, "utf8")).toBe("{ not valid json");
  });

  it("reports merge-json as skipped when re-running produces no change", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    const action: WriteAction = {
      type: "merge-json",
      path: ".claude/settings.json",
      patch: { a: 1 },
    };
    const r1 = await executePlan([action], root);
    expect(r1.applied.some((s) => s.includes("settings.json"))).toBe(true);
    const r2 = await executePlan([action], root);
    expect(r2.applied).toHaveLength(0);
    expect(r2.skipped.some((s) => s.includes("settings.json"))).toBe(true);
  });

  it("overwrite mode actually replaces existing file contents", async () => {
    await writeFile(join(root, "NOTES.md"), "old");
    const report = await executePlan(
      [
        {
          type: "write-file",
          path: "NOTES.md",
          mode: "overwrite",
          contents: "new",
        },
      ],
      root,
    );
    expect(report.applied).toHaveLength(1);
    expect(await readFile(join(root, "NOTES.md"), "utf8")).toBe("new");
  });

  it("skips re-applying a symlink that already points to the right target", async () => {
    const action: WriteAction = {
      type: "symlink",
      path: ".claude/skills",
      target: "../.agents/skills",
    };
    await executePlan([action], root);
    const report = await executePlan([action], root);
    expect(report.skipped.some((s) => s.includes(".claude/skills"))).toBe(true);
    expect(await readlink(join(root, ".claude/skills"))).toBe(
      "../.agents/skills",
    );
  });

  it("replaces a symlink that points at the wrong target", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    await symlink("../wrong-target", join(root, ".claude", "skills"));
    const action: WriteAction = {
      type: "symlink",
      path: ".claude/skills",
      target: "../.agents/skills",
    };
    const report = await executePlan([action], root);
    expect(report.applied.some((s) => s.includes(".claude/skills"))).toBe(true);
    expect(await readlink(join(root, ".claude/skills"))).toBe(
      "../.agents/skills",
    );
  });
});
