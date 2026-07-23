#!/usr/bin/env node
import { loadConfig, printHelp } from "./config/config.js";
import { runGrillLoop } from "./loop/loop.js";
import { printDishes, printStatus } from "./cli/sessions-cli.js";

async function main(): Promise<void> {
  const config = loadConfig(process.argv.slice(2));

  if (config.help) {
    printHelp();
    return;
  }

  if (config.command === "dishes") {
    printDishes(config);
    return;
  }

  if (config.command === "status") {
    const exitCode = printStatus(config);
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
    return;
  }

  console.log(
    `cook: chef=${config.chef.id} cook=${config.cook.id} cwd=${config.cwd}`,
  );

  const exitCode = await runGrillLoop(config);
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
