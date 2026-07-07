import type { ProjectType } from "../types.js";
import { renderTemplate } from "../merge/template.js";
import { AGENTS_SKELETON, PROFILES } from "./templates.js";

export function renderProfile(
  type: ProjectType,
  vars: { projectName: string },
): { agentsMd: string; gitignore: string; suggestedPackages: string[] } {
  const def = PROFILES[type];
  const agentsMd = renderTemplate(AGENTS_SKELETON, {
    projectName: vars.projectName,
    typeLabel: def.typeLabel,
    stackNotes: def.stackNotes,
  });
  return {
    agentsMd,
    gitignore: def.gitignore,
    suggestedPackages: def.suggestedPackages,
  };
}
