import type { SkillRef } from "../types.js";

// skills.sh search is OIDC-gated (Spike A: NOT_FEASIBLE), so skills.sh is an
// install-only source: a slug becomes a git ref for `npx skills add`.
export function slugToRef(slug: string): SkillRef {
  const [repo, skill] = slug.split("#");
  const ref: SkillRef = { source: "git", repo };
  if (skill) ref.name = skill;
  return ref;
}
