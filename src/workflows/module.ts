import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import type { AgentId, WriteAction } from "../types.js";

export interface WorkflowModule {
  name: string;
  description: string;
  agents: AgentId[];
  platforms: string[];
  dir: string;
  hooksPatch?: unknown;
  docsSection?: string;
  files: string[];
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function listFiles(
  root: string,
  current: string,
  acc: string[],
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(current);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(current, entry);
    const s = await stat(full);
    if (s.isDirectory()) await listFiles(root, full, acc);
    else acc.push(relative(root, full));
  }
}

export async function loadModule(dir: string): Promise<WorkflowModule> {
  const manifestRaw = await readFile(join(dir, "module.json"), "utf8");
  const manifest = JSON.parse(manifestRaw) as {
    name: string;
    description: string;
    agents: AgentId[];
    platforms: string[];
  };
  const hooksRaw = await readOptional(join(dir, "hooks.json"));
  const docsRaw = await readOptional(join(dir, "docs.md"));
  const files: string[] = [];
  await listFiles(join(dir, "files"), join(dir, "files"), files);
  return {
    name: manifest.name,
    description: manifest.description,
    agents: manifest.agents,
    platforms: manifest.platforms,
    dir,
    hooksPatch: hooksRaw ? JSON.parse(hooksRaw) : undefined,
    docsSection: docsRaw ?? undefined,
    files,
  };
}

export async function moduleToActions(
  module: WorkflowModule,
): Promise<WriteAction[]> {
  const actions: WriteAction[] = [];
  for (const rel of module.files) {
    const contents = await readFile(join(module.dir, "files", rel), "utf8");
    actions.push({
      type: "write-file",
      path: rel,
      contents,
      mode: "overwrite",
    });
  }
  if (module.hooksPatch) {
    actions.push({
      type: "merge-json",
      path: ".claude/settings.json",
      patch: module.hooksPatch,
    });
  }
  if (module.docsSection) {
    actions.push({
      type: "merge-markdown",
      path: "AGENTS.md",
      marker: `airdy:workflow:${module.name}`,
      section: module.docsSection,
    });
  }
  return actions;
}

const SUPERPOWERS_DOC = `### superpowers

This project follows the superpowers workflow (brainstorm → plan → TDD → review).
Install the plugin in your agent, then invoke skills such as \`superpowers:brainstorming\`
and \`superpowers:writing-plans\` before implementation.`;

export function builtinSuperpowersActions(): WriteAction[] {
  return [
    {
      type: "merge-markdown",
      path: "AGENTS.md",
      marker: "airdy:workflow:superpowers",
      section: SUPERPOWERS_DOC,
    },
  ];
}

// Reverse of moduleToActions: computed from the module's CURRENT definition
// (spec: 模組定義反算). The expected/patch payloads let the conflict layer
// verify nothing was hand-edited before removing silently.
export async function moduleRemovalActions(
  module: WorkflowModule,
): Promise<WriteAction[]> {
  const actions: WriteAction[] = [];
  for (const rel of module.files) {
    const contents = await readFile(join(module.dir, "files", rel), "utf8");
    actions.push({ type: "remove-file", path: rel, expected: contents });
  }
  if (module.hooksPatch) {
    actions.push({
      type: "remove-json",
      path: ".claude/settings.json",
      patch: module.hooksPatch,
    });
  }
  if (module.docsSection) {
    actions.push({
      type: "remove-marker",
      path: "AGENTS.md",
      marker: `airdy:workflow:${module.name}`,
      expected: module.docsSection,
    });
  }
  return actions;
}

export function builtinSuperpowersRemovalActions(): WriteAction[] {
  return [
    {
      type: "remove-marker",
      path: "AGENTS.md",
      marker: "airdy:workflow:superpowers",
      expected: SUPERPOWERS_DOC,
    },
  ];
}
