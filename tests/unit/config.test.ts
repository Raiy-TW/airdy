import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadUserConfig,
  mergePackages,
  loadAnswersFromConfig,
  BUILTIN_PACKAGES,
} from "../../src/config/user.js";

let home: string;
let root: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "airdy-home-"));
  root = await mkdtemp(join(tmpdir(), "airdy-root-"));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

describe("loadUserConfig", () => {
  it("returns empty defaults when the config file is absent", async () => {
    const cfg = await loadUserConfig(home);
    expect(cfg.packages).toEqual({});
    expect(cfg.presetSources).toEqual([]);
  });

  it("reads custom packages from ~/.config/airdy/config.json", async () => {
    await mkdir(join(home, ".config", "airdy"), { recursive: true });
    await writeFile(
      join(home, ".config", "airdy", "config.json"),
      JSON.stringify({
        packages: { mine: { description: "d", skills: [] } },
        preferences: { branch: "trunk" },
      }),
    );
    const cfg = await loadUserConfig(home);
    expect(cfg.packages.mine.description).toBe("d");
    expect(cfg.preferences.branch).toBe("trunk");
  });

  it("returns empty defaults when the config file has malformed JSON", async () => {
    await mkdir(join(home, ".config", "airdy"), { recursive: true });
    await writeFile(
      join(home, ".config", "airdy", "config.json"),
      "{broken json",
    );
    const cfg = await loadUserConfig(home);
    expect(cfg.packages).toEqual({});
    expect(cfg.preferences).toEqual({});
    expect(cfg.presetSources).toEqual([]);
  });
});

describe("mergePackages", () => {
  it("overlays user packages on the built-ins", () => {
    const merged = mergePackages({
      packages: { extra: { description: "x", skills: [] } },
      preferences: {},
      presetSources: [],
    });
    expect(merged.extra).toBeDefined();
    for (const key of Object.keys(BUILTIN_PACKAGES))
      expect(merged[key]).toBeDefined();
  });

  it("user packages override builtin packages with the same key", () => {
    const customSkill = { source: "local" as const, path: "custom-skill" };
    const merged = mergePackages({
      packages: {
        core: { description: "User core override", skills: [customSkill] },
      },
      preferences: {},
      presetSources: [],
    });
    expect(merged.core.description).toBe("User core override");
    expect(merged.core.skills).toEqual([customSkill]);
    expect(merged.web).toBeDefined();
    expect(merged.backend).toBeDefined();
  });
});

describe("loadAnswersFromConfig", () => {
  it("fills defaults for a minimal answers.json", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({ agents: ["codex"], projectType: "backend" }),
    );
    const answers = await loadAnswersFromConfig("answers.json", root, false);
    expect(answers.launchAgent).toBe("codex");
    expect(answers.workflows).toEqual(["none"]);
    expect(answers.git).toEqual({ kind: "skip" });
    expect(answers.linkMode).toBe("link");
  });

  it("forces copy link mode when the --copy flag is set", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({ agents: ["claude-code"], projectType: "web" }),
    );
    const answers = await loadAnswersFromConfig("answers.json", root, true);
    expect(answers.linkMode).toBe("copy");
  });

  it("throws when agents is missing or empty", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({ projectType: "web" }),
    );
    await expect(
      loadAnswersFromConfig("answers.json", root, false),
    ).rejects.toThrow(/agents/);
  });
});
