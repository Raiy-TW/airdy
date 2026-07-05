import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
  AgentId,
  Answers,
  LinkMode,
  ProjectType,
  SkillsPackage,
  WorkflowId,
} from "../types.js";

export interface Preferences {
  agent: AgentId;
  branch: string;
  linkMode: LinkMode;
}

export interface UserConfig {
  packages: Record<string, SkillsPackage>;
  preferences: Partial<Preferences>;
  presetSources: string[];
}

export const BUILTIN_PACKAGES: Record<string, SkillsPackage> = {
  core: { description: "Baseline skills", skills: [] },
  web: { description: "Web development", skills: [] },
  backend: { description: "Backend development", skills: [] },
  mobile: { description: "Mobile development", skills: [] },
  desktop: { description: "Desktop development", skills: [] },
};

export async function loadUserConfig(
  home: string = homedir(),
): Promise<UserConfig> {
  const path = join(home, ".config", "airdy", "config.json");
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as Partial<UserConfig>;
    return {
      packages: raw.packages ?? {},
      preferences: raw.preferences ?? {},
      presetSources: raw.presetSources ?? [],
    };
  } catch {
    return { packages: {}, preferences: {}, presetSources: [] };
  }
}

export function mergePackages(
  config: UserConfig,
): Record<string, SkillsPackage> {
  return { ...BUILTIN_PACKAGES, ...config.packages };
}

export async function loadAnswersFromConfig(
  configPath: string,
  root: string,
  copy: boolean,
): Promise<Answers> {
  const abs = isAbsolute(configPath) ? configPath : join(root, configPath);
  const raw = JSON.parse(await readFile(abs, "utf8")) as Partial<Answers>;
  if (!raw.agents || raw.agents.length === 0) {
    throw new Error("config: 'agents' must be a non-empty array");
  }
  if (!raw.projectType) {
    throw new Error("config: 'projectType' is required");
  }
  const agents = raw.agents as AgentId[];
  return {
    agents,
    launchAgent: raw.launchAgent ?? agents[0],
    projectType: raw.projectType as ProjectType,
    workflows: (raw.workflows as WorkflowId[]) ?? ["none"],
    skillPackages: raw.skillPackages ?? [],
    extraSkills: raw.extraSkills ?? [],
    git: raw.git ?? { kind: "skip" },
    linkMode: raw.linkMode ?? (copy ? "copy" : "link"),
    autoLaunch: raw.autoLaunch ?? true,
  };
}
