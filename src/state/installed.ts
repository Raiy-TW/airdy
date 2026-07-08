import { join } from "node:path";
import type { ExecReport, InstalledSkill, WriteAction } from "../types.js";

// Union prior installedSkills with exec-installs that actually ran this round,
// minus skills whose `.agents/skills/<name>` removal applied. Dedup by name.
export function nextInstalledSkills(
  prior: InstalledSkill[],
  finalPlan: WriteAction[],
  report: ExecReport,
): InstalledSkill[] {
  const applied = new Set(report.applied);
  const byName = new Map(prior.map((s) => [s.name, s]));
  for (const action of finalPlan) {
    if (action.type === "exec-install" && applied.has(action.dest)) {
      byName.set(action.name, { name: action.name, source: action.sourceArg });
    }
    if (action.type === "remove-dir" && applied.has(action.path)) {
      const name = action.path.startsWith(join(".agents", "skills") + "/")
        ? action.path.slice((join(".agents", "skills") + "/").length)
        : null;
      if (name && byName.has(name)) byName.delete(name);
    }
  }
  return [...byName.values()];
}
