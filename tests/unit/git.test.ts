import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { preGit } from "../../src/git/steps.js";

const pExecFile = promisify(execFile);
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-git-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("preGit", () => {
  it("initializes a repo on the main branch", async () => {
    await preGit({ kind: "init", branch: "main" }, root);
    expect((await stat(join(root, ".git"))).isDirectory()).toBe(true);
    const { stdout } = await pExecFile("git", ["symbolic-ref", "HEAD"], {
      cwd: root,
    });
    expect(stdout.trim()).toBe("refs/heads/main");
  });

  it("does nothing on skip", async () => {
    await preGit({ kind: "skip" }, root);
    await expect(stat(join(root, ".git"))).rejects.toThrow();
  });
});
