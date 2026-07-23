import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { GrillConfig, GrillRunOptions, SessionState, TestResult } from "../types/types.js";
import { createAgentProvider } from "../agents/create-agent-provider.js";
import type { AgentRunHooks } from "../agents/hooks.js";
import type { CookPort, CreateCookParams, LoopPorts } from "./loop-ports.js";
import { adaptCookSessionPort } from "./cook-port-adapter.js";
import {
  chefPlanPrompt,
  chefReviewPrompt,
  cookFixPrompt,
  cookImplementPrompt,
  buildPlatingPipelineVars,
  buildPlatingReviewVars,
  fill,
} from "../prompts/prompts.js";
import {
  harnessRelativePath,
  initSession,
  loadSession,
  log,
  parseVerdict,
  pruneSessions,
  readReviewBody,
  saveSession,
  completeCurrentPlanSlice,
  writeReview,
  setCurrentSessionId,
} from "../kitchen/state.js";
import { redactSecrets } from "../kitchen/secrets.js";
import { acquireHarnessLock } from "../kitchen/lock.js";
import { parseRunTestsChildOutput } from "../plating/run-tests-parse.js";
import {
  formatPlatingFailureLog,
  formatPlatingStartLog,
  parseFailedCourseFromCombined,
  runTestPipeline,
} from "../plating/run-tests-pipeline.js";
import {
  formatResumeFailureMessage,
  resolveResumeAction,
  type LoopEntry,
} from "./resume-action.js";
import { installSignalHandlers } from "./signal-shutdown.js";
import { accumulateSessionUsage } from "../types/usage.js";
import {
  clearWidth1RankStep,
  configWithCwd,
  openDishParentWorktree,
  runWidth1FixRank,
  runWidth1ImplementRank,
  type RankWidth1Deps,
  type Width1CookOutcome,
} from "./rank-width1.js";

const SIGNAL_EXIT_CODE = 130;

const runTestsChildJs = fileURLToPath(new URL("../plating/run-tests-child.js", import.meta.url));
const runTestsChildTs = fileURLToPath(new URL("../plating/run-tests-child.ts", import.meta.url));

function spawnRunTestsChild(payload: string, cwd: string) {
  const useBuilt = existsSync(runTestsChildJs);
  return spawnSync(
    process.execPath,
    useBuilt ? [runTestsChildJs, payload] : ["--import", "tsx", runTestsChildTs, payload],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    },
  );
}

function runTestCommandOnce(config: GrillConfig, testCommand: string): TestResult {
  const payload = JSON.stringify({
    cwd: config.cwd,
    testCommand,
  });

  const result = spawnRunTestsChild(payload, config.cwd);

  if (result.error) {
    const message = result.error.message;
    return {
      exitCode: 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? message,
      combined: [result.stdout, result.stderr, message].filter(Boolean).join("\n"),
    };
  }

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  return parseRunTestsChildOutput(stdout, stderr);
}

export function runTests(config: GrillConfig): TestResult {
  return runTestPipeline(config, (testCommand) => runTestCommandOnce(config, testCommand));
}

export function createDefaultLoopPorts(): LoopPorts {
  return {
    runChef: (config, prompt, hooks) =>
      createAgentProvider(config).runChef(prompt, hooks),
    createCook: (params: CreateCookParams) =>
      adaptCookSessionPort(
        createAgentProvider(params.config).createCookSession({
          existingSessionId: params.existingAgentId,
          onSessionIdChange: params.onAgentIdChange,
          hooks: params.hooks,
        }),
      ),
    runTests,
    acquireHarnessLock,
    installSignalHandlers,
  };
}

const BLOCKED_OUTPUT = /^\s*BLOCKED:/m;

function redactTestOutput(config: GrillConfig, output: string): string {
  return redactSecrets(output.slice(0, 50000), config.apiKey);
}

function extractBlockedLine(output: string): string {
  const match = output.match(/^\s*(BLOCKED:.*)$/m);
  return match?.[1]?.trim() ?? "BLOCKED: (no reason given)";
}

function writeCookBlockedReview(
  config: GrillConfig,
  session: SessionState,
  output: string,
  phase: "implement" | "fix",
): void {
  const blockedLine = extractBlockedLine(output);
  writeReview(
    config,
    session,
    `## Cook BLOCKED (${phase})\n\n${blockedLine}\n`,
  );
}

