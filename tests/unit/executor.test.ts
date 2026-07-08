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
  chmod,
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

  it("remove-marker deletes the marker block and skips when absent", async () => {
    await executePlan(
      [
        { type: "write-file", path: "AGENTS.md", mode: "create", contents: "# T\n" },
        { type: "merge-markdown", path: "AGENTS.md", marker: "airdy:workflow:demo", section: "Body" },
      ],
      root,
    );
    const action: WriteAction = {
      type: "remove-marker",
      path: "AGENTS.md",
      marker: "airdy:workflow:demo",
      expected: "Body",
    };
    const r1 = await executePlan([action], root);
    expect(r1.applied.some((s) => s.includes("AGENTS.md"))).toBe(true);
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("# T\n");
    const r2 = await executePlan([action], root); // marker already gone
    expect(r2.skipped.some((s) => s.includes("AGENTS.md"))).toBe(true);
  });

  it("remove-marker skips a missing file", async () => {
    const report = await executePlan(
      [{ type: "remove-marker", path: "NOPE.md", marker: "m", expected: "x" }],
      root,
    );
    expect(report.skipped).toHaveLength(1);
    expect(report.failed).toBeNull();
  });

  it("remove-json removes module entries, keeps user entries, prunes empty containers", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(
      join(root, ".claude", "settings.json"),
      JSON.stringify({ hooks: { Stop: [{ id: "user" }, { id: "airdy-verify" }] }, other: 1 }),
    );
    const action: WriteAction = {
      type: "remove-json",
      path: ".claude/settings.json",
      patch: { hooks: { Stop: [{ id: "airdy-verify" }] } },
    };
    const r1 = await executePlan([action], root);
    expect(r1.applied).toHaveLength(1);
    const settings = JSON.parse(
      await readFile(join(root, ".claude", "settings.json"), "utf8"),
    );
    expect(settings).toEqual({ hooks: { Stop: [{ id: "user" }] }, other: 1 });
    const r2 = await executePlan([action], root); // nothing left to remove
    expect(r2.skipped).toHaveLength(1);
  });

  it("remove-json prunes the whole hooks container when it empties", async () => {
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(
      join(root, ".claude", "settings.json"),
      JSON.stringify({ hooks: { Stop: [{ id: "airdy-verify" }] } }),
    );
    await executePlan(
      [
        {
          type: "remove-json",
          path: ".claude/settings.json",
          patch: { hooks: { Stop: [{ id: "airdy-verify" }] } },
        },
      ],
      root,
    );
    expect(
      JSON.parse(await readFile(join(root, ".claude", "settings.json"), "utf8")),
    ).toEqual({});
  });

  it("remove-json skips a missing file", async () => {
    const report = await executePlan(
      [{ type: "remove-json", path: ".claude/settings.json", patch: { a: 1 } }],
      root,
    );
    expect(report.skipped).toHaveLength(1);
    expect(report.failed).toBeNull();
  });

  it("remove-file deletes a file and skips when already gone", async () => {
    await writeFile(join(root, "CLAUDE.md"), "pointer");
    const action: WriteAction = { type: "remove-file", path: "CLAUDE.md", expected: "pointer" };
    const r1 = await executePlan([action], root);
    expect(r1.applied).toHaveLength(1);
    await expect(lstat(join(root, "CLAUDE.md"))).rejects.toThrow();
    const r2 = await executePlan([action], root);
    expect(r2.skipped).toHaveLength(1);
  });

  it("remove-dir deletes a directory tree recursively", async () => {
    await mkdir(join(root, ".agents", "skills", "demo"), { recursive: true });
    await writeFile(join(root, ".agents", "skills", "demo", "SKILL.md"), "hi");
    const report = await executePlan(
      [{ type: "remove-dir", path: ".agents/skills/demo" }],
      root,
    );
    expect(report.applied).toHaveLength(1);
    await expect(lstat(join(root, ".agents/skills/demo"))).rejects.toThrow();
  });

  it("remove-dir unlinks a symlink without following it", async () => {
    await mkdir(join(root, ".agents", "skills"), { recursive: true });
    await writeFile(join(root, ".agents", "skills", "keep.md"), "keep");
    await mkdir(join(root, ".claude"), { recursive: true });
    await symlink("../.agents/skills", join(root, ".claude", "skills"));
    const report = await executePlan(
      [{ type: "remove-dir", path: ".claude/skills" }],
      root,
    );
    expect(report.applied).toHaveLength(1);
    await expect(lstat(join(root, ".claude/skills"))).rejects.toThrow();
    expect(await readFile(join(root, ".agents/skills/keep.md"), "utf8")).toBe("keep");
  });

  it("refuses removal paths that escape the project root", async () => {
    const outsideFile = join(dirname(root), "escape-target.txt");
    await writeFile(outsideFile, "keep");
    const report = await executePlan(
      [{ type: "remove-file", path: "../escape-target.txt" }],
      root,
    );
    expect(report.applied).toHaveLength(0);
    expect(report.skipped).toHaveLength(0);
    expect(await readFile(outsideFile, "utf8")).toBe("keep");
    await rm(outsideFile, { force: true });
  });

  it("remove-file fails (not skipped) when the existence check errors", async () => {
    await mkdir(join(root, "locked"), { recursive: true });
    await writeFile(join(root, "locked", "file.txt"), "keep");
    // 拿掉目錄權限,讓 lstat 拋 EACCES 而非 ENOENT
    await chmod(join(root, "locked"), 0o000);
    try {
      const report = await executePlan(
        [{ type: "remove-file", path: "locked/file.txt" }],
        root,
      );
      expect(report.failures).toHaveLength(1);
      expect(report.failed).toBeNull();
      expect(report.skipped).toHaveLength(0);
      expect(report.applied).toHaveLength(0);
    } finally {
      // 還原權限,讓 afterEach 的 rm 能正常清掉 temp 目錄
      await chmod(join(root, "locked"), 0o755);
    }
  });

  it("migrate-link converts a symlink to a physical copy (link -> copy)", async () => {
    await executePlan(
      [
        { type: "copy-dir", from: skillSrc, to: ".agents/skills/demo" },
        { type: "symlink", path: ".claude/skills", target: "../.agents/skills" },
      ],
      root,
    );
    const action: WriteAction = {
      type: "migrate-link",
      path: ".claude/skills",
      source: ".agents/skills",
      target: "../.agents/skills",
      toMode: "copy",
    };
    const r1 = await executePlan([action], root);
    expect(r1.applied).toHaveLength(1);
    expect((await lstat(join(root, ".claude/skills"))).isDirectory()).toBe(true);
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(false);
    expect(
      await readFile(join(root, ".claude/skills/demo/SKILL.md"), "utf8"),
    ).toBe("hi");
    const r2 = await executePlan([action], root); // already a real dir
    expect(r2.skipped).toHaveLength(1);
  });

  it("migrate-link converts a physical copy to a symlink (copy -> link)", async () => {
    await executePlan(
      [
        { type: "copy-dir", from: skillSrc, to: ".agents/skills/demo" },
        { type: "copy-dir", from: ".agents/skills", to: ".claude/skills" },
      ],
      root,
    );
    const action: WriteAction = {
      type: "migrate-link",
      path: ".claude/skills",
      source: ".agents/skills",
      target: "../.agents/skills",
      toMode: "link",
    };
    const r1 = await executePlan([action], root);
    expect(r1.applied).toHaveLength(1);
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(true);
    expect(await readlink(join(root, ".claude/skills"))).toBe("../.agents/skills");
    const r2 = await executePlan([action], root); // already the right link
    expect(r2.skipped).toHaveLength(1);
  });

  it("migrate-link to copy creates the copy when the destination is missing", async () => {
    await executePlan(
      [{ type: "copy-dir", from: skillSrc, to: ".agents/skills/demo" }],
      root,
    );
    const report = await executePlan(
      [
        {
          type: "migrate-link",
          path: ".claude/skills",
          source: ".agents/skills",
          target: "../.agents/skills",
          toMode: "copy",
        },
      ],
      root,
    );
    expect(report.applied).toHaveLength(1);
    expect(
      await readFile(join(root, ".claude/skills/demo/SKILL.md"), "utf8"),
    ).toBe("hi");
  });

  it("continues past a failed removal and records it in failures", async () => {
    // remove-file pointed at a directory -> unlink throws (EPERM/EISDIR)
    await mkdir(join(root, "blocker"), { recursive: true });
    await writeFile(join(root, "blocker", "x.txt"), "x");
    const report = await executePlan(
      [
        { type: "remove-file", path: "blocker" },
        { type: "write-file", path: "after.txt", mode: "create", contents: "ok" },
      ],
      root,
    );
    expect(report.failures).toHaveLength(1);
    expect(report.failed).toBeNull();
    expect(await readFile(join(root, "after.txt"), "utf8")).toBe("ok");
  });
});

