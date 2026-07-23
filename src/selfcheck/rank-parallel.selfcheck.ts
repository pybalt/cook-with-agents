import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { readdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { selectReadyRank } from "../dag/index.js";
import { parsePlanDag } from "../dag/index.js";
import {
  completePlanWaveSteps,
  initSession,
  pathFor,
  readPlanMarkdown,
  recordExecutorAgentId,
  resolveExecutorAgentId,
  saveSession,
  setCurrentRankStepIds,
} from "../kitchen/state.js";
import {
  createProcessGitRunner,
  ensureChildWorktree,
  ensureParentWorktree,
  mergeChildIntoParent,
  removeChildWorktree,
  runGitOrThrow,
  type GitRunner,
} from "../kitchen/worktrees/index.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import {
  buildWorktreeContext,
  ensureRankChildWorktree,
  listOrphanChildStepIds,
  listStepsNeedingCook,
  listStepsReadyToMerge,
  openDishParentWorktree,
  removeOrphanRankChildren,
  runParallelContinueRank,
  runParallelFixRank,
  runParallelImplementRank,
  runSerializedChildMerges,
  runWaveMergeChain,
  scrubOrphanRankChildren,
  selectParallelReadyWave,
  type RankParallelDeps,
} from "../loop/rank-parallel.js";
import { resolveResumeAction } from "../loop/resume-action.js";
import type { CookPort } from "../loop/loop-ports.js";
import {
  stubChildMergeAudit,
  stubParentMergeAudit,
  type MergeAuditPorts,
} from "../loop/merge-audit-stub.js";
import { handleWidth1CookOutcome } from "../loop/width1-cook-outcome.js";
import { buildImplementPromptForStep } from "../prompts/prompts.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`rank-parallel selfcheck failed: ${message}`);
  }
}

const PARALLEL_PLAN = [
  "# Plan",
  "- [x] Step 0: hub (id: hub)",
  "- [ ] Step 1: left (id: left) depends_on: [hub]",
  "- [ ] Step 2: right (id: right) depends_on: [hub]",
  "- [ ] Step 3: tail (id: tail) depends_on: [left, right]",
  "",
  "## Current Step",
  "Step 1: left",
  "",
].join("\n");

function makeConfig(cwd: string, kitchenDir: string, maxParallelSteps = 4): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd,
    kitchenDir,
    testCommand: "true",
    testCommands: ["true"],
    platingCourses: [{ kind: "command", command: "true" }],
    maxIterations: 5,
    maxFixAttemptsPerSlice: 3,
    maxParallelSteps,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
  };
}

function initGitRepo(repoPath: string, git: GitRunner): void {
  runGitOrThrow(git, repoPath, ["init"]);
  runGitOrThrow(git, repoPath, ["config", "user.email", "rank-parallel@test"]);
  runGitOrThrow(git, repoPath, ["config", "user.name", "rank parallel selfcheck"]);
  writeFileSync(join(repoPath, "file.txt"), "base\n");
  runGitOrThrow(git, repoPath, ["add", "file.txt"]);
  runGitOrThrow(git, repoPath, ["commit", "-m", "init"]);
}

function collectTsFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTsFiles(fullPath));
      continue;
    }
    if (entry.name.endsWith(".ts")) {
      files.push(fullPath);
    }
  }
  return files;
}

