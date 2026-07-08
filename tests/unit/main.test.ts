import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtemp, rm, writeFile, stat, mkdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { main, launchOrPrint, resolvePlanConflicts } from "../../src/main.js";
import {
  parseExtraSkillUrls,
  initialSkillPackages,
} from "../../src/prompts/wizard.js";
import { getVersion } from "../../src/version.js";
import type { ExecFn, ProjectContext } from "../../src/types.js";

// Wrap writeFile in a vi.fn so a single test can fake a failure on a specific
// call (see "warns but does not fail the run when persisting ownership state
// fails" below); every other call passes through to the real implementation.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

// A ProjectContext whose CLI availability can be tuned; launchOrPrint reads
// ctx.cli[<agent cliName>] to decide whether to spawn or print.
function ctxWithCli(over: Partial<ProjectContext["cli"]> = {}): ProjectContext {
  return {
    cli: { git: false, claude: true, codex: true, gh: false, ...over },
  } as ProjectContext;
}

let root: string;
let home: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "airdy-main-"));
  // hermetic home so tests never read the contributor's real ~/.config/airdy
  home = await mkdtemp(join(tmpdir(), "airdy-main-home-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("parseExtraSkillUrls", () => {
  it("parses comma-separated git URLs into refs with repo + subdir", () => {
    const refs = parseExtraSkillUrls(
      "https://github.com/o/r/skills/foo, github.com/a/b",
    );
    expect(refs).toEqual([
      { source: "git", repo: "github.com/o/r", subdir: "skills/foo" },
      { source: "git", repo: "github.com/a/b", subdir: undefined },
    ]);
  });

  it("returns [] for empty input", () => {
    expect(parseExtraSkillUrls("")).toEqual([]);
  });
});

describe("initialSkillPackages", () => {
  const offered = { core: { description: "d", skills: [] } };

  it("restores a prior selection filtered to what's offered", () => {
    expect(
      initialSkillPackages({ skillPackages: ["core"] }, offered),
    ).toEqual(["core"]);
  });

  it("selects none on a fresh run", () => {
    expect(initialSkillPackages({}, offered)).toEqual([]);
  });

  it("drops a prior selection that is no longer offered", () => {
    expect(initialSkillPackages({ skillPackages: ["web"] }, offered)).toEqual(
      [],
    );
  });
});

describe("main flag paths", () => {
  it("prints the version and exits 0", async () => {
    const code = await main(["--version"], root);
    expect(code).toBe(0);
    expect(console.log).toHaveBeenCalledWith(getVersion());
  });

  it("prints help and exits 0", async () => {
    expect(await main(["--help"], root)).toBe(0);
  });

  it("errors when --yes has no --config", async () => {
    expect(await main(["--yes"], root)).toBe(1);
  });

  it("--dry-run writes nothing and only prints the launch command", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["codex"],
        projectType: "minimal",
        git: { kind: "skip" },
      }),
    );
    const spawnCalls: unknown[] = [];
    const code = await main(
      ["--yes", "--config", "answers.json", "--dry-run"],
      root,
      {
        home,
        spawn: (...a) => {
          spawnCalls.push(a);
          return new EventEmitter();
        },
      },
    );
    expect(code).toBe(0);
    await expect(stat(join(root, "AGENTS.md"))).rejects.toThrow();
    expect(spawnCalls).toHaveLength(0); // never spawns under --dry-run
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("To start codex"),
    );
  });

  it("fresh --yes path reports a failed exec-install and exits nonzero", async () => {
    // A git skill on the PRIMARY (fresh/repair) path becomes an exec-install.
    // exec-install is continue-on-failure, so a failed `npx skills add` lands in
    // report.failures — which main() must report and exit nonzero on (mirroring
    // executeAdjust), not silently print "Done" and return 0.
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["codex"],
        projectType: "minimal",
        git: { kind: "skip" },
        extraSkills: [{ source: "git", repo: "x/y", name: "boom" }],
      }),
    );
    const exec: ExecFn = async (_cmd, args) =>
      args.includes("add")
        ? { code: 1, stdout: "", stderr: "network down" }
        : { code: 0, stdout: "", stderr: "" };
    const code = await main(["--yes", "--config", "answers.json"], root, {
      home,
      exec,
    });
    expect(code).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("boom"),
    );
  });

  it("warns but does not fail the run when persisting ownership state fails", async () => {
    await writeFile(
      join(root, "answers.json"),
      JSON.stringify({
        agents: ["codex"],
        projectType: "minimal",
        git: { kind: "skip" },
      }),
    );
    // buildPlan already appends its own stateAction (in-plan write, stale
    // ownedPaths), so agentsetup.json is written twice per run: once inside
    // the main plan, once more standalone in main() with the freshly computed
    // ownedPaths (src/main.ts:367-368 — the one under test here). Faking a
    // directory at agentsetup.json up front also breaks the FIRST (in-plan)
    // write's conflict-resolution read, before main() ever reaches the second
    // call — so instead fail only the second writeFile to that path, leaving
    // the first one to succeed as it would on a real run.
    let stateWrites = 0;
    const actualFs =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    vi.mocked(writeFile).mockImplementation((async (
      path: string,
      data: string,
    ) => {
      if (path.endsWith("agentsetup.json")) {
        stateWrites += 1;
        if (stateWrites === 2) {
          const err = new Error(
            "EISDIR: illegal operation on a directory, open 'agentsetup.json'",
          ) as NodeJS.ErrnoException;
          err.code = "EISDIR";
          throw err;
        }
      }
      return actualFs.writeFile(path, data);
    }) as typeof writeFile);

    try {
      const code = await main(["--yes", "--config", "answers.json"], root, {
        home,
      });
      expect(code).toBe(0);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining("ownership state"),
      );
    } finally {
      // this mock lives at module scope (shared across the file); restore
      // pass-through behavior so later tests are unaffected.
      vi.mocked(writeFile).mockImplementation(actualFs.writeFile);
    }
  });
});

