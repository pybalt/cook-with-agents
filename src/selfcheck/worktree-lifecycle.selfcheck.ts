import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import {
  WorktreeMergeConflictError,
  WorktreeMergeRecoveryError,
  childWorktreePath,
  createProcessGitRunner,
  dishTreesRoot,
  ensureChildWorktree,
  ensureParentWorktree,
  mergeChildIntoParent,
  parentWorktreePath,
  removeChildWorktree,
  rollbackRankChildren,
  runGitOrThrow,
  worktreeHasGitMarker,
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

    runCorruptReensureSelfcheck(git);
    runMergeRecoveryFailureSelfcheck(git);
    runForbiddenImportBoundary();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

runWorktreeLifecycleSelfcheck();