function writeFixAttemptsExhaustedReview(config: GrillConfig, session: SessionState): void {
  const prior = readReviewBody(config, session);
  const note = [
    "## Fix attempts exhausted",
    "",
    `Reached max fix attempts (${config.maxFixAttemptsPerSlice}) for slice ${session.sliceIndex} without a passing review.`,
  ].join("\n");
  const body = prior ? `${prior}\n\n${note}` : note;
  writeReview(config, session, body);
}

function promptVars(config: GrillConfig, session: SessionState): Record<string, string> {
  const id = session.sessionId;
  return {
    specPath: harnessRelativePath(config, id, "SPEC.md"),
    planPath: harnessRelativePath(config, id, "PLAN.md"),
    reviewPath: harnessRelativePath(config, id, "REVIEW.md"),
    ...buildPlatingPipelineVars(config),
  };
}

async function phaseWidth1Implement(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  rankDeps: RankWidth1Deps,
  createCook: (cwd: string) => CookPort,
): Promise<boolean> {
  saveSession(config, session);
  const prompt = fill(cookImplementPrompt, promptVars(config, session));
  const outcome = await runWidth1ImplementRank(
    sourceCheckout,
    config,
    session,
    createCook,
    prompt,
    rankDeps,
  );
  return handleWidth1CookOutcome(config, session, outcome, "implement");
}

async function phaseWidth1Fix(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  rankDeps: RankWidth1Deps,
  createCook: (cwd: string) => CookPort,
  testResult: TestResult,
): Promise<boolean> {
  session.phase = "fix";
  session.fixAttempts += 1;
  saveSession(config, session);

  log(config, session, "sent back to the line — cook is fixing the plate");

  const prompt = fill(cookFixPrompt, {
    ...promptVars(config, session),
    ...buildPlatingReviewVars(config, testResult),
    testOutput: redactTestOutput(config, testResult.combined),
  });
  const outcome = await runWidth1FixRank(
    sourceCheckout,
    config,
    session,
    createCook,
    prompt,
    rankDeps,
  );
  return handleWidth1CookOutcome(config, session, outcome, "fix");
}

function handleWidth1CookOutcome(
  config: GrillConfig,
  session: SessionState,
  outcome: Width1CookOutcome,
  phase: "implement" | "fix",
): boolean {
  switch (outcome.type) {
    case "blocked":
      writeCookBlockedReview(config, session, outcome.output, phase);
      session.phase = "failed";
      saveSession(config, session);
      log(config, session, "grease fire on the line — cook yelled BLOCKED");
      return true;
    case "no-ready-step":
      session.phase = "failed";
      saveSession(config, session);
      log(config, session, "no ready plan step for width-1 rank");
      return true;
    case "merge-conflict":
    case "merge-recovery-failed":
    case "audit-failed":
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, `rank halted — ${outcome.type} on step ${outcome.stepId}`);
      return true;
    case "implemented":
      saveSession(config, session);
      return false;
  }
}

async function phasePlan(
  config: GrillConfig,
  session: SessionState,
  ports: LoopPorts,
  hooks?: AgentRunHooks,
): Promise<void> {
  session.phase = "plan";
  session.iteration += 1;
  saveSession(config, session);

  const prompt = fill(chefPlanPrompt, promptVars(config, session));
  await ports.runChef(config, prompt, hooks);
  log(config, session, "chef is writing the recipe");
}

async function phaseReview(
  config: GrillConfig,
  session: SessionState,
  testResult: TestResult,
  ports: LoopPorts,
  hooks?: AgentRunHooks,
): Promise<string> {
  session.phase = "review";
  session.lastTestExitCode = testResult.exitCode;
  saveSession(config, session);

  log(config, session, "chef is tasting the plate");

  const prompt = fill(chefReviewPrompt, {
    ...promptVars(config, session),
    ...buildPlatingReviewVars(config, testResult),
    testOutput: redactTestOutput(config, testResult.combined),
  });

  const output = await ports.runChef(config, prompt, hooks);
  writeReview(config, session, output);
  return output;
}

type TestCycleOutcome = "slice-passed" | "stopped";