function runLoopKitchenSdkImportBoundary(): void {
  const roots = [
    resolve(process.cwd(), "src/loop"),
    resolve(process.cwd(), "src/kitchen"),
  ];
  const sdkPattern = /from\s+["']@cursor\/sdk["']|import\s*\(\s*["']@cursor\/sdk["']\s*\)/;
  for (const root of roots) {
    for (const filePath of collectTsFiles(root)) {
      const relPath = relative(resolve(process.cwd(), "src"), filePath).split(sep).join("/");
      const content = readFileSync(filePath, "utf8");
      assert(!sdkPattern.test(content), `module must not import @cursor/sdk: ${relPath}`);
    }
  }
}

function runWaveCapSelfcheck(): void {
  const steps = parsePlanDag(PARALLEL_PLAN);
  const wave = selectReadyRank(steps, ["hub"], 2);
  assert(wave.length === 2, "ready wave should cap at maxParallelSteps");
  assert(wave[0]!.id === "left" && wave[1]!.id === "right", "wave should include left and right");

  const selected = selectParallelReadyWave(PARALLEL_PLAN, 2);
  assert(selected.length === 2, "selectParallelReadyWave should respect ceiling");
  assert(
    selected.every((step) => step.id === "left" || step.id === "right"),
    "capped wave should only include ready siblings",
  );
}

async function withTempGitRepo(
  maxParallelSteps: number,
  fn: (ctx: {
    sourceCheckout: string;
    config: GrillConfig;
    session: SessionState;
    git: GitRunner;
  }) => Promise<void>,
): Promise<void> {
  const sourceCheckout = mkdtempSync(join(tmpdir(), "rank-parallel-src-"));
  const kitchenDir = ".kitchen-rank-parallel";
  const config = makeConfig(sourceCheckout, kitchenDir, maxParallelSteps);
  const git = createProcessGitRunner();
  initGitRepo(sourceCheckout, git);

  const session = initSession(config, "rank parallel selfcheck spec");
  writeFileSync(pathFor(config, session.sessionId, "PLAN.md"), PARALLEL_PLAN);

  const cleanup = () => {
    const harnessPath = join(sourceCheckout, kitchenDir);
    if (existsSync(harnessPath)) {
      rmSync(harnessPath, { recursive: true, force: true });
    }
    rmSync(sourceCheckout, { recursive: true, force: true });
  };

  try {
    await fn({ sourceCheckout, config, session, git });
  } finally {
    cleanup();
  }
}

async function runDistinctChildPathsSelfcheck(): Promise<void> {
  const childCwds: string[] = [];

  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);

    const createCook = (cwd: string): CookPort => {
      childCwds.push(cwd);
      return {
        async send() {
          return "implemented";
        },
        async cancelActiveRun() {},
        async close() {},
      };
    };

    const outcome = await runParallelImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      (stepId) => buildImplementPromptForStep(config, session, stepId, {
        specPath: pathFor(config, session.sessionId, "SPEC.md"),
        planPath: pathFor(config, session.sessionId, "PLAN.md"),
        reviewPath: pathFor(config, session.sessionId, "REVIEW.md"),
      }),
      deps,
    );

    assert(outcome.type === "implemented", `expected implemented, got ${outcome.type}`);
    assert(childCwds.length === 2, "two-step wave should spawn two child cooks");
    assert(new Set(childCwds).size === 2, "parallel cooks must not share child cwd");
    assert(
      childCwds.every((cwd) => cwd.includes("step-left") || cwd.includes("step-right")),
      "each child cwd should be a distinct step worktree",
    );
    assert(
      session.currentRankStepIds?.length === 2,
      "session should persist active wave step ids",
    );
  });
}

async function runSerializedMergeOrderSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const mergeOrder: string[] = [];
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => {
          mergeOrder.push(stepId);
          mergeChildIntoParent(ctx, stepId, git);
        },
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const left = ensureChildWorktree(ctx, "left", git);
    const right = ensureChildWorktree(ctx, "right", git);
    session.childWorktreePaths = { left: left.path, right: right.path };
    setCurrentRankStepIds(session, ["left", "right"]);
    saveSession(config, session);

    const outcome = await runSerializedChildMerges(
      sourceCheckout,
      config,
      session,
      ["left", "right"],
      deps,
    );
    assert(outcome.type === "merged", "serialized merges should complete");
    assert(
      mergeOrder.join(",") === "left,right",
      `merges must be serialized, got order: ${mergeOrder.join(",")}`,
    );
    assert(mergeOrder.length === 2, "each child merge should run exactly once");
  });
}

async function runMidRankResumeSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const left = ensureChildWorktree(ctx, "left", git);
    const right = ensureChildWorktree(ctx, "right", git);
    session.childWorktreePaths = { left: left.path, right: right.path };
    session.cookedRankStepIds = ["left"];
    setCurrentRankStepIds(session, ["left", "right"]);
    session.phase = "rank";
    saveSession(config, session);

    const resume = resolveResumeAction({
      phase: "rank",
      force: false,
      failureMessage: "unused",
      currentRankStepIds: session.currentRankStepIds,
      childWorktreePaths: session.childWorktreePaths,
    });
    assert(
      resume.type === "run" && resume.entry === "continue-rank",
      "mid-rank session should resume into continue-rank",
    );

    let cookCalls = 0;
    const createCook = (): CookPort => ({
      async send() {
        cookCalls += 1;
        return "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    const outcome = await runParallelContinueRank(
      sourceCheckout,
      config,
      session,
      createCook,
      (stepId) => buildImplementPromptForStep(config, session, stepId, {
        specPath: pathFor(config, session.sessionId, "SPEC.md"),
        planPath: pathFor(config, session.sessionId, "PLAN.md"),
        reviewPath: pathFor(config, session.sessionId, "REVIEW.md"),
      }),
      deps,
    );
    assert(outcome.type === "implemented", `continue-rank should finish wave, got ${outcome.type}`);
    assert(cookCalls === 1, "continue-rank should cook only the unfinished step");
    assert(
      !!session.currentRankStepIds?.includes("left") &&
        !!session.currentRankStepIds?.includes("right"),
      "unfinished wave step ids should be restored until plating",
    );
  });
}

async function runPostPlateWaveCompletionSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);

    const createCook = (): CookPort => ({
      async send() {
        return "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    const outcome = await runParallelImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      (stepId) => buildImplementPromptForStep(config, session, stepId, {
        specPath: pathFor(config, session.sessionId, "SPEC.md"),
        planPath: pathFor(config, session.sessionId, "PLAN.md"),
        reviewPath: pathFor(config, session.sessionId, "REVIEW.md"),
      }),
      deps,
    );
    if (outcome.type !== "implemented") {
      throw new Error(`expected implemented, got ${outcome.type}`);
    }
    const waveStepIds = outcome.stepIds;
    assert(waveStepIds.length === 2, "parallel wave should complete two steps");

    const nextSliceIndex = completePlanWaveSteps(config, session, waveStepIds);
    assert(nextSliceIndex === 3, `wave PASS should advance sliceIndex to 3, got ${nextSliceIndex}`);

    const planAfterPass = readPlanMarkdown(config, session);
    assert(planAfterPass.includes("- [x] Step 1:"), "left step should be marked complete after PASS");
    assert(planAfterPass.includes("- [x] Step 2:"), "right step should be marked complete after PASS");
    assert(planAfterPass.includes("- [ ] Step 3:"), "tail step should remain ready after wave PASS");

    const nextWave = selectParallelReadyWave(planAfterPass, config.maxParallelSteps);
    assert(nextWave.length === 1, "ready set after wave PASS should contain one step");
    assert(nextWave[0]!.id === "tail", "tail should be the only ready step after left/right PASS");
  });
}

async function runOrphanCleanupSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
    };

    const parentPath = openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const stale = ensureChildWorktree(ctx, "stale", git);
    const active = ensureChildWorktree(ctx, "left", git);
    session.childWorktreePaths = { stale: stale.path, left: active.path };
    setCurrentRankStepIds(session, ["left", "right"]);
    saveSession(config, session);

    const orphans = listOrphanChildStepIds(session);
    assert(orphans.includes("stale"), "stale child should be listed as orphan");
    assert(!orphans.includes("left"), "active rank child should not be orphan");

    const removed = await removeOrphanRankChildren(sourceCheckout, config, session, orphans, deps);
    assert(removed.includes("stale"), "orphan cleanup should remove stale child");
    assert(!existsSync(stale.path), "stale child worktree path should be removed");
    assert(existsSync(parentPath), "parent worktree must remain after orphan cleanup");
    assert(session.childWorktreePaths?.left === active.path, "active child path should remain");
    assert(session.childWorktreePaths?.stale === undefined, "orphan path should be cleared");
  });
}

function fixOnStepMergeAudit(stepId: string): MergeAuditPorts {
  return {
    runChildMergeAudit: async (id) => {
      if (id === stepId) {
        return {
          verdict: "FIX",
          output: "child needs repair\nMERGE: FIX",
          parsed: true,
          scope: "child",
        };
      }
      return stubChildMergeAudit(id);
    },
    runParentMergeAudit: stubParentMergeAudit,
  };
}

function unparseableOnStepMergeAudit(stepId: string): MergeAuditPorts {
  return {
    runChildMergeAudit: async (id) => {
      if (id === stepId) {
        return {
          verdict: "FIX",
          output: "no machine-readable verdict",
          parsed: false,
          scope: "child",
        };
      }
      return stubChildMergeAudit(id);
    },
    runParentMergeAudit: stubParentMergeAudit,
  };
}

function rollbackOnStepMergeAudit(stepId: string): MergeAuditPorts {
  return {
    runChildMergeAudit: async (id) => {
      if (id === stepId) {
        return {
          verdict: "ROLLBACK_RANK",
          output: "rollback rank\nMERGE: ROLLBACK_RANK",
          parsed: true,
          scope: "child",
        };
      }
      return stubChildMergeAudit(id);
    },
    runParentMergeAudit: stubParentMergeAudit,
  };
}

function fixParentWaveMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: stubChildMergeAudit,
    runParentMergeAudit: async () => ({
      verdict: "FIX",
      output: "parent needs replan\nMERGE: FIX",
      parsed: true,
      scope: "parent",
    }),
  };
}