import type { ExecFn } from "../../src/types.js";

describe("exec-install action", () => {
  it("runs `npx skills add … -y` then validates, and reports applied", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-exec-"));
    const calls: string[][] = [];
    const exec: ExecFn = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: "", stderr: "" };
    };
    const report = await executePlan(
      [{ type: "exec-install", name: "frontend-design", sourceArg: "anthropics/skills", dest: ".agents/skills/frontend-design" }],
      dir,
      { exec },
    );
    expect(report.applied).toContain(".agents/skills/frontend-design");
    expect(calls[0]).toEqual([
      "npx", "skills", "add", "anthropics/skills", "--skill", "frontend-design", "-y",
    ]);
    expect(calls[1]).toEqual([
      "npx", "skills-ref", "validate", ".agents/skills/frontend-design",
    ]);
    await rm(dir, { recursive: true, force: true });
  });

  it("skips exec-install when the dest already exists (idempotent)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-exec-"));
    await mkdir(join(dir, ".agents/skills/frontend-design"), { recursive: true });
    let called = false;
    const exec: ExecFn = async () => { called = true; return { code: 0, stdout: "", stderr: "" }; };
    const report = await executePlan(
      [{ type: "exec-install", name: "frontend-design", sourceArg: "anthropics/skills", dest: ".agents/skills/frontend-design" }],
      dir,
      { exec },
    );
    expect(report.skipped).toContain(".agents/skills/frontend-design");
    expect(called).toBe(false);
    await rm(dir, { recursive: true, force: true });
  });

  it("continues past a failed exec-install (failures[], not fail-stop)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-exec-"));
    const exec: ExecFn = async (_cmd, args) =>
      args.includes("add")
        ? { code: 1, stdout: "", stderr: "network down" }
        : { code: 0, stdout: "", stderr: "" };
    const report = await executePlan(
      [
        { type: "exec-install", name: "a", sourceArg: "x/y", dest: ".agents/skills/a" },
        { type: "write-file", path: "AFTER.txt", mode: "create", contents: "ok" },
      ],
      dir,
      { exec },
    );
    expect(report.failed).toBeNull();
    expect(report.failures).toHaveLength(1);
    expect(report.applied).toContain("AFTER.txt");
    await rm(dir, { recursive: true, force: true });
  });
});
