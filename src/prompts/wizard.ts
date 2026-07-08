import {
  intro,
  outro,
  select,
  multiselect,
  confirm,
  text,
  isCancel,
  cancel,
} from "@clack/prompts";
import { basename } from "node:path";
import { allAdapters } from "../adapters/index.js";
import { mergePackages } from "../config/user.js";
import type { UserConfig } from "../config/user.js";
import {
  buildSkillOptions,
  partitionSkillSelection,
  SEARCH_SENTINEL,
  GIT_URL_SENTINEL,
} from "./skills-step.js";
import { resolveToRef, SkillsMpQuotaError } from "../marketplace/skillsmp.js";
import { suggestFor } from "../marketplace/providers.js";
import type {
  AgentId,
  Answers,
  CuratedEntry,
  GitAction,
  ProjectContext,
  ProjectType,
  SearchResult,
  SkillRef,
  SkillsPackage,
  WorkflowId,
} from "../types.js";

export const PROJECT_TYPES: { value: ProjectType; label: string }[] = [
  { value: "web", label: "Web frontend / full-stack" },
  { value: "mobile-app", label: "Mobile app" },
  { value: "backend", label: "Backend service / API" },
  { value: "desktop", label: "Desktop app" },
  { value: "oss-fork", label: "Open-source fork" },
  { value: "minimal", label: "Minimal / unspecified" },
];

export const WORKFLOWS: { value: WorkflowId; label: string; hint?: string }[] = [
  {
    value: "superpowers",
    label: "superpowers",
    hint: "brainstorm -> plan -> TDD -> review",
  },
  { value: "verify-loop", label: "verify-loop", hint: "needs a preset source" },
  { value: "ship-gate", label: "ship-gate", hint: "needs a preset source" },
  { value: "none", label: "none" },
];

// A re-run restores the prior skill-package choice; a fresh run selects none
// (curated suggestions drive the pre-selection now, see the skills step).
export function initialSkillPackages(
  prefill: Partial<Answers>,
  offered: Record<string, SkillsPackage>,
): string[] {
  return (prefill.skillPackages ?? []).filter((name) => name in offered);
}

