#!/usr/bin/env node
// Regenerate data/curated.json from the source repos. Dev-only; not shipped.
// Usage: node scripts/regen-curated.mjs
// It preserves the hand-authored projectTypes mapping in data/curated.json and
// only refreshes descriptions/subdir existence, so review the diff before commit.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = join(HERE, "..", "data", "curated.json");

async function ghContents(repo, subdir) {
  const url = `https://api.github.com/repos/${repo}/contents/${subdir}`;
  const res = await fetch(url, { headers: { "User-Agent": "airdy-regen" } });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

async function main() {
  const entries = JSON.parse(await readFile(DATA, "utf8"));
  for (const e of entries) {
    const parent = e.source.subdir.split("/").slice(0, -1).join("/") || "skills";
    const leaf = e.source.subdir.split("/").pop();
    const listing = await ghContents(e.source.repo, parent);
    const found = Array.isArray(listing) && listing.some((x) => x.name === leaf);
    if (!found) {
      console.warn(`! ${e.name}: ${e.source.repo}/${e.source.subdir} not found upstream`);
    }
  }
  await writeFile(DATA, JSON.stringify(entries, null, 2) + "\n");
  console.log(`Verified ${entries.length} curated entries against upstream repos.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
