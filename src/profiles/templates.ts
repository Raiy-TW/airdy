import type { ProjectType } from "../types.js";

export const AGENTS_SKELETON = `# {{projectName}}

> Canonical agent instructions for this project. CLAUDE.md is only a pointer — edit **this** file.

## Project Type

{{typeLabel}}

## Stack & Conventions

{{stackNotes}}

## Workflows
`;

const GITIGNORE_BASE = `node_modules/
dist/
build/
.env
.env.*
*.log
.DS_Store

# airdy: keep agent config in version control, ignore only local overrides
.claude/*
!.claude/settings.json
!.claude/hooks/
!.claude/scripts/
!.claude/skills
.claude/settings.local.json
`;

interface ProfileDef {
  typeLabel: string;
  stackNotes: string;
  suggestedPackages: string[];
  gitignore: string;
}

export const PROFILES: Record<ProjectType, ProfileDef> = {
  web: {
    typeLabel: "Web frontend / full-stack application.",
    stackNotes:
      "- Prefer the framework's official conventions.\n- Keep components small and typed.",
    suggestedPackages: ["web"],
    gitignore: GITIGNORE_BASE + "\n.next/\n.vite/\ncoverage/\n",
  },
  "mobile-app": {
    typeLabel: "Mobile application.",
    stackNotes:
      "- Follow platform HIG / Material guidelines.\n- Keep view state explicit.",
    suggestedPackages: ["mobile"],
    gitignore: GITIGNORE_BASE + "\nDerivedData/\n*.xcuserstate\n",
  },
  backend: {
    typeLabel: "Backend service / API.",
    stackNotes:
      "- Layer domain logic away from transport.\n- Validate all external input.",
    suggestedPackages: ["backend"],
    gitignore: GITIGNORE_BASE + "\ncoverage/\n*.pid\n",
  },
  desktop: {
    typeLabel: "Desktop application.",
    stackNotes: "- Keep platform-specific code isolated.",
    suggestedPackages: ["desktop"],
    gitignore: GITIGNORE_BASE + "\nout/\n",
  },
  "oss-fork": {
    typeLabel: "Fork of an upstream open-source project.",
    stackNotes:
      "- Preserve upstream conventions.\n- Keep local changes minimal and well-documented.",
    suggestedPackages: [],
    gitignore: GITIGNORE_BASE,
  },
  minimal: {
    typeLabel: "Minimal / unspecified.",
    stackNotes:
      "- No assumptions; the launched agent will establish conventions.",
    suggestedPackages: [],
    gitignore: GITIGNORE_BASE,
  },
};
