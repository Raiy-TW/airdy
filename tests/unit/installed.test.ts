import { describe, it, expect } from "vitest";
import { nextInstalledSkills } from "../../src/state/installed.js";
import type { ExecReport, WriteAction } from "../../src/types.js";

const report = (applied: string[]): ExecReport => ({
  applied, skipped: [], failed: null, failures: [],
});

describe("nextInstalledSkills", () => {
  it("records applied exec-installs and dedups by name", () => {
    const plan: WriteAction[] = [
      { type: "exec-install", name: "a", sourceArg: "x/y", dest: ".agents/skills/a" },
    ];
    expect(nextInstalledSkills([], plan, report([".agents/skills/a"]))).toEqual([
      { name: "a", source: "x/y" },
    ]);
  });

  it("drops an entry whose skill dir removal applied", () => {
    const plan: WriteAction[] = [
      { type: "remove-dir", path: ".agents/skills/a" },
    ];
    expect(
      nextInstalledSkills([{ name: "a", source: "x/y" }], plan, report([".agents/skills/a"])),
    ).toEqual([]);
  });

  it("keeps a prior entry when nothing touched it", () => {
    expect(nextInstalledSkills([{ name: "a", source: "x/y" }], [], report([]))).toEqual([
      { name: "a", source: "x/y" },
    ]);
  });
});
