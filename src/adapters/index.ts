import type { AgentId } from "../types.js";
import type { Adapter } from "./types.js";
import { claudeCodeAdapter } from "./claude-code.js";
import { codexAdapter } from "./codex.js";

export const allAdapters: Adapter[] = [claudeCodeAdapter, codexAdapter];

export function getAdapter(id: AgentId): Adapter {
  const found = allAdapters.find((a) => a.id === id);
  if (!found) throw new Error(`No adapter registered for agent "${id}"`);
  return found;
}
