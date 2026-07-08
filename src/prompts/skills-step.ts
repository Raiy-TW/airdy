import type { CuratedEntry, SkillRef, SkillsPackage } from "../types.js";

export const SEARCH_SENTINEL = "__search__";
export const GIT_URL_SENTINEL = "__git_url__";
const CURATED_PREFIX = "curated:";
const PKG_PREFIX = "pkg:";

export interface SkillOption {
  value: string;
  label: string;
  hint?: string;
}

function hintFor(e: CuratedEntry): string {
  return e.stars ? `${e.description} (★ ${e.stars})` : e.description;
}

export function buildSkillOptions(
  suggestions: CuratedEntry[],
  userPackages: Record<string, SkillsPackage>,
): { options: SkillOption[]; initialValues: string[] } {
  const options: SkillOption[] = [
    ...suggestions.map((e) => ({
      value: `${CURATED_PREFIX}${e.name}`,
      label: e.name,
      hint: hintFor(e),
    })),
    ...Object.entries(userPackages).map(([name, p]) => ({
      value: `${PKG_PREFIX}${name}`,
      label: `[pkg] ${name}`,
      hint: p.description,
    })),
    { value: SEARCH_SENTINEL, label: "Search marketplace…" },
    { value: GIT_URL_SENTINEL, label: "Advanced: add by git URL" },
  ];
  const initialValues = suggestions.map((e) => `${CURATED_PREFIX}${e.name}`);
  return { options, initialValues };
}

export function curatedToRef(entry: CuratedEntry): SkillRef {
  return {
    source: "git",
    repo: entry.source.repo,
    subdir: entry.source.subdir,
    name: entry.name,
  };
}

export function partitionSkillSelection(
  selected: string[],
  suggestions: CuratedEntry[],
): {
  skillPackages: string[];
  curatedRefs: SkillRef[];
  wantSearch: boolean;
  wantGitUrl: boolean;
} {
  const byName = new Map(suggestions.map((e) => [e.name, e]));
  const skillPackages: string[] = [];
  const curatedRefs: SkillRef[] = [];
  let wantSearch = false;
  let wantGitUrl = false;
  for (const v of selected) {
    if (v === SEARCH_SENTINEL) wantSearch = true;
    else if (v === GIT_URL_SENTINEL) wantGitUrl = true;
    else if (v.startsWith(PKG_PREFIX)) skillPackages.push(v.slice(PKG_PREFIX.length));
    else if (v.startsWith(CURATED_PREFIX)) {
      const e = byName.get(v.slice(CURATED_PREFIX.length));
      if (e) curatedRefs.push(curatedToRef(e));
    }
  }
  return { skillPackages, curatedRefs, wantSearch, wantGitUrl };
}
