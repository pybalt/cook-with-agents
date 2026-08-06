import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { GrillConfig, GrillRunOptions, SessionState, TestResult } from "../types/types.js";
import { createAgentProvider } from "../agents/create-agent-provider.js";
import { classifyFailure } from "../agents/failure-taxonomy.js";
import type { AgentRunHooks } from "../agents/hooks.js";
import { withEventContext } from "../agents/hooks.js";
import {
  buildReviewAcceptCommand,
  clearAcceptSignal,
  consumeReviewAcceptSignal,
} from "../kitchen/accept-signal.js";
import { appendDishEvent, dishEventSink } from "../kitchen/events.js";
import type { CookPort, CreateCookParams, LoopPorts } from "./loop-ports.js";
import { adaptCookSessionPort } from "./cook-port-adapter.js";
import {
  chefPlanPrompt,
  chefReviewPrompt,
  cookFixPrompt,
  cookMergeAuditFixPrompt,
  buildCurrentStepRepairDirective,
  buildImplementPromptForStep,
  buildPlatingPipelineVars,
  buildPlatingReviewVars,
  buildReviewFixPromptVars,
  fill,
} from "../prompts/prompts.js";
import { validateCurrentStepAgainstWave, computeCurrentStepScopeHash } from "../dag/index.js";
import { createProcessGitRunner, runGitBestEffort } from "../kitchen/worktrees/index.js";
import {
  appendRecoveryNotes,
  clearExecutorAgentIds,
  completeAllPlanSteps,
  harnessArtifactPath,
  initSession,
  loadSession,
  log,
  parseVerdict,
  planAllStepsDone,
  pruneSessions,
  readPlanMarkdown,
  readReviewBody,
  selectMergeAuditNotesForStep,
  sessionHasAcceptedRankWork,
  recordExecutorAgentId,
  forgetExecutorAgentId,
  recordParentExecutorAgentId,
  forgetParentExecutorAgentId,
  resolveParentExecutorAgentId,
  resolveExecutorAgentId,
  saveSession,
  setSessionRecovery,
  clearSessionRecovery,
  setCurrentRankStep,
  setCurrentRankStepIds,
  clearPlatingCheckpoint,
  invalidatePlatingCheckpoint,
  completeCurrentPlanSlice,
  completePlanWaveSteps,
  writeReview,
  setCurrentSessionId,
} from "../kitchen/state.js";
import { captureImmutableRunGates, applyImmutableRunGates } from "../config/config.js";
import { redactSecrets } from "../kitchen/secrets.js";
import { acquireHarnessLock, HEARTBEAT_INTERVAL_MS, LockLostError, STALE_HEARTBEAT_MS } from "../kitchen/lock.js";
import { startKeepAwakeForCommand } from "../os/keep-awake-lifecycle.js";
import { finalizeDishTerminalState } from "../kitchen/service-summary.js";
import { parseRunTestsChildOutput } from "../plating/run-tests-parse.js";
import {
  formatPlatingFailureLog,
  formatPlatingStartLog,
  parseFailedCourseFromCombined,
  runTestPipeline,
} from "../plating/run-tests-pipeline.js";
import { runCoursePipeline } from "../plating/course-pipeline.js";
import { buildCourseFromSpec, platingCourseLabels } from "../plating/course-registry.js";
import {
  computePlatingFingerprint,
  courseIdsFromPlatingSpecs,
  createPlatingCheckpoint,
  readParentHeadSha,
  recordPlatingCourseCompleted,
  validatePlatingCheckpointForResume,
} from "../plating/plating-checkpoint.js";
import {
  formatResumeFailureMessage,
  resolveResumeAction,
  type LoopEntry,
} from "./resume-action.js";
import { escalateTransportExhaustion, runWithTransportRetry } from "./transport-retry.js";
import { runAgentPhaseCall } from "./agent-phase.js";
import { failDishOnProviderFatal, failDishOnUnrecoverableRankError } from "./fail-dish.js";
import { createChefMergeAuditPorts } from "./merge-audit.js";
import { installSignalHandlers } from "./signal-shutdown.js";
import {
  buildDishTransportResumeBrief,
  wrapPromptWithTransportResume,
} from "../kitchen/transport-resume.js";
import { accumulateSessionUsage } from "../types/usage.js";
import {
  clearWidth1RankStep,
  configWithCwd,
  openDishParentWorktree,
  type RankWidth1Deps,
} from "./rank-width1.js";
import {
  handleParentReviewFixOutcome,
  runParentReviewFix,
} from "./parent-fix.js";
import {
  listOrphanChildStepIds,
  removeOrphanRankChildren,
  runParallelContinueRank,
  runParallelFixRank,
  runParallelImplementRank,
  rollbackParentToPreWaveSha,
  runParentAuditForWave,
  scrubOrphanRankChildren,
  selectParallelReadyWave,
  teardownRankChildren,
  type ParallelCookOutcome,
} from "./rank-parallel.js";
import { handleWidth1CookOutcome, escalateMergeAuditFixAttempts } from "./width1-cook-outcome.js";

const SIGNAL_EXIT_CODE = 130;
const PLATING_CHECKPOINT_OUTPUT_LIMIT = 20_000;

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

class PlatingTasterTransportExhausted extends Error {
  readonly courseIndex: number;

  constructor(courseIndex: number) {
    super(`plating taster transport exhausted at course ${courseIndex}`);
    this.name = "PlatingTasterTransportExhausted";
    this.courseIndex = courseIndex;
  }
}

type PlatingRunOutcome =
  | { status: "ok"; value: TestResult }
  | { status: "transport-exhausted"; courseIndex: number }
  | { status: "provider-fatal" };

