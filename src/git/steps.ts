import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GitAction } from "../types.js";

const pExecFile = promisify(execFile);

export async function preGit(action: GitAction, root: string): Promise<void> {
  switch (action.kind) {
    case "init":
      await pExecFile("git", ["init", "-b", action.branch], { cwd: root });
      return;
    case "gh-create":
      await pExecFile("git", ["init", "-b", "main"], { cwd: root });
      return;
    case "clone":
      await pExecFile("git", ["clone", action.url, "."], { cwd: root });
      return;
    case "skip":
      return;
  }
}

export async function postGit(action: GitAction, root: string): Promise<void> {
  if (action.kind === "gh-create") {
    await pExecFile(
      "gh",
      [
        "repo",
        "create",
        action.name,
        `--${action.visibility}`,
        "--source",
        ".",
        "--remote",
        "origin",
      ],
      { cwd: root },
    );
  }
}
