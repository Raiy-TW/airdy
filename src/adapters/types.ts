import type {
  AgentId,
  Answers,
  ProjectContext,
  WriteAction,
} from "../types.js";

export interface Adapter {
  id: AgentId;
  cliName: string;
  contribute(answers: Answers, ctx: ProjectContext): WriteAction[];
  launchCommand(ctx: ProjectContext): { cmd: string; args: string[] };
  trustNote?: string;
}
