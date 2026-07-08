import { describe, it, expect } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { searchSkillsMp, resolveToRef, SkillsMpQuotaError } from "../../src/marketplace/skillsmp.js";

const fixture = join(__dirname, "..", "fixtures", "skillsmp-search.json");

describe("searchSkillsMp", () => {
  it("maps the API response to SearchResult[]", async () => {
    const body = await readFile(fixture, "utf8");
    const results = await searchSkillsMp("design", {
      fetchImpl: async () => new Response(body, { status: 200 }),
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      name: "web-design-guidelines",
      repo: "github.com/vercel-labs/agent-skills",
      stars: 1800,
    });
  });

  it("throws SkillsMpQuotaError on HTTP 429 with a quota/API-key hint", async () => {
    const promise = searchSkillsMp("x", {
      fetchImpl: async () => new Response("", { status: 429 }),
    });
    await expect(promise).rejects.toBeInstanceOf(SkillsMpQuotaError);
    await expect(promise).rejects.toThrow(/quota/i);
    await expect(promise).rejects.toThrow(/api.?key/i);
    await expect(promise).rejects.toThrow(/git url/i);
  });

  it("throws a generic (non-quota) error on other HTTP failures", async () => {
    const promise = searchSkillsMp("x", {
      fetchImpl: async () => new Response("", { status: 500 }),
    });
    await expect(promise).rejects.toThrow(/HTTP 500/);
    await expect(promise).rejects.not.toBeInstanceOf(SkillsMpQuotaError);
  });

  it("returns [] for a malformed body without a skills array", async () => {
    await expect(
      searchSkillsMp("x", {
        fetchImpl: async () => new Response("{}", { status: 200 }),
      }),
    ).resolves.toEqual([]);
    await expect(
      searchSkillsMp("x", {
        fetchImpl: async () => new Response('{"data":{}}', { status: 200 }),
      }),
    ).resolves.toEqual([]);
  });

  it("skips entries missing required fields instead of crashing", async () => {
    const body = JSON.stringify({
      data: {
        skills: [
          {
            id: "o/valid",
            name: "valid",
            description: "ok",
            githubUrl: "https://github.com/o/valid",
            stars: 3,
          },
          { id: "o/broken", name: "broken", description: "no url" },
        ],
      },
    });
    const results = await searchSkillsMp("x", {
      fetchImpl: async () => new Response(body, { status: 200 }),
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ id: "o/valid", repo: "github.com/o/valid" });
  });

  it("sends the API key header when provided", async () => {
    let seen: Headers | undefined;
    await searchSkillsMp("x", {
      apiKey: "k",
      fetchImpl: async (_u, init) => {
        seen = new Headers(init?.headers);
        return new Response('{"data":{"skills":[]}}', { status: 200 });
      },
    });
    expect(seen?.get("authorization")).toBe("Bearer k");
  });
});

describe("resolveToRef", () => {
  it("produces a git SkillRef carrying repo and explicit name", () => {
    expect(
      resolveToRef({ id: "o/s", name: "s", description: "", repo: "github.com/o/s", stars: 1 }),
    ).toEqual({ source: "git", repo: "github.com/o/s", name: "s" });
  });
});
