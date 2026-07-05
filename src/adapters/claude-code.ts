import type { Adapter } from "./types.js";
import type { Answers, ProjectContext, WriteAction } from "../types.js";

const CLAUDE_POINTER = `See [AGENTS.md](./AGENTS.md) for all project context, conventions, and workflows.

This file is only a pointer. Edit AGENTS.md, not this file.
`;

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
      if (answers.linkMode === "link") {
        actions.push({
          type: "symlink",
          path: ".claude/skills",
          target: "../.agents/skills",
        });
      } else {
        actions.push({
          type: "copy-dir",
          from: ".agents/skills",
          to: ".claude/skills",
        });
      }
    }
    return actions;
  },
  launchCommand(_ctx: ProjectContext) {
    return { cmd: "claude", args: [] };
  },
};
