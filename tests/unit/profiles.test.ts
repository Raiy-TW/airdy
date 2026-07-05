import { describe, it, expect } from "vitest";
import { renderProfile } from "../../src/profiles/index.js";

describe("renderProfile", () => {
  it("renders the project name into the AGENTS.md skeleton", () => {
    const p = renderProfile("web", { projectName: "acme-web" });
    expect(p.agentsMd).toContain("# acme-web");
    expect(p.agentsMd).toContain("CLAUDE.md");
    expect(p.agentsMd).toContain("## Workflows");
  });

  it("uses a whitelist-style .gitignore that keeps .claude config in version control", () => {
    const p = renderProfile("backend", { projectName: "svc" });
    expect(p.gitignore).toContain(".claude/*");
    expect(p.gitignore).toContain("!.claude/settings.json");
    expect(p.gitignore).toContain(".claude/settings.local.json");
  });

  it("suggests packages per type and defaults minimal to none", () => {
    expect(
      renderProfile("mobile-app", { projectName: "m" }).suggestedPackages,
    ).toContain("mobile");
    expect(
      renderProfile("minimal", { projectName: "m" }).suggestedPackages,
    ).toEqual([]);
  });

  it("labels the project type in the body", () => {
    expect(renderProfile("oss-fork", { projectName: "f" }).agentsMd).toMatch(
      /fork/i,
    );
  });
});
