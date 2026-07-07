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
} from "./wizard.js";
import type {
  AgentId,
  AgentSetupState,
  Answers,
  LinkMode,
  ProjectType,
  WorkflowId,
} from "../types.js";

// Adjust-mode wizard: the setup wizard's prompt vocabulary, but every prompt
// is prefilled from the recorded state, and the one-shot git step is omitted
// entirely (git actions are not recorded in state and never re-run).
export async function runAdjustWizard(
  userConfig: UserConfig,
  state: AgentSetupState,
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

  const packages = mergePackages(userConfig);
  const skillPackages = await multiselect({
    message: "Skill packages? (deselecting removes the installed skill dirs)",
    options: Object.entries(packages).map(([name, p]) => ({
      value: name,
      label: name,
      hint: p.description,
    })),
    initialValues: state.skillPackages.filter((name) => name in packages),
    required: false,
  });
  if (isCancel(skillPackages)) {
    cancel("Cancelled");
    return null;
  }

  const extraUrls = await text({
    message:
      "Extra skills by git URL (comma-separated, optional; git installs land post-MVP)",
    placeholder: "github.com/owner/repo/skills/foo",
    defaultValue: "",
  });
  if (isCancel(extraUrls)) {
    cancel("Cancelled");
    return null;
  }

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
    skillPackages: skillPackages as string[],
    extraSkills: parseExtraSkillUrls(extraUrls as string),
    git: { kind: "skip" },
    linkMode: linkMode as LinkMode,
    autoLaunch: launch.autoLaunch,
  };
}