describe("launchOrPrint", () => {
  it("spawns the agent with inherited stdio and resolves with the child's exit code", async () => {
    const calls: unknown[] = [];
    const child = new EventEmitter();
    const p = launchOrPrint("claude-code", ctxWithCli(), "/proj", {
      interactive: true,
      spawn: (cmd, args, opts) => {
        calls.push([cmd, args, opts]);
        return child;
      },
    });
    child.emit("exit", 7);
    expect(await p).toBe(7);
    expect(calls).toEqual([["claude", [], { cwd: "/proj", stdio: "inherit" }]]);
  });

  it("reports a launch error and resolves non-zero when the child errors", async () => {
    const child = new EventEmitter();
    const p = launchOrPrint("claude-code", ctxWithCli(), "/proj", {
      interactive: true,
      spawn: () => child,
    });
    child.emit("error", new Error("spawn ENOENT"));
    expect(await p).toBe(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("could not launch claude"),
    );
  });

  it("prints (does not spawn) when the launch agent's CLI is missing", async () => {
    const calls: unknown[] = [];
    const code = await launchOrPrint(
      "claude-code",
      ctxWithCli({ claude: false }),
      "/proj",
      {
        interactive: true,
        spawn: (...a) => {
          calls.push(a);
          return new EventEmitter();
        },
      },
    );
    expect(calls).toHaveLength(0);
    expect(code).toBe(0);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("To start claude-code"),
    );
  });

  it("only prints the launch command in non-interactive mode", async () => {
    const calls: unknown[] = [];
    const code = await launchOrPrint("codex", ctxWithCli(), "/proj", {
      interactive: false,
      spawn: (...a) => {
        calls.push(a);
        return new EventEmitter();
      },
    });
    expect(calls).toHaveLength(0);
    expect(code).toBe(0);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("codex"));
  });
});

describe("probeLink (via resolvePlanConflicts)", () => {
  it("propagates a non-ENOENT lstat error instead of treating the destination as absent", async () => {
    // A directory with no execute/search permission makes lstat on anything
    // inside it fail with EACCES, not ENOENT — probeLink must not swallow that.
    const blocked = join(root, "blocked");
    await mkdir(blocked);
    await chmod(blocked, 0o000);
    try {
      await expect(
        resolvePlanConflicts(
          [{ type: "symlink", path: "blocked/skills", target: "../x" }],
          root,
          [],
          false,
        ),
      ).rejects.toThrow(/EACCES/);
    } finally {
      await chmod(blocked, 0o700); // restore so afterEach's rm can clean it up
    }
  });
});