async function runPlatingWithCheckpoint(
  harnessConfig: GrillConfig,
  parentPlatingConfig: GrillConfig,
  session: SessionState,
  parentPath: string,
  ports: LoopPorts,
  hooks: AgentRunHooks | undefined,
  onHeartbeat?: () => void,
): Promise<PlatingRunOutcome> {
  const courseIds = courseIdsFromPlatingSpecs(parentPlatingConfig.platingCourses);
  const fingerprint = computePlatingFingerprint({
    courseIds,
    parentHeadSha: readParentHeadSha(parentPath),
    parentPath,
    sliceIndex: session.sliceIndex,
    currentRankId: session.currentRankId,
    currentRankStepIds: session.currentRankStepIds,
  });

  const startIndex = validatePlatingCheckpointForResume(session.platingCheckpoint, fingerprint);
  const completedSnapshot =
    startIndex > 0 && session.platingCheckpoint ? [...session.platingCheckpoint.completed] : [];

  if (session.platingCheckpoint && session.platingCheckpoint.fingerprint !== fingerprint) {
    invalidatePlatingCheckpoint(session);
    saveSession(harnessConfig, session);
  }

  if (!session.platingCheckpoint) {
    session.platingCheckpoint = createPlatingCheckpoint(fingerprint);
    saveSession(harnessConfig, session);
  }

  const provider = createAgentProvider(parentPlatingConfig);
  const baseRunTaster = (prompt: string) => provider.runTaster(prompt, hooks);
  const courses = parentPlatingConfig.platingCourses.map((spec, index) => {
    if (spec.kind !== "taster") {
      return buildCourseFromSpec(spec, {
        runCommand: async (testCommand) => {
          const singleCourseConfig: GrillConfig = {
            ...parentPlatingConfig,
            testCommand,
            testCommands: [testCommand],
            platingCourses: [{ kind: "command", command: testCommand }],
          };
          return ports.runTests(singleCourseConfig, hooks);
        },
      });
    }
    return buildCourseFromSpec(spec, {
      runTaster: async (prompt) => {
        const result = await runWithTransportRetry(
          harnessConfig,
          session,
          `plating course ${index + 1}`,
          (ctx) => {
            const resumed =
              ctx.attempt > 1
                ? wrapPromptWithTransportResume(
                    prompt,
                    buildDishTransportResumeBrief(harnessConfig, session.sessionId, {
                      role: "taster",
                    }),
                  )
                : prompt;
            return baseRunTaster(resumed);
          },
        );
        if (result.status === "exhausted") {
          throw new PlatingTasterTransportExhausted(index);
        }
        return result.value;
      },
    });
  });

  try {
    const testResult = await runCoursePipeline(
      courses,
      { cwd: parentPlatingConfig.cwd },
      {
        startIndex,
        completedSnapshot,
        onCourseCompleted: (entry) => {
          onHeartbeat?.();
          session.platingCheckpoint = recordPlatingCourseCompleted(
            session.platingCheckpoint!,
            entry.index,
            entry.courseId,
            entry.exitCode,
            entry.output.length > PLATING_CHECKPOINT_OUTPUT_LIMIT
              ? `${entry.output.slice(0, PLATING_CHECKPOINT_OUTPUT_LIMIT)}… (truncated)`
              : entry.output,
          );
          saveSession(harnessConfig, session);
        },
      },
    );
    return { status: "ok", value: testResult };
  } catch (err) {
    if (err instanceof PlatingTasterTransportExhausted) {
      return { status: "transport-exhausted", courseIndex: err.courseIndex };
    }
    if (classifyFailure(err) === "provider-fatal") {
      failDishOnProviderFatal(harnessConfig, session, "plating taster", err);
      return { status: "provider-fatal" };
    }
    throw err;
  }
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
const MAX_CURRENT_STEP_REPAIR_ATTEMPTS = 3;

function isParentWorktreeClean(parentPath: string): boolean {
  const git = createProcessGitRunner();
  const status = runGitBestEffort(git, parentPath, ["status", "--porcelain"]);
  return status.exitCode === 0 && status.stdout.trim() === "";
}

function canAcceptDoneVerdict(
  config: GrillConfig,
  session: SessionState,
  testResult: TestResult,
  verdict: string,
): boolean {
  if (verdict !== "DONE") {
    return false;
  }
  if (testResult.exitCode !== 0) {
    return false;
  }
  if (!sessionHasAcceptedRankWork(session)) {
    return false;
  }
  const parentPath = session.parentWorktreePath;
  if (parentPath && !isParentWorktreeClean(parentPath)) {
    return false;
  }
  return true;
}

function iterationBudgetBlocksNewWork(
  session: SessionState,
  config: GrillConfig,
  loopEntry: LoopEntry,
): boolean {
  if (session.iteration < config.maxIterations) {
    return false;
  }
  if (session.phase === "recovery") {
    return false;
  }
  if (loopEntry !== "new-slice") {
    return false;
  }
  return true;
}

function clearScopeHashForReplan(session: SessionState): void {
  if (session.currentStepScopeHash !== undefined) {
    delete session.currentStepScopeHash;
  }
}

type CurrentStepContractCheck =
  | { ok: true; hash: string; waveStepIds: string[] }
  | { ok: false; reason: string; waveStepIds: string[] };

function checkPlanCurrentStepContract(
  config: GrillConfig,
  session: SessionState,
): CurrentStepContractCheck {
  let planMarkdown: string;
  let waveStepIds: string[];
  try {
    planMarkdown = readPlanMarkdown(config, session);
    const wave = selectParallelReadyWave(planMarkdown, config.maxParallelSteps);
    waveStepIds = wave.map((step) => step.id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      reason: `unable to parse plan or select wave: ${message}`,
      waveStepIds: [],
    };
  }

  if (waveStepIds.length === 0) {
    if (planAllStepsDone(planMarkdown) && !sessionHasAcceptedRankWork(session)) {
      return {
        ok: false,
        reason: "Plan is fully checked but no rank work was executed — replan required",
        waveStepIds,
      };
    }
    return { ok: true, hash: "", waveStepIds };
  }

  const validation = validateCurrentStepAgainstWave(planMarkdown, waveStepIds);
  if (!validation.ok) {
    return { ok: false, reason: validation.reason, waveStepIds };
  }

  const hash = computeCurrentStepScopeHash(planMarkdown, waveStepIds);
  if (session.currentStepScopeHash && session.currentStepScopeHash !== hash) {
    return {
      ok: false,
      reason: "Current Step scope hash drift — bodies changed since last validated wave",
      waveStepIds,
    };
  }

  return { ok: true, hash, waveStepIds };
}

function isCookReadyPlan(
  config: GrillConfig,
  session: SessionState,
): Extract<CurrentStepContractCheck, { ok: true }> | null {
  const check = checkPlanCurrentStepContract(config, session);
  if (!check.ok || check.waveStepIds.length === 0) {
    return null;
  }
  return check;
}

function isFullyCookedAcceptedPlan(config: GrillConfig, session: SessionState): boolean {
  try {
    const planMarkdown = readPlanMarkdown(config, session);
    return planAllStepsDone(planMarkdown) && sessionHasAcceptedRankWork(session);
  } catch {
    return false;
  }
}

function acceptCookReadyPlan(
  config: GrillConfig,
  session: SessionState,
  reason: string,
): boolean {
  const check = isCookReadyPlan(config, session);
  if (!check) {
    return false;
  }
  clearSessionRecovery(session);
  persistCurrentStepScopeHash(session, check.hash);
  saveSession(config, session);
  log(config, session, reason);
  return true;
}

function persistCurrentStepScopeHash(session: SessionState, hash: string): void {
  if (hash) {
    session.currentStepScopeHash = hash;
  } else {
    delete session.currentStepScopeHash;
  }
}

function stopForPlanContractDrift(
  config: GrillConfig,
  session: SessionState,
  reason: string,
): boolean {
  appendRecoveryNotes(session, `Plan contract drift: ${reason}`);
  clearScopeHashForReplan(session);
  setSessionRecovery(session, {
    intent: "replan",
    cause: "operational",
    attempts: 0,
    madeProgress: false,
  });
  session.phase = "recovery";
  saveSession(config, session);
  log(config, session, `plan contract drift — ${reason}`);
  return true;
}

function gatePlanCurrentStepContract(config: GrillConfig, session: SessionState): boolean {
  const check = checkPlanCurrentStepContract(config, session);
  if (!check.ok) {
    return stopForPlanContractDrift(config, session, check.reason);
  }
  persistCurrentStepScopeHash(session, check.hash);
  saveSession(config, session);
  return false;
}

async function phasePlanWithRepairDirective(
  config: GrillConfig,
  session: SessionState,
  ports: LoopPorts,
  repairReason: string,
  waveStepIds: readonly string[],
  hooks?: AgentRunHooks,
): Promise<boolean> {
  session.phase = "plan";
  session.iteration += 1;
  saveSession(config, session);

  const prompt = fill(chefPlanPrompt, {
    ...promptVars(config, session),
    currentStepRepairDirective: buildCurrentStepRepairDirective(repairReason, waveStepIds),
  });
  try {
    const result = await runAgentPhaseCall(
      config,
      session,
      "chef plan",
      (ctx) => {
        const resumed =
          ctx.attempt > 1
            ? wrapPromptWithTransportResume(
                prompt,
                buildDishTransportResumeBrief(config, session.sessionId, { role: "chef" }),
              )
            : prompt;
        return ports.runChef(chefAgentConfig(config, session), resumed, hooks);
      },
      {
        recoverWith: () => {
          const check = isCookReadyPlan(config, session);
          if (!check) {
            return undefined;
          }
          persistCurrentStepScopeHash(session, check.hash);
          return "__accepted_cook_ready_plan__";
        },
      },
    );
    if (result.status === "transport-exhausted") {
      escalateTransportExhaustion(config, session, "chef plan", "replan");
      return true;
    }
    if (result.status === "invalid-output") {
      appendRecoveryNotes(session, `Chef plan invalid output: ${result.output}`);
      if (session.recovery === undefined) {
        setSessionRecovery(session, {
          intent: "replan",
          cause: "invalid-agent-output",
          attempts: 0,
          madeProgress: false,
        });
      }
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, "recovery after invalid chef plan output");
      return true;
    }
    log(config, session, "chef is repairing the Current Step contract");
    return false;
  } catch (err) {
    if (classifyFailure(err) === "provider-fatal") {
      failDishOnProviderFatal(config, session, "chef plan", err);
      return true;
    }
    throw err;
  }
}

