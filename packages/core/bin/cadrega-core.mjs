#!/usr/bin/env node
try {
  const { runCli } = await import("../../../dist/core/cli.mjs");
  await runCli(process.argv.slice(2));
} catch (error) {
  console.error(error.code === "ERR_MODULE_NOT_FOUND" ? `${error.message}\nInstall dependencies and run pnpm build:core.` : error.message);
  // A partial startup can already own workers and a keeper. End this run
  // so its descriptors close and a corrected start can take the folder.
  process.exit(1);
}
