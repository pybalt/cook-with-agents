import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import {
  WorktreePathEscapeError,
  captureSandboxDiff,
  childBranchName,
  childWorktreePath,
  commitSandboxIfDirty,
  createProcessGitRunner,
  dishLayout,
  dishTreesRoot,
  ensureSandboxWorktree,
  listOrphanSandboxIds,
  parentBranchName,
  parentWorktreePath,
  probeLayout,
  removeSandboxWorktree,
  runGitOrThrow,
  safeRemoveDirectory,
  type GitRunner,
} from "../kitchen/worktrees/index.js";

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`worktree-layout selfcheck failed: ${message}`);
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

function initGitRepo(repoPath: string, git: GitRunner): string {
  runGitOrThrow(git, repoPath, ["init"]);
  runGitOrThrow(git, repoPath, ["config", "user.email", "worktree-layout-selfcheck@test"]);
  runGitOrThrow(git, repoPath, ["config", "user.name", "worktree layout selfcheck"]);
  writeFileSync(join(repoPath, "file.txt"), "base\n");
  runGitOrThrow(git, repoPath, ["add", "file.txt"]);
  runGitOrThrow(git, repoPath, ["commit", "-m", "init"]);
  return runGitOrThrow(git, repoPath, ["rev-parse", "HEAD"]).stdout.trim();
}

function commitAll(git: GitRunner, cwd: string, message: string): void {
  runGitOrThrow(git, cwd, ["add", "-A"]);
  runGitOrThrow(git, cwd, ["commit", "-m", message]);
}

function runLayoutDelegationSelfcheck(): void {
  const dishSessionDir = resolve("/tmp/dish-session-delegation");
  const sessionId = "20260101T000000Z-aaaa";
  const stepId = "worktree-layout";

  assert(
    dishTreesRoot(dishSessionDir) === dishLayout(dishSessionDir, sessionId).treesRoot,
    "dishTreesRoot should match dishLayout treesRoot",
  );
  assert(
    parentWorktreePath(dishSessionDir) === resolve(dishLayout(dishSessionDir, sessionId).treesRoot, "parent"),
    "parentWorktreePath should stay under dish layout trees root",
  );
  assert(
    childWorktreePath(dishSessionDir, stepId) === dishLayout(dishSessionDir, sessionId).childPath(stepId),
    "childWorktreePath should delegate to dishLayout childPath",
  );
  assert(
    childBranchName(sessionId, stepId) === dishLayout(dishSessionDir, sessionId).branchName(stepId),
    "childBranchName should delegate to dishLayout branchName",
  );
  assert(
    parentBranchName(sessionId) === `dish/${sessionId}/parent`,
    "parentBranchName should remain dish/<sessionId>/parent",
  );
}

function runProbeLayoutSelfcheck(): void {
  const probeDir = resolve("/tmp/probe-session");
  const probeId = "20260101T000000Z-bbbb";
  const angleId = "burner-a";
  const layout = probeLayout(probeDir, probeId);

  assert(layout.treesRoot === resolve(probeDir, "sandboxes"), "probe treesRoot should be sandboxes/");
  assert(
    layout.childPath(angleId) === resolve(probeDir, "sandboxes", angleId),
    "probe childPath should be sandboxes/<angle-id>",
  );
  assert(
    layout.branchName(angleId) === `probe/${probeId}/${angleId}`,
    "probe branchName should be probe/<probeId>/<angle-id>",
  );
}

function runPathEscapeSelfcheck(): void {
  const probeDir = mkdtempSync(join(tmpdir(), "cook-probe-escape-"));
  try {
    const layout = probeLayout(probeDir, "20260101T000000Z-cccc");
    assertThrows(
      () => layout.assertPathInsideSession(join(tmpdir(), "outside-sandbox")),
      WorktreePathEscapeError,
    );
  } finally {
    rmSync(probeDir, { recursive: true, force: true });
  }
}

