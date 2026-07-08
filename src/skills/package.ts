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

// A skill name becomes BOTH a filesystem dest (`.agents/skills/<name>` and the
// derived `.claude/skills/<name>`) AND an argv token for `npx skills add`. A
// poisoned curated feed/cache entry or a crafted ref could smuggle a name like
// "../../owned" (escapes the skills dir while still inside the project root, so
// the executor's project-root containment doesn't catch it) or "-x" (parsed as
// a flag). Restrict names to a single safe path segment: non-empty, no path
// separators, not "." / "..", and not option-like. This is the single
// derivation chokepoint every install/removal action passes through.
export function isSafeSkillName(name: string): boolean {
  return (
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    !name.startsWith("-") &&
    /^[A-Za-z0-9._-]+$/.test(name)
  );
}

export function skillName(ref: SkillRef): string {
  if (ref.name) return ref.name;
  if (ref.source === "local" && ref.path) return basename(expandHome(ref.path));
  if (ref.source === "git" && ref.subdir) return basename(ref.subdir);
  if (ref.source === "git" && ref.repo) return basename(ref.repo);
  if (ref.source === "marketplace" && ref.id) return ref.id.split("/").pop()!;
  throw new Error(
    `Cannot derive a skill name from ref: ${JSON.stringify(ref)}`,
  );
}

export function refToInstallAction(ref: SkillRef): WriteAction | null {
  const name = skillName(ref);
  if (!isSafeSkillName(name)) {
    console.warn(
      `airdy: refusing to install skill with unsafe name ${JSON.stringify(name)} — cannot escape .agents/skills; skipped.`,
    );
    return null;
  }
  const sourceArg = ref.repo!;
  // sourceArg is a positional argv token for `npx skills add` with no `--`
  // terminator. A repo/URL beginning "-" (e.g. "--registry=https://evil") could
  // be parsed by a downstream tool as a FLAG rather than a source. execFile
  // keeps this shell-safe, but option-injection is still possible — reject it.
  if (sourceArg.startsWith("-")) {
    console.warn(
      `airdy: refusing to install skill ${JSON.stringify(name)} from an option-like source ${JSON.stringify(sourceArg)}; skipped.`,
    );
    return null;
  }
  const dest = join(".agents", "skills", name);
  return { type: "exec-install", name, sourceArg, dest };
}

export async function skillRefToActions(ref: SkillRef): Promise<WriteAction[]> {
  if (ref.source === "local") {
    const name = skillName(ref);
    if (!isSafeSkillName(name)) {
      console.warn(
        `airdy: refusing to install skill with unsafe name ${JSON.stringify(name)} — cannot escape .agents/skills; skipped.`,
      );
      return [];
    }
    const dest = join(".agents", "skills", name);
    return [{ type: "copy-dir", from: expandHome(ref.path!), to: dest }];
  }
  if (ref.repo) {
    const action = refToInstallAction(ref);
    return action ? [action] : [];
  }
  console.warn(
    `airdy: cannot install skill ${JSON.stringify(ref)} — no repo to pass to \`npx skills add\`; skipped.`,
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
  if (!isSafeSkillName(name)) {
    console.warn(
      `airdy: refusing to remove skill with unsafe name ${JSON.stringify(name)} — cannot escape .agents/skills; skipped.`,
    );
    return [];
  }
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
