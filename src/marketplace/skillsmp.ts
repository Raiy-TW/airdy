import type { SearchResult, SkillRef } from "../types.js";

const SEARCH_URL = "https://skillsmp.com/api/v1/skills/search";
const DEFAULT_LIMIT = 20;

export class SkillsMpQuotaError extends Error {
  constructor() {
    super(
      "SkillsMP anonymous search quota is exhausted (50/day). Add an API key in ~/.config/airdy/config.json, or add the skill by git URL instead.",
    );
    this.name = "SkillsMpQuotaError";
  }
}

export interface SkillsMpDeps {
  fetchImpl: typeof fetch;
  apiKey?: string;
}

interface RawSkill {
  id: string;
  name: string;
  description: string;
  githubUrl: string;
  stars?: number;
}

// https://github.com/owner/repo -> github.com/owner/repo (skills add shorthand)
function toRepo(githubUrl: string): string {
  return githubUrl.replace(/^https?:\/\//, "").replace(/\.git$/, "");
}

export async function searchSkillsMp(
  query: string,
  deps: SkillsMpDeps,
): Promise<SearchResult[]> {
  const url = `${SEARCH_URL}?q=${encodeURIComponent(query)}&limit=${DEFAULT_LIMIT}`;
  const headers: Record<string, string> = {};
  if (deps.apiKey) headers.authorization = `Bearer ${deps.apiKey}`;
  const res = await deps.fetchImpl(url, { headers });
  if (res.status === 429) throw new SkillsMpQuotaError();
  if (!res.ok) throw new Error(`SkillsMP search failed: HTTP ${res.status}`);
  const body = (await res.json()) as { data?: { skills?: RawSkill[] } };
  const skills = body.data?.skills ?? [];
  // A network response may carry incomplete entries; skip any missing a field
  // we need rather than throwing on the whole batch.
  return skills
    .filter((s) => s && s.id && s.name && s.githubUrl)
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      repo: toRepo(s.githubUrl),
      stars: s.stars,
    }));
}

export function resolveToRef(result: SearchResult): SkillRef {
  return { source: "git", repo: result.repo, name: result.name };
}
