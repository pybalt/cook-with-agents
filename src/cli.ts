#!/usr/bin/env node
import { createAgentProvider } from "./agents/create-agent-provider.js";
import { isNodeTransportFailure, isTransientSdkFailure } from "./agents/is-node-transport-failure.js";
import { loadConfig, printHelp } from "./config/config.js";
import { runGrillLoop } from "./loop/loop.js";
import { printDishes } from "./cli/sessions-cli.js";
import {
  investigateWebSearchError,
  printProbes,
  printResolvedStatus,
} from "./cli/probes-cli.js";
import { runAcceptCommand } from "./cli/accept-cli.js";
import { runWaitCommand } from "./cli/wait-cli.js";
import { runIntegrateCommand } from "./cli/integrate-cli.js";
import { runUiCommand } from "./cli/ui-cli.js";
import { resolveDishId } from "./kitchen/state.js";
import { runProbeLoop } from "./probe/probe-loop.js";

function installTransportProcessGuards(): void {
  const isTransport = (err: unknown) =>
    isNodeTransportFailure(err) || isTransientSdkFailure(err);

  process.on("unhandledRejection", (reason) => {
    if (isTransport(reason)) {
      const message = reason instanceof Error ? reason.message : String(reason);
      console.error(`[cook] transport unhandledRejection swallowed — ${message}`);
      return;
    }
  });

  process.on("uncaughtException", (err) => {
    if (isTransport(err)) {
      console.error(`[cook] transport uncaughtException swallowed — ${err.message}`);
      return;
    }
    console.error(err);
    process.exit(1);
  });
}

async function main(): Promise<void> {
  installTransportProcessGuards();
  const config = loadConfig(process.argv.slice(2));

  if (config.help) {
    printHelp();
    return;
  }

  if (config.command === "dishes") {
    printDishes(config);
    return;
  }

  if (config.command === "probes") {
    printProbes(config);
    return;
  }

  if (config.command === "status") {
    const exitCode = printResolvedStatus(config);
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
    return;
  }

  if (config.command === "wait") {
    const exitCode = await runWaitCommand(config, async (resumeOptions) => {
      const dishId = resolveDishId(resumeOptions, resumeOptions.dishId);
      return runGrillLoop({
        ...resumeOptions,
        resume: true,
        resumeSessionId: dishId ?? undefined,
      });
    });
    process.exitCode = exitCode;
    return;
  }

  if (config.command === "integrate") {
    process.exitCode = runIntegrateCommand(config);
    return;
  }

  if (config.command === "accept") {
    process.exitCode = runAcceptCommand(config);
    return;
  }

  if (config.command === "ui") {
    const exitCode = await runUiCommand(config);
    if (exitCode !== 0) {
      process.exit(exitCode);
    }
    return;
  }

  if (config.command === "investigate") {
    const providerId = config.provider ?? "cursor";
    const provider = createAgentProvider(config);
    const webSearchError = investigateWebSearchError(
      providerId,
      provider.capabilities(),
    );
    if (webSearchError) {
      console.error(webSearchError);
      process.exit(1);
    }

    const exitCode = await runProbeLoop(config);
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
