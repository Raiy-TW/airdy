import type {
  AgentId,
  AgentSetupState,
  Answers,
  ProjectContext,
  WriteAction,
} from "../types.js";

export interface Adapter {
  id: AgentId;
  cliName: string;
  contribute(answers: Answers, ctx: ProjectContext): WriteAction[];
  // Reverse of contribute(): actions that remove this agent's project files.
  // Only called when the agent is recorded in state and was deselected this
  // run. Content safety-nets live in conflict resolution, not here; these
  // actions bypass the builder's .claude/* gate (the gate is contribute-only).
  retract(state: AgentSetupState, ctx: ProjectContext): WriteAction[];
  launchCommand(ctx: ProjectContext): { cmd: string; args: string[] };
  trustNote?: string;
}
