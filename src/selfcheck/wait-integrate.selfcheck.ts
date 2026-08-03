import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  classifyWaitOutcome,
} from "../cli/wait-supervisor.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import { RecoverableSessionError, ProviderFatalError } from "../agents/errors.js";
import { LockHeldError } from "../kitchen/lock.js";
import { runIntegrateCommand } from "../cli/integrate-cli.js";
import { runWaitCommand } from "../cli/wait-cli.js";
import {
  ensureParentWorktree,
  createProcessGitRunner,
  runGitBestEffort,
  runGitOrThrow,
  type GitRunner,
  type WorktreeContext,
} from "../kitchen/worktrees/index.js";
import {
  finalizeDishTerminalState,
  readServiceSummary,
} from "../kitchen/service-summary.js";
import {
  integrateParentIntoSourceCheckout,
} from "../kitchen/integrate.js";
import {
  pathFor,
  recordSourceCheckoutBirth,
  saveSession,
  verifySourceCheckoutBirth,
  writeCurrentSessionId,
} from "../kitchen/state.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`wait-integrate selfcheck failed: ${message}`);
  }
}

const DISH_ID = "20260101T000000Z-aaaa";

function makeConfig(cwd: string, kitchenDir: string): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd,
    kitchenDir,
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 1,
    maxFixAttemptsPerSlice: 1,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: true,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
  };
}

function initGitRepo(repoPath: string, git: GitRunner, gitignoreLines: string[] = []): void {
  runGitOrThrow(git, repoPath, ["init"]);
  runGitOrThrow(git, repoPath, ["config", "user.email", "wait-integrate@test"]);
  runGitOrThrow(git, repoPath, ["config", "user.name", "wait integrate selfcheck"]);
  writeFileSync(join(repoPath, "base.txt"), "base\n");
  if (gitignoreLines.length > 0) {
    writeFileSync(join(repoPath, ".gitignore"), `${gitignoreLines.join("\n")}\n`);
    runGitOrThrow(git, repoPath, ["add", "base.txt", ".gitignore"]);
  } else {
    runGitOrThrow(git, repoPath, ["add", "base.txt"]);
  }
  runGitOrThrow(git, repoPath, ["commit", "-m", "init"]);
}

function writeSession(
  config: GrillConfig,
  session: SessionState,
): void {
  mkdirSync(pathFor(config, session.sessionId, "session.json").replace(/session\.json$/, ""), {
    recursive: true,
  });
  saveSession(config, session);
}

function runClassifyWaitOutcomeSelfcheck(): void {
  const baseSession: SessionState = {
    sessionId: DISH_ID,
    spec: "spec",
    phase: "recovery",
    iteration: 1,
    sliceIndex: 0,
    fixAttempts: 0,
    startedAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    recovery: {
      intent: "continue-rank",
      cause: "operational",
      attempts: 1,
      madeProgress: true,
    },
  };

  assert(
    classifyWaitOutcome({ kind: "return", exitCode: 0 }, baseSession) === "ok",
    "recovery phase with exit 0 must be ok",
  );
  assert(
    classifyWaitOutcome({ kind: "return", exitCode: 1 }, baseSession) === "ok",
    "recovery phase with non-zero exit must not be treated as fatal operational",
  );
  assert(
    classifyWaitOutcome(
      { kind: "return", exitCode: 0 },
      {
        ...baseSession,
        recovery: {
          intent: "continue-rank",
          cause: "transport",
          attempts: 1,
          madeProgress: false,
        },
      },
    ) === "transport",
    "recovery transport cause must classify as transport even on exit 0",
  );
  assert(
    classifyWaitOutcome(
      { kind: "return", exitCode: 1 },
      { ...baseSession, phase: "implement", recovery: undefined },
    ) === "operational",
    "non-recovery non-zero exit remains operational",
  );
}

