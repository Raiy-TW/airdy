import { select, isCancel } from "@clack/prompts";
import type { ConflictChoice } from "../plan/conflicts.js";

export async function promptConflict(
  path: string,
  diff: string,
): Promise<ConflictChoice> {
  console.log(
    `\n${path} already exists and was not created by airdy. Planned change:\n`,
  );
  console.log(diff);
  const choice = await select({
    message: `How should ${path} be handled?`,
    options: [
      { value: "skip", label: "skip — keep the existing file" },
      {
        value: "overwrite",
        label: "overwrite — replace with the planned content",
      },
      { value: "merge", label: "merge — append the planned content" },
    ],
    initialValue: "skip",
  });
  if (isCancel(choice)) return "skip";
  return choice as ConflictChoice;
}

// symlink / copy-dir destinations have no text diff to merge — a plain
// keep-or-replace decision. Returns true to overwrite, false to skip.
export async function promptOverwritePath(path: string): Promise<boolean> {
  console.log(`\n${path} already exists and was not created by airdy.`);
  const choice = await select({
    message: `How should ${path} be handled?`,
    options: [
      { value: "skip", label: "skip — keep the existing path" },
      {
        value: "overwrite",
        label: "overwrite — replace it with airdy's version",
      },
    ],
    initialValue: "skip",
  });
  if (isCancel(choice)) return false;
  return choice === "overwrite";
}
