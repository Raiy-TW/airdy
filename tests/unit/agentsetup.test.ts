import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readState,
  stateAction,
  answersFromState,
} from "../../src/state/agentsetup.js";
import type { Answers, AgentSetupState } from "../../src/types.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "airdy-state-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const answers: Answers = {
  agents: ["claude-code", "codex"],
  launchAgent: "claude-code",
  projectType: "backend",
  workflows: ["superpowers"],
  skillPackages: ["backend"],
  extraSkills: [],
  git: { kind: "init", branch: "main" },
  linkMode: "link",
};

describe("readState", () => {
  it("returns null when the file is absent", async () => {
    expect(await readState(dir)).toBeNull();
  });

  it("reads a stored state and defaults ownedPaths for old files", async () => {
    await writeFile(
      join(dir, "agentsetup.json"),
      JSON.stringify({ version: 1, agents: ["codex"] }),
    );
    const state = await readState(dir);
    expect(state?.agents).toEqual(["codex"]);
    expect(state?.ownedPaths).toEqual([]);
  });

  it("returns null when the file contains corrupt JSON", async () => {
    await writeFile(join(dir, "agentsetup.json"), "{not json");
    expect(await readState(dir)).toBeNull();
  });
});

describe("stateAction", () => {
  it("serializes answers plus ownedPaths to an overwrite write-file (git omitted)", () => {
    const action = stateAction(answers, ["AGENTS.md", "CLAUDE.md"]);
    expect(action).toMatchObject({
      type: "write-file",
      path: "agentsetup.json",
      mode: "overwrite",
    });
    const parsed = JSON.parse(
      (action as { contents: string }).contents,
    ) as AgentSetupState;
    expect(parsed.version).toBe(1);
    expect(parsed.projectType).toBe("backend");
    expect(parsed.ownedPaths).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect((parsed as unknown as { git?: unknown }).git).toBeUndefined();
  });
});

describe("answersFromState", () => {
  it("restores selections but not git or ownedPaths", () => {
    const partial = answersFromState({
      version: 1,
      agents: ["codex"],
      launchAgent: "codex",
      projectType: "web",
      workflows: ["none"],
      skillPackages: [],
      linkMode: "copy",
      ownedPaths: ["AGENTS.md"],
      installedSkills: [],
    });
    expect(partial.projectType).toBe("web");
    expect(partial.linkMode).toBe("copy");
    expect("git" in partial).toBe(false);
    expect("ownedPaths" in partial).toBe(false);
  });
});

describe("installedSkills state field", () => {
  it("back-fills installedSkills to [] for an old state file without it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "airdy-state-"));
    await writeFile(
      join(dir, "agentsetup.json"),
      JSON.stringify({
        version: 1,
        agents: ["claude-code"],
        launchAgent: "claude-code",
        projectType: "web",
        workflows: ["none"],
        skillPackages: [],
        linkMode: "link",
        ownedPaths: [],
      }),
    );
    const state = await readState(dir);
    expect(state?.installedSkills).toEqual([]);
    await rm(dir, { recursive: true, force: true });
  });

  it("stateAction serializes installedSkills", () => {
    const action = stateAction(
      {
        agents: ["claude-code"],
        launchAgent: "claude-code",
        projectType: "web",
        workflows: ["none"],
        skillPackages: [],
        extraSkills: [],
        git: { kind: "skip" },
        linkMode: "link",
      },
      [],
      [{ name: "frontend-design", source: "anthropics/skills" }],
    );
    expect(action.type).toBe("write-file");
    const parsed = JSON.parse((action as { contents: string }).contents);
    expect(parsed.installedSkills).toEqual([
      { name: "frontend-design", source: "anthropics/skills" },
    ]);
  });
});
