import { readdir, readFile, lstat, readlink } from "node:fs/promises";
import { join } from "node:path";

// Deep structural + content equality of two paths (directory trees, files, or
// symlinks). Used as the "safe to silently remove/replace" check for skill
// dirs and copy-mode migrations: ANY difference (extra/missing entry, changed
// bytes, symlink vs file, unreadable path) returns false, which callers
// downgrade to a user prompt — conservative by design (寧可多問,不靜默刪錯).
export async function dirsEqual(a: string, b: string): Promise<boolean> {
  let statA;
  let statB;
  try {
    statA = await lstat(a);
    statB = await lstat(b);
  } catch {
    return false;
  }
  if (statA.isSymbolicLink() || statB.isSymbolicLink()) {
    if (!statA.isSymbolicLink() || !statB.isSymbolicLink()) return false;
    try {
      return (await readlink(a)) === (await readlink(b));
    } catch {
      return false;
    }
  }
  if (statA.isDirectory() !== statB.isDirectory()) return false;
  if (!statA.isDirectory()) {
    try {
      const [fa, fb] = await Promise.all([readFile(a), readFile(b)]);
      return fa.equals(fb);
    } catch {
      return false;
    }
  }
  let ea;
  let eb;
  try {
    [ea, eb] = await Promise.all([readdir(a), readdir(b)]);
  } catch {
    return false;
  }
  const sortedA = [...ea].sort();
  const sortedB = [...eb].sort();
  if (sortedA.length !== sortedB.length) return false;
  for (let i = 0; i < sortedA.length; i++) {
    if (sortedA[i] !== sortedB[i]) return false;
    if (!(await dirsEqual(join(a, sortedA[i]), join(b, sortedB[i])))) {
      return false;
    }
  }
  return true;
}
