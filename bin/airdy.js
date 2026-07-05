#!/usr/bin/env node
import { main } from "../dist/main.js";
main(process.argv.slice(2), process.cwd())
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(String(err?.message ?? err));
    process.exit(1);
  });
