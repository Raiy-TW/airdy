export interface ParsedArgs {
  yes: boolean;
  configPath: string | null;
  dryRun: boolean;
  copy: boolean;
  version: boolean;
  help: boolean;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const out: ParsedArgs = {
    yes: false,
    configPath: null,
    dryRun: false,
    copy: false,
    version: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--yes":
      case "-y":
        out.yes = true;
        break;
      case "--config": {
        const value = argv[i + 1];
        if (value === undefined || value.startsWith("-")) {
          throw new Error("--config requires a file path");
        }
        out.configPath = value;
        i++;
        break;
      }
      case "--dry-run":
        out.dryRun = true;
        break;
      case "--copy":
        out.copy = true;
        break;
      case "--version":
      case "-v":
        out.version = true;
        break;
      case "--help":
      case "-h":
        out.help = true;
        break;
      default:
        throw new Error(`unknown flag: ${arg}`);
    }
  }
  return out;
}
