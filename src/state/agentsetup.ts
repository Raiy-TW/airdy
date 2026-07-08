import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answers, AgentSetupState, InstalledSkill, WriteAction } from "../types.js";

const STATE_VERSION = 1;

export async function readState(root: string): Promise<AgentSetupState | null> {
  try {
    const raw = await readFile(join(root, "agentsetup.json"), "utf8");
    const parsed = JSON.parse(raw) as AgentSetupState;
    // Old state files predate ownedPaths; default it so they still load.
    return {
      ...parsed,
      ownedPaths: parsed.ownedPaths ?? [],
      installedSkills: parsed.installedSkills ?? [],
    };
  } catch {
    return null;
  }
}

export function stateAction(
  answers: Answers,
  ownedPaths: string[],
  installedSkills: InstalledSkill[] = [],
): WriteAction {
  const state: AgentSetupState = {
    version: STATE_VERSION,
    agents: answers.agents,
    launchAgent: answers.launchAgent,
    projectType: answers.projectType,
    workflows: answers.workflows,
    skillPackages: answers.skillPackages,
    linkMode: answers.linkMode,
    ownedPaths,
    installedSkills,
  };
  return {
    type: "write-file",
    path: "agentsetup.json",
    mode: "overwrite",
    contents: JSON.stringify(state, null, 2) + "\n",
  };
}

export function answersFromState(state: AgentSetupState): Partial<Answers> {
  return {
    agents: state.agents,
    launchAgent: state.launchAgent,
    projectType: state.projectType,
    workflows: state.workflows,
    skillPackages: state.skillPackages,
    linkMode: state.linkMode,
  };
}

// Full Answers for a --yes repair run: re-apply the recorded configuration
// as-is. Git is a one-shot action that state never records. Extra skills are
// rebuilt from installedSkills so the idempotent exec-install reinstalls any
// missing skill dir. autoLaunch false — non-interactive runs only print the
// launch command.
export function repairAnswers(state: AgentSetupState): Answers {
  return {
    agents: state.agents,
    launchAgent: state.launchAgent,
    projectType: state.projectType,
    workflows: state.workflows,
    skillPackages: state.skillPackages,
    extraSkills: state.installedSkills.map((s) => ({
      source: "git",
      repo: s.source,
      name: s.name,
    })),
    git: { kind: "skip" },
    linkMode: state.linkMode,
    autoLaunch: false,
  };
}
