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
  assertContains(typesSource, "reconciledRankStepIds?: string[]", "types.ts SessionState reconciledRankStepIds");
  assertContains(typesSource, "mergedRankStepIds?: string[]", "types.ts SessionState mergedRankStepIds");
  assertContains(typesSource, "executorAgentIds?: Record<string, string>", "types.ts SessionState executorAgentIds");
  assert(
    !typesSource.includes("executorAgentId?: string"),
    "types.ts SessionState must not include legacy executorAgentId",
  );
  assertContains(typesSource, "currentRankId?: string", "types.ts SessionState currentRankId");
  assertContains(typesSource, "mergeAuditNotes?: string", "types.ts SessionState mergeAuditNotes");
  assertContains(typesSource, "recoveryNotes?: string", "types.ts SessionState recoveryNotes");
  assertContains(typesSource, "serviceSummaryPath?: string", "types.ts SessionState serviceSummaryPath");
  assertContains(typesSource, "sourceCheckoutPath?: string", "types.ts SessionState sourceCheckoutPath");
  assertContains(typesSource, '"wait"', "types.ts GrillCommand wait");
  assertContains(typesSource, '"integrate"', "types.ts GrillCommand integrate");
  assertContains(typesSource, "dishId?: string", "types.ts GrillRunOptions dishId");
  assertContains(typesSource, "takeoverStale?: boolean", "types.ts GrillRunOptions takeoverStale");

  assertContains(typesSource, "maxSupervisorRestartsWithoutProgress?: number", "types.ts supervisor restarts");
  assertContains(typesSource, "supervisorBackoffMaxMs?: number", "types.ts supervisor backoff");
  assertContains(typesSource, "platingCheckpoint?: PlatingCheckpoint", "types.ts SessionState platingCheckpoint");
  assertContains(typesSource, "currentStepScopeHash?: string", "types.ts SessionState currentStepScopeHash");
  assertContains(typesSource, "runGates?: ImmutableRunGates", "types.ts SessionState runGates");
  assertContains(typesSource, "export interface ImmutableRunGates", "types.ts ImmutableRunGates");
  assertContains(typesSource, "interface PlatingCheckpoint", "types.ts PlatingCheckpoint interface");

  const configSource = readRepoFile("src/config/config.ts");
  assertContains(configSource, "function parseMaxParallelSteps", "config.ts parseMaxParallelSteps");
  assertContains(configSource, 'case "--max-parallel-steps"', "config.ts CLI flag");
  assertContains(configSource, "maxParallelSteps?: number", "config.ts file config key");
  assertContains(configSource, 'arg === "wait"', "config.ts wait command parse");
  assertContains(configSource, 'arg === "integrate"', "config.ts integrate command parse");
  assertContains(configSource, "maxSupervisorRestartsWithoutProgress", "config.ts supervisor restarts");
  assertContains(configSource, "supervisorBackoffMaxMs", "config.ts supervisor backoff");
  assertContains(configSource, 'case "--takeover-stale"', "config.ts CLI takeover-stale flag");
  assertContains(configSource, "takeoverStale", "config.ts takeoverStale wiring");
  assertContains(configSource, "transport backoff and a progress circuit breaker", "config.ts wait help");
  assert(
    !configSource.includes("cook wait [dishId] Block until a dish settles, then print its Service summary"),
    "config.ts wait help must not claim unimplemented",
  );
  assertContains(configSource, "cook integrate [dishId]", "config.ts help integrate");

  const cliSource = readRepoFile("src/cli.ts");
  assertContains(cliSource, "runWaitCommand", "cli.ts wait handler");
  assertContains(cliSource, "runIntegrateCommand", "cli.ts integrate handler");
  assert(!cliSource.includes("cook wait is not implemented yet"), "cli.ts must not stub wait");
  assert(!cliSource.includes("cook integrate is not implemented yet"), "cli.ts must not stub integrate");

  const exampleConfig = readRepoFile("cook.config.example.json");
  assertContains(exampleConfig, '"maxSupervisorRestartsWithoutProgress"', "cook.config.example.json supervisor restarts key");
  assertContains(exampleConfig, '"supervisorBackoffMaxMs"', "cook.config.example.json supervisor backoff key");
  assertContains(exampleConfig, "maxSupervisorRestartsWithoutProgress (default 5)", "cook.config.example.json supervisor restarts docs");
  assertContains(exampleConfig, "maxParallelSteps (default 4)", "cook.config.example.json maxParallelSteps docs");

  const stateSelfcheck = readRepoFile("src/selfcheck/state.selfcheck.ts");
  assertContains(stateSelfcheck, "parentWorktreePath", "state.selfcheck legacy/extended session");
  assertContains(stateSelfcheck, "mergeAuditNotes", "state.selfcheck mergeAuditNotes");

  const cliArgsSelfcheck = readRepoFile("src/selfcheck/cli-args.selfcheck.ts");
  assertContains(cliArgsSelfcheck, "maxParallelSteps", "cli-args.selfcheck maxParallelSteps");
  assertContains(cliArgsSelfcheck, '"wait"', "cli-args.selfcheck wait");
  assertContains(cliArgsSelfcheck, '"integrate"', "cli-args.selfcheck integrate");

  const helpSelfcheck = readRepoFile("src/selfcheck/help.selfcheck.ts");
  assertContains(helpSelfcheck, "maxSupervisorRestartsWithoutProgress", "help.selfcheck supervisor restarts");
  assertContains(helpSelfcheck, "supervisorBackoffMaxMs", "help.selfcheck supervisor backoff");
  assertContains(helpSelfcheck, "idempotency", "help.selfcheck plating idempotency");
  assertContains(helpSelfcheck, "checkpoint write", "help.selfcheck plating checkpoint");
  assertContains(helpSelfcheck, "wait help must not claim unimplemented", "help.selfcheck wait implemented");
  assertContains(helpSelfcheck, "--max-parallel-steps", "help.selfcheck max-parallel-steps");
}

runTypesStep1Selfcheck();
