import type { Adapter } from "./types.js";
import type {
  AgentSetupState,
  Answers,
  LinkMode,
  ProjectContext,
  WriteAction,
} from "../types.js";

export const CLAUDE_POINTER = `See [AGENTS.md](./AGENTS.md) for all project context, conventions, and workflows.

This file is only a pointer. Edit AGENTS.md, not this file.
`;

// The derived .claude/skills entry for a given mode. Shared by contribute()
// and the adjust-mode plan builder.
export function claudeSkillsAction(linkMode: LinkMode): WriteAction {
  if (linkMode === "link") {
    return {
      type: "symlink",
      path: ".claude/skills",
      target: "../.agents/skills",
    };
  }
  return { type: "copy-dir", from: ".agents/skills", to: ".claude/skills" };
}

function hasSkills(answers: Answers): boolean {
  return answers.skillPackages.length > 0 || answers.extraSkills.length > 0;
}

export const claudeCodeAdapter: Adapter = {
  id: "claude-code",
  cliName: "claude",
  contribute(answers: Answers, _ctx: ProjectContext): WriteAction[] {
    const actions: WriteAction[] = [
      {
        type: "write-file",
        path: "CLAUDE.md",
        mode: "create",
        contents: CLAUDE_POINTER,
      },
    ];
    if (hasSkills(answers)) {
      actions.push(claudeSkillsAction(answers.linkMode));
    }
    return actions;
  },
  retract(state: AgentSetupState, _ctx: ProjectContext): WriteAction[] {
    const actions: WriteAction[] = [
      // expected pins removal to the untouched pointer; an edited CLAUDE.md
      // downgrades to a prompt in conflict resolution.
      { type: "remove-file", path: "CLAUDE.md", expected: CLAUDE_POINTER },
    ];
    if (state.ownedPaths.includes(".claude/skills")) {
      actions.push({
        type: "remove-dir",
        path: ".claude/skills",
        compareTo: ".agents/skills",
      });
    }
    return actions;
  },
  launchCommand(_ctx: ProjectContext) {
    return { cmd: "claude", args: [] };
  },
};
