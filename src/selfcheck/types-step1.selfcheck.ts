import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`types-step1 selfcheck failed: ${message}`);
  }
}

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(process.cwd(), relativePath), "utf8");
}

function assertContains(source: string, needle: string, label: string): void {
  assert(source.includes(needle), `${label}: on-disk file must include ${JSON.stringify(needle)}`);
}

function runTypesStep1Selfcheck(): void {
  const typesSource = readRepoFile("src/types/types.ts");
  assertContains(typesSource, "maxParallelSteps: number", "types.ts GrillConfig");
  assertContains(typesSource, '"rank"', "types.ts Phase rank");
  assertContains(typesSource, '"merge-audit"', "types.ts Phase merge-audit");
  assertContains(typesSource, '"recovery"', "types.ts Phase recovery");
  assertContains(typesSource, "parentWorktreePath?: string", "types.ts SessionState parentWorktreePath");
  assertContains(typesSource, "childWorktreePaths?: Record<string, string>", "types.ts SessionState childWorktreePaths");
  assertContains(typesSource, "cookedRankStepIds?: string[]", "types.ts SessionState cookedRankStepIds");
  assertContains(typesSource, "mergedRankStepIds?: string[]", "types.ts SessionState mergedRankStepIds");
  assertContains(typesSource, "executorAgentIds?: Record<string, string>", "types.ts SessionState executorAgentIds");
  assertContains(typesSource, "currentRankId?: string", "types.ts SessionState currentRankId");
  assertContains(typesSource, "mergeAuditNotes?: string", "types.ts SessionState mergeAuditNotes");
  assertContains(typesSource, "recoveryNotes?: string", "types.ts SessionState recoveryNotes");
  assertContains(typesSource, "serviceSummaryPath?: string", "types.ts SessionState serviceSummaryPath");
  assertContains(typesSource, '"wait"', "types.ts GrillCommand wait");
  assertContains(typesSource, '"integrate"', "types.ts GrillCommand integrate");
  assertContains(typesSource, "dishId?: string", "types.ts GrillRunOptions dishId");

  const configSource = readRepoFile("src/config/config.ts");
  assertContains(configSource, "function parseMaxParallelSteps", "config.ts parseMaxParallelSteps");
  assertContains(configSource, 'case "--max-parallel-steps"', "config.ts CLI flag");
  assertContains(configSource, "maxParallelSteps?: number", "config.ts file config key");
  assertContains(configSource, 'arg === "wait"', "config.ts wait command parse");
  assertContains(configSource, 'arg === "integrate"', "config.ts integrate command parse");
  assertContains(configSource, "cook wait [dishId]", "config.ts help wait");
  assertContains(configSource, "cook integrate [dishId]", "config.ts help integrate");

  const cliSource = readRepoFile("src/cli.ts");
  assertContains(cliSource, "NOT_IMPLEMENTED_COMMANDS", "cli.ts not-implemented stubs");
  assertContains(cliSource, "cook wait is not implemented yet", "cli.ts wait stub message");
  assertContains(cliSource, "cook integrate is not implemented yet", "cli.ts integrate stub message");
  assert(
    !cliSource.includes("runGrillLoop(config)") ||
      cliSource.indexOf("NOT_IMPLEMENTED_COMMANDS") < cliSource.indexOf("runGrillLoop(config)"),
    "cli.ts must handle wait/integrate before runGrillLoop",
  );

  const exampleConfig = readRepoFile("cook.config.example.json");
  assertContains(exampleConfig, '"maxParallelSteps"', "cook.config.example.json maxParallelSteps key");
  assertContains(exampleConfig, "maxParallelSteps (default 4)", "cook.config.example.json maxParallelSteps docs");

  const stateSelfcheck = readRepoFile("src/selfcheck/state.selfcheck.ts");
  assertContains(stateSelfcheck, "parentWorktreePath", "state.selfcheck legacy/extended session");
  assertContains(stateSelfcheck, "mergeAuditNotes", "state.selfcheck mergeAuditNotes");

  const cliArgsSelfcheck = readRepoFile("src/selfcheck/cli-args.selfcheck.ts");
  assertContains(cliArgsSelfcheck, "maxParallelSteps", "cli-args.selfcheck maxParallelSteps");
  assertContains(cliArgsSelfcheck, '"wait"', "cli-args.selfcheck wait");
  assertContains(cliArgsSelfcheck, '"integrate"', "cli-args.selfcheck integrate");

  const helpSelfcheck = readRepoFile("src/selfcheck/help.selfcheck.ts");
  assertContains(helpSelfcheck, "cook wait [dishId]", "help.selfcheck wait");
  assertContains(helpSelfcheck, "--max-parallel-steps", "help.selfcheck max-parallel-steps");
}

runTypesStep1Selfcheck();
