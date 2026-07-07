import { homedir } from "node:os";
import { join, basename } from "node:path";
import type { LinkMode, SkillRef, SkillsPackage, WriteAction } from "../types.js";

export function expandHome(p: string): string {
  return p.startsWith("~") ? join(homedir(), p.slice(1)) : p;
}

function identity(ref: SkillRef): string {
  return [ref.source, ref.path, ref.repo, ref.subdir, ref.id]
    .filter(Boolean)
    .join("|");
}

export function resolveSkillRefs(
  packageNames: string[],
  packages: Record<string, SkillsPackage>,
  extraSkills: SkillRef[],
): SkillRef[] {
  const all: SkillRef[] = [];
  for (const name of packageNames) {
    const pkg = packages[name];
    if (pkg) all.push(...pkg.skills);
  }
  all.push(...extraSkills);
  const seen = new Set<string>();
  const out: SkillRef[] = [];
  for (const ref of all) {
    const key = identity(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ref);
  }
  return out;
}

export function skillName(ref: SkillRef): string {
  if (ref.source === "local" && ref.path) return basename(expandHome(ref.path));
  if (ref.source === "git" && ref.subdir) return basename(ref.subdir);
  if (ref.source === "git" && ref.repo) return basename(ref.repo);
  if (ref.source === "marketplace" && ref.id) return ref.id.split("/").pop()!;
  throw new Error(
    `Cannot derive a skill name from ref: ${JSON.stringify(ref)}`,
  );
}

export async function skillRefToActions(ref: SkillRef): Promise<WriteAction[]> {
  const name = skillName(ref);
  const dest = join(".agents", "skills", name);
  if (ref.source === "local") {
    return [{ type: "copy-dir", from: expandHome(ref.path!), to: dest }];
  }
  if (ref.source === "git") {
    console.warn(
      `airdy: git-source skill installs (${name} from ${ref.repo}) are coming post-MVP; skipped.`,
    );
    return [];
  }
  console.warn(
    `airdy: marketplace skills are not yet supported (${ref.id}); skipped. Use a git URL instead.`,
  );
  return [];
}

// Reverse of skillRefToActions for a deselected skill. Order matters in copy
// mode: the derived .claude copy is removed FIRST, while the .agents dir it
// is compared against is still on disk.
export function skillRemovalActions(
  ref: SkillRef,
  linkMode: LinkMode,
): WriteAction[] {
  const name = skillName(ref);
  const dest = join(".agents", "skills", name);
  const actions: WriteAction[] = [];
  if (linkMode === "copy") {
    actions.push({
      type: "remove-dir",
      path: join(".claude", "skills", name),
      compareTo: dest,
    });
  }
  actions.push({
    type: "remove-dir",
    path: dest,
    compareTo:
      ref.source === "local" && ref.path ? expandHome(ref.path) : undefined,
  });
  return actions;
}
