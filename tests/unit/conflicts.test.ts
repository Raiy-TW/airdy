import { describe, it, expect } from "vitest";
import {
  resolveConflict,
  resolveLinkConflict,
  previewAction,
  applyChoice,
  unifiedDiff,
} from "../../src/plan/conflicts.js";
import type { WriteAction } from "../../src/types.js";

const write: WriteAction = {
  type: "write-file",
  path: "AGENTS.md",
  mode: "create",
  contents: "# new\n",
};

describe("resolveConflict", () => {
  it("proceeds when the file does not exist", () => {
    expect(resolveConflict(write, null, new Set())).toBe("proceed");
  });

  it("needs a user decision for an existing non-airdy file", () => {
    expect(resolveConflict(write, "# theirs\n", new Set())).toBe("needs-user");
  });

  it("proceeds only for paths airdy actually wrote (per-path provenance)", () => {
    // a recorded state file alone is NOT enough — the specific path must be owned
    expect(resolveConflict(write, "# theirs\n", new Set(["AGENTS.md"]))).toBe(
      "proceed",
    );
    expect(resolveConflict(write, "# theirs\n", new Set(["OTHER.md"]))).toBe(
      "needs-user",
    );
  });

  it("always proceeds for airdy's own state file", () => {
    const state: WriteAction = {
      type: "write-file",
      path: "agentsetup.json",
      mode: "overwrite",
      contents: "{}",
    };
    expect(resolveConflict(state, "{}", new Set())).toBe("proceed");
  });

  it("proceeds without asking when the existing content equals the planned content", () => {
    expect(resolveConflict(write, "# new\n", new Set())).toBe("proceed");
  });

  it("proceeds for additive merge actions", () => {
    const md: WriteAction = {
      type: "merge-markdown",
      path: "AGENTS.md",
      marker: "m",
      section: "s",
    };
    const json: WriteAction = {
      type: "merge-json",
      path: ".claude/settings.json",
      patch: {},
    };
    expect(resolveConflict(md, "# theirs\n", new Set())).toBe("proceed");
    expect(resolveConflict(json, "{}", new Set())).toBe("proceed");
  });
});

describe("resolveLinkConflict", () => {
  it("proceeds when the destination does not exist", () => {
    expect(
      resolveLinkConflict(
        ".claude/skills",
        "../.agents/skills",
        { exists: false, currentLink: null },
        new Set(),
      ),
    ).toBe("proceed");
  });

  it("needs a user decision for a pre-existing non-airdy destination", () => {
    expect(
      resolveLinkConflict(
        ".claude/skills",
        "../.agents/skills",
        { exists: true, currentLink: null },
        new Set(),
      ),
    ).toBe("needs-user");
  });

  it("proceeds when a symlink already points at the desired target", () => {
    expect(
      resolveLinkConflict(
        ".claude/skills",
        "../.agents/skills",
        { exists: true, currentLink: "../.agents/skills" },
        new Set(),
      ),
    ).toBe("proceed");
  });

  it("proceeds for an airdy-owned destination (copy-dir re-run)", () => {
    expect(
      resolveLinkConflict(
        ".claude/skills",
        null,
        { exists: true, currentLink: null },
        new Set([".claude/skills"]),
      ),
    ).toBe("proceed");
  });

  it("needs a user decision for a pre-existing non-airdy copy-dir target", () => {
    expect(
      resolveLinkConflict(
        ".agents/skills/demo",
        null,
        { exists: true, currentLink: null },
        new Set(),
      ),
    ).toBe("needs-user");
  });
});

describe("applyChoice", () => {
  it("skip drops the action", () => {
    expect(applyChoice(write, "skip", "# theirs\n")).toBeNull();
  });

  it("overwrite forces overwrite mode", () => {
    expect(applyChoice(write, "overwrite", "# theirs\n")).toEqual({
      ...write,
      mode: "overwrite",
    });
  });

  it("merge appends the planned contents after the existing ones", () => {
    const merged = applyChoice(write, "merge", "# theirs\n");
    expect(merged).toMatchObject({ type: "write-file", mode: "overwrite" });
    expect((merged as { contents: string }).contents).toBe(
      "# theirs\n\n# new\n",
    );
  });
});

describe("previewAction / unifiedDiff", () => {
  it("previews the planned write result", () => {
    expect(previewAction(write, "# theirs\n")).toBe("# new\n");
  });

  it("marks removed and added lines", () => {
    const diff = unifiedDiff("a\nb\n", "a\nc\n", "f.txt");
    expect(diff).toContain("--- f.txt (existing)");
    expect(diff).toContain("+++ f.txt (planned)");
    expect(diff).toContain("- b");
    expect(diff).toContain("+ c");
  });
});