async function ensureCurrentStepContractBeforeCook(
  config: GrillConfig,
  session: SessionState,
  ports: LoopPorts,
  hooks?: AgentRunHooks,
): Promise<boolean> {
  for (;;) {
    const check = checkPlanCurrentStepContract(config, session);
    if (check.ok) {
      persistCurrentStepScopeHash(session, check.hash);
      saveSession(config, session);
      return false;
    }

    const attempts = session.recovery?.attempts ?? 0;
    if (attempts >= MAX_CURRENT_STEP_REPAIR_ATTEMPTS) {
      appendRecoveryNotes(
        session,
        `Current Step contract repair exhausted after ${MAX_CURRENT_STEP_REPAIR_ATTEMPTS} attempts: ${check.reason}`,
      );
      session.phase = "failed";
      finalizeDishTerminalState(config, session);
      saveSession(config, session);
      log(config, session, "86'd this dish — Current Step contract repair exhausted");
      return true;
    }

    setSessionRecovery(session, {
      intent: "replan",
      cause: "operational",
      attempts: attempts + 1,
      madeProgress: false,
    });
    appendRecoveryNotes(session, `Plan contract drift: ${check.reason}`);
    saveSession(config, session);

    if (
      await phasePlanWithRepairDirective(
        config,
        session,
        ports,
        check.reason,
        check.waveStepIds,
        hooks,
      )
    ) {
      return true;
    }
  }
}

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
    specPath: harnessArtifactPath(config, id, "SPEC.md"),
    planPath: harnessArtifactPath(config, id, "PLAN.md"),
    reviewPath: harnessArtifactPath(config, id, "REVIEW.md"),
    currentStepRepairDirective: "",
    ...buildPlatingPipelineVars(config),
  };
}

