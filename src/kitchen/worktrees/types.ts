export interface WorktreeContext {
  sourceCheckout: string;
  dishSessionDir: string;
  sessionId: string;
}

export interface ParentWorktreeRef {
  path: string;
  branch: string;
}

export interface ChildWorktreeRef {
  stepId: string;
  path: string;
  branch: string;
}

export interface RollbackRankChildrenResult {
  removedStepIds: string[];
  failedStepIds: string[];
}

export class WorktreeInvalidStepIdError extends Error {
  readonly name = "WorktreeInvalidStepIdError";

  constructor(public readonly stepId: string) {
    super(`Invalid worktree step id: "${stepId}"`);
  }
}

export class WorktreePathEscapeError extends Error {
  readonly name = "WorktreePathEscapeError";

  constructor(public readonly targetPath: string) {
    super(`Worktree path escapes dish session directory: ${targetPath}`);
  }
}

export class WorktreeGitCommandError extends Error {
  readonly name = "WorktreeGitCommandError";

  constructor(
    public readonly command: string,
    public readonly exitCode: number,
    public readonly stderr: string,
  ) {
    super(`Git command failed (${exitCode}): git ${command}\n${stderr.trim()}`);
  }
}

export class WorktreeMergeConflictError extends Error {
  readonly name = "WorktreeMergeConflictError";

  constructor(
    public readonly stepId: string,
    public readonly parentPath: string,
    public readonly childBranch: string,
  ) {
    super(
      `Merge conflict merging step "${stepId}" branch "${childBranch}" into parent worktree "${parentPath}"`,
    );
  }
}

export class WorktreeMergeRecoveryError extends Error {
  readonly name = "WorktreeMergeRecoveryError";

  constructor(
    public readonly parentPath: string,
    public readonly detail: string,
  ) {
    super(`Parent worktree "${parentPath}" could not be restored after merge failure: ${detail.trim()}`);
  }
}

export class WorktreeRebaseConflictError extends Error {
  readonly name = "WorktreeRebaseConflictError";

  constructor(
    public readonly stepId: string,
    public readonly childPath: string,
    public readonly parentBranch: string,
  ) {
    super(
      `Rebase conflict rebasing step "${stepId}" onto "${parentBranch}" in "${childPath}"`,
    );
  }
}

export class WorktreeBranchHeldError extends Error {
  readonly name = "WorktreeBranchHeldError";

  constructor(
    public readonly branch: string,
    public readonly holderPath: string,
    public readonly sourceCheckout: string,
  ) {
    super(
      `Branch "${branch}" is already checked out at "${holderPath}", which is outside this dish's kitchen, so its worktree cannot be created. ` +
        `Free the branch and resume — either \`git -C "${sourceCheckout}" worktree remove "${holderPath}"\` if that worktree is disposable, or switch that checkout to a different branch.`,
    );
  }
}

export class WorktreeGitTimeoutError extends Error {
  readonly name = "WorktreeGitTimeoutError";

  constructor(
    public readonly command: string,
    public readonly timeoutMs: number,
  ) {
    super(`Git command timed out after ${timeoutMs}ms: git ${command}`);
  }
}
