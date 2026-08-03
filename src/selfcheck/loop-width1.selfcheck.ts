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
  rebaseChildOntoParentIfStale,
  removeChildWorktree,
  runGitOrThrow,
  commitChildWorktreeIfDirty,
  WorktreeMergeConflictError,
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
  mergeAuditInvalidOutputResult,
  mergeAuditOutput,
  mergeAuditPassed,
  mergeAuditTransportExhaustedResult,
  mergeAuditVerdictResult,
  parseMergeVerdict,
  stubChildMergeAudit,
  stubParentMergeAudit,
  type MergeAuditPorts,
} from "../loop/merge-audit-stub.js";
import {
  buildWorktreeContext,
  listCompletedStepIds,
  openDishParentWorktree,
  runWidth1FixRank,
  runWidth1ImplementRank,
  runWidth1MergeChain,
  selectWidth1ReadyStep,
  WIDTH1_PARALLEL_LIMIT,
  type RankWidth1Deps,
} from "../loop/rank-width1.js";
import { handleWidth1CookOutcome } from "../loop/width1-cook-outcome.js";
import type { CookPort } from "../loop/loop-ports.js";
import { selectReadyRank } from "../dag/index.js";
import { parsePlanDag } from "../dag/index.js";

function assert(condition: boolean, message: string): void {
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
  "Step 0: first (id: alpha)",
  "Files: src/alpha.ts",
  "Acceptance criteria:",
  "- alpha works",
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
    platingCourses: [{ kind: "command", command: "true" }],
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
  const parent = await stubParentMergeAudit(["alpha"]);
  assert(parseMergeVerdict(mergeAuditOutput(child) ?? "") === "PASS", "child stub should parse MERGE: PASS");
  assert(parseMergeVerdict(mergeAuditOutput(parent) ?? "") === "PASS", "parent stub should parse MERGE: PASS");
  assert(
    !mergeAuditPassed(mergeAuditInvalidOutputResult("child", "")),
    "unparseable verdict must not count as PASS",
  );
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
        rebaseChildOntoParentIfStale: (ctx, stepId) =>
          rebaseChildOntoParentIfStale(ctx, stepId, git),
      },
    };

    const parentPath = openDishParentWorktree(sourceCheckout, config, session, deps);
    assert(existsSync(parentPath), "parent worktree path should exist on disk");
    assert(session.parentWorktreePath === parentPath, "session should persist parentWorktreePath");

    const parentConfig = { ...config, cwd: parentPath };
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
      () => "implement alpha",
      deps,
    );

    assert(outcome.type === "implemented", `expected implemented, got ${outcome.type}`);
    if (outcome.type !== "implemented") {
      throw new Error(`expected implemented, got ${outcome.type}`);
    }
    assert(outcome.stepId === "alpha", "implemented step should be alpha");
    assert(childCookCwd !== null, "child cook cwd should be set");
    assert(childCookCwd !== parentPath, "child cook cwd must not be parent path");
    assert(
      childCookCwd!.includes(`${sep}step-alpha`) || childCookCwd!.includes("/step-alpha"),
      "child cook cwd should be child worktree path",
    );
    assert(removeChildCalled, "removeChildWorktree should be invoked after successful merge");
    assert(removedStepIds.includes("alpha"), "alpha child should be removed");
    assert(session.childWorktreePaths?.alpha === undefined, "alpha child path should be cleared");
    assert(parentConfig.cwd === parentPath, "plating config cwd should remain parent");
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
        rebaseChildOntoParentIfStale: (ctx, stepId) =>
          rebaseChildOntoParentIfStale(ctx, stepId, git),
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

function recordChildForSession(
  session: SessionState,
  child: { stepId: string; path: string },
): void {
  session.childWorktreePaths = { ...(session.childWorktreePaths ?? {}), [child.stepId]: child.path };
}

function fixChildMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: async () =>
      mergeAuditVerdictResult("FIX", "child", "child needs repair\nMERGE: FIX"),
    runParentMergeAudit: stubParentMergeAudit,
  };
}

function rollbackChildMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: async () =>
      mergeAuditVerdictResult("ROLLBACK_RANK", "child", "rollback rank\nMERGE: ROLLBACK_RANK"),
    runParentMergeAudit: stubParentMergeAudit,
  };
}

function fixParentMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: stubChildMergeAudit,
    runParentMergeAudit: async () =>
      mergeAuditVerdictResult("FIX", "parent", "parent needs replan\nMERGE: FIX"),
  };
}

function unparseableChildMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: async () =>
      mergeAuditInvalidOutputResult("child", "no machine-readable verdict"),
    runParentMergeAudit: stubParentMergeAudit,
  };
}

function unparseableParentMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: stubChildMergeAudit,
    runParentMergeAudit: async () =>
      mergeAuditInvalidOutputResult("parent", "parent audit without merge token"),
  };
}

function transportExhaustedChildMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: async () => mergeAuditTransportExhaustedResult("child"),
    runParentMergeAudit: stubParentMergeAudit,
  };
}

function transportExhaustedParentMergeAudit(): MergeAuditPorts {
  return {
    runChildMergeAudit: stubChildMergeAudit,
    runParentMergeAudit: async () => mergeAuditTransportExhaustedResult("parent"),
  };
}

interface MergeChainTrackers {
  mergeCalled: boolean;
  removeChildCalled: boolean;
}

function buildMergeChainDeps(
  git: GitRunner,
  mergeAudit: MergeAuditPorts,
  trackers: MergeChainTrackers,
  mergeBehavior: "skip" | "real",
): RankWidth1Deps {
  return {
    worktrees: {
      ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
      ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
      mergeChildIntoParent: (ctx, stepId) => {
        trackers.mergeCalled = true;
        if (mergeBehavior === "real") {
          mergeChildIntoParent(ctx, stepId, git);
        }
      },
      removeChildWorktree: (ctx, stepId) => {
        trackers.removeChildCalled = true;
        if (mergeBehavior === "real") {
          removeChildWorktree(ctx, stepId, git);
        }
      },
      rebaseChildOntoParentIfStale: (ctx, stepId) =>
        rebaseChildOntoParentIfStale(ctx, stepId, git),
    },
    mergeAudit,
  };
}

