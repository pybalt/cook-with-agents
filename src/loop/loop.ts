import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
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
  cookMergeAuditFixPrompt,
  buildImplementPromptForStep,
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
  recordExecutorAgentId,
  resolveExecutorAgentId,
  saveSession,
  completeCurrentPlanSlice,
  completePlanWaveSteps,
  writeReview,
  setCurrentSessionId,
} from "../kitchen/state.js";
import { redactSecrets } from "../kitchen/secrets.js";
import { acquireHarnessLock } from "../kitchen/lock.js";
import { finalizeDishTerminalState } from "../kitchen/service-summary.js";
import { parseRunTestsChildOutput } from "../plating/run-tests-parse.js";
import {
  formatPlatingFailureLog,
  formatPlatingStartLog,
  parseFailedCourseFromCombined,
  runTestPipeline,
} from "../plating/run-tests-pipeline.js";
import { platingCourseLabels } from "../plating/course-registry.js";
import {
  formatResumeFailureMessage,
  resolveResumeAction,
  type LoopEntry,
} from "./resume-action.js";
import { escalateTransportExhaustion, runWithTransportRetry } from "./transport-retry.js";
import { createChefMergeAuditPorts } from "./merge-audit.js";
import { installSignalHandlers } from "./signal-shutdown.js";
import { accumulateSessionUsage } from "../types/usage.js";
import {
  clearWidth1RankStep,
  configWithCwd,
  openDishParentWorktree,
  runWidth1FixRank,
  type RankWidth1Deps,
} from "./rank-width1.js";
import {
  listOrphanChildStepIds,
  removeOrphanRankChildren,
  runParallelContinueRank,
  runParallelFixRank,
  runParallelImplementRank,
  scrubOrphanRankChildren,
  type ParallelCookOutcome,
} from "./rank-parallel.js";
import { handleWidth1CookOutcome, escalateMergeAuditFixAttempts } from "./width1-cook-outcome.js";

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

