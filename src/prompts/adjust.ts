import {
  intro,
  outro,
  select,
  multiselect,
  text,
  isCancel,
  cancel,
} from "@clack/prompts";
import { mergePackages } from "../config/user.js";
import type { UserConfig } from "../config/user.js";
import { allAdapters } from "../adapters/index.js";
import {
  PROJECT_TYPES,
  WORKFLOWS,
  parseExtraSkillUrls,
  promptLaunch,
  runSearchLoop,
} from "./wizard.js";
import { buildSkillOptions, partitionSkillSelection } from "./skills-step.js";
import type { SkillOption } from "./skills-step.js";
import type {
  AgentId,
  AgentSetupState,
  Answers,
  LinkMode,
  ProjectType,
  SearchResult,
  SkillRef,
  WorkflowId,
} from "../types.js";

// Adjust-mode wizard: the setup wizard's prompt vocabulary, but every prompt
// is prefilled from the recorded state, and the one-shot git step is omitted
// entirely (git actions are not recorded in state and never re-run).
// deps carries only the marketplace `search` function — adjust deliberately
// does NOT take curated suggestions: it lists what is already installed +
// selected, and new skills are added via the explicit search / git-URL flows.
// This keeps adjust (and --yes) off curated.json and the network entirely
// (Task 15/16 invariant; the curated snapshot loads in the fresh wizard only).
export async function runAdjustWizard(
  userConfig: UserConfig,
  state: AgentSetupState,
  deps: { search: (query: string) => Promise<SearchResult[]> },
): Promise<Answers | null> {
  intro("airdy — adjust configuration");

  const agents = await multiselect({
    message: "Which coding agent(s) to configure?",
    options: allAdapters.map((a) => ({ value: a.id, label: a.id })),
    initialValues: state.agents,
    required: true,
  });
  if (isCancel(agents)) {
    cancel("Cancelled");
    return null;
  }

  const projectType = await select({
    message: "Project type? (changing it will NOT rewrite AGENTS.md)",
    options: PROJECT_TYPES,
    initialValue: state.projectType,
  });
  if (isCancel(projectType)) {
    cancel("Cancelled");
    return null;
  }

  const workflows = await multiselect({
    message: "Development workflows? (deselecting removes its files/sections)",
    options: WORKFLOWS,
    initialValues: state.workflows,
    required: true,
  });
  if (isCancel(workflows)) {
    cancel("Cancelled");
    return null;
  }

  const userPackages = mergePackages(userConfig);
  // Empty suggestions => buildSkillOptions yields only the user-package options
  // plus the search / git-URL sentinels (no curated group). Adjust never lists
  // curated discovery — see the runAdjustWizard docstring.
  const { options: skillOptions } = buildSkillOptions([], userPackages);
  // Every currently-installed skill (via `npx skills add`) is listed and
  // pre-checked; deselecting one drops it from extraSkills, which
  // buildAdjustPlan's diff turns into a remove-dir (see plan/adjust.ts).
  const installedOptions: SkillOption[] = state.installedSkills.map((s) => ({
    value: `installed:${s.name}`,
    label: s.name,
    hint: `installed from ${s.source}`,
  }));
  // state.skillPackages is also pre-checked — the whole point of adjust mode
  // is every prompt starts from the recorded state (see module docstring).
  const pkgInitials = state.skillPackages
    .filter((name) => name in userPackages)
    .map((name) => `pkg:${name}`);
  const skillChoice = await multiselect({
    message:
      "Skills — installed skills and selected packages are pre-checked; deselect to remove, or add via search / git URL:",
    options: [...installedOptions, ...skillOptions],
    initialValues: [...installedOptions.map((o) => o.value), ...pkgInitials],
    required: false,
  });
  if (isCancel(skillChoice)) {
    cancel("Cancelled");
    return null;
  }
  const selected = skillChoice as string[];
  // No curated options are shown, so partition.curatedRefs is always empty;
  // pass [] and rely only on skillPackages / wantSearch / wantGitUrl.
  const partition = partitionSkillSelection(selected, []);
  const marketplaceRefs: SkillRef[] = [];
  if (partition.wantSearch) {
    marketplaceRefs.push(...(await runSearchLoop(deps.search)));
  }
  let gitUrlRefs: SkillRef[] = [];
  if (partition.wantGitUrl) {
    const extraUrls = await text({
      message: "Add skills by git URL (comma-separated):",
      placeholder: "github.com/owner/repo/skills/foo",
      defaultValue: "",
    });
    if (isCancel(extraUrls)) {
      cancel("Cancelled");
      return null;
    }
    gitUrlRefs = parseExtraSkillUrls(extraUrls as string);
  }
  // Still-checked installed skills round-trip back into a git ref so
  // buildAdjustPlan's diff sees them as unchanged (guarded — see
  // diffAdjust's oldInstalledNames); unchecked ones simply drop out.
  const keptInstalledRefs: SkillRef[] = state.installedSkills
    .filter((s) => selected.includes(`installed:${s.name}`))
    .map((s) => ({ source: "git", repo: s.source, name: s.name }));

  const linkMode = await select({
    message: ".claude/skills mode?",
    options: [
      { value: "link", label: "link — symlink to .agents/skills" },
      { value: "copy", label: "copy — physical copy of .agents/skills" },
    ],
    initialValue: state.linkMode,
  });
  if (isCancel(linkMode)) {
    cancel("Cancelled");
    return null;
  }

  const agentList = agents as AgentId[];
  const launch = await promptLaunch(agentList, state.launchAgent);
  if (!launch) {
    cancel("Cancelled");
    return null;
  }

  outro("Choices captured.");
  return {
    agents: agentList,
    launchAgent: launch.launchAgent,
    projectType: projectType as ProjectType,
    workflows: workflows as WorkflowId[],
    skillPackages: partition.skillPackages,
    extraSkills: [...marketplaceRefs, ...gitUrlRefs, ...keptInstalledRefs],
    git: { kind: "skip" },
    linkMode: linkMode as LinkMode,
    autoLaunch: launch.autoLaunch,
  };
}