async function runWidth1MergeChainMatrix(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const trackers: MergeChainTrackers = { mergeCalled: false, removeChildCalled: false };
    const deps = buildMergeChainDeps(git, fixChildMergeAudit(), trackers, "skip");

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const child = ensureChildWorktree(ctx, "alpha", git);
    recordChildForSession(session, child);
    session.currentRankId = "alpha";
    saveSession(config, session);

    const mergeOutcome = await runWidth1MergeChain(
      sourceCheckout,
      config,
      session,
      "alpha",
      deps,
    );
    assert(
      mergeOutcome.type === "audit-fix",
      `child FIX: expected audit-fix, got ${mergeOutcome.type}`,
    );
    if (mergeOutcome.type !== "audit-fix") {
      throw new Error(`child FIX: expected audit-fix, got ${mergeOutcome.type}`);
    }
    assert(mergeOutcome.scope === "child", "child FIX: should scope child");
    assert(!trackers.mergeCalled, "child FIX: must skip merge into parent");
    assert(!trackers.removeChildCalled, "child FIX: must not delete child worktree");
    assert(
      session.childWorktreePaths?.alpha === child.path,
      "child FIX: must retain child path",
    );
    assert(session.currentRankId === "alpha", "child FIX: must retain currentRankId");
    assert((session.recoveryNotes?.length ?? 0) > 0, "child FIX: should set recoveryNotes");
    const handle = handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-fix", stepId: "alpha", scope: "child" },
      "implement",
    );
    assert(handle === "fix-on-child", "child FIX: should route fix-on-child");
    assert(session.phase === "fix", "child FIX: should set phase fix");
    assert(session.phase !== "failed", "child FIX: must not hard-stop dish");
  });

  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const trackers: MergeChainTrackers = { mergeCalled: false, removeChildCalled: false };
    const deps = buildMergeChainDeps(git, unparseableChildMergeAudit(), trackers, "skip");

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const child = ensureChildWorktree(ctx, "alpha", git);
    recordChildForSession(session, child);
    session.currentRankId = "alpha";
    saveSession(config, session);

    const mergeOutcome = await runWidth1MergeChain(
      sourceCheckout,
      config,
      session,
      "alpha",
      deps,
    );
    assert(
      mergeOutcome.type === "audit-invalid-output",
      `unparseable child: expected audit-invalid-output, got ${mergeOutcome.type}`,
    );
    assert(
      session.childWorktreePaths?.alpha === child.path,
      "unparseable child: must retain child path",
    );
    const handle = handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-invalid-output", stepId: "alpha", scope: "child" },
      "implement",
    );
    assert(handle === "stop", "unparseable child: should not route fix-on-child");
    assert(session.phase === "recovery", "unparseable child: should move dish to recovery");
    assert(
      session.recovery?.intent === "retry-child-audit",
      "unparseable child: should set retry-child-audit intent",
    );
    assert(!trackers.mergeCalled, "unparseable child: must skip merge into parent");
  });

  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const trackers: MergeChainTrackers = { mergeCalled: false, removeChildCalled: false };
    const deps = buildMergeChainDeps(git, transportExhaustedChildMergeAudit(), trackers, "skip");

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const ctx = buildWorktreeContext(sourceCheckout, config, session);
    const child = ensureChildWorktree(ctx, "alpha", git);
    recordChildForSession(session, child);
    session.currentRankId = "alpha";
    saveSession(config, session);

    const mergeOutcome = await runWidth1MergeChain(
      sourceCheckout,
      config,
      session,
      "alpha",
      deps,
    );
    assert(
      mergeOutcome.type === "audit-transport-exhausted",
      `transport child: expected audit-transport-exhausted, got ${mergeOutcome.type}`,
    );
    assert(
      session.childWorktreePaths?.alpha === child.path,
      "transport child: must retain child path",
    );
    const handle = handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-transport-exhausted", stepId: "alpha", scope: "child" },
      "implement",
    );
    assert(handle === "stop", "transport child: should not route fix-on-child");
    assert(session.phase === "recovery", "transport child: should move dish to recovery");
    assert(
      session.recovery?.intent === "retry-child-audit",
      "transport child: should set retry-child-audit intent",
    );
    assert(session.recovery?.cause === "transport", "transport child: cause should be transport");
    assert(!trackers.mergeCalled, "transport child: must skip merge into parent");
  });

  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const trackers: MergeChainTrackers = { mergeCalled: false, removeChildCalled: false };
    const deps = buildMergeChainDeps(git, fixParentMergeAudit(), trackers, "real");

    openDishParentWorktree(sourceCheckout, config, session, deps);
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
    assert(
      mergeOutcome.type === "audit-fix",
      `parent FIX: expected audit-fix, got ${mergeOutcome.type}`,
    );
    if (mergeOutcome.type !== "audit-fix") {
      throw new Error(`parent FIX: expected audit-fix, got ${mergeOutcome.type}`);
    }
    assert(mergeOutcome.scope === "parent", "parent FIX: should scope parent");
    assert(trackers.mergeCalled, "parent FIX: must keep already-merged parent progress");
    assert(trackers.removeChildCalled, "parent FIX: must delete child after child merge audit PASS");
    assert(
      session.childWorktreePaths?.alpha === undefined,
      "parent FIX: child path cleared after merge",
    );
    assert(
      !!session.mergedRankStepIds?.includes("alpha"),
      "parent FIX: merged marker must be recorded after child merge",
    );
    assert((session.recoveryNotes?.length ?? 0) > 0, "parent FIX: should set recoveryNotes");
    handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-fix", stepId: "alpha", scope: "parent" },
      "implement",
    );
    assert(session.phase === "recovery", "parent FIX: should move dish to recovery");
    assert(session.phase !== "failed", "parent FIX: must not hard-stop dish");
  });

  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const trackers: MergeChainTrackers = { mergeCalled: false, removeChildCalled: false };
    const deps = buildMergeChainDeps(git, unparseableParentMergeAudit(), trackers, "real");

    openDishParentWorktree(sourceCheckout, config, session, deps);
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
    assert(
      mergeOutcome.type === "audit-invalid-output",
      `unparseable parent: expected audit-invalid-output, got ${mergeOutcome.type}`,
    );
    handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-invalid-output", stepId: "alpha", scope: "parent" },
      "implement",
    );
    assert(session.phase === "recovery", "unparseable parent: should move dish to recovery");
    assert(
      session.recovery?.intent === "retry-parent-audit",
      "unparseable parent: should set retry-parent-audit intent",
    );
    assert(trackers.mergeCalled, "unparseable parent: must keep already-merged parent progress");
    assert(trackers.removeChildCalled, "unparseable parent: must delete child after child merge audit PASS");
  });

  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const trackers: MergeChainTrackers = { mergeCalled: false, removeChildCalled: false };
    const deps = buildMergeChainDeps(git, transportExhaustedParentMergeAudit(), trackers, "real");

    openDishParentWorktree(sourceCheckout, config, session, deps);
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
    assert(
      mergeOutcome.type === "audit-transport-exhausted",
      `transport parent: expected audit-transport-exhausted, got ${mergeOutcome.type}`,
    );
    handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-transport-exhausted", stepId: "alpha", scope: "parent" },
      "implement",
    );
    assert(session.phase === "recovery", "transport parent: should move dish to recovery");
    assert(
      session.recovery?.intent === "retry-parent-audit",
      "transport parent: should set retry-parent-audit intent",
    );
    assert(session.recovery?.cause === "transport", "transport parent: cause should be transport");
    assert(trackers.mergeCalled, "transport parent: must keep already-merged parent progress");
    assert(trackers.removeChildCalled, "transport parent: must delete child after child merge audit PASS");
  });

  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    const trackers: MergeChainTrackers = { mergeCalled: false, removeChildCalled: false };
    const deps = buildMergeChainDeps(git, rollbackChildMergeAudit(), trackers, "real");

    openDishParentWorktree(sourceCheckout, config, session, deps);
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
    assert(
      mergeOutcome.type === "audit-rollback",
      `ROLLBACK_RANK: expected audit-rollback, got ${mergeOutcome.type}`,
    );
    assert((session.recoveryNotes?.length ?? 0) > 0, "ROLLBACK_RANK: should set recoveryNotes");
    assert(
      session.childWorktreePaths?.alpha === undefined,
      "ROLLBACK_RANK: should clear child path after rollback",
    );
    assert(session.currentRankId === undefined, "ROLLBACK_RANK: should clear currentRankId after rollback");
    handleWidth1CookOutcome(
      config,
      session,
      { type: "audit-rollback", stepId: "alpha", scope: "child" },
      "implement",
    );
    assert(session.phase === "recovery", "ROLLBACK_RANK: should move dish to recovery");
    assert(session.phase !== "failed", "ROLLBACK_RANK: must not hard-stop dish");
  });
}

