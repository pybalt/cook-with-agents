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
  listOrphanChildStepIds,
  openDishParentWorktree,
  removeOrphanRankChildren,
  runParallelContinueRank,
  runParallelImplementRank,
  runSerializedChildMerges,
  selectParallelReadyWave,
  type RankParallelDeps,
} from "../loop/rank-parallel.js";
import { resolveResumeAction } from "../loop/resume-action.js";
import type { CookPort } from "../loop/loop-ports.js";
import { stubChildMergeAudit, stubParentMergeAudit } from "../loop/merge-audit-stub.js";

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
      "implement wave",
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
    session.childWorktreePaths = { left: left.path };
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
      "continue wave",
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
      "implement wave",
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

    const removed = removeOrphanRankChildren(sourceCheckout, config, session, orphans, deps);
    assert(removed.includes("stale"), "orphan cleanup should remove stale child");
    assert(!existsSync(stale.path), "stale child worktree path should be removed");
    assert(existsSync(parentPath), "parent worktree must remain after orphan cleanup");
    assert(session.childWorktreePaths?.left === active.path, "active child path should remain");
    assert(session.childWorktreePaths?.stale === undefined, "orphan path should be cleared");
  });
}

async function runRankParallelSelfcheck(): Promise<void> {
  runLoopKitchenSdkImportBoundary();
  runWaveCapSelfcheck();
  await runDistinctChildPathsSelfcheck();
  await runSerializedMergeOrderSelfcheck();
  await runMidRankResumeSelfcheck();
  await runPostPlateWaveCompletionSelfcheck();
  await runOrphanCleanupSelfcheck();
}

await runRankParallelSelfcheck();
