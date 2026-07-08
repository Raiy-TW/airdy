import { describe, it, expect } from "vitest";
import { slugToRef } from "../../src/marketplace/skills-sh.js";

describe("slugToRef (skills.sh install-only, search is OIDC-gated)", () => {
  it("maps owner/repo to a git ref", () => {
    expect(slugToRef("vercel-labs/agent-skills")).toEqual({
      source: "git",
      repo: "vercel-labs/agent-skills",
    });
  });
  it("maps owner/repo#skill to a git ref with an explicit name", () => {
    expect(slugToRef("vercel-labs/agent-skills#web-design-guidelines")).toEqual({
      source: "git",
      repo: "vercel-labs/agent-skills",
      name: "web-design-guidelines",
    });
  });
});