async function runPartialWaveChildFixSelfcheck(): Promise<void> {
  const cases = [
    { label: "child FIX", mergeAudit: fixOnStepMergeAudit("right") },
    { label: "unparseable child", mergeAudit: unparseableOnStepMergeAudit("right") },
  ] as const;

  for (const testCase of cases) {
    await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
      const deps: RankParallelDeps = {
        worktrees: {
          ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
          ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
          mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
          removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
        },
        mergeAudit: testCase.mergeAudit,
      };

      openDishParentWorktree(sourceCheckout, config, session, deps);
      const ctx = buildWorktreeContext(sourceCheckout, config, session);
      const left = ensureChildWorktree(ctx, "left", git);
      const right = ensureChildWorktree(ctx, "right", git);
      session.childWorktreePaths = { left: left.path, right: right.path };
      session.cookedRankStepIds = ["left", "right"];
      setCurrentRankStepIds(session, ["left", "right"]);
      saveSession(config, session);

      const mergeOutcome = await runSerializedChildMerges(
        sourceCheckout,
        config,
        session,
        ["left", "right"],
        deps,
      );
      assert(
        mergeOutcome.type === "audit-fix",
        `${testCase.label}: expected audit-fix, got ${mergeOutcome.type}`,
      );
      if (mergeOutcome.type !== "audit-fix") {
        throw new Error(`${testCase.label}: expected audit-fix, got ${mergeOutcome.type}`);
      }
      assert(mergeOutcome.stepId === "right", `${testCase.label}: should fail on right step`);
      assert(
        session.childWorktreePaths?.left === undefined,
        `${testCase.label}: PASS child should be deleted after merge`,
      );
      assert(
        !!session.cookedRankStepIds?.includes("left"),
        `${testCase.label}: cooked marker must survive child delete after merge`,
      );
      assert(
        !!session.mergedRankStepIds?.includes("left"),
        `${testCase.label}: merged marker must be recorded after PASS merge`,
      );
      assert(
        session.childWorktreePaths?.right === right.path,
        `${testCase.label}: FIX child must be retained`,
      );
      assert(session.currentRankId === "right", `${testCase.label}: must set currentRankId`);
      assert((session.recoveryNotes?.length ?? 0) > 0, `${testCase.label}: should set recoveryNotes`);

      const handle = handleWidth1CookOutcome(
        config,
        session,
        { type: "audit-fix", stepId: "right", scope: "child" },
        "implement",
      );
      assert(handle === "fix-on-child", `${testCase.label}: should route fix-on-child`);
      assert(session.phase === "fix", `${testCase.label}: should set phase fix`);
      assert(session.phase !== "failed", `${testCase.label}: must not hard-stop dish`);
    });
  }
}

async function runPartialWaveFixPlateCompletionSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: fixOnStepMergeAudit("right"),
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const left = ensureChildWorktree(ctx, "left", git);
    const right = ensureChildWorktree(ctx, "right", git);
    session.childWorktreePaths = { left: left.path, right: right.path };
    session.cookedRankStepIds = ["left", "right"];
    setCurrentRankStepIds(session, ["left", "right"]);
    saveSession(config, session);

    const mergeOutcome = await runSerializedChildMerges(
      sourceCheckout,
      config,
      session,
      ["left", "right"],
      deps,
    );
    assert(
      mergeOutcome.type === "audit-fix",
      `partial FIX: expected audit-fix, got ${mergeOutcome.type}`,
    );

    let cookCalls = 0;
    const fixDeps: RankParallelDeps = {
      ...deps,
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };
    const createCook = (): CookPort => ({
      async send() {
        cookCalls += 1;
        return "fixed";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    const fixOutcome = await runParallelFixRank(
      sourceCheckout,
      config,
      session,
      createCook,
      "fix right",
      fixDeps,
    );
    assert(fixOutcome.type === "implemented", `fix re-entry should pass, got ${fixOutcome.type}`);
    assert(cookCalls === 1, "fix re-entry should cook only the failing step");
    assert(
      !!session.currentRankStepIds?.includes("left") &&
        !!session.currentRankStepIds?.includes("right"),
      "fix re-entry must preserve the full active wave until plating",
    );

    const waveStepIds = session.currentRankStepIds ?? [];
    const nextSliceIndex = completePlanWaveSteps(config, session, waveStepIds);
    assert(nextSliceIndex === 3, `wave PASS should advance sliceIndex to 3, got ${nextSliceIndex}`);

    const planAfterPass = readPlanMarkdown(config, session);
    assert(
      planAfterPass.includes("- [x] Step 1:"),
      "left step should be marked complete after partial-wave fix PASS",
    );
    assert(
      planAfterPass.includes("- [x] Step 2:"),
      "right step should be marked complete after partial-wave fix PASS",
    );
    assert(
      planAfterPass.includes("- [ ] Step 3:"),
      "tail step should remain ready after partial-wave fix PASS",
    );

    const nextWave = selectParallelReadyWave(planAfterPass, config.maxParallelSteps);
    assert(nextWave.length === 1, "ready set after partial-wave fix PASS should contain one step");
    assert(
      nextWave[0]!.id === "tail",
      "tail should be the only ready step after partial-wave fix PASS",
    );
  });
}

