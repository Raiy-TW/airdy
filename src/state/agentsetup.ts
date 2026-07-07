import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answers, AgentSetupState, WriteAction } from "../types.js";

const STATE_VERSION = 1;

export async function readState(root: string): Promise<AgentSetupState | null> {
  try {
    const raw = await readFile(join(root, "agentsetup.json"), "utf8");
    const parsed = JSON.parse(raw) as AgentSetupState;
    // Old state files predate ownedPaths; default it so they still load.
    return { ...parsed, ownedPaths: parsed.ownedPaths ?? [] };
  } catch {
    return null;
  }
}

export function stateAction(
  answers: Answers,
  ownedPaths: string[],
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
// as-is. Git is a one-shot action that state never records; extra skills are
// not persisted either. autoLaunch false — non-interactive runs only print
// the launch command.
export function repairAnswers(state: AgentSetupState): Answers {
  return {
    agents: state.agents,
    launchAgent: state.launchAgent,
    projectType: state.projectType,
    workflows: state.workflows,
    skillPackages: state.skillPackages,
    extraSkills: [],
    git: { kind: "skip" },
    linkMode: state.linkMode,
    autoLaunch: false,
  };
}