async function runWaitIntegrateSelfcheck(): Promise<void> {
  const cwd = mkdtempSync(join(tmpdir(), "wait-integrate-selfcheck-"));
  const kitchenDir = ".kitchen-wait-integrate";
  const config = makeConfig(cwd, kitchenDir);
  const tempRepos: string[] = [];
  const trackTempRepo = (path: string): string => {
    tempRepos.push(path);
    return path;
  };

  try {
    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    writeCurrentSessionId(config, DISH_ID);

    const settledDoneSession: SessionState = {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: `${kitchenDir}/dishes/${DISH_ID}/trees/parent`,
      lastVerdict: "DONE",
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    finalizeDishTerminalState(config, settledDoneSession);
    let settledRunnerCalls = 0;
    const waitExit = await runWaitCommand(
      { ...config, command: "wait", resume: false, force: false, dryRun: false, spec: "", dishId: DISH_ID },
      async () => {
        settledRunnerCalls += 1;
        return 0;
      },
    );
    assert(waitExit === 0, "wait should exit 0 on done");
    assert(settledRunnerCalls === 0, "settled wait should not invoke resume runner");
    const summary = readServiceSummary(config, DISH_ID);
    assert(summary !== null && summary.includes("Phase: done"), "wait should print settled summary");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    let fatalExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 2,
      },
      async () => {
        throw new ProviderFatalError("auth revoked");
      },
    );
    assert(fatalExit === 1, "provider-fatal resume should exit 1");

    let transportCalls = 0;
    const circuitExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 2,
        supervisorBackoffMaxMs: 1,
      },
      async () => {
        transportCalls += 1;
        throw new RecoverableSessionError("transport stall");
      },
    );
    assert(circuitExit === 1, "transport without progress should circuit-break");
    assert(transportCalls >= 3, "transport retries should run before circuit-break");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    let progressCalls = 0;
    const progressExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 1,
        supervisorBackoffMaxMs: 1,
      },
      async () => {
        progressCalls += 1;
        if (progressCalls === 1) {
          writeSession(config, {
            sessionId: DISH_ID,
            spec: "spec",
            phase: "implement",
            iteration: 1,
            sliceIndex: 1,
            fixAttempts: 0,
            startedAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:01.000Z",
          });
          throw new RecoverableSessionError("transport stall");
        }
        finalizeDishTerminalState(config, settledDoneSession);
        return 0;
      },
    );
    assert(progressExit === 0, "progress reset should allow wait to settle");
    assert(progressCalls >= 2, "progress reset should retry after fingerprint advance");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    let recoveryCauseCalls = 0;
    const recoveryCauseExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 2,
        supervisorBackoffMaxMs: 1,
      },
      async () => {
        recoveryCauseCalls += 1;
        writeSession(config, {
          sessionId: DISH_ID,
          spec: "spec",
          phase: "implement",
          iteration: 1,
          sliceIndex: 0,
          fixAttempts: 0,
          startedAt: "2026-01-01T00:00:00.000Z",
          updatedAt: `2026-01-01T00:00:0${recoveryCauseCalls}.000Z`,
          recovery: {
            intent: "continue-rank",
            cause: "transport",
            attempts: recoveryCauseCalls,
            madeProgress: false,
          },
        });
        return 0;
      },
    );
    assert(recoveryCauseExit === 1, "recovery transport cause without tuple advance should circuit-break");
    assert(recoveryCauseCalls >= 3, "recovery transport cause should retry before circuit-break");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    let updatedAtCalls = 0;
    const updatedAtExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 2,
        supervisorBackoffMaxMs: 1,
      },
      async () => {
        updatedAtCalls += 1;
        writeSession(config, {
          sessionId: DISH_ID,
          spec: "spec",
          phase: "implement",
          iteration: 1,
          sliceIndex: 0,
          fixAttempts: 0,
          startedAt: "2026-01-01T00:00:00.000Z",
          updatedAt: `2026-01-01T00:00:0${updatedAtCalls}.000Z`,
        });
        return 0;
      },
    );
    assert(updatedAtExit === 1, "updatedAt-only bumps should count toward circuit-break");
    assert(updatedAtCalls >= 3, "updatedAt-only bumps should retry before circuit-break");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    let spinCalls = 0;
    const spinExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 50,
        maxSupervisorRestartsWithoutPlanProgress: 3,
        supervisorBackoffMaxMs: 1,
      },
      async () => {
        spinCalls += 1;
        writeSession(config, {
          sessionId: DISH_ID,
          spec: "spec",
          phase: "implement",
          iteration: 1 + spinCalls,
          sliceIndex: 0,
          fixAttempts: 0,
          startedAt: "2026-01-01T00:00:00.000Z",
          updatedAt: `2026-01-01T00:01:0${spinCalls}.000Z`,
        });
        return 0;
      },
    );
    assert(spinExit === 1, "iterating without plan progress should circuit-break");
    assert(spinCalls >= 4, "plan-progress breaker should allow budgeted retries before tripping");
    assert(spinCalls <= 7, "plan-progress breaker must not spin far past its budget");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    let lockBusyCalls = 0;
    const lockBusyExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 1,
        supervisorBackoffMaxMs: 1,
      },
      async () => {
        lockBusyCalls += 1;
        if (lockBusyCalls >= 4) {
          finalizeDishTerminalState(config, settledDoneSession);
          return 0;
        }
        throw new LockHeldError(4242);
      },
    );
    assert(lockBusyExit === 0, "lock busy should backoff without tripping progress budget");
    assert(lockBusyCalls >= 4, "lock busy should keep retrying until terminal");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "implement",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 0,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    let advanceCalls = 0;
    const advanceExit = await runWaitCommand(
      {
        ...config,
        command: "wait",
        resume: false,
        force: false,
        dryRun: false,
        spec: "",
        dishId: DISH_ID,
        maxSupervisorRestartsWithoutProgress: 50,
        maxSupervisorRestartsWithoutPlanProgress: 3,
        supervisorBackoffMaxMs: 1,
      },
      async () => {
        advanceCalls += 1;
        writeSession(config, {
          sessionId: DISH_ID,
          spec: "spec",
          phase: advanceCalls >= 5 ? "done" : "implement",
          iteration: 1 + advanceCalls,
          sliceIndex: advanceCalls,
          fixAttempts: 0,
          startedAt: "2026-01-01T00:00:00.000Z",
          updatedAt: `2026-01-01T00:02:0${advanceCalls}.000Z`,
        });
        return 0;
      },
    );
    assert(advanceExit === 0, "advancing sliceIndex must not trip the plan-progress breaker");
    assert(advanceCalls === 5, "dish advancing through plan steps should run to completion");

    writeSession(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "failed",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 1,
      parentWorktreePath: `${kitchenDir}/dishes/${DISH_ID}/trees/parent`,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    finalizeDishTerminalState(config, {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "failed",
      iteration: 1,
      sliceIndex: 0,
      fixAttempts: 1,
      parentWorktreePath: `${kitchenDir}/dishes/${DISH_ID}/trees/parent`,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const failedExit = await runWaitCommand({
      ...config,
      command: "wait",
      resume: false,
      force: false,
      dryRun: false,
      spec: "",
      dishId: DISH_ID,
    });
    assert(failedExit === 1, "wait should exit non-zero on failed");

    const sourceCheckout = trackTempRepo(mkdtempSync(join(tmpdir(), "wait-integrate-source-")));
    const git = createProcessGitRunner();
    initGitRepo(sourceCheckout, git, [kitchenDir]);
    const integrateConfig = makeConfig(sourceCheckout, kitchenDir);
    const dishSessionDir = resolve(sourceCheckout, kitchenDir, "dishes", DISH_ID);
    mkdirSync(dishSessionDir, { recursive: true });
    const ctx: WorktreeContext = {
      sourceCheckout,
      dishSessionDir,
      sessionId: DISH_ID,
    };
    const parent = ensureParentWorktree(ctx, git);
    writeFileSync(join(parent.path, "feature.txt"), "from parent\n");
    runGitOrThrow(git, parent.path, ["add", "feature.txt"]);
    runGitOrThrow(git, parent.path, ["commit", "-m", "parent feature"]);

    const integrateDoneSession: SessionState = {
      sessionId: DISH_ID,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: parent.path,
      sourceCheckoutPath: sourceCheckout,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    writeSession(integrateConfig, integrateDoneSession);
    recordSourceCheckoutBirth(integrateDoneSession, sourceCheckout, git);
    saveSession(integrateConfig, integrateDoneSession);

    const clean = integrateParentIntoSourceCheckout(integrateDoneSession, git);
    assert(clean.status === "success", "clean integrate should succeed");
    assert(
      existsSync(join(sourceCheckout, "feature.txt")),
      "integrated changes should appear in source checkout",
    );
    const cliExit = runIntegrateCommand({
      ...integrateConfig,
      command: "integrate",
      resume: false,
      force: false,
      dryRun: false,
      spec: "",
      dishId: DISH_ID,
    });
    assert(cliExit === 0, "integrate CLI should exit 0 on already-merged clean state");

    const dirtySource = trackTempRepo(mkdtempSync(join(tmpdir(), "wait-integrate-dirty-")));
    initGitRepo(dirtySource, git, [kitchenDir]);
    const dirtyDishId = "20260101T000002Z-cccc";
    const dirtyConfig = makeConfig(dirtySource, kitchenDir);
    const dirtyDishDir = resolve(dirtySource, kitchenDir, "dishes", dirtyDishId);
    mkdirSync(dirtyDishDir, { recursive: true });
    const dirtyCtx: WorktreeContext = {
      sourceCheckout: dirtySource,
      dishSessionDir: dirtyDishDir,
      sessionId: dirtyDishId,
    };
    const dirtyParent = ensureParentWorktree(dirtyCtx, git);
    writeFileSync(join(dirtyParent.path, "dirty-feature.txt"), "from parent\n");
    runGitOrThrow(git, dirtyParent.path, ["add", "dirty-feature.txt"]);
    runGitOrThrow(git, dirtyParent.path, ["commit", "-m", "parent dirty feature"]);
    writeFileSync(join(dirtySource, "uncommitted.txt"), "dirty\n");
    runGitOrThrow(git, dirtySource, ["add", "uncommitted.txt"]);

    const dirtySession: SessionState = {
      sessionId: dirtyDishId,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: dirtyParent.path,
      sourceCheckoutPath: dirtySource,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    writeSession(dirtyConfig, dirtySession);

    const dirty = integrateParentIntoSourceCheckout(dirtySession, git);
    assert(dirty.status === "error", "dirty integrate should be refused");
    if (dirty.status === "error") {
      assert(
        dirty.dirtyPaths?.includes("uncommitted.txt") === true,
        "dirty refusal should include uncommitted paths",
      );
    }

    const untrackedSource = trackTempRepo(mkdtempSync(join(tmpdir(), "wait-integrate-untracked-")));
    initGitRepo(untrackedSource, git, [kitchenDir]);
    const untrackedDishId = "20260101T000004Z-eeee";
    const untrackedConfig = makeConfig(untrackedSource, kitchenDir);
    const untrackedDishDir = resolve(untrackedSource, kitchenDir, "dishes", untrackedDishId);
    mkdirSync(untrackedDishDir, { recursive: true });
    const untrackedCtx: WorktreeContext = {
      sourceCheckout: untrackedSource,
      dishSessionDir: untrackedDishDir,
      sessionId: untrackedDishId,
    };
    const untrackedParent = ensureParentWorktree(untrackedCtx, git);
    writeFileSync(join(untrackedParent.path, "untracked-feature.txt"), "from parent\n");
    runGitOrThrow(git, untrackedParent.path, ["add", "untracked-feature.txt"]);
    runGitOrThrow(git, untrackedParent.path, ["commit", "-m", "parent untracked feature"]);
    writeFileSync(join(untrackedSource, "stray.txt"), "untracked\n");

    const untrackedSession: SessionState = {
      sessionId: untrackedDishId,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: untrackedParent.path,
      sourceCheckoutPath: untrackedSource,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    writeSession(untrackedConfig, untrackedSession);

    const untracked = integrateParentIntoSourceCheckout(untrackedSession, git);
    assert(untracked.status === "error", "integrate should refuse untracked porcelain");
    if (untracked.status === "error") {
      assert(
        untracked.dirtyPaths?.includes("stray.txt") === true,
        "untracked refusal should include stray paths",
      );
    }

    const missingSourceDishId = "20260101T000003Z-dddd";
    const missingSourceConfig = makeConfig(sourceCheckout, kitchenDir);
    const missingSession: SessionState = {
      sessionId: missingSourceDishId,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: parent.path,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    writeSession(missingSourceConfig, missingSession);
    const missingSource = integrateParentIntoSourceCheckout(missingSession, git);
    assert(missingSource.status === "error", "integrate without sourceCheckoutPath should error");
    if (missingSource.status === "error") {
      assert(
        missingSource.message.includes("sourceCheckoutPath"),
        "missing sourceCheckoutPath error should mention sourceCheckoutPath",
      );
    }

    const conflictSource = trackTempRepo(mkdtempSync(join(tmpdir(), "wait-integrate-conflict-")));
    initGitRepo(conflictSource, git, [kitchenDir]);

    const conflictDishId = "20260101T000001Z-bbbb";
    const conflictConfig = makeConfig(conflictSource, kitchenDir);
    const conflictDishDir = resolve(conflictSource, kitchenDir, "dishes", conflictDishId);
    mkdirSync(conflictDishDir, { recursive: true });
    const conflictCtx: WorktreeContext = {
      sourceCheckout: conflictSource,
      dishSessionDir: conflictDishDir,
      sessionId: conflictDishId,
    };
    const conflictParent = ensureParentWorktree(conflictCtx, git);
    writeFileSync(join(conflictParent.path, "shared.txt"), "parent version\n");
    runGitOrThrow(git, conflictParent.path, ["add", "shared.txt"]);
    runGitOrThrow(git, conflictParent.path, ["commit", "-m", "parent shared"]);

    writeFileSync(join(conflictSource, "shared.txt"), "source version\n");
    runGitOrThrow(git, conflictSource, ["add", "shared.txt"]);
    runGitOrThrow(git, conflictSource, ["commit", "-m", "source shared"]);

    const conflictSession: SessionState = {
      sessionId: conflictDishId,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: conflictParent.path,
      sourceCheckoutPath: conflictSource,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    writeSession(conflictConfig, conflictSession);

    const conflict = integrateParentIntoSourceCheckout(conflictSession, git);
    assert(conflict.status === "conflict", "conflicting integrate should report conflict");
    if (conflict.status === "conflict") {
      assert(conflict.conflictPaths.includes("shared.txt"), "conflict paths should include shared.txt");
    }
    assert(
      existsSync(conflictParent.path),
      "parent worktree should remain after conflict",
    );
    const conflictCliExit = runIntegrateCommand({
      ...conflictConfig,
      command: "integrate",
      resume: false,
      force: false,
      dryRun: false,
      spec: "",
      dishId: conflictDishId,
    });
    assert(conflictCliExit === 1, "integrate CLI should exit non-zero on conflict");

    const mergeHeadSource = trackTempRepo(mkdtempSync(join(tmpdir(), "wait-integrate-merge-head-")));
    initGitRepo(mergeHeadSource, git, [kitchenDir]);
    const mergeHeadDishId = "20260101T000005Z-ffff";
    const mergeHeadConfig = makeConfig(mergeHeadSource, kitchenDir);
    const mergeHeadDishDir = resolve(mergeHeadSource, kitchenDir, "dishes", mergeHeadDishId);
    mkdirSync(mergeHeadDishDir, { recursive: true });
    const mergeHeadCtx: WorktreeContext = {
      sourceCheckout: mergeHeadSource,
      dishSessionDir: mergeHeadDishDir,
      sessionId: mergeHeadDishId,
    };
    const mergeHeadParent = ensureParentWorktree(mergeHeadCtx, git);
    writeFileSync(join(mergeHeadParent.path, "merge-head-feature.txt"), "from parent\n");
    runGitOrThrow(git, mergeHeadParent.path, ["add", "merge-head-feature.txt"]);
    runGitOrThrow(git, mergeHeadParent.path, ["commit", "-m", "parent merge-head feature"]);

    runGitOrThrow(git, mergeHeadSource, ["checkout", "-b", "side"]);
    writeFileSync(join(mergeHeadSource, "side.txt"), "side\n");
    runGitOrThrow(git, mergeHeadSource, ["add", "side.txt"]);
    runGitOrThrow(git, mergeHeadSource, ["commit", "-m", "side commit"]);
    runGitOrThrow(git, mergeHeadSource, ["checkout", "@{-1}"]);
    runGitBestEffort(git, mergeHeadSource, ["merge", "--no-ff", "--no-commit", "side"]);
    assert(
      runGitBestEffort(git, mergeHeadSource, ["rev-parse", "-q", "MERGE_HEAD"]).exitCode === 0,
      "merge in progress should leave MERGE_HEAD",
    );

    const mergeHeadSession: SessionState = {
      sessionId: mergeHeadDishId,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: mergeHeadParent.path,
      sourceCheckoutPath: mergeHeadSource,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    writeSession(mergeHeadConfig, mergeHeadSession);

    const mergeHead = integrateParentIntoSourceCheckout(mergeHeadSession, git);
    assert(mergeHead.status === "error", "integrate with MERGE_HEAD should be refused");
    if (mergeHead.status === "error") {
      assert(
        mergeHead.message.includes("merge in progress"),
        "MERGE_HEAD refusal should mention the merge in progress",
      );
    }
    assert(
      runGitBestEffort(git, mergeHeadSource, ["rev-parse", "-q", "MERGE_HEAD"]).exitCode === 0,
      "integrate refusal must not auto-abort the in-progress merge",
    );
    runGitBestEffort(git, mergeHeadSource, ["merge", "--abort"]);

    const birthDriftSource = trackTempRepo(mkdtempSync(join(tmpdir(), "wait-integrate-birth-drift-")));
    initGitRepo(birthDriftSource, git, [kitchenDir]);
    const birthDriftDishId = "20260101T000006Z-gggg";
    const birthDriftConfig = makeConfig(birthDriftSource, kitchenDir);
    const birthDriftDishDir = resolve(birthDriftSource, kitchenDir, "dishes", birthDriftDishId);
    mkdirSync(birthDriftDishDir, { recursive: true });
    const birthDriftCtx: WorktreeContext = {
      sourceCheckout: birthDriftSource,
      dishSessionDir: birthDriftDishDir,
      sessionId: birthDriftDishId,
    };
    const birthDriftParent = ensureParentWorktree(birthDriftCtx, git);
    writeFileSync(join(birthDriftParent.path, "birth-drift.txt"), "from parent\n");
    runGitOrThrow(git, birthDriftParent.path, ["add", "birth-drift.txt"]);
    runGitOrThrow(git, birthDriftParent.path, ["commit", "-m", "parent birth drift feature"]);

    const birthDriftSession: SessionState = {
      sessionId: birthDriftDishId,
      spec: "spec",
      phase: "done",
      iteration: 1,
      sliceIndex: 1,
      fixAttempts: 0,
      parentWorktreePath: birthDriftParent.path,
      sourceCheckoutPath: birthDriftSource,
      startedAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    recordSourceCheckoutBirth(birthDriftSession, birthDriftSource, git);
    writeSession(birthDriftConfig, birthDriftSession);
    runGitOrThrow(git, birthDriftSource, ["checkout", "-b", "drift-branch"]);
    const drift = integrateParentIntoSourceCheckout(birthDriftSession, git);
    assert(drift.status === "error", "integrate should refuse when source checkout branch drifted");
    if (drift.status === "error") {
      assert(
        drift.message.includes("branch changed"),
        "branch drift refusal should mention branch change",
      );
    }
    assert(
      verifySourceCheckoutBirth(birthDriftSession, birthDriftSource, git)?.includes("branch changed") === true,
      "verifySourceCheckoutBirth should detect branch drift",
    );
  } finally {
    for (const repo of tempRepos) {
      rmSync(repo, { recursive: true, force: true });
    }
    const harnessPath = resolve(cwd, kitchenDir);
    if (existsSync(harnessPath)) {
      rmSync(harnessPath, { recursive: true, force: true });
    }
    rmSync(cwd, { recursive: true, force: true });
  }
}

await runClassifyWaitOutcomeSelfcheck();
await runWaitIntegrateSelfcheck();
