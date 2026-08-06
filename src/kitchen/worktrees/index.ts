export type {
  ChildWorktreeRef,
  ParentWorktreeRef,
  RollbackRankChildrenResult,
  WorktreeContext,
} from "./types.js";
export {
  WorktreeBranchHeldError,
  WorktreeGitCommandError,
  WorktreeGitTimeoutError,
  WorktreeInvalidStepIdError,
  WorktreeMergeConflictError,
  WorktreeMergeRecoveryError,
  WorktreePathEscapeError,
  WorktreeRebaseConflictError,
} from "./types.js";
export {
  createProcessGitRunner,
  runGitBestEffort,
  runGitOrThrow,
  type GitRunner,
  type GitRunResult,
} from "./git-runner.js";
export {
  assertPathInsideDishSession,
  assertSafeStepId,
  childBranchName,
  worktreePathHoldingBranch,
  worktreeBranchAtPath,
  childWorktreePath,
  dishTreesRoot,
  ensureTreesRootDir,
  isRegisteredWorktreePath,
  normalizeForCompare,
  parentBranchName,
  parentWorktreePath,
  worktreeHasGitMarker,
} from "./paths.js";
export {
  assertRealPathInside,
  dishLayout,
  probeLayout,
  realpathIsInside,
  resolveRealPath,
  safeRemoveDirectory,
  type SessionWorktreeLayout,
} from "./layout.js";
export {
  captureSandboxDiff,
  commitSandboxIfDirty,
  ensureSandboxWorktree,
  listOrphanSandboxIds,
  removeSandboxWorktree,
  type EnsureSandboxOptions,
  type SandboxWorktreeRef,
} from "./probe-lifecycle.js";
export {
  childNeedsRebaseOntoParent,
  ensureChildWorktree,
  ensureParentWorktree,
  ensureRecordedParentWorktree,
  mergeChildIntoParent,
  rebaseChildOntoParentIfStale,
  removeChildWorktree,
  rollbackRankChildren,
} from "./lifecycle.js";
export {
  candidateRecoveryCommitMessage,
  commitChildCandidateRecovery,
  commitChildWorktreeIfDirty,
  commitWorktreeIfDirty,
} from "./child-commit.js";
export {
  childHasCommitsSinceParentBase,
  isHarnessAuthoredCommit,
  listChildStepCommits,
  listCommitsSinceBase,
  parseCommitLog,
} from "./step-commits.js";
export {
  classifyChildCandidateAgainstParent,
  deliverChildCandidate,
  deliverChildCandidateWithDefaultGit,
  formatCandidateRecoveryNote,
  isHarnessCommitMessage,
  type CandidateClassifyResult,
} from "./candidate-delivery.js";