function buildMergeAuditFixPrompt(
  config: GrillConfig,
  session: SessionState,
  stepId: string | undefined = session.currentRankId,
): string {
  return fill(cookMergeAuditFixPrompt, {
    ...promptVars(config, session),
    mergeAuditNotes:
      selectMergeAuditNotesForStep(session, stepId) ?? "(no merge audit notes)",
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
  if (gatePlanCurrentStepContract(config, session)) {
    return true;
  }

  let mergeAuditFixAttempts = session.mergeAuditFixAttempts ?? 0;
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
              ? (stepId) => buildMergeAuditFixPrompt(config, session, stepId)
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
    session.mergeAuditFixAttempts = mergeAuditFixAttempts;
    session.fixAttempts += 1;
    saveSession(config, session);

    if (mergeAuditFixAttempts > config.maxFixAttemptsPerSlice) {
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
  return runRankWithChildFixLoop(sourceCheckout, config, session, rankDeps, createCook, {
    mode: "implement",
  });
}

async function phaseReviewFix(
  config: GrillConfig,
  session: SessionState,
  parentCook: CookPort,
  testResult: TestResult,
  deps: { isShutdownRequested?: () => boolean },
  options: { skipFixAttemptIncrement?: boolean } = {},
): Promise<boolean> {
  session.phase = "fix";
  if (!options.skipFixAttemptIncrement) {
    session.fixAttempts += 1;
  }
  saveSession(config, session);

  log(config, session, "sent back to the line — cook is fixing the plate");

  const prompt = fill(cookFixPrompt, {
    ...promptVars(config, session),
    ...buildPlatingReviewVars(config, testResult),
    ...buildReviewFixPromptVars(config, session),
    testOutput: redactTestOutput(config, testResult.combined),
  });

  const outcome = await runParentReviewFix(config, session, parentCook, prompt, deps);
  return handleParentReviewFixOutcome(config, session, outcome) === "stop";
}

async function phaseParentAuditRetry(
  config: GrillConfig,
  session: SessionState,
  rankDeps: RankWidth1Deps,
  parentCook: CookPort,
  isShutdownRequested: () => boolean,
): Promise<"test-cycle" | "continue-rank" | "stopped"> {
  const waveStepIds =
    session.currentRankStepIds ?? (session.currentRankId ? [session.currentRankId] : []);
  if (waveStepIds.length === 0) {
    appendRecoveryNotes(
      session,
      "Parent audit retry requested with no active rank wave; chef replan required",
    );
    setSessionRecovery(session, {
      intent: "replan",
      cause: "operational",
      attempts: 0,
      madeProgress: false,
    });
    session.phase = "recovery";
    saveSession(config, session);
    return "stopped";
  }

  let parentHeadBeforeLastFix: string | undefined;
  const sourceCheckout = session.sourceCheckoutPath ?? config.cwd;

  for (;;) {
    if (isShutdownRequested()) return "stopped";

    const outcome = await runParentAuditForWave(config, session, waveStepIds, rankDeps);

    if (outcome.type === "merged") {
      if (
        parentHeadBeforeLastFix !== undefined &&
        session.parentWorktreePath &&
        readParentHeadSha(session.parentWorktreePath) === parentHeadBeforeLastFix
      ) {
        appendRecoveryNotes(
          session,
          "Parent merge audit PASS after FIX but parent HEAD unchanged — replan required",
        );
        setSessionRecovery(session, {
          intent: "replan",
          cause: "operational",
          stepId: waveStepIds[0],
          attempts: 0,
          madeProgress: true,
        });
        session.phase = "recovery";
        saveSession(config, session);
        log(config, session, "parent merge audit PASS rejected — no fix landed on parent");
        return "stopped";
      }
      const merged = new Set(session.mergedRankStepIds ?? []);
      const mergedStepIds = waveStepIds.filter((stepId) => merged.has(stepId));
      const unmergedStepIds = waveStepIds.filter((stepId) => !merged.has(stepId));
      delete session.parentAuditFixAttempts;
      clearSessionRecovery(session);

      if (unmergedStepIds.length > 0) {
        setCurrentRankStepIds(session, waveStepIds);
        setCurrentRankStep(session, unmergedStepIds[0]);
        session.phase = "rank";
        saveSession(config, session);
        log(
          config,
          session,
          `parent merge audit passed with unmerged siblings [${unmergedStepIds.join(", ")}] — continuing rank`,
        );
        return "continue-rank";
      }

      const completedStepIds = mergedStepIds.length > 0 ? mergedStepIds : [...waveStepIds];
      setCurrentRankStepIds(session, completedStepIds);
      setCurrentRankStep(session, completedStepIds[0]);
      delete session.preWaveParentSha;
      saveSession(config, session);
      log(config, session, "parent merge audit passed — proceeding to plating");
      return "test-cycle";
    }

    if (outcome.type === "audit-rollback") {
      if (!session.preWaveParentSha) {
        appendRecoveryNotes(
          session,
          `Merge audit ROLLBACK_RANK on parent for wave [${waveStepIds.join(", ")}] without pre-wave SHA — chef replan required`,
        );
        setSessionRecovery(session, {
          intent: "replan",
          cause: "operational",
          stepId: outcome.stepId,
          attempts: 0,
          madeProgress: true,
        });
        session.phase = "recovery";
        saveSession(config, session);
        log(config, session, "parent merge audit rollback missing pre-wave SHA — escalating to replan");
        return "stopped";
      }
      await rollbackParentToPreWaveSha(
        sourceCheckout,
        config,
        session,
        waveStepIds,
        outcome.stepId,
        rankDeps,
      );
      setSessionRecovery(session, {
        intent: "replan",
        cause: "operational",
        stepId: outcome.stepId,
        attempts: 0,
        madeProgress: true,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, "parent merge audit rollback — parent reset to pre-wave SHA");
      return "stopped";
    }

    if (outcome.type === "audit-transport-exhausted" || outcome.type === "audit-invalid-output") {
      setSessionRecovery(session, {
        intent: "retry-parent-audit",
        cause: outcome.type === "audit-transport-exhausted" ? "transport" : "invalid-agent-output",
        stepId: outcome.stepId,
        attempts: session.recovery?.attempts ?? 0,
        madeProgress: false,
      });
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, `parent merge audit ${outcome.type} — recovery`);
      return "stopped";
    }

    if (outcome.type === "audit-fix" && outcome.scope === "parent") {
      const attempts = (session.parentAuditFixAttempts ?? 0) + 1;
      session.parentAuditFixAttempts = attempts;
      session.fixAttempts += 1;
      saveSession(config, session);

      if (attempts > config.maxFixAttemptsPerSlice) {
        appendRecoveryNotes(
          session,
          `Parent merge audit fix attempts exhausted for wave [${waveStepIds.join(", ")}]; chef replan required`,
        );
        setSessionRecovery(session, {
          intent: "replan",
          cause: "operational",
          stepId: outcome.stepId,
          attempts: 0,
          madeProgress: true,
        });
        session.phase = "recovery";
        saveSession(config, session);
        log(config, session, "parent merge audit fix cap reached — recovery");
        return "stopped";
      }

      session.phase = "fix";
      saveSession(config, session);
      if (session.parentWorktreePath) {
        parentHeadBeforeLastFix = readParentHeadSha(session.parentWorktreePath);
      }
      const fixOutcome = await runParentReviewFix(
        config,
        session,
        parentCook,
        buildMergeAuditFixPrompt(config, session, outcome.stepId),
        { isShutdownRequested },
      );
      if (handleParentReviewFixOutcome(config, session, fixOutcome) === "stop") {
        return "stopped";
      }
      continue;
    }

    appendRecoveryNotes(
      session,
      `Parent audit retry saw unexpected outcome "${outcome.type}"; chef replan required`,
    );
    setSessionRecovery(session, {
      intent: "replan",
      cause: "operational",
      attempts: 0,
      madeProgress: true,
    });
    session.phase = "recovery";
    saveSession(config, session);
    return "stopped";
  }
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

  const forcingReplan = session.recovery?.intent === "replan";
  if (!forcingReplan && isFullyCookedAcceptedPlan(config, session)) {
    clearSessionRecovery(session);
    delete session.currentStepScopeHash;
    saveSession(config, session);
    log(config, session, "chef plan already complete — skipping replan");
    return false;
  }
  if (!forcingReplan && acceptCookReadyPlan(config, session, "chef plan already cook-ready — skipping replan")) {
    return false;
  }

  const prompt = fill(chefPlanPrompt, promptVars(config, session));
  const acceptedExistingPlan = "__accepted_cook_ready_plan__";
  try {
    const result = await runAgentPhaseCall(
      config,
      session,
      "chef plan",
      (ctx) => {
        if (ctx.attempt > 1 && isFullyCookedAcceptedPlan(config, session)) {
          clearSessionRecovery(session);
          delete session.currentStepScopeHash;
          saveSession(config, session);
          return Promise.resolve(acceptedExistingPlan);
        }
        const resumed =
          ctx.attempt > 1
            ? wrapPromptWithTransportResume(
                prompt,
                buildDishTransportResumeBrief(config, session.sessionId, { role: "chef" }),
              )
            : prompt;
        return ports.runChef(chefAgentConfig(config, session), resumed, hooks);
      },
      {
        recoverWith: () => {
          if (isFullyCookedAcceptedPlan(config, session)) {
            clearSessionRecovery(session);
            delete session.currentStepScopeHash;
            saveSession(config, session);
            return acceptedExistingPlan;
          }
          const check = isCookReadyPlan(config, session);
          if (!check) {
            return undefined;
          }
          persistCurrentStepScopeHash(session, check.hash);
          clearSessionRecovery(session);
          saveSession(config, session);
          return acceptedExistingPlan;
        },
      },
    );
    if (result.status === "transport-exhausted") {
      escalateTransportExhaustion(config, session, "chef plan", "replan");
      return true;
    }
    if (result.status === "invalid-output") {
      appendRecoveryNotes(session, `Chef plan invalid output: ${result.output}`);
      if (session.recovery === undefined) {
        setSessionRecovery(session, {
          intent: "replan",
          cause: "invalid-agent-output",
          attempts: 0,
          madeProgress: false,
        });
      }
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, "recovery after invalid chef plan output");
      return true;
    }
    clearSessionRecovery(session);
    saveSession(config, session);
    if (result.value === acceptedExistingPlan) {
      if (isFullyCookedAcceptedPlan(config, session)) {
        log(config, session, "chef plan complete after transport stall — continuing to plating");
      } else {
        log(config, session, "chef plan cook-ready after transport stall — continuing to cook");
      }
    } else {
      log(config, session, "chef is writing the recipe");
    }
    return false;
  } catch (err) {
    if (classifyFailure(err) === "provider-fatal") {
      failDishOnProviderFatal(config, session, "chef plan", err);
      return true;
    }
    throw err;
  }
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

  if (testResult.exitCode === 0 && isFullyCookedAcceptedPlan(config, session)) {
    const output = "## Chef review (auto)\n\nPlating passed.\n\nVERDICT: DONE";
    writeReview(config, session, output);
    log(config, session, "chef review skipped — plating passed, plan complete (DONE)");
    return output;
  }

  clearAcceptSignal(config, session.sessionId);
  const sourceCheckout = session.sourceCheckoutPath ?? config.cwd;
  const prompt = fill(chefReviewPrompt, {
    ...promptVars(config, session),
    ...buildPlatingReviewVars(config, testResult),
    testOutput: redactTestOutput(config, testResult.combined),
    acceptCommandPass: buildReviewAcceptCommand({
      sourceCheckout,
      dishId: session.sessionId,
      verdict: "PASS",
    }),
    acceptCommandFail: buildReviewAcceptCommand({
      sourceCheckout,
      dishId: session.sessionId,
      verdict: "FAIL",
    }),
    acceptCommandDone: buildReviewAcceptCommand({
      sourceCheckout,
      dishId: session.sessionId,
      verdict: "DONE",
    }),
  });

  try {
    const autoReviewVerdict = testResult.exitCode === 0 ? "PASS" : "FAIL";
    const result = await runAgentPhaseCall(config, session, "chef review", (ctx) => {
      const resumed =
        ctx.attempt > 1
          ? wrapPromptWithTransportResume(
              prompt,
              buildDishTransportResumeBrief(config, session.sessionId, { role: "chef" }),
            )
          : prompt;
      return ports.runChef(chefAgentConfig(config, session), resumed, hooks);
    }, {
      recoverWith: () => {
        log(
          config,
          session,
          `chef review transport stall — auto VERDICT: ${autoReviewVerdict} from plating gate`,
        );
        return `## Chef review (auto)\n\nTransport stalled; accepting verdict from plating gate.\n\nVERDICT: ${autoReviewVerdict}`;
      },
    });

    if (result.status === "ok") {
      clearAcceptSignal(config, session.sessionId);
      writeReview(config, session, result.value);
      return result.value;
    }

    const accepted = consumeReviewAcceptSignal(config, session.sessionId);
    if (accepted) {
      if (testResult.exitCode !== 0 && accepted.verdict !== "FAIL") {
        log(
          config,
          session,
          `chef review — accept signal ${accepted.verdict} rejected (plating failed)`,
        );
      } else {
        const prior =
          result.status === "invalid-output"
            ? result.output
            : "(chef reply missing or truncated)";
        const output = [
          prior,
          "",
          "## Accept signal",
          `cook accept review --verdict ${accepted.verdict}`,
          `VERDICT: ${accepted.verdict}`,
        ].join("\n");
        writeReview(config, session, output);
        log(config, session, `chef review — accept signal ${accepted.verdict}`);
        return output;
      }
    }

    if (result.status === "transport-exhausted") {
      const output = "## Chef review (auto)\n\nTransport exhausted; accepting plating gate.\n\nVERDICT: FAIL";
      writeReview(config, session, output);
      log(config, session, "chef review transport exhausted — auto VERDICT: FAIL");
      return output;
    }
    if (result.status === "invalid-output") {
      appendRecoveryNotes(session, `Chef review invalid output: ${result.output}`);
      if (session.recovery === undefined) {
        setSessionRecovery(session, {
          intent: "retry-plating",
          cause: "invalid-agent-output",
          attempts: 0,
          madeProgress: false,
        });
      }
      session.phase = "recovery";
      saveSession(config, session);
      log(config, session, "recovery after invalid chef review output");
      return null;
    }
    return null;
  } catch (err) {
    if (classifyFailure(err) === "provider-fatal") {
      failDishOnProviderFatal(config, session, "chef review", err);
      return null;
    }
    throw err;
  }
}

type TestCycleOutcome = "slice-passed" | "stopped";

async function runTestCycle(
  harnessConfig: GrillConfig,
  parentPlatingConfig: GrillConfig,
  session: SessionState,
  parentCook: CookPort,
  ports: LoopPorts,
  isShutdownRequested: () => boolean,
  hooks: AgentRunHooks | undefined,
  sourceCheckout: string,
  rankDeps: RankWidth1Deps,
  onHeartbeat?: () => void,
  platingLock?: { begin: () => void; end: () => void },
): Promise<TestCycleOutcome> {
  let accepted = false;
  while (!accepted) {
    if (isShutdownRequested()) return "stopped";

    session.phase = "test";
    saveSession(harnessConfig, session);
    onHeartbeat?.();
    log(harnessConfig, session, formatPlatingStartLog(platingCourseLabels(harnessConfig)));
    let platingOutcome: PlatingRunOutcome;
    try {
      platingLock?.begin();
      platingOutcome = await runPlatingWithCheckpoint(
        harnessConfig,
        parentPlatingConfig,
        session,
        parentPlatingConfig.cwd,
        ports,
        hooks,
        onHeartbeat,
      );
    } finally {
      platingLock?.end();
    }
    if (platingOutcome.status === "transport-exhausted") {
      escalateTransportExhaustion(harnessConfig, session, "plating", "retry-plating", {
        courseIndex: platingOutcome.courseIndex,
      });
      return "stopped";
    }
    if (platingOutcome.status === "provider-fatal") {
      return "stopped";
    }
    const testResult = platingOutcome.value;
    if (testResult.exitCode === 0) {
      clearPlatingCheckpoint(session);
      clearSessionRecovery(session);
      saveSession(harnessConfig, session);
    }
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

    if (verdict === "DONE" && canAcceptDoneVerdict(harnessConfig, session, testResult, verdict)) {
      const waveStepIds = session.currentRankStepIds;
      if (waveStepIds && waveStepIds.length > 0) {
        session.sliceIndex = completePlanWaveSteps(harnessConfig, session, waveStepIds);
      }
      completeAllPlanSteps(harnessConfig, session, { finalize: true });
      session.phase = "done";
      finalizeDishTerminalState(harnessConfig, session);
      log(harnessConfig, session, "service complete — kitchen closed");
      return "stopped";
    }

    if (verdict === "DONE") {
      log(
        harnessConfig,
        session,
        "ignoring premature DONE verdict — plating, plan, or rank gates not satisfied",
      );
      session.lastVerdict = "FAIL";
      saveSession(harnessConfig, session);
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
      delete session.currentStepScopeHash;
      clearSessionRecovery(session);
      saveSession(harnessConfig, session);
      await scrubOrphanRankChildren(sourceCheckout, harnessConfig, session, rankDeps);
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
        await phaseReviewFix(
          harnessConfig,
          session,
          parentCook,
          testResult,
          { isShutdownRequested },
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

function dishStopExitCode(session: SessionState, shutdownRequested: boolean): number {
  const shutdownExit = shutdownExitIfRequested(shutdownRequested);
  if (shutdownExit !== null) {
    return shutdownExit;
  }
  if (session.phase === "done") {
    return 0;
  }
  if (session.phase === "failed") {
    return 1;
  }
  if (session.phase === "recovery") {
    return 0;
  }
  return 1;
}

export async function runGrillLoop(options: GrillRunOptions): Promise<number> {
  let config: GrillConfig = options;
  const sourceCheckout = config.cwd;
  const ports = options.ports ?? createDefaultLoopPorts();
  const rankDeps = options.rankWidth1Deps ?? {};
  const harnessLock = ports.acquireHarnessLock(config, {
    dishId: options.dishId ?? options.resumeSessionId,
    takeoverStale: options.takeoverStale ?? false,
  });
  const keepAwake = startKeepAwakeForCommand({
    allowDisplaySleep: options.allowDisplaySleep,
    reason: "cook dish",
    log: (line) => log(config, null, line),
  });
  let heartbeatLockLost = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
    try {
      harnessLock.refreshHeartbeat();
    } catch (err) {
      if (err instanceof LockLostError) {
        heartbeatLockLost = true;
        log(config, null, "kitchen lock ownership lost — aborting dish loop");
        return;
      }
      heartbeatLockLost = true;
      log(config, null, "kitchen lock heartbeat failed — aborting dish loop");
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();
  const stopHeartbeatAndReleaseLock = (): void => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (!heartbeatLockLost) {
      harnessLock.release();
    }
  };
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
      if (session.runGates) {
        config = applyImmutableRunGates(config, session.runGates);
      }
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
          recovery: session.recovery,
          currentRankId: session.currentRankId,
          currentRankStepIds: session.currentRankStepIds,
          childWorktreePaths: session.childWorktreePaths,
          parentWorktreePath: session.parentWorktreePath,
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
        if (options.force && session.phase !== "done") {
          await teardownRankChildren(sourceCheckout, config, session, rankDeps);
          invalidatePlatingCheckpoint(session);
          clearScopeHashForReplan(session);
          clearExecutorAgentIds(session);
          session.phase = "plan";
          session.fixAttempts = 0;
          saveSession(config, session);
          log(config, session, "force restart — rank children torn down");
          loopEntry = "new-slice";
        } else if (session.phase === "recovery") {
          await scrubOrphanRankChildren(sourceCheckout, config, session, rankDeps);
          if (loopEntry === "continue-rank") {
            session.phase = "rank";
            saveSession(config, session);
            log(config, session, "resuming mid-rank wave without replanning");
          } else if (loopEntry === "fix-on-parent") {
            session.phase = "fix";
            saveSession(config, session);
            log(config, session, "resuming fix-on-parent for review issues");
          } else if (loopEntry === "parent-audit-retry") {
            session.phase = "merge-audit";
            saveSession(config, session);
            log(config, session, "resuming parent merge audit for merged wave");
          } else if (loopEntry === "parent-audit-fix") {
            session.phase = "fix";
            saveSession(config, session);
            log(config, session, "resuming parent merge audit fix before re-audit");
          } else if (loopEntry === "test-cycle") {
            log(config, session, "resuming test cycle without re-implementing");
          } else {
            clearScopeHashForReplan(session);
            session.phase = "plan";
            session.fixAttempts = 0;
            saveSession(config, session);
            log(config, session, "resuming from recovery — chef replanning");
          }
        } else if (loopEntry === "fix-on-child") {
          await scrubOrphanRankChildren(sourceCheckout, config, session, rankDeps);
          log(config, session, "resuming fix-on-child on active rank step");
        } else if (loopEntry === "fix-on-parent") {
          log(config, session, "resuming fix-on-parent for review issues");
        } else if (loopEntry === "continue-rank") {
          await scrubOrphanRankChildren(sourceCheckout, config, session, rankDeps);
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
      const runGates = captureImmutableRunGates(config);
      session = initSession(config, options.spec, runGates);
      if (deleted.length > 0) {
        log(config, session, `clearing stale tickets from the rail (${deleted.length} dishes)`);
      }
      log(config, session, `opening the kitchen — dish ${session.sessionId}`);
    }

    if (session === null) {
      throw new Error("session was not initialized");
    }

    if (options.dryRun) {
      log(config, session, "chef is drafting the menu only — burners off");
      if (await phasePlan(config, session, ports, { logUsage: false })) {
        return session.phase === "failed" || session.phase === "recovery" ? 1 : 0;
      }
      const planPath = harnessArtifactPath(config, session.sessionId, "PLAN.md");
      console.log(planPath);
      return 0;
    }

    let shutdownRequested = false;
    const isShutdownOrLockLost = () => shutdownRequested || heartbeatLockLost;

    const parentPath = openDishParentWorktree(
      sourceCheckout,
      config,
      session,
      { ...rankDeps, isShutdownRequested: isShutdownOrLockLost },
    );
    const parentPlatingConfig = configWithCwd(config, parentPath);
    log(config, session, `parent worktree ready at ${parentPath}`);

    const emitAgentEvent = dishEventSink(config, session.sessionId, () => ({
      phase: session.phase,
    }));
    const agentHooks: AgentRunHooks = {
      onUsage: (role, usage) => {
        if (!usage) return;
        session.usage = accumulateSessionUsage(session.usage, role, usage);
        saveSession(config, session);
      },
      onEvent: emitAgentEvent,
    };

    const rankDepsWithShutdown: RankWidth1Deps = {
      ...rankDeps,
      isShutdownRequested: isShutdownOrLockLost,
      onStepCommits:
        rankDeps.onStepCommits ??
        ((stepId, commits) =>
          appendDishEvent(config, session.sessionId, {
            kind: "commits",
            role: "cook",
            stepId,
            phase: session.phase,
            commits,
          })),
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
      existingAgentId: resolveParentExecutorAgentId(session, config.persistExecutorSession),
      onAgentIdChange: (agentId) => {
        if (agentId !== undefined) {
          recordParentExecutorAgentId(session, agentId);
        } else {
          forgetParentExecutorAgentId(session);
        }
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
          if (agentId !== undefined) {
            recordExecutorAgentId(session, stepId, agentId);
          } else {
            forgetExecutorAgentId(session, stepId);
          }
          saveSession(config, session);
        },
        hooks: withEventContext(agentHooks, { stepId }),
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
        stopHeartbeatAndReleaseLock();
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
      while (session.phase !== "done" && session.phase !== "failed") {
        if (heartbeatLockLost) {
          log(config, session, "aborting — kitchen.lock ownership lost");
          return 1;
        }
        if (iterationBudgetBlocksNewWork(session, config, loopEntry)) {
          break;
        }
        const earlyExit = shutdownExitIfRequested(shutdownRequested);
        if (earlyExit !== null) return earlyExit;

        if (session.phase === "recovery") {
          await scrubOrphanRankChildren(sourceCheckout, config, session, rankDepsWithShutdown);
          const resumeRank = resolveResumeAction({
            phase: session.phase,
            lastVerdict: session.lastVerdict,
            force: false,
            recovery: session.recovery,
            currentRankId: session.currentRankId,
            currentRankStepIds: session.currentRankStepIds,
            childWorktreePaths: session.childWorktreePaths,
            parentWorktreePath: session.parentWorktreePath,
            failureMessage: "",
          });
          if (resumeRank.type === "run") {
            loopEntry = resumeRank.entry;
            if (resumeRank.entry === "continue-rank") {
              session.phase = "rank";
              log(config, session, "recovery — resuming active rank wave");
            } else if (resumeRank.entry === "fix-on-parent") {
              session.phase = "fix";
              log(config, session, "recovery — resuming fix-on-parent");
            } else if (resumeRank.entry === "parent-audit-retry") {
              session.phase = "merge-audit";
              log(config, session, "recovery — resuming parent merge audit");
            } else if (resumeRank.entry === "parent-audit-fix") {
              session.phase = "fix";
              log(config, session, "recovery — resuming parent merge audit fix");
            } else if (resumeRank.entry === "test-cycle") {
              log(config, session, "recovery — resuming test cycle");
            } else {
              clearScopeHashForReplan(session);
              session.phase = "plan";
              session.fixAttempts = 0;
              log(config, session, "recovery — chef replanning with prior notes");
            }
            saveSession(config, session);
          }
        }

        if (loopEntry === "new-slice") {
          if (await phasePlan(config, session, ports, agentHooks)) {
            return dishStopExitCode(session, shutdownRequested);
          }
          const afterPlan = shutdownExitIfRequested(shutdownRequested);
          if (afterPlan !== null) return afterPlan;

          if (await ensureCurrentStepContractBeforeCook(config, session, ports, agentHooks)) {
            return dishStopExitCode(session, shutdownRequested);
          }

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
              return dishStopExitCode(session, shutdownRequested);
            }
          } catch (err) {
            if (heartbeatLockLost) return 1;
            if (shutdownRequested) return SIGNAL_EXIT_CODE;
            if (failDishOnUnrecoverableRankError(config, session, "rank implement", err)) {
              return dishStopExitCode(session, shutdownRequested);
            }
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
              return dishStopExitCode(session, shutdownRequested);
            }
          } catch (err) {
            if (heartbeatLockLost) return 1;
            if (shutdownRequested) return SIGNAL_EXIT_CODE;
            if (failDishOnUnrecoverableRankError(config, session, "rank fix-on-child", err)) {
              return dishStopExitCode(session, shutdownRequested);
            }
            throw err;
          }
        } else if (loopEntry === "fix-on-parent") {
          const lastTestResult: TestResult = {
            exitCode: session.lastTestExitCode ?? 1,
            stdout: "",
            stderr: "",
            combined: readReviewBody(config, session),
          };
          if (
            await phaseReviewFix(
              config,
              session,
              cook,
              lastTestResult,
              { isShutdownRequested: isShutdownOrLockLost },
              { skipFixAttemptIncrement: true },
            )
          ) {
            return dishStopExitCode(session, shutdownRequested);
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
              return dishStopExitCode(session, shutdownRequested);
            }
          } catch (err) {
            if (heartbeatLockLost) return 1;
            if (shutdownRequested) return SIGNAL_EXIT_CODE;
            if (failDishOnUnrecoverableRankError(config, session, "rank continue", err)) {
              return dishStopExitCode(session, shutdownRequested);
            }
            throw err;
          }
        } else if (loopEntry === "parent-audit-fix") {
          const fixStepId = session.recovery?.stepId ?? session.currentRankId;
          const fixOutcome = await runParentReviewFix(
            config,
            session,
            cook,
            buildMergeAuditFixPrompt(config, session, fixStepId),
            { isShutdownRequested: isShutdownOrLockLost },
          );
          if (handleParentReviewFixOutcome(config, session, fixOutcome) === "stop") {
            return dishStopExitCode(session, shutdownRequested);
          }
          setSessionRecovery(session, {
            intent: "retry-parent-audit",
            cause: "operational",
            stepId: fixStepId,
            attempts: 0,
            madeProgress: true,
          });
          session.phase = "merge-audit";
          saveSession(config, session);
          loopEntry = "parent-audit-retry";
        } else if (loopEntry === "parent-audit-retry") {
          try {
            const parentAuditResult = await phaseParentAuditRetry(
              config,
              session,
              rankDepsWithShutdown,
              cook,
              () => isShutdownOrLockLost(),
            );
            if (parentAuditResult === "stopped") {
              return dishStopExitCode(session, shutdownRequested);
            }
            if (parentAuditResult === "continue-rank") {
              loopEntry = "continue-rank";
              continue;
            }
          } catch (err) {
            if (heartbeatLockLost) return 1;
            if (shutdownRequested) return SIGNAL_EXIT_CODE;
            if (failDishOnUnrecoverableRankError(config, session, "parent audit retry", err)) {
              return dishStopExitCode(session, shutdownRequested);
            }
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
          () => isShutdownOrLockLost(),
          agentHooks,
          sourceCheckout,
          rankDepsWithShutdown,
          () => harnessLock.refreshHeartbeat(),
          {
            begin: () => harnessLock.beginLongOperation(STALE_HEARTBEAT_MS),
            end: () => harnessLock.endLongOperation(),
          },
        );
        const afterTest = shutdownExitIfRequested(shutdownRequested);
        if (afterTest !== null) return afterTest;

        if (outcome === "stopped") {
          return dishStopExitCode(session, shutdownRequested);
        }

        loopEntry = "new-slice";
      }

      if (
        iterationBudgetBlocksNewWork(session, config, loopEntry) &&
        session.phase !== "done" &&
        session.phase !== "recovery"
      ) {
        session.phase = "failed";
        finalizeDishTerminalState(config, session);
        log(config, session, "86'd this dish — kitchen stopped");
      }
    } finally {
      removeSignalHandlers();
      const closeResults = await Promise.allSettled([
        ...[...activeChildCooks].map((childToClose) => childToClose.close()),
        cook.close(),
      ]);
      for (const result of closeResults) {
        if (result.status === "rejected") {
          const detail =
            result.reason instanceof Error ? result.reason.message : String(result.reason);
          log(config, session, `cook close failed during cleanup: ${detail}`);
        }
      }
    }
  } finally {
    stopHeartbeatAndReleaseLock();
    keepAwake.release();
  }

  const terminal = loadSession(config);
  if (!terminal) {
    return 1;
  }
  if (terminal.phase === "done") {
    return 0;
  }
  return 1;
}
