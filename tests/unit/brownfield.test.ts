import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanBrownfield, describeBrownfield } from "../../src/scan/brownfield.js";
import { CLAUDE_POINTER } from "../../src/adapters/claude-code.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-brown-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("scanBrownfield", () => {
  it("returns an empty list for a greenfield directory", async () => {
    expect(await scanBrownfield(root)).toEqual([]);
  });

  it("classifies each fingerprint into the four spec categories", async () => {
    await writeFile(join(root, "AGENTS.md"), "# Mine\n");
    await writeFile(join(root, "CLAUDE.md"), "my own instructions\n");
    await mkdir(join(root, ".claude", "skills"), { recursive: true });
    await mkdir(join(root, ".claude", "hooks"), { recursive: true });
    await mkdir(join(root, ".codex"), { recursive: true });
    await writeFile(join(root, ".claude", "settings.json"), "{}");
    const entries = await scanBrownfield(root);
    const byPath = new Map(entries.map((e) => [e.path, e.category]));
    expect(byPath.get("AGENTS.md")).toBe("merge-markdown");
    expect(byPath.get("CLAUDE.md")).toBe("prompt");
    expect(byPath.get(".claude/settings.json")).toBe("merge-json");
    expect(byPath.get(".claude/skills")).toBe("untouched");
    expect(byPath.get(".claude/hooks")).toBe("untouched");
    expect(byPath.get(".codex/")).toBe("untouched");
    expect(entries).toHaveLength(6);
  });

  it("classifies a pointer-identical CLAUDE.md as untouched", async () => {
    await writeFile(join(root, "CLAUDE.md"), CLAUDE_POINTER);
    const entries = await scanBrownfield(root);
    expect(entries).toEqual([
      expect.objectContaining({ path: "CLAUDE.md", category: "untouched" }),
    ]);
  });
});

describe("describeBrownfield", () => {
  it("renders one line per entry with the category label", async () => {
    await writeFile(join(root, "AGENTS.md"), "# Mine\n");
    await writeFile(join(root, "CLAUDE.md"), "custom\n");
    const entries = await scanBrownfield(root);
    const text = describeBrownfield(entries);
    expect(text.split("\n")).toHaveLength(2);
    expect(text).toContain("merge (marker sections)");
    expect(text).toContain("AGENTS.md");
    expect(text).toContain("asks during setup");
    expect(text).toContain("CLAUDE.md");
  });
});
