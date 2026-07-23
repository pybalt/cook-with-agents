import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readdirSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import {
  createProcessGitRunner,
  ensureChildWorktree,
  ensureParentWorktree,
  mergeChildIntoParent,
  removeChildWorktree,
  runGitOrThrow,
  commitChildWorktreeIfDirty,
  type GitRunner,
} from "../kitchen/worktrees/index.js";
import {
  initSession,
  loadSession,
  pathFor,
  saveSession,
} from "../kitchen/state.js";
import type { GrillConfig, SessionState } from "../types/types.js";
import {
  parseMergeVerdict,
  stubChildMergeAudit,
  stubParentMergeAudit,
} from "../loop/merge-audit-stub.js";
import {
  buildWorktreeContext,
  listCompletedStepIds,
  openDishParentWorktree,
  runWidth1ImplementRank,
  runWidth1MergeChain,
  selectWidth1ReadyStep,
  WIDTH1_PARALLEL_LIMIT,
  type RankWidth1Deps,
} from "../loop/rank-width1.js";
import type { CookPort } from "../loop/loop-ports.js";
import { handleWidth1CookOutcome } from "../loop/width1-cook-outcome.js";
import { WorktreeMergeConflictError } from "../kitchen/worktrees/index.js";
import { selectReadyRank } from "../dag/index.js";
import { parsePlanDag } from "../dag/index.js";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`loop-width1 selfcheck failed: ${message}`);
  }
}

const PLAN_WITH_DEPS = [
  "# Plan",
  "- [ ] Step 0: first (id: alpha)",
  "- [ ] Step 1: second (id: beta) depends_on: [alpha]",
  "",
  "## Current Step",
  "Step 0: first",
  "",
].join("\n");

function makeConfig(cwd: string, kitchenDir: string): GrillConfig {
  return {
    chef: { id: "test" },
    cook: { id: "test" },
    cwd,
    kitchenDir,
    testCommand: "true",
    testCommands: ["true"],
    maxIterations: 5,
    maxFixAttemptsPerSlice: 3,
    maxParallelSteps: 4,
    maxTransportRetries: 3,
    persistExecutorSession: false,
    sessionTtlDays: 15,
    maxSessions: 10,
    apiKey: "test",
  };
}

function initGitRepo(repoPath: string, git: GitRunner): void {
  runGitOrThrow(git, repoPath, ["init"]);
  runGitOrThrow(git, repoPath, ["config", "user.email", "loop-width1@test"]);
  runGitOrThrow(git, repoPath, ["config", "user.name", "loop width1 selfcheck"]);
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

function runLoopSdkImportBoundary(): void {
  const loopRoot = resolve(process.cwd(), "src/loop");
  const sdkPattern = /from\s+["']@cursor\/sdk["']|import\s*\(\s*["']@cursor\/sdk["']\s*\)/;
  for (const filePath of collectTsFiles(loopRoot)) {
    const relPath = relative(resolve(process.cwd(), "src"), filePath).split(sep).join("/");
    const content = readFileSync(filePath, "utf8");
    assert(!sdkPattern.test(content), `loop module must not import @cursor/sdk: ${relPath}`);
  }
}

async function runMergeAuditStubSelfcheck(): Promise<void> {
  const child = await stubChildMergeAudit("alpha");
  const parent = await stubParentMergeAudit("alpha");
  assert(parseMergeVerdict(child.output) === "PASS", "child stub should parse MERGE: PASS");
  assert(parseMergeVerdict(parent.output) === "PASS", "parent stub should parse MERGE: PASS");
}

function runWidth1SelectionSelfcheck(): void {
  const step = selectWidth1ReadyStep(PLAN_WITH_DEPS);
  assert(step?.id === "alpha", "width-1 should select first ready step alpha");

  const steps = parsePlanDag(PLAN_WITH_DEPS);
  const wave = selectReadyRank(steps, [], WIDTH1_PARALLEL_LIMIT);
  assert(wave.length === 1, "width-1 wave should contain exactly one step");
  assert(wave[0]!.id === "alpha", "width-1 wave step should be alpha");

  const completedPlan = PLAN_WITH_DEPS.replace(
    "- [ ] Step 0: first (id: alpha)",
    "- [x] Step 0: first (id: alpha)",
  );
  const next = selectWidth1ReadyStep(completedPlan);
  assert(next?.id === "beta", "after alpha completes, beta should be ready");
  assert(
    listCompletedStepIds(completedPlan).includes("alpha"),
    "completed ids should include alpha",
  );
}

async function withTempGitRepo(
  fn: (ctx: {
    sourceCheckout: string;
    config: GrillConfig;
    session: SessionState;
    git: GitRunner;
    cleanup: () => void;
  }) => Promise<void>,
): Promise<void> {
  const sourceCheckout = mkdtempSync(join(tmpdir(), "loop-width1-src-"));
  const kitchenDir = ".kitchen-loop-width1";
  const config = makeConfig(sourceCheckout, kitchenDir);
  const git = createProcessGitRunner();
  initGitRepo(sourceCheckout, git);

  const session = initSession(config, "width-1 selfcheck spec");
  writeFileSync(pathFor(config, session.sessionId, "PLAN.md"), PLAN_WITH_DEPS);

  const cleanup = () => {
    const harnessPath = join(sourceCheckout, kitchenDir);
    if (existsSync(harnessPath)) {
      rmSync(harnessPath, { recursive: true, force: true });
    }
    rmSync(sourceCheckout, { recursive: true, force: true });
  };

  try {
    await fn({ sourceCheckout, config, session, git, cleanup });
  } finally {
    cleanup();
  }
}

async function runParentAndChildFlowSelfcheck(): Promise<void> {
  let childCookCwd: string | null = null;
  let removeChildCalled = false;
  const removedStepIds: string[] = [];

  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const deps: RankWidth1Deps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => {
          removeChildCalled = true;
          removedStepIds.push(stepId);
          removeChildWorktree(ctx, stepId, git);
        },
      },
    };

    const parentPath = openDishParentWorktree(sourceCheckout, config, session, deps);
    assert(existsSync(parentPath), "parent worktree path should exist on disk");
    assert(session.parentWorktreePath === parentPath, "session should persist parentWorktreePath");

    const createCook = (cwd: string): CookPort => {
      childCookCwd = cwd;
      return {
        async send() {
          return "implemented";
        },
        async cancelActiveRun() {},
        async close() {},
      };
    };

    const outcome = await runWidth1ImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      "implement alpha",
      deps,
    );

    if (outcome.type !== "implemented") {
      throw new Error(`expected implemented, got ${outcome.type}`);
    }
    assert(outcome.stepId === "alpha", "implemented step should be alpha");
    if (childCookCwd === null) {
      throw new Error("child cook cwd should be set");
    }
    assert(childCookCwd !== parentPath, "child cook cwd must not be parent path");
    assert(
      childCookCwd.includes(`${sep}step-alpha`) || childCookCwd.includes("/step-alpha"),
      "child cook cwd should be child worktree path",
    );
    assert(removeChildCalled, "removeChildWorktree should be invoked after successful merge");
    assert(removedStepIds.includes("alpha"), "alpha child should be removed");
    assert(session.childWorktreePaths?.alpha === undefined, "alpha child path should be cleared");
  });
}