async function runPartialWaveRollbackSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: rollbackOnStepMergeAudit("right"),
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const left = ensureChildWorktree(ctx, "left", git);
    const right = ensureChildWorktree(ctx, "right", git);
    session.childWorktreePaths = { left: left.path, right: right.path };
    session.cookedRankStepIds = ["left", "right"];
    setCurrentRankStepIds(session, ["left", "right"]);
    saveSession(config, session);

    const mergeOutcome = await runSerializedChildMerges(
      sourceCheckout,
      config,
      session,
      ["left", "right"],
      deps,
    );
    assert(
      mergeOutcome.type === "audit-rollback",
      `ROLLBACK_RANK: expected audit-rollback, got ${mergeOutcome.type}`,
    );
    assert(
      session.childWorktreePaths?.left === undefined,
      "ROLLBACK_RANK: left child should be cleared after rollback",
    );
    assert(
      session.childWorktreePaths?.right === undefined,
      "ROLLBACK_RANK: right child should be cleared after rollback",
    );
    assert(session.currentRankId === undefined, "ROLLBACK_RANK: should clear currentRankId");
    assert((session.recoveryNotes?.length ?? 0) > 0, "ROLLBACK_RANK: should set recoveryNotes");

    handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-rollback", stepId: "right", scope: "child" },
      "implement",
    );
    assert(session.phase === "recovery", "ROLLBACK_RANK: should move dish to recovery");
    assert(session.phase !== "failed", "ROLLBACK_RANK: must not hard-stop dish");
  });
}

async function runPartialWaveParentFixSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    let mergeCallCount = 0;
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => {
          mergeCallCount += 1;
          mergeChildIntoParent(ctx, stepId, git);
        },
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: fixParentWaveMergeAudit(),
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const left = ensureChildWorktree(ctx, "left", git);
    const right = ensureChildWorktree(ctx, "right", git);
    session.childWorktreePaths = { left: left.path, right: right.path };
    session.cookedRankStepIds = ["left", "right"];
    setCurrentRankStepIds(session, ["left", "right"]);
    saveSession(config, session);

    const mergeOutcome = await runWaveMergeChain(
      sourceCheckout,
      config,
      session,
      ["left", "right"],
      deps,
    );
    assert(
      mergeOutcome.type === "audit-fix",
      `parent FIX: expected audit-fix, got ${mergeOutcome.type}`,
    );
    if (mergeOutcome.type !== "audit-fix") {
      throw new Error(`parent FIX: expected audit-fix, got ${mergeOutcome.type}`);
    }
    assert(mergeOutcome.scope === "parent", "parent FIX: should scope parent");
    assert(mergeCallCount === 2, "parent FIX: must keep already-merged parent progress");
    assert(
      session.childWorktreePaths?.left === undefined,
      "parent FIX: left child path cleared after child merge",
    );
    assert(
      session.childWorktreePaths?.right === undefined,
      "parent FIX: right child path cleared after child merge",
    );
    assert(
      !!session.mergedRankStepIds?.includes("left") &&
        !!session.mergedRankStepIds?.includes("right"),
      "parent FIX: merged markers must be recorded for wave children",
    );
    assert((session.recoveryNotes?.length ?? 0) > 0, "parent FIX: should set recoveryNotes");

    handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-fix", stepId: "left", scope: "parent" },
      "implement",
    );
    assert(session.phase === "recovery", "parent FIX: should move dish to recovery");
    assert(session.phase !== "failed", "parent FIX: must not hard-stop dish");
  });
}

async function runDistinctAgentSessionsSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const persistConfig = { ...config, persistExecutorSession: true };
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    openDishParentWorktree(sourceCheckout, persistConfig, session, deps);

    const agentIdsByStep = new Map<string, string>();
    let nextAgent = 0;
    const createCook = (cwd: string, stepId: string): CookPort => {
      const existing = resolveExecutorAgentId(session, stepId, true);
      const agentId = existing ?? `agent-${stepId}-${nextAgent++}`;
      recordExecutorAgentId(session, stepId, agentId);
      saveSession(persistConfig, session);
      agentIdsByStep.set(stepId, agentId);
      return {
        agentId,
        async send() {
          return "implemented";
        },
        async cancelActiveRun() {},
        async close() {},
      };
    };

    const outcome = await runParallelImplementRank(
      sourceCheckout,
      persistConfig,
      session,
      createCook,
      (stepId) => `implement ${stepId}`,
      deps,
    );

    assert(outcome.type === "implemented", `expected implemented, got ${outcome.type}`);
    assert(agentIdsByStep.size === 2, "parallel wave should create one agent per step");
    assert(
      agentIdsByStep.get("left") !== agentIdsByStep.get("right"),
      "parallel steps must not share executor agent ids",
    );
    assert(
      session.executorAgentIds?.left !== session.executorAgentIds?.right,
      "session should persist distinct executorAgentIds per step",
    );
  });
}

async function runPerStepPromptAssignmentSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);

    const promptsByStep = new Map<string, string>();
    const createCook = (_cwd: string, stepId: string): CookPort => ({
      async send(prompt) {
        promptsByStep.set(stepId, prompt);
        return "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    const promptVars = {
      specPath: pathFor(config, session.sessionId, "SPEC.md"),
      planPath: pathFor(config, session.sessionId, "PLAN.md"),
      reviewPath: pathFor(config, session.sessionId, "REVIEW.md"),
    };

    const outcome = await runParallelImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      (stepId) => buildImplementPromptForStep(config, session, stepId, promptVars),
      deps,
    );

    assert(outcome.type === "implemented", `expected implemented, got ${outcome.type}`);
    const leftPrompt = promptsByStep.get("left");
    const rightPrompt = promptsByStep.get("right");
    assert(!!leftPrompt && !!rightPrompt, "each parallel step should receive an implement prompt");
    assert(leftPrompt! !== rightPrompt!, "parallel steps must receive distinct step assignments");
    assert(leftPrompt!.includes("(id: left)"), "left prompt should name the left step id");
    assert(rightPrompt!.includes("(id: right)"), "right prompt should name the right step id");
  });
}

async function runShutdownCancelParallelCooksSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    let shutdownRequested = false;
    let cancelCallCount = 0;
    const activePorts: CookPort[] = [];
    let sendEnteredCount = 0;

    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
      isShutdownRequested: () => shutdownRequested,
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);

    const createCook = (): CookPort => {
      let releaseSend!: () => void;
      const sendGate = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      const port: CookPort = {
        async send() {
          sendEnteredCount += 1;
          if (sendEnteredCount === 2) {
            shutdownRequested = true;
            await Promise.all(activePorts.map((cookPort) => cookPort.cancelActiveRun()));
          }
          await sendGate;
          return "implemented";
        },
        async cancelActiveRun() {
          cancelCallCount += 1;
          releaseSend();
        },
        async close() {},
      };
      activePorts.push(port);
      return port;
    };

    const outcome = await runParallelImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      (stepId) => buildImplementPromptForStep(config, session, stepId, {
        specPath: pathFor(config, session.sessionId, "SPEC.md"),
        planPath: pathFor(config, session.sessionId, "PLAN.md"),
        reviewPath: pathFor(config, session.sessionId, "REVIEW.md"),
      }),
      deps,
    );
    assert(outcome.type === "cancelled", `shutdown should cancel parallel cooks, got ${outcome.type}`);
    assert(cancelCallCount >= 2, "shutdown should cancel every active parallel child cook");
    assert(
      !!session.childWorktreePaths?.left && !!session.childWorktreePaths?.right,
      "shutdown should retain child worktrees for resume",
    );

    const handle = handleWidth1CookOutcome(config, session, { type: "cancelled" }, "implement");
    assert(handle === "stop", "cancelled outcome should stop rank loop");
    assert(session.phase === "recovery", "shutdown should leave dish resumable in recovery");

    const orphans = listOrphanChildStepIds(session);
    assert(orphans.length === 0, "active rank children should not be treated as orphans");
    const stale = ensureChildWorktree(
      buildWorktreeContext(sourceCheckout, config, session),
      "stale",
      git,
    );
    session.childWorktreePaths = {
      ...(session.childWorktreePaths ?? {}),
      stale: stale.path,
    };
    saveSession(config, session);
    const staleOrphans = listOrphanChildStepIds(session);
    assert(staleOrphans.includes("stale"), "stale child outside active wave should be orphan");
    const removed = await removeOrphanRankChildren(sourceCheckout, config, session, staleOrphans, deps);
    assert(removed.includes("stale"), "shutdown cleanup path should remove orphan children");
    assert(!existsSync(stale.path), "orphan child worktree should be removed on cleanup");
  });
}

function runStepListHelpersSelfcheck(): void {
  const session = {
    sessionId: "test",
    spec: "",
    phase: "rank" as const,
    iteration: 0,
    sliceIndex: 0,
    fixAttempts: 0,
    startedAt: "",
    updatedAt: "",
    currentRankStepIds: ["left", "right"],
    cookedRankStepIds: ["left", "right"],
    mergedRankStepIds: ["left"],
    childWorktreePaths: { right: "/tmp/step-right" },
  };

  assert(
    listStepsNeedingCook(session, ["left", "right"]).length === 0,
    "listStepsNeedingCook should exclude cooked and merged steps",
  );
  assert(
    listStepsReadyToMerge(session, ["left", "right"]).join(",") === "right",
    "listStepsReadyToMerge should require cooked, child path, and not merged",
  );
  assert(
    listStepsReadyToMerge(session, ["left"]).length === 0,
    "merged step without child path must not be ready to merge",
  );

  const uncookedRight = {
    ...session,
    cookedRankStepIds: ["left"],
    mergedRankStepIds: ["left"],
    childWorktreePaths: { right: "/tmp/step-right" },
  };
  assert(
    listStepsNeedingCook(uncookedRight, ["left", "right"]).join(",") === "right",
    "listStepsNeedingCook should include uncooked steps not yet merged",
  );
}

async function runWorktreeSerializeOrderSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    let concurrentOps = 0;
    let maxConcurrentOps = 0;
    const ensureOrder: string[] = [];

    const trackOp = <T>(label: string, fn: () => T): T => {
      ensureOrder.push(`start:${label}`);
      concurrentOps += 1;
      maxConcurrentOps = Math.max(maxConcurrentOps, concurrentOps);
      try {
        return fn();
      } finally {
        concurrentOps -= 1;
        ensureOrder.push(`end:${label}`);
      }
    };

    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) =>
          trackOp(`ensure:${stepId}`, () => ensureChildWorktree(ctx, stepId, git)),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) =>
          trackOp(`remove:${stepId}`, () => removeChildWorktree(ctx, stepId, git)),
      },
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);

    const createCook = (): CookPort => ({
      async send() {
        return "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    await runParallelImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      (stepId) => buildImplementPromptForStep(config, session, stepId, {
        specPath: pathFor(config, session.sessionId, "SPEC.md"),
        planPath: pathFor(config, session.sessionId, "PLAN.md"),
        reviewPath: pathFor(config, session.sessionId, "REVIEW.md"),
      }),
      deps,
    );

    assert(maxConcurrentOps === 1, "child worktree ensure must be serialized per dish");
    assert(
      ensureOrder.indexOf("end:ensure:left") < ensureOrder.indexOf("start:ensure:right"),
      "child worktree ensure should complete one before starting the next",
    );

    const resumeSession = initSession(config, "rank parallel serialize remove");
    writeFileSync(pathFor(config, resumeSession.sessionId, "PLAN.md"), PARALLEL_PLAN);
    openDishParentWorktree(sourceCheckout, config, resumeSession, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, resumeSession);
    const stale = ensureChildWorktree(ctx, "stale", git);
    resumeSession.childWorktreePaths = { stale: stale.path };
    setCurrentRankStepIds(resumeSession, ["left", "right"]);
    saveSession(config, resumeSession);

    concurrentOps = 0;
    maxConcurrentOps = 0;
    ensureOrder.length = 0;

    await Promise.all([
      ensureRankChildWorktree(sourceCheckout, config, resumeSession, "left", deps),
      removeOrphanRankChildren(sourceCheckout, config, resumeSession, ["stale"], deps),
      ensureRankChildWorktree(sourceCheckout, config, resumeSession, "right", deps),
    ]);

    assert(maxConcurrentOps === 1, "child worktree ensure and remove must be serialized per dish");
    assert(
      ensureOrder.every((entry, index, order) => {
        if (!entry.startsWith("start:")) {
          return true;
        }
        const label = entry.slice("start:".length);
        const endIndex = order.indexOf(`end:${label}`);
        return endIndex > index;
      }),
      "queued worktree ops must not overlap",
    );
  });
}

async function runMidRankResumeAfterMergedDeletedSelfcheck(): Promise<void> {
  const phases = ["rank", "merge-audit"] as const;

  for (const phase of phases) {
    await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
      const mergeOrder: string[] = [];
      const deps: RankParallelDeps = {
        worktrees: {
          ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
          ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
          mergeChildIntoParent: (ctx, stepId) => {
            mergeOrder.push(stepId);
            mergeChildIntoParent(ctx, stepId, git);
          },
          removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
        },
        mergeAudit: {
          runChildMergeAudit: stubChildMergeAudit,
          runParentMergeAudit: stubParentMergeAudit,
        },
      };

      openDishParentWorktree(sourceCheckout, config, session, deps);
      const ctx = buildWorktreeContext(sourceCheckout, config, session);
      const right = ensureChildWorktree(ctx, "right", git);
      session.childWorktreePaths = { right: right.path };
      session.cookedRankStepIds = ["left", "right"];
      session.mergedRankStepIds = ["left"];
      setCurrentRankStepIds(session, ["left", "right"]);
      session.phase = phase;
      saveSession(config, session);

      let cookCalls = 0;
      const createCook = (): CookPort => ({
        async send() {
          cookCalls += 1;
          return "implemented";
        },
        async cancelActiveRun() {},
        async close() {},
      });

      const outcome = await runParallelContinueRank(
        sourceCheckout,
        config,
        session,
        createCook,
        (stepId) => buildImplementPromptForStep(config, session, stepId, {
          specPath: pathFor(config, session.sessionId, "SPEC.md"),
          planPath: pathFor(config, session.sessionId, "PLAN.md"),
          reviewPath: pathFor(config, session.sessionId, "REVIEW.md"),
        }),
        deps,
      );

      assert(
        outcome.type === "implemented",
        `${phase}: continue-rank after merged child should finish wave, got ${outcome.type}`,
      );
      assert(cookCalls === 0, `${phase}: merged step must not be cooked again on resume`);
      assert(mergeOrder.join(",") === "right", `${phase}: only remaining child should merge`);
      assert(
        session.cookedRankStepIds?.includes("left"),
        `${phase}: cooked marker must survive child delete after merge`,
      );
      assert(
        session.mergedRankStepIds?.includes("left"),
        `${phase}: merged marker must persist after child delete`,
      );
    });
  }
}

async function runRecoveryOrphanScrubSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const deps: RankParallelDeps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const stale = ensureChildWorktree(ctx, "stale", git);
    const active = ensureChildWorktree(ctx, "left", git);
    session.childWorktreePaths = { stale: stale.path, left: active.path };
    setCurrentRankStepIds(session, ["left", "right"]);
    session.phase = "recovery";
    saveSession(config, session);

    const removed = await scrubOrphanRankChildren(sourceCheckout, config, session, deps);
    assert(removed.includes("stale"), "recovery scrub should remove orphan children");
    assert(!existsSync(stale.path), "orphan worktree path should be removed on recovery scrub");
    assert(session.childWorktreePaths?.left === active.path, "active wave child must be kept");
    assert(session.phase === "recovery", "recovery scrub must leave session resumable");
  });
}

async function runParentFixRecoveryReimplementSelfcheck(): Promise<void> {
  await withTempGitRepo(4, async ({ sourceCheckout, config, session, git }) => {
    const worktrees = {
      ensureParentWorktree: (ctx: Parameters<typeof ensureParentWorktree>[0]) =>
        ensureParentWorktree(ctx, git),
      ensureChildWorktree: (ctx: Parameters<typeof ensureChildWorktree>[0], stepId: string) =>
        ensureChildWorktree(ctx, stepId, git),
      mergeChildIntoParent: (ctx: Parameters<typeof mergeChildIntoParent>[0], stepId: string) =>
        mergeChildIntoParent(ctx, stepId, git),
      removeChildWorktree: (ctx: Parameters<typeof removeChildWorktree>[0], stepId: string) =>
        removeChildWorktree(ctx, stepId, git),
    };

    const passDeps: RankParallelDeps = {
      worktrees,
      mergeAudit: {
        runChildMergeAudit: stubChildMergeAudit,
        runParentMergeAudit: stubParentMergeAudit,
      },
    };

    const createCook = (): CookPort => ({
      async send() {
        return "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    openDishParentWorktree(sourceCheckout, config, session, passDeps);

    const fixOutcome = await runParallelImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      (stepId) => `implement ${stepId}`,
      {
        ...passDeps,
        mergeAudit: fixParentWaveMergeAudit(),
      },
    );
    assert(
      fixOutcome.type === "audit-fix",
      `parent FIX recovery: expected audit-fix, got ${fixOutcome.type}`,
    );
    handleWidth1CookOutcome(config, session, fixOutcome, "implement");
    assert(session.phase === "recovery", "parent FIX recovery: should move dish to recovery");

    await scrubOrphanRankChildren(sourceCheckout, config, session, passDeps);
    session.phase = "plan";
    saveSession(config, session);

    let cookCalls = 0;
    const countingCook = (): CookPort => ({
      async send() {
        cookCalls += 1;
        return "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    const outcome = await runParallelImplementRank(
      sourceCheckout,
      config,
      session,
      countingCook,
      (stepId) => `implement ${stepId}`,
      passDeps,
    );

    assert(
      outcome.type === "implemented",
      `parent FIX recovery replan should re-implement wave, got ${outcome.type}`,
    );
    assert(cookCalls === 2, "parent FIX recovery replan must re-cook the ready wave");
  });
}

async function runRankParallelSelfcheck(): Promise<void> {
  runLoopKitchenSdkImportBoundary();
  runWaveCapSelfcheck();
  runStepListHelpersSelfcheck();
  await runWorktreeSerializeOrderSelfcheck();
  await runDistinctChildPathsSelfcheck();
  await runSerializedMergeOrderSelfcheck();
  await runMidRankResumeSelfcheck();
  await runMidRankResumeAfterMergedDeletedSelfcheck();
  await runDistinctAgentSessionsSelfcheck();
  await runPerStepPromptAssignmentSelfcheck();
  await runPostPlateWaveCompletionSelfcheck();
  await runOrphanCleanupSelfcheck();
  await runRecoveryOrphanScrubSelfcheck();
  await runPartialWaveChildFixSelfcheck();
  await runPartialWaveFixPlateCompletionSelfcheck();
  await runPartialWaveRollbackSelfcheck();
  await runPartialWaveParentFixSelfcheck();
  await runParentFixRecoveryReimplementSelfcheck();
  await runShutdownCancelParallelCooksSelfcheck();
}

await runRankParallelSelfcheck();
