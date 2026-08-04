import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import {
  WorktreeBranchHeldError,
  WorktreeMergeConflictError,
  WorktreeMergeRecoveryError,
  WorktreeRebaseConflictError,
  childBranchName,
  childWorktreePath,
  worktreePathHoldingBranch,
  childNeedsRebaseOntoParent,
  createProcessGitRunner,
  dishTreesRoot,
  ensureChildWorktree,
  ensureParentWorktree,
  ensureRecordedParentWorktree,
  mergeChildIntoParent,
  parentBranchName,
  parentWorktreePath,
  rebaseChildOntoParentIfStale,
  removeChildWorktree,
  rollbackRankChildren,
  runGitOrThrow,
  normalizeForCompare,
  worktreeHasGitMarker,
  classifyChildCandidateAgainstParent,
  deliverChildCandidate,
  candidateRecoveryCommitMessage,
  type GitRunner,
  type GitRunResult,
  type WorktreeContext,
} from "../kitchen/worktrees/index.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`worktree-lifecycle selfcheck failed: ${message}`);
  }
}

function assertThrows<T extends Error>(
  fn: () => unknown,
  ErrorType: new (...args: never[]) => T,
): void {
  let thrown: unknown;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  assert(thrown instanceof ErrorType, `expected ${ErrorType.name}`);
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

function runForbiddenImportBoundary(): void {
  const worktreesRoot = resolve(process.cwd(), "src/kitchen/worktrees");
  const forbiddenPatterns = [
    /\bfrom\s+["'][^"']*\/loop\//,
    /\bfrom\s+["'][^"']*\/providers\//,
    /\bfrom\s+["'][^"']*\/dag\//,
    /\bfrom\s+["']@cursor\/sdk["']/,
  ];

  for (const filePath of collectTsFiles(worktreesRoot)) {
    const relPath = relative(resolve(process.cwd(), "src"), filePath).split(sep).join("/");
    const content = readFileSync(filePath, "utf8");
    for (const pattern of forbiddenPatterns) {
      assert(!pattern.test(content), `${relPath} must not match forbidden import ${pattern}`);
    }
  }
}

function initGitRepo(repoPath: string, git: GitRunner): void {
  runGitOrThrow(git, repoPath, ["init"]);
  runGitOrThrow(git, repoPath, ["config", "user.email", "worktree-selfcheck@test"]);
  runGitOrThrow(git, repoPath, ["config", "user.name", "worktree selfcheck"]);
  writeFileSync(join(repoPath, "file.txt"), "base\n");
  runGitOrThrow(git, repoPath, ["add", "file.txt"]);
  runGitOrThrow(git, repoPath, ["commit", "-m", "init"]);
}

function commitAll(git: GitRunner, cwd: string, message: string): void {
  runGitOrThrow(git, cwd, ["add", "-A"]);
  runGitOrThrow(git, cwd, ["commit", "-m", message]);
}

function gitStatusClean(git: GitRunner, cwd: string): boolean {
  const result = git.run(["status", "--porcelain"], { cwd });
  return result.exitCode === 0 && result.stdout.trim() === "";
}

function makeContext(sourceCheckout: string, dishSessionDir: string): WorktreeContext {
  return {
    sourceCheckout,
    dishSessionDir,
    sessionId: "20260101T000000Z-aaaa",
  };
}

function createAbortFailureRunner(base: GitRunner): GitRunner {
  return {
    run(args, options): GitRunResult {
      if (args[0] === "merge" && args[1] === "--abort") {
        return { exitCode: 1, stdout: "", stderr: "simulated abort failure" };
      }
      return base.run(args, options);
    },
  };
}

function createRebaseAbortFailureRunner(base: GitRunner): GitRunner {
  return {
    run(args, options): GitRunResult {
      if (args[0] === "rebase" && args[1] === "--abort") {
        return { exitCode: 1, stdout: "", stderr: "simulated rebase abort failure" };
      }
      return base.run(args, options);
    },
  };
}

function runCorruptReensureSelfcheck(git: GitRunner): void {
  const root = mkdtempSync(join(tmpdir(), "cook-worktree-corrupt-"));
  try {
    const sourceCheckout = join(root, "source");
    const dishSessionDir = join(root, "kitchen", "dishes", "20260101T000000Z-aaaa");
    mkdirSync(sourceCheckout, { recursive: true });
    mkdirSync(dishSessionDir, { recursive: true });
    const ctx = makeContext(sourceCheckout, dishSessionDir);

    initGitRepo(sourceCheckout, git);

    const parent = ensureParentWorktree(ctx, git);
    rmSync(parent.path, { recursive: true, force: true });
    const healedParent = ensureParentWorktree(ctx, git);
    assert(healedParent.path === parent.path, "corrupt parent re-ensure should keep parent path");
    assert(worktreeHasGitMarker(healedParent.path), "corrupt parent re-ensure should restore .git marker");

    const child = ensureChildWorktree(ctx, "heal", git);
    rmSync(child.path, { recursive: true, force: true });
    const healedChild = ensureChildWorktree(ctx, "heal", git);
    assert(healedChild.path === child.path, "corrupt child re-ensure should keep child path");
    assert(worktreeHasGitMarker(healedChild.path), "corrupt child re-ensure should restore .git marker");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runBranchHolderSelfcheck(git: GitRunner): void {
  const porcelain = [
    "worktree /repo/source",
    "HEAD 1111111111111111111111111111111111111111",
    "branch refs/heads/main",
    "",
    "worktree /repo/squatter",
    "HEAD 2222222222222222222222222222222222222222",
    "branch refs/heads/dish/x/step-10",
    "",
    "worktree /repo/detached",
    "HEAD 3333333333333333333333333333333333333333",
    "detached",
    "",
  ].join("\n");
  assert(
    worktreePathHoldingBranch(porcelain, "dish/x/step-10") === resolve("/repo/squatter"),
    "parser should report the worktree holding a branch",
  );
  assert(
    worktreePathHoldingBranch(porcelain, "dish/x/step-99") === null,
    "parser should return null for an unheld branch",
  );
  assert(
    worktreePathHoldingBranch(porcelain, "main") === resolve("/repo/source"),
    "parser should not be confused by later blocks",
  );

  const root = mkdtempSync(join(tmpdir(), "cook-worktree-held-"));
  try {
    const sourceCheckout = join(root, "source");
    const dishSessionDir = join(root, "kitchen", "dishes", "20260101T000000Z-aaaa");
    mkdirSync(sourceCheckout, { recursive: true });
    mkdirSync(dishSessionDir, { recursive: true });
    const ctx = makeContext(sourceCheckout, dishSessionDir);
    initGitRepo(sourceCheckout, git);
    ensureParentWorktree(ctx, git);

    const outsideBranch = childBranchName(ctx.sessionId, "outside");
    const outsidePath = join(root, "external-checkout");
    runGitOrThrow(git, sourceCheckout, ["branch", outsideBranch, "HEAD"]);
    runGitOrThrow(git, sourceCheckout, ["worktree", "add", outsidePath, outsideBranch]);

    assertThrows(() => ensureChildWorktree(ctx, "outside", git), WorktreeBranchHeldError);
    assert(
      existsSync(outsidePath),
      "a squatter outside the kitchen must never be removed by the harness",
    );
    assert(
      !existsSync(childWorktreePath(dishSessionDir, "outside")),
      "child worktree should not be created while its branch is held externally",
    );

    let heldErr: WorktreeBranchHeldError | undefined;
    try {
      ensureChildWorktree(ctx, "outside", git);
    } catch (err) {
      if (err instanceof WorktreeBranchHeldError) {
        heldErr = err;
      }
    }
    if (!heldErr) {
      throw new Error("worktree-lifecycle selfcheck failed: expected WorktreeBranchHeldError");
    }
    assert(heldErr.branch === outsideBranch, "branch-held error should name the branch");
    const porcelainListed = runGitOrThrow(git, sourceCheckout, ["worktree", "list", "--porcelain"]).stdout;
    const holderFromGit = worktreePathHoldingBranch(porcelainListed, outsideBranch);
    if (!holderFromGit) {
      throw new Error("worktree-lifecycle selfcheck failed: git should report the external branch holder");
    }
    assert(
      normalizeForCompare(heldErr.holderPath) === normalizeForCompare(holderFromGit),
      "branch-held error should name the holding worktree",
    );
    assert(existsSync(holderFromGit), "reported holder worktree path should exist");

    const adoptBranch = childBranchName(ctx.sessionId, "adopt");
    const squatPath = join(dishTreesRoot(dishSessionDir), "step-adopt-orphan");
    runGitOrThrow(git, sourceCheckout, ["branch", adoptBranch, "HEAD"]);
    runGitOrThrow(git, sourceCheckout, ["worktree", "add", squatPath, adoptBranch]);

    const adopted = ensureChildWorktree(ctx, "adopt", git);
    assert(
      adopted.path === childWorktreePath(dishSessionDir, "adopt"),
      "in-kitchen squatter should be reclaimed onto the canonical child path",
    );
    assert(worktreeHasGitMarker(adopted.path), "reclaimed child worktree should be usable");
    assert(!existsSync(squatPath), "in-kitchen squatter should be removed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runMergeRecoveryFailureSelfcheck(git: GitRunner): void {
  const root = mkdtempSync(join(tmpdir(), "cook-worktree-recovery-"));
  try {
    const sourceCheckout = join(root, "source");
    const dishSessionDir = join(root, "kitchen", "dishes", "20260101T000000Z-bbbb");
    mkdirSync(sourceCheckout, { recursive: true });
    mkdirSync(dishSessionDir, { recursive: true });
    const ctx = makeContext(sourceCheckout, dishSessionDir);
    ctx.sessionId = "20260101T000000Z-bbbb";

    initGitRepo(sourceCheckout, git);
    const parent = ensureParentWorktree(ctx, git);
    const child = ensureChildWorktree(ctx, "recovery", git);

    writeFileSync(join(parent.path, "conflict.txt"), "parent-line\n");
    commitAll(git, parent.path, "parent conflict");
    writeFileSync(join(child.path, "conflict.txt"), "child-line\n");
    commitAll(git, child.path, "child conflict");

    const failingGit = createAbortFailureRunner(git);
    assertThrows(
      () => mergeChildIntoParent(ctx, "recovery", failingGit),
      WorktreeMergeRecoveryError,
    );
    assert(
      !gitStatusClean(git, parent.path),
      "failed abort recovery must not leave parent falsely reported as clean",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runRebaseAbortFailureSelfcheck(git: GitRunner): void {
  const root = mkdtempSync(join(tmpdir(), "cook-worktree-rebase-abort-"));
  try {
    const sourceCheckout = join(root, "source");
    const dishSessionDir = join(root, "kitchen", "dishes", "20260101T000000Z-cccc");
    mkdirSync(sourceCheckout, { recursive: true });
    mkdirSync(dishSessionDir, { recursive: true });
    const ctx = makeContext(sourceCheckout, dishSessionDir);
    ctx.sessionId = "20260101T000000Z-cccc";

    initGitRepo(sourceCheckout, git);
    const parent = ensureParentWorktree(ctx, git);
    const child = ensureChildWorktree(ctx, "rebase-conflict", git);

    writeFileSync(join(child.path, "conflict.txt"), "child-line\n");
    commitAll(git, child.path, "child conflict");
    writeFileSync(join(parent.path, "conflict.txt"), "parent-line\n");
    commitAll(git, parent.path, "parent conflict");

    assertThrows(
      () => rebaseChildOntoParentIfStale(ctx, "rebase-conflict", git),
      WorktreeRebaseConflictError,
    );

    const healedChild = ensureChildWorktree(ctx, "rebase-abort", git);
    writeFileSync(join(healedChild.path, "abort.txt"), "child\n");
    commitAll(git, healedChild.path, "child change");
    writeFileSync(join(parent.path, "abort.txt"), "parent\n");
    commitAll(git, parent.path, "parent change");

    const failingGit = createRebaseAbortFailureRunner(git);
    assertThrows(
      () => rebaseChildOntoParentIfStale(ctx, "rebase-abort", failingGit),
      WorktreeMergeRecoveryError,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runRecordedParentSelfcheck(git: GitRunner): void {
  const root = mkdtempSync(join(tmpdir(), "cook-worktree-recorded-"));
  try {
    const sourceCheckout = join(root, "source");
    const dishSessionDir = join(root, "kitchen", "dishes", "20260101T000000Z-dddd");
    mkdirSync(sourceCheckout, { recursive: true });
    mkdirSync(dishSessionDir, { recursive: true });
    const ctx = makeContext(sourceCheckout, dishSessionDir);
    ctx.sessionId = "20260101T000000Z-dddd";

    initGitRepo(sourceCheckout, git);
    const parent = ensureParentWorktree(ctx, git);

    const recorded = ensureRecordedParentWorktree(ctx, parent.path, git);
    assert(
      recorded.path === resolve(parent.path) && recorded.branch === parent.branch,
      "usable recorded parent path should be honored",
    );

    const missing = ensureRecordedParentWorktree(ctx, join(root, "missing-parent"), git);
    assert(
      missing.path === parent.path && missing.branch === parent.branch,
      "unusable recorded path should fall back to the canonical parent worktree",
    );

    const unset = ensureRecordedParentWorktree(ctx, null, git);
    assert(
      unset.path === parent.path && unset.branch === parent.branch,
      "absent recorded path should fall back to the canonical parent worktree",
    );

    const staleSource = ensureRecordedParentWorktree(ctx, sourceCheckout, git);
    assert(
      staleSource.path === parent.path,
      "recorded path pointing at source checkout should fall back to canonical parent",
    );

    const otherSessionId = "20260101T000000Z-eeee";
    const wrongBranchPath = join(dishTreesRoot(dishSessionDir), "parent-alt");
    const wrongBranch = parentBranchName(otherSessionId);
    runGitOrThrow(git, sourceCheckout, ["branch", wrongBranch, "HEAD"]);
    runGitOrThrow(git, sourceCheckout, ["worktree", "add", wrongBranchPath, wrongBranch]);
    const wrongBranchResult = ensureRecordedParentWorktree(ctx, wrongBranchPath, git);
    assert(
      wrongBranchResult.path === parent.path && wrongBranchResult.branch === parent.branch,
      "recorded path with unexpected branch should fall back to canonical parent",
    );
    runGitOrThrow(git, sourceCheckout, ["worktree", "remove", "--force", wrongBranchPath]);
    runGitOrThrow(git, sourceCheckout, ["branch", "-D", wrongBranch]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runCandidateDeliverySelfcheck(git: GitRunner, ctx: WorktreeContext, parent: { path: string; branch: string }): void {
  const emptyChild = ensureChildWorktree(ctx, "candidate-empty", git);
  const emptyResult = classifyChildCandidateAgainstParent(
    git,
    parent.path,
    parent.branch,
    emptyChild.path,
  );
  assert(emptyResult.kind === "reject", "empty child should be rejected");

  const harnessChild = ensureChildWorktree(ctx, "candidate-harness", git);
  writeFileSync(join(harnessChild.path, "harness.txt"), "sync\n");
  commitAll(git, harnessChild.path, "child: sync before rebase step candidate-harness");
  const harnessResult = classifyChildCandidateAgainstParent(
    git,
    parent.path,
    parent.branch,
    harnessChild.path,
  );
  assert(harnessResult.kind === "reject", "harness-only history should be rejected");

  const dirtyChild = ensureChildWorktree(ctx, "candidate-dirty", git);
  writeFileSync(join(dirtyChild.path, "dirty.txt"), "dirty work\n");
  const dirtyResult = deliverChildCandidate(
    git,
    parent.path,
    parent.branch,
    dirtyChild.path,
    "candidate-dirty",
    false,
  );
  assert(
    dirtyResult.kind === "reject",
    "dirty-only candidate should reject as harness-only recovery history",
  );
  assert(
    runGitOrThrow(git, dirtyChild.path, ["log", "-1", "--format=%s"]).stdout.trim() ===
      candidateRecoveryCommitMessage("candidate-dirty"),
    "dirty candidate work should be committed with the recovery message",
  );
  assert(gitStatusClean(git, dirtyChild.path), "recovery commit should leave the child clean");

  const committedChild = ensureChildWorktree(ctx, "candidate-committed", git);
  writeFileSync(join(committedChild.path, "committed.txt"), "committed work\n");
  commitAll(git, committedChild.path, "real candidate work");
  const committedResult = deliverChildCandidate(
    git,
    parent.path,
    parent.branch,
    committedChild.path,
    "candidate-committed",
    false,
  );
  assert(committedResult.kind === "reconciled", "committed candidate should reconcile");

  const idempotentChild = ensureChildWorktree(ctx, "candidate-idempotent", git);
  writeFileSync(join(idempotentChild.path, "idem.txt"), "once\n");
  commitAll(git, idempotentChild.path, "real idempotent work");
  const first = deliverChildCandidate(
    git,
    parent.path,
    parent.branch,
    idempotentChild.path,
    "candidate-idempotent",
    false,
  );
  assert(first.kind === "reconciled", "first reconcile should succeed");
  writeFileSync(join(idempotentChild.path, "idem-again.txt"), "twice\n");
  const headBefore = runGitOrThrow(git, idempotentChild.path, ["rev-parse", "HEAD"]).stdout.trim();
  const second = deliverChildCandidate(
    git,
    parent.path,
    parent.branch,
    idempotentChild.path,
    "candidate-idempotent",
    true,
  );
  const headAfter = runGitOrThrow(git, idempotentChild.path, ["rev-parse", "HEAD"]).stdout.trim();
  assert(second.kind === "reconciled", "re-delivery with dirty work should reconcile");
  assert(headBefore !== headAfter, "dirty work should be committed even when already reconciled");
  assert(
    runGitOrThrow(git, idempotentChild.path, ["log", "-1", "--format=%s"]).stdout.trim() ===
      candidateRecoveryCommitMessage("candidate-idempotent"),
    "re-delivered dirty work should use the recovery commit message",
  );
  const headClean = runGitOrThrow(git, idempotentChild.path, ["rev-parse", "HEAD"]).stdout.trim();
  const third = deliverChildCandidate(
    git,
    parent.path,
    parent.branch,
    idempotentChild.path,
    "candidate-idempotent",
    true,
  );
  assert(third.kind === "reconciled", "clean re-delivery should stay reconciled");
  assert(
    runGitOrThrow(git, idempotentChild.path, ["rev-parse", "HEAD"]).stdout.trim() === headClean,
    "clean re-delivery should not add extra recovery commits",
  );

  const threeDotChild = ensureChildWorktree(ctx, "candidate-threedot", git);
  writeFileSync(join(threeDotChild.path, "child-only.txt"), "child\n");
  commitAll(git, threeDotChild.path, "child side change");
  writeFileSync(join(parent.path, "parent-only.txt"), "parent\n");
  commitAll(git, parent.path, "parent advances");
  const threeDotResult = classifyChildCandidateAgainstParent(
    git,
    parent.path,
    parent.branch,
    threeDotChild.path,
  );
  assert(
    threeDotResult.kind === "reconciled",
    "child with a real change should reconcile after the parent advances",
  );
  if (threeDotResult.kind === "reconciled") {
    assert(
      threeDotResult.changedPaths.includes("child-only.txt"),
      "changed paths should include the child change",
    );
    assert(
      !threeDotResult.changedPaths.includes("parent-only.txt"),
      "committed-portion diff should be three-dot against the merge-base",
    );
  }
}

function runWorktreeLifecycleSelfcheck(): void {
  const git = createProcessGitRunner();
  const root = mkdtempSync(join(tmpdir(), "cook-worktree-selfcheck-"));

  try {
    const sourceCheckout = join(root, "source");
    const dishSessionDir = join(root, "kitchen", "dishes", "20260101T000000Z-aaaa");
    mkdirSync(sourceCheckout, { recursive: true });
    mkdirSync(dishSessionDir, { recursive: true });
    const ctx = makeContext(sourceCheckout, dishSessionDir);

    initGitRepo(sourceCheckout, git);

    const parentOnce = ensureParentWorktree(ctx, git);
    const parentTwice = ensureParentWorktree(ctx, git);
    assert(parentOnce.path === parentTwice.path, "ensureParentWorktree should be idempotent");
    assert(existsSync(parentOnce.path), "parent worktree path should exist");

    const childA = ensureChildWorktree(ctx, "types", git);
    const childB = ensureChildWorktree(ctx, "dag", git);
    const childAAgain = ensureChildWorktree(ctx, "types", git);
    assert(childA.path === childAAgain.path, "ensureChildWorktree should be idempotent for same step id");
    assert(childA.path !== childB.path, "distinct step ids should get distinct child paths");

    const treesRoot = resolve(dishTreesRoot(dishSessionDir));
    for (const target of [parentOnce.path, childA.path, childB.path, treesRoot]) {
      const rel = relative(resolve(dishSessionDir), resolve(target));
      assert(!rel.startsWith("..") && rel !== "", `path should stay inside dish session: ${target}`);
    }

    writeFileSync(join(childA.path, "file.txt"), "child-types\n");
    commitAll(git, childA.path, "types change");
    mergeChildIntoParent(ctx, "types", git);
    assert(
      readFileSync(join(parentOnce.path, "file.txt"), "utf8").includes("child-types"),
      "parent should contain merged child changes",
    );
    removeChildWorktree(ctx, "types", git);
    assert(!existsSync(childA.path), "removeChildWorktree should delete child path");

    const conflictChild = ensureChildWorktree(ctx, "conflict", git);
    writeFileSync(join(parentOnce.path, "conflict.txt"), "parent-line\n");
    commitAll(git, parentOnce.path, "parent conflict");
    writeFileSync(join(conflictChild.path, "conflict.txt"), "child-line\n");
    commitAll(git, conflictChild.path, "child conflict");

    assertThrows(() => mergeChildIntoParent(ctx, "conflict", git), WorktreeMergeConflictError);
    assert(gitStatusClean(git, parentOnce.path), "merge conflict should leave parent worktree clean");
    assert(existsSync(conflictChild.path), "failed merge should not delete child worktree");

    removeChildWorktree(ctx, "conflict", git);
    removeChildWorktree(ctx, "conflict", git);
    assert(!existsSync(conflictChild.path), "idempotent remove should succeed when child already gone");

    const rollbackA = ensureChildWorktree(ctx, "rollback-a", git);
    const rollbackB = ensureChildWorktree(ctx, "rollback-b", git);
    const rollback = rollbackRankChildren(ctx, ["rollback-a", "rollback-b", "../evil"], git);
    assert(rollback.removedStepIds.includes("rollback-a"), "rollback should remove rollback-a");
    assert(rollback.removedStepIds.includes("rollback-b"), "rollback should remove rollback-b");
    assert(rollback.failedStepIds.includes("../evil"), "rollback should report invalid step id failure");
    assert(!existsSync(rollbackA.path), "rollback should delete rollback-a path");
    assert(!existsSync(rollbackB.path), "rollback should delete rollback-b path");

    removeChildWorktree(ctx, "dag", git);

    const siblingA = ensureChildWorktree(ctx, "sibling-a", git);
    const siblingB = ensureChildWorktree(ctx, "sibling-b", git);
    writeFileSync(join(siblingA.path, "a.txt"), "a\n");
    commitAll(git, siblingA.path, "a change");
    writeFileSync(join(siblingB.path, "b.txt"), "b\n");
    commitAll(git, siblingB.path, "b change");
    mergeChildIntoParent(ctx, "sibling-a", git);
    assert(
      childNeedsRebaseOntoParent(git, parentOnce.path, parentOnce.branch, siblingB.branch),
      "second sibling should need rebase after first merges",
    );
    assert(
      rebaseChildOntoParentIfStale(ctx, "sibling-b", git) === "rebased",
      "rebase should succeed onto current parent tip",
    );
    assert(
      !childNeedsRebaseOntoParent(git, parentOnce.path, parentOnce.branch, siblingB.branch),
      "child should be current after rebase",
    );
    mergeChildIntoParent(ctx, "sibling-b", git);
    assert(
      readFileSync(join(parentOnce.path, "b.txt"), "utf8").includes("b"),
      "rebased sibling should merge cleanly",
    );

    runCorruptReensureSelfcheck(git);
    runBranchHolderSelfcheck(git);
    runMergeRecoveryFailureSelfcheck(git);
    runRebaseAbortFailureSelfcheck(git);
    runRecordedParentSelfcheck(git);
    runCandidateDeliverySelfcheck(git, ctx, parentOnce);
    runForbiddenImportBoundary();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

runWorktreeLifecycleSelfcheck();