async function runTestCycle(
  config: GrillConfig,
  session: SessionState,
  _cook: CookPort,
  ports: LoopPorts,
  isShutdownRequested: () => boolean,
  hooks: AgentRunHooks | undefined,
  sourceCheckout: string,
  rankDeps: RankWidth1Deps,
  createChildCook: (cwd: string) => CookPort,
): Promise<TestCycleOutcome> {
  let accepted = false;
  while (!accepted) {
    if (isShutdownRequested()) return "stopped";

    session.phase = "test";
    saveSession(config, session);
    log(config, session, formatPlatingStartLog(config.testCommands));
    const testResult = ports.runTests(config);
    if (testResult.exitCode !== 0) {
      const failed = parseFailedCourseFromCombined(testResult.combined);
      if (failed) {
        log(
          config,
          session,
          formatPlatingFailureLog(failed.index, failed.total, failed.command),
        );
      }
    }

    if (isShutdownRequested()) return "stopped";

    const reviewOutput = await phaseReview(config, session, testResult, ports, hooks);

    if (isShutdownRequested()) return "stopped";

    const verdict = parseVerdict(reviewOutput) ?? "FAIL";
    session.lastVerdict = verdict;
    saveSession(config, session);

    if (verdict === "DONE") {
      completeCurrentPlanSlice(config, session, { finalize: true });
      session.phase = "done";
      saveSession(config, session);
      log(config, session, "service complete — kitchen closed");
      return "stopped";
    }

    if (verdict === "PASS" && testResult.exitCode === 0) {
      completeCurrentPlanSlice(config, session);
      accepted = true;
      session.sliceIndex += 1;
      session.fixAttempts = 0;
      clearWidth1RankStep(session);
      log(config, session, "chef says: send it — next course");
      break;
    }

    if (session.fixAttempts >= config.maxFixAttemptsPerSlice) {
      writeFixAttemptsExhaustedReview(config, session);
      session.phase = "failed";
      saveSession(config, session);
      log(config, session, "86'd this dish — kitchen stopped");
      return "stopped";
    }

    try {
      if (
        await phaseWidth1Fix(
          sourceCheckout,
          config,
          session,
          rankDeps,
          createChildCook,
          testResult,
        )
      ) {
        return "stopped";
      }
    } catch (err) {
      if (isShutdownRequested()) return "stopped";
      throw err;
    }

    if (isShutdownRequested()) return "stopped";
  }

  if (!accepted) {
    session.phase = "failed";
    saveSession(config, session);
    log(config, session, "86'd this dish — kitchen stopped");
  }

  return accepted ? "slice-passed" : "stopped";
}

function shutdownExitIfRequested(shutdownRequested: boolean): number | null {
  return shutdownRequested ? SIGNAL_EXIT_CODE : null;
}

