import { describe, it, expect } from "vitest";
import {
  resolveRemoveMarker,
  resolveRemoveJson,
  resolveRemoveFile,
  resolveRemoveDir,
  resolveMigrateLink,
} from "../../src/plan/conflicts.js";
import { mergeMarkdown } from "../../src/merge/markdown.js";

describe("resolveRemoveMarker", () => {
  it("proceeds when the file is missing or the marker is absent", () => {
    expect(resolveRemoveMarker(null, "airdy:workflow:x", "Body").outcome).toBe("proceed");
    expect(resolveRemoveMarker("# T\n", "airdy:workflow:x", "Body").outcome).toBe("proceed");
  });

  it("proceeds when the block body matches the module's current section", () => {
    const doc = mergeMarkdown("# T\n", "airdy:workflow:x", "Body");
    expect(resolveRemoveMarker(doc, "airdy:workflow:x", "Body").outcome).toBe("proceed");
  });

  it("asks when the block body was edited", () => {
    const doc = mergeMarkdown("# T\n", "airdy:workflow:x", "Edited by user");
    const res = resolveRemoveMarker(doc, "airdy:workflow:x", "Body");
    expect(res.outcome).toBe("needs-user");
  });
});

describe("resolveRemoveJson", () => {
  it("proceeds when the file is missing", () => {
    expect(resolveRemoveJson(null, { a: 1 }).outcome).toBe("proceed");
  });

  it("proceeds when every patch entry is present verbatim", () => {
    const text = JSON.stringify({ hooks: { Stop: [{ id: "airdy-verify" }] } });
    expect(
      resolveRemoveJson(text, { hooks: { Stop: [{ id: "airdy-verify" }] } }).outcome,
    ).toBe("proceed");
  });

  it("asks when an entry was edited, naming the path", () => {
    const text = JSON.stringify({ hooks: { Stop: [{ id: "airdy-verify", edited: 1 }] } });
    const res = resolveRemoveJson(text, { hooks: { Stop: [{ id: "airdy-verify" }] } });
    expect(res.outcome).toBe("needs-user");
    expect(res.outcome === "needs-user" && res.reason).toContain("hooks.Stop[0]");
  });

  it("blocks on unparseable JSON", () => {
    expect(resolveRemoveJson("{ not json", { a: 1 }).outcome).toBe("blocked");
  });
});

describe("resolveRemoveFile", () => {
  it("proceeds when the file is missing", () => {
    expect(resolveRemoveFile(null, "x", true).outcome).toBe("proceed");
  });

  it("proceeds silently only when owned AND contents match", () => {
    expect(resolveRemoveFile("x", "x", true).outcome).toBe("proceed");
    expect(resolveRemoveFile("x", "x", false).outcome).toBe("needs-user");
    expect(resolveRemoveFile("edited", "x", true).outcome).toBe("needs-user");
    expect(resolveRemoveFile("x", undefined, true).outcome).toBe("needs-user");
  });
});

describe("resolveRemoveDir", () => {
  it("proceeds when the dir is missing", () => {
    expect(resolveRemoveDir(false, false, null).outcome).toBe("proceed");
  });

  it("proceeds silently only when owned AND contents match", () => {
    expect(resolveRemoveDir(true, true, true).outcome).toBe("proceed");
    expect(resolveRemoveDir(true, false, true).outcome).toBe("needs-user");
    expect(resolveRemoveDir(true, true, false).outcome).toBe("needs-user");
    expect(resolveRemoveDir(true, true, null).outcome).toBe("needs-user");
  });
});

describe("resolveMigrateLink", () => {
  it("proceeds when the destination is missing", () => {
    expect(resolveMigrateLink("copy", null, null, null, false).outcome).toBe("proceed");
    expect(resolveMigrateLink("link", null, null, null, false).outcome).toBe("proceed");
  });

  it("link -> copy over a real dir proceeds (the executor skips it)", () => {
    expect(resolveMigrateLink("copy", false, null, null, false).outcome).toBe("proceed");
  });

  it("copy -> link over a real dir proceeds only when drift-free", () => {
    expect(resolveMigrateLink("link", false, true, null, false).outcome).toBe("proceed");
    expect(resolveMigrateLink("link", false, false, null, false).outcome).toBe("needs-user");
  });

  it("asks before replacing an unowned symlink whose target airdy did not write", () => {
    // (a) wrong-target unowned symlink, link -> copy: unlinking it drops the user's link
    expect(resolveMigrateLink("copy", true, null, false, false).outcome).toBe("needs-user");
    // (b) wrong-target unowned symlink, copy -> link: retargeting it clobbers the user's link
    expect(resolveMigrateLink("link", true, null, false, false).outcome).toBe("needs-user");
  });

  it("proceeds silently on airdy's own symlink (matching target, or an owned path)", () => {
    // (c) correct-target symlink: already exactly what airdy would create
    expect(resolveMigrateLink("copy", true, null, true, false).outcome).toBe("proceed");
    expect(resolveMigrateLink("link", true, null, true, false).outcome).toBe("proceed");
    // (d) owned symlink even with a wrong target: recorded as airdy's own
    expect(resolveMigrateLink("copy", true, null, false, true).outcome).toBe("proceed");
    expect(resolveMigrateLink("link", true, null, false, true).outcome).toBe("proceed");
  });
});
