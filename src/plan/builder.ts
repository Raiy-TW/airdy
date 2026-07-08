import type {
  Answers,
  ProjectContext,
  SkillsPackage,
  WriteAction,
} from "../types.js";
import { sep } from "node:path";
import type { WorkflowModule } from "../workflows/module.js";
import { renderProfile } from "../profiles/index.js";
import { getAdapter } from "../adapters/index.js";
import {
  builtinSuperpowersActions,
  moduleToActions,
} from "../workflows/module.js";
import { resolveSkillRefs, skillRefToActions } from "../skills/package.js";
import { stateAction } from "../state/agentsetup.js";

export interface BuildDeps {
  projectName: string;
  packages: Record<string, SkillsPackage>;
  modules: Record<string, WorkflowModule>;
  // ownedPaths carried forward from a prior run's agentsetup.json; main rewrites
  // the state file post-execution with this run's actually-written paths merged in.
  ownedPaths: string[];
}

function targetPath(a: WriteAction): string {
  if ("path" in a) return a.path;
  if ("to" in a) return a.to;
  if (a.type === "exec-install") return a.dest;
  return "";
}

export function targetsClaudeDir(a: WriteAction): boolean {
  const p = targetPath(a);
  return (
    p === ".claude" || p.startsWith(".claude/") || p.startsWith(".claude" + sep)
  );
}

export async function buildPlan(
  answers: Answers,
  ctx: ProjectContext,
  deps: BuildDeps,
): Promise<WriteAction[]> {
  const actions: WriteAction[] = [];

  // 1. project profile
  const profile = renderProfile(answers.projectType, {
    projectName: deps.projectName,
  });
  actions.push({
    type: "write-file",
    path: "AGENTS.md",
    mode: "create",
    contents: profile.agentsMd,
  });
  if (answers.git.kind === "init" || answers.git.kind === "gh-create") {
    actions.push({
      type: "write-file",
      path: ".gitignore",
      mode: "create",
      contents: profile.gitignore,
    });
  }

  // 2. workflows
  for (const wf of answers.workflows) {
    if (wf === "none") continue;
    if (wf === "superpowers") {
      actions.push(...builtinSuperpowersActions());
      continue;
    }
    const mod = deps.modules[wf];
    if (mod) actions.push(...(await moduleToActions(mod)));
  }

  // 3. skills -> .agents/skills (must precede the claude-code .claude/skills link)
  const refs = resolveSkillRefs(
    answers.skillPackages,
    deps.packages,
    answers.extraSkills,
  );
  for (const ref of refs) {
    actions.push(...(await skillRefToActions(ref)));
  }

  // 4. adapters
  for (const id of answers.agents) {
    actions.push(...getAdapter(id).contribute(answers, ctx));
  }

  // 5. state file
  actions.push(stateAction(answers, deps.ownedPaths));

  // gate: only claude-code owns .claude/*
  const hasClaude = answers.agents.includes("claude-code");
  return hasClaude ? actions : actions.filter((a) => !targetsClaudeDir(a));
}

export function describePlan(actions: WriteAction[]): string {
  return actions
    .map((a) => {
      switch (a.type) {
        case "write-file":
          return `  write    ${a.path} (${a.mode})`;
        case "merge-markdown":
          return `  merge    ${a.path} [${a.marker}]`;
        case "merge-json":
          return `  merge    ${a.path}`;
        case "symlink":
          return `  symlink  ${a.path} -> ${a.target}`;
        case "copy-dir":
          return `  copy     ${a.from} -> ${a.to}`;
        case "remove-marker":
          return `  remove   ${a.path} [${a.marker}]`;
        case "remove-json":
          return `  remove   ${a.path} (json keys)`;
        case "remove-file":
          return `  remove   ${a.path}`;
        case "remove-dir":
          return `  remove   ${a.path} (dir)`;
        case "migrate-link":
          return `  migrate  ${a.path} (-> ${a.toMode})`;
        case "exec-install":
          return `  install  ${a.dest} (${a.sourceArg})`;
      }
    })
    .join("\n");
}