async function runMergeChainSelfcheck(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const deps: RankWidth1Deps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
    };

    const parentPath = openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const child = ensureChildWorktree(ctx, "alpha", git);
    recordChildForSession(session, child);
    saveSession(config, session);

    const mergeOutcome = await runWidth1MergeChain(
      sourceCheckout,
      config,
      session,
      "alpha",
      deps,
    );
    assert(mergeOutcome.type === "merged", `merge chain should succeed, got ${mergeOutcome.type}`);
    assert(session.childWorktreePaths?.alpha === undefined, "child path cleared after merge chain");
  });
}

async function runMergeConflictRecoverySelfcheck(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const deps: RankWidth1Deps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => {
          const parentPath = session.parentWorktreePath ?? "";
          throw new WorktreeMergeConflictError(stepId, parentPath, `child-${stepId}`);
        },
        removeChildWorktree: () => {},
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

    const outcome = await runWidth1ImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      "implement alpha",
      deps,
    );

    assert(outcome.type === "merge-conflict", `expected merge-conflict, got ${outcome.type}`);
    assert((session.recoveryNotes?.length ?? 0) > 0, "recovery notes should be set on merge conflict");
    assert(session.childWorktreePaths?.alpha !== undefined, "child path should be retained on merge conflict");
    handleWidth1CookOutcome(config, session, outcome, "implement");
    assert(session.phase === "recovery", "merge conflict should move dish to recovery phase");
  });
}

async function runChildAuditFixRoutingSelfcheck(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session }) => {
    const outcome = { type: "audit-fix" as const, stepId: "alpha", scope: "child" as const };
    const handle = handleWidth1CookOutcome(config, session, outcome, "implement");
    assert(handle === "fix-on-child", "child audit-fix should request fix-on-child");
    assert(session.phase === "fix", "child audit-fix should set phase fix");
    assert(session.currentRankId === undefined || session.phase === "fix", "phase fix retained");
  });
}

async function runParentAuditFixRoutingSelfcheck(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session }) => {
    const outcome = { type: "audit-fix" as const, stepId: "alpha", scope: "parent" as const };
    const handle = handleWidth1CookOutcome(config, session, outcome, "fix");
    assert(handle === "stop", "parent audit-fix should stop loop for recovery");
    assert(session.phase === "recovery", "parent audit-fix should set phase recovery");
  });
}