function runSandboxLifecycleSelfcheck(git: GitRunner): void {
  const root = mkdtempSync(join(tmpdir(), "cook-probe-sandbox-"));
  const probeId = "20260101T000000Z-dddd";

  try {
    const sourceCheckout = join(root, "source");
    const probeDir = join(root, "kitchen", "probes", probeId);
    mkdirSync(sourceCheckout, { recursive: true });
    mkdirSync(probeDir, { recursive: true });

    const baseCommit = initGitRepo(sourceCheckout, git);
    const angleId = "burner-test";
    const otherAngleId = "orphan-angle";

    const sandboxOnce = ensureSandboxWorktree(sourceCheckout, probeDir, probeId, angleId, git);
    const sandboxCleanReuse = ensureSandboxWorktree(sourceCheckout, probeDir, probeId, angleId, git);
    assert(sandboxOnce.path === sandboxCleanReuse.path, "ensureSandboxWorktree should be idempotent when clean");
    assert(existsSync(sandboxOnce.path), "sandbox worktree path should exist");

    writeFileSync(join(sandboxOnce.path, "preserve.txt"), "keep me\n");
    const sandboxDirtyReuse = ensureSandboxWorktree(sourceCheckout, probeDir, probeId, angleId, git);
    assert(sandboxOnce.path === sandboxDirtyReuse.path, "dirty sandbox should recreate at the same path");
    assert(
      !existsSync(join(sandboxOnce.path, "preserve.txt")),
      "ensureSandboxWorktree should recreate a dirty sandbox instead of reusing WIP",
    );
    assert(
      sandboxOnce.branch === `probe/${probeId}/${angleId}`,
      "sandbox branch should follow probe layout",
    );

    const layout = probeLayout(probeDir, probeId);
    for (const target of [sandboxOnce.path, layout.treesRoot]) {
      const rel = relative(resolve(probeDir), resolve(target));
      assert(!rel.startsWith("..") && rel !== "", `path should stay inside probe dir: ${target}`);
    }

    writeFileSync(join(sandboxDirtyReuse.path, "experiment.txt"), "changed\n");
    assert(
      commitSandboxIfDirty(probeDir, probeId, sandboxDirtyReuse.path, "probe: burner change", git),
      "commitSandboxIfDirty should commit dirty sandbox",
    );

    const diff = captureSandboxDiff(probeDir, probeId, sandboxDirtyReuse.path, baseCommit, git);
    assert(diff.includes("experiment.txt"), "captureSandboxDiff should include sandbox changes");
    assert(diff.includes("+changed"), "captureSandboxDiff should return unified diff against base");

    writeFileSync(join(sandboxOnce.path, "dirty.txt"), "pending\n");
    const diffWithDirty = captureSandboxDiff(probeDir, probeId, sandboxOnce.path, baseCommit, git);
    assert(diffWithDirty.includes("dirty.txt"), "captureSandboxDiff should commit dirty state first");

    assertThrows(
      () =>
        commitSandboxIfDirty(
          probeDir,
          probeId,
          join(root, "outside"),
          "probe: escape",
          git,
        ),
      WorktreePathEscapeError,
    );

    mkdirSync(layout.childPath(otherAngleId), { recursive: true });
    const orphans = listOrphanSandboxIds(probeDir, [angleId]);
    assert(orphans.includes(otherAngleId), "listOrphanSandboxIds should find on-disk orphan sandboxes");

    removeSandboxWorktree(sourceCheckout, probeDir, probeId, angleId, git);
    assert(!existsSync(sandboxOnce.path), "removeSandboxWorktree should delete sandbox path");
    removeSandboxWorktree(sourceCheckout, probeDir, probeId, angleId, git);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runSymlinkEscapeSelfcheck(): void {
  const root = mkdtempSync(join(tmpdir(), "cook-worktree-symlink-"));
  try {
    const kitchen = join(root, "kitchen");
    const outside = join(root, "outside");
    mkdirSync(kitchen, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.txt"), "secret\n");
    const linkPath = join(kitchen, "escape-link");
    symlinkSync(outside, linkPath, process.platform === "win32" ? "junction" : "dir");
    assertThrows(
      () => safeRemoveDirectory(kitchen, linkPath),
      WorktreePathEscapeError,
    );
    assert(existsSync(outside), "symlink escape target must not be deleted");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runWorktreeLayoutSelfcheck(): void {
  runLayoutDelegationSelfcheck();
  runProbeLayoutSelfcheck();
  runPathEscapeSelfcheck();
  runSymlinkEscapeSelfcheck();
  runSandboxLifecycleSelfcheck(createProcessGitRunner());
}

runWorktreeLayoutSelfcheck();
