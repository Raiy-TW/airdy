import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { multiselect } from "@clack/prompts";
import { main } from "../../src/main.js";

// gate-decline scenario: confirm answers "no"; any wizard prompt reached
// afterwards is a test failure.
vi.mock("@clack/prompts", () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  cancel: vi.fn(),
  isCancel: () => false,
  confirm: vi.fn(async () => false),
  select: vi.fn(async () => {
    throw new Error("select must not be reached");
  }),
  multiselect: vi.fn(async () => {
    throw new Error("wizard must not be reached");
  }),
  text: vi.fn(async () => {
    throw new Error("text must not be reached");
  }),
}));

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-brown-it-"));
  home = await mkdtemp(join(tmpdir(), "airdy-brown-it-home-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function writeBrownfieldFixture() {
  await writeFile(join(root, "AGENTS.md"), "# Mine\n");
  await writeFile(join(root, "CLAUDE.md"), "custom\n");
  await mkdir(join(root, ".claude"), { recursive: true });
  await writeFile(join(root, ".claude", "settings.json"), "{}");
}

async function writeAnswers() {
  await writeFile(
    join(root, "answers.json"),
    JSON.stringify({
      agents: ["claude-code"],
      projectType: "minimal",
      workflows: ["none"],
      git: { kind: "skip" },
    }),
  );
}

describe("integration: brownfield pre-scan", () => {
  it("--yes prints the import summary line by line and does not stop", async () => {
    await writeBrownfieldFixture();
    await writeAnswers();
    const code = await main(["--yes", "--config", "answers.json"], root, { home });
    expect(code).toBe(0);
    expect(console.log).toHaveBeenCalledWith(
      "Existing agent configuration detected. Import summary:",
    );
    // the report body is one console.log call; assert each fixture line
    const report = vi
      .mocked(console.log)
      .mock.calls.map((c) => String(c[0]))
      .find((s) => s.includes("merge (marker sections)"));
    expect(report).toBeDefined();
    expect(report).toContain("AGENTS.md");
    expect(report).toContain("merge (marker sections)");
    expect(report).toContain("CLAUDE.md");
    expect(report).toContain("asks during setup");
    expect(report).toContain(".claude/settings.json");
    expect(report).toContain("merge (per-key append)");
    // conflict behavior unchanged: user files survive under --yes
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe("custom\n");
    expect(await readFile(join(root, "AGENTS.md"), "utf8")).toBe("# Mine\n");
  });

  it("prints no summary for a greenfield directory", async () => {
    await writeAnswers();
    const code = await main(["--yes", "--config", "answers.json"], root, { home });
    expect(code).toBe(0);
    expect(console.log).not.toHaveBeenCalledWith(
      expect.stringContaining("Import summary"),
    );
  });

  it("interactive decline at the gate aborts before the wizard", async () => {
    await writeBrownfieldFixture();
    const code = await main([], root, { home, isTTY: true });
    expect(code).toBe(1);
    expect(console.log).toHaveBeenCalledWith("Aborted.");
    expect(vi.mocked(multiselect)).not.toHaveBeenCalled();
  });
});
