import { describe, it, expect } from "vitest";
import { mergeMarkdown } from "../../src/merge/markdown.js";
import { deepMergeJson } from "../../src/merge/json.js";
import { renderTemplate } from "../../src/merge/template.js";

describe("mergeMarkdown", () => {
  it("appends a marked section to empty content", () => {
    const out = mergeMarkdown("", "airdy:wf", "Hello");
    expect(out).toContain("<!-- airdy:wf:start -->");
    expect(out).toContain("Hello");
    expect(out).toContain("<!-- airdy:wf:end -->");
  });

  it("is idempotent: re-merging the same marker replaces, not duplicates", () => {
    const once = mergeMarkdown("# Title\n", "airdy:wf", "First");
    const twice = mergeMarkdown(once, "airdy:wf", "Second");
    expect(twice.match(/airdy:wf:start/g)).toHaveLength(1);
    expect(twice).toContain("Second");
    expect(twice).not.toContain("First");
    expect(twice).toContain("# Title");
  });
});

describe("deepMergeJson", () => {
  it("merges nested keys without dropping siblings", () => {
    const base = { hooks: { Stop: [{ a: 1 }] }, x: 1 };
    const patch = { hooks: { PreToolUse: [{ b: 2 }] } };
    expect(deepMergeJson(base, patch)).toEqual({
      hooks: { Stop: [{ a: 1 }], PreToolUse: [{ b: 2 }] },
      x: 1,
    });
  });

  it("concatenates arrays and de-dups primitives", () => {
    expect(deepMergeJson({ a: [1, 2] }, { a: [2, 3] })).toEqual({
      a: [1, 2, 3],
    });
  });

  it("patch scalar overrides base scalar", () => {
    expect(deepMergeJson({ a: 1 }, { a: 2 })).toEqual({ a: 2 });
  });

  it("dedups object array items by structural equality", () => {
    const base = {
      hooks: { Stop: [{ id: "user-hook" }, { id: "airdy-verify" }] },
    };
    const patch = { hooks: { Stop: [{ id: "airdy-verify" }] } };
    const merged = deepMergeJson(base, patch) as {
      hooks: { Stop: Array<{ id: string }> };
    };
    expect(merged.hooks.Stop).toHaveLength(2);
    expect(merged.hooks.Stop.map((h) => h.id)).toEqual([
      "user-hook",
      "airdy-verify",
    ]);
  });

  it("still appends a genuinely new object array item", () => {
    const base = { hooks: { Stop: [{ id: "user-hook" }] } };
    const patch = { hooks: { Stop: [{ id: "airdy-verify" }] } };
    const merged = deepMergeJson(base, patch) as {
      hooks: { Stop: Array<{ id: string }> };
    };
    expect(merged.hooks.Stop).toHaveLength(2);
    expect(merged.hooks.Stop.map((h) => h.id)).toEqual([
      "user-hook",
      "airdy-verify",
    ]);
  });
});

describe("renderTemplate", () => {
  it("substitutes known vars and blanks unknown ones", () => {
    expect(renderTemplate("Hi {{name}} {{missing}}", { name: "Ray" })).toBe(
      "Hi Ray ",
    );
  });
});
