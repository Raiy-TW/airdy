import type {
  AgentId,
  AgentSetupState,
  Answers,
  InstalledSkill,
  ProjectContext,
  SkillRef,
  SkillsPackage,
  WorkflowId,
  WriteAction,
} from "../types.js";
import type { WorkflowModule } from "../workflows/module.js";
import {
  builtinSuperpowersActions,
  builtinSuperpowersRemovalActions,
  moduleToActions,
  moduleRemovalActions,
} from "../workflows/module.js";
import {
  resolveSkillRefs,
  skillName,
  skillRefToActions,
  skillRemovalActions,
} from "../skills/package.js";
import { getAdapter } from "../adapters/index.js";
import { claudeSkillsAction } from "../adapters/claude-code.js";
import { targetsClaudeDir } from "./builder.js";

export interface AdjustDeps {
  packages: Record<string, SkillsPackage>;
  modules: Record<string, WorkflowModule>;
}

interface AdjustDiff {
  addedWorkflows: WorkflowId[];
  removedWorkflows: WorkflowId[];
  addedAgents: AgentId[];
  removedAgents: AgentId[];
  addedSkillRefs: SkillRef[];
  removedSkillRefs: SkillRef[];
  removedInstalledSkills: InstalledSkill[];
  linkModeChanged: boolean;
}

function diffAdjust(
  state: AgentSetupState,
  answers: Answers,
  deps: AdjustDeps,
): AdjustDiff {
  const oldWf = new Set(state.workflows.filter((w) => w !== "none"));
  const newWf = new Set(answers.workflows.filter((w) => w !== "none"));
  const oldRefs = resolveSkillRefs(state.skillPackages, deps.packages, []);
  const newRefs = resolveSkillRefs(
    answers.skillPackages,
    deps.packages,
    answers.extraSkills,
  );
  const oldNames = new Set(oldRefs.map(skillName));
  const newNames = new Set(newRefs.map(skillName));
  const oldInstalledNames = new Set(state.installedSkills.map((s) => s.name));
  return {
    addedWorkflows: [...newWf].filter((w) => !oldWf.has(w)),
    removedWorkflows: [...oldWf].filter((w) => !newWf.has(w)),
    addedAgents: answers.agents.filter((a) => !state.agents.includes(a)),
    removedAgents: state.agents.filter((a) => !answers.agents.includes(a)),
    // guarded against installedSkills: a still-checked installed skill flows
    // through extraSkills (git refs) too, but it is neither a package addition
    // nor a fresh install — without the guard it would look "new" (it isn't in
    // oldNames, which only reflects skillPackages) and get exec-installed again.
    addedSkillRefs: newRefs.filter(
      (r) => !oldNames.has(skillName(r)) && !oldInstalledNames.has(skillName(r)),
    ),
    removedSkillRefs: oldRefs.filter((r) => !newNames.has(skillName(r))),
    removedInstalledSkills: state.installedSkills.filter(
      (s) => !newNames.has(s.name),
    ),
    linkModeChanged: state.linkMode !== answers.linkMode,
  };
}

// True when any state-persisted field differs — a plan can be empty while the
// state file still needs its single post-execution rewrite (projectType /
// launchAgent changes).
export function stateChanged(
  state: AgentSetupState,
  answers: Answers,
): boolean {
  const persisted = (s: {
    agents: AgentId[];
    launchAgent: AgentId | null;
    projectType: string;
    workflows: WorkflowId[];
    skillPackages: string[];
    linkMode: string;
  }) =>
    JSON.stringify({
      agents: s.agents,
      launchAgent: s.launchAgent,
      projectType: s.projectType,
      workflows: s.workflows,
      skillPackages: s.skillPackages,
      linkMode: s.linkMode,
    });
  return persisted(state) !== persisted(answers);
}

// Minimal plan for adjust mode (spec: diff(state, answers) 產生最小 plan).
// Additions ride the existing idempotent builders; removals use the Phase 1
// reverse mappings; a linkMode change becomes one migrate-link. No stateAction
// here — the caller writes state exactly once after execution.
export async function buildAdjustPlan(
  state: AgentSetupState,
  answers: Answers,
  ctx: ProjectContext,
  deps: AdjustDeps,
): Promise<WriteAction[]> {
  const diff = diffAdjust(state, answers, deps);
  const additions: WriteAction[] = [];
  const migrations: WriteAction[] = [];
  const removals: WriteAction[] = [];

  for (const wf of diff.addedWorkflows) {
    if (wf === "superpowers") {
      additions.push(...builtinSuperpowersActions());
      continue;
    }
    const mod = deps.modules[wf];
    if (mod) additions.push(...(await moduleToActions(mod)));
  }

  for (const ref of diff.addedSkillRefs) {
    additions.push(...(await skillRefToActions(ref)));
  }
  const installedNewSkills = additions.some(
    (a) => a.type === "copy-dir" && a.to.startsWith(".agents"),
  );
  // When linkMode also changes this round, the migrate-link below already
  // produces the correct .claude/skills end state (the new skills land in
  // .agents/skills first, then its cp/symlink covers them). Adding
  // claudeSkillsAction here too would run against the PRE-migration filesystem
  // and fail-stop: copy->link tries to unlink a directory, link->copy cp's a
  // dir into itself. So only emit it when the mode is unchanged.
  if (
    installedNewSkills &&
    answers.agents.includes("claude-code") &&
    !diff.linkModeChanged
  ) {
    additions.push(claudeSkillsAction(answers.linkMode));
  }

  for (const id of diff.addedAgents) {
    additions.push(...getAdapter(id).contribute(answers, ctx));
  }

  if (diff.linkModeChanged && answers.agents.includes("claude-code")) {
    migrations.push({
      type: "migrate-link",
      path: ".claude/skills",
      source: ".agents/skills",
      target: "../.agents/skills",
      toMode: answers.linkMode,
    });
  }

  for (const wf of diff.removedWorkflows) {
    if (wf === "superpowers") {
      removals.push(...builtinSuperpowersRemovalActions());
      continue;
    }
    const mod = deps.modules[wf];
    if (mod) {
      removals.push(...(await moduleRemovalActions(mod)));
    } else {
      console.warn(
        `airdy: workflow module "${wf}" is not available from any preset source; cannot compute its removal, skipping.`,
      );
    }
  }

  for (const ref of diff.removedSkillRefs) {
    // OLD linkMode decides whether derived .claude copies exist to clean up
    removals.push(...skillRemovalActions(ref, state.linkMode));
  }

  for (const s of diff.removedInstalledSkills) {
    removals.push(
      ...skillRemovalActions(
        { source: "git", repo: s.source, name: s.name },
        state.linkMode,
      ),
    );
  }

  for (const id of diff.removedAgents) {
    removals.push(...getAdapter(id).retract(state, ctx));
  }

  // The .claude/* gate applies to the contribute direction only; removal and
  // migration actions always pass (spec: retract 不受 gate 過濾).
  const hasClaude = answers.agents.includes("claude-code");
  const gatedAdditions = hasClaude
    ? additions
    : additions.filter((a) => !targetsClaudeDir(a));
  return [...gatedAdditions, ...migrations, ...removals];
}