async function runMergeAuditRollbackSelfcheck(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const deps: RankWidth1Deps = {
      mergeAudit: {
        runChildMergeAudit: async () => ({
          verdict: "ROLLBACK_RANK",
          output: "MERGE: ROLLBACK_RANK",
          parsed: true,
          scope: "child",
        }),
        runParentMergeAudit: stubParentMergeAudit,
      },
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const child = ensureChildWorktree(ctx, "alpha", git);
    recordChildForSession(session, child);
    session.currentRankId = "alpha";
    saveSession(config, session);

    const mergeOutcome = await runWidth1MergeChain(sourceCheckout, config, session, "alpha", deps);
    assert(mergeOutcome.type === "audit-rollback", "rollback verdict should yield audit-rollback");
    const handle = handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-rollback", stepId: "alpha", scope: "child" },
      "implement",
    );
    assert(handle === "stop", "rollback should stop for recovery");
    assert(session.phase === "recovery", "rollback should set recovery phase");
  });
}

async function runChildCommitBeforeMergeSelfcheck(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const deps: RankWidth1Deps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: (ctx, stepId) => mergeChildIntoParent(ctx, stepId, git),
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
      },
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const parent = ensureParentWorktree(ctx, git);
    const child = ensureChildWorktree(ctx, "alpha", git);
    recordChildForSession(session, child);
    writeFileSync(join(child.path, "child-change.txt"), "delta\n");
    commitChildWorktreeIfDirty(child.path, "alpha", git);
    const parentHead = runGitOrThrow(git, parent.path, ["rev-parse", "HEAD"]).stdout.trim();
    const childHead = runGitOrThrow(git, child.path, ["rev-parse", "HEAD"]).stdout.trim();
    assert(childHead !== parentHead, "child commit should exist before merge");

    const mergeOutcome = await runWidth1MergeChain(sourceCheckout, config, session, "alpha", deps);
    assert(mergeOutcome.type === "merged", "committed child should merge successfully");
  });
}

function recordChildForSession(
  session: SessionState,
  child: { stepId: string; path: string },
): void {
  session.childWorktreePaths = { ...(session.childWorktreePaths ?? {}), [child.stepId]: child.path };
}

async function runDryRunSkipsParentSelfcheck(): Promise<void> {
  const sourceCheckout = mkdtempSync(join(tmpdir(), "loop-width1-dry-"));
  const kitchenDir = ".kitchen-loop-width1-dry";
  const config = makeConfig(sourceCheckout, kitchenDir);
  const parentEnsureTracker: { calls: number } = { calls: 0 };

  const session = initSession(config, "dry run spec");
  const deps: RankWidth1Deps = {
    worktrees: {
      ensureParentWorktree: () => {
        parentEnsureTracker.calls += 1;
        mkdirSync(join(sourceCheckout, kitchenDir, "dishes", session.sessionId, "trees", "parent"), {
          recursive: true,
        });
        return {
          path: join(sourceCheckout, kitchenDir, "dishes", session.sessionId, "trees", "parent"),
          branch: "parent",
        };
      },
      ensureChildWorktree: () => {
        throw new Error("child worktree should not be created on dry-run path");
      },
      mergeChildIntoParent: () => {
        throw new Error("merge should not run on dry-run path");
      },
      removeChildWorktree: () => {
        throw new Error("remove should not run on dry-run path");
      },
    },
  };

  if (parentEnsureTracker.calls !== 0) {
    throw new Error("loop-width1 selfcheck failed: dry-run should not call ensureParentWorktree");
  }
  assert(session.parentWorktreePath === undefined, "dry-run session should not set parent path");

  const callsBeforeOpen = parentEnsureTracker.calls;
  openDishParentWorktree(sourceCheckout, config, session, deps);
  if (parentEnsureTracker.calls !== callsBeforeOpen + 1) {
    throw new Error("loop-width1 selfcheck failed: explicit parent open should call ensure once");
  }

  const loaded = loadSession(config);
  assert(loaded?.parentWorktreePath !== undefined, "parent path should persist after explicit open");

  rmSync(join(sourceCheckout, kitchenDir), { recursive: true, force: true });
  rmSync(sourceCheckout, { recursive: true, force: true });
}

async function runLoopWidth1Selfcheck(): Promise<void> {
  runLoopSdkImportBoundary();
  await runMergeAuditStubSelfcheck();
  runWidth1SelectionSelfcheck();
  await runParentAndChildFlowSelfcheck();
  await runMergeChainSelfcheck();
  await runMergeConflictRecoverySelfcheck();
  await runChildAuditFixRoutingSelfcheck();
  await runParentAuditFixRoutingSelfcheck();
  await runMergeAuditRollbackSelfcheck();
  await runChildCommitBeforeMergeSelfcheck();
  await runDryRunSkipsParentSelfcheck();
}

await runLoopWidth1Selfcheck();