export function parseExtraSkillUrls(input: string): SkillRef[] {
  return input
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((token) => {
      const clean = token.replace(/^https?:\/\//, "").replace(/\.git$/, "");
      const parts = clean.split("/");
      const repo = parts.slice(0, 3).join("/");
      const subdir = parts.length > 3 ? parts.slice(3).join("/") : undefined;
      return { source: "git", repo, subdir };
    });
}

async function promptGit(
  ctx: ProjectContext,
  prefill: Partial<Answers>,
): Promise<GitAction | null> {
  const kind = await select({
    message: "Git setup?",
    options: [
      { value: "init", label: "git init (branch main)" },
      { value: "clone", label: "git clone a URL" },
      { value: "gh-create", label: "gh repo create" },
      { value: "skip", label: "skip" },
    ],
    initialValue: prefill.git?.kind ?? (ctx.isGitRepo ? "skip" : "init"),
  });
  if (isCancel(kind)) return null;
  if (kind === "init") {
    const branch = await text({
      message: "Branch name?",
      defaultValue: "main",
      placeholder: "main",
    });
    if (isCancel(branch)) return null;
    return { kind: "init", branch: (branch as string) || "main" };
  }
  if (kind === "clone") {
    const url = await text({
      message: "Repository URL?",
      placeholder: "https://github.com/owner/repo.git",
    });
    if (isCancel(url)) return null;
    return { kind: "clone", url: url as string };
  }
  if (kind === "gh-create") {
    const name = await text({
      message: "New repo name?",
      defaultValue: basename(ctx.cwd),
    });
    if (isCancel(name)) return null;
    const vis = await select({
      message: "Visibility?",
      options: [
        { value: "private", label: "private" },
        { value: "public", label: "public" },
      ],
      initialValue: "private",
    });
    if (isCancel(vis)) return null;
    return {
      kind: "gh-create",
      name: name as string,
      visibility: vis as "private" | "public",
    };
  }
  return { kind: "skip" };
}

// Shared final step of both wizards: pick which agent to launch (or print the
// command only). Returns null when the user cancels.
export async function promptLaunch(
  agentList: AgentId[],
  prefillLaunch: AgentId | null,
): Promise<{ launchAgent: AgentId | null; autoLaunch: boolean } | null> {
  let launchAgent: AgentId | null = agentList[0] ?? null;
  let autoLaunch = true;
  const PRINT_ONLY = "__print__";
  if (agentList.length > 1) {
    const launchOptions: { value: string; label: string }[] = [
      ...agentList.map((id) => ({
        value: id as string,
        label: `launch ${id}`,
      })),
      { value: PRINT_ONLY, label: "print the command and exit" },
    ];
    const chosen = await select({
      message: "Launch an agent now?",
      options: launchOptions,
      initialValue: (prefillLaunch ?? agentList[0]) as string,
    });
    if (isCancel(chosen)) return null;
    if (chosen === PRINT_ONLY) {
      autoLaunch = false; // keep launchAgent as the first agent for the printout
    } else {
      launchAgent = chosen as AgentId;
    }
  } else if (launchAgent) {
    const go = await confirm({ message: `Launch ${launchAgent} now?` });
    if (isCancel(go)) return null;
    autoLaunch = go;
  }
  return { launchAgent, autoLaunch };
}

export interface WizardDeps {
  suggestions: CuratedEntry[];
  search: (query: string) => Promise<SearchResult[]>;
}

// Repeatable marketplace search: keep prompting for a query until the user
// submits an empty one; each round adds the picked results. Errors (quota /
// network) print a hint and end the loop — the wizard never aborts.
export async function runSearchLoop(
  search: (q: string) => Promise<SearchResult[]>,
): Promise<SkillRef[]> {
  const picked: SkillRef[] = [];
  for (;;) {
    const q = await text({
      message: "Search marketplace (empty to finish):",
      defaultValue: "",
    });
    if (isCancel(q)) return picked;
    const query = (q as string).trim();
    if (!query) return picked;
    let results: SearchResult[];
    try {
      results = await search(query);
    } catch (err) {
      const msg = err instanceof SkillsMpQuotaError ? err.message : `search failed: ${(err as Error).message}`;
      console.warn(`! ${msg}`);
      return picked;
    }
    if (results.length === 0) {
      console.log("No matches.");
      continue;
    }
    const chosen = await multiselect({
      message: `Results for "${query}" (space to toggle):`,
      options: results.map((r) => ({
        value: r.id,
        label: r.name,
        hint: r.stars ? `${r.description} (★ ${r.stars})` : r.description,
      })),
      required: false,
    });
    if (isCancel(chosen)) return picked;
    const byId = new Map(results.map((r) => [r.id, r]));
    for (const id of chosen as string[]) {
      const r = byId.get(id);
      if (r) picked.push(resolveToRef(r));
    }
  }
}

export async function runWizard(
  ctx: ProjectContext,
  userConfig: UserConfig,
  prefill: Partial<Answers>,
  deps: WizardDeps,
): Promise<Answers | null> {
  intro("airdy — project setup");

  const agents = await multiselect({
    message: "Which coding agent(s) to configure?",
    options: allAdapters.map((a) => ({ value: a.id, label: a.id })),
    initialValues: prefill.agents ?? ["claude-code"],
    required: true,
  });
  if (isCancel(agents)) {
    cancel("Cancelled");
    return null;
  }

  const projectType = await select({
    message: "Project type?",
    options: PROJECT_TYPES,
    initialValue: prefill.projectType ?? "minimal",
  });
  if (isCancel(projectType)) {
    cancel("Cancelled");
    return null;
  }

  const workflows = await multiselect({
    message: "Development workflows?",
    options: WORKFLOWS,
    initialValues: prefill.workflows ?? ["none"],
    required: true,
  });
  if (isCancel(workflows)) {
    cancel("Cancelled");
    return null;
  }

  // Curated suggestions are filtered to the just-chosen project type (spec §1:
  // 建議項依 projectType 過濾). deps.suggestions is the full bundled snapshot;
  // only entries tagged for this type are shown and pre-selected — so picking
  // "backend" never pre-checks a web-only skill.
  const suggestions = suggestFor(projectType as ProjectType, deps.suggestions);
  const userPackages = mergePackages(userConfig);
  const { options: skillOptions, initialValues: skillInitials } = buildSkillOptions(
    suggestions,
    userPackages,
  );
  const skillChoice = await multiselect({
    message: "Skills (suggested for this project type are pre-selected):",
    options: skillOptions,
    initialValues: prefill.skillPackages
      ? prefill.skillPackages.map((n) => `pkg:${n}`)
      : skillInitials,
    required: false,
  });
  if (isCancel(skillChoice)) {
    cancel("Cancelled");
    return null;
  }
  const partition = partitionSkillSelection(
    skillChoice as string[],
    suggestions,
  );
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

  const git = await promptGit(ctx, prefill);
  if (!git) {
    cancel("Cancelled");
    return null;
  }

  const agentList = agents as AgentId[];
  const launch = await promptLaunch(agentList, prefill.launchAgent ?? null);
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
    extraSkills: [...partition.curatedRefs, ...marketplaceRefs, ...gitUrlRefs],
    git,
    linkMode: prefill.linkMode ?? userConfig.preferences.linkMode ?? "link",
    autoLaunch: launch.autoLaunch,
  };
}

export async function confirmPlan(): Promise<boolean> {
  const ok = await confirm({ message: "Apply these changes?" });
  if (isCancel(ok)) return false;
  return ok as boolean;
}

// Brownfield gate: shown after the read-only import summary, before the
// wizard. Declining leaves the project completely untouched.
export async function confirmContinueSetup(): Promise<boolean> {
  const ok = await confirm({ message: "Continue into setup?" });
  if (isCancel(ok)) return false;
  return ok as boolean;
}
