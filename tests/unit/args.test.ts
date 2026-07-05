import { describe, it, expect } from "vitest";
import { parseArgs } from "../../src/cli/args.js";

describe("parseArgs", () => {
  it("defaults everything to interactive", () => {
    expect(parseArgs([])).toEqual({
      yes: false,
      configPath: null,
      dryRun: false,
      copy: false,
      version: false,
      help: false,
    });
  });

  it("parses non-interactive flags", () => {
    expect(
      parseArgs(["--yes", "--config", "answers.json", "--dry-run", "--copy"]),
    ).toEqual({
      yes: true,
      configPath: "answers.json",
      dryRun: true,
      copy: true,
      version: false,
      help: false,
    });
  });

  it("parses --version and -h", () => {
    expect(parseArgs(["--version"]).version).toBe(true);
    expect(parseArgs(["-h"]).help).toBe(true);
  });

  it("throws on an unknown flag, naming it", () => {
    expect(() => parseArgs(["--bogus"])).toThrow(/bogus/);
  });

  it("throws when --config is followed by another flag", () => {
    expect(() => parseArgs(["--config", "--dry-run"])).toThrow(/--config/);
  });

  it("throws when --config has no value (trailing)", () => {
    expect(() => parseArgs(["--config"])).toThrow(/--config/);
  });
});
