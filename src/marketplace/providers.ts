import type { CuratedEntry, ProjectType } from "../types.js";

export function suggestFor(
  projectType: ProjectType,
  entries: CuratedEntry[],
): CuratedEntry[] {
  return entries.filter((e) => e.projectTypes.includes(projectType));
}

export interface SuggestProvider {
  suggest(projectType: ProjectType): CuratedEntry[];
}

export function curatedProvider(entries: CuratedEntry[]): SuggestProvider {
  return { suggest: (pt) => suggestFor(pt, entries) };
}
