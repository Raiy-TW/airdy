import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { chmod, mkdtemp, rm, mkdir, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirsEqual } from "../../src/plan/compare.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-cmp-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function makeTree(name: string, files: Record<string, string>) {
  const base = join(root, name);
  for (const [rel, contents] of Object.entries(files)) {
    await mkdir(join(base, rel, ".."), { recursive: true });
    await writeFile(join(base, rel), contents);
  }
  return base;
}

describe("dirsEqual", () => {
  it("returns true for identical trees", async () => {
    const a = await makeTree("a", { "SKILL.md": "hi", "sub/x.txt": "1" });
    const b = await makeTree("b", { "SKILL.md": "hi", "sub/x.txt": "1" });
    expect(await dirsEqual(a, b)).toBe(true);
  });

  it("returns false when file contents differ", async () => {
    const a = await makeTree("a", { "SKILL.md": "hi" });
    const b = await makeTree("b", { "SKILL.md": "edited" });
    expect(await dirsEqual(a, b)).toBe(false);
  });

  it("returns false when one tree has an extra file", async () => {
    const a = await makeTree("a", { "SKILL.md": "hi" });
    const b = await makeTree("b", { "SKILL.md": "hi", "extra.txt": "x" });
    expect(await dirsEqual(a, b)).toBe(false);
  });

  it("returns false when either path is missing", async () => {
    const a = await makeTree("a", { "SKILL.md": "hi" });
    expect(await dirsEqual(a, join(root, "nope"))).toBe(false);
  });

  it("returns false instead of throwing when a file is unreadable", async () => {
    const a = await makeTree("a", { "SKILL.md": "hi" });
    const b = await makeTree("b", { "SKILL.md": "hi" });
    const locked = join(b, "SKILL.md");
    await chmod(locked, 0o000);
    try {
      await expect(dirsEqual(a, b)).resolves.toBe(false);
    } finally {
      // 還原權限,讓 afterEach 的 rm 能正常清掉 temp 目錄
      await chmod(locked, 0o644);
    }
  });

  it("compares symlinks by target, not by following them", async () => {
    await mkdir(join(root, "a"));
    await mkdir(join(root, "b"));
    await symlink("../target", join(root, "a", "ln"));
    await symlink("../target", join(root, "b", "ln"));
    expect(await dirsEqual(join(root, "a"), join(root, "b"))).toBe(true);
    await rm(join(root, "b", "ln"));
    await symlink("../other", join(root, "b", "ln"));
    expect(await dirsEqual(join(root, "a"), join(root, "b"))).toBe(false);
  });
});