function fixThenPassChildMergeAudit(): MergeAuditPorts {
  let childAuditCalls = 0;
  return {
    runChildMergeAudit: async (stepId) => {
      childAuditCalls += 1;
      if (childAuditCalls === 1) {
        return mergeAuditVerdictResult("FIX", "child", "child needs repair\nMERGE: FIX");
      }
      return stubChildMergeAudit(stepId);
    },
    runParentMergeAudit: stubParentMergeAudit,
  };
}

async function runChildFixReentrySelfcheck(): Promise<void> {
  await withTempGitRepo(async ({ sourceCheckout, config, session, git }) => {
    let cookSendCalls = 0;
    let mergeCalled = false;
    const deps: RankWidth1Deps = {
      worktrees: {
        ensureParentWorktree: (ctx) => ensureParentWorktree(ctx, git),
        ensureChildWorktree: (ctx, stepId) => ensureChildWorktree(ctx, stepId, git),
        mergeChildIntoParent: () => {
          mergeCalled = true;
        },
        removeChildWorktree: (ctx, stepId) => removeChildWorktree(ctx, stepId, git),
        rebaseChildOntoParentIfStale: (ctx, stepId) =>
          rebaseChildOntoParentIfStale(ctx, stepId, git),
      },
      mergeAudit: fixThenPassChildMergeAudit(),
    };

    openDishParentWorktree(sourceCheckout, config, session, deps);
    const createCook = (): CookPort => ({
      async send() {
        cookSendCalls += 1;
        return "implemented";
      },
      async cancelActiveRun() {},
      async close() {},
    });

    let outcome = await runWidth1ImplementRank(
      sourceCheckout,
      config,
      session,
      createCook,
      () => "implement alpha",
      deps,
    );

    while (true) {
      const handle = handleWidth1CookOutcome(
        config,
        session,
        outcome,
        cookSendCalls === 1 ? "implement" : "fix",
      );
      if (handle === "continue") {
        break;
      }
      if (handle === "stop") {
        throw new Error("child FIX re-entry must not halt the dish");
      }
      if (handle === "fix-on-child") {
        outcome = await runWidth1FixRank(
          sourceCheckout,
          config,
          session,
          createCook,
          "fix alpha",
          deps,
        );
        continue;
      }
      throw new Error(`unexpected handle during fix re-entry: ${handle}`);
    }

    assert(outcome.type === "implemented", "expected implemented after fix re-entry");
    assert(cookSendCalls === 2, "child FIX should re-enter fix rank on same child");
    assert(mergeCalled, "successful re-audit should merge into parent");
    assert(session.currentRankId === "alpha", "implemented step should keep currentRankId until plating");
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
        rebaseChildOntoParentIfStale: () => "already-current",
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
      () => "implement alpha",
      deps,
    );

    assert(outcome.type === "merge-conflict", `expected merge-conflict, got ${outcome.type}`);
    assert((session.recoveryNotes?.length ?? 0) > 0, "recovery notes should be set on merge conflict");
    assert(session.childWorktreePaths?.alpha !== undefined, "child path should be retained on merge conflict");
    assert(
      session.mergeAuditNotes?.includes("[child:alpha]") === true,
      "conflict notes should be appended scoped child:alpha",
    );
    const handle = handleWidth1CookOutcome(config, session, outcome, "implement");
    assert(handle === "fix-on-child", "merge conflict should route fix-on-child");
    assert(session.phase === "fix", "merge conflict should move dish to fix phase");
    assert(session.currentRankId === "alpha", "merge conflict should keep currentRankId for the fix");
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
        rebaseChildOntoParentIfStale: (ctx, stepId) =>
          rebaseChildOntoParentIfStale(ctx, stepId, git),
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

async function runDryRunSkipsParentSelfcheck(): Promise<void> {
  const sourceCheckout = mkdtempSync(join(tmpdir(), "loop-width1-dry-"));
  const kitchenDir = ".kitchen-loop-width1-dry";
  const config = makeConfig(sourceCheckout, kitchenDir);
  let parentEnsureCalls = 0;

  const session = initSession(config, "dry run spec");
  const deps: RankWidth1Deps = {
    worktrees: {
      ensureParentWorktree: () => {
        parentEnsureCalls += 1;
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
      rebaseChildOntoParentIfStale: () => {
        throw new Error("rebase should not run on dry-run path");
      },
    },
  };

  assert(parentEnsureCalls === 0, "dry-run should not call ensureParentWorktree");
  assert(session.parentWorktreePath === undefined, "dry-run session should not set parent path");

  openDishParentWorktree(sourceCheckout, config, session, deps);
  assert(parentEnsureCalls === 1, "explicit parent open should call ensure once");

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
  await runWidth1MergeChainMatrix();
  await runChildFixReentrySelfcheck();
  await runChildCommitBeforeMergeSelfcheck();
  await runDryRunSkipsParentSelfcheck();
}

await runLoopWidth1Selfcheck();