export async function runTests(
  config: GrillConfig,
  hooks?: AgentRunHooks,
): Promise<TestResult> {
  const provider = createAgentProvider(config);
  return runTestPipeline(config, {
    runCommand: (testCommand) => runTestCommandOnce(config, testCommand),
    runTaster: (prompt) => provider.runTaster(prompt, hooks),
  });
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

function buildMergeAuditFixPrompt(
  config: GrillConfig,
  session: SessionState,
): string {
  return fill(cookMergeAuditFixPrompt, {
    ...promptVars(config, session),
    mergeAuditNotes: session.mergeAuditNotes?.trim() ?? "(no merge audit notes)",
  });
}

function implementPromptForStep(
  config: GrillConfig,
  session: SessionState,
  stepId: string,
): string {
  return buildImplementPromptForStep(config, session, stepId, promptVars(config, session));
}

async function runRankWithChildFixLoop(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  rankDeps: RankWidth1Deps,
  createCook: (cwd: string, stepId: string) => CookPort,
  initial:
    | { mode: "implement" }
    | { mode: "fix-on-child" }
    | { mode: "continue-rank"; logLabel?: "implement" | "fix" },
  startingOutcome?: ParallelCookOutcome,
): Promise<boolean> {
  let mergeAuditFixAttempts = 0;
  let firstPass = true;

  let outcome =
    startingOutcome ??
    (initial.mode === "implement"
      ? await runParallelImplementRank(
          sourceCheckout,
          config,
          session,
          createCook,
          (stepId) => implementPromptForStep(config, session, stepId),
          rankDeps,
        )
      : initial.mode === "continue-rank"
        ? await runParallelContinueRank(
            sourceCheckout,
            config,
            session,
            createCook,
            initial.logLabel === "fix"
              ? () => buildMergeAuditFixPrompt(config, session)
              : (stepId) => implementPromptForStep(config, session, stepId),
            rankDeps,
            initial.logLabel ?? "implement",
          )
        : await runParallelFixRank(
            sourceCheckout,
            config,
            session,
            createCook,
            buildMergeAuditFixPrompt(config, session),
            rankDeps,
          ));

  for (;;) {
    const handle = handleWidth1CookOutcome(
      config,
      session,
      outcome,
      firstPass && initial.mode === "implement" ? "implement" : "fix",
    );
    firstPass = false;
    if (handle === "continue") {
      return false;
    }
    if (handle === "stop") {
      return true;
    }

    mergeAuditFixAttempts += 1;
    session.fixAttempts += 1;
    saveSession(config, session);

    if (mergeAuditFixAttempts >= config.maxFixAttemptsPerSlice) {
      const stepId = session.currentRankId ?? "unknown";
      escalateMergeAuditFixAttempts(config, session, stepId);
      return true;
    }

    outcome = await runParallelFixRank(
      sourceCheckout,
      config,
      session,
      createCook,
      buildMergeAuditFixPrompt(config, session),
      rankDeps,
    );
  }
}

async function phaseParallelImplement(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  rankDeps: RankWidth1Deps,
  createCook: (cwd: string, stepId: string) => CookPort,
): Promise<boolean> {
  saveSession(config, session);
  return runRankWithChildFixLoop(sourceCheckout, config, session, rankDeps, createCook, {
    mode: "implement",
  });
}

async function phaseWidth1Fix(
  sourceCheckout: string,
  config: GrillConfig,
  session: SessionState,
  rankDeps: RankWidth1Deps,
  createCook: (cwd: string, stepId: string) => CookPort,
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
  const handle = handleWidth1CookOutcome(config, session, outcome, "fix");
  if (handle === "fix-on-child") {
    return runRankWithChildFixLoop(
      sourceCheckout,
      config,
      session,
      rankDeps,
      createCook,
      { mode: "fix-on-child" },
      outcome,
    );
  }
  return handle === "stop";
}

function chefAgentConfig(config: GrillConfig, session: SessionState): GrillConfig {
  if (session.parentWorktreePath) {
    return configWithCwd(config, session.parentWorktreePath);
  }
  return config;
}

async function phasePlan(
  config: GrillConfig,
  session: SessionState,
  ports: LoopPorts,
  hooks?: AgentRunHooks,
): Promise<boolean> {
  session.phase = "plan";
  session.iteration += 1;
  saveSession(config, session);

  const prompt = fill(chefPlanPrompt, promptVars(config, session));
  const result = await runWithTransportRetry(config, session, "chef plan", () =>
    ports.runChef(chefAgentConfig(config, session), prompt, hooks),
  );
  if (result.status === "exhausted") {
    escalateTransportExhaustion(config, session, "chef plan");
    return true;
  }
  log(config, session, "chef is writing the recipe");
  return false;
}

async function phaseReview(
  config: GrillConfig,
  session: SessionState,
  testResult: TestResult,
  ports: LoopPorts,
  hooks?: AgentRunHooks,
): Promise<string | null> {
  session.phase = "review";
  session.lastTestExitCode = testResult.exitCode;
  saveSession(config, session);

  log(config, session, "chef is tasting the plate");

  const prompt = fill(chefReviewPrompt, {
    ...promptVars(config, session),
    ...buildPlatingReviewVars(config, testResult),
    testOutput: redactTestOutput(config, testResult.combined),
  });

  const result = await runWithTransportRetry(config, session, "chef review", () =>
    ports.runChef(chefAgentConfig(config, session), prompt, hooks),
  );
  if (result.status === "exhausted") {
    escalateTransportExhaustion(config, session, "chef review");
    return null;
  }
  writeReview(config, session, result.value);
  return result.value;
}

type TestCycleOutcome = "slice-passed" | "stopped";

async function runTestCycle(
  harnessConfig: GrillConfig,
  parentPlatingConfig: GrillConfig,
  session: SessionState,
  _cook: CookPort,
  ports: LoopPorts,
  isShutdownRequested: () => boolean,
  hooks: AgentRunHooks | undefined,
  sourceCheckout: string,
  rankDeps: RankWidth1Deps,
  createChildCook: (cwd: string, stepId: string) => CookPort,
): Promise<TestCycleOutcome> {
  let accepted = false;
  while (!accepted) {
    if (isShutdownRequested()) return "stopped";

    session.phase = "test";
    saveSession(harnessConfig, session);
    log(harnessConfig, session, formatPlatingStartLog(platingCourseLabels(harnessConfig)));
    const platingResult = await runWithTransportRetry(
      harnessConfig,
      session,
      "plating",
      () => ports.runTests(parentPlatingConfig, hooks),
    );
    if (platingResult.status === "exhausted") {
      escalateTransportExhaustion(harnessConfig, session, "plating");
      return "stopped";
    }
    const testResult = platingResult.value;
    if (testResult.exitCode !== 0) {
      const failed = parseFailedCourseFromCombined(testResult.combined);
      if (failed) {
        log(
          harnessConfig,
          session,
          formatPlatingFailureLog(failed.index, failed.total, failed.command),
        );
      }
    }

    if (isShutdownRequested()) return "stopped";

    const reviewOutput = await phaseReview(harnessConfig, session, testResult, ports, hooks);

    if (isShutdownRequested()) return "stopped";
    if (reviewOutput === null) return "stopped";

    const verdict = parseVerdict(reviewOutput) ?? "FAIL";
    session.lastVerdict = verdict;
    saveSession(harnessConfig, session);

    if (verdict === "DONE") {
      completeCurrentPlanSlice(harnessConfig, session, { finalize: true });
      session.phase = "done";
      finalizeDishTerminalState(harnessConfig, session);
      log(harnessConfig, session, "service complete — kitchen closed");
      return "stopped";
    }

    if (verdict === "PASS" && testResult.exitCode === 0) {
      const waveStepIds = session.currentRankStepIds;
      if (waveStepIds && waveStepIds.length > 0) {
        session.sliceIndex = completePlanWaveSteps(harnessConfig, session, waveStepIds);
      } else {
        completeCurrentPlanSlice(harnessConfig, session);
        session.sliceIndex += 1;
      }
      accepted = true;
      session.fixAttempts = 0;
      clearWidth1RankStep(session);
      log(harnessConfig, session, "chef says: send it — next course");
      break;
    }

    if (session.fixAttempts >= harnessConfig.maxFixAttemptsPerSlice) {
      writeFixAttemptsExhaustedReview(harnessConfig, session);
      session.phase = "failed";
      finalizeDishTerminalState(harnessConfig, session);
      log(harnessConfig, session, "86'd this dish — kitchen stopped");
      return "stopped";
    }

    try {
      if (
        await phaseWidth1Fix(
          sourceCheckout,
          harnessConfig,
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
    finalizeDishTerminalState(harnessConfig, session);
    log(harnessConfig, session, "86'd this dish — kitchen stopped");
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

    if (session && !session.sourceCheckoutPath) {
      session.sourceCheckoutPath = resolve(sourceCheckout);
      saveSession(config, session);
    }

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
          currentRankId: session.currentRankId,
          currentRankStepIds: session.currentRankStepIds,
          childWorktreePaths: session.childWorktreePaths,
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
        } else if (session.phase === "recovery") {
          await scrubOrphanRankChildren(sourceCheckout, config, session, rankDeps);
          session.phase = "plan";
          session.fixAttempts = 0;
          saveSession(config, session);
          log(config, session, "resuming from recovery — chef replanning");
        } else if (loopEntry === "fix-on-child") {
          log(config, session, "resuming fix-on-child on active rank step");
        } else if (loopEntry === "continue-rank") {
          log(config, session, "resuming mid-rank wave without replanning");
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
      if (await phasePlan(config, session, ports, { logUsage: false })) {
        return 0;
      }
      const planPath = harnessRelativePath(config, session.sessionId, "PLAN.md");
      console.log(planPath);
      return 0;
    }

    let shutdownRequested = false;

    const parentPath = openDishParentWorktree(
      sourceCheckout,
      config,
      session,
      { ...rankDeps, isShutdownRequested: () => shutdownRequested },
    );
    const parentPlatingConfig = configWithCwd(config, parentPath);
    log(config, session, `parent worktree ready at ${parentPath}`);

    const agentHooks: AgentRunHooks = {
      onUsage: (role, usage) => {
        if (!usage) return;
        session.usage = accumulateSessionUsage(session.usage, role, usage);
        saveSession(config, session);
      },
    };

    const rankDepsWithShutdown: RankWidth1Deps = {
      ...rankDeps,
      isShutdownRequested: () => shutdownRequested,
      mergeAudit:
        rankDeps.mergeAudit ??
        createChefMergeAuditPorts(
          config,
          chefAgentConfig(config, session),
          session,
          ports.runChef,
          agentHooks,
        ),
    };

    const cook = ports.createCook({
      config: parentPlatingConfig,
      existingAgentId: session.executorAgentId,
      onAgentIdChange: (agentId) => {
        session.executorAgentId = agentId;
        saveSession(config, session);
      },
      hooks: agentHooks,
    });

    const activeChildCooks = new Set<CookPort>();

    const createChildCook = (cwd: string, stepId: string): CookPort => {
      const childCook = ports.createCook({
        config: configWithCwd(parentPlatingConfig, cwd),
        existingAgentId: resolveExecutorAgentId(session, stepId, config.persistExecutorSession),
        onAgentIdChange: (agentId) => {
          recordExecutorAgentId(session, stepId, agentId);
          saveSession(config, session);
        },
        hooks: agentHooks,
      });
      const wrapper: CookPort = {
        agentId: childCook.agentId,
        async send(prompt: string) {
          return await childCook.send(prompt);
        },
        async cancelActiveRun() {
          return childCook.cancelActiveRun();
        },
        async close() {
          await childCook.close();
          activeChildCooks.delete(wrapper);
        },
      };
      activeChildCooks.add(wrapper);
      return wrapper;
    };

    const removeSignalHandlers = ports.installSignalHandlers({
      onForceExit: () => {
        harnessLock.release();
        process.exit(SIGNAL_EXIT_CODE);
      },
      onGracefulShutdown: async () => {
        if (shutdownRequested) return;
        shutdownRequested = true;
        log(config, session, "shutdown requested — cancelling active cook runs");
        const cancellable = [...activeChildCooks, cook];
        await Promise.all(cancellable.map((port) => port.cancelActiveRun()));
        const orphans = listOrphanChildStepIds(session);
        if (orphans.length > 0) {
          await removeOrphanRankChildren(sourceCheckout, config, session, orphans, rankDepsWithShutdown);
        }
        saveSession(config, session);
      },
    });

    try {
      while (session.iteration < config.maxIterations && session.phase !== "done" && session.phase !== "failed") {
        const earlyExit = shutdownExitIfRequested(shutdownRequested);
        if (earlyExit !== null) return earlyExit;

        if (session.phase === "recovery") {
          await scrubOrphanRankChildren(sourceCheckout, config, session, rankDepsWithShutdown);
          session.phase = "plan";
          session.fixAttempts = 0;
          loopEntry = "new-slice";
          saveSession(config, session);
          log(config, session, "recovery — chef replanning with prior notes");
        }

        if (loopEntry === "new-slice") {
          if (await phasePlan(config, session, ports, agentHooks)) {
            return shutdownExitIfRequested(shutdownRequested) ?? 0;
          }
          const afterPlan = shutdownExitIfRequested(shutdownRequested);
          if (afterPlan !== null) return afterPlan;

          try {
            if (
              await phaseParallelImplement(
                sourceCheckout,
                config,
                session,
                rankDepsWithShutdown,
                createChildCook,
              )
            ) {
              return shutdownExitIfRequested(shutdownRequested) ?? 0;
            }
          } catch (err) {
            if (shutdownRequested) return SIGNAL_EXIT_CODE;
            throw err;
          }
        } else if (loopEntry === "fix-on-child") {
          try {
            if (
              await runRankWithChildFixLoop(
                sourceCheckout,
                config,
                session,
                rankDepsWithShutdown,
                createChildCook,
                { mode: "fix-on-child" },
              )
            ) {
              return shutdownExitIfRequested(shutdownRequested) ?? 0;
            }
          } catch (err) {
            if (shutdownRequested) return SIGNAL_EXIT_CODE;
            throw err;
          }
        } else if (loopEntry === "continue-rank") {
          try {
            if (
              await runRankWithChildFixLoop(
                sourceCheckout,
                config,
                session,
                rankDepsWithShutdown,
                createChildCook,
                { mode: "continue-rank" },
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
          config,
          parentPlatingConfig,
          session,
          cook,
          ports,
          () => shutdownRequested,
          agentHooks,
          sourceCheckout,
          rankDepsWithShutdown,
          createChildCook,
        );
        const afterTest = shutdownExitIfRequested(shutdownRequested);
        if (afterTest !== null) return afterTest;

        if (outcome === "stopped") {
          return 0;
        }

        loopEntry = "new-slice";
      }

      if (
        session.iteration >= config.maxIterations &&
        session.phase !== "done" &&
        session.phase !== "recovery"
      ) {
        session.phase = "failed";
        finalizeDishTerminalState(config, session);
        log(config, session, "86'd this dish — kitchen stopped");
      }
    } finally {
      removeSignalHandlers();
      await Promise.all([...activeChildCooks].map((childToClose) => childToClose.close()));
      await cook.close();
    }
  } finally {
    harnessLock.release();
  }

  return 0;
}
