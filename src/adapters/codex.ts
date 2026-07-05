import type { Adapter } from "./types.js";
import type { Answers, ProjectContext, WriteAction } from "../types.js";

export const codexAdapter: Adapter = {
  id: "codex",
  cliName: "codex",
  contribute(_answers: Answers, _ctx: ProjectContext): WriteAction[] {
    return [];
  },
  launchCommand(_ctx: ProjectContext) {
    return { cmd: "codex", args: [] };
  },
  trustNote:
    "Codex ignores an untrusted project's .codex/ directory on first launch. Run codex once and trust this folder for project config to take effect.",
};
