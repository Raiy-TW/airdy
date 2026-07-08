import { describe, it, expect } from "vitest";
import { readFile, access } from "node:fs/promises";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");

describe("scripts/regen-curated", () => {
  it("exists as a script and is not listed in package files", async () => {
    await access(join(ROOT, "scripts", "regen-curated.mjs"));
    const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
    expect(pkg.files).not.toContain("scripts");
    expect(pkg.files).not.toContain("scripts/regen-curated.mjs");
  });
});