export async function runGrillLoop(options: GrillRunOptions): Promise<number> {
  const config: GrillConfig = options;
  const sourceCheckout = config.cwd;
  const ports = options.ports ?? createDefaultLoopPorts();
  const rankDeps = options.rankWidth1Deps ?? {};
  const harnessLock = ports.acquireHarnessLock(config);
  try {
    if (options.resume && options.resumeSessionId) {
      setCurrentSessionId(config, options.resumeSessionId);
    }

    let session = options.resume ? loadSession(config) : null;
    let loopEntry: LoopEntry = "new-slice";

    if (session) {
      const deleted = pruneSessions(config, session.sessionId);
      if (deleted.length > 0) {
        log(config, session, `clearing stale tickets from the rail (${deleted.length} dishes)`);
      }
      log(config, session, `reheating dish ${session.sessionId} (phase=${session.phase})`);

      if (options.resume) {
        const resumeAction = resolveResumeAction({
          phase: session.phase,
          lastVerdict: session.lastVerdict,
          force: options.force,
          failureMessage: formatResumeFailureMessage(
            readReviewBody(config, session),
            session,
            config.maxFixAttemptsPerSlice,
          ),
        });

        if (resumeAction.type === "exit") {
          console.log(resumeAction.message);
          return resumeAction.exitCode;
        }

        loopEntry = resumeAction.entry;
        if (session.phase === "failed" && options.force) {
          session.phase = "plan";
          session.fixAttempts = 0;
          saveSession(config, session);
          log(config, session, "force restart of failed slice");
        } else if (loopEntry === "test-cycle") {
          log(config, session, `continuing from ${session.phase} without re-implementing`);
        }
      }
    } else {
      if (options.resume) {
        throw new Error(
          `No session to resume (missing ${config.kitchenDir}/CURRENT or session.json)`,
        );
      }
      if (!options.spec.trim()) {
        throw new Error("Provide a spec string or use --resume");
      }
      const deleted = pruneSessions(config);
      session = initSession(config, options.spec);
      if (deleted.length > 0) {
        log(config, session, `clearing stale tickets from the rail (${deleted.length} dishes)`);
      }
      log(config, session, `opening the kitchen — dish ${session.sessionId}`);
    }

    if (options.dryRun) {
      log(config, session, "chef is drafting the menu only — burners off");
      await phasePlan(config, session, ports, { logUsage: false });
      const planPath = harnessRelativePath(config, session.sessionId, "PLAN.md");
      console.log(planPath);
      return 0;
    }

    const parentPath = openDishParentWorktree(sourceCheckout, config, session, rankDeps);
    const activeConfig = configWithCwd(config, parentPath);
    log(activeConfig, session, `parent worktree ready at ${parentPath}`);

    const agentHooks: AgentRunHooks = {
      onUsage: (role, usage) => {
        if (!usage) return;
        session.usage = accumulateSessionUsage(session.usage, role, usage);
        saveSession(config, session);
      },
    };

    const cook = ports.createCook({
      config: activeConfig,
      existingAgentId: session.executorAgentId,
      onAgentIdChange: (agentId) => {
        session.executorAgentId = agentId;
        saveSession(activeConfig, session);
      },
      hooks: agentHooks,
    });

    const createChildCook = (cwd: string): CookPort =>
      ports.createCook({
        config: configWithCwd(activeConfig, cwd),
        existingAgentId: session.executorAgentId,
        onAgentIdChange: (agentId) => {
          session.executorAgentId = agentId;
          saveSession(activeConfig, session);
        },
        hooks: agentHooks,
      });

    let shutdownRequested = false;
    const removeSignalHandlers = ports.installSignalHandlers({
      onForceExit: () => {
        harnessLock.release();
        process.exit(SIGNAL_EXIT_CODE);
      },
      onGracefulShutdown: async () => {
        if (shutdownRequested) return;
        shutdownRequested = true;
        log(config, session, "shutdown requested — cancelling active cook run");
        await cook.cancelActiveRun();
        saveSession(config, session);
      },
    });

    try {
      while (session.iteration < config.maxIterations && session.phase !== "done" && session.phase !== "failed") {
        const earlyExit = shutdownExitIfRequested(shutdownRequested);
        if (earlyExit !== null) return earlyExit;

        if (loopEntry === "new-slice") {
          await phasePlan(activeConfig, session, ports, agentHooks);
          const afterPlan = shutdownExitIfRequested(shutdownRequested);
          if (afterPlan !== null) return afterPlan;

          try {
            if (
              await phaseWidth1Implement(
                sourceCheckout,
                activeConfig,
                session,
                rankDeps,
                createChildCook,
              )
            ) {
              return shutdownExitIfRequested(shutdownRequested) ?? 0;
            }
          } catch (err) {
            if (shutdownRequested) return SIGNAL_EXIT_CODE;
            throw err;
          }
        }

        const afterImplement = shutdownExitIfRequested(shutdownRequested);
        if (afterImplement !== null) return afterImplement;

        const outcome = await runTestCycle(
          activeConfig,
          session,
          cook,
          ports,
          () => shutdownRequested,
          agentHooks,
          sourceCheckout,
          rankDeps,
          createChildCook,
        );
        const afterTest = shutdownExitIfRequested(shutdownRequested);
        if (afterTest !== null) return afterTest;

        if (outcome === "stopped") {
          return 0;
        }

        loopEntry = "new-slice";
      }

      if (session.iteration >= config.maxIterations && session.phase !== "done") {
        session.phase = "failed";
        saveSession(config, session);
        log(config, session, "86'd this dish — kitchen stopped");
      }
    } finally {
      removeSignalHandlers();
      await cook.close();
    }
  } finally {
    harnessLock.release();
  }

  return 0;
}
