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
  | { type: "copy-dir"; from: string; to: string };

export interface ExecReport {
  applied: string[];
  skipped: string[];
  failed: { action: WriteAction; error: string } | null;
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
