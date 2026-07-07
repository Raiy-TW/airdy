import type { Adapter } from "./types.js";
import type {
  AgentSetupState,
  Answers,
  ProjectContext,
  WriteAction,
} from "../types.js";

export const codexAdapter: Adapter = {
  id: "codex",
  cliName: "codex",
  contribute(_answers: Answers, _ctx: ProjectContext): WriteAction[] {
    return [];
  },
  retract(state: AgentSetupState, _ctx: ProjectContext): WriteAction[] {
    // contribute() currently writes nothing, so this only matters for state
    // recorded by future versions: remove owned .codex/* files. No expected
    // contents are recorded -> the conflict layer always asks (conservative).
    return state.ownedPaths
      .filter((p) => p === ".codex" || p.startsWith(".codex/"))
      .map((p): WriteAction => ({ type: "remove-file", path: p }));
  },
  launchCommand(_ctx: ProjectContext) {
    return { cmd: "codex", args: [] };
  },
  trustNote:
    "Codex ignores an untrusted project's .codex/ directory on first launch. Run codex once and trust this folder for project config to take effect.",
};
