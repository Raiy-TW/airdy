export type AgentId = "claude-code" | "codex";

export type ProjectType =
  "web" | "mobile-app" | "backend" | "desktop" | "oss-fork" | "minimal";

export type WorkflowId = "superpowers" | "verify-loop" | "ship-gate" | "none";

export type LinkMode = "link" | "copy";

export type GitAction =
  | { kind: "init"; branch: string }
  | { kind: "clone"; url: string }
  | { kind: "gh-create"; name: string; visibility: "private" | "public" }
  | { kind: "skip" };

export interface SkillRef {
  source: "local" | "git" | "marketplace";
  path?: string; // local
  repo?: string; // git (e.g. github.com/x/y)
  subdir?: string; // git
  provider?: string; // marketplace
  id?: string; // marketplace
}

export interface SkillsPackage {
  description: string;
  skills: SkillRef[];
}

export interface Answers {
  agents: AgentId[];
  launchAgent: AgentId | null;
  projectType: ProjectType;
  workflows: WorkflowId[];
  skillPackages: string[];
  extraSkills: SkillRef[];
  git: GitAction;
  linkMode: LinkMode;
  // whether to auto-launch the chosen agent (true) or just print the command
  // and exit (false). Optional: absent/undefined is treated as true.
  autoLaunch?: boolean;
}

export interface ProjectContext {
  cwd: string;
  isEmpty: boolean;
  isGitRepo: boolean;
  hasAgentsMd: boolean;
  hasClaudeMd: boolean;
  hasClaudeDir: boolean;
  hasAgentSetup: boolean;
  cli: { git: boolean; claude: boolean; codex: boolean; gh: boolean };
}

export type WriteAction =
  | {
      type: "write-file";
      path: string;
      contents: string;
      mode: "create" | "overwrite";
    }
  | { type: "merge-markdown"; path: string; marker: string; section: string }
  | { type: "merge-json"; path: string; patch: unknown }
  | { type: "symlink"; path: string; target: string }
  | { type: "copy-dir"; from: string; to: string }
  // expected = the module's CURRENT section body; compared by the conflict
  // layer (mismatch -> ask), ignored by the executor.
  | { type: "remove-marker"; path: string; marker: string; expected: string }
  // patch = the module's hooksPatch; only deep-equal entries are removed.
  | { type: "remove-json"; path: string; patch: unknown }
  // expected = exact contents airdy wrote (undefined -> always prompt).
  | { type: "remove-file"; path: string; expected?: string }
  // compareTo = reference dir for the drift check (undefined -> always prompt).
  | { type: "remove-dir"; path: string; compareTo?: string }
  // link<->copy migration of a derived dir (.claude/skills): source is the
  // canonical dir, target the symlink literal. Drift checks live in the
  // conflict layer.
  | {
      type: "migrate-link";
      path: string;
      source: string;
      target: string;
      toMode: LinkMode;
    };

export type RemovalAction = Extract<
  WriteAction,
  {
    type:
      | "remove-marker"
      | "remove-json"
      | "remove-file"
      | "remove-dir"
      | "migrate-link";
  }
>;

export interface ExecReport {
  applied: string[];
  skipped: string[];
  // first NON-removal failure; stops the run (fail-stop, MVP semantics)
  failed: { action: WriteAction; error: string } | null;
  // failed removal/migration actions; the run continues past them and the
  // caller reports the incomplete list at the end (spec: 失敗即停該項、續跑其餘)
  failures: { action: WriteAction; error: string }[];
}

export interface AgentSetupState {
  version: number;
  agents: AgentId[];
  launchAgent: AgentId | null;
  projectType: ProjectType;
  workflows: WorkflowId[];
  skillPackages: string[];
  linkMode: LinkMode;
  // project-relative paths airdy has actually written (union across runs).
  // Used as per-path provenance so a later run only overwrites its own files.
  ownedPaths: string[];
}
