import { describe, it, expect } from "vitest";
import {
  mergeMarkdown,
  extractMarkerBody,
  removeMarkdownSection,
} from "../../src/merge/markdown.js";
import { deepMergeJson, removeJson } from "../../src/merge/json.js";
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

describe("extractMarkerBody", () => {
  it("returns the section body round-tripped through mergeMarkdown", () => {
    const doc = mergeMarkdown("# T\n", "airdy:wf", "Line1\nLine2");
    expect(extractMarkerBody(doc, "airdy:wf")).toBe("Line1\nLine2");
  });

  it("round-trips a section that itself ends with a newline", () => {
    const doc = mergeMarkdown("", "airdy:wf", "Body\n");
    expect(extractMarkerBody(doc, "airdy:wf")).toBe("Body\n");
  });

  it("returns null when the marker is absent", () => {
    expect(extractMarkerBody("# T\n", "airdy:wf")).toBeNull();
  });
});

describe("removeMarkdownSection", () => {
  it("round-trips mergeMarkdown back to the original document", () => {
    const doc = mergeMarkdown("# T\n", "airdy:wf", "Body");
    expect(removeMarkdownSection(doc, "airdy:wf")).toBe("# T\n");
  });

  it("removes a block that is the whole file down to empty", () => {
    const doc = mergeMarkdown("", "airdy:wf", "Body");
    expect(removeMarkdownSection(doc, "airdy:wf")).toBe("");
  });

  it("returns the input unchanged when the marker is absent", () => {
    expect(removeMarkdownSection("# T\n", "airdy:wf")).toBe("# T\n");
  });

  it("collapses the blank lines left between surrounding sections", () => {
    const doc = "A\n\n<!-- airdy:wf:start -->\nBody\n<!-- airdy:wf:end -->\n\nB\n";
    expect(removeMarkdownSection(doc, "airdy:wf")).toBe("A\n\nB\n");
  });
});

describe("removeJson", () => {
  it("removes a deep-equal array item and keeps user items", () => {
    const base = { hooks: { Stop: [{ id: "user" }, { id: "airdy-verify" }] }, x: 1 };
    const patch = { hooks: { Stop: [{ id: "airdy-verify" }] } };
    const { result, missing } = removeJson(base, patch);
    expect(result).toEqual({ hooks: { Stop: [{ id: "user" }] }, x: 1 });
    expect(missing).toEqual([]);
  });

  it("prunes containers emptied by the removal", () => {
    const base = { hooks: { Stop: [{ id: "airdy-verify" }] } };
    const patch = { hooks: { Stop: [{ id: "airdy-verify" }] } };
    expect(removeJson(base, patch).result).toEqual({});
  });

  it("reports an edited (non-deep-equal) item as missing and leaves it", () => {
    const base = { hooks: { Stop: [{ id: "airdy-verify", edited: true }] } };
    const patch = { hooks: { Stop: [{ id: "airdy-verify" }] } };
    const { result, missing } = removeJson(base, patch);
    expect(result).toEqual(base);
    expect(missing).toEqual(["hooks.Stop[0]"]);
  });

  it("removes an equal scalar key and reports a differing one", () => {
    expect(removeJson({ a: 1, b: 2 }, { a: 1 })).toEqual({
      result: { b: 2 },
      missing: [],
    });
    expect(removeJson({ a: 1, b: 2 }, { a: 9 })).toEqual({
      result: { a: 1, b: 2 },
      missing: ["a"],
    });
  });

  it("reports a key absent from base as missing", () => {
    expect(removeJson({ a: 1 }, { z: 1 }).missing).toEqual(["z"]);
  });

  it("is the inverse of deepMergeJson for disjoint content", () => {
    const base = { hooks: { Stop: [{ id: "user" }] } };
    const patch = { hooks: { Stop: [{ id: "airdy-verify" }] }, extra: "x" };
    const merged = deepMergeJson(base, patch);
    expect(removeJson(merged, patch)).toEqual({ result: base, missing: [] });
  });
});
