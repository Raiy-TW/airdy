import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  mkdtemp,
  rm,
  mkdir,
  writeFile,
  readFile,
  stat,
  lstat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { main } from "../../src/main.js";

let root: string;
let skillSrc: string;
let home: string;

async function writeAnswers(over: Record<string, unknown> = {}) {
  const answers = {
    agents: ["claude-code", "codex"],
    launchAgent: "claude-code",
    projectType: "backend",
    workflows: ["superpowers"],
    skillPackages: [],
    extraSkills: [{ source: "local", path: join(skillSrc, "demo-skill") }],
    git: { kind: "init", branch: "main" },
    linkMode: "link",
    ...over,
  };
  await writeFile(join(root, "answers.json"), JSON.stringify(answers));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-it-"));
  skillSrc = await mkdtemp(join(tmpdir(), "airdy-it-src-"));
  // hermetic home so scenarios never read the contributor's real ~/.config/airdy
  home = await mkdtemp(join(tmpdir(), "airdy-it-home-"));
  await mkdir(join(skillSrc, "demo-skill"), { recursive: true });
  await writeFile(
    join(skillSrc, "demo-skill", "SKILL.md"),
    "---\nname: demo-skill\n---\nbody",
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(skillSrc, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("end-to-end non-interactive run", () => {
  it("writes the full file-output matrix", async () => {
    await writeAnswers();
    const code = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code).toBe(0);

    const agentsMd = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain(`# ${basename(root)}`);
    expect(agentsMd).toContain("Backend service / API.");
    expect(agentsMd).toContain("airdy:workflow:superpowers:start");

    const claudeMd = await readFile(join(root, "CLAUDE.md"), "utf8");
    expect(claudeMd).toContain("AGENTS.md");

    expect(
      await readFile(join(root, ".agents/skills/demo-skill/SKILL.md"), "utf8"),
    ).toContain("body");
    expect((await lstat(join(root, ".claude/skills"))).isSymbolicLink()).toBe(
      true,
    );

    const state = JSON.parse(
      await readFile(join(root, "agentsetup.json"), "utf8"),
    );
    expect(state.projectType).toBe("backend");
    expect((await stat(join(root, ".gitignore"))).isFile()).toBe(true);
    expect((await stat(join(root, ".git"))).isDirectory()).toBe(true);
  });

  it("does not clobber an existing CLAUDE.md (create mode skips)", async () => {
    await writeAnswers();
    await writeFile(join(root, "CLAUDE.md"), "MY OWN POINTER");
    const code = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code).toBe(0);
    expect(await readFile(join(root, "CLAUDE.md"), "utf8")).toBe(
      "MY OWN POINTER",
    );
    // review gate (Task 18 review carryover): the conflict-skip report must
    // actually be printed and must name the skipped file.
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("Skipped (existing files not created by airdy)"),
    );
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("CLAUDE.md"),
    );
  });

  it("is idempotent across re-runs (single superpowers marker block)", async () => {
    await writeAnswers();
    await main(["--yes", "--config", "answers.json"], root, { home });
    const code2 = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code2).toBe(0);
    const agentsMd = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agentsMd.match(/airdy:workflow:superpowers:start/g)).toHaveLength(1);
  });

  it("drops .claude config when only codex is selected", async () => {
    await writeAnswers({ agents: ["codex"], launchAgent: "codex" });
    const code = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code).toBe(0);
    await expect(stat(join(root, "CLAUDE.md"))).rejects.toThrow();
    await expect(stat(join(root, ".claude"))).rejects.toThrow();
  });

  it("appends workflow-module hooks without clobbering existing ones", async () => {
    // preset source fixture: one workflow module carrying hooks.json
    const presetSrc = await mkdtemp(join(tmpdir(), "airdy-it-preset-"));
    const modDir = join(presetSrc, "verify-loop");
    await mkdir(modDir, { recursive: true });
    await writeFile(
      join(modDir, "module.json"),
      JSON.stringify({
        name: "verify-loop",
        description: "d",
        agents: ["claude-code"],
        platforms: ["darwin", "linux"],
      }),
    );
    await writeFile(
      join(modDir, "hooks.json"),
      JSON.stringify({ hooks: { Stop: [{ id: "airdy-verify" }] } }),
    );
    await writeFile(join(modDir, "docs.md"), "## Verify Loop\nsection");
    // fake home whose user config points at the preset source
    const home = await mkdtemp(join(tmpdir(), "airdy-it-home-"));
    await mkdir(join(home, ".config", "airdy"), { recursive: true });
    await writeFile(
      join(home, ".config", "airdy", "config.json"),
      JSON.stringify({ presetSources: [presetSrc] }),
    );
    // pre-existing user hooks in the target project
    await mkdir(join(root, ".claude"), { recursive: true });
    await writeFile(
      join(root, ".claude", "settings.json"),
      JSON.stringify({ hooks: { Stop: [{ id: "user-hook" }] } }),
    );

    await writeAnswers({ workflows: ["verify-loop"], extraSkills: [] });
    const code = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code).toBe(0);

    const settings = JSON.parse(
      await readFile(join(root, ".claude", "settings.json"), "utf8"),
    );
    const ids = settings.hooks.Stop.map((h: { id: string }) => h.id);
    expect(ids).toContain("user-hook"); // existing hook preserved
    expect(ids).toContain("airdy-verify"); // module hook appended

    // re-run with the same answers: hook merge must be idempotent, not append a duplicate
    const code2 = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code2).toBe(0);
    const settings2 = JSON.parse(
      await readFile(join(root, ".claude", "settings.json"), "utf8"),
    );
    expect(
      settings2.hooks.Stop.filter(
        (h: { id: string }) => h.id === "airdy-verify",
      ),
    ).toHaveLength(1);
    expect(settings2.hooks.Stop.map((h: { id: string }) => h.id)).toContain(
      "user-hook",
    );

    await rm(presetSrc, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  it("propagates a non-ENOENT read error (a directory where a file is expected) instead of treating it as absent", async () => {
    const home = await mkdtemp(join(tmpdir(), "airdy-it-home-"));
    await writeAnswers();
    // a directory at the CLAUDE.md target path -> readFile raises EISDIR, which
    // must NOT be swallowed as "file absent".
    await mkdir(join(root, "CLAUDE.md"));
    await expect(
      main(["--yes", "--config", "answers.json"], root, { home }),
    ).rejects.toThrow();
    await rm(home, { recursive: true, force: true });
  });

  it("never lets a module overwrite clobber a pre-existing non-airdy file across re-runs", async () => {
    // preset module that ships files/shared.txt -> writes project-root shared.txt
    // in overwrite mode; that path is NOT created by airdy and must be protected
    // on EVERY run, including runs after agentsetup.json exists.
    const presetSrc = await mkdtemp(join(tmpdir(), "airdy-it-clobber-"));
    const modDir = join(presetSrc, "verify-loop");
    await mkdir(join(modDir, "files"), { recursive: true });
    await writeFile(
      join(modDir, "module.json"),
      JSON.stringify({
        name: "verify-loop",
        description: "d",
        agents: ["claude-code"],
        platforms: ["darwin", "linux"],
      }),
    );
    await writeFile(join(modDir, "files", "shared.txt"), "MODULE CONTENT");

    const home = await mkdtemp(join(tmpdir(), "airdy-it-home-"));
    await mkdir(join(home, ".config", "airdy"), { recursive: true });
    await writeFile(
      join(home, ".config", "airdy", "config.json"),
      JSON.stringify({ presetSources: [presetSrc] }),
    );

    // pre-existing user-owned file at the same path
    await writeFile(join(root, "shared.txt"), "USER OWNED CONTENT");

    await writeAnswers({ workflows: ["verify-loop"], extraSkills: [] });

    const c1 = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(c1).toBe(0);
    expect(await readFile(join(root, "shared.txt"), "utf8")).toBe(
      "USER OWNED CONTENT",
    );

    // second run: agentsetup.json now exists, but shared.txt is still not
    // airdy-owned — per-path provenance must keep protecting it.
    const c2 = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(c2).toBe(0);
    expect(await readFile(join(root, "shared.txt"), "utf8")).toBe(
      "USER OWNED CONTENT",
    );

    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("shared.txt"),
    );

    await rm(presetSrc, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  it("does not record a pre-existing AGENTS.md as airdy-owned via a merge-markdown action", async () => {
    // pre-existing user AGENTS.md: airdy's own write-file (mode: create) is
    // skipped as a conflict, but the superpowers merge-markdown action still
    // applies its marker section into it (merge-* actions always proceed).
    await writeAnswers();
    await writeFile(join(root, "AGENTS.md"), "# My Own Notes\n");
    const code = await main(["--yes", "--config", "answers.json"], root, {
      home,
    });
    expect(code).toBe(0);

    const agentsMd = await readFile(join(root, "AGENTS.md"), "utf8");
    expect(agentsMd).toContain("My Own Notes"); // pre-existing content kept
    expect(agentsMd).toContain("airdy:workflow:superpowers:start"); // merge applied

    const state = JSON.parse(
      await readFile(join(root, "agentsetup.json"), "utf8"),
    );
    // merged-into, not authored -> must not be recorded as owned
    expect(state.ownedPaths).not.toContain("AGENTS.md");
    // genuinely authored destinations are still recorded
    expect(state.ownedPaths).toContain("agentsetup.json");
    expect(state.ownedPaths).toContain("CLAUDE.md");
  });
});
